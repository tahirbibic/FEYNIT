import express from "express";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import Groq from "groq-sdk";
import { createRequire } from "module";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { DATA_DIR } from "./store";
import {
  addDocument,
  createSession,
  createUser,
  deleteSession,
  findUserByEmail,
  getDocument,
  getUserByToken,
  getUserStats,
  leaderboardTop,
  listDocuments,
  readUpload,
  saveUpload,
  topUsers,
  updateDocumentText,
  upsertLeaderboard,
  upsertUserStats,
  verifyCredentials,
  type User,
} from "./store.js";
import { containsImage, generateLocalContent } from "./localAi.js";

const _require = createRequire(import.meta.url);
const workerPath = _require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs");
(pdfjsLib as any).GlobalWorkerOptions.workerSrc = `file:///${workerPath.replace(/\\/g, "/")}`;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, ".env") });

const CONTENT_DIR = path.join(__dirname, "content");

// Groq's hosted open-weight GPT-OSS model. The "openai/" prefix is just that model's
// name on Groq's model catalog — this call goes to Groq's API, never OpenAI's.
const MODEL = "openai/gpt-oss-120b";
const TTS_MODEL = "canopylabs/orpheus-v1-english";

const groqClient = process.env.GROQ_API_KEY
  ? new Groq({ apiKey: process.env.GROQ_API_KEY, maxRetries: 0 })
  : null;

if (groqClient) {
  groqClient.chat.completions.create({
    model: MODEL,
    messages: [{ role: "user", content: "ping" }],
    max_tokens: 1,
  }).then(() => {
    console.log("Groq: connection OK");
  }).catch((err: any) => {
    console.error("Groq: connection FAILED —", err.message);
  });
} else {
  console.warn("Groq: GROQ_API_KEY not set — using the built-in offline AI engine instead.");
}

function toGroqMessages(
  contents: any[],
  systemInstruction?: string
): Groq.Chat.ChatCompletionMessageParam[] {
  const messages: Groq.Chat.ChatCompletionMessageParam[] = [];
  if (systemInstruction) messages.push({ role: "system", content: systemInstruction });
  for (const content of contents) {
    const role = content.role === "model" ? "assistant" : (content.role as "user" | "assistant");
    const parts: any[] = content.parts ?? [];
    if (parts.length === 1 && parts[0].text !== undefined) {
      messages.push({ role, content: parts[0].text });
      continue;
    }
    const contentParts: Groq.Chat.ChatCompletionContentPart[] = [];
    for (const part of parts) {
      if (part.text !== undefined) contentParts.push({ type: "text", text: part.text });
      else if (part.inlineData?.mimeType?.startsWith("image/")) {
        contentParts.push({
          type: "image_url",
          image_url: { url: `data:${part.inlineData.mimeType};base64,${part.inlineData.data}` },
        });
      }
    }
    if (contentParts.length > 0 && role === "user") {
      messages.push({ role: "user", content: contentParts });
    } else if (contentParts.length > 0) {
      messages.push({
        role: "assistant",
        content: contentParts.filter(p => p.type === "text").map(p => (p as any).text).join("\n"),
      });
    }
  }
  return messages;
}

function toGroqParams(generationConfig: any): Record<string, any> {
  if (!generationConfig) return {};
  const p: any = {};
  if (generationConfig.temperature !== undefined) p.temperature = generationConfig.temperature;
  if (generationConfig.maxOutputTokens !== undefined) p.max_tokens = generationConfig.maxOutputTokens;
  if (generationConfig.topP !== undefined) p.top_p = generationConfig.topP;
  if (generationConfig.responseMimeType === "application/json") p.response_format = { type: "json_object" };
  return p;
}

// Strip HTML tags and control/non-printable characters, and cap length, on any
// free-text field a user submits before it's stored or echoed back by the API.
// React already escapes everything it renders, but this keeps the stored data
// itself clean regardless of where else it might end up (emails, logs, exports...).
function sanitizeText(input: unknown, maxLen = 200): string {
  if (typeof input !== "string") return "";
  let noControlChars = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code < 32 || code === 127) continue; // skip control/non-printable characters
    noControlChars += input[i];
  }
  return noControlChars
    .replace(/<[^>]*>/g, "") // strip tags
    .trim()
    .slice(0, maxLen);
}

// Every upload is checked against both of these before it's processed or stored.
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15MB — generous for a lesson PDF, not for abuse
const PDF_MAGIC = Buffer.from("%PDF");

function isPdfBuffer(buffer: Buffer): boolean {
  return buffer.length > PDF_MAGIC.length && buffer.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);
}

// pdf.js needs its own font tables to map glyph ids back to Unicode. Without them a
// PDF that relies on the standard fonts decodes č/ć/š/đ/ž as placeholder "n" — which
// is exactly how "Nemačke" used to reach the AI as "Nema n ke".
const PDFJS_DIR = path.dirname(_require.resolve("pdfjs-dist/package.json"));
function pdfjsAssetUrl(folder: string): string {
  return `file:///${path.join(PDFJS_DIR, folder).replace(/\\/g, "/")}/`;
}

async function extractPdfText(buffer: Buffer): Promise<string> {
  const doc = await (pdfjsLib as any).getDocument({
    data: new Uint8Array(buffer),
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: false,
    standardFontDataUrl: pdfjsAssetUrl("standard_fonts"),
    cMapUrl: pdfjsAssetUrl("cmaps"),
    cMapPacked: true,
  }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const text = content.items.map((item: any) => item.str ?? "").join(" ");
    pages.push(text.replace(/[ \t]+/g, " ").trim());
  }
  return pages.join("\n").trim();
}

const app = express();

app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") { res.sendStatus(200); return; }
  next();
});

app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));

// ── Auth helpers ───────────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function publicUser(user: User) {
  return { id: user.id, email: user.email, displayName: user.display_name };
}

function bearerToken(req: express.Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.toLowerCase().startsWith("bearer ")) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

function requireUser(req: express.Request, res: express.Response): User | null {
  const token = bearerToken(req);
  const user = token ? getUserByToken(token) : null;
  if (!user) {
    res.status(401).json({ error: "Nisi prijavljen." });
    return null;
  }
  return user;
}

// ── Auth endpoints ─────────────────────────────────────────────────────────

app.post("/api/auth/register", (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  const displayName = sanitizeText(req.body?.displayName, 40) || email.split("@")[0];

  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Neispravan email." });
  if (password.length < 6) return res.status(400).json({ error: "Lozinka mora imati bar 6 karaktera." });
  if (findUserByEmail(email)) return res.status(409).json({ error: "Korisnik sa tim emailom već postoji." });

  const user = createUser(email, displayName, password);
  const session = createSession(user.id);
  res.status(201).json({ user: publicUser(user), token: session.token });
});

app.post("/api/auth/login", (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  const user = verifyCredentials(email, password);
  if (!user) return res.status(401).json({ error: "Email ili lozinka nisu ispravni." });

  const session = createSession(user.id);
  res.json({ user: publicUser(user), token: session.token });
});

app.get("/api/auth/me", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  res.json({ user: publicUser(user) });
});

app.post("/api/auth/logout", (req, res) => {
  const token = bearerToken(req);
  if (token) deleteSession(token);
  res.json({ ok: true });
});

// ── User stats (cloud sync replacement) ────────────────────────────────────

app.get("/api/user-stats/top", (req, res) => {
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? "50"), 10) || 50, 1), 100);
  res.json(topUsers(limit));
});

app.get("/api/user-stats/:userId", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (req.params.userId !== user.id) return res.status(403).json({ error: "Zabranjen pristup." });
  const stats = getUserStats(user.id);
  if (!stats) return res.status(404).json({ error: "Nema sačuvanih podataka." });
  res.json(stats);
});

app.post("/api/user-stats", (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const body = req.body ?? {};

  const iqPoints = Number(body.iq_points);
  const studentLevel = Number(body.student_level);
  const unlocked = Array.isArray(body.unlocked_students)
    ? body.unlocked_students.map((id: unknown) => sanitizeText(id, 40)).filter(Boolean).slice(0, 50)
    : ["marko"];
  const history = Array.isArray(body.history) ? body.history.slice(0, 200) : [];

  const row = upsertUserStats({
    user_id: user.id,
    username: sanitizeText(body.username, 40) || user.display_name,
    iq_points: Number.isFinite(iqPoints) ? Math.max(0, Math.floor(iqPoints)) : 60,
    student_level: Number.isFinite(studentLevel) ? Math.max(1, Math.floor(studentLevel)) : 1,
    unlocked_students: unlocked.length > 0 ? unlocked : ["marko"],
    active_student_id: sanitizeText(body.active_student_id, 40) || "marko",
    history,
  });

  res.json(row);
});

// ── AI proxy ───────────────────────────────────────────────────────────────

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    ai: Boolean(groqClient),
    localAi: true,
    // The free Google voice means speech works in both languages even with no TTS key.
    ttsEnglish: true,
    ttsSerbian: true,
    ttsProvider: GEMINI_API_KEY ? "gemini" : "translate",
    ttsFallback: "translate",
    storage: "local",
  });
});

// Groq's catalog has no vision model on this account, so images can only work when a
// vision-capable model is configured explicitly. Better an honest 422 than a reply
// invented from a picture the model never saw.
const VISION_MODEL = process.env.GROQ_VISION_MODEL?.trim() ?? "";

// The game asks for plain text (no Markdown), but models still slip bold/headings in.
function toPlainText(input: string): string {
  return input
    .replace(/```[a-z]*\s*/gi, "")
    .replace(/\*\*|__/g, "")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/\*/g, "")
    .replace(/`/g, "")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]*/gm, "")
    .replace(/^[ \t]*\*[ \t]+/gm, "- ")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

app.post("/api/ai/generate", async (req, res) => {
  const { contents, systemInstruction, generationConfig } = req.body;
  const hasImage = containsImage(contents);
  const wantsJson = generationConfig?.responseMimeType === "application/json";

  // Without a cloud key every AI call is answered by the offline engine, so the game
  // still works end to end. The only thing it can't do is read text out of images.
  const localAnswer = () => generateLocalContent({ contents, systemInstruction, generationConfig });

  if (hasImage && !VISION_MODEL) {
    return res.status(422).json({
      error: "Čitanje teksta sa slike nije podržano. Sačuvaj lekciju kao PDF ili nalepi tekst.",
    });
  }

  if (!groqClient) {
    if (hasImage) {
      return res.status(422).json({
        error: "Čitanje teksta sa slike radi samo uz GROQ_API_KEY. Sačuvaj fajl kao PDF ili nalepi tekst.",
      });
    }
    return res.json({ text: localAnswer(), local: true });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);

  const sendError = (status: number, message: string) => {
    if (res.headersSent) return;
    try { res.status(status).json({ error: message }); } catch (_) {}
  };

  try {
    const messages = toGroqMessages(contents, systemInstruction);
    const completion = await groqClient.chat.completions.create(
      { model: hasImage ? VISION_MODEL : MODEL, messages, ...toGroqParams(generationConfig) },
      { signal: controller.signal }
    );
    clearTimeout(timer);
    const raw = completion.choices[0]?.message?.content ?? "";
    // JSON answers must stay byte-for-byte parseable; everything else is plain text.
    if (!res.headersSent) res.json({ text: wantsJson ? raw.trim() : toPlainText(raw) });
  } catch (error: any) {
    clearTimeout(timer);
    console.error("AI Error:", error.message);
    if (res.headersSent) return;
    if (hasImage) {
      // Never answer a picture with an invented lesson.
      return sendError(502, "Model nije uspeo da pročita sliku. Sačuvaj lekciju kao PDF ili nalepi tekst.");
    }
    // A quota or network failure shouldn't end the lesson — answer offline instead.
    try {
      res.json({ text: localAnswer(), local: true });
    } catch (_) {
      sendError(500, error.message ?? "AI request failed");
    }
  }
});

// ── Gemini TTS ─────────────────────────────────────────────────────────────
// Preferred voice provider: one Gemini voice per character, and the model speaks
// whatever language the text is written in (Serbian and English both covered).
const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim() ?? "";
// Flash-Lite is the free-tier workhorse: same voices as the full model, but the full one
// allows only 3 requests/minute on the free tier — far too few for a talking lesson.
const GEMINI_TTS_MODEL = process.env.GEMINI_TTS_MODEL?.trim() || "gemini-3.8-flash-lite-tts";
const GEMINI_TTS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

// The free tier allows only 3 requests/minute per model. Rotating across the TTS models
// (each has its own quota) gives a lesson roughly 4x the headroom, and every model uses
// the same voice names, so each character keeps its voice.
// Only the 3.8 models are used: the older previews reject WAV audio and their free tier
// is capped at 10 requests/day too, so falling back straight to the free Google voice
// starts speech sooner than trying them first.
const GEMINI_TTS_MODELS = [...new Set([GEMINI_TTS_MODEL])];
// Only the 3.8 models accept speech_metadata; the older ones reject the request outright.
const geminiSupportsStyle = (model: string) => model.startsWith("gemini-3.8");

// Repeated lines (greetings, "nastavi") cost nothing, and a 429 benches only that model
// for a while instead of failing every later message.
const TTS_CACHE = new Map<string, string>();
const TTS_CACHE_LIMIT = 200;
const TTS_CACHE_FILE = path.join(DATA_DIR, "tts-cache.json");

// Gemini's free tier only allows 10 lines per day, so every line it does produce is
// written to disk and reused forever — restarting the app no longer throws it away.
function loadTtsCache() {
  try {
    const stored = JSON.parse(fs.readFileSync(TTS_CACHE_FILE, "utf8")) as Record<string, string>;
    for (const [key, value] of Object.entries(stored)) TTS_CACHE.set(key, value);
  } catch {
    // first run: no cache yet
  }
}

let ttsCacheSaveTimer: NodeJS.Timeout | null = null;
function saveTtsCacheSoon() {
  if (ttsCacheSaveTimer) return;
  ttsCacheSaveTimer = setTimeout(() => {
    ttsCacheSaveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(TTS_CACHE_FILE, JSON.stringify(Object.fromEntries(TTS_CACHE)));
    } catch (error) {
      console.error("TTS cache save failed:", error);
    }
  }, 1500);
}

loadTtsCache();
const geminiModelBlockedUntil = new Map<string, number>();

const GEMINI_VOICES: Record<string, { voice: string; style: string }> = {
  professor:      { voice: "Sadaltager", style: "warm, clear and encouraging teacher" },
  "professor-en": { voice: "Sadaltager", style: "warm, clear and encouraging teacher" },
  marko:          { voice: "Puck",  style: "curious, cheerful young student" },
  stefan:         { voice: "Fenrir", style: "energetic, friendly and casual" },
  jovana:         { voice: "Leda",  style: "warm, dreamy and artistic" },
  viktor:         { voice: "Iapetus", style: "precise, serious and calm" },
  vuk:            { voice: "Orus",  style: "confident, articulate and a little arrogant" },
  // legacy ids still sent by cached bundles
  nova:           { voice: "Puck",  style: "curious, cheerful young student" },
  shimmer:        { voice: "Leda",  style: "warm, dreamy and artistic" },
  onyx:           { voice: "Iapetus", style: "precise, serious and calm" },
  fable:          { voice: "Orus",  style: "confident, articulate and a little arrogant" },
};
const GEMINI_DEFAULT_VOICE = { voice: "Puck", style: "friendly student" };

function geminiAudioFrom(json: any): string | null {
  const direct = json?.output_audio?.data ?? json?.outputAudio?.data;
  if (typeof direct === "string" && direct.length > 0) return direct;
  const blocks = (json?.steps ?? []).flatMap((step: any) => step?.content ?? []);
  const audio = blocks.find((block: any) => block?.type === "audio" && block?.data);
  return audio?.data ?? null;
}

async function geminiTTS(text: string, voiceId: string): Promise<Buffer> {
  const chosen = GEMINI_VOICES[voiceId] ?? GEMINI_DEFAULT_VOICE;
  const cacheKey = `${chosen.voice}|${chosen.style}|${text}`;
  const cached = TTS_CACHE.get(cacheKey);
  if (cached) return Buffer.from(cached, "base64");

  const models = GEMINI_TTS_MODELS.filter(model => (geminiModelBlockedUntil.get(model) ?? 0) <= Date.now());
  if (models.length === 0) throw new Error("Gemini TTS free quota exhausted for this minute");

  let lastError: Error | null = null;
  for (const model of models) {
    const styled = geminiSupportsStyle(model);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch(GEMINI_TTS_URL, {
        method: "POST",
        headers: { "x-goog-api-key": GEMINI_API_KEY, "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          input: [{
            type: "user_input",
            content: [{
              type: "text",
              text,
              ...(styled ? { annotations: [{ type: "speech_metadata", style: chosen.style }] } : {}),
            }],
          }],
          response_format: { type: "audio", mime_type: "audio/wav" },
          generation_config: { speech_config: [{ voice: chosen.voice }] },
        }),
      });
      if (!response.ok) {
        const detail = await response.text();
        if (response.status === 429) {
          // Free-tier limits are both per-minute ("retry in 40s") and per-day ("9h53m").
          const h = Number(detail.match(/(\d+)h/)?.[1] ?? 0);
          const m = Number(detail.match(/(\d+)m/)?.[1] ?? 0);
          const s = Number(detail.match(/(\d+)s/)?.[1] ?? 0);
          const waitMs = (h * 3600 + m * 60 + s) * 1000 || 30_000;
          geminiModelBlockedUntil.set(model, Date.now() + Math.min(Math.max(waitMs, 5_000), 24 * 3600 * 1000));
        }
        lastError = new Error(`Gemini TTS ${response.status} (${model}): ${detail.slice(0, 160)}`);
        continue;
      }
      const audio = geminiAudioFrom(await response.json());
      if (!audio) {
        lastError = new Error(`Gemini TTS returned no audio (${model})`);
        continue;
      }
      if (TTS_CACHE.size >= TTS_CACHE_LIMIT) {
        const oldest = TTS_CACHE.keys().next().value;
        if (oldest) TTS_CACHE.delete(oldest);
      }
      TTS_CACHE.set(cacheKey, audio);
      saveTtsCacheSoon();
      return Buffer.from(audio, "base64");
    } catch (error: any) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError ?? new Error("Gemini TTS failed");
}

// ── Google Translate TTS ───────────────────────────────────────────────────
// Free, no key, native Serbian and English, and it answers in well under a second.
// It only accepts ~180 characters per request, so long lines are split by sentence.
const TRANSLATE_TTS_LIMIT = 170;

function splitForSpeech(text: string, max = TRANSLATE_TTS_LIMIT): string[] {
  const sentences = text.match(/[^.!?]+[.!?]*/g) ?? [text];
  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    const piece = sentence.trim();
    if (!piece) continue;
    if (piece.length > max) {
      if (current.trim()) { chunks.push(current.trim()); current = ""; }
      for (let i = 0; i < piece.length; i += max) {
        const slice = piece.slice(i, i + max).trim();
        if (slice) chunks.push(slice);
      }
      continue;
    }
    if ((current + " " + piece).trim().length > max) {
      if (current.trim()) chunks.push(current.trim());
      current = piece;
    } else {
      current = (current + " " + piece).trim();
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

const TRANSLATE_CACHE = new Map<string, string>();
const TRANSLATE_CACHE_LIMIT = 120;

async function translateChunk(chunk: string, target: string): Promise<Buffer> {
  const cacheKey = `${target}|${chunk}`;
  const cached = TRANSLATE_CACHE.get(cacheKey);
  if (cached) return Buffer.from(cached, "base64");

  const url = "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob" +
    `&tl=${target}&q=${encodeURIComponent(chunk)}`;
  const response = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0", Referer: "https://translate.google.com/" },
  });
  if (!response.ok) throw new Error(`Translate TTS ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());

  if (TRANSLATE_CACHE.size >= TRANSLATE_CACHE_LIMIT) {
    const oldest = TRANSLATE_CACHE.keys().next().value;
    if (oldest) TRANSLATE_CACHE.delete(oldest);
  }
  TRANSLATE_CACHE.set(cacheKey, buffer.toString("base64"));
  return buffer;
}

async function translateTTS(text: string, lang: string): Promise<Buffer[]> {
  const target = lang === "sr" ? "sr" : "en";
  const clips: Buffer[] = [];
  for (const chunk of splitForSpeech(text)) clips.push(await translateChunk(chunk, target));
  if (clips.length === 0) throw new Error("Translate TTS: empty text");
  return clips;
}

// Maps the app's voice IDs (used in students.ts) → Groq Orpheus voice names.
// Orpheus TTS is English-only. Serbian is routed to Azure Speech instead (see azureTTS below).
const ORPHEUS_VOICE_MAP: Record<string, string> = {
  nova:           "hannah", // soft female      (Marko)
  echo:           "troy",   // deep male        (Stefan)
  shimmer:        "hannah", // warm female      (Jovana)
  onyx:           "austin", // articulate male  (Viktor)
  fable:          "troy",   // deep voice       (Vuk)
  "professor-en": "troy",
};

// Azure AI Speech only offers one Serbian neural voice, so every character shares it.
const AZURE_SR_VOICE = "sr-RS-SreckoNeural";

function truncateAtSentence(text: string, maxChars = 600): string {
  if (text.length <= maxChars) return text;
  const chunk = text.slice(0, maxChars);
  const last = Math.max(chunk.lastIndexOf('.'), chunk.lastIndexOf('!'), chunk.lastIndexOf('?'));
  return last > maxChars * 0.4 ? chunk.slice(0, last + 1) : chunk;
}

function escapeSsml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function azureTTS(text: string): Promise<Buffer> {
  const ssml = `<speak version="1.0" xml:lang="sr-RS"><voice xml:lang="sr-RS" name="${AZURE_SR_VOICE}">${escapeSsml(text)}</voice></speak>`;
  const response = await fetch(
    `https://${process.env.AZURE_SPEECH_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`,
    {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": process.env.AZURE_SPEECH_KEY!,
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
      },
      body: ssml,
    }
  );
  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Azure TTS ${response.status}: ${errText}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

// Streams the line as newline-delimited JSON so the client can start speaking after
// the first sentence (~0.5–0.8s) instead of waiting for the whole answer.
app.post("/api/tts/stream", async (req, res) => {
  const { text, voice, lang } = req.body;
  if (!text) return res.status(400).json({ error: "Missing text." });
  const input = truncateAtSentence(text);

  res.setHeader("Content-Type", "application/x-ndjson");
  res.setHeader("Cache-Control", "no-store");
  res.flushHeaders?.();
  let sent = false;

  if (GEMINI_API_KEY) {
    try {
      const buffer = await geminiTTS(input, String(voice ?? ""));
      res.write(JSON.stringify({ audio: buffer.toString("base64"), provider: "gemini" }) + "\n");
      return res.end();
    } catch (error: any) {
      console.error("Gemini TTS Error:", error.message);
    }
  }

  try {
    const target = lang === "sr" ? "sr" : "en";
    for (const chunk of splitForSpeech(input)) {
      const buffer = await translateChunk(chunk, target);
      res.write(JSON.stringify({ audio: buffer.toString("base64"), provider: "translate" }) + "\n");
      sent = true;
    }
    if (sent) return res.end();
  } catch (error: any) {
    console.error("Translate TTS Error:", error.message);
    if (sent) return res.end();
  }

  // Let the client fall back to the browser voice.
  return res.status(501).json({ error: "No TTS service available" });
});

app.post("/api/tts", async (req, res) => {
  const { text, voice, lang } = req.body;
  if (!text) return res.status(400).json({ error: "Missing text." });
  const input = truncateAtSentence(text);

  // Gemini first: it covers both languages with one voice per character.
  if (GEMINI_API_KEY) {
    try {
      const buffer = await geminiTTS(input, String(voice ?? ""));
      return res.json({ audio: buffer.toString("base64"), provider: "gemini" });
    } catch (error: any) {
      console.error("Gemini TTS Error:", error.message);
      // fall through to the free Google voice, then Azure/Groq, then the browser voice
    }
  }

  // Free fallback: fast, no key, works in both languages. Long lines arrive as clips.
  try {
    const clips = await translateTTS(input, String(lang ?? "sr"));
    return res.json({
      audio: clips[0].toString("base64"),
      clips: clips.map(clip => clip.toString("base64")),
      provider: "translate",
    });
  } catch (error: any) {
    console.error("Translate TTS Error:", error.message);
  }

  // Serbian → Azure Speech (Groq/Orpheus has no Serbian voice).
  if (lang === "sr") {
    if (!process.env.AZURE_SPEECH_KEY || !process.env.AZURE_SPEECH_REGION) {
      return res.status(501).json({ error: "No Serbian TTS service configured. Add AZURE_SPEECH_KEY and AZURE_SPEECH_REGION to .env" });
    }
    try {
      const buffer = await azureTTS(input);
      return res.json({ audio: buffer.toString("base64") });
    } catch (error: any) {
      console.error("Azure TTS Error:", error.message);
      return res.status(500).json({ error: error.message });
    }
  }

  // English → Groq Orpheus.
  if (!groqClient) {
    return res.status(501).json({ error: "No TTS service configured. Add GROQ_API_KEY to .env" });
  }

  const orpheusVoice = ORPHEUS_VOICE_MAP[voice] ?? ORPHEUS_VOICE_MAP.nova;

  try {
    const speech = await groqClient.audio.speech.create({
      model: TTS_MODEL,
      voice: orpheusVoice,
      input,
      response_format: "wav",
    });
    const buffer = Buffer.from(await speech.arrayBuffer());
    return res.json({ audio: buffer.toString("base64") });
  } catch (error: any) {
    console.error("TTS Error:", error.message);
    return res.status(500).json({ error: error.message });
  }
});

// ── PDF / content library ──────────────────────────────────────────────────

app.post("/api/extract-pdf", async (req, res) => {
  const { base64Data } = req.body;
  if (!base64Data) return res.status(400).json({ error: "Missing base64Data." });

  let buffer: Buffer;
  try {
    buffer = Buffer.from(base64Data, "base64");
  } catch {
    return res.status(400).json({ error: "Nevažeći fajl (neispravan base64)." });
  }
  if (buffer.length === 0) return res.status(400).json({ error: "Fajl je prazan." });
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return res.status(413).json({ error: `Fajl je previše veliki (max ${MAX_UPLOAD_BYTES / 1024 / 1024}MB).` });
  }
  if (!isPdfBuffer(buffer)) {
    return res.status(400).json({ error: "Fajl nije validan PDF." });
  }

  try {
    const text = await extractPdfText(buffer);
    res.json({ text });
  } catch (error: any) {
    console.error("PDF extract error:", error.message);
    res.status(500).json({ error: "Nije moguće pročitati PDF. Probaj drugi fajl." });
  }
});

app.get("/api/content-pdfs", (_req, res) => {
  try {
    const files = fs.readdirSync(CONTENT_DIR).filter(f => f.toLowerCase().endsWith(".pdf"));
    const items = files.map(f => ({
      filename: f,
      name: f.replace(/\.pdf$/i, "").replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()),
    }));
    res.json(items);
  } catch {
    res.json([]);
  }
});

app.get("/api/content-pdfs/:filename", async (req, res) => {
  const safeFilename = path.basename(req.params.filename);
  const fullPath = path.join(CONTENT_DIR, safeFilename);
  if (!safeFilename.toLowerCase().endsWith(".pdf") || !fullPath.startsWith(CONTENT_DIR)) {
    return res.status(400).json({ error: "Nevažeći fajl." });
  }
  try {
    const buffer = fs.readFileSync(fullPath);
    const text = await extractPdfText(buffer);
    res.json({ text });
  } catch (error: any) {
    console.error("Content PDF error:", error.message);
    res.status(500).json({ error: error.message });
  }
});

// ── Leaderboard ────────────────────────────────────────────────────────────

app.get("/api/leaderboard", (_req, res) => {
  res.json(leaderboardTop(20));
});

app.post("/api/leaderboard/upsert", (req, res) => {
  const username = sanitizeText(req.body?.username, 50);
  const score = Number(req.body?.score);
  if (!username || !Number.isFinite(score)) {
    return res.status(400).json({ error: "Missing username or score." });
  }
  upsertLeaderboard(username, Math.max(0, Math.floor(score)));
  res.json({ ok: true });
});

// ── Documents library (local disk instead of Supabase storage) ─────────────

app.get("/api/documents", (_req, res) => {
  res.json(listDocuments());
});

app.post("/api/documents/upload", async (req, res) => {
  const name = sanitizeText(req.body?.name, 150);
  const subject = sanitizeText(req.body?.subject, 100);
  const { base64Data, mimeType } = req.body;
  if (!name || !base64Data || !mimeType) {
    return res.status(400).json({ error: "Nedostaju podaci." });
  }

  // Only PDFs are accepted here — checked by declared type AND by the file's own
  // magic bytes, so a mislabeled/renamed file can't slip through.
  if (mimeType !== "application/pdf") {
    return res.status(400).json({ error: "Samo PDF fajlovi su dozvoljeni." });
  }

  let fileBuffer: Buffer;
  try {
    fileBuffer = Buffer.from(base64Data, "base64");
  } catch {
    return res.status(400).json({ error: "Nevažeći fajl (neispravan base64)." });
  }
  if (fileBuffer.length === 0) return res.status(400).json({ error: "Fajl je prazan." });
  if (fileBuffer.length > MAX_UPLOAD_BYTES) {
    return res.status(413).json({ error: `Fajl je previše veliki (max ${MAX_UPLOAD_BYTES / 1024 / 1024}MB).` });
  }
  if (!isPdfBuffer(fileBuffer)) {
    return res.status(400).json({ error: "Fajl nije validan PDF." });
  }

  try {
    const extractedText = await extractPdfText(fileBuffer);
    const storagePath = `${Date.now()}_${name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    // The file is written under backend/data/uploads and only ever read back by this
    // server — never served as a static/executable path, so uploads can't be executed.
    saveUpload(storagePath, fileBuffer);
    const row = addDocument({
      name,
      subject: subject || "Opšte",
      storagePath,
      extractedText,
      fileSize: fileBuffer.length,
    });
    res.json(row);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/documents/:id/load", async (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: "Dokument nije pronađen." });
  if (doc.extracted_text) return res.json({ text: doc.extracted_text });
  try {
    const extractedText = await extractPdfText(readUpload(doc.storage_path));
    updateDocumentText(doc.id, extractedText);
    res.json({ text: extractedText });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

if (process.env.NODE_ENV === "production") {
  const distPath = path.resolve(__dirname, "../frontend/dist");
  app.use(express.static(distPath));
  app.get("*", (_req, res) => res.sendFile(path.join(distPath, "index.html")));
}

const PORT = parseInt(process.env.PORT || "3001");
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Backend running on http://localhost:${PORT} — model: ${MODEL}`);
});

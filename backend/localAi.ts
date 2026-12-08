// Offline stand-in for the Groq model.
//
// The whole game must work with no API key, so every AI call gets a deterministic
// local answer built from the lesson text and the lecture transcript: persona chat,
// professor lessons, the 8-question exam and the pedagogical report. When a Groq key
// IS configured, the real model is used and this only kicks in as a fallback.

type Lang = "sr" | "en";
type Persona = "marko" | "stefan" | "jovana" | "viktor" | "vuk";

export interface LocalAiPart {
  text?: string;
  inlineData?: { mimeType?: string; data?: string };
}

export interface LocalAiContent {
  role?: string;
  parts?: LocalAiPart[];
}

export interface LocalAiInput {
  systemInstruction?: string;
  contents?: LocalAiContent[];
  generationConfig?: unknown;
}

interface ExamQuestion {
  q: string;
  options: string[];
  correctIndex: number;
}

const SR_STOPWORDS = new Set(
  (
    "i u na za od do je su se da ne li a ali pa te to ti ja mi vi on ona ono kao koji koja koje " +
    "šta sta kako zato jer ako kada bi bio bila bilo biti ima imaju nije nisu samo još jos već vec " +
    "može moze mogu treba ovaj ova ovo taj ta to sve svi svoj svoja svoje preko između izmedju posle " +
    "prije pre njih njega njoj nama vama sebe time tim tog tom ove ovi oni one zato što sto kroz pod nad " +
    "jer dok gde gdje kada čak cak vrlo jako mnogo malo više vise manje ovde tada sada"
  ).split(/\s+/)
);

const EN_STOPWORDS = new Set(
  (
    "the and for that with this from have has had were was are you your they their them then than " +
    "into over under about after before when what which who whom whose why how all any both each few " +
    "more most other some such only own same too very can will just should would could does did doing " +
    "been being because while where there here also than its it's i'm don't doesn't isn't"
  ).split(/\s+/)
);

// ── Text helpers ───────────────────────────────────────────────────────────

function flattenContents(contents: LocalAiContent[]): string {
  return contents
    .map(block => (block.parts ?? []).map(part => part.text ?? "").join("\n"))
    .join("\n");
}

function lastUserMessage(contents: LocalAiContent[]): string {
  for (let i = contents.length - 1; i >= 0; i--) {
    if (contents[i].role === "user") {
      return (contents[i].parts ?? []).map(part => part.text ?? "").join(" ").trim();
    }
  }
  return "";
}

function modelTurns(contents: LocalAiContent[]): number {
  return contents.filter(block => block.role === "model" || block.role === "assistant").length;
}

export function containsImage(contents: unknown): boolean {
  if (!Array.isArray(contents)) return false;
  return contents.some((block: any) =>
    Array.isArray(block?.parts) && block.parts.some((part: any) => Boolean(part?.inlineData))
  );
}

function cleanText(input: string): string {
  return input
    .replace(/\r/g, " ")
    .replace(/[*_#>]+/g, " ")
    .replace(/->|=>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitSentences(text: string): string[] {
  return cleanText(text)
    .split(/(?<=[.!?])\s+(?=[A-ZŠĐČĆŽ0-9„"(])/u)
    .map(sentence => sentence.trim())
    .filter(sentence => sentence.length > 0);
}

function firstWords(text: string, count: number): string {
  return text.split(/\s+/).slice(0, count).join(" ").replace(/[.,;:!?]+$/, "");
}

function truncateAt(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (lastStop > max * 0.5) return cut.slice(0, lastStop + 1).trim();
  return `${cut.trim()}…`;
}

function keywords(text: string, lang: Lang, limit = 8): string[] {
  const stopwords = lang === "sr" ? SR_STOPWORDS : EN_STOPWORDS;
  const counts = new Map<string, number>();
  for (const raw of text.toLowerCase().split(/[^a-zšđčćžA-ZŠĐČĆŽ0-9]+/u)) {
    const word = raw.trim();
    if (word.length < 4 || stopwords.has(word)) continue;
    if (/^\d+$/.test(word)) continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .map(([word]) => word)
    .slice(0, limit);
}

const TERM_RE = /\b[A-ZŠĐČĆŽ][a-zšđčćž]{3,}\b/g;

function collectTerms(text: string, limit = 30): string[] {
  const counts = new Map<string, number>();
  for (const match of text.matchAll(TERM_RE)) {
    const term = match[0];
    // Skip heading-style ALL CAPS words (e.g. "ISTORIJA") — they're not usable as terms.
    if (term.length > 3 && term === term.toUpperCase()) continue;
    counts.set(term, (counts.get(term) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .map(([term]) => term)
    .slice(0, limit);
}

// Drops ALL CAPS heading lines so they don't get glued onto the first sentence.
function dropHeadings(text: string): string {
  return text
    .split(/\n+/)
    .filter(line => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      const letters = trimmed.replace(/[^\p{L}]/gu, "");
      return letters.length === 0 || trimmed !== trimmed.toUpperCase();
    })
    .join("\n");
}

function extractQuotedBlock(text: string): string {
  const match = text.match(/"""([\s\S]*?)"""/);
  return match ? match[1].trim() : "";
}

function shuffleWithSeed<T>(items: T[], seed: number): T[] {
  const result = [...items];
  let state = Math.abs(seed) % 2147483647 || 1;
  for (let i = result.length - 1; i > 0; i--) {
    state = (state * 16807) % 2147483647;
    const j = state % (i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

// ── Mode detection ─────────────────────────────────────────────────────────

function detectLang(raw: string): Lang {
  return /\bENGLISH\b/.test(raw) || /\bin English\b/i.test(raw) ? "en" : "sr";
}

function isExamRequest(raw: string): boolean {
  const wantsJson = /ISKLJUČIVO validan JSON|ONLY valid JSON/i.test(raw);
  const hasLesson = /TEKST LEKCIJE|LESSON TEXT/i.test(raw);
  return wantsJson && hasLesson;
}

function isAnalyticsRequest(raw: string): boolean {
  return /Analiziraj sesiju predavanja/i.test(raw) || /"goodPoints"/i.test(raw);
}

function isProfessorRequest(systemInstruction: string): boolean {
  return /Ti si PROFESOR/i.test(systemInstruction) || /\bYou are (the )?PROFESSOR/i.test(systemInstruction);
}

function detectPersona(systemInstruction: string): Persona {
  if (/\bJOVANA\b/i.test(systemInstruction)) return "jovana";
  if (/\bVIKTOR\b/i.test(systemInstruction)) return "viktor";
  if (/\bVUK\b|\bWolf\b/i.test(systemInstruction)) return "vuk";
  if (/\bSTEFAN\b/i.test(systemInstruction)) return "stefan";
  return "marko";
}

function detectDifficulty(systemInstruction: string): "easy" | "medium" | "hard" | "extreme" {
  const match = systemInstruction.match(/Težina razumevanja je:\s*(Easy|Medium|Hard|Extreme)/i);
  if (!match) return "medium";
  return match[1].toLowerCase() as "easy" | "medium" | "hard" | "extreme";
}

// ── Teaching mode: the AI student answers the professor ────────────────────

const DIFFICULTY_BASE: Record<string, number> = { easy: 22, medium: 38, hard: 54, extreme: 66 };

function measureExplanation(text: string): { confusion: number; words: number } {
  const words = text.split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  if (wordCount === 0) return { confusion: 55, words: 0 };

  const longWords = words.filter(word => word.replace(/[^\p{L}]/gu, "").length >= 9).length;
  const jargonRatio = longWords / wordCount;
  const analogies = (text.match(/\b(kao|poput|zamisli|zamisli|na primer|primer|like|imagine|for example|example)\b/gi) ?? []).length;
  const simpleMarkers = (text.match(/\b(znači|znaci|dakle|prosto|jednostavno|so|means|simply)\b/gi) ?? []).length;

  let score =
    DIFFICULTY_BASE.medium +
    jargonRatio * 80 +
    (wordCount < 10 ? 18 : 0) +
    (wordCount >= 30 ? -6 : 0) -
    analogies * 9 -
    simpleMarkers * 4;

  return { confusion: Math.max(5, Math.min(95, Math.round(score))), words: wordCount };
}

function band(confusion: number): "low" | "mid" | "high" {
  if (confusion < 30) return "low";
  if (confusion < 65) return "mid";
  return "high";
}

function pickTopic(lesson: string, teacherText: string, lang: Lang): string {
  const lessonTerms = collectTerms(lesson, 8);
  // Prefer a singular noun: "Rim" reads better than the demonym "Rimljani" in a sentence.
  const singular = lessonTerms.find(term => !/[iI]$/.test(term));
  if (singular) return singular;
  if (lessonTerms.length > 0) return lessonTerms[0];

  const teacherTerms = collectTerms(teacherText, 4);
  if (teacherTerms.length > 0) return teacherTerms[0];

  const teacherKeywords = keywords(teacherText, lang, 3);
  if (teacherKeywords.length > 0) return teacherKeywords[0];

  return lang === "sr" ? "tema" : "the topic";
}

function studentLine(persona: Persona, level: "low" | "mid" | "high", lang: Lang, topic: string): string {
  if (lang === "en") {
    switch (persona) {
      case "jovana":
        return level === "low"
          ? `Oh, now I can see the picture! ${topic} feels like warm colours on a canvas — everything fits. Which part would be the darkest colour?`
          : level === "mid"
            ? `I feel the idea, but ${topic} is still a blurry painting to me. Can you paint it with a metaphor?`
            : `Honestly, I'm lost. ${topic} looks like a smudged canvas with no composition. Start from the simplest brush stroke?`;
      case "viktor":
        return level === "low"
          ? `Acceptable, but only if the definition is exact. For ${topic} I need the criterion: which condition produces which consequence?`
          : level === "mid"
            ? `This is not rigorous enough. You described ${topic} in words, but gave no definition and no boundaries. Give me the precise formulation.`
            : `Without logical structure I cannot accept anything. ${topic} is undefined and there is no causal chain. Prove it step by step.`;
      case "vuk":
        return level === "low"
          ? `Tolerable, though still secondary-school level. ${topic} deserves an academic formulation — where is the source and the method?`
          : level === "mid"
            ? `This is simplified to the edge of incorrect. ${topic} cannot be explained in three sentences, yet you tried. Be more precise.`
            : `This is intellectually unserious. You reduced ${topic} to a fairy tale. I will not accept it until you show the argument structure.`;
      case "stefan":
        return level === "low"
          ? `Okay, that clicks — ${topic} is like a good pass: simple and it arrives where it should. Who would be the striker in that story?`
          : level === "mid"
            ? `I follow half of it. ${topic} is still offside for me. Can you explain it as a football match?`
            : `This is a red card for clarity. I only understood that ${topic} matters. One simple football analogy, please.`;
      default:
        return level === "low"
          ? `Oh, that makes sense now! So ${topic} isn't scary when you explain it like that. What would happen if ${topic} didn't exist?`
          : level === "mid"
            ? `Hmm, I get part of it. I got a bit lost around ${topic}. Can you explain it like we're talking about football?`
            : `Wait, wait — this is too complicated for me. I only understand that ${topic} is important. Tell me just one most important thing?`;
    }
  }

  switch (persona) {
    case "jovana":
      return level === "low"
        ? `Ooh, sad vidim sliku! Tema ${topic} mi izgleda kao topli tonovi na platnu — sve se slaže. A koji deo bi bio najtamnija boja?`
        : level === "mid"
          ? `Osećam temu, ali mi tema ${topic} još nije jasna kao slika. Možeš li mi to naslikati rečima, kroz metaforu?`
          : `Iskreno, izgubila sam se. Tema ${topic} mi je kao slika bez kompozicije. Kreni od najjednostavnijeg poteza?`;
    case "viktor":
      return level === "low"
        ? `Prihvatam, ali samo ako je definicija precizna. Kod teme ${topic} tražim tačan kriterijum — koji je uslov, a koja posledica?`
        : level === "mid"
          ? `Ovo nije dovoljno rigorozno. Temu ${topic} si opisao rečima, ali bez definicije i bez granica pojma. Daj mi tačnu formulaciju.`
          : `Bez logičke strukture ne mogu ništa da prihvatim. Tema ${topic} nije definisana i nema lanac uzrok-posledica. Dokaži tvrdnju korak po korak.`;
    case "vuk":
      return level === "low"
        ? `Tolerantno, ali još uvek srednjoškolski nivo. Tema ${topic} zaslužuje akademsku formulaciju — gde je izvor i metod?`
        : level === "mid"
          ? `Ovo je pojednostavljeno do granice netačnog. Tema ${topic} ne može stati u tri rečenice, a ti si pokušao. Budi precizniji.`
          : `Ovo je intelektualno neozbiljno. Temu ${topic} si sveo na bajku. Neću ovo prihvatiti dok ne pokažeš strukturu argumenta.`;
    case "stefan":
      return level === "low"
        ? `E, to već ima smisla — tema ${topic} je kao dobar pas: jednostavna i stiže tamo gde treba. Ko bi u toj priči bio napadač?`
        : level === "mid"
          ? `Pratim pola. Tema ${topic} mi je još u ofsajdu. Možeš li mi objasniti kao fudbalsku utakmicu?`
          : `Ovo je crveni karton za jasnoću. Shvatio sam samo da je tema ${topic} važna. Daj mi jednu jednostavnu fudbalsku analogiju.`;
    default:
      return level === "low"
        ? `Aha, sad mi je jasnije! Znači tema ${topic} nije ništa strašno kad se ovako objasni. A šta bi se desilo da toga nema?`
        : level === "mid"
          ? `Hmm, delimično mi je jasno. Kod teme ${topic} sam se malo izgubio. Možeš li mi to objasniti kao da pričamo o fudbalu?`
          : `Čekaj, čekaj — previše mi je komplikovano. Razumem samo da je tema ${topic} važna. Reci mi samo jednu najvažniju stvar?`;
  }
}

function buildStudentReply(
  systemInstruction: string,
  contents: LocalAiContent[],
  lang: Lang
): string {
  const persona = detectPersona(systemInstruction);
  const difficulty = detectDifficulty(systemInstruction);
  const lesson = extractQuotedBlock(systemInstruction);
  const teacherText = lastUserMessage(contents);
  const topic = pickTopic(lesson, teacherText, lang);

  const measured = measureExplanation(teacherText);
  let confusion = Math.round((measured.confusion + DIFFICULTY_BASE[difficulty]) / 2);

  // A question from the professor means the student has to think, not just react.
  if (/\?\s*$/.test(teacherText.trim())) confusion += 5;
  confusion = Math.max(5, Math.min(95, confusion));

  const line = studentLine(persona, band(confusion), lang, topic);
  return `${line} [CONFUSION: ${confusion}]`;
}

// ── Learning mode: the AI professor teaches the player ─────────────────────

function chunkLesson(lesson: string): string[] {
  const sentences = splitSentences(dropHeadings(lesson)).filter(sentence => sentence.length >= 40);
  if (sentences.length === 0) return [];
  const chunks: string[] = [];
  for (let i = 0; i < sentences.length; i += 2) {
    chunks.push(sentences.slice(i, i + 2).join(" "));
  }
  return chunks;
}

function bestMatchingSentence(sentences: string[], questionKeywords: string[]): string | null {
  let best: string | null = null;
  let bestHits = 0;
  for (const sentence of sentences) {
    const lower = sentence.toLowerCase();
    // Serbian inflects heavily (akvedukti / akvedukte), so match on a stem as well.
    const hits = questionKeywords.filter(word => {
      if (lower.includes(word)) return true;
      const stem = word.slice(0, Math.max(4, word.length - 2));
      return stem.length >= 4 && lower.includes(stem);
    }).length;
    if (hits > bestHits) {
      best = sentence;
      bestHits = hits;
    }
  }
  return bestHits > 0 ? best : null;
}

function buildProfessorReply(
  systemInstruction: string,
  contents: LocalAiContent[],
  lang: Lang
): string {
  const lesson = extractQuotedBlock(systemInstruction);
  const question = lastUserMessage(contents);
  const turn = Math.max(0, modelTurns(contents) - 1);
  const chunks = chunkLesson(lesson);

  const openersSr = ["Idemo dalje.", "Da nastavimo.", "Sledeći deo je važan.", "Objašnjavam dalje."];
  const openersEn = ["Let's keep going.", "Next part.", "Here is the important bit.", "Continuing."];

  let body = chunks[turn % Math.max(chunks.length, 1)] ?? "";
  let opener = lang === "sr" ? openersSr[turn % openersSr.length] : openersEn[turn % openersEn.length];

  if (question) {
    const questionKeywords = keywords(question, lang, 6);
    const matched = bestMatchingSentence(chunks.length > 0 ? chunks : splitSentences(lesson), questionKeywords);
    if (matched) {
      body = matched;
      opener = lang === "sr" ? "Dobro pitanje." : "Good question.";
    } else if (chunks.length === 0) {
      body = lang === "sr"
        ? "Prvo uzmi jednu ideju i objasni je svojim rečima, bez stručnih termina. Ako zapneš, uvedi primer iz svakodnevnog života."
        : "Take one idea first and explain it in your own words, without technical terms. If you get stuck, add an everyday example.";
      opener = lang === "sr" ? "Krenimo od osnove." : "Let's start with the basics.";
    }
  }

  if (!body) {
    body = lang === "sr"
      ? "Nema učitanog materijala, pa ćemo raditi opštim primerom. Uzmi pojam, objasni ga u jednoj rečenici i onda dodaj primer."
      : "No lesson material is loaded, so let's use a general example. Pick a concept, explain it in one sentence, then add an example.";
  }

  const source = body;
  const terms = collectTerms(source, 3);
  // "Ključni pojam: X" stays grammatical whatever case the term came in as.
  const bullets = terms.slice(0, 2).map(term =>
    lang === "sr" ? `- Ključni pojam: ${term}` : `- Key term: ${term}`
  );
  if (bullets.length === 0) {
    bullets.push(`- ${firstWords(source, 5)}`);
  }

  const check = turn % 3 === 2
    ? (lang === "sr" ? "Razumeš li do sada?" : "Are you following so far?")
    : "";

  const parts = [opener, truncateAt(body, 520), ...bullets];
  if (check) parts.push(check);
  return truncateAt(parts.join("\n"), 700);
}

// ── Exam generation ────────────────────────────────────────────────────────

function extractExamLesson(raw: string): string {
  const quoted = raw.match(/(?:TEKST LEKCIJE|LESSON TEXT):\s*"([\s\S]*?)"\s*(?:TRANSKRIPT|LECTURE TRANSCRIPT|$)/i);
  if (quoted) return quoted[1];
  return extractQuotedBlock(raw);
}

function extractExamTranscript(raw: string): string {
  const match = raw.match(/(?:TRANSKRIPT PREDAVANJA|LECTURE TRANSCRIPT):\s*([\s\S]*)$/i);
  return match ? match[1] : "";
}

function clipAround(sentence: string, needle: string): string {
  const index = sentence.indexOf(needle);
  if (index === -1 || sentence.length <= 170) return sentence.split(needle).join("[...]");
  const start = Math.max(0, index - 70);
  const end = Math.min(sentence.length, index + needle.length + 70);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < sentence.length ? "…" : "";
  return `${prefix}${sentence.slice(start, end).split(needle).join("[...]")}${suffix}`;
}

function trimOption(option: string): string {
  const cleaned = cleanText(option).replace(/^[-–—•]\s*/, "");
  return truncateAt(cleaned, 64);
}

function makeQuestion(question: string, correct: string, pool: string[], seed: number): ExamQuestion {
  const distractors: string[] = [];
  for (const candidate of shuffleWithSeed(pool, seed + 13)) {
    if (distractors.length === 3) break;
    const trimmed = trimOption(candidate);
    if (!trimmed || trimmed === trimOption(correct)) continue;
    if (distractors.includes(trimmed)) continue;
    distractors.push(trimmed);
  }
  while (distractors.length < 3) {
    distractors.push(`— ${distractors.length + 1}`);
  }

  const raw = [trimOption(correct), ...distractors];
  const order = shuffleWithSeed([0, 1, 2, 3], seed + 7);
  return {
    q: truncateAt(cleanText(question), 150),
    options: order.map(index => raw[index]),
    correctIndex: order.indexOf(0),
  };
}

function numericDistractors(number: string, pool: string[]): string[] {
  const value = Number(number);
  const nearby = Number.isFinite(value)
    ? [value - 1, value + 5, Math.max(1, value - 12)].map(candidate => String(Math.round(candidate)))
    : [];
  return [...new Set([...nearby, ...pool])].filter(candidate => candidate !== number);
}

function buildExam(raw: string, lang: Lang): string {
  const lesson = extractExamLesson(raw);
  const transcript = extractExamTranscript(raw);
  const sourceText = cleanText(dropHeadings(`${lesson}\n${transcript}`));
  const sentences = splitSentences(sourceText).filter(sentence => sentence.length >= 45);
  const terms = collectTerms(sourceText, 30);
  const numbers = sourceText.match(/\b\d{2,4}\b/g) ?? [];

  const questions: ExamQuestion[] = [];
  const usedSentences = new Set<string>();

  // 1) Questions about a concrete number/year mentioned in the material.
  for (const sentence of sentences) {
    if (questions.length >= 3) break;
    const number = sentence.match(/\b\d{2,4}\b/)?.[0];
    if (!number) continue;
    questions.push(
      makeQuestion(
        lang === "sr" ? `Koji broj nedostaje: „${clipAround(sentence, number)}“?` : `Which number is missing: “${clipAround(sentence, number)}”?`,
        number,
        numericDistractors(number, numbers),
        questions.length
      )
    );
    usedSentences.add(sentence);
  }

  // 2) Fill-in-the-blank questions for key terms.
  for (const sentence of sentences) {
    if (questions.length >= 8) break;
    if (usedSentences.has(sentence)) continue;
    const term = terms.find(candidate => sentence.includes(candidate));
    if (!term) continue;
    const others = terms.filter(candidate => candidate !== term);
    if (others.length < 3) continue;
    questions.push(
      makeQuestion(
        lang === "sr" ? `Koji pojam nedostaje: „${clipAround(sentence, term)}“?` : `Which term is missing: “${clipAround(sentence, term)}”?`,
        term,
        others,
        questions.length
      )
    );
    usedSentences.add(sentence);
  }

  // 3) If the material is short, ask about the main topic with the remaining terms.
  if (questions.length < 8 && terms.length >= 4) {
    const topic = terms[0];
    questions.push(
      makeQuestion(
        lang === "sr" ? "Koji pojam je centralni za ovu lekciju?" : "Which term is central to this lesson?",
        topic,
        terms.slice(1, 8),
        questions.length
      )
    );
  }

  if (questions.length === 0) {
    const topic = lang === "sr" ? "Tema lekcije" : "Lesson topic";
    questions.push(
      makeQuestion(
        lang === "sr" ? "Šta je glavna tema ove lekcije?" : "What is the main topic of this lesson?",
        topic,
        lang === "sr"
          ? ["Nije poznato", "Nema teme", "Opšte znanje"]
          : ["Unknown", "No topic", "General knowledge"],
        1
      )
    );
  }

  return JSON.stringify(questions.slice(0, 8));
}

// ── Pedagogical analytics ──────────────────────────────────────────────────

function buildAnalytics(raw: string, lang: Lang): string {
  const transcriptPart = raw.split(/(?:TRANSKRIPT|TRANSCRIPT):/i)[1] ?? "";
  const transcript = transcriptPart.split(/(?:NIVO ZBUNJENOSTI|CONFUSION LEVEL)/i)[0] ?? "";
  const confusionMatch = raw.match(/(?:NIVO ZBUNJENOSTI UČENIKA|CONFUSION LEVEL):\s*(\d+)/i);
  const confusion = confusionMatch ? Number(confusionMatch[1]) : 50;

  const lines = transcript.split("\n").map(line => line.trim()).filter(Boolean);
  const teacherLines = lines
    .filter(line => /^teacher\s*:/i.test(line))
    .map(line => line.replace(/^teacher\s*:/i, "").trim());
  const teacherText = teacherLines.join(" ");
  const words = teacherText.split(/\s+/).filter(Boolean);
  const averageWords = teacherLines.length > 0 ? Math.round(words.length / teacherLines.length) : 0;
  const longWords = words.filter(word => word.replace(/[^\p{L}]/gu, "").length >= 10).length;
  const jargonRatio = words.length > 0 ? longWords / words.length : 0;
  const analogies = (teacherText.match(/\b(kao|poput|zamisli|na primer|primer|like|imagine|for example|example)\b/gi) ?? []).length;
  const checkQuestions = teacherLines.filter(line => line.includes("?")).length;
  const studentLines = lines.filter(line => /^student\s*:/i.test(line)).length;

  const score = Math.max(
    10,
    Math.min(
      100,
      Math.round(
        100 -
          confusion * 0.5 +
          Math.min(10, analogies * 2) +
          (checkQuestions > 0 ? 5 : 0) +
          (averageWords >= 15 ? 5 : 0) -
          (jargonRatio > 0.2 ? 10 : 0) -
          (studentLines === 0 ? 15 : 0)
      )
    )
  );

  const goodPoints: string[] = [];
  const badPoints: string[] = [];

  if (lang === "en") {
    if (analogies > 0) goodPoints.push("You used analogies, which is the core of the Feynman technique.");
    if (averageWords >= 15) goodPoints.push("Your explanations were developed, not just single sentences.");
    if (checkQuestions > 0) goodPoints.push("You checked understanding with questions and kept the student engaged.");
    if (confusion < 40) goodPoints.push("Confusion stayed low, which means the explanation was clear.");
    if (goodPoints.length === 0) goodPoints.push("You completed the session and gave the student an explanation of the topic.");

    if (jargonRatio > 0.15) badPoints.push("Too many long technical words — try shorter synonyms.");
    if (averageWords < 12) badPoints.push("Explanations were short; add an example or an analogy next time.");
    if (confusion >= 60) badPoints.push("Confusion is high; break the topic into smaller parts next time.");
    if (checkQuestions === 0) badPoints.push("You never checked the student's understanding during the lecture.");
    if (badPoints.length === 0) badPoints.push("Keep practising with concrete examples from everyday life.");

    return JSON.stringify({
      score,
      goodPoints: goodPoints.slice(0, 3),
      badPoints: badPoints.slice(0, 3),
      summary: `The pedagogical score for this session is ${score}/100. The student finished with ${confusion}% confusion after ${studentLines} exchanges. ${
        confusion < 50 ? "The explanation worked — repeat the same structure next time." : "Try again with one idea per sentence and a concrete example."
      }`,
    });
  }

  if (analogies > 0) goodPoints.push("Koristio si analogije i primere, što je srce Feynmanove tehnike.");
  if (averageWords >= 15) goodPoints.push("Objašnjenja su bila razvijena, ne samo po jedna rečenica.");
  if (checkQuestions > 0) goodPoints.push("Proveravao si razumevanje pitanjima i držao učenika uključenim.");
  if (confusion < 40) goodPoints.push("Zbunjenost je ostala niska, što pokazuje da je objašnjenje bilo jasno.");
  if (goodPoints.length === 0) goodPoints.push("Sesija je završena i učenik je dobio objašnjenje teme.");

  if (jargonRatio > 0.15) badPoints.push("Previše dugih stručnih reči — probaj kraće sinonime.");
  if (averageWords < 12) badPoints.push("Objašnjenja su bila kratka; dodaj primer ili analogiju.");
  if (confusion >= 60) badPoints.push("Zbunjenost je visoka; sledeći put razbij temu na manje delove.");
  if (checkQuestions === 0) badPoints.push("Nisi proveravao znanje pitanjima tokom predavanja.");
  if (badPoints.length === 0) badPoints.push("Nastavi da vežbaš sa konkretnim primerima iz svakodnevnog života.");

  return JSON.stringify({
    score,
    goodPoints: goodPoints.slice(0, 3),
    badPoints: badPoints.slice(0, 3),
    summary: `Pedagoški skor ove sesije je ${score}/100. Učenik je završio sa ${confusion}% zbunjenosti posle ${studentLines} razmena. ${
      confusion < 50 ? "Objašnjenje je funkcionisalo — ponovi isti pristup sledeći put." : "Probaj ponovo sa jednom idejom po rečenici i konkretnim primerom."
    }`,
  });
}

// ── Entry point ────────────────────────────────────────────────────────────

export function generateLocalContent(input: LocalAiInput): string {
  const systemInstruction = input.systemInstruction ?? "";
  const contents = input.contents ?? [];
  const raw = `${systemInstruction}\n${flattenContents(contents)}`;
  const lang = detectLang(raw);

  if (isAnalyticsRequest(raw)) return buildAnalytics(raw, lang);
  if (isExamRequest(raw)) return buildExam(raw, lang);
  if (isProfessorRequest(systemInstruction)) return buildProfessorReply(systemInstruction, contents, lang);
  return buildStudentReply(systemInstruction, contents, lang);
}

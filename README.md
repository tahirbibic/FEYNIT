# 🧠 FEYNIT — Feynman Technique AI Classroom

[![React](https://img.shields.io/badge/React-19-blue.svg?logo=react&logoColor=white)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-blue.svg?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-6-purple.svg?logo=vite&logoColor=white)](https://vite.dev)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-38bdf8.svg?logo=tailwind-css&logoColor=white)](https://tailwindcss.com)
[![Express](https://img.shields.io/badge/Express-4-lightgrey.svg?logo=express&logoColor=white)](https://expressjs.com)
[![Groq](https://img.shields.io/badge/Groq-LLM-orange.svg?logoColor=white)](https://groq.com)
[![Gemini](https://img.shields.io/badge/Gemini-TTS-blue.svg?logo=google&logoColor=white)](https://ai.google.dev)

**FEYNIT** is an interactive, gamified learning application designed around the **Feynman Technique** ("Explain it like I'm five"). By acting as a teacher and explaining complex topics to AI-powered students with distinct personalities, users deepen their own understanding. The game rewards clarity, penalizes jargon, and tests the student's absorption of the material via AI-generated exams.

---

## 🚀 Key Features

*   **Dual Roles**: Enter as a **Professor** to teach topics, or as a **Student** to learn from an AI tutor.
*   **Unique Student Personalities**: Unlock and teach students with different cognitive traits:
    *   *Marko* (Easy) — Simple explanations and everyday examples.
    *   *Stefan* (Medium) — Understands things only through football analogies.
    *   *Jovana* (Medium) — Connects material to art, colors, and metaphors.
    *   *Viktor* (Hard) — Demands mathematical precision and rigorous logic.
    *   *Vuk* (Extreme) — Arogant genius who rejects non-academic explanations.
*   **Speech Recognition & Synthesis (STT/TTS)**: Talk to your students using real-time speech-to-text, and listen to their synthesized voice responses — every character has its own Gemini voice, in Serbian and English.
*   **Automated Evaluation & Exams**: Administer custom multiple-choice exams. The AI student answers based on how well you explained the topic.
*   **Pedagogical Analytics**: Get immediate, detailed feedback on your teaching style (what went well, what needs improvement, and your final pedagogical score).
*   **Interactive Store & Leaderboard**: Earn IQ points from successful lectures, unlock new students in the shop, and compete for the top ranking.

---

## 🛠️ Tech Stack

*   **Frontend**: React 19, TypeScript, Vite, Tailwind CSS 4, Motion (Framer Motion)
*   **Backend**: Express 4, Node.js, TSX (TypeScript execution)
*   **AI Integration**: Groq (LLM chat via `openai/gpt-oss-120b`) **or a built-in offline engine** that needs no account at all; Gemini TTS for character voices (Serbian and English), Azure AI Speech as an optional Serbian fallback, Web Speech API (speech-to-text and browser voice fallback)
*   **Database & Auth**: **No external service.** Accounts, per-user stats, the leaderboard and uploaded documents are stored locally by the Express backend (a JSON file plus an uploads folder). No Supabase, no sign-up, no database to configure.

---

## ⚙️ Installation & Setup

### 1. Install Dependencies

From the root directory:

```bash
npm install
npm run install:all
```

*Alternatively, install them manually:*
```bash
# Install backend dependencies
cd backend && npm install

# Install frontend dependencies
cd ../frontend && npm install
```

### 2. Configure Environment Variables (all optional)

The app runs with **zero configuration** — including the AI features, which fall back to a local engine when no key is set.

If you want real AI students, copy `backend/.env.example` to `backend/.env` and fill in what you need:

```env
PORT=3001

# Optional — AI chat, exam grading, professor/student personas.
# Free key: https://console.groq.com/keys
GROQ_API_KEY=

# Optional (recommended) — character voices for Serbian and English.
# Free key: https://aistudio.google.com/apikey
GEMINI_API_KEY=
GEMINI_TTS_MODEL=gemini-3.8-flash-lite-tts

# Optional — Serbian TTS only, used when Gemini is not configured.
AZURE_SPEECH_KEY=
AZURE_SPEECH_REGION=
```

> [!NOTE]
> Nothing is required to play. Without `GROQ_API_KEY` every AI call is answered by the offline engine described below (student chat, professor lessons, exam questions, analytics report). With a key, the real Groq model takes over and the offline engine stays as a fallback if Groq is unreachable or out of quota.

### 3. No Database Setup Needed

There is no SQL to run. On first start the backend creates:

*   `backend/data/db.json` — users (passwords hashed with scrypt), sessions, stats, leaderboard, document index
*   `backend/data/uploads/` — documents uploaded through the API

Both are gitignored and can be deleted at any time to reset the app (that wipes accounts and progress).

---

## 🏃 Running Locally

To run both the backend server and frontend development client concurrently:

```bash
# Run from the root directory
npm run dev
```

*   **Frontend Client**: http://localhost:5173
*   **Backend Server**: http://localhost:3001
*   **Health check**: http://localhost:3001/api/health

To produce a production build that the Express server serves itself:

```bash
npm run build
cd backend && NODE_ENV=production npm start
# open http://localhost:3001
```

---

## 🤖 How the AI Works Without a Key

`backend/localAi.ts` is a deterministic local engine. It reads the same prompts the frontend would send to Groq and builds an answer from the lesson text and the lecture transcript:

*   **Students (teaching mode)** — reply in their own voice (Marko, Jovana, Viktor, Prof. Vuk, Stefan), judge how complex the explanation was (long words, analogies, length) and emit a real `[CONFUSION: X]` score, so the meter, exam difficulty and grading all behave normally.
*   **Professor (learning mode)** — walks through the loaded lesson two sentences at a time, answers a question by finding the matching sentence in the material, and adds the short `- ` bullet points that appear on the board.
*   **Exam** — builds 8 multiple-choice questions (years/numbers and fill-in-the-blank terms) straight from the lesson text and transcript, with shuffled options.
*   **Analytics** — scores the session from the transcript (analogies used, explanation length, jargon, comprehension checks) plus the final confusion level, and returns the same JSON shape the UI expects.

## 🎙️ Voices

When `GEMINI_API_KEY` is set, each character speaks with its own Gemini voice in both Serbian and English:

| Role | Voice | Character |
| --- | --- | --- |
| Professor | Sadaltager | warm, clear teacher |
| Marko | Puck | curious, cheerful |
| Jovana | Leda | warm, artistic |
| Viktor | Iapetus | precise, serious |
| Prof. Vuk | Orus | confident, slightly arrogant |

Gemini's free tier for TTS is only **10 requests per day per model**, which runs out after a few lines of a lesson. So the backend caches every generated line and, once Gemini is spent, falls back to the free Google Translate voice (no key, Serbian and English, ~0.5 s per sentence). Speech is streamed sentence by sentence (`POST /api/tts/stream`), so the professor and the students start talking well under a second after the reply is ready. Each character keeps a distinct voice: with Gemini it is the voice from the table above, with the free fallback a small pitch shift per character. Reading text out of images is not supported by the Groq text models — upload a PDF or paste the text instead.

---

## 🔐 How Auth Works

*   Register with name, email and password — the account is created instantly, no email confirmation.
*   Passwords are hashed with `scrypt` + a per-user salt; sessions are random 32-byte tokens valid for 30 days.
*   "Zapamti me" decides whether the session survives closing the browser (localStorage) or not (sessionStorage).
*   Progress (IQ, unlocked students, history) is saved to the account and mirrored into `localStorage` (`feynit_stats`) as a cache, so a dropped backend connection doesn't lose your place.

---

## 📁 Project Directory Structure

```
feynit/
├── backend/
│   ├── content/          # Bundled lesson PDFs shown in the library
│   ├── data/             # Local database + uploads (created at runtime, gitignored)
│   ├── server.ts         # Express server, AI/TTS proxies, auth & data endpoints
│   ├── store.ts          # Local JSON store (users, sessions, stats, leaderboard, documents)
│   └── package.json
├── frontend/
│   ├── public/assets/    # Visual backgrounds, avatars, and fonts
│   ├── src/
│   │   ├── components/   # Shared UI components (e.g. IQ Level Badge)
│   │   ├── data/         # Mock data and student profiles (students.ts)
│   │   ├── lib/          # AI client helper, translations, and local API client
│   │   ├── pages/        # Scene screens (Classroom, Store, Leaderboard, Analytics)
│   │   ├── App.tsx       # Main router and state manager
│   │   └── main.tsx
│   └── package.json
└── README.md
```

---

## 📜 License

Copyright (c) 2026 SPIRIT. All rights reserved.

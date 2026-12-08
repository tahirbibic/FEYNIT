# 🚀 FEYNIT Deployment Guide for Competition

This guide covers deploying FEYNIT for a competition with:
- **Demo login button** for judges (hidden but accessible)
- **API keys hidden** from judges (set in platform environment variables)
- **Frontend on Netlify** + **Backend on Railway/Render**

---

## 🎯 Quick Start (5 minutes)

### 1. Prepare Backend (Railway - Recommended)

1. Push this repo to GitHub
2. Go to [railway.app](https://railway.app) → New Project → Deploy from GitHub
3. Select this repo, choose `backend` folder as root
4. Railway auto-detects `railway.json` and builds
5. In Railway dashboard → Variables, add:
   ```
   GROQ_API_KEY=your_groq_key_here
   GEMINI_API_KEY=your_gemini_key_here
   GEMINI_TTS_MODEL=gemini-3.8-flash-lite-tts
   # Optional for Serbian TTS:
   AZURE_SPEECH_KEY=your_azure_key
   AZURE_SPEECH_REGION=your_azure_region
   ```
6. Deploy → copy the generated URL (e.g., `https://feynit-backend.up.railway.app`)

### 2. Prepare Frontend (Netlify)

1. Go to [netlify.com](https://netlify.com) → Add new site → Import from Git
2. Select this repo, configure:
   - **Base directory**: `frontend`
   - **Build command**: `npm run build`
   - **Publish directory**: `dist`
3. In Netlify dashboard → Site settings → Environment variables, add:
   ```
   VITE_API_BASE_URL=https://your-backend-url.railway.app
   ```
4. Deploy → copy the generated URL (e.g., `https://feynit.netlify.app`)

### 3. Seed Demo Accounts

In Railway backend shell (or locally):
```bash
npm run seed:demo
```

This creates two demo accounts:
| Email | Password | Role | IQ | Unlocked |
|-------|----------|------|-----|----------|
| `demo@feynit.app` | `demo123` | Professor | 2500 | All 5 students |
| `demo2@feynit.app` | `demo123` | Student | 1200 | Marko, Jovana, Stefan |

---

## 🎮 Demo Login for Judges

The login page has a **hidden "Demo Uloguj Se" button** at the bottom center.

**How judges use it:**
1. Open the deployed Netlify URL
2. Click the faint yellow button at bottom: **"🎮 Demo Uloguj Se"**
3. Instantly logged in as "Demo Profesor" with all content unlocked

The button is:
- **Opacity 0** by default (invisible)
- **Opacity 100** on hover/focus (accessible)
- **Small scale (0.85)** to stay subtle
- **Title/aria-label**: "Demo login za sudije (klikni ovde)"

---

## 🔐 Hiding API Keys from Judges

### ✅ DO: Set keys in platform environment variables
- **Railway**: Project → Variables → Add `GROQ_API_KEY`, `GEMINI_API_KEY`
- **Render**: Service → Environment → Add variables
- **Netlify**: Site settings → Environment variables → Add `VITE_API_BASE_URL`

### ❌ DON'T: Commit keys to git
- `.env` files are in `.gitignore`
- Never hardcode keys in `server.ts` or frontend code
- The `backend/.env.example` only shows variable names

### 🔒 Extra protection: Backend-only keys
All AI/TTS keys (`GROQ_API_KEY`, `GEMINI_API_KEY`, `AZURE_SPEECH_KEY`) are **only used in backend/server.ts**. The frontend never sees them — it calls `/api/ai/generate` and `/api/tts/*` which proxy to the AI services server-side.

---

## 🏗️ Alternative: Render for Backend

If you prefer Render over Railway:

1. Push repo to GitHub
2. Go to [render.com](https://render.com) → New → Web Service
3. Connect repo, select `backend` folder
4. Render detects `render.yaml` automatically
5. Add environment variables in Render dashboard
6. Deploy → get URL like `https://feynit-backend.onrender.com`

**Render Free Tier limits:**
- Spins down after 15 min inactivity (cold start ~30s)
- 750 hours/month
- Good for competition demo

---

## 🏗️ Alternative: Firebase for Backend

If you want Firebase Functions (more complex setup):

```bash
# Install Firebase CLI
npm install -g firebase-tools

# Login and init
firebase login
firebase init functions  # Select backend folder, TypeScript

# Deploy
firebase deploy --only functions
```

**Note**: Firebase Functions have cold starts and require Blaze plan for external API calls (Groq, Gemini). Railway/Render are simpler for this Node.js/Express app.

---

## 📦 Local Production Test

Before deploying, test the production build locally:

```bash
# 1. Build frontend
npm run build

# 2. Start backend in production mode (serves frontend dist)
cd backend && NODE_ENV=production npm start

# 3. Open http://localhost:3001
```

This mimics exactly how it runs on Railway/Render.

---

## 🔧 Environment Variables Reference

### Backend (Railway/Render/`.env`)

| Variable | Required | Description |
|----------|----------|-------------|
| `PORT` | No | Default 3001 (Railway/Render set automatically) |
| `GROQ_API_KEY` | No* | Enables real AI (student chat, exams, analytics) |
| `GROQ_VISION_MODEL` | No | Vision model for image reading (optional) |
| `GEMINI_API_KEY` | No* | Character voices (Serbian + English) |
| `GEMINI_TTS_MODEL` | No | Default: `gemini-3.8-flash-lite-tts` |
| `AZURE_SPEECH_KEY` | No | Serbian TTS fallback |
| `AZURE_SPEECH_REGION` | No | Azure region (e.g., `eastus`) |

*App works fully offline without these keys using `localAi.ts` engine.

### Frontend (Netlify/`.env.local`)

| Variable | Required | Description |
|----------|----------|-------------|
| `VITE_API_BASE_URL` | Prod only | Backend URL (e.g., `https://feynit-backend.railway.app`) |

---

## 🐛 Troubleshooting

### "Server nije dostupan" on login
- Check backend is running: visit `https://your-backend/api/health`
- Verify `VITE_API_BASE_URL` in Netlify matches backend URL exactly
- Check CORS: backend allows all origins (`*`)

### Demo login fails
- Run `npm run seed:demo` on backend
- Check backend logs for "Demo accounts ready!"
- Verify demo user exists in `backend/data/db.json`

### TTS not working
- Check `GEMINI_API_KEY` is set in backend
- Free tier: 10 requests/day per model → falls back to Google Translate voice
- Serbian needs `AZURE_SPEECH_KEY` + `AZURE_SPEECH_REGION` OR Gemini

### Build fails on Netlify
- Ensure Node version 20+ (set in `netlify.toml`)
- Check `npm run build` works locally first
- Verify `frontend/dist` is the publish directory

---

## 📋 Pre-Competition Checklist

- [ ] Backend deployed on Railway/Render
- [ ] `GROQ_API_KEY` and `GEMINI_API_KEY` set in backend env vars
- [ ] `npm run seed:demo` run on backend
- [ ] Frontend deployed on Netlify
- [ ] `VITE_API_BASE_URL` set in Netlify env vars
- [ ] Test demo login: open Netlify URL → click hidden button → works
- [ ] Test teaching mode: enter as Professor → teach → exam → analytics
- [ ] Test student mode: enter as Student → learn
- [ ] Verify leaderboard works
- [ ] Verify voices play (TTS)
- [ ] Share **Netlify URL** with judges (not backend URL)

---

## 🆘 Emergency: No Backend Deployment

If you can't deploy backend in time, the app **works fully offline** without any backend:

1. Build frontend only: `npm run build --prefix frontend`
2. Deploy `frontend/dist` to Netlify as static site
3. All AI features use `localAi.ts` (deterministic, no keys needed)
4. Auth uses localStorage only (no persistence across devices)
5. **Trade-off**: No cross-device sync, no leaderboard, no cloud stats

The demo login button will still work if you seed accounts locally first, but they won't persist on Netlify static hosting.
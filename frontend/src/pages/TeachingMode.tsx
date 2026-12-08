import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Mic, MicOff, Send, Volume2, VolumeX, ArrowLeft } from 'lucide-react';
import { Message } from '../App';
import { Student } from '../data/students';
import { generateContentProxy, streamTTS } from '../lib/ai';
import { useLanguage } from '../lib/language';
import { PixelButton, PixelPanel, PixelProgressBar } from '../components/ui/Pixel';

declare global {
  interface Window {
    webkitSpeechRecognition: any;
    SpeechRecognition: any;
  }
}

interface TeachingModeProps {
  lessonText: string;
  activeStudent: Student;
  onEndTeaching: (finalConfusion: number, transcript: Message[]) => void;
}

interface ApiMessage {
  role: 'user' | 'model';
  parts: { text: string }[];
}

export function TeachingMode({ lessonText, activeStudent, onEndTeaching }: TeachingModeProps) {
  const { lang, t } = useLanguage();
  const [messages, setMessages] = useState<Message[]>([]);
  const [apiHistory, setApiHistory] = useState<ApiMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [confusion, setConfusion] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [selectedLang, setSelectedLang] = useState('sr-RS');
  const [studentState, setStudentState] = useState<'neutral' | 'thinking' | 'talking'>('neutral');
  // Shared with LearningMode: turning the voice off once keeps it off after a reload.
  const [isTtsEnabled, setIsTtsEnabled] = useState(() => localStorage.getItem('feynit:voice') !== 'off');
  const [sttSupported, setSttSupported] = useState(true);

  const isListeningRef = useRef(false);
  const isSpeakingRef = useRef(false);
  const recognitionRef = useRef<any>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const initialized = useRef(false);

  const speak = async (text: string) => {
    if (!isTtsEnabled) return;
    // Serbian has no Groq voice, so the request fails fast and the browser voice below
    // reads it instead — same fallback English uses when no key is configured.
    const cleanedText = text.replace(/\[CONFUSION:\s*\d+\]/g, '').trim();
    if (!cleanedText) return;

    isSpeakingRef.current = true;
    if (isListeningRef.current) recognitionRef.current?.stop();

    try {
      if (studentState === 'neutral') setStudentState('thinking');
      setStudentState('talking');
      const pitch = STUDENT_PITCH[activeStudent.id] ?? 1;
      await streamTTS(cleanedText, activeStudent.voice, lang, clip => playMp3Audio(clip, pitch));
      setStudentState('neutral');
    } catch (err) {
      console.error("TTS Error:", err);
      if (window.speechSynthesis) {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(cleanedText);
        utterance.lang = lang === 'sr' ? 'sr-RS' : 'en-US';
        utterance.onstart = () => setStudentState('talking');
        const onSynthEnd = () => {
          setStudentState('neutral');
          isSpeakingRef.current = false;
          if (isListeningRef.current) { try { recognitionRef.current?.start(); } catch (_) {} }
        };
        utterance.onend = onSynthEnd;
        utterance.onerror = onSynthEnd;
        window.speechSynthesis.speak(utterance);
        return;
      }
    }

    isSpeakingRef.current = false;
    if (isListeningRef.current) {
      try { recognitionRef.current?.start(); } catch (_) {}
    }
  };

  // The free provider gives everyone the same voice, so each student gets a small pitch shift.
  const STUDENT_PITCH: Record<string, number> = { marko: 1.05, jovana: 1.09, viktor: 0.96, vuk: 0.93 };
  const playMp3Audio = async (base64Data: string, rate = 1): Promise<void> => {
    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    const audioCtx = audioContextRef.current;
    if (audioCtx.state === 'suspended') await audioCtx.resume();

    const binaryString = atob(base64Data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) bytes[i] = binaryString.charCodeAt(i);

    const audioBuffer = await audioCtx.decodeAudioData(bytes.buffer);
    const source = audioCtx.createBufferSource();
    activeSourceRef.current = source;
    source.buffer = audioBuffer;
    source.playbackRate.value = rate;
    source.connect(audioCtx.destination);

    return new Promise<void>((resolve) => {
      source.onended = () => { activeSourceRef.current = null; resolve(); };
      source.start();
    });
  };

  const getSystemInstruction = () =>
    `Ti si učenik ${activeStudent.name.toUpperCase()} u školskoj učionici. Ne predaješ ti — tebe profesor uči.
${activeStudent.prompt}
Materijal koji profesor treba da ti objasni je:
"""
${lessonText || '(Materijal nije učitan, pretvaraj se da ne znaš ništa i pitaj osnovna pitanja o temi koju profesor pomene)'}
"""

Kako se ponašaš:
1. Ti si učenik i nikada ne objašnjavaš temu sam — tražiš da ti profesor objasni.
2. U svakoj poruci postavi bar jedno pitanje: "zašto", "kako", "šta ako", "možeš li primer", "šta to znači".
3. Reaguj kao stvarni učenik: "Aha", "Čekaj", "Ne razumem baš", "Znači...".
4. Ako ti nešto nije jasno, reci tačno koji deo i traži jednostavniji primer.
5. Ponekad proveri svoje razumevanje: "Znači, X se dešava zato što Y?" — ali ne izmišljaj činjenice.
6. Koristi svoje reči i primere iz svog sveta (fudbal, crtanje, igrice, matematika); ne prepisuj profesorove rečenice.
7. Odgovori su kratki: 1-3 rečenice, na ${t('aiLanguage')} jeziku.
8. Na kraju SVAKE poruke obavezno uključi tag [CONFUSION: X] gde je X broj od 0 do 100.
9. Ako je objašnjenje komplikovano, povećaj zbunjenost (npr. [CONFUSION: 85]); ako je jednostavno i sa primerima, smanji je (npr. [CONFUSION: 15]).
10. Težina razumevanja je: ${activeStudent.difficulty}.
11. ${lang === 'sr' ? 'Piši isključivo na srpskom jeziku, latinicom i ekavicom (vreme, Nemačka) — nikako hrvatski (vrijeme, Njemačka) ni engleski.' : 'Write only in English.'}`;

  useEffect(() => {
    window.speechSynthesis?.getVoices();
    if (initialized.current) return;
    initialized.current = true;

    const startChat = async () => {
      const initialGreeting = lang === 'en'
        ? activeStudent.id === 'marko'
          ? "Hello professor! I'm so excited for today's class. What are we going to learn?"
          : `Hello professor! I'm ${activeStudent.name}. What are we going to talk about today?`
        : activeStudent.id === 'marko'
          ? "Zdravo profesore! Baš sam uzbuđen zbog današnjeg časa. Šta ćemo to lepo naučiti?"
          : `Zdravo profesore! Ja sam ${activeStudent.name}. O čemu ćemo danas pričati?`;

      setMessages([{ sender: 'student', text: initialGreeting }]);
      setApiHistory([{ role: 'model', parts: [{ text: `${initialGreeting} [CONFUSION: 40]` }] }]);
      speak(initialGreeting);
      setIsReady(true);
    };

    startChat();

    return () => {
      isListeningRef.current = false;
      recognitionRef.current?.stop();
      window.speechSynthesis?.cancel();
      try { activeSourceRef.current?.stop(); } catch (_) {}
      if (audioContextRef.current) audioContextRef.current.close();
    };
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) { setSttSupported(false); return; }

    recognitionRef.current = new SpeechRecognition();
    recognitionRef.current.continuous = true;
    recognitionRef.current.interimResults = true;
    recognitionRef.current.lang = selectedLang;

    recognitionRef.current.onresult = (event: any) => {
      if (isSpeakingRef.current) return;
      let finalTranscript = '';
      for (let i = event.resultIndex; i < event.results.length; ++i) {
        if (event.results[i].isFinal) finalTranscript += event.results[i][0].transcript;
      }
      if (finalTranscript) setInputText(prev => prev + (prev.length > 0 ? ' ' : '') + finalTranscript);
    };

    recognitionRef.current.onerror = (event: any) => {
      if (event.error === 'no-speech') return;
      console.error('STT error:', event.error);
      setIsListening(false);
      isListeningRef.current = false;
    };

    recognitionRef.current.onend = () => {
      if (isListeningRef.current && !isSpeakingRef.current) {
        try { recognitionRef.current.start(); } catch (_) { setIsListening(false); isListeningRef.current = false; }
      } else {
        setIsListening(false);
      }
    };
  }, []);

  useEffect(() => {
    if (recognitionRef.current) recognitionRef.current.lang = selectedLang;
  }, [selectedLang]);

  const toggleListening = () => {
    if (isListening) {
      isListeningRef.current = false;
      recognitionRef.current?.stop();
    } else {
      setIsListening(true);
      isListeningRef.current = true;
      recognitionRef.current?.start();
    }
  };

  const handleSend = async () => {
    if (!inputText.trim() || isLoading) return;

    if (isListening) { isListeningRef.current = false; recognitionRef.current?.stop(); }

    const userMessage = inputText;
    setInputText('');
    setMessages(prev => [...prev, { sender: 'teacher', text: userMessage }]);
    setIsLoading(true);
    setStudentState('thinking');

    try {
      const newHistory = [...apiHistory, { role: 'user' as const, parts: [{ text: userMessage }] }];
      setApiHistory(newHistory);

      // Qwen follows the "student who keeps asking" persona better (and answers faster)
      // than gpt-oss, which tended to give one flat sentence.
      const result = await generateContentProxy({
        model: 'qwen/qwen3.8-27b',
        systemInstruction: getSystemInstruction(),
        contents: newHistory,
        generationConfig: { temperature: 0.9 },
      });

      let aiText = result.text || '';
      const match = aiText.match(/\[CONFUSION:\s*(\d+)\]/);
      if (match) {
        setConfusion(parseInt(match[1]));
        aiText = aiText.replace(/\[CONFUSION:\s*\d+\]/, '').trim();
      }

      setApiHistory([...newHistory, { role: 'model' as const, parts: [{ text: result.text }] }]);
      setMessages(prev => [...prev, { sender: 'student', text: aiText }]);
      speak(aiText);
    } catch (err) {
      console.error(err);
      setStudentState('neutral');
      setMessages(prev => [...prev, { sender: 'student', text: 'Oprosti, nisam mogao da odgovorim. Pokušaj ponovo.' }]);
    }

    setIsLoading(false);
  };

  const confusionColor = confusion < 30 ? '#4ade80' : confusion < 70 ? '#facc15' : '#ef4444';
  const imageKey = activeStudent.imageKey ?? activeStudent.id;
  const imageState = studentState === 'talking' ? 'talking' : studentState === 'thinking' ? 'thinking' : confusion > 50 ? 'confused' : 'idle';

  return (
    <div className="absolute inset-0 w-full h-full overflow-hidden font-sans">
      <div className="absolute inset-0 z-0">
        <img src="/assets/classroom_bg.png" alt="Classroom" className="w-full h-full object-cover" />
      </div>

      <div className="absolute inset-0 z-[1] flex items-end justify-center pointer-events-none">
        <AnimatePresence mode="wait">
          <motion.img
            key={imageState}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
            src={`/assets/${imageKey}_${imageState}.png`}
            alt={activeStudent.name}
            className="h-[85%] w-auto object-contain"
            style={{ imageRendering: 'pixelated' }}
          />
        </AnimatePresence>
      </div>

      <div className="absolute top-4 left-4 z-20 flex gap-3">
        <PixelButton variant="danger" size="sm" onClick={() => onEndTeaching(confusion, messages)}>
          <ArrowLeft size={16} /> {t('endLecture')}
        </PixelButton>
        <PixelButton
          variant="secondary"
          size="sm"
          active={isTtsEnabled}
          onClick={() => {
            const next = !isTtsEnabled;
            setIsTtsEnabled(next);
            localStorage.setItem('feynit:voice', next ? 'on' : 'off');
            if (!next) {
              try { activeSourceRef.current?.stop(); } catch (_) {}
              window.speechSynthesis?.cancel();
              setStudentState('neutral');
              isSpeakingRef.current = false;
            }
          }}
        >
          {isTtsEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
          {isTtsEnabled ? t('studentVoiceOn') : t('studentVoiceOff')}
        </PixelButton>
      </div>

      <PixelPanel variant="board" className="absolute top-4 right-4 z-20 w-40 !p-3">
        <p className="text-yellow-300 text-xs text-center mb-2 font-retro uppercase tracking-wider">{t('confusionLabel')}</p>
        <PixelProgressBar value={confusion} colorFor={() => confusionColor} />
        <p className="text-center text-white text-sm font-retro mt-1.5">{confusion}%</p>
      </PixelPanel>

      <div className="absolute bottom-0 inset-x-0 z-20" style={{ background: 'linear-gradient(to top, rgba(0,0,0,0.95) 60%, rgba(0,0,0,0.7) 80%, transparent)' }}>
        <div className="max-w-5xl mx-auto px-6 pt-4 pb-6 flex flex-col gap-3">
          <div className="flex items-center justify-between mb-1">
            <span className="text-yellow-400 text-xs font-semibold uppercase tracking-wider">
              {t('studentPrefix')} {activeStudent.name}
            </span>
            {isLoading && (
              <span className="text-yellow-300 text-xs animate-pulse font-medium">
                {activeStudent.name} {t('thinkingSuffix')}
              </span>
            )}
          </div>

          <div className="flex flex-col gap-2 max-h-36 overflow-y-auto pr-1">
            <AnimatePresence mode="popLayout">
              {messages.slice(-6).map((m, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, x: m.sender === 'student' ? -8 : 8 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0 }}
                  className={`flex ${m.sender === 'student' ? 'justify-start' : 'justify-end'}`}
                >
                  <div className={`px-3 py-2 border-2 text-sm max-w-[85%] leading-snug ${m.sender === 'student' ? 'bg-[#166534] border-[#052e16] text-green-50' : 'bg-[#1e3a8a] border-[#0f1f4d] text-blue-50'}`}>
                    {m.text}
                  </div>
                </motion.div>
              ))}
            </AnimatePresence>
            <div ref={chatEndRef} />
          </div>

          <PixelPanel variant="board" className="flex gap-3 items-center !p-3">
            {sttSupported ? (
              <div className="flex flex-col items-center gap-1 shrink-0">
                <PixelButton
                  variant={isListening ? 'danger' : 'wood'}
                  size="icon"
                  active={isListening}
                  onClick={toggleListening}
                  disabled={!isReady || isLoading}
                  className={isListening ? 'animate-pulse' : ''}
                >
                  {isListening ? <MicOff size={18} /> : <Mic size={18} />}
                </PixelButton>
                <div className="flex gap-1">
                  {(['sr-RS', 'en-US'] as const).map(lang => (
                    <button
                      key={lang}
                      onClick={() => setSelectedLang(lang)}
                      className={`px-1.5 py-0.5 text-[9px] font-retro border-2 ${selectedLang === lang ? 'bg-yellow-400 border-yellow-700 text-black' : 'bg-transparent border-white/20 text-white/50'}`}
                    >
                      {lang === 'sr-RS' ? 'SR' : 'EN'}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="p-3 opacity-30 shrink-0">
                <MicOff size={20} className="text-white" />
              </div>
            )}

            <textarea
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), handleSend())}
              placeholder={isListening ? t('listeningPlaceholder') : t('teachLessonPlaceholder')}
              disabled={!isReady || isLoading}
              rows={2}
              className="flex-1 bg-transparent border-none focus:ring-0 text-white text-sm placeholder:text-white/30 resize-none outline-none"
            />

            <PixelButton
              variant="primary"
              size="icon"
              onClick={handleSend}
              disabled={!isReady || isLoading || !inputText.trim()}
            >
              <Send size={18} />
            </PixelButton>
          </PixelPanel>
        </div>
      </div>
    </div>
  );
}

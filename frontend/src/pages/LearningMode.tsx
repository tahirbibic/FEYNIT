import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Mic, MicOff, Send, Volume2, VolumeX, ArrowLeft } from 'lucide-react';
import { generateContentProxy, streamTTS } from '../lib/ai';
import { useLanguage } from '../lib/language';
import { PixelButton, PixelPanel } from '../components/ui/Pixel';

interface LearningModeProps {
  lessonText: string;
  onEndLearning: () => void;
  learningLevel: 'basic' | 'medium' | 'advanced';
}

interface ApiMessage {
  role: 'user' | 'model';
  parts: { text: string }[];
}

export function LearningMode({ lessonText, onEndLearning, learningLevel }: LearningModeProps) {
  const { lang, t } = useLanguage();
  const [messages, setMessages] = useState<{ sender: 'teacher' | 'student'; text: string }[]>([]);
  const [inputText, setInputText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [isListening, setIsListening] = useState(false);
  // Voice preference survives reloads, so a silent recording session stays silent.
  const [isMuted, setIsMuted] = useState(() => localStorage.getItem('feynit:voice') === 'off');
  const [teacherState, setTeacherState] = useState<'neutral' | 'talking' | 'thinking'>('neutral');
  const [sttSupported, setSttSupported] = useState(true);
  const [lectureBullets, setLectureBullets] = useState<string[]>([]);
  const [lectureTitle, setLectureTitle] = useState('');

  const messagesBoxRef = useRef<HTMLDivElement>(null);
  // A long professor answer gets a taller panel, but the board must stay visible.
  const lastTeacherText = [...messages].reverse().find(m => m.sender === 'teacher')?.text ?? '';
  const isLongReply = lastTeacherText.length > 220;

  useEffect(() => {
    const box = messagesBoxRef.current;
    if (!box) return;
    // Start a long answer from its first line instead of its end.
    box.scrollTo({ top: isLongReply ? 0 : box.scrollHeight, behavior: 'smooth' });
  }, [messages.length, isLongReply]);

  const recognitionRef = useRef<any>(null);
  const chatHistoryRef = useRef<ApiMessage[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const initialized = useRef(false);
  const isListeningRef = useRef(false);
  const isSpeakingRef = useRef(false);
  const isMutedRef = useRef(isMuted);

  const speak = async (text: string) => {
    const cleanedText = text.replace(/\[.*?\]/g, '').trim();
    if (!cleanedText) { setTeacherState('neutral'); return; }

    // Text is on screen now — "talking" regardless of whether audio actually plays.
    setTeacherState('talking');

    if (isMutedRef.current) {
      // Muted — hold "talking" briefly for the text to register, then rest.
      setTimeout(() => setTeacherState('neutral'), 2000);
      return;
    }

    isSpeakingRef.current = true;
    if (isListeningRef.current) recognitionRef.current?.stop();

    try {
      await streamTTS(cleanedText, 'professor-en', lang, clip => playMp3Audio(clip));
      setTeacherState('neutral');
    } catch (err) {
      console.error("TTS Error:", err);
      if (window.speechSynthesis) {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(cleanedText);
        utterance.lang = lang === 'sr' ? 'sr-RS' : 'en-US';
        const onSynthEnd = () => {
          setTeacherState('neutral');
          isSpeakingRef.current = false;
          if (isListeningRef.current) { try { recognitionRef.current?.start(); } catch (_) {} }
        };
        utterance.onend = onSynthEnd;
        utterance.onerror = onSynthEnd;
        window.speechSynthesis.speak(utterance);
        return;
      }
      setTeacherState('neutral');
    }

    isSpeakingRef.current = false;
    if (isListeningRef.current) {
      try { recognitionRef.current?.start(); } catch (_) {}
    }
  };

  // Played at normal speed: changing the rate made the fallback voice sound muddy.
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

  const getSystemInstruction = () => {
    let modeText = '';
    if (learningLevel === 'basic') modeText = 'Objasni sve što jednostavnije, izbegavaj teške reči, koristi puno analogija (OSNOVNI NIVO).';
    if (learningLevel === 'medium') modeText = 'Objasni balansirano, koristi stručne termine ali ih objasni (SREDNJI NIVO).';
    if (learningLevel === 'advanced') modeText = 'Objasni detaljno i duboko, sa fokusom na kompleksne delove materijala (NAPREDNI NIVO).';

    return `Ti si profesor sa 20 godina iskustva. Strpljiv si, topao i jasan — predaješ kao da sedite jedno naspram drugog.
Tvoj zadatak je da naučiš učenika (korisnika) lekciju koristeći Feynmanovu tehniku.
Nivo težine koji moraš pratiti je: ${modeText}

Materijal za lekciju je:
"""
${lessonText}
"""

PRAVILA ZA PROFESORA:
1. Predaj deo po deo: u jednoj poruci objasni JEDNU ideju, najviše oko 90 reči.
2. Uvek je poveži sa konkretnim primerom ili analogijom iz svakodnevnog života.
3. Posle objašnjenja postavi kratko pitanje kojim proveravaš da li je učenik razumeo.
4. Ako učenik pogreši ili se zbuni, ne ponavljaj isto — objasni drugim rečima i jednostavnijim primerom.
5. Ako učenik tačno odgovori, pohvali ga jednom rečenicom i pređi na sledeći deo.
6. Ne izgovaraj celu lekciju odjednom i ne dodaj gradivo kojeg nema u materijalu.
7. Nakon objašnjenja dodaj 1-3 bullet pointa koji sažimaju ključne tačke. Format: svaki bullet počinje sa "- " na novom redu, maksimalno 5-6 reči.
8. NIKADA ne koristi Markdown simbole: bez **, bez ->, bez *, bez #, bez _. Samo čist tekst i "- " za bullet pointe.
9. Započni toplim pozdravom, kratko se predstavi kao profesor i najavi temu — ne izmišljaj sebi lično ime.
10. Odgovori moraju biti na ${t('aiLanguage')} jeziku.
11. ${lang === 'sr' ? 'Piši isključivo na srpskom jeziku, latinicom i ekavicom (vreme, Nemačka) — nikako hrvatski (vrijeme, Njemačka) ni engleski.' : 'Write only in English.'}`;
  };

  useEffect(() => {
    if (!lessonText) return;
    const firstLine = lessonText.split('\n').find(l => l.trim().length > 2)?.trim() ?? '';
    setLectureTitle(firstLine.slice(0, 42).toUpperCase());
  }, [lessonText]);

  const extractBullets = (text: string): string[] => {
    return text.split('\n')
      .filter(l => l.trim().startsWith('- '))
      .map(l => l.trim().slice(2).trim())
      .filter(l => l.length > 0);
  };

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;

    const startChat = async () => {
      const initialGreeting = lang === 'en'
        ? "Good day! Today we'll go through the lesson you've prepared. Are you ready?"
        : "Dobar dan! Danas ćemo obraditi lekciju koju si pripremio. Jesi li spreman?";
      setMessages([{ sender: 'teacher', text: initialGreeting }]);
      chatHistoryRef.current = [{ role: 'model', parts: [{ text: initialGreeting }] }];
      setIsReady(true);
      speak(initialGreeting);
    };

    startChat();

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) { setSttSupported(false); return; }

    recognitionRef.current = new SpeechRecognition();
    recognitionRef.current.continuous = true;
    recognitionRef.current.interimResults = true;
    recognitionRef.current.lang = 'sr-RS';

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

    return () => {
      isListeningRef.current = false;
      recognitionRef.current?.stop();
      window.speechSynthesis?.cancel();
      try { activeSourceRef.current?.stop(); } catch (_) {}
      if (audioContextRef.current) audioContextRef.current.close();
    };
  }, []);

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
    setMessages(prev => [...prev, { sender: 'student', text: userMessage }]);
    setIsLoading(true);
    setTeacherState('thinking'); // AI is generating the response

    try {
      chatHistoryRef.current.push({ role: 'user', parts: [{ text: userMessage }] });
      const result = await generateContentProxy({
        model: 'openai/gpt-oss-120b',
        systemInstruction: getSystemInstruction(),
        contents: chatHistoryRef.current
      });
      const text = result.text;
      chatHistoryRef.current.push({ role: 'model', parts: [{ text }] });
      setMessages(prev => [...prev, { sender: 'teacher', text }]);
      const newBullets = extractBullets(text);
      if (newBullets.length > 0) setLectureBullets(prev => [...prev, ...newBullets]);
      speak(text); // switches to "talking" while the response is shown/spoken
    } catch (err) {
      console.error(err);
      setMessages(prev => [...prev, { sender: 'teacher', text: "Oprosti, zamislio sam se. Možeš li ponoviti?" }]);
      setTeacherState('neutral');
    }
    setIsLoading(false);
  };

  return (
    <div className="w-full h-full bg-black flex overflow-hidden relative font-sans">
      {/* Background — fills the entire screen */}
      <div className="absolute inset-0 z-0">
        <img src="/assets/teaching_bg.png" alt="" className="w-full h-full object-cover" />
      </div>

      {/* Professor — overlaid on the left side, state-driven, no background of its own */}
      {/* Above the chalk writing so the professor stands in front of the board. */}
      <div className="absolute inset-y-0 left-0 z-[2] flex items-end pointer-events-none">
        <AnimatePresence mode="wait">
          <motion.img
            key={teacherState}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
            src={`/assets/professor_${teacherState}.png`}
            alt="Profesor"
            className="h-[65.31%] w-auto object-contain ml-[62%] mb-[30%]"
          />
        </AnimatePresence>
      </div>


      {/* Notes written on the blackboard itself (board spans ~31–69% x, ~19–55% y). */}
      {lectureBullets.length > 0 && (
        <div
          className="absolute z-[1] pointer-events-none px-2"
          style={{ top: '21%', left: '33%', right: '32%', maxHeight: '31%', overflow: 'hidden' }}
        >
          {lectureTitle && (
            <p
              className="text-center text-white/85 text-[10px] md:text-xs font-bold uppercase tracking-widest mb-2"
              style={{ fontFamily: 'monospace', textShadow: '1px 1px 2px rgba(0,0,0,0.7)' }}
            >
              {lectureTitle}
            </p>
          )}
          <ul className="flex flex-wrap gap-x-5 gap-y-1 justify-center">
            {lectureBullets.slice(-6).map((bullet, i) => (
              <li
                key={i}
                className="text-[10px] md:text-xs leading-snug"
                style={{ color: 'rgba(255,255,255,0.92)', fontFamily: '"Fredoka", sans-serif', textShadow: '1px 1px 2px rgba(0,0,0,0.65)' }}
              >
                – {bullet}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="absolute top-6 left-6 z-20">
        <PixelButton variant="danger" size="md" onClick={onEndLearning}>
          <ArrowLeft size={20} /> {t('exit')}
        </PixelButton>
      </div>

      <div
        className={`absolute bottom-0 inset-x-0 z-20 bg-gradient-to-t from-black via-black/85 to-transparent flex flex-col justify-end transition-[height] duration-300 ${isLongReply ? 'h-[38%] p-4 md:p-5' : 'h-[28%] p-4 md:p-6'}`}
      >
        <div className="max-w-6xl mx-auto w-full flex flex-col gap-4">
          <div
            ref={messagesBoxRef}
            className={`overflow-y-auto mb-2 flex flex-col gap-2 pr-1 ${isLongReply ? 'max-h-[16vh]' : 'max-h-24'}`}
          >
            <AnimatePresence mode="popLayout">
              {messages.slice(-6).map((m, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, x: m.sender === 'teacher' ? -10 : 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0 }}
                  className={`flex ${m.sender === 'teacher' ? 'justify-start' : 'justify-end'}`}
                >
                  <div
                    className={`px-3 py-2 border-2 leading-snug ${isLongReply && m.sender === 'teacher' ? 'text-[13px] md:text-sm p-3 leading-relaxed max-w-full' : 'text-sm max-w-[85%]'} ${m.sender === 'teacher' ? 'bg-[#854d0e] border-[#422006] text-yellow-50' : 'bg-[#1e3a8a] border-[#0f1f4d] text-blue-50'}`}
                  >
                    {m.text}
                  </div>
                </motion.div>
              ))}
            </AnimatePresence>
          </div>

          <PixelPanel variant="board" className="flex gap-4 items-center !p-4">
            {sttSupported ? (
              <PixelButton variant={isListening ? 'danger' : 'wood'} size="icon" active={isListening} onClick={toggleListening} className={isListening ? 'animate-pulse' : ''}>
                {isListening ? <MicOff size={18} /> : <Mic size={18} />}
              </PixelButton>
            ) : (
              <div className="p-4 opacity-40">
                <MicOff className="text-white" />
              </div>
            )}

            <div className="flex-1">
              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSend()}
                placeholder={sttSupported ? t('askProfessor') : t('askProfessorNoMic')}
                className="w-full bg-transparent border-none focus:ring-0 text-white font-pixel text-lg placeholder:text-white/30"
              />
            </div>

            <PixelButton variant="primary" size="icon" onClick={handleSend} disabled={isLoading || !inputText.trim()}>
              <Send size={18} />
            </PixelButton>

            <PixelButton
              variant="secondary"
              size="icon"
              active={!isMuted}
              onClick={() => {
                const next = !isMuted;
                isMutedRef.current = next;
                setIsMuted(next);
                localStorage.setItem('feynit:voice', next ? 'off' : 'on');
                if (next) {
                  try { activeSourceRef.current?.stop(); } catch (_) {}
                  window.speechSynthesis?.cancel();
                  setTeacherState('neutral');
                  isSpeakingRef.current = false;
                }
              }}
            >
              {isMuted ? <VolumeX size={18} /> : <Volume2 size={18} />}
            </PixelButton>
          </PixelPanel>
        </div>
      </div>
    </div>
  );
}

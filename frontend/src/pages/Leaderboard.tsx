import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { useLanguage } from '../lib/language';
import { api } from '../lib/api';

interface LeaderboardEntry {
  name: string;
  score: number;
  isMe?: boolean;
}

interface LeaderboardProps {
  onBack: () => void;
  iqPoints: number;
  username: string;
}

// leaderboard.png is a tall 1145x1374 board with rank numbers 1-5 already drawn on it,
// so rows only need name + score. Percentages below are estimated from the artwork
// (no pixel-perfect measurement tool available) — re-check against the real render and
// nudge if a row's text doesn't sit on its plank.
const ROW_CENTERS = [31, 43, 55.5, 68.2, 80.5];
const BACK_BUTTON_TOP = 91;
const TITLE_TOP = 16;

export function Leaderboard({ onBack, iqPoints, username }: LeaderboardProps) {
  const { t } = useLanguage();
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      let rows: LeaderboardEntry[] = [];
      try {
        const data = await api.getTopUsers(50);
        rows = data.map(d => ({
          name: d.username,
          score: d.iq_points,
          isMe: d.username === username,
        }));
      } catch {
        rows = [];
      }
      if (cancelled) return;

      // If current user isn't saved yet (first session), inject their entry
      if (username && !rows.some(r => r.name === username)) {
        rows.push({ name: username, score: iqPoints, isMe: true });
        rows.sort((a, b) => b.score - a.score);
      }

      setEntries(rows.slice(0, 5));
    })();

    return () => { cancelled = true; };
  }, [username, iqPoints]);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="absolute inset-0 w-full h-full font-silkscreen flex items-center justify-center"
    >
      <img
        src="/assets/login-bg.jpg"
        alt=""
        className="absolute inset-0 w-full h-full object-cover"
        style={{ pointerEvents: 'none' }}
      />

      {/* Portrait board — shown via object-contain (not cover) so it isn't cropped
          inside the 16:9 stage. Percentages inside are relative to this box, which
          matches the image's own aspect ratio exactly. */}
      <div className="relative z-10 h-[92%]" style={{ aspectRatio: '1145 / 1374' }}>
        <img
          src="/assets/leaderboard.png"
          alt="Rang Lista"
          className="absolute inset-0 w-full h-full"
          style={{ pointerEvents: 'none', imageRendering: 'pixelated' }}
        />

        <div
          className="absolute inset-x-0 flex items-center justify-center"
          style={{ top: `${TITLE_TOP}%`, transform: 'translateY(-50%)' }}
        >
          <span
            className="font-retro text-base md:text-xl text-[#f4d58d] uppercase tracking-wider"
            style={{ textShadow: '-1px -1px 0 #3d2b1f, 1px -1px 0 #3d2b1f, -1px 1px 0 #3d2b1f, 1px 1px 0 #3d2b1f, 0 2px 3px rgba(0,0,0,0.6)' }}
          >
            {t('leaderboardTitle')}
          </span>
        </div>

        {entries.map((acc, idx) => {
          const color = acc.isMe ? '#ffe9b3' : '#f0d9a8';
          return (
            <div
              key={idx}
              className="absolute inset-x-0 flex items-center px-[32%]"
              style={{ top: `${ROW_CENTERS[idx]}%`, transform: 'translateY(-50%)' }}
            >
              <span
                className="flex-1 text-[11px] md:text-sm font-bold uppercase truncate"
                style={{ color, textShadow: '1px 1px 0 #2d1b0d' }}
              >
                {acc.name}
              </span>
              <span
                className="text-[11px] md:text-sm font-bold shrink-0 ml-2"
                style={{ color, textShadow: '1px 1px 0 #2d1b0d' }}
              >
                {acc.score}
              </span>
            </div>
          );
        })}

        <button
          onClick={onBack}
          className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 cursor-pointer bg-transparent border-none flex items-center justify-center"
          style={{ top: `${BACK_BUTTON_TOP}%`, width: '34%', height: '7%' }}
        >
          <span
            className="font-retro text-xs md:text-base text-[#f4d58d] uppercase tracking-wider"
            style={{ textShadow: '-1px -1px 0 #3d2b1f, 1px -1px 0 #3d2b1f, -1px 1px 0 #3d2b1f, 1px 1px 0 #3d2b1f, 0 2px 3px rgba(0,0,0,0.6)' }}
          >
            {t('back')}
          </span>
        </button>
      </div>
    </motion.div>
  );
}

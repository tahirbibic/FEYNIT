import React, { useState, useEffect, useRef } from 'react';
import { Login } from './pages/Login';
import { StartMenu } from './pages/StartMenu';
import { Classroom } from './pages/Classroom';
import { GreenboardMenu } from './pages/GreenboardMenu';
import { TeachingMode } from './pages/TeachingMode';
import { ExamMode } from './pages/ExamMode';
import { Leaderboard } from './pages/Leaderboard';
import { IqLevel } from './components/IqLevel';
import { Analytics } from './pages/Analytics';
import { Store } from './pages/Store';
import { STUDENTS } from './data/students';
import { StudentClassroom } from './pages/StudentClassroom';
import { LearningMode } from './pages/LearningMode';
import { api } from './lib/api';

type Scene = 'login' | 'start' | 'classroom' | 'greenboard-menu' | 'store' | 'leaderboard' | 'teaching' | 'exam' | 'analytics' | 'student-classroom' | 'learning';

export interface Message {
  sender: 'teacher' | 'student';
  text: string;
}

export interface SessionRecord {
  id: string;
  date: string;
  topic: string;
  confusion: number;
  report: string;
  grade: number;
}

export default function App() {
  // A saved session starts straight on the menu — no login flash on reload.
  const [scene, setScene] = useState<Scene>(() => (api.getStoredUser() ? 'start' : 'login'));
  const [username, setUsername] = useState(() => api.getStoredUser()?.displayName ?? '');
  const [userId, setUserId] = useState<string | null>(null);
  const [userRole, setUserRole] = useState<'professor' | 'student' | null>(null);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [lessonText, setLessonText] = useState('');
  const [lastConfusion, setLastConfusion] = useState(50);
  const [iqPoints, setIqPoints] = useState(60);
  const [unlockedStudents, setUnlockedStudents] = useState<string[]>(['marko']);
  const [activeStudentId, setActiveStudentId] = useState<string>('marko');
  const [lastTranscript, setLastTranscript] = useState<Message[]>([]);
  const [studentLevel, setStudentLevel] = useState(1);
  const [learningLevel, setLearningLevel] = useState<'basic' | 'medium' | 'advanced'>('medium');
  const [history, setHistory] = useState<SessionRecord[]>([]);

  useEffect(() => {
    const saved = localStorage.getItem('feynit_stats');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        setIqPoints(parsed.iqPoints ?? 60);
        setStudentLevel(parsed.studentLevel ?? 1);
        setUnlockedStudents(parsed.unlockedStudents ?? ['marko']);
        setActiveStudentId(parsed.activeStudentId ?? 'marko');
        setHistory(parsed.history ?? []);
      } catch {}
    }

    // Restore a saved local session (30 days) so a known account skips the login screen.
    const storedUser = api.getStoredUser();
    if (storedUser) void handleLoginSuccess(storedUser.displayName, storedUser.id);

    return () => {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem('feynit_stats', JSON.stringify({
      iqPoints, studentLevel, history, unlockedStudents, activeStudentId
    }));

    if (userId && username) {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = setTimeout(() => {
        void api.saveStats({
          user_id: userId,
          username,
          iq_points: iqPoints,
          student_level: studentLevel,
          unlocked_students: unlockedStudents,
          active_student_id: activeStudentId,
          history,
        }).catch(() => {});
      }, 1000);
    }
  }, [iqPoints, studentLevel, history, unlockedStudents, activeStudentId, userId]);

  const handleLoginSuccess = async (name: string, uid: string) => {
    setUserId(uid);

    let stored: Awaited<ReturnType<typeof api.getStats>> = null;
    try {
      stored = await api.getStats(uid);
    } catch (error: any) {
      if (error?.status === 401) {
        // Token expired or account removed — drop the dead session and ask again.
        void api.signOut();
        setUserId(null);
        setScene('login');
        return;
      }
      // Server unreachable right after login — keep whatever is in local storage.
      setUsername(name);
      setScene('start');
      return;
    }

    // Prefer the stored username (set during registration) over the auth fallback
    const displayName = stored?.username || name;
    const currentIq = stored?.iq_points ?? 60;
    const currentLevel = stored?.student_level ?? 1;
    const currentUnlocked = stored?.unlocked_students?.length ? stored.unlocked_students : ['marko'];
    const currentActive = stored?.active_student_id ?? 'marko';
    const currentHistory = (stored?.history as SessionRecord[] | undefined) ?? [];

    setUsername(displayName);
    setIqPoints(currentIq);
    setStudentLevel(currentLevel);
    setUnlockedStudents(currentUnlocked);
    setActiveStudentId(currentActive);
    setHistory(currentHistory);

    // Always save on login — creates the row for new users and keeps IQ in sync
    void api.saveStats({
      user_id: uid,
      username: displayName,
      iq_points: currentIq,
      student_level: currentLevel,
      unlocked_students: currentUnlocked,
      active_student_id: currentActive,
      history: currentHistory,
    }).catch(() => {});

    setScene('start');
  };

  const handleExamFinish = (earned: number, passed: boolean) => {
    const newIq = iqPoints + earned;
    setIqPoints(newIq);
    if (passed && earned > 20) setStudentLevel(prev => prev + 1);
    setScene('classroom');
  };

  return (
    <div className="w-full h-screen bg-black flex items-center justify-center relative">
      <div className="bg-gray-900 overflow-hidden relative shadow-2xl rounded-sm"
        style={{ width: 'min(100vw, calc(100vh * 16 / 9))', height: 'min(100vh, calc(100vw * 9 / 16))' }}
      >
        {scene === 'login' && (
          <Login onLoginSuccess={handleLoginSuccess} />
        )}

        {scene === 'start' && (
          <StartMenu
            onEnterProfessor={() => { setUserRole('professor'); setScene('classroom'); }}
            onEnterStudent={() => { setUserRole('student'); setScene('student-classroom'); }}
            onStore={() => setScene('store')}
            onLeaderboard={() => setScene('leaderboard')}
          />
        )}

        {scene === 'classroom' && (
          <Classroom
            onBack={() => setScene('start')}
            onGoToGreenboard={() => setScene('greenboard-menu')}
            onHandOutExam={() => setScene('exam')}
            lessonText={lessonText}
            setLessonText={setLessonText}
            iqPoints={iqPoints}
            studentLevel={studentLevel}
            history={history}
            activeStudent={STUDENTS.find(s => s.id === activeStudentId) || STUDENTS[0]}
          />
        )}

        {scene === 'greenboard-menu' && (
          <GreenboardMenu
            onBack={() => setScene('classroom')}
            onTeach={() => setScene('teaching')}
            onTest={() => setScene('exam')}
          />
        )}

        {scene === 'teaching' && (
          <TeachingMode
            lessonText={lessonText}
            activeStudent={STUDENTS.find(s => s.id === activeStudentId) || STUDENTS[0]}
            onEndTeaching={(finalConfusion, transcript) => {
              setLastConfusion(finalConfusion);
              setLastTranscript(transcript);
              setScene('analytics');
            }}
          />
        )}

        {scene === 'student-classroom' && (
          <StudentClassroom
            onBack={() => setScene('start')}
            onStartLearning={() => setScene('learning')}
            lessonText={lessonText}
            setLessonText={setLessonText}
            learningLevel={learningLevel}
            setLearningLevel={setLearningLevel}
          />
        )}

        {scene === 'learning' && (
          <LearningMode
            lessonText={lessonText}
            onEndLearning={() => setScene('student-classroom')}
            learningLevel={learningLevel}
          />
        )}

        {scene === 'analytics' && (
          <Analytics
            transcript={lastTranscript}
            confusion={lastConfusion}
            onBack={() => setScene('classroom')}
            lessonText={lessonText}
            history={history}
            onSave={(record) => setHistory(prev => [record, ...prev])}
          />
        )}

        {scene === 'exam' && (
          <ExamMode
            lessonText={lessonText}
            transcript={lastTranscript}
            confusionScore={lastConfusion}
            studentLevel={studentLevel}
            onFinish={handleExamFinish}
          />
        )}

        {scene === 'leaderboard' && (
          <Leaderboard
            onBack={() => setScene('start')}
            iqPoints={iqPoints}
            username={username}
          />
        )}

        {scene === 'store' && (
          <Store
            onBack={() => setScene('start')}
            iqPoints={iqPoints}
            setIqPoints={setIqPoints}
            unlockedStudents={unlockedStudents}
            setUnlockedStudents={setUnlockedStudents}
            activeStudentId={activeStudentId}
            setActiveStudentId={setActiveStudentId}
          />
        )}

        {(scene === 'start' || scene === 'store') && (
          <div className="absolute bottom-[1%] right-[2%] z-50">
            <IqLevel iqPoints={iqPoints} />
          </div>
        )}
      </div>
    </div>
  );
}

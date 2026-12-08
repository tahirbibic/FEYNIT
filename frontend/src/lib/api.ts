// Local replacement for the Supabase client: auth, per-user stats sync and the
// leaderboard now talk to the Express backend, which stores everything on disk.
// Nothing here needs an external service or an API key.

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
}

export interface UserStatsPayload {
  user_id: string;
  username: string;
  iq_points: number;
  student_level: number;
  unlocked_students: string[];
  active_student_id: string;
  history: unknown[];
}

export interface LeaderboardUser {
  user_id: string;
  username: string;
  iq_points: number;
}

const TOKEN_KEY = 'feynit_token';
const USER_KEY = 'feynit_user';

// Base URL for API calls. In development, Vite proxies /api to localhost:3001.
// In production (Netlify), set VITE_API_BASE_URL to your backend URL (e.g., https://feynit-backend.onrender.com)
// or use Netlify redirects (configured in netlify.toml) to proxy /api/* to the backend.
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '';

function readItem(key: string): string | null {
  try {
    return localStorage.getItem(key) ?? sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSession(user: AuthUser, token: string, remember: boolean) {
  clearSession();
  const storage = remember ? localStorage : sessionStorage;
  storage.setItem(TOKEN_KEY, token);
  storage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
  } catch {}
}

class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  };
  const token = readItem(TOKEN_KEY);
  if (token) headers.Authorization = `Bearer ${token}`;

  const url = `${API_BASE_URL}${path}`;

  let response: Response;
  try {
    response = await fetch(url, { ...init, headers });
  } catch {
    throw new ApiError('Server nije dostupan. Proveri da li backend radi.', 0);
  }

  const raw = await response.text();
  let payload: any = null;
  if (raw) {
    try { payload = JSON.parse(raw); } catch { payload = null; }
  }

  if (!response.ok) {
    throw new ApiError(payload?.error || `Greška (${response.status})`, response.status);
  }
  return payload as T;
}

export const api = {
  getStoredUser(): AuthUser | null {
    const raw = readItem(USER_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as AuthUser;
      return parsed?.id ? parsed : null;
    } catch {
      return null;
    }
  },

  async signUp(email: string, password: string, displayName: string, remember = true): Promise<AuthUser> {
    const data = await request<{ user: AuthUser; token: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, displayName }),
    });
    writeSession(data.user, data.token, remember);
    return data.user;
  },

  async signIn(email: string, password: string, remember = true): Promise<AuthUser> {
    const data = await request<{ user: AuthUser; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    writeSession(data.user, data.token, remember);
    return data.user;
  },

  async signOut(): Promise<void> {
    try {
      await request('/api/auth/logout', { method: 'POST' });
    } catch {}
    clearSession();
  },

  /** Returns null when this account has no saved stats yet (first login). */
  async getStats(userId: string): Promise<UserStatsPayload | null> {
    try {
      return await request<UserStatsPayload>(`/api/user-stats/${encodeURIComponent(userId)}`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  },

  async saveStats(stats: UserStatsPayload): Promise<void> {
    await request('/api/user-stats', { method: 'POST', body: JSON.stringify(stats) });
  },

  async getTopUsers(limit = 50): Promise<LeaderboardUser[]> {
    const rows = await request<LeaderboardUser[]>(`/api/user-stats/top?limit=${limit}`);
    return Array.isArray(rows) ? rows : [];
  },
};

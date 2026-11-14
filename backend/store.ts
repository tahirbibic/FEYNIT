import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";

// Everything the app used to keep in Supabase (users, sessions, user stats,
// leaderboard and the documents library) now lives in a plain JSON file plus a
// local uploads folder. No external service, no keys, no network calls.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");
export const UPLOAD_DIR = path.join(DATA_DIR, "uploads");

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SCRYPT_KEYLEN = 64;

export interface User {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  password_salt: string;
  created_at: string;
}

export interface Session {
  token: string;
  user_id: string;
  created_at: string;
  expires_at: string;
}

export interface UserStatsRow {
  user_id: string;
  username: string;
  iq_points: number;
  student_level: number;
  unlocked_students: string[];
  active_student_id: string;
  history: unknown[];
  updated_at: string;
}

export interface LeaderboardRow {
  username: string;
  score: number;
  updated_at: string;
}

export interface DocumentRow {
  id: string;
  name: string;
  subject: string;
  storage_path: string;
  extracted_text: string | null;
  file_size: number;
  created_at: string;
}

interface Database {
  users: User[];
  sessions: Session[];
  user_stats: UserStatsRow[];
  leaderboard: LeaderboardRow[];
  documents: DocumentRow[];
}

function emptyDatabase(): Database {
  return { users: [], sessions: [], user_stats: [], leaderboard: [], documents: [] };
}

let db: Database | null = null;

function database(): Database {
  if (db) return db;
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, "utf8")) as Partial<Database>;
    db = { ...emptyDatabase(), ...parsed };
  } catch {
    db = emptyDatabase();
  }
  const now = Date.now();
  db.sessions = db.sessions.filter(s => new Date(s.expires_at).getTime() > now);
  return db;
}

function persist(): void {
  const current = database();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(current, null, 2));
  fs.renameSync(tmp, DB_FILE); // atomic replace, so a crash mid-write can't corrupt the db
}

// ── Passwords ──────────────────────────────────────────────────────────────

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
}

function passwordMatches(password: string, user: User): boolean {
  const candidate = Buffer.from(hashPassword(password, user.password_salt), "hex");
  const stored = Buffer.from(user.password_hash, "hex");
  return candidate.length === stored.length && crypto.timingSafeEqual(candidate, stored);
}

// ── Users & sessions ───────────────────────────────────────────────────────

export function findUserByEmail(email: string): User | null {
  const normalized = email.trim().toLowerCase();
  return database().users.find(u => u.email === normalized) ?? null;
}

export function createUser(email: string, displayName: string, password: string): User {
  const salt = crypto.randomBytes(16).toString("hex");
  const user: User = {
    id: crypto.randomUUID(),
    email: email.trim().toLowerCase(),
    display_name: displayName,
    password_hash: hashPassword(password, salt),
    password_salt: salt,
    created_at: new Date().toISOString(),
  };
  database().users.push(user);
  persist();
  return user;
}

export function createSession(userId: string): Session {
  const now = Date.now();
  const session: Session = {
    token: crypto.randomBytes(32).toString("hex"),
    user_id: userId,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + SESSION_TTL_MS).toISOString(),
  };
  database().sessions.push(session);
  persist();
  return session;
}

export function verifyCredentials(email: string, password: string): User | null {
  const user = findUserByEmail(email);
  if (!user) {
    // Still burn one hash so a missing account isn't distinguishable by timing.
    hashPassword(password, "00000000000000000000000000000000");
    return null;
  }
  return passwordMatches(password, user) ? user : null;
}

export function getUserByToken(token: string): User | null {
  const session = database().sessions.find(s => s.token === token);
  if (!session) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) {
    deleteSession(token);
    return null;
  }
  return database().users.find(u => u.id === session.user_id) ?? null;
}

export function deleteSession(token: string): void {
  const current = database();
  const before = current.sessions.length;
  current.sessions = current.sessions.filter(s => s.token !== token);
  if (current.sessions.length !== before) persist();
}

// ── User stats ─────────────────────────────────────────────────────────────

export function getUserStats(userId: string): UserStatsRow | null {
  return database().user_stats.find(s => s.user_id === userId) ?? null;
}

export function upsertUserStats(input: {
  user_id: string;
  username: string;
  iq_points: number;
  student_level: number;
  unlocked_students: string[];
  active_student_id: string;
  history: unknown[];
}): UserStatsRow {
  const current = database();
  const row: UserStatsRow = { ...input, updated_at: new Date().toISOString() };
  const index = current.user_stats.findIndex(s => s.user_id === input.user_id);
  if (index === -1) current.user_stats.push(row);
  else current.user_stats[index] = row;
  persist();
  return row;
}

export function topUsers(limit: number): Array<Pick<UserStatsRow, "user_id" | "username" | "iq_points">> {
  return [...database().user_stats]
    .sort((a, b) => b.iq_points - a.iq_points)
    .slice(0, limit)
    .map(({ user_id, username, iq_points }) => ({ user_id, username, iq_points }));
}

// ── Legacy leaderboard table (/api/leaderboard) ────────────────────────────

export function leaderboardTop(limit: number): LeaderboardRow[] {
  return [...database().leaderboard].sort((a, b) => b.score - a.score).slice(0, limit);
}

export function upsertLeaderboard(username: string, score: number): void {
  const current = database();
  const existing = current.leaderboard.find(r => r.username === username);
  const updated_at = new Date().toISOString();
  if (existing) Object.assign(existing, { score, updated_at });
  else current.leaderboard.push({ username, score, updated_at });
  persist();
}

// ── Documents library ──────────────────────────────────────────────────────

export function listDocuments(): DocumentRow[] {
  return [...database().documents].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function getDocument(id: string): DocumentRow | null {
  return database().documents.find(d => d.id === id) ?? null;
}

export function saveUpload(storagePath: string, buffer: Buffer): void {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(UPLOAD_DIR, storagePath), buffer);
}

export function readUpload(storagePath: string): Buffer {
  return fs.readFileSync(path.join(UPLOAD_DIR, path.basename(storagePath)));
}

export function addDocument(input: {
  name: string;
  subject: string;
  storagePath: string;
  extractedText: string;
  fileSize: number;
}): DocumentRow {
  const row: DocumentRow = {
    id: crypto.randomUUID(),
    name: input.name,
    subject: input.subject,
    storage_path: input.storagePath,
    extracted_text: input.extractedText,
    file_size: input.fileSize,
    created_at: new Date().toISOString(),
  };
  database().documents.push(row);
  persist();
  return row;
}

export function updateDocumentText(id: string, extractedText: string): void {
  const document = getDocument(id);
  if (!document) return;
  document.extracted_text = extractedText;
  persist();
}

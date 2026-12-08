// Seed script to create demo accounts for competition judging
// Run with: npx tsx seed-demo.ts

import { createUser, createSession, upsertUserStats, findUserByEmail, type User } from "./store.js";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");
const SCRYPT_KEYLEN = 64;

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
}

function persistDb(db: any): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function loadDb(): any {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  } catch {
    return { users: [], sessions: [], user_stats: [], leaderboard: [], documents: [] };
  }
}

const DEMO_ACCOUNTS = [
  {
    email: "demo@feynit.app",
    password: "demo123",
    displayName: "Demo Profesor",
    iqPoints: 2500,
    studentLevel: 5,
    unlockedStudents: ["marko", "jovana", "stefan", "viktor", "vuk"],
    activeStudentId: "vuk",
  },
  {
    email: "demo2@feynit.app",
    password: "demo123",
    displayName: "Demo Učenik",
    iqPoints: 1200,
    studentLevel: 3,
    unlockedStudents: ["marko", "jovana", "stefan"],
    activeStudentId: "stefan",
  },
];

function updateUserPassword(user: User, newPassword: string): void {
  const salt = crypto.randomBytes(16).toString("hex");
  user.password_hash = hashPassword(newPassword, salt);
  user.password_salt = salt;
  const db = loadDb();
  const idx = db.users.findIndex((u: User) => u.id === user.id);
  if (idx >= 0) {
    db.users[idx] = user;
    persistDb(db);
  }
}

async function seedDemoAccounts() {
  console.log("🌱 Seeding demo accounts...\n");

  for (const account of DEMO_ACCOUNTS) {
    let user = findUserByEmail(account.email);

    if (!user) {
      user = createUser(account.email, account.displayName, account.password);
      console.log(`✅ Created user: ${account.displayName} (${account.email})`);
    } else {
      // Update password to ensure demo123 works
      updateUserPassword(user, account.password);
      // Update display name if different
      if (user.display_name !== account.displayName) {
        user.display_name = account.displayName;
        const db = loadDb();
        const idx = db.users.findIndex((u: User) => u.id === user.id);
        if (idx >= 0) {
          db.users[idx] = user;
          persistDb(db);
        }
      }
      console.log(`🔄 Updated user: ${account.displayName} (${account.email})`);
    }

    // Create a session so they can log in immediately
    const session = createSession(user.id);

    // Set up their stats
    upsertUserStats({
      user_id: user.id,
      username: account.displayName,
      iq_points: account.iqPoints,
      student_level: account.studentLevel,
      unlocked_students: account.unlockedStudents,
      active_student_id: account.activeStudentId,
      history: [],
    });

    console.log(`   🔑 Session token: ${session.token}`);
    console.log(`   📊 IQ: ${account.iqPoints} | Level: ${account.studentLevel} | Unlocked: ${account.unlockedStudents.join(", ")}`);
    console.log("");
  }

  console.log("🎉 Demo accounts ready!");
  console.log("\n📋 Login credentials for judges:");
  console.log("   Email: demo@feynit.app");
  console.log("   Password: demo123");
  console.log("\n   Email: demo2@feynit.app");
  console.log("   Password: demo123");
}

seedDemoAccounts().catch((err) => {
  console.error("❌ Seed failed:", err);
  process.exit(1);
});
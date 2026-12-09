// Storage using Node's built-in SQLite. Holds NO private keys and NO PINs:
// only each user's wallet address and their encrypted AbaPay API key.
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { encrypt, decrypt } from "./crypto.js";

const db = new DatabaseSync(config.dbPath);
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    telegram_id   INTEGER PRIMARY KEY,
    chat_id       INTEGER NOT NULL,
    wallet        TEXT,
    api_key_enc   TEXT,
    token         TEXT DEFAULT 'USDT',
    created_at    TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS pending (
    id            TEXT PRIMARY KEY,
    telegram_id   INTEGER NOT NULL,
    tool          TEXT NOT NULL,
    args_json     TEXT NOT NULL,
    summary       TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'waiting',
    created_at    INTEGER NOT NULL
  );
`);

export interface User {
  telegram_id: number;
  chat_id: number;
  wallet: string | null;
  token: string;
  apiKey: string | null;
}

export function upsertUser(telegramId: number, chatId: number) {
  db.prepare(
    `INSERT INTO users (telegram_id, chat_id) VALUES (?, ?)
     ON CONFLICT(telegram_id) DO UPDATE SET chat_id = excluded.chat_id`,
  ).run(telegramId, chatId);
}

export function getUser(telegramId: number): User | null {
  const row = db.prepare(`SELECT * FROM users WHERE telegram_id = ?`).get(telegramId) as
    | { telegram_id: number; chat_id: number; wallet: string | null; api_key_enc: string | null; token: string }
    | undefined;
  if (!row) return null;
  return {
    telegram_id: row.telegram_id,
    chat_id: row.chat_id,
    wallet: row.wallet,
    token: row.token,
    apiKey: row.api_key_enc ? decrypt(row.api_key_enc) : null,
  };
}

export function saveLink(telegramId: number, wallet: string, apiKey: string, token: string) {
  db.prepare(`UPDATE users SET wallet = ?, api_key_enc = ?, token = ? WHERE telegram_id = ?`).run(
    wallet,
    encrypt(apiKey),
    token,
    telegramId,
  );
}

export function forgetWallet(telegramId: number) {
  db.prepare(`UPDATE users SET wallet = NULL, api_key_enc = NULL WHERE telegram_id = ?`).run(telegramId);
}

export interface Pending {
  id: string;
  telegram_id: number;
  tool: string;
  args: Record<string, unknown>;
  summary: string;
  status: string;
  created_at: number;
}

export function createPending(telegramId: number, tool: string, args: Record<string, unknown>, summary: string): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO pending (id, telegram_id, tool, args_json, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, telegramId, tool, JSON.stringify(args), summary, Date.now());
  return id;
}

export function getPending(id: string): Pending | null {
  const row = db.prepare(`SELECT * FROM pending WHERE id = ?`).get(id) as
    | (Omit<Pending, "args"> & { args_json: string })
    | undefined;
  if (!row) return null;
  return { ...row, args: JSON.parse(row.args_json) };
}

/** Atomically move a pending payment from 'waiting' to a new status. Returns false if it was not waiting. */
export function claimPending(id: string, status: "running" | "cancelled"): boolean {
  const res = db.prepare(`UPDATE pending SET status = ? WHERE id = ? AND status = 'waiting'`).run(status, id);
  return Number(res.changes) === 1;
}

export function finishPending(id: string, status: "done" | "failed") {
  db.prepare(`UPDATE pending SET status = ? WHERE id = ?`).run(status, id);
}

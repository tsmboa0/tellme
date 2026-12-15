// What every channel calls: text in, Answer and card out. Identical questions asked within a minute share one lookup
// and one card; each user gets a few lookups a minute; every request is logged (user ids hashed) when a database is set.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import pg from "pg";
import { card } from "./card.js";
import { lookup, type Answer } from "./lookup.js";
import { resolve, type Query } from "./resolve.js";

export interface Reply { query: Query; answer: Answer; png: Buffer | null }

const db = process.env.DATABASE_URL ? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 }) : null;
const inflight = new Map<string, { at: number; p: Promise<Reply> }>();

export function hashUser(channel: string, id: string): string {
  return createHash("sha256").update(`${channel}:${id}`).digest("hex").slice(0, 16);
}

/** Per-user budget: 6 lookups a minute, 60 an hour. */
const seen = new Map<string, number[]>();
export function allowed(user: string): boolean {
  const now = Date.now();
  const ts = (seen.get(user) ?? []).filter((t) => now - t < 3600_000);
  if (ts.filter((t) => now - t < 60_000).length >= 6 || ts.length >= 60) { seen.set(user, ts); return false; }
  ts.push(now); seen.set(user, ts);
  return true;
}

export async function answer(text: string, meta: { channel: string; user: string }): Promise<Reply> {
  const query = resolve(text);
  const key = JSON.stringify(query);
  const t0 = Date.now();
  let hit = inflight.get(key);
  if (!hit || Date.now() - hit.at > 60_000) {
    const p = (async (): Promise<Reply> => {
      const a = await lookup(query);
      const png = a.kind === "none" ? null : await card(a).catch((e) => { console.error(`card: ${(e as Error).message}`); return null; });
      return { query, answer: a, png };
    })();
    hit = { at: Date.now(), p };
    inflight.set(key, hit);
    p.catch(() => inflight.delete(key));
    if (inflight.size > 500) for (const [k, v] of inflight) if (Date.now() - v.at > 60_000) inflight.delete(k);
  }
  try {
    const r = await hit.p;
    void log(meta, text, r.answer.kind, Date.now() - t0);
    return r;
  } catch (e) {
    void log(meta, text, "error", Date.now() - t0);
    throw e;
  }
}

async function log(meta: { channel: string; user: string }, query: string, kind: string, ms: number) {
  console.log(`${meta.channel} ${meta.user.slice(0, 6)} ${kind.padEnd(6)} ${String(ms).padStart(5)}ms  ${query.replace(/\s+/g, " ").slice(0, 90)}`);
  if (!db) return;
  await db.query("INSERT INTO bot_requests (channel, user_hash, query, kind, ms) VALUES ($1, $2, $3, $4, $5)", [meta.channel, meta.user, query.slice(0, 300), kind, ms])
    .catch((e) => console.error(`log: ${(e as Error).message}`));
}

// Without a database (local runs) state lives in a git-ignored file next to the package.
const STATE_FILE = new URL("../.bot-state.json", import.meta.url);
const fileState = (): Record<string, string> => { try { return JSON.parse(readFileSync(STATE_FILE, "utf8")); } catch { return {}; } };

export async function getState(key: string): Promise<string | null> {
  if (!db) return fileState()[key] ?? null;
  const { rows } = await db.query<{ value: string }>("SELECT value FROM bot_state WHERE key = $1", [key]).catch(() => ({ rows: [] as { value: string }[] }));
  return rows[0]?.value ?? null;
}
export async function setState(key: string, value: string): Promise<void> {
  if (!db) { writeFileSync(STATE_FILE, JSON.stringify({ ...fileState(), [key]: value }), { mode: 0o600 }); return; }
  await db.query("INSERT INTO bot_state (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()", [key, value])
    .catch((e) => console.error(`state: ${(e as Error).message}`));
}

export const SORRY = "Something went wrong looking that up. Try again in a minute.";
export const SLOW_DOWN = "That's a lot of lookups. Give it a minute.";

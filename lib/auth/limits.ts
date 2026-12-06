import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * Rate limits kept in PostgreSQL (`rate_limits`): failed logins and password
 * reset requests. Unlike the in-memory `allow()` in rate-limit.ts they survive
 * a restart, hold across several app instances, and the `docsku unlock` CLI
 * can clear them. Each key counts hits in a fixed window that starts at the
 * first hit.
 */

/** Failed logins allowed per window, and the window. */
export const LOGIN_LIMIT_PER_ACCOUNT = 10;
export const LOGIN_LIMIT_PER_IP = 20;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

/** Keys the CLI clears too (`cli/docsku.ts` builds the same strings). */
export const loginAccountKey = (email: string) => `login:email:${email.trim().toLowerCase()}`;
export const loginIpKey = (ip: string) => `login:ip:${ip}`;

/** True when any of the keys reached its limit in its current window. */
export async function isLimited(keys: [key: string, limit: number][]): Promise<boolean> {
  if (!keys.length) return false;
  const rows = await db.execute<{ key: string; count: number }>(
    sql`select key, count from rate_limits where key in (${sql.join(keys.map(([key]) => sql`${key}`), sql`, `)}) and reset_at > now()`,
  );
  const counts = new Map([...rows].map((row) => [row.key, row.count]));
  return keys.some(([key, limit]) => (counts.get(key) ?? 0) >= limit);
}

/** Counts one hit for each key; a key whose window ended starts a new one. */
export async function recordHit(keys: string[], windowMs: number) {
  for (const key of keys) {
    await db.execute(sql`
      insert into rate_limits (key, count, reset_at) values (${key}, 1, now() + make_interval(secs => ${windowMs / 1000}))
      on conflict (key) do update set
        count = case when rate_limits.reset_at <= now() then 1 else rate_limits.count + 1 end,
        reset_at = case when rate_limits.reset_at <= now() then excluded.reset_at else rate_limits.reset_at end`);
  }
}

export async function clearHits(...keys: string[]) {
  if (!keys.length) return;
  await db.execute(sql`delete from rate_limits where key in (${sql.join(keys.map((key) => sql`${key}`), sql`, `)})`);
}

/** Counts a use of every key unless one of them is already at its limit; false means refused. */
export async function allowHit(keys: [key: string, limit: number][], windowMs: number): Promise<boolean> {
  if (await isLimited(keys)) return false;
  await recordHit(keys.map(([key]) => key), windowMs);
  return true;
}

/** Lower-cased emails of accounts locked by failed logins right now (Pengguna shows "Terkunci"). */
export async function lockedEmails(): Promise<Set<string>> {
  const rows = await db.execute<{ key: string }>(
    sql`select key from rate_limits where key like 'login:email:%' and reset_at > now() and count >= ${LOGIN_LIMIT_PER_ACCOUNT}`,
  );
  return new Set([...rows].map((row) => row.key.slice("login:email:".length)));
}

/** Drops ended windows; called from the scheduler tick. */
export async function pruneRateLimits() {
  try {
    await db.execute(sql`delete from rate_limits where reset_at < now() - interval '1 hour'`);
  } catch (error) {
    console.error("[limits] gagal membersihkan batas lama", error);
  }
}

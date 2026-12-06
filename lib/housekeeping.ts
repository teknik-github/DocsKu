import "server-only";
import { pruneRateLimits } from "@/lib/auth/limits";
import { prunePasswordResets } from "@/lib/auth/password-reset";
import { pruneTrash } from "@/lib/pages/trash";

const EVERY_MS = 60 * 60 * 1000;
const state = globalThis as unknown as { __docskuHousekeepingAt?: number };

/** Hourly from the scheduler tick: ended rate-limit windows, old reset links, trash past its 30 days. */
export async function runHousekeeping() {
  const now = Date.now();
  if (state.__docskuHousekeepingAt && now - state.__docskuHousekeepingAt < EVERY_MS) return;
  state.__docskuHousekeepingAt = now;
  await pruneRateLimits();
  await prunePasswordResets();
  await pruneTrash();
}

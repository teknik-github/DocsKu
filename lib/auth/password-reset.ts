import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { hashPassword } from "@/lib/auth/password";
import { clearHits, loginAccountKey } from "@/lib/auth/limits";
import { logActivity } from "@/lib/activity";
import { emailReady, readEmailSettings, type StoredEmailSettings } from "@/lib/notifications/settings";
import { fromHeader, mailer } from "@/lib/notifications/deliver";
import { siteName } from "@/lib/notifications/dispatch";
import { renderEmail } from "@/lib/notifications/templates";

/**
 * "Lupa password": a single-use link by email. Only the SHA-256 of the token
 * is stored (`password_resets`); a link lasts RESET_MINUTES, a new request
 * replaces the previous link, and using one signs the account out everywhere.
 */
export const RESET_MINUTES = 30;
export const RESET_PATH = "/admin/login/atur-ulang";

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * Base of the link in the email. Never the address of the request asking for
 * it: anyone can send a forged Host header, which would mail a victim a link to
 * another site carrying their token. SITE_URL, else the dashboard address saved
 * by an admin with the email settings.
 */
function linkOrigin(settings: StoredEmailSettings): string | null {
  return process.env.SITE_URL?.replace(/\/+$/, "") || settings.origin || null;
}

/** Whether "Lupa password" can send links: email is set up and the site's address is known. */
export async function passwordResetAvailable(): Promise<boolean> {
  const settings = await readEmailSettings();
  return emailReady(settings) && Boolean(linkOrigin(settings));
}

/**
 * Sends a reset link when `email` belongs to an account. Runs after the
 * response (`after()`), so the answer and its timing are the same whether the
 * account exists or not. Errors go to the server log only.
 */
export async function sendPasswordReset(email: string, ip: string | null) {
  try {
    const settings = await readEmailSettings();
    const origin = linkOrigin(settings);
    if (!emailReady(settings) || !origin) return;
    const [user] = await db
      .select({ id: schema.users.id, name: schema.users.name, email: schema.users.email })
      .from(schema.users)
      .where(eq(schema.users.email, email));
    if (!user) return;

    const token = randomBytes(32).toString("base64url");
    await db.transaction(async (tx) => {
      // One live link per account; expired and used ones go too.
      await tx.delete(schema.passwordResets).where(eq(schema.passwordResets.userId, user.id));
      await tx.insert(schema.passwordResets).values({
        id: hashToken(token),
        userId: user.id,
        expiresAt: sql`now() + make_interval(mins => ${RESET_MINUTES})`,
      });
    });

    const name = await siteName();
    const content = renderEmail({
      siteName: name,
      subject: `[${name}] Atur ulang password`,
      heading: "Atur ulang password Anda",
      lines: [
        `Halo ${user.name}, ada permintaan untuk mengatur ulang password akun ${user.email}.`,
        `Tautan di bawah berlaku ${RESET_MINUTES} menit dan hanya bisa dipakai sekali. Setelah password diganti, akun ini dikeluarkan dari semua perangkat.`,
        "Kalau Anda tidak memintanya, abaikan email ini. Password Anda tidak berubah.",
      ],
      action: { label: "Atur password baru", url: `${origin}${RESET_PATH}?token=${token}` },
      footer: `Email akun dari ${name}. Dikirim karena ada permintaan atur ulang password untuk alamat ini.`,
    });
    await mailer(settings).sendMail({ from: fromHeader(settings), to: user.email, subject: content.subject, text: content.text, html: content.html });
    await logActivity({ user: null, action: "auth.reset_request", target: { type: "user", id: user.id, label: user.name }, meta: { ip } });
  } catch (error) {
    console.error("[password-reset] gagal mengirim tautan", error instanceof Error ? error.message : error);
  }
}

/** The account a token belongs to, while it is unused and not expired. */
export async function readResetToken(token: string) {
  if (!/^[\w-]{20,100}$/.test(token)) return null;
  const [row] = await db
    .select({ userId: schema.users.id, name: schema.users.name, email: schema.users.email })
    .from(schema.passwordResets)
    .innerJoin(schema.users, eq(schema.passwordResets.userId, schema.users.id))
    .where(and(eq(schema.passwordResets.id, hashToken(token)), isNull(schema.passwordResets.usedAt), gt(schema.passwordResets.expiresAt, sql`now()`)));
  return row ?? null;
}

/**
 * Sets the new password if the token is still good, and uses it up. Every
 * session and half-finished 2FA login of the account ends; 2FA itself stays on.
 */
export async function completePasswordReset(token: string, password: string): Promise<{ name: string; email: string } | null> {
  const account = await readResetToken(token);
  if (!account) return null;
  const passwordHash = await hashPassword(password);
  const done = await db.transaction(async (tx) => {
    // Claim the token first: of two simultaneous submits only one gets a row back.
    const [claimed] = await tx
      .update(schema.passwordResets)
      .set({ usedAt: sql`now()` })
      .where(and(eq(schema.passwordResets.id, hashToken(token)), isNull(schema.passwordResets.usedAt), gt(schema.passwordResets.expiresAt, sql`now()`)))
      .returning({ userId: schema.passwordResets.userId });
    if (!claimed) return false;
    await tx.update(schema.users).set({ passwordHash }).where(eq(schema.users.id, claimed.userId));
    await tx.delete(schema.sessions).where(eq(schema.sessions.userId, claimed.userId));
    await tx.delete(schema.loginChallenges).where(eq(schema.loginChallenges.userId, claimed.userId));
    return true;
  });
  if (!done) return null;
  await clearHits(loginAccountKey(account.email));
  await logActivity({ user: { id: account.userId, name: account.name }, action: "auth.reset_password" });
  return { name: account.name, email: account.email };
}

/** "Password Anda diganti": so the owner notices a reset they didn't ask for. */
export async function sendPasswordChangedNotice(account: { name: string; email: string }) {
  try {
    const settings = await readEmailSettings();
    if (!emailReady(settings)) return;
    const name = await siteName();
    const content = renderEmail({
      siteName: name,
      subject: `[${name}] Password Anda diganti`,
      heading: "Password Anda baru saja diganti",
      lines: [
        `Halo ${account.name}, password akun ${account.email} diganti lewat tautan atur ulang, dan akun ini dikeluarkan dari semua perangkat.`,
        "Kalau bukan Anda yang melakukannya, segera hubungi admin tim Anda.",
      ],
      footer: `Email akun dari ${name}.`,
    });
    await mailer(settings).sendMail({ from: fromHeader(settings), to: account.email, subject: content.subject, text: content.text, html: content.html });
  } catch (error) {
    console.error("[password-reset] gagal mengirim pemberitahuan", error instanceof Error ? error.message : error);
  }
}

/** Drops used and expired links; called from the scheduler tick. */
export async function prunePasswordResets() {
  try {
    await db.delete(schema.passwordResets).where(or(lt(schema.passwordResets.expiresAt, sql`now() - interval '1 day'`), sql`${schema.passwordResets.usedAt} < now() - interval '1 day'`));
  } catch (error) {
    console.error("[password-reset] gagal membersihkan tautan lama", error);
  }
}

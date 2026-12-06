/**
 * Server-side account recovery: `docsku <command>`.
 *
 * In the production container (bundled to /app/cli/docsku.mjs by `pnpm build:cli`,
 * on the PATH as `docsku`):
 *   docker compose … exec app docsku reset-password admin@contoh.com
 *   pnpm prod:cli reset-password admin@contoh.com          (same, from the host)
 * In development (reads DATABASE_URL from .env.local):
 *   pnpm docsku reset-password admin@contoh.com
 *
 * It talks to PostgreSQL directly (DATABASE_URL), so it works while nobody can
 * sign in. Anyone who can run it already controls the server, so it asks for
 * nothing else. Every change is written to the activity log as "CLI server".
 */
import { randomInt } from "node:crypto";
import { existsSync } from "node:fs";
import postgres from "postgres";
import { hashPassword } from "../lib/auth/password";

const MIN_LENGTH = 10; // same rule as passwordSchema in lib/validation.ts
const MAX_LENGTH = 200;
const ACTOR = "CLI server";
// Same keys and limit as lib/auth/limits.ts (failed logins in the rate_limits table).
const LOGIN_LIMIT_PER_ACCOUNT = 10;
const accountKey = (email: string) => `login:email:${email.trim().toLowerCase()}`;

const HELP = `Docsku CLI: pemulihan akun dari server.

Pemakaian:
  docsku users                          Daftar akun (email, peran, 2FA)
  docsku reset-password <email>         Atur password baru (ditanyakan tanpa ditampilkan)
      --generate                        Buat password acak dan tampilkan sekali
      --password-stdin                  Baca password dari stdin (untuk skrip)
      --reset-2fa                       Sekalian matikan verifikasi dua langkah
  docsku reset-2fa <email>              Matikan verifikasi dua langkah akun itu
  docsku unlock <email>                 Buka kunci akun yang terkunci karena salah password
      --all                             Buka semua kunci masuk (akun dan IP)
  docsku help                           Bantuan ini

Setelah reset, akun itu dikeluarkan dari semua perangkat dan kuncinya dibuka.`;

class CliError extends Error {}

function connect() {
  if (!process.env.DATABASE_URL && existsSync(".env.local")) process.loadEnvFile(".env.local");
  const url = process.env.DATABASE_URL;
  if (!url) throw new CliError("DATABASE_URL belum diatur.");
  return postgres(url, { max: 1, onnotice: () => {}, connect_timeout: 10 });
}

type Sql = ReturnType<typeof connect>;
type Account = { id: string; name: string; email: string; role: string; totp: boolean };

async function findAccount(sql: Sql, email: string | undefined): Promise<Account> {
  if (!email) throw new CliError("Sebutkan email akunnya. Contoh: docsku reset-password admin@contoh.com");
  const [account] = await sql<Account[]>`
    select id, name, email, role, totp_enabled_at is not null as totp
    from users where lower(email) = lower(${email.trim()})`;
  if (!account) throw new CliError(`Tidak ada akun dengan email ${email}. Lihat daftarnya dengan: docsku users`);
  return account;
}

async function logActivity(sql: Sql, action: string, account: Account, meta: Record<string, unknown> = {}) {
  await sql`
    insert into activity_log (user_id, actor_name, action, target_type, target_id, target_label, meta)
    values (null, ${ACTOR}, ${action}, 'user', ${account.id}, ${account.name.slice(0, 200)}, ${sql.json({ via: "cli", ...meta })})`;
}

/** Reads a line from the terminal without echoing it. */
function askHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") return finish(), resolve(value);
        if (char === "\u0003" || char === "\u0004") return finish(), reject(new CliError("Dibatalkan."));
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " ") value += char;
      }
    };
    process.stdout.write(question);
    stdin.setEncoding("utf8");
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

async function readStdin(): Promise<string> {
  let data = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) data += chunk;
  return data.replace(/\r?\n$/, "");
}

function generatePassword(): string {
  // No look-alike characters (0/O, 1/l/I), so it can be read out or typed from a screen.
  const alphabet = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 20 }, () => alphabet[randomInt(alphabet.length)]).join("");
}

function checkLength(password: string) {
  if (password.length < MIN_LENGTH) throw new CliError(`Password minimal ${MIN_LENGTH} karakter.`);
  if (password.length > MAX_LENGTH) throw new CliError("Password terlalu panjang.");
}

async function newPassword(flags: Set<string>): Promise<{ password: string; generated: boolean }> {
  if (flags.has("--generate")) return { password: generatePassword(), generated: true };
  if (flags.has("--password-stdin")) {
    const password = await readStdin();
    checkLength(password);
    return { password, generated: false };
  }
  if (!process.stdin.isTTY) {
    throw new CliError("Tidak ada terminal untuk mengetik password. Pakai --generate, --password-stdin, atau `docker compose exec` tanpa -T.");
  }
  const password = await askHidden("Password baru: ");
  checkLength(password);
  if ((await askHidden("Ulangi password baru: ")) !== password) throw new CliError("Kedua password tidak sama.");
  return { password, generated: false };
}

async function listUsers(sql: Sql) {
  const rows = await sql<{ email: string; name: string; role: string; totp: boolean; locked: boolean }[]>`
    select u.email, u.name, u.role, u.totp_enabled_at is not null as totp,
      exists (select 1 from rate_limits r where r.key = 'login:email:' || lower(u.email) and r.reset_at > now() and r.count >= ${LOGIN_LIMIT_PER_ACCOUNT}) as locked
    from users u order by u.role, lower(u.email)`;
  if (!rows.length) return console.log("Belum ada akun. Buka /admin/setup untuk membuat admin pertama.");
  const width = Math.max(5, ...rows.map((row) => row.email.length));
  console.log(`${"EMAIL".padEnd(width)}  ${"PERAN".padEnd(11)}  2FA    KUNCI     NAMA`);
  for (const row of rows) {
    console.log(`${row.email.padEnd(width)}  ${row.role.padEnd(11)}  ${(row.totp ? "aktif" : "-").padEnd(5)}  ${(row.locked ? "terkunci" : "-").padEnd(8)}  ${row.name}`);
  }
  if (rows.some((row) => row.locked)) console.log("\nAkun terkunci karena terlalu banyak percobaan masuk yang gagal. Buka dengan: docsku unlock <email>");
}

async function resetPassword(sql: Sql, email: string | undefined, flags: Set<string>) {
  const account = await findAccount(sql, email);
  const { password, generated } = await newPassword(flags);
  const resetTwoFactor = flags.has("--reset-2fa") && account.totp;
  const hash = await hashPassword(password);
  await sql.begin(async (tx) => {
    await tx`update users set password_hash = ${hash} where id = ${account.id}`;
    if (resetTwoFactor) await tx`update users set totp_secret = null, totp_enabled_at = null, recovery_codes = '{}' where id = ${account.id}`;
    // Signed out everywhere, and a login half-way through 2FA with the old password can't finish.
    await tx`delete from sessions where user_id = ${account.id}`;
    await tx`delete from login_challenges where user_id = ${account.id}`;
    await tx`delete from rate_limits where key = ${accountKey(account.email)}`;
  });
  await logActivity(sql, "user.password_reset", account);
  if (resetTwoFactor) await logActivity(sql, "user.2fa_reset", account);

  console.log(`Password ${account.name} <${account.email}> sudah diganti; akun ini dikeluarkan dari semua perangkat.`);
  if (generated) console.log(`Password baru: ${password}\nSimpan sekarang, password ini tidak ditampilkan lagi. Ganti lewat Profil → Keamanan setelah masuk.`);
  if (resetTwoFactor) console.log("Verifikasi dua langkah dimatikan; aktifkan lagi lewat Profil setelah masuk.");
  else if (account.totp) console.log("Akun ini memakai verifikasi dua langkah. Kalau aplikasinya juga hilang, tambahkan --reset-2fa atau jalankan: docsku reset-2fa " + account.email);
}

async function resetTwoFactor(sql: Sql, email: string | undefined) {
  const account = await findAccount(sql, email);
  if (!account.totp) return console.log(`${account.email} tidak memakai verifikasi dua langkah.`);
  await sql.begin(async (tx) => {
    await tx`update users set totp_secret = null, totp_enabled_at = null, recovery_codes = '{}' where id = ${account.id}`;
    await tx`delete from login_challenges where user_id = ${account.id}`;
  });
  await logActivity(sql, "user.2fa_reset", account);
  console.log(`Verifikasi dua langkah ${account.name} <${account.email}> dimatikan. Masuk dengan password saja, lalu aktifkan lagi lewat Profil.`);
}

async function unlock(sql: Sql, email: string | undefined, flags: Set<string>) {
  if (flags.has("--all")) {
    if (email) throw new CliError("Pakai salah satu: docsku unlock <email> atau docsku unlock --all.");
    const removed = await sql`delete from rate_limits where key like 'login:%' returning key`;
    await sql`
      insert into activity_log (user_id, actor_name, action, meta)
      values (null, ${ACTOR}, 'user.unlock', ${sql.json({ via: "cli", all: true, count: removed.length })})`;
    return console.log(removed.length ? `${removed.length} kunci masuk dibuka (akun dan IP).` : "Tidak ada kunci masuk yang aktif.");
  }
  const account = await findAccount(sql, email);
  const removed = await sql`delete from rate_limits where key = ${accountKey(account.email)} returning count, reset_at > now() as active`;
  const wasLocked = removed.some((row) => row.active && row.count >= LOGIN_LIMIT_PER_ACCOUNT);
  await logActivity(sql, "user.unlock", account);
  console.log(
    wasLocked
      ? `Kunci ${account.name} <${account.email}> dibuka; akun ini bisa mencoba masuk lagi.`
      : `${account.email} tidak sedang terkunci; hitungan percobaan gagalnya dikosongkan. Kalau masih ditolak dari IP yang sama, jalankan: docsku unlock --all`,
  );
}

async function main(argv: string[]) {
  const flags = new Set(argv.filter((arg) => arg.startsWith("--")));
  const [command, email] = argv.filter((arg) => !arg.startsWith("--"));
  if (!command || command === "help" || flags.has("--help")) return console.log(HELP);
  if (!["users", "reset-password", "reset-2fa", "unlock"].includes(command)) throw new CliError(`Perintah tidak dikenal: ${command}\n\n${HELP}`);
  const known = command === "reset-password" ? ["--generate", "--password-stdin", "--reset-2fa"] : command === "unlock" ? ["--all"] : [];
  const unknown = [...flags].filter((flag) => !known.includes(flag));
  if (unknown.length) throw new CliError(`Opsi tidak dikenal untuk ${command}: ${unknown.join(", ")}`);
  if (flags.has("--generate") && flags.has("--password-stdin")) throw new CliError("Pilih salah satu: --generate atau --password-stdin.");

  const sql = connect();
  try {
    if (command === "users") await listUsers(sql);
    else if (command === "reset-password") await resetPassword(sql, email, flags);
    else if (command === "unlock") await unlock(sql, email, flags);
    else await resetTwoFactor(sql, email);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main(process.argv.slice(2)).catch((error) => {
  if (error instanceof CliError) console.error(error.message);
  else console.error("Gagal:", error instanceof Error ? error.message : error);
  process.exit(1);
});

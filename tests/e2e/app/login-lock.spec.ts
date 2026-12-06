import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hashPassword } from "@/lib/auth/password";
import { ADMIN, expect, login, test, uid } from "../support/fixtures";
import { ROOT } from "../support/env";

const run = promisify(execFile);

/**
 * Failed logins are counted in PostgreSQL (`rate_limits`), so a lock survives
 * a restart, an admin can lift it in Pengguna, and `docsku unlock` can too.
 */
test.describe("login lock", () => {
  test("ten wrong passwords lock the account; Pengguna and the CLI unlock it", async ({ browser, page, db, state }) => {
    const email = `kunci-${uid()}@e2e.test`;
    const password = "password-benar-123";
    const name = `Terkunci ${uid()}`;
    await db`insert into users (email, name, password_hash, role) values (${email}, ${name}, ${await hashPassword(password)}, 'editor')`;
    try {
      for (let i = 0; i < 10; i++) {
        await login(page, { email, password: "salah-sekali-123", name });
        await expect(page.getByText("Email atau password salah.")).toBeVisible();
      }
      // Locked: even the right password is refused, and the count is in the database.
      await login(page, { email, password, name });
      await expect(page.getByText("Terlalu banyak percobaan")).toBeVisible();
      const [row] = await db`select count from rate_limits where key = ${`login:email:${email}`} and reset_at > now()`;
      expect(row.count).toBe(10);

      // An admin sees "Terkunci" in Pengguna and opens it.
      const adminContext = await browser.newContext({ storageState: ADMIN });
      const admin = await adminContext.newPage();
      await admin.goto("/admin/users");
      await admin.getByRole("button", { name: `Buka kunci ${name}` }).click();
      await expect(admin.getByText(`Kunci ${name} dibuka.`)).toBeVisible();
      await adminContext.close();
      await login(page, { email, password, name });
      await page.waitForURL((url) => !url.pathname.startsWith("/admin/login"));

      // Locked again, then `docsku unlock <email>` from the server.
      await db`insert into rate_limits (key, count, reset_at) values (${`login:email:${email}`}, 10, now() + interval '15 minutes')
        on conflict (key) do update set count = 10, reset_at = excluded.reset_at`;
      const { stdout } = await run(`${ROOT}/node_modules/.bin/tsx`, ["cli/docsku.ts", "unlock", email], { cwd: ROOT, env: { ...process.env, DATABASE_URL: state.databaseUrl } });
      expect(stdout).toContain("dibuka");
      expect((await db`select key from rate_limits where key = ${`login:email:${email}`}`).length).toBe(0);
      const actions = (await db`select action, actor_name from activity_log where target_id = (select id::text from users where email = ${email}) and action = 'user.unlock'`).map((r) => r.actor_name);
      expect(actions).toEqual(expect.arrayContaining(["CLI server"]));
    } finally {
      await db`delete from rate_limits where key = ${`login:email:${email}`}`;
      await db`delete from users where email = ${email}`;
    }
  });
});

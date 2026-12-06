import { hashPassword } from "@/lib/auth/password";
import { expect, login, test, uid } from "../support/fixtures";
import { decodeMail, smtpSink } from "../support/smtp";

/**
 * "Lupa password": a single-use link by email (to a local SMTP sink). In
 * `site/` because it switches the site's email settings on.
 */
test.describe("forgot password", () => {
  test("without email set up, the page points to the admin or the CLI", async ({ page, db }) => {
    await db`delete from settings where key = 'email'`;
    await page.goto("/admin/login");
    await page.getByRole("link", { name: "Lupa password?" }).click();
    await expect(page).toHaveURL(/\/admin\/login\/lupa$/);
    await expect(page.getByText("Pengiriman email belum diatur")).toBeVisible();
    await expect(page.getByText("docsku reset-password")).toBeVisible();
  });

  test("a reset link sets a new password once and signs the account out everywhere", async ({ browser, page, db, state }) => {
    const sink = await smtpSink();
    const email = `lupa-${uid()}@e2e.test`;
    const name = "Lupa Sandi";
    const oldPassword = "password-lama-123";
    const newPassword = "password-baru-456";
    await db`insert into users (email, name, password_hash, role) values (${email}, ${name}, ${await hashPassword(oldPassword)}, 'editor')`;
    const settings = { enabled: true, host: "127.0.0.1", port: sink.port, security: "none", user: "", password: "", fromName: "", fromAddress: "docs@contoh.test", origin: state.baseURL };
    await db`insert into settings (key, value) values ('email', ${db.json(settings)}) on conflict (key) do update set value = excluded.value`;
    const other = await browser.newContext();
    try {
      // A session elsewhere that the reset must end.
      const elsewhere = await other.newPage();
      await login(elsewhere, { email, password: oldPassword, name });
      await elsewhere.waitForURL((url) => !url.pathname.startsWith("/admin/login"));

      // An unknown address gets the same answer and no email.
      await page.goto("/admin/login/lupa");
      await page.getByLabel("Email akun").fill(`tidak-ada-${uid()}@e2e.test`);
      await page.getByRole("button", { name: "Kirim tautan atur ulang" }).click();
      await expect(page.getByText(/tautan untuk mengatur ulang password sudah dikirim/)).toBeVisible();

      await page.goto("/admin/login/lupa");
      await page.getByLabel("Email akun").fill(email.toUpperCase());
      await page.getByRole("button", { name: "Kirim tautan atur ulang" }).click();
      await expect(page.getByText(/tautan untuk mengatur ulang password sudah dikirim/)).toBeVisible();
      await expect.poll(() => sink.mails.filter((m) => m.rcpt.includes(email)).length, { timeout: 15_000 }).toBe(1);
      expect(sink.mails.length).toBe(1);
      const body = decodeMail(sink.mails[0].data);
      const link = body.match(/https?:\/\/[^\s"<>]+\/admin\/login\/atur-ulang\?token=[\w-]+/)?.[0];
      expect(link, "reset link in the email").toBeTruthy();
      expect(link!.slice(0, state.baseURL.length)).toBe(state.baseURL);
      const [{ n: stored }] = await db`select count(*)::int as n from password_resets r join users u on u.id = r.user_id where u.email = ${email}`;
      expect(stored).toBe(1);

      // New password; the link is used up afterwards.
      await page.goto(link!);
      await expect(page.getByText(`Untuk akun ${email}`)).toBeVisible();
      await page.getByRole("textbox", { name: /^Password baru/ }).fill(newPassword);
      await page.getByLabel("Ulangi password baru").fill(newPassword);
      await page.getByRole("button", { name: "Simpan password baru" }).click();
      await expect(page).toHaveURL(/\/admin\/login\?diatur=1/);
      await expect(page.getByText("Password baru sudah disimpan")).toBeVisible();
      await page.goto(link!);
      await expect(page.getByText("Tautan ini sudah tidak berlaku")).toBeVisible();

      // Signed out elsewhere; the old password no longer works, the new one does.
      await elsewhere.goto("/admin");
      await expect(elsewhere).toHaveURL(/\/admin\/login/);
      await login(page, { email, password: oldPassword, name });
      await expect(page.getByText("Email atau password salah.")).toBeVisible();
      await login(page, { email, password: newPassword, name });
      await page.waitForURL((url) => !url.pathname.startsWith("/admin/login"));

      // The owner is told, and both steps are in the activity log.
      await expect.poll(() => sink.mails.some((m) => m.rcpt.includes(email) && /Password Anda baru saja diganti/.test(decodeMail(m.data))), { timeout: 15_000 }).toBe(true);
      const actions = (await db`select action from activity_log where target_id = (select id::text from users where email = ${email}) or (action = 'auth.reset_password' and user_id = (select id from users where email = ${email}))`).map((r) => r.action);
      expect(actions).toEqual(expect.arrayContaining(["auth.reset_request", "auth.reset_password"]));
    } finally {
      await other.close();
      sink.close();
      await db`delete from settings where key = 'email'`;
      await db`delete from rate_limits where key like ${`reset:%${email}`}`;
      await db`delete from users where email = ${email}`;
    }
  });
});

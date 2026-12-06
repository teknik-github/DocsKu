import { ADMIN, createPage, expect, refreshCache, test, uid } from "../support/fixtures";

/**
 * Snippets: `{{variables}}` and reusable blocks, filled in for readers and
 * changed everywhere at once. In `site/` because the library is site-wide.
 */
test.use({ storageState: ADMIN });

test.describe("snippets", () => {
  test("variables and blocks are filled in for readers and follow every change", async ({ page, db, state }) => {
    const key = `versi${uid().replace(/[^a-z]/g, "")}`;
    const blockKey = `dukungan-${uid().replace(/[^a-z]/g, "")}`;
    const slug = `snippet-${uid()}`;
    try {
      // A variable and a block, made in /admin/snippets.
      await page.goto("/admin/snippets");
      await page.getByLabel("Nama variabel baru").fill(key);
      await page.getByLabel("Nilai variabel baru").fill("2.4.1");
      await page.getByRole("button", { name: "Tambah" }).click();
      await expect(page.getByText(`Variabel {{${key}}} ditambahkan.`)).toBeVisible();

      await page.getByRole("button", { name: "Blok baru" }).click();
      await page.getByLabel("Judul blok").fill("Kontak dukungan");
      await page.getByLabel("Nama blok").fill(blockKey);
      await page.getByLabel("Isi blok").fill(`Butuh bantuan untuk versi {{${key}}}? Tulis ke tim.\n\n<Tip>Sertakan log galat.</Tip>`);
      await page.getByRole("button", { name: "Buat blok" }).click();
      await expect(page.getByText("Blok “Kontak dukungan” dibuat.")).toBeVisible();

      // A page using both: the variable in text and code, the block as a node.
      const pageId = await createPage(db, state, { slug, title: `Snippet ${slug}`, body: `Pasang versi {{${key}}} sekarang.` });
      const content = {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: `Pasang versi {{${key}}} sekarang.` }] },
          { type: "codeBlock", attrs: { language: "bash" }, content: [{ type: "text", text: `npm install app@{{${key}}}` }] },
          { type: "snippet", attrs: { name: blockKey } },
          { type: "paragraph", content: [{ type: "text", text: "Yang tidak dikenal tetap {{tidak-ada}}." }] },
        ],
      };
      await db`update pages set content = ${db.json(content)}, draft_content = ${db.json(content)} where id = ${pageId}`;
      await refreshCache(state);

      await page.goto(`/docs/${slug}`);
      const article = page.locator("article").first();
      await expect(article).toContainText("Pasang versi 2.4.1 sekarang.");
      await expect(article).toContainText("npm install app@2.4.1");
      await expect(article).toContainText("Butuh bantuan untuk versi 2.4.1? Tulis ke tim.");
      await expect(article).toContainText("Sertakan log galat.");
      await expect(article).toContainText("{{tidak-ada}}");
      await expect(article).not.toContainText(`{{${key}}}`);
      const full = await (await page.request.get("/llms-full.txt")).text();
      if (full.includes(slug)) expect(full).not.toContain(`{{${key}}}`);

      // The editor keeps the placeholders: the block as a card, the variable highlighted.
      await page.goto(`/admin/pages/${pageId}`);
      await expect(page.getByTestId("snippet-node")).toContainText("Kontak dukungan");
      await expect(page.locator(".snippet-var").first()).toHaveAttribute("title", "Pembaca melihat: 2.4.1");
      await expect(page.locator(".snippet-var-unknown")).toHaveCount(1);

      // Changing the value once changes the page, without publishing it again.
      await page.goto("/admin/snippets");
      await expect(page.getByTestId("snippet-variable").filter({ hasText: `{{${key}}}` })).toContainText("Dipakai di 1 halaman");
      await page.getByRole("button", { name: `Ubah ${key}` }).click();
      await page.getByLabel(`Nilai ${key}`).fill("3.0.0");
      await page.getByRole("button", { name: "Simpan", exact: true }).click();
      await expect(page.getByText(`{{${key}}} diperbarui di semua halaman.`)).toBeVisible();
      await page.goto(`/docs/${slug}`);
      await expect(page.locator("article").first()).toContainText("Pasang versi 3.0.0 sekarang.");
      await expect(page.locator("article").first()).toContainText("Butuh bantuan untuk versi 3.0.0?");
    } finally {
      await db`delete from pages where slug = ${slug}`;
      await db`delete from settings where key = 'snippets'`;
      await refreshCache(state);
    }
  });
});

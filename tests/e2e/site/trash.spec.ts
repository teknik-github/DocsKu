import { ADMIN, createPage, expect, refreshCache, test, uid } from "../support/fixtures";
import type { Page } from "@playwright/test";

/**
 * Tempat sampah: deleting moves a page (with its revisions, comments and its
 * place in the navigation) to the trash; restoring brings everything back.
 * In `site/` because it rewrites the navigation, which other specs read.
 */
test.use({ storageState: ADMIN });

type Nav = { tabs: { sections: { id: string; items: { type: string; pageId?: string }[] }[] }[] };

async function navigation(db: Parameters<typeof createPage>[0]): Promise<Nav> {
  const [row] = await db`select value from settings where key = 'navigation'`;
  return row.value as Nav;
}

const spotOf = (nav: Nav, pageId: string) => {
  for (const tab of nav.tabs) for (const section of tab.sections) {
    const index = section.items.findIndex((item) => item.type === "page" && item.pageId === pageId);
    if (index >= 0) return { section: section.id, index };
  }
  return null;
};

async function confirm(page: Page, label: string) {
  await page.getByRole("alertdialog").getByRole("button", { name: label }).click();
}

test.describe("trash", () => {
  test("delete from the editor, undo, then restore from the trash with comments, revisions and navigation", async ({ page, db, state }) => {
    const slug = `sampah-${uid()}`;
    const title = `Halaman sampah ${slug}`;
    const pageId = await createPage(db, state, { slug, title });
    // Listed second in the first section, with a comment and a revision.
    const before = await navigation(db);
    const section = before.tabs[0].sections[0];
    section.items.splice(1, 0, { type: "page", pageId });
    await db`update settings set value = ${db.json(before as never)} where key = 'navigation'`;
    await db`insert into page_comments (page_id, author_name, body, status) values (${pageId}, 'Pembaca', 'Komentar yang harus kembali', 'approved')`;
    await db`insert into page_revisions (page_id, title, description, content, reason) select id, title, '', content, 'publish' from pages where id = ${pageId}`;
    await refreshCache(state);
    expect((await page.request.get(`/docs/${slug}`)).status()).toBe(200);

    // Delete in the editor: the page goes to the trash and the list offers "Urungkan".
    await page.goto(`/admin/pages/${pageId}`);
    await page.getByRole("button", { name: "Pengaturan halaman" }).click();
    await page.getByRole("button", { name: "Hapus halaman" }).click();
    await expect(page.getByRole("alertdialog")).toContainText("tempat sampah");
    await confirm(page, "Hapus halaman");
    await expect(page).toHaveURL(/\/admin\/pages\?sampah=/);
    await expect(page.getByTestId("trash-undo")).toContainText(title);
    expect((await page.request.get(`/docs/${slug}`)).status()).toBe(404);
    expect(spotOf(await navigation(db), pageId)).toBeNull();
    const [{ n: gone }] = await db`select count(*)::int as n from page_comments where page_id = ${pageId}`;
    expect(gone).toBe(0);

    // "Urungkan" reopens the editor of the same page.
    await page.getByTestId("trash-undo").getByRole("button", { name: "Urungkan" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/pages/${pageId}$`));
    expect(spotOf(await navigation(db), pageId)).toEqual({ section: section.id, index: 1 });

    // Delete again, restore from the trash page this time.
    await page.goto(`/admin/pages/${pageId}`);
    await page.getByRole("button", { name: "Pengaturan halaman" }).click();
    await page.getByRole("button", { name: "Hapus halaman" }).click();
    await confirm(page, "Hapus halaman");
    await expect(page).toHaveURL(/\/admin\/pages\?sampah=/);
    await page.goto("/admin/pages/sampah");
    const row = page.getByTestId("trash-row").filter({ hasText: title });
    await expect(row).toContainText("1 komentar");
    await expect(row).toContainText("30 hari lagi");
    await row.getByRole("button", { name: `Pulihkan ${title}` }).click();
    await expect(page.getByText(`“${title}” dipulihkan.`)).toBeVisible();
    await expect(page.getByTestId("trash-row").filter({ hasText: title })).toHaveCount(0);

    // Same id, comment and revision back, same place in the navigation, live again.
    const [{ comments, revisions }] = await db`
      select (select count(*)::int from page_comments where page_id = ${pageId}) as comments,
             (select count(*)::int from page_revisions where page_id = ${pageId}) as revisions`;
    expect(comments).toBe(1);
    expect(revisions).toBeGreaterThanOrEqual(1);
    expect(spotOf(await navigation(db), pageId)).toEqual({ section: section.id, index: 1 });
    expect((await page.request.get(`/docs/${slug}`)).status()).toBe(200);
    await page.goto(`/docs/${slug}`);
    await expect(page.getByText("Komentar yang harus kembali")).toBeVisible();
    const actions = (await db`select action from activity_log where target_id = ${pageId} order by created_at`).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["page.trash", "page.untrash"]));

    await db`delete from pages where id = ${pageId}`;
    const nav = await navigation(db);
    nav.tabs[0].sections[0].items = nav.tabs[0].sections[0].items.filter((item) => item.pageId !== pageId);
    await db`update settings set value = ${db.json(nav as never)} where key = 'navigation'`;
    await refreshCache(state);
  });

  test("bulk delete with undo, a taken slug gets a new one, and purging is permanent", async ({ page, db, state }) => {
    const slug = `sampah-massal-${uid()}`;
    const title = `Massal ${slug}`;
    const pageId = await createPage(db, state, { slug, title, status: "draft" });

    // Bulk delete from the list, then "Urungkan" in the banner.
    await page.goto(`/admin/pages?q=${slug}`);
    await page.getByRole("row", { name: new RegExp(title) }).getByRole("checkbox").check();
    await page.getByRole("button", { name: "Hapus", exact: true }).click();
    await confirm(page, "Hapus halaman");
    await expect(page.getByTestId("trash-undo")).toContainText("1 halaman");
    await page.getByTestId("trash-undo").getByRole("button", { name: "Urungkan" }).click();
    await expect(page.getByText(`“${title}” dipulihkan.`)).toBeVisible();
    expect((await db`select id from pages where id = ${pageId}`).length).toBe(1);

    // Delete, let another page take the slug, restore: the old page gets a new address.
    await page.getByRole("row", { name: new RegExp(title) }).getByRole("checkbox").check();
    await page.getByRole("button", { name: "Hapus", exact: true }).click();
    await confirm(page, "Hapus halaman");
    await expect(page.getByTestId("trash-undo")).toBeVisible();
    const takerId = await createPage(db, state, { slug, title: `Pengganti ${slug}`, status: "draft" });
    await page.goto("/admin/pages/sampah");
    await page.getByTestId("trash-row").filter({ hasText: title }).getByRole("button", { name: `Pulihkan ${title}` }).click();
    await expect(page.getByText(`memakai alamat baru /docs/${slug}-2`)).toBeVisible();
    const [restored] = await db`select slug from pages where id = ${pageId}`;
    expect(restored.slug).toBe(`${slug}-2`);

    // Purge: gone for good.
    await db`delete from pages where id = ${takerId}`;
    await page.goto(`/admin/pages?q=${slug}`);
    await page.getByRole("row", { name: new RegExp(title) }).getByRole("checkbox").check();
    await page.getByRole("button", { name: "Hapus", exact: true }).click();
    await confirm(page, "Hapus halaman");
    await expect(page.getByTestId("trash-undo")).toBeVisible();
    await page.goto("/admin/pages/sampah");
    await page.getByTestId("trash-row").filter({ hasText: title }).getByRole("button", { name: `Hapus permanen ${title}` }).click();
    await confirm(page, "Hapus permanen");
    await expect(page.getByText("Halaman dihapus permanen.")).toBeVisible();
    expect((await db`select id from page_trash where page_id = ${pageId}`).length).toBe(0);
    expect((await db`select id from pages where id = ${pageId}`).length).toBe(0);
  });
});

import "server-only";
import { and, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/db";
import type { PageStatus } from "@/db/schema";
import { can } from "@/lib/auth/permissions";
import type { SessionUser } from "@/lib/auth/dal";
import { logActivity } from "@/lib/activity";
import { readNavigation, writeNavigation } from "@/lib/automation";
import { uniqueSlug } from "@/lib/slug";
import type { NavigationData, NavItemData } from "@/lib/site-types";

/**
 * Tempat sampah for doc pages. Deleting stores the page row and every row that
 * would cascade with it as one JSON snapshot in `page_trash`, then deletes the
 * page as before; nothing else in the app has to filter "deleted" pages.
 * Restoring re-inserts the rows with their original ids (so links to the page
 * id, revisions and comment threads all come back) and puts the page back
 * where it sat in the navigation. Snapshots older than TRASH_DAYS are purged.
 */
export const TRASH_DAYS = 30;

/** Tables whose rows cascade from `pages.id` through a `page_id` column, in insert order. */
const CHILD_TABLES = ["page_revisions", "redirects", "page_comments", "page_notes", "page_feedback", "page_views", "page_reads", "search_clicks"] as const;

type Row = Record<string, unknown>;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Where the page was listed: the section and the index path through groups to it. */
type NavSpot = { sectionId: string; path: number[]; item: NavItemData };

type Snapshot = {
  page: Row;
  children: Partial<Record<(typeof CHILD_TABLES)[number], Row[]>>;
  /** Translations of this page and AI chats about it: their link to it is set to null on delete. */
  translations: string[];
  conversations: string[];
  nav: NavSpot | null;
};

function findSpot(items: NavItemData[], pageId: string, path: number[] = []): { path: number[]; item: NavItemData } | null {
  for (const [index, item] of items.entries()) {
    if (item.type === "page" && item.pageId === pageId) return { path: [...path, index], item };
    if (item.type === "group") {
      const found = findSpot(item.items, pageId, [...path, index]);
      if (found) return found;
    }
  }
  return null;
}

function navSpot(navigation: NavigationData, pageId: string): NavSpot | null {
  for (const tab of navigation.tabs) {
    for (const section of tab.sections) {
      const found = findSpot(section.items, pageId);
      if (found) return { sectionId: section.id, ...found };
    }
  }
  return null;
}

/** Puts the item back at its old index path; a group that no longer exists puts it at the end of the section. */
function insertAt(items: NavItemData[], path: number[], item: NavItemData): NavItemData[] {
  const [index, ...rest] = path;
  if (rest.length) {
    const group = items[index];
    if (group?.type === "group") return items.map((it, i) => (i === index && it.type === "group" ? { ...it, items: insertAt(it.items, rest, item) } : it));
    return [...items, item];
  }
  const at = Math.min(Math.max(index, 0), items.length);
  return [...items.slice(0, at), item, ...items.slice(at)];
}

export type TrashedPage = { id: string; pageId: string; title: string; slug: string; status: PageStatus };

/**
 * Moves doc pages to the trash (the home page can't be deleted). Returns what
 * was moved; the caller removes the pages from the navigation and refreshes
 * the public site.
 */
export async function moveToTrash(pageIds: string[], user: { id: string; name: string }): Promise<TrashedPage[]> {
  const navigation = await readNavigation();
  const moved: TrashedPage[] = [];
  for (const pageId of pageIds) {
    const result = await db.transaction(async (tx) => {
      const children = sql.join(
        CHILD_TABLES.map((table) => sql`${table}::text, (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from ${sql.identifier(table)} x where x.page_id = p.id)`),
        sql`, `,
      );
      const [row] = await tx.execute<{ page: Row; children: Snapshot["children"]; translations: string[]; conversations: string[]; title: string; slug: string; status: PageStatus; locale: string; author_id: string | null }>(sql`
        select to_jsonb(p) as page,
          jsonb_build_object(${children}) as children,
          (select coalesce(jsonb_agg(t.id), '[]'::jsonb) from pages t where t.translation_of = p.id) as translations,
          (select coalesce(jsonb_agg(c.id), '[]'::jsonb) from ai_conversations c where c.page_id = p.id) as conversations,
          coalesce(nullif(p.draft_title, ''), p.title) as title, p.slug, p.status, p.locale,
          coalesce(p.owner_id, p.author_id, p.updated_by_id) as author_id
        from pages p where p.id = ${pageId} and p.kind = 'doc' for update`);
      if (!row) return null;
      const snapshot: Snapshot = { page: row.page, children: row.children, translations: row.translations, conversations: row.conversations, nav: navSpot(navigation, pageId) };
      const [entry] = await tx
        .insert(schema.pageTrash)
        .values({
          pageId,
          title: row.title || "Tanpa judul",
          slug: row.slug,
          status: row.status,
          locale: row.locale,
          authorId: row.author_id,
          deletedById: user.id,
          deletedByName: user.name,
          data: snapshot,
        })
        .returning({ id: schema.pageTrash.id });
      await tx.delete(schema.pages).where(eq(schema.pages.id, pageId));
      return { id: entry.id, pageId, title: row.title, slug: row.slug, status: row.status };
    });
    if (result) moved.push(result);
  }
  return moved;
}

/* ------------------------------------------------------------ restoring -- */

type ForeignKey = { table: string; column: string; nullable: boolean; refTable: string; refColumn: string };

async function foreignKeys(tx: Tx, tables: string[]): Promise<ForeignKey[]> {
  const rows = await tx.execute<ForeignKey>(sql`
    select c.conrelid::regclass::text as "table", a.attname as "column", not a.attnotnull as nullable,
      c.confrelid::regclass::text as "refTable", ra.attname as "refColumn"
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    join pg_attribute ra on ra.attrelid = c.confrelid and ra.attnum = c.confkey[1]
    where c.contype = 'f' and cardinality(c.conkey) = 1
      and c.conrelid::regclass::text in (${sql.join(tables.map((t) => sql`${t}`), sql`, `)})`);
  return [...rows];
}

/**
 * Rows whose references point at something deleted since (a user, the
 * original of a translation) get that reference set to null, or are left out
 * when the column can't be null. References within the same table (comment
 * replies) are kept: their parents are in the same batch.
 */
async function withLiveReferences(tx: Tx, table: string, rows: Row[], keys: ForeignKey[]): Promise<Row[]> {
  let result = rows.map((row) => ({ ...row }));
  for (const fk of keys.filter((k) => k.table === table && k.refTable !== table)) {
    const values = [...new Set(result.map((row) => row[fk.column]).filter((v): v is string | number => typeof v === "string" || typeof v === "number"))];
    if (!values.length) continue;
    const found = await tx.execute<{ value: unknown }>(
      sql`select ${sql.identifier(fk.refColumn)}::text as value from ${sql.identifier(fk.refTable)} where ${sql.identifier(fk.refColumn)}::text in (${sql.join(values.map((v) => sql`${String(v)}`), sql`, `)})`,
    );
    const live = new Set([...found].map((row) => String(row.value)));
    result = result.flatMap((row) => {
      const value = row[fk.column];
      if (value === null || value === undefined || live.has(String(value))) return [row];
      return fk.nullable ? [{ ...row, [fk.column]: null }] : [];
    });
  }
  return result;
}

/** Inserts snapshot rows as they were; columns added since get their defaults, dropped ones are ignored. */
async function insertRows(tx: Tx, table: string, rows: Row[]) {
  if (!rows.length) return;
  const columns = await tx.execute<{ name: string }>(
    sql`select column_name as name from information_schema.columns where table_schema = current_schema() and table_name = ${table}`,
  );
  const known = new Set([...columns].map((c) => c.name));
  const keys = Object.keys(rows[0]).filter((key) => known.has(key));
  const list = sql.join(keys.map((key) => sql.identifier(key)), sql`, `);
  await tx.execute(
    sql`insert into ${sql.identifier(table)} (${list}) select ${list} from jsonb_populate_recordset(null::${sql.identifier(table)}, ${JSON.stringify(rows)}::jsonb) on conflict do nothing`,
  );
}

export type RestoreResult =
  | { ok: true; pageId: string; title: string; slug: string; status: PageStatus; newSlug: boolean; listed: boolean | null }
  | { ok: false; error: string };

/**
 * Puts a page back: same id, slug (a new one if another page took it), status,
 * revisions, comments, notes and stats, and its place in the navigation (when
 * the section still exists). A published page is live again at once.
 */
export async function restoreFromTrash(trashId: string, user: SessionUser): Promise<RestoreResult> {
  const [entry] = await db.select().from(schema.pageTrash).where(eq(schema.pageTrash.id, trashId));
  if (!entry || !mayHandle(user, entry)) return { ok: false, error: "Halaman tidak ada di tempat sampah." };
  const snapshot = entry.data as Snapshot;
  const [taken] = await db.select({ id: schema.pages.id }).from(schema.pages).where(eq(schema.pages.slug, entry.slug));
  const slug = taken ? await uniqueSlug(entry.slug) : entry.slug;

  const restored = await db.transaction(async (tx) => {
    // Claiming the entry first makes a double click restore once.
    const [claimed] = await tx.delete(schema.pageTrash).where(eq(schema.pageTrash.id, trashId)).returning({ id: schema.pageTrash.id });
    if (!claimed) return false;
    const keys = await foreignKeys(tx, ["pages", ...CHILD_TABLES]);
    const [page] = await withLiveReferences(tx, "pages", [{ ...snapshot.page, slug }], keys);
    if (!page) return false;
    await insertRows(tx, "pages", [page]);
    for (const table of CHILD_TABLES) {
      const rows = snapshot.children[table] ?? [];
      await insertRows(tx, table, await withLiveReferences(tx, table, rows, keys));
    }
    if (snapshot.translations.length) {
      await tx.execute(sql`update pages set translation_of = ${entry.pageId} where translation_of is null and id in (${sql.join(snapshot.translations.map((id) => sql`${id}`), sql`, `)})`);
    }
    if (snapshot.conversations.length) {
      await tx.execute(sql`update ai_conversations set page_id = ${entry.pageId} where page_id is null and id in (${sql.join(snapshot.conversations.map((id) => sql`${id}`), sql`, `)})`);
    }
    return true;
  });
  if (!restored) return { ok: false, error: "Halaman ini sudah dipulihkan atau dihapus permanen." };

  let listed: boolean | null = null;
  if (snapshot.nav) {
    const navigation = await readNavigation();
    const section = navigation.tabs.flatMap((tab) => tab.sections).find((s) => s.id === snapshot.nav!.sectionId);
    listed = Boolean(section) && !navSpot(navigation, entry.pageId);
    if (listed) {
      await writeNavigation({
        tabs: navigation.tabs.map((tab) => ({
          ...tab,
          sections: tab.sections.map((s) => (s.id === snapshot.nav!.sectionId ? { ...s, items: insertAt(s.items, snapshot.nav!.path, snapshot.nav!.item) } : s)),
        })),
      });
    }
  }
  await logActivity({ user, action: "page.untrash", target: { type: "page", id: entry.pageId, label: entry.title }, meta: { slug, ...(slug !== entry.slug ? { newSlug: slug } : {}) } });
  return { ok: true, pageId: entry.pageId, title: entry.title, slug, status: entry.status, newSlug: slug !== entry.slug, listed };
}

/* ----------------------------------------------------- listing, purging -- */

/** Staff handle every entry; a contributor only pages they deleted themselves. */
function mayHandle(user: SessionUser, entry: { deletedById: string | null }) {
  return can(user, "pages.editAny") || entry.deletedById === user.id;
}

function visibleTo(user: SessionUser): SQL | undefined {
  return can(user, "pages.editAny") ? undefined : eq(schema.pageTrash.deletedById, user.id);
}

export type TrashEntry = {
  id: string;
  pageId: string;
  title: string;
  slug: string;
  status: PageStatus;
  locale: string;
  deletedByName: string;
  deletedAt: string;
  /** When it will be purged. */
  purgeAt: string;
  revisions: number;
  comments: number;
  listed: boolean;
};

export async function listTrash(user: SessionUser): Promise<TrashEntry[]> {
  const rows = await db
    .select({
      id: schema.pageTrash.id,
      pageId: schema.pageTrash.pageId,
      title: schema.pageTrash.title,
      slug: schema.pageTrash.slug,
      status: schema.pageTrash.status,
      locale: schema.pageTrash.locale,
      deletedByName: schema.pageTrash.deletedByName,
      deletedAt: schema.pageTrash.deletedAt,
      purgeAt: sql<string>`${schema.pageTrash.deletedAt} + make_interval(days => ${TRASH_DAYS})`,
      revisions: sql<number>`jsonb_array_length(coalesce(${schema.pageTrash.data}->'children'->'page_revisions', '[]'::jsonb))::int`,
      comments: sql<number>`jsonb_array_length(coalesce(${schema.pageTrash.data}->'children'->'page_comments', '[]'::jsonb))::int`,
      listed: sql<boolean>`(${schema.pageTrash.data}->'nav') is not null and (${schema.pageTrash.data}->'nav') <> 'null'::jsonb`,
    })
    .from(schema.pageTrash)
    .where(visibleTo(user))
    .orderBy(desc(schema.pageTrash.deletedAt));
  const iso = (v: Date | string) => new Date(v).toISOString();
  return rows.map((row) => ({ ...row, deletedAt: iso(row.deletedAt), purgeAt: iso(row.purgeAt) }));
}

export async function countTrash(user: SessionUser): Promise<number> {
  const [row] = await db.select({ total: sql<number>`count(*)::int` }).from(schema.pageTrash).where(visibleTo(user));
  return row?.total ?? 0;
}

/** Title of a trash entry the user may see (the "Urungkan" banner after a delete). */
export async function trashTitle(user: SessionUser, id: string): Promise<{ id: string; title: string } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const visible = visibleTo(user);
  const [row] = await db
    .select({ id: schema.pageTrash.id, title: schema.pageTrash.title })
    .from(schema.pageTrash)
    .where(visible ? and(eq(schema.pageTrash.id, id), visible) : eq(schema.pageTrash.id, id));
  return row ?? null;
}

/** "Hapus permanen" (staff only): the snapshots are gone for good. `ids` omitted empties the whole trash. */
export async function purgeTrash(user: SessionUser, ids?: string[]): Promise<number> {
  const removed = await db
    .delete(schema.pageTrash)
    .where(ids ? inArray(schema.pageTrash.id, ids) : undefined)
    .returning({ pageId: schema.pageTrash.pageId, title: schema.pageTrash.title, slug: schema.pageTrash.slug });
  for (const page of removed) {
    await logActivity({ user, action: "page.purge", target: { type: "page", id: page.pageId, label: page.title }, meta: { slug: page.slug, ...(ids ? {} : { all: true }) } });
  }
  return removed.length;
}

/** Purges snapshots older than TRASH_DAYS; called from the scheduler tick. */
export async function pruneTrash() {
  try {
    const removed = await db
      .delete(schema.pageTrash)
      .where(lt(schema.pageTrash.deletedAt, sql`now() - make_interval(days => ${TRASH_DAYS})`))
      .returning({ pageId: schema.pageTrash.pageId, title: schema.pageTrash.title, slug: schema.pageTrash.slug });
    for (const page of removed) {
      await logActivity({ user: null, action: "page.purge", target: { type: "page", id: page.pageId, label: page.title }, meta: { slug: page.slug, auto: true } });
    }
  } catch (error) {
    console.error("[trash] gagal membersihkan tempat sampah", error);
  }
}

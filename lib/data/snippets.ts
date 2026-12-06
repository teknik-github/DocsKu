import "server-only";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { EMPTY_SNIPPETS, snippetKeysIn, type SnippetSettings } from "@/lib/snippets";
import type { JSONContent } from "@tiptap/core";

/** The stored library (uncached), for /admin/snippets and the editor. */
export async function readSnippets(): Promise<SnippetSettings> {
  const [row] = await db.select({ value: schema.settings.value }).from(schema.settings).where(eq(schema.settings.key, "snippets"));
  return { ...EMPTY_SNIPPETS, ...((row?.value as Partial<SnippetSettings> | undefined) ?? {}) };
}

export async function writeSnippets(value: SnippetSettings) {
  await db.insert(schema.settings).values({ key: "snippets", value }).onConflictDoUpdate({ target: schema.settings.key, set: { value } });
}

export type SnippetUsage = Record<string, { pages: number; titles: string[] }>;

/**
 * How many doc pages use each key, in their live or working copy (shown before
 * renaming or deleting). Blocks count where other blocks use them too.
 */
export async function snippetUsage(): Promise<SnippetUsage> {
  const rows = await db
    .select({ title: sql<string>`coalesce(nullif(${schema.pages.draftTitle}, ''), ${schema.pages.title})`, live: schema.pages.content, draft: schema.pages.draftContent })
    .from(schema.pages)
    .where(sql`${schema.pages.content}::text like '%{{%' or ${schema.pages.draftContent}::text like '%{{%' or ${schema.pages.content}::text like '%"snippet"%' or ${schema.pages.draftContent}::text like '%"snippet"%'`);
  const usage: SnippetUsage = {};
  for (const row of rows) {
    const keys = new Set<string>();
    for (const doc of [row.live, row.draft] as JSONContent[]) {
      const found = snippetKeysIn(doc);
      for (const key of [...found.variables, ...found.blocks]) keys.add(key);
    }
    for (const key of keys) {
      const entry = (usage[key] ??= { pages: 0, titles: [] });
      entry.pages++;
      if (entry.titles.length < 5) entry.titles.push(row.title);
    }
  }
  return usage;
}

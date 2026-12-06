"use server";

import { updateTag } from "next/cache";
import { z } from "zod";
import { authorize } from "@/lib/auth/dal";
import { logActivity } from "@/lib/activity";
import { mdxToDoc } from "@/lib/content/mdx-to-doc";
import { readSnippets, writeSnippets } from "@/lib/data/snippets";
import { SNIPPET_KEY, type SnippetSettings } from "@/lib/snippets";

/** Snippets (settings key "snippets"): editors and admins. Every change reaches all pages that use the key. */

type Result = { ok: true; snippets: SnippetSettings } | { ok: false; error: string };

const MAX_VARIABLES = 200;
const MAX_BLOCKS = 100;

const key = z
  .string()
  .trim()
  .toLowerCase()
  .regex(SNIPPET_KEY, "Nama hanya huruf kecil, angka, - dan _, diawali huruf, maksimal 40 karakter.");

const variableSchema = z.object({
  key,
  value: z
    .string()
    .trim()
    .min(1, "Nilai wajib diisi.")
    .max(500, "Nilai maksimal 500 karakter.")
    .refine((v) => !/[\r\n]/.test(v), "Nilai harus satu baris. Untuk teks panjang, pakai blok snippet."),
  note: z.string().trim().max(200, "Catatan maksimal 200 karakter.").default(""),
});

const blockSchema = z.object({
  key,
  title: z.string().trim().min(1, "Judul wajib diisi.").max(80, "Judul maksimal 80 karakter."),
  markdown: z.string().trim().min(1, "Isi blok wajib diisi.").max(20_000, "Isi blok maksimal 20.000 karakter."),
});

async function save(user: { id: string; name: string }, next: SnippetSettings, action: string, label: string, meta: Record<string, unknown>): Promise<Result> {
  await writeSnippets(next);
  // Every page body that shows a snippet changes with it.
  updateTag("settings");
  updateTag("pages");
  await logActivity({ user, action, target: { type: "snippet", id: label, label }, meta });
  return { ok: true, snippets: next };
}

function taken(snippets: SnippetSettings, name: string) {
  return snippets.variables.some((v) => v.key === name) || snippets.blocks.some((b) => b.key === name);
}

/** Creates a variable, or changes the value of an existing one (`existing`: its key; keys don't change). */
export async function saveVariable(input: { key: string; value: string; note?: string }, existing?: string): Promise<Result> {
  const user = await authorize("snippets.manage");
  if ("error" in user) return { ok: false, error: user.error };
  const parsed = variableSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const snippets = await readSnippets();
  const variable = parsed.data;
  if (existing) {
    if (existing !== variable.key) return { ok: false, error: "Nama variabel tidak bisa diubah. Buat variabel baru lalu hapus yang lama." };
    if (!snippets.variables.some((v) => v.key === existing)) return { ok: false, error: "Variabel tidak ditemukan." };
    const variables = snippets.variables.map((v) => (v.key === existing ? variable : v));
    return save(user, { ...snippets, variables }, "snippet.update", variable.key, { kind: "variable" });
  }
  if (taken(snippets, variable.key)) return { ok: false, error: `Nama “${variable.key}” sudah dipakai snippet lain.` };
  if (snippets.variables.length >= MAX_VARIABLES) return { ok: false, error: `Maksimal ${MAX_VARIABLES} variabel.` };
  const variables = [...snippets.variables, variable].sort((a, b) => a.key.localeCompare(b.key));
  return save(user, { ...snippets, variables }, "snippet.create", variable.key, { kind: "variable" });
}

/** Creates or updates a reusable block; its Markdown/MDX is converted once here. */
export async function saveBlock(input: { key: string; title: string; markdown: string }, existing?: string): Promise<Result> {
  const user = await authorize("snippets.manage");
  if ("error" in user) return { ok: false, error: user.error };
  const parsed = blockSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const snippets = await readSnippets();
  const content = mdxToDoc(parsed.data.markdown);
  const block = { ...parsed.data, content, updatedAt: new Date().toISOString() };
  if (existing) {
    if (existing !== block.key) return { ok: false, error: "Nama blok tidak bisa diubah. Buat blok baru lalu hapus yang lama." };
    if (!snippets.blocks.some((b) => b.key === existing)) return { ok: false, error: "Blok tidak ditemukan." };
    const blocks = snippets.blocks.map((b) => (b.key === existing ? block : b));
    return save(user, { ...snippets, blocks }, "snippet.update", block.key, { kind: "block" });
  }
  if (taken(snippets, block.key)) return { ok: false, error: `Nama “${block.key}” sudah dipakai snippet lain.` };
  if (snippets.blocks.length >= MAX_BLOCKS) return { ok: false, error: `Maksimal ${MAX_BLOCKS} blok.` };
  const blocks = [...snippets.blocks, block].sort((a, b) => a.title.localeCompare(b.title, "id"));
  return save(user, { ...snippets, blocks }, "snippet.create", block.key, { kind: "block" });
}

/** Removes a variable or block. Pages that still use it show `{{key}}` as written (variables) or nothing (blocks). */
export async function deleteSnippet(kind: "variable" | "block", name: string): Promise<Result> {
  const user = await authorize("snippets.manage");
  if ("error" in user) return { ok: false, error: user.error };
  const snippets = await readSnippets();
  const next =
    kind === "variable"
      ? { ...snippets, variables: snippets.variables.filter((v) => v.key !== name) }
      : { ...snippets, blocks: snippets.blocks.filter((b) => b.key !== name) };
  if (next.variables.length === snippets.variables.length && next.blocks.length === snippets.blocks.length) return { ok: false, error: "Snippet tidak ditemukan." };
  return save(user, next, "snippet.delete", name, { kind });
}

"use server";

import { updateTag } from "next/cache";
import { z } from "zod";
import { authorize } from "@/lib/auth/dal";
import { can } from "@/lib/auth/permissions";
import { purgeTrash, restoreFromTrash } from "@/lib/pages/trash";
import { forgetRedirects } from "@/lib/redirects";
import { forgetRouteExistence } from "@/lib/route-exists";

const ids = z.array(z.uuid()).min(1).max(500);

type Result = { ok: true; message: string; pageId?: string } | { ok: false; error: string };

/** "Pulihkan": the page comes back as it was, with its place in the navigation. */
export async function restoreTrashed(trashIds: string[]): Promise<Result> {
  const user = await authorize("any");
  if ("error" in user) return { ok: false, error: user.error };
  const parsed = ids.safeParse(trashIds);
  if (!parsed.success) return { ok: false, error: "Tidak ada halaman dipilih." };

  const done: string[] = [];
  const notes: string[] = [];
  let lastPageId: string | undefined;
  let error = "";
  for (const id of parsed.data) {
    const result = await restoreFromTrash(id, user);
    if (!result.ok) {
      error = result.error;
      continue;
    }
    done.push(result.title);
    lastPageId = result.pageId;
    if (result.newSlug) notes.push(`“${result.title}” memakai alamat baru /docs/${result.slug} karena alamat lamanya sudah dipakai halaman lain.`);
    if (result.listed === false) notes.push(`Kategori lama “${result.title}” sudah tidak ada; pilih kategori baru di Halaman.`);
  }
  if (!done.length) return { ok: false, error: error || "Tidak ada halaman yang dipulihkan." };

  // Pages, their navigation spot, authors and redirects may all be public again.
  updateTag("pages");
  updateTag("navigation");
  updateTag("authors");
  forgetRedirects();
  forgetRouteExistence();
  const head = done.length === 1 ? `“${done[0]}” dipulihkan.` : `${done.length} halaman dipulihkan.`;
  return { ok: true, message: [head, ...notes].join(" "), pageId: done.length === 1 ? lastPageId : undefined };
}

/** "Hapus permanen" (editors and admins). */
export async function purgeTrashed(trashIds: string[]): Promise<Result> {
  const user = await authorize("any");
  if ("error" in user) return { ok: false, error: user.error };
  if (!can(user, "pages.editAny")) return { ok: false, error: "Hanya editor dan admin yang bisa menghapus permanen." };
  const parsed = ids.safeParse(trashIds);
  if (!parsed.success) return { ok: false, error: "Tidak ada halaman dipilih." };
  const count = await purgeTrash(user, parsed.data);
  return { ok: true, message: count === 1 ? "Halaman dihapus permanen." : `${count} halaman dihapus permanen.` };
}

/** "Kosongkan tempat sampah" (admins). */
export async function emptyTrash(): Promise<Result> {
  const user = await authorize("admin");
  if ("error" in user) return { ok: false, error: user.error };
  const count = await purgeTrash(user);
  return { ok: true, message: count ? `Tempat sampah dikosongkan (${count} halaman).` : "Tempat sampah sudah kosong." };
}

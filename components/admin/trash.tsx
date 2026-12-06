"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RotateCcw, Trash2, Undo2 } from "lucide-react";
import { emptyTrash, purgeTrashed, restoreTrashed } from "@/app/admin/_actions/trash";
import { formatDateTime } from "@/components/admin/format";
import { Alert, Button, Panel, StatusBadge } from "@/components/admin/ui";
import { confirmDialog } from "@/components/admin/dialog";

export type TrashRow = {
  id: string;
  pageId: string;
  title: string;
  slug: string;
  status: "draft" | "scheduled" | "published";
  locale: string;
  deletedByName: string;
  deletedAt: string;
  purgeAt: string;
  revisions: number;
  comments: number;
  listed: boolean;
};

const daysLeft = (iso: string) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000));

/**
 * After a delete: "… dipindahkan ke tempat sampah · Urungkan". With `reopen`
 * (a page deleted from the editor) undoing goes back to that editor.
 */
export function TrashUndoBanner({ ids, label, reopen = false }: { ids: string[]; label: string; reopen?: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  if (state) return <Alert tone={state.tone}>{state.text}</Alert>;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-2.5 text-sm" data-testid="trash-undo">
      <span className="text-fg-muted">
        {label} dipindahkan ke <Link href="/admin/pages/sampah" className="font-medium text-fg hover:underline">tempat sampah</Link>.
      </span>
      <Button
        size="sm"
        variant="secondary"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await restoreTrashed(ids);
            if (result.ok && reopen && result.pageId) return router.push(`/admin/pages/${result.pageId}`);
            setState(result.ok ? { tone: "success", text: result.message } : { tone: "error", text: result.error });
            if (result.ok) router.refresh();
          })
        }
      >
        <Undo2 className="size-3.5" />
        {pending ? "Memulihkan…" : "Urungkan"}
      </Button>
    </div>
  );
}

/** /admin/pages/sampah: restore or purge deleted pages. */
export function TrashList({ entries, canPurge, canEmpty, days }: { entries: TrashRow[]; canPurge: boolean; canEmpty: boolean; days: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string; pageId?: string } | null>(null);

  const run = (fn: () => Promise<{ ok: true; message: string; pageId?: string } | { ok: false; error: string }>) =>
    startTransition(async () => {
      const result = await fn();
      setMessage(result.ok ? { tone: "success", text: result.message, pageId: result.pageId } : { tone: "error", text: result.error });
      if (result.ok) {
        setSelected(new Set());
        router.refresh();
      }
    });

  const restore = (ids: string[]) => run(() => restoreTrashed(ids));
  const purge = async (ids: string[]) => {
    const ok = await confirmDialog({
      title: ids.length === 1 ? "Hapus permanen halaman ini?" : `Hapus permanen ${ids.length} halaman?`,
      message: "Halaman beserta revisi, komentar, catatan, dan statistiknya hilang untuk selamanya. Tindakan ini tidak bisa dibatalkan.",
      confirmLabel: "Hapus permanen",
      tone: "danger",
    });
    if (ok) run(() => purgeTrashed(ids));
  };

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allSelected = entries.length > 0 && entries.every((entry) => selected.has(entry.id));

  return (
    <div className="space-y-4">
      {message && (
        <Alert tone={message.tone}>
          {message.text}
          {message.pageId && (
            <>
              {" "}
              <Link href={`/admin/pages/${message.pageId}`} className="font-medium underline">
                Buka di editor
              </Link>
            </>
          )}
        </Alert>
      )}
      <Panel className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-fill/50 px-4 py-2">
          <label className="flex items-center gap-2 text-sm text-fg-muted">
            <input
              type="checkbox"
              checked={allSelected}
              disabled={!entries.length}
              onChange={() => setSelected(allSelected ? new Set() : new Set(entries.map((entry) => entry.id)))}
              aria-label="Pilih semua"
            />
            {selected.size ? `${selected.size} dipilih` : `${entries.length} halaman · dihapus permanen otomatis setelah ${days} hari`}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            {selected.size > 0 && (
              <>
                <Button size="sm" variant="secondary" disabled={pending} onClick={() => restore([...selected])}>
                  <RotateCcw className="size-3.5" />
                  Pulihkan
                </Button>
                {canPurge && (
                  <Button size="sm" variant="danger" disabled={pending} onClick={() => purge([...selected])}>
                    <Trash2 className="size-3.5" />
                    Hapus permanen
                  </Button>
                )}
              </>
            )}
            {canEmpty && entries.length > 0 && selected.size === 0 && (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                className="hover:text-red-600"
                onClick={async () => {
                  const ok = await confirmDialog({
                    title: "Kosongkan tempat sampah?",
                    message: `${entries.length} halaman dihapus permanen beserta revisi, komentar, dan statistiknya. Tindakan ini tidak bisa dibatalkan.`,
                    confirmLabel: "Kosongkan",
                    tone: "danger",
                  });
                  if (ok) run(() => emptyTrash());
                }}
              >
                Kosongkan tempat sampah
              </Button>
            )}
          </div>
        </div>
        <ul className="divide-y divide-line">
          {entries.length === 0 && (
            <li className="px-5 py-14 text-center text-sm text-fg-subtle">Tempat sampah kosong. Halaman yang Anda hapus menunggu di sini selama {days} hari.</li>
          )}
          {entries.map((entry) => {
            const left = daysLeft(entry.purgeAt);
            return (
              <li key={entry.id} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3 px-4 py-3.5 sm:grid-cols-[auto_minmax(0,1fr)_auto]" data-testid="trash-row">
                <input type="checkbox" className="mt-1" checked={selected.has(entry.id)} onChange={() => toggle(entry.id)} aria-label={`Pilih ${entry.title}`} />
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-fg">{entry.title}</span>
                    <StatusBadge status={entry.status} />
                  </p>
                  <p className="mt-0.5 truncate font-mono text-xs text-fg-subtle">/docs/{entry.slug}</p>
                  <p className="mt-1 text-xs text-fg-muted">
                    Dihapus {entry.deletedByName} · {formatDateTime(entry.deletedAt)} ·{" "}
                    <span className={left <= 3 ? "font-medium text-amber-700 dark:text-amber-400" : undefined}>
                      {left === 0 ? "dihapus permanen hari ini" : `${left} hari lagi`}
                    </span>
                    {entry.revisions > 0 && ` · ${entry.revisions} revisi`}
                    {entry.comments > 0 && ` · ${entry.comments} komentar`}
                  </p>
                </div>
                <div className="col-span-2 flex justify-end gap-1 sm:col-span-1">
                  <Button size="sm" variant="secondary" disabled={pending} onClick={() => restore([entry.id])} aria-label={`Pulihkan ${entry.title}`}>
                    <RotateCcw className="size-3.5" />
                    Pulihkan
                  </Button>
                  {canPurge && (
                    <Button size="sm" variant="ghost" disabled={pending} className="hover:text-red-600" onClick={() => purge([entry.id])} aria-label={`Hapus permanen ${entry.title}`}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}

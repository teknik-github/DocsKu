"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Braces, Check, Copy, PenLine, Plus, SquareStack, Trash2, X } from "lucide-react";
import { deleteSnippet, saveBlock, saveVariable } from "@/app/admin/_actions/snippets";
import { formatDateTime } from "@/components/admin/format";
import { Alert, Button, Field, Input, Panel, Textarea } from "@/components/admin/ui";
import { confirmDialog } from "@/components/admin/dialog";
import { copyText } from "@/lib/copy-text";
import { variableToken, type SnippetBlock, type SnippetSettings, type SnippetVariable } from "@/lib/snippets";

type Usage = Record<string, { pages: number; titles: string[] }>;
type Message = { tone: "error" | "success"; text: string } | null;

function UsageNote({ usage }: { usage?: { pages: number; titles: string[] } }) {
  if (!usage?.pages) return <span className="text-xs text-fg-subtle">Belum dipakai</span>;
  return (
    <span className="text-xs text-fg-muted" title={usage.titles.join("\n") + (usage.pages > usage.titles.length ? "\n…" : "")}>
      Dipakai di {usage.pages} halaman
    </span>
  );
}

function CopyToken({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        if (!(await copyText(text))) return;
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      title={`Salin ${text}`}
      aria-label={label}
      className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-fill px-1.5 py-0.5 font-mono text-xs text-fg hover:bg-fill/70"
    >
      <span className="truncate">{text}</span>
      {done ? <Check className="size-3 shrink-0 text-emerald-600" /> : <Copy className="size-3 shrink-0 text-fg-subtle" />}
    </button>
  );
}

/** /admin/snippets: variables (`{{key}}`) and reusable blocks (`<Snippet name="key" />`). */
export function SnippetsManager({ initial, usage }: { initial: SnippetSettings; usage: Usage }) {
  const router = useRouter();
  const [snippets, setSnippets] = useState(initial);
  const [message, setMessage] = useState<Message>(null);
  const [pending, startTransition] = useTransition();

  const run = (fn: () => ReturnType<typeof saveVariable>, success: string, after?: () => void) =>
    new Promise<boolean>((resolve) =>
      startTransition(async () => {
        const result = await fn();
        if (!result.ok) {
          setMessage({ tone: "error", text: result.error });
          return resolve(false);
        }
        setSnippets(result.snippets);
        setMessage({ tone: "success", text: success });
        after?.();
        router.refresh();
        resolve(true);
      }),
    );

  const remove = async (kind: "variable" | "block", key: string) => {
    const used = usage[key]?.pages ?? 0;
    const ok = await confirmDialog({
      title: kind === "variable" ? `Hapus variabel ${variableToken(key)}?` : `Hapus blok “${key}”?`,
      message: used
        ? `Dipakai di ${used} halaman. ${kind === "variable" ? `Halaman itu akan menampilkan ${variableToken(key)} apa adanya.` : "Blok ini akan hilang dari halaman itu."}`
        : "Snippet ini belum dipakai di halaman mana pun.",
      confirmLabel: "Hapus",
      tone: "danger",
    });
    if (ok) await run(() => deleteSnippet(kind, key), "Snippet dihapus.");
  };

  return (
    <div className="space-y-8">
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
      <VariablesSection variables={snippets.variables} usage={usage} pending={pending} run={run} remove={(key) => remove("variable", key)} />
      <BlocksSection blocks={snippets.blocks} usage={usage} pending={pending} run={run} remove={(key) => remove("block", key)} />
    </div>
  );
}

type Run = (fn: () => ReturnType<typeof saveVariable>, success: string, after?: () => void) => Promise<boolean>;

function VariablesSection({ variables, usage, pending, run, remove }: { variables: SnippetVariable[]; usage: Usage; pending: boolean; run: Run; remove: (key: string) => void }) {
  const [draft, setDraft] = useState({ key: "", value: "", note: "" });
  const [editing, setEditing] = useState<SnippetVariable | null>(null);

  return (
    <section className="space-y-3" aria-labelledby="variabel">
      <div>
        <h2 id="variabel" className="flex items-center gap-2 text-base font-semibold text-fg">
          <Braces className="size-4 text-accent" />
          Variabel
        </h2>
        <p className="mt-1 text-sm text-fg-muted">
          Nilai pendek seperti nomor versi, nama produk, atau alamat dukungan. Tulis <code className="rounded bg-fill px-1 font-mono text-xs">{"{{nama}}"}</code> di isi halaman: teks, blok kode, judul kartu, atau alamat tautan. Pembaca melihat nilainya.
        </p>
      </div>
      <Panel className="overflow-hidden">
        <form
          className="grid gap-3 border-b border-line bg-fill/40 p-4 sm:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => saveVariable(draft), `Variabel ${variableToken(draft.key.trim().toLowerCase())} ditambahkan.`, () => setDraft({ key: "", value: "", note: "" }));
          }}
        >
          <Field label="Nama">
            <Input value={draft.key} onChange={(e) => setDraft({ ...draft, key: e.target.value })} placeholder="versi" required className="font-mono" aria-label="Nama variabel baru" />
          </Field>
          <Field label="Nilai">
            <Input value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} placeholder="2.4.1" required aria-label="Nilai variabel baru" />
          </Field>
          <Field label="Catatan (opsional)">
            <Input value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} placeholder="Versi rilis terbaru" aria-label="Catatan variabel baru" />
          </Field>
          <Button type="submit" variant="accent" disabled={pending}>
            <Plus className="size-4" />
            Tambah
          </Button>
        </form>
        <ul className="divide-y divide-line">
          {variables.length === 0 && <li className="px-5 py-10 text-center text-sm text-fg-subtle">Belum ada variabel.</li>}
          {variables.map((variable) =>
            editing?.key === variable.key ? (
              <li key={variable.key} className="grid gap-3 p-4 sm:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                <CopyToken text={variableToken(variable.key)} label={`Salin ${variable.key}`} />
                <Field label="Nilai">
                  <Input value={editing.value} onChange={(e) => setEditing({ ...editing, value: e.target.value })} autoFocus aria-label={`Nilai ${variable.key}`} />
                </Field>
                <Field label="Catatan">
                  <Input value={editing.note} onChange={(e) => setEditing({ ...editing, note: e.target.value })} aria-label={`Catatan ${variable.key}`} />
                </Field>
                <div className="flex gap-1">
                  <Button
                    variant="accent"
                    size="sm"
                    disabled={pending}
                    onClick={() => void run(() => saveVariable(editing, variable.key), `${variableToken(variable.key)} diperbarui di semua halaman.`, () => setEditing(null))}
                  >
                    Simpan
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setEditing(null)} aria-label="Batal">
                    <X className="size-3.5" />
                  </Button>
                </div>
              </li>
            ) : (
              <li key={variable.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3 sm:grid-cols-[10rem_minmax(0,1fr)_9rem_auto]" data-testid="snippet-variable">
                <CopyToken text={variableToken(variable.key)} label={`Salin ${variable.key}`} />
                <div className="col-span-2 min-w-0 sm:order-none sm:col-span-1">
                  <p className="truncate text-sm text-fg">{variable.value}</p>
                  {variable.note && <p className="truncate text-xs text-fg-subtle">{variable.note}</p>}
                </div>
                <UsageNote usage={usage[variable.key]} />
                <div className="flex justify-end gap-0.5">
                  <Button size="sm" variant="ghost" disabled={pending} onClick={() => setEditing(variable)} aria-label={`Ubah ${variable.key}`}>
                    <PenLine className="size-3.5" />
                  </Button>
                  <Button size="sm" variant="ghost" disabled={pending} className="hover:text-red-600" onClick={() => remove(variable.key)} aria-label={`Hapus ${variable.key}`}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </li>
            ),
          )}
        </ul>
      </Panel>
    </section>
  );
}

const BLOCK_PLACEHOLDER = `Butuh bantuan? Hubungi tim dukungan di {{email-dukungan}}.

<Tip>Sertakan versi {{versi}} saat melapor masalah.</Tip>`;

function BlocksSection({ blocks, usage, pending, run, remove }: { blocks: SnippetBlock[]; usage: Usage; pending: boolean; run: Run; remove: (key: string) => void }) {
  /** null: closed; existing key or "" for a new block. */
  const [open, setOpen] = useState<{ existing: string | null; key: string; title: string; markdown: string } | null>(null);

  return (
    <section className="space-y-3" aria-labelledby="blok">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="blok" className="flex items-center gap-2 text-base font-semibold text-fg">
            <SquareStack className="size-4 text-accent" />
            Blok
          </h2>
          <p className="mt-1 text-sm text-fg-muted">
            Bagian yang sama di banyak halaman, misalnya prasyarat, peringatan, atau kontak dukungan. Sisipkan di editor lewat ketik <kbd className="rounded border border-line px-1 font-mono text-xs">/</kbd> lalu nama bloknya.
          </p>
        </div>
        {!open && (
          <Button variant="accent" disabled={pending} onClick={() => setOpen({ existing: null, key: "", title: "", markdown: "" })}>
            <Plus className="size-4" />
            Blok baru
          </Button>
        )}
      </div>

      {open && (
        <Panel className="space-y-4 p-4" data-testid="snippet-block-form">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Judul">
              <Input value={open.title} onChange={(e) => setOpen({ ...open, title: e.target.value })} placeholder="Kontak dukungan" autoFocus aria-label="Judul blok" />
            </Field>
            <Field label="Nama" hint={open.existing ? "Nama tidak bisa diubah setelah dibuat." : "Huruf kecil, angka, - dan _."}>
              <Input value={open.key} disabled={Boolean(open.existing)} onChange={(e) => setOpen({ ...open, key: e.target.value })} placeholder="kontak-dukungan" className="font-mono" aria-label="Nama blok" />
            </Field>
          </div>
          <Field label="Isi (Markdown atau MDX)" hint="Komponen seperti <Tip>, <Steps>, dan <Card> bisa dipakai, begitu juga {{variabel}}.">
            <Textarea
              value={open.markdown}
              onChange={(e) => setOpen({ ...open, markdown: e.target.value })}
              rows={10}
              spellCheck={false}
              placeholder={BLOCK_PLACEHOLDER}
              className="font-mono text-sm"
              aria-label="Isi blok"
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(null)}>
              Batal
            </Button>
            <Button
              variant="accent"
              disabled={pending}
              onClick={() =>
                void run(
                  () => saveBlock({ key: open.key, title: open.title, markdown: open.markdown }, open.existing ?? undefined),
                  open.existing ? `Blok “${open.title.trim()}” diperbarui di semua halaman.` : `Blok “${open.title.trim()}” dibuat.`,
                  () => setOpen(null),
                )
              }
            >
              {open.existing ? "Simpan blok" : "Buat blok"}
            </Button>
          </div>
        </Panel>
      )}

      <Panel className="overflow-hidden">
        <ul className="divide-y divide-line">
          {blocks.length === 0 && <li className="px-5 py-10 text-center text-sm text-fg-subtle">Belum ada blok.</li>}
          {blocks.map((block) => (
            <li key={block.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3" data-testid="snippet-block">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-fg">{block.title}</p>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <CopyToken text={`<Snippet name="${block.key}" />`} label={`Salin tag ${block.key}`} />
                  <UsageNote usage={usage[block.key]} />
                  <span className="text-xs text-fg-subtle">Diubah {formatDateTime(block.updatedAt)}</span>
                </div>
                <p className="mt-1 line-clamp-2 text-xs text-fg-muted">{block.markdown}</p>
              </div>
              <div className="flex gap-0.5">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => setOpen({ existing: block.key, key: block.key, title: block.title, markdown: block.markdown })}
                  aria-label={`Ubah blok ${block.title}`}
                >
                  <PenLine className="size-3.5" />
                </Button>
                <Button size="sm" variant="ghost" disabled={pending} className="hover:text-red-600" onClick={() => remove(block.key)} aria-label={`Hapus blok ${block.title}`}>
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </Panel>
    </section>
  );
}

import { Suspense } from "react";
import { requirePermission } from "@/lib/auth/dal";
import { readSnippets, snippetUsage } from "@/lib/data/snippets";
import { SnippetsManager } from "@/components/admin/snippets-manager";
import { PageHeader } from "@/components/admin/ui";

export const metadata = { title: "Snippet" };

export default function SnippetsPage() {
  return (
    <>
      <PageHeader
        title="Snippet"
        description="Teks dan blok yang dipakai ulang di banyak halaman. Ubah sekali di sini, semua halaman yang memakainya ikut berubah tanpa perlu diterbitkan ulang."
      />
      <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-fill" />}>
        <Snippets />
      </Suspense>
    </>
  );
}

async function Snippets() {
  await requirePermission("snippets.manage");
  const [snippets, usage] = await Promise.all([readSnippets(), snippetUsage()]);
  return <SnippetsManager initial={snippets} usage={usage} />;
}

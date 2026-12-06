import { Suspense } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireUser } from "@/lib/auth/dal";
import { can } from "@/lib/auth/permissions";
import { TRASH_DAYS, listTrash } from "@/lib/pages/trash";
import { TrashList } from "@/components/admin/trash";
import { PageHeader } from "@/components/admin/ui";

export const metadata = { title: "Tempat sampah" };

export default function TrashPage() {
  return (
    <>
      <Link href="/admin/pages" className="mb-4 inline-flex items-center gap-1.5 text-sm text-fg-muted hover:text-fg">
        <ArrowLeft className="size-4" />
        Halaman
      </Link>
      <PageHeader
        title="Tempat sampah"
        description={`Halaman yang dihapus menunggu di sini selama ${TRASH_DAYS} hari. Memulihkan mengembalikan revisi, komentar, catatan, statistik, dan posisinya di navigasi.`}
      />
      <Suspense fallback={<div className="h-72 animate-pulse rounded-xl bg-fill" />}>
        <Trash />
      </Suspense>
    </>
  );
}

async function Trash() {
  const user = await requireUser();
  return <TrashList entries={await listTrash(user)} canPurge={can(user, "pages.editAny")} canEmpty={user.role === "admin"} days={TRASH_DAYS} />;
}

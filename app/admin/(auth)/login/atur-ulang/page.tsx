import { Suspense } from "react";
import Link from "next/link";
import { readResetToken } from "@/lib/auth/password-reset";
import { AuthCard } from "@/components/admin/auth-card";
import { ResetPasswordForm } from "@/components/admin/auth-forms";
import { Alert } from "@/components/admin/ui";

export const metadata = { title: "Atur password baru", referrer: "no-referrer" };

/** Where the reset email links to: `?token=` from the email. */
export default function ResetPasswordPage({ searchParams }: PageProps<"/admin/login/atur-ulang">) {
  return (
    <AuthCard title="Atur password baru" description="Setelah disimpan, akun ini dikeluarkan dari semua perangkat dan Anda masuk dengan password baru.">
      <Suspense fallback={<div className="h-56" />}>
        <ResetGate searchParams={searchParams} />
      </Suspense>
    </AuthCard>
  );
}

async function ResetGate({ searchParams }: Pick<PageProps<"/admin/login/atur-ulang">, "searchParams">) {
  const { token } = await searchParams;
  const account = typeof token === "string" ? await readResetToken(token) : null;
  if (!account || typeof token !== "string") {
    return (
      <div className="space-y-5">
        <Alert>Tautan ini sudah tidak berlaku. Tautan atur ulang hanya bisa dipakai sekali, berlaku 30 menit, dan tergantikan oleh permintaan yang lebih baru.</Alert>
        <Link href="/admin/login/lupa" className="block text-center text-sm font-medium text-accent hover:underline">
          Minta tautan baru
        </Link>
      </div>
    );
  }
  return <ResetPasswordForm token={token} email={account.email} />;
}

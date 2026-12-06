import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/dal";
import { passwordResetAvailable } from "@/lib/auth/password-reset";
import { AuthCard } from "@/components/admin/auth-card";
import { ForgotPasswordForm } from "@/components/admin/auth-forms";
import { Alert } from "@/components/admin/ui";

export const metadata = { title: "Lupa password" };

/** Sends a reset link by email (Pengaturan → Email must be set up). */
export default function ForgotPasswordPage() {
  return (
    <AuthCard title="Lupa password" description="Masukkan email akun Anda. Kami kirim tautan untuk membuat password baru.">
      <Suspense fallback={<div className="h-40" />}>
        <ForgotGate />
      </Suspense>
    </AuthCard>
  );
}

async function ForgotGate() {
  if (await getCurrentUser()) redirect("/admin/profile#keamanan");
  if (!(await passwordResetAvailable())) {
    return (
      <div className="space-y-5">
        <Alert>
          Pengiriman email belum diatur di situs ini, jadi tautan atur ulang tidak bisa dikirim. Minta admin tim Anda mengatur ulang password lewat menu Pengguna, atau, kalau Anda pengelola server, jalankan <code className="font-mono text-xs">docsku reset-password &lt;email&gt;</code> di container app.
        </Alert>
        <Link href="/admin/login" className="block text-center text-sm font-medium text-accent hover:underline">
          Kembali ke halaman masuk
        </Link>
      </div>
    );
  }
  return <ForgotPasswordForm />;
}

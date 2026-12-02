import Link from "next/link";
import { redirect } from "next/navigation";
import FybyLogo, { FybyWordmark } from "@/app/FybyLogo";
import ShieldIcon from "@/app/admin/ShieldIcon";
import { getAdmin, getPendingAdmin } from "@/lib/admin";
import MfaForm from "./MfaForm";

export const dynamic = "force-dynamic";

// Step two of the back-office login (lib/admin.ts). Reached after the
// password step; first visit sets up an authenticator app, later visits just
// ask for the 6-digit code.
export default async function AdminMfaPage() {
  if (await getAdmin()) redirect("/admin");
  const pending = await getPendingAdmin();
  if (!pending) redirect("/admin/login");

  return (
    <main className="max-w-md mx-auto px-6 py-16">
      <Link href="/" className="flex items-center justify-center gap-2.5 mb-6">
        <FybyLogo className="h-9 w-9" />
        <FybyWordmark className="text-3xl" />
      </Link>

      <div className="border border-gold/30 bg-gold/5 rounded-2xl px-6 py-8">
        <div className="flex items-center justify-center gap-2 mb-2">
          <ShieldIcon className="h-5 w-5 text-gold" />
          <h1 className="font-display text-2xl text-paper">Two-step login</h1>
        </div>
        <p className="font-mono text-xs text-paper/50 text-center mb-8 truncate">{pending.email}</p>
        <MfaForm />
      </div>
    </main>
  );
}

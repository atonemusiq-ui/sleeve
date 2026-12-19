import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { savePromoPermission } from "@/app/actions/promoPermission";
import { promoNext, promoPermission } from "@/lib/promoPermission";

export const dynamic = "force-dynamic";

// Asked once of every artist and vendor (lib/promoPermission.ts). Both
// answers let them carry on to their account.
export default async function PromoPermissionPage({
  searchParams,
}: {
  searchParams?: { next?: string; error?: string };
}) {
  const next = promoNext(searchParams?.next);
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  const current = promoPermission(user);

  return (
    <main className="max-w-xl mx-auto px-6 py-16">
      <h1 className="font-display text-3xl text-gold mb-3">Can we feature you in Fyby&apos;s ads?</h1>
      <p className="text-paper/80 leading-relaxed">
        We want to promote you, not just the app. With your OK, Fyby can use these in our ads and social posts:
      </p>
      <ul className="list-disc pl-5 mt-4 flex flex-col gap-1 text-paper/80">
        <li>your artist or business name</li>
        <li>the photos, cover art and logo you upload</li>
        <li>clips of your songs, up to 30 seconds</li>
      </ul>
      <p className="text-paper/80 leading-relaxed mt-4">
        It&apos;s free for you and unpaid. We won&apos;t make up quotes from you. You can change your answer on this page
        any time.
      </p>
      {current && (
        <p className="font-mono text-xs text-paper/60 mt-4">
          {current.answer === "yes" ? "Your answer now: yes" : "Your answer now: no"}
        </p>
      )}
      {searchParams?.error && (
        <p role="alert" className="font-mono text-sm text-rust mt-4">
          We couldn&apos;t save your answer. Please try again.
        </p>
      )}
      <form action={savePromoPermission} className="flex flex-col sm:flex-row gap-3 mt-8">
        <input type="hidden" name="next" value={next} />
        <button
          type="submit"
          name="answer"
          value="yes"
          className="font-mono text-sm font-semibold px-6 py-3 rounded-full bg-gold text-ink hover:opacity-90"
        >
          Yes, feature me
        </button>
        <button
          type="submit"
          name="answer"
          value="no"
          className="font-mono text-sm px-6 py-3 rounded-full border border-paper/40 text-paper hover:border-gold"
        >
          No thanks
        </button>
      </form>
      <p className="font-mono text-xs text-paper/60 mt-6">
        <span>Full details are in the</span>{" "}
        <Link href="/artist-agreement" className="text-gold hover:underline">
          Artist Agreement
        </Link>{" "}
        <span>and</span>{" "}
        <Link href="/terms" className="text-gold hover:underline">
          Terms of Service
        </Link>
        .
      </p>
    </main>
  );
}

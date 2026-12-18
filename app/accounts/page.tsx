import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { openArtistPage } from "@/app/actions/accounts";
import { openVendorStorefront } from "@/app/actions/vendors";
import { logout } from "@/app/actions/auth";
import { onboardingFlag } from "@/lib/onboarding";
import { VENDOR_FOUNDING, VENDOR_PLAN, formatPlanPrice } from "@/lib/plans";
import { pauseExpiredFoundingVendors, vendorFoundingSpotsLeft } from "@/lib/vendorFounding";
import { VENDOR_RATE_PERCENT } from "@/lib/vendors";

export const dynamic = "force-dynamic";

// One login, two sides: the artist page and the vendor storefront. Shows
// which ones this person has, and one button for each: open it, or add it.
export default async function AccountsPage({ searchParams }: { searchParams?: { error?: string } }) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/accounts")}`);

  const [vendorSpotsLeft] = await Promise.all([vendorFoundingSpotsLeft(), pauseExpiredFoundingVendors()]);
  const admin = createServiceRoleClient();
  const [{ data: profile }, { data: artist }, { data: vendor }] = await Promise.all([
    admin.from("profiles").select("role").eq("id", user.id).maybeSingle(),
    admin.from("artists").select("id").eq("user_id", user.id).maybeSingle(),
    admin.from("vendors").select("id, plan_status, is_active").eq("user_id", user.id).maybeSingle(),
  ]);

  const hasArtist = Boolean(artist) && profile?.role === "artist";
  const artistPending = hasArtist && onboardingFlag(user) === "pending";
  const hasVendor = Boolean(vendor);
  const vendorLive = vendor?.plan_status === "active" && vendor?.is_active;

  return (
    <main className="max-w-3xl mx-auto px-6 py-12">
      <h1 className="font-display text-3xl text-gold">My accounts</h1>
      <p className="text-paper/80 mt-2">
        Be an artist, a vendor, or both. It all works from this one login, so you never need a second email.
      </p>
      <p className="font-mono text-xs text-paper/60 mt-2 break-words">
        <span>Logged in as</span> <span className="text-paper" data-no-translate>{user.email}</span>
      </p>

      {searchParams?.error && (
        <p role="alert" className="font-mono text-sm text-rust mt-6">
          {searchParams.error}
        </p>
      )}

      <div className="grid sm:grid-cols-2 gap-5 mt-8">
        <AccountCard
          emoji="🎤"
          title="Artist page"
          status={!hasArtist ? "Not added yet" : artistPending ? "Finish setting up" : "Open"}
          ready={hasArtist && !artistPending}
          body="Sell your music straight to fans."
          steps={["Add your name and photo", "Upload your first song", "Connect your bank to get paid"]}
          showSteps={!hasArtist || artistPending}
        >
          {hasArtist ? (
            <Link href={artistPending ? "/welcome" : "/dashboard"} className={BUTTON}>
              {artistPending ? "Continue artist setup" : "Go to my artist dashboard"}
            </Link>
          ) : (
            <form action={openArtistPage}>
              <button type="submit" className={BUTTON}>
                Add an artist page
              </button>
              <p className="font-mono text-[11px] text-paper/60 mt-3">
                <span>By adding an artist page you agree to the</span>{" "}
                <Link href="/artist-agreement" className="text-gold hover:underline">
                  Artist Agreement
                </Link>
              </p>
            </form>
          )}
        </AccountCard>

        <AccountCard
          emoji="🛍️"
          title="Vendor storefront"
          status={!hasVendor ? "Not added yet" : vendorLive ? "Open" : "Finish setting up"}
          ready={Boolean(vendorLive)}
          body="Sell products or services like photography, catering, DJ sets and gear."
          steps={["Add your business info and logo", vendorSpotsLeft > 0 ? "Start free" : "Start the Vendor Pro plan", "Connect your bank to get paid"]}
          showSteps={!vendorLive}
        >
          {hasVendor ? (
            <Link href="/vendor" className={BUTTON}>
              {vendorLive ? "Go to my vendor portal" : "Continue vendor setup"}
            </Link>
          ) : (
            <form action={openVendorStorefront}>
              <button type="submit" className={BUTTON}>
                Add a vendor storefront
              </button>
              <p className="font-mono text-[11px] text-paper/60 mt-3">
                {vendorSpotsLeft > 0
                  ? `Free until your first sale for the first ${VENDOR_FOUNDING.spots} vendors (${vendorSpotsLeft} spots left). After that, Vendor Pro is ${formatPlanPrice(VENDOR_PLAN.priceCents)}/month. Fyby keeps ${VENDOR_RATE_PERCENT}% of each sale.`
                  : `Vendor Pro is ${formatPlanPrice(VENDOR_PLAN.priceCents)}/month plus ${VENDOR_RATE_PERCENT}% per sale. You won't be charged until you start the plan.`}
              </p>
            </form>
          )}
        </AccountCard>
      </div>

      <form action={logout} className="mt-8 font-mono text-xs text-paper/60">
        <span>Not you?</span>{" "}
        <button type="submit" className="text-gold hover:underline">
          Log out
        </button>
      </form>
    </main>
  );
}

const BUTTON =
  "block w-full text-center font-mono text-sm font-semibold px-5 py-3 rounded-full bg-gold text-ink hover:opacity-90";

function AccountCard({
  emoji,
  title,
  status,
  ready,
  body,
  steps,
  showSteps,
  children,
}: {
  emoji: string;
  title: string;
  status: string;
  ready: boolean;
  body: string;
  steps: string[];
  showSteps: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col border border-paper/20 bg-paper/5 rounded-2xl px-5 py-5">
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-display text-xl">
          <span aria-hidden>{emoji}</span> <span>{title}</span>
        </h2>
        <span
          className={`font-mono text-[10px] px-2 py-0.5 rounded-full border whitespace-nowrap ${
            ready ? "text-forest border-forest/40" : "text-paper/70 border-paper/25"
          }`}
        >
          {status}
        </span>
      </div>
      <p className="text-sm text-paper/80 mt-2">{body}</p>
      {showSteps && (
        <ol className="font-mono text-xs text-paper/70 mt-4 flex flex-col gap-1.5">
          {steps.map((s, i) => (
            <li key={s} className="flex gap-2">
              <span className="text-gold">{i + 1}.</span> <span>{s}</span>
            </li>
          ))}
        </ol>
      )}
      <div className="mt-auto pt-5">{children}</div>
    </section>
  );
}

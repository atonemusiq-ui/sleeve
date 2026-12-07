import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { GENRES } from "@/lib/genres";
import { connectStripeAccountFromWelcome } from "@/app/actions/stripe-connect";
import { finishOnboarding } from "@/app/actions/onboarding";
import { STEPS, STEP_LABELS, getOnboardingState, parseStep, type Step } from "@/lib/onboarding";
import ArtistNameEditor from "@/app/dashboard/ArtistNameEditor";
import BioManager from "@/app/dashboard/BioManager";
import GalleryManager from "@/app/dashboard/GalleryManager";
import UploadForm from "@/app/dashboard/UploadForm";
import ShareCard from "@/app/dashboard/ShareCard";
import type { Contributor } from "@/app/dashboard/ContributorManager";
import CreditsStep from "./CreditsStep";
import CopyLinkButton from "./CopyLinkButton";

// The new-artist setup wizard. See lib/onboarding.ts for how progress is
// worked out and who gets sent here.
export default async function WelcomePage({ searchParams }: { searchParams?: { step?: string } }) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/welcome");

  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (profile?.role !== "artist") redirect("/");

  const state = await getOnboardingState(supabase, user);
  if (!state) redirect("/dashboard");

  // New artists stay off the storefront until they finish.
  if (state.flag === "pending" && state.isActive) {
    await supabase.from("artists").update({ is_active: false }).eq("id", state.artistId);
    state.isActive = false;
  }

  // Artists can go back to any step they've reached, but not skip ahead of
  // the first one that still needs doing. "live" is only for finished accounts.
  const requested = parseStep(searchParams?.step);
  const reachable = STEPS.indexOf(state.firstIncomplete);
  let step: Step = requested && STEPS.indexOf(requested) <= reachable ? requested : state.firstIncomplete;
  if (step === "live" && state.flag !== "done") step = "payouts";

  const stepIndex = STEPS.indexOf(step);
  const name = state.displayName || "there";

  return (
    <main className="max-w-2xl mx-auto px-4 sm:px-6 py-10">
      <p className="font-mono text-xs text-paper/50 uppercase tracking-wide">Set up your artist page</p>
      <h1 className="font-display text-3xl text-gold mt-1">
        {step === "live" ? `You're live, ${name}!` : `Welcome to Fyby, ${name}`}
      </h1>

      {/* Progress */}
      <ol className="flex gap-1.5 mt-6 mb-2" aria-label="Setup progress">
        {STEPS.map((s, i) => {
          const complete = s === "live" ? step === "live" : state.done[s];
          return (
            <li key={s} className="flex-1">
              <div
                className={`h-1.5 rounded ${
                  complete ? "bg-forest" : i === stepIndex ? "bg-gold" : "bg-paper/15"
                }`}
              />
            </li>
          );
        })}
      </ol>
      <p className="font-mono text-xs text-paper/60 mb-8">
        Step {stepIndex + 1} of {STEPS.length}: {STEP_LABELS[step]}
        {state.flag === "resume" && step !== "live" && (
          <>
            {" · "}
            <Link href="/dashboard?later=1" className="text-paper/50 hover:text-gold underline">
              Finish later
            </Link>
          </>
        )}
      </p>

      {step === "profile" && (
        <section className="flex flex-col gap-6">
          <div>
            <h2 className="font-display text-xl">Your artist name and photo</h2>
            <p className="font-mono text-xs text-paper/60 mt-1">
              This is what fans see on your page. A profile photo is required. A clear, square photo of
              you works best (at least 1000 × 1000 pixels).
            </p>
          </div>
          <ArtistNameEditor name={state.displayName} size="lg" />
          <BioManager artistId={state.artistId} bio={state.bio} bioPhotoUrl={state.photoUrl} />
          <details className="border border-paper/15 rounded-lg px-4 py-3">
            <summary className="cursor-pointer font-mono text-sm text-gold">
              Add up to 4 more photos (optional)
            </summary>
            <div className="mt-3">
              <GalleryManager artistId={state.artistId} galleryUrls={state.galleryUrls} />
            </div>
          </details>
          <NextButton href="/welcome?step=song" enabled={state.done.profile} missing="Add a profile photo to continue." />
        </section>
      )}

      {step === "song" && (
        <section className="flex flex-col gap-6">
          <div>
            <h2 className="font-display text-xl">Upload your first song</h2>
            <p className="font-mono text-xs text-paper/60 mt-1">
              Add the song, its cover art, and a price. No cover yet? You can use your profile photo.
            </p>
          </div>
          {state.firstTrack ? (
            <>
              <p className="font-mono text-sm text-forest">✓ &ldquo;{state.firstTrack.title}&rdquo; is uploaded.</p>
              <NextButton href="/welcome?step=credits" enabled />
            </>
          ) : (
            <UploadForm
              artistId={state.artistId}
              allGenres={await allGenres(supabase)}
              embedded
              profilePhotoUrl={state.photoUrl}
              afterPublishHref="/welcome?step=credits"
            />
          )}
          <BackLink href="/welcome?step=profile" />
        </section>
      )}

      {step === "credits" && state.firstTrack && (
        <section className="flex flex-col gap-6">
          <div>
            <h2 className="font-display text-xl">Credits &amp; rights</h2>
            <p className="font-mono text-xs text-paper/60 mt-1">
              If a producer, writer or featured artist helped make &ldquo;{state.firstTrack.title}&rdquo;, add
              their share now. Fyby pays everyone their cut automatically on every sale.
            </p>
          </div>
          <CreditsStep
            trackId={state.firstTrack.id}
            trackTitle={state.firstTrack.title}
            contributors={await contributorsFor(supabase, state.firstTrack.id)}
            alreadyAnswered={state.creditsDone}
          />
          <BackLink href="/welcome?step=song" />
        </section>
      )}

      {step === "payouts" && (
        <section className="flex flex-col gap-6">
          <div>
            <h2 className="font-display text-xl">Where should your money go?</h2>
            <p className="font-mono text-xs text-paper/60 mt-1">
              Fyby pays you through Stripe, straight to your bank account or debit card. Stripe will ask for
              your name, date of birth, the last 4 of your SSN and where to send the money. It takes about 5
              minutes, then you come right back here.
            </p>
          </div>

          {state.payouts === "ready" && <p className="font-mono text-sm text-forest">✓ Your payouts are set up.</p>}
          {state.payouts === "pending" && (
            <p className="font-mono text-sm text-gold">
              ✓ Details sent. Stripe is still reviewing them. You can go live now, and any sales wait safely
              for you until Stripe finishes.
            </p>
          )}
          {state.payouts === "started" && (
            <p className="font-mono text-sm text-rust">
              Your Stripe setup isn&apos;t finished yet. Pick up where you left off below.
            </p>
          )}

          {!state.done.payouts && (
            <form action={connectStripeAccountFromWelcome}>
              <button
                type="submit"
                className="w-full bg-gold text-ink font-mono text-base font-medium rounded-lg px-6 py-3.5 hover:opacity-90"
              >
                {state.payouts === "started" ? "Finish Stripe setup" : "Connect my bank account"}
              </button>
            </form>
          )}

          {state.done.payouts && (
            <form action={finishOnboarding}>
              <button
                type="submit"
                className="w-full bg-gold text-ink font-mono text-base font-medium rounded-lg px-6 py-3.5 hover:opacity-90"
              >
                Finish &amp; publish my page
              </button>
            </form>
          )}
          <BackLink href="/welcome?step=credits" />
        </section>
      )}

      {step === "live" && (
        <section className="flex flex-col gap-6">
          <p className="font-mono text-sm text-paper/80">
            Your page is public and your song is for sale. The first sale almost always comes from your own
            people, so share your link now.
          </p>
          <div className="flex flex-col sm:flex-row gap-3">
            <Link
              href={`/artists/${state.artistId}`}
              className="flex-1 text-center bg-gold text-ink font-mono text-sm font-medium rounded-lg px-5 py-3 hover:opacity-90"
            >
              View my page
            </Link>
            <CopyLinkButton path={`/artists/${state.artistId}`} />
          </div>
          <div className="border border-paper/15 rounded-lg px-4 py-4">
            <h2 className="font-display text-lg mb-2">Share on social media</h2>
            <ShareCard artistId={state.artistId} artistName={state.displayName} />
          </div>
          <Link
            href="/dashboard/subscription"
            className="border border-flame/40 bg-flame/5 rounded-lg px-4 py-3 font-mono text-xs hover:bg-flame/10"
          >
            <span className="text-flame">Founding Artist pricing:</span> keep more of every sale with Pro at the
            Founding price, locked in. See plans &rarr;
          </Link>
          <Link href="/dashboard" className="font-mono text-sm text-gold hover:underline">
            Go to my Artist Studio &rarr;
          </Link>
        </section>
      )}
    </main>
  );
}

function NextButton({ href, enabled, missing }: { href: string; enabled: boolean; missing?: string }) {
  if (!enabled) {
    return (
      <div>
        <span className="block w-full text-center bg-paper/10 text-paper/40 font-mono text-base rounded-lg px-6 py-3.5 cursor-not-allowed">
          Continue
        </span>
        {missing && <p className="font-mono text-xs text-paper/50 mt-2">{missing}</p>}
      </div>
    );
  }
  return (
    <Link
      href={href}
      className="block w-full text-center bg-gold text-ink font-mono text-base font-medium rounded-lg px-6 py-3.5 hover:opacity-90"
    >
      Continue
    </Link>
  );
}

function BackLink({ href }: { href: string }) {
  return (
    <Link href={href} className="font-mono text-xs text-paper/50 hover:text-gold self-start">
      &larr; Back
    </Link>
  );
}

async function allGenres(supabase: ReturnType<typeof createClient>): Promise<string[]> {
  const { data } = await supabase.from("approved_genres").select("name").order("name");
  return [...GENRES, ...(data ?? []).map((g) => g.name)];
}

async function contributorsFor(supabase: ReturnType<typeof createClient>, trackId: string): Promise<Contributor[]> {
  const { data } = await supabase
    .from("contributors")
    .select("id, track_id, name, email, phone, publishing_info, percentage, stripe_account_id, onboarding_token")
    .eq("track_id", trackId);
  return (data ?? []).map((c: any) => ({ ...c, owedCents: 0 }));
}

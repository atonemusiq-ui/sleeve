import { stripe } from "@/lib/stripe/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { formatPresentmentAmount } from "@/lib/currency";
import ShareReceiptSection from "./ShareReceiptSection";
import Link from "next/link";
import { redirect } from "next/navigation";
import MailingListForm from "@/app/artists/[id]/MailingListForm";
import { formatReleaseDate, isPreorder } from "@/lib/preorder";
import { siteOrigin } from "@/lib/siteUrl";

// One hour is plenty for a single sitting (stream + download), and keeps
// the signed URL from being usable long after the buyer's browser tab is
// gone. Revisiting this exact page (it's a bookmarkable URL — session_id is
// right there in the query string) mints a fresh one.
const SIGNED_URL_TTL_SECONDS = 60 * 60;

function ErrorState({ message }: { message: string }) {
  return (
    <main className="max-w-xl mx-auto px-6 py-24 text-center">
      <h1 className="font-display text-3xl text-gold mb-4">Hmm.</h1>
      <p className="text-paper/70 mb-10">{message}</p>
      <Link
        href="/"
        className="font-mono text-sm px-4 py-2 rounded border border-gold/40 text-gold hover:bg-gold/10"
      >
        Back to Fyby
      </Link>
    </main>
  );
}

type TrackAudio = { id: string; title: string; downloadUrl: string | null; releaseAt: string | null };

// Shared by both the single-track and album paths below — mints a signed
// download URL for the private "track-audio" bucket, or falls back to a
// legacy public audio_url for any track uploaded before audio was made
// private.
async function resolveDownloadUrl(
  admin: ReturnType<typeof createServiceRoleClient>,
  track: { audio_path: string | null; audio_url: string | null }
): Promise<string | null> {
  if (track.audio_path) {
    const { data: signed } = await admin.storage
      .from("track-audio")
      .createSignedUrl(track.audio_path, SIGNED_URL_TTL_SECONDS, { download: true });
    return signed?.signedUrl ?? null;
  }
  return track.audio_url ?? null;
}

// Only rendered when Stripe Adaptive Pricing (a Dashboard-only toggle — see
// lib/currency.ts) actually converted this specific session for the fan,
// i.e. presentment_currency differs from the currency Fyby itself charged
// in. Most fans (anyone who paid in USD, or on a session from before
// Adaptive Pricing was enabled) never see this at all.
function LocalCurrencyNote({
  presentmentAmount,
  presentmentCurrency,
  chargedAmount,
  chargedCurrency,
}: {
  presentmentAmount: number;
  presentmentCurrency: string;
  chargedAmount: number;
  chargedCurrency: string;
}) {
  return (
    <p className="font-mono text-xs text-paper/50 mb-6">
      You paid {formatPresentmentAmount(presentmentAmount, presentmentCurrency)} in your local
      currency (charged to Fyby as {formatPresentmentAmount(chargedAmount, chargedCurrency)}).
    </p>
  );
}

function AccountPrompt({ buyerEmail }: { buyerEmail: string | null }) {
  return (
    <div className="border border-gold/30 rounded-lg p-6 mb-10 bg-gold/5">
      <p className="text-paper/80 mb-4">
        Create a free account and this (plus anything else you've bought) is always waiting in
        your library — no more hunting for this link.
      </p>
      <Link
        href={`/signup?email=${encodeURIComponent(buyerEmail ?? "")}&next=${encodeURIComponent("/library")}`}
        className="font-mono text-sm px-4 py-2.5 rounded bg-gold text-ink font-medium hover:opacity-90 inline-block"
      >
        Create free account
      </Link>
    </div>
  );
}

export default async function SuccessPage({
  searchParams,
}: {
  searchParams: { session_id?: string; receipt?: string };
}) {
  const sessionId = searchParams.session_id;

  if (!sessionId) {
    return (
      <ErrorState message="We couldn't find your checkout session — if you just paid, check the link Stripe emailed you." />
    );
  }

  let session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId);
  } catch (err) {
    return (
      <ErrorState message="We couldn't find that checkout session. It may have expired." />
    );
  }

  // This is the actual proof of purchase — nothing below runs (and no
  // signed URL gets minted) unless Stripe confirms this specific session
  // was paid.
  if (session.payment_status !== "paid") {
    return (
      <ErrorState message="This purchase hasn't gone through yet. If you completed payment, give it a moment and refresh." />
    );
  }

  // presentment_details is only populated on a session Stripe Adaptive
  // Pricing actually converted for the buyer — the Stripe SDK's types don't
  // model it yet, hence the cast. No webhook/schema changes needed: this
  // reads straight off the live-retrieved session object above, and Fyby's
  // own charge currency/amount (session.currency/amount_total) and revenue
  // split are unaffected either way (see lib/currency.ts).
  const presentmentDetails = (session as any).presentment_details as
    | { presentment_amount: number; presentment_currency: string }
    | null
    | undefined;
  const chargedCurrency = session.currency ?? "usd";
  const paidInLocalCurrency = Boolean(
    presentmentDetails && presentmentDetails.presentment_currency.toLowerCase() !== chargedCurrency.toLowerCase()
  );

  const trackId = session.metadata?.track_id;
  const albumId = session.metadata?.album_id;

  if (!trackId && !albumId) {
    return <ErrorState message="This checkout session isn't linked to a track or album." />;
  }

  const admin = createServiceRoleClient();

  // Stripe keeps calling a session "paid" after a refund or chargeback, so
  // check our own record too: this page is a guest's only way to their music,
  // and it has to stop working when the money goes back. No rows yet just
  // means the webhook is still on its way.
  const intentId =
    typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null;
  if (intentId) {
    const { data: rows } = await admin.from("purchases").select("status").eq("stripe_payment_intent_id", intentId);
    if (rows && rows.length > 0 && !rows.some((r) => r.status === "complete")) {
      return <ErrorState message="This purchase was refunded or is under review, so the music isn't available here." />;
    }
  }

  // Buying doesn't need an account, so a guest gets their music right here.
  // AccountPrompt offers a free account, which claims this purchase by email
  // (app/actions/auth.ts).
  const sessionSupabase = createClient();
  const {
    data: { user },
  } = await sessionSupabase.auth.getUser();
  const buyerEmail = session.customer_details?.email ?? null;

  // A signed-in buyer goes straight to My Library, where the song they just
  // bought is waiting at the top, ready to play. (?receipt=1 — linked from
  // the Library banner — shows this thank-you page instead, for sharing
  // and the artist's mailing list.)
  // A guest purchase opened by someone who is logged in: add it to their
  // library if the emails match, otherwise just show the music here (the
  // library wouldn't have it).
  const isGuestPurchase = !session.metadata?.fan_id;
  let inLibrary = !isGuestPurchase;
  if (user && isGuestPurchase && intentId && session.metadata?.is_gift !== "true") {
    if (user.email && user.email.toLowerCase() === buyerEmail?.trim().toLowerCase()) {
      await admin
        .from("purchases")
        .update({ fan_id: user.id })
        .eq("stripe_payment_intent_id", intentId)
        .is("fan_id", null);
    }
    const { data: owned } = await admin
      .from("purchases")
      .select("id")
      .eq("stripe_payment_intent_id", intentId)
      .eq("fan_id", user.id)
      .limit(1);
    inLibrary = Boolean(owned && owned.length > 0);
  }

  if (user && inLibrary && !searchParams.receipt) {
    const params = new URLSearchParams({ session_id: sessionId });
    if (albumId) params.set("album", albumId);
    else if (trackId) params.set("bought", trackId);
    redirect(`/library?${params.toString()}`);
  }

  if (albumId) {
    const { data: album } = await admin
      .from("albums")
      .select("id, title, artists ( profiles ( display_name ) )")
      .eq("id", albumId)
      .single();

    if (!album) {
      return <ErrorState message="That album is no longer available." />;
    }

    const { data: albumTrackRows } = await admin
      .from("album_tracks")
      .select("track_order, tracks ( id, title, audio_path, audio_url, release_at )")
      .eq("album_id", albumId)
      .order("track_order", { ascending: true });

    const tracks: TrackAudio[] = await Promise.all(
      (albumTrackRows ?? []).map(async (row) => {
        const track = row.tracks as any;
        return {
          id: track?.id,
          title: track?.title ?? "Untitled",
          // A pre-order track (lib/preorder.ts) stays locked until release --
          // no file link here; it unlocks in the buyer's library instead.
          releaseAt: isPreorder(track?.release_at) ? track.release_at : null,
          downloadUrl: track && !isPreorder(track.release_at) ? await resolveDownloadUrl(admin, track) : null,
        };
      })
    );

    const artistName = (album as any).artists?.profiles?.display_name ?? "Unknown artist";

    return (
      <main className="max-w-xl mx-auto px-6 py-24 text-center">
        <h1 className="font-display text-3xl text-gold mb-4">Thank you!</h1>
        <p className="text-paper/70 mb-2">
          The artist gets paid directly — not a fraction of a cent, but a real share of what you
          just paid.
        </p>
        <p className="text-paper/70 mb-10">
          <span className="font-display text-xl text-paper">{album.title}</span>
          <br />
          by {artistName}
        </p>

        {paidInLocalCurrency && presentmentDetails && (
          <LocalCurrencyNote
            presentmentAmount={presentmentDetails.presentment_amount}
            presentmentCurrency={presentmentDetails.presentment_currency}
            chargedAmount={session.amount_total ?? 0}
            chargedCurrency={chargedCurrency}
          />
        )}

        <div className="flex flex-col gap-4 mb-10">
          {tracks.map((track) => (
            <div
              key={track.id}
              className="border border-paper/15 rounded-lg p-4 flex flex-col items-center gap-3 bg-paper/5"
            >
              <span className="font-display text-base">{track.title}</span>
              {track.releaseAt ? (
                <p className="font-mono text-xs text-flame">
                  Pre-ordered — unlocks {inLibrary ? "in your library" : "on this page"} on {formatReleaseDate(track.releaseAt)}.
                </p>
              ) : track.downloadUrl ? (
                <>
                  <audio controls src={track.downloadUrl} className="w-full h-10" />
                  <a
                    href={track.downloadUrl}
                    download
                    className="font-mono text-xs px-3 py-2 rounded bg-gold text-ink font-medium hover:opacity-90"
                  >
                    Download track
                  </a>
                </>
              ) : (
                <p className="font-mono text-xs text-rust">
                  We couldn&apos;t find an audio file for this track. Contact the artist — your
                  purchase is recorded.
                </p>
              )}
            </div>
          ))}
        </div>
        <p className="font-mono text-xs text-paper/50 mb-10">
          These links expire in an hour — {isGuestPurchase ? "we emailed you a link to this page, so you can get fresh ones anytime." : "bookmark this page to get fresh ones anytime."}
        </p>

        {!user && <AccountPrompt buyerEmail={buyerEmail} />}

        <Link
          href="/"
          className="font-mono text-sm px-4 py-2 rounded border border-gold/40 text-gold hover:bg-gold/10"
        >
          Back to Fyby
        </Link>
      </main>
    );
  }

  const { data: track } = await admin
    .from("tracks")
    .select("id, title, audio_path, audio_url, cover_url, release_at, artists ( id, mailing_list_enabled, profiles ( display_name ) )")
    .eq("id", trackId)
    .single();

  if (!track) {
    return <ErrorState message="That track is no longer available." />;
  }

  const artistName = (track as any).artists?.profiles?.display_name ?? "Unknown artist";
  const artistId = (track as any).artists?.id ?? null;

  // Gift purchases (app/artists/[id]/BuyTrackForm.tsx's toggle) don't hand
  // the buyer a download/stream link here — the whole point is that the
  // *recipient* claims access at /gift/[token], not the person who paid.
  // See the is_gift branch in app/api/webhooks/stripe/route.ts.
  const isGift = session.metadata?.is_gift === "true";
  const giftRecipientEmail = session.metadata?.gift_recipient_email ?? null;
  const preorderReleaseAt = isPreorder((track as any).release_at) ? ((track as any).release_at as string) : null;
  const downloadUrl = isGift || preorderReleaseAt ? null : await resolveDownloadUrl(admin, track);
  const mailingListOpen = (track as any).artists?.mailing_list_enabled !== false;

  // Best-effort lookup for the shareable receipt image (app/receipt/
  // [purchaseId]/route.tsx) — the webhook that inserts this purchase row can
  // still be in flight when this page first renders (Stripe's redirect and
  // its webhook delivery aren't ordered against each other), so this simply
  // doesn't render the share section rather than blocking on it.
  const siteUrl = siteOrigin();
  let purchaseId: string | null = null;
  const paymentIntentId =
    typeof session.payment_intent === "string" ? session.payment_intent : null;
  if (paymentIntentId) {
    const { data: purchaseRow } = await admin
      .from("purchases")
      .select("id")
      .eq("stripe_payment_intent_id", paymentIntentId)
      .eq("track_id", trackId)
      .maybeSingle();
    purchaseId = (purchaseRow as any)?.id ?? null;
  }

  return (
    <main className="max-w-xl mx-auto px-6 py-24 text-center">
      <h1 className="font-display text-3xl text-gold mb-4">
        {isGift ? "Gift sent! 🎁" : "Thank you!"}
      </h1>
      <p className="text-paper/70 mb-2">
        The artist gets paid directly — not a fraction of a cent, but a real share of what you
        just paid.
      </p>
      <p className="text-paper/70 mb-10">
        <span className="font-display text-xl text-paper">{track.title}</span>
        <br />
        by {artistName}
      </p>

      {paidInLocalCurrency && presentmentDetails && (
        <LocalCurrencyNote
          presentmentAmount={presentmentDetails.presentment_amount}
          presentmentCurrency={presentmentDetails.presentment_currency}
          chargedAmount={session.amount_total ?? 0}
          chargedCurrency={chargedCurrency}
        />
      )}

      {isGift ? (
        <div className="border border-gold/30 rounded-lg p-6 mb-10 bg-gold/5">
          <p className="text-paper/80">
            We&apos;ve sent {giftRecipientEmail ?? "your recipient"} an email with a link to claim
            this track — they&apos;ll create a free account (or log in) and it&apos;s theirs to
            keep.
          </p>
        </div>
      ) : preorderReleaseAt ? (
        <div className="border border-flame/40 rounded-lg p-6 mb-10 bg-flame/5">
          <p className="text-paper/80">
            You&apos;re pre-ordered! The full song unlocks{" "}
            {inLibrary ? (
              <>
                in{" "}
                <Link href="/library" className="text-gold underline">
                  My Music
                </Link>
              </>
            ) : (
              "on this page (we emailed you the link)"
            )}{" "}
            on {formatReleaseDate(preorderReleaseAt)}.
          </p>
        </div>
      ) : downloadUrl ? (
        <div className="border border-paper/15 rounded-lg p-6 mb-10 flex flex-col items-center gap-4 bg-paper/5">
          <audio controls src={downloadUrl} className="w-full h-10" />
          <a
            href={downloadUrl}
            download
            className="font-mono text-sm px-4 py-2.5 rounded bg-gold text-ink font-medium hover:opacity-90"
          >
            Download track
          </a>
          <p className="font-mono text-xs text-paper/50">
            This link expires in an hour — {isGuestPurchase ? "we emailed you a link to this page, so you can get a fresh one anytime." : "bookmark this page to get a fresh one anytime."}
          </p>
        </div>
      ) : (
        <p className="font-mono text-sm text-rust mb-10">
          We couldn&apos;t find an audio file for this track. Contact the artist — your purchase
          is recorded.
        </p>
      )}

      {purchaseId && (
        <ShareReceiptSection purchaseId={purchaseId} siteUrl={siteUrl} artistId={artistId} />
      )}

      {/* Fan list: the moment right after buying is when a fan most wants to
          hear what's next, so offer the artist's mailing list here, with the
          checkout email filled in. Opt-in only -- nothing is added unless the
          fan clicks Join. */}
      {artistId && mailingListOpen && !isGift && (
        <div className="border border-paper/15 rounded-lg p-5 mb-10 bg-paper/5 text-left">
          <p className="font-mono text-xs text-paper/70 mb-3">
            Hear first when {artistName} drops something new:
          </p>
          <MailingListForm artistId={artistId} artistName={artistName} defaultEmail={buyerEmail ?? ""} />
        </div>
      )}

      {!user && <AccountPrompt buyerEmail={buyerEmail} />}

      <Link
        href="/"
        className="font-mono text-sm px-4 py-2 rounded border border-gold/40 text-gold hover:bg-gold/10"
      >
        Back to Fyby
      </Link>
    </main>
  );
}

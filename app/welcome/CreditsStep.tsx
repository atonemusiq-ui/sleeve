"use client";

import { useState } from "react";
import ContributorManager, { type Contributor } from "@/app/dashboard/ContributorManager";
import { saveOnboardingCredits } from "@/app/actions/onboarding";
import { CREDITS_ATTESTATION_TEXT } from "@/lib/onboardingCopy";

// Credits & rights step of the new-artist wizard (app/welcome/page.tsx).
// "Did anyone else help make this song?" Yes -> add splits right here (the
// same contributor tool as the catalog page). No -> it's all theirs. Either
// way the rights confirmation box is required before moving on.
//
// The contributor tool has its own forms, so it sits outside the Continue
// form (forms can't be nested) and the answer travels as a hidden field.
export default function CreditsStep({
  trackId,
  trackTitle,
  contributors,
  alreadyAnswered,
}: {
  trackId: string;
  trackTitle: string;
  contributors: Contributor[];
  alreadyAnswered: boolean;
}) {
  const [helped, setHelped] = useState<"yes" | "no" | null>(contributors.length > 0 ? "yes" : null);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(formData: FormData) {
    setBusy(true);
    setError(null);
    // On success the action redirects to the next step, so this only
    // returns when something needs fixing.
    const result = await saveOnboardingCredits(formData);
    setBusy(false);
    if (result?.error) setError(result.error);
  }

  const choice = (value: "yes" | "no", label: string) => (
    <button
      type="button"
      onClick={() => setHelped(value)}
      aria-pressed={helped === value}
      className={`flex-1 rounded-lg border px-4 py-3 font-mono text-sm ${
        helped === value ? "border-gold bg-gold/10 text-gold" : "border-paper/20 hover:border-gold/50"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex flex-col gap-5">
      {alreadyAnswered && (
        <p className="font-mono text-xs text-forest">✓ You&apos;ve already answered this. You can update it below.</p>
      )}

      <div>
        <p className="font-mono text-sm text-paper mb-3">
          Did anyone else help make &ldquo;{trackTitle}&rdquo; (producer, writer, featured artist)?
        </p>
        <div className="flex gap-3">
          {choice("yes", "Yes, add their splits")}
          {choice("no", "No, it's all mine")}
        </div>
      </div>

      {helped === "yes" && (
        <div className="border border-paper/15 rounded-lg px-4 py-3">
          <p className="font-mono text-xs text-paper/60">
            Add each person and their percentage. Then copy each person&apos;s payout link and send it to them:
            once they set it up, their share is paid automatically on every sale.
          </p>
          <ContributorManager trackId={trackId} contributors={contributors} defaultOpen />
        </div>
      )}

      {helped && (
        <form action={handleSubmit} className="flex flex-col gap-5">
          <input type="hidden" name="helped" value={helped} />
          <label className="flex items-start gap-2 font-mono text-xs text-paper/80 border border-paper/20 rounded-lg px-3 py-3">
            <input
              type="checkbox"
              name="accepted"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
              className="mt-0.5"
            />
            <span>{CREDITS_ATTESTATION_TEXT}</span>
          </label>

          {error && <p className="text-rust font-mono text-sm">{error}</p>}

          <button
            type="submit"
            disabled={!accepted || busy}
            className="w-full bg-gold text-ink font-mono text-base font-medium rounded-lg px-6 py-3.5 hover:opacity-90 disabled:opacity-40"
          >
            {busy ? "Saving..." : "Continue"}
          </button>
        </form>
      )}
    </div>
  );
}

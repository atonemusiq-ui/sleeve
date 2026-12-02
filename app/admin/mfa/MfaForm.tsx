"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { adminLogout, adminMfaComplete } from "@/app/actions/adminTeam";

type Mode =
  | { kind: "loading" }
  | { kind: "enroll"; factorId: string; qr: string; secret: string }
  | { kind: "verify"; factorId: string }
  | { kind: "error"; message: string };

// Supabase TOTP two-step login. First time: enroll an authenticator app
// (QR code), then confirm with a code. After that: just the code.
export default function MfaForm() {
  const [mode, setMode] = useState<Mode>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const supabase = createClient();
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (cancelled) return;
      if (error) return setMode({ kind: "error", message: error.message });

      const verified = data.totp.find((f) => f.status === "verified");
      if (verified) return setMode({ kind: "verify", factorId: verified.id });

      // Clear any half-finished setup from an earlier visit, then start fresh.
      for (const f of data.all) {
        if (f.factor_type === "totp" && f.status !== "verified") {
          await supabase.auth.mfa.unenroll({ factorId: f.id });
        }
      }
      const { data: enrolled, error: enrollError } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: `Fyby admin ${new Date().toISOString().slice(0, 16)}`,
        issuer: "Fyby",
      });
      if (cancelled) return;
      if (enrollError || !enrolled) {
        return setMode({ kind: "error", message: enrollError?.message ?? "Couldn't start setup." });
      }
      setMode({ kind: "enroll", factorId: enrolled.id, qr: enrolled.totp.qr_code, secret: enrolled.totp.secret });
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (mode.kind !== "enroll" && mode.kind !== "verify") return;
    setBusy(true);
    setError(null);
    const supabase = createClient();
    const { error } = await supabase.auth.mfa.challengeAndVerify({
      factorId: mode.factorId,
      code: code.trim(),
    });
    if (error) {
      setBusy(false);
      setError("That code didn't work. Check your authenticator app and try again.");
      return;
    }
    await adminMfaComplete(mode.kind === "enroll" ? "Set up two-step login" : "Signed in (two-step)");
    // Full reload so the server sees the upgraded session cookies.
    window.location.href = "/admin";
  }

  if (mode.kind === "loading") {
    return <p className="font-mono text-sm text-paper/60 text-center">Loading…</p>;
  }
  if (mode.kind === "error") {
    return <p className="font-mono text-sm text-rust">{mode.message}</p>;
  }

  return (
    <div className="flex flex-col gap-5">
      {mode.kind === "enroll" ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-paper/80">
            One-time setup: scan this with an authenticator app (Google Authenticator, 1Password, Authy…), then
            enter the 6-digit code it shows.
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={mode.qr} alt="Two-step login QR code" className="mx-auto h-48 w-48 rounded bg-white p-2" />
          <p className="font-mono text-[11px] text-paper/50 break-all text-center">
            Can&apos;t scan? Enter this key: {mode.secret}
          </p>
        </div>
      ) : (
        <p className="text-sm text-paper/80">Enter the 6-digit code from your authenticator app.</p>
      )}

      <form onSubmit={submit} className="flex flex-col gap-4">
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="123456"
          required
          className="w-full bg-paper/5 border border-paper/20 rounded px-3 py-2 text-paper font-mono tracking-[0.4em] text-center text-lg"
        />
        {error && <p className="font-mono text-sm text-rust">{error}</p>}
        <button
          type="submit"
          disabled={busy || code.length !== 6}
          className="bg-gold text-ink font-mono text-sm font-medium rounded px-4 py-2.5 hover:opacity-90 disabled:opacity-50"
        >
          {busy ? "Checking…" : mode.kind === "enroll" ? "Finish setup" : "Verify"}
        </button>
      </form>

      <form action={adminLogout}>
        <button type="submit" className="w-full font-mono text-xs text-paper/50 hover:text-rust">
          Cancel and sign out
        </button>
      </form>
    </div>
  );
}

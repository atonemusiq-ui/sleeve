"use server";

import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { SOURCE_COOKIE, parseSignupSource } from "@/lib/signupSource";
import { parseHeardFrom } from "@/lib/heardFrom";
import { siteOrigin } from "@/lib/siteUrl";
import { TOO_MANY_ATTEMPTS, emailKey, ipLimit, loginLimits, withinLimits } from "@/lib/security/rateLimit";
import { sendWelcomeEmailsOnce } from "@/lib/welcomeEmails";

export async function signup(formData: FormData) {
  const email = formData.get("email") as string;
  const password = formData.get("password") as string;
  const displayName = formData.get("displayName") as string;
  const rawRole = formData.get("role");
  // "both" = artist + vendor on one login. They're created as an artist
  // (which opens the dashboard) and given a storefront further down.
  const wantsBoth = rawRole === "both";
  const role: "artist" | "fan" | "vendor" = wantsBoth
    ? "artist"
    : rawRole === "artist" || rawRole === "vendor"
      ? rawRole
      : "fan";
  // Carried through from a "log in to buy this track" bounce (see
  // app/actions/checkout.ts) so someone who had to sign up mid-purchase
  // still ends up back where they were after confirming their email and
  // logging in, instead of just landing on /dashboard.
  const requestedNext = formData.get("next") as string | null;
  const next = requestedNext || (wantsBoth ? "/accounts" : null);
  // Fans can opt in to verifying their email with a code at signup (the
  // checkbox on /signup). Artists always do — see verifyEmailCode below.
  const fanWantsCode = formData.get("verifyEmail") === "on";

  // Brute-force / spam protection (lib/security/rateLimit.ts).
  if (!(await withinLimits(ipLimit("signup", 5, 10 * 60)))) {
    return redirect(`/signup?error=${encodeURIComponent(TOO_MANY_ATTEMPTS)}`);
  }

  const supabase = createClient();
  const admin = createServiceRoleClient();

  // Which marketing video sent them, if any (set by getfyby.com/mic, see
  // app/mic/route.ts). Saved on the account so sign-ups can be counted per
  // platform and video.
  const signupSource = parseSignupSource(cookies().get(SOURCE_COOKIE)?.value);
  // Their own answer to "How did you hear about us?" (lib/heardFrom.ts). The
  // form requires it, but a missing answer never blocks a sign-up here.
  const heardFrom = parseHeardFrom(formData.get("heardFrom"));
  const metadata = {
    role,
    display_name: displayName,
    ...(signupSource ? { signup_source: signupSource } : {}),
    ...(heardFrom ? { heard_from: heardFrom } : {}),
  };

  // Fans who didn't ask for a code are created already confirmed and signed
  // straight in. Creating them confirmed in one step (instead of signUp()
  // and then confirming) means there's no window where Supabase still thinks
  // the email is unconfirmed -- that race is what sent fans to "check your
  // email" in production -- and no confirmation email goes out for nothing.
  if (role === "fan" && !fanWantsCode) {
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: metadata,
    });

    if (createError || !created.user) {
      const taken = createError && /already|registered|exists/i.test(createError.message);
      if (taken) return redirect(existingAccountLoginUrl(email, "fan", next));
      return redirect(`/signup?error=${encodeURIComponent(createError?.message ?? "Sign up failed")}`);
    }

    await claimPastPurchases(created.user.id, email);
    await sendWelcomeEmailsOnce(created.user.id, siteOrigin());

    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
    if (!signInError) {
      redirect(next && next.startsWith("/") ? next : "/");
    }
    console.error("[signup] fan sign-in after create failed", {
      userId: created.user.id,
      message: signInError.message,
    });
    const loginNext = next ? `&next=${encodeURIComponent(next)}` : "";
    return redirect(`/login?error=${encodeURIComponent("Your account is ready. Please log in.")}${loginNext}`);
  }

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      // A Postgres trigger on auth.users reads `role` and `display_name`
      // from raw_user_meta_data (populated from this `options.data`) to
      // create the matching `profiles` (and, for artists, `artists`) rows.
      // Note the key is `display_name` (snake_case), matching what the
      // trigger reads — not `displayName`.
      data: metadata,
    },
  });

  if (error || !data.user) {
    const roleQuery = rawRole === "vendor" || wantsBoth ? `&role=${rawRole}` : "";
    return redirect(`/signup?error=${encodeURIComponent(error?.message ?? "Sign up failed")}${roleQuery}`);
  }

  // Signing up with an email that already has a confirmed account: Supabase
  // returns a look-alike user with no identities and sends NO email (so it
  // can't be used to probe which emails exist). Without this check the person
  // landed on the code screen waiting for a code that never comes. Send them
  // to log in instead, where "Forgot password?" covers a lost password, and
  // from there straight to adding the artist page or storefront they wanted.
  if (Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    return redirect(existingAccountLoginUrl(email, wantsBoth ? "both" : role, next));
  }

  // `profiles`/`artists` rows are created by the database trigger above, so
  // there's nothing left to insert here.
  await claimPastPurchases(data.user.id, email);

  // New artists go through the step-by-step setup (app/welcome, see
  // lib/onboarding.ts) before they reach the dashboard. Stored in
  // app_metadata so only the server can change it.
  if (role === "artist") {
    const { error: flagError } = await admin.auth.admin.updateUserById(data.user.id, {
      app_metadata: { ...(data.user.app_metadata ?? {}), onboarding: "pending" },
    });
    if (flagError) {
      console.error("[signup] couldn't mark artist for onboarding", { userId: data.user.id, message: flagError.message });
    }
  }

  // Artist + vendor: open the storefront too. If this fails they can still
  // add it with one tap on /accounts, which is where they land next.
  if (wantsBoth) {
    const { error: vendorError } = await admin
      .from("vendors")
      .upsert({ user_id: data.user.id, business_name: displayName }, { onConflict: "user_id", ignoreDuplicates: true });
    if (vendorError) {
      console.error("[signup] couldn't open storefront", { userId: data.user.id, message: vendorError.message });
    }
  }

  // Email confirmation is required, so signUp() didn't return an active
  // session yet. Two-step signup: the confirmation email Supabase just sent
  // carries a 6-digit code ({{ .Token }} in the "Confirm signup" template),
  // and /verify-email takes it and signs them straight in — no need to go
  // find the link and then log in separately.
  redirect(verifyEmailUrl(email, next));
}

// Where to send someone who signs up with an email that already has an
// account: log in, then on to the thing they were trying to open. One login
// can have both an artist page and a storefront (app/accounts).
function existingAccountLoginUrl(email: string, wanted: "artist" | "fan" | "vendor" | "both", next: string | null) {
  const destination = next || (wanted === "vendor" ? "/vendor" : wanted === "fan" ? null : "/accounts");
  const message =
    wanted === "vendor"
      ? "You already have a Fyby account, so you don't need a new one. Log in and we'll take you to your vendor storefront."
      : wanted === "fan"
        ? "You already have a Fyby account. Log in below."
        : "You already have a Fyby account, so you don't need a new one. Log in and you can add an artist page or a vendor storefront.";
  const params = new URLSearchParams({ email, message });
  if (destination) params.set("next", destination);
  return `/login?${params.toString()}`;
}

// Claim any purchases already sitting under this email with no fan_id -- a
// guest checkout from before buying required an account, or someone
// completing the "create a free account" prompt on /success right after
// paying (see app/success/page.tsx). Uses the service-role client since
// there's no purchases UPDATE policy for RLS to allow this for a brand-new
// account. This doesn't verify the signer owns that inbox; it reunites a
// purchase with an account claiming the email that paid for it.
async function claimPastPurchases(userId: string, email: string) {
  const { error } = await createServiceRoleClient()
    .from("purchases")
    .update({ fan_id: userId })
    .eq("buyer_email", email.trim().toLowerCase())
    .is("fan_id", null);
  if (error) {
    console.error("[signup] failed to claim past purchases by email", { userId, message: error.message });
  }
}

// Whether this email's account is already verified. The admin API has no
// lookup by email, so page through users (Fyby is small; this only runs when
// a code fails or a resend is requested).
async function emailAlreadyConfirmed(email: string): Promise<boolean> {
  const target = email.trim().toLowerCase();
  if (!target) return false;
  const admin = createServiceRoleClient();
  const perPage = 1000;
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error || !data) return false;
    const match = data.users.find((u) => (u.email ?? "").toLowerCase() === target);
    if (match) return Boolean(match.email_confirmed_at);
    if (data.users.length < perPage) return false;
  }
  return false;
}

function alreadyVerifiedLoginUrl(email: string, next: string | null) {
  const params = new URLSearchParams({
    email,
    message: "Good news — your email is already verified (the link in the email did it). Log in to continue.",
  });
  if (next) params.set("next", next);
  return `/login?${params.toString()}`;
}

function verifyEmailUrl(email: string, next: string | null, extra?: { error?: string; message?: string }) {
  const params = new URLSearchParams({ email });
  if (next) params.set("next", next);
  if (extra?.error) params.set("error", extra.error);
  if (extra?.message) params.set("message", extra.message);
  return `/verify-email?${params.toString()}`;
}

// Second step of signup: check the code from the confirmation email. A
// successful verifyOtp() both confirms the email and starts a session, so
// they land in the app already logged in.
export async function verifyEmailCode(formData: FormData) {
  const email = ((formData.get("email") as string) ?? "").trim();
  const token = ((formData.get("code") as string) ?? "").replace(/\s/g, "");
  const next = formData.get("next") as string | null;

  if (!email) {
    redirect("/signup");
  }
  if (!/^\d{6,10}$/.test(token)) {
    redirect(verifyEmailUrl(email, next, { error: "Enter the code from your email." }));
  }

  if (
    !(await withinLimits([
      ...ipLimit("verify_code", 10, 10 * 60),
      { bucket: `verify_code:email:${emailKey(email)}`, limit: 10, windowSeconds: 10 * 60 },
    ]))
  ) {
    redirect(verifyEmailUrl(email, next, { error: TOO_MANY_ATTEMPTS }));
  }

  const supabase = createClient();
  const { data, error } = await supabase.auth.verifyOtp({ email, token, type: "email" });

  if (error || !data.session) {
    // The confirmation email has both a code and a link. Tapping the link
    // verifies the account and uses up the code, so typing the code after
    // that always fails. If the account is already verified, say so and
    // send them to log in instead of leaving them stuck on this screen.
    if (await emailAlreadyConfirmed(email)) {
      redirect(alreadyVerifiedLoginUrl(email, next));
    }
    redirect(
      verifyEmailUrl(email, next, {
        error: "That code didn't work — it may have expired. Check the code or send a new one.",
      })
    );
  }

  if (data.user?.id) await sendWelcomeEmailsOnce(data.user.id, siteOrigin());

  const role = data.user?.user_metadata?.role;
  const fallback = role === "artist" ? "/dashboard" : role === "vendor" ? "/vendor" : "/";
  redirect(next && next.startsWith("/") ? next : fallback);
}

export async function resendEmailCode(formData: FormData) {
  const email = ((formData.get("email") as string) ?? "").trim();
  const next = formData.get("next") as string | null;

  if (!email) {
    redirect("/signup");
  }

  // Supabase sends nothing for an account that's already verified (for
  // example, after the link in the first email was tapped), so don't claim
  // a new code went out -- send them to log in.
  if (await emailAlreadyConfirmed(email)) {
    redirect(alreadyVerifiedLoginUrl(email, next));
  }

  if (!(await withinLimits(ipLimit("resend_code", 5, 10 * 60)))) {
    redirect(verifyEmailUrl(email, next, { error: TOO_MANY_ATTEMPTS }));
  }

  const supabase = createClient();
  const { error } = await supabase.auth.resend({ type: "signup", email });

  if (error) {
    // Most often Supabase's per-email rate limit (one resend per ~60s).
    redirect(verifyEmailUrl(email, next, { error: error.message }));
  }

  redirect(verifyEmailUrl(email, next, { message: "New code sent — check your inbox." }));
}

export async function login(formData: FormData) {
  const email = formData.get("email") as string;
  const password = formData.get("password") as string;
  const next = formData.get("next") as string | null;

  if (!(await withinLimits(loginLimits("login", email)))) {
    const nextQuery = next && next.startsWith("/") ? `&next=${encodeURIComponent(next)}` : "";
    return redirect(`/login?error=${encodeURIComponent(TOO_MANY_ATTEMPTS)}${nextQuery}`);
  }

  const supabase = createClient();

  const { data: signedIn, error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    // Signed up but never entered their code: send a fresh one and take
    // them to the code screen instead of a dead-end error.
    if (error.code === "email_not_confirmed" || /not confirmed/i.test(error.message)) {
      await supabase.auth.resend({ type: "signup", email });
      return redirect(
        verifyEmailUrl(email, next, {
          message: "Your email isn't verified yet — we just sent you a new code.",
        })
      );
    }
    const nextParam = next ? `&next=${encodeURIComponent(next)}` : "";
    return redirect(
      `/login?error=${encodeURIComponent(error.message)}&email=${encodeURIComponent(email)}${nextParam}`
    );
  }

  // Catches new accounts confirmed by tapping the email link instead of
  // typing the code (no-op for anyone already welcomed or older than a week).
  if (signedIn?.user?.id) await sendWelcomeEmailsOnce(signedIn.user.id, siteOrigin());

  if (next && next.startsWith("/")) redirect(next);

  // Someone with both an artist page and a storefront picks which to open.
  // Vendors have their own portal; everyone else lands where they always did.
  // Goes by the rows they have, not the role they first signed up with.
  const userId = signedIn?.user?.id;
  let home = "/dashboard";
  if (userId) {
    const admin = createServiceRoleClient();
    const [{ data: artist }, { data: vendor }] = await Promise.all([
      admin.from("artists").select("id").eq("user_id", userId).maybeSingle(),
      admin.from("vendors").select("id").eq("user_id", userId).maybeSingle(),
    ]);
    const vendorSignup = signedIn?.user?.user_metadata?.role === "vendor";
    if (artist && vendor) home = "/accounts";
    else if (vendor || (vendorSignup && !artist)) home = "/vendor";
  }
  redirect(home);
}

export async function logout() {
  const supabase = createClient();
  await supabase.auth.signOut();
  redirect("/login");
}

export async function requestPasswordReset(formData: FormData) {
  const email = formData.get("email") as string;

  if (!(await withinLimits(ipLimit("password_reset", 5, 10 * 60)))) {
    redirect(`/forgot-password?message=${encodeURIComponent(TOO_MANY_ATTEMPTS)}`);
  }

  const supabase = createClient();
  const siteUrl = siteOrigin();

  // Errors here (including "no account with that email") are deliberately
  // not surfaced — same message either way, so this can't be used to probe
  // which emails have accounts.
  await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${siteUrl}/reset-password`,
  });

  redirect(
    `/forgot-password?message=${encodeURIComponent(
      "If an account exists for that email, a reset link is on its way."
    )}`
  );
}

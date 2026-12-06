import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { sendArtistSetupGuideEmail, sendWelcomeEmail } from "@/lib/email";

// Sends the welcome emails (lib/email.ts) once per new account:
//   - a thank-you to everyone, right away
//   - for artists, the step-by-step setup guide, scheduled with Resend to
//     arrive SETUP_GUIDE_DELAY_MINUTES later
//
// Called from every place a new account first gets signed in
// (app/actions/auth.ts: fan sign-up, email-code verification, login), so it
// works whichever way someone confirmed their email. The "already sent"
// marker lives in the user's app_metadata (only the service role can write
// it, so a user can't reset it), which needs no database change.
//
// Accounts older than MAX_ACCOUNT_AGE_DAYS are skipped, so existing users
// don't get a "welcome" the next time they log in.
//
// Never throws: a failed email must never block someone from signing in.

const SETUP_GUIDE_DELAY_MINUTES = 60;
const MAX_ACCOUNT_AGE_DAYS = 7;

export async function sendWelcomeEmailsOnce(userId: string, siteUrl: string): Promise<void> {
  try {
    const admin = createServiceRoleClient();
    const { data, error } = await admin.auth.admin.getUserById(userId);
    const user = data?.user;
    if (error || !user?.email) return;

    const appMeta = (user.app_metadata ?? {}) as Record<string, unknown>;
    if (appMeta.welcome_email_sent_at) return;

    const ageMs = Date.now() - new Date(user.created_at).getTime();
    if (!(ageMs >= 0 && ageMs <= MAX_ACCOUNT_AGE_DAYS * 24 * 60 * 60 * 1000)) return;

    // Mark first, so two sign-ins at the same moment can't both send.
    const { error: markError } = await admin.auth.admin.updateUserById(userId, {
      app_metadata: { ...appMeta, welcome_email_sent_at: new Date().toISOString() },
    });
    if (markError) {
      console.error("[welcome] couldn't mark welcome email as sent; skipping", markError.message);
      return;
    }

    const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
    const rawRole = meta.role;
    const role: "artist" | "fan" | "vendor" =
      rawRole === "artist" || rawRole === "vendor" ? rawRole : "fan";
    const name = typeof meta.display_name === "string" ? meta.display_name.trim() : "";

    await sendWelcomeEmail({ to: user.email, name, role, siteUrl });

    if (role === "artist") {
      const scheduledAt = new Date(Date.now() + SETUP_GUIDE_DELAY_MINUTES * 60 * 1000).toISOString();
      await sendArtistSetupGuideEmail({ to: user.email, name, siteUrl, scheduledAt });
    }
  } catch (err: any) {
    console.error("[welcome] failed to send welcome emails", err?.message);
  }
}

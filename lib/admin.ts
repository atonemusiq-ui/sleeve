import { cache } from "react";
import { cookies, headers } from "next/headers";
import { clientIpFromHeaders, isAdminIpAllowed } from "@/lib/security/adminIp";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

// The back office team. Admins live in the admin_users table
// (supabase/schema.sql); the founder's email is also hard-coded here as an
// owner so a bad table edit can never lock him out of his own back office.
export const FOUNDER_EMAILS = ["atonemusiq@gmail.com"];

export type AdminRole = "owner" | "moderator";
export type AdminUser = { email: string; role: AdminRole };

// Only decides whether the top bar shows the 🛡 Admin shortcut. It grants
// nothing -- every admin page and action re-checks with getAdmin().
export const ADMIN_UI_COOKIE = "fyby_admin_ui";

// Resolves the signed-in visitor against the admin team, once per request.
//   admin   -- on the team, allowed IP, AND passed two-step login (aal2)
//   pending -- on the team and password-verified, but hasn't entered their
//              authenticator code yet this session (-> /admin/mfa)
const resolveAdmin = cache(async (): Promise<{ admin: AdminUser | null; pending: AdminUser | null }> => {
  // Outside ADMIN_ALLOWED_IPS nobody is an admin -- covers server actions,
  // which can be posted to any route, not just /admin (middleware.ts).
  if (!isAdminIpAllowed(clientIpFromHeaders(headers()))) return { admin: null, pending: null };

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const member = await adminForEmail(user?.email);
  if (!member) return { admin: null, pending: null };

  // Two-step login (Supabase TOTP MFA). A password alone is never enough
  // for admin powers: the session must be at assurance level aal2.
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel === "aal2") return { admin: member, pending: null };
  return { admin: null, pending: member };
});

// Who's signed in, if they're a fully verified admin. Every admin page,
// action and privilege check goes through this -- never adminForEmail().
export const getAdmin = cache(async (): Promise<AdminUser | null> => (await resolveAdmin()).admin);

// On the team and signed in with a password, but still needs the two-step code.
export async function getPendingAdmin(): Promise<AdminUser | null> {
  return (await resolveAdmin()).pending;
}

// Team-list lookup by email ONLY -- no IP or two-step check. Used by the
// login form to decide whether to attempt a sign-in. Never use it to grant
// access; use getAdmin().
export async function adminForEmail(email: string | null | undefined): Promise<AdminUser | null> {
  const clean = email?.trim().toLowerCase();
  if (!clean) return null;
  if (FOUNDER_EMAILS.includes(clean)) return { email: clean, role: "owner" };

  const service = createServiceRoleClient();
  const { data } = await service.from("admin_users").select("email, role").eq("email", clean).maybeSingle();
  if (!data) return null;
  return { email: data.email, role: data.role === "owner" ? "owner" : "moderator" };
}

// For admin pages: not signed in as an admin -> the admin login page.
export async function requireAdminPage(): Promise<AdminUser> {
  const admin = await getAdmin();
  if (admin) return admin;
  if (await getPendingAdmin()) redirect("/admin/mfa");
  redirect("/admin/login");
}

// For server actions: throws instead of redirecting.
export async function requireAdminAction(message = "Not authorized."): Promise<AdminUser> {
  const admin = await getAdmin();
  if (!admin) throw new Error(message);
  return admin;
}

export async function requireOwnerAction(): Promise<AdminUser> {
  const admin = await requireAdminAction();
  if (admin.role !== "owner") throw new Error("Only an owner can change the admin team.");
  return admin;
}

// Records a back-office action so the team can see who did what.
export async function logAdminAction(actorEmail: string, action: string, detail?: string | null) {
  try {
    const service = createServiceRoleClient();
    await service.from("admin_log").insert({ actor_email: actorEmail, action, detail: detail ?? null });
  } catch (err) {
    console.error("admin_log insert failed:", err);
  }
}

export function setAdminUiCookie(on: boolean) {
  try {
    if (on) {
      cookies().set(ADMIN_UI_COOKIE, "1", { path: "/", maxAge: 60 * 60 * 24 * 30, sameSite: "lax" });
    } else {
      cookies().delete(ADMIN_UI_COOKIE);
    }
  } catch {
    // cookies() is read-only while rendering a page; only actions can set it.
  }
}

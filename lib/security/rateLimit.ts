import { createHash } from "crypto";
import { headers } from "next/headers";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { clientIpFromHeaders } from "@/lib/security/adminIp";

// Brute-force protection for login, signup, email codes and password
// resets. Counts live in Supabase (supabase/security_rate_limits.sql), so
// the limit holds across every Vercel server, not just one.
//
// Fyby's logins reach Supabase Auth from Vercel's servers, so Supabase's
// own per-IP limits see the same few addresses for everyone. This limits
// by the visitor's real IP (and by email, so one account can't be
// hammered from many IPs).
//
// If the database check itself fails, the attempt is ALLOWED (logged) --
// a hiccup must never lock everyone out of logging in.

export type Limit = { bucket: string; limit: number; windowSeconds: number };

export const TOO_MANY_ATTEMPTS = "Too many attempts. Please wait a few minutes and try again.";

export function clientIp(): string {
  return clientIpFromHeaders(headers()) ?? "unknown";
}

// Emails are hashed so the counts table never stores addresses.
export function emailKey(email: string | null | undefined): string {
  return createHash("sha256").update((email ?? "").trim().toLowerCase()).digest("hex").slice(0, 32);
}

export async function withinLimits(limits: Limit[]): Promise<boolean> {
  const db = createServiceRoleClient();
  let allowed = true;
  for (const l of limits) {
    try {
      const { data, error } = await db.rpc("rate_limit_hit", {
        p_bucket: l.bucket,
        p_limit: l.limit,
        p_window_seconds: l.windowSeconds,
      });
      if (error) {
        console.error("Rate limit check failed (allowing):", error.message);
        continue;
      }
      if (data === false) allowed = false;
    } catch (err: any) {
      console.error("Rate limit check failed (allowing):", err?.message);
    }
  }
  return allowed;
}

// The limits for each form. Generous enough that a real person who mistypes
// a few times never notices.
export function loginLimits(kind: "login" | "admin_login", email: string): Limit[] {
  const ip = clientIp();
  return [
    { bucket: `${kind}:ip:${ip}`, limit: kind === "admin_login" ? 5 : 10, windowSeconds: 60 },
    { bucket: `${kind}:email:${emailKey(email)}`, limit: 10, windowSeconds: 15 * 60 },
  ];
}

export function ipLimit(action: string, limit: number, windowSeconds: number): Limit[] {
  return [{ bucket: `${action}:ip:${clientIp()}`, limit, windowSeconds }];
}

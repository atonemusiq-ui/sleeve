import { redirect } from "next/navigation";
import type { User } from "@supabase/supabase-js";

// Permission to feature an artist or vendor in Fyby's own ads and posts
// (Artist Agreement section 4a, Terms section 10a). Everyone with an artist page
// or a storefront is asked once, the next time they open it: new accounts
// during setup, existing ones at their next visit (app/promo-permission).
//
// Only an explicit "yes" counts. No answer means no: never treat a missing
// record as permission. The answer lives in app_metadata, which only the
// server can write.
export const PROMO_TEXT_VERSION = "2026-12-19";

export type PromoPermission = { answer: "yes" | "no"; answeredAt: string; textVersion: string };

export function promoPermission(user: Pick<User, "app_metadata"> | null | undefined): PromoPermission | null {
  const v = (user?.app_metadata as Record<string, unknown> | undefined)?.promo_permission as
    | PromoPermission
    | undefined;
  return v && (v.answer === "yes" || v.answer === "no") ? v : null;
}

export function promoNext(value: unknown): "/dashboard" | "/vendor" | "/welcome" {
  return value === "/vendor" || value === "/welcome" ? value : "/dashboard";
}

export function askPromoPermission(user: User, next: "/dashboard" | "/vendor" | "/welcome") {
  if (!promoPermission(user)) redirect(`/promo-permission?next=${encodeURIComponent(next)}`);
}

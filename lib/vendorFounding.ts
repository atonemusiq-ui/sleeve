import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { createNotification } from "@/lib/notifications";
import { sendVendorFirstSaleEmail } from "@/lib/email";
import { VENDOR_FOUNDING, VENDOR_PLAN, formatPlanPrice } from "@/lib/plans";
import { siteOrigin } from "@/lib/siteUrl";

// Founding Vendors (supabase/vendor_founding.sql): the first 100 vendors are
// live for free until their first paid sale, then have
// VENDOR_FOUNDING.graceDays to start Vendor Pro. Nothing is ever charged
// automatically; they enter their own card in Stripe Checkout.

type Admin = ReturnType<typeof createServiceRoleClient>;

export function formatFreeEnds(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "America/Los_Angeles",
  });
}

export async function vendorFoundingSpotsLeft(): Promise<number> {
  const { data } = await createServiceRoleClient().rpc("vendor_founding_spots_left");
  return typeof data === "number" ? data : 0;
}

// Called after a vendor is paid for a sale. Starts the clock on a Founding
// Vendor's first one and tells them; does nothing for anyone else or for any
// later sale. Never throws: the sale itself is already recorded.
export async function recordFirstVendorSale(supabase: Admin, vendorId: string): Promise<void> {
  try {
    const endsAt = new Date(Date.now() + VENDOR_FOUNDING.graceDays * 24 * 60 * 60 * 1000).toISOString();
    // The filters make this update the lock: only one sale can ever set it.
    const { data: started, error } = await supabase
      .from("vendors")
      .update({ free_ends_at: endsAt })
      .eq("id", vendorId)
      .eq("plan_status", "active")
      .not("founding_number", "is", null)
      .is("plan_subscription_id", null)
      .is("free_ends_at", null)
      .select("user_id, business_name")
      .maybeSingle();
    if (error) {
      console.error(`[vendor founding] couldn't start the clock for vendor ${vendorId}:`, error.message);
      return;
    }
    if (!started) return;

    const endsOn = formatFreeEnds(endsAt);
    await createNotification(supabase, {
      userId: started.user_id,
      type: "vendor_first_sale",
      title: "You made your first sale! 🎉",
      body: `Start ${VENDOR_PLAN.label} (${formatPlanPrice(VENDOR_PLAN.priceCents)}/month) by ${endsOn} to keep your storefront open.`,
      link: "/vendor#plan",
    });
    const { data: owner } = await supabase.auth.admin.getUserById(started.user_id);
    if (owner?.user?.email) {
      await sendVendorFirstSaleEmail({
        to: owner.user.email,
        businessName: started.business_name ?? "",
        price: formatPlanPrice(VENDOR_PLAN.priceCents),
        endsOn,
        planUrl: `${siteOrigin()}/vendor#plan`,
      });
    }
  } catch (err: any) {
    console.error(`[vendor founding] first-sale step failed for vendor ${vendorId}:`, err?.message);
  }
}

// Pause Founding Vendors whose free time after a first sale has run out and
// who haven't started the plan. There's no scheduler in this app, so it runs
// when vendor pages load and before anyone can buy. Nothing is deleted:
// starting Vendor Pro puts the storefront straight back up.
export async function pauseExpiredFoundingVendors(): Promise<void> {
  const { error } = await createServiceRoleClient()
    .from("vendors")
    .update({ plan_status: "inactive" })
    .eq("plan_status", "active")
    .not("founding_number", "is", null)
    .is("plan_subscription_id", null)
    .lt("free_ends_at", new Date().toISOString());
  if (error) console.error("[vendor founding] couldn't pause expired vendors:", error.message);
}

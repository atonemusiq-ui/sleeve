import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { createNotification } from "@/lib/notifications";
import { sendVendorLiveEmail } from "@/lib/email";
import { vendorRatePercent } from "@/lib/plans";
import { siteOrigin } from "@/lib/siteUrl";

// A vendor's storefront just opened (their first saved profile, see
// updateVendorProfile in app/actions/vendors.ts): a bell notification and an
// email with what's left to do. Best-effort; never fails the save.
export async function announceVendorOpen(
  admin: ReturnType<typeof createServiceRoleClient>,
  vendorId: string
): Promise<void> {
  try {
    const { data: vendor } = await admin
      .from("vendors")
      .select("id, user_id, business_name, stripe_account_id, categories")
      .eq("id", vendorId)
      .maybeSingle();
    if (!vendor) return;
    const { count } = await admin
      .from("vendor_products")
      .select("id", { count: "exact", head: true })
      .eq("vendor_id", vendor.id);
    const site = siteOrigin();
    await createNotification(admin, {
      userId: vendor.user_id,
      type: "vendor_live",
      title: "Your storefront is open",
      body: "You're on the Free plan. Finish any remaining steps in your Vendor portal.",
      link: "/vendor",
    });
    const { data: owner } = await admin.auth.admin.getUserById(vendor.user_id);
    if (owner?.user?.email) {
      await sendVendorLiveEmail({
        to: owner.user.email,
        businessName: vendor.business_name ?? "",
        portalUrl: `${site}/vendor`,
        pageUrl: `${site}/vendors/${vendor.id}`,
        stripeConnected: Boolean(vendor.stripe_account_id),
        profileDone: (vendor.categories ?? []).length > 0,
        hasListings: (count ?? 0) > 0,
        freeRate: vendorRatePercent("free"),
      });
    }
  } catch (err: any) {
    console.error("[vendors] storefront-open notice failed", { vendorId, message: err?.message });
  }
}

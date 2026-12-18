"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

// "Add an artist page" for someone who already has a Fyby login (a fan or a
// vendor). The other direction, adding a storefront, is openVendorStorefront
// in app/actions/vendors.ts. Both hang off the same login, so nobody needs a
// second email address to be an artist and a vendor.
//
// From here they're treated exactly like a brand-new artist: marked
// onboarding "pending" and walked through /welcome, with their page hidden
// until it's finished.
export async function openArtistPage() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/accounts")}`);

  const fail = (what: string, message: string): never => {
    console.error(`[accounts] open artist page: ${what}`, { userId: user.id, message });
    redirect(`/accounts?error=${encodeURIComponent("We couldn't open your artist page. Please try again.")}`);
  };

  const admin = createServiceRoleClient();
  const { data: existing, error: readError } = await admin
    .from("artists")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();
  if (readError) fail("couldn't read artists", readError.message);

  if (!existing) {
    // Flag first: if a later step fails they can press the button again, and
    // a half-built page never shows up as a finished one.
    const { error: flagError } = await admin.auth.admin.updateUserById(user.id, {
      app_metadata: { ...(user.app_metadata ?? {}), onboarding: "pending" },
    });
    if (flagError) fail("couldn't set onboarding flag", flagError.message);

    const { error: insertError } = await admin
      .from("artists")
      .upsert({ user_id: user.id, is_active: false }, { onConflict: "user_id", ignoreDuplicates: true });
    if (insertError) fail("couldn't create artists row", insertError.message);
  }

  // The dashboard and the setup wizard are open to profiles.role = 'artist'.
  // A vendor keeps their storefront: the vendor portal goes by the vendors
  // row, not by this role.
  const { error: roleError } = await admin.from("profiles").update({ role: "artist" }).eq("id", user.id);
  if (roleError) fail("couldn't update role", roleError.message);

  revalidatePath("/");
  redirect(existing ? "/dashboard" : "/welcome");
}

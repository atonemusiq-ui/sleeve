"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { PROMO_TEXT_VERSION, promoNext, type PromoPermission } from "@/lib/promoPermission";

// Saves a yes or no to being featured in Fyby's ads. Can be changed any time
// from the same page.
export async function savePromoPermission(formData: FormData) {
  const next = promoNext(formData.get("next"));
  const answer = formData.get("answer");
  const page = `/promo-permission?next=${encodeURIComponent(next)}`;

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  if (answer !== "yes" && answer !== "no") redirect(page);

  const record: PromoPermission = {
    answer,
    answeredAt: new Date().toISOString(),
    textVersion: PROMO_TEXT_VERSION,
  };
  const { error } = await createServiceRoleClient().auth.admin.updateUserById(user.id, {
    app_metadata: { ...(user.app_metadata ?? {}), promo_permission: record },
  });
  if (error) {
    console.error("[promo-permission] couldn't save answer", { userId: user.id, message: error.message });
    redirect(`${page}&error=1`);
  }
  redirect(next);
}

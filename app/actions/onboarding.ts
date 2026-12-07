"use server";

import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { CREDITS_TEXT_VERSION, getOnboardingState, type CreditsRecord } from "@/lib/onboarding";

export type OnboardingActionResult = { error?: string };

// Credits & rights step (app/welcome/CreditsStep.tsx). The artist either
// adds splits for the people who helped make their first song, or says it's
// 100% theirs. Either way they must accept CREDITS_ATTESTATION_TEXT; the
// answer and the time are saved on the account's app_metadata, which only
// the server can write.
export async function saveOnboardingCredits(formData: FormData): Promise<OnboardingActionResult> {
  const answer = formData.get("helped");
  const accepted = formData.get("accepted") === "on";

  if (answer !== "yes" && answer !== "no") {
    return { error: "Tell us whether anyone else helped make this song." };
  }
  if (!accepted) {
    return { error: "Please read and tick the confirmation box to continue." };
  }

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "You must be logged in." };

  const state = await getOnboardingState(supabase, user);
  if (!state?.firstTrack) return { error: "Upload your first song before this step." };

  if (answer === "yes") {
    const { count } = await supabase
      .from("contributors")
      .select("id", { count: "exact", head: true })
      .eq("track_id", state.firstTrack.id);
    if (!count) {
      return { error: "Add at least one person and their percentage, or choose \"No, it's all mine\"." };
    }
  }

  const record: CreditsRecord = {
    trackId: state.firstTrack.id,
    sole: answer === "no",
    acceptedAt: new Date().toISOString(),
    textVersion: CREDITS_TEXT_VERSION,
  };

  const { error } = await createServiceRoleClient().auth.admin.updateUserById(user.id, {
    app_metadata: { ...(user.app_metadata ?? {}), onboarding_credits: record },
  });
  if (error) return { error: `Couldn't save your answer: ${error.message}` };

  redirect("/welcome?step=payouts");
}

// Last step: only goes through once every required step is really done
// (checked again here, not trusted from the page). Marks the account as
// finished, turns the public page on, and shows the "you're live" screen.
export async function finishOnboarding(): Promise<void> {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const state = await getOnboardingState(supabase, user);
  if (!state) redirect("/");
  if (state.firstIncomplete !== "live") {
    redirect(`/welcome?step=${state.firstIncomplete}`);
  }

  const admin = createServiceRoleClient();
  await admin.auth.admin.updateUserById(user.id, {
    app_metadata: {
      ...(user.app_metadata ?? {}),
      onboarding: "done",
      onboarding_completed_at: new Date().toISOString(),
    },
  });

  if (!state.isActive) {
    await supabase.from("artists").update({ is_active: true }).eq("id", state.artistId);
  }

  revalidatePath("/dashboard");
  revalidatePath(`/artists/${state.artistId}`);
  revalidatePath("/artists");
  revalidatePath("/");
  redirect("/welcome?step=live");
}

// "Was this helpful?" on a helper answer (app/HelperWidget.tsx).
import { NextResponse } from "next/server";
import { withinLimits, ipLimit } from "@/lib/security/rateLimit";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { isUuid } from "@/lib/uuid";

export async function POST(request: Request) {
  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  const id = body?.id;
  const helpful = body?.helpful;
  if (typeof id !== "string" || !isUuid(id) || typeof helpful !== "boolean") {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  if (!(await withinLimits(ipLimit("helper_feedback", 60, 10 * 60)))) {
    return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  }

  // Only the first answer counts, so a rating can't be flipped by anyone
  // who later learns a message id.
  const { error } = await createServiceRoleClient()
    .from("helper_messages")
    .update({ helpful })
    .eq("id", id)
    .is("helpful", null);
  if (error) console.error("[helper] Couldn't save feedback:", error.message);
  return NextResponse.json({ ok: true });
}

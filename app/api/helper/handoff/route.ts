// "Talk to a person" in the Ask Fyby helper: emails the person's question and
// the chat so far to admin@getfyby.com (lib/email.ts).
import { NextResponse } from "next/server";
import { getHelperContext } from "@/lib/helper/setup";
import { cleanTranscript, MAX_MESSAGE_CHARS } from "@/lib/helper/claude";
import { sendHelperHandoffEmail } from "@/lib/email";
import { withinLimits, ipLimit } from "@/lib/security/rateLimit";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: Request) {
  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }

  if (!(await withinLimits(ipLimit("helper_handoff", 3, 60 * 60)))) {
    return NextResponse.json(
      { error: "We already have your message. The team will get back to you by email." },
      { status: 429 }
    );
  }

  const ctx = await getHelperContext();
  const typedEmail = typeof body?.email === "string" ? body.email.trim().slice(0, 200) : "";
  const email = ctx.email ?? typedEmail;
  if (!EMAIL_PATTERN.test(email)) {
    return NextResponse.json({ error: "Please enter your email so the team can reply." }, { status: 400 });
  }
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, MAX_MESSAGE_CHARS) : "";

  const transcript = cleanTranscript(body?.messages);
  if (!note && !transcript.length) {
    return NextResponse.json({ error: "Tell us what you need help with." }, { status: 400 });
  }

  const page = typeof body?.page === "string" && body.page.startsWith("/") ? body.page.slice(0, 200) : "/";
  const result = await sendHelperHandoffEmail({
    fromEmail: email,
    fromName: ctx.name,
    role: ctx.role ?? "visitor",
    page,
    note,
    transcript,
  });
  if (!result.sent) {
    return NextResponse.json(
      { error: "Couldn't send right now. Please email admin@getfyby.com directly." },
      { status: 502 }
    );
  }
  return NextResponse.json({ ok: true });
}

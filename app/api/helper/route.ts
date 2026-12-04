// Ask Fyby helper API (app/HelperWidget.tsx).
//   GET  -> the person's greeting, setup steps and suggested questions
//   POST -> { messages, page } -> { id, reply, actions }
import { NextResponse } from "next/server";
import { getHelperContext, HELPER_ACTIONS, type HelperContext } from "@/lib/helper/setup";
import { askClaude, cleanMessages, extractActions, helperConfigured } from "@/lib/helper/claude";
import { featureMap } from "@/lib/phaseServer";
import { getLang } from "@/lib/i18n/server";
import { withinLimits, ipLimit } from "@/lib/security/rateLimit";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

export const dynamic = "force-dynamic";

function cleanPage(raw: unknown): string {
  return typeof raw === "string" && raw.startsWith("/") ? raw.slice(0, 200) : "/";
}

function greeting(ctx: HelperContext) {
  const first = ctx.name ? `, ${ctx.name}` : "";
  if (!ctx.signedIn) {
    return {
      text: "Hi! I'm the Fyby Helper. Ask me anything about selling or buying music on Fyby.",
      action: null,
      chips: ["How does Fyby work?", "How do artists get paid?", "How do I sign up?"],
    };
  }
  if (ctx.role === "artist" && ctx.next) {
    const n = ctx.next.action ? HELPER_ACTIONS[ctx.next.action] : null;
    return {
      text: `Hi${first}! You're ${ctx.doneCount} of ${ctx.steps.length} done setting up. Next up: ${ctx.next.label.toLowerCase()}. Want me to walk you through it?`,
      action: n ? { key: ctx.next.action, ...n } : null,
      chips: [ctx.next.question, "What are splits?", "What do the plans cost?"],
    };
  }
  if (ctx.role === "artist") {
    return {
      text: `Hi${first}! Your artist page is all set up. What can I help with?`,
      action: null,
      chips: ["How do I get more sales?", "What is Fyby Day?", "How do contributor splits work?"],
    };
  }
  return {
    text: `Hi${first}! What can I help you with?`,
    action: null,
    chips: ["Where are the songs I bought?", "How do I send a song as a gift?", "What is a Super Fan?"],
  };
}

export async function GET() {
  if (!helperConfigured()) return NextResponse.json({ enabled: false });
  const ctx = await getHelperContext();
  return NextResponse.json({
    enabled: true,
    signedIn: ctx.signedIn,
    greeting: greeting(ctx),
  });
}

export async function POST(request: Request) {
  if (!helperConfigured()) {
    return NextResponse.json({ error: "The helper isn't switched on yet." }, { status: 503 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  const messages = cleanMessages(body?.messages);
  if (!messages.length) return NextResponse.json({ error: "Ask a question first." }, { status: 400 });
  const page = cleanPage(body?.page);

  const ctx = await getHelperContext();

  // Each answer costs money, so cap how fast one person can ask.
  const limits = [...ipLimit("helper", 20, 10 * 60)];
  if (ctx.userId) limits.push({ bucket: `helper:user:${ctx.userId}`, limit: 60, windowSeconds: 60 * 60 });
  if (!(await withinLimits(limits))) {
    return NextResponse.json(
      { error: "You've asked a lot of questions in a short time. Please wait a few minutes and try again." },
      { status: 429 }
    );
  }

  let raw: string;
  try {
    raw = await askClaude({ ctx, features: featureMap(), page, lang: getLang(), messages });
  } catch (err: any) {
    console.error("[helper] Claude request failed:", err?.message);
    return NextResponse.json(
      { error: "Sorry, I couldn't answer just now. Try again in a moment, or tap \"Talk to a person\"." },
      { status: 502 }
    );
  }
  const { reply, actions } = extractActions(raw);

  // Saved so the team can see what people ask and which answers missed
  // (supabase/add_helper.sql). A failed save never blocks the answer.
  let id: string | null = null;
  try {
    const { data, error } = await createServiceRoleClient()
      .from("helper_messages")
      .insert({
        user_id: ctx.userId,
        role: ctx.role ?? "visitor",
        page,
        question: messages[messages.length - 1].content,
        answer: reply,
      })
      .select("id")
      .single();
    if (error) console.error("[helper] Couldn't save message:", error.message);
    id = data?.id ?? null;
  } catch (err: any) {
    console.error("[helper] Couldn't save message:", err?.message);
  }

  return NextResponse.json({ id, reply, actions });
}

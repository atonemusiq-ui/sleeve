"use client";

// Ask Fyby: the floating helper button and chat panel, on every page
// (mounted in app/layout.tsx). Answers come from app/api/helper/route.ts.
//
// Anything on the page can open it with a question already asked:
//   window.dispatchEvent(new CustomEvent("fyby-helper:ask", { detail: { question: "..." } }))
// (see askFyby below; the Artist Studio checklist uses it).
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

type Action = { key: string; href: string; label: string };
type Msg = {
  role: "user" | "assistant";
  content: string;
  id?: string | null;
  actions?: Action[];
  rated?: boolean;
  error?: boolean;
};
type Greeting = { text: string; action: Action | null; chips: string[] };

export const HELPER_ASK_EVENT = "fyby-helper:ask";

export function askFyby(question?: string) {
  window.dispatchEvent(new CustomEvent(HELPER_ASK_EVENT, { detail: { question } }));
}

// Pages where a floating helper would get in the way.
const HIDDEN_ON = ["/admin", "/embed"];

function ChatIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={className} aria-hidden="true">
      <path
        d="M4 4h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default function HelperWidget() {
  const pathname = usePathname() ?? "/";
  const [open, setOpen] = useState(false);
  const [greeting, setGreeting] = useState<Greeting | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<"chat" | "person">("chat");
  const [note, setNote] = useState("");
  const [email, setEmail] = useState("");
  const [handoffState, setHandoffState] = useState<"idle" | "sending" | "sent" | string>("idle");
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const messagesRef = useRef<Msg[]>([]);
  messagesRef.current = messages;

  const loadGreeting = useCallback(async () => {
    try {
      const res = await fetch("/api/helper", { cache: "no-store" });
      const data = await res.json();
      if (data?.enabled) {
        setGreeting(data.greeting);
        setSignedIn(Boolean(data.signedIn));
      }
    } catch {
      setGreeting({ text: "Hi! I'm the Fyby Helper. What can I help with?", action: null, chips: [] });
    }
  }, []);

  const send = useCallback(
    async (text: string) => {
      const question = text.trim();
      if (!question || busy) return;
      setInput("");
      setView("chat");
      const history: Msg[] = [...messagesRef.current, { role: "user", content: question }];
      setMessages(history);
      setBusy(true);
      try {
        const res = await fetch("/api/helper", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            page: window.location.pathname,
            messages: history.filter((m) => !m.error).map(({ role, content }) => ({ role, content })),
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "Something went wrong.");
        setMessages((m) => [...m, { role: "assistant", content: data.reply, id: data.id, actions: data.actions ?? [] }]);
      } catch (err: any) {
        setMessages((m) => [...m, { role: "assistant", content: err?.message || "Something went wrong.", error: true }]);
      } finally {
        setBusy(false);
      }
    },
    [busy]
  );

  // Opened from elsewhere on the page, maybe with a question.
  useEffect(() => {
    function onAsk(e: Event) {
      const q = (e as CustomEvent).detail?.question;
      setOpen(true);
      if (typeof q === "string" && q.trim()) send(q);
    }
    window.addEventListener(HELPER_ASK_EVENT, onAsk);
    return () => window.removeEventListener(HELPER_ASK_EVENT, onAsk);
  }, [send]);

  useEffect(() => {
    if (open && !greeting) loadGreeting();
    if (open) setTimeout(() => inputRef.current?.focus(), 50);
  }, [open, greeting, loadGreeting]);

  // A finished setup step changes the greeting, so refresh it on navigation.
  useEffect(() => {
    setGreeting(null);
  }, [pathname]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy, view]);

  async function rate(index: number, helpful: boolean) {
    const msg = messages[index];
    setMessages((m) => m.map((x, i) => (i === index ? { ...x, rated: true } : x)));
    if (!msg?.id) return;
    fetch("/api/helper/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: msg.id, helpful }),
    }).catch(() => {});
  }

  async function sendToPerson(e: React.FormEvent) {
    e.preventDefault();
    setHandoffState("sending");
    try {
      const res = await fetch("/api/helper/handoff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          note,
          email,
          page: window.location.pathname,
          messages: messages.filter((m) => !m.error).map(({ role, content }) => ({ role, content })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Couldn't send.");
      setHandoffState("sent");
      setNote("");
    } catch (err: any) {
      setHandoffState(err?.message || "Couldn't send.");
    }
  }

  if (HIDDEN_ON.some((p) => pathname.startsWith(p))) return null;

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed right-4 bottom-24 z-[60] flex items-center gap-2 rounded-full bg-flame text-ink font-semibold text-sm px-4 py-3 shadow-[0_8px_24px_rgba(255,90,54,0.35)] hover:brightness-110"
        >
          <ChatIcon className="w-5 h-5" />
          Ask Fyby
        </button>
      )}

      {open && (
        <section
          role="dialog"
          aria-label="Fyby Helper"
          onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
          className="fixed z-[60] inset-x-0 bottom-0 h-[85vh] sm:inset-x-auto sm:right-4 sm:bottom-4 sm:h-[600px] sm:max-h-[85vh] sm:w-[390px] flex flex-col bg-[#141417] text-paper border border-paper/15 rounded-t-2xl sm:rounded-2xl shadow-2xl"
        >
          <header className="flex items-center gap-3 px-4 py-3 border-b border-paper/15">
            <span className="w-9 h-9 rounded-full bg-flame text-ink flex items-center justify-center flex-shrink-0">
              <ChatIcon className="w-[18px] h-[18px]" />
            </span>
            <div className="flex-1 min-w-0">
              <h2 className="font-display text-lg leading-tight">Fyby Helper</h2>
              <p className="font-mono text-[11px] text-paper/60">
                {view === "person" ? "Send your question to the Fyby team" : "Answers about using Fyby"}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close helper"
              className="w-11 h-11 flex items-center justify-center text-paper/60 hover:text-paper"
            >
              <svg viewBox="0 0 18 18" className="w-[18px] h-[18px]" aria-hidden="true">
                <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
          </header>

          <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-3 text-sm leading-relaxed">
            {!greeting ? (
              <p className="font-mono text-xs text-paper/50">Loading…</p>
            ) : (
              <div className="self-start max-w-[88%] bg-paper/[0.07] rounded-2xl rounded-bl-sm px-3.5 py-3">
                {greeting.text}
                {greeting.action && (
                  <Link
                    href={greeting.action.href}
                    onClick={() => setOpen(false)}
                    className="mt-3 flex items-center justify-center min-h-[44px] rounded-xl bg-flame text-ink font-semibold"
                  >
                    {greeting.action.label}
                  </Link>
                )}
              </div>
            )}

            {messages.map((m, i) =>
              m.role === "user" ? (
                <div key={i} className="self-end max-w-[80%] bg-flame text-ink rounded-2xl rounded-br-sm px-3.5 py-3 whitespace-pre-line">
                  {m.content}
                </div>
              ) : (
                <div
                  key={i}
                  className={`self-start max-w-[88%] rounded-2xl rounded-bl-sm px-3.5 py-3 whitespace-pre-line ${
                    m.error ? "bg-rust/30 text-paper" : "bg-paper/[0.07]"
                  }`}
                >
                  {m.content}
                  {(m.actions ?? []).map((a) => (
                    <Link
                      key={a.key}
                      href={a.href}
                      onClick={() => setOpen(false)}
                      className="mt-3 flex items-center justify-center min-h-[44px] rounded-xl bg-flame text-ink font-semibold"
                    >
                      {a.label}
                    </Link>
                  ))}
                  {!m.error && (
                    <div className="mt-2 font-mono text-[11px] text-paper/50 flex items-center gap-1.5">
                      {m.rated ? (
                        "Thanks for the feedback."
                      ) : (
                        <>
                          Helpful?
                          <button type="button" onClick={() => rate(i, true)} className="px-2.5 py-1 rounded border border-paper/20 hover:border-paper/50">
                            Yes
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              rate(i, false);
                              setView("person");
                            }}
                            className="px-2.5 py-1 rounded border border-paper/20 hover:border-paper/50"
                          >
                            No
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            )}

            {busy && <p className="self-start font-mono text-xs text-paper/50">Fyby Helper is typing…</p>}

            {view === "person" && (
              <form onSubmit={sendToPerson} className="mt-1 border border-flame/40 bg-flame/5 rounded-2xl p-3.5 flex flex-col gap-2.5">
                {handoffState === "sent" ? (
                  <p>Sent! The Fyby team will reply by email. You can keep asking me questions in the meantime.</p>
                ) : (
                  <>
                    <p>Tell the Fyby team what you need. Your chat above is included.</p>
                    <label htmlFor="helper-note" className="sr-only">
                      Your message
                    </label>
                    <textarea
                      id="helper-note"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      rows={3}
                      maxLength={1500}
                      placeholder="What's going on?"
                      className="rounded-lg bg-ink border border-paper/20 px-3 py-2 text-paper placeholder:text-paper/40"
                    />
                    {!signedIn && (
                      <>
                        <label htmlFor="helper-email" className="sr-only">
                          Your email
                        </label>
                        <input
                          id="helper-email"
                          type="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="Your email, so we can reply"
                          className="min-h-[44px] rounded-lg bg-ink border border-paper/20 px-3 text-paper placeholder:text-paper/40"
                        />
                      </>
                    )}
                    {handoffState !== "idle" && handoffState !== "sending" && (
                      <p className="font-mono text-xs text-flame">{handoffState}</p>
                    )}
                    <div className="flex gap-2">
                      <button
                        type="submit"
                        disabled={handoffState === "sending"}
                        className="flex-1 min-h-[44px] rounded-xl bg-flame text-ink font-semibold disabled:opacity-60"
                      >
                        {handoffState === "sending" ? "Sending…" : "Send to the team"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setView("chat")}
                        className="min-h-[44px] px-4 rounded-xl border border-paper/20 text-paper/80"
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                )}
              </form>
            )}
          </div>

          {view === "chat" && (
            <div className="px-4 pb-2 flex flex-wrap gap-2">
              {messages.length === 0 &&
                (greeting?.chips ?? []).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => send(c)}
                    className="min-h-[36px] px-3.5 rounded-full border border-flame/30 bg-flame/10 text-paper/90 text-[13px] hover:border-flame/60"
                  >
                    {c}
                  </button>
                ))}
              <button
                type="button"
                onClick={() => {
                  setHandoffState("idle");
                  setView("person");
                }}
                className="min-h-[36px] px-3.5 rounded-full border border-paper/20 text-paper/70 text-[13px] hover:border-paper/50"
              >
                Talk to a person
              </button>
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
            className="flex gap-2 px-4 pt-2 pb-4 border-t border-paper/15"
          >
            <label htmlFor="helper-input" className="sr-only">
              Ask a question
            </label>
            <input
              id="helper-input"
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              maxLength={1500}
              placeholder="Ask anything about Fyby…"
              autoComplete="off"
              className="flex-1 min-h-[46px] rounded-xl bg-ink border border-paper/20 px-3.5 text-[15px] text-paper placeholder:text-paper/40"
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              aria-label="Send"
              className="w-[46px] h-[46px] rounded-xl bg-flame text-ink flex items-center justify-center disabled:opacity-50"
            >
              <svg viewBox="0 0 18 18" className="w-[18px] h-[18px]" aria-hidden="true">
                <path d="M3 9h11M10 4l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </form>
        </section>
      )}
    </>
  );
}

// "Finish setting up" on Artist Studio: the artist's setup steps, how many
// are done, and a shortcut to the Ask Fyby helper for the next one. Goes
// away once every step is done. Steps come from lib/helper/setup.ts, the
// same list the helper itself uses.
import Link from "next/link";
import AskFybyButton from "@/app/AskFybyButton";
import { HELPER_ACTIONS, type SetupStep } from "@/lib/helper/setup";

export default function SetupChecklist({
  steps,
  helperOn,
}: {
  steps: SetupStep[];
  helperOn: boolean;
}) {
  const done = steps.filter((s) => s.done).length;
  if (steps.length === 0 || done === steps.length) return null;
  const next = steps.find((s) => !s.done);
  const pct = Math.round((done / steps.length) * 100);

  return (
    <section className="border border-flame/40 rounded-lg px-6 py-5 mb-10 bg-flame/5">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="font-display text-lg">Finish setting up</h2>
        <span className="font-mono text-xs text-flame">
          {done} of {steps.length} done
        </span>
      </div>
      <div
        className="mt-3 h-2 rounded bg-paper/10 overflow-hidden"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Setup progress"
      >
        <div className="h-full bg-flame" style={{ width: `${pct}%` }} />
      </div>

      <ul className="mt-4 flex flex-col gap-1">
        {steps.map((s) => {
          const isNext = s === next;
          const action = s.action ? HELPER_ACTIONS[s.action] : null;
          return (
            <li key={s.key} className="flex items-center gap-3 min-h-[44px]">
              {s.done ? (
                <span className="w-6 h-6 rounded-full bg-flame flex items-center justify-center flex-shrink-0" aria-hidden="true">
                  <svg viewBox="0 0 14 14" className="w-3.5 h-3.5">
                    <path d="M3 7.5l2.5 2.5L11 4.5" fill="none" stroke="#16121A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
              ) : (
                <span
                  className={`w-6 h-6 rounded-full border-2 flex-shrink-0 ${isNext ? "border-flame" : "border-paper/30"}`}
                  aria-hidden="true"
                />
              )}
              <span className={`flex-1 text-sm ${s.done ? "text-paper/50 line-through" : ""}`}>
                <span className="sr-only">{s.done ? "Done: " : "To do: "}</span>
                {s.label}
              </span>
              {!s.done && action && (
                <Link
                  href={action.href}
                  className={`font-mono text-xs px-3 py-1.5 rounded-full ${
                    isNext ? "bg-flame text-ink font-semibold" : "border border-paper/20 text-paper/70 hover:text-paper"
                  }`}
                >
                  {isNext ? "Do it now" : "Go"}
                </Link>
              )}
            </li>
          );
        })}
      </ul>

      {helperOn && next && (
        <AskFybyButton
          question={next.question}
          className="mt-4 w-full sm:w-auto font-mono text-xs px-4 py-2.5 rounded-lg border border-flame/40 text-flame hover:bg-flame/10"
        >
          Stuck? Ask Fyby to walk you through &ldquo;{next.label.toLowerCase()}&rdquo;
        </AskFybyButton>
      )}
    </section>
  );
}

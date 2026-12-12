"use client";

// UI pieces for the "Soul Made" (no AI) label — see lib/soulMade.ts for the
// rules and the one place the name lives.
import { canBeSoulMade, SOUL_MADE_CHECKBOX_TEXT, SOUL_MADE_NAME, SOUL_MADE_TAGLINE } from "@/lib/soulMade";
import { useT } from "./I18nProvider";

export function SoulMadeBadge({ className = "" }: { className?: string }) {
  const t = useT();
  return (
    <span
      className={`font-mono text-xs px-2 py-0.5 rounded-full border border-flame/50 bg-flame/10 text-flame ${className}`}
      title={t("soulMade.tagline")}
    >
      ✦ {t("soulMade.name")} · {t("soulMade.tagline")}
    </span>
  );
}

// The opt-in checkbox on the upload page, the album upload page and the
// track editor. Disabled (and shown unticked) whenever the AI answer isn't
// "No — fully human-made".
export function SoulMadeCheckbox({
  checked,
  onChange,
  aiDisclosure,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  aiDisclosure: string;
}) {
  const allowed = canBeSoulMade(aiDisclosure);
  return (
    <label
      className={`flex items-start gap-2 font-mono text-xs border rounded-lg px-3 py-2.5 ${
        allowed ? "text-paper/80 border-flame/40 bg-flame/5" : "text-paper/40 border-paper/15"
      }`}
    >
      <input
        type="checkbox"
        checked={allowed && checked}
        disabled={!allowed}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5"
      />
      <span>
        <span className="text-flame font-medium">
          ✦ {SOUL_MADE_NAME} · {SOUL_MADE_TAGLINE}
        </span>
        <br />
        {SOUL_MADE_CHECKBOX_TEXT} Ticking this shows the {SOUL_MADE_NAME} label on your song and
        puts it in the {SOUL_MADE_NAME} section where fans can browse music made without AI.
        {!allowed && (
          <>
            <br />
            <span className="text-paper/50">
              Only for songs where the AI answer above is &quot;No — fully human-made&quot;.
            </span>
          </>
        )}
      </span>
    </label>
  );
}

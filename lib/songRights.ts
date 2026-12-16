// Song rights: who wrote the song, and whether it needs a license.
//
// Songwriters are separate from contributors. Contributors share the
// artist's payout on a sale; songwriters are owed the mechanical royalty on
// the song itself. Tables: supabase/rights_and_mechanicals.sql.
//
// Plain (non-"use server") module so the form and the server action check
// answers with the same code.

export const WRITING_CHOICES = [
  { value: "solo", label: "The artist wrote it alone" },
  { value: "cowritten", label: "Other writers were involved" },
  { value: "cover", label: "It's a cover of someone else's song" },
  { value: "public_domain", label: "It's a public domain song" },
] as const;

export type WritingChoice = (typeof WRITING_CHOICES)[number]["value"] | "ai_only";

export type SongWriterInput = {
  legalName: string;
  email: string;
  isArtist: boolean;
  sharePercent: string;
  pro: string;
  ipi: string;
  publisher: string;
};

export type SongRightsInput = {
  writing: WritingChoice | "";
  writers: SongWriterInput[];
  hasSamples: boolean;
  isrc: string;
  iswc: string;
  // Storage path of an uploaded license, in the private track-audio bucket.
  licensePath: string | null;
};

export type CleanSongRights = {
  songType: "original" | "cover" | "public_domain";
  writers: {
    legal_name: string;
    email: string | null;
    is_artist: boolean;
    share_percent: number;
    pro: string | null;
    ipi: string | null;
    publisher: string | null;
  }[];
  hasSamples: boolean;
  isrc: string | null;
  iswc: string | null;
  licensePath: string | null;
};

export const MAX_SONGWRITERS = 20;
export const MAX_LICENSE_MB = 10;
export const LICENSE_ACCEPT = ".pdf,image/png,image/jpeg";

export function blankWriter(isArtist = false, sharePercent = ""): SongWriterInput {
  return { legalName: "", email: "", isArtist, sharePercent, pro: "", ipi: "", publisher: "" };
}

export function blankRights(): SongRightsInput {
  return { writing: "", writers: [blankWriter(true, "100")], hasSamples: false, isrc: "", iswc: "", licensePath: null };
}

export function needsLicense(rights: { writing: string; hasSamples: boolean }): boolean {
  return rights.writing === "cover" || rights.hasSamples;
}

// Shares are added up in thousandths of a percent, so 33.333 + 33.333 +
// 33.334 is exactly 100 and never 99.99999.
function shareUnits(value: string): number | null {
  const text = String(value ?? "").trim();
  if (!/^\d{1,3}(\.\d{1,3})?$/.test(text)) return null;
  return Math.round(parseFloat(text) * 1000);
}

export function shareTotal(writers: { sharePercent: string }[]): number {
  return writers.reduce((sum, w) => sum + (shareUnits(w.sharePercent) ?? 0), 0) / 1000;
}

const text = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max) || null;

export function cleanSongRights(
  input: SongRightsInput,
  options: { aiGenerated: boolean }
): { error: string } | { rights: CleanSongRights } {
  const choices = WRITING_CHOICES.map((c) => c.value) as string[];
  if (input.writing === "ai_only") {
    if (!options.aiGenerated) return { error: "Only a fully AI-generated song can have no human songwriter." };
  } else if (!choices.includes(input.writing)) {
    return { error: "Please tell us who wrote this song." };
  }

  const isrc = String(input.isrc ?? "").replace(/[\s-]/g, "").toUpperCase() || null;
  if (isrc && !/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(isrc)) {
    return { error: "That ISRC doesn't look right. It has 12 characters, like US-S1Z-99-00001." };
  }
  const iswc = String(input.iswc ?? "").replace(/[\s.-]/g, "").toUpperCase() || null;
  if (iswc && !/^T[0-9]{10}$/.test(iswc)) {
    return { error: "That ISWC doesn't look right. It's a T and 10 numbers, like T-034524680-1." };
  }

  const writers: CleanSongRights["writers"] = [];
  if (input.writing === "solo" || input.writing === "cowritten") {
    const list = input.writing === "solo"
      ? (input.writers ?? []).slice(0, 1).map((w) => ({ ...w, isArtist: true, sharePercent: "100" }))
      : input.writers ?? [];
    if (list.length === 0) return { error: "Add at least one songwriter." };
    if (list.length > MAX_SONGWRITERS) return { error: `A song can have up to ${MAX_SONGWRITERS} songwriters.` };

    let total = 0;
    const emails = new Set<string>();
    for (const w of list) {
      const name = text(w.legalName, 200);
      if (!name) return { error: "Enter the legal name of every songwriter." };
      const units = shareUnits(w.sharePercent);
      if (units === null || units <= 0) return { error: `Enter a songwriting share for ${name}, like 50 or 33.333.` };
      total += units;
      let email: string | null = null;
      if (!w.isArtist) {
        email = (text(w.email, 320) ?? "").toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: `Enter an email address for ${name}.` };
        if (emails.has(email)) return { error: `${email} is listed twice. Each songwriter needs their own email.` };
        emails.add(email);
      }
      const ipi = String(w.ipi ?? "").replace(/[\s.-]/g, "") || null;
      if (ipi && !/^\d{9,11}$/.test(ipi)) return { error: `The IPI number for ${name} should be 9 to 11 digits.` };
      writers.push({
        legal_name: name,
        email,
        is_artist: Boolean(w.isArtist),
        share_percent: units / 1000,
        pro: text(w.pro, 60),
        ipi,
        publisher: text(w.publisher, 200),
      });
    }
    if (writers.filter((w) => w.is_artist).length > 1) return { error: "Only one songwriter can be marked as the artist." };
    if (total !== 100000) return { error: `Songwriting shares must add up to 100%. They're at ${total / 1000}% now.` };
  }

  return {
    rights: {
      songType: input.writing === "cover" || input.writing === "public_domain" ? input.writing : "original",
      writers,
      hasSamples: Boolean(input.hasSamples),
      isrc,
      iswc,
      licensePath: needsLicense(input) ? input.licensePath || null : null,
    },
  };
}

export const RIGHTS_STATUS_LABELS: Record<string, string> = {
  legacy: "Writers not added yet",
  draft: "Writers not added yet",
  awaiting_approval: "Writers saved. Co-writer approval is coming soon",
  disputed: "A co-writer disputed the split",
  needs_review: "Saved. Waiting for Fyby to review",
  cleared: "Complete",
};

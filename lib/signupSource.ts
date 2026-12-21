// Where a sign-up came from: usually the platform and video tag on a
// getfyby.com/mic link (app/mic/route.ts), e.g. "tt:04". Kept in a cookie
// until they create an account, then saved on the account as
// user_metadata.signup_source.
export const SOURCE_COOKIE = "fyby_src";
export const SOURCE_MAX_AGE = 60 * 60 * 24 * 30; // 30 days

const TAG = /^[a-z0-9_-]{1,32}$/;

export function formatSignupSource(src: string | null, video: string | null): string | null {
  const s = src?.toLowerCase() ?? "";
  if (!TAG.test(s)) return null;
  const v = video?.toLowerCase() ?? "";
  return TAG.test(v) ? `${s}:${v}` : s;
}

export function parseSignupSource(value: string | undefined | null): string | null {
  if (!value) return null;
  const [src, video] = value.split(":");
  return formatSignupSource(src ?? null, video ?? null);
}

// Sites worth naming when someone arrives from one without a tagged link.
// Matched on the end of the referring hostname (l.instagram.com, m.facebook.com).
const REFERRERS: [string, string][] = [
  ["instagram.com", "instagram"],
  ["facebook.com", "facebook"],
  ["fb.com", "facebook"],
  ["tiktok.com", "tiktok"],
  ["youtube.com", "youtube"],
  ["youtu.be", "youtube"],
  ["threads.net", "threads"],
  ["threads.com", "threads"],
  ["twitter.com", "x"],
  ["x.com", "x"],
  ["t.co", "x"],
  ["linktr.ee", "linktree"],
  ["bing.com", "bing"],
  ["duckduckgo.com", "duckduckgo"],
];

// Places people pass through mid-visit (checkout, login), not where they
// came from.
const NOT_A_SOURCE = ["getfyby.com", "stripe.com", "supabase.co", "accounts.google.com", "vercel.app", "vercel.com"];

const hostMatches = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

// "ref:instagram" for a known site, "ref:some-blog-com" for any other.
// Only the site's name is kept, never the page they were on.
export function sourceFromReferrer(referrer: string | null, ownHost: string): string | null {
  if (!referrer) return null;
  let url: URL;
  try {
    url = new URL(referrer);
  } catch {
    return null;
  }
  // Android apps send android-app://com.instagram.android, for example.
  if (url.protocol === "android-app:") {
    const app = ["instagram", "facebook", "youtube", "tiktok"].find((name) => url.host.includes(name));
    return app ? `ref:${app}` : null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host === ownHost.toLowerCase().replace(/^www\./, "").replace(/:\d+$/, "")) return null;
  if (NOT_A_SOURCE.some((domain) => hostMatches(host, domain))) return null;
  const known = REFERRERS.find(([domain]) => hostMatches(host, domain));
  if (known) return `ref:${known[1]}`;
  if (/^google\.[a-z.]+$/.test(host)) return "ref:google";
  return formatSignupSource("ref", host.replace(/\./g, "-").slice(0, 32));
}

// Works out where a visitor came from on any page, not just /mic. Returns the
// value to save in SOURCE_COOKIE, or null to leave it alone.
//   1. A tag on the link (?src=ig&v=1219, or utm_source/utm_content) wins, the
//      same way a /mic link does.
//   2. Otherwise the site that linked here, but only when nothing is saved
//      yet, so it never replaces a real tag.
export function trackSignupSource(visit: {
  params: URLSearchParams;
  referrer: string | null;
  host: string;
  saved: string | null | undefined;
}): string | null {
  const { params, referrer, host, saved } = visit;
  const tagged =
    formatSignupSource(params.get("src"), params.get("v")) ??
    formatSignupSource(params.get("utm_source"), params.get("utm_content"));
  const source = tagged ?? (parseSignupSource(saved) ? null : sourceFromReferrer(referrer, host));
  return source && source !== saved ? source : null;
}

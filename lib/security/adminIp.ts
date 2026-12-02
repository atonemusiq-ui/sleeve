// IP allowlist for the back office (/admin and every admin server action).
//
// ADMIN_ALLOWED_IPS is a comma-separated list of IPs and/or IPv4 CIDR ranges,
// e.g. "203.0.113.7, 198.51.100.0/24, 2001:db8::1".
// Unset or empty = no IP restriction (login is still required). Set it in
// Vercel -> Project -> Settings -> Environment Variables, then redeploy.
//
// The client IP comes from Vercel's edge, which overwrites x-forwarded-for /
// x-real-ip, so a visitor can't spoof it while the site is served by Vercel.
// Edge-runtime safe (used by middleware.ts): no Node APIs.

function allowList(): string[] {
  return (process.env.ADMIN_ALLOWED_IPS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function adminIpRestrictionEnabled(): boolean {
  return allowList().length > 0;
}

export function clientIpFromHeaders(h: { get(name: string): string | null }): string | null {
  const real = h.get("x-real-ip");
  if (real) return real.trim();
  const fwd = h.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return null;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

function matches(ip: string, rule: string): boolean {
  // IPv4-mapped IPv6 ("::ffff:1.2.3.4") -> plain IPv4.
  const clean = ip.toLowerCase().replace(/^::ffff:/, "");
  if (!rule.includes("/")) return clean === rule.toLowerCase();

  const [base, bitsStr] = rule.split("/");
  const bits = Number(bitsStr);
  const ipN = ipv4ToInt(clean);
  const baseN = ipv4ToInt(base);
  if (ipN === null || baseN === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  // Compare the network prefixes with arithmetic (avoids signed 32-bit bit-op issues).
  const size = 2 ** (32 - bits);
  return Math.floor(ipN / size) === Math.floor(baseN / size);
}

// true when there's no allowlist, or the IP is on it.
export function isAdminIpAllowed(ip: string | null): boolean {
  const list = allowList();
  if (list.length === 0) return true;
  if (!ip) return false;
  return list.some((rule) => matches(ip, rule));
}

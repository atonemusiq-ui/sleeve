// Content Security Policy for every page (applied in middleware.ts).
//
// Scripts: only Fyby's own files ('self') plus inline scripts carrying this
// request's random nonce. Next.js stamps the nonce on its own bootstrap
// scripts automatically (it reads it from the request's CSP header), so there
// is NO 'unsafe-inline' and NO data: in script-src -- an injected <script> or
// data: URL can't run.
//
// Styles keep 'unsafe-inline': React `style={...}` props and Next's style
// tags need it, and inline CSS can't execute code.

const supabaseOrigin = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").origin;
  } catch {
    return "";
  }
})();

export function createNonce(): string {
  return btoa(crypto.randomUUID());
}

export function buildCsp(nonce: string, opts: { embed: boolean }): string {
  const dev = process.env.NODE_ENV !== "production";
  const supabaseWs = supabaseOrigin.replace(/^https:/, "wss:");

  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // 'unsafe-eval' only in `next dev` (React Refresh needs it), never in production.
    "script-src": ["'self'", `'nonce-${nonce}'`, ...(dev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
    "font-src": ["'self'", "https://fonts.gstatic.com", "data:"],
    // Artist photos, covers, vendor images come from Supabase Storage; artists
    // can also link images hosted elsewhere, so any https image is allowed.
    "img-src": ["'self'", "data:", "blob:", "https:"],
    "media-src": ["'self'", "blob:", supabaseOrigin].filter(Boolean),
    "connect-src": ["'self'", supabaseOrigin, supabaseWs].filter(Boolean),
    // Bio videos (app/VideoEmbed.tsx) embed YouTube / Vimeo.
    "frame-src": ["https://www.youtube-nocookie.com", "https://www.youtube.com", "https://player.vimeo.com"],
    // No Flash/Java/<embed>/<object> plug-ins at all.
    "object-src": ["'none'"],
    // A injected <base href> can't re-point relative script URLs elsewhere.
    "base-uri": ["'self'"],
    // Forms may only submit to Fyby itself, or follow a redirect to Stripe
    // Checkout / Connect onboarding. Stops form-based data exfiltration.
    "form-action": ["'self'", "https://checkout.stripe.com", "https://connect.stripe.com", "https://*.stripe.com"],
    // Clickjacking: nobody may frame Fyby, except the embeddable buy widget.
    "frame-ancestors": opts.embed ? ["*"] : ["'none'"],
    ...(dev ? {} : { "upgrade-insecure-requests": [] }),
  };

  return Object.entries(directives)
    .map(([k, v]) => (v.length ? `${k} ${v.join(" ")}` : k))
    .join("; ");
}

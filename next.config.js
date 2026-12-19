/** @type {import('next').NextConfig} */
const isDev = process.env.NODE_ENV !== "production";

const nextConfig = {
  // Don't advertise the framework in every response.
  poweredByHeader: false,
  // Covers live in Supabase Storage and are served through next/image
  // (app/CoverImage.tsx) so visitors get a small resized copy instead of
  // the full upload. Cover file names are unique per upload, so a resized
  // copy can be cached for a long time.
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "*.supabase.co", pathname: "/storage/v1/object/public/**" },
    ],
    minimumCacheTTL: 60 * 60 * 24 * 31,
  },
  experimental: {
    // Song videos (lib/songVideo): ffmpeg runs as a separate program, so keep
    // it out of the bundle and ship it, and the fonts, with that one route.
    serverComponentsExternalPackages: ["ffmpeg-static"],
    outputFileTracingIncludes: {
      "/api/song-video": ["./node_modules/ffmpeg-static/ffmpeg", "./lib/songVideo/fonts/*"],
    },
    serverActions: {
      // Server Actions are blocked by Next's built-in same-origin check unless
      // the requesting origin is listed here. The ngrok tunnel is only needed
      // for local development (Stripe needs https return URLs), so it is NOT
      // trusted in production. If your ngrok URL ever changes, update it here.
      allowedOrigins: isDev ? ["localhost:3000", "underpaid-unreached-liberty.ngrok-free.dev"] : [],
    },
  },
  // Security headers for every response. The Content-Security-Policy itself
  // (including frame-ancestors, which keeps every route except /embed/* out
  // of other sites' iframes) is set per request in middleware.ts because it
  // carries a fresh script nonce -- see lib/security/csp.ts.
  async headers() {
    const common = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
      {
        key: "Permissions-Policy",
        value: "camera=(), microphone=(), geolocation=(), payment=(self), usb=(), interest-cohort=()",
      },
    ];
    return [
      { source: "/:path*", headers: common },
      // Legacy clickjacking header for old browsers; /embed/* stays frameable.
      { source: "/((?!embed).*)", headers: [{ key: "X-Frame-Options", value: "DENY" }] },
    ];
  },
};

module.exports = nextConfig;

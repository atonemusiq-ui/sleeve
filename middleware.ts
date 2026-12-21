import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  ADMIN_HEADER,
  PHASE_HEADER,
  PREVIEW_COOKIE,
  featureForPath,
  isAdminEmail,
  isFeatureOn,
  livePhase,
  parsePhase,
} from "@/lib/phases";
import { SOURCE_COOKIE, SOURCE_MAX_AGE, trackSignupSource } from "@/lib/signupSource";
import { buildCsp, createNonce } from "@/lib/security/csp";
import { clientIpFromHeaders, isAdminIpAllowed } from "@/lib/security/adminIp";

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;

  // Back office is invisible (plain 404) outside ADMIN_ALLOWED_IPS, before
  // any login page is even shown. lib/admin.ts re-checks for server actions.
  if (path === "/admin" || path.startsWith("/admin/")) {
    const ip = request.ip ?? clientIpFromHeaders(request.headers);
    if (!isAdminIpAllowed(ip)) {
      return new NextResponse("Not found", { status: 404 });
    }
  }

  // Per-request CSP nonce (lib/security/csp.ts). Putting the CSP on the
  // *request* headers is how Next.js learns the nonce and stamps it on its
  // own scripts; app/layout.tsx reads x-nonce for ours.
  const nonce = createNonce();
  const csp = buildCsp(nonce, { embed: path === "/embed" || path.startsWith("/embed/") });

  // Cookies Supabase wants to refresh are collected here and applied to
  // whichever response we end up returning below.
  const pendingCookies: { name: string; value: string; options: CookieOptions }[] = [];

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) {
          return request.cookies.get(name)?.value;
        },
        // A refreshed session goes to the browser (pendingCookies) AND onto
        // this request, so the page or server action that runs next sees the
        // new tokens instead of trying to refresh the already-used one again,
        // which could log the visitor out mid-flow (e.g. right after
        // returning from Stripe checkout).
        set(name: string, value: string, options: CookieOptions) {
          request.cookies.set(name, value);
          pendingCookies.push({ name, value, options });
        },
        remove(name: string, options: CookieOptions) {
          request.cookies.set(name, "");
          pendingCookies.push({ name, value: "", options });
        },
      },
    }
  );

  // refreshes the session if expired, and syncs cookies
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Remember what brought a new visitor here (lib/signupSource.ts), so their
  // sign-up can be traced from any page. /mic sets its own tag. Page visits
  // only: not background fetches, embeds on other sites, or the back office.
  const isPageVisit =
    request.method === "GET" &&
    (request.headers.get("accept") ?? "").includes("text/html") &&
    !request.headers.has("next-router-prefetch") &&
    !/^\/(api|embed|admin|mic)(\/|$)/.test(path);
  if (!user && isPageVisit) {
    const source = trackSignupSource({
      params: request.nextUrl.searchParams,
      referrer: request.headers.get("referer"),
      host: request.headers.get("host") ?? request.nextUrl.host,
      saved: request.cookies.get(SOURCE_COOKIE)?.value,
    });
    if (source) {
      pendingCookies.push({
        name: SOURCE_COOKIE,
        value: source,
        options: {
          maxAge: SOURCE_MAX_AGE,
          httpOnly: true,
          sameSite: "lax",
          secure: request.nextUrl.protocol === "https:",
          path: "/",
        },
      });
    }
  }

  // Which release phase this request sees (lib/phases.ts). The preview
  // cookie only counts for the admin account; everyone else gets the live
  // phase from FYBY_PHASE.
  const isAdmin = isAdminEmail(user?.email);
  const preview = isAdmin ? parsePhase(request.cookies.get(PREVIEW_COOKIE)?.value) : null;
  const phase = preview ?? livePhase();

  const finish = (response: NextResponse) => {
    for (const c of pendingCookies) response.cookies.set({ name: c.name, value: c.value, ...c.options });
    response.headers.set("Content-Security-Policy", csp);
    return response;
  };

  // A page from a phase that isn't out yet goes back to the storefront.
  const feature = featureForPath(request.nextUrl.pathname);
  if (feature && !isFeatureOn(feature, phase)) {
    if (request.nextUrl.pathname.startsWith("/api/")) {
      return finish(NextResponse.json({ error: "Not available yet." }, { status: 404 }));
    }
    const home = request.nextUrl.clone();
    home.pathname = "/";
    home.search = "";
    return finish(NextResponse.redirect(home));
  }

  // New artists finish the step-by-step setup before the dashboard
  // (app/welcome, lib/onboarding.ts). The flag lives in app_metadata, which
  // only the server can set, and getUser() above reads it fresh.
  if (
    (path === "/dashboard" || path.startsWith("/dashboard/")) &&
    (user?.app_metadata as Record<string, unknown> | undefined)?.onboarding === "pending"
  ) {
    const welcome = request.nextUrl.clone();
    welcome.pathname = "/welcome";
    welcome.search = "";
    return finish(NextResponse.redirect(welcome));
  }

  // Hand the phase to server components (lib/phaseServer.ts reads it).
  // Overwritten every request, so a client can't spoof it.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(PHASE_HEADER, String(phase));
  requestHeaders.set(ADMIN_HEADER, isAdmin ? "1" : "0");
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  return finish(NextResponse.next({ request: { headers: requestHeaders } }));
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};

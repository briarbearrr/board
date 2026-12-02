import { createServerClient } from "@supabase/ssr";
import { boardPath, firstHeader, supabaseConfig } from "./tenant";

export function cookieName(siteId: string) {
  return `sb-board-${siteId}-auth-token`;
}

export function signupNextCookie(siteId: string) {
  return `sb-board-${siteId}-signup-next`;
}

export const boardCookies = {
  path: boardPath,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  httpOnly: true,
} as const;

export function sessionClient(siteId: string, cookies: Parameters<typeof createServerClient>[2]["cookies"]) {
  const { url, key } = supabaseConfig();
  return createServerClient(url, key, {
    cookies,
    cookieOptions: {
      name: cookieName(siteId),
      ...boardCookies,
    },
  });
}

export function sameOrigin(request: Request) {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && fetchSite !== "same-origin") return false;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const protocol = firstHeader(request.headers.get("x-forwarded-proto")) ?? new URL(request.url).protocol.slice(0, -1);
  return ["host", "x-forwarded-host"].some(name => {
    const host = firstHeader(request.headers.get(name));
    if (!host || !/^(?:[\w.-]+|\[[a-f\d:]+\])(?::\d+)?$/i.test(host) || !/^(http|https)$/.test(protocol)) return false;
    try { return new URL(`${protocol}://${host}`).origin === origin; } catch { return false; }
  });
}

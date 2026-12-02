import { NextResponse, type NextRequest } from "next/server";
import { cookieName, sessionClient } from "@/lib/board/session";
import { boardPath, hostname, resolveSite } from "@/lib/board/tenant";

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const headers = new Headers(request.headers);
  headers.delete("x-board-site");
  headers.delete("x-board-site-source");
  headers.delete("x-board-path");
  if (path.startsWith("/_next/")) return NextResponse.next({ request: { headers } });
  if (/^\/(s|robots\.txt)(\/|$)/.test(path)) return new NextResponse("Not found.", { status: 404 });

  let resolved;
  try {
    resolved = await resolveSite(headers);
  } catch {
    return new NextResponse("The board site directory is temporarily unavailable.", { status: 503 });
  }
  if (!resolved) return new NextResponse("No board is configured for this hostname.", { status: 404 });
  const { site, via } = resolved;
  headers.set("x-board-site", site.id);
  headers.set("x-board-site-source", via);
  headers.set("x-board-path", path);

  const destination = new URL(request.url);
  destination.pathname = `${boardPath}/s/${site.id}${path}`;
  let response = NextResponse.rewrite(destination, { request: { headers } });
  const name = cookieName(site.id);
  if (!path.startsWith("/api/") && !path.includes(".") && !path.startsWith("/auth/") &&
      request.cookies.getAll().some(cookie => cookie.name === name || cookie.name.startsWith(name + "."))) {
    const client = sessionClient(site.id, {
      getAll: () => request.cookies.getAll(),
      setAll: (items, authHeaders) => {
        for (const item of items) request.cookies.set(item.name, item.value);
        headers.set("cookie", request.cookies.toString());
        response = NextResponse.rewrite(destination, { request: { headers } });
        for (const item of items) response.cookies.set(item.name, item.value, item.options);
        for (const [key, value] of Object.entries(authHeaders)) response.headers.set(key, value);
      },
    });
    await client.auth.getClaims();
  }

  const host = hostname(headers.get("x-forwarded-host")) || hostname(headers.get("host"));
  if (!site.domains.includes(host)) response.headers.set("X-Robots-Tag", "noindex");
  return response;
}

export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };

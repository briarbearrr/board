import { NextResponse } from "next/server";
import { safeNext, withNext } from "@/lib/auth";
import { cookieClient, currentSite } from "@/lib/board/context";
import { siteUrl } from "@/lib/board/tenant";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const site = await currentSite();
  const next = safeNext(query.get("next"));
  const code = query.get("code");
  if (code) {
    const client = await cookieClient();
    const { error } = await client.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(siteUrl(site, withNext("/join/", next)), 303);
  }
  return NextResponse.redirect(siteUrl(site, withNext("/login/", next) + "&confirmation=failed"), 303);
}

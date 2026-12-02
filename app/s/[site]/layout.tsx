import type { ReactNode } from "react";
import { headers } from "next/headers";
import { BoardChrome } from "@/components/board/chrome";
import { currentSite } from "@/lib/board/context";
import { siteUrl } from "@/lib/board/tenant";
import "@/app/base.css";
import "@/app/board.css";

export async function generateMetadata() {
  const [site, requestHeaders] = await Promise.all([currentSite(), headers()]);
  return {
    title: site.branding.name || site.name,
    description: site.branding.description,
    alternates: { canonical: siteUrl(site, requestHeaders.get("x-board-path") ?? "/") },
  };
}

export default async function Layout({ children }: { children: ReactNode }) {
  const site = await currentSite();
  return <html lang={site.branding.locale || "en"}><body>
    <BoardChrome site={site}>{children}</BoardChrome>
  </body></html>;
}

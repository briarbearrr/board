import type { Metadata } from "next";
import { currentSite } from "@/lib/board/context";
import { siteUrl } from "@/lib/board/tenant";

export async function pageMetadata(title: string, description: string | undefined, path: string, noindex = false): Promise<Metadata> {
  const site = await currentSite();
  return { title, description, alternates: { canonical: siteUrl(site, path) }, ...(noindex ? { robots: { index: false } } : {}) };
}

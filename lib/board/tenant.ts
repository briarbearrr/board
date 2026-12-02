import { createClient } from "@supabase/supabase-js";

export const boardPath = "/board";

export type Branding = {
  name?: string;
  tagline?: string;
  description?: string;
  accent?: string;
  accent_color?: string;
  background?: string;
  background_color?: string;
  foreground?: string;
  foreground_color?: string;
  logo_url?: string;
  home_url?: string;
  home_label?: string;
  nav?: { label: string; url: string }[];
  nav_links?: { label: string; url: string }[];
  footer_text?: string;
  locale?: string;
};

export type Site = {
  id: string;
  name: string;
  domains: string[];
  base_url: string;
  branding: Branding;
  llms_intro: string;
  created_at: string;
};

export function supabaseConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.");
  return { url, key };
}

export function anonymousClient() {
  const { url, key } = supabaseConfig();
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export function firstHeader(value: string | null) {
  return value?.split(",")[0]?.trim() || null;
}

export function hostname(value: string | null) {
  return firstHeader(value)?.toLowerCase().replace(/:\d+$/, "") ?? "";
}

let siteDirectory: { expires: number; sites: Site[] } | undefined;
let loading: Promise<Site[]> | undefined;

async function loadSites() {
  const sites: Site[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await anonymousClient().from("board_sites").select("*").order("id").range(offset, offset + 499);
    if (error) throw new Error(`Site directory unavailable (${error.code}).`);
    sites.push(...data as Site[]);
    if (data.length < 500) break;
  }
  siteDirectory = { expires: Date.now() + 60_000, sites };
  return sites;
}

export async function sites() {
  if (siteDirectory && siteDirectory.expires > Date.now()) return siteDirectory.sites;
  loading ??= loadSites().finally(() => { loading = undefined; });
  return loading;
}

export async function resolveSite(headers: Headers) {
  const directory = await sites();
  const forwarded = hostname(headers.get("x-forwarded-host"));
  const host = hostname(headers.get("host"));
  const byForwarded = directory.find(site => site.domains.includes(forwarded));
  const byHost = directory.find(site => site.domains.includes(host));
  const fallback = directory.find(site => site.id === process.env.SITE_ID);
  if (byForwarded) return { site: byForwarded, via: "x-forwarded-host" };
  if (byHost) return { site: byHost, via: "host" };
  if (fallback) return { site: fallback, via: "SITE_ID" };
  return null;
}

export function siteUrl(site: Site, path = "/") {
  return site.base_url + path;
}

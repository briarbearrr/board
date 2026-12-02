import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { getAccount } from "@/lib/account";
import { profilePath } from "@/lib/handles";
import type { Site } from "@/lib/board/tenant";
import { AuthForm } from "./auth-form";

function safeLink(value?: string) {
  return value && (/^https?:\/\//i.test(value) || /^\/(?![/\\])/.test(value)) ? value : undefined;
}

export async function BoardChrome({ site, children }: { site: Site; children: ReactNode }) {
  const branding = site.branding;
  const name = branding.name || site.name;
  const profile = (await getAccount())?.profile;
  const home = safeLink(branding.home_url);
  const logo = safeLink(branding.logo_url);
  const links = (branding.nav ?? branding.nav_links ?? []).filter(link => safeLink(link?.url) && link.label);
  const colors = {
    "--brand-accent": branding.accent || branding.accent_color,
    "--brand-background": branding.background || branding.background_color,
    "--brand-foreground": branding.foreground || branding.foreground_color,
  } as CSSProperties;

  return <div className="board-shell" style={colors}>
    <header className="board-header">
      <div className="board-container board-header-inner">
        <Link className="board-brand" href="/">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {logo && <img src={logo} alt="" width={32} height={32} />}
          {name}
        </Link>
        <nav aria-label="Board navigation">
          {home && <a href={home}>{branding.home_label || "Host site"}</a>}
          {links.map(({ label, url }) => <a href={url} key={url}>{label}</a>)}
          {profile ? <>
            <Link href={profile.handle ? profilePath(profile.handle) : "/join/"}>{profile.handle ? "My profile" : "Join board"}</Link>
            <AuthForm mode="signout" />
          </> : <Link href="/login/">Sign in</Link>}
        </nav>
      </div>
    </header>
    <main className="board board-container" id="content">{children}</main>
    <footer className="board-footer">
      <div className="board-container">
        <span>{branding.footer_text || name}</span>
        <Link href="/api/">API</Link>
        <a href="/board/llms.txt">llms.txt</a>
      </div>
    </footer>
  </div>;
}

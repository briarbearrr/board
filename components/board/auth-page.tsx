import Link from "next/link";
import { redirect } from "next/navigation";
import { getAccount } from "@/lib/account";
import { safeNext, withNext } from "@/lib/auth";
import { currentSite } from "@/lib/board/context";
import { AuthForm } from "./auth-form";
import { PageIntro } from "../shared";

export type AuthQuery = Promise<{ next?: string; confirmation?: string }>;

export async function AuthPage({ mode, searchParams }: { mode: "login" | "signup" | "join"; searchParams: AuthQuery }) {
  const [query, account, site] = await Promise.all([searchParams, getAccount(), currentSite()]);
  const next = safeNext(query.next);
  if (mode === "join" && !account) redirect("/board" + withNext("/login/", next));
  if (account?.profile.role) redirect("/board" + next);
  if (account && mode !== "join") redirect("/board" + withNext("/join/", next));

  const title = { login: "Sign in", signup: "Create an account", join: `Join ${site.branding.name || site.name}` }[mode];
  return <div className="board-narrow">
    <PageIntro title={title}>{mode === "join" && "Choose the name other members will see on this board."}</PageIntro>
    {query.confirmation === "failed" && <p role="status" className="notice">This confirmation link could not be used. Open it in the browser where you signed up, or request a new one.</p>}
    <AuthForm mode={mode} next={next} />
    {mode !== "join" && <Link href={withNext(mode === "login" ? "/signup/" : "/login/", next)}>
      {mode === "login" ? "Create an account" : "Already have an account? Sign in"}
    </Link>}
  </div>;
}

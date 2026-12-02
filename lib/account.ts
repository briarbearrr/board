import { cache } from "react";
import { redirect } from "next/navigation";
import { withNext } from "@/lib/auth";
import { cookieClient, currentSite } from "@/lib/board/context";
import { boardRpc } from "@/lib/board/server";

export type Membership = {
  id: string;
  role: "member" | "moderator" | "admin" | null;
  handle?: string;
  display_name?: string;
  avatar_url?: string | null;
};

export const getAccount = cache(async () => {
  const [supabase, site] = await Promise.all([cookieClient(), currentSite()]);
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims.sub) return null;
  const profile = await boardRpc<Membership>(supabase, site.id, "board_me");
  return { supabase, user: { id: data.claims.sub }, profile };
});

export async function requireAccount(next: string, requireProfile = true) {
  const account = await getAccount();
  if (!account) redirect("/board" + withNext("/login/", next));
  if (requireProfile && !account.profile.role) redirect("/board" + withNext("/join/", next));
  return account;
}

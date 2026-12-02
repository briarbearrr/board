import { cookies } from "next/headers";
import { safeNext } from "@/lib/auth";
import { cookieClient } from "./context";
import { BoardError } from "./server";
import { boardCookies, sameOrigin, signupNextCookie } from "./session";
import { anonymousClient, siteUrl, type Site } from "./tenant";

function credentials(data: Record<string, unknown>) {
  const { email, password } = data;
  if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
    throw new BoardError(422, "invalid_input", "Provide an email address and password.");
  }
  return { email: email.trim(), password };
}

export async function issueToken(input: Record<string, unknown>) {
  const client = anonymousClient();
  if ("refresh_token" in input &&
    (typeof input.refresh_token !== "string" || !input.refresh_token || Object.keys(input).length !== 1)) {
    throw new BoardError(422, "invalid_input", "Provide only a refresh token or an email and password.");
  }
  const { data, error } = typeof input.refresh_token === "string"
    ? await client.auth.refreshSession({ refresh_token: input.refresh_token })
    : await client.auth.signInWithPassword(credentials(input));
  if (error?.status === 429) throw new BoardError(429, "rate_limited", "Wait before trying again.");
  if (error || !data.session) throw new BoardError(401, "sign_in_required", "Invalid credentials or expired refresh token.");
  const { access_token, refresh_token, expires_at, expires_in } = data.session;
  return { access_token, refresh_token, expires_at: expires_at ?? Math.floor(Date.now() / 1000) + expires_in };
}

export async function browserSession(request: Request, site: Site, input: Record<string, unknown>) {
  if (!sameOrigin(request)) throw new BoardError(403, "origin_mismatch", "Submit this request from the same site.");
  const client = await cookieClient();
  const next = safeNext(input.next);
  if (input.action === "signout") {
    const { error } = await client.auth.signOut({ scope: "local" });
    if (error) throw new BoardError(400, "auth_error", "Could not sign out. Try again.");
    return { next: "/" };
  }
  if (input.action !== "login" && input.action !== "signup") {
    throw new BoardError(422, "invalid_input", "Choose login, signup, or signout.");
  }
  const login = credentials(input);
  if (input.action === "signup") {
    const { data, error } = await client.auth.signUp({
      ...login, options: { emailRedirectTo: siteUrl(site, "/auth/callback/") },
    });
    if (error) throw new BoardError(error.status === 429 ? 429 : 422, "auth_error", error.message);
    if (data.session) return { next: `/join/?next=${encodeURIComponent(next)}` };
    (await cookies()).set(signupNextCookie(site.id), next, { ...boardCookies, maxAge: 3600 });
    return { message: "Check your email to confirm your address." };
  }
  const { data, error } = await client.auth.signInWithPassword(login);
  if (error) throw new BoardError(error.status === 429 ? 429 : 401, "auth_error", error.message);
  return { next: data.session ? `/join/?next=${encodeURIComponent(next)}` : next };
}

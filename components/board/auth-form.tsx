"use client";

import { useState, type FormEvent } from "react";

type Mode = "login" | "signup" | "join" | "signout";

export function AuthForm({ mode, next = "/" }: { mode: Mode; next?: string }) {
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  const label = { login: "Sign in", signup: "Create account", join: "Join board", signout: "Sign out" }[mode];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setWorking(true);
    setMessage("");
    try {
      const response = await fetch(mode === "join" ? "/board/api/me/join/" : "/board/api/auth/session/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mode === "join" ? fields : { ...fields, action: mode, next }),
      });
      const data = await response.json();
      if (!response.ok) {
        setMessage(data.error?.message ?? "Please try again.");
      } else if (data.message) {
        setMessage(data.message);
      } else {
        window.location.assign(`/board${mode === "join" ? next : data.next ?? "/"}`);
      }
    } catch {
      setMessage("The request could not be completed. Please try again.");
    } finally {
      setWorking(false);
    }
  }

  return <form onSubmit={submit} className={mode === "signout" ? "board-signout" : "board-form auth-form"}>
    {(mode === "login" || mode === "signup") && <>
      <label>Email<input required type="email" name="email" autoComplete="email" /></label>
      <label>Password<input required type="password" name="password" autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={mode === "signup" ? 6 : undefined} /></label>
    </>}
    {mode === "join" && <>
      <label>Handle<input required name="handle" autoComplete="username" maxLength={30} pattern="[a-zA-Z0-9][a-zA-Z0-9_\\-]{2,29}" /></label>
      <label>Display name<input required name="display_name" autoComplete="nickname" maxLength={80} /></label>
    </>}
    <button className={mode === "signout" ? "button outline" : "button primary"} disabled={working}>{label}</button>
    {message && <p role="status" className="notice">{message}</p>}
  </form>;
}

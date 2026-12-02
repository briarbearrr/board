"use client";

import { useState } from "react";
import type { Post } from "@/lib/board/server";

type Vote = Pick<Post, "upvotes" | "viewer_upvoted">;

export function BoardVoteCount({ upvotes }: Pick<Vote, "upvotes">) {
  return upvotes > 0 ? <span className="board-post-meta">{upvotes} {upvotes === 1 ? "upvote" : "upvotes"}</span> : null;
}

export function BoardVote({ id, upvotes, viewer_upvoted }: Vote & { id: string }) {
  const [vote, setVote] = useState<{ from: Vote; to: Vote }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const initial = { upvotes, viewer_upvoted };
  const current = vote && (busy || (vote.from.upvotes === upvotes && vote.from.viewer_upvoted === viewer_upvoted))
    ? vote.to : initial;

  async function toggle() {
    const enabled = !current.viewer_upvoted;
    setBusy(true);
    setError("");
    setVote({ from: initial, to: { upvotes: current.upvotes + (enabled ? 1 : -1), viewer_upvoted: enabled } });

    try {
      const response = await fetch(`/board/api/posts/${id}/react/`, { method: enabled ? "POST" : "DELETE" });
      const data = await response.json();
      if (!response.ok) {
        setVote(vote);
        setError(data.error?.message ?? "Couldn’t update your vote. Try again.");
        return;
      }
      setVote({ from: initial, to: { upvotes: data.upvotes, viewer_upvoted: data.viewer_upvoted } });
    } catch {
      setVote(vote);
      setError("Couldn’t update your vote. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" className="button outline" disabled={busy} onClick={toggle}
      aria-pressed={current.viewer_upvoted}>
      Upvote{current.upvotes > 0 && ` · ${current.upvotes}`}
    </button>
    {error && <p className="notice form-errors board-form-message basis-full" role="alert">{error}</p>}
  </>;
}

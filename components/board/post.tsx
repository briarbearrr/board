"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { Avatar } from "@/components/avatar";
import { boardDisplayName, boardDisplayNameParts, postLink, reportReasons } from "@/lib/board/input";
import { boardQuotedExcerpt, boardReplyExcerpt } from "@/lib/board/markdown";
import { profilePath } from "@/lib/handles";
import type { Post } from "@/lib/board/server";
import { BoardForm } from "./form";
import { BoardMarkedText, BoardMarkdown } from "./markdown";
import { BoardTime } from "./time";
import { BoardVote, BoardVoteCount } from "./vote";

const reasons = Object.entries(reportReasons).map(([value, label]) => ({ value, label }));

export function postAuthorName(post: Post) {
  return post.author ? boardDisplayName(post.author.display_name) : post.author_id ? "SimLLM member" : "Former member";
}

export function PostCard({ post, threadId, userId, moderator, compactQuote, mentionHandles, onReply }: {
  post: Post;
  threadId: string;
  userId?: string;
  moderator: boolean;
  compactQuote?: "parent" | "sibling";
  mentionHandles: ReadonlyMap<string, string>;
  onReply?: (post: Post) => void;
}) {
  const [saved, setSaved] = useState<{ original: Post; post: Post }>();
  const [panel, setPanel] = useState<"report" | "more" | "edit">();
  const id = useId();
  const current = saved && saved.original.edited_at === post.edited_at
    && saved.original.is_hidden === post.is_hidden && !post.deleted_at && post.body !== null ? saved.post : post;
  const own = Boolean(userId && userId === post.author_id);
  const visible = !post.is_hidden && !post.deleted_at;
  const author = postAuthorName(post);
  const { name, role } = boardDisplayNameParts(author);
  const endpoint = `posts/${post.id}`;
  if (post.deleted_at && !moderator) {
    return <article className="board-post board-post-deleted board-post-meta" id={`post-${post.id}`} aria-label="Deleted post">
      <div className="board-deleted-row">
        <span>[deleted]</span>
        <Link aria-label="Permalink to deleted post" href={postLink(threadId, post.id)}><BoardTime value={post.created_at} /></Link>
      </div>
    </article>;
  }

  const canReport = visible && Boolean(userId) && !own;
  const excerpt = !compactQuote && post.reply_to_excerpt ? boardReplyExcerpt(post.reply_to_excerpt) : "";
  const { name: parentName, role: parentRole } = boardDisplayNameParts(post.reply_to_display_name || "post");
  const content = <>
    <header className="board-post-header">
      <Avatar src={post.author?.avatar_url} name={author} size={36} />
      <div>
        <div className="board-post-byline">
          {post.author ? <Link className="text-link" href={profilePath(post.author.handle)}>{name || author}</Link> : <strong>{name || author}</strong>}
          {name && role && <><span aria-hidden="true">&nbsp;· </span>{role}</>}
        </div>
        <div className="board-meta board-post-meta">
          <span>
            <Link aria-label={`Permalink to post by ${author}`} href={postLink(threadId, post.id)}><BoardTime value={post.created_at} /></Link>
            {current.edited_at && <> · <BoardTime value={current.edited_at} edited /></>}
          </span>
          {post.is_first && <span className="badge board-original">Original post</span>}
        </div>
      </div>
    </header>
    {post.reply_to_removed && <p className="board-post-meta">In reply to a removed post</p>}
    {post.reply_to && <div className="board-post-meta board-parent">
      <p>In reply to <Link dir="auto"
        href={compactQuote === "parent" ? `#post-${post.reply_to}` : postLink(threadId, post.reply_to)}>{parentName}</Link>
        {parentRole && <> · {parentRole}</>}
        {compactQuote && <span aria-hidden="true"> ↑</span>}
      </p>
      {excerpt && <blockquote className="board-parent-quote" dir="auto"><BoardMarkedText value={boardQuotedExcerpt(excerpt)} /></blockquote>}
    </div>}
    {post.is_hidden && !post.deleted_at && <p className="notice">{moderator ? "Hidden post · moderator view" : "This post is hidden."}
      {post.hidden_reason && <> {post.hidden_reason}</>}
    </p>}
    {current.body !== null && <BoardMarkdown body={current.body} mentionHandles={mentionHandles} />}

    {current.flagged_at && (moderator ? <div className="board-post-actions">
      <span className="badge board-language-flag">Flagged: language</span>
      <BoardForm endpoint="mod/approve-post" extra={{ target: post.id }} button="Approve" successMessage="Post approved." />
      <BoardForm endpoint="mod/remove-post" extra={{ target: post.id }} button="Remove" successMessage="Post removed."
        confirmMessage="Remove this post from the board?" />
    </div> : own && <p className="board-post-meta board-post-flag-note">Flagged for moderator review</p>)}
    <div className="board-post-actions board-post-controls">
      {visible && (userId && !own ? <BoardVote id={post.id} upvotes={post.upvotes} viewer_upvoted={post.viewer_upvoted} /> :
        <BoardVoteCount upvotes={post.upvotes} />)}
      {visible && onReply && <button type="button" className="button outline" onClick={() => onReply(current)}>Reply</button>}
      {canReport && <button type="button" className="button board-secondary-action" aria-expanded={panel === "report"}
        aria-controls={`${id}-report`} onClick={() => setPanel(panel === "report" ? undefined : "report")}>Report</button>}
      {own && current.body !== null && !post.deleted_at && <button type="button" className="button board-secondary-action"
        aria-expanded={panel === "more" || panel === "edit"} aria-controls={`${id}-more`}
        onClick={() => setPanel(panel === "more" || panel === "edit" ? undefined : "more")}>More</button>}
    </div>
    <div className="board-action-form" id={`${id}-report`} hidden={panel !== "report"}>
      {canReport && panel === "report" && <BoardForm endpoint={`${endpoint}/report`} button="Submit report" successMessage="Reported — a moderator will review it." refresh={false} reset fields={[
        { name: "reason", label: "Reason", options: reasons }, { name: "details" },
      ]} />}
    </div>
    <div id={`${id}-more`} hidden={panel !== "more" && panel !== "edit"}>
      {own && !post.deleted_at && current.body !== null && <>
        {panel === "more" && <div className="board-more-actions">
          <button type="button" className="button outline" onClick={() => setPanel("edit")}>Edit post</button>
          {!moderator && <BoardForm endpoint={endpoint} method="DELETE" button="Delete post" successMessage="Post deleted." confirmMessage="Delete this post?" />}
        </div>}
        {panel === "edit" && <div className="board-action-form">
          <BoardForm endpoint={endpoint} method="PATCH" button="Save post" successMessage="Post updated."
            fields={[{ name: "body", initial: current.body }]}
            onSaved={(data) => {
              setSaved({ original: post, post: data as Post });
              setPanel(undefined);
            }} />
          <button type="button" className="button outline" onClick={() => setPanel("more")}>Close editor</button>
        </div>}
      </>}
    </div>
    {moderator && <details className="board-disclosure">
      <summary>Moderate post</summary>
      <div className="board-post-actions">
        <BoardForm endpoint={post.is_hidden ? "mod/unhide-post" : "mod/hide-post"} extra={{ target: post.id }}
          button={post.is_hidden ? "Unhide post" : "Hide post"} successMessage={post.is_hidden ? "Post unhidden." : "Post hidden."} />
        {!post.deleted_at && <BoardForm endpoint="mod/delete-post" extra={{ target: post.id }}
          button="Delete post" successMessage="Post deleted." confirmMessage="Delete this post?" />}
      </div>
    </details>}
  </>;
  return <article className={post.deleted_at ? "board-post board-post-deleted" : "board-post"}
    id={`post-${post.id}`} aria-label={post.deleted_at ? "Deleted post" : `Post by ${author}`}>
    {post.deleted_at ? <details className="board-disclosure board-deleted-details">
      <summary className="board-post-meta">[deleted] · <BoardTime value={post.created_at} /></summary>
      {content}
    </details> : content}
  </article>;
}

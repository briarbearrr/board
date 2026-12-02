"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { postLink, stripBidiControls } from "@/lib/board/input";
import type { Post } from "@/lib/board/server";
import { BoardForm } from "./form";
import { PostCard, postAuthorName } from "./post";

export function ThreadPosts({ posts, authors, siteId, threadId, userId, moderator, canReply, replyCount, earlierPage, initialParent, latestPostId, navigationMeta, pagination, titleEditor, children }: {
  posts: Post[];
  authors: Pick<NonNullable<Post["author"]>, "handle" | "display_name">[];
  threadId: string;
  siteId: string;
  userId?: string;
  moderator: boolean;
  canReply: boolean;
  replyCount: number;
  earlierPage: boolean;
  initialParent?: Post;
  latestPostId: string | null;
  navigationMeta: ReactNode;
  pagination: ReactNode;
  titleEditor?: ReactNode;
  children: ReactNode;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const navigation = useRef<HTMLDivElement>(null);
  const replyForm = useRef<HTMLElement>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [parent, setParent] = useState(initialParent);
  const [added, setAdded] = useState<Post[]>([]);
  const visiblePosts = [...posts, ...added.filter((post) => !posts.some(({ id }) => id === post.id))];

  const handles = new Map<string, string>();
  const names = new Map<string, string | null>();
  for (const author of [...authors, ...added.flatMap(({ author }) => author ? [author] : [])]) {
    handles.set(author.handle.toLowerCase(), author.handle);
    const firstName = author.display_name.trim().split(/\s+/u, 1)[0].normalize("NFC").toLowerCase();
    const existing = names.get(firstName);
    names.set(firstName, existing === undefined || existing === author.handle ? author.handle : null);
  }
  for (const [name, handle] of names) {
    if (handle && !handles.has(name)) handles.set(name, handle);
  }

  const showHeaderReply = canReply && replyCount > 0;
  const latest = earlierPage ? latestPostId : null;
  const hasNavigationActions = showHeaderReply || latest || titleEditor;

  useLayoutEffect(() => {
    const bar = navigation.current;
    const discussion = bar?.closest<HTMLElement>(".board-discussion");
    if (!bar || !discussion) return;
    const measure = () => {
      const height = getComputedStyle(bar).position === "sticky" ? bar.getBoundingClientRect().height : 0;
      discussion.style.setProperty("--board-sticky-height", `${height}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    // The router can scroll before the bar is measured, and query-only links
    // do not trigger a fragment scroll. Align once the destination has rendered.
    const scrollToPost = () => {
      const { hash, search } = window.location;
      const reference = hash ? /^#post-([a-f0-9-]+)$/i.exec(hash)?.[1] : new URLSearchParams(search).get("post");
      if (!reference) return;
      const id = `post-${reference.toLowerCase()}`;
      const targets = discussion.querySelectorAll<HTMLElement>(".board-post-list > .board-post");
      const matches = Array.from(targets).filter((post) =>
        post.id === id || (reference.length === 8 && post.id.startsWith(id)));
      if (matches.length === 1) matches[0].scrollIntoView({ block: "start", behavior: "instant" });
    };
    const frame = requestAnimationFrame(scrollToPost);
    window.addEventListener("hashchange", scrollToPost);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", scrollToPost);
    };
  }, [searchParams, visiblePosts.length]);

  useEffect(() => {
    if (initialParent) replyForm.current?.scrollIntoView();
  }, [initialParent]);

  function selectParent(post?: Post) {
    setParent(post);
    replyForm.current?.querySelector("textarea")?.focus({ preventScroll: true });
    replyForm.current?.scrollIntoView();
  }

  function showReply(response: unknown) {
    const post = response as Post;
    const body = post.body === null ? null : stripBidiControls(post.body);
    if (!earlierPage) setAdded((previous) => [...previous, { ...post, body }]);
    setParent(undefined);
    router.push(postLink(threadId, post.id));
  }

  return <>
    {/* Bound the sticky navigation to the posts so it clears the pager and composer. */}
    <div>
      <div className="board-thread-navigation" ref={navigation} hidden={!navigationMeta && !hasNavigationActions}>
        {hasNavigationActions ? <nav className="board-thread-links" aria-label="Thread navigation">
          {navigationMeta && <div className="board-thread-navigation-meta">{navigationMeta}</div>}
          {showHeaderReply && <a className="button primary" href="#reply" onClick={(event) => {
            event.preventDefault();
            selectParent();
          }}>Reply</a>}
          {latest && <Link className="button outline" href={postLink(threadId, latest)}>Jump to latest</Link>}
          {titleEditor && <button type="button" className="button board-edit-title" aria-expanded={editingTitle} aria-controls="board-title-editor"
            onClick={() => setEditingTitle(!editingTitle)}>Edit title</button>}
        </nav> : navigationMeta}
      </div>
      {titleEditor && <div id="board-title-editor" className="board-title-actions" hidden={!editingTitle}>
        {editingTitle && titleEditor}
      </div>}
      <section className="board-post-list" aria-label="Thread posts">
        {!visiblePosts.length && <p className="notice">No posts on this page.</p>}
        {visiblePosts.map((post, index) => {
          const previous = visiblePosts[index - 1];
          const compactQuote = post.reply_to && previous && (!previous.deleted_at || moderator)
            ? previous.reply_to === post.reply_to ? "sibling"
              : previous.id === post.reply_to && !previous.is_hidden && !previous.deleted_at ? "parent" : undefined
            : undefined;
          return <PostCard key={post.id} post={post} threadId={threadId} userId={userId}
            compactQuote={compactQuote} mentionHandles={handles}
            moderator={moderator} onReply={canReply ? selectParent : undefined} />;
        })}
      </section>
    </div>
    {pagination}
    {canReply ? <section ref={replyForm} className="account-card board-reply" id="reply" aria-labelledby="reply-heading">
      <h2 id="reply-heading">Write a reply</h2>
      {earlierPage && <p className="board-post-meta">Your reply will appear on the latest page. You’ll jump there after posting.</p>}
      {parent && <div className="notice board-reply-target">
        <span>Replying to <Link className="text-link" href={postLink(threadId, parent.id)}>{postAuthorName(parent)}</Link></span>
        <button type="button" className="button outline" aria-label="Cancel reply to post" onClick={() => selectParent()}>×</button>
      </div>}
      <BoardForm endpoint={`threads/${threadId}/posts`} button="Post reply" primary preview reset bodyLabelledBy="reply-heading"
        draftKey={`board:draft:${siteId}:${userId}:reply:${threadId}`} successMessage="Reply posted." onSaved={showReply}
        fields={[{ name: "body", placeholder: "Add to the discussion. Markdown works." }]}
        extra={parent ? { reply_to: parent.id } : undefined} />
    </section> : children}
  </>;
}

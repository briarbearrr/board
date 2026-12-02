import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { BoardForm } from "@/components/board/form";
import { currentSite } from "@/lib/board/context";
import { ThreadStructuredData } from "@/components/board/structured-data";
import { ThreadPosts } from "@/components/board/thread-posts";
import { boardContent, BoardCrumbs, BoardPagination, boardPage, BoardTime, ThreadBadges } from "@/components/board/shared";
import { getAccount } from "@/lib/account";
import { withNext } from "@/lib/auth";
import { boardDisplayName, bugStatusLabels, isUuid, smartQuotes } from "@/lib/board/input";
import { readBoard, type ThreadPage as BoardThreadPage } from "@/lib/board/server";
import { boardReplyExcerpt } from "@/lib/board/markdown";
import { pageMetadata } from "@/lib/site";
import { getRole } from "@/lib/roles";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ threadId: string }>;
  searchParams: Promise<{ page?: string | string[]; post?: string | string[]; reply?: string }>;
};

function postReference(post: string | string[] | undefined) {
  return Array.isArray(post) ? "" : post ?? null;
}

const threadData = cache((id: string, page: number, focus: string | null) => {
  if (!isUuid(id)) notFound();
  return boardContent(readBoard<BoardThreadPage>("board_thread_page", { target: id, page, post_ref: focus }));
});

export async function generateMetadata({ params }: Props) {
  const { threadId } = await params;
  const { thread, posts } = await threadData(threadId, 1, null);
  const title = smartQuotes(thread.title);
  const original = posts.find((post) => post.is_first);
  const excerpt = original && !original.is_hidden && !original.deleted_at && original.body
    ? boardReplyExcerpt(original.body) : "";
  return pageMetadata(`${title} · Board`, excerpt || title, `/t/${thread.id}/`, Boolean(thread.is_hidden || thread.deleted_at || original?.is_hidden));
}

export default async function ThreadPage({ params, searchParams }: Props) {
  const [{ threadId }, query] = await Promise.all([params, searchParams]);
  const [result, account, role, site] = await Promise.all([
    threadData(threadId, boardPage(query.page), postReference(query.post)), getAccount(), getRole(), currentSite(),
  ]);
  const { thread, posts } = result;
  const otherPages = await Promise.all(
    Array.from({ length: result.total_pages }, (_, index) => index + 1)
      .filter((page) => page !== result.page)
      .map((page) => threadData(threadId, page, null)),
  );
  const authors = new Map<string, { handle: string; display_name: string }>();
  for (const post of [...posts, ...otherPages.flatMap((page) => page.posts)]) {
    if (post.author && (!post.is_hidden && !post.deleted_at || role)) {
      const { handle, display_name } = post.author;
      authors.set(handle, { handle, display_name });
    }
  }
  const opener = result.page > 1
    ? otherPages[0]?.posts.find((post) => post.is_first && !post.is_hidden && !post.deleted_at)
    : undefined;
  const path = `/t/${thread.id}/`;
  const canReply = Boolean(account?.profile.role && (role || (!thread.is_locked && !thread.category_locked)));
  const reply = typeof query.reply === "string" ? query.reply.toLowerCase() : "";
  const findParent = (candidates: typeof posts) => candidates.find((post) =>
    reply === post.id && !post.is_hidden && !post.deleted_at);
  const parent = canReply && isUuid(reply)
    ? findParent(posts) ?? findParent((await threadData(threadId, 1, reply)).posts)
    : undefined;
  const pagePath = result.page > 1 ? `${path}?page=${result.page}` : path;
  const modActions = [
    thread.is_locked ? ["unlock", "Unlock thread", "Thread unlocked."] : ["lock", "Lock thread", "Thread locked."],
    thread.is_pinned ? ["unpin", "Unpin thread", "Thread unpinned."] : ["pin", "Pin thread", "Thread pinned."],
    thread.is_hidden ? ["unhide-thread", "Unhide thread", "Thread unhidden."] : ["hide-thread", "Hide thread", "Thread hidden."],
  ];

  return <div className="board-discussion board-thread-page">
    <ThreadStructuredData site={site} thread={thread}
      opener={(result.page === 1 ? result : otherPages[0])?.posts.find(post => post.is_first)} posts={posts} />
    <BoardCrumbs items={[{ href: `/${thread.category}/`, name: thread.category_name }]} />
    <header className="page-intro board-thread-intro">
      <div className="board-meta"><ThreadBadges thread={thread} /></div>
      <h1 dir="auto">{smartQuotes(thread.title)}</h1>
      {opener && <p className="board-opener board-post-meta">
        <Link className="text-link" href={`${path}#post-${opener.id}`}>
          Started by {opener.author ? boardDisplayName(opener.author.display_name) : opener.author_id ? "Board member" : "Former member"}
        </Link>
        {opener.body && <span className="board-opener-excerpt" dir="auto">{boardReplyExcerpt(opener.body)}</span>}
      </p>}
      {role && <details className="board-disclosure">
        <summary>Moderate thread</summary>
        <div className="board-post-actions">
          {modActions.map(([action, label, message]) => <BoardForm key={action} endpoint={`mod/${action}`} extra={{ target: thread.id }} button={label} successMessage={message} />)}
        </div>
        {thread.category === "bugs" && <div className="board-action-form">
          <BoardForm endpoint="mod/set-status" extra={{ target: thread.id }} button="Save status" successMessage="Bug status updated."
            fields={[{ name: "status", label: "Bug status", initial: thread.bug_status ?? "open",
              options: Object.entries(bugStatusLabels).map(([value, label]) => ({ value, label })) }]} />
        </div>}
      </details>}
    </header>

    <ThreadPosts key={JSON.stringify([thread.id, result.page, query.post, query.reply, account?.user.id])}
      posts={posts} authors={[...authors.values()]} threadId={thread.id} userId={account?.profile.role ? account.user.id : undefined} moderator={Boolean(role)} canReply={canReply} replyCount={thread.reply_count} earlierPage={result.has_more}
      titleEditor={account?.user.id === thread.author_id && !thread.deleted_at
        ? <BoardForm endpoint={`threads/${thread.id}`} method="PATCH" button="Save title" successMessage="Thread title updated." fields={[{ name: "title", initial: thread.title }]} />
        : undefined}
      initialParent={parent} latestPostId={result.latest_post_id}
      navigationMeta={<span className="board-post-meta">
        {thread.reply_count} {thread.reply_count === 1 ? "reply" : "replies"}
        {result.total_pages > 1 && <> · Page {result.page} of {result.total_pages}</>}
        {thread.edited_at && <> · Title edited <BoardTime value={thread.edited_at} /></>}
      </span>}
      pagination={<BoardPagination path={path} result={result} />}>
      {!canReply && (thread.is_locked || thread.category_locked ? <p className="notice board-reply">This discussion is locked.</p> :
        <p className="notice board-reply"><Link className="text-link" href={withNext(account ? "/join/" : "/login/", pagePath)}>{account ? "Join the board" : "Sign in"}</Link> to reply or upvote.</p>)}
    </ThreadPosts>
  </div>;
}

import { Fragment } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { withNext } from "@/lib/auth";
import { boardDisplayNameParts, bugStatusLabels, parsePage, smartQuotes } from "@/lib/board/input";
import { profilePath } from "@/lib/handles";
import { BoardError, type BoardPage, type Category, type Thread } from "@/lib/board/server";
import { BoardTime } from "./time";

export { BoardTime } from "./time";
export { BoardCrumbs } from "./crumbs";
export { postLink } from "@/lib/board/input";

export function boardPage(value?: string | string[]) {
  const page = Array.isArray(value) ? null : parsePage(value);
  if (!page) notFound();
  return page;
}

export async function boardContent<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof BoardError && [403, 404].includes(error.status)) notFound();
    throw error;
  }
}

export function BoardPagination({ path, result, search }: { path: string; result: BoardPage & { total_pages?: number }; search?: string }) {
  if (result.page === 1 && !result.has_more) return null;
  const pageHref = (page: number) => `${path}?${new URLSearchParams({ page: String(page), ...(search ? { q: search } : {}) })}`;
  const lastLink = Math.min(result.total_pages ?? 0, 10000);
  const firstNumber = lastLink <= 5 ? 1 : Math.max(1, result.page - 1);
  const lastNumber = lastLink <= 5 ? lastLink : Math.min(lastLink, result.page + 1);
  const nearby = Array.from({ length: lastNumber - firstNumber + 1 }, (_, index) => firstNumber + index);
  const numbers = lastLink > 5 ? Array.from(new Set([1, ...nearby, lastLink])) : nearby;
  return <nav className="board-pagination" aria-label="Pagination">
    <span className="board-page-label">Page {result.page}{result.total_pages !== undefined && <> of {result.total_pages}</>}</span>
    {result.page > 1 && <Link className="button outline" href={pageHref(result.page - 1)}>Previous</Link>}
    {numbers.map((number, index) => <Fragment key={number}>
      {index > 0 && number - numbers[index - 1] > 1 && <span aria-hidden="true">…</span>}
      {number === result.page
        ? <span className="button outline" aria-current="page" aria-label={`Page ${number}`}>{number}</span>
        : <Link className="button outline" aria-label={`Page ${number}`} href={pageHref(number)}>{number}</Link>}
    </Fragment>)}
    {result.has_more && result.page < 10000 && <Link className="button outline" href={pageHref(result.page + 1)}>Next</Link>}
  </nav>;
}

export function ThreadBadges({ thread, showCategory }: { thread: Thread; showCategory?: boolean }) {
  return <>
    {thread.category === "bugs" && thread.bug_status && thread.bug_status !== "open" && <span className="badge">{showCategory && "Bug: "}{bugStatusLabels[thread.bug_status]}</span>}
    {thread.is_pinned && <span className="badge">Pinned</span>}
    {(thread.is_locked || thread.category_locked) && <span className="badge">Locked</span>}
    {thread.is_hidden && <span className="badge">Hidden</span>}
    {thread.deleted_at && <span className="badge">Deleted</span>}
  </>;
}

export function CategoryCards({ categories }: { categories: Category[] }) {
  return <ul className="board-category-list">
    {categories.map(({ id, slug, name, description, thread_count, is_locked, is_pinned }) => <li key={id}>
      <Link className="board-category" href={`/${slug}/`}>
        <h3>{name}</h3>
        <p>{description}</p>
        <div className="board-category-meta board-post-meta">{thread_count} {thread_count === 1 ? "thread" : "threads"}
          {is_pinned && <span className="badge">Pinned</span>}
          {is_locked && <span className="badge">Locked</span>}
        </div>
      </Link>
    </li>)}
  </ul>;
}

function threadTitle(title: string, matches: RegExp | undefined) {
  const display = smartQuotes(title);
  if (!matches) return display;

  const parts = [];
  let offset = 0;
  // Match the source title and use the same offsets in the smart-quoted display.
  for (const match of title.matchAll(matches)) {
    const start = match.index;
    const end = start + match[0].length;
    parts.push(display.slice(offset, start), <mark key={start}>{display.slice(start, end)}</mark>);
    offset = end;
  }
  return [...parts, display.slice(offset)];
}

export function ThreadList({ threads, search = "", showCategory, heading: Heading = "h2" }: { threads: Thread[]; search?: string; showCategory?: boolean; heading?: "h2" | "h3" }) {
  if (!threads.length) return <p className="notice">No threads on this page.</p>;
  const terms = Array.from(search).length >= 2 ? search.split(/\s+/u).filter(Boolean).slice(0, 5) : [];
  const escapedTerms = terms.sort((a, b) => b.length - a.length)
    .map((term) => term.replace(/[.*+?$^{}()|[\]\\]/gu, "\\$&"));
  const matches = escapedTerms.length ? new RegExp(escapedTerms.join("|"), "giu") : undefined;
  return <ul className="board-thread-list">
    {threads.map((thread) => {
      const { name, role } = boardDisplayNameParts(thread.author?.display_name ?? "");
      const replies = `${thread.reply_count} ${thread.reply_count === 1 ? "reply" : "replies"}`;
      return <li key={thread.id} className="board-thread-row board-list-row">
        <Heading dir="auto"><Link href={`/t/${thread.id}/`}>{threadTitle(thread.title, matches)}</Link></Heading>
        <div className="board-meta board-post-meta board-list-metadata">
          <div className="board-meta board-list-details">
            <span className="board-list-segments">
              {showCategory && <span className="board-meta-item board-list-category"><Link className="text-link" href={`/${thread.category}/`}>{thread.category_name}</Link></span>}
              <span className="board-list-author">
                <span className="board-list-author-text">
                  <span className="board-meta-item">by {thread.author
                    ? <Link className="text-link" href={profilePath(thread.author.handle)}>{name || thread.author.display_name}</Link>
                    : thread.author_id ? "Board member" : "Former member"}</span>
                  {name && role && <span className="board-meta-item"><span className="board-list-author-dot">{"\u00a0·\u00a0"}</span>{role}</span>}
                </span>
              </span>
              <span className="board-meta-item board-list-stat">
                <span>Last activity </span><span className="board-list-activity-count"><BoardTime value={thread.last_post_at} />
                  <span className="board-list-mobile-replies"> · {replies}</span>
                </span>
              </span>
            </span>
            <ThreadBadges thread={thread} showCategory={showCategory} />
          </div>
          <span className="board-list-replies" data-empty={thread.reply_count === 0}>
            {replies}
          </span>
        </div>
      </li>;
    })}
  </ul>;
}

export function NewThreadLink({ category, signedIn }: { category?: string; signedIn: boolean }) {
  const path = category ? `/new/?category=${encodeURIComponent(category)}` : "/new/";
  return <Link href={signedIn ? path : withNext("/login/", path)} className="button primary">New thread</Link>;
}

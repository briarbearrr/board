import { cache } from "react";
import { notFound } from "next/navigation";
import Link from "next/link";
import { boardContent, BoardCrumbs, BoardPagination, CategoryCards, NewThreadLink, ThreadList as ThreadRows } from "@/components/board/shared";
import { PageIntro } from "@/components/shared";
import { pageMetadata } from "@/lib/site";
import { readBoard, readPublicBoard, type Category, type ThreadList } from "@/lib/board/server";
import { BUG_REPORT_GUIDANCE } from "@/lib/board/bug-report";
import { currentSite } from "@/lib/board/context";
import { BoardForm } from "./form";
import { CategoryStructuredData } from "./structured-data";
import { BoardSearchForm } from "./search";


type ListProps = { page: number; signedIn?: boolean; moderator?: boolean };

const categoryGuidance = new Map([
  ["bugs", BUG_REPORT_GUIDANCE],
  ["llms", "Model choice, versions, settings and cost. Survey design and stats go in Methods."],
  ["methods", "Prompts, sampling, evaluation and statistics. Model comparisons go in LLMs & models."],
  ["simulations", "Share a run: setup, results and what surprised you. Link the simulation if it's public."],
]);

function readList<T>(signedIn: boolean, name: string, args = {}) {
  return signedIn ? readBoard<T>(name, args) : readPublicBoard<T>(name, args);
}

const threadListData = cache(async (category: string | null, page: number, signedIn: boolean, search = ""): Promise<ThreadList> => {
  const result = await boardContent(readList<ThreadList>(signedIn, "board_threads_list", {
    category_slug: category,
    page,
    ...(search ? { query: search } : {}),
  }));
  return result.page > result.total_pages ? threadListData(category, result.total_pages, signedIn, search) : result;
});

function BoardSearch({ path, placeholder, search, result, boardWide = false }: {
  path: string; placeholder?: string; search: string; result: ThreadList; boardWide?: boolean;
}) {
  const count = result.total_threads ?? (!result.has_more && result.page === 1 ? result.threads.length : undefined);
  return <>
    <BoardSearchForm path={path} placeholder={placeholder} search={search} boardWide={boardWide} />
    {search && <p className="board-post-meta board-search-feedback">
      {result.threads.length
        ? count === undefined ? <>Matches for ‘{search}’, newest activity first.</> : <>{count} {count === 1 ? "thread matches" : "threads match"} ‘{search}’, newest activity first.</>
        : <>No threads match ‘{search}’.</>}
      {" "}<Link className="text-link" href={path}>Show all threads</Link>
    </p>}
  </>;
}

function ThreadListMeta({ result, search }: { result: ThreadList; search: string }) {
  const { page, total_pages } = result;
  const paginated = total_pages > 1;
  if (search && !paginated) return null;

  return <p className="board-post-meta board-list-meta">
    {paginated && <>Page {page} of {total_pages}</>}
    {paginated && !search && " · "}
    {!search && "Latest activity first."}
  </p>;
}

export async function BoardHome({ page, signedIn = false, moderator = false, search = "" }: ListProps & { search?: string }) {
  const [categories, result, site] = await Promise.all([
    search ? [] : readList<Category[]>(signedIn, "board_categories_list"),
    threadListData(null, page, signedIn, search),
    currentSite(),
  ]);
  return <div className="board-discussion board-home">
    <PageIntro title={site.branding.tagline || `${site.branding.name || site.name} Board`}>{site.branding.description}</PageIntro>
    <div className="board-toolbar actions">
      <NewThreadLink signedIn={signedIn} />
      {moderator && <Link className="text-link" href="/moderation/">Moderation</Link>}
    </div>
    <BoardSearch path="/" search={search} result={result} boardWide />
    {!search && <section className="board-section board-home-categories" aria-labelledby="board-categories">
      <h2 id="board-categories">Categories</h2>
      <CategoryCards categories={categories} />
    </section>}
    <section className="board-section board-home-recent" aria-labelledby="board-recent">
      <h2 id="board-recent">{search ? <>Results for “{search}”</> : "Recent threads"}</h2>
      <ThreadListMeta result={result} search={search} />
      {(!search || result.threads.length > 0) && <ThreadRows threads={result.threads} search={search} showCategory heading="h3" />}
      <BoardPagination path="/" result={result} search={search} />
    </section>
  </div>;
}

export async function categoryMetadata(slug: string, page: number, signedIn: boolean) {
  const { category } = await threadListData(slug, page, signedIn);
  return category ? pageMetadata(`${category.name} · Board`, category.description, `/${category.slug}/`) : {};
}

export async function CategoryPage({ slug, page, signedIn = false, moderator = false, search = "" }: ListProps & { slug: string; search?: string }) {
  const [result, site] = await Promise.all([threadListData(slug, page, signedIn, search), currentSite()]);
  const { category } = result;
  if (!category) notFound();
  const count = result.total_threads;
  const guidance = categoryGuidance.get(slug);

  return <div className="board-discussion board-category-page">
    <CategoryStructuredData site={site} category={category} threads={result.threads} />
    <BoardCrumbs items={[{ href: `/${slug}/`, name: category.name }]} />
    <PageIntro title={category.name}>
      {category.description}
      {!search && count !== undefined && <span className="board-category-count board-post-meta">
        {count} {count === 1 ? "thread" : "threads"}
      </span>}
      {guidance && <span className="board-category-guidance">{guidance}</span>}
    </PageIntro>
    {category.is_locked && <p className="notice">This category is locked.</p>}
    {(!category.is_locked || moderator) && <div className="board-toolbar actions">
      <NewThreadLink category={slug} signedIn={signedIn} />
      {moderator && <Link className="text-link" href="/moderation/">Moderation</Link>}
    </div>}
    {moderator && <details className="board-disclosure">
      <summary>Moderate category</summary>
      <div className="board-post-actions">
        <BoardForm endpoint={`mod/${category.is_locked ? "unlock" : "lock"}-category`} extra={{ target: category.id }}
          button={category.is_locked ? "Unlock category" : "Lock category"} successMessage="Category updated." />
        <BoardForm endpoint={`mod/${category.is_pinned ? "unpin" : "pin"}-category`} extra={{ target: category.id }}
          button={category.is_pinned ? "Unpin category" : "Pin category"} successMessage="Category updated." />
      </div>
    </details>}
    <BoardSearch path={`/${slug}/`} placeholder="Search this category" search={search} result={result} />
    {search && <h2 id="board-recent" className="board-results-heading">Results for “{search}”</h2>}
    <ThreadListMeta result={result} search={search} />
    {(!search || result.threads.length > 0) && <ThreadRows threads={result.threads} search={search} heading={search ? "h3" : "h2"} />}
    <BoardPagination path={`/${slug}/`} result={result} search={search} />
  </div>;
}

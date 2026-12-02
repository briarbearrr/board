import Link from "next/link";
import { PageIntro } from "@/components/shared";
import { readPublicBoard, type Category } from "@/lib/board/server";
import { BOARD_ENABLED } from "@/lib/site";
import { BoardCrumbs, CategoryCards } from "./shared";
import { MissingCategoryPath } from "./missing-category-path";
import { BoardSearchForm } from "./search";

const description = "This Board page could not be found.";
const threadDescription = "This thread doesn’t exist or was removed.";

export const boardNotFoundMetadata = {
  title: "Board page not found · Board",
  description,
  openGraph: { description },
  robots: { index: false },
};

export const threadNotFoundMetadata = {
  title: "Thread not found · Board",
  description: threadDescription,
  robots: { index: false },
};

export const profileNotFoundMetadata = {
  title: "Profile not found · Board",
  description: "This profile doesn't exist or isn't public.",
  robots: { index: false },
};

export async function BoardNotFound({ thread = false, profile = false, category }: { thread?: boolean; profile?: boolean; category?: string }) {
  const title = profile ? "Profile not found" : thread ? "Thread not found" : "Board page not found";
  const categories = BOARD_ENABLED
    ? await readPublicBoard<Category[]>("board_categories_list").catch(() => null)
    : null;
  return <div className="board-discussion" data-not-found>
    <BoardCrumbs current={title} />
    <PageIntro title={title}>
      {profile ? profileNotFoundMetadata.description : thread ? threadDescription : <>We couldn’t find this Board page{category ? <> <code>/board/{category}/</code></> : <MissingCategoryPath />}.</>}
    </PageIntro>
    <Link className="button primary" href="/board/">Back to Board</Link>
    <BoardSearchForm boardWide />
    {!!categories?.length && <section className="board-section" aria-labelledby="board-404-categories">
      <h2 id="board-404-categories">Browse categories</h2>
      <CategoryCards categories={categories} />
    </section>}
  </div>;
}

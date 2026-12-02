import { NewThreadForm } from "@/components/board/new-thread-form";
import { BoardCrumbs } from "@/components/board/crumbs";
import { requireAccount } from "@/lib/account";
import { readBoard, type Category } from "@/lib/board/server";
import { currentSite } from "@/lib/board/context";
import { getRole } from "@/lib/roles";

export const metadata = { title: "New thread · Board" };

export default async function NewThread({ searchParams }: { searchParams: Promise<{ category?: string }> }) {
  const { category: selected } = await searchParams;
  const { user } = await requireAccount(typeof selected === "string" ? `/new/?category=${encodeURIComponent(selected)}` : "/new/");
  const [categories, role, site] = await Promise.all([readBoard<Category[]>("board_categories_list"), getRole(), currentSite()]);
  const options = categories.filter((category) => role || !category.is_locked)
    .map(({ slug, name, description }) => ({ value: slug, label: name, description }));
  const initial = options.find(({ value }) => value === selected);
  const crumb = categories.find(({ slug }) => slug === selected);

  return <div className="board-narrow board-new-thread">
    <BoardCrumbs current="New thread" items={crumb ? [{ href: `/${crumb.slug}/`, name: crumb.name }] : []} />
    <NewThreadForm key={`${user.id}:${initial?.value ?? ""}`}
      options={options} initial={initial?.value ?? ""} category={crumb?.slug} siteId={site.id} userId={user.id} />
  </div>;
}

import { NewThreadForm } from "@/components/board/new-thread-form";
import { BoardCrumbs } from "@/components/board/crumbs";
import { requireAccount } from "@/lib/account";
import { readBoard, type Category } from "@/lib/board/server";
import { getRole } from "@/lib/roles";

export const metadata = { title: "New thread · Board" };

export default async function NewThread({ searchParams }: { searchParams: Promise<{ category?: string }> }) {
  const { category: selected } = await searchParams;
  const { user } = await requireAccount(typeof selected === "string" ? `/board/new/?category=${encodeURIComponent(selected)}` : "/board/new/");
  const [categories, role] = await Promise.all([readBoard<Category[]>("board_categories_list"), getRole()]);
  const options = categories.filter((category) => role || !category.is_locked)
    .map(({ slug, name, description }) => ({ value: slug, label: name, description }));
  const initial = options.find(({ value }) => value === selected);
  const crumb = categories.find(({ slug }) => slug === selected);

  return <div className="board-narrow board-new-thread">
    <BoardCrumbs current="New thread" items={crumb ? [{ href: `/board/${crumb.slug}/`, name: crumb.name }] : []} />
    <NewThreadForm key={`${user.id}:${initial?.value ?? ""}`}
      options={options} initial={initial?.value ?? ""} category={crumb?.slug} userId={user.id} />
  </div>;
}

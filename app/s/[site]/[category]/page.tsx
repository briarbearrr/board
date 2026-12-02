import { CategoryPage, categoryMetadata } from "@/components/board/lists";
import { boardPage } from "@/components/board/shared";
import { getAccount } from "@/lib/account";
import { getRole } from "@/lib/roles";
import { searchTerm } from "@/lib/board/input";
import type { ListQuery } from "../page";

type Props = { params: Promise<{ category: string }>; searchParams: ListQuery };

export async function generateMetadata({ params }: Props) {
  return categoryMetadata((await params).category, 1, false);
}

export default async function Page({ params, searchParams }: Props) {
  const [{ category }, query, account, role] = await Promise.all([params, searchParams, getAccount(), getRole()]);
  return <CategoryPage slug={category} page={boardPage(query.page)} signedIn={Boolean(account)} moderator={Boolean(role)} search={searchTerm(query.q)} />;
}

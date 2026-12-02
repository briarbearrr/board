import { searchTerm } from "@/lib/board/input";
import { BoardHome } from "@/components/board/lists";
import { boardPage } from "@/components/board/shared";
import { getAccount } from "@/lib/account";
import { getRole } from "@/lib/roles";

export type ListQuery = Promise<{ page?: string | string[]; q?: string | string[] }>;


export default async function Home({ searchParams }: { searchParams: ListQuery }) {
  const [query, account, role] = await Promise.all([searchParams, getAccount(), getRole()]);
  return <BoardHome page={boardPage(query.page)} signedIn={Boolean(account)} moderator={Boolean(role)} search={searchTerm(query.q)} />;
}

export function BoardSearchForm({ path = "/", placeholder = "e.g. model evaluation", search = "", boardWide = false }: {
  path?: string; placeholder?: string; search?: string; boardWide?: boolean;
}) {
  return <form action={`/board${path}`} method="get" className={boardWide ? "board-form board-search board-search-wide" : "board-form board-search"}>
    {boardWide && <label htmlFor="board-wide-query">Search all threads</label>}
    <input id={boardWide ? "board-wide-query" : undefined} name="q" type="search" aria-label="Search"
      placeholder={placeholder} defaultValue={search} />
    <button className="button outline" type="submit">Search</button>
  </form>;
}

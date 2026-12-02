import Link from "next/link";

export function BoardCrumbs({ items = [], current }: { items?: { href: string; name: string }[]; current?: string }) {
  return <nav className="breadcrumbs board-crumbs" aria-label="Breadcrumb">
    <Link href="/board/">Board</Link>
    {items.map(({ href, name }) => <span className="board-crumb" key={href}><span aria-hidden="true">/</span><Link href={href}>{name}</Link></span>)}
    {current && <span className="board-crumb"><span aria-hidden="true">/</span><span aria-current="page">{current}</span></span>}
  </nav>;
}

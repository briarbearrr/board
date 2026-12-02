import { cache } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Avatar } from "@/components/avatar";
import { BoardCrumbs, BoardPagination, BoardTime, boardPage, postLink } from "@/components/board/shared";
import { readPublicBoard, type ProfileActivitySummary } from "@/lib/board/server";
import { profilePath } from "@/lib/handles";
import { pageMetadata } from "@/lib/site";

type Props = { params: Promise<{ handle: string }>; searchParams: Promise<{ page?: string | string[] }> };
type Profile = { id: string; handle: string; display_name: string; avatar_url: string | null; created_at: string };

const profile = cache(async (handle: string) => {
  if (!/^[a-z0-9][a-z0-9_-]{2,29}$/i.test(handle)) notFound();
  const result = await readPublicBoard<Profile | null>("board_profile", { p_handle: handle });
  if (!result) notFound();
  return result;
});

export async function generateMetadata({ params }: Props) {
  const member = await profile((await params).handle);
  return pageMetadata(member.display_name, `Board activity for @${member.handle}`, profilePath(member.handle));
}

export default async function Page({ params, searchParams }: Props) {
  const member = await profile((await params).handle);
  const activity = await readPublicBoard<ProfileActivitySummary>("board_profile_activity", {
    target: member.id, page: boardPage((await searchParams).page),
  });
  return <div className="board-narrow">
    <BoardCrumbs current={member.handle} />
    <header className="page-intro">
      <Avatar name={member.display_name} src={member.avatar_url} size={56} />
      <h1>{member.display_name}</h1>
      <p>@{member.handle} · Joined <BoardTime value={member.created_at} /></p>
    </header>
    <section className="board-section" id="board-activity" aria-labelledby="profile-activity">
      <h2 id="profile-activity">Activity</h2>
      <p>{activity.total_posts} posts in {activity.total_threads} discussions</p>
      {!!activity.recent.length && <ul className="board-thread-list">
        {activity.recent.map(item => <li key={item.post_id} className="board-thread-row">
          <h3><Link href={postLink(item.thread_id, item.post_id)}>{item.title}</Link></h3>
          <p className="board-post-meta">{item.category_name} · <BoardTime value={item.created_at} /> · {item.post_count} {item.post_count === 1 ? "post" : "posts"}</p>
          {item.body_excerpt && <p>{item.body_excerpt}</p>}
        </li>)}
      </ul>}
      <BoardPagination path={profilePath(member.handle)} result={activity} />
    </section>
  </div>;
}

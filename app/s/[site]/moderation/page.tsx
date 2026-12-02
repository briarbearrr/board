import Link from "next/link";
import { notFound } from "next/navigation";
import { BoardForm } from "@/components/board/form";
import { boardContent, BoardCrumbs, BoardPagination, boardPage, BoardTime, postLink } from "@/components/board/shared";
import { PageIntro } from "@/components/shared";
import { reportReasons, smartQuotes } from "@/lib/board/input";
import { readBoard, type ModerationItem, type ModerationQueue } from "@/lib/board/server";
import { getRole } from "@/lib/roles";

export const metadata = { title: "Moderation · Board" };

function ReviewActions({ id, type, title }: { id: string; type: ModerationItem["target_type"]; title: string }) {
  return <>
    <BoardForm button={`Approve ${type}`} buttonLabel={`Approve ${type} in ${title}`}
      successMessage={type === "post" ? "Post approved." : "Thread approved."} endpoint={`mod/approve-${type}`} extra={{ target: id }} />
    <BoardForm button={`Remove ${type}`} buttonLabel={`Remove ${type} in ${title}`}
      successMessage={type === "post" ? "Post removed." : "Thread removed."} endpoint={`mod/remove-${type}`} extra={{ target: id }} confirmMessage={`Remove this ${type} from the board?`} />
  </>;
}

function ReviewSection({ id, heading, items, empty }: {
  id: string; heading: string; items: ModerationItem[]; empty: string;
}) {
  return <section className="board-section" aria-labelledby={id}>
    <h2 id={id}>{heading}</h2>
    {items.length ? <ul className="board-post-list">
      {items.map((item) => <li key={`${item.target_type}-${item.id}`} className="board-post">
        <h3 dir="auto"><Link className="text-link" href={item.target_type === "post" ? postLink(item.thread_id, item.id) : `/board/t/${item.id}/`}>
          {smartQuotes(item.title)}
        </Link></h3>
        <div className="board-meta meta-line"><BoardTime value={item.queued_at} /></div>
        <div className="board-post-actions">
          <ReviewActions id={item.id} type={item.target_type} title={smartQuotes(item.title)} />
        </div>
      </li>)}
    </ul> : <p className="notice">{empty}</p>}
  </section>;
}

export default async function ModerationPage({ searchParams }: { searchParams: Promise<{ page?: string | string[] }> }) {
  if (!await getRole()) notFound();
  const queue = await boardContent(readBoard<ModerationQueue>("board_moderation_queue", { page: boardPage((await searchParams).page) }));
  return <div className="board-discussion">
    <BoardCrumbs />
    <PageIntro title="Moderation">Review open reports, flagged content, and posts hidden by reports.</PageIntro>
    <section className="board-section" aria-labelledby="open-reports">
      <h2 id="open-reports">Open reports</h2>
      {queue.reports.length ? <ul className="board-post-list">
        {queue.reports.map((report) => <li key={report.id} className="board-post">
          <h3 dir="auto"><Link className="text-link" href={postLink(report.thread_id, report.post_id)}>{smartQuotes(report.title)}</Link></h3>
          <div className="board-meta meta-line">
            <strong>{reportReasons[report.reason as keyof typeof reportReasons] ?? report.reason}</strong>
            <BoardTime value={report.created_at} />
          </div>
          {report.details && <p className="board-report-details" dir="auto">{report.details}</p>}
          <div className="board-post-actions">
            <BoardForm button="Resolve report" successMessage="Report resolved." endpoint="mod/resolve-report" extra={{ target: report.id }} />
            <BoardForm button="Dismiss report" successMessage="Report dismissed." endpoint="mod/dismiss-report" extra={{ target: report.id }} />
            <ReviewActions id={report.post_id} type="post" title={smartQuotes(report.title)} />
          </div>
        </li>)}
      </ul> : <p className="notice">No open reports on this page.</p>}
    </section>
    <ReviewSection id="flagged-content" heading="Flagged for language" items={queue.flagged}
      empty="No flagged posts or threads on this page." />
    <ReviewSection id="auto-hidden-posts" heading="Auto-hidden posts" items={queue.auto_hidden}
      empty="No auto-hidden posts on this page." />
    <BoardPagination path="/board/moderation/" result={queue} />
    <section className="board-section" aria-labelledby="recent-actions">
      <h2 id="recent-actions">Recent actions</h2>
      {queue.log.length ? <ul className="board-thread-list">
        {queue.log.map((entry) => <li key={entry.id} className="board-thread-row">
          <div>
            <strong className="board-action-name">{entry.action.replaceAll("-", " ")}</strong>
            <div className="meta-line">{entry.target_type} {entry.target_id}</div>
            <div className="meta-line">{entry.actor_id ? `Moderator ${entry.actor_id}` : "System"}</div>
            {entry.details.reason && <div>{entry.details.reason}</div>}
          </div>
          <div className="meta-line"><BoardTime value={entry.created_at} /></div>
        </li>)}
      </ul> : <p className="notice">No moderation actions yet.</p>}
    </section>
  </div>;
}

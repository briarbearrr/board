"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { PageIntro } from "@/components/shared";
import { BUG_REPORT_GUIDANCE, BUG_REPORT_PLACEHOLDER } from "@/lib/board/bug-report";
import { smartQuotes } from "@/lib/board/input";
import type { Post, Thread } from "@/lib/board/server";
import { BoardForm } from "./form";
import { LazyBoardMarkdown } from "./lazy-markdown";

type CreatedThread = { id: string; thread: Thread; post: Post };

export function NewThreadForm({ options, initial, category, siteId, userId }: {
  options: { value: string; label: string; description: string }[];
  initial: string;
  category?: string;
  userId: string;
  siteId: string;
}) {
  const router = useRouter();
  const [created, setCreated] = useState<CreatedThread>();

  const [selectedCategory, setSelectedCategory] = useState(initial);
  const selectedOption = options.find((option) => option.value === selectedCategory);
  const updateCategory = useCallback((values: Record<string, string>) => {
    setSelectedCategory(values.category);
  }, []);

  function showThread(data: unknown) {
    const result = data as CreatedThread;
    setCreated(result);
    router.push(`/t/${result.id}/`);
  }

  const postedThread = created && <article className="board-post">
    <p role="status">Thread posted.</p>
    <h2 dir="auto"><Link className="text-link" href={`/t/${created.id}/`}>{smartQuotes(created.thread.title)}</Link></h2>
    {created.post.flagged_at && <p className="board-post-meta">Flagged for moderator review</p>}
    {created.post.body !== null && <LazyBoardMarkdown body={created.post.body} />}
  </article>;

  const composer = <BoardForm endpoint="threads" button="Post thread" primary preview successMessage="Thread posted."
    onSaved={showThread} onValuesChange={updateCategory}
    submitHint={"Limits: 5\u00a0posts/min and 3 new threads/10\u00a0min. Posts with links stay visible but are flagged for a moderator check."}
    secondaryAction={(values) => {
      const destination = values.category || category;
      return <Link className="button outline board-cancel" href={destination ? `/${destination}/` : "/"}
        onClick={(event) => {
          if ((values.title?.trim() || values.body?.trim()) && !window.confirm("Leave this page with an unfinished draft?")) {
            event.preventDefault();
          }
        }}>Cancel</Link>;
    }}
    draftKey={`board:draft:${siteId}:${userId}:new:${initial}`} fields={[
      { name: "category", label: "Category", initial, options: options.map((option) => option.value === "bugs"
        ? { ...option, description: [option.description, BUG_REPORT_GUIDANCE].filter(Boolean).join(" ") }
        : option) },
      { name: "title", placeholder: "Give your thread a short, specific title" },
      { name: "body", placeholder: ({ category }) => category === "bugs"
        ? BUG_REPORT_PLACEHOLDER : "Share your results, question, or feedback" },
    ]} />;

  return <>
    <PageIntro title="New thread">
      {selectedOption ? `Start a discussion in ${selectedOption.label}.` : "Choose a category and start a discussion."}
    </PageIntro>
    <div className="account-card">
      {options.length ? (postedThread ?? composer) : <p className="notice">All categories are currently locked.</p>}
    </div>
  </>;
}

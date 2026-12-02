"use client";

import { lazy, Suspense } from "react";

const Markdown = lazy(() => import("./markdown").then(({ BoardMarkdown }) => ({ default: BoardMarkdown })));

export function LazyBoardMarkdown({ body }: { body: string }) {
  return <Suspense fallback={<p role="status">Loading Markdown…</p>}>
    <Markdown body={body} />
  </Suspense>;
}

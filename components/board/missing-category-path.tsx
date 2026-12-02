"use client";

import { usePathname } from "next/navigation";
import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

export function MissingCategoryPath() {
  const pathname = usePathname();
  // The browser path can differ from the server path for rewritten board lists.
  const path = useSyncExternalStore(subscribe, () => pathname, () => null);
  if (!path || !/^\/board\/[a-z0-9-]{1,48}\/$/.test(path) ||
    ["/board/api/", "/board/moderation/", "/board/new/", "/board/t/"].includes(path)) return null;
  return <> <code>{path}</code></>;
}

import type { SupabaseClient } from "@supabase/supabase-js";
import type { bugStatusLabels } from "./input";
import { cookieClient, currentSite } from "./context";
import { anonymousClient } from "./tenant";

export class BoardError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const boardErrors: Record<string, number> = {
  sign_in_required: 401,
  forbidden: 403,
  profile_required: 403,
  handle_taken: 409,
  not_found: 404,
  locked: 409,
  already_reported: 409,
  invalid_reply: 422,
  invalid_input: 422,
  content_blocked: 422,
  invalid_page: 400,
  invalid_action: 400,
  rate_limited: 429,
};

export async function boardRpc<T>(client: SupabaseClient, siteId: string, name: string, args = {}) {
  const { data, error } = await client.rpc(name, { ...args, p_site: siteId });
  if (!error) return data as T;
  if (Object.hasOwn(boardErrors, error.code)) {
    throw new BoardError(boardErrors[error.code], error.code, error.message);
  }
  if (["23502", "23503", "23514", "22021", "22P05"].includes(error.code)) {
    throw new BoardError(422, "invalid_input", "Check the text and length limits and try again.");
  }
  if (error.code === "22P02") throw new BoardError(400, "bad_request", "The request contains an invalid value.");
  if (["PGRST301", "PGRST303"].includes(error.code)) {
    throw new BoardError(401, "sign_in_required", "Your session has expired. Sign in again.");
  }
  if (error.code === "42501") throw new BoardError(403, "forbidden", "You do not have access to this action.");
  if (error.code === "P0002") throw new BoardError(404, "not_found", "Content not found.");
  if (["57014", "55P03", "40P01"].includes(error.code)) {
    throw new BoardError(503, "unavailable", "The board is briefly busy. Try again shortly.");
  }
  throw new Error(`Board RPC ${name} failed (${error.code}).`);
}

export async function readBoard<T>(name: string, args = {}) {
  const [client, site] = await Promise.all([cookieClient(), currentSite()]);
  return boardRpc<T>(client, site.id, name, args);
}

export async function readPublicBoard<T>(name: string, args = {}) {
  return boardRpc<T>(anonymousClient(), (await currentSite()).id, name, args);
}

export type Category = {
  id: string;
  slug: string;
  name: string;
  description: string;
  is_locked: boolean;
  is_pinned: boolean;
  thread_count: number;
};

type Author = { handle: string; display_name: string; avatar_url: string | null };

export type Thread = {
  id: string;
  title: string;
  author_id: string | null;
  author: (Author & { id: string }) | null;
  category: string;
  category_name: string;
  category_locked: boolean;
  created_at: string;
  edited_at: string | null;
  last_post_at: string;
  is_locked: boolean;
  is_pinned: boolean;
  is_hidden: boolean;
  deleted_at: string | null;
  reply_count: number;
  bug_status?: keyof typeof bugStatusLabels;
};

export type Post = {
  id: string;
  thread_id: string;
  author_id: string | null;
  author: Author | null;
  body: string | null;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  is_first: boolean;
  is_hidden: boolean;
  hidden_reason: string | null;
  flagged_at?: string;
  reply_to: string | null;
  reply_to_display_name: string | null;
  reply_to_removed: boolean;
  reply_to_excerpt: string | null;
  upvotes: number;
  viewer_upvoted: boolean;
};

export type BoardPage = { page: number; has_more: boolean };
export type ThreadList = BoardPage & { category: Category | null; threads: Thread[]; total_threads?: number; total_pages: number };
export type ThreadPage = BoardPage & {
  thread: Thread;
  posts: Post[];
  latest_post_id: string | null;
  total_pages: number;
  newer_replies: number;
  participants?: { handle: string; display_name: string }[];
};
export type ProfileActivity = {
  category_name?: string;
  post_count: number;
  reply_count?: number;
  body_excerpt?: string;
  thread_id: string;
  title: string;
  post_id: string;
  is_first: boolean;
  created_at: string;
  last_post_at?: string;
};
export type ProfileActivitySummary = BoardPage & {
  recent: ProfileActivity[];
  total_posts: number;
  total_threads: number;
  total_pages: number;
};
export type ModerationItem = {
  id: string;
  thread_id: string;
  target_type: "post" | "thread";
  title: string;
  queued_at: string;
};

export type ModerationQueue = BoardPage & {
  flagged: ModerationItem[];
  auto_hidden: ModerationItem[];
  reports: {
    id: string;
    post_id: string;
    thread_id: string;
    reporter_id: string | null;
    title: string;
    reason: string;
    details: string | null;
    created_at: string;
  }[];
  log: {
    id: string;
    actor_id: string | null;
    action: string;
    target_type: string;
    target_id: string;
    details: { reason?: string };
    created_at: string;
  }[];
};

import { cookies } from "next/headers";
import { createClient } from "@supabase/supabase-js";
import { getAccount } from "@/lib/account";
import { requestAccountOrigin } from "@/lib/auth-route";
import { BOARD_ENABLED } from "@/lib/site";
import { getServerSupabase } from "@/lib/supabase/server";
import { hasBoardSession, publicBoardCacheControl } from "./cache";
import { bugStatusLabels, isUuid, moderationActions, normalizeTitle, parsePage, reportReasons, stripBidiControls, textError, type TextField } from "./input";
import { hasBoardBodyText } from "./markdown";
import { BoardError, boardRpc } from "./server";

const maxRequestBytes = 64 * 1024;

function badRequest(message: string) {
  return new BoardError(400, "bad_request", message);
}

function missing() {
  return new BoardError(404, "not_found", "Endpoint not found.");
}

function signInRequired() {
  return new BoardError(401, "sign_in_required", "Sign in or provide a valid access token.");
}

function json(data: unknown, status = 200, publicList = false) {
  const headers = new Headers({ "Cache-Control": "private, no-store", Vary: "Authorization" });
  if (publicList) headers.set("Vercel-CDN-Cache-Control", publicBoardCacheControl);
  return Response.json(data, { status, headers });
}

async function requestClient(request: Request, mutating: boolean, signedIn: boolean) {
  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    const token = /^Bearer ([A-Za-z0-9._-]+)$/i.exec(authorization)?.[1];
    if (!token) throw signInRequired();
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) throw new BoardError(503, "unavailable", "The board is temporarily unavailable.");
    const client = createClient(url, key, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data, error } = await client.auth.getClaims(token);
    if (error || data?.claims.role !== "authenticated" || !isUuid(data.claims.sub)) throw signInRequired();
    return { client, userId: data.claims.sub };
  }

  if (!signedIn) return { client: await getServerSupabase(), userId: null };
  const account = await getAccount();
  if (!account) throw signInRequired();
  if (mutating) {
    const site = request.headers.get("sec-fetch-site");
    const origin = requestAccountOrigin(request) ?? new URL(request.url).origin;
    if (request.headers.get("origin") !== origin || (site && site !== "same-origin")) {
      throw new BoardError(403, "origin_mismatch", "Submit this request from the same site.");
    }
  }
  return { client: account.supabase, userId: account.user.id };
}

async function readJson(request: Request, allowed: string[], { allowEmpty = false } = {}) {
  const isJson = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json";
  if (!allowEmpty && !isJson) {
    throw badRequest("Send an application/json object.");
  }
  const tooLarge = () => new BoardError(413, "payload_too_large", "The JSON request must be at most 64 KiB.");
  if (Number(request.headers.get("content-length")) > maxRequestBytes) throw tooLarge();
  if (!request.body) {
    if (allowEmpty) return {};
    throw badRequest("The JSON request body is missing.");
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let raw = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength === 0) continue;
      if (!isJson) {
        void reader.cancel().catch(() => {});
        throw badRequest("Send an application/json object.");
      }
      size += value.byteLength;
      if (size > maxRequestBytes) {
        void reader.cancel().catch(() => {});
        throw tooLarge();
      }
      raw += decoder.decode(value, { stream: true });
    }
    if (allowEmpty && size === 0) return {};
    raw += decoder.decode();
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw badRequest("Send a JSON object.");
    const unexpected = Object.keys(data).filter((key) => !allowed.includes(key));
    if (unexpected.length) {
      const fields = unexpected.map((key) => JSON.stringify(key)).join(", ");
      throw badRequest(`Unexpected ${unexpected.length === 1 ? "field" : "fields"} ${fields}. ${allowed.length ? `Expected: ${allowed.join(", ")}.` : "No fields are allowed."}`);
    }
    return data as Record<string, unknown>;
  } catch (error) {
    if (error instanceof BoardError) throw error;
    throw badRequest("The request body is invalid JSON.");
  } finally {
    reader.releaseLock();
  }
}

function text(field: TextField, value: unknown) {
  const error = textError(field, value);
  if (error) throw new BoardError(422, "invalid_input", error);
  const raw = value as string;
  if (field === "title") return normalizeTitle(raw);
  const clean = (field === "details" ? raw : stripBidiControls(raw)).trim();
  if (field === "body" && !hasBoardBodyText(clean)) {
    throw new BoardError(422, "invalid_input", "Post needs some visible text.");
  }
  return clean;
}

function target(value: unknown) {
  if (!isUuid(value)) throw badRequest("Provide a valid UUID.");
  return value;
}

function slug(value: unknown) {
  if (typeof value !== "string" || !/^[a-z0-9-]{1,48}$/.test(value)) {
    throw badRequest("Provide a category slug.");
  }
  return value;
}

async function dispatch(request: Request, path: string[], allowPublicCache: boolean) {
  if (!BOARD_ENABLED) throw missing();
  const [resource, id, action] = path;
  const method = request.method;
  const query = new URL(request.url).searchParams;
  const page = () => {
    const value = parsePage(query.get("page"));
    if (!value) throw new BoardError(400, "invalid_page", "Page must be an integer from 1 to 10000.");
    return value;
  };
  const get = method === "GET";
  const { client, userId } = await requestClient(request, !get, !get || resource === "me");
  const rpc = (name: string, args = {}) => boardRpc(client, name, args);
  const input = (...fields: string[]) => readJson(request, fields);
  const list = async (data: unknown) => json(data, 200,
    allowPublicCache && !userId && !request.headers.has("authorization") && !hasBoardSession((await cookies()).getAll()));

  if (path.length === 1) {
    if (get && resource === "categories") return list({ categories: await rpc("board_categories_list") });
    if (get && resource === "me") return json({ id: userId, role: await rpc("my_role") });
    if (resource === "threads") {
      if (get) {
        const category = query.get("category");
        return json(await rpc("board_threads_list", { category_slug: category === null ? null : slug(category), page: page() }));
      }
      if (method === "POST") {
        const data = await input("category", "title", "body");
        return json(await rpc("board_create_thread", {
          category_slug: slug(data.category), title: text("title", data.title), body: text("body", data.body),
        }), 201);
      }
    }
  }

  if (path.length === 2) {
    if (resource === "threads") {
      if (get) {
        const focus = query.get("post");
        return json(await rpc("board_thread_read", { target: target(id), page: page(), focus: focus === null ? null : target(focus) }));
      }
      if (method === "PATCH") {
        const data = await input("title");
        return json(await rpc("board_edit_thread", { target: target(id), title: text("title", data.title) }));
      }
    }
    if (resource === "posts") {
      if (method === "PATCH") {
        const data = await input("body");
        return json(await rpc("board_edit_post", { target: target(id), body: text("body", data.body) }));
      }
      if (method === "DELETE") {
        await readJson(request, [], { allowEmpty: true });
        return json(await rpc("board_delete_post", { target: target(id) }));
      }
    }
    if (resource === "mod") {
      if (get && id === "queue") return json(await rpc("board_moderation_queue", { page: page() }));
      if (method === "POST") {
        if (!moderationActions.includes(id)) throw new BoardError(400, "invalid_action", "Unknown moderation action.");
        if (id === "set-status") {
          const data = await input("target", "status");
          if (typeof data.status !== "string" || !Object.hasOwn(bugStatusLabels, data.status)) {
            throw new BoardError(422, "invalid_input", "Choose a bug status.");
          }
          return json(await rpc("board_moderate", { action: id, target: target(data.target), reason: data.status }));
        }
        const data = await input("target", "reason");
        return json(await rpc("board_moderate", {
          action: id, target: target(data.target), reason: data.reason == null ? null : text("details", data.reason),
        }));
      }
    }
  }

  if (path.length === 3) {
    if (resource === "threads" && method === "POST" && action === "posts") {
      const data = await input("body", "reply_to");
      return json(await rpc("board_add_post", {
        target: target(id), body: text("body", data.body),
        reply_to: data.reply_to == null ? null : target(data.reply_to),
      }), 201);
    }
    if (resource === "posts" && method === "POST" && action === "report") {
      const data = await input("reason", "details");
      if (typeof data.reason !== "string" || !Object.hasOwn(reportReasons, data.reason)) {
        throw new BoardError(422, "invalid_input", "Choose a report reason.");
      }
      const report = await boardRpc<{ id: string }>(client, "board_report_post", {
        target: target(id), reason: data.reason, details: data.details == null ? null : text("details", data.details),
      });
      return json({ ...report, message: "Reported — a moderator will review it." }, 201);
    }
    if (resource === "posts" && action === "react" && (method === "POST" || method === "DELETE")) {
      await readJson(request, [], { allowEmpty: true });
      return json(await rpc("board_react_post", { target: target(id), enabled: method === "POST" }));
    }
  }

  throw missing();
}

export async function handleBoardRequest(
  request: Request,
  context: { params: Promise<{ path?: string[] }> },
  allowPublicCache = true,
) {
  try {
    return await dispatch(request, (await context.params).path ?? [], allowPublicCache);
  } catch (error) {
    if (error instanceof BoardError) {
      const message = error.code === "already_reported" ? "You already reported this post." : error.message;
      return json({ error: { code: error.code, message } }, error.status);
    }
    console.error(error);
    return json({ error: { code: "server_error", message: "Something went wrong. Try again shortly." } }, 500);
  }
}

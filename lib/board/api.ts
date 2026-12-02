import { createClient } from "@supabase/supabase-js";
import { currentSite, cookieClient } from "./context";
import { anonymousClient, firstHeader, supabaseConfig } from "./tenant";
import { sameOrigin } from "./session";
import { browserSession, issueToken } from "./auth-api";
import { openApi } from "./openapi";
import { threadMarkdown } from "./discovery";
import type { ThreadPage } from "./server";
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

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store", Vary: "Authorization, Cookie" } });
}

async function requestClient(request: Request, mutating: boolean, signedIn: boolean) {
  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    const token = /^Bearer ([A-Za-z0-9._-]+)$/i.exec(authorization)?.[1];
    if (!token) throw signInRequired();
    const { url, key } = supabaseConfig();
    const client = createClient(url, key, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data, error } = await client.auth.getClaims(token);
    if (error || data?.claims.role !== "authenticated" || !isUuid(data.claims.sub)) throw signInRequired();
    return client;
  }

  if (!signedIn) return anonymousClient();
  if (mutating && !sameOrigin(request)) {
    throw new BoardError(403, "origin_mismatch", "Submit this request from the same site.");
  }
  const client = await cookieClient();
  const { data, error } = await client.auth.getClaims();
  if (error || !data?.claims.sub) throw signInRequired();
  return client;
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

async function dispatch(request: Request, path: string[]) {
  const site = await currentSite();
  const [resource, id, action] = path;
  const method = request.method;
  const query = new URL(request.url).searchParams;
  const page = () => {
    const value = parsePage(query.get("page"));
    if (!value) throw new BoardError(400, "invalid_page", "Page must be an integer from 1 to 10000.");
    return value;
  };
  const get = method === "GET";
  const input = (...fields: string[]) => readJson(request, fields);

  if (method === "POST" && resource === "auth" && path.length === 2) {
    if (id === "token") return json(await issueToken(await input("email", "password", "refresh_token")));
    if (id === "session") return json(await browserSession(request, site, await input("action", "email", "password", "next")));
  }
  if (get && path.length === 1 && resource === "site") return json(site);
  if (get && path.length === 1 && resource === "openapi.json") return json(openApi(site, process.env.BOARD_DEBUG_REQUEST === "1"));
  if (get && path.join("/") === "debug/request") {
    if (process.env.BOARD_DEBUG_REQUEST !== "1") throw missing();
    return json({
      host: request.headers.get("host"),
      "x-forwarded-host": request.headers.get("x-forwarded-host"),
      "x-forwarded-proto": request.headers.get("x-forwarded-proto"),
      "x-forwarded-for": firstHeader(request.headers.get("x-forwarded-for")),
      site: site.id,
      resolved_by: request.headers.get("x-board-site-source"),
    });
  }

  const client = await requestClient(request, !get, !get || resource === "me" || resource === "mod");
  function rpc<T>(name: string, args = {}) {
    return boardRpc<T>(client, site.id, name, args);
  }

  if (path.length === 1) {
    if (get && resource === "categories") return json({ categories: await rpc("board_categories_list") });
    if (get && resource === "me") return json(await rpc("board_me"));
    if (get && resource === "search") return json(await rpc("board_search", { p_query: query.get("q"), page: page() }));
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
    if (method === "POST" && resource === "me" && id === "join") {
      const data = await input("handle", "display_name");
      return json(await rpc("board_join", { p_handle: data.handle, p_display_name: data.display_name }), 201);
    }
    if (resource === "threads") {
      if (get) {
        const focus = query.get("post");
        const args = { target: target(id), page: page(), focus: focus === null ? null : target(focus) };
        if (query.get("format") === "md") return threadMarkdown(site, args.target);
        return json(await rpc<ThreadPage>("board_thread_read", args));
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
      const report = await rpc<{ id: string }>("board_report_post", {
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

function publicRead(path: string[]) {
  return path.length === 1 && ["categories", "threads", "site", "search", "openapi.json"].includes(path[0])
    || path.length === 2 && path[0] === "threads";
}

export async function handleBoardRequest(request: Request, path: string[]) {
  const cors = publicRead(path);
  if (request.method === "OPTIONS") {
    const read = cors && request.headers.get("access-control-request-method") === "GET";
    return new Response(null, { status: read ? 204 : 405, headers: read ? {
      "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET",
      "Access-Control-Allow-Headers": "Authorization",
    } : {} });
  }
  let response: Response;
  try {
    response = await dispatch(request, path);
  } catch (error) {
    if (error instanceof BoardError) {
      const message = error.code === "already_reported" ? "You already reported this post." : error.message;
      response = json({ error: { code: error.code, message } }, error.status);
    } else {
      console.error(error);
      response = json({ error: { code: "server_error", message: "Something went wrong. Try again shortly." } }, 500);
    }
  }
  if (cors && request.method === "GET") response.headers.set("Access-Control-Allow-Origin", "*");
  return response;
}

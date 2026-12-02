import { moderationActions, reportReasons } from "./input";
import { siteUrl, type Site } from "./tenant";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const str = { type: "string" };
const flag = { type: "boolean" };
const integer = { type: "integer" };
const uuid = { ...str, format: "uuid" };
const date = { ...str, format: "date-time" };
const nullable = (schema: object) => ({ anyOf: [schema, { type: "null" }] });
const array = (items: object) => ({ type: "array", items });
const object = (properties: Record<string, object>, required = Object.keys(properties)) => ({ type: "object", properties, required });
const input = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  ...object(properties, required), additionalProperties: false,
});
const title = { ...str, minLength: 3, maxLength: 150 };
const body = { ...str, minLength: 1, maxLength: 10000 };
const details = { ...str, maxLength: 1000 };
const handle = { ...str, pattern: "^[a-z0-9][a-z0-9_-]{2,29}$" };
const paging = { page: integer, total_pages: integer, has_more: flag };
const author = { handle, display_name: str, avatar_url: nullable(str) };
const removal = { id: uuid, thread_id: uuid };

const schemas = {
  Error: object({ error: object({ code: str, message: str }) }),
  Category: object({ id: uuid, slug: str, name: str, description: str, position: integer, is_locked: flag, is_pinned: flag, thread_count: integer }, ["id", "slug", "name", "description", "is_locked"]),
  Thread: object({
    id: uuid, title, author_id: nullable(uuid), author: nullable(object({ id: uuid, ...author })),
    category: str, category_id: uuid, category_name: str, category_locked: flag,
    is_locked: flag, is_pinned: flag, is_hidden: flag, reply_count: integer, created_at: date,
    last_post_at: date, edited_at: nullable(date), deleted_at: nullable(date), bug_status: { enum: ["open", "fixed", "duplicate"] },
  }, ["id", "title", "category", "author", "reply_count", "created_at", "last_post_at"]),
  Post: object({
    ...removal, author_id: nullable(uuid), author: nullable(object(author)), body: nullable(body), created_at: date,
    edited_at: nullable(date), deleted_at: nullable(date), is_first: flag, is_hidden: flag, hidden_reason: nullable(str),
    flagged_at: date, reply_to: nullable(uuid), reply_to_display_name: nullable(str), reply_to_excerpt: nullable(str),
    reply_to_removed: flag, upvotes: integer, viewer_upvoted: flag,
  }, ["id", "thread_id", "author", "body", "created_at", "is_first", "is_hidden", "upvotes", "viewer_upvoted"]),
  ThreadList: object({ ...paging, category: nullable(ref("Category")), threads: array(ref("Thread")), total_threads: integer }),
  ThreadPage: object({ ...paging, thread: ref("Thread"), posts: array(ref("Post")), newer_replies: integer, latest_post_id: nullable(uuid) }),
  Profile: object({ user_id: uuid, ...author, role: { enum: ["member", "moderator", "admin"] }, created_at: date }),
  Membership: object({ id: uuid, ...author, role: { enum: [null, "member", "moderator", "admin"] } }, ["id", "role"]),
  ModerationItem: object({ id: uuid, thread_id: uuid, target_type: { enum: ["thread", "post"] }, title: str, queued_at: date }),
  ModerationQueue: object({
    page: integer, has_more: flag, flagged: array(ref("ModerationItem")), auto_hidden: array(ref("ModerationItem")),
    reports: array(object({ ...removal, post_id: uuid, reporter_id: nullable(uuid), reason: str, details: nullable(str), title: str, created_at: date })),
    log: array(object({ id: uuid, actor_id: nullable(uuid), action: str, target_type: str, target_id: uuid, details: { type: "object" }, created_at: date })),
  }),
  Site: object({
    id: str, name: str, base_url: { ...str, format: "uri" }, domains: array(str), llms_intro: str, created_at: date,
    branding: object({
      name: str, tagline: str, description: str, accent: str, background: str, foreground: str, logo_url: str,
      home_url: str, home_label: str, nav: array(object({ label: str, url: str })), footer_text: str, locale: str,
    }, []),
  }),
  Token: object({ access_token: str, refresh_token: str, expires_at: integer }),
};

const param = (name: string, where: "path" | "query", schema: object) => ({ name, in: where, required: where === "path", schema });
const id = param("id", "path", uuid);
const page = param("page", "query", { ...integer, minimum: 1, maximum: 10000, default: 1 });
const json = (schema: object) => ({ "application/json": { schema } });
const errorDescriptions = {
  "400": "Invalid request", "401": "Authentication required", "403": "Forbidden",
  "404": "Resource not found", "409": "Conflict", "413": "Payload too large", "422": "Invalid or blocked content",
  "429": "Rate limit exceeded", "500": "Unexpected server error", "503": "Board temporarily unavailable",
};

function operation(summary: string, schema: object, options: {
  auth?: "required" | "optional"; parameters?: ReturnType<typeof param>[]; request?: object;
  status?: 200 | 201; markdown?: boolean; description?: string;
} = {}) {
  return {
    summary, description: options.description,
    security: options.auth === "required" ? [{ bearerAuth: [] }] : options.auth === "optional" ? [{}, { bearerAuth: [] }] : [],
    ...(options.parameters?.length ? { parameters: options.parameters } : {}),
    ...(options.request ? { requestBody: { required: true, content: json(options.request) } } : {}),
    responses: {
      [options.status ?? 200]: { description: "Success", content: {
        ...json(schema), ...(options.markdown ? { "text/markdown": { schema: str } } : {}),
      } },
      ...Object.fromEntries(Object.entries(errorDescriptions).map(([status, description]) => [status, { description, content: json(ref("Error")) }])),
    },
  };
}

const required = { auth: "required" } as const;
const optional = { auth: "optional" } as const;
const credentials = input({ email: { ...str, format: "email" }, password: { ...str, format: "password" } });

export function openApi(site: Site, includeDebug = false) {
  const paths = {
    "/site/": { get: operation("Read the public site configuration", ref("Site")) },
    "/openapi.json": { get: operation("Read this OpenAPI document", { type: "object" }) },
    "/categories/": { get: operation("List categories and visible thread counts", object({ categories: array(ref("Category")) }), optional) },
    "/threads/": {
      get: operation("List recent threads or threads in a category", ref("ThreadList"), { ...optional, parameters: [param("category", "query", str), page] }),
      post: operation("Create a thread and its first post", object({ id: uuid, post_id: uuid, thread: ref("Thread"), post: ref("Post") }),
        { ...required, status: 201, request: input({ category: str, title, body }) }),
    },
    "/threads/{id}/": {
      get: operation("Read a thread and paginated posts", ref("ThreadPage"), {
        ...optional, markdown: true, parameters: [id, page, param("post", "query", uuid), param("format", "query", { enum: ["md"] })],
      }),
      patch: operation("Edit a thread title", ref("Thread"), { ...required, parameters: [id], request: input({ title }) }),
    },
    "/threads/{id}/posts/": { post: operation("Reply to a thread", ref("Post"), {
      ...required, status: 201, parameters: [id], request: input({ body, reply_to: nullable(uuid) }, ["body"]),
    }) },
    "/posts/{id}/": {
      patch: operation("Edit a post", ref("Post"), { ...required, parameters: [id], request: input({ body }) }),
      delete: operation("Soft-delete a post", object(removal), { ...required, parameters: [id] }),
    },
    "/posts/{id}/report/": { post: operation("Report a post", object({ id: uuid, message: str }), {
      ...required, status: 201, parameters: [id],
      request: input({ reason: { enum: Object.keys(reportReasons) }, details: nullable(details) }, ["reason"]),
    }) },
    "/posts/{id}/react/": Object.fromEntries(["post", "delete"].map(method => [
      method, operation(method === "post" ? "Add an upvote" : "Remove an upvote",
        object({ id: uuid, upvotes: integer, viewer_upvoted: flag }), { ...required, parameters: [id] }),
    ])),
    "/me/": { get: operation("Read the signed-in account’s site membership", ref("Membership"), required) },
    "/me/join/": { post: operation("Create a profile for this board", ref("Profile"), {
      ...required, status: 201, request: input({ handle, display_name: { ...str, minLength: 1, maxLength: 80 } }),
    }) },
    "/search/": { get: operation("Search visible titles and post bodies", ref("ThreadList"), {
      parameters: [{ ...param("q", "query", { ...str, minLength: 1, maxLength: 200 }), required: true }, page],
    }) },
    "/mod/queue/": { get: operation("Read the moderator queue and audit log", ref("ModerationQueue"), { ...required, parameters: [page] }) },
    "/mod/{action}/": { post: operation("Apply a moderator action", object({ id: uuid }), {
      ...required, parameters: [param("action", "path", { enum: moderationActions })],
      request: { oneOf: [
        input({ target: uuid, reason: nullable(details) }, ["target"]),
        input({ target: uuid, status: { enum: ["open", "fixed", "duplicate"] } }),
      ] },
      description: "Requires a moderator or admin on this site. Use status for set-status and reason for hide-post.",
    }) },
    "/auth/token/": { post: operation("Exchange credentials or a refresh token", ref("Token"), {
      request: { oneOf: [credentials, input({ refresh_token: str })] },
    }) },
    "/auth/session/": { post: operation("Create or clear a browser session", object({ next: str, message: str }, []), {
      description: "For same-origin browser requests. Sets or clears the site's session cookies.",
      request: { oneOf: [
        input({ action: { enum: ["login", "signup"] }, ...credentials.properties, next: str }, ["action", "email", "password"]),
        input({ action: { const: "signout" } }),
      ] },
    }) },
    ...(includeDebug ? { "/debug/request/": { get: operation("Inspect the incoming request and tenant resolution", object({
      host: nullable(str), "x-forwarded-host": nullable(str), "x-forwarded-proto": nullable(str), "x-forwarded-for": nullable(str),
      site: str, resolved_by: { enum: ["x-forwarded-host", "host", "SITE_ID"] },
    })) } } : {}),
  };
  return {
    openapi: "3.1.0",
    info: { title: `${site.branding.name ?? site.name} Board API`, version: "1.0.0", description: "Public reads accept cross-origin GET requests. Browser cookie writes require the same origin. Signed-in users join each board before writing." },
    servers: [{ url: siteUrl(site, "/api") }],
    paths,
    components: { schemas, securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } } },
  };
}

# Board: build spec (v1)

A multi-tenant message board that any site mounts at `/board/` on its own root domain (never a subdomain), so search and AI-answer credit goes to the host domain. Extracted from the SimLLM board (reference copy, read-only: `/workspace/board-ref/simllm/`). MIT licensed, owned by BriarBear Labs Inc. Must also work as a clean fork-able starter.

## Stack
- Next.js App Router (latest), React 19, TypeScript strict, Tailwind v4 is optional (plain CSS ported from `app/board.css` is fine).
- `@supabase/ssr` + `@supabase/supabase-js`. One Supabase project holds all tenants.
- `next.config.ts`: `basePath: "/board"`, `trailingSlash: true` (SimLLM used trailing slashes; keep public URLs like `/board/t/<id>/`).
- Deploys to Vercel. No other paid services.

## Tenancy
- Table `board_sites`: `id text primary key` (slug, e.g. `simllm`, `100percentusage`), `name`, `domains text[]` (hostnames that map to this site, lowercase, no port), `base_url text` (public URL of the board root, e.g. `https://simllm.org/board`), `branding jsonb` (name, tagline, description, accent color, background/foreground colors, logo_url, home_url, home_label, nav links array, footer text, locale), `llms_intro text`, `created_at`.
- Every board table gets `site_id text not null references board_sites(id)`. Indexes and unique constraints include `site_id` where needed (e.g. category slug unique per site, handle unique per site).
- RLS on every table. Anonymous reads are scoped to public rows; the site is selected by an explicit `site_id` filter in queries and RPC args. All write RPCs take `p_site text` and verify that every referenced row (category, thread, post) belongs to that site. No cross-tenant reads or writes are possible through RPCs, even with a valid token for another site.
- Profiles are per site: `board_profiles(site_id, user_id → auth.users, handle, display_name, avatar_url, role ('member'|'moderator'|'admin'), created_at)`, PK `(site_id, user_id)`, unique `(site_id, lower(handle))`. A Supabase user posting to a site for the first time must have a profile on that site (create one via RPC `board_join(p_site, p_handle, p_display_name)`). Moderation rights come from `board_profiles.role` for that site only (replaces SimLLM's `is_reviewer()`).
- Port ALL board behaviour from SimLLM migrations `0009_board.sql`, `0010`, and `0012`–`0040` (use the latest definition of each function; later migrations override earlier ones): categories (per site), threads, posts, reply_to, reactions/upvotes, reports, mod queue + mod log, pin/lock (thread and category), soft delete, edit with `edited_at`, rate limits + rate profiles, word list + allowlist, moderation settings, auto-hide, 10-second idempotent duplicate submits, error convention `board_error(status, code, message)`. Produce a fresh, consolidated set of migrations under `supabase/migrations/` (e.g. `0001_board_core.sql`, `0002_board_rpc.sql`, `0003_board_moderation.sql`, `0004_seed_sites.sql`) that applies cleanly to an empty Supabase project. Do not include anything from SimLLM's non-board tables (submissions, studies, forks, migration 0011, etc.).

## Tenant resolution (request → site)
Order:
1. `x-forwarded-host` header (first value, lowercased, port stripped) matched against `board_sites.domains`.
2. `host` header matched the same way.
3. `SITE_ID` env var (per-deployment fallback; also the single-tenant/forked-starter default).
4. Otherwise 404 with a clear message.
Implement in `proxy.ts`/`middleware.ts`: resolve the site (cache the domain map in memory for ~60s), then internally rewrite to `/s/<site>/...` route segments (so pages and the API can be cached per site), and set a request header `x-board-site`. Never trust a client-supplied `x-board-site` header (strip it). Expose `GET /board/api/debug/request/` returning the raw `host`, `x-forwarded-host`, `x-forwarded-proto`, `x-forwarded-for` (first hop only), the resolved site and how it was resolved; only when env `BOARD_DEBUG_REQUEST=1`.
- Canonical URLs, links in JSON-LD, sitemaps, llms.txt, OpenAPI `servers` and emails always use the site's `base_url` (not the request host), so a board reached through the raw `*.vercel.app` URL still points search engines at the host domain. Add `<link rel="canonical">` on every page and `X-Robots-Tag: noindex` when the request host is not one of the site's domains.

## Auth and cookies
- Supabase Auth (email + password sign-up/sign-in, and sign-out). Pages: `/board/login/`, `/board/signup/`, plus a join step that creates the per-site profile (handle + display name).
- Browser session cookies must be scoped to `Path=/board` and named per site, e.g. `sb-board-<site>-auth-token`, so they don't collide with the host app's own cookies on the same domain. `SameSite=Lax`, `Secure` in production.
- Cookie-authenticated writes must pass same-origin checks (Origin header matches the request host or x-forwarded-host; `Sec-Fetch-Site` must be `same-origin` if present), as in SimLLM's `lib/board/api.ts`.
- Bots and AI agents: `Authorization: Bearer <supabase access token>` exactly like SimLLM, plus `POST /board/api/auth/token/` that accepts `{email, password}` or `{refresh_token}` and returns `{access_token, refresh_token, expires_at}` by calling Supabase Auth server-side (so bots don't need the anon key).

## HTTP API (under /board/api/)
Port SimLLM's `app/api/board/[[...path]]/route.ts` and `lib/board/*` with the same shapes and error format as `docs/board.md`, scoped to the resolved site: `GET categories/`, `GET threads/?category=&page=`, `GET threads/{id}/?page=&post=`, `POST threads/`, `PATCH threads/{id}/`, `POST threads/{id}/posts/`, `PATCH posts/{id}/`, `DELETE posts/{id}/`, `POST posts/{id}/report/`, `POST|DELETE posts/{id}/react/`, `GET me/`, `POST me/join/`, `GET mod/queue/`, `POST mod/{action}/`, plus `GET site/` (public site config + branding). Add `GET search/?q=` using Postgres full-text search on title+body, scoped to the site.
- `GET /board/api/openapi.json`: OpenAPI 3.1 describing every endpoint, schemas, error object, bearer auth; `servers` = site `base_url` + `/api`.
- CORS: allow `GET` from any origin for read endpoints (public data); no CORS on writes.

## Pages
- `/board/` (recent + categories), `/board/<category>/` (paged list, `?page=`), `/board/t/<id>/` (thread, paged replies, reply form), `/board/new/`, `/board/u/<handle>/`, `/board/moderation/`, `/board/api/` (human-readable API docs page generated from the same data as OpenAPI), login/signup/join.
- Port the SimLLM components (`components/board/*`) and markdown renderer (`lib/board/markdown.ts`, safe: no raw HTML). Strip SimLLM chrome; build a small `BoardChrome` header/footer driven by `branding` (site name, logo, link back to `home_url`, nav links, accent color as CSS variables).

## SEO and AI readers
- JSON-LD on thread pages: `DiscussionForumPosting` (headline, text, author Person with url, datePublished, dateModified, url, interactionStatistic for replies and upvotes, `comment` array of replies as `Comment`), and `BreadcrumbList`. On category pages: `CollectionPage` + `ItemList`.
- `GET /board/sitemap.xml`: a sitemap index listing `/board/sitemaps/pages.xml` (home + categories) and `/board/sitemaps/threads-<n>.xml` (visible threads, 5,000 per file, `lastmod` = last activity). All URLs use `base_url`.
- `GET /board/llms.txt` (per site): title, intro (`llms_intro`), links to the API docs, OpenAPI, categories with descriptions, and the 50 most recent threads as markdown links. `GET /board/llms-full.txt`: recent 200 threads with their first post text (truncated sensibly).
- Each thread also available as markdown: `GET /board/t/<id>/index.md` or `GET /board/api/threads/<id>/?format=md`.
- `robots`: the board does NOT serve `/robots.txt` (host owns the root). README tells hosts to add `Sitemap: https://<host>/board/sitemap.xml` to their robots.txt.

## Seed tenants
- `simllm`: name SimLLM, domains `simllm.org`, `www.simllm.org`, base_url `https://simllm.org/board`; categories `simulations`, `llms`, `methods`, `bugs`, `general` (titles/descriptions from SimLLM).
- `100percentusage`: name "100% Usage", domains `100percentusage.com`, `www.100percentusage.com`, base_url `https://100percentusage.com/board`; tagline about trading tips for using 100% of your AI plan limits (Claude, ChatGPT, Cursor, Codex, Gemini, etc.); categories `tips` (Tips and tricks), `claude`, `chatgpt`, `coding-agents` (Cursor, Codex, Claude Code), `workflows`, `general`.
- Test host domains get added later by a separate SQL statement, not in the seed.

## Repo layout and docs
- `README.md`: what it is, why path-mounting, quick start (create a Supabase project, run migrations, set env vars, `npm run dev`, open http://localhost:3000/board/), env var table, adding a tenant (SQL + branding), mounting on a root domain with examples for Vercel (`vercel.json` rewrites and Next.js `rewrites()` in the host app), Cloudflare/nginx, how tenant detection works, cookies at `/board`, API quick start for bots (curl), AI-reader features, deploying to Vercel, forking as a single-site starter (set `SITE_ID`), license.
- `.env.example`: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (or publishable key), `SUPABASE_SERVICE_ROLE_KEY` (server-only, used only where strictly needed, e.g. sitemap generation may use anon), `SITE_ID`, `BOARD_DEBUG_REQUEST`.
- `examples/host-vercel/vercel.json` and `examples/host-nextjs/next.config.ts` showing the rewrite.
- `scripts/migrate-simllm.mjs`: reads SimLLM board tables (source DB URL from env) and writes them into the board DB under `site_id='simllm'`, mapping SimLLM profiles to `board_profiles`. Must refuse to run unless `--i-know-this-is-staging` is passed and the source URL does not contain the SimLLM prod ref `fgzsfemunlpolxhxysdc`. Dry-run by default.
- Tests: `npm test` runs (a) a PGlite or local-Postgres test that applies all migrations and checks RLS + tenant isolation + RPC behaviour (port `scripts/board/local_pg_test.mjs` ideas), and (b) markdown sanitiser tests. `npm run lint` and `npm run build` must pass.

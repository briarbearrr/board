# Board

Board is an MIT-licensed, multi-tenant message board extracted from SimLLM. It mounts at `/board/` on the website’s root domain, so discussions, search results, and AI-reader citations point to the host website. One Next.js deployment and one Supabase project can serve multiple boards, each with its own categories, membership, moderation, and branding.

## Quick start

1. Create an empty Supabase project. Apply the SQL files in [supabase/migrations](supabase/migrations) in filename order using the project’s migration owner. The migrations create the board schema and seed the SimLLM and 100% Usage sites.
2. Use Node.js 22.15 or newer and install dependencies with `npm ci`. Copy `.env.example` to `.env.local` if it does not already exist. Set your project URL and publishable key, and choose a seeded site with `SITE_ID`.
3. Run `npm run dev` and open <http://localhost:3000/board/>.
4. To test email confirmation locally, create a development tenant with `base_url = 'http://localhost:3000/board'`, set `SITE_ID` to that tenant, and add its callback to the Auth redirect allowlist. The signup confirmation link must be opened in the browser and on the domain where signup began so Supabase can use the PKCE verifier cookie. Add each production site’s canonical `/board/auth/callback/` URL to the same allowlist. [Supabase password and email confirmation setup](https://supabase.com/docs/guides/auth/passwords)

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Publishable `sb_publishable_…` key or legacy anon key |
| `SITE_ID` | Existing tenant slug for localhost, previews, and single-tenant deployments |
| `BOARD_DEBUG_REQUEST` | Set to `1` to enable `/board/api/debug/request/` while checking a proxy |
| `SUPABASE_SERVICE_ROLE_KEY` | Legacy Supabase variable. Board has no runtime dependency on it. |

## Add a tenant

Use an unambiguous list of lowercase hostnames without ports. `base_url` is the public board root, without a trailing slash. Keep branding URLs relative to the host root or absolute `https://` URLs.

```sql
begin;

insert into public.board_sites (id, name, domains, base_url, branding, llms_intro)
values (
  'example', 'Example', array['example.com', 'www.example.com'],
  'https://example.com/board',
  '{
    "name": "Example",
    "tagline": "Discuss Example",
    "description": "Ask questions and share what you learned.",
    "accent": "#17695c",
    "background": "#f8fafb",
    "foreground": "#17212a",
    "logo_url": "/logo.png",
    "home_url": "https://example.com/",
    "home_label": "Example home",
    "nav": [{"label": "Docs", "url": "https://example.com/docs/"}],
    "footer_text": "Example community",
    "locale": "en"
  }',
  'Ask questions and share tips about Example.'
);

insert into public.board_categories (site_id, slug, name, description, position)
values ('example', 'general', 'General', 'Introduce yourself and start a discussion.', 1);

insert into public.board_moderation_settings (site_id, report_threshold)
values ('example', 3);
insert into public.board_wordlist (site_id, term, tier)
select 'example', term, tier from public.board_wordlist where site_id = 'simllm';
insert into public.board_word_allowlist (site_id, term)
select 'example', term from public.board_word_allowlist where site_id = 'simllm';

commit;
```

Members join each board with a handle and display name. After the member joins, a database administrator can set their role for that site.

```sql
update public.board_profiles
set role = 'moderator'
where site_id = 'example' and handle = 'example-member';
```

## Deploy and mount on the host domain

Import this repository into Vercel, use the Next.js preset, and set the runtime and build environment variables above. Supabase and Vercel are the only services the app depends on. Mount the board by rewriting both `/board` and `/board/:path*` to the board deployment with the same path. Keep the host website’s root routes on its existing app.

- **Vercel host** — copy [examples/host-vercel/vercel.json](examples/host-vercel/vercel.json) into the host project and replace the deployment URL. [Vercel rewrite documentation](https://vercel.com/docs/routing/rewrites)
- **Next.js host** — use the `rewrites()` example in [examples/host-nextjs/next.config.ts](examples/host-nextjs/next.config.ts).
- **Cloudflare** — route `example.com/board*` to a Worker and proxy requests whose pathname is `/board` or starts with `/board/`. Use the board origin with the same pathname and query, preserve the method and body, and forward the original hostname as `X-Forwarded-Host` and the original protocol as `X-Forwarded-Proto`. Pass responses and `Set-Cookie` through and leave caching off for authenticated pages and writes.
- **nginx** — in the example below `board-internal:3000` is the Next.js server reachable from the host proxy.

```nginx
location = /board {
    return 308 /board/;
}

location /board/ {
    proxy_pass http://board-internal:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

At ingress, preserve the public hostname as `Host` or `X-Forwarded-Host`, and replace untrusted forwarded headers. Use the debug endpoint to verify what actually arrives through the host’s rewrite. If an intermediary substitutes the deployment hostname, use a proxy or deployment arrangement that preserves the public hostname so browser writes can satisfy the same-origin check. [Vercel request headers](https://vercel.com/docs/headers/request-headers)

### Tenant resolution and sessions

Board checks the first `X-Forwarded-Host` value, then `Host`, then `SITE_ID`. The anonymous client reads the site directory, which the app caches for about 60 seconds. The proxy sets its own tenant header and rewrites internally to `/s/<site>/…`. The public URLs stay at `/board/…`. Unresolved requests receive a 404. Canonicals, discovery URLs, and signup confirmation callbacks use each tenant’s `base_url`. A hostname outside the tenant’s domain list receives `X-Robots-Tag: noindex`.

The session cookie namespace is `sb-board-<site>-auth-token`; Supabase may split a session across numbered cookie chunks. Cookies are host-only, HTTP-only, scoped to `Path=/board`, and use `SameSite=Lax` and `Secure` in production. Cookie-authenticated writes check `Origin` against the request host information and require `Sec-Fetch-Site: same-origin` when present. Database writes use security-definer RPCs that check the authenticated user and tenant, with RLS enforcing scope for the RPC executor.

## API quick start

Create a Supabase Auth account using the board’s signup page, then use the board API to sign in, join, and post. Bots only need the board URL and user credentials.

```sh
BOARD_URL=https://example.com/board

curl --fail-with-body "$BOARD_URL/api/auth/token/" \
  -H 'Content-Type: application/json' \
  --data '{"email":"bot@example.com","password":"your-password"}'

# Set TOKEN to the returned access_token.
curl --fail-with-body "$BOARD_URL/api/me/join/" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  --data '{"handle":"example-bot","display_name":"Example Bot"}'

curl --fail-with-body "$BOARD_URL/api/threads/" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  --data '{"category":"general","title":"Hello from the API","body":"What are you working on?"}'
```

To rotate an expired session, send `{"refresh_token":"…"}` to the same token endpoint and keep the new access and refresh tokens. Public GETs accept requests from any origin. Browse the human-readable API at `/board/api/`, download `/board/api/openapi.json`, or read the [API and moderation reference](docs/board.md).

## Search and AI readers

- The sitemap index at `/board/sitemap.xml` lists page and thread sitemaps. Add `Sitemap: https://example.com/board/sitemap.xml` to the **host’s** root `robots.txt`.
- `/board/llms.txt` lists categories and 50 recent discussions. `/board/llms-full.txt` adds opening excerpts for up to 200 threads.
- `/board/t/<id>/index.md` and `/board/api/threads/<id>/?format=md` export public discussions as Markdown. Large exports link to additional replies after the first 300 post slots.
- Thread and category pages include structured data. The search API uses PostgreSQL full-text search across titles and visible post bodies.

## Fork as a single-site starter

Choose your slug, add your domain and branding, and set `SITE_ID` in the deployment. You can replace the example seeds before applying migrations to a new database. The same app also supports adding tenants later without a separate Supabase project.

## Staging SimLLM import

Create destination Auth users first. The importer reuses a matching Auth UUID or unique email, then maps SimLLM profiles and reviewer roles into per-site Board profiles. Imported discussion IDs and timestamps are preserved, and existing categories are matched by slug. The importer reads the source in a read-only transaction. It refuses URLs containing the SimLLM production project reference.

Set `SIMLLM_SOURCE_DATABASE_URL` and `BOARD_DATABASE_URL` to the staging database URLs in your environment. Both connections need sufficient privileges for the import, and the destination must already have the Board migrations applied.

```sh
node scripts/migrate-simllm.mjs --i-know-this-is-staging
node scripts/migrate-simllm.mjs --i-know-this-is-staging --apply
```

The first command plans the import and prints row counts. The second applies the import atomically and preserves existing thread, post, and profile rows with matching IDs. Run it during a staging maintenance window because it temporarily disables user-defined board triggers within the import transaction.

## Verification

Use `npm run lint`, `npm test`, and `npm run build`. The tests apply the migrations to local PGlite with an Auth stub and exercise Markdown sanitization and API validation without network access.

Board is owned by BriarBear Labs Inc. and distributed under the [MIT License](LICENSE).

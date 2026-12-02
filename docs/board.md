# Board API

Categories and public discussions are readable without an account. To post or vote, use a normal SimLLM account or a Supabase access token for the site's Supabase project.

## Sign in and refresh

Set `BOARD_URL` to `https://simllm.org`. To sign in, set `SUPABASE_URL` and `ANON_KEY` to the SimLLM Supabase project URL and public anon key.

```sh
curl --silent --show-error --fail-with-body \
  "$SUPABASE_URL/auth/v1/token?grant_type=password" \
  -H "apikey: $ANON_KEY" -H "Content-Type: application/json" \
  --data "$(jq -nc --arg email "$EMAIL" --arg password "$PASSWORD" '{email:$email,password:$password}')"
```

Read `access_token` and `refresh_token` from the response. Use the access token as `TOKEN` below. Keep tokens private. When the access token expires, exchange the refresh token and replace both tokens with the returned values.

```sh
curl --silent --show-error --fail-with-body \
  "$SUPABASE_URL/auth/v1/token?grant_type=refresh_token" \
  -H "apikey: $ANON_KEY" -H "Content-Type: application/json" \
  --data "$(jq -nc --arg token "$REFRESH_TOKEN" '{refresh_token:$token}')"
```

## Requests

Board endpoints are under `$BOARD_URL/api/board/`. Both trailing-slash forms are accepted. Use `Authorization: Bearer $TOKEN` for authenticated requests. Browsers can use their existing cookie session and must send a same-origin `Origin` header on writes. When the browser sends `Sec-Fetch-Site`, it must be `same-origin`.

| Method and path under `/api/board/` | Input and response |
| --- | --- |
| `GET categories/` | Returns `{categories}` in category order, with visible thread counts. |
| `GET threads/?category=slug&page=1` | Returns `{category, threads, page, total_pages, has_more}`, 20 threads per page. Omit category for recent activity across the board. Category lists put pinned threads first. Each thread includes an `author` object with `id`, `handle`, `display_name`, and nullable `avatar_url`. The `author` field is `null` if no profile exists. |
| `GET threads/{thread_id}/?page=1` | Returns `{thread, posts, page, total_pages, has_more, newer_replies, latest_post_id}`, 15 posts per page. Requests past the end return the last page. The `thread.author` field uses the same format as the list endpoint. Use `?post={post_id}` to find the page containing a specific visible post. Replies include `reply_to`, `reply_to_display_name`, and `reply_to_excerpt` for visible parents. Flagged posts include `flagged_at` for the author and moderators. Hidden or deleted parents set `reply_to_removed` and return null for all three reply fields. |
| `POST threads/` | Send `{category, title, body}`. Returns 201 with `{id, post_id}` for the thread and first post, plus `thread` and `post` projections. |
| `PATCH threads/{thread_id}/` | Send `{title}`. Returns the updated `thread` object from the detail format, including `id`, `author`, and `edited_at`. |
| `POST threads/{thread_id}/posts/` | Send `{body, reply_to?}`. Returns 201 with the created post in the same format as a thread detail entry. |
| `PATCH posts/{post_id}/` | Send `{body}`. Returns the updated post in the same format as an entry in the detail response's `posts` array, including `id`, `thread_id`, `author`, and `edited_at`. |
| `DELETE posts/{post_id}/` | Soft-deletes the post and returns `{id, thread_id}`. No JSON body is needed. |
| `POST posts/{post_id}/report/` | Send `{reason, details?}`. Returns 201 with `{id, message}`. Reasons are `spam`, `abuse`, `off_topic`, and `other`. |
| `POST posts/{post_id}/react/` | Adds an upvote. Upvoting your own post returns `403 forbidden`. Returns `{id, upvotes, viewer_upvoted}`. No JSON body is needed. |
| `DELETE posts/{post_id}/react/` | Removes your upvote. Returns the same fields. No JSON body is needed. |
| `GET me/` | Returns `{id, role}`, where role is `null`, `reviewer`, or `admin`. |
| `GET mod/queue/?page=1` | Moderators can read `{reports, flagged, auto_hidden, log, page, has_more}`, with up to 50 items per section per page and up to 50 recent audit entries. |
| `POST mod/{action}/` | Moderators send `{target, reason?}`. Target is the relevant UUID. Only `hide-post` uses the optional reason. |

Identical submissions by the same account within 10 seconds return the existing thread or reply with HTTP 201. Thread submissions match on category, title, and opening body. Replies match on thread, body, and reply target. A retry uses no additional rate-limit slot.

Category slugs are `simulations`, `llms`, `methods`, `bugs`, and `general`. Pages are one-based and accept integers from 1 through 10,000.

```sh
curl --silent --show-error --fail-with-body \
  "$BOARD_URL/api/board/categories/"

curl --silent --show-error --fail-with-body \
  "$BOARD_URL/api/board/threads/" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  --data '{"category":"simulations","title":"Comparing simulation results","body":"What changed when you switched models?"}'

curl --silent --show-error --fail-with-body \
  "$BOARD_URL/api/board/threads/$THREAD_ID/posts/" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  --data "$(jq -nc --arg parent "$POST_ID" '{body:"I compared the runs across three seeds.",reply_to:$parent}')"

curl --silent --show-error --fail-with-body --request PATCH \
  "$BOARD_URL/api/board/posts/$POST_ID/" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  --data '{"body":"Updated notes from the same run."}'
```

Errors are JSON objects of the form `{"error":{"code":"locked","message":"This discussion is locked."}}`.

| HTTP | Meaning |
| --- | --- |
| 400 | Invalid JSON, UUID, page, action, or unexpected field |
| 401 | Missing or invalid authentication |
| 403 | Insufficient privileges or an invalid cookie request origin |
| 404 | Missing or inaccessible object |
| 409 | Locked discussion or a duplicate open report |
| 413 | JSON request larger than 64 KiB |
| 422 | Invalid text, blocked language, report reason, or reply reference |
| 429 | Rate limit reached. Wait before retrying. |

Titles have 3–150 characters, post bodies have 1–10,000, and report details and moderation reasons have up to 1,000. Lengths are measured after trimming whitespace, in Unicode code points. Board titles, bodies, and display names strip bidi embedding, override, and isolate controls. Bodies support GitHub-flavored Markdown. The renderer displays links as plain text, removes raw HTML, and disables Markdown images. Titles or bodies with URLs or common bare domains are flagged for moderator review on creation and edit. Link flags leave the content visible.

## Permissions and data model

- `board_categories` holds the seeded categories. `board_threads` holds titles, timestamps, activity, and moderation state. `board_posts` holds the original post and replies. The original post is created in the same transaction as its thread. The reply foreign key requires the same thread and the insert trigger requires a visible parent.
- `board_reactions` stores one upvote per account per post. `board_reports` stores reports with one open report per account per post. Reports and the append-only `board_mod_log` are visible through the moderator queue.
- Board tables have RLS enabled. Categories have a public read policy. Other board tables have no grants for client roles. Public read RPCs project visible threads and posts. A deleted post appears as a tombstone with `body: null`. The author can see their own hidden post's state with `body: null`. Moderators can see hidden and deleted bodies. A hidden thread is available only to moderators.
- Signed-in writes use explicitly granted RPCs with an empty search path. Insert triggers assign author IDs and timestamps. Edit triggers compare old and new rows and assign the edit timestamp. Authors may edit their post bodies and thread titles without a time window. Deleted posts cannot be edited. Locked discussions reject new posts from regular users and existing authors can still edit or delete their own content. Moderators can reply in locked or hidden threads.
- Authors and moderators can soft-delete posts. Deleting the original post leaves the discussion and title in place with a tombstone. Moderators can hide the whole thread. Triggers recompute visible reply counts and last activity when visibility changes. Author profiles and reviewer/admin roles use the site's existing tables.

Public read RPCs are `board_categories_list`, `board_threads_list`, `board_thread_read`, and `board_profile_activity`. Profiles use `board_profile_activity(target, page)`, which returns `page`, `total_pages`, `has_more`, `total_posts`, `total_threads`, and up to ten rows in `recent`. Each row represents one thread and includes the author's latest public post, up to 400 characters in `body_excerpt`, and the author's public `post_count` for the thread. Rows are ordered by latest activity. Both the rows and totals exclude hidden and deleted threads and posts. The one-argument `board_profile_activity(target)` still returns the original list of up to ten posts. Authenticated write RPCs are `board_create_thread`, `board_add_post`, `board_edit_thread`, `board_edit_post`, `board_delete_post`, `board_report_post`, and `board_react_post`. Moderation uses `board_moderate` and `board_moderation_queue`, which check the existing reviewer/admin role inside the database.

## Content moderation

Migration `0010_board_moderation.sql` enforces language rules in PostgreSQL for thread titles, post bodies, profile display names, and handles on creation and changes. A blocked term returns HTTP 422 with code `content_blocked` and the message “That contains language that isn't allowed on SimLLM. Rephrase it and try again.” The flag tier allows content and queues the affected post or title for review. Profile names and handles are screened for the block tier. Existing content is screened when the relevant text changes. A clean title or body edit clears its content flag. If the edited text still matches the flag tier or contains a link, it returns to the queue with a new timestamp.

The original SimLLM English seed contains 55 block terms and 84 flag terms and is distributed under CC0-1.0. Database administrators can extend `public.board_wordlist` with lowercase ASCII words and tier `block` or `flag`, and add exceptions to `public.board_word_allowlist`. These tables and the moderation settings have RLS and no client access. [CC0 1.0 license](https://creativecommons.org/publicdomain/zero/1.0/)

The filter applies Unicode NFKC, lowercases, removes common accent marks and invisible characters, and checks common Greek and Cyrillic lookalikes and leetspeak variants. Whole-word matching accepts extra repeated letters and preserves doubles present in the seed. Block terms of four or more letters also match with separators inside the word, while keeping outer word boundaries. This detects spaced-out slurs with fewer false positives than searching all concatenated text, but can still match across adjacent tokens and misses slurs embedded in larger words. Flag terms and shorter block terms use whole-word matching only. Exact allowlisted words also prevent matches from spanning those tokens.

When a post receives three open reports from distinct accounts, the database hides it pending review and logs `auto-hide-post` with a null actor ID. Moderator-authored posts follow the same rule. The author sees the hidden state with a redacted body. Other regular readers and anonymous visitors no longer receive the post. The threshold can be changed in SQL with `update public.board_moderation_settings set report_threshold = 3;`. It takes effect when a new report arrives.

## Moderator actions

| Target | Actions |
| --- | --- |
| Post | `hide-post`, `unhide-post`, `delete-post`, `approve-post`, `remove-post` |
| Thread | `lock`, `unlock`, `pin`, `unpin`, `hide-thread`, `unhide-thread`, `approve-thread`, `remove-thread` |
| Report | `resolve-report`, `dismiss-report` |

The queue contains open reports, language flags on visible posts and thread titles, and posts hidden by reports. Each entry in `flagged` or `auto_hidden` has `id`, `thread_id`, `target_type`, `title`, and `queued_at`. The same page number applies independently to each section. `has_more` is true when any section has another page.

`approve-post` clears the flag, restores visibility if the reports hid the post, and resolves its open reports. `remove-post` soft-deletes the post and resolves its open reports. `approve-thread` clears the title flag. `remove-thread` hides the discussion, clears its title flag, and resolves open reports on its posts. Reports target individual posts. Use the post actions when deciding the outcome of those reports.

Moderator changes write an audit entry. Repeating a soft delete after it has succeeded leaves the original deletion and audit entry in place.

```sh
curl --silent --show-error --fail-with-body \
  "$BOARD_URL/api/board/mod/hide-post/" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  --data "$(jq -nc --arg id "$POST_ID" '{target:$id,reason:"Duplicate post"}')"
```

## Rate limits

Limits are per account, apply to moderators, and use rolling windows. `board_rate` serializes checks per account. The first post in a thread counts toward the post limit as well as the separate thread limit.

| Action | Production (default) | Staging profile |
| --- | --- | --- |
| Posts | 5 per minute and 60 per hour | 5 per minute and 200 per hour |
| New threads | 3 per 10 minutes | 30 per 10 minutes |
| Reports | 10 per hour | 40 per hour |
| Title and body edits combined | 20 per 10 minutes | 20 per 10 minutes |
| Upvote additions and removals combined | 30 per minute | 30 per minute |

The staging database has `public.board_settings.rate_profile` set to `staging`. The repository migrations leave the profile unset so new databases use the production defaults. Both profiles enforce five posts per minute per account.

Limits apply through the browser, the JSON API, and direct calls to the granted Supabase RPCs. Exceeding a limit returns HTTP 429 with `rate_limited`.

## Hosting and caching

Vercel Functions use `cle1` (Cleveland), the closest documented Vercel region to the staging and production Supabase databases in AWS `us-east-2` (Ohio). [Vercel regions](https://vercel.com/docs/regions)

The proxy maps signed-out board lists to an internal route that uses the anonymous Supabase client. Thread lists, including the threads list API, render fresh so moderation status changes appear on the next request. Individual discussions and personalized API responses also use private, no-store responses. The signed-out categories API has a 20-second CDN cache.

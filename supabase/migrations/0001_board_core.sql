-- The RPC owner is neither a table owner nor a BYPASSRLS role. Client roles
-- cannot assume it, and each public entry point sets a transaction-local site.
create role board_executor nologin noinherit nobypassrls;
grant board_executor to current_user;
create schema board_private;
revoke all on schema board_private from public, anon, authenticated;
grant usage, create on schema board_private to board_executor;
grant usage, create on schema public to board_executor;
grant usage on schema auth to board_executor;
grant execute on function auth.uid() to board_executor;

create table public.board_sites (
  id text primary key check (id ~ '^[a-z0-9][a-z0-9-]{0,47}$'),
  name text not null,
  domains text[] not null default '{}',
  base_url text not null check (base_url ~ '^https?://[^/?#]+/board$'),
  branding jsonb not null default '{}' check (jsonb_typeof(branding) = 'object'),
  llms_intro text not null default '',
  created_at timestamptz not null default now()
);

alter table public.board_sites enable row level security;
revoke all on public.board_sites from public, anon, authenticated;
create policy board_sites_public on public.board_sites for select to anon, authenticated, board_executor using (true);
grant select on public.board_sites to anon, authenticated, board_executor;

create function board_private.site_id() returns text
language sql stable set search_path = '' as $$
  select nullif(current_setting('board.site', true), '');
$$;
revoke all on function board_private.site_id() from public, anon, authenticated;
grant execute on function board_private.site_id() to board_executor;

CREATE OR REPLACE FUNCTION public.board_trim(value text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO ''
AS $function$
  select btrim(value, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
$function$;

create table public.board_categories (
  "id" uuid not null default gen_random_uuid(),
  "slug" text not null,
  "name" text not null,
  "description" text not null,
  "position" integer not null,
  "is_locked" boolean not null default false,
  "is_pinned" boolean not null default false,
  site_id text not null default board_private.site_id() references public.board_sites(id),
  constraint board_categories_pkey PRIMARY KEY (id),
  constraint board_categories_slug_key UNIQUE (site_id, slug),
  unique (site_id, id)
);

create table public.board_threads (
  "id" uuid not null default gen_random_uuid(),
  "category_id" uuid not null,
  "author_id" uuid,
  "title" text not null,
  "created_at" timestamp with time zone not null default now(),
  "edited_at" timestamp with time zone,
  "last_post_at" timestamp with time zone not null default now(),
  "reply_count" integer not null default 0,
  "is_locked" boolean not null default false,
  "is_pinned" boolean not null default false,
  "is_hidden" boolean not null default false,
  "deleted_at" timestamp with time zone,
  "flagged_at" timestamp with time zone,
  "bug_status" text,
  site_id text not null default board_private.site_id() references public.board_sites(id),
  constraint board_threads_title_check CHECK (((char_length(public.board_trim(title)) >= 3) AND (char_length(public.board_trim(title)) <= 150))),
  constraint board_threads_reply_count_check CHECK ((reply_count >= 0)),
  constraint board_threads_pkey PRIMARY KEY (id),
  constraint board_threads_category_id_fkey FOREIGN KEY (site_id, category_id) REFERENCES public.board_categories(site_id, id),
  constraint board_threads_author_id_fkey FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint board_threads_bug_status_check CHECK ((bug_status = ANY (ARRAY['open'::text, 'fixed'::text, 'duplicate'::text]))),
  unique (site_id, id)
);

CREATE INDEX board_thread_activity ON public.board_threads USING btree (site_id, category_id, is_pinned DESC, last_post_at DESC, id DESC);

CREATE INDEX board_recent_activity ON public.board_threads USING btree (site_id, last_post_at DESC, id DESC);

CREATE INDEX board_flagged_threads ON public.board_threads USING btree (site_id, flagged_at, id) WHERE ((flagged_at IS NOT NULL) AND (NOT is_hidden) AND (deleted_at IS NULL));

CREATE INDEX board_recent_thread_submissions ON public.board_threads USING btree (site_id, author_id, category_id, created_at DESC) WHERE (deleted_at IS NULL);

create table public.board_posts (
  "id" uuid not null default gen_random_uuid(),
  "thread_id" uuid not null,
  "author_id" uuid,
  "reply_to" uuid,
  "is_first" boolean not null default false,
  "body" text not null,
  "created_at" timestamp with time zone not null default now(),
  "edited_at" timestamp with time zone,
  "deleted_at" timestamp with time zone,
  "deleted_by" uuid,
  "is_hidden" boolean not null default false,
  "hidden_by" uuid,
  "hidden_reason" text,
  "flagged_at" timestamp with time zone,
  "auto_hidden_at" timestamp with time zone,
  site_id text not null default board_private.site_id() references public.board_sites(id),
  constraint board_posts_body_check CHECK (((char_length(public.board_trim(body)) >= 1) AND (char_length(public.board_trim(body)) <= 10000))),
  constraint board_posts_hidden_reason_check CHECK ((char_length(hidden_reason) <= 1000)),
  constraint board_posts_pkey PRIMARY KEY (id),
  constraint board_posts_thread_id_id_key UNIQUE (site_id, thread_id, id),
  constraint board_posts_thread_id_fkey FOREIGN KEY (site_id, thread_id) REFERENCES public.board_threads(site_id, id) ON DELETE CASCADE,
  constraint board_posts_author_id_fkey FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint board_posts_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint board_posts_hidden_by_fkey FOREIGN KEY (hidden_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint board_posts_thread_id_reply_to_fkey FOREIGN KEY (site_id, thread_id, reply_to) REFERENCES public.board_posts(site_id, thread_id, id),
  unique (site_id, id)
);

CREATE UNIQUE INDEX board_first_post ON public.board_posts USING btree (site_id, thread_id) WHERE is_first;

CREATE INDEX board_post_order ON public.board_posts USING btree (site_id, thread_id, is_first DESC, created_at, id);

CREATE INDEX board_visible_replies ON public.board_posts USING btree (site_id, thread_id, created_at DESC) WHERE ((NOT is_first) AND (NOT is_hidden) AND (deleted_at IS NULL));

CREATE INDEX board_flagged_posts ON public.board_posts USING btree (site_id, flagged_at, id) WHERE ((flagged_at IS NOT NULL) AND (NOT is_hidden) AND (deleted_at IS NULL));

CREATE INDEX board_auto_hidden_posts ON public.board_posts USING btree (site_id, auto_hidden_at, id) WHERE ((auto_hidden_at IS NOT NULL) AND (deleted_at IS NULL));

CREATE INDEX board_recent_reply_submissions ON public.board_posts USING btree (site_id, thread_id, author_id, created_at DESC) WHERE ((NOT is_first) AND (deleted_at IS NULL));

CREATE INDEX board_public_profile_activity ON public.board_posts USING btree (site_id, author_id, created_at DESC, id DESC) WHERE ((NOT is_hidden) AND (deleted_at IS NULL));

create table public.board_reactions (
  "post_id" uuid not null,
  "user_id" uuid not null,
  "kind" text not null default 'up'::text,
  site_id text not null default board_private.site_id() references public.board_sites(id),
  constraint board_reactions_kind_check CHECK ((kind = 'up'::text)),
  constraint board_reactions_pkey PRIMARY KEY (site_id, post_id, user_id),
  constraint board_reactions_post_id_fkey FOREIGN KEY (site_id, post_id) REFERENCES public.board_posts(site_id, id) ON DELETE CASCADE,
  constraint board_reactions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);

create table public.board_reports (
  "id" uuid not null default gen_random_uuid(),
  "post_id" uuid not null,
  "reporter_id" uuid,
  "reason" text not null,
  "details" text,
  "created_at" timestamp with time zone not null default now(),
  "status" text not null default 'open'::text,
  "resolved_at" timestamp with time zone,
  "resolved_by" uuid,
  site_id text not null default board_private.site_id() references public.board_sites(id),
  constraint board_reports_reason_check CHECK ((reason = ANY (ARRAY['spam'::text, 'abuse'::text, 'off_topic'::text, 'other'::text]))),
  constraint board_reports_details_check CHECK ((char_length(details) <= 1000)),
  constraint board_reports_status_check CHECK ((status = ANY (ARRAY['open'::text, 'resolved'::text, 'dismissed'::text]))),
  constraint board_reports_pkey PRIMARY KEY (id),
  constraint board_reports_post_id_fkey FOREIGN KEY (site_id, post_id) REFERENCES public.board_posts(site_id, id) ON DELETE CASCADE,
  constraint board_reports_reporter_id_fkey FOREIGN KEY (reporter_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint board_reports_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX board_open_report ON public.board_reports USING btree (site_id, post_id, reporter_id) WHERE (status = 'open'::text);

CREATE INDEX board_report_queue ON public.board_reports USING btree (site_id, created_at, id) WHERE (status = 'open'::text);

create table public.board_mod_log (
  "id" uuid not null default gen_random_uuid(),
  "actor_id" uuid,
  "action" text not null,
  "target_type" text not null,
  "target_id" uuid not null,
  "details" jsonb not null default '{}'::jsonb,
  "created_at" timestamp with time zone not null default now(),
  site_id text not null default board_private.site_id() references public.board_sites(id),
  constraint board_mod_log_pkey PRIMARY KEY (id),
  check (target_type in ('post', 'thread', 'report', 'category'))
);

CREATE INDEX board_mod_log_recent ON public.board_mod_log USING btree (site_id, created_at DESC, id DESC);

create table public.board_rate_events (
  "actor_id" uuid not null,
  "kind" text not null,
  "created_at" timestamp with time zone not null,
  site_id text not null default board_private.site_id() references public.board_sites(id),
  constraint board_rate_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES auth.users(id) ON DELETE CASCADE
);

CREATE INDEX board_rate_actor ON public.board_rate_events USING btree (site_id, actor_id, created_at);

create table public.board_wordlist (
  "term" text not null,
  "tier" text not null,
  site_id text not null default board_private.site_id() references public.board_sites(id),
  constraint board_wordlist_term_check CHECK (((term COLLATE "C") ~ '^[a-z]+$'::text)),
  constraint board_wordlist_tier_check CHECK ((tier = ANY (ARRAY['block'::text, 'flag'::text]))),
  constraint board_wordlist_pkey PRIMARY KEY (site_id, term)
);

create table public.board_word_allowlist (
  "term" text not null,
  site_id text not null default board_private.site_id() references public.board_sites(id),
  constraint board_word_allowlist_term_check CHECK (((term COLLATE "C") ~ '^[a-z]+$'::text)),
  constraint board_word_allowlist_pkey PRIMARY KEY (site_id, term)
);

create table public.board_moderation_settings (
  "singleton" boolean not null default true,
  "report_threshold" integer not null default 3,
  site_id text not null default board_private.site_id() references public.board_sites(id),
  constraint board_moderation_settings_singleton_check CHECK (singleton),
  constraint board_moderation_settings_report_threshold_check CHECK ((report_threshold > 0)),
  constraint board_moderation_settings_pkey PRIMARY KEY (site_id, singleton)
);

create table public.board_settings (
  "key" text not null,
  "value" text not null,
  site_id text not null default board_private.site_id() references public.board_sites(id),
  constraint board_settings_pkey PRIMARY KEY (site_id, key)
);

create table public.board_profiles (
  site_id text not null default board_private.site_id() references public.board_sites(id),
  user_id uuid not null references auth.users(id) on delete cascade,
  handle text not null check (handle ~ '^[a-z0-9][a-z0-9_-]{2,29}$'),
  display_name text not null check (char_length(display_name) between 1 and 80),
  avatar_url text,
  role text not null default 'member' check (role in ('member', 'moderator', 'admin')),
  created_at timestamptz not null default now(),
  primary key (site_id, user_id)
);
create unique index board_handle_per_site on public.board_profiles(site_id, lower(handle));

-- Scoped policies are the common isolation layer for projections, nested RPC
-- calls, moderation triggers, and every query in a write transaction.
do $$
declare
  relation text;
begin
  foreach relation in array array['board_categories', 'board_threads', 'board_posts', 'board_reactions', 'board_reports', 'board_mod_log', 'board_rate_events', 'board_wordlist', 'board_word_allowlist', 'board_moderation_settings', 'board_settings', 'board_profiles']
  loop
    execute format('alter table public.%I enable row level security', relation);
    execute format('revoke all on public.%I from public, anon, authenticated', relation);
    execute format('grant select, insert, update, delete on public.%I to board_executor', relation);
    execute format('create policy board_scope on public.%I to board_executor using (site_id = board_private.site_id()) with check (site_id = board_private.site_id())', relation);
  end loop;
end;
$$;
create policy board_categories_public on public.board_categories for select to anon, authenticated using (true);
grant select on public.board_categories to anon, authenticated;

create index board_title_search on public.board_threads using gin (to_tsvector('english', title)) where not is_hidden and deleted_at is null;
create index board_body_search on public.board_posts using gin (to_tsvector('english', body)) where not is_hidden and deleted_at is null;

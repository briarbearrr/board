-- Reference implementations are private so every external call must go
-- through a wrapper that establishes and validates tenant context.
set check_function_bodies = off;

create function board_private.is_moderator() returns boolean
language sql stable set search_path = '' as $$
  select exists (select from public.board_profiles where user_id = auth.uid() and role in ('moderator', 'admin'));
$$;

create function board_private.scope(p_site text) returns void
language plpgsql set search_path = '' as $$
begin
  if not exists (select from public.board_sites where id = p_site) then
    perform board_private.board_error(404, 'not_found', 'Board site not found.');
  end if;
  perform set_config('board.site', p_site, true);
end;
$$;

CREATE FUNCTION board_private.board_error(status integer, code text, message text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  raise sqlstate 'PGRST' using
    message = jsonb_build_object('code', code, 'message', message, 'details', null, 'hint', null)::text,
    detail = jsonb_build_object('status', status, 'headers', '{}'::jsonb)::text;
end;
$function$;

CREATE FUNCTION board_private.board_actor()
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
begin
  if actor is null then
    perform board_private.board_error(401, 'sign_in_required', 'Sign in to continue.');
  end if;
  if not exists (select from public.board_profiles where user_id = actor) then
    perform board_private.board_error(403, 'profile_required', 'Join this board to continue.');
  end if;
  return actor;
end;
$function$;

CREATE FUNCTION board_private.board_rate(event_kind text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := board_private.board_actor();
  stamp timestamptz;
  limits record;
  exceeded boolean;
begin
  -- Serialize all rate checks for a user, including across different threads.
  perform pg_advisory_xact_lock(hashtextextended('board:' || board_private.site_id() || ':' || actor::text, 0));
  stamp := clock_timestamp();
  select * into strict limits from board_private.board_rate_limits();
  delete from public.board_rate_events where actor_id = actor and created_at <= stamp - interval '1 hour';
  select case event_kind
    when 'post' then count(*) filter (where created_at > stamp - interval '1 minute') >= limits.posts_per_minute
      or count(*) >= limits.posts_per_hour
    when 'thread' then count(*) filter (where created_at > stamp - interval '10 minutes') >= limits.threads_per_ten_minutes
    when 'report' then count(*) >= limits.reports_per_hour
    when 'edit' then count(*) filter (where created_at > stamp - interval '10 minutes') >= limits.edits_per_ten_minutes
    when 'reaction' then count(*) filter (where created_at > stamp - interval '1 minute') >= limits.reactions_per_minute
  end into exceeded
  from public.board_rate_events where actor_id = actor and kind = event_kind;
  if exceeded then
    perform board_private.board_error(429, 'rate_limited', 'Too many board actions. Wait before trying again.');
  end if;
  insert into public.board_rate_events values (actor, event_kind, stamp);
end;
$function$;

CREATE FUNCTION board_private.board_can_read_thread(thread board_threads)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select (not thread.is_hidden and thread.deleted_at is null) or board_private.is_moderator();
$function$;

CREATE FUNCTION board_private.board_can_read_post(post board_posts)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select not post.is_hidden or (auth.uid() is not null and post.author_id is not distinct from auth.uid()) or board_private.is_moderator();
$function$;

CREATE FUNCTION board_private.board_write_thread(target uuid, require_open boolean)
 RETURNS board_threads
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  thread public.board_threads;
  category_locked boolean;
begin
  perform board_private.board_actor();
  select * into thread from public.board_threads where id = target for update;
  if not found or not board_private.board_can_read_thread(thread) then
    perform board_private.board_error(404, 'not_found', 'Thread not found.');
  end if;
  if require_open and not board_private.is_moderator() then
    select is_locked into category_locked from public.board_categories where id = thread.category_id for share;
    if category_locked or thread.is_locked then
      perform board_private.board_error(409, 'locked', 'This discussion is locked.');
    end if;
  end if;
  return thread;
end;
$function$;

CREATE FUNCTION board_private.board_insert_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  category_locked boolean;
begin
  new.author_id := board_private.board_actor();
  new.created_at := clock_timestamp();
  if tg_table_name = 'board_threads' then
    select is_locked into category_locked from public.board_categories where id = new.category_id for share;
    if category_locked and not board_private.is_moderator() then
      perform board_private.board_error(409, 'locked', 'This category is locked.');
    end if;
    perform board_private.board_rate('thread');
    new.title := public.board_trim(new.title);
    new.last_post_at := new.created_at;
  else
    perform board_private.board_write_thread(new.thread_id, true);
    if new.reply_to is not null and not exists (
      select from public.board_posts p
      where p.id = new.reply_to and p.thread_id = new.thread_id and not p.is_hidden and p.deleted_at is null
    ) then
      perform board_private.board_error(422, 'invalid_reply', 'Choose a visible post in this thread to reply to.');
    end if;
    perform board_private.board_rate('post');
    new.body := public.board_trim(new.body);
  end if;
  return new;
end;
$function$;

CREATE FUNCTION board_private.board_edit_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  previous jsonb := to_jsonb(old);
  proposed jsonb := to_jsonb(new);
  actor uuid := auth.uid();
begin
  if proposed = previous then return new; end if;
  if current_setting('board.rescan', true) = 'on'
    and old.flagged_at is null and new.flagged_at is not null
    and proposed - 'flagged_at' = previous - 'flagged_at' then
    return new;
  end if;
  if tg_table_name = 'board_threads' then
    if pg_trigger_depth() > 1 then
      if proposed - array['last_post_at', 'reply_count'] = previous - array['last_post_at', 'reply_count'] then
        return new;
      end if;
      if new.author_id is null and proposed - 'author_id' = previous - 'author_id' then
        return new;
      end if;
    end if;
    if board_private.is_moderator() and proposed - array['is_locked', 'is_hidden', 'is_pinned', 'flagged_at', 'bug_status'] =
      previous - array['is_locked', 'is_hidden', 'is_pinned', 'flagged_at', 'bug_status'] then
      return new;
    end if;
    if proposed - 'title' is distinct from previous - 'title' then
      perform board_private.board_error(403, 'forbidden', 'Only the title can be edited.');
    end if;
    new.title := public.board_trim(new.title);
  else
    if pg_trigger_depth() > 1 and
      (new.author_id is null or new.author_id is not distinct from old.author_id) and
      (new.deleted_by is null or new.deleted_by is not distinct from old.deleted_by) and
      (new.hidden_by is null or new.hidden_by is not distinct from old.hidden_by) and
      proposed - array['author_id', 'deleted_by', 'hidden_by'] = previous - array['author_id', 'deleted_by', 'hidden_by'] then
      return new;
    end if;
    -- The report trigger runs while the report RPC holds the thread lock.
    if ((pg_trigger_depth() > 1 and not old.is_hidden and new.is_hidden
          and old.auto_hidden_at is null and new.auto_hidden_at is not null
          and new.hidden_by is null and new.hidden_reason = 'auto: reports')
        or board_private.is_moderator())
      and proposed - array['is_hidden', 'hidden_by', 'hidden_reason', 'auto_hidden_at', 'flagged_at'] =
      previous - array['is_hidden', 'hidden_by', 'hidden_reason', 'auto_hidden_at', 'flagged_at'] then
      return new;
    end if;
    if actor is not null and (old.author_id = actor or board_private.is_moderator()) and
      old.deleted_at is null and new.deleted_at is not null and new.deleted_by = actor and
      proposed - array['deleted_at', 'deleted_by'] = previous - array['deleted_at', 'deleted_by'] then
      return new;
    end if;
    if proposed - 'body' is distinct from previous - 'body' then
      perform board_private.board_error(403, 'forbidden', 'Only the body can be edited.');
    end if;
    new.body := public.board_trim(new.body);
  end if;
  if old.author_id is distinct from board_private.board_actor() then
    perform board_private.board_error(403, 'forbidden', 'Only the author can edit this content.');
  end if;
  if old.deleted_at is not null then
    perform board_private.board_error(404, 'not_found', 'Content not found.');
  end if;
  perform board_private.board_rate('edit');
  new.edited_at := clock_timestamp();
  return new;
end;
$function$;

CREATE FUNCTION board_private.board_update_activity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  update public.board_threads t
  set reply_count = activity.replies,
      last_post_at = greatest(t.created_at, activity.latest)
  from (
    select count(*) filter (where not is_first)::integer as replies, max(created_at) as latest
    from public.board_posts where thread_id = new.thread_id and not is_hidden and deleted_at is null
  ) activity
  where t.id = new.thread_id;
  return null;
end;
$function$;

CREATE FUNCTION board_private.board_report_rate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform board_private.board_rate('report');
  new.reporter_id := board_private.board_actor();
  new.created_at := clock_timestamp();
  return new;
end;
$function$;

CREATE FUNCTION board_private.board_log_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  raise exception 'The board moderation log is append only' using errcode = '42501';
end;
$function$;

CREATE FUNCTION board_private.board_categories_list()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg((to_jsonb(c) - 'site_id') || jsonb_build_object('thread_count', (
    select count(*) from public.board_threads t where t.category_id = c.id and board_private.board_can_read_thread(t)
  )) order by c.is_pinned desc, c.position, c.slug), '[]'::jsonb)
  from public.board_categories c;
$function$;

CREATE FUNCTION board_private.board_thread_json(thread board_threads, category board_categories)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select (to_jsonb(thread) - 'site_id' - 'flagged_at' - 'bug_status') || jsonb_build_object('title', board_private.board_strip_bidi(thread.title),
    'category', category.slug, 'category_name', category.name,
    'category_locked', category.is_locked, 'author', (
      select jsonb_build_object('id', profile.user_id, 'handle', profile.handle, 'display_name', board_private.board_strip_bidi(profile.display_name),
        'avatar_url', profile.avatar_url)
      from public.board_profiles profile where profile.user_id = thread.author_id
    )) || case when category.slug = 'bugs'
      then jsonb_build_object('bug_status', coalesce(thread.bug_status, 'open'))
      else '{}'::jsonb end;
$function$;

CREATE FUNCTION board_private.board_check_page(page integer)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if page is null or page not between 1 and 10000 then
    perform board_private.board_error(400, 'invalid_page', 'Page must be an integer from 1 to 10000.');
  end if;
end;
$function$;

CREATE FUNCTION board_private.board_thread_read(target uuid, page integer DEFAULT 1, focus uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  page_size constant integer := 15;
  thread public.board_threads;
  category public.board_categories;
  moderator boolean := board_private.is_moderator();
  actor uuid := auth.uid();
  total_posts bigint;
  total_pages bigint;
begin
  perform board_private.board_check_page(page);
  select * into thread from public.board_threads where id = target;
  if not found or not board_private.board_can_read_thread(thread) then
    perform board_private.board_error(404, 'not_found', 'Thread not found.');
  end if;
  select * into strict category from public.board_categories where id = thread.category_id;
  if focus is not null then
    select ((numbered.n - 1) / page_size + 1)::integer into page
    from (
      select p.id, row_number() over (order by p.is_first desc, p.created_at, p.id) as n
      from public.board_posts p where p.thread_id = target and board_private.board_can_read_post(p)
    ) numbered where numbered.id = focus;
    if not found then perform board_private.board_error(404, 'not_found', 'Post not found.'); end if;
  end if;
  select count(*) into total_posts
  from public.board_posts p where p.thread_id = target and board_private.board_can_read_post(p);
  total_pages := greatest(1, (total_posts + page_size - 1) / page_size);
  page := least(page, total_pages);
  return (
    with selected as (
      select p as post, row_number() over (order by p.is_first desc, p.created_at, p.id) as n
      from public.board_posts p where p.thread_id = target and board_private.board_can_read_post(p)
      order by p.is_first desc, p.created_at, p.id limit (page_size + 1) offset (page - 1) * page_size
    )
    select jsonb_build_object('thread', board_private.board_thread_json(thread, category), 'page', page, 'has_more', count(*) > page_size,
      'total_pages', total_pages,
      'newer_replies', greatest(0, total_posts - page * page_size),
      'latest_post_id', (
        select p.id from public.board_posts p
        where p.thread_id = target and board_private.board_can_read_post(p)
        order by p.is_first asc, p.created_at desc, p.id desc limit 1
      ),
      'posts', coalesce(jsonb_agg(board_private.board_post_json(post, moderator, actor) order by n) filter (where n <= page * page_size), '[]'::jsonb))
    from selected
  );
end;
$function$;

CREATE FUNCTION board_private.board_create_thread(category_slug text, title text, body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := board_private.board_actor();
  clean_title text := board_private.board_required_title(title);
  clean_body text := board_private.board_required_body(body);
  category public.board_categories;
  thread public.board_threads;
  post public.board_posts;
  recent_since timestamptz;
begin
  select * into category from public.board_categories where slug = category_slug for share;
  if not found then perform board_private.board_error(404, 'not_found', 'Category not found.'); end if;
  -- Take the same lock as the rate trigger, before looking for a retry.
  perform pg_advisory_xact_lock(hashtextextended('board:' || board_private.site_id() || ':' || actor::text, 0));
  recent_since := clock_timestamp() - interval '10 seconds';
  select t.* into thread
  from public.board_threads t join public.board_posts p on p.thread_id = t.id and p.is_first
  where t.category_id = category.id and t.author_id = actor and t.deleted_at is null
    and board_private.board_can_read_thread(t) and p.deleted_at is null
    and t.created_at >= recent_since
    and t.title = clean_title and p.body = clean_body
  order by t.created_at desc limit 1;
  if found then
    select * into strict post from public.board_posts where thread_id = thread.id and is_first;
  else
    insert into public.board_threads (category_id, title, bug_status)
      values (category.id, clean_title, case when category.slug = 'bugs' then 'open' end)
      returning * into thread;
    insert into public.board_posts (thread_id, is_first, body)
      values (thread.id, true, clean_body) returning * into post;
    select * into strict thread from public.board_threads where id = post.thread_id;
  end if;
  return jsonb_build_object('id', thread.id, 'post_id', post.id,
    'thread', board_private.board_thread_json(thread, category),
    'post', board_private.board_post_json(post, board_private.is_moderator(), actor));
end;
$function$;

CREATE FUNCTION board_private.board_add_post(target uuid, body text, reply_to uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := board_private.board_actor();
  clean_body text := board_private.board_required_body(body);
  post public.board_posts;
  recent_since timestamptz;
begin
  -- Hold the thread lock across the lookup and insert. The separate SELECT
  -- sees any reply committed by the request that previously held the lock.
  perform board_private.board_write_thread(target, true);
  recent_since := clock_timestamp() - interval '10 seconds';
  select p.* into post from public.board_posts p
  where p.thread_id = target and p.author_id = actor and not p.is_first and p.deleted_at is null
    and p.created_at >= recent_since
    and p.body = clean_body and p.reply_to is not distinct from board_add_post.reply_to
  order by p.created_at desc limit 1;
  if not found then
    insert into public.board_posts (thread_id, body, reply_to)
      values (target, clean_body, reply_to) returning * into post;
  end if;
  return board_private.board_post_json(post, board_private.is_moderator(), actor);
end;
$function$;

CREATE FUNCTION board_private.board_write_post(target uuid)
 RETURNS board_posts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  thread uuid;
  post public.board_posts;
begin
  perform board_private.board_actor();
  select thread_id into thread from public.board_posts where id = target;
  if not found then perform board_private.board_error(404, 'not_found', 'Post not found.'); end if;
  perform board_private.board_write_thread(thread, false);
  select * into post from public.board_posts where id = target;
  if not found or not board_private.board_can_read_post(post) then
    perform board_private.board_error(404, 'not_found', 'Post not found.');
  end if;
  return post;
end;
$function$;

CREATE FUNCTION board_private.board_edit_post(target uuid, body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  post public.board_posts := board_private.board_write_post(target);
begin
  if post.deleted_at is not null then perform board_private.board_error(404, 'not_found', 'Post not found.'); end if;
  if post.author_id is distinct from auth.uid() then
    perform board_private.board_error(403, 'forbidden', 'Only the author can edit this post.');
  end if;
  update public.board_posts set body = board_private.board_required_body(board_edit_post.body) where id = target returning * into post;
  return board_private.board_post_json(post, board_private.is_moderator(), auth.uid());
end;
$function$;

CREATE FUNCTION board_private.board_edit_thread(target uuid, title text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  thread public.board_threads := board_private.board_write_thread(target, false);
  category public.board_categories;
begin
  if thread.deleted_at is not null then perform board_private.board_error(404, 'not_found', 'Thread not found.'); end if;
  if thread.author_id is distinct from auth.uid() then
    perform board_private.board_error(403, 'forbidden', 'Only the author can edit this thread title.');
  end if;
  update public.board_threads set title = board_private.board_required_title(board_edit_thread.title)
  where id = target returning * into thread;
  select * into strict category from public.board_categories where id = thread.category_id;
  return board_private.board_thread_json(thread, category);
end;
$function$;

CREATE FUNCTION board_private.board_delete_post(target uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  post public.board_posts := board_private.board_write_post(target);
  actor uuid := auth.uid();
begin
  if post.deleted_at is not null then
    perform board_private.board_error(404, 'not_found', 'Post not found.');
  end if;
  if not board_private.is_moderator() and post.author_id is distinct from actor then
    perform board_private.board_error(403, 'forbidden', 'Only the author or a moderator can delete this post.');
  end if;
  update public.board_posts set deleted_at = clock_timestamp(), deleted_by = actor where id = target;
  if board_private.is_moderator() then
    insert into public.board_mod_log (actor_id, action, target_type, target_id)
      values (actor, 'delete-post', 'post', target);
  end if;
  return jsonb_build_object('id', target, 'thread_id', post.thread_id);
end;
$function$;

CREATE FUNCTION board_private.board_report_post(target uuid, reason text, details text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  post public.board_posts := board_private.board_write_post(target);
  report uuid;
begin
  if post.is_hidden or post.deleted_at is not null then
    perform board_private.board_error(404, 'not_found', 'Post not found.');
  end if;
  if post.author_id = auth.uid() then
    perform board_private.board_error(403, 'forbidden', 'You cannot report your own post.');
  end if;
  insert into public.board_reports (post_id, reason, details)
    values (target, reason, nullif(public.board_trim(details), '')) returning id into report;
  return jsonb_build_object('id', report);
exception when unique_violation then
  perform board_private.board_error(409, 'already_reported', 'You already have an open report for this post.');
  return null;
end;
$function$;

CREATE FUNCTION board_private.board_react_post(target uuid, enabled boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  post public.board_posts := board_private.board_write_post(target);
  actor uuid := auth.uid();
begin
  if post.is_hidden or post.deleted_at is not null then
    perform board_private.board_error(404, 'not_found', 'Post not found.');
  end if;
  if enabled is null then perform board_private.board_error(422, 'invalid_input', 'Choose a reaction state.'); end if;
  if enabled then
    if post.author_id = actor then
      perform board_private.board_error(403, 'forbidden', 'You cannot upvote your own post.');
    end if;
    insert into public.board_reactions (post_id, user_id) values (target, actor) on conflict do nothing;
  else
    delete from public.board_reactions where post_id = target and user_id = actor;
  end if;
  if found then perform board_private.board_rate('reaction'); end if;
  return jsonb_build_object('id', target, 'viewer_upvoted', enabled,
    'upvotes', (select count(*) from public.board_reactions where post_id = target));
end;
$function$;

CREATE FUNCTION board_private.board_require_moderator()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  perform board_private.board_actor();
  if not board_private.is_moderator() then
    perform board_private.board_error(403, 'forbidden', 'Moderator access is required.');
  end if;
end;
$function$;

CREATE FUNCTION board_private.board_moderate(action text, target uuid, reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  target_type text;
  reported_post uuid;
begin
  perform board_private.board_require_moderator();
  if action in ('lock-category', 'unlock-category', 'pin-category', 'unpin-category') then
    target_type := 'category';
    update public.board_categories
    set is_locked = case when action in ('lock-category', 'unlock-category') then action = 'lock-category' else is_locked end,
        is_pinned = case when action in ('pin-category', 'unpin-category') then action = 'pin-category' else is_pinned end
    where id = target;
    if not found then perform board_private.board_error(404, 'not_found', 'Category not found.'); end if;
  elsif action = 'delete-post' then
    return board_private.board_delete_post(target);
  elsif action in ('hide-post', 'unhide-post', 'approve-post', 'remove-post') then
    target_type := 'post';
    perform board_private.board_write_post(target);
    if action = 'remove-post' then
      update public.board_posts set deleted_at = clock_timestamp(), deleted_by = actor
      where id = target and deleted_at is null;
    end if;
    update public.board_posts p
    set is_hidden = case
          when action = 'hide-post' then true
          when action = 'unhide-post' or (action = 'approve-post' and p.auto_hidden_at is not null) then false
          else p.is_hidden end,
        hidden_by = case when action = 'hide-post' then actor
          when action = 'remove-post' or (action = 'approve-post' and p.auto_hidden_at is null) then p.hidden_by end,
        hidden_reason = case when action = 'hide-post' then nullif(public.board_trim(reason), '')
          when action = 'remove-post' or (action = 'approve-post' and p.auto_hidden_at is null) then p.hidden_reason end,
        auto_hidden_at = null,
        flagged_at = case when action not in ('approve-post', 'remove-post') then p.flagged_at end
    where p.id = target;
    if action in ('approve-post', 'remove-post') then
      update public.board_reports set status = 'resolved', resolved_by = actor, resolved_at = clock_timestamp()
      where post_id = target and status = 'open';
    end if;
  elsif action = 'set-status' then
    -- This action uses the existing third RPC argument for the status.
    if reason is null or reason not in ('open', 'fixed', 'duplicate') then
      perform board_private.board_error(422, 'invalid_input', 'Choose a bug status.');
    end if;
    target_type := 'thread';
    perform board_private.board_write_thread(target, false);
    update public.board_threads t set bug_status = reason
    from public.board_categories c
    where t.id = target and t.category_id = c.id and c.slug = 'bugs';
    if not found then
      perform board_private.board_error(422, 'invalid_input', 'Only bug threads have a status.');
    end if;
  elsif action in ('lock', 'unlock', 'pin', 'unpin', 'hide-thread', 'unhide-thread', 'approve-thread', 'remove-thread') then
    target_type := 'thread';
    perform board_private.board_write_thread(target, false);
    update public.board_threads t
    set is_locked = case when action in ('lock', 'unlock') then action = 'lock' else t.is_locked end,
        is_pinned = case when action in ('pin', 'unpin') then action = 'pin' else t.is_pinned end,
        is_hidden = case when action in ('hide-thread', 'unhide-thread', 'remove-thread') then action <> 'unhide-thread' else t.is_hidden end,
        flagged_at = case when action not in ('approve-thread', 'remove-thread') then t.flagged_at end
    where t.id = target;
    if action = 'remove-thread' then
      update public.board_reports r set status = 'resolved', resolved_by = actor, resolved_at = clock_timestamp()
      from public.board_posts p where p.thread_id = target and p.id = r.post_id and r.status = 'open';
    end if;
  elsif action in ('resolve-report', 'dismiss-report') then
    target_type := 'report';
    select post_id into reported_post from public.board_reports where id = target and status = 'open';
    if not found then perform board_private.board_error(404, 'not_found', 'Open report not found.'); end if;
    perform board_private.board_write_post(reported_post);
    update public.board_reports
    set status = case when action = 'resolve-report' then 'resolved' else 'dismissed' end,
        resolved_by = actor, resolved_at = clock_timestamp()
    where id = target and status = 'open';
    if not found then perform board_private.board_error(404, 'not_found', 'Open report not found.'); end if;
  else
    perform board_private.board_error(400, 'invalid_action', 'Unknown moderation action.');
  end if;
  insert into public.board_mod_log (actor_id, action, target_type, target_id, details)
    values (actor, action, target_type, target, case when action = 'hide-post' then
      jsonb_strip_nulls(jsonb_build_object('reason', nullif(public.board_trim(reason), ''))) when action = 'set-status' then jsonb_build_object('status', reason) else '{}'::jsonb end);
  return jsonb_build_object('id', target);
end;
$function$;

CREATE FUNCTION board_private.board_moderation_queue(page integer DEFAULT 1)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform board_private.board_require_moderator();
  perform board_private.board_check_page(page);
  return (
    with reports as (
      select r.*, p.thread_id, board_private.board_strip_bidi(t.title) as title
      from public.board_reports r join public.board_posts p on p.id = r.post_id
      join public.board_threads t on t.id = p.thread_id
      where r.status = 'open' order by r.created_at, r.id limit 51 offset (page - 1) * 50
    ), flagged as (
      select * from (
        select t.id, t.id as thread_id, 'thread' as target_type, board_private.board_strip_bidi(t.title) as title, t.flagged_at as queued_at
        from public.board_threads t
        where t.flagged_at is not null and not t.is_hidden and t.deleted_at is null
        union all
        select p.id, p.thread_id, 'post', board_private.board_strip_bidi(t.title) as title, p.flagged_at
        from public.board_posts p join public.board_threads t on t.id = p.thread_id
        where p.flagged_at is not null and not p.is_hidden and p.deleted_at is null
          and not t.is_hidden and t.deleted_at is null
      ) items order by queued_at, target_type, id limit 51 offset (page - 1) * 50
    ), auto_hidden as (
      select p.id, p.thread_id, 'post' as target_type, board_private.board_strip_bidi(t.title) as title, p.auto_hidden_at as queued_at
      from public.board_posts p join public.board_threads t on t.id = p.thread_id
      where p.auto_hidden_at is not null and p.deleted_at is null
        and not t.is_hidden and t.deleted_at is null
      order by queued_at, p.id limit 51 offset (page - 1) * 50
    ), log as (
      select * from public.board_mod_log order by created_at desc, id desc limit 50
    )
    select jsonb_build_object(
      'page', page,
      'has_more', (select count(*) > 50 from reports) or (select count(*) > 50 from flagged)
        or (select count(*) > 50 from auto_hidden),
      'reports', (select coalesce(jsonb_agg((to_jsonb(r) - 'site_id') order by created_at, id), '[]'::jsonb)
        from (select * from reports order by created_at, id limit 50) r),
      'flagged', (select coalesce(jsonb_agg(to_jsonb(f) order by queued_at, target_type, id), '[]'::jsonb)
        from (select * from flagged order by queued_at, target_type, id limit 50) f),
      'auto_hidden', (select coalesce(jsonb_agg(to_jsonb(a) order by queued_at, id), '[]'::jsonb)
        from (select * from auto_hidden order by queued_at, id limit 50) a),
      'log', (select coalesce(jsonb_agg((to_jsonb(log) - 'site_id') order by created_at desc, id desc), '[]'::jsonb) from log)
    )
  );
end;
$function$;

CREATE FUNCTION board_private.board_normalize_text(value text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO ''
AS $function$
  select regexp_replace(
    translate(normalize(lower(normalize(value, NFKC)), NFD),
      'аеорсухікмтвнјѕԁԛԝαεορυχικμτνβησϲϳⅼøłđıһԍӏ',
      'aeopcyxikmtbhjsdqwaeopyxikmtvbnscjloldihgl'),
    U&'[\0300-\036F\00AD\034F\061C\180E\200B-\200F\202A-\202E\2060-\206F\FE00-\FE0F\FEFF]', '', 'g');
$function$;

CREATE FUNCTION board_private.board_content_tier(value text)
 RETURNS text
 LANGUAGE sql
 STABLE STRICT
 SET search_path TO ''
AS $function$
  with normalized as (
    -- Hex fragments with multiple digits are identifier candidates. Keep a
    -- barrier so spaced matching cannot join the text on either side.
    -- Preserve conventional flag-tier spellings like a55 and 45535.
    select regexp_replace(regexp_replace(board_private.board_normalize_text(value) collate pg_catalog."C",
      '([a-z0-9])[''’]s(?![a-z0-9])', '\1s', 'g'),
      '(?<![a-z0-9])(?!(?:[a4]5{2,}(?:[e3]5+)?)(?![a-z0-9]))' ||
      '[a-f]*[0-9][a-f]*[0-9][a-f0-9]*(?![a-z0-9])', ' ~ ', 'g') as input
  ), spellings as (
    select distinct replace(candidate, 'ph', 'f') as phonetic, candidate
    from normalized cross join lateral (values
      (input),
      (translate(input, '01345789@$!+', 'oieastbgasit')),
      (translate(input, '01345789@$!+', 'oleastbgasit'))
    ) as spelling(candidate)
  ), variants as (
    select distinct btrim(regexp_replace(spelling, '[^a-z0-9~]+', ' ', 'g')) as tokens
    from spellings cross join lateral (values (candidate), (phonetic)) as forms(spelling)
  ), screened as (
    select string_agg(case when a.term is null then token else '#' end, ' ' order by position) as tokens
    from variants cross join lateral unnest(string_to_array(tokens, ' ')) with ordinality as words(token, position)
    left join public.board_word_allowlist a on a.term = token
    group by variants.tokens
  ), masked as (
    -- Ignore formatting at the edges, and only treat symbols inside one token as masks.
    select distinct candidate.token
    from spellings cross join lateral regexp_split_to_table(phonetic, '[^a-z0-9*@#$!?+%]+') as words(token)
    cross join lateral (values (btrim(words.token, '*@#$!?+%'))) as candidate(token)
    where candidate.token ~ '[*@#$!?+%]'
  ), patterns as materialized (
    select tier,
      -- Only these flag-tier stems can match inside a compound. Short stems
      -- such as "ass" still need the existing token boundaries.
      tier = 'flag' and term in ('shit', 'fuck', 'fvck') as match_compound,
      regexp_replace(term, '(([a-z])\2*)', '\1\2*', 'g') as word_pattern,
      -- A compound can span ordinary words such as "apes hit".
      -- The base terms still cover spaced profanity.
      case when term in ('apeshit', 'horseshit') then null
        when length(term) >= 4 then regexp_replace(term, '([a-z])', '\1+ *', 'g')
        when length(term) = 3 then regexp_replace(term, '^(.)(.)(.)$', '\1+ +\2+ +\3+') end as spaced_pattern,
      case when length(term) >= 3 then left(term, 1) || '+' ||
        regexp_replace(substr(term, 2, length(term) - 2), '([a-z])', '(\1+|[*@#$!?+%])', 'g') ||
        right(term, 1) || '+' end as mask_pattern,
      regexp_replace(term, '[aeiou]', '', 'g') as consonants
    from public.board_wordlist
  )
  select w.tier from patterns w
  where exists (
    select from screened s
    where s.tokens ~ ('(^| )' || w.word_pattern || '( |$)')
      or (w.match_compound and s.tokens ~ w.word_pattern)
      or s.tokens ~ ('(^| )' || w.spaced_pattern || '( |$)')
      or (w.tier = 'block' and length(w.consonants) >= 4
        and s.tokens ~ ('(^| )' || w.consonants || '( |$)'))
  ) or exists (
    select from masked m where m.token ~ ('^' || w.mask_pattern || '$')
      or (w.match_compound and m.token ~ w.mask_pattern)
  )
  union all
  -- Keep short evasion stems token-bound and use the existing allowlist and ID barriers.
  -- Block still sorts before flag.
  select 'flag' from screened
  where tokens ~ '(^| )(foo+k+|fuk+)(s|ed|ers?|ing?|able)?( |$)'
     or tokens ~ '(^| )(shyt(s|ty)?|azz(es|holes?)?)( |$)'
  order by tier limit 1;
$function$;

CREATE FUNCTION board_private.board_screen_content()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  tier text;
  content text;
begin
  case tg_table_name
    when 'board_profiles' then
      if tg_op = 'INSERT' or new.display_name is distinct from old.display_name then
        if char_length(btrim(new.display_name)) <= 80 then
          tier := board_private.board_content_tier(btrim(new.display_name));
        end if;
      end if;
      if tier is distinct from 'block' and char_length(new.handle) <= 30
        and (tg_op = 'INSERT' or new.handle is distinct from old.handle) then
        tier := board_private.board_content_tier(new.handle);
      end if;
    when 'board_threads' then
      if tg_op = 'UPDATE' and new.title is not distinct from old.title then return new; end if;
      if char_length(new.title) > 150 then return new; end if;
      if tg_op = 'UPDATE' and board_private.board_content_tier(old.title) is distinct from 'flag' then
        new.flagged_at := null;
      end if;
      content := new.title;
      tier := board_private.board_content_tier(content);
    when 'board_posts' then
      if tg_op = 'UPDATE' and new.body is not distinct from old.body then return new; end if;
      if char_length(new.body) > 10000 then return new; end if;
      if tg_op = 'UPDATE' and board_private.board_content_tier(old.body) is distinct from 'flag' then
        new.flagged_at := null;
      end if;
      content := new.body;
      tier := board_private.board_content_tier(content);
  end case;
  if tier = 'block' then
    perform board_private.board_error(422, 'content_blocked', 'That contains language that isn''t allowed on this board. Rephrase it and try again.');
  end if;
  if content is not null and (tier = 'flag' or board_private.board_contains_link(content)) then
    new.flagged_at := coalesce(new.flagged_at, clock_timestamp());
  end if;
  return new;
end;
$function$;

CREATE FUNCTION board_private.board_hide_reported_post()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  threshold integer;
  reporter_count integer;
begin
  select coalesce((select report_threshold from public.board_moderation_settings), 3) into threshold;
  select count(distinct reporter_id) into reporter_count
  from public.board_reports where post_id = new.post_id and status = 'open';
  if reporter_count >= threshold then
    update public.board_posts set is_hidden = true, hidden_by = null,
      hidden_reason = 'auto: reports', auto_hidden_at = clock_timestamp()
    where id = new.post_id and not is_hidden and deleted_at is null;
    if found then
      insert into public.board_mod_log (actor_id, action, target_type, target_id, details)
      values (null, 'auto-hide-post', 'post', new.post_id,
        jsonb_build_object('reason', 'auto: reports', 'reporter_count', reporter_count));
    end if;
  end if;
  return null;
end;
$function$;

CREATE FUNCTION board_private.board_post_json(p board_posts, moderator boolean, actor uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'id', p.id, 'thread_id', p.thread_id, 'author_id', p.author_id, 'is_first', p.is_first,
    'author', case when profile.user_id is not null then jsonb_build_object(
      'handle', profile.handle, 'display_name', board_private.board_strip_bidi(profile.display_name), 'avatar_url', profile.avatar_url
    ) end,
    'body', case when moderator or (not p.is_hidden and p.deleted_at is null) then board_private.board_strip_bidi(p.body) end,
    'created_at', p.created_at, 'edited_at', p.edited_at, 'deleted_at', p.deleted_at,
    'is_hidden', p.is_hidden,
    'hidden_reason', case when moderator then p.hidden_reason end,
    'reply_to', parent.id,
    'reply_to_display_name', case when parent.id is not null then coalesce(
      board_private.board_strip_bidi(parent_profile.display_name),
      case when parent.author_id is null then 'Former member' else 'SimLLM member' end
    ) end,
    -- Keep Markdown intact so the renderer can parse before truncating.
    'reply_to_excerpt', left(board_private.board_strip_bidi(parent.body), 400),
    'reply_to_removed', p.reply_to is not null and parent.id is null,
    'upvotes', (select count(*) from public.board_reactions r where r.post_id = p.id),
    'viewer_upvoted', exists (select from public.board_reactions r where r.post_id = p.id and r.user_id = actor)
  ) || case when p.flagged_at is not null and (moderator or p.author_id = actor)
    then jsonb_build_object('flagged_at', p.flagged_at) else '{}'::jsonb end
  from (select 1) as source
  left join public.board_profiles profile on profile.user_id = p.author_id
  left join public.board_posts parent on parent.id = p.reply_to
    and not parent.is_hidden and parent.deleted_at is null
  left join public.board_profiles parent_profile on parent_profile.user_id = parent.author_id;
$function$;

CREATE FUNCTION board_private.board_rate_limits()
 RETURNS TABLE(posts_per_minute integer, posts_per_hour integer, threads_per_ten_minutes integer, reports_per_hour integer, edits_per_ten_minutes integer, reactions_per_minute integer)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select 5,
    case when profile.staging then 200 else 60 end,
    case when profile.staging then 30 else 3 end,
    case when profile.staging then 40 else 10 end,
    20,
    30
  from (select exists (
    select from public.board_settings where key = 'rate_profile' and value = 'staging'
  ) as staging) as profile;
$function$;

CREATE FUNCTION board_private.board_strip_bidi(value text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO ''
AS $function$
  select translate(value, U&'\202A\202B\202C\202D\202E\2066\2067\2068\2069', '');
$function$;

CREATE FUNCTION board_private.board_sanitize_text()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  case tg_table_name
    when 'board_threads' then new.title := board_private.board_strip_bidi(new.title);
    when 'board_posts' then new.body := board_private.board_strip_bidi(new.body);
    when 'board_profiles' then new.display_name := board_private.board_strip_bidi(new.display_name);
  end case;
  return new;
end;
$function$;

CREATE FUNCTION board_private.board_profile_activity(target uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with visible as (
    select p.id as post_id, t.id as thread_id, p.is_first, p.created_at
    from public.board_posts p
    join public.board_threads t on t.id = p.thread_id
    where p.author_id = target and not p.is_hidden and p.deleted_at is null
      and not t.is_hidden and t.deleted_at is null
  ), recent as (
    select * from visible order by created_at desc, post_id desc limit 10
  )
  select jsonb_build_object(
    'total_posts', (select count(*) from visible),
    'total_threads', (select count(distinct thread_id) from visible),
    'recent', coalesce((
      select jsonb_agg(to_jsonb(recent) || jsonb_build_object(
        'title', board_private.board_strip_bidi(t.title),
        'body_excerpt', left(board_private.board_strip_bidi(p.body), 400)
      ) order by recent.created_at desc, recent.post_id desc)
      from recent
      join public.board_posts p on p.id = recent.post_id
      join public.board_threads t on t.id = recent.thread_id
    ), '[]'::jsonb)
  );
$function$;

CREATE FUNCTION board_private.board_required_body(value text)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  cleaned text := public.board_trim(board_private.board_strip_bidi(value));
begin
  if cleaned is null or not board_private.board_has_visible_text(cleaned) then
    perform board_private.board_error(422, 'invalid_input', 'Body is required.');
  end if;
  return cleaned;
end;
$function$;

CREATE FUNCTION board_private.board_contains_link(value text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO ''
AS $function$
  select regexp_replace(value, '\[\^[^\]\r\n]+\]', '', 'g') collate pg_catalog."C" ~*
    $pattern$(^|[^a-z0-9_@.-])([a-z][a-z0-9+.-]*://[^[:space:]<>]+|www\.([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}|([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+(com|org|net|edu|gov|mil|int|info|biz|name|pro|aero|app|dev|blog|cloud|online|site|tech|store|shop|xyz|io|ai|co|uk|us|ca|au|nz|de|fr|jp|cn|in|ph|sg|eu|ch|nl|se|no|fi|dk|ie|es|it|be|at|br|mx|za|tv|me|cc|ly|gg))($|[^a-z0-9_@.-]|\.(?![a-z0-9_-]))$pattern$;
$function$;

CREATE FUNCTION board_private.board_thread_page(target uuid, page integer, post_ref text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  focus uuid;
  result jsonb;
begin
  if post_ref ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then
    select p.id into focus from public.board_posts p
    where p.thread_id = target and p.id = post_ref::uuid and board_private.board_can_read_post(p);
  elsif post_ref ~* '^[a-f0-9]{8}$' then
    select case when count(*) = 1 then min(p.id::text)::uuid end into focus
    from public.board_posts p
    where p.thread_id = target and left(p.id::text, 8) = lower(post_ref)
      and board_private.board_can_read_post(p);
  end if;

  result := board_private.board_thread_read(target, case when post_ref is null then page else 1 end, focus);
  return result || jsonb_build_object('participants', (
    select coalesce(jsonb_agg(jsonb_build_object('handle', profile.handle,
      'display_name', board_private.board_strip_bidi(profile.display_name)) order by profile.handle), '[]'::jsonb)
    from public.board_profiles profile
    where exists (
      select from public.board_posts p where p.thread_id = target and p.author_id = profile.user_id
        and ((not p.is_hidden and p.deleted_at is null) or board_private.is_moderator())
    )
  ));
end;
$function$;

CREATE FUNCTION board_private.board_profile_activity(target uuid, page integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  page_size constant integer := 10;
begin
  perform board_private.board_check_page(page);
  return (
    with ranked as (
      select p.id as post_id, p.thread_id, p.is_first, p.created_at,
        count(*) over (partition by p.thread_id) as post_count,
        row_number() over (partition by p.thread_id order by p.created_at desc, p.id desc) as position
      from public.board_posts p
      join public.board_threads t on t.id = p.thread_id
      where p.author_id = target and not p.is_hidden and p.deleted_at is null
        and not t.is_hidden and t.deleted_at is null
    ), latest as (
      select post_id, thread_id, is_first, created_at, post_count
      from ranked where position = 1
    ), totals as (
      select coalesce(sum(post_count), 0) as total_posts, count(*) as total_threads,
        greatest(1, (count(*) + page_size - 1) / page_size) as total_pages
      from latest
    ), recent as (
      select * from latest order by created_at desc, post_id desc
      limit page_size offset (least(page, (select total_pages from totals)) - 1) * page_size
    )
    select jsonb_build_object(
      'total_posts', totals.total_posts,
      'total_threads', totals.total_threads,
      'total_pages', totals.total_pages,
      'page', least(page, totals.total_pages),
      'has_more', page < totals.total_pages,
      'recent', coalesce((
        select jsonb_agg(to_jsonb(recent) || jsonb_build_object(
          'title', board_private.board_strip_bidi(t.title),
          'category_name', c.name,
          'reply_count', t.reply_count,
          'last_post_at', t.last_post_at,
          'body_excerpt', left(board_private.board_strip_bidi(p.body), 400)
        ) order by recent.created_at desc, recent.post_id desc)
        from recent
        join public.board_posts p on p.id = recent.post_id
        join public.board_threads t on t.id = recent.thread_id
        join public.board_categories c on c.id = t.category_id
      ), '[]'::jsonb)
    ) from totals
  );
end;
$function$;

CREATE FUNCTION board_private.board_rescan_flags()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  previous_rescan text := current_setting('board.rescan', true);
begin
  perform set_config('board.rescan', 'on', true);

  update public.board_threads
  set flagged_at = statement_timestamp()
  where flagged_at is null and board_private.board_content_tier(title) = 'flag';

  update public.board_posts
  set flagged_at = statement_timestamp()
  where flagged_at is null and board_private.board_content_tier(body) = 'flag';

  perform set_config('board.rescan', previous_rescan, true);
end;
$function$;

CREATE FUNCTION board_private.board_threads_list(category_slug text DEFAULT NULL::text, page integer DEFAULT 1, query text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  category public.board_categories;
  total_threads bigint;
  search text := nullif(lower(public.board_trim(query)), '');
begin
  perform board_private.board_check_page(page);
  if category_slug is not null then
    select * into category from public.board_categories where slug = category_slug;
    if not found then perform board_private.board_error(404, 'not_found', 'Category not found.'); end if;
  end if;
  select count(*) into total_threads
  from public.board_threads t
  where (category_slug is null or t.category_id = category.id) and board_private.board_can_read_thread(t)
    and (search is null or strpos(lower(board_private.board_strip_bidi(t.title)), search) > 0);
  return (
    with results as (
      select board_private.board_thread_json(t, c) as item,
        row_number() over (order by (t.is_pinned and category_slug is not null) desc, t.last_post_at desc, t.id desc) as n
      from public.board_threads t join public.board_categories c on c.id = t.category_id
      where (category_slug is null or t.category_id = category.id) and board_private.board_can_read_thread(t)
        and (search is null or strpos(lower(board_private.board_strip_bidi(t.title)), search) > 0)
      order by (t.is_pinned and category_slug is not null) desc, t.last_post_at desc, t.id desc
      limit 21 offset (page - 1) * 20
    )
    select jsonb_build_object('category', case when category_slug is not null then (to_jsonb(category) - 'site_id') end, 'page', page,
      'total_threads', total_threads, 'total_pages', greatest(1, (total_threads + 19) / 20), 'has_more', count(*) > 20,
      'threads', coalesce(jsonb_agg(item order by n) filter (where n <= page * 20), '[]'::jsonb))
    from results
  );
end;
$function$;

CREATE FUNCTION board_private.board_thread_exists(target uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select from public.board_threads t where t.id = target and board_private.board_can_read_thread(t)
  );
$function$;

CREATE FUNCTION board_private.board_required_title(value text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare
  cleaned text := btrim(regexp_replace(regexp_replace(value collate pg_catalog."C",
    U&'[\00AD\034F\061C\115F-\1160\17B4-\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0\FFF0-\FFF8\+01BCA0-\+01BCA3\+01D173-\+01D17A\+0E0000-\+0E0FFF]', '', 'g'),
    U&'[\0001-\001F\007F-\009F]+', ' ', 'g'),
    U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000');
begin
  if cleaned is null or char_length(cleaned) < 3 or not board_private.board_has_visible_text(cleaned) then
    perform board_private.board_error(422, 'invalid_input', 'Title must have at least 3 characters.');
  end if;
  return cleaned;
end;
$function$;

CREATE FUNCTION board_private.board_has_visible_text(value text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO ''
AS $function$
  select value collate pg_catalog."C" ~ (
    U&'[^\0009-\000d\0020\0085\00a0\00ad\0300-\036f\0483-\0489\0591-\05bd' ||
    U&'\05bf\05c1-\05c2\05c4-\05c5\05c7\0610-\061a\061c\064b-\065f\0670' ||
    U&'\06d6-\06dc\06df-\06e4\06e7-\06e8\06ea-\06ed\0711\0730-\074a\07a6-\07b0\07eb-\07f3' ||
    U&'\07fd\0816-\0819\081b-\0823\0825-\0827\0829-\082d\0859-\085b\0897-\089f\08ca-\08e1' ||
    U&'\08e3-\0903\093a-\093c\093e-\094f\0951-\0957\0962-\0963\0981-\0983\09bc\09be-\09c4' ||
    U&'\09c7-\09c8\09cb-\09cd\09d7\09e2-\09e3\09fe\0a01-\0a03\0a3c\0a3e-\0a42' ||
    U&'\0a47-\0a48\0a4b-\0a4d\0a51\0a70-\0a71\0a75\0a81-\0a83\0abc\0abe-\0ac5' ||
    U&'\0ac7-\0ac9\0acb-\0acd\0ae2-\0ae3\0afa-\0aff\0b01-\0b03\0b3c\0b3e-\0b44\0b47-\0b48' ||
    U&'\0b4b-\0b4d\0b55-\0b57\0b62-\0b63\0b82\0bbe-\0bc2\0bc6-\0bc8\0bca-\0bcd\0bd7' ||
    U&'\0c00-\0c04\0c3c\0c3e-\0c44\0c46-\0c48\0c4a-\0c4d\0c55-\0c56\0c62-\0c63\0c81-\0c83' ||
    U&'\0cbc\0cbe-\0cc4\0cc6-\0cc8\0cca-\0ccd\0cd5-\0cd6\0ce2-\0ce3\0cf3\0d00-\0d03' ||
    U&'\0d3b-\0d3c\0d3e-\0d44\0d46-\0d48\0d4a-\0d4d\0d57\0d62-\0d63\0d81-\0d83\0dca' ||
    U&'\0dcf-\0dd4\0dd6\0dd8-\0ddf\0df2-\0df3\0e31\0e34-\0e3a\0e47-\0e4e\0eb1' ||
    U&'\0eb4-\0ebc\0ec8-\0ece\0f18-\0f19\0f35\0f37\0f39\0f3e-\0f3f\0f71-\0f84' ||
    U&'\0f86-\0f87\0f8d-\0f97\0f99-\0fbc\0fc6\102b-\103e\1056-\1059\105e-\1060\1062-\1064' ||
    U&'\1067-\106d\1071-\1074\1082-\108d\108f\109a-\109d\115f-\1160\135d-\135f\1680' ||
    U&'\1712-\1715\1732-\1734\1752-\1753\1772-\1773\17b4-\17d3\17dd\180b-\180f\1885-\1886' ||
    U&'\18a9\1920-\192b\1930-\193b\1a17-\1a1b\1a55-\1a5e\1a60-\1a7c\1a7f\1ab0-\1add' ||
    U&'\1ae0-\1aeb\1b00-\1b04\1b34-\1b44\1b6b-\1b73\1b80-\1b82\1ba1-\1bad\1be6-\1bf3\1c24-\1c37' ||
    U&'\1cd0-\1cd2\1cd4-\1ce8\1ced\1cf4\1cf7-\1cf9\1dc0-\1dff\2000-\200f\2028-\202f' ||
    U&'\205f-\206f\20d0-\20f0\2cef-\2cf1\2d7f\2de0-\2dff\3000\302a-\302f\3099-\309a' ||
    U&'\3164\a66f-\a672\a674-\a67d\a69e-\a69f\a6f0-\a6f1\a802\a806\a80b' ||
    U&'\a823-\a827\a82c\a880-\a881\a8b4-\a8c5\a8e0-\a8f1\a8ff\a926-\a92d\a947-\a953' ||
    U&'\a980-\a983\a9b3-\a9c0\a9e5\aa29-\aa36\aa43\aa4c-\aa4d\aa7b-\aa7d\aab0' ||
    U&'\aab2-\aab4\aab7-\aab8\aabe-\aabf\aac1\aaeb-\aaef\aaf5-\aaf6\abe3-\abea\abec-\abed' ||
    U&'\fb1e\fe00-\fe0f\fe20-\fe2f\feff\ffa0\fff0-\fff8\+0101fd\+0102e0' ||
    U&'\+010376-\+01037a\+010a01-\+010a03\+010a05-\+010a06\+010a0c-\+010a0f\+010a38-\+010a3a\+010a3f\+010ae5-\+010ae6\+010d24-\+010d27' ||
    U&'\+010d69-\+010d6d\+010eab-\+010eac\+010efa-\+010eff\+010f46-\+010f50\+010f82-\+010f85\+011000-\+011002\+011038-\+011046\+011070' ||
    U&'\+011073-\+011074\+01107f-\+011082\+0110b0-\+0110ba\+0110c2\+011100-\+011102\+011127-\+011134\+011145-\+011146\+011173' ||
    U&'\+011180-\+011182\+0111b3-\+0111c0\+0111c9-\+0111cc\+0111ce-\+0111cf\+01122c-\+011237\+01123e\+011241\+0112df-\+0112ea' ||
    U&'\+011300-\+011303\+01133b-\+01133c\+01133e-\+011344\+011347-\+011348\+01134b-\+01134d\+011357\+011362-\+011363\+011366-\+01136c' ||
    U&'\+011370-\+011374\+0113b8-\+0113c0\+0113c2\+0113c5\+0113c7-\+0113ca\+0113cc-\+0113d0\+0113d2\+0113e1-\+0113e2' ||
    U&'\+011435-\+011446\+01145e\+0114b0-\+0114c3\+0115af-\+0115b5\+0115b8-\+0115c0\+0115dc-\+0115dd\+011630-\+011640\+0116ab-\+0116b7' ||
    U&'\+01171d-\+01172b\+01182c-\+01183a\+011930-\+011935\+011937-\+011938\+01193b-\+01193e\+011940\+011942-\+011943\+0119d1-\+0119d7' ||
    U&'\+0119da-\+0119e0\+0119e4\+011a01-\+011a0a\+011a33-\+011a39\+011a3b-\+011a3e\+011a47\+011a51-\+011a5b\+011a8a-\+011a99' ||
    U&'\+011b60-\+011b67\+011c2f-\+011c36\+011c38-\+011c3f\+011c92-\+011ca7\+011ca9-\+011cb6\+011d31-\+011d36\+011d3a\+011d3c-\+011d3d' ||
    U&'\+011d3f-\+011d45\+011d47\+011d8a-\+011d8e\+011d90-\+011d91\+011d93-\+011d97\+011ef3-\+011ef6\+011f00-\+011f01\+011f03' ||
    U&'\+011f34-\+011f3a\+011f3e-\+011f42\+011f5a\+013440\+013447-\+013455\+01611e-\+01612f\+016af0-\+016af4\+016b30-\+016b36' ||
    U&'\+016f4f\+016f51-\+016f87\+016f8f-\+016f92\+016fe4\+016ff0-\+016ff1\+01bc9d-\+01bc9e\+01bca0-\+01bca3\+01cf00-\+01cf2d' ||
    U&'\+01cf30-\+01cf46\+01d165-\+01d169\+01d16d-\+01d182\+01d185-\+01d18b\+01d1aa-\+01d1ad\+01d242-\+01d244\+01da00-\+01da36\+01da3b-\+01da6c' ||
    U&'\+01da75\+01da84\+01da9b-\+01da9f\+01daa1-\+01daaf\+01e000-\+01e006\+01e008-\+01e018\+01e01b-\+01e021\+01e023-\+01e024' ||
    U&'\+01e026-\+01e02a\+01e08f\+01e130-\+01e136\+01e2ae\+01e2ec-\+01e2ef\+01e4ec-\+01e4ef\+01e5ee-\+01e5ef\+01e6e3' ||
    U&'\+01e6e6\+01e6ee-\+01e6ef\+01e6f5\+01e8d0-\+01e8d6\+01e944-\+01e94a\+0e0000-\+0e0fff]'
  );
$function$;

CREATE TRIGGER board_thread_insert BEFORE INSERT ON public.board_threads FOR EACH ROW EXECUTE FUNCTION board_private.board_insert_guard();

CREATE TRIGGER board_post_insert BEFORE INSERT ON public.board_posts FOR EACH ROW EXECUTE FUNCTION board_private.board_insert_guard();

CREATE TRIGGER board_thread_edit BEFORE UPDATE ON public.board_threads FOR EACH ROW EXECUTE FUNCTION board_private.board_edit_guard();

CREATE TRIGGER board_post_edit BEFORE UPDATE ON public.board_posts FOR EACH ROW EXECUTE FUNCTION board_private.board_edit_guard();

CREATE TRIGGER board_post_activity AFTER INSERT OR UPDATE OF is_hidden, deleted_at ON public.board_posts FOR EACH ROW EXECUTE FUNCTION board_private.board_update_activity();

CREATE TRIGGER board_report_insert BEFORE INSERT ON public.board_reports FOR EACH ROW EXECUTE FUNCTION board_private.board_report_rate();

CREATE TRIGGER board_protect_log BEFORE DELETE OR UPDATE OR TRUNCATE ON public.board_mod_log FOR EACH STATEMENT EXECUTE FUNCTION board_private.board_log_append_only();

CREATE TRIGGER board_thread_screen BEFORE INSERT OR UPDATE OF title ON public.board_threads FOR EACH ROW EXECUTE FUNCTION board_private.board_screen_content();

CREATE TRIGGER board_post_screen BEFORE INSERT OR UPDATE OF body ON public.board_posts FOR EACH ROW EXECUTE FUNCTION board_private.board_screen_content();

CREATE TRIGGER profiles_screen BEFORE INSERT OR UPDATE OF display_name, handle ON public.board_profiles FOR EACH ROW EXECUTE FUNCTION board_private.board_screen_content();

CREATE TRIGGER board_report_auto_hide AFTER INSERT ON public.board_reports FOR EACH ROW WHEN ((new.status = 'open'::text)) EXECUTE FUNCTION board_private.board_hide_reported_post();

CREATE TRIGGER board_00_sanitize BEFORE INSERT OR UPDATE OF title ON public.board_threads FOR EACH ROW EXECUTE FUNCTION board_private.board_sanitize_text();

CREATE TRIGGER board_00_sanitize BEFORE INSERT OR UPDATE OF body ON public.board_posts FOR EACH ROW EXECUTE FUNCTION board_private.board_sanitize_text();

CREATE TRIGGER board_00_sanitize BEFORE INSERT OR UPDATE OF display_name ON public.board_profiles FOR EACH ROW EXECUTE FUNCTION board_private.board_sanitize_text();

reset check_function_bodies;

-- Transfer ownership before exposing any public wrappers. Invoker helpers
-- inherit the scoped role and definer helpers explicitly run as that role.
do $$
declare
  routine regprocedure;
begin
  for routine in select oid::regprocedure from pg_proc where pronamespace = 'board_private'::regnamespace
  loop
    execute format('alter function %s owner to board_executor', routine);
    execute format('revoke all on function %s from public, anon, authenticated', routine);
  end loop;
end;
$$;

alter function public.board_trim(text) owner to board_executor;
revoke all on function public.board_trim(text) from public, anon, authenticated;

-- Each wrapper restores the caller's tenant before returning. On error,
-- the EXCEPTION block rolls back its transaction-local settings before re-raising.
create function public.board_categories_list(p_site text)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  result := board_private.board_categories_list();
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_categories_list(text) owner to board_executor;
revoke all on function public.board_categories_list(text) from public, anon, authenticated;
grant execute on function public.board_categories_list(text) to anon, authenticated;

create function public.board_thread_read(p_site text, target uuid, page integer DEFAULT 1, focus uuid DEFAULT NULL::uuid)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  result := board_private.board_thread_read(target, page, focus);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_thread_read(text, uuid,integer,uuid) owner to board_executor;
revoke all on function public.board_thread_read(text, uuid,integer,uuid) from public, anon, authenticated;
grant execute on function public.board_thread_read(text, uuid,integer,uuid) to anon, authenticated;

create function public.board_create_thread(p_site text, category_slug text, title text, body text)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  perform board_private.board_actor();
  result := board_private.board_create_thread(category_slug, title, body);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_create_thread(text, text,text,text) owner to board_executor;
revoke all on function public.board_create_thread(text, text,text,text) from public, anon, authenticated;
grant execute on function public.board_create_thread(text, text,text,text) to authenticated;

create function public.board_add_post(p_site text, target uuid, body text, reply_to uuid DEFAULT NULL::uuid)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  perform board_private.board_actor();
  result := board_private.board_add_post(target, body, reply_to);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_add_post(text, uuid,text,uuid) owner to board_executor;
revoke all on function public.board_add_post(text, uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.board_add_post(text, uuid,text,uuid) to authenticated;

create function public.board_edit_post(p_site text, target uuid, body text)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  perform board_private.board_actor();
  result := board_private.board_edit_post(target, body);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_edit_post(text, uuid,text) owner to board_executor;
revoke all on function public.board_edit_post(text, uuid,text) from public, anon, authenticated;
grant execute on function public.board_edit_post(text, uuid,text) to authenticated;

create function public.board_edit_thread(p_site text, target uuid, title text)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  perform board_private.board_actor();
  result := board_private.board_edit_thread(target, title);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_edit_thread(text, uuid,text) owner to board_executor;
revoke all on function public.board_edit_thread(text, uuid,text) from public, anon, authenticated;
grant execute on function public.board_edit_thread(text, uuid,text) to authenticated;

create function public.board_delete_post(p_site text, target uuid)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  perform board_private.board_actor();
  result := board_private.board_delete_post(target);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_delete_post(text, uuid) owner to board_executor;
revoke all on function public.board_delete_post(text, uuid) from public, anon, authenticated;
grant execute on function public.board_delete_post(text, uuid) to authenticated;

create function public.board_report_post(p_site text, target uuid, reason text, details text DEFAULT NULL::text)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  perform board_private.board_actor();
  result := board_private.board_report_post(target, reason, details);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_report_post(text, uuid,text,text) owner to board_executor;
revoke all on function public.board_report_post(text, uuid,text,text) from public, anon, authenticated;
grant execute on function public.board_report_post(text, uuid,text,text) to authenticated;

create function public.board_react_post(p_site text, target uuid, enabled boolean)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  perform board_private.board_actor();
  result := board_private.board_react_post(target, enabled);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_react_post(text, uuid,boolean) owner to board_executor;
revoke all on function public.board_react_post(text, uuid,boolean) from public, anon, authenticated;
grant execute on function public.board_react_post(text, uuid,boolean) to authenticated;

create function public.board_moderate(p_site text, action text, target uuid, reason text DEFAULT NULL::text)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  perform board_private.board_actor();
  result := board_private.board_moderate(action, target, reason);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_moderate(text, text,uuid,text) owner to board_executor;
revoke all on function public.board_moderate(text, text,uuid,text) from public, anon, authenticated;
grant execute on function public.board_moderate(text, text,uuid,text) to authenticated;

create function public.board_moderation_queue(p_site text, page integer DEFAULT 1)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  perform board_private.board_actor();
  result := board_private.board_moderation_queue(page);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_moderation_queue(text, integer) owner to board_executor;
revoke all on function public.board_moderation_queue(text, integer) from public, anon, authenticated;
grant execute on function public.board_moderation_queue(text, integer) to authenticated;

create function public.board_thread_page(p_site text, target uuid, page integer, post_ref text)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  result := board_private.board_thread_page(target, page, post_ref);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_thread_page(text, uuid,integer,text) owner to board_executor;
revoke all on function public.board_thread_page(text, uuid,integer,text) from public, anon, authenticated;
grant execute on function public.board_thread_page(text, uuid,integer,text) to anon, authenticated;

create function public.board_profile_activity(p_site text, target uuid)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  result := board_private.board_profile_activity(target);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_profile_activity(text, uuid) owner to board_executor;
revoke all on function public.board_profile_activity(text, uuid) from public, anon, authenticated;
grant execute on function public.board_profile_activity(text, uuid) to anon, authenticated;

create function public.board_profile_activity(p_site text, target uuid, page integer)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  result := board_private.board_profile_activity(target, page);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_profile_activity(text, uuid,integer) owner to board_executor;
revoke all on function public.board_profile_activity(text, uuid,integer) from public, anon, authenticated;
grant execute on function public.board_profile_activity(text, uuid,integer) to anon, authenticated;

create function public.board_threads_list(p_site text, category_slug text DEFAULT NULL::text, page integer DEFAULT 1, query text DEFAULT NULL::text)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  result := board_private.board_threads_list(category_slug, page, query);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_threads_list(text, text,integer,text) owner to board_executor;
revoke all on function public.board_threads_list(text, text,integer,text) from public, anon, authenticated;
grant execute on function public.board_threads_list(text, text,integer,text) to anon, authenticated;

create function public.board_thread_exists(p_site text, target uuid)
returns boolean language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result boolean;
begin
  perform board_private.scope(p_site);
  result := board_private.board_thread_exists(target);
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_thread_exists(text, uuid) owner to board_executor;
revoke all on function public.board_thread_exists(text, uuid) from public, anon, authenticated;
grant execute on function public.board_thread_exists(text, uuid) to anon, authenticated;

create function public.board_join(p_site text, p_handle text, p_display_name text)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  if auth.uid() is null then
    perform board_private.board_error(401, 'sign_in_required', 'Sign in to join this board.');
  end if;
  if p_handle is null or lower(btrim(p_handle)) !~ '^[a-z0-9][a-z0-9_-]{2,29}$'
    or p_display_name is null
    or char_length(board_private.board_strip_bidi(btrim(p_display_name))) not between 1 and 80
    or not board_private.board_has_visible_text(p_display_name) then
    perform board_private.board_error(422, 'invalid_input', 'Use a 3–30 character handle and a display name of up to 80 characters.');
  end if;
  begin
    insert into public.board_profiles (user_id, handle, display_name)
    values (auth.uid(), lower(btrim(p_handle)), btrim(p_display_name))
    on conflict (site_id, user_id) do nothing;
  exception when unique_violation then
    perform board_private.board_error(409, 'handle_taken', 'That handle is already in use.');
  end;
  result := (select to_jsonb(p) - 'site_id' from public.board_profiles p where user_id = auth.uid());
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_join(text, text, text) owner to board_executor;
revoke all on function public.board_join(text, text, text) from public, anon, authenticated;
grant execute on function public.board_join(text, text, text) to authenticated;

create function public.board_me(p_site text)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  if auth.uid() is null then
    perform board_private.board_error(401, 'sign_in_required', 'Sign in to continue.');
  end if;
  result := coalesce((select jsonb_build_object('id', user_id, 'role', role,
    'handle', handle, 'display_name', display_name, 'avatar_url', avatar_url)
    from public.board_profiles where user_id = auth.uid()), jsonb_build_object('id', auth.uid(), 'role', null));
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_me(text) owner to board_executor;
revoke all on function public.board_me(text) from public, anon, authenticated;
grant execute on function public.board_me(text) to authenticated;

create function public.board_profile(p_site text, p_handle text)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  result := (select jsonb_build_object('id', user_id, 'handle', handle, 'display_name', display_name,
    'avatar_url', avatar_url, 'created_at', created_at)
    from public.board_profiles where lower(handle) = lower(p_handle));
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_profile(text, text) owner to board_executor;
revoke all on function public.board_profile(text, text) from public, anon, authenticated;
grant execute on function public.board_profile(text, text) to anon, authenticated;

create function public.board_search(p_site text, p_query text, page integer default 1)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  perform board_private.board_check_page(page);
  if p_query is null or char_length(btrim(p_query)) not between 1 and 200 then
    perform board_private.board_error(422, 'invalid_input', 'Search requires 1–200 characters.');
  end if;
  result := (
    with needle as (select websearch_to_tsquery('english', p_query) as q),
    matches as (
      select t.id, ts_rank(to_tsvector('english', t.title), q) * 2 as score
      from public.board_threads t cross join needle
      where not t.is_hidden and t.deleted_at is null and to_tsvector('english', t.title) @@ q
      union all
      select p.thread_id, ts_rank(to_tsvector('english', p.body), q)
      from public.board_posts p cross join needle
      where not p.is_hidden and p.deleted_at is null and to_tsvector('english', p.body) @@ q
    ), hits as (
      select t.id, max(m.score) as rank from matches m join public.board_threads t on t.id = m.id
      where not t.is_hidden and t.deleted_at is null group by t.id
    ), results as (
      select board_private.board_thread_json(t,c) as item, h.rank, t.last_post_at, t.id
      from hits h join public.board_threads t on t.id = h.id join public.board_categories c on c.id = t.category_id
      order by h.rank desc, t.last_post_at desc, t.id desc limit 20 offset (page - 1) * 20
    )
    select jsonb_build_object('category', null, 'page', page,
      'total_threads', (select count(*) from hits),
      'total_pages', (select greatest(1, (count(*) + 19) / 20) from hits),
      'has_more', (select count(*) > page * 20 from hits),
      'threads', coalesce(jsonb_agg(item order by rank desc, last_post_at desc, id desc), '[]'::jsonb))
    from results
  );
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_search(text, text,integer) owner to board_executor;
revoke all on function public.board_search(text, text,integer) from public, anon, authenticated;
grant execute on function public.board_search(text, text,integer) to anon, authenticated;

create function public.board_public_feed(p_site text, p_limit integer, p_offset bigint default 0, p_body boolean default false)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
  result jsonb;
begin
  perform board_private.scope(p_site);
  if p_limit is null or p_limit < 0 or p_limit > 5000 or p_offset is null or p_offset < 0
    or (p_body and p_limit > 200) then
    perform board_private.board_error(400, 'invalid_page', 'Invalid feed range.');
  end if;
  result := (
    select jsonb_build_object('total', case when p_limit = 0 then (
        select count(*) from public.board_threads where not is_hidden and deleted_at is null
      ) end, 'threads', coalesce(jsonb_agg(to_jsonb(feed) order by last_post_at desc, id desc), '[]'::jsonb))
    from (
      select t.id, t.title, t.last_post_at,
        case when p_body then (select left(p.body, 2500) from public.board_posts p
          where p.thread_id = t.id and p.is_first and not p.is_hidden and p.deleted_at is null) end as body
      from public.board_threads t where not t.is_hidden and t.deleted_at is null
      order by t.last_post_at desc, t.id desc limit p_limit offset p_offset
    ) feed
  );
  perform set_config('board.site', previous_site, true);
  return result;
exception when others then
  raise;
end;
$$;
alter function public.board_public_feed(text, integer,bigint,boolean) owner to board_executor;
revoke all on function public.board_public_feed(text, integer,bigint,boolean) from public, anon, authenticated;
grant execute on function public.board_public_feed(text, integer,bigint,boolean) to anon, authenticated;

create function public.board_rescan_flags(p_site text)
returns void language plpgsql security definer
set search_path = ''
as $$
declare
  previous_site text := coalesce(current_setting('board.site', true), '');
begin
  perform board_private.scope(p_site);
  perform board_private.board_actor();
  perform board_private.board_require_moderator();
  perform board_private.board_rescan_flags();
  perform set_config('board.site', previous_site, true);
exception when others then
  raise;
end;
$$;
alter function public.board_rescan_flags(text) owner to board_executor;
revoke all on function public.board_rescan_flags(text) from public, anon, authenticated;
grant execute on function public.board_rescan_flags(text) to authenticated;

revoke create on schema public, board_private from board_executor;

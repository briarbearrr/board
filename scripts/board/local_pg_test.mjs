import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMigrations, localBoard } from "./setup.mjs";

const migrations = new URL("../../supabase/migrations/", import.meta.url);
const primary = "simllm";
const secondary = "100percentusage";
const author = "a1100030-abcd-4be7-93bc-faa000000011";
const moderator = "b1100030-abcd-4be7-93bc-faa000000012";
const reporter = "c1100030-abcd-4be7-93bc-faa000000013";
const voter = "d1100030-abcd-4be7-93bc-faa000000014";

test("board migrations, RLS, and tenant-scoped RPCs", async t => {
  const db = await localBoard();
  t.after(() => db.close());
  await db.exec(`
    create role postgres_like createrole;
    grant create on database postgres to postgres_like;
    alter schema public owner to postgres_like;
    grant usage on schema auth to postgres_like with grant option;
    grant execute on function auth.uid() to postgres_like with grant option;
    grant references on auth.users to postgres_like;
    set role postgres_like;
  `);
  await applyMigrations(db, migrations);
  await db.exec("reset role");
  const query = async (sql, values) => (await db.query(sql, values)).rows;
  const rpc = async (name, site, ...args) => (await query(
    `select public.board_${name}(${[site, ...args].map((_, index) => `$${index + 1}`).join(", ")}) as result`,
    [site, ...args],
  ))[0].result;
  const rejected = (promise, status, code) => assert.rejects(promise, error =>
    error.code === "PGRST" && JSON.parse(error.detail).status === status && JSON.parse(error.message).code === code);
  const auth = async user => {
    await db.exec(user ? "set role authenticated" : "set role anon");
    await query("select set_config('request.jwt.claim.sub', $1, false)", [user ?? ""]);
  };

  const grants = await query(`
    select relname, relrowsecurity, rolname,
      has_table_privilege(rolname,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE') as write,
      has_table_privilege(rolname,c.oid,'SELECT') as read
    from pg_class c cross join pg_roles
    where c.relnamespace='public'::regnamespace and c.relkind='r'
      and relname like 'board_%' and rolname in ('anon','authenticated')
  `);
  assert.equal(grants.length, 26);
  for (const row of grants) {
    assert.equal(row.relrowsecurity, true);
    assert.equal(row.write, false);
    assert.equal(row.read, ["board_sites", "board_categories"].includes(row.relname));
  }
  assert.deepEqual((await query(`
    select rolbypassrls, rolcanlogin, pg_has_role('authenticated', 'board_executor', 'MEMBER') as assumable
    from pg_roles where rolname='board_executor'
  `))[0], { rolbypassrls: false, rolcanlogin: false, assumable: false });

  for (const id of [author, moderator, reporter, voter]) await query("insert into auth.users(id) values($1)", [id]);
  await auth(null);
  assert.equal((await query("select * from board_sites")).length, 2);
  const currentSite = async () => (await query(
    "select nullif(current_setting('board.site', true), '') as site",
  ))[0].site;
  await db.exec("begin");
  try {
    assert.equal(await currentSite(), null);
    assert.equal((await rpc("categories_list", primary)).length, 5);
    assert.equal(await currentSite(), null);

    await query("select set_config('board.site', $1, true)", [primary]);
    assert.equal((await rpc("categories_list", secondary)).length, 6);
    assert.equal(await currentSite(), primary);

    await db.exec("savepoint before_rpc");
    await rejected(rpc("public_feed", secondary, -1), 400, "invalid_page");
    await db.exec("rollback to savepoint before_rpc");
    assert.equal(await currentSite(), primary);
  } finally {
    await db.exec("rollback");
  }
  await rejected(rpc("categories_list", "unknown"), 404, "not_found");
  await assert.rejects(query("select * from board_threads"), { code: "42501" });
  await assert.rejects(rpc("create_thread", primary, "general", "A title", "A post"), { code: "42501" });

  await auth(author);
  assert.equal((await rpc("me", primary)).role, null);
  await rejected(rpc("create_thread", primary, "general", "A title", "A post"), 403, "profile_required");
  await rpc("join", primary, "Shared-handle", "Thread Author");
  await rpc("join", secondary, "shared-handle", "Other Site Author");
  assert.equal((await rpc("profile", primary, "shared-handle")).display_name, "Thread Author");
  assert.equal((await rpc("profile", secondary, "shared-handle")).display_name, "Other Site Author");

  const thread = await rpc("create_thread", primary, "general", "Sample discussion", "Astronomy and lunar craters");
  assert.equal((await rpc("create_thread", primary, "general", "Sample discussion", "Astronomy and lunar craters")).id, thread.id);
  assert.equal((await rpc("threads_list", primary)).threads.length, 1);
  assert.equal((await rpc("search", primary, "crater")).threads[0].id, thread.id);
  assert.equal((await rpc("search", secondary, "crater")).threads.length, 0);
  await rejected(rpc("thread_read", secondary, thread.id), 404, "not_found");
  await rejected(rpc("add_post", secondary, thread.id, "Invalid tenant"), 404, "not_found");
  await rejected(rpc("edit_post", secondary, thread.post_id, "Invalid tenant"), 404, "not_found");
  await rejected(rpc("react_post", primary, thread.post_id, true), 403, "forbidden");

  const second = await rpc("create_thread", secondary, "general", "Second site", "Second site thread");
  await rejected(rpc("add_post", primary, thread.id, "Invalid parent", second.post_id), 422, "invalid_reply");
  assert((await rpc("edit_thread", primary, thread.id, "Edited title")).edited_at);
  const reply = await rpc("add_post", primary, thread.id, "Reply to the first post", thread.post_id);
  assert.equal((await rpc("add_post", primary, thread.id, "Reply to the first post", thread.post_id)).id, reply.id);
  assert.equal(reply.reply_to, thread.post_id);
  assert((await rpc("edit_post", primary, reply.id, "Edited reply")).edited_at);
  await rpc("delete_post", primary, reply.id);
  const removed = (await rpc("thread_read", primary, thread.id, 1, reply.id)).posts.find(p => p.id === reply.id);
  assert.equal(removed.body, null);
  assert.equal((await rpc("thread_read", primary, thread.id)).thread.reply_count, 0);

  await auth(moderator);
  await rejected(rpc("join", primary, "shared-handle", "Duplicate"), 409, "handle_taken");
  await rpc("join", primary, "board-mod", "Board Moderator");
  await rpc("join", secondary, "board-mod", "Regular Member");
  await db.exec("reset role; update board_profiles set role='moderator' where site_id='simllm' and handle='board-mod'");
  await auth(moderator);
  await rejected(rpc("moderation_queue", secondary), 403, "forbidden");
  await rejected(rpc("moderate", primary, "hide-thread", second.id), 404, "not_found");
  const general = (await rpc("categories_list", primary)).find(c => c.slug === "general");
  await rpc("moderate", primary, "pin-category", general.id);
  assert.equal((await rpc("categories_list", primary))[0].id, general.id);
  await rpc("moderate", primary, "lock-category", general.id);
  await rpc("moderate", primary, "pin", thread.id);
  assert.equal((await rpc("thread_read", primary, thread.id)).thread.is_pinned, true);

  await auth(author);
  await rejected(rpc("add_post", primary, thread.id, "Locked category reply"), 409, "locked");
  await auth(moderator);
  await rpc("moderate", primary, "unlock-category", general.id);
  await rpc("moderate", primary, "lock", thread.id);
  await auth(author);
  await rejected(rpc("add_post", primary, thread.id, "Locked thread reply"), 409, "locked");
  await auth(moderator);
  await rpc("moderate", primary, "unlock", thread.id);

  await rpc("report_post", primary, thread.post_id, "spam");
  await rejected(rpc("report_post", primary, thread.post_id, "spam"), 409, "already_reported");
  await auth(reporter);
  await rpc("join", primary, "reporting-user", "Reporting User");
  assert.equal((await rpc("react_post", primary, thread.post_id, true)).upvotes, 1);
  assert.equal((await rpc("react_post", primary, thread.post_id, true)).upvotes, 1);
  assert.equal((await rpc("react_post", primary, thread.post_id, false)).upvotes, 0);
  await rpc("report_post", primary, thread.post_id, "spam");
  await auth(voter);
  await rpc("join", primary, "another-voter", "Another Voter");
  await rpc("report_post", primary, thread.post_id, "spam");

  await auth(null);
  assert.equal((await rpc("thread_read", primary, thread.id)).posts.some(post => post.id === thread.post_id), false);
  assert.equal((await rpc("search", primary, "lunar")).threads.length, 0);
  assert.equal((await rpc("public_feed", primary, 200, 0, true)).threads[0].body, null);
  await auth(moderator);
  const queue = await rpc("moderation_queue", primary);
  assert.equal(queue.auto_hidden[0].id, thread.post_id);
  assert.equal(queue.reports.length, 3);
  assert(queue.log.some(item => item.action === "auto-hide-post"));
  await rpc("moderate", primary, "approve-post", thread.post_id);
  assert.equal((await rpc("moderation_queue", primary)).reports.length, 0);
  await rpc("moderate", primary, "hide-thread", thread.id);
  await auth(null);
  await rejected(rpc("thread_read", primary, thread.id), 404, "not_found");
  assert.equal((await rpc("public_feed", primary, 0)).total, 0);
  assert.equal((await rpc("public_feed", secondary, 0)).total, 1);

  await db.exec(`reset role;
    insert into board_wordlist(site_id,term,tier) values ('simllm','customblock','block');
    insert into board_word_allowlist(site_id,term) values ('100percentusage','customblock');
  `);
  await auth(author);
  await rejected(rpc("create_thread", primary, "general", "Screening example", "customblock"), 422, "content_blocked");
  await rpc("create_thread", secondary, "general", "Screening example", "customblock");
  await rpc("create_thread", secondary, "general", "Extra thread", "Extra text");
  await rejected(rpc("create_thread", secondary, "general", "Rate limited", "Extra text"), 429, "rate_limited");
  await db.exec("reset role; insert into board_settings(site_id,key,value) values ('100percentusage','rate_profile','staging')");
  await auth(author);
  await rpc("create_thread", secondary, "general", "Staging profile", "Extra text");
  const flagged = await rpc("add_post", secondary, second.id, "Visit example.com");
  assert(flagged.flagged_at);
});

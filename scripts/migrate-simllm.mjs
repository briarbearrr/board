import pg from "pg";

const siteId = "simllm";
const productionRef = "fgzsfemunlpolxhxysdc";
const args = new Set(process.argv.slice(2));
const stagingFlag = "--i-know-this-is-staging";

function connection(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} to a staging PostgreSQL connection URL.`);
  let url;
  let decoded = value;
  try {
    url = new URL(value);
    while (/%[0-9a-f]{2}/i.test(decoded)) {
      decoded = decoded.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    }
  } catch {
    throw new Error(`${name} is not a valid PostgreSQL connection URL.`);
  }
  if (decoded.toLowerCase().includes(productionRef)) throw new Error(`${name} points to the SimLLM production project.`);
  if (!["postgres:", "postgresql:"].includes(url.protocol) ||
      !url.hostname || [...url.searchParams.keys()].some(key => !["sslmode", "application_name"].includes(key))) {
    throw new Error(`${name} must specify an explicit PostgreSQL host and database.`);
  }
  return { url, value };
}

const tables = [
  { name: "board_threads", users: ["author_id"], columns: ["id", "category_id", "author_id", "title", "created_at", "edited_at", "last_post_at", "reply_count", "is_locked", "is_pinned", "is_hidden", "deleted_at", "flagged_at", "bug_status"], key: ["id"] },
  { name: "board_posts", users: ["author_id", "deleted_by", "hidden_by"], columns: ["id", "thread_id", "author_id", "reply_to", "is_first", "body", "created_at", "edited_at", "deleted_at", "deleted_by", "is_hidden", "hidden_by", "hidden_reason", "flagged_at", "auto_hidden_at"], key: ["id"] },
  { name: "board_reactions", users: ["user_id"], columns: ["post_id", "user_id", "kind"], key: ["site_id", "post_id", "user_id"] },
  { name: "board_reports", users: ["reporter_id", "resolved_by"], columns: ["id", "post_id", "reporter_id", "reason", "details", "created_at", "status", "resolved_at", "resolved_by"], key: ["id"] },
  { name: "board_mod_log", users: ["actor_id"], columns: ["id", "actor_id", "action", "target_type", "target_id", "details", "created_at"], key: ["id"] },
  { name: "board_rate_events", users: ["actor_id"], columns: ["actor_id", "kind", "created_at"] },
  { name: "board_wordlist", columns: ["term", "tier"], key: ["site_id", "term"], settings: true },
  { name: "board_word_allowlist", columns: ["term"], key: ["site_id", "term"] },
  { name: "board_moderation_settings", columns: ["singleton", "report_threshold"], key: ["site_id", "singleton"], settings: true },
  { name: "board_settings", columns: ["key", "value"], key: ["site_id", "key"], settings: true },
];

async function rows(db, sql, values) {
  return (await db.query(sql, values)).rows;
}

async function snapshot(db, table, columns) {
  return (await rows(db, `select to_jsonb(src) as row from (select ${columns.join(", ")} from public.${table}) src`))
    .map(item => item.row);
}

function userMapper(sourceUsers, targetUsers) {
  const byId = new Map(targetUsers.map(user => [user.id, user]));
  const byEmail = new Map();
  for (const user of targetUsers) {
    if (!user.email) continue;
    const email = user.email.toLowerCase();
    const matches = byEmail.get(email) ?? [];
    matches.push(user.id);
    byEmail.set(email, matches);
  }
  const mapping = new Map();
  const claimed = new Set();
  for (const user of sourceUsers) {
    const matches = user.email ? byEmail.get(user.email.toLowerCase()) ?? [] : [];
    if (matches.length > 1 || (byId.has(user.id) && matches.length === 1 && matches[0] !== user.id)) {
      throw new Error("Destination account mapping is ambiguous. Resolve duplicate or conflicting IDs and emails.");
    }
    const target = byId.get(user.id)?.id ?? matches[0];
    if (!target) continue;
    if (claimed.has(target)) throw new Error("Multiple source accounts map to one destination account.");
    claimed.add(target);
    mapping.set(user.id, target);
  }
  return (id, audit = false) => {
    if (id == null) return null;
    if (mapping.has(id)) return mapping.get(id);
    if (audit && !sourceUsers.some(user => user.id === id)) return null;
    throw new Error("A source profile or board record references an account missing from destination Auth. Provision those accounts first.");
  };
}

async function plan(source, target, apply) {
  const sourceUsers = await rows(source, "select id, email from auth.users");
  const targetUsers = await rows(target, "select id, email from auth.users");
  const categories = await snapshot(source, "board_categories", ["id", "slug", "name", "description", "position", "is_locked"]);
  const targetCategories = await rows(target, "select id, slug from public.board_categories where site_id=$1", [siteId]);
  const sourceProfiles = await rows(source, `select p.id, p.handle, p.display_name, p.avatar_url, p.created_at::text,
    case r.role when 'reviewer' then 'moderator' when 'admin' then 'admin' else 'member' end as role
    from public.profiles p left join public.user_roles r on r.user_id=p.id`);

  const existing = new Map(targetCategories.map(category => [category.slug, category.id]));
  const categoryIds = new Map(categories.map(category => [category.id, existing.get(category.slug) ?? category.id]));
  const mapUser = userMapper(sourceUsers, targetUsers);
  const payloads = [{
    name: "board_categories", key: ["site_id", "slug"], settings: true,
    columns: ["id", "slug", "name", "description", "position", "is_locked"],
    data: categories.map(category => ({ ...category, id: categoryIds.get(category.id) })),
  }, {
    name: "board_profiles", key: ["site_id", "user_id"],
    columns: ["user_id", "handle", "display_name", "avatar_url", "role", "created_at"],
    data: sourceProfiles.map(({ id, ...profile }) => ({ ...profile, user_id: mapUser(id) })),
  }];

  for (const table of tables) {
    const data = await snapshot(source, table.name, table.columns.map(column => `"${column}"`));
    for (const row of data) {
      for (const field of table.users ?? []) row[field] = mapUser(row[field], table.name === "board_mod_log");
      if (table.name === "board_threads") row.category_id = categoryIds.get(row.category_id);
      if (table.name === "board_mod_log" && row.target_type === "category") row.target_id = categoryIds.get(row.target_id);
    }
    payloads.push({ ...table, data });
  }
  for (const payload of payloads) console.log(`${payload.name}  ${payload.data.length} source rows`);
  if (apply) await write(target, payloads);
}

const quote = name => `"${name}"`;

async function loadBatch(target, payload, batch) {
  const { name, columns, key, settings } = payload;
  const fields = ["site_id", ...columns].map(quote).join(", ");
  const values = columns.map(column => `src.${quote(column)}`).join(", ");
  const recordset = `jsonb_populate_recordset(null::public.${name}, $2::jsonb) src`;
  if (key?.length === 1 && key[0] === "id") {
    const overlap = await rows(target, `select src.id from ${recordset}
      join public.${name} dest on dest.id=src.id where dest.site_id<>$1 limit 1`, [siteId, JSON.stringify(batch)]);
    if (overlap.length) throw new Error(`A ${name} ID is already in use by another tenant.`);
  }
  const absent = !key ? `where not exists (
    select from public.${name} dest where dest.site_id=$1
      and dest.actor_id=src.actor_id and dest.kind=src.kind and dest.created_at=src.created_at
  )` : "";
  const onConflict = key ? `on conflict (${key.map(quote).join(", ")}) ${settings
    ? "do update set " + columns.filter(column => column !== "id" && !key.includes(column))
      .map(column => `${quote(column)}=excluded.${quote(column)}`).join(", ")
    : "do nothing"}` : "";
  await target.query(`insert into public.${name} (${fields}) select $1, ${values} from ${recordset} ${absent} ${onConflict}`,
    [siteId, JSON.stringify(batch)]);
}

async function write(target, payloads) {
  // Import retained author and moderation state without replaying live write triggers.
  // Constraints and internal FK triggers stay active. DDL changes roll back with the data.
  const triggers = await rows(target, `select c.relname as relation, t.tgname as name
    from pg_trigger t join pg_class c on c.oid=t.tgrelid
    where c.relnamespace='public'::regnamespace and not t.tgisinternal and t.tgenabled='O'
      and c.relname = any($1)`, [payloads.map(payload => payload.name)]);
  for (const trigger of triggers) {
    if (!/^\w+$/.test(trigger.name)) throw new Error("Unexpected destination trigger name.");
    await target.query(`alter table public.${trigger.relation} disable trigger ${quote(trigger.name)}`);
  }
  for (const payload of payloads) {
    for (let at = 0; at < payload.data.length; at += 500) {
      const batch = payload.data.slice(at, at + 500);
      await loadBatch(target, payload, payload.name === "board_posts" ? batch.map(row => ({ ...row, reply_to: null })) : batch);
    }
    if (payload.name === "board_posts") {
      const replies = payload.data.filter(row => row.reply_to);
      for (let at = 0; at < replies.length; at += 500) {
        await target.query(`update public.board_posts p set reply_to=src.reply_to
          from jsonb_populate_recordset(null::public.board_posts, $2::jsonb) src
          where p.site_id=$1 and p.id=src.id and p.reply_to is null`, [siteId, JSON.stringify(replies.slice(at, at + 500))]);
      }
    }
  }
  for (const trigger of triggers) await target.query(`alter table public.${trigger.relation} enable trigger ${quote(trigger.name)}`);
}

async function main() {
  if (!args.has(stagingFlag) || [...args].some(arg => ![stagingFlag, "--apply"].includes(arg))) {
    throw new Error(`Usage: node scripts/migrate-simllm.mjs ${stagingFlag} [--apply]`);
  }
  const origin = connection("SIMLLM_SOURCE_DATABASE_URL");
  const destination = connection("BOARD_DATABASE_URL");
  if (origin.url.host === destination.url.host && origin.url.pathname === destination.url.pathname &&
      origin.url.username.split(".").at(-1) === destination.url.username.split(".").at(-1)) {
    throw new Error("Source and destination must be different databases.");
  }
  const apply = args.has("--apply");
  const source = new pg.Client({ connectionString: origin.value, connectionTimeoutMillis: 10_000 });
  const target = new pg.Client({ connectionString: destination.value, connectionTimeoutMillis: 10_000 });
  try {
    await source.connect();
    await target.connect();
    await source.query("begin isolation level repeatable read read only");
    await target.query(`begin isolation level repeatable read ${apply ? "read write" : "read only"}`);
    if (!(await rows(target, "select id from public.board_sites where id=$1", [siteId])).length) {
      throw new Error("Apply the Board migrations to the destination staging database first.");
    }
    if (apply) await target.query("select pg_advisory_xact_lock(hashtextextended('board:simllm:import', 0))");
    await plan(source, target, apply);
    await target.query(apply ? "commit" : "rollback");
    console.log(apply ? "Staging import complete." : "Dry run complete. Destination unchanged.");
  } finally {
    await Promise.allSettled([source.end(), target.end()]);
  }
}

main().catch(error => {
  // Driver errors can contain connection details or source row values.
  console.error(error.code ? `Import failed (${error.code}).` : error.message);
  process.exitCode = 1;
});

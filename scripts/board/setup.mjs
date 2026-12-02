import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";

export async function localBoard() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
  `);
  return db;
}

export async function applyMigrations(db, directory, filter = () => true) {
  for (const file of readdirSync(directory).filter(name => name.endsWith(".sql") && filter(name)).sort()) {
    try {
      await db.exec(readFileSync(new URL(file, directory), "utf8"));
    } catch (error) {
      throw new Error(`Migration ${file} failed: ${error.message}`, { cause: error });
    }
  }
}

import { PGlite } from "@electric-sql/pglite";
import type { Db } from "../engine/db.ts";
import { SCHEMA } from "../engine/schema.ts";
import { postgres } from "../server/pg.ts";

/** PGlite by default. Set TEST_DATABASE_URL to run the same tests on a real Postgres server. */
export async function testDb(): Promise<Db> {
  if (process.env.TEST_DATABASE_URL) {
    const db = postgres(process.env.TEST_DATABASE_URL);
    await db.exec("drop schema public cascade; create schema public;");
    await db.exec(SCHEMA);
    return db;
  }
  return pglite(await PGlite.create());
}
export async function pglite(pg: PGlite): Promise<Db> {
  await pg.exec(SCHEMA);
  return {
    query: async (sql, params) => (await pg.query<any>(sql, params as any[])).rows,
    exec: async (sql) => void (await pg.exec(sql)),
    tx: (work) => pg.transaction((t) => work(async (sql, params) => (await t.query<any>(sql, params as any[])).rows)),
  };
}

import pg from "pg";
import type { Db } from "../engine/db.ts";
import { SUPABASE_ROOTS } from "./supabase-ca.ts";

/** Supabase signs with its own root, so check against that. Any other server follows its own connection string. */
function settings(url: string): pg.PoolConfig {
  const at = new URL(url);
  if (!/\.supabase\.(com|co)$/.test(at.hostname)) return { connectionString: url };
  at.search = "";
  return { connectionString: at.href, ssl: { ca: SUPABASE_ROOTS, rejectUnauthorized: true } };
}

export function postgres(url: string, max = 5): Db {
  const pool = new pg.Pool({ ...settings(url), max, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 });
  pool.on("error", (e) => console.error("Lost an idle database connection:", e.message));
  return {
    query: async (sql, params) => (await pool.query(sql, params as any[])).rows,
    exec: async (sql) => void (await pool.query(sql)),
    async tx(work) {
      const c = await pool.connect();
      try {
        await c.query("begin");
        const out = await work(async (sql, params) => (await c.query(sql, params as any[])).rows);
        await c.query("commit");
        return out;
      } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
    },
  };
}

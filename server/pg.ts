import pg from "pg";
import type { Db } from "../engine/db.ts";

export function postgres(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 5 });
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

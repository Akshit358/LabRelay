import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../server/app.ts";
import { randomToken } from "../engine/crypto.ts";
import type { Db } from "../engine/db.ts";
import { SCHEMA } from "../engine/schema.ts";

/** Files are gzipped at build time, and unpacked here, so a phone downloads about a third as much. */
async function load(name: string, got: (bytes: number) => void) {
  const r = await fetch(`./pg/${name}`);
  if (!r.ok || !r.body) throw new Error("The demo files didn't load");
  const counted = r.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(c, out) { got(c.byteLength); out.enqueue(c); } }));
  return new Response(counted.pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)).blob();
}
export async function start(progress: (share: number) => void) {
  const total = __PG_BYTES__; let bytes = 0;
  const got = (n: number) => progress(Math.min(1, (bytes += n) / total));
  const [wasm, init, data] = await Promise.all([load("engine.bin", got), load("init.bin", got), load("files.bin", got)]);
  const pg = await PGlite.create({
    pgliteWasmModule: await WebAssembly.compile(await wasm.arrayBuffer()), initdbWasmModule: await WebAssembly.compile(await init.arrayBuffer()), fsBundle: data,
  });
  await pg.exec(SCHEMA);
  const db: Db = {
    query: async (sql, params) => (await pg.query<any>(sql, params as any[])).rows,
    exec: async (sql) => void (await pg.exec(sql)),
    tx: (work) => pg.transaction((t) => work(async (sql, params) => (await t.query<any>(sql, params as any[])).rows)),
  };
  const app = createApp(db, randomToken());
  return (path: string, init: RequestInit) => app.request(path, init);
}
declare const __PG_BYTES__: number;

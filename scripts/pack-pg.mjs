// Gzips the in-page Postgres files into public-demo/pg, and prints their size for the loading bar.
import { gzipSync } from "node:zlib";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const from = "node_modules/@electric-sql/pglite/dist/", to = "public-demo/pg/";
mkdirSync(to, { recursive: true });
let bytes = 0;
for (const [a, b] of [["pglite.wasm", "engine.bin"], ["initdb.wasm", "init.bin"], ["pglite.data", "files.bin"]]) { const z = gzipSync(readFileSync(from + a), { level: 9 }); bytes += z.length; writeFileSync(to + b, z); }
writeFileSync(to + "size.json", JSON.stringify(bytes));
console.log(`${(bytes / 1e6).toFixed(1)} MB`);

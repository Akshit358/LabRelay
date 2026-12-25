// Writes .vercel/output. With a database connected: the page as static files, and the API as one bundled function in Sydney.
// With no database yet: the version that runs the same API on a small Postgres inside the visitor's own browser.
import { execSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
const server = Boolean(process.env.DATABASE_URL ?? process.env.POSTGRES_URL);
console.log(server ? "Database connected: building the server version" : "No database connected: building the in-browser version");
execSync(`npm run ${server ? "build" : "build:demo"}`, { stdio: "inherit" });
const out = ".vercel/output", fn = `${out}/functions/api.func`;
rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/static`, { recursive: true });
cpSync(server ? "dist" : "dist-demo", `${out}/static`, { recursive: true });
// Vite also copies PGlite's unzipped files, which the page never asks for.
if (!server) for (const f of readdirSync(`${out}/static/assets`)) if (/\.(wasm|data)$/.test(f)) rmSync(`${out}/static/assets/${f}`);
if (server) {
mkdirSync(fn, { recursive: true });
await build({ entryPoints: ["server/vercel.ts"], bundle: true, platform: "node", target: "node22", format: "cjs", outfile: `${fn}/index.js`, external: ["pg-native"], footer: { js: "module.exports = module.exports.default;" } });
writeFileSync(`${fn}/package.json`, '{"type":"commonjs"}');
writeFileSync(`${fn}/.vc-config.json`, JSON.stringify({ runtime: "nodejs22.x", handler: "index.js", launcherType: "Nodejs", shouldAddHelpers: false, maxDuration: 20, regions: ["syd1"] }));
}
writeFileSync(`${out}/config.json`, JSON.stringify({
  version: 3,
  routes: [
    { src: "/.*", continue: true, headers: {
      "Content-Security-Policy": `default-src 'self'; script-src 'self'${server ? "" : " 'wasm-unsafe-eval'"}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'`,
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" } },
    { src: "/assets/.*", continue: true, headers: { "Cache-Control": "public, max-age=31536000, immutable" } },
    ...(server ? [{ src: "^/api(?:/.*)?$", dest: "/api" }] : []),
    { handle: "filesystem" },
    { src: "^/$", dest: "/index.html" },
  ],
  crons: !server ? [] : [{ path: "/api/health", schedule: "0 18 * * *" }], // once a day, so a free database isn't put to sleep
}));

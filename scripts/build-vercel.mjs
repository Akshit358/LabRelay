// Writes .vercel/output: the built page as static files, and the API as one bundled function in Sydney, next to the database.
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
const out = ".vercel/output", fn = `${out}/functions/api.func`;
rmSync(out, { recursive: true, force: true });
mkdirSync(fn, { recursive: true });
cpSync("dist", `${out}/static`, { recursive: true });
await build({ entryPoints: ["server/vercel.ts"], bundle: true, platform: "node", target: "node22", format: "cjs", outfile: `${fn}/index.js`, external: ["pg-native"], footer: { js: "module.exports = module.exports.default;" } });
writeFileSync(`${fn}/package.json`, '{"type":"commonjs"}');
writeFileSync(`${fn}/.vc-config.json`, JSON.stringify({ runtime: "nodejs22.x", handler: "index.js", launcherType: "Nodejs", shouldAddHelpers: false, maxDuration: 20, regions: ["syd1"] }));
writeFileSync(`${out}/config.json`, JSON.stringify({
  version: 3,
  routes: [
    { src: "/.*", continue: true, headers: {
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" } },
    { src: "/assets/.*", continue: true, headers: { "Cache-Control": "public, max-age=31536000, immutable" } },
    { src: "^/api(?:/.*)?$", dest: "/api" },
    { handle: "filesystem" },
    { src: "^/$", dest: "/index.html" },
  ],
  crons: [{ path: "/api/health", schedule: "0 18 * * *" }], // once a day, so a free database isn't put to sleep
}));

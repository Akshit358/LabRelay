import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { createApp } from "./app.ts";
import { SCHEMA } from "../engine/schema.ts";
import { postgres } from "./pg.ts";
import { outsideWorld } from "./send.ts";

const url = process.env.DATABASE_URL, secret = process.env.SESSION_SECRET;
if (!url || !secret || secret.length < 32) throw new Error("Set DATABASE_URL, and a SESSION_SECRET of at least 32 characters");
const db = postgres(url);
await db.exec(SCHEMA);

const web = new Hono();
web.use(async (c, next) => {
  await next();
  c.header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer"); // a secure link must never leak through the Referer header
});
web.route("/", createApp(db, secret, outsideWorld(process.env)));
web.use("*", serveStatic({ root: "./dist" }));
web.get("*", serveStatic({ path: "./dist/index.html" }));
const port = Number(process.env.PORT ?? 8787);
serve({ fetch: web.fetch, port }, () => console.log(`LabRelay is on http://localhost:${port}`));

import { createHash } from "node:crypto";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "./app.ts";
import { postgres } from "./pg.ts";
import { outsideWorld } from "./send.ts";

/** The API as one Vercel function. scripts/build-vercel.mjs bundles it. The tables come from migrations/, not from here. */
const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
if (!url) throw new Error("Connect a Postgres database first (DATABASE_URL or POSTGRES_URL)");
// With no SESSION_SECRET, sessions are signed with a key derived from the database password, which only the server knows.
const secret = process.env.SESSION_SECRET ?? createHash("sha256").update(`labrelay sessions v1\n${url}`).digest("hex");
export default getRequestListener(createApp(postgres(url, 3), secret, outsideWorld(process.env)).fetch);

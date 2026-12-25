import net from "node:net";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import type { Db } from "../engine/db.ts";
import { buildOru } from "../engine/hl7.ts";
import { createLab, inLab, run } from "../engine/lab.ts";
import { outsideWorld } from "../server/send.ts";
import { mllpServer } from "../server/mllp.ts";
import { testDb } from "./db.ts";

let db: Db, app: ReturnType<typeof createApp>;
beforeAll(async () => { db = await testDb(); app = createApp(db, "x".repeat(40)); }, 60_000);
const call = async (path: string, token = "", body?: unknown) => {
  const r = await app.request(`/api${path}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json()) as any };
};
const start = async () => (await call("/start", "", {})).json.token as string;
const as = async (t: string, role: string, clinic?: string) => (await call("/role", t, { role, clinic })).json.token as string;
const labOf = (t: string) => JSON.parse(atob(t.split(".")[0]!.replaceAll("-", "+").replaceAll("_", "/"))).lab as string;

describe("who can see what", () => {
  it("turns away missing, forged and edited sessions", async () => {
    const t = await start(), [body, sig] = t.split(".") as [string, string];
    const forged = btoa(JSON.stringify({ ...JSON.parse(atob(body)), role: "it" })).replace(/=+$/, "");
    for (const bad of ["", "nonsense", `${forged}.${sig}`]) expect((await call("/board", bad)).status).toBe(401);
  });
  it("never sends Lab IT a name or a result", async () => {
    const t = await start(), it_ = await as(t, "it");
    const b = (await call("/board", it_)).json;
    expect(b.specimens.length).toBeGreaterThan(3);
    expect(JSON.stringify(b)).not.toMatch(/ Example"|growth|detected|POSITIVE/);
    for (const s of b.specimens) expect(JSON.stringify((await call(`/specimens/${s.id}`, it_)).json)).not.toMatch(/ Example"|growth|detected|POSITIVE|aureus|coli/);
  });
  it("shows a clinic only its own delivered results", async () => {
    const t = await start(), c = await as(t, "clinic", "ward");
    await inLab(db, labOf(t), "Tester", (l) => run(l, 90));
    const mine = (await call("/board", c)).json.specimens;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((s: any) => s.clinic === "Ward 4" && ["delivered", "read"].includes(s.stage))).toBe(true);
    const other = (await call("/board", t)).json.specimens.find((s: any) => s.clinic !== "Ward 4");
    expect((await call(`/specimens/${other.id}`, c)).status).toBe(404);
    expect((await call(`/specimens/${other.id}/release`, c, {})).status).toBe(403);
    expect((await call("/audit", c)).status).toBe(403);
  });
  it("gives outside clinics no way to sign in", async () => expect((await call("/role", await start(), { role: "clinic", clinic: "banksia" })).status).toBe(400));
  it("keeps sandboxes apart", async () => {
    const a = await start(), b = await start(), s = (await call("/board", a)).json.specimens[0];
    expect((await call(`/specimens/${s.id}`, b)).status).toBe(404);
    await call("/connections", a, { lab: false });
    expect((await call("/board", b)).json.links.lab).toBe(true);
  });
});

it("always accounts for every result", async () => {
  const t = await start();
  for (const change of [{ lab: false }, { lab: true, loseReplies: true }, { clinic: false }, { clinic: true, loseReplies: false }]) {
    await call("/connections", t, change);
    await inLab(db, labOf(t), "Tester", (l) => run(l, 15));
    expect((await call("/board", t)).json.counts.lost).toBe(0);
  }
});

async function finished(t: string) {
  const id = (await call("/forms", t, { test: "UMCS", clinic: "ironbark" })).json.id as string;
  expect((await call(`/specimens/${id}/release`, t, {})).status).toBe(409);
  await call(`/specimens/${id}/enter`, t, {});
  await inLab(db, labOf(t), "Tester", (l) => run(l, 30));
  expect((await call(`/specimens/${id}/release`, t, {})).status).toBe(200);
  return id;
}
it("takes a paper form all the way to a doctor outside, by link and code", async () => {
  const t = await start(), id = await finished(t), k = (await call(`/specimens/${id}/link`, t, {})).json;
  const { code } = (await call("/link/code", "", { token: k.token })).json;
  expect((await call("/link/open", "", { token: k.token, code: "1" })).status).toBe(403);
  expect((await call("/link/open", "", { token: k.token, code })).json.labNo).toMatch(/^TEST-/);
  expect((await call(`/specimens/${id}`, t)).json.stage).toBe("read");
});

it("sends real messages only to the test address, and never shows the link or the code", async () => {
  const sent: { url: string; body: string }[] = [], real = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any) => { sent.push({ url: String(url), body: String(init.body) }); return Response.json({ services: [{ sid: "VAtest" }], status: /Code=123456/.test(init.body) ? "approved" : "pending" }); }) as typeof fetch;
  try {
    const live = createApp(db, "x".repeat(40), outsideWorld({ RESEND_API_KEY: "k", SITE_URL: "https://site.test", TEST_EMAILS: "Me@site.test", TWILIO_ACCOUNT_SID: "a", TWILIO_AUTH_TOKEN: "b", TEST_PHONE: "+61400000123" }));
    const go = async (path: string, token: string, body: unknown) => { const r = await live.request(`/api${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, json: (await r.json()) as any }; };
    const t = await start(), id = await finished(t);
    expect((await go(`/specimens/${id}/email`, t, { email: "stranger@else.test" })).status).toBe(403);
    expect(sent).toHaveLength(0);
    expect((await go(`/specimens/${id}/email`, t, { email: "me@site.test" })).json).toEqual({ ok: true });
    expect(sent[0]!.body).not.toMatch(/ Example|growth|coli/);
    const link = /#open-([\w-]+)/.exec(sent[0]!.body)![1]!;
    expect((await go("/link/code", "", { token: link })).json).toEqual({ phone: "the phone ending in 123", code: null, how: "text" });
    expect((await go("/link/open", "", { token: link, code: "999999" })).status).toBe(403);
    expect((await go("/link/open", "", { token: link, code: "123456" })).json.labNo).toMatch(/^TEST-/);
    expect(sent.map((x) => x.url)).toContain("https://verify.twilio.com/v2/Services/VAtest/VerificationCheck");
    // A link that was only shown on screen must never text the real phone.
    const before = sent.length, k = (await go(`/specimens/${id}/link`, t, {})).json;
    expect((await go("/link/code", "", { token: k.token })).json.code).toMatch(/^\d{6}$/);
    expect(sent).toHaveLength(before);
  } finally { globalThis.fetch = real; }
});

it("calls the phone when texts are refused, and doesn't count a code that never went out", async () => {
  const real = globalThis.fetch, asked: string[] = []; let link = "", calls = true;
  globalThis.fetch = (async (url: any, init: any) => {
    const body = String(init.body ?? ""), channel = /Channel=(\w+)/.exec(body)?.[1];
    if (String(url).includes("resend")) link = /#open-([\w-]+)/.exec(body)![1]!;
    if (channel) { asked.push(channel); if (channel === "sms" || !calls) return Response.json({ code: 60250 }, { status: 403 }); }
    return Response.json({ services: [{ sid: "VAtest" }], status: "approved" });
  }) as typeof fetch;
  try {
    const t = await start(), id = await finished(t);
    const live = createApp(db, "x".repeat(40), outsideWorld({ NODE_ENV: "test", RESEND_API_KEY: "k", SITE_URL: "https://site.test", TEST_EMAILS: "me@site.test", TWILIO_ACCOUNT_SID: "a", TWILIO_AUTH_TOKEN: "b", TEST_PHONE: "+61400000123" }));
    const go = async (path: string, token: string, body: unknown) => { const r = await live.request(`/api${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, json: (await r.json()) as any }; };
    await go(`/specimens/${id}/email`, t, { email: "me@site.test" });
    calls = false;
    for (let i = 0; i < 7; i++) expect((await go("/link/code", "", { token: link })).status).toBe(502);
    calls = true; asked.length = 0;
    expect((await go("/link/code", "", { token: link })).json.how).toBe("call");
    expect(asked).toEqual(["sms", "call"]);
    expect((await go("/link/open", "", { token: link, code: "123456" })).status).toBe(200);
  } finally { globalThis.fetch = real; }
});

it("catches a changed audit line", async () => {
  const t = await start();
  expect((await call("/audit", t)).json.check.ok).toBe(true);
  await call("/audit/tamper", t, {});
  expect((await call("/audit", t)).json.check.ok).toBe(false);
});

it("takes HL7 over a real network connection, even split into pieces, and stores a repeat once", async () => {
  const lab = await createLab(db, 4, 0);
  const labNo = await inLab(db, lab, "Tester", async (l) => {
    const s = await l.specimen(await l.arrive({ test: "BCUL", clinic: "ward" }));
    await l.move(s, "sending"); return s.lab_no as string;
  });
  const server = mllpServer((m) => inLab(db, lab, "Machine", (l) => l.receive(m)));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const frame = Buffer.from(`\x0b${buildOru({ controlId: "NET1", machine: "CABINET", at: 1, labNo, patient: "Leo Example", code: "BCUL", testName: "Blood culture", result: "No growth so far", flag: "normal" })}\x1c\r`);
  const replies = await new Promise<string>((ok) => {
    const s = net.connect((server.address() as net.AddressInfo).port, "127.0.0.1"); let got = "";
    s.on("data", (d) => { got += d; if (got.split("\x1c").length === 3) { s.end(); ok(got); } });
    s.write(frame.subarray(0, 40)); setTimeout(() => s.write(Buffer.concat([frame.subarray(40), frame])), 30);
  });
  server.close();
  expect(replies.match(/MSA\|AA\|NET1/g)).toHaveLength(2);
  expect((await db.query("select repeats from inbox where control_id='NET1' and sandbox_id=$1", [lab]))[0]!.repeats).toBe(1);
  expect((await db.query("select result from specimens where lab_no=$1 and sandbox_id=$2", [labNo, lab]))[0]!.result).toBe("No growth so far");
});

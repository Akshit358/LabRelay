import net from "node:net";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import type { Db } from "../engine/db.ts";
import { buildOru } from "../engine/hl7.ts";
import { createLab, inLab, run } from "../engine/lab.ts";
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
    const t = await start(), c = await as(t, "clinic", "banksia");
    await inLab(db, labOf(t), "Tester", (l) => run(l, 60));
    const mine = (await call("/board", c)).json.specimens;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((s: any) => s.clinic === "Banksia Street Clinic" && ["delivered", "read"].includes(s.stage))).toBe(true);
    const other = (await call("/board", t)).json.specimens.find((s: any) => s.clinic !== "Banksia Street Clinic");
    expect((await call(`/specimens/${other.id}`, c)).status).toBe(404);
    expect((await call(`/specimens/${other.id}/release`, c, {})).status).toBe(403);
    expect((await call("/audit", c)).status).toBe(403);
  });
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

it("sends a clinic a link and a separate code, and hears when it's opened", async () => {
  const t = await start();
  const id = await inLab(db, labOf(t), "Tester", async (l) => {
    const sid = await l.arrive({ test: "UMCS", clinic: "ironbark", urgent: false }), s = await l.specimen(sid);
    Object.assign(s, { result: "No significant growth", flag: "normal", stage: "checking" });
    await l.release(s, "Tester"); return sid;
  });
  const k = (await call(`/specimens/${id}/link`, t, {})).json;
  expect((await call("/link/open", "", { token: k.token, code: "1" })).status).toBe(403);
  expect((await call("/link/open", "", { token: k.token, code: k.code })).json.labNo).toMatch(/^TEST-/);
  expect((await call(`/specimens/${id}`, t)).json.stage).toBe("read");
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

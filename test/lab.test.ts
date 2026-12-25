import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../engine/db.ts";
import { checkAudit, createLab, inLab, openLink, run, setLink, type Lab } from "../engine/lab.ts";
import { buildOru, hidePrivate, parse, readOru } from "../engine/hl7.ts";
import { testDb } from "./db.ts";

let db: Db;
beforeAll(async () => { db = await testDb(); }, 60_000);
const act = <T>(id: string, work: (l: Lab) => Promise<T>) => inLab(db, id, "Tester", work);
const count = async (sql: string, id: string) => (await db.query(`select count(*)::int n from ${sql}`, [id]))[0]!.n as number;

describe("HL7", () => {
  const m = { controlId: "M1", machine: "LINE", at: 500, labNo: "TEST-1", patient: "Mei Example", code: "UMCS", testName: "Urine culture", loinc: "630-4", result: "E|coli ^10 & \\ ~more", flag: "critical" };
  it("survives a round trip, special characters included", () => expect(readOru(buildOru(m))).toEqual({ controlId: "M1", labNo: "TEST-1", result: m.result, flag: "critical" }));
  it("puts values in the numbered fields the standard names", () => {
    const s = parse(buildOru(m));
    expect([s.get("MSH")![9], s.get("OBR")![25], s.get("OBX")![8], s.get("OBX")![11]]).toEqual(["ORU^R01^ORU_R01", "F", "AA", "F"]);
  });
  it("hides the person and the result from Lab IT", () => expect(hidePrivate(buildOru(m))).not.toMatch(/Mei|coli|\|AA\|/));
  it("refuses rubbish", () => expect(() => readOru("hello")).toThrow());
});

describe("the queue", () => {
  it("loses nothing and repeats nothing when the server drops and replies vanish", async () => {
    const id = await createLab(db, 7);
    await act(id, async (l) => { await setLink(l, { lab_link: false }); await run(l, 40); });
    const stuck = await count("outbox where status='waiting' and hop='lab' and sandbox_id=$1", id);
    expect(stuck).toBeGreaterThan(3);
    expect(await count("specimens where stage='sending' and result is null and sandbox_id=$1", id)).toBe(stuck);
    await act(id, async (l) => { await setLink(l, { lab_link: true, lose_replies: true }); await run(l, 40); await setLink(l, { lose_replies: false }); await run(l, 20); });
    const sent = await count("outbox where hop='lab' and sandbox_id=$1", id);
    const waiting = await count("outbox where hop='lab' and status='waiting' and sandbox_id=$1", id);
    expect(await count("inbox where control_id like 'M%' and sandbox_id=$1", id)).toBe(sent - waiting);
    expect(await count("inbox where repeats > 0 and sandbox_id=$1", id)).toBeGreaterThan(0);
    // One result each: a sample never went back to "checking" a second time.
    expect((await db.query("select specimen_id from events where text='Reached the lab system' and sandbox_id=$1 group by 1 having count(*) > 1", [id])).length).toBe(0);
  });

  it("waits longer between tries, up to a limit", async () => {
    const id = await createLab(db, 3);
    await act(id, async (l) => { await setLink(l, { lab_link: false }); await run(l, 60); });
    const [m] = await db.query("select attempts, created_at from outbox where status='waiting' and sandbox_id=$1 order by created_at limit 1", [id]);
    expect(m!.attempts).toBeGreaterThan(5); expect(m!.attempts).toBeLessThan(14);
  });
});

describe("alerts", () => {
  it("opens one per sample, and closes it when the sample moves", async () => {
    const id = await createLab(db, 7);
    await act(id, async (l) => { await setLink(l, { lab_link: false }); await run(l, 30); });
    expect(await count("alerts where stage='sending' and closed_at is null and sandbox_id=$1", id)).toBeGreaterThan(0);
    expect((await db.query("select specimen_id from alerts where closed_at is null and sandbox_id=$1 group by 1 having count(*)>1", [id])).length).toBe(0);
    await act(id, async (l) => { await setLink(l, { lab_link: true }); await run(l, 2); });
    expect(await count("alerts where stage='sending' and closed_at is null and sandbox_id=$1", id)).toBe(0);
  });
  it("keeps asking about an unread critical result, further up each time", async () => {
    const id = await createLab(db, 11);
    await act(id, (l) => run(l, 400));
    const told = await db.query("select a.told from alerts a join specimens s on s.id=a.specimen_id where s.flag='critical' and a.stage='delivered' and a.sandbox_id=$1", [id]);
    expect(told.map((t) => t.told)).toContain("Lab staff, to phone the clinic");
  }, 60_000);
});

describe("secure links", () => {
  async function link() {
    const id = await createLab(db, 5, 0);
    return act(id, async (l) => {
      const sid = await l.arrive({ test: "UMCS", clinic: "ironbark", urgent: false });
      const s = await l.specimen(sid);
      Object.assign(s, { result: "No significant growth", flag: "normal", stage: "checking" });
      await l.release(s, "Tester");
      s.next_at = null; await l.q("update specimens set next_at=null where id=$1", [sid]);
      return { id, sid, ...(await l.newLink(s)) };
    });
  }
  it("opens with the right code, and tells the lab it was read", async () => {
    const k = await link();
    expect((await openLink(db, k.token, k.code)).result).toBe("No significant growth");
    expect((await db.query("select stage, read_by from specimens where id=$1", [k.sid]))[0]).toEqual({ stage: "read", read_by: "Clinic, by secure link" });
  });
  it("locks after five wrong codes, even for the right one", async () => {
    const k = await link(), wrong = k.code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await expect(openLink(db, k.token, wrong)).rejects.toThrow();
    await expect(openLink(db, k.token, k.code)).rejects.toThrow("ended");
  });
  it("expires, and an old link stops when a new one is sent", async () => {
    const k = await link();
    const fresh = await act(k.id, async (l) => l.newLink(await l.specimen(k.sid)));
    await expect(openLink(db, k.token, k.code)).rejects.toThrow("ended");
    await act(k.id, async (l) => { l.box.clock += 24 * 60 + 1; });
    await expect(openLink(db, fresh.token, fresh.code)).rejects.toThrow("expired");
  });
  it("stores neither the link, the code nor a readable result", async () => {
    const k = await link();
    const raw = JSON.stringify(await db.query("select * from links where sandbox_id=$1", [k.id]));
    for (const secret of [k.token, `"${k.code}"`, "growth", "Example"]) expect(raw).not.toContain(secret);
  });
});

describe("the audit log", () => {
  it("notices an edited, a deleted and a chopped-off line", async () => {
    for (const harm of ["update audit set actor='Nobody' where seq=2 and sandbox_id=$1", "delete from audit where seq=2 and sandbox_id=$1", "delete from audit where sandbox_id=$1 and seq=(select max(seq) from audit where sandbox_id=$1)"]) {
      const id = await createLab(db, 9);
      expect((await checkAudit(db.query, id)).ok).toBe(true);
      await db.query(harm, [id]);
      expect((await checkAudit(db.query, id)).ok).toBe(false);
    }
  });
});

import { Hono, type Context } from "hono";
import { CLINICS, TESTS } from "../engine/catalog.ts";
import { readSession, signSession } from "../engine/crypto.ts";
import type { Db } from "../engine/db.ts";
import { hidePrivate } from "../engine/hl7.ts";
import { catchUp, checkAudit, createLab, inLab, openLink, Problem, sendCode, setLink, type Lab, type Texts } from "../engine/lab.ts";

/** Who may see what is decided here, on the server. The page only ever gets what its role is allowed. */
export type Role = "scientist" | "it" | "clinic";
interface Session { lab: string; role: Role; clinic?: string; exp: number }
const ACTOR = (s: Session) => (s.role === "scientist" ? "Duty scientist" : s.role === "it" ? "Lab IT" : `Doctor, ${CLINICS[s.clinic!]!.name}`);
type Env = { Variables: { me: Session } };
const UUID = /^[0-9a-f-]{36}$/;

/** Real email and text messages. Left out, everything stays on screen. */
export interface Outside { emails?: { allowed(address: string): boolean; send(address: string, token: string, clinic: string): Promise<void> }; texts?: Texts }

export function createApp(db: Db, secret: string, outside: Outside = {}) {
  const app = new Hono<Env>().basePath("/api");
  const body = async (c: Context) => { const b = await c.req.json().catch(() => null); if (!b || typeof b !== "object") throw new Problem(400, "Send JSON"); return b as Record<string, unknown>; };
  const text = (v: unknown, max = 100) => { if (typeof v !== "string" || !v || v.length > max) throw new Problem(400, "Something is missing"); return v; };
  const only = (me: Session, ...roles: Role[]) => { if (!roles.includes(me.role)) throw new Problem(403, "Your role can't do that"); };
  const token = (s: Omit<Session, "exp">) => signSession(secret, { ...s, exp: Date.now() + 12 * 3600_000 });

  app.onError((e, c) => {
    if (e instanceof Problem) return c.json({ error: e.message }, e.status as 400);
    console.error(e);
    return c.json({ error: "Something went wrong on our side" }, 500);
  });
  app.use(async (c, next) => { await next(); c.header("Cache-Control", "no-store"); });

  app.get("/health", async (c) => { await db.query("select 1"); return c.json({ ok: true, email: Boolean(outside.emails), text: (await outside.texts?.ready?.()) ?? false }); });

  app.post("/start", async (c) => {
    await db.query("delete from sandboxes where last_tick < now() - interval '1 day'");
    const [n] = await db.query("select count(*)::int n from sandboxes where created_at > now() - interval '1 hour'");
    if (n!.n > 300) throw new Problem(429, "The demo is busy. Please try again in a while.");
    const lab = await createLab(db);
    return c.json({ token: await token({ lab, role: "scientist" }), role: "scientist" });
  });

  // Asking for a code and opening a link are the only things a clinic can do without signing in.
  app.post("/link/code", async (c) => { const b = await body(c); return c.json(await sendCode(db, text(b.token), outside.texts)); });
  app.post("/link/open", async (c) => { const b = await body(c); return c.json(await openLink(db, text(b.token), text(b.code, 10).replace(/\D/g, ""), outside.texts)); });

  app.use(async (c, next) => {
    const me = await readSession<Session>(secret, (c.req.header("Authorization") ?? "").replace("Bearer ", ""));
    if (!me) throw new Problem(401, "Please start the demo again");
    c.set("me", me);
    await next();
  });
  const act = <T>(c: Context<Env>, work: (lab: Lab, me: Session) => Promise<T>) => { const me = c.get("me"); return inLab(db, me.lab, ACTOR(me), (l) => work(l, me)); };
  const sample = async (lab: Lab, me: Session, id: string) => {
    if (!UUID.test(id)) throw new Problem(404, "That sample isn't here");
    const s = await lab.specimen(id);
    if (me.role === "clinic" && (s.clinic !== me.clinic || !["delivered", "read"].includes(s.stage))) throw new Problem(404, "That sample isn't here");
    return s;
  };

  // The demo lets you step into each role. A real system would take the role from the hospital's own sign-in.
  app.post("/role", async (c) => {
    const b = await body(c), me = c.get("me"), role = text(b.role) as Role;
    if (!["scientist", "it", "clinic"].includes(role)) throw new Problem(400, "Unknown role");
    const clinic = role === "clinic" ? text(b.clinic) : undefined;
    if (clinic && !CLINICS[clinic]?.inside) throw new Problem(400, "Only doctors inside the hospital can sign in"); // outside clinics get a link instead
    return c.json({ token: await token({ lab: me.lab, role, clinic }), role, clinic });
  });

  const view = (s: Record<string, any>, role: Role) => ({
    id: s.id, labNo: s.lab_no, test: TESTS[s.test]!.name, plate: TESTS[s.test]!.plate, machine: TESTS[s.test]!.machine, clinic: CLINICS[s.clinic]!.name, inside: CLINICS[s.clinic]!.inside,
    urgent: s.urgent, held: s.hold, stage: s.stage, since: s.stage_since, due: s.due_at, late: s.stage !== "read" && s.due_at !== null && s.due_at < s.now, loggedAt: s.logged_at, readAt: s.read_at, readBy: s.read_by,
    alert: s.told ? { told: s.told, level: s.level, since: s.opened_at } : null,
    ...(role === "it" ? {} : { patient: s.patient, doctor: s.doctor, result: s.result, flag: s.flag }),
  });

  app.get("/board", async (c) => c.json(await act(c, async (lab, me) => {
    await catchUp(lab);
    const { q, box } = lab, mine = me.role === "clinic";
    const rows = await q(`select s.*, $2::int as now, a.told, a.level, a.opened_at from specimens s left join alerts a on a.specimen_id=s.id and a.closed_at is null
      where s.sandbox_id=$1 and ${mine ? "s.clinic=$3 and s.stage in ('delivered','read')" : "$3::text is null"} and (s.stage <> 'read' or s.id in (select id from specimens where sandbox_id=$1 and stage='read' ${mine ? "and clinic=$3" : ""} order by read_at desc limit 12))
      order by s.lab_no desc limit 150`, [box.id, box.clock, mine ? me.clinic : null]);
    const [n] = await q(`select (select count(*)::int from outbox where sandbox_id=$1 and hop='lab') made, (select count(*)::int from outbox where sandbox_id=$1 and hop='lab' and status='waiting') waiting_lab,
      (select count(*)::int from outbox where sandbox_id=$1 and hop='clinic' and status='waiting') waiting_clinic, (select count(*)::int from inbox where sandbox_id=$1 and control_id like 'M%') received,
      (select coalesce(sum(repeats),0)::int from inbox where sandbox_id=$1) repeats, (select count(*)::int from specimens where sandbox_id=$1 and stage='read') read_count`, [box.id]);
    const recent = mine ? [] : await q("select e.at, e.text, e.tone, case when e.text like 'A paper form%' then null else s.lab_no end as lab_no from events e left join specimens s on s.id=e.specimen_id where e.sandbox_id=$1 order by e.id desc limit 14", [box.id]);
    // "Arrived, but the reply was lost" is waiting and received at once, so it must not be counted twice.
    const [both] = await q("select count(*)::int n from outbox o join inbox i on i.sandbox_id=o.sandbox_id and i.control_id=o.control_id where o.sandbox_id=$1 and o.hop='lab' and o.status='waiting'", [box.id]);
    return {
      clock: box.clock, speed: box.speed, role: me.role, clinic: me.clinic ? CLINICS[me.clinic] : null,
      links: { lab: box.lab_link, clinic: box.clinic_link, loseReplies: box.lose_replies },
      counts: { made: n!.made, received: n!.received, waitingLab: n!.waiting_lab, waitingClinic: n!.waiting_clinic, repeats: n!.repeats, read: n!.read_count, lost: n!.made - n!.received - (n!.waiting_lab - both!.n) },
      send: { email: Boolean(outside.emails), text: Boolean(outside.texts) },
      specimens: rows.map((r) => view(r, me.role)), recent: recent.map((r) => ({ at: r.at, text: r.text, tone: r.tone, labNo: r.lab_no })),
    };
  })));

  app.get("/specimens/:id", async (c) => c.json(await act(c, async (lab, me) => {
    const s = await sample(lab, me, c.req.param("id")!), { q } = lab;
    const [a] = await q("select told, level, opened_at from alerts where specimen_id=$1 and closed_at is null", [s.id]);
    const events = await q("select at, text, tone from events where specimen_id=$1 order by id", [s.id]);
    const messages = me.role === "clinic" ? [] : await q("select hop, control_id, payload, status, attempts, last_error, created_at, done_at from outbox where specimen_id=$1 order by created_at", [s.id]);
    const links = me.role === "scientist" ? await q("select created_at, emailed, opened_at, wrong_codes, ended, expires_at < now() as over from links where specimen_id=$1 order by created_at desc", [s.id]) : [];
    if (me.role !== "it" && s.result) await lab.audit("Viewed a result", s.lab_no);
    return {
      ...view({ ...s, now: lab.box.clock, ...a }, me.role), events,
      messages: messages.map((m) => ({ hop: m.hop, controlId: m.control_id, status: m.status, attempts: m.attempts, error: m.last_error, at: m.created_at, doneAt: m.done_at,
        payload: me.role === "it" ? (m.hop === "lab" ? hidePrivate(m.payload) : "Hidden. This message holds a patient's result.") : m.payload })),
      links: links.map((l) => ({ at: l.created_at, emailed: l.emailed, opened: l.opened_at, wrongCodes: l.wrong_codes, ended: l.ended ?? (l.over ? "Ended after 24 hours" : null) })),
    };
  })));

  app.post("/specimens/:id/release", async (c) => c.json(await act(c, async (lab, me) => { only(me, "scientist"); await lab.release(await sample(lab, me, c.req.param("id")!), "Duty scientist"); return { ok: true }; })));
  app.post("/specimens/:id/read", async (c) => c.json(await act(c, async (lab, me) => { only(me, "clinic"); await lab.markRead(await sample(lab, me, c.req.param("id")!), ACTOR(me)); return { ok: true }; })));
  app.post("/specimens/:id/phone", async (c) => c.json(await act(c, async (lab, me) => { only(me, "scientist"); const s = await sample(lab, me, c.req.param("id")!); await lab.event(s.id, "The lab phoned the clinic"); await lab.markRead(s, "Clinic, by phone"); return { ok: true }; })));
  // Reception: a new paper form from an outside clinic, and typing it into the system.
  app.post("/forms", async (c) => {
    const b = await body(c), test = text(b.test), clinic = text(b.clinic);
    if (!TESTS[test] || !CLINICS[clinic] || CLINICS[clinic]!.inside) throw new Problem(400, "Pick a test and an outside clinic");
    return c.json(await act(c, async (lab, me) => {
      only(me, "scientist");
      const [n] = await lab.q("select count(*)::int n from specimens where sandbox_id=$1 and hold and stage <> 'read'", [lab.box.id]);
      if (n!.n >= 8) throw new Problem(409, "You already have a few of your own samples on the go. Finish one first.");
      return { id: await lab.arrive({ test, clinic, urgent: false, hold: true }) };
    }));
  });
  app.post("/specimens/:id/enter", async (c) => c.json(await act(c, async (lab, me) => { only(me, "scientist"); await lab.enterForm(await sample(lab, me, c.req.param("id")!), "Reception"); return { ok: true }; })));

  const linkFor = (c: Context<Env>, emailed: boolean) => act(c, async (lab, me) => {
    only(me, "scientist");
    const s = await sample(lab, me, c.req.param("id")!);
    if (!["delivered", "read"].includes(s.stage) || CLINICS[s.clinic]!.inside) throw new Problem(409, "This result doesn't go out by secure link");
    if (emailed) {
      const [n] = await lab.q("select count(*)::int n from links where emailed and made_at > now() - interval '1 day'");
      if (n!.n >= 20) throw new Problem(429, "That's enough real emails for one day. Try again tomorrow.");
    }
    if (s.stage === "delivered") await lab.q("update specimens set next_at=null where id=$1", [s.id]); // leave it for the visitor to open
    await lab.event(s.id, emailed ? "A secure link was emailed" : "A new secure link was sent"); await lab.audit(emailed ? "Emailed a secure link" : "Sent a new secure link", s.lab_no);
    return { ...(await lab.newLink(s, emailed)), clinic: CLINICS[s.clinic]!.name };
  });
  app.post("/specimens/:id/link", async (c) => c.json(await linkFor(c, false)));
  // A real email, and only ever to an address set on the server, so nobody can use the demo to mail strangers.
  app.post("/specimens/:id/email", async (c) => {
    const to = text((await body(c)).email).trim().toLowerCase();
    if (!outside.emails) throw new Problem(409, "Real email isn't set up yet");
    if (!outside.emails.allowed(to)) throw new Problem(403, "This demo only emails the test address set by its owner");
    const { token, clinic } = await linkFor(c, true);
    await outside.emails.send(to, token, clinic);
    return c.json({ ok: true }); // the link itself goes only to the inbox
  });

  app.post("/connections", async (c) => {
    const b = await body(c);
    return c.json(await act(c, async (lab) => {
      const on = (v: unknown) => (typeof v === "boolean" ? v : undefined);
      await setLink(lab, { lab_link: on(b.lab), clinic_link: on(b.clinic), lose_replies: on(b.loseReplies) });
      return { ok: true };
    }));
  });
  app.post("/speed", async (c) => { const b = await body(c); return c.json(await act(c, async (lab) => { await catchUp(lab); lab.box.speed = [0, 1, 3].includes(b.speed as number) ? b.speed : 1; lab.box.ticked = true; return { ok: true }; })); });

  app.get("/audit", async (c) => {
    const me = c.get("me"); only(me, "scientist", "it");
    const lines = await db.query("select seq, at, actor, action, lab_no, hash from audit where sandbox_id=$1 order by seq desc limit 60", [me.lab]);
    return c.json({ lines: lines.map((l) => ({ seq: l.seq, at: l.at, actor: l.actor, action: l.action, labNo: l.lab_no, hash: l.hash })), check: await checkAudit(db.query, me.lab) });
  });
  // For the demo only: quietly change one line in your own sandbox, to see it get caught.
  app.post("/audit/tamper", async (c) => {
    const me = c.get("me"); only(me, "scientist", "it");
    await db.query("update audit set actor='Nobody' where sandbox_id=$1 and seq=(select greatest(1, max(seq)-3) from audit where sandbox_id=$1)", [me.lab]);
    return c.json({ ok: true });
  });

  app.notFound((c) => c.json({ error: "Not found" }, 404));
  return app;
}

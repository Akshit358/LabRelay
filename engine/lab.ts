import { CLINICS, CODE_MINUTES, DOCTORS, ESCALATE_EVERY, FIRST_NAMES, LIMITS, LINK_HOURS, MAX_CODES, MAX_WRONG_CODES, TELL, TESTS, readLimit, type Flag, type Stage } from "./catalog.ts";
import { randomCode, randomToken, same, seal, sha256, unseal } from "./crypto.ts";
import type { Db, Query, Row } from "./db.ts";
import { diagnosticReport } from "./fhir.ts";
import { buildAck, buildOru, readOru, Hl7Error } from "./hl7.ts";

/** For use inside a sentence, keeping names like PCR and Lab IT as they are. */
const midway = (name: string) => (/^(PCR|Lab IT)/.test(name) ? name : name[0]!.toLowerCase() + name.slice(1));

export class Problem extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const uuid = () => crypto.randomUUID();
export const START = 8 * 60; // the pretend day starts at 8 am

/** One visitor's lab, locked for the length of a transaction, so two requests can't both move the same result. */
class Lab {
  q: Query; box: Row; actor: string;
  constructor(q: Query, box: Row, actor: string) { this.q = q; this.box = box; this.actor = actor; }

  random() { // mulberry32: the same seed always gives the same day, which keeps the tests honest
    let t = (this.box.rng = (this.box.rng + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  between(a: number, b: number) { return a + Math.floor(this.random() * (b - a + 1)); }
  pick<T extends { weight: number }>(items: T[]) {
    let n = this.random() * items.reduce((t, i) => t + i.weight, 0);
    return items.find((i) => (n -= i.weight) < 0) ?? items[0]!;
  }

  event(specimen: string | null, text: string, tone = "info") {
    return this.q("insert into events (sandbox_id, specimen_id, at, text, tone) values ($1,$2,$3,$4,$5)", [this.box.id, specimen, this.box.clock, text, tone]);
  }
  /** Each line is hashed together with the one before it, so changing an old line breaks every line after. */
  async audit(action: string, labNo = "", actor = this.actor) {
    const seq = ++this.box.audit_seq, at = this.box.clock;
    const hash = await sha256([this.box.audit_head, seq, at, actor, action, labNo].join("|"));
    this.box.audit_head = hash;
    await this.q("insert into audit (sandbox_id, seq, at, actor, action, lab_no, hash) values ($1,$2,$3,$4,$5,$6,$7)", [this.box.id, seq, at, actor, action, labNo, hash]);
  }
  async specimen(id: string) {
    const [s] = await this.q("select * from specimens where sandbox_id = $1 and id = $2", [this.box.id, id]);
    if (!s) throw new Problem(404, "That sample isn't here");
    return s;
  }

  /** Moving on closes any alert about the stage that has just finished. */
  async move(s: Row, stage: Stage, set: { next_at?: number | null; due_at?: number | null } = {}, how = "It moved on by itself") {
    const now = this.box.clock;
    Object.assign(s, { stage, stage_since: now, next_at: set.next_at ?? null, due_at: set.due_at ?? (LIMITS[stage] ? now + LIMITS[stage]! : null) });
    await this.q("update specimens set stage=$2, stage_since=$3, next_at=$4, due_at=$5, result=$6, flag=$7, via=$8, tested_at=$9, read_at=$10, read_by=$11 where id=$1",
      [s.id, stage, now, s.next_at, s.due_at, s.result, s.flag, s.via, s.tested_at, s.read_at, s.read_by]);
    await this.closeAlert(s.id, how);
  }
  async closeAlert(specimen: string, how: string) {
    await this.q("update alerts set closed_at=$2, closed_how=$3 where specimen_id=$1 and closed_at is null", [specimen, this.box.clock, how]);
  }
  async post(s: Row, hop: "lab" | "clinic", controlId: string, payload: string) {
    await this.q("insert into outbox (id, sandbox_id, specimen_id, hop, control_id, payload, next_try, created_at) values ($1,$2,$3,$4,$5,$6,$7,$7)",
      [uuid(), this.box.id, s.id, hop, controlId, payload, this.box.clock]);
  }

  // ---- the day in the lab, one minute at a time

  async minute() {
    const now = ++this.box.clock;
    if (now >= this.box.next_arrival) await this.arrive();
    const due = await this.q("select * from specimens where sandbox_id=$1 and next_at <= $2 and stage <> 'read' order by next_at, lab_no", [this.box.id, now]);
    for (const s of due) {
      if (s.stage === "form") await this.enterForm(s, "Reception");
      else if (s.stage === "ordered") {
        await this.move(s, "received", { next_at: now + this.between(2, 4) });
        await this.event(s.id, "The sample reached the lab. The request was already on the computer.");
      } else if (s.stage === "received") {
        const t = TESTS[s.test]!;
        await this.move(s, "testing", { next_at: now + this.between(...t.minutes) });
        await this.event(s.id, `The lab put it on the ${midway(t.machine)}`);
      } else if (s.stage === "testing") await this.finish(s);
      else if (s.stage === "checking") await this.release(s, "Duty scientist");
      else if (s.stage === "delivered") await this.markRead(s, CLINICS[s.clinic]!.inside ? `Doctor, ${CLINICS[s.clinic]!.name}` : "Clinic, by secure link");
    }
    await this.sendWaiting();
    await this.watch();
  }

  /** "hold" is for a sample a visitor is following: it waits for them at each step a person would do. */
  async arrive(over: Partial<Row> = {}) {
    const b = this.box, test = over.test ?? this.pick([{ id: "UMCS", weight: 4 }, { id: "BCUL", weight: 3 }, { id: "WSWB", weight: 2 }, { id: "RPCR", weight: 3 }]).id;
    const clinic = CLINICS[over.clinic ?? this.pick(Object.values(CLINICS)).id]!, stage = clinic.inside ? "ordered" : "form", hold = over.hold ?? false;
    const s: Row = { id: uuid(), lab_no: `TEST-${b.next_no++}`, patient: `${FIRST_NAMES[this.between(0, FIRST_NAMES.length - 1)]} Example`, urgent: over.urgent ?? (test === "BCUL" || this.random() < 0.15) };
    const doctor = DOCTORS[this.between(0, DOCTORS.length - 1)]!;
    b.next_arrival = b.clock + this.between(3, 6);
    await this.q("insert into specimens (id, sandbox_id, lab_no, patient, test, clinic, doctor, urgent, hold, stage, stage_since, next_at, due_at, logged_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$11)",
      [s.id, b.id, s.lab_no, s.patient, test, clinic.id, doctor, s.urgent, hold, stage, b.clock, hold ? null : b.clock + this.between(2, 5), b.clock + LIMITS[stage]!]);
    await this.event(s.id, clinic.inside ? `${doctor} in ${clinic.name} ordered it on the hospital system` : `A paper form and a sample arrived from ${clinic.name}`);
    return s.id as string;
  }
  /** Outside clinics can't order on the hospital system, so reception types their paper form in for them. */
  async enterForm(s: Row, by: string) {
    if (s.stage !== "form") throw new Problem(409, "This form is already in the system");
    await this.move(s, "received", { next_at: this.box.clock + this.between(2, 4) });
    await this.event(s.id, `${by} put the form into the hospital system as ${s.lab_no}`);
    await this.audit("Put a paper form into the system", s.lab_no, by);
  }

  /** The machine writes its result and the message to send in one transaction. Either both exist or neither does. */
  async finish(s: Row) {
    const t = TESTS[s.test]!, r = this.pick(t.results), controlId = `M${this.box.clock}-${s.lab_no.slice(5)}`;
    s.tested_at = this.box.clock;
    await this.move(s, "sending");
    await this.post(s, "lab", controlId, buildOru({ controlId, machine: t.machine.toUpperCase(), at: this.box.clock, labNo: s.lab_no, patient: s.patient, code: t.code, testName: t.name, loinc: t.loinc, result: r.text, flag: r.flag }));
    await this.event(s.id, `The ${midway(t.machine)} finished and queued its result`);
  }

  /** At-least-once sending. Nothing leaves the queue until the other side says it has it. */
  async sendWaiting() {
    const now = this.box.clock;
    const waiting = await this.q("select * from outbox where sandbox_id=$1 and status='waiting' and next_try <= $2 order by created_at, control_id", [this.box.id, now]);
    for (const m of waiting) {
      const up = m.hop === "lab" ? this.box.lab_link : this.box.clinic_link;
      const wait = Math.min(8, 2 ** m.attempts);
      const retry = (why: string) => this.q("update outbox set attempts=attempts+1, next_try=$2, last_error=$3 where id=$1", [m.id, now + wait, why]);
      if (!up) {
        await retry("No answer from the server");
        if (m.attempts === 0) await this.event(m.specimen_id, "The server didn't answer. The result is safe in the queue.", "bad");
        continue;
      }
      if (m.hop === "lab") await this.receive(m.payload); else await this.deliver(m);
      if (this.box.lose_replies && m.attempts < 4 && this.random() < 0.65) {
        await retry("Sent, but the reply got lost");
        await this.event(m.specimen_id, "Arrived, but the reply got lost, so it will be sent again", "warn");
        continue;
      }
      await this.q("update outbox set status='done', attempts=attempts+1, done_at=$2, last_error=null where id=$1", [m.id, now]);
    }
  }

  /** The receiving side. Seeing the same message twice changes nothing the second time. */
  async firstTime(controlId: string) {
    const [seen] = await this.q("insert into inbox (sandbox_id, control_id, received_at) values ($1,$2,$3) on conflict (sandbox_id, control_id) do update set repeats = inbox.repeats + 1 returning repeats", [this.box.id, controlId, this.box.clock]);
    return seen!.repeats === 0;
  }
  async receive(message: string) {
    let m;
    try { m = readOru(message); } catch (e) { if (e instanceof Hl7Error) return buildAck("UNKNOWN", "AE", this.box.clock, e.message); throw e; }
    const [s] = await this.q("select * from specimens where sandbox_id=$1 and lab_no=$2", [this.box.id, m.labNo]);
    if (!s) return buildAck(m.controlId, "AR", this.box.clock, "Unknown lab number");
    if (await this.firstTime(m.controlId)) {
      if (s.stage !== "sending" && s.stage !== "testing") return buildAck(m.controlId, "AR", this.box.clock, "This sample already has a result");
      Object.assign(s, { result: m.result, flag: m.flag, tested_at: s.tested_at ?? this.box.clock });
      await this.move(s, "checking", { next_at: s.hold ? null : this.box.clock + this.between(2, 5) });
      await this.event(s.id, "Reached the lab system");
    } else await this.event(s.id, "A repeat of the same message arrived and was ignored", "good");
    return buildAck(m.controlId, "AA", this.box.clock);
  }

  async release(s: Row, by: string) {
    if (s.stage !== "checking") throw new Problem(409, "Only a result being checked can be released");
    const clinic = CLINICS[s.clinic]!;
    s.via = clinic.inside ? "hospital" : "link";
    await this.event(s.id, `Checked and released by ${midway(by)}`);
    await this.audit("Released a result", s.lab_no, by);
    if (!clinic.inside) {
      await this.newLink(s);
      await this.arrived(s, `Secure link sent to ${clinic.name}`);
    } else {
      await this.move(s, "delivering");
      await this.post(s, "clinic", `D${this.box.clock}-${s.lab_no.slice(5)}`, JSON.stringify(diagnosticReport({ labNo: s.lab_no, patient: s.patient, test: TESTS[s.test]!, result: s.result, flag: s.flag, at: this.box.clock }), null, 2));
    }
  }
  async deliver(m: Row) {
    const s = await this.specimen(m.specimen_id);
    if (await this.firstTime(m.control_id)) await this.arrived(s, `In the hospital system for ${CLINICS[s.clinic]!.name} to read`);
    else await this.event(s.id, "A repeat delivery arrived and was ignored", "good");
  }
  async arrived(s: Row, text: string) {
    const now = this.box.clock, limit = readLimit(s.flag as Flag, s.urgent);
    // Some pretend doctors are quick, and some never look. Those are the ones the alerts exist for.
    const forgets = this.random() < (s.via === "link" ? 0.35 : 0.22) || s.hold;
    await this.move(s, "delivered", { next_at: forgets ? null : now + this.between(2, Math.max(4, Math.round(limit * 0.7))), due_at: now + limit });
    await this.event(s.id, text);
  }
  async markRead(s: Row, by: string) {
    if (s.stage !== "delivered") throw new Problem(409, "This result can't be marked as read yet");
    Object.assign(s, { read_at: this.box.clock, read_by: by });
    await this.move(s, "read", {}, `Read by ${midway(by)}`);
    await this.event(s.id, `Read by ${midway(by)}`, "good");
    await this.audit("Read a result", s.lab_no, by);
  }

  /** The point of it all: anything late gets a name against it, and a critical result keeps asking. */
  async watch() {
    const now = this.box.clock;
    const late = await this.q("select s.* from specimens s where s.sandbox_id=$1 and s.due_at < $2 and s.stage <> 'read' and not exists (select 1 from alerts a where a.specimen_id=s.id and a.closed_at is null)", [this.box.id, now]);
    for (const s of late) {
      const told = TELL[s.stage as Stage][0]!;
      await this.q("insert into alerts (id, sandbox_id, specimen_id, stage, told, opened_at, last_step) values ($1,$2,$3,$4,$5,$6,$6)", [uuid(), this.box.id, s.id, s.stage, told, now]);
      await this.event(s.id, `Late. Told: ${midway(told)}`, "bad");
    }
    const open = await this.q("select a.*, s.flag from alerts a join specimens s on s.id=a.specimen_id where a.sandbox_id=$1 and a.closed_at is null and a.last_step <= $2", [this.box.id, now - ESCALATE_EVERY]);
    for (const a of open) {
      const steps = TELL[a.stage as Stage], next = steps[a.level];
      if (!next || (a.stage === "delivered" && a.flag !== "critical")) continue;
      await this.q("update alerts set level=level+1, told=$2, last_step=$3 where id=$1", [a.id, next, now]);
      await this.event(a.specimen_id, `Still waiting. Now told: ${midway(next)}`, "bad");
    }
  }

  // ---- secure links

  /** The link is only the first half. The code is made later, when somebody holding the link asks for it. */
  async newLink(s: Row, emailed = false) {
    await this.q("update links set ended='Replaced by a newer link' where specimen_id=$1 and ended is null", [s.id]);
    const token = randomToken();
    const card = { labNo: s.lab_no, patient: s.patient, test: TESTS[s.test]!.name, result: s.result, flag: s.flag, clinic: CLINICS[s.clinic]!.name, doctor: s.doctor };
    await this.q("insert into links (id, sandbox_id, specimen_id, token_hash, sealed, created_at, emailed) values ($1,$2,$3,$4,$5,$6,$7)",
      [uuid(), this.box.id, s.id, await sha256(token), await seal(token, card), this.box.clock, emailed]);
    return { token, hours: LINK_HOURS };
  }
}

export type { Lab };

/** Runs work against one sandbox, holding its row lock, and saves the clock and the audit chain at the end. */
export async function inLab<T>(db: Db, id: string, actor: string, work: (lab: Lab) => Promise<T>): Promise<T> {
  return db.tx(async (q) => {
    const [box] = await q("select *, extract(epoch from (now() - last_tick))::float8 as idle from sandboxes where id = $1 for update", [id]);
    if (!box) throw new Problem(401, "This demo lab has been cleared. Please start again.");
    const lab = new Lab(q, box, actor), out = await work(lab);
    await q("update sandboxes set clock=$2, rng=$3, next_no=$4, next_arrival=$5, speed=$6, lab_link=$7, clinic_link=$8, lose_replies=$9, audit_seq=$10, audit_head=$11, last_tick=case when $12 then now() else last_tick end where id=$1",
      [id, box.clock, box.rng, box.next_no, box.next_arrival, box.speed, box.lab_link, box.clinic_link, box.lose_replies, box.audit_seq, box.audit_head, !!box.ticked]);
    return out;
  });
}

export async function createLab(db: Db, seed = crypto.getRandomValues(new Int32Array(1))[0]!, warmUp = 34) {
  const id = uuid();
  await db.query("insert into sandboxes (id, clock, rng, next_arrival) values ($1,$2,$3,$2)", [id, START, seed]);
  await inLab(db, id, "System", async (lab) => { await lab.audit("Opened the demo lab"); await run(lab, warmUp); });
  return id;
}

export async function run(lab: Lab, minutes: number) { for (let i = 0; i < minutes; i++) await lab.minute(); lab.box.ticked = true; }

/** One real second is one lab minute. The clock only moves while somebody is watching, and never jumps far. */
export async function catchUp(lab: Lab) {
  const minutes = Math.min(8, Math.floor(lab.box.idle * lab.box.speed));
  if (minutes > 0) await run(lab, minutes);
}

export async function setLink(lab: Lab, change: { lab_link?: boolean; clinic_link?: boolean; lose_replies?: boolean }) {
  const say = { lab_link: ["Cut the machine server", "Reconnected the machine server"], clinic_link: ["Cut the clinic network", "Reconnected the clinic network"], lose_replies: ["Stopped losing replies", "Started losing replies"] } as const;
  for (const k of ["lab_link", "clinic_link", "lose_replies"] as const) {
    const v = change[k];
    if (v === undefined || v === lab.box[k]) continue;
    lab.box[k] = v;
    await lab.audit(say[k][v ? 1 : 0]);
    await lab.event(null, say[k][v ? 1 : 0], k === "lose_replies" ? (v ? "warn" : "good") : v ? "good" : "bad");
    // No need to wait out the back-off once the server is known to be back.
    if (v && k !== "lose_replies") await lab.q("update outbox set next_try=$2 where sandbox_id=$1 and status='waiting' and hop=$3", [lab.box.id, lab.box.clock, k === "lab_link" ? "lab" : "clinic"]);
  }
}

const NO_LINK = "That link and code don't match, or the link has ended.";
/** Sends and checks codes through a phone service, by text or by call. Without one, the demo shows the code on screen. */
export type How = "text" | "call";
export interface Texts { phone: string; send(): Promise<How>; check(code: string): Promise<boolean>; ready?(): Promise<boolean> }
const BY_TEXT = "by text"; // stands in for the hash when the phone service holds the code

async function withLink<T>(db: Db, token: string, work: (lab: Lab, l: Row, s: Row) => Promise<T | string>) {
  const hash = await sha256(token), [found] = await db.query("select sandbox_id from links where token_hash=$1", [hash]);
  if (!found) throw new Problem(404, NO_LINK);
  const out = await inLab(db, found.sandbox_id, "Clinic, by secure link", async (lab) => {
    const [l] = await lab.q("select *, expires_at < now() as over, coalesce(code_until < now(), true) as stale from links where token_hash=$1", [hash]);
    if (!l || l.ended) return NO_LINK;
    if (l.over) return "This link has expired. Ask the lab for a new one.";
    return work(lab, l, await lab.specimen(l.specimen_id));
  });
  // Thrown out here, after the commit, so that a wrong code is really counted.
  if (typeof out === "string") throw new Problem(403, out);
  return out as T;
}

/** Second step: a fresh six-digit code, good for ten minutes, to the phone the lab has on file. */
export async function sendCode(db: Db, token: string, texts?: Texts) {
  const out = await withLink(db, token, async (lab, l, s) => {
    if (l.codes_sent >= MAX_CODES) return "That's too many codes for one link. Ask the lab for a new one.";
    const real = l.emailed && texts, code = randomCode();
    await lab.q("update links set code_hash=$2, code_until=now() + $3 * interval '1 minute', codes_sent=codes_sent+1 where id=$1", [l.id, real ? BY_TEXT : await sha256(`${token}:${code}`), CODE_MINUTES]);
    await lab.event(s.id, "The clinic opened the link and was sent a code");
    await lab.audit("Asked for a code", s.lab_no);
    return real ? { phone: texts.phone, code: null } : { phone: "the clinic's phone", code };
  });
  if (out.code !== null) return { ...out, how: "text" as How };
  try { return { ...out, how: await texts!.send() }; } catch (e) {
    // Nothing reached the phone, so it doesn't count against the link.
    await db.query("update links set codes_sent=greatest(codes_sent-1, 0), code_hash=null, code_until=null where token_hash=$1", [await sha256(token)]);
    throw e;
  }
}

/** Opening needs both halves: the link (sent by email) and the code (sent to the phone). Five wrong codes end the link. */
export async function openLink(db: Db, token: string, code: string, texts?: Texts) {
  const [held] = await db.query("select 1 as yes from links where token_hash=$1 and code_hash=$2 and ended is null and code_until > now()", [await sha256(token), BY_TEXT]);
  const proven = held && texts ? await texts.check(code) : false;
  return withLink(db, token, async (lab, l, s) => {
    if (l.code_hash && l.stale) return "That code has run out. Ask for a new one.";
    if (!l.code_hash || !(l.code_hash === BY_TEXT ? proven : same(l.code_hash, await sha256(`${token}:${code}`)))) {
      const locked = l.wrong_codes + 1 >= MAX_WRONG_CODES;
      await lab.q("update links set wrong_codes=wrong_codes+1, ended=$2 where id=$1", [l.id, locked ? "Too many wrong codes" : null]);
      await lab.audit(locked ? "Locked a link after too many wrong codes" : "Entered a wrong code", s.lab_no);
      if (locked) await lab.event(s.id, "The secure link was locked after too many wrong codes", "bad");
      return NO_LINK;
    }
    const card = await unseal(token, l.sealed);
    await lab.q("update links set opened_at=coalesce(opened_at, $2), code_hash=null where id=$1", [l.id, lab.box.clock]); // a code works once
    if (s.stage === "delivered") await lab.markRead(s, "Clinic, by secure link"); else await lab.audit("Opened a secure link again", s.lab_no);
    return card as Record<string, string>;
  });
}

export async function checkAudit(q: Query, sandbox: string) {
  const rows = await q("select * from audit where sandbox_id=$1 order by seq", [sandbox]);
  let head = "start";
  for (const [i, r] of rows.entries()) {
    const want = await sha256([head, r.seq, r.at, r.actor, r.action, r.lab_no].join("|"));
    if (r.seq !== i + 1 || r.hash !== want) return { ok: false, lines: rows.length, brokenAt: r.seq as number };
    head = r.hash;
  }
  const [box] = await q("select audit_seq, audit_head from sandboxes where id=$1", [sandbox]);
  const whole = box!.audit_seq === rows.length && box!.audit_head === head;
  return { ok: whole, lines: rows.length, brokenAt: whole ? null : rows.length };
}

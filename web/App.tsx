import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, prepare, span, time, DEMO, type Audit, type Board, type Detail, type Role, type Sample } from "./client.ts";
import { Plate, Track } from "./Track.tsx";

const OUTSIDE = ["form", "received", "testing", "sending", "checking", "delivered", "read"], INSIDE = ["ordered", "received", "testing", "sending", "checking", "delivered", "read"];
const nowAt = (s: Sample) => ({ form: "Paper form at reception", ordered: "Sample on its way to the lab", received: "The lab has the request and the sample", testing: "On a machine", sending: "In the queue to the server", checking: "Result being checked",
  delivering: "On its way to the hospital system", delivered: s.inside ? "In the hospital system, not read yet" : "Secure link sent, not opened yet", read: s.inside ? "Read by the doctor" : "Opened by the clinic" })[s.stage];
const name = (s: Sample) => (s.stage === "form" ? "New form" : s.labNo);
const OUT_CLINICS = [["ironbark", "Ironbark Rural Clinic"], ["banksia", "Banksia Street Clinic"], ["wattle", "Wattle Family Practice"]] as const;
const TESTS = [["UMCS", "Urine culture"], ["WSWB", "Wound swab culture"], ["BCUL", "Blood culture"], ["RPCR", "Respiratory virus PCR"]] as const;
type Panel = { kind: "sample"; id: string } | { kind: "audit" } | { kind: "form" } | { kind: "link"; token: string; clinic: string } | null;
const linkInUrl = () => (!DEMO && /^#open-[\w-]{20,}$/.test(location.hash) ? location.hash.slice(6) : "");

export function App() {
  const [ready, setReady] = useState<number | "yes" | Error>(0);
  const [board, setBoard] = useState<Board | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [tour, setTour] = useState<{ step: number; id: string } | null>(null);
  const [oops, setOops] = useState(""), [away, setAway] = useState(false);
  const busy = useRef(false), visitor = useRef(linkInUrl());

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try { setBoard(await api<Board>("/board")); setOops(""); }
    catch (e) { if ((e as any).status === 401) await api("/start", {}); else setOops((e as Error).message); }
    finally { busy.current = false; }
  }, []);
  const act = useCallback(async <T,>(path: string, body: unknown = {}) => {
    try { const out = await api<T>(path, body); await refresh(); return out; } catch (e) { setOops((e as Error).message); return null; }
  }, [refresh]);

  useEffect(() => { (async () => {
    try { await prepare(setReady); if (!visitor.current) { await api("/start", {}); await refresh(); } setReady("yes"); } catch (e) { setReady(e as Error); }
  })(); }, [refresh]);
  useEffect(() => {
    if (ready !== "yes" || visitor.current) return;
    let touched = Date.now();
    const touch = () => { touched = Date.now(); setAway(false); };
    const t = setInterval(() => { if (document.hidden) return; if (Date.now() - touched > 10 * 60_000) setAway(true); else refresh(); }, 1200);
    for (const e of ["pointerdown", "pointermove", "keydown", "scroll"]) addEventListener(e, touch, { passive: true });
    return () => { clearInterval(t); for (const e of ["pointerdown", "pointermove", "keydown", "scroll"]) removeEventListener(e, touch); };
  }, [ready, refresh]);

  if (visitor.current && ready === "yes") return <main className="solo"><OpenLink token={visitor.current} /></main>;
  if (ready instanceof Error) return <main className="solo"><h1>The demo didn’t open</h1><p>{ready.message}. Please reload the page.</p></main>;
  if (ready !== "yes" || !board) return <main className="solo"><h1>Opening your demo lab</h1><p>Starting a real database just for you.</p>{DEMO && <progress value={typeof ready === "number" ? ready : 1} aria-label="Loading" />}</main>;

  const role = async (r: string) => { const [kind, clinic] = r.split(":") as [Role, string?]; await act("/role", { role: kind, clinic }); setPanel(null); };
  const open = (id: string) => setPanel({ kind: "sample", id });
  const late = board.specimens.filter((s) => s.alert), stuck = board.counts.waitingLab;
  const showLink = async (id: string) => { const k = await act<{ token: string; clinic: string }>(`/specimens/${id}/link`); if (k) setPanel({ kind: "link", ...k }); };
  const follow = async () => {
    if (board.role !== "scientist") await role("scientist");
    await act("/connections", { lab: true, loseReplies: false }); await act("/speed", { speed: 1 });
    const made = await act<{ id: string }>("/forms", { test: "UMCS", clinic: "ironbark" });
    if (made) { setTour({ step: 0, id: made.id }); open(made.id); }
  };
  const guide = tour && <Tour tour={tour} setTour={setTour} board={board} act={act} setPanel={setPanel} showLink={showLink} />;
  return <>
    <header>
      <a className="logo" href="#top" onClick={(e) => e.preventDefault()}>LabRelay</a>
      <div className="clock"><b>{time(board.clock)}</b>
        <span className="speed" role="group" aria-label="Speed">{([[0, "Pause"], [1, "Play"], [3, "Fast"]] as const).map(([v, t]) => <button type="button" key={v} aria-pressed={board.speed === v} onClick={() => act("/speed", { speed: v })}>{t}</button>)}</span></div>
      <label className="who">You are <select value={board.role === "clinic" ? `clinic:${board.clinic?.id}` : board.role} onChange={(e) => role(e.target.value)}>
        <option value="scientist">the hospital lab</option><option value="it">Lab IT</option><option value="clinic:ward">a doctor on Ward 4</option><option value="clinic:ed">a doctor in Emergency</option></select></label>
      {board.role !== "clinic" && <button type="button" className="quiet" onClick={() => setPanel({ kind: "audit" })}>Audit log</button>}
    </header>
    {away && <p className="oops" role="status">Paused while you were away. Move or tap to carry on.</p>}
    {oops && <p className="oops" role="alert">{oops}</p>}
    {board.role === "clinic" ? <Inbox board={board} onOpen={open} /> : <main>
      <div className="stage" id="top">
        <div className="claim">
          <h1>Lab results for doctors outside the hospital</h1>
          <p>Outside clinics can’t open the hospital’s computer system, so their results get faxed or posted. LabRelay sends a secure link that only opens with a code from the doctor’s phone.</p>
          <div className="claim-act"><button type="button" className="main" onClick={follow}>Follow one sample</button>
            {board.role === "scientist" && <button type="button" className="ghost" onClick={() => setPanel({ kind: "form" })}>Send in a new form</button>}</div>
        </div>
        <Track board={board} onOpen={open} onFlip={() => act("/connections", { lab: !board.links.lab })} />
        <p className="status" role="status">{board.links.lab ? "The server is connected. Tap any form or plate to see its full story." : stuck ? `The server is down. ${stuck} finished ${stuck === 1 ? "result is" : "results are"} waiting in the queue, and will go through when it’s back.` : "The server is down. Finished results will wait in the queue."}</p>
      </div>
      <div className="below">
        <section aria-label="Needs attention"><h2>{late.length ? `${late.length} ${late.length === 1 ? "needs" : "need"} attention` : "Nothing is late"}</h2>
          {late.length ? <ul className="alerts">{late.sort((a, b) => (b.flag === "critical" ? 1 : 0) - (a.flag === "critical" ? 1 : 0) || a.alert!.since - b.alert!.since).slice(0, 8).map((s) => <li key={s.id}><button type="button" onClick={() => open(s.id)}><Plate s={s} /><span><b>{name(s)}, {s.test}</b>{s.flag === "critical" && <em>Critical</em>}<br />{nowAt(s)}. Late by {span(board.clock - s.due!)}.<br /><i>{s.alert!.told} was told{s.alert!.level > 1 ? `, step ${s.alert!.level}` : ""}</i></span></button></li>)}</ul>
            : <p className="soft">When a result sits too long at any step, it shows up here with the person who has been told.</p>}
          {late.length > 8 && <p className="soft">and {late.length - 8} more</p>}</section>
        <section aria-label="What just happened"><h2>What just happened</h2><ol className="feed short">{board.recent.map((e, i) => <li key={`${e.at}${e.labNo}${e.text}${i}`} className={e.tone}><time>{time(e.at)}</time><span>{e.labNo && <b>{e.labNo} </b>}{e.text}</span></li>)}</ol></section>
        <section className="all" aria-label="All results"><h2>All results</h2><Table rows={board.specimens} clock={board.clock} onOpen={open} hidden={board.role === "it"} /></section>
      </div>
      <footer><p>Everything here is made up: the people, the clinics, the hospital and the results. The clock runs fast, about one minute a second, and real cultures take a day or more. This is a demonstration and not for medical use.</p></footer>
    </main>}
    {panel && <Sheet onClose={() => setPanel(null)} label={{ sample: "Sample", audit: "Audit log", link: "Secure link", form: "New form" }[panel.kind]}>
      {panel.kind === "sample" && <SampleView key={panel.id} id={panel.id} board={board} act={act} oops={oops} showLink={showLink} touring={!!tour} />}
      {panel.kind === "audit" && <AuditView act={act} />}
      {panel.kind === "form" && <NewForm act={act} oops={oops} onMade={open} />}
      {panel.kind === "link" && <ClinicPhone key={panel.token} token={panel.token} clinic={panel.clinic} />}
      {guide}
    </Sheet>}
    {!panel && guide}
  </>;
}

function Table({ rows, clock, onOpen, hidden }: { rows: Sample[]; clock: number; onOpen: (id: string) => void; hidden: boolean }) {
  return <table><thead><tr><th>Sample</th><th>Test</th><th className="wide">From</th><th>Where it is</th></tr></thead><tbody>
    {rows.map((s) => <tr key={s.id}><td><button type="button" className="link" onClick={() => onOpen(s.id)}>{name(s)}</button><small>{hidden ? "Name hidden" : s.patient}</small></td>
      <td>{s.test}{!hidden && s.result && <small className={s.flag ?? ""}>{s.flag === "critical" ? "Critical. " : ""}{s.result}</small>}</td><td className="wide">{s.clinic}<small>{s.inside ? "Inside the hospital" : "Outside clinic"}</small></td>
      <td>{nowAt(s)}<small className={s.late ? "critical" : ""}>{s.late ? `Late by ${span(clock - s.due!)}` : s.stage === "read" ? `At ${time(s.readAt!)}` : `For ${span(clock - s.since)}`}</small></td></tr>)}
  </tbody></table>;
}

function Inbox({ board, onOpen }: { board: Board; onOpen: (id: string) => void }) {
  const unread = board.specimens.filter((s) => s.stage === "delivered"), read = board.specimens.filter((s) => s.stage === "read");
  const row = (s: Sample) => <li key={s.id}><button type="button" onClick={() => onOpen(s.id)}><Plate s={s} /><span><b>{s.patient}</b>{s.flag === "critical" && <em>Critical</em>}<br />{s.test}, {s.labNo}<br /><i>{s.stage === "read" ? `Read at ${time(s.readAt!)}` : `Waiting ${span(board.clock - s.since)}`}</i></span></button></li>;
  return <main className="inbox"><h1>{unread.length ? `${unread.length} new ${unread.length === 1 ? "result" : "results"}` : "You’re up to date"}</h1><p className="soft">{board.clinic?.name}, inside the hospital. You read results here, in the hospital system, and only for your own patients.</p>
    {unread.length > 0 && <ul className="alerts">{unread.map(row)}</ul>}{read.length > 0 && <><h2>Already read</h2><ul className="alerts">{read.map(row)}</ul></>}</main>;
}

function Sheet({ children, onClose, label }: { children: ReactNode; onClose: () => void; label: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return <dialog ref={ref} aria-label={label} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }}><div className="sheet"><button type="button" className="close" onClick={onClose}>Close</button>{children}</div></dialog>;
}

type Act = <T>(path: string, body?: unknown) => Promise<T | null>;
function SampleView({ id, board, act, oops, showLink, touring }: { id: string; board: Board; act: Act; oops: string; showLink: (id: string) => void; touring: boolean }) {
  const [d, setD] = useState<Detail | null>(null), [err, setErr] = useState(""), [msg, setMsg] = useState(0);
  const [mail, setMail] = useState(""), [mailed, setMailed] = useState(false);
  const live = board.specimens.find((s) => s.id === id), stamp = `${live?.stage}${live?.alert?.level ?? ""}`;
  useEffect(() => { let on = true; api<Detail>(`/specimens/${id}`).then((x) => on && setD(x), (e) => on && setErr(e.message)); return () => { on = false; }; }, [id, stamp]);
  if (err) return <p>{err}</p>;
  if (!d) return <p>Opening…</p>;
  const steps = d.inside ? INSIDE : OUTSIDE, at = steps.indexOf(d.stage === "delivering" ? "checking" : d.stage), m = d.messages[msg], lab = board.role === "scientist", linked = !d.inside && ["delivered", "read"].includes(d.stage);
  const doIt = async (path: string, body?: unknown) => { const ok = await act(`/specimens/${id}${path}`, body); if (ok) setD(await api<Detail>(`/specimens/${id}`)); return ok; };
  return <>
    <div className="top"><Plate s={d} big /><div><h2>{name(d)}</h2><p>{d.test}{d.patient && ` for ${d.patient}`}<br />{d.inside ? `Ordered by ${d.clinic}, inside the hospital` : `From ${d.clinic}, outside the hospital`}</p></div></div>
    {d.result && <p className={`result ${d.flag}`}><small>{d.flag === "critical" ? "Critical result" : d.flag === "abnormal" ? "Abnormal result" : "Normal result"}</small>{d.result}</p>}
    {board.role === "it" && <p className="soft">Lab IT can fix the connection without seeing the patient or the result.</p>}
    <ol className="steps" aria-label={nowAt(d)}>{steps.map((s, i) => <li key={s} className={i < at || d.stage === "read" ? "done" : i === at ? (d.late ? "here late" : "here") : ""} />)}</ol>
    <p className="where"><b>{nowAt(d)}</b>{d.alert && `. ${d.alert.told} was told.`}</p>
    {oops && <p className="verdict bad" role="alert">{oops}</p>}
    {!d.inside && d.patient && <div className="form-card"><h3>Pathology request form</h3><dl><dt>Clinic</dt><dd>{d.clinic}</dd><dt>Doctor</dt><dd>{d.doctor}</dd><dt>Patient</dt><dd>{d.patient}</dd><dt>Test</dt><dd>{d.test}</dd></dl>
      {d.stage === "form" ? <p>Came in on paper with the sample. The lab can’t see it until it’s typed in.</p> : <p className="stamp">In the hospital system as {d.labNo}</p>}</div>}
    {!touring && <div className="acts">
      {lab && d.stage === "form" && <button type="button" className="main" onClick={() => doIt("/enter")}>Put this form into the system</button>}
      {lab && d.stage === "checking" && <button type="button" className="main" onClick={() => doIt("/release")}>Release this result</button>}
      {lab && linked && <button type="button" className="main" onClick={() => showLink(id)}>See what the clinic gets</button>}
      {lab && d.stage === "delivered" && <button type="button" onClick={() => doIt("/phone")}>I phoned it through</button>}
      {board.role === "clinic" && d.stage === "delivered" && <button type="button" className="main" onClick={() => doIt("/read")}>I’ve read this</button>}
    </div>}
    {lab && linked && board.send.email && !touring && <form className="mail" onSubmit={async (e) => { e.preventDefault(); if (await doIt("/email", { email: mail })) setMailed(true); }}>
      <h3>Send it for real</h3>{mailed ? <p className="verdict good" role="status">Sent. Open the email on your phone. {board.send.text ? "You’ll get the code on your phone when you open it, by text or by a call." : "Text messages aren’t set up yet, so the code will show on the page."}</p>
        : <><label htmlFor="mail">Test email address</label><input id="mail" type="email" autoComplete="email" value={mail} onChange={(e) => setMail(e.target.value)} required /><button>Email the secure link</button></>}</form>}
    <h3>Its story so far</h3>
    <ol className="feed">{d.events.map((e, i) => <li key={i} className={e.tone}><time>{time(e.at)}</time><span>{e.text}</span></li>)}</ol>
    {d.links.length > 0 && <><h3>Secure links</h3><ul className="plain">{d.links.map((l, i) => <li key={i}>{l.emailed ? "Emailed" : "Sent"} {time(l.at)}. {l.opened !== null ? `Opened ${time(l.opened)}` : l.ended ?? "Not opened yet"}{l.wrongCodes > 0 && `. ${l.wrongCodes} wrong ${l.wrongCodes === 1 ? "code" : "codes"}`}</li>)}</ul></>}
    {m && <details><summary>The computer message behind it</summary>{d.messages.length > 1 && <div className="tabs" role="group" aria-label="Message">{d.messages.map((x, i) => <button type="button" key={x.controlId} aria-pressed={i === msg} onClick={() => setMsg(i)}>{x.hop === "lab" ? "Machine to lab (HL7)" : "To the hospital system (FHIR)"}</button>)}</div>}
      <p className="soft">{m.status === "done" ? "Confirmed" : "Waiting"} after {m.attempts} {m.attempts === 1 ? "try" : "tries"}{m.error && `. Last problem: ${m.error.toLowerCase()}`}.</p><pre tabIndex={0}>{m.payload.replaceAll("\r", "\n").trim()}</pre></details>}
  </>;
}

function NewForm({ act, oops, onMade }: { act: Act; oops: string; onMade: (id: string) => void }) {
  const [test, setTest] = useState("UMCS"), [clinic, setClinic] = useState("ironbark");
  return <form onSubmit={async (e) => { e.preventDefault(); const made = await act<{ id: string }>("/forms", { test, clinic }); if (made) onMade(made.id); }}>
    <h2>Send in a new form</h2><p>Play the outside clinic. Your paper form and sample will turn up at the hospital’s reception. The patient is made up for you.</p>
    <label htmlFor="nf-c">Clinic</label><select id="nf-c" value={clinic} onChange={(e) => setClinic(e.target.value)}>{OUT_CLINICS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
    <label htmlFor="nf-t">Test</label><select id="nf-t" value={test} onChange={(e) => setTest(e.target.value)}>{TESTS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
    <button className="main">Send it to the hospital</button>{oops && <p className="verdict bad" role="alert">{oops}</p>}</form>;
}

function AuditView({ act }: { act: Act }) {
  const [a, setA] = useState<Audit | null>(null);
  const load = useCallback(() => api<Audit>("/audit").then(setA), []);
  useEffect(() => { load(); }, [load]);
  if (!a) return <p>Opening…</p>;
  return <><h2>Audit log</h2><p>Every look and every change is written down. Each line is sealed together with the one before it, so nobody can quietly edit the past.</p>
    <p className={`verdict ${a.check.ok ? "good" : "bad"}`} role="status">{a.check.ok ? `Checked ${a.check.lines} lines. Nothing has been changed.` : `Line ${a.check.brokenAt} has been changed. Everything from there on can’t be trusted.`}</p>
    <div className="acts">{a.check.ok && <button type="button" onClick={async () => { await act("/audit/tamper"); load(); }}>Secretly change a line</button>}<button type="button" className="quiet" onClick={load}>Check again</button></div>
    <ol className="log">{a.lines.map((l) => <li key={l.seq} className={a.check.brokenAt === l.seq ? "bad" : ""}><b>{l.seq}</b><span>{l.action}{l.labNo && ` (${l.labNo})`}<small>{l.actor}, {time(l.at)}</small></span><code>{l.hash.slice(0, 10)}</code></li>)}</ol></>;
}

function ClinicPhone({ token, clinic }: { token: string; clinic: string }) {
  const [open, setOpen] = useState(false);
  if (open) return <OpenLink token={token} />;
  return <><h2>What the clinic gets</h2><p>This clinic can’t open the hospital system. In the past, this result would go by fax or post.</p>
    <div className="bubble"><small>Email to {clinic}</small>A lab result is ready for you. Open it within 24 hours.<button type="button" className="main" onClick={() => setOpen(true)}>Open the result</button></div>
    <p className="soft">The email never says who the patient is or what was found.</p></>;
}
/** Step one was having the link. Step two is a code sent to the clinic's phone. */
function OpenLink({ token }: { token: string }) {
  const [sent, setSent] = useState<{ phone: string; code: string | null; how: "text" | "call" } | null>(null), [code, setCode] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false), [card, setCard] = useState<Record<string, string> | null>(null);
  const go = async (work: () => Promise<void>) => { setBusy(true); setErr(""); try { await work(); } catch (x) { setErr((x as Error).message); } setBusy(false); };
  const ask = () => go(async () => { setSent(await api("/link/code", { token })); setCode(""); });
  if (card) return <><h2>{card.patient}</h2><p>{card.test}, {card.labNo}<br />For {card.doctor}, {card.clinic}</p><p className={`result ${card.flag}`}><small>{card.flag === "critical" ? "Critical result" : card.flag === "abnormal" ? "Abnormal result" : "Normal result"}</small>{card.result}</p><p className="verdict good" role="status">The lab can see that you’ve opened this.</p></>;
  const bad = err && <p className="verdict bad" role="alert">{err}</p>;
  if (!sent) return <><h2>Is it really you?</h2><p>To open this result, we’ll send a six-digit code to the phone number the lab has for your clinic, by text or by a phone call.</p><button type="button" className="main" disabled={busy} onClick={ask}>Send me a code</button>{bad}</>;
  return <form onSubmit={(e) => { e.preventDefault(); go(async () => setCard(await api("/link/open", { token, code }))); }}>
    <h2>Enter your code</h2>{sent.code ? <div className="bubble"><small>Text message to the clinic’s phone (shown here for the demo)</small>Your lab code is <b className="code">{sent.code.slice(0, 3)} {sent.code.slice(3)}</b>. It works for 10 minutes.</div> : sent.how === "call" ? <p>We’re calling {sent.phone} now. Pick up and listen for the code, then type it here. It works for 10 minutes.</p> : <p>We sent a text to {sent.phone}. The code works for 10 minutes.</p>}
    <label htmlFor="code">Six-digit code</label><input id="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} required />
    <div className="acts"><button className="main" disabled={busy}>Show the result</button><button type="button" className="quiet" disabled={busy} onClick={ask}>Send a new code</button></div>{bad}</form>;
}

type TourAt = { step: number; id: string };
function Tour({ tour, setTour, board, act, setPanel, showLink }: { tour: TourAt; setTour: (t: TourAt | null) => void; board: Board; act: Act; setPanel: (p: Panel) => void; showLink: (id: string) => Promise<void> }) {
  const s = board.specimens.find((x) => x.id === tour.id), past = (stage: string) => !!s && OUTSIDE.indexOf(s.stage) >= OUTSIDE.indexOf(stage);
  const steps: { text: string; next: string; ready?: boolean; wait?: string; go: () => unknown }[] = [
    { text: "A doctor at an outside clinic has sent a sample with a paper form. That clinic can’t use the hospital system, so reception types the form in.", next: "Put the form into the system", go: async () => { await act(`/specimens/${tour.id}/enter`); setPanel(null); await act("/speed", { speed: 3 }); document.querySelector(".lab")?.scrollIntoView({ block: "start", behavior: "smooth" }); } },
    { text: past("checking") ? "The machine has finished, and the result is back. A scientist checks it before it goes out." : "Now the lab has the request and the sample. They put it on the machine. Watch the plate with the white ring.", next: "Release the result", ready: past("checking"), wait: "Testing…", go: async () => { if (s?.stage === "checking") await act(`/specimens/${tour.id}/release`); await act("/speed", { speed: 1 }); await showLink(tour.id); } },
    { text: s?.stage === "read" ? "Done. The lab can see the clinic opened it, which a fax could never tell you." : "The clinic gets this in place of a fax. Open the result, then ask for the code.", next: s?.stage === "read" ? "What if the server goes down?" : "Skip ahead", go: async () => { setPanel(null); await act("/speed", { speed: 3 }); await act("/connections", { lab: false }); document.querySelector(innerWidth <= 1000 ? ".cable" : ".track")?.scrollIntoView({ block: "center", behavior: "smooth" }); } },
    { text: "The server is down. The machines keep working, and their results wait in the queue. If they wait too long, Lab IT gets an alert.", next: "Reconnect the server", go: () => act("/connections", { lab: true }) },
    { text: "The queue is sending itself. Every result that waited is on its way, and nobody had to type anything again.", next: "See who did what", go: async () => { await act("/speed", { speed: 1 }); setPanel({ kind: "audit" }); } },
    { text: "Everything is written down here. Press “Secretly change a line” and the log will catch you.", next: "Finish", go: () => setPanel(null) },
  ];
  const at = steps[tour.step]!;
  return <aside className="tour" role="status"><p>{at.text}</p><div><button type="button" className="main" disabled={at.ready === false} onClick={async () => { await at.go(); setTour(tour.step + 1 < steps.length ? { ...tour, step: tour.step + 1 } : null); }}>{at.ready === false ? at.wait : at.next}</button><button type="button" className="quiet" onClick={() => setTour(null)}>Leave the tour</button></div></aside>;
}

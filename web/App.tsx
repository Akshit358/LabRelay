import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, prepare, span, time, DEMO, type Audit, type Board, type Detail, type Role, type Sample } from "./client.ts";
import { Plate, Track } from "./Track.tsx";

const STEPS = ["received", "testing", "sending", "checking", "delivering", "delivered", "read"];
const NOW_AT: Record<string, string> = { received: "At reception", testing: "On a machine", sending: "In the queue to the lab system", checking: "Being checked", delivering: "In the queue to the doctor", delivered: "Delivered, not read yet", read: "Read" };
const CLINICS = [["banksia", "Banksia Street Clinic"], ["wattle", "Wattle Family Practice"], ["ironbark", "Ironbark Rural Clinic"], ["ward", "Ward 4, Example Hospital"]] as const;
type Panel = { kind: "sample"; id: string } | { kind: "audit" } | { kind: "clinic"; token: string; code: string; sent: boolean } | null;
const linkInUrl = () => (!DEMO && /^#open-[\w-]{20,}$/.test(location.hash) ? location.hash.slice(6) : "");

export function App() {
  const [ready, setReady] = useState<number | "yes" | Error>(0);
  const [board, setBoard] = useState<Board | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [tour, setTour] = useState<number | null>(null);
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
  const c = board.counts, late = board.specimens.filter((s) => s.alert), safe = c.received + Math.max(0, c.made - c.received - c.lost);
  return <>
    <header>
      <a className="logo" href="#top" onClick={(e) => e.preventDefault()}>LabRelay</a>
      <div className="clock"><b>{time(board.clock)}</b>
        <span className="speed" role="group" aria-label="Speed">{([[0, "Pause"], [1, "Play"], [3, "Fast"]] as const).map(([v, t]) => <button type="button" key={v} aria-pressed={board.speed === v} onClick={() => act("/speed", { speed: v })}>{t}</button>)}</span></div>
      <label className="who">You are <select value={board.role === "clinic" ? `clinic:${CLINICS.find(([, n]) => n === board.clinic?.name)?.[0]}` : board.role} onChange={(e) => role(e.target.value)}>
        <option value="scientist">a lab scientist</option><option value="it">Lab IT</option>{CLINICS.map(([id, n]) => <option key={id} value={`clinic:${id}`}>a doctor at {n}</option>)}</select></label>
      {board.role !== "clinic" && <button type="button" className="quiet" onClick={() => setPanel({ kind: "audit" })}>Audit log</button>}
    </header>
    {away && <p className="oops" role="status">Paused while you were away. Move or tap to carry on.</p>}
    {oops && <p className="oops" role="alert">{oops}</p>}
    {board.role === "clinic" ? <Inbox board={board} onOpen={open} /> : <main>
      <div className="stage" id="top">
        <div className="claim">
          <h1>{c.made} results made. {c.lost === 0 ? `All ${safe} safe.` : `${c.lost} lost.`}</h1>
          <p>{!board.links.lab ? `The server is down. ${c.waitingLab} ${c.waitingLab === 1 ? "result is" : "results are"} waiting safely in the queue.` : !board.links.clinic ? `The clinic network is down. ${c.waitingClinic} waiting to go out.` : c.repeats ? `${c.repeats} repeat ${c.repeats === 1 ? "message" : "messages"} arrived and were ignored.` : "Every plate is one test result on its way to a doctor. Cut the server and see what happens."}</p>
          <div className="claim-act"><button type="button" className="main" onClick={() => setTour(0)}>Show me how it works</button>
            <label className="check"><input type="checkbox" checked={board.links.loseReplies} onChange={(e) => act("/connections", { loseReplies: e.target.checked })} /> Lose some replies</label></div>
        </div>
        <Track board={board} onOpen={open} onFlip={(w) => act("/connections", { [w]: !board.links[w] })} />
      </div>
      <div className="below">
        <section aria-label="Needs attention"><h2>{late.length ? `${late.length} ${late.length === 1 ? "needs" : "need"} attention` : "Nothing is late"}</h2>
          {late.length ? <ul className="alerts">{late.sort((a, b) => (b.flag === "critical" ? 1 : 0) - (a.flag === "critical" ? 1 : 0) || a.alert!.since - b.alert!.since).slice(0, 8).map((s) => <li key={s.id}><button type="button" onClick={() => open(s.id)}><Plate s={s} /><span><b>{s.labNo}, {s.test}</b>{s.flag === "critical" && <em>Critical</em>}<br />{NOW_AT[s.stage]}. Late by {span(board.clock - s.due!)}.<br /><i>{s.alert!.told} was told{s.alert!.level > 1 ? `, step ${s.alert!.level}` : ""}</i></span></button></li>)}</ul>
            : <p className="soft">When a result sits too long at any step, it shows up here with the person who has been told.</p>}
          {late.length > 8 && <p className="soft">and {late.length - 8} more</p>}</section>
        <section aria-label="What just happened"><h2>What just happened</h2><ol className="feed">{board.recent.map((e, i) => <li key={`${e.at}${e.labNo}${e.text}${i}`} className={e.tone}><time>{time(e.at)}</time><span>{e.labNo && <b>{e.labNo} </b>}{e.text}</span></li>)}</ol></section>
        <section className="all" aria-label="All results"><h2>All results</h2><Table rows={board.specimens} clock={board.clock} onOpen={open} hidden={board.role === "it"} /></section>
      </div>
      <footer><p>Everything here is made up: the people, the clinics and the results. The clock runs fast, about one minute a second, and real cultures take a day or more. This is a demonstration and not for medical use.</p></footer>
    </main>}
    {panel && <Sheet onClose={() => setPanel(null)} label={{ sample: "Sample", audit: "Audit log", clinic: "Secure link" }[panel.kind]}>
      {panel.kind === "sample" && <SampleView id={panel.id} board={board} act={act} onLink={(k) => setPanel({ kind: "clinic", ...k, sent: true })} />}
      {panel.kind === "audit" && <AuditView act={act} />}
      {panel.kind === "clinic" && <ClinicPhone token={panel.token} code={panel.code} />}
      {tour !== null && <Tour step={tour} setStep={setTour} board={board} act={act} setPanel={setPanel} role={role} />}
    </Sheet>}
    {tour !== null && !panel && <Tour step={tour} setStep={setTour} board={board} act={act} setPanel={setPanel} role={role} />}
  </>;
}

function Table({ rows, clock, onOpen, hidden }: { rows: Sample[]; clock: number; onOpen: (id: string) => void; hidden: boolean }) {
  return <table><thead><tr><th>Sample</th><th>Test</th><th className="wide">Going to</th><th>Where it is</th></tr></thead><tbody>
    {rows.map((s) => <tr key={s.id}><td><button type="button" className="link" onClick={() => onOpen(s.id)}>{s.labNo}</button><small>{hidden ? "Name hidden" : s.patient}</small></td>
      <td>{s.test}{!hidden && s.result && <small className={s.flag ?? ""}>{s.flag === "critical" ? "Critical. " : ""}{s.result}</small>}</td><td className="wide">{s.clinic}</td>
      <td>{NOW_AT[s.stage]}<small className={s.late ? "critical" : ""}>{s.late ? `Late by ${span(clock - s.due!)}` : s.stage === "read" ? `At ${time(s.readAt!)}` : `For ${span(clock - s.since)}`}</small></td></tr>)}
  </tbody></table>;
}

function Inbox({ board, onOpen }: { board: Board; onOpen: (id: string) => void }) {
  const unread = board.specimens.filter((s) => s.stage === "delivered"), read = board.specimens.filter((s) => s.stage === "read");
  const row = (s: Sample) => <li key={s.id}><button type="button" onClick={() => onOpen(s.id)}><Plate s={s} /><span><b>{s.patient}</b>{s.flag === "critical" && <em>Critical</em>}<br />{s.test}, {s.labNo}<br /><i>{s.stage === "read" ? `Read at ${time(s.readAt!)}` : `Waiting ${span(board.clock - s.since)}`}</i></span></button></li>;
  return <main className="inbox"><h1>{unread.length ? `${unread.length} new ${unread.length === 1 ? "result" : "results"}` : "You’re up to date"}</h1><p className="soft">{board.clinic?.name}. You only see results for your own patients.</p>
    {unread.length > 0 && <ul className="alerts">{unread.map(row)}</ul>}{read.length > 0 && <><h2>Already read</h2><ul className="alerts">{read.map(row)}</ul></>}</main>;
}

function Sheet({ children, onClose, label }: { children: ReactNode; onClose: () => void; label: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return <dialog ref={ref} aria-label={label} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }}><div className="sheet"><button type="button" className="close" onClick={onClose}>Close</button>{children}</div></dialog>;
}

type Act = <T>(path: string, body?: unknown) => Promise<T | null>;
function SampleView({ id, board, act, onLink }: { id: string; board: Board; act: Act; onLink: (k: { token: string; code: string }) => void }) {
  const [d, setD] = useState<Detail | null>(null), [err, setErr] = useState(""), [msg, setMsg] = useState(0);
  const live = board.specimens.find((s) => s.id === id), stamp = `${live?.stage}${live?.alert?.level ?? ""}`;
  useEffect(() => { let on = true; api<Detail>(`/specimens/${id}`).then((x) => on && setD(x), (e) => on && setErr(e.message)); return () => { on = false; }; }, [id, stamp]);
  if (err) return <p>{err}</p>;
  if (!d) return <p>Opening…</p>;
  const at = STEPS.indexOf(d.stage), m = d.messages[msg];
  const doIt = async (path: string) => { if (await act(`/specimens/${id}${path}`)) setD(await api<Detail>(`/specimens/${id}`)); };
  return <>
    <div className="top"><Plate s={d} big /><div><h2>{d.labNo}</h2><p>{d.test}{d.patient && ` for ${d.patient}`}<br />Going to {d.clinic}</p></div></div>
    {d.result && <p className={`result ${d.flag}`}><small>{d.flag === "critical" ? "Critical result" : d.flag === "abnormal" ? "Abnormal result" : "Normal result"}</small>{d.result}</p>}
    {board.role === "it" && <p className="soft">Lab IT can fix the connection without seeing the patient or the result.</p>}
    <ol className="steps" aria-label={NOW_AT[d.stage]}>{STEPS.map((s, i) => <li key={s} className={i < at || d.stage === "read" ? "done" : i === at ? (d.late ? "here late" : "here") : ""} title={NOW_AT[s]} />)}</ol>
    <p className="where"><b>{NOW_AT[d.stage]}</b>{d.alert && `. ${d.alert.told} was told.`}</p>
    <div className="acts">
      {board.role === "scientist" && d.stage === "checking" && <button type="button" className="main" onClick={() => doIt("/release")}>Release this result</button>}
      {board.role === "scientist" && d.stage === "delivered" && <button type="button" className={d.via === "link" ? "" : "main"} onClick={() => doIt("/phone")}>I phoned it through</button>}
      {board.role === "scientist" && d.via === "link" && ["delivered", "read"].includes(d.stage) && <button type="button" className="main" onClick={async () => { const k = await act<{ token: string; code: string }>(`/specimens/${id}/link`); if (k) onLink(k); }}>Send a new secure link</button>}
      {board.role === "clinic" && d.stage === "delivered" && <button type="button" className="main" onClick={() => doIt("/read")}>I’ve read this</button>}
    </div>
    <h3>Its journey</h3>
    <ol className="feed">{d.events.map((e, i) => <li key={i} className={e.tone}><time>{time(e.at)}</time><span>{e.text}</span></li>)}</ol>
    {d.links.length > 0 && <><h3>Secure links</h3><ul className="plain">{d.links.map((l, i) => <li key={i}>Sent {time(l.at)}. {l.ended ?? (l.opened !== null ? `Opened ${time(l.opened)}` : `Not opened. Ends ${time(l.expires)}`)}{l.wrongCodes > 0 && `. ${l.wrongCodes} wrong ${l.wrongCodes === 1 ? "code" : "codes"}`}</li>)}</ul></>}
    {m && <><h3>The message itself</h3>{d.messages.length > 1 && <div className="tabs" role="group" aria-label="Message">{d.messages.map((x, i) => <button type="button" key={x.controlId} aria-pressed={i === msg} onClick={() => setMsg(i)}>{x.hop === "lab" ? "Machine to lab (HL7)" : "Lab to doctor (FHIR)"}</button>)}</div>}
      <p className="soft">{m.status === "done" ? "Confirmed" : "Waiting"} after {m.attempts} {m.attempts === 1 ? "try" : "tries"}{m.error && `. Last problem: ${m.error.toLowerCase()}`}. Message ID {m.controlId}.</p><pre tabIndex={0}>{m.payload.replaceAll("\r", "\n").trim()}</pre></>}
  </>;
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

function ClinicPhone({ token, code }: { token: string; code: string }) {
  const [open, setOpen] = useState(false);
  if (open) return <OpenLink token={token} hint={code} />;
  return <><h2>What the clinic gets</h2><p>Two messages, sent two different ways. One is no use without the other.</p>
    <div className="bubble"><small>Email to Ironbark Rural Clinic</small>A lab result is ready for you. Open it within 24 hours. Your code will come by text.<button type="button" className="main" onClick={() => setOpen(true)}>Open the result</button>{!DEMO && <small className="url">{`${location.origin}/#open-${token}`}</small>}</div>
    <div className="bubble"><small>Text message to the clinic’s phone</small>Your lab code is <b className="code">{code.slice(0, 3)} {code.slice(3)}</b></div></>;
}
function OpenLink({ token, hint }: { token: string; hint?: string }) {
  const [code, setCode] = useState(""), [err, setErr] = useState(""), [card, setCard] = useState<Record<string, string> | null>(null);
  if (card) return <><h2>{card.patient}</h2><p>{card.test}, {card.labNo}<br />For {card.clinic}</p><p className={`result ${card.flag}`}><small>{card.flag === "critical" ? "Critical result" : card.flag === "abnormal" ? "Abnormal result" : "Normal result"}</small>{card.result}</p><p className="verdict good" role="status">The lab has been told you’ve read this.</p></>;
  return <form onSubmit={async (e) => { e.preventDefault(); try { setCard(await api("/link/open", { token, code })); } catch (x) { setErr((x as Error).message); } }}>
    <h2>Enter your code</h2><p>We sent it to your clinic’s phone.{hint && <> In this demo it’s <b className="code">{hint.slice(0, 3)} {hint.slice(3)}</b>. Try a wrong one first.</>}</p>
    <label htmlFor="code">Six-digit code</label><input id="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} required />
    <button className="main">Show the result</button>{err && <p className="verdict bad" role="alert">{err}</p>}</form>;
}

function Tour({ step, setStep, board, act, setPanel, role }: { step: number; setStep: (n: number | null) => void; board: Board; act: Act; setPanel: (p: Panel) => void; role: (r: string) => Promise<void> }) {
  const steps: { text: string; next: string; go: () => unknown }[] = [
    { text: "Each plate is a test result. It goes from reception, through a machine, to the lab system, and out to a doctor. Now let’s break something.", next: "Cut the server", go: async () => { await act("/speed", { speed: 3 }); await act("/connections", { lab: false }); if (innerWidth <= 900) document.querySelector(".cable")?.scrollIntoView({ block: "start", behavior: "smooth" }); } },
    { text: "The server is down. Machines keep finishing tests, and their results wait in the queue. After a few minutes, Lab IT is told.", next: "Reconnect, but lose some replies", go: () => act("/connections", { lab: true, loseReplies: true }) },
    { text: "The queue empties by itself. Some replies went missing, so those messages were sent twice. The lab system spotted the repeats and ignored them. Look at the count: nothing lost.", next: "See the clinic link", go: async () => {
      scrollTo({ top: 0 }); await act("/connections", { loseReplies: false }); await act("/speed", { speed: 1 });
      const s = board.specimens.find((x) => x.via === "link" && x.stage === "delivered") ?? board.specimens.find((x) => x.via === "link" && x.stage === "read");
      const k = s && (await act<{ token: string; code: string }>(`/specimens/${s.id}/link`)); setPanel(k ? { kind: "clinic", ...k, sent: true } : null); } },
    { text: "A clinic that isn’t connected gets a secure link in place of a fax, and the lab sees when it’s opened.", next: "Try to cheat the audit log", go: () => setPanel({ kind: "audit" }) },
    { text: "Every action is recorded. Press “Secretly change a line” and the log will catch you. That’s the tour. Switch “You are” at the top to see how little Lab IT gets to see.", next: "Finish", go: () => { setPanel(null); } },
  ];
  const s = steps[step]!;
  const box = <aside className="tour" role="status"><p>{s.text}</p><div><button type="button" className="main" onClick={async () => { if (step === 0 && board.role !== "scientist") await role("scientist"); await s.go(); setStep(step + 1 < steps.length ? step + 1 : null); }}>{s.next}</button><button type="button" className="quiet" onClick={() => setStep(null)}>Leave the tour</button></div></aside>;
  return box;
}

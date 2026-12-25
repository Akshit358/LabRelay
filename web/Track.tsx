import { useLayoutEffect, useRef } from "react";
import type { Board, Sample } from "./client.ts";

type Stage = Sample["stage"];
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

/** A paper form until reception has typed it in, a culture plate after that. */
export function Plate({ s, onOpen, big }: { s: Sample; onOpen?: (id: string) => void; big?: boolean }) {
  const paper = s.stage === "form";
  const say = paper ? `Paper form from ${s.clinic}, ${s.test}${s.late ? ", late" : ""}` : `${s.labNo}, ${s.test}${s.late ? ", late" : ""}${s.flag === "critical" ? ", critical" : ""}`;
  const dish = paper
    ? <svg viewBox="0 0 40 40" className={`dish ${s.plate}`} aria-hidden="true"><path className="sheet-paper" d="M9 3h16l7 7v27H9z" /><path className="sheet-line" d="M14 14h12M14 20h13M14 26h8" /><circle cx="27" cy="30" r="4.5" className="agar" /></svg>
    : <svg viewBox="0 0 40 40" className={`dish ${s.plate}`} aria-hidden="true"><circle cx="20" cy="20" r="18.5" className="rim" /><circle cx="20" cy="20" r="14.5" className="agar" />
      {s.flag && s.flag !== "normal" && <g className="colonies"><circle cx="15" cy="16" r="2.4" /><circle cx="24" cy="14" r="1.7" /><circle cx="26" cy="23" r="2.6" /><circle cx="17" cy="26" r="1.9" /></g>}</svg>;
  if (!onOpen) return <span className={big ? "plate big" : "plate"}>{dish}</span>;
  return <button type="button" className={`plate${s.late ? " late" : ""}${s.held && s.stage !== "read" ? " mine" : ""}`} data-plate={s.id} onClick={() => onOpen(s.id)} aria-label={say} title={say}>{dish}<span>{paper ? "Form" : s.labNo.slice(5)}</span></button>;
}

/** Plates glide from where they were to where they are now, whatever the layout. */
function useGlide(dep: unknown) {
  const box = useRef<HTMLDivElement>(null), was = useRef(new Map<string, DOMRect>());
  useLayoutEffect(() => {
    const now = new Map<string, DOMRect>();
    for (const el of box.current!.querySelectorAll<HTMLElement>("[data-plate]")) {
      const id = el.dataset.plate!, r = el.getBoundingClientRect(), old = was.current.get(id);
      const at = new DOMRect(r.left, r.top + scrollY, r.width, r.height);
      now.set(id, at);
      if (reduced.matches) continue;
      if (!old) { if (was.current.size) el.animate([{ opacity: 0, transform: "scale(.4)" }, { opacity: 1, transform: "none" }], { duration: 350, easing: "ease-out" }); }
      else if (Math.hypot(old.x - at.x, old.y - at.y) > 3) el.animate([{ transform: `translate(${old.x - at.x}px, ${old.y - at.y}px)` }, { transform: "none" }], { duration: 650, easing: "cubic-bezier(.3,.7,.2,1)" });
    }
    was.current = now;
  }, [dep]);
  return box;
}

export function Track({ board, onOpen, onFlip }: { board: Board; onOpen: (id: string) => void; onFlip: () => void }) {
  const box = useGlide(board), up = board.links.lab;
  const zone = (name: string, empty: string, stages: Stage[], inside?: boolean, max = 9) => {
    const here = board.specimens.filter((s) => stages.includes(s.stage) && (inside === undefined || s.inside === inside)).sort((a, b) => a.since - b.since || a.labNo.localeCompare(b.labNo));
    const shown = here.length > max ? [...here.filter((s) => s.held || s.late), ...here.filter((s) => !s.held && !s.late)].slice(0, max) : here;
    return <section className="zone" aria-label={`${name}: ${here.length}`}><h4>{name}<b>{here.length}</b></h4>
      <div className="plates">{shown.map((s) => <Plate key={s.id} s={s} onOpen={onOpen} />)}{here.length > max && <span className="more">+{here.length - max} more</span>}{!here.length && <p>{empty}</p>}</div></section>;
  };
  return <div className="track" ref={box}>
    <div className="side in">
      <div className="lane out-lane"><h3>Outside clinics</h3><p>They can’t use the hospital system, so they send a paper form with the sample.</p>{zone("Reception types the form in", "No forms waiting", ["form"], false)}</div>
      <div className="lane"><h3>Hospital doctors</h3><p>They order on the hospital system. No form needed.</p>{zone("Sample on its way to the lab", "Nothing on its way", ["ordered"], true)}</div>
    </div>
    <div className="lab"><h3>The lab</h3><div className="bench">
      {zone("Has the request and sample", "Nothing waiting", ["received"])}
      {zone("On a machine", "Machines are free", ["testing"])}
      {zone("Queue to the server", "Queue is empty", ["sending"], undefined, 12)}
      <div className={up ? "cable" : "cable cut"}>
        <svg viewBox="0 0 60 24" aria-hidden="true">{up ? <path d="M0 12H60" /> : <><path d="M0 12H17l6-6M60 12H43l-6 6" /><path className="spark" d="M27 4l3 6M33 20l-3-6" /></>}</svg>
        <button type="button" onClick={onFlip} aria-pressed={!up}>{up ? "Cut the server" : "Reconnect the server"}</button>
      </div>
      {zone("Result being checked", "Nothing to check", ["checking"])}
    </div></div>
    <div className="side">
      <div className="lane out-lane"><h3>Back to the outside clinic</h3><p>A secure link, in place of a fax. It opens with a code sent to their phone.</p>{zone("Link sent, not opened yet", "All opened", ["delivered"], false)}</div>
      <div className="lane"><h3>Back to the hospital doctor</h3><p>The result shows up in the hospital system.</p>{zone("Not read yet", "All read", ["delivering", "delivered"], true)}</div>
    </div>
  </div>;
}

import { useLayoutEffect, useRef } from "react";
import type { Board, Sample } from "./client.ts";

const ZONES: { stages: Sample["stage"][]; name: string; empty: string }[] = [
  { stages: ["received"], name: "Reception", empty: "Nothing waiting" },
  { stages: ["testing"], name: "On a machine", empty: "Machines are free" },
  { stages: ["sending"], name: "Queue to the lab system", empty: "Queue is empty" },
  { stages: ["checking"], name: "Being checked", empty: "Nothing to check" },
  { stages: ["delivering"], name: "Queue to the doctor", empty: "Queue is empty" },
  { stages: ["delivered"], name: "Delivered, not read yet", empty: "All read" },
];
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

export function Plate({ s, onOpen, big }: { s: Sample; onOpen?: (id: string) => void; big?: boolean }) {
  const say = `${s.labNo}, ${s.test}${s.late ? ", late" : ""}${s.flag === "critical" ? ", critical" : ""}`;
  const dish = <svg viewBox="0 0 40 40" className={`dish ${s.plate}`} aria-hidden="true"><circle cx="20" cy="20" r="18.5" className="rim" /><circle cx="20" cy="20" r="14.5" className="agar" />
    {s.flag && s.flag !== "normal" && <g className="colonies"><circle cx="15" cy="16" r="2.4" /><circle cx="24" cy="14" r="1.7" /><circle cx="26" cy="23" r="2.6" /><circle cx="17" cy="26" r="1.9" /></g>}</svg>;
  if (!onOpen) return <span className={big ? "plate big" : "plate"}>{dish}</span>;
  return <button type="button" className={`plate${s.late ? " late" : ""}`} data-plate={s.id} onClick={() => onOpen(s.id)} aria-label={say} title={say}>{dish}<span>{s.labNo.slice(5)}</span></button>;
}

/** Plates glide from where they were to where they are now, whatever the layout. */
function useGlide(dep: unknown) {
  const box = useRef<HTMLDivElement>(null), was = useRef(new Map<string, DOMRect>());
  useLayoutEffect(() => {
    const now = new Map<string, DOMRect>();
    for (const el of box.current!.querySelectorAll<HTMLElement>("[data-plate]")) {
      const id = el.dataset.plate!, r = el.getBoundingClientRect(), old = was.current.get(id);
      const y = r.top + scrollY, at = new DOMRect(r.left, y, r.width, r.height);
      now.set(id, at);
      if (reduced.matches) continue;
      if (!old) { if (was.current.size) el.animate([{ opacity: 0, transform: "scale(.4)" }, { opacity: 1, transform: "none" }], { duration: 350, easing: "ease-out" }); }
      else if (Math.hypot(old.x - at.x, old.y - at.y) > 3) el.animate([{ transform: `translate(${old.x - at.x}px, ${old.y - at.y}px)` }, { transform: "none" }], { duration: 650, easing: "cubic-bezier(.3,.7,.2,1)" });
    }
    was.current = now;
  }, [dep]);
  return box;
}

function Cable({ up, name, onFlip }: { up: boolean; name: string; onFlip: () => void }) {
  return <div className={up ? "cable" : "cable cut"}>
    <svg viewBox="0 0 60 24" aria-hidden="true">{up ? <path d="M0 12H60" /> : <><path d="M0 12H17l6-6M60 12H43l-6 6" /><path className="spark" d="M27 4l3 6M33 20l-3-6" /></>}</svg>
    <button type="button" onClick={onFlip} aria-pressed={!up}>{up ? `Cut the ${name}` : `Reconnect the ${name}`}</button>
  </div>;
}

export function Track({ board, onOpen, onFlip }: { board: Board; onOpen: (id: string) => void; onFlip: (which: "lab" | "clinic") => void }) {
  const box = useGlide(board);
  const zone = (z: (typeof ZONES)[number]) => {
    const inside = board.specimens.filter((s) => z.stages.includes(s.stage)).sort((a, b) => a.since - b.since || a.labNo.localeCompare(b.labNo));
    const max = 14, shown = inside.length > max ? [...inside.filter((s) => s.late), ...inside.filter((s) => !s.late)].slice(0, max) : inside;
    return <section key={z.name} className="zone" aria-label={`${z.name}: ${inside.length}`}><h3>{z.name}<b>{inside.length}</b></h3>
      <div className="plates">{shown.map((s) => <Plate key={s.id} s={s} onOpen={onOpen} />)}{inside.length > max && <span className="more">+{inside.length - max} more</span>}{!inside.length && <p>{z.empty}</p>}</div></section>;
  };
  return <div className="track" ref={box}>
    {ZONES.slice(0, 3).map(zone)}
    <Cable up={board.links.lab} name="server" onFlip={() => onFlip("lab")} />
    {ZONES.slice(3, 5).map(zone)}
    <Cable up={board.links.clinic} name="clinic network" onFlip={() => onFlip("clinic")} />
    {ZONES.slice(5).map(zone)}
  </div>;
}

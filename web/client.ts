declare const __DEMO__: boolean;
export const DEMO = __DEMO__;

export type Role = "scientist" | "it" | "clinic";
export interface Sample {
  id: string; labNo: string; test: string; plate: string; machine: string; clinic: string; inside: boolean; urgent: boolean; held: boolean;
  stage: "form" | "ordered" | "received" | "testing" | "sending" | "checking" | "delivering" | "delivered" | "read"; since: number; due: number | null; late: boolean; loggedAt: number; readAt: number | null; readBy: string | null;
  alert: { told: string; level: number; since: number } | null; patient?: string; doctor?: string; result?: string | null; flag?: "normal" | "abnormal" | "critical" | null;
}
export interface Board {
  clock: number; speed: number; role: Role; clinic: { id: string; name: string } | null;
  links: { lab: boolean; clinic: boolean; loseReplies: boolean };
  counts: { made: number; received: number; waitingLab: number; waitingClinic: number; repeats: number; read: number; lost: number };
  send: { email: boolean; text: boolean };
  specimens: Sample[]; recent: { at: number; text: string; tone: Tone; labNo: string | null }[];
}
export type Tone = "info" | "good" | "warn" | "bad";
export interface Detail extends Sample {
  events: { at: number; text: string; tone: Tone }[];
  messages: { hop: "lab" | "clinic"; controlId: string; status: string; attempts: number; error: string | null; at: number; doneAt: number | null; payload: string }[];
  links: { at: number; emailed: boolean; opened: number | null; wrongCodes: number; ended: string | null }[];
}
export interface Audit { lines: { seq: number; at: number; actor: string; action: string; labNo: string; hash: string }[]; check: { ok: boolean; lines: number; brokenAt: number | null } }

type Send = (path: string, init: RequestInit) => Promise<Response> | Response;
let send: Send = (path, init) => fetch(path, init);
/** The private demo runs this same API inside the page, on Postgres compiled to WebAssembly. */
export async function prepare(progress: (share: number) => void) {
  if (DEMO) send = (await import("./inpage.ts").then((m) => m.start(progress)));
}

let token = "";
export async function api<T>(path: string, body?: unknown): Promise<T> {
  const r = await send(`/api${path}`, { method: body === undefined ? "GET" : "POST", headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json().catch(() => ({ error: "The server didn't answer" }));
  if (!r.ok) throw Object.assign(new Error(data.error ?? "Something went wrong"), { status: r.status });
  if (data.token && !path.endsWith("/link")) token = data.token;
  return data as T;
}

export const time = (m: number) => {
  const h = Math.floor(m / 60) % 24, d = Math.floor(m / 1440);
  return `${h % 12 || 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "am" : "pm"}${d ? `, day ${d + 1}` : ""}`;
};
export const span = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);

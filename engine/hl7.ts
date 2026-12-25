/** HL7 version 2, the message format most lab machines speak. Only what an ORU^R01 (a result) and its ACK need. */
const CR = "\r";
const ESC: [string, string][] = [["\\", "\\E\\"], ["|", "\\F\\"], ["^", "\\S\\"], ["&", "\\T\\"], ["~", "\\R\\"]];
export const escape = (s: string) => ESC.reduce((t, [c, e]) => (c === "\\" ? t.replaceAll("\\", e) : t.replaceAll(c, e)), s).replace(/[\r\n]+/g, " ");
export const unescape = (s: string) => s.replace(/\\([EFSTR])\\/g, (_, k: string) => ({ E: "\\", F: "|", S: "^", T: "&", R: "~" })[k]!);

export const stamp = (minutes: number) => {
  const d = new Date(Date.UTC(2030, 0, 1) + minutes * 60_000);
  return d.toISOString().replace(/[-:T]/g, "").slice(0, 12);
};

/** Fields by number, as the standard writes them: OBX-5 is the value, OBX-8 the abnormal flag. */
function segment(name: string, fields: Record<number, string>) {
  const last = Math.max(...Object.keys(fields).map(Number));
  return [name, ...Array.from({ length: last }, (_, i) => fields[i + 1] ?? "")].join("|");
}

export interface Oru { controlId: string; machine: string; at: number; labNo: string; patient: string; code: string; testName: string; loinc?: string; result: string; flag: string }

export function buildOru(m: Oru): string {
  const abnormal = { normal: "N", abnormal: "A", critical: "AA" }[m.flag] ?? "";
  const code = m.loinc ? `${m.loinc}^${escape(m.testName)}^LN^${m.code}^${escape(m.testName)}^L` : `${m.code}^${escape(m.testName)}^L`;
  return [
    `MSH|^~\\&|${escape(m.machine)}|DEMO|LABSYSTEM|DEMO|${stamp(m.at)}||ORU^R01^ORU_R01|${m.controlId}|T|2.5.1`,
    `PID|1||${m.labNo}-PT^^^DEMO||${escape(m.patient.split(" ").slice(1).join(" "))}^${escape(m.patient.split(" ")[0] ?? "")}`,
    segment("OBR", { 1: "1", 3: m.labNo, 4: code, 7: stamp(m.at), 25: "F" }),
    segment("OBX", { 1: "1", 2: "ST", 3: code, 5: escape(m.result), 8: abnormal, 11: "F" }),
  ].join(CR) + CR;
}

export class Hl7Error extends Error {}
export function parse(message: string): Map<string, string[]> {
  const segments = new Map<string, string[]>();
  for (const line of message.split(/\r\n?|\n/).filter(Boolean)) {
    const f = line.split("|");
    // MSH counts its own separator as field 1, so shift it to keep the field numbers honest.
    segments.set(f[0]!, f[0] === "MSH" ? ["MSH", "|", ...f.slice(1)] : f);
  }
  if (!segments.has("MSH")) throw new Hl7Error("No MSH segment");
  return segments;
}

export function readOru(message: string) {
  const s = parse(message);
  const field = (seg: string, n: number) => s.get(seg)?.[n] ?? "";
  if (!field("MSH", 9).startsWith("ORU^R01")) throw new Hl7Error("Not a result message");
  const out = { controlId: field("MSH", 10), labNo: unescape(field("OBR", 3)), result: unescape(field("OBX", 5)), flag: ({ N: "normal", A: "abnormal", AA: "critical" } as Record<string, string>)[field("OBX", 8)] };
  if (!out.controlId || !out.labNo || !out.result || !out.flag) throw new Hl7Error("The message is missing a control ID, lab number, result or flag");
  return out as { controlId: string; labNo: string; result: string; flag: "normal" | "abnormal" | "critical" };
}

export const buildAck = (controlId: string, code: "AA" | "AE" | "AR", at: number, text = "") =>
  `MSH|^~\\&|LABSYSTEM|DEMO|MACHINE|DEMO|${stamp(at)}||ACK^R01^ACK|${controlId}-A|T|2.5.1${CR}MSA|${code}|${controlId}${text ? `|${escape(text)}` : ""}${CR}`;

/** What Lab IT sees: enough to fix a connection, nothing about the person or the result. */
export const hidePrivate = (message: string) =>
  message.split(CR).map((l) => {
    const f = l.split("|");
    if (f[0] === "PID") for (const i of [3, 5]) if (f[i]) f[i] = "[hidden]";
    if (f[0] === "OBX") for (const i of [5, 8]) if (f[i]) f[i] = "[hidden]";
    return f.join("|");
  }).join(CR);

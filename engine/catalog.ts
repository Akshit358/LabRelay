/** Everything here is invented. Test names and wording are general lab knowledge; people, clinics and results are made up. */
export type Flag = "normal" | "abnormal" | "critical";
export interface Test { code: string; name: string; loinc?: string; machine: string; minutes: [number, number]; plate: string; results: { text: string; flag: Flag; weight: number }[] }

export const TESTS: Record<string, Test> = {
  UMCS: { code: "UMCS", name: "Urine culture", loinc: "630-4", machine: "Culture line", minutes: [9, 16], plate: "pink", results: [
    { text: "No significant growth", flag: "normal", weight: 5 }, { text: "Escherichia coli, more than 10^8 CFU/L", flag: "abnormal", weight: 3 }, { text: "Mixed growth, please repeat the sample", flag: "abnormal", weight: 1 }] },
  WSWB: { code: "WSWB", name: "Wound swab culture", loinc: "6462-6", machine: "Culture line", minutes: [10, 18], plate: "yellow", results: [
    { text: "Normal skin flora only", flag: "normal", weight: 4 }, { text: "Staphylococcus aureus, moderate growth", flag: "abnormal", weight: 3 }] },
  BCUL: { code: "BCUL", name: "Blood culture", loinc: "600-7", machine: "Blood culture cabinet", minutes: [8, 14], plate: "cream", results: [
    { text: "No growth so far", flag: "normal", weight: 4 }, { text: "POSITIVE: Gram-positive cocci in clusters", flag: "critical", weight: 3 }, { text: "POSITIVE: Gram-negative rods", flag: "critical", weight: 2 }] },
  RPCR: { code: "RPCR", name: "Respiratory virus PCR", machine: "PCR analyser", minutes: [6, 10], plate: "blue", results: [
    { text: "No virus detected", flag: "normal", weight: 4 }, { text: "Influenza A detected", flag: "abnormal", weight: 3 }, { text: "RSV detected", flag: "abnormal", weight: 1 }] },
};

/**
 * Two kinds of sender. Inside the hospital, doctors order on its computer system and read results there.
 * Outside clinics have no access to that system: they send a paper form with the sample, and get the result by secure link.
 */
export interface Clinic { id: string; name: string; inside: boolean; weight: number }
export const CLINICS: Record<string, Clinic> = {
  ward: { id: "ward", name: "Ward 4", inside: true, weight: 3 },
  ed: { id: "ed", name: "Emergency", inside: true, weight: 3 },
  banksia: { id: "banksia", name: "Banksia Street Clinic", inside: false, weight: 2 },
  wattle: { id: "wattle", name: "Wattle Family Practice", inside: false, weight: 2 },
  ironbark: { id: "ironbark", name: "Ironbark Rural Clinic", inside: false, weight: 2 },
};
export const DOCTORS = ["Dr Nguyen", "Dr Patel", "Dr Walsh", "Dr Okafor", "Dr Rossi", "Dr Haddad"];

export const FIRST_NAMES = ["Priya", "Jack", "Mei", "Omar", "Ruby", "Tomas", "Aisha", "Noah", "Grace", "Minh", "Ella", "Ravi", "Sofia", "Leo", "Hana", "Finn", "Zara", "Arjun"];

/** Outside samples start at "form" (paper, waiting to be typed in). Inside ones start at "ordered". Both meet at "received". */
export const STAGES = ["form", "ordered", "received", "testing", "sending", "checking", "delivering", "delivered", "read"] as const;
export type Stage = (typeof STAGES)[number];

/** Minutes a result may sit in each stage before somebody is told. */
export const LIMITS: Partial<Record<Stage, number>> = { form: 12, ordered: 15, received: 12, sending: 5, checking: 12, delivering: 6 };
export const readLimit = (flag: Flag | null, urgent: boolean) => (flag === "critical" ? 8 : urgent ? 25 : 60);

export const TELL: Record<Stage, string[]> = {
  form: ["Specimen reception"], ordered: ["The ward, to send the sample"], received: ["Bench scientist"], testing: ["Bench scientist"], sending: ["Lab IT", "Lab IT on call"], checking: ["Senior scientist"],
  delivering: ["Lab IT", "Lab IT on call"], delivered: ["The treating doctor", "The front desk", "Lab staff, to phone the doctor"], read: [],
};
export const ESCALATE_EVERY = 10;
export const LINK_HOURS = 24; // real hours: a link someone emailed must end even if nobody is watching the demo clock
export const CODE_MINUTES = 10;
export const MAX_CODES = 5;
export const MAX_WRONG_CODES = 5;

import type { Test } from "./catalog.ts";
/** FHIR R4, the format newer health systems use. This is what goes to the hospital record and to connected clinics. */
export function diagnosticReport(r: { labNo: string; patient: string; test: Test; result: string; flag: string; at: number }) {
  const [first, ...rest] = r.patient.split(" ");
  const coding = [...(r.test.loinc ? [{ system: "http://loinc.org", code: r.test.loinc }] : []), { system: "https://example.org/demo-lab/tests", code: r.test.code, display: r.test.name }];
  const issued = new Date(Date.UTC(2030, 0, 1) + r.at * 60_000).toISOString();
  return {
    resourceType: "DiagnosticReport", id: r.labNo, status: "final", code: { coding, text: r.test.name }, issued,
    meta: { tag: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ActReason", code: "HTEST", display: "test health data" }] },
    contained: [
      { resourceType: "Patient", id: "p", name: [{ family: rest.join(" "), given: [first] }] },
      { resourceType: "Observation", id: "o", status: "final", code: { coding, text: r.test.name }, subject: { reference: "#p" }, valueString: r.result,
        interpretation: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation", code: { normal: "N", abnormal: "A", critical: "AA" }[r.flag] }] }] },
    ],
    subject: { reference: "#p" }, result: [{ reference: "#o" }], conclusion: r.result,
  };
}

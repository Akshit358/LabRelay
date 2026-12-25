import { timingSafeEqual } from "node:crypto";
import { Problem, type Texts } from "../engine/lab.ts";
import type { Outside } from "./app.ts";

/**
 * Real messages, switched on by settings on the server:
 *   email: RESEND_API_KEY, SITE_URL, TEST_EMAILS (the only addresses it will ever write to)
 *   text:  TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_VERIFY_SERVICE, TEST_PHONE (like +61400000000)
 */
type Settings = Record<string, string | undefined>;
const post = async (url: string, headers: Record<string, string>, body: string) => {
  const r = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (r?.ok) return (await r.json()) as Record<string, unknown>;
  console.error("Message service said no:", r?.status, (await r?.text().catch(() => ""))?.slice(0, 200));
  return null;
};

export function outsideWorld(env: Settings): Outside {
  const list = (env.TEST_EMAILS ?? "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
  const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const emails: Outside["emails"] = env.RESEND_API_KEY && env.SITE_URL && list.length ? {
    allowed: (a) => list.some((x) => same(x, a)),
    async send(to, token, clinic) {
      const link = `${env.SITE_URL}/#open-${token}`;
      // No name, no test, no result: an email can be read by the wrong person.
      const text = `A lab result is ready for ${clinic}.\n\nOpen it within 24 hours:\n${link}\n\nWe'll send a code to the clinic's phone when you open it.\n\nThis is a demonstration with made-up patients.`;
      const html = `<div style="font:16px/1.5 sans-serif;color:#2a0a12;max-width:480px"><p>A lab result is ready for ${clinic}.</p><p><a href="${link}" style="display:inline-block;background:#74101f;color:#fff;padding:12px 22px;border-radius:22px;text-decoration:none">Open the result</a></p><p>The link ends after 24 hours. We'll send a code to the clinic's phone when you open it.</p><p style="color:#6d4a52;font-size:14px">This is a demonstration with made-up patients.</p></div>`;
      const ok = await post("https://api.resend.com/emails", { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        JSON.stringify({ from: env.EMAIL_FROM ?? "LabRelay demo <onboarding@resend.dev>", to, subject: "A lab result is ready", text, html }));
      if (!ok) throw new Problem(502, "The email didn't go out. Please try again in a minute.");
    },
  } : undefined;

  let texts: Texts | undefined;
  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_VERIFY_SERVICE && env.TEST_PHONE) {
    const base = `https://verify.twilio.com/v2/Services/${env.TWILIO_VERIFY_SERVICE}`, to = env.TEST_PHONE;
    const headers = { Authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" };
    texts = {
      phone: `the phone ending in ${to.slice(-3)}`,
      async send() { if (!(await post(`${base}/Verifications`, headers, new URLSearchParams({ To: to, Channel: "sms" }).toString()))) throw new Problem(502, "The text didn't go out. Please try again in a minute."); },
      check: async (code) => (await post(`${base}/VerificationCheck`, headers, new URLSearchParams({ To: to, Code: code }).toString()))?.status === "approved",
    };
  }
  return { emails, texts };
}

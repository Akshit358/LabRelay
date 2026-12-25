/** Web Crypto only, so the same code runs in Node, at the edge and in a browser. */
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const unb64 = (s: string) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

export async function sha256(text: string) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export const randomToken = () => b64(crypto.getRandomValues(new Uint8Array(32)));
export function randomCode() {
  // Throw away the uneven tail, so every six-digit code is equally likely.
  const n = new Uint32Array(1);
  do crypto.getRandomValues(n); while (n[0]! >= 4_294_000_000);
  return String(n[0]! % 1_000_000).padStart(6, "0");
}
export function same(a: string, b: string) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return diff === 0;
}

/** The key comes from the link itself. The database keeps only a hash of the link, so it can't open what it stores. */
async function linkKey(token: string) {
  const base = await crypto.subtle.importKey("raw", unb64(token), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode("labrelay-link"), info: enc.encode("result") }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function seal(token: string, value: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await linkKey(token), enc.encode(JSON.stringify(value))));
  return `${b64(iv)}.${b64(body)}`;
}
export async function unseal(token: string, sealed: string) {
  const [iv, body] = sealed.split(".").map(unb64) as [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>];
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await linkKey(token), body)));
}

const hmacKey = (secret: string) => crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
export async function signSession(secret: string, claims: object) {
  const body = b64(enc.encode(JSON.stringify(claims)));
  return `${body}.${b64(new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(body))))}`;
}
export async function readSession<T>(secret: string, token: string): Promise<T | null> {
  try {
    const [body, sig] = token.split(".") as [string, string];
    if (!(await crypto.subtle.verify("HMAC", await hmacKey(secret), unb64(sig), enc.encode(body)))) return null;
    const claims = JSON.parse(dec.decode(unb64(body)));
    return claims.exp > Date.now() ? claims : null;
  } catch { return null; }
}

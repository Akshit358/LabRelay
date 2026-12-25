# LabRelay

Follows every lab result from the machine to the doctor, like a parcel, and raises the alarm when one gets stuck.

**Try it: https://labrelay-mu.vercel.app**

Everything in it is made up: patients, clinics and results. It is a demonstration, not a medical device, and it has no link to any hospital or its systems.

## What it does

- **Nothing gets lost when the server drops.** A finished result and its outgoing message are saved in one database transaction. The message is retried, with longer gaps each time (up to 8 minutes), until the other side confirms it.
- **Nothing gets counted twice.** If a confirmation goes missing, the message is sent again. The receiver knows its ID and ignores the repeat.
- **Late results are noticed.** Every step has a time limit. Past it, a named role is told, then the next one up.
- **Clinics without a connection get a secure link, in place of a fax.** The link and its six-digit code travel separately. The link expires, locks after five wrong codes, and shows the lab when it was read.
- **Every look and change is logged** in a hash chain, so an edited line shows up.
- **People see only what they need.** Lab IT can fix a connection without seeing a name or a result. The server enforces this, not the screen.

## How it is built

| Part | What | Where |
|---|---|---|
| Engine | TypeScript: queue, retries, alerts, links, audit | `engine/` |
| Messages | HL7 v2 (ORU^R01 and ACK) into the lab, FHIR R4 DiagnosticReport out | `engine/hl7.ts`, `engine/fhir.ts` |
| API | Hono, signed sessions, one private lab for each visitor | `server/app.ts` |
| Servers | Node, a Vercel function, and an MLLP listener for HL7 over TCP | `server/` |
| Screens | React and Vite | `web/` |
| Database | Postgres. The preview build runs the same code on PGlite, inside the page | `engine/schema.ts`, `migrations/` |

## Run it

    npm install
    npm test
    npm run build
    DATABASE_URL=postgres://… SESSION_SECRET=$(openssl rand -hex 24) npm start

`npm run build:demo` makes a version that needs no server. Set `TEST_DATABASE_URL` to run the tests on a real Postgres.

## Put it online

On Vercel, `scripts/build-vercel.mjs` picks the version. With `POSTGRES_URL` or `DATABASE_URL` set, it builds the server version (run `migrations/` on the database first). Without one, it builds the version that runs in the browser.

## What it doesn't do yet

- Choosing a role stands in for signing in. A real version needs staff accounts with two-step sign-in.
- The email and text message are shown on screen, not sent.
- A preview build runs in the visitor's own browser, so its rules can't protect anything there. Use the server version for that.
- The audit chain shows edits by someone with database access. Someone who could rewrite the whole chain would also need its latest hash stored elsewhere to be caught.
- Real use would need privacy, security and clinical safety reviews.

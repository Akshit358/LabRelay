# LabRelay

Gets lab results safely to doctors who can't open the hospital's computer system, without a fax.

**Try it: https://labrelay-mu.vercel.app**

Everything in it is made up: patients, clinics and results. It is a demonstration, not a medical device, and it has no link to any hospital or its systems.

## The two ways in

1. **Outside clinics** have no access to the hospital system. They send a paper form with the sample. Reception types the form in, the lab runs the test, and the result goes back as a **secure link**. Opening it takes a six-digit code sent to the clinic's phone.
2. **Hospital doctors** order on the hospital system, so there is no form, and they read the result there too.

## What it does

- **Nothing gets lost when the server drops.** A finished result and its outgoing message are saved in one database transaction. The message is retried, with longer gaps each time (up to 8 minutes), until the other side confirms it.
- **Nothing gets counted twice.** If a confirmation goes missing, the message is sent again. The receiver knows its ID and ignores the repeat.
- **Late results are noticed.** Every step has a time limit. Past it, a named role is told, then the next one up.
- **The link is only half the key.** The email says nothing about the patient. The code is made when the link is opened, works once, and runs out after 10 minutes. Five wrong codes lock the link, and it ends after 24 hours. The lab sees when it was opened.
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

## Real email and text messages

| Setting | What it is |
|---|---|
| `SITE_URL` | The site's own address, for the link |
| `TEST_EMAILS` | The only addresses it may email |
| `RESEND_API_KEY` | From resend.com |
| `TEST_PHONE` | The only phone it may text, like +61400000000 |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | From twilio.com, using Twilio Verify |

Twilio refuses to text Australian phones until the account has a registered business. When that happens, the site phones instead and Twilio reads the code out. `CODES_BY=call` skips the text.

## What it doesn't do yet

- Choosing a role stands in for signing in. A real version needs staff accounts with two-step sign-in.
- Email and text messages show on screen until the settings below are added. Even then they only go to the owner's test address and phone.
- A preview build runs in the visitor's own browser, so its rules can't protect anything there. Use the server version for that.
- The audit chain shows edits by someone with database access. Someone who could rewrite the whole chain would also need its latest hash stored elsewhere to be caught.
- Real use would need privacy, security and clinical safety reviews.

import net from "node:net";
import { inLab } from "../engine/lab.ts";
import { postgres } from "./pg.ts";

/**
 * A real HL7 listener. Lab machines send HL7 over TCP wrapped in MLLP: byte 0x0B, the message, then 0x1C 0x0D.
 * Usage: SANDBOX=<id> DATABASE_URL=... npm run mllp
 */
export function mllpServer(handle: (message: string) => Promise<string>, maxBytes = 1_000_000) {
  return net.createServer((socket) => {
    let buffer = Buffer.alloc(0), queue = Promise.resolve();
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
      if (buffer.length > maxBytes) return void socket.destroy();
      for (let end; (end = buffer.indexOf(Buffer.from([0x1c, 0x0d]))) >= 0; ) {
        const start = buffer.indexOf(0x0b);
        const message = start >= 0 && start < end ? buffer.subarray(start + 1, end).toString("utf8") : "";
        buffer = buffer.subarray(end + 2);
        // One at a time and in order. The ACK goes back only after the result is committed.
        queue = queue.then(async () => { socket.write(`\x0b${await handle(message)}\x1c\r`); }).catch(() => void socket.destroy());
      }
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { DATABASE_URL, SANDBOX, MLLP_PORT = "2575" } = process.env;
  if (!DATABASE_URL || !SANDBOX) throw new Error("Set DATABASE_URL and SANDBOX");
  const db = postgres(DATABASE_URL);
  mllpServer((m) => inLab(db, SANDBOX, "Machine", (lab) => lab.receive(m))).listen(Number(MLLP_PORT), "127.0.0.1", () => console.log(`Listening for HL7 on ${MLLP_PORT}`));
}

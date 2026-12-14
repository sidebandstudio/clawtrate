// The sender on this computer against the stand-in APNs, with a key and a database made for this
// run and removed when it ends, for trying it by hand. Nothing reaches Apple.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSender } from "../src/main.ts";
import { standInApns } from "../test/apns-stand-in.ts";

const log = (line: string) => process.stdout.write(`${line}\n`);
const apns = await standInApns(({ token, payload }) =>
  log(`The stand-in APNs took a push for ${token.slice(0, 8)}…: ${JSON.stringify(payload)}`),
);
const dir = mkdtempSync(join(tmpdir(), "push-sender-"));
writeFileSync(join(dir, "key.p8"), apns.key.pem);
const sender = await startSender(
  {
    CLAWTRATE_PUSH_APNS_KEY_FILE: join(dir, "key.p8"),
    CLAWTRATE_PUSH_APNS_KEY_ID: apns.key.keyId,
    CLAWTRATE_PUSH_APNS_TEAM_ID: apns.key.teamId,
    CLAWTRATE_PUSH_DATABASE: join(dir, "push.db"),
    CLAWTRATE_PUSH_APNS_ORIGIN: apns.origin,
    CLAWTRATE_PUSH_PORT: process.env.CLAWTRATE_PUSH_PORT ?? "8787",
  },
  log,
);
process.once(
  "SIGINT",
  () =>
    void sender
      .close()
      .then(() => apns.close())
      .finally(() => {
        rmSync(dir, { recursive: true, force: true });
        process.exit(0);
      }),
);

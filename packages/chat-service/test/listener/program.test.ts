// The listener as it is set up: the one built file, in a process of its own with the limits of its
// unit. It gets no further than Discord's door, as the machine it asks refuses the connection.
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_PROTOCOL } from "@clawtrate/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildListener } from "../../scripts/build-listener.ts";
import { LOGIN } from "./gateway-stand-in.ts";

let folder: string;
let program: string;
beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "listener-program-"));
  program = await buildListener(folder);
}, 60_000);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const unit = readFileSync(
  join(import.meta.dirname, "../../deploy/clawtrate-listener.service"),
  "utf8",
);

/** Runs it until `until` is in what it says, or until it ends. No name leads anywhere. */
async function run(env: Record<string, string>, until?: string, first = "") {
  const [limit] = /--max-old-space-size=\d+/.exec(unit)!;
  const nowhere = `data:text/javascript,${encodeURIComponent(
    `import dns from "node:dns";
     dns.lookup = (name, options, done) => (done ?? options)(Object.assign(new Error("no"), { code: "ENOTFOUND" }));
     ${first}`,
  )}`;
  const child = spawn(process.execPath, [limit, "--import", nowhere, program], { env });
  let said = "";
  const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
  const heard = new Promise<void>((resolve) => {
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (data: Buffer) => {
        said += data.toString();
        if (until !== undefined && said.includes(until)) resolve();
      });
  });
  await Promise.race([heard, ended]);
  child.kill("SIGTERM");
  return { said, code: await ended };
}

/** Its settings, with a login and a key in files of their own. */
function settings() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const [login, key] = [join(folder, "login"), join(folder, "key")];
  writeFileSync(login, LOGIN, { mode: 0o600 });
  writeFileSync(key, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const env = {
    CHAT_ORIGIN: "https://chat.example.com",
    CHAT_LISTENER_LOGIN_FILE: login,
    CHAT_LISTENER_KEY_FILE: key,
    RUNTIME_DIRECTORY: folder,
  };
  return { env, publicKey };
}

describe("The listener as a program", () => {
  it("#4187: one file is all of it, and it says its public key and nothing secret", async () => {
    expect(readdirSync(folder)).toEqual(["listener.mjs"]);
    const { env, publicKey } = settings();
    const { said, code } = await run(env, "connection ended");
    expect(said).toContain(`public key is ${publicKey.export({ format: "jwk" }).x}.`);
    expect(said).not.toContain(LOGIN);
    expect(said).not.toContain("PRIVATE");
    expect(code).toBe(0);
  });

  it("#6435: one whose place another took ends in the same way, and leaves the session's file to it", async () => {
    const { env } = settings();
    const file = join(folder, "session.json");
    const session = {
      id: "1",
      url: "wss://again.discord.gg",
      seq: 4,
      me: "9",
      seen: 4,
      recent: [],
    };
    const kept = `${JSON.stringify(session)} `;
    writeFileSync(file, kept);
    const hello = { t: "hello", protocol: CHAT_PROTOCOL, origin: env.CHAT_ORIGIN, nonce: "n" };
    // Discord says nothing. The service lets it in, and then another one.
    const service = `
      globalThis.WebSocket = class extends EventTarget {
        static OPEN = 1;
        static CLOSING = 2;
        readyState = 1;
        constructor(url) {
          super();
          if (url.includes("chat.example.com")) setImmediate(() => this.says(${JSON.stringify(hello)}));
        }
        says(frame) {
          this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
        }
        send() {
          this.says({ t: "ready" });
          this.dispatchEvent(Object.assign(new Event("close"), { code: 4409 }));
        }
        close() {}
      };`;
    // Until it connects a second time, which it never does.
    const { said, code } = await run(env, "(4409).\nThe service", service);
    expect(said.split("\n").slice(1)).toEqual([
      "The service's connection ended (4409).",
      "Another listener has taken this one's place.",
      "",
    ]);
    expect(unit).toContain(`RestartPreventExitStatus=${code}\n`);
    expect(readFileSync(file, "utf8")).toBe(kept);
    // Where a restart finds it. A stop takes it away.
    expect(unit).toContain("RuntimeDirectoryPreserve=restart\n");
  });

  it("#4187: a missing setting ends it in the way its unit doesn't start again", async () => {
    const { said, code } = await run({});
    expect(said).toBe("CHAT_ORIGIN is not set; the listener can't start without it.\n");
    expect(unit).toContain(`RestartPreventExitStatus=${code}\n`);
    expect(unit).toContain("LimitCORE=0\n");
  });
});

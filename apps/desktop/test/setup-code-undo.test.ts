// F-508: a pasted code's attempt writes nothing before its point of no return (the gateway's grant,
// just before the first write), so whatever ends it before then leaves this device's store as it
// was: nothing to put back, and no write at all. In the secure store the desktop app keeps its
// credentials in, for an address with nothing saved, a saved gateway with a shared token, and a
// saved gateway with this device's own token, an attempt ended by the page gone, by Cancel, by a
// Disconnect of its own address and by a refusal: the settings file compared byte for byte and the
// sealed record's values (opened with the stand-in box's key) as they are, and the store's `set`
// and `delete` counted. The store lives in a temporary folder of this file's own, under a stand-in
// for the system's secure storage; the gateway is the core tests' in-memory fake.
import {
  ClawtrateClient,
  INTERACTIVE_SCOPES,
  openSetupCode,
  parseSetupCode,
  randomId,
} from "@clawtrate/core";
import {
  createNodeHost,
  CREDENTIALS_FILE,
  DEVICE_KEY_FILE,
  newDeviceKeyPem,
  STATE_FILE,
  type SecretBox,
} from "@clawtrate/core/node";
import { createDecipheriv, createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { FakeGateway, helloOk, until } from "../../../packages/core/test/fake-gateway.ts";

const refusal = (code: string, details: object = {}) => ({
  ok: false as const,
  error: { code: "INVALID_REQUEST", message: "made-up refusal", details: { code, ...details } },
});

const ADDRESS = "wss://gateway.example";
/** Plainly made up. */
const SHARED = "made-up-shared-token-for-this-test";
const RECORD = JSON.stringify({
  token: "made-up-device-token-for-this-test",
  grantedScopes: ["operator.read"],
  heldScopes: ["operator.read"],
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A stand-in for the system's secure storage: reversible, and never the clear text. */
const flip = (bytes: Uint8Array) => Uint8Array.from(bytes, (byte) => byte ^ 0xa5);
const box: SecretBox = {
  available: async () => true,
  encrypt: async (text) => flip(new TextEncoder().encode(`box:${text}`)),
  decrypt: async (data) => {
    const text = new TextDecoder().decode(flip(data));
    if (!text.startsWith("box:")) throw new Error("not this box's");
    return text.slice(4);
  },
};

/** The values in the folder's sealed record, opened with the stand-in box's key. */
async function sealedValues(dir: string): Promise<Record<string, string>> {
  const outer = JSON.parse(readFileSync(join(dir, CREDENTIALS_FILE), "utf8")) as Record<
    string,
    string
  >;
  const field = (name: string) => Buffer.from(outer[name]!, "base64");
  const key = Buffer.from(await box.decrypt(field("key")), "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, field("nonce"));
  decipher.setAAD(Buffer.from("clawtrate credentials v2"));
  decipher.setAuthTag(field("tag"));
  const plain = Buffer.concat([decipher.update(field("data")), decipher.final()]);
  return (JSON.parse(plain.toString("utf8")) as { values: Record<string, string> }).values;
}

/** What the store holds: the settings file's bytes and the sealed record's values. */
async function snapshot(dir: string) {
  return {
    settings: readFileSync(join(dir, STATE_FILE)),
    sealed: existsSync(join(dir, CREDENTIALS_FILE)) ? await sealedValues(dir) : null,
  };
}

const deviceIdOf = (pem: string) =>
  createHash("sha256")
    .update(
      createPublicKey(createPrivateKey(pem)).export({ type: "spki", format: "der" }).subarray(-32),
    )
    .digest("hex");

/** A data folder as the address's case leaves it, before the secure store first opens it. */
function folder(saved: "nothing" | "shared token" | "device token"): string {
  const dir = mkdtempSync(join(tmpdir(), "clawtrate-code-undo-"));
  dirs.push(dir);
  const pem = newDeviceKeyPem();
  writeFileSync(join(dir, DEVICE_KEY_FILE), pem);
  const own = `deviceToken:${encodeURIComponent(ADDRESS)}:${deviceIdOf(pem)}:operator`;
  const state =
    saved === "nothing"
      ? { "turn-limit-minutes": "30" }
      : saved === "shared token"
        ? { connection: JSON.stringify({ url: ADDRESS, token: SHARED }) }
        : { connection: JSON.stringify({ url: ADDRESS, token: null }), [own]: RECORD };
  writeFileSync(join(dir, STATE_FILE), JSON.stringify(state));
  return dir;
}

/** A plainly made-up code for the address. */
function code() {
  const token = Buffer.from(randomId().replace(/-/g, "")).toString("base64url");
  const setupCode = Buffer.from(
    JSON.stringify({ url: ADDRESS, bootstrapToken: token, expiresAtMs: Date.now() + 60_000 }),
  ).toString("base64url");
  const parsed = parseSetupCode(JSON.stringify({ setupCode, access: "limited" }));
  if (parsed.kind !== "ready") throw new Error(`refused: ${parsed.kind}`);
  return parsed.code;
}

const ENDINGS = [
  "the page gone",
  "Cancel",
  "a Disconnect of its own address",
  "a refusal",
] as const;

describe("F-508: before the point of no return, whatever ends the attempt, the store is as it was and saw no write", () => {
  for (const saved of ["nothing", "shared token", "device token"] as const)
    for (const ending of ENDINGS)
      it(`${saved === "nothing" ? "nothing saved" : `a saved gateway with a ${saved}`}, ended by ${ending}`, async () => {
        const dir = folder(saved);
        const gateway = new FakeGateway();
        let here = true;
        gateway.connectReply = () => {
          if (ending === "a refusal") return refusal("AUTH_BOOTSTRAP_TOKEN_INVALID");
          if (ending === "the page gone") {
            // The code has gone and the grant comes back; the page went in between.
            here = false;
            return { ok: true, payload: helloOk([...INTERACTIVE_SCOPES], "made-up-paired-token") };
          }
          return refusal("PAIRING_REQUIRED", { requestId: "request-example" });
        };
        const host = createNodeHost({
          dataDir: dir,
          secretBox: box,
          client: { displayName: "Undo desk", version: "0.0.0", platform: "darwin" },
        });
        // Every write the store is asked for, from the moment the attempt begins.
        let counting = false;
        let writes = 0;
        const { set, delete: remove } = host.storage;
        const storage = {
          ...host.storage,
          set: async (key: string, value: string) => {
            if (counting) writes += 1;
            await set(key, value);
          },
          delete: async (key: string) => {
            if (counting) writes += 1;
            await remove(key);
          },
        };
        const client = new ClawtrateClient(
          { ...host, storage },
          { reconnect: { initialMs: 15, maxMs: 30 }, readAgainMs: 5 },
        );
        onTestFinished(() => client.stop());
        // The store opened, migrated as it would be, and this device's identity loaded.
        await host.signer.loadIdentity();
        await client.start({ resume: false });
        const before = await snapshot(dir);
        counting = true;
        const attempt = openSetupCode(client, code(), {
          createSocket: gateway.createWebSocket,
          allowed: () => here,
        });
        if (ending === "Cancel" || ending === "a Disconnect of its own address") {
          // Once the request waits, or, with this device's own token saved, once the attempt has
          // found that pairing and ended before dialling.
          await until(() => ["pairing", "error"].includes(client.state.connection.status));
          if (ending === "Cancel") expect(await attempt.cancel()).toBe(true);
          else await client.disconnect(ADDRESS).catch(() => {});
        }
        const result = await attempt.result;
        expect(result.kind === "paired").toBe(false);
        await until(() => client.state.connection.status !== "connecting");
        client.stop();
        const after = await snapshot(dir);
        expect(writes).toBe(0);
        // Compared as booleans: a failure never prints what the store holds.
        expect(after.settings.equals(before.settings)).toBe(true);
        expect(JSON.stringify(after.sealed) === JSON.stringify(before.sealed)).toBe(true);
        if (saved === "shared token")
          expect(JSON.stringify(after.sealed).includes(SHARED)).toBe(true);
      });
});

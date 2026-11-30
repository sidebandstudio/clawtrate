// F-508: a pasted code's attempt that ends without a pairing leaves this device's store exactly
// as it found it, in the secure store the desktop app keeps its credentials in. The device token's
// write retires an earlier build's gateway token for the same address; an undo puts that back. For
// an address with nothing saved, a saved gateway with a shared token, and a saved gateway with this
// device's own token, the settings file is compared byte for byte, and the sealed record's values
// (opened with the stand-in box's key) as they are, before and after an attempt whose page leaves
// between its two writes. The store lives in a temporary folder of this file's own, under a
// stand-in for the system's secure storage; the gateway is the core tests' in-memory fake.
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

describe("F-508: an attempt that ends without a pairing leaves the store exactly as it found it", () => {
  for (const saved of ["nothing", "shared token", "device token"] as const)
    it(`for an address with ${saved === "nothing" ? "nothing saved" : `a saved gateway with a ${saved}`}`, async () => {
      const dir = folder(saved);
      const gateway = new FakeGateway();
      gateway.connectReply = () => ({
        ok: true,
        payload: helloOk([...INTERACTIVE_SCOPES], "made-up-paired-token"),
      });
      const host = createNodeHost({
        dataDir: dir,
        secretBox: box,
        client: { displayName: "Undo desk", version: "0.0.0", platform: "darwin" },
      });
      // The page leaves right after the device token's write, before the gateway's.
      let here = true;
      const set = host.storage.set;
      const storage = {
        ...host.storage,
        set: async (key: string, value: string) => {
          await set(key, value);
          if (key.startsWith("deviceToken:")) here = false;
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
      const attempt = openSetupCode(client, code(), {
        createSocket: gateway.createWebSocket,
        allowed: () => here,
      });
      const result = await attempt.result;
      expect(result.kind === "paired").toBe(false);
      await until(() => client.state.connection.status !== "connecting");
      client.stop();
      const after = await snapshot(dir);
      // Compared as booleans: a failure never prints what the store holds.
      expect(after.settings.equals(before.settings)).toBe(true);
      expect(JSON.stringify(after.sealed) === JSON.stringify(before.sealed)).toBe(true);
      if (saved === "shared token")
        expect(JSON.stringify(after.sealed).includes(SHARED)).toBe(true);
    });
});

const OTHER = "wss://other.example";
const THIRD = "wss://third.example";
/** Plainly made up: what another writer saves meanwhile. */
const ROTATED = JSON.stringify({
  token: "made-up-rotated-token-for-this-test",
  grantedScopes: ["operator.read"],
  heldScopes: ["operator.read"],
});
const THIRDS = JSON.stringify({
  token: "made-up-third-gateway-token-for-this-test",
  grantedScopes: ["operator.read"],
  heldScopes: ["operator.read"],
});

const tokenKeyOf = (url: string, pem: string) =>
  `deviceToken:${encodeURIComponent(url)}:${deviceIdOf(pem)}:operator`;

/**
 * A desktop on the secure store in `dir`, with the store's writes seen by `onWrite` and its
 * deletes by `onDelete` (each may throw, as a failing store would), and a code's attempt for
 * ADDRESS whose page is there while `here()` says so.
 */
async function attemptOn(
  dir: string,
  hooks: {
    here: () => boolean;
    onWrite?: (
      key: string,
      store: { set(key: string, value: string): Promise<void> },
    ) => Promise<void>;
    onDelete?: (key: string) => void;
  },
) {
  const gateway = new FakeGateway();
  gateway.connectReply = () => ({
    ok: true,
    payload: helloOk([...INTERACTIVE_SCOPES], "made-up-paired-token"),
  });
  const host = createNodeHost({
    dataDir: dir,
    secretBox: box,
    client: { displayName: "Undo desk", version: "0.0.0", platform: "darwin" },
  });
  const { set, delete: remove } = host.storage;
  const storage = {
    ...host.storage,
    set: async (key: string, value: string) => {
      await set(key, value);
      await hooks.onWrite?.(key, host.storage);
    },
    delete: async (key: string) => {
      hooks.onDelete?.(key);
      await remove(key);
    },
  };
  const client = new ClawtrateClient(
    { ...host, storage },
    { reconnect: { initialMs: 15, maxMs: 30 }, readAgainMs: 5 },
  );
  onTestFinished(() => client.stop());
  await host.signer.loadIdentity();
  await client.start({ resume: false });
  return {
    client,
    run: async () => {
      const attempt = openSetupCode(client, code(), {
        createSocket: gateway.createWebSocket,
        allowed: hooks.here,
      });
      const result = await attempt.result;
      await until(() => client.state.connection.status !== "connecting");
      client.stop();
      return result;
    },
  };
}

/** The data folder's settings file, as the store wrote it. */
const settingsOf = (dir: string) =>
  JSON.parse(readFileSync(join(dir, STATE_FILE), "utf8")) as Record<string, string>;

describe("F-508: an attempt's undo touches only what the attempt's own writes touched", () => {
  it("what another writer saved between the attempt's first write and its undo is still there", async () => {
    // The gateway in use is OTHER, paired with this device's own token; the attempt is for ADDRESS.
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-code-undo-"));
    dirs.push(dir);
    const pem = newDeviceKeyPem();
    writeFileSync(join(dir, DEVICE_KEY_FILE), pem);
    writeFileSync(
      join(dir, STATE_FILE),
      JSON.stringify({
        connection: JSON.stringify({ url: OTHER, token: null }),
        [tokenKeyOf(OTHER, pem)]: RECORD,
        "turn-limit-minutes": "30",
      }),
    );
    let here = true;
    let wrote = false;
    const { run } = await attemptOn(dir, {
      here: () => here,
      onWrite: async (key, store) => {
        if (wrote || key !== tokenKeyOf(ADDRESS, pem)) return;
        wrote = true;
        // Another writer, between this attempt's first write and its undo: another gateway's
        // device token, a rotated token of the gateway in use, and a setting.
        await store.set(tokenKeyOf(THIRD, pem), THIRDS);
        await store.set(tokenKeyOf(OTHER, pem), ROTATED);
        await store.set("turn-limit-minutes", "45");
        here = false;
      },
    });
    expect((await run()).kind === "paired").toBe(false);
    const sealed = await sealedValues(dir);
    // Compared as booleans: a failure never prints what the store holds.
    expect(sealed[tokenKeyOf(THIRD, pem)] === THIRDS).toBe(true);
    expect(sealed[tokenKeyOf(OTHER, pem)] === ROTATED).toBe(true);
    expect(settingsOf(dir)["turn-limit-minutes"]).toBe("45");
    // The attempt's own write is gone, and the gateway in use is still the one saved.
    expect(tokenKeyOf(ADDRESS, pem) in sealed).toBe(false);
    expect(JSON.parse(settingsOf(dir).connection!).url).toBe(OTHER);
  });

  it("an attempt that commits has retired the earlier credential and keeps nothing of the undo's notes", async () => {
    const dir = folder("shared token");
    const pem = readFileSync(join(dir, DEVICE_KEY_FILE), "utf8");
    const { run } = await attemptOn(dir, { here: () => true });
    expect((await run()).kind).toBe("paired");
    const sealed = await sealedValues(dir);
    // Only this device's own token for the address: the earlier build's token is retired.
    expect(Object.keys(sealed)).toEqual([tokenKeyOf(ADDRESS, pem)]);
    expect(JSON.stringify(sealed).includes(SHARED)).toBe(false);
    expect(readFileSync(join(dir, STATE_FILE), "utf8").includes(SHARED)).toBe(false);
  });

  it("every step of the undo is tried: a token's delete that fails still puts the settings back", async () => {
    const dir = folder("nothing");
    const pem = readFileSync(join(dir, DEVICE_KEY_FILE), "utf8");
    let here = true;
    let failures = 0;
    const { run } = await attemptOn(dir, {
      here: () => here,
      // The page leaves once both writes are done.
      onWrite: async (key) => {
        if (key === "connection") here = false;
      },
      onDelete: (key) => {
        if (key === tokenKeyOf(ADDRESS, pem) && failures++ === 0)
          throw new Error("made-up storage failure");
      },
    });
    // As the store holds it once opened, before the attempt.
    const before = readFileSync(join(dir, STATE_FILE));
    expect((await run()).kind === "paired").toBe(false);
    expect(failures).toBe(1);
    expect(readFileSync(join(dir, STATE_FILE)).equals(before)).toBe(true);
    // What the store holds then: the attempt's write at the key whose undo failed, and nothing else
    // of the attempt.
    const sealed = await sealedValues(dir);
    expect(Object.keys(sealed)).toEqual([tokenKeyOf(ADDRESS, pem)]);
  });
});

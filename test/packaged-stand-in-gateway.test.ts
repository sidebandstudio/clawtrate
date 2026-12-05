// The Windows launch check's stand-in gateway (e2e-packaged/stand-in-gateway.ts) with the real
// client and the Node host the desktop app uses, over a WebSocket on loopback: a new device that
// brings the gateway's token and signs with its own key waits for an approval, then pairs for
// read, and after a restart connects with the device token it was given alone. A wrong token, a
// signature that doesn't verify and a device token it never issued are refused. Then what the
// check reads of a copy once it has quit: which of its files hold a token, and which of its
// processes are left within one deadline.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deviceIdOf,
  standInGateway,
  survivorsBy,
  tokenFiles,
  type SeenConnect,
  type StandInGateway,
} from "../e2e-packaged/stand-in-gateway.ts";
import { ClawtrateClient } from "../packages/core/src/client.ts";
import { pairCode } from "../packages/core/src/device-approval.ts";
import type { ClawtrateHost } from "../packages/core/src/host.ts";
import { createNodeHost } from "../packages/core/src/node/index.ts";
import { until } from "../packages/core/test/fake-gateway.ts";

let dir: string;
let gateway: StandInGateway;
const clients: ClawtrateClient[] = [];
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clawtrate-stand-in-"));
  gateway = await standInGateway();
});
afterEach(async () => {
  for (const client of clients.splice(0)) client.stop();
  await gateway.close();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function host(name: string): ClawtrateHost {
  return createNodeHost({
    dataDir: join(dir, name),
    client: { displayName: "Clawtrate Test", version: "0.0.0", platform: "win32" },
  });
}

async function started(on: ClawtrateHost): Promise<ClawtrateClient> {
  const client = new ClawtrateClient(on, { reconnect: { initialMs: 20, maxMs: 40 } });
  clients.push(client);
  // As an automated launch of the packaged app starts: no saved gateway reopens by itself.
  await client.start({ resume: false });
  return client;
}

describe("the Windows launch check's stand-in gateway", () => {
  it("pairs a new device for read once approved, shows its code, and takes its device token alone after a restart", async () => {
    expect(gateway.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/);
    const first = await started(host("app"));
    await first.connect({ url: gateway.url, token: gateway.token });
    await until(() => first.state.connection.status === "pairing", 10_000);
    const [request] = gateway.requests();
    const deviceId = request!.deviceId;
    expect(deviceId).toBe(first.state.connection.deviceId);
    expect(request!.scopes).toEqual(["operator.read"]);
    expect(first.state.connection.pairing?.code).toBe(
      pairCode(request!.publicKey, request!.requestId),
    );

    gateway.approve(request!.requestId);
    await first.retryNow();
    await until(() => first.state.discovery.status === "ready", 10_000);
    expect(first.state.connection.status).toBe("connected");
    expect(first.state.bots.map((bot) => bot.name)).toEqual(["Juniper"]);
    first.stop();
    const connect = (credential: string, outcome: SeenConnect["outcome"]): SeenConnect => ({
      deviceId,
      scopes: ["operator.read"],
      credentials: [credential],
      outcome,
    });
    expect(gateway.seen).toEqual([
      connect("gateway token", "pairing required"),
      connect("gateway token", "hello"),
    ]);
    expect(deviceIdOf(join(dir, "app", "device-key.pem"))).toBe(deviceId);
    // The settings kept the gateway's token only until the device token was saved.
    const issued = gateway.deviceToken(deviceId)!;
    expect(tokenFiles(join(dir, "app"), issued).found).toEqual(["state.json (utf-8)"]);
    expect(tokenFiles(join(dir, "app"), gateway.token).found).toEqual([]);

    // A restart: a new client on the same data folder, with nothing typed.
    const second = await started(host("app"));
    await second.connect({ url: gateway.url, token: null });
    await until(() => second.state.connection.status === "connected", 10_000);
    expect(gateway.seen.slice(2)).toEqual([connect("device token it gave this device", "hello")]);
    expect(gateway.refusals).toEqual([]);
  });

  it("refuses a token that isn't its own, a signature that doesn't verify, and a device token it never issued", async () => {
    const wrong = await started(host("wrong-token"));
    await wrong.connect({ url: gateway.url, token: "not-the-gateway-token" });
    await until(() => gateway.refusals.length > 0, 10_000);
    wrong.stop();
    expect(new Set(gateway.refusals)).toEqual(new Set(["not this gateway's token"]));
    expect(gateway.seen[0]).toMatchObject({
      credentials: ["a token that isn't the gateway's"],
      outcome: "refused",
    });

    const honest = host("bad-signature");
    const forger = await started({
      ...honest,
      signer: { ...honest.signer, sign: (payload) => honest.signer.sign(`${payload}x`) },
    });
    gateway.refusals.length = 0;
    await forger.connect({ url: gateway.url, token: gateway.token });
    await until(() => gateway.refusals.length > 0, 10_000);
    forger.stop();
    expect(new Set(gateway.refusals)).toEqual(new Set(["a signature that does not verify"]));
    expect(gateway.requests()).toEqual([]);

    // A device that paired, whose saved token is then replaced by another of the same length.
    const paired = await started(host("forged"));
    await paired.connect({ url: gateway.url, token: gateway.token });
    await until(() => gateway.requests().length === 1, 10_000);
    gateway.approve(gateway.requests()[0]!.requestId);
    await paired.retryNow();
    await until(() => paired.state.connection.status === "connected", 10_000);
    paired.stop();
    const file = join(dir, "forged", "state.json");
    const issued = gateway.deviceToken(paired.state.connection.deviceId!)!;
    const forged = issued.replace(/^./, (first) => (first === "A" ? "B" : "A"));
    writeFileSync(file, readFileSync(file, "utf8").replace(issued, forged));
    gateway.refusals.length = 0;
    const since = gateway.seen.length;
    const again = await started(host("forged"));
    await again.connect({ url: gateway.url, token: null });
    await until(() => gateway.refusals.length > 0, 10_000);
    again.stop();
    expect(new Set(gateway.refusals)).toEqual(
      new Set(["a device token this gateway did not issue"]),
    );
    expect(gateway.seen[since]).toMatchObject({
      credentials: ["device token it never gave this device"],
      outcome: "refused",
    });
    expect(again.state.connection.status).not.toBe("connected");
  });
});

describe("what the launch check reads of a copy once it has quit", () => {
  const TOKEN = "fixture-token_0123456789abcdefABCDEF";

  it("names each file that holds a token by its path and encoding, never the token, and reads nothing through a link", () => {
    const root = join(dir, "profile");
    const outside = join(dir, "outside");
    mkdirSync(join(root, "nested", "deeper"), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(root, "settings.json"), JSON.stringify({ token: TOKEN }));
    writeFileSync(join(root, "nested", "store.bin"), Buffer.from(`\0x${TOKEN}\0`, "utf16le"));
    writeFileSync(
      join(root, "nested", "deeper", "big-endian.bin"),
      Buffer.from(TOKEN, "utf16le").swap16(),
    );
    writeFileSync(join(root, "other.txt"), `${TOKEN.slice(0, -1)} fixture-token_another`);
    writeFileSync(join(outside, "held.txt"), TOKEN);
    symlinkSync(outside, join(root, "link"), "junction");

    const result = tokenFiles(root, TOKEN);
    expect(result).toEqual({
      scanned: ["nested/deeper/big-endian.bin", "nested/store.bin", "other.txt", "settings.json"],
      found: [
        "nested/deeper/big-endian.bin (utf-16be)",
        "nested/store.bin (utf-16le)",
        "settings.json (utf-8)",
      ],
    });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  /** Blocks this thread, as a process list in a subprocess does. */
  const block = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

  it("waits for a copy's processes within one deadline that counts each look's own time, and ends none", async () => {
    const kill = vi.spyOn(process, "kill");
    const start = performance.now();
    const end = start + 1_000;
    const looks: { timeout: number; left: number }[] = [];
    const result = await survivorsBy(end, (timeout) => {
      looks.push({ timeout, left: Math.floor(end - performance.now()) });
      block(Math.min(timeout, 300));
      return [4242];
    });
    const took = performance.now() - start;
    expect(result).toEqual({ left: [4242], problem: null });
    expect(took, "the whole wait, each look's own time included").toBeLessThan(1_250);
    expect(looks.length).toBeGreaterThan(1);
    // Each look is given what was left as it was asked; `left` is read a moment later, inside the
    // look, so a loaded runner may put a few milliseconds between them. A look not counted
    // (300 ms) or a pause not counted (200 ms) is far beyond that.
    for (const { timeout, left } of looks) expect(timeout).toBeLessThanOrEqual(left + 20);
    expect(kill).not.toHaveBeenCalled();
  });

  it("stops at the first look that names none, looks again after one that ran out of time, and names any other failure by its code alone", async () => {
    const answers = [[7], []];
    const list = vi.fn(() => answers.shift()!);
    expect(await survivorsBy(performance.now() + 5_000, list)).toEqual({ left: [], problem: null });
    expect(list).toHaveBeenCalledTimes(2);

    let timedOut = false;
    const slow = vi.fn(() => {
      if (timedOut) return [];
      timedOut = true;
      throw Object.assign(new Error("spawnSync powershell.exe ETIMEDOUT"), { code: "ETIMEDOUT" });
    });
    expect(await survivorsBy(performance.now() + 5_000, slow)).toEqual({ left: [], problem: null });
    expect(slow).toHaveBeenCalledTimes(2);

    const denied = vi.fn(() => {
      throw Object.assign(new Error("EPERM: C:\\private\\path"), { code: "EPERM" });
    });
    expect(await survivorsBy(performance.now() + 5_000, denied)).toEqual({
      left: null,
      problem: "the process list could not be read (EPERM)",
    });
    expect(denied).toHaveBeenCalledTimes(1);

    expect(await survivorsBy(performance.now() - 1, list)).toEqual({
      left: null,
      problem: "no time was left to read the process list",
    });
  });
});

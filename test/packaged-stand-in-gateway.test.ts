// The Windows launch check's stand-in gateway (e2e-packaged/stand-in-gateway.ts) with the real
// client and the Node host the desktop app uses, over a WebSocket on loopback: a new device that
// brings the gateway's token and signs with its own key waits for an approval, then pairs for
// read, and after a restart connects with the device token it was given alone. A wrong token, a
// signature that doesn't verify and a device token it never issued are refused.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { standInGateway, type StandInGateway } from "../e2e-packaged/stand-in-gateway.ts";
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
    expect(request!.deviceId).toBe(first.state.connection.deviceId);
    expect(request!.scopes).toEqual(["operator.read"]);
    expect(first.state.connection.pairing?.code).toBe(
      pairCode(request!.publicKey, request!.requestId),
    );

    gateway.approve(request!.requestId);
    await first.retryNow();
    await until(() => first.state.discovery.status === "ready", 10_000);
    expect(first.state.connection.status).toBe("connected");
    expect(first.state.bots.map((bot) => bot.name)).toEqual(["Juniper"]);
    const issued = gateway.deviceToken(request!.deviceId);
    expect(issued).not.toBe(null);
    first.stop();
    // The settings kept the gateway's token only until the device token was saved.
    const saved = readFileSync(join(dir, "app", "state.json"), "utf8");
    expect(saved).toContain(issued);
    expect(saved).not.toContain(gateway.token);

    // A restart: a new client on the same data folder, with nothing typed.
    const since = gateway.connects.length;
    const second = await started(host("app"));
    await second.connect({ url: gateway.url, token: null });
    await until(() => second.state.connection.status === "connected", 10_000);
    expect(
      gateway.connects.slice(since).map(({ auth, device }) => ({ auth, id: device?.id })),
    ).toEqual([{ auth: { deviceToken: issued }, id: request!.deviceId }]);
    expect(gateway.refusals).toEqual([]);
  });

  it("refuses a token that isn't its own, a signature that doesn't verify, and a device token it never issued", async () => {
    const wrong = await started(host("wrong-token"));
    await wrong.connect({ url: gateway.url, token: "not-the-gateway-token" });
    await until(() => gateway.refusals.length > 0, 10_000);
    wrong.stop();
    expect(new Set(gateway.refusals)).toEqual(new Set(["not this gateway's token"]));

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
    const again = await started(host("forged"));
    await again.connect({ url: gateway.url, token: null });
    await until(() => gateway.refusals.length > 0, 10_000);
    again.stop();
    expect(new Set(gateway.refusals)).toEqual(
      new Set(["a device token this gateway did not issue"]),
    );
    expect(again.state.connection.status).not.toBe("connected");
  });
});

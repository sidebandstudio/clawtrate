// F-508: a pasted setup code on the desktop against a development gateway of this file's own
// (docs/design/setup.md §13). The gateway is reached at a protected address, a TLS proxy of the
// test's own whose name resolves to loopback in this worker alone, and the instance is told that
// address as its public origin, so the limited code it makes leads there. An admin operator makes
// the code with `device.pair.setupCode`, as Connect a phone does; the desktop's host (the real
// SetupController with the real code socket, which checks the proxy's certificate) reads it and
// connects, each command through the desktop's own answer of it (`answerSetupCodeCommand`); the
// request waits, the admin approves it, and the desktop is paired with what it asked for. The same
// code again is not sent; on another desktop the gateway refuses it as used. A code marked for full
// access is refused before anything is sent, and a code whose own expiry passes while its request
// waits ends as expired. Nothing here drives the interface, and no code is printed or written
// anywhere: a code is compared only as a boolean computed here.
import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import type { ClawtrateClient } from "../packages/core/src/client.ts";
import type { SecretBox } from "../packages/core/src/node/index.ts";
import { FULL_SCOPES, INTERACTIVE_SCOPES } from "../packages/core/src/scopes.ts";
import { startHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import {
  answerSetupCodeCommand,
  type SetupCodeCommand,
} from "../apps/desktop/src/main/setup-code-commands.ts";
import { codeSocket } from "../apps/desktop/src/setup/code-socket.ts";
import { SetupController } from "../apps/desktop/src/setup/controller.ts";
import { instancePorts, openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { newRunId, ownIdentity } from "../tools/dev-gateway/src/state-guard.ts";
import { devGateway, FORBIDDEN_PORTS, listInstances, resetInstance } from "./global-setup.ts";
import { protectedGateway } from "./protected-gateway.ts";
import "./protected-gateway-preload.ts";
import { cleanUp, saveRecord, TEMP_PREFIX, type RunRecord } from "./run-record.ts";

const RECORDS = join(import.meta.dirname, "../tools/dev-gateway/.run/e2e");
const record: RunRecord = {
  run: randomBytes(4).toString("hex"),
  runner: { pid: process.pid, identity: "" },
  instances: [],
  host: null,
  dirs: [],
};
const CODE = `e2e-${record.run}-code`;

type Json = Record<string, unknown>;

/** The test's own secure-storage box: never the system's. */
const flip = (bytes: Uint8Array) => Uint8Array.from(bytes, (byte) => byte ^ 0x5a);
const box: SecretBox = {
  available: async () => true,
  encrypt: async (text) => flip(new TextEncoder().encode(text)),
  decrypt: async (data) => new TextDecoder().decode(flip(data)),
};
let admin: OperatorSession;
let proxy: Awaited<ReturnType<typeof protectedGateway>>;
let desktop: ClawtrateClient;
let setup: SetupController;

/** A limited code the gateway makes, as Connect a phone shows it: the code and its ceiling. */
async function limitedCode(): Promise<string> {
  const made = await admin.request<Json>("device.pair.setupCode", {
    bootstrapProfile: "limited",
    includeQr: false,
  });
  expect(made.access).toBe("limited");
  return JSON.stringify({ setupCode: made.setupCode, access: made.access });
}

/** The same code with its own expiry `ms` from now: read in memory only, never kept. */
function expiringIn(value: string, ms: number): string {
  const { setupCode, access } = JSON.parse(value) as { setupCode: string; access: string };
  const inside = JSON.parse(Buffer.from(setupCode, "base64url").toString("utf8")) as Json;
  const again = Buffer.from(JSON.stringify({ ...inside, expiresAtMs: Date.now() + ms })).toString(
    "base64url",
  );
  return JSON.stringify({ setupCode: again, access });
}

/** Whether `value` holds the pasted code's own text. */
const holdsCode = (value: unknown, pasted: string) =>
  JSON.stringify(value).includes((JSON.parse(pasted) as { setupCode: string }).setupCode);

/** One of the three, as the desktop's own page asks it of its host. */
const ask = <C extends SetupCodeCommand>(command: C, host = setup) =>
  answerSetupCodeCommand(command, host, () => true);

/** A desktop of its own, as the packaged app has it, with its own host for codes. */
async function aDesktop(name: string) {
  const dataDir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  record.dirs.push(dataDir);
  saveRecord(RECORDS, record);
  const runtime = await startHostRuntime({
    kind: "desktop",
    displayName: name,
    dataDir,
    secretBox: box,
    devGateway: null,
    resume: false,
  });
  desktops.push(runtime.client);
  const host = new SetupController({
    client: runtime.client,
    open: () => Promise.reject(new Error("no look in this check")),
    stopPrograms: () => {},
    confirm: null,
    codeSocket,
  });
  return { client: runtime.client, setup: host };
}
const desktops: ClawtrateClient[] = [];

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(480_000);
  record.runner.identity = ownIdentity();
  const runId = newRunId();
  record.instances.push({ name: CODE, runId });
  saveRecord(RECORDS, record);
  process.stdout.write(devGateway(CODE, "start", "--run-id", runId, "--no-seed"));
  const mine = listInstances().find((row) => row.name === CODE);
  if (!mine?.gatewayRunning) throw new Error(`instance ${CODE} is not running`);
  for (const port of [mine.gatewayPort, mine.providerPort])
    if (port === null || FORBIDDEN_PORTS.includes(port))
      throw new Error(`instance ${CODE} is on port ${port}, which e2e never uses`);
  const inst = openInstance(CODE);
  proxy = await protectedGateway(instancePorts(inst).gatewayPort);
  // Trusted before any socket opens: the platform WebSocket keeps the roots it first used.
  setDefaultCACertificates([
    ...getCACertificates("default"),
    readFileSync(proxy.env.NODE_EXTRA_CA_CERTS, "utf8"),
  ]);
  const origin = proxy.url.replace(/^wss:/, "https:");
  const set = await inst.runner.run(["config", "set", "gateway.publicOrigin", origin]);
  expect(set.status).toBe(0);
  // The admin, as the desktop that shows Connect a phone would be; its pairing approved by the tool.
  await expect
    .poll(
      async () => {
        admin = await openOperator(inst, "Clawtrate code check (admin)", [...FULL_SCOPES], []);
        return true;
      },
      { timeout: 120_000, intervals: [2000] },
    )
    .toBe(true);
  // The desktop app's own runtime, with secure storage as the packaged app has it (the test's own
  // box, never the Keychain): a pasted code is opened only by a host that keeps credentials so.
  ({ client: desktop, setup } = await aDesktop("Pasted code desk"));
});

test.afterAll(async () => {
  test.setTimeout(180_000);
  for (const each of desktops) each.stop();
  await admin?.close();
  setDefaultCACertificates(getCACertificates("default"));
  await proxy?.close();
  const problems = cleanUp(RECORDS, record, resetInstance);
  expect(problems).toEqual([]);
});

test("F-508: a code the gateway marks for full access is refused, and nothing is sent", async () => {
  const made = await admin.request<Json>("device.pair.setupCode", { includeQr: false });
  expect(made.access).toBe("full");
  const value = JSON.stringify({ setupCode: made.setupCode, access: made.access });
  expect(await ask({ type: "setupReadCode", text: value })).toEqual({ kind: "full-access" });
  expect(await ask({ type: "setupConnectCode" })).toEqual({ kind: "no-code" });
  expect(desktop.state.connection.status === "connected").toBe(false);
});

test("F-508: a code whose own expiry passes while its request waits ends as expired, and nothing is kept", async () => {
  test.setTimeout(120_000);
  const value = expiringIn(await limitedCode(), 8_000);
  expect((await ask({ type: "setupReadCode", text: value })).kind).toBe("ready");
  const connecting = ask({ type: "setupConnectCode" });
  await expect
    .poll(() => setup.current.code?.phase ?? null, { timeout: 60_000 })
    .not.toBe("connecting");
  expect(await connecting).toEqual({ kind: "ended" });
  expect(setup.current.code).toEqual({
    phase: "failed",
    host: "gateway.clawtrate.test",
    failure: "expired",
  });
  expect(desktop.state.connection.status === "connected").toBe(false);
  expect(holdsCode(desktop.state, value)).toBe(false);
  expect(await ask({ type: "setupCancelCode" })).toEqual({ kind: "cancelled" });
});

test("F-508: a pasted code leads to the gateway's protected address; its request waits and, approved, the desktop is paired with what it asked for", async () => {
  test.setTimeout(240_000);
  const value = await limitedCode();
  const read = await ask({ type: "setupReadCode", text: value });
  expect(read).toMatchObject({ kind: "ready", host: "gateway.clawtrate.test" });
  // The expiry shown is the code's own.
  const inside = JSON.parse(
    Buffer.from((JSON.parse(value) as { setupCode: string }).setupCode, "base64url").toString(),
  ) as { expiresAtMs: number };
  expect(read.kind === "ready" && read.expiresAtMs === inside.expiresAtMs).toBe(true);
  const connecting = ask({ type: "setupConnectCode" });
  // Until it waits, or ends: what it ended in is said (phase, host and failure; never the code).
  await expect
    .poll(() => setup.current.code?.phase ?? null, { timeout: 60_000 })
    .not.toBe("connecting");
  expect({
    code: setup.current.code,
    error: desktop.state.connection.error?.code ?? null,
  }).toMatchObject({ code: { phase: "waiting" } });
  // The admin sees the request with exactly the four, and approves it.
  const listed = await admin.request<{ pending: Json[] }>("device.pair.list", {});
  const request = listed.pending.find((row) => row.displayName === "Pasted code desk")!;
  expect(request.roles).toEqual(["operator"]);
  expect([...(request.scopes as string[])].sort()).toEqual([...INTERACTIVE_SCOPES].sort());
  await admin.request("device.pair.approve", { requestId: request.requestId });
  await desktop.retryNow();
  expect(await connecting).toEqual({ kind: "connected" });
  expect(desktop.state.connection.status).toBe("connected");
  expect([...desktop.state.connection.scopes].sort()).toEqual([...INTERACTIVE_SCOPES].sort());
  expect(setup.current.code).toBeNull();
  expect(holdsCode(desktop.state, value)).toBe(false);

  // The same code, pasted again in this run: not sent again.
  await ask({ type: "setupReadCode", text: value });
  expect(await ask({ type: "setupConnectCode" })).toEqual({ kind: "ended" });
  expect(setup.current.code?.failure).toBe("used-here");

  // On another desktop, the gateway refuses it as used.
  const other = await aDesktop("Second desk");
  await ask({ type: "setupReadCode", text: value }, other.setup);
  expect(await ask({ type: "setupConnectCode" }, other.setup)).toEqual({ kind: "ended" });
  expect(other.setup.current.code?.failure).toBe("code-refused");
  expect(other.client.state.connection.status === "connected").toBe(false);
});

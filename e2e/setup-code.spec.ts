// F-508: a pasted setup code on the desktop against a development gateway of this file's own
// (docs/design/setup.md §13). The gateway is reached at a protected address, a TLS proxy of the
// test's own whose name resolves to loopback in this worker alone, and the instance is told that
// address as its public origin, so the limited code it makes leads there. An admin operator makes
// the code with `device.pair.setupCode`, as Connect a phone does; the desktop's host (the real
// SetupController with the real code socket, which checks the proxy's certificate) reads it and
// connects; the request waits, the admin approves it, and the desktop is paired with what it
// asked for. The same code again is not sent. Nothing here drives the interface, and no code is
// printed or written anywhere.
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
  const dataDir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  record.dirs.push(dataDir);
  saveRecord(RECORDS, record);
  // The desktop app's own runtime, with secure storage as the packaged app has it (the test's own
  // box, never the Keychain): a pasted code is opened only by a host that keeps credentials so.
  const runtime = await startHostRuntime({
    kind: "desktop",
    displayName: "Pasted code desk",
    dataDir,
    secretBox: box,
    devGateway: null,
    resume: false,
  });
  desktop = runtime.client;
  setup = new SetupController({
    client: desktop,
    open: () => Promise.reject(new Error("no look in this check")),
    stopPrograms: () => {},
    confirm: null,
    codeSocket,
  });
});

test.afterAll(async () => {
  test.setTimeout(180_000);
  desktop?.stop();
  await admin?.close();
  setDefaultCACertificates(getCACertificates("default"));
  await proxy?.close();
  const problems = cleanUp(RECORDS, record, resetInstance);
  expect(problems).toEqual([]);
});

test("F-508: a pasted code leads to the gateway's protected address; its request waits and, approved, the desktop is paired with what it asked for", async () => {
  test.setTimeout(240_000);
  const value = await limitedCode();
  const read = await setup.readCode(value);
  expect(read).toMatchObject({ kind: "ready", host: "gateway.clawtrate.test" });
  const connecting = setup.connectCode();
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
  await connecting;
  expect(desktop.state.connection.status).toBe("connected");
  expect([...desktop.state.connection.scopes].sort()).toEqual([...INTERACTIVE_SCOPES].sort());
  expect(setup.current.code).toBeNull();
  expect(JSON.stringify(desktop.state)).not.toContain(JSON.parse(value).setupCode);

  // The same code, pasted again in this run: not sent again.
  await setup.readCode(value);
  await setup.connectCode();
  expect(setup.current.code?.failure).toBe("used-here");
});

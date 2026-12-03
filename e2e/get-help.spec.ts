// Get help with no model (#1649, docs/parity.md F-653), against a development gateway of this
// spec's own: a paired client, the gateway stopped under it, Get help saying it can't reach the
// gateway; the gateway started again, the repair reconnecting on the route already chosen and the
// read working on the same gateway. Every request the client sends is counted: none reaches a
// provider, and the only read Help makes is the gateway's identity.
import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClawtrateClient } from "../packages/core/src/client.ts";
import type { HelpCheck } from "../packages/core/src/diagnostics.ts";
import { createNodeHost } from "../packages/core/src/node/index.ts";
import { openInstance, readDevConnection } from "../tools/dev-gateway/src/cli.ts";
import { newRunId, ownIdentity } from "../tools/dev-gateway/src/state-guard.ts";
import { devGateway, FORBIDDEN_PORTS, listInstances, resetInstance } from "./global-setup.ts";
import { cleanUp, saveRecord, TEMP_PREFIX, type RunRecord } from "./run-record.ts";

const RECORDS = join(import.meta.dirname, "../tools/dev-gateway/.run/e2e");
const record: RunRecord = {
  run: randomBytes(4).toString("hex"),
  runner: { pid: process.pid, identity: "" },
  instances: [],
  host: null,
  dirs: [],
};
const HELP = `e2e-${record.run}-help`;
/** Methods that would reach a provider, sign in, or change something. */
const PROVIDER_OR_WRITE =
  /^(models\.(probe|authLogin)|wizard\.|chat\.send|agent$|config\.(patch|apply|set)|agents\.(update|create|delete)|update\.run)/;

let client: ClawtrateClient | null = null;
let runId = "";
const sent: string[] = [];

const line = (id: HelpCheck["id"]) => client!.state.help?.checks.find((each) => each.id === id);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(480_000);
  record.runner.identity = ownIdentity();
  runId = newRunId();
  record.instances.push({ name: HELP, runId });
  saveRecord(RECORDS, record);
  process.stdout.write(devGateway(HELP, "start", "--run-id", runId, "--no-seed"));
  const mine = listInstances().find((row) => row.name === HELP);
  if (!mine?.gatewayRunning) throw new Error(`instance ${HELP} is not running`);
  for (const port of [mine.gatewayPort, mine.providerPort])
    if (port === null || FORBIDDEN_PORTS.includes(port))
      throw new Error(`instance ${HELP} is on port ${port}, which e2e never uses`);
  const connection = readDevConnection(openInstance(HELP).connectionFile)!;
  const dataDir = mkdtempSync(join(tmpdir(), `${TEMP_PREFIX}help-`));
  record.dirs.push(dataDir);
  saveRecord(RECORDS, record);
  const node = createNodeHost({
    dataDir,
    client: { displayName: "Clawtrate help check", version: "0.0.0", platform: process.platform },
  });
  client = new ClawtrateClient(
    {
      ...node,
      createWebSocket(url) {
        const socket = node.createWebSocket(url);
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          try {
            const method = (JSON.parse(String(data)) as { method?: unknown }).method;
            if (typeof method === "string") sent.push(method);
          } catch {
            // Not a request frame.
          }
          send(data);
        };
        return socket;
      },
    },
    {
      allowGatewayUrl: (url) => url === connection.url,
      reconnect: { initialMs: 500, maxMs: 2_000 },
    },
  );
  await client.start();
  await client.connect({ url: connection.url, token: connection.token });
  await expect
    .poll(() => devGateway(HELP, "approve"), { timeout: 60_000, intervals: [1000] })
    .toMatch(/^Approved /m);
  await expect.poll(() => client!.state.connection.status, { timeout: 60_000 }).toBe("connected");
  await expect.poll(() => client!.state.connection.gatewayId, { timeout: 30_000 }).not.toBeNull();
});

test.afterAll(async () => {
  test.setTimeout(180_000);
  client?.stop();
  for (const dir of record.dirs) rmSync(dir, { recursive: true, force: true });
  const problems = cleanUp(RECORDS, record, resetInstance);
  expect(problems).toEqual([]);
});

test("F-653: with the gateway answering, Get help says so, and its only read is the gateway's identity", async () => {
  sent.length = 0;
  await client!.checkHelp();
  expect(line("connection")?.line).toBe("Your gateway answered.");
  expect(line("gateway")?.line).toBe("This is the gateway you asked about.");
  expect(line("version")?.outcome).toMatch(/^(ok|note)$/);
  expect(sent).toEqual(["gateway.identity.get"]);
});

test("F-653: the gateway stopped: Get help says this device can't reach it, sending nothing; started again, the repair reconnects and the read works", async () => {
  test.setTimeout(300_000);
  const origin = client!.state.connection.gatewayId;
  devGateway(HELP, "stop");
  await expect
    .poll(() => client!.state.connection.status, { timeout: 60_000 })
    .not.toBe("connected");
  sent.length = 0;
  await client!.checkHelp();
  expect(line("connection")?.line).toBe("This device can't reach your gateway.");
  expect(sent).toEqual([]);
  // Down, the repair can't restore anything, and says so.
  await client!.repairHelp();
  expect(client!.state.help?.repair).toBe("not-restored");
  process.stdout.write(devGateway(HELP, "start", "--run-id", runId, "--no-seed"));
  sent.length = 0;
  await client!.repairHelp();
  expect(client!.state.help?.repair).toBe("restored");
  expect(line("connection")?.line).toBe("Your gateway answered.");
  expect(line("gateway")?.line).toBe("This is the gateway you asked about.");
  expect(client!.state.connection.gatewayId).toBe(origin);
  // The reconnect's own greeting and reads, and Help's one read: nothing reaches a provider.
  expect(sent).toContain("connect");
  expect(sent).toContain("gateway.identity.get");
  expect(sent.filter((method) => PROVIDER_OR_WRITE.test(method))).toEqual([]);
});

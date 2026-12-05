// Get help on a bot's failure (#1649, docs/parity.md F-654), against a development gateway of this
// spec's own with the scripted provider accounts: two bots, one on Acme, whose accounts all answer
// 401, and one on Globex, whose account answers 402 (a provider refused once is rested by the
// gateway, so each refusal has a provider of its own). A message to each fails; Get help opened on that run says the
// account needs signing in again, or that the provider refused it for billing, and offers the
// app's repair. Every request the scripted provider gets is counted: Help sends it none.
import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBridgeSession } from "../packages/core/src/bridge.ts";
import { ClawtrateClient } from "../packages/core/src/client.ts";
import type { HelpCheck } from "../packages/core/src/diagnostics.ts";
import { createNodeHost } from "../packages/core/src/node/index.ts";
import {
  instancePorts,
  openInstance,
  openOperator,
  readDevConnection,
} from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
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
const BOTS = `e2e-${record.run}-helpbot`;

let client: ClawtrateClient | null = null;
let admin: OperatorSession | null = null;
let provider = "";

const scripted = async <T>(path: string, body?: unknown): Promise<T> => {
  const response = await fetch(`${provider}${path}`, {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  expect(response.ok, `${path} answered ${response.status}`).toBe(true);
  return (await response.json()) as T;
};
const requestCount = async () =>
  (await scripted<{ requests: unknown[] }>("/scripted/requests")).requests.length;
const line = (id: HelpCheck["id"]) => client!.state.help?.checks.find((each) => each.id === id);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(480_000);
  record.runner.identity = ownIdentity();
  const runId = newRunId();
  record.instances.push({ name: BOTS, runId });
  saveRecord(RECORDS, record);
  process.stdout.write(
    devGateway(BOTS, "start", "--run-id", runId, "--no-seed", "--with-accounts"),
  );
  const mine = listInstances().find((row) => row.name === BOTS);
  if (!mine?.gatewayRunning) throw new Error(`instance ${BOTS} is not running`);
  for (const port of [mine.gatewayPort, mine.providerPort])
    if (port === null || FORBIDDEN_PORTS.includes(port))
      throw new Error(`instance ${BOTS} is on port ${port}, which e2e never uses`);
  provider = `http://127.0.0.1:${instancePorts(openInstance(BOTS)).providerPort}`;
  admin = await openOperator(
    openInstance(BOTS),
    "Clawtrate help check (admin)",
    ["operator.read", "operator.write", "operator.admin"],
    [],
  );
  const connection = readDevConnection(openInstance(BOTS).connectionFile)!;
  const dataDir = mkdtempSync(join(tmpdir(), `${TEMP_PREFIX}helpbot-`));
  record.dirs.push(dataDir);
  saveRecord(RECORDS, record);
  const node = createNodeHost({
    dataDir,
    client: {
      displayName: "Clawtrate help bot check",
      version: "0.0.0",
      platform: process.platform,
    },
  });
  client = new ClawtrateClient(node, { allowGatewayUrl: (url) => url === connection.url });
  await client.start();
  await client.connect({ url: connection.url, token: connection.token });
  const approve = () =>
    expect
      .poll(() => devGateway(BOTS, "approve"), { timeout: 60_000, intervals: [1000] })
      .toMatch(/^Approved /m);
  await approve();
  await expect.poll(() => client!.state.connection.status, { timeout: 60_000 }).toBe("connected");
  await createBridgeSession(client).apply({ type: "requestAccess", tier: "admin" });
  await approve();
  await expect.poll(() => client!.state.connection.canAdmin, { timeout: 60_000 }).toBe(true);
});

test.afterAll(async () => {
  test.setTimeout(180_000);
  client?.stop();
  await admin?.close().catch(() => {});
  for (const dir of record.dirs) rmSync(dir, { recursive: true, force: true });
  const problems = cleanUp(RECORDS, record, resetInstance);
  expect(problems).toEqual([]);
});

for (const [status, model, failing, signIn, attempt] of [
  [
    401,
    "acme/dev-1@acme:work",
    ["acme:work", "acme:home"],
    "This account needs you to sign in again.",
    "The provider refused the last attempt's sign-in.",
  ],
  [
    402,
    "globex/dev-1@globex:team",
    ["globex:team"],
    "The gateway confirmed the sign-in.",
    "The provider refused the last attempt for billing.",
  ],
] as const) {
  test(`F-654: a bot whose account answers ${status}: Get help on its failed message says what it is, offers the app's repair, and sends the provider nothing`, async () => {
    test.setTimeout(600_000);
    const made = await admin!.request<{ agentId: string }>("agents.create", {
      name: `Help ${status}`,
      model,
    });
    const botId = made.agentId;
    const read = await admin!.request<{ hash: string }>("config.get", {});
    await admin!.request("config.patch", {
      raw: JSON.stringify({
        agents: {
          entries: { [botId]: { model: { primary: model, fallbacks: [] } } },
        },
      }),
      baseHash: read.hash,
    });
    await expect
      .poll(() => client!.state.bots.some((bot) => bot.id === botId), { timeout: 60_000 })
      .toBe(true);
    for (const account of failing) await scripted("/scripted/accounts/fail", { account, status });
    // Sent by the operator, as another device would; the client reads the run from history.
    const key = `agent:${botId}:help-${status}`;
    const sent = await admin!.send(key, "#text");
    const runId = String(sent.runId);
    const end = await admin!.terminal(runId, 540_000);
    expect(end.state).toBe("error");
    client!.openSession(key);
    await expect
      .poll(
        () => client!.state.transcripts[key]?.runs.find((run) => run.id === runId)?.state ?? "none",
        { timeout: 60_000 },
      )
      .toBe("failed");
    const before = await requestCount();
    await client!.checkHelp({ botId, run: { key, runId } });
    expect(line("account")?.line).toBe("This bot has an account for its model.");
    expect(line("sign-in")?.line).toBe(signIn);
    // Listed, or marked unavailable while the provider's refused accounts rest.
    console.log(`model check: ${line("model")?.line}`);
    expect(line("model")?.line).toMatch(
      /^(This model is listed for the bot's account\.|This model isn't available with this bot's accounts now\.)$/,
    );
    expect(line("attempt")?.line).toBe(attempt);
    if (status === 401) expect(line("sign-in")?.fix).toBe("connect");
    // Checked again: still nothing for the provider.
    await client!.checkHelp();
    expect(await requestCount()).toBe(before);
    client!.closeHelp();
    console.log(`gateway reports OpenClaw ${client!.state.connection.serverVersion}`);
    await scripted("/scripted/accounts/clear", {});
  });
}

// Connecting T3 Code in one press against a real development gateway: this file's instance
// (`e2e-<id>-t3`, started with `--with-t3-code-sign-in`), whose T3 Code is the stand-in on a port of
// the instance's own block (tools/dev-gateway/src/t3-code-http.ts). The preview host names only
// that stand-in as T3 Code's address, so nothing here reaches T3 Code's own port.
//
// On OpenClaw 2026.12.1 and later: the person presses Open browser, the page asks to open the
// gateway's sign-in link (the test approves on the stand-in's page itself, as the person's browser
// would), the app shows Connected, the server is switched off again with nothing else written, and
// the sign-in is kept; Disconnect takes out exactly that entry. On an earlier gateway (the pin): the
// part says OpenClaw needs an update for this, and writes nothing. On both: switched off, no bot is
// offered T3 Code's tools and the gateway gives no sign-in to it; an entry of exactly Clawtrate's
// shape that Clawtrate didn't write is shown as it is and left alone; and nothing goes from the app
// to T3 Code's address.
//
// The instance is this file's own, started and removed here, so a shard that does not run this
// file starts none.
import { expect, test, type Page } from "@playwright/test";
import { execFileSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openClawAtLeast } from "../packages/core/src/gateway-version.ts";
import { openInstance, recordedStartOptions } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import { isNamedInstancePort } from "../tools/dev-gateway/src/instance.ts";
import { OPENCLAW_VERSION } from "../tools/dev-gateway/src/pinned.ts";
import { newRunId, ownIdentity, processIdentity } from "../tools/dev-gateway/src/state-guard.ts";
import {
  devGateway,
  FORBIDDEN_PORTS,
  listInstances,
  startHost,
  stopChild,
} from "./global-setup.ts";
import { cleanUp, saveRecord, TEMP_PREFIX, type RunRecord } from "./run-record.ts";

const ROOT = join(import.meta.dirname, "..");
const CLI = join(ROOT, "tools/dev-gateway/src/cli.ts");
const RECORDS = join(ROOT, "tools/dev-gateway/.run/e2e");
const RUN = randomBytes(4).toString("hex");
const INSTANCE = `e2e-${RUN}-t3`;
const record: RunRecord = {
  run: RUN,
  runner: { pid: process.pid, identity: "" },
  instances: [],
  host: null,
  dirs: [],
};
const cli = (...args: string[]) =>
  execFileSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    env: Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key !== "CLAWTRATE_DEV_INSTANCE"),
    ),
    stdio: ["ignore", "inherit", "inherit"],
  });
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;

test.describe.configure({ mode: "serial" });

let host: { child: ChildProcess; url: string } | null = null;
let page: Page;
let standIn = "";
let linkSignIn = false;
/** This instance's gateway port: its block holds the addresses that don't sign in. */
let gatewayPort = 0;
/** The gateway's settings before anything here, and every request the page made beyond the host. */
let before: Config;
const outbound: string[] = [];

type Json = Record<string, unknown>;
type Config = { mcp?: { servers?: Record<string, Json> }; agents?: { entries?: Json } };
type ConfigRead = { hash: string; config: Config };
async function gatewayCall<T>(method: string, params: unknown): Promise<T> {
  const result = await openInstance(INSTANCE).runner.run([
    "gateway",
    "call",
    method,
    "--params",
    JSON.stringify(params),
    "--json",
  ]);
  if (result.status !== 0) throw new Error(`${method} failed:\n${result.stdout}${result.stderr}`);
  return parseJsonOutput<T>(result.stdout);
}

/** Only this instance's own block is ever dialled from here. */
function ownBlock(url: string): string {
  const parsed = new URL(url);
  if (parsed.hostname !== "127.0.0.1" || !isNamedInstancePort(Number(parsed.port)))
    throw new Error(`not this instance's address: ${parsed.host}`);
  return url;
}
const fetchOwn = (url: string, init?: RequestInit) => fetch(ownBlock(url), init);

async function approve(): Promise<void> {
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
}

/**
 * One bridge command, over the host's own bridge socket, as another viewer of the page sends it;
 * `stamped`: with the stamp of the connection the host has now, as a press carries.
 */
async function hostCommand(command: Json, stamped = false): Promise<void> {
  await page.evaluate(
    ([command, stamped]) =>
      new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/bridge`);
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as {
            type: string;
            id?: string;
            state?: { connection: { gatewayId: string | null; target: number } };
          };
          if (message.type === "hello") {
            const { gatewayId, target } = message.state!.connection;
            const sent = stamped ? { ...command, stamp: { gatewayId, target } } : command;
            socket.send(JSON.stringify({ type: "command", id: "do", command: sent }));
          } else if (message.id === "do") {
            socket.close();
            resolve();
          }
        };
        socket.onerror = () => reject(new Error("bridge socket error"));
      }),
    [command, stamped] as const,
  );
}

/** Settings › Gateway › T3 Code. */
async function t3Part() {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Gateway", exact: true }).click();
  await settings.getByRole("button", { name: /^T3 Code/ }).click();
  const part = settings.getByTestId("t3-connect");
  await expect(part.getByTestId("t3-state")).not.toHaveText("Reading…", { timeout: 30_000 });
  await part.scrollIntoViewIfNeeded();
  return part;
}

const read = () => gatewayCall<ConfigRead>("config.get", {});
const t3Entry = async () => (await read()).config.mcp?.servers?.t3code;
/** Exactly the entry Clawtrate writes, at the stand-in, switched off. */
const ENTRY = () => ({
  enabled: false,
  url: standIn,
  transport: "streamable-http",
  auth: "oauth",
  toolFilter: { include: ["t3_thread_send"] },
});
/** An entry written past the app, as another client would: held to the read's hash. */
async function writeEntry(entry: Json | null): Promise<void> {
  const now = await read();
  await gatewayCall("config.patch", {
    raw: JSON.stringify({ mcp: { servers: { t3code: entry } } }),
    baseHash: now.hash,
    ...(entry === null ? { replacePaths: ["mcp.servers.t3code.toolFilter.include"] } : {}),
  });
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  record.runner.identity = ownIdentity();
  const runId = newRunId();
  record.instances.push({ name: INSTANCE, runId });
  saveRecord(RECORDS, record);
  cli("start", "--run-id", runId, "--instance", INSTANCE, "--with-t3-code-sign-in", "--no-seed");
  const mine = listInstances().find((each) => each.name === INSTANCE);
  expect(mine?.gatewayRunning, "this file's instance runs").toBe(true);
  const inst = openInstance(INSTANCE);
  standIn = readFileSync(join(inst.runDir, "t3-code-address"), "utf8").trim();
  for (const port of [mine!.gatewayPort, mine!.providerPort, Number(new URL(standIn).port)])
    expect(port !== null && !FORBIDDEN_PORTS.includes(port) && port !== 3773, `port ${port}`).toBe(
      true,
    );
  ownBlock(standIn);
  gatewayPort = mine!.gatewayPort!;
  linkSignIn = openClawAtLeast(
    recordedStartOptions(inst).openclaw ?? OPENCLAW_VERSION,
    2026,
    12,
    1,
  );
  const data = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  record.dirs.push(data);
  record.hostPending = true;
  saveRecord(RECORDS, record);
  const started = startHost(INSTANCE, STATIC, data);
  const found = processIdentity(started.host.pid!);
  if (found.state !== "alive") throw new Error("could not record the preview host");
  record.host = { pid: started.host.pid!, identity: found.identity };
  delete record.hostPending;
  saveRecord(RECORDS, record);
  started.gated.release();
  host = { child: started.host, url: await started.url };

  before = (await read()).config;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const origin = new URL(host.url).origin;
  context.on("request", (request) => {
    if (!request.url().startsWith(origin)) outbound.push(request.url());
  });
  page = await context.newPage();
  page.on("websocket", (socket) => {
    if (!socket.url().startsWith(origin.replace(/^http/, "ws"))) outbound.push(socket.url());
  });
  // The person's browser is the test: the page's request to open the link is kept, not followed.
  await page.addInitScript(() => {
    const opened: string[] = [];
    (window as unknown as { opened: string[] }).opened = opened;
    window.open = (url) => {
      opened.push(String(url));
      return null;
    };
  });
  await page.goto(host.url);
  await page.getByRole("button", { name: "Use the development gateway" }).click();
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
    timeout: 20_000,
  });
  await approve();
  await expect(page.getByTestId("bot").first()).toBeVisible({ timeout: 30_000 });
  await hostCommand({ type: "requestAccess", tier: "admin" });
  await approve();
});

test.afterAll(async () => {
  await page?.context().close();
  if (host) await stopChild(host.child);
  const problems = cleanUp(RECORDS, record, (name, runId) =>
    cli("reset", "--run-id", runId, "--instance", name),
  );
  expect(problems).toEqual([]);
});

test("F-482 F-487: one press connects T3 Code, switched off again with the sign-in kept and nothing else written; an earlier gateway needs OpenClaw updated", async () => {
  test.setTimeout(180_000);
  const part = await t3Part();
  if (!linkSignIn) {
    // A gateway without the sign-in by link (before OpenClaw 2026.12.1): nothing to press, nothing written.
    await expect(part.getByTestId("t3-state")).toHaveText("Needs an update");
    await expect(part.getByRole("button", { name: /Connect/ })).toHaveCount(0);
    expect(await t3Entry()).toBeUndefined();
    return;
  }
  await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
  await part.getByRole("button", { name: "Open browser" }).click();
  await expect(part.getByTestId("t3-state")).toHaveText("Waiting for you", {
    timeout: 30_000,
  });
  await expect(part.getByTestId("t3-step-two")).toHaveText(
    "Choose Full access in T3 Code, then approve",
  );
  expect(await t3Entry()).toMatchObject({ enabled: true, url: standIn });
  const [link] = await page.evaluate(() => (window as unknown as { opened: string[] }).opened);
  expect(link, "the link the page asked to open").toBeTruthy();

  // Approved on the stand-in's page, as the person's browser would: one press, back to the gateway.
  const toPage = await fetchOwn(link!, { redirect: "manual" });
  const approvePage = new URL(toPage.headers.get("location")!, new URL(standIn).origin);
  const back = await fetchOwn(approvePage.href, {
    method: "POST",
    body: new URLSearchParams(approvePage.searchParams),
    redirect: "manual",
  });
  const returned = await fetchOwn(back.headers.get("location")!);
  expect(returned.status).toBe(200);

  await expect(part.getByTestId("t3-state")).toHaveText("Connected", { timeout: 60_000 });
  // The one entry, switched off, and nothing else: no bot's settings changed.
  const after = (await read()).config;
  expect(after.mcp?.servers).toEqual({ ...before.mcp?.servers, t3code: ENTRY() });
  expect(after.agents?.entries).toEqual(before.agents?.entries);
  // The sign-in is kept: one registration, one approval, one token, none refused since.
  const log = (await (await fetchOwn(`${new URL(standIn).origin}/stand-in/log`)).json()) as Json;
  expect(log).toMatchObject({ registered: 1, approved: 1, tokens: 1 });
  // And Connected is the gateway's to say on a later load.
  await page.reload();
  const again = await t3Part();
  await expect(again.getByTestId("t3-state")).toHaveText("Connected");
  // The proof ran no turn: no session of it anywhere.
  const { sessions } = await gatewayCall<{ sessions: Json[] }>("sessions.list", { limit: 500 });
  expect(sessions.filter((row) => String(row.key).includes("subagent:"))).toEqual([]);
});

test("F-487: switched off, the gateway offers no bot T3 Code's tools and no sign-in to it", async () => {
  test.setTimeout(120_000);
  // On the pin nothing was connected: the same switched-off entry, written past the app.
  if (!linkSignIn) await writeEntry(ENTRY());
  expect(await t3Entry()).toEqual(ENTRY());
  // The gateway's own sign-in doesn't take a switched-off server, in either form it has.
  await expect(
    gatewayCall("mcp.authLogin", {
      sessionId: randomBytes(8).toString("hex"),
      serverName: "t3code",
    }),
  ).rejects.toThrow(/cannot use operator browser sign-in/);
  if (linkSignIn)
    await expect(gatewayCall("mcp.authLogin", { serverName: "t3code" })).rejects.toThrow(
      /no shared OAuth sign-in/,
    );
  // A conversation of each bot, made for this check and removed after it: none is offered T3
  // Code's tools, though every bot's allowlist would let them through.
  const { agents } = await gatewayCall<{ agents: { id: string }[] }>("agents.list", {});
  expect(agents.length).toBeGreaterThan(0);
  for (const { id } of agents) {
    const key = `agent:${id}:t3-check-${randomBytes(4).toString("hex")}`;
    await gatewayCall("sessions.create", { key, agentId: id, label: "T3 Code check" });
    try {
      const tools = await gatewayCall<Json>("tools.effective", { sessionKey: key });
      expect(JSON.stringify(tools)).not.toContain("t3code");
    } finally {
      await gatewayCall("sessions.delete", { key, deleteTranscript: true }).catch(() => {});
    }
  }
});

test("F-482: Disconnect takes out exactly the entry Clawtrate wrote, and says so from a read-back", async () => {
  const part = await t3Part();
  if (!linkSignIn) {
    // Nothing of Clawtrate's to take out: the entry written past the app is shown as it is.
    await expect(part.getByRole("button", { name: "Disconnect", exact: true })).toHaveCount(0);
    expect(await t3Entry()).toEqual(ENTRY());
    await page.keyboard.press("Escape");
    return;
  }
  await part.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(part.getByTestId("t3-state")).toHaveText("Not connected", { timeout: 30_000 });
  const after = (await read()).config;
  expect(after.mcp?.servers ?? {}).toEqual(before.mcp?.servers ?? {});
  expect(after.agents?.entries).toEqual(before.agents?.entries);
  await page.keyboard.press("Escape");
});

test("F-482: a Connect the gateway couldn't start says so in one line, the same for each failure, with one start a press and the server switched off again", async () => {
  test.setTimeout(180_000);
  if (!linkSignIn) {
    // A gateway before OpenClaw 2026.12.1 offers no Connect: nothing to press, so nothing to fail.
    const part = await t3Part();
    await expect(part.getByRole("button", { name: /Connect/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    return;
  }
  const LINE = "The gateway couldn't start the sign-in at this address.";
  const nobody = `http://127.0.0.1:${gatewayPort + 6}/mcp`;
  await expect(fetchOwn(nobody)).rejects.toThrow();
  // An address that answers, but not as an MCP sign-in server: every request seen, each a 404.
  const seen: string[] = [];
  const notMcp = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => notMcp.listen(gatewayPort + 7, "127.0.0.1", resolve));
  // A name that doesn't resolve, a port nothing listens on, and that address: the gateway says the
  // same of each.
  const addresses = [
    "https://t3-nowhere.invalid/mcp",
    nobody,
    ownBlock(`http://127.0.0.1:${gatewayPort + 7}/mcp`),
  ];
  const part = await t3Part();
  await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
  const field = part.getByRole("textbox", { name: "T3 Code's address" });
  try {
    for (const [index, address] of addresses.entries()) {
      // The first press carries its address as the card's own would; after it the field is there.
      if (index === 0) await hostCommand({ type: "connectT3Code", address }, true);
      else {
        await field.fill(address);
        await part.getByRole("button", { name: "Open browser" }).click();
      }
      // This press's entry, switched off again, before anything shown is read as its answer.
      await expect
        .poll(t3Entry, { timeout: 30_000 })
        .toMatchObject({ enabled: false, url: address });
      await expect(part.getByRole("button", { name: "Open browser" })).toBeEnabled();
      await expect(part.getByTestId("t3-state")).toHaveText("Didn't start");
      await expect(part.locator(".t3-line")).toHaveText(LINE);
      // What the person typed stays as typed; an address only tried shows as T3 Code's page, the
      // `/mcp` a press goes to left out.
      await expect(field).toHaveValue(index === 0 ? address.replace(/\/mcp$/, "") : address);
      await expect(part).not.toContainText("MCP sign-in");
    }
  } finally {
    notMcp.closeAllConnections();
    await new Promise((resolve) => notMcp.close(resolve));
  }
  // One press is one start: the address that answers was asked to register this gateway once.
  expect(seen.filter((each) => each.startsWith("POST ")).length).toBe(1);
  await page.keyboard.press("Escape");
});

test("F-482: a T3 Code server entry Clawtrate didn't write, one of exactly its shape included, is shown as it is and left alone", async () => {
  // Exactly the entry Clawtrate writes, with no receipt of Clawtrate's for it.
  if (linkSignIn) await writeEntry(ENTRY());
  await page.reload();
  await expect(page.getByTestId("bot").first()).toBeVisible({ timeout: 30_000 });
  const part = await t3Part();
  await expect(part.getByTestId("t3-state")).toHaveText("Added elsewhere");
  await expect(part.getByTestId("t3-url")).toHaveText(standIn);
  await expect(
    part.getByRole("button", {
      name: /^(Open browser|Connect again|Disconnect|Turn off)$/,
    }),
  ).toHaveCount(0);
  expect(await t3Entry()).toEqual(ENTRY());
  await page.keyboard.press("Escape");
});

test("F-138: nothing went from the app to T3 Code's address", () => {
  expect(outbound.filter((url) => url.startsWith(new URL(standIn).origin))).toEqual([]);
  expect(outbound.filter((url) => url.includes(":3773"))).toEqual([]);
});

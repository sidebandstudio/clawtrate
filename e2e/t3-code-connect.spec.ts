// Connecting T3 Code in one press against a real development gateway: this file's instance
// (`e2e-<id>-t3`, started with `--with-t3-code-sign-in`), whose T3 Code is the stand-in on a port of
// the instance's own block (tools/dev-gateway/src/t3-code-http.ts). The preview host names only
// that stand-in as T3 Code's address, so nothing here reaches T3 Code's own port.
//
// On OpenClaw 2026.12.1 and later: the person presses Connect T3 Code, the page asks to open the
// gateway's sign-in link (the test approves on the stand-in's page itself, as the person's browser
// would), the app shows Connected, the server is switched off again, and the sign-in is kept. On
// an earlier gateway (the pin): the part says OpenClaw needs an update for this.
//
// The instance is this file's own, started and removed here, so a shard that does not run this
// file starts none.
import { expect, test, type Page } from "@playwright/test";
import { execFileSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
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

type Json = Record<string, unknown>;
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

/** One bridge command, over the host's own bridge socket, as another viewer of the page sends it. */
async function hostCommand(command: Json): Promise<void> {
  await page.evaluate(
    (command) =>
      new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/bridge`);
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as { type: string; id?: string };
          if (message.type === "hello")
            socket.send(JSON.stringify({ type: "command", id: "do", command }));
          else if (message.id === "do") {
            socket.close();
            resolve();
          }
        };
        socket.onerror = () => reject(new Error("bridge socket error"));
      }),
    command,
  );
}

/** Settings, on Gateway, with the T3 Code part in view. */
async function t3Part() {
  await page.keyboard.press("ControlOrMeta+,");
  const part = page.getByRole("dialog", { name: "Settings" }).getByTestId("t3-connect");
  await expect(part.getByTestId("t3-state")).not.toHaveText("Reading…", { timeout: 30_000 });
  await part.scrollIntoViewIfNeeded();
  return part;
}

const t3Entry = async () =>
  (await gatewayCall<{ config: { mcp?: { servers?: Record<string, Json> } } }>("config.get", {}))
    .config.mcp?.servers?.t3code;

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

  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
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

test("F-482: one press connects T3 Code; the server is switched off again and the sign-in kept", async () => {
  test.skip(!linkSignIn, "the sign-in by link needs OpenClaw 2026.12.1");
  test.setTimeout(180_000);
  const part = await t3Part();
  await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
  await part.getByRole("button", { name: "Connect T3 Code" }).click();
  await expect(part.getByTestId("t3-state")).toHaveText("On for every bot until you approve", {
    timeout: 30_000,
  });
  await expect(part.getByTestId("t3-window")).toHaveText(
    "Choose Full access in T3 Code, then approve.",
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
  expect(await t3Entry()).toMatchObject({ enabled: false, url: standIn });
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

test("F-482: on an earlier gateway, T3 Code needs OpenClaw updated", async () => {
  test.skip(linkSignIn, "a gateway with the sign-in by link");
  const part = await t3Part();
  await expect(part.getByTestId("t3-state")).toHaveText("OpenClaw needs an update for this");
  await expect(part.getByRole("button", { name: /Connect/ })).toHaveCount(0);
  expect(await t3Entry()).toBeUndefined();
});

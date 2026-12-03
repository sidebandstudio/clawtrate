// T3 Code in Settings › Gateway (docs/design/bots.md section 16) against the accounts instance's
// real gateway, on whichever OpenClaw version it runs: Connect writes the one server entry and a
// deny beside each bot's own and reads them back; Disconnect takes out exactly that; a server
// entry Clawtrate didn't write is left alone; the gateway's sign-in refuses Clawtrate's own
// connection and is on the gateway's own page; and nothing goes to T3 Code's address. The address
// is on a reserved domain that never resolves. No real T3 Code is involved.
import { expect, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACCOUNT_CLIENTS } from "../tools/dev-gateway/src/account-checks.ts";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { ACCOUNTS, test } from "./accounts-instance.ts";
import { devGateway, listInstances, startHost, stopChild } from "./global-setup.ts";

const INSTANCE = ACCOUNTS;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
const ADDRESS = "https://code.example.invalid/mcp";
const ENTRY = {
  url: ADDRESS,
  transport: "streamable-http",
  auth: "oauth",
  toolFilter: { include: ["t3_thread_send"] },
};

test.describe.configure({ mode: "serial" });

type Config = {
  mcp?: { servers?: Record<string, unknown> };
  agents?: { entries?: Record<string, { tools?: { deny?: string[] } }> };
};
type ConfigRead = { hash: string; config: Config };

let host: { child: ChildProcess; url: string; data: string } | null = null;
let page: Page;
let admin: OperatorSession;
let before: Config;
let bots: string[];
/** Every request the page made beyond the host's own loopback address. */
const outbound: string[] = [];

async function approve(): Promise<void> {
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
}

async function hostCommand(command: Record<string, unknown>): Promise<void> {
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

const read = () => admin.request<ConfigRead>("config.get", {});
const denies = (config: Config) =>
  Object.fromEntries(bots.map((bot) => [bot, config.agents?.entries?.[bot]?.tools?.deny ?? null]));

/** Settings, on Gateway, with the T3 Code part read. */
async function t3Part() {
  await page.keyboard.press("ControlOrMeta+,");
  const part = page.getByRole("dialog", { name: "Settings" }).getByTestId("t3-connect");
  await expect(part.getByTestId("t3-state")).not.toHaveText("Reading…", { timeout: 20_000 });
  return part;
}

test.beforeAll(async ({ accountsInstance, browser }) => {
  expect(accountsInstance).toBe(INSTANCE);
  test.setTimeout(240_000);
  expect(listInstances().find((each) => each.name === INSTANCE)?.gatewayRunning).toBe(true);
  admin = await openOperator(
    openInstance(INSTANCE),
    "Clawtrate T3 Code check",
    [...ACCOUNT_CLIENTS.admin.scopes],
    [...ACCOUNT_CLIENTS.admin.caps],
  );
  before = (await read()).config;
  const listed = await admin.request<{ agents: { id: string }[] }>("agents.list", {});
  bots = listed.agents.map((agent) => agent.id);
  expect(bots.length).toBeGreaterThan(0);
  expect(before.mcp?.servers?.t3code).toBeUndefined();
  const data = mkdtempSync(join(tmpdir(), "clawtrate-t3-connect-"));
  const started = startHost(INSTANCE, STATIC, data);
  started.gated.release();
  host = { child: started.host, url: "", data };
  host.url = await started.url;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const origin = new URL(host.url).origin;
  context.on("request", (request) => {
    if (!request.url().startsWith(origin)) outbound.push(request.url());
  });
  context.on("websocket", (socket) => {
    if (!socket.url().startsWith(origin.replace(/^http/, "ws"))) outbound.push(socket.url());
  });
  page = await context.newPage();
  await page.goto(host.url);
  await page.getByRole("button", { name: "Use the development gateway" }).click();
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
    timeout: 20_000,
  });
  await approve();
  await expect(page.getByTestId("bot").first()).toBeVisible({ timeout: 30_000 });
  await hostCommand({ type: "requestAccess", tier: "admin" });
  await approve();
  await expect(page.getByTestId("plus")).toBeVisible({ timeout: 30_000 });
});

test.afterAll(async () => {
  // The instance is shared with the other accounts specs: what this spec wrote goes.
  try {
    if (admin) {
      const now = await read();
      if (now.config.mcp?.servers?.t3code !== undefined) {
        const entries: Record<string, unknown> = {};
        const replacePaths: string[] = [];
        for (const bot of bots) {
          const deny = now.config.agents?.entries?.[bot]?.tools?.deny;
          if (!deny?.includes("t3code__*")) continue;
          const kept = deny.filter((each) => each !== "t3code__*");
          entries[bot] = { tools: { deny: kept.length > 0 ? kept : null } };
          if (kept.length > 0) replacePaths.push(`agents.entries.${bot}.tools.deny`);
        }
        await admin.request("config.patch", {
          raw: JSON.stringify({ mcp: { servers: { t3code: null } }, agents: { entries } }),
          baseHash: now.hash,
          ...(replacePaths.length > 0 ? { replacePaths } : {}),
        });
      }
    }
  } finally {
    await admin?.close();
    await page?.context().close();
    if (host) {
      await stopChild(host.child);
      rmSync(host.data, { recursive: true, force: true });
    }
  }
});

test("F-482 F-487: Connect writes the one server entry and a deny beside each bot's own, read back from the gateway", async () => {
  const part = await t3Part();
  await expect(part.getByTestId("t3-state")).toHaveText("Not connected");
  await part.getByRole("textbox", { name: /MCP URL/ }).fill(ADDRESS);
  await part.getByRole("button", { name: "Connect" }).click();
  await expect(part.getByTestId("t3-state")).toHaveText("Waiting for approval", {
    timeout: 30_000,
  });
  await expect(part.getByTestId("t3-url")).toHaveText(ADDRESS);
  const after = (await read()).config;
  expect(after.mcp?.servers).toEqual({ ...before.mcp?.servers, t3code: ENTRY });
  expect(denies(after)).toEqual(
    Object.fromEntries(
      Object.entries(denies(before)).map(([bot, deny]) => [bot, [...(deny ?? []), "t3code__*"]]),
    ),
  );
  await page.keyboard.press("Escape");
});

test("F-482: the gateway's sign-in refuses Clawtrate's own connection, and is on the gateway's own page", async () => {
  // The app's connection has no browser origin: the gateway says to sign in from its own page.
  await expect(
    admin.request("mcp.authLogin", { sessionId: randomUUID(), serverName: "t3code" }),
  ).rejects.toThrow(/Open Settings on this Gateway to sign in/);
  const part = await t3Part();
  const link = part.getByRole("link", { name: "Sign in on the gateway's page" });
  const href = (await link.getAttribute("href"))!;
  expect(new URL(href).pathname).toBe("/settings/mcp");
  // The gateway serves its page there.
  const answer = await fetch(href);
  expect(answer.status).toBe(200);
  expect(answer.headers.get("content-type") ?? "").toMatch(/text\/html/);
  await page.keyboard.press("Escape");
});

test("F-482: Disconnect takes out exactly what Connect wrote, and says so from a read-back", async () => {
  const part = await t3Part();
  await part.getByRole("button", { name: "Disconnect T3 Code" }).click();
  await expect(part.getByTestId("t3-state")).toHaveText("Not connected", { timeout: 30_000 });
  await expect(part.getByTestId("t3-line")).toHaveText(
    "T3 Code is disconnected from the gateway. · Undo",
  );
  const after = (await read()).config;
  expect(after.mcp?.servers ?? {}).toEqual(before.mcp?.servers ?? {});
  expect(denies(after)).toEqual(denies(before));
  await page.keyboard.press("Escape");
});

test("F-482: a T3 Code server entry Clawtrate didn't write is shown as it is and left alone", async () => {
  const theirs = { url: "https://other.example.invalid/mcp", transport: "streamable-http" };
  const now = await read();
  await admin.request("config.patch", {
    raw: JSON.stringify({ mcp: { servers: { t3code: theirs } } }),
    baseHash: now.hash,
  });
  await page.reload();
  await expect(page.getByTestId("bot").first()).toBeVisible({ timeout: 30_000 });
  const part = await t3Part();
  await expect(part.getByTestId("t3-state")).toHaveText("Added outside Clawtrate");
  await expect(part.getByTestId("t3-url")).toHaveText(theirs.url);
  await expect(part.getByRole("button", { name: /^(Connect|Disconnect T3 Code)$/ })).toHaveCount(0);
  expect((await read()).config.mcp?.servers?.t3code).toEqual(theirs);
  await page.keyboard.press("Escape");
});

test("F-138: nothing went from the app to T3 Code's address", () => {
  expect(outbound.filter((url) => url.includes("example.invalid"))).toEqual([]);
});

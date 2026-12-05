// Refresh in the Model menu (#565) against the accounts instance's real gateway: a refresh that
// finds nothing says why, from what the gateway reported, and one after the provider's entry
// gained a model (`LATER_MODELS`, written by the admin client as a config change) names it and
// puts it in the menu. The scripted providers are declared in the gateway's config, so a
// refresh asks none of them; no real provider is involved.
//
// New bot reads the accounts when it opens (bots.md section 9: "opening the menu reads as
// before"), and that read's picker is the menu's rows. So a model added while that read is out
// is in the menu when it lands, with no press. Each order is checked on purpose: the page's
// account reads are watched on its bridge socket, and held there for the second.
import { expect, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACCOUNT_CLIENTS } from "../tools/dev-gateway/src/account-checks.ts";
import { grownModels, LATER_MODELS } from "../tools/dev-gateway/src/accounts.ts";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { ACCOUNTS, test } from "./accounts-instance.ts";
import { devGateway, listInstances, startHost, stopChild } from "./global-setup.ts";

const INSTANCE = ACCOUNTS;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
const LATER = LATER_MODELS.acme!;
const ACME_MODELS = "models.providers.acme.models";

test.describe.configure({ mode: "serial" });

let host: { child: ChildProcess; url: string; data: string } | null = null;
let page: Page;
let admin: OperatorSession;

/** The page's account reads (`refreshAccounts`): how many it sent, and which await an answer. */
const reads = { sent: 0, waiting: new Set<string>() };
/** While set, the page's account reads, and what it sends after them, wait for it. */
let held: Promise<void> | null = null;

/** The id of an account read the page sends; null for anything else. */
function accountRead(message: string | Buffer): string | null {
  const frame = JSON.parse(String(message)) as {
    type?: string;
    id?: string;
    command?: { type?: string };
  };
  return frame.type === "command" && frame.command?.type === "refreshAccounts"
    ? (frame.id ?? null)
    : null;
}

/** Every account read the page asked for has its answer. */
async function readsAnswered(): Promise<void> {
  await expect.poll(() => reads.waiting.size, { timeout: 30_000 }).toBe(0);
}

async function approve(): Promise<void> {
  await expect
    .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
    .toMatch(/^Approved /m);
}

/** One bridge command, over the host's own bridge socket. */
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

/** Acme's model list in the gateway's config, replaced whole, once the gateway runs with it. */
async function acmeModels(models: unknown[]): Promise<void> {
  const before = await admin.request<{ hash: string; configRevisionHash?: string }>(
    "config.get",
    {},
  );
  await admin.request("config.patch", {
    raw: JSON.stringify({ models: { providers: { acme: { models } } } }),
    baseHash: before.hash,
    replacePaths: [ACME_MODELS],
  });
  await expect
    .poll(
      async () => {
        const now = await admin.request<{
          configRevisionHash?: string;
          appliedConfigHash?: string;
        }>("config.get", {});
        return (
          now.configRevisionHash !== before.configRevisionHash &&
          now.appliedConfigHash === now.configRevisionHash
        );
      },
      { timeout: 20_000 },
    )
    .toBe(true);
}

/** New bot's Model menu for Acme · Work, open, with the account read New bot asked for sent. */
async function acmeMenu() {
  const sent = reads.sent;
  await page.keyboard.press("ControlOrMeta+n");
  // New bot opens on its first step, or on the Account step it was left on.
  const next = page.getByRole("dialog", { name: "New bot" }).getByRole("button", { name: "Next" });
  const account = page.getByRole("dialog", { name: "Account" });
  await expect(next.or(account)).toBeVisible();
  if (await next.isVisible()) {
    await page
      .getByRole("dialog", { name: "New bot" })
      .getByRole("textbox", { name: "What is it for?" })
      .fill("Keeps my notes in order.");
    await next.click();
  }
  await account.getByRole("radio", { name: /^Acme · Work/ }).click();
  await account.getByTestId("model-select").click();
  const menu = page.getByRole("menu", { name: "Model" });
  await expect(menu.getByRole("menuitem", { name: "Refresh" })).toBeVisible();
  await expect.poll(() => reads.sent).toBeGreaterThan(sent);
  return menu;
}

async function closeNewBot() {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test.beforeAll(async ({ accountsInstance, browser }) => {
  // Started by the first of the accounts instance's specs this worker runs (accounts-instance.ts).
  expect(accountsInstance).toBe(INSTANCE);
  test.setTimeout(240_000);
  expect(listInstances().find((each) => each.name === INSTANCE)?.gatewayRunning).toBe(true);
  admin = await openOperator(
    openInstance(INSTANCE),
    "Clawtrate model refresh check",
    [...ACCOUNT_CLIENTS.admin.scopes],
    [...ACCOUNT_CLIENTS.admin.caps],
  );
  const data = mkdtempSync(join(tmpdir(), "clawtrate-refresh-"));
  const started = startHost(INSTANCE, STATIC, data);
  started.gated.release();
  // Kept before its address is awaited, so afterAll stops it and removes its folder either way.
  host = { child: started.host, url: "", data };
  host.url = await started.url;
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await page.routeWebSocket(/\/bridge$/, (ws) => {
    const server = ws.connectToServer();
    // In the page's order: what it sends after a held read waits behind it.
    let queue = Promise.resolve();
    ws.onMessage((message) => {
      const id = accountRead(message);
      const wait = id === null ? null : held;
      if (id !== null) {
        reads.sent++;
        reads.waiting.add(id);
      }
      queue = queue.then(() => wait).then(() => server.send(message));
    });
    server.onMessage((message) => {
      const frame = JSON.parse(String(message)) as { type?: string; id?: string };
      if (frame.type === "result" && frame.id !== undefined) reads.waiting.delete(frame.id);
      ws.send(message);
    });
  });
  await page.goto(host.url);
  await page.getByRole("button", { name: "Use the development gateway" }).click();
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
    timeout: 20_000,
  });
  await approve();
  await expect(page.getByTestId("bot").first()).toBeVisible({ timeout: 30_000 });
  // The Model menu is New bot's, which takes admin access.
  await hostCommand({ type: "requestAccess", tier: "admin" });
  await approve();
  await expect(page.getByTestId("plus")).toBeVisible({ timeout: 30_000 });
});

test.afterAll(async () => {
  await admin?.close();
  await page?.context().close();
  if (host) {
    await stopChild(host.child);
    rmSync(host.data, { recursive: true, force: true });
  }
});

test("F-588: a refresh that finds nothing says why: the gateway's config lists the provider's models", async () => {
  const menu = await acmeMenu();
  await menu.getByRole("menuitem", { name: "Refresh" }).click();
  await expect(
    menu.getByText("Nothing new. Acme's models are the ones the gateway's config lists.", {
      exact: true,
    }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(menu.getByRole("menuitem", { name: "Refresh" })).toBeFocused();
  await closeNewBot();
});

test("F-588: a refresh after the provider gained a model names it and lists it; one after it went says so", async () => {
  test.setTimeout(120_000);
  const menu = await acmeMenu();
  // The read New bot asked for as it opened has landed: the model is added after it.
  await readsAnswered();
  await expect(menu.getByRole("menuitemradio", { name: LATER })).toHaveCount(0);
  try {
    // Inside the try: a growth that half landed, or whose wait failed, is put back too.
    await acmeModels(grownModels("acme"));
    // Nothing reads the list again until the press.
    await expect(menu.getByRole("menuitemradio", { name: LATER })).toHaveCount(0);
    await menu.getByRole("menuitem", { name: "Refresh" }).click();
    await expect(menu.getByText(`New: ${LATER}.`, { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(menu.getByRole("menuitemradio", { name: LATER })).toBeVisible();
  } finally {
    await acmeModels(grownModels("acme").slice(0, -1));
  }
  await menu.getByRole("menuitem", { name: "Refresh" }).click();
  await expect(menu.getByText(`No longer listed: ${LATER}.`, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(menu.getByRole("menuitemradio", { name: LATER })).toHaveCount(0);
  await closeNewBot();
});

test("F-588: a model added while New bot's own account read is out is in the menu when that read lands; Refresh then finds nothing new", async () => {
  test.setTimeout(120_000);
  let release = () => {};
  held = new Promise((resolve) => (release = resolve));
  try {
    const menu = await acmeMenu();
    await expect(menu.getByRole("menuitemradio", { name: LATER })).toHaveCount(0);
    try {
      await acmeModels(grownModels("acme"));
      // Its read is held: the menu still has the rows it opened with.
      await expect(menu.getByRole("menuitemradio", { name: LATER })).toHaveCount(0);
      release();
      await readsAnswered();
      // The read lists the model, with no press and no line under the row.
      await expect(menu.getByRole("menuitemradio", { name: LATER })).toBeVisible();
      await expect(menu.getByText(/^New: /)).toHaveCount(0);
      // The menu already has it, so a press finds nothing new.
      await menu.getByRole("menuitem", { name: "Refresh" }).click();
      await expect(
        menu.getByText("Nothing new. Acme's models are the ones the gateway's config lists.", {
          exact: true,
        }),
      ).toBeVisible({ timeout: 30_000 });
    } finally {
      await acmeModels(grownModels("acme").slice(0, -1));
    }
  } finally {
    held = null;
    release();
  }
  await closeNewBot();
});

// Provider accounts per bot (docs/design/bots.md) against a real development
// gateway: this run's accounts instance, started with two scripted providers,
// labelled accounts and the scripted sign-ins (tools/dev-gateway/README.md).
// The interface runs on a preview host of its own and is driven as a person
// drives it; what landed is read from the gateway and from the scripted
// model's record of which account each request came from. Nothing here
// reaches a real provider.
//
// Held from the gateway suite until their engine end-to-end replacements land: two labelled
// subscriptions of one provider in New bot, and a sign-in with a link and a code, with the code
// pasted back, and refused.
//
// With CLAWTRATE_ACCOUNT_SHOTS=<folder outside the repository>, it also saves
// screenshots of what it checked there, at 1440 and 390 px in both themes.
import { expect, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { choiceFromPicture } from "../packages/core/src/avatar.ts";
import { ACCOUNT_CLIENTS } from "../tools/dev-gateway/src/account-checks.ts";
import { openInstance, openOperator } from "../tools/dev-gateway/src/cli.ts";
import type { OperatorSession } from "../tools/dev-gateway/src/operator.ts";
import { ACCOUNTS, test } from "./accounts-instance.ts";
import { devGateway, listInstances, startHost, stopChild } from "./global-setup.ts";

const INSTANCE = ACCOUNTS;
const STATIC = process.env.CLAWTRATE_E2E_STATIC!;
const SHOTS = process.env.CLAWTRATE_ACCOUNT_SHOTS ?? null;

test.describe.configure({ mode: "serial" });

let host: { child: ChildProcess; url: string; data: string } | null = null;
let page: Page;
let admin: OperatorSession;
let providerUrl: string;
/** Every frame the host sent the page, as text. */
const frames: string[] = [];

type Json = Record<string, unknown>;

async function config(): Promise<Json> {
  return ((await admin.request<{ config: Json }>("config.get", {})).config ?? {}) as Json;
}
const entry = (cfg: Json, bot: string) =>
  ((cfg.agents as Json | undefined)?.entries as Record<string, Json> | undefined)?.[bot];

/** A bot's view of a provider's accounts, refreshed, as the gateway reports it. */
async function view(bot: string, provider: string) {
  const status = await admin.request<{
    providers?: Array<{
      provider: string;
      profiles: Array<{ profileId: string; source: string; type: string }>;
      profileOrder?: string[];
    }>;
  }>("models.authStatus", { agentId: bot, refresh: true });
  return status.providers?.find((each) => each.provider === provider);
}

/**
 * The timing of #1008's two sightings, on purpose: refreshing status reads of bots other than
 * main, as an accounts load sends them, kept out back to back until the gateway refuses one as
 * superseded (an account was saved under it), then no more. `stop()` ends them and says how many
 * were refused so. The gateway doesn't refuse every time a save lands under a read, so a run
 * says which it met; what the sheet shows is checked against the host's result either way.
 */
function readsUnderTheSave(bots: string[]) {
  let refused = 0;
  let stopped = false;
  const loops = bots.map(async (bot) => {
    while (!stopped && refused === 0) {
      await admin.request("models.authStatus", { agentId: bot, refresh: true }).catch((error) => {
        if (/superseded/.test(String(error))) refused += 1;
      });
    }
  });
  return {
    stop: async () => {
      stopped = true;
      await Promise.all(loops);
      return refused;
    },
  };
}

/** Where the last sign-in the host published a result for landed, as the host said (#1008). */
function lastLanded(): string | null {
  for (let n = frames.length - 1; n >= 0; n -= 1) {
    if (!frames[n]!.includes('"landed"')) continue;
    const state = (JSON.parse(frames[n]!) as { state?: Json }).state;
    const signIn = (state?.accounts as Json | undefined)?.signIn as Json | null | undefined;
    const result = signIn?.result as Json | null | undefined;
    if (result) return (result.landed as string | null) ?? null;
  }
  return null;
}

/**
 * The line that says where it landed, as the host's result has it: none when the other bot's
 * read was refused to the end (`unknown`), else `expected`. Says which, for the run's record.
 */
async function landedSaid(settings: ReturnType<typeof dialog>, refused: number, expected: RegExp) {
  const landed = lastLanded();
  test.info().annotations.push({
    type: "#1008",
    description: `reads refused under the save: ${refused}; landed: ${landed}`,
  });
  if (landed === "unknown") await expect(settings.getByTestId("landed")).toHaveCount(0);
  else await expect(settings.getByTestId("landed")).toHaveText(expected);
  return landed;
}

async function scripted<T = Json>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${providerUrl}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return (await response.json()) as T;
}

type Request = { seq: number; account: string | null; session: string | null; status: number };
async function requestsFor(session: string): Promise<Request[]> {
  const all = await scripted<{ requests: Request[] }>("/scripted/requests");
  return all.requests.filter((each) => each.session === session);
}

/** Screenshots of the page as it is, at 1440 and 390 in both themes, when asked for. */
async function shots(name: string): Promise<void> {
  if (!SHOTS) return;
  const size = page.viewportSize()!;
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(SHOTS, `${name}-${theme}-${width}.png`) });
    }
  }
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
}

const dialog = (name: string | RegExp) => page.getByRole("dialog", { name });
const botRow = (name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}\\b`) });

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

test.beforeAll(async ({ accountsInstance, browser }) => {
  // Started by the first of the accounts instance's specs this worker runs (accounts-instance.ts).
  expect(accountsInstance).toBe(INSTANCE);
  test.setTimeout(240_000);
  expect(INSTANCE, "this run's accounts instance").toMatch(/^e2e-[0-9a-f]{8}-acct$/);
  const row = listInstances().find((each) => each.name === INSTANCE);
  expect(row?.gatewayRunning, "the accounts instance runs").toBe(true);
  providerUrl = `http://127.0.0.1:${row!.providerPort}`;
  admin = await openOperator(
    openInstance(INSTANCE),
    "Clawtrate accounts check",
    [...ACCOUNT_CLIENTS.admin.scopes],
    [...ACCOUNT_CLIENTS.admin.caps],
  );

  const data = mkdtempSync(join(tmpdir(), "clawtrate-accounts-"));
  const started = startHost(INSTANCE, STATIC, data);
  started.gated.release();
  host = { child: started.host, url: await started.url, data };

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  page = await context.newPage();
  // What the host sends the page, to show that a typed key never comes back.
  await page.routeWebSocket(/\/bridge$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      frames.push(String(message));
      ws.send(message);
    });
  });
  await page.goto(host.url);
  await page.getByRole("button", { name: "Use the development gateway" }).click();
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
    timeout: 20_000,
  });
  await approve();
  await expect(page.getByTestId("bot")).toHaveCount(4, { timeout: 30_000 });
  // The interactive tier first, through the bridge's requestAccess, as the composer's access
  // bar asks for it ("+" needs it); these bots have no task yet, so no composer to ask from.
  await hostCommand({ type: "requestAccess" });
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

test("F-034 F-472: New bot asks for admin access, then creates a bot on the second of two accounts of one provider; its first run sends that account's credential", async () => {
  test.setTimeout(180_000);
  await page.keyboard.press("ControlOrMeta+n");
  const create = dialog("New bot");
  await expect(create).toBeVisible();
  await expect(create.getByRole("textbox", { name: "Name" })).toBeFocused();
  await create.getByRole("textbox", { name: "Name" }).fill("Second");
  await create.getByRole("radio", { name: "Shellfolk" }).click();
  await create.getByRole("radio", { name: "Turret" }).click();
  await create.getByRole("radio", { name: "Sky" }).click();
  await create.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await create.getByRole("button", { name: "Next" }).click();
  const account = dialog("Account");
  await expect(account.getByText("Choose the account Second runs on.")).toBeVisible();
  // Below admin the rows are shown but cannot be chosen; the access bar takes Create's place.
  const bar = account.getByTestId("admin-bar");
  await expect(bar).toContainText("Admin access needed.");
  await expect(account.getByRole("button", { name: "Create" })).toHaveCount(0);
  await bar.getByRole("button", { name: "Request admin access" }).click();
  await expect(bar).toContainText("Waiting for the gateway's owner.", { timeout: 15_000 });
  await approve();
  await expect(account.getByTestId("admin-bar")).toContainText("Admin access granted.", {
    timeout: 30_000,
  });
  // On admin the gateway sends labels: the two Acme accounts are told apart by them.
  const home = account.getByRole("radio", { name: /^Acme · Home/ });
  await expect(home).toBeVisible({ timeout: 15_000 });
  await expect(account.getByRole("radio", { name: /^Acme · Work/ })).toBeVisible();
  await expect(account.getByRole("radio", { name: /^Let the gateway choose/ })).toBeVisible();
  // Nothing is chosen at first: the default model names no account.
  await expect(account.getByRole("radio", { checked: true })).toHaveCount(0);
  await home.click();
  await expect(home).toHaveAttribute("aria-checked", "true");
  await shots("account-step");
  await account.getByRole("button", { name: "Create" }).click();
  await expect(account).toHaveCount(0, { timeout: 30_000 });

  // Stored on the account, with an empty fallback list, and the picture chosen.
  const created = entry(await config(), "second")!;
  expect(created.model).toEqual({ primary: "acme/dev-1@acme:home", fallbacks: [] });
  const kept = String((created.identity as Json | undefined)?.avatar ?? "");
  expect(kept).toMatch(/^data:image\/png;base64,/);
  // The gateway keeps the picture byte for byte, so the creature chosen reads back from it.
  expect(choiceFromPicture(kept)).toEqual({ family: "shellfolk", shell: "turret", color: "sky" });
  // The new bot is selected, on its first, empty task, with the composer ready.
  await expect(botRow("Second")).toHaveAttribute("aria-current", "true", { timeout: 20_000 });
  // Drawn as the creature chosen, read back from the picture the gateway keeps with the bot.
  await expect(botRow("Second").locator('svg.creature[data-family="shellfolk"]')).toBeVisible();
  await expect(botRow("Second").locator("img")).toHaveCount(0);
  const field = page.getByTestId("composer-input");
  await expect(field).toBeVisible({ timeout: 20_000 });

  // Its first run reaches the scripted model with the second account's credential only.
  await field.fill("#text");
  await field.press("Enter");
  await expect
    .poll(async () => (await requestsFor("agent:second:main")).length, { timeout: 60_000 })
    .toBeGreaterThan(0);
  const requests = await requestsFor("agent:second:main");
  expect(requests[0]).toMatchObject({ account: "acme:home", status: 200 });
  expect(requests.every((each) => each.account === "acme:home")).toBe(true);
});

/** Open Settings on Accounts, and the connect component. */
async function connectFromSettings() {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = dialog("Settings");
  await settings.getByRole("button", { name: "Accounts", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "Accounts", level: 3 })).toBeVisible();
  return settings;
}

/**
 * One of Acme's sign-ins, by its label: Acme, a plugin's provider the app has no logo for, is a
 * tile after the gateway's own providers, behind Show more, and its two sign-ins sit behind it.
 */
async function chooseAcme(settings: ReturnType<typeof dialog>, method: RegExp) {
  await settings.getByRole("button", { name: "Show more" }).click();
  await settings.getByRole("button", { name: /^Acme \(scripted\)/ }).click();
  await expect(settings.getByRole("heading", { name: "Acme (scripted)" })).toBeVisible();
  await settings.getByRole("button", { name: method }).click();
}

test("F-474 F-476: a sign-in with a link and a code lands where the screen says it landed, and takes a label", async () => {
  const settings = await connectFromSettings();
  await shots("settings-accounts");
  await settings.getByRole("button", { name: "Connect an account" }).first().click();
  await chooseAcme(settings, /^Acme \(scripted\)/);
  const code = settings.locator(".b-code code");
  await expect(code).toBeVisible({ timeout: 20_000 });
  await expect(settings.getByText(/The code works for 15 minutes\./)).toBeVisible();
  await expect(settings.getByTestId("open-page")).toHaveAttribute(
    "href",
    new RegExp(`^${providerUrl}/`),
  );
  await shots("signin-waiting");
  // The person approves on the provider's page, as account "travel".
  await scripted("/scripted/signin/answer", {
    userCode: await code.textContent(),
    outcome: "approve",
    account: "travel",
  });
  await expect(settings.getByRole("heading", { name: "Connected to Acme" })).toBeVisible({
    timeout: 30_000,
  });
  // The screen says every bot can use it: another bot's refreshed view lists it as inherited.
  await expect(settings.getByTestId("landed")).toHaveText(
    "Every bot can use it: the gateway shows it to other bots as shared.",
  );
  expect(
    (await view("pip", "acme"))?.profiles.find((p) => p.profileId === "acme:travel"),
  ).toMatchObject({ source: "inherited", type: "oauth" });
  // Another Acme account exists: a label is required, and one already used is refused.
  const label = settings.getByRole("textbox", { name: "Label" });
  const done = settings.getByRole("button", { name: "Done" });
  await expect(done).toBeDisabled();
  await label.fill("work");
  await expect(
    settings.getByText("Another Acme account is called Work. Choose a different label."),
  ).toBeVisible();
  await expect(done).toBeDisabled();
  await label.fill("Travel");
  await done.click();
  await expect(
    settings.getByRole("button", { name: /^Acme · Travel, Subscription, / }),
  ).toBeVisible({ timeout: 20_000 });
  expect(((await config()).auth as Json).profiles).toMatchObject({
    "acme:travel": { displayName: "Travel" },
  });
  await page.keyboard.press("Escape");
});

test("F-474: a browser sign-in with the code pasted back lands where the screen says it landed", async () => {
  const settings = await connectFromSettings();
  await settings.getByRole("button", { name: "Connect an account" }).first().click();
  await chooseAcme(settings, /^Acme in the browser \(scripted\)/);
  const paste = settings.getByTestId("paste");
  await expect(paste).toBeVisible({ timeout: 20_000 });
  await expect(paste).toHaveAttribute("type", "password");
  const href = await settings.getByTestId("open-page").getAttribute("href");
  const state = new URL(href!).searchParams.get("state");
  const answered = await scripted<{ code: string }>("/scripted/signin/answer", {
    state,
    outcome: "approve",
    account: "browse",
  });
  await paste.fill(answered.code);
  // Answered while other bots' refreshing reads are out (#1008): main's own read confirms it.
  const reads = readsUnderTheSave(["second", "marlow", "otto", "pip"]);
  let refused: number;
  try {
    await settings.getByRole("button", { name: "Continue" }).click();
    await expect(settings.getByRole("heading", { name: "Connected to Acme" })).toBeVisible({
      timeout: 30_000,
    });
  } finally {
    // Whatever threw above, the reads end here, not in teardown.
    refused = await reads.stop();
  }
  // Said only when known, and then true: another bot's refreshed view lists it as inherited.
  // This check's own read can meet the same refusal, which on 2026.11.11 and later can last minutes
  // (#1292): asked again until the gateway answers. If it never does, only that refusal may stand.
  if ((await landedSaid(settings, refused, /^Every bot can use it/)) !== "unknown") {
    // Answers kept apart from refusals: a later refusal never hides an earlier answer.
    const answers: Array<string | undefined> = [];
    const errors: string[] = [];
    let refusals = 0;
    await expect
      .poll(
        async () =>
          await view("otto", "acme").then(
            (each) => {
              const source = each?.profiles.find((p) => p.profileId === "acme:browse")?.source;
              answers.push(source);
              return source;
            },
            (error: unknown) => {
              if (/superseded/.test(String(error))) refusals += 1;
              else errors.push(String(error));
              return undefined;
            },
          ),
        { timeout: 45_000, intervals: [1_000, 2_000, 4_000, 8_000] },
      )
      .toBe("inherited")
      .catch(() => {
        // Only when every read that completed was refused as superseded.
        expect({ answers, errors }, "otto's view, or only the gateway's lasting refusal").toEqual({
          answers: [],
          errors: [],
        });
        expect(refusals).toBeGreaterThan(0);
        test.info().annotations.push({ type: "#1008", description: "otto's view stayed refused" });
      });
  }
  // The pasted code went to the gateway; the host sent none of it back.
  expect(frames.some((frame) => frame.includes(answered.code))).toBe(false);
  await settings.getByRole("textbox", { name: "Label" }).fill("Browse");
  await settings.getByRole("button", { name: "Done" }).click();
  await expect(settings.getByRole("button", { name: /^Acme · Browse/ })).toBeVisible({
    timeout: 20_000,
  });
  await page.keyboard.press("Escape");
});

test("F-474: a sign-in that is refused says so, and what the gateway now has", async () => {
  const settings = await connectFromSettings();
  await settings.getByRole("button", { name: "Connect an account" }).first().click();
  await chooseAcme(settings, /^Acme \(scripted\)/);
  const code = settings.locator(".b-code code");
  await expect(code).toBeVisible({ timeout: 20_000 });
  await scripted("/scripted/signin/answer", {
    userCode: await code.textContent(),
    outcome: "refuse",
    account: "nope",
  });
  await expect(settings.getByRole("heading", { name: "Couldn't connect" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(settings.getByText(/refused the sign-in/)).toBeVisible();
  await expect(settings.getByTestId("reread")).toHaveText(
    "Clawtrate checked the gateway's accounts: no new Acme account.",
    { timeout: 20_000 },
  );
  expect((await view("main", "acme"))?.profiles.some((p) => p.profileId === "acme:nope")).toBe(
    false,
  );
  await page.keyboard.press("Escape");
});

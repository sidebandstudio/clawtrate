// Connecting a Google account in Settings › Connections and taking it away (#4249), on an engine
// of the check's own, with Google and the browser played by a stand-in on this computer. The
// section shows with no account yet; the sign-in is cancelled once, then made; the account opens
// with every bot off; Disconnect while Google can't be reached keeps the way to finish, which then
// does; and the account signs in again. Then with a bot at work while the browser is open, and with
// the engine restarted under it. Then an account saved before a restart without Google sign-in is
// turned off and disconnected there. No real account is used and nothing leaves this computer.

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, test, type Page } from "@playwright/test";
import { googleHost } from "../apps/desktop/src/host/google.ts";
import type { OwnerCalls } from "../apps/desktop/src/host/phone-wifi.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { googleCommands, isGoogleCommand } from "../apps/desktop/src/main/google-commands.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import { ScriptedAgent, type ScriptStep } from "../packages/agents/src/index.ts";
import type { BridgeSession } from "../packages/core/src/index.ts";
import type { EngineClient } from "../packages/engine-client/src/index.ts";
import type { GoogleOptions } from "../packages/engine/src/connections/accounts.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import { googleServer } from "../packages/engine/test/google-server.ts";
import { settingsPage } from "./settings-page.ts";

const DESK = "desk@example.com";

/** A bot at work: something new in the record every tenth of a second, for a minute. */
const working = () =>
  new ScriptedAgent({
    clock: { sleep: (ms) => sleep(ms) },
    turns: [
      Array.from({ length: 600 }, (_, at): ScriptStep[] => [
        { type: "say", pieces: [`Shelf ${at + 1} is sorted.`] },
        { type: "pause", ms: 100 },
      ]).flat(),
    ],
  });

type Owner = OwnerCalls & Pick<EngineClient, "command" | "bot">;

/**
 * The app's page on an engine of the check's own, open at Settings › Connections. `first` runs
 * before the page opens: a first bot made while Settings is open would take the page to that bot.
 */
async function connections(page: Page, first: (owner: Owner) => Promise<void> = async () => {}) {
  const errors: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), "connect-google-"));
  const remote = await googleServer();
  remote.fake.address = DESK;
  const ownerSecret = randomBytes(48).toString("base64url");
  const home = join(dir, "engine");
  const start = (google: Partial<GoogleOptions> = {}) =>
    startEngine({
      home,
      ownerSecret,
      env: {},
      google: { ...remote.google, groups: ["mail", "calendar"], ...google },
      agents: new Map([["codex", working()]]),
    });
  let engine = await start();
  let runtime: EngineHostRuntime | undefined;
  let web: ReturnType<typeof startWebHost> | undefined;
  const close = async () => {
    await web?.close().catch(() => {});
    await runtime?.stop().catch(() => {});
    await engine.close();
    await remote.close();
    rmSync(dir, { recursive: true, force: true });
  };
  /** Where the browser was sent, for the check to go on from there as the person would. */
  const opened: string[] = [];
  try {
    const started = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: { port: engine.port, ownerSecret, engineId: engine.engineId, dropped() {} },
    })) as EngineHostRuntime;
    runtime = started;
    // The four commands as the desktop app's main process answers them, on the stand-in's browser.
    // The runtime's client also calls the engine as its owner, as the desktop app's does.
    const owner = started.client as typeof started.client & Owner;
    const host = googleHost(owner, {
      testOrigin: remote.browser.testOrigin,
      async open(url) {
        opened.push(url);
      },
    });
    const google = googleCommands({
      host: () => host,
      own: () => started.client.state,
      shown: () => started.client.state,
    });
    started.client.store.subscribe(google.check);
    const token = createAccessToken();
    web = startWebHost({
      runtime: {
        ...started,
        session(policy: Parameters<EngineHostRuntime["session"]>[0]): BridgeSession {
          const session = started.session(policy);
          let open = true;
          return {
            ...session,
            apply: ((pressed: Parameters<BridgeSession["apply"]>[0]) =>
              isGoogleCommand(pressed)
                ? google.answer(pressed, () => open)
                : session.apply(pressed)) as BridgeSession["apply"],
            openTasks: () => session.openTasks(),
            dispose: () => {
              open = false;
              google.check();
              session.dispose();
            },
          };
        },
      },
      staticDir: process.env.CLAWTRATE_E2E_STATIC!,
      host: "127.0.0.1",
      port: 0,
      accessToken: token,
    });
    await new Promise((listening) => web!.server.once("listening", listening));
    const { port } = web.server.address() as AddressInfo;
    page.on("pageerror", (error) => errors.push(error.message));
    await first(owner);
    await page.goto(`http://127.0.0.1:${port}/?token=${token}`);
    await expect(page.getByTestId("bot-list")).toBeVisible();

    await page.keyboard.press("ControlOrMeta+,");
    await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
    await expect(page.getByTestId("connections")).toContainText("No connections yet");
    return {
      errors,
      remote,
      opened,
      owner,
      /**
       * The engine closes and starts again on its record and keychain, with `google` in place of
       * those sign-in settings, and the app goes back to it.
       */
      async restart(google?: Partial<GoogleOptions>) {
        await engine.close();
        engine = await start(google);
        await started.reattach({ port: engine.port, ownerSecret, engineId: engine.engineId });
      },
      /** The engine closed for good, and the grants its record keeps. */
      async grantsKept() {
        await engine.close();
        const record = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
        try {
          return record.prepare("SELECT capability, mode FROM connection_grants").all();
        } finally {
          record.close();
        }
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Connect Google, from Add app, with `groups` chosen. */
async function connect(page: Page, groups: readonly string[]) {
  await page.getByRole("button", { name: "Add app", exact: true }).click();
  await page
    .getByTestId("connections-add")
    .getByRole("button", { name: /^Google/ })
    .click();
  const card = page.getByTestId("connections-sign-in");
  for (const name of groups) await card.getByRole("checkbox", { name }).check();
  return { card, continueGoogle: card.getByRole("button", { name: "Continue with Google" }) };
}

test("#4249: the owner connects a Google account, disconnects it while Google can't be reached, finishes, and signs in again", async ({
  page,
}) => {
  const { errors, remote, opened, owner, close } = await connections(page);
  try {
    const { card, continueGoogle } = await connect(page, ["Gmail", "Calendar"]);

    // Cancelled while the browser is open: back at the choice, and nothing was connected.
    await continueGoogle.click();
    await expect(card).toContainText("Finish signing in with Google in your browser.");
    await expect.poll(() => opened.length).toBe(1);
    await card.getByRole("button", { name: "Cancel" }).click();
    await expect(continueGoogle).toBeVisible();
    expect(owner.state.connections?.accounts).toEqual([]);

    // Finished in the browser: the account's page, every bot off.
    await continueGoogle.click();
    await expect.poll(() => opened.length).toBe(2);
    await remote.browser.open(opened.at(-1)!);
    const account = page.getByTestId("connections-account");
    await expect(account.getByTestId("access-address")).toHaveText(DESK);
    await expect(account.getByTestId("access-said")).toHaveText(
      "Connected. All bot access is off.",
    );
    await expect(card).toHaveCount(0);

    // Disconnected while Google can't be reached: no bot can use it, and it can be finished.
    const { fake } = remote;
    fake.revokeStatus = 0;
    await page.getByRole("button", { name: "Manage Google" }).click();
    await page.getByRole("button", { name: /^Disconnect Google/ }).click();
    const ask = page.getByTestId("connections-disconnect");
    await expect(ask.getByRole("heading")).toHaveText(`Disconnect ${DESK}?`);
    await ask.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(account.getByRole("alert")).toHaveText(
      "Bots can no longer use this account. Google hasn't confirmed removal.",
    );
    const notice = account.getByTestId("access-notice");
    await expect(notice).toContainText("Google may still list Clawtrate");
    fake.revokeStatus = 200;
    await notice.getByRole("button", { name: "Remove", exact: true }).click();
    await ask.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(notice).toContainText("Account disconnected");
    // Google was asked again, about the same sign-in: the one it hadn't answered for.
    expect(fake.revoked).toHaveLength(2);
    expect(new Set(fake.revoked).size).toBe(1);

    // Signed in again: the same account, connected.
    await notice.getByRole("button", { name: "Sign in again" }).click();
    await expect(card.getByRole("heading")).toHaveText(`Sign in to ${DESK} again`);
    await card.getByRole("checkbox", { name: "Calendar" }).check();
    await continueGoogle.click();
    await expect.poll(() => opened.length).toBe(3);
    await remote.browser.open(opened.at(-1)!);
    await expect(account.getByTestId("access-said")).toHaveText(
      "Connected. All bot access is off.",
    );
    await expect
      .poll(() => owner.state.connections!.accounts.map(({ state }) => state))
      .toEqual(["connected"]);

    // Nothing the page was sent names where the browser went, or what came back from it.
    const shown = await page.content();
    for (const secret of [...fake.secrets, remote.browser.testOrigin])
      expect(shown).not.toContain(secret);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("#5827: while Google is being told, the account's page stays as it was, and never says that Google may still list Clawtrate", async ({
  page,
}) => {
  const { errors, remote, opened, owner, close } = await connections(page);
  try {
    const { continueGoogle } = await connect(page, ["Calendar"]);
    await continueGoogle.click();
    await expect.poll(() => opened.length).toBe(1);
    await remote.browser.open(opened.at(-1)!);
    const account = page.getByTestId("connections-account");
    await expect(account.getByTestId("access-said")).toHaveText(
      "Connected. All bot access is off.",
    );

    let answers = () => {};
    const answered = new Promise<void>((done) => (answers = done));
    remote.fake.beforeRevoke = () => answered;
    await page.getByRole("button", { name: "Manage Google" }).click();
    await page.getByRole("button", { name: /^Disconnect Google/ }).click();
    // Whatever stands there, however short, on the way to the end.
    const said = await page.evaluateHandle(() => {
      const seen = { listed: false };
      new MutationObserver(() => {
        seen.listed ||= document.body.innerText.includes("Google may still list Clawtrate");
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
      return seen;
    });
    const ask = page.getByTestId("connections-disconnect");
    await ask.getByRole("button", { name: "Disconnect", exact: true }).click();
    // The engine has ended every bot's access, and says so while Google hasn't answered.
    await expect
      .poll(() => owner.state.connections!.accounts.map(({ revokePending }) => revokePending))
      .toEqual([true]);
    await expect(ask.getByRole("button", { name: "Disconnecting" })).toBeVisible();
    await expect(account.getByTestId("access-notice")).toHaveCount(0);
    answers();
    await expect(account.getByTestId("access-notice")).toContainText("Account disconnected");
    expect(await said.evaluate(({ listed }) => listed)).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("#4249: a permission added while a bot works is said as added, and an engine restarted under a sign-in leaves its card saying so", async ({
  page,
}) => {
  let shelves = "";
  const { errors, remote, opened, owner, restart, close } = await connections(
    page,
    async (engine) => {
      const { made } = await engine.command("bot.create", {
        name: "Wren",
        job: "Sorts the shelves.",
        agent: "codex",
        permissions: "full",
      });
      const wren = made[0]!;
      await expect.poll(() => engine.bot(wren)?.status === "ready").toBe(true);
      const task = await engine.command("task.create", { botId: wren, title: "Shelves" });
      shelves = task.made[0]!;
    },
  );
  try {
    const { continueGoogle } = await connect(page, ["Gmail"]);
    await continueGoogle.click();
    await expect.poll(() => opened.length).toBe(1);
    await remote.browser.open(opened.at(-1)!);
    const account = page.getByTestId("connections-account");
    const said = account.getByTestId("access-said");
    await expect(said).toHaveText("Connected. All bot access is off.");

    // A bot is at work: the engine's list moves on all the while the browser is open.
    await owner.command("message.send", { taskId: shelves, text: "Please sort the shelves." });
    const reviewed = () => owner.state.connections?.reviewed ?? 0;

    const card = page.getByTestId("connections-sign-in");
    const add = account.getByRole("button", { name: "Add permission, Read calendar" });
    await add.click();
    const pressed = reviewed();
    await continueGoogle.click();
    await expect.poll(() => opened.length).toBe(2);
    await expect.poll(reviewed).toBeGreaterThan(pressed + 2);
    await remote.browser.open(opened.at(-1)!);
    // The first thing it says, and all it says: never that the permission wasn't added.
    await expect(said).toHaveText(/./);
    expect(await said.textContent()).toBe(
      "Calendar added. Bots can't use it until you turn it on.",
    );
    await expect(account.getByRole("switch", { name: "Read calendar" })).toBeVisible();

    // The engine restarts while the browser is open: the card stays, and says how it ended.
    await page.getByRole("button", { name: "Manage Google" }).click();
    await page.getByRole("button", { name: "Sign in again" }).click();
    await expect(said).toHaveCount(0);
    await continueGoogle.click();
    await expect.poll(() => opened.length).toBe(3);
    await restart();
    const ended = card.getByTestId("sign-in-ended");
    await expect(ended).toHaveText("Google sign-in didn't finish. Try again in a moment.");
    await expect(account.getByTestId("access-address")).toHaveText(DESK);
    await expect(ended).toBeVisible();
    // The browser's return after that is taken by nothing; trying again works.
    await remote.browser.open(opened.at(-1)!).catch(() => {});
    await card.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => opened.length).toBe(4);
    await remote.browser.open(opened.at(-1)!);
    await expect(said).toHaveText("Connected. All bot access is off.");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("#3683: once sign-in is off, a saved account's access still goes off and the account is disconnected, with nothing offered to connect or allow", async ({
  page,
}) => {
  const { errors, remote, opened, owner, restart, grantsKept, close } = await connections(
    page,
    async (engine) => {
      const { made } = await engine.command("bot.create", {
        name: "Wren",
        job: "Sorts the shelves.",
        agent: "codex",
        permissions: "full",
      });
      await expect.poll(() => engine.bot(made[0]!)?.status === "ready").toBe(true);
    },
  );
  try {
    const { fake, google } = remote;
    const { continueGoogle } = await connect(page, ["Gmail"]);
    await continueGoogle.click();
    await expect.poll(() => opened.length).toBe(1);
    await remote.browser.open(opened.at(-1)!);
    const account = page.getByTestId("connections-account");
    const gmail = account.getByRole("switch", { name: "Read Gmail" });
    const drafts = account.getByRole("switch", { name: "Save drafts" });
    const add = account.getByRole("button", { name: /^Add permission/ });
    for (const ability of [gmail, drafts]) {
      await ability.click();
      await expect(ability).toHaveAttribute("aria-checked", "true");
      await expect(ability).not.toHaveAttribute("aria-busy");
    }
    await expect(add).toHaveCount(1);
    const saved = () => owner.state.connections?.accounts[0];
    const { id } = saved()!;

    // The same record and keychain, in a build without Google sign-in.
    await restart({ clientId: "", groups: [] });
    const off = "Google is off in this version. Bots can't use this account.";
    await expect(account.getByTestId("access-off")).toHaveText(off);
    await expect(account.getByTestId("access-address")).toHaveText(DESK);
    // What was allowed shows as it is, and nothing more can be: not on the page, nor under "…".
    for (const ability of [gmail, drafts])
      await expect(ability).toHaveAttribute("aria-checked", "true");
    await expect(add).toHaveCount(0);
    await expect(account.getByRole("switch", { name: "Read calendar" })).toHaveCount(0);
    const manage = page.getByRole("button", { name: "Manage Google" });
    await manage.click();
    const more = page.getByTestId("connections-more");
    const disconnect = more.getByRole("button", { name: /^Disconnect Google/ });
    await expect(disconnect).toBeVisible();
    await expect(more.getByRole("button", { name: "Sign in again" })).toHaveCount(0);
    await expect(more.getByRole("button", { name: "Add another account" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(more).toHaveCount(0);

    // Nor on the list.
    const back = page.getByRole("button", { name: "Back to Connections" });
    const addApp = page.getByRole("button", { name: "Add app", exact: true });
    const row = page.getByTestId("connections").getByRole("button").filter({ hasText: DESK });
    await back.click();
    await expect(row).toContainText(off);
    await expect(addApp).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Set up a task", exact: true })).toHaveCount(0);
    await row.click();

    // Off goes, and can't come back on.
    await gmail.click();
    await expect(gmail).toHaveAttribute("aria-checked", "false");
    await expect(gmail).not.toHaveAttribute("aria-busy");
    await expect(gmail).toBeDisabled();
    await expect(drafts).toHaveAttribute("aria-checked", "true");

    // Disconnect asks, and Cancel changes nothing.
    await manage.click();
    await disconnect.click();
    const ask = page.getByTestId("connections-disconnect");
    await expect(ask.getByRole("heading")).toHaveText(`Disconnect ${DESK}?`);
    await ask.getByRole("button", { name: "Cancel" }).click();
    await expect(ask).toHaveCount(0);
    await expect(drafts).toHaveAttribute("aria-checked", "true");
    expect(saved()).toMatchObject({ state: "connected", bots: [{ allowed: ["draft"] }] });
    expect(await google.keychain.get(id)).toBeDefined();
    expect(fake.revoked).toEqual([]);

    // Asked again, and answered: Google is told once, and nothing of the account's is kept.
    await manage.click();
    await disconnect.click();
    await expect(ask.getByRole("heading")).toHaveText(`Disconnect ${DESK}?`);
    await ask.getByRole("button", { name: "Disconnect", exact: true }).click();
    const notice = account.getByTestId("access-notice");
    await expect(notice).toContainText("Account disconnected");
    await expect(account.getByRole("alert")).toHaveCount(0);
    expect(saved()).toMatchObject({ id, state: "disconnected", bots: [] });
    expect(fake.revoked).toHaveLength(1);
    expect(await google.keychain.get(id)).toBeUndefined();

    // No way to sign in again: nothing beside it, no "…" left to open, and none on the list.
    await expect(notice.getByRole("button")).toHaveCount(0);
    await expect(account.getByRole("switch")).toHaveCount(0);
    await expect(manage).toHaveCount(0);
    await back.click();
    await expect(row).toContainText("Disconnected");
    await expect(addApp).toHaveCount(0);
    expect(opened).toHaveLength(1);
    expect(errors).toEqual([]);
    expect(await grantsKept()).toEqual([]);
  } finally {
    await close();
  }
});

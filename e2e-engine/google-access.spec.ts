// Settings › App access on an engine of the check's own (#3635), with Google played by a stand-in
// on this computer: two accounts and two bots. Every bot starts off; Wren is allowed to read the
// calendar on one account and Moss is not; both try, and today's attempts show one allowed and one
// refused. Turning Wren's access off names Wren first, and Wren is refused after. Disconnecting
// takes every bot's access at once. The other account, whose identity was never confirmed, offers
// no access at all. No real account is used and nothing leaves this computer.

import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { signInGoogle } from "../apps/desktop/src/host/google.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "../packages/agents/src/index.ts";
import { createEngineClient, type EngineSocket } from "../packages/engine-client/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import type { ConnectionAccess } from "../packages/engine/src/wire/frames.ts";
import { googleServer } from "../packages/engine/test/google-server.ts";
import { settingsPage } from "./settings-page.ts";

const DESK = "desk@example.com";
const CLUB = "club@example.com";

/** A bot told to read the desk calendar tries to, by the engine's own tool. */
function readsCalendar(): AgentAdapter {
  const probe = new ScriptedAgent({ turns: [] });
  return {
    kind: "scripted",
    capabilities: () => probe.capabilities(),
    async openSession(input) {
      const script: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns: script }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          script.push([
            { type: "tool", id: "calendar", tool: "read_calendar", input: { account: DESK } },
            { type: "say", pieces: ["I looked."] },
          ]);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
}

test("#3635: the owner allows one bot one ability, sees today's attempts, turns it off and disconnects, turning off naming who loses access", async ({
  page,
}) => {
  const errors: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), "google-access-"));
  const home = join(dir, "engine");
  const remote = await googleServer();
  const ownerSecret = randomBytes(48).toString("base64url");
  let owner = createEngineClient({
    credential: ownerSecret,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  let engine: Awaited<ReturnType<typeof startEngine>> | undefined;
  let runtime: EngineHostRuntime | undefined;
  let web: ReturnType<typeof startWebHost> | undefined;
  /** The engine on this home, the stand-in's keychain kept, and the owner connected to it. */
  const open = async () => {
    engine = await startEngine({
      home,
      ownerSecret,
      env: {},
      google: remote.google,
      agents: new Map([
        ["codex", readsCalendar()],
        ["claude", readsCalendar()],
      ]),
    });
    await owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
    await expect.poll(() => owner.state.connection.status).toBe("connected");
  };
  try {
    await open();

    // Two accounts signed in on the stand-in, each its own Google identity. Desk goes last: the
    // stand-in answers only the latest sign-in's token.
    for (const address of [CLUB, DESK]) {
      remote.fake.address = address;
      remote.fake.subject = randomUUID();
      const signedIn = await signInGoogle(
        owner,
        { kind: "connection.connect", groups: ["mail", "calendar"] },
        { remote: false },
        new AbortController().signal,
        remote.browser,
      );
      expect(signedIn.kind).toBe("connected");
    }
    // Club stands for an account the engine never confirmed, as one connected before it checked:
    // the engine is closed, its identity taken off the record, and the engine started again.
    owner.stop();
    await engine!.close();
    const record = new DatabaseSync(join(home, "record.sqlite"));
    try {
      record.prepare("UPDATE connections SET subject_key = NULL WHERE address = ?").run(CLUB);
    } finally {
      record.close();
    }
    owner = createEngineClient({
      credential: ownerSecret,
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    await open();
    await expect
      .poll(() =>
        Object.fromEntries(
          owner.state.connections?.accounts.map(({ address, confirmed }) => [address, confirmed]) ??
            [],
        ),
      )
      .toEqual({ [CLUB]: false, [DESK]: true });
    const made: string[] = [];
    for (const name of ["Wren", "Moss"]) {
      const { made: ids } = await owner.command("bot.create", {
        name,
        job: "Keeps the week in order.",
        agent: "codex",
      });
      made.push(ids[0]!);
    }
    const [wren, moss] = made as [string, string];
    for (const id of made) await expect.poll(() => owner.bot(id)?.status === "ready").toBe(true);
    const desk = owner.state.connections!.accounts.find((each) => each.address === DESK)!.id;

    runtime = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: { port: engine!.port, ownerSecret, engineId: engine!.engineId, dropped() {} },
    })) as EngineHostRuntime;
    const token = createAccessToken();
    web = startWebHost({
      runtime,
      staticDir: process.env.CLAWTRATE_E2E_STATIC!,
      host: "127.0.0.1",
      port: 0,
      accessToken: token,
    });
    await new Promise((listening) => web!.server.once("listening", listening));
    const { port } = web.server.address() as AddressInfo;
    // The page's day ends two minutes after it opens: what Today shows goes with it (#3881 review).
    const lateToday = new Date();
    lateToday.setHours(23, 58, 0, 0);
    await page.clock.install({ time: lateToday });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/?token=${token}`);
    await expect(
      page.getByTestId("bot-list").getByRole("button", { name: "Wren", exact: true }),
    ).toBeVisible();

    const settings = settingsPage(page);
    await page.keyboard.press("ControlOrMeta+,");
    await settings.getByRole("button", { name: "App access", exact: true }).click();
    const access = page.getByTestId("app-access");
    await expect(access.getByRole("combobox", { name: "Account" })).toHaveValue(desk);
    const pick = (name: string) =>
      access.getByRole("combobox", { name: "Bot" }).selectOption({ label: name });
    const ability = (name: string) => access.getByRole("switch", { name, exact: true });
    const abilities = ["Read Gmail", "Save drafts", "Read calendar"];

    // Every bot starts off on both accounts: a sign-in alone gives nothing.
    for (const name of ["Wren", "Moss"]) {
      await pick(name);
      for (const each of abilities)
        await expect(ability(each)).toHaveAttribute("aria-checked", "false");
      await expect(access.getByTestId("access-bot-line")).toHaveText("All access off");
    }

    // Wren may read the calendar; Moss and the other abilities stay off.
    await pick("Wren");
    await ability("Read calendar").click();
    await expect(ability("Read calendar")).toHaveAttribute("aria-checked", "true");
    await expect(access.getByTestId("access-bot-line")).toHaveText("1 allowed · Sending off");
    for (const each of ["Read Gmail", "Save drafts"])
      await expect(ability(each)).toHaveAttribute("aria-checked", "false");
    await pick("Moss");
    for (const each of abilities)
      await expect(ability(each)).toHaveAttribute("aria-checked", "false");

    // Each bot tries to read the calendar.
    const attempts = async () =>
      (
        (await owner.read("connection.log", { connectionId: desk })) as {
          entries: ConnectionAccess[];
        }
      ).entries;
    const tries = async (botId: string, count: number) => {
      const { made: task } = await owner.command("task.create", { botId, title: "This week" });
      await owner.command("message.send", { taskId: task[0]!, text: "What is on this week?" });
      await expect
        .poll(async () => (await attempts()).filter((e) => e.outcome !== "pending").length)
        .toBe(count);
    };
    await tries(wren, 1);
    await tries(moss, 2);
    expect((await attempts()).map(({ botId, outcome }) => [botId, outcome])).toEqual([
      [moss, "blocked"],
      [wren, "ok"],
    ]);

    // Today's attempts, newest first, by bot and ability, with no content.
    await access.getByRole("tab", { name: /^Today/ }).click();
    const today = access.getByTestId("access-today").getByRole("listitem");
    await expect(today).toHaveCount(2);
    await expect(today.nth(0)).toContainText("Read calendar");
    await expect(today.nth(0)).toContainText("Moss");
    await expect(today.nth(0)).toContainText("Refused");
    await expect(today.nth(1)).toContainText("Wren");
    await expect(today.nth(1)).toContainText("Allowed");
    await expect(access.getByRole("tab", { name: "Today · 2" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // The arrow keys move between the tabs, and focus with them.
    await access.getByRole("tab", { name: "Access" }).click();
    await access.getByRole("tab", { name: "Access" }).press("ArrowRight");
    await expect(access.getByRole("tab", { name: /^Today/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(access.getByRole("tab", { name: /^Today/ })).toBeFocused();
    // Today reads its attempts again as it opens: wait for them before the day turns.
    await expect(today).toHaveCount(2);
    // Past midnight here, yesterday's attempts leave Today, though nothing was read again.
    await page.clock.fastForward("03:00");
    await expect(today).toHaveCount(0);
    expect(errors).toEqual([]);

    // Turning Wren's access off asks first, naming Wren, then Wren is refused.
    await access.getByRole("tab", { name: "Access" }).click();
    await pick("Wren");
    await ability("Read calendar").click();
    const ask = access.getByTestId("access-confirm");
    await expect(ask.getByRole("heading")).toHaveText("Turn off Read calendar for Wren?");
    await expect(ask).toContainText(`Wren loses access to reading the calendar on ${DESK}.`);
    await expect(ability("Read calendar")).toHaveAttribute("aria-checked", "true");
    await ask.getByRole("button", { name: "Turn off" }).click();
    await expect(ability("Read calendar")).toHaveAttribute("aria-checked", "false");
    await expect(ask).toHaveCount(0);
    await tries(wren, 3);
    expect((await attempts())[0]).toMatchObject({ botId: wren, outcome: "blocked" });

    // An Allow set before the bot's setup changed is refused at use: it shows off, asking to be
    // turned on again, and turning it on makes it current.
    await pick("Moss");
    await ability("Read Gmail").click();
    await expect(ability("Read Gmail")).toHaveAttribute("aria-checked", "true");
    await owner.command("bot.update", { botId: moss, agent: "claude" });
    await expect(ability("Read Gmail")).toHaveAttribute("aria-checked", "false");
    await expect(access.getByTestId("access-bot-line")).toHaveText("1 to turn on again");
    await expect(
      access.getByText("Turned off when Moss's setup changed. Turn it on to allow it again."),
    ).toBeVisible();
    const grant = () => owner.state.connections!.accounts.find((each) => each.id === desk)!;
    const mossOf = () => grant().bots.find((each) => each.botId === moss);
    expect(mossOf()).toEqual({ botId: moss, allowed: [], renew: ["read"], stored: true });
    const mossHolds = () => mossOf()?.stored === true;
    // Only a stale Allow: nobody loses access, so Remove takes it at once, asking nothing.
    await access.getByRole("button", { name: "Remove Moss's access" }).click();
    await expect(ask).toHaveCount(0);
    await expect.poll(mossHolds).toBe(false);
    const remove = access.getByRole("button", { name: "Remove Moss's access" });
    await expect(remove).toBeDisabled();
    // Remove takes every grant Moss has here, an Ask included, and names only what's allowed now.
    await owner.command("grant.set", {
      connectionId: desk,
      botId: moss,
      capability: "draft",
      mode: "ask",
      reviewed: owner.state.connections!.reviewed,
    });
    await expect.poll(mossOf).toEqual({ botId: moss, allowed: [], renew: [], stored: true });
    // The page has the Ask before the next press: Remove has something to take again.
    await expect(remove).toBeEnabled();
    await ability("Read calendar").click();
    await expect(ability("Read calendar")).toHaveAttribute("aria-checked", "true");
    await remove.click();
    await expect(ask).toContainText("calendar");
    await expect(ask).not.toContainText("Gmail");
    await ask.getByRole("button", { name: "Remove access" }).click();
    await expect.poll(mossHolds).toBe(false);
    await expect(ability("Read calendar")).toHaveAttribute("aria-checked", "false");
    await expect(access.getByTestId("access-bot-line")).not.toHaveText(/to turn on again/);
    // The bot's settings are written after the change; until then the engine takes no new Allow.
    await expect(async () => {
      if ((await ability("Read Gmail").getAttribute("aria-checked")) === "false")
        await ability("Read Gmail").click();
      await expect(ability("Read Gmail")).toHaveAttribute("aria-checked", "true", {
        timeout: 1000,
      });
    }).toPass();
    await expect(access.getByTestId("access-bot-line")).toHaveText("1 allowed · Sending off");
    expect(mossOf()).toEqual({ botId: moss, allowed: ["read"], renew: [], stored: true });

    // Disconnecting takes every bot's access at once, and names none.
    await access.getByRole("button", { name: "Disconnect account" }).click();
    await expect(ask.getByRole("heading")).toHaveText(`Disconnect ${DESK}?`);
    await expect(ask).toContainText(`No bot can use ${DESK} until it's signed in again.`);
    await expect(ask).not.toContainText("Moss");
    await ask.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(access.getByTestId("access-notice")).toContainText("Account disconnected");
    await expect(access.getByRole("switch")).toHaveCount(0);
    expect(remote.fake.revocations).toBe(1);

    // The account never confirmed offers no access at all.
    await access.getByRole("combobox", { name: "Account" }).selectOption({ label: CLUB });
    await expect(access.getByTestId("access-notice")).toContainText(
      "Waiting to confirm this account",
    );
    await expect(access.getByTestId("access-account-state")).toHaveText("Waiting to confirm");
    await expect(access.getByRole("switch")).toHaveCount(0);
    await expect(access.getByRole("button", { name: "Disconnect account" })).toBeVisible();
  } finally {
    owner.stop();
    await web?.close().catch(() => {});
    await runtime?.stop().catch(() => {});
    await engine?.close();
    await remote.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * One confirmed account on an engine of the test's own, 35 bots (more than the app lists), and
 * Settings › App access open on the page. `close` stops it all and opens the record to read.
 */
async function crowdedDesk(page: Page, count = 35) {
  const errors: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), "google-access-"));
  const home = join(dir, "engine");
  const remote = await googleServer();
  const ownerSecret = randomBytes(48).toString("base64url");
  const owner = createEngineClient({
    credential: ownerSecret,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  let engine: Awaited<ReturnType<typeof startEngine>> | undefined;
  let runtime: EngineHostRuntime | undefined;
  let web: ReturnType<typeof startWebHost> | undefined;
  const stop = async () => {
    owner.stop();
    await web?.close().catch(() => {});
    web = undefined;
    await runtime?.stop().catch(() => {});
    runtime = undefined;
    await engine?.close();
    engine = undefined;
  };
  const remove = async () => {
    await stop();
    await remote.close();
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    engine = await startEngine({
      home,
      ownerSecret,
      env: {},
      google: remote.google,
      agents: new Map([["codex", readsCalendar()]]),
    });
    await owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
    await expect.poll(() => owner.state.connection.status).toBe("connected");
    /** Another account signed in on the stand-in, its own Google identity. */
    const signIn = async (address: string) => {
      remote.fake.address = address;
      remote.fake.subject = randomUUID();
      const signedIn = await signInGoogle(
        owner,
        { kind: "connection.connect", groups: ["mail", "calendar"] },
        { remote: false },
        new AbortController().signal,
        remote.browser,
      );
      expect(signedIn.kind).toBe("connected");
    };
    await signIn(DESK);
    const desk = owner.state.connections!.accounts[0]!.id;
    const names = Array.from({ length: count }, (_, at) => `Ledger ${at + 1}`);
    const made: string[] = [];
    for (const name of names) {
      const { made: ids } = await owner.command("bot.create", {
        name,
        job: "Keeps the week in order.",
        agent: "codex",
      });
      made.push(ids[0]!);
    }
    for (const id of made) await expect.poll(() => owner.bot(id)?.status === "ready").toBe(true);

    runtime = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: { port: engine.port, ownerSecret, engineId: engine.engineId, dropped() {} },
    })) as EngineHostRuntime;
    const token = createAccessToken();
    web = startWebHost({
      runtime,
      staticDir: process.env.CLAWTRATE_E2E_STATIC!,
      host: "127.0.0.1",
      port: 0,
      accessToken: token,
    });
    await new Promise((listening) => web!.server.once("listening", listening));
    const { port } = web.server.address() as AddressInfo;
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/?token=${token}`);
    // The window is ready once it lists the bots: a shortcut pressed before its first state is lost.
    await expect(
      page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${names[0]}(,|$)`) }),
    ).toBeVisible();
    await page.keyboard.press("ControlOrMeta+,");
    await settingsPage(page).getByRole("button", { name: "App access", exact: true }).click();
    const access = page.getByTestId("app-access");
    await expect(access.getByRole("combobox", { name: "Account" })).toHaveValue(desk);
    const listed = await access
      .getByRole("combobox", { name: "Bot" })
      .locator("option")
      .evaluateAll((rows) => rows.map((each) => (each as HTMLOptionElement).value));
    const set = async (botId: string, capability: string, mode: string) => {
      const { sequence } = await owner.command("grant.set", {
        connectionId: desk,
        botId,
        capability,
        mode,
        reviewed: owner.state.connections!.reviewed,
      });
      await expect.poll(() => owner.state.connections!.reviewed).toBeGreaterThanOrEqual(sequence);
    };
    const pick = (botId: string) =>
      access
        .getByRole("combobox", { name: "Bot" })
        .selectOption({ label: names[made.indexOf(botId)]! });
    /** Everything stopped, and the record opened to read what it keeps. */
    const close = async () => {
      await stop();
      return new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
    };
    return {
      errors,
      desk,
      names,
      made,
      listed,
      access,
      set,
      pick,
      close,
      remove,
      owner,
      signIn,
      remote,
      runtime: runtime!,
      port: engine.port,
      ownerSecret,
      engineId: engine.engineId,
      /** The engine stops, as one shut down while the window is open. */
      halt: async () => {
        await engine?.close();
        engine = undefined;
      },
    };
  } catch (error) {
    await remove();
    throw error;
  }
}

test("#3881 review: Remove takes every grant a bot holds, however many other bots hold grants on the account", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const desk = await crowdedDesk(page);
  try {
    const { access, names, made, listed, set, pick } = desk;
    const ask = access.getByTestId("access-confirm");
    // The engine keeps grants in bot id order: 32 bots ahead of the one shown hold three Asks each.
    const sorted = [...made].sort();
    const target = sorted.slice(32).find((id) => listed.includes(id))!;
    expect(target).toBeDefined();
    for (const id of sorted.slice(0, 32))
      for (const capability of ["calendar-read", "draft", "read"]) await set(id, capability, "ask");
    await set(target, "calendar-read", "ask");
    await set(target, "read", "allow");
    const name = names[made.indexOf(target)]!;
    await pick(target);
    const ability = (label: string) => access.getByRole("switch", { name: label, exact: true });
    await expect(ability("Read Gmail")).toHaveAttribute("aria-checked", "true");
    await expect(ability("Read calendar")).toHaveAttribute("aria-checked", "false");

    // Remove names only what is allowed now, and takes the Ask with it.
    const remove = access.getByRole("button", { name: `Remove ${name}'s access` });
    await expect(remove).toBeEnabled();
    await remove.click();
    await expect(ask).toContainText("Gmail");
    await expect(ask).not.toContainText("calendar");
    await ask.getByRole("button", { name: "Remove access" }).click();
    await expect(ability("Read Gmail")).toHaveAttribute("aria-checked", "false");
    await expect(remove).toBeDisabled();
    expect(desk.errors).toEqual([]);

    // As the record keeps it: none of that bot's grants is left, and every other bot keeps its own.
    const record = await desk.close();
    try {
      const rows = (botId: string) =>
        record
          .prepare("SELECT capability FROM connection_grants WHERE bot_id = ? ORDER BY capability")
          .all(botId)
          .map((row) => row.capability);
      expect(rows(target)).toEqual([]);
      for (const id of sorted.slice(0, 32))
        expect(rows(id)).toEqual(["calendar-read", "draft", "read"]);
    } finally {
      record.close();
    }
  } finally {
    await desk.remove();
  }
});

test("#3881 review: Disconnect takes every bot's access on the account at once, and names none", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const desk = await crowdedDesk(page);
  try {
    const { access, made, set } = desk;
    const ask = access.getByTestId("access-confirm");
    for (const id of made) await set(id, "read", "allow");

    await access.getByRole("button", { name: "Disconnect account" }).click();
    await expect(ask.getByRole("heading")).toHaveText(`Disconnect ${DESK}?`);
    await expect(ask).toContainText(`No bot can use ${DESK} until it's signed in again.`);
    await expect(ask).not.toContainText("Ledger");
    await ask.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(access.getByTestId("access-notice")).toContainText("Account disconnected");
    expect(desk.errors).toEqual([]);

    const record = await desk.close();
    try {
      expect(record.prepare("SELECT COUNT(*) AS n FROM connection_grants").get()).toEqual({ n: 0 });
    } finally {
      record.close();
    }
  } finally {
    await desk.remove();
  }
});

test("#3881 review: an open Disconnect question goes, sending nothing, once its account is no longer listed", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const desk = await crowdedDesk(page, 1);
  try {
    const { access, owner, signIn } = desk;
    for (let at = 1; at < 32; at++) await signIn(`stand-in-${at}@example.com`);
    const picker = access.getByRole("combobox", { name: "Account" });
    await expect(picker.locator("option")).toHaveCount(32);
    const old = owner.state.connections!.accounts.at(-1)!;
    await picker.selectOption(old.id);
    await access.getByRole("button", { name: "Disconnect account" }).click();
    const ask = access.getByTestId("access-confirm");
    await expect(ask.getByRole("heading")).toHaveText(`Disconnect ${old.address}?`);
    // More accounts signed in elsewhere push it off the list, which keeps the first by id.
    for (let at = 32; at < 40; at++) {
      await signIn(`stand-in-${at}@example.com`);
      if (!owner.state.connections!.accounts.some((each) => each.id === old.id)) break;
    }
    expect(owner.state.connections!.accounts.some((each) => each.id === old.id)).toBe(false);
    const shown = owner.state.connections!.accounts[0]!;
    await expect(picker).toHaveValue(shown.id);
    // The question was about that account alone: it goes, and the account now shown stays.
    await expect(ask).toHaveCount(0);
    expect(owner.state.connections!.accounts.find((each) => each.id === shown.id)?.state).toBe(
      "connected",
    );
    expect(desk.errors).toEqual([]);
  } finally {
    await desk.remove();
  }
});

test("#3881 review: Remove for an account no longer listed says nothing changed, never to update a current engine", async ({
  page,
}) => {
  test.setTimeout(120_000);
  // The page's view of the state can be held, as a window that hasn't heard yet.
  await page.addInitScript(() => {
    const control = { hold: false, held: 0 };
    Object.assign(window, { control });
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (!new URL(url).pathname.endsWith("/bridge")) return;
        this.addEventListener(
          "message",
          (event) => {
            if (!control.hold) return;
            const { type } = JSON.parse(String(event.data)) as { type: string };
            if (type !== "state" && type !== "patch") return;
            control.held++;
            event.stopImmediatePropagation();
          },
          true,
        );
      }
    };
  });
  const desk = await crowdedDesk(page, 1);
  try {
    const { access, owner, signIn, made } = desk;
    for (let at = 1; at < 32; at++) await signIn(`stand-in-${at}@example.com`);
    const picker = access.getByRole("combobox", { name: "Account" });
    await expect(picker.locator("option")).toHaveCount(32);
    const old = owner.state.connections!.accounts.at(-1)!;
    await picker.selectOption(old.id);
    await owner.command("grant.set", {
      connectionId: old.id,
      botId: made[0]!,
      capability: "read",
      mode: "allow",
      reviewed: owner.state.connections!.reviewed,
    });
    const gmail = access.getByRole("switch", { name: "Read Gmail", exact: true });
    await expect(gmail).toHaveAttribute("aria-checked", "true");
    await access.getByRole("button", { name: "Remove Ledger 1's access" }).click();
    await page.evaluate(() => {
      (window as unknown as { control: { hold: boolean } }).control.hold = true;
    });
    for (let at = 32; at < 40; at++) {
      await signIn(`stand-in-${at}@example.com`);
      if (!owner.state.connections!.accounts.some((each) => each.id === old.id)) break;
    }
    expect(owner.state.connections!.accounts.some((each) => each.id === old.id)).toBe(false);
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { control: { held: number } }).control.held),
      )
      .toBeGreaterThan(0);
    await access
      .getByTestId("access-confirm")
      .getByRole("button", { name: "Remove access" })
      .click();
    const alert = access.getByRole("alert");
    await expect(alert).toHaveText("Nothing changed. That account isn't shown here anymore.");
  } finally {
    await desk.remove();
  }
});

/** The access commands the page sends, in order, as its socket carries them. */
function accessCommands(page: Page) {
  const commands: { type: string; connectionId?: string }[] = [];
  page.on("websocket", (socket) => {
    if (!new URL(socket.url()).pathname.endsWith("/bridge")) return;
    socket.on("framesent", ({ payload }) => {
      const { command } = JSON.parse(String(payload)) as {
        command?: { type: string; connectionId?: string };
      };
      if (
        command &&
        ["setGoogleAccess", "removeGoogleAccess", "disconnectGoogle"].includes(command.type)
      )
        commands.push(command);
    });
  });
  return commands;
}

for (const status of [200, 500]) {
  test(`#3881 review: while a Disconnect is under way (HTTP ${status}) no other is asked, and its answer is its account's alone`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const commands = accessCommands(page);
    const desk = await crowdedDesk(page, 1);
    const gate = Promise.withResolvers<void>();
    try {
      const { access, owner, signIn, remote } = desk;
      await signIn(CLUB);
      const club = owner.state.connections!.accounts.find(({ address }) => address === CLUB)!;
      const picker = access.getByRole("combobox", { name: "Account" });
      const ask = access.getByTestId("access-confirm");
      const disconnect = access.getByRole("button", { name: "Disconnect account" });
      await expect(picker).toHaveValue(desk.desk);
      remote.fake.revokeStatus = status;
      remote.fake.beforeRevoke = () => gate.promise;
      await disconnect.click();
      await ask.getByRole("button", { name: "Disconnect", exact: true }).click();
      await expect.poll(() => remote.fake.revocations).toBe(1);
      // Another account shown meanwhile: nothing else can be asked until this one answers.
      await picker.selectOption(club.id);
      await expect(disconnect).toBeDisabled();
      gate.resolve();
      await expect
        .poll(() => owner.state.connections!.accounts.find(({ id }) => id === desk.desk)?.state)
        .toBe(status === 200 ? "disconnected" : "needs-reconnect");
      // What it answered stays with its own account: nothing shows on the one shown now.
      await expect(disconnect).toBeEnabled();
      await expect(ask).toHaveCount(0);
      await expect(access.getByRole("alert")).toHaveCount(0);
      expect(owner.state.connections!.accounts.find(({ id }) => id === club.id)?.state).toBe(
        "connected",
      );
      expect(commands.map(({ type, connectionId }) => [type, connectionId])).toEqual([
        ["disconnectGoogle", desk.desk],
      ]);
      // Back on its own account, a refusal is there, whatever state the account is in now.
      await picker.selectOption(desk.desk);
      if (status === 200) await expect(access.getByRole("alert")).toHaveCount(0);
      else {
        await expect(access.getByTestId("access-notice")).toContainText(
          "This account needs to sign in again",
        );
        await expect(access.getByRole("alert")).toHaveText(/\S/);
      }
    } finally {
      gate.resolve();
      await desk.remove();
    }
  });
}

/**
 * The page's socket to its host, able to hold what reaches the page: the state's updates, or the
 * answers to its commands, as a window that hasn't heard yet. `release` lets all of it through.
 */
async function heldBridge(page: Page) {
  await page.addInitScript(() => {
    const held = { patches: false, results: false, waiting: [] as (() => void)[] };
    Object.assign(window, { held });
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (!new URL(url).pathname.endsWith("/bridge")) return;
        this.addEventListener(
          "message",
          (event) => {
            const { type } = JSON.parse(String(event.data)) as { type: string };
            const patch = type === "state" || type === "patch";
            if (!(patch ? held.patches : type === "result" && held.results)) return;
            event.stopImmediatePropagation();
            const { data, origin, lastEventId } = event;
            held.waiting.push(() =>
              this.dispatchEvent(new MessageEvent("message", { data, origin, lastEventId })),
            );
          },
          true,
        );
      }
    };
  });
  type Held = { held: { patches: boolean; results: boolean; waiting: (() => void)[] } };
  return {
    patches: () =>
      page.evaluate(() => {
        (window as unknown as Held).held.patches = true;
      }),
    results: () =>
      page.evaluate(() => {
        (window as unknown as Held).held.results = true;
      }),
    waiting: () => page.evaluate(() => (window as unknown as Held).held.waiting.length),
    release: () =>
      page.evaluate(() => {
        const { held } = window as unknown as Held;
        held.patches = held.results = false;
        for (const send of held.waiting.splice(0)) send();
      }),
  };
}

test("#3881 review: after Disconnect, focus goes to the account picker, also when the updated record comes after the answer", async ({
  page,
}) => {
  const wire = await heldBridge(page);
  const desk = await crowdedDesk(page, 1);
  try {
    const { access } = desk;
    await access.getByRole("button", { name: "Disconnect account" }).click();
    const ask = access.getByTestId("access-confirm");
    // The answer reaches the page before the record it changed.
    await wire.patches();
    await ask.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(ask).toHaveCount(0);
    const picker = access.getByRole("combobox", { name: "Account" });
    await expect(picker).toBeFocused();
    await expect.poll(wire.waiting).toBeGreaterThan(0);
    await wire.release();
    await expect(access.getByTestId("access-notice")).toContainText("Account disconnected");
    await expect(picker).toBeFocused();
  } finally {
    await wire.release().catch(() => {});
    await desk.remove();
  }
});

for (const action of ["Off", "Remove"]) {
  test(`#3881 review: after ${action}, focus goes ${action === "Off" ? "back to its switch" : "to the bot picker"}, also when the updated record comes after the answer`, async ({
    page,
  }) => {
    const wire = await heldBridge(page);
    const desk = await crowdedDesk(page, 1);
    try {
      const { access, made, set } = desk;
      await set(made[0]!, "read", "allow");
      const gmail = access.getByRole("switch", { name: "Read Gmail", exact: true });
      await expect(gmail).toHaveAttribute("aria-checked", "true");
      if (action === "Off") await gmail.click();
      else await access.getByRole("button", { name: "Remove Ledger 1's access" }).click();
      const ask = access.getByTestId("access-confirm");
      // The answer reaches the page before the record it changed.
      await wire.patches();
      await ask
        .getByRole("button", { name: action === "Off" ? "Turn off" : "Remove access" })
        .click();
      await expect(ask).toHaveCount(0);
      const target =
        action === "Off" ? gmail : access.getByRole("combobox", { name: "Bot", exact: true });
      await expect(target).toBeFocused();
      await expect.poll(wire.waiting).toBeGreaterThan(0);
      await wire.release();
      await expect(gmail).toHaveAttribute("aria-checked", "false");
      if (action === "Remove")
        await expect(
          access.getByRole("button", { name: "Remove Ledger 1's access" }),
        ).toBeDisabled();
      await expect(target).toBeFocused();
    } finally {
      await wire.release().catch(() => {});
      await desk.remove();
    }
  });
}

for (const action of ["Off", "Remove"]) {
  test(`#3881 review: a refused ${action} shows only under its own bot, also when it answers once another is shown`, async ({
    page,
  }) => {
    const wire = await heldBridge(page);
    const desk = await crowdedDesk(page, 2);
    try {
      const { access, made, set, pick, owner } = desk;
      await set(made[0]!, "read", "allow");
      await set(made[1]!, "read", "allow");
      await pick(made[0]!);
      const gmail = access.getByRole("switch", { name: "Read Gmail", exact: true });
      await expect(gmail).toHaveAttribute("aria-checked", "true");
      // The account changes elsewhere, unseen here: what this window sends is refused.
      await wire.patches();
      await owner.command("grant.set", {
        connectionId: desk.desk,
        botId: made[1]!,
        capability: "draft",
        mode: "allow",
        reviewed: owner.state.connections!.reviewed,
      });
      if (action === "Off") await gmail.click();
      else await access.getByRole("button", { name: "Remove Ledger 1's access" }).click();
      const ask = access.getByTestId("access-confirm");
      await wire.results();
      await ask
        .getByRole("button", { name: action === "Off" ? "Turn off" : "Remove access" })
        .click();
      await expect.poll(wire.waiting).toBeGreaterThan(0);
      // Ledger 2 shown when the refusal comes: it isn't Ledger 2's.
      await pick(made[1]!);
      await expect(access.getByRole("heading", { name: "Allow Ledger 2 to" })).toBeVisible();
      await wire.release();
      await expect(gmail).toHaveAttribute("aria-checked", "true");
      await expect(access.getByRole("alert")).toHaveCount(0);
      // Back on Ledger 1, it is there.
      await pick(made[0]!);
      await expect(access.getByRole("alert")).toHaveText("The bot or account has changed.");
      expect(desk.errors).toEqual([]);
    } finally {
      await wire.release().catch(() => {});
      await desk.remove();
    }
  });
}

test.describe("#3881 review: Today across a clock change", () => {
  test.use({ timezoneId: "America/New_York" });
  /** Attempts made at `times`, the engine's clock held at each, then Today opened at `at`. */
  const todayAt = async (page: Page, times: string[], at: string) => {
    const desk = await crowdedDesk(page, 1);
    const { access, owner, made } = desk;
    const { made: task } = await owner.command("task.create", { botId: made[0]!, title: "Today" });
    const log = async () =>
      (
        (await owner.read("connection.log", { connectionId: desk.desk })) as {
          entries: ConnectionAccess[];
        }
      ).entries;
    const now = Date.now;
    for (const [count, time] of times.entries()) {
      try {
        Date.now = () => Date.parse(time);
        await owner.command("message.send", { taskId: task[0]!, text: "What is on today?" });
        await expect
          .poll(async () => (await log()).filter((e) => e.outcome !== "pending").length)
          .toBe(count + 1);
      } finally {
        Date.now = now;
      }
    }
    await page.clock.setFixedTime(new Date(at));
    await access.getByRole("tab", { name: "Today", exact: true }).click();
    return { desk, today: access.getByTestId("access-today").getByRole("listitem") };
  };

  test("the day the clocks go back: an attempt at 12:15 a.m. is today's at 11:30 p.m.", async ({
    page,
  }) => {
    const { desk, today } = await todayAt(
      page,
      ["2027-11-07T00:15:00-04:00"],
      "2027-11-07T23:30:00-05:00",
    );
    try {
      await expect(today).toHaveCount(1);
    } finally {
      await desk.remove();
    }
  });

  test("the day the clocks go forward: yesterday's last attempt isn't today's", async ({
    page,
  }) => {
    const { desk, today } = await todayAt(
      page,
      ["2027-03-13T23:45:00-05:00", "2027-03-14T00:15:00-05:00"],
      "2027-03-14T23:30:00-04:00",
    );
    try {
      await expect(today).toHaveCount(1);
    } finally {
      await desk.remove();
    }
  });
});

/** Where the page's keyboard focus is: its element's tag, label and id. */
const focused = (page: Page) =>
  page.evaluate(() => ({
    tag: document.activeElement?.tagName,
    label: document.activeElement?.getAttribute("aria-label") ?? null,
    id: document.activeElement?.id ?? "",
  }));

/**
 * A stand-in between the window and the engine at `port`: each connection's shell is held until
 * `release`, `reshape` changes each frame the engine sends, and a grant.remove is answered here as
 * an unknown command, never reaching the engine.
 */
async function between(port: number, reshape: (frame: Record<string, unknown>) => void = () => {}) {
  const require = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
  const { WebSocket: Socket, WebSocketServer } = require("ws");
  const proxy = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  const held: (() => void)[] = [];
  const removes: string[] = [];
  let holding = true;
  proxy.on("connection", (viewer: InstanceType<typeof Socket>) => {
    const engine = new Socket(`ws://127.0.0.1:${port}/ws`);
    viewer.on("message", (raw: Buffer) => {
      const frame = JSON.parse(String(raw)) as Record<string, unknown>;
      if (frame.t === "command" && frame.kind === "grant.remove") {
        removes.push(String(frame.kind));
        viewer.send(
          JSON.stringify({
            t: "result",
            id: frame.id,
            ok: false,
            kind: frame.kind,
            reason: "unknown command",
          }),
        );
        return;
      }
      const send = () => engine.send(String(raw));
      if (engine.readyState === Socket.OPEN) send();
      else engine.once("open", send);
    });
    engine.on("message", (raw: Buffer) => {
      const frame = JSON.parse(String(raw)) as Record<string, unknown>;
      reshape(frame);
      const send = () => viewer.send(JSON.stringify(frame));
      if (frame.t === "shell" && holding) held.push(send);
      else send();
    });
    viewer.on("close", () => engine.close());
    engine.on("close", () => viewer.close());
    engine.on("error", () => viewer.close());
  });
  if (!proxy.address()) await new Promise((done) => proxy.once("listening", done));
  return {
    port: (proxy.address() as AddressInfo).port,
    held: () => held.length,
    removes,
    release: () => {
      holding = false;
      for (const send of held.splice(0)) send();
    },
    close: async () => {
      for (const socket of proxy.clients) socket.terminate();
      await new Promise<void>((done) => proxy.close(() => done()));
    },
  };
}

test("#3881 review: a reconnect to an older engine draws no grant controls and sends no grant.remove before its first shell, then shows that engine's row", async ({
  page,
}) => {
  const desk = await crowdedDesk(page, 1);
  // An engine from before it said whether grants still work, its first shell held.
  const proxy = await between(desk.port, (frame) => {
    if (frame.t === "welcome") {
      frame.version = "0.2.151";
      frame.startId = randomUUID();
    }
    if (frame.t === "shell")
      for (const account of (frame.connections ?? []) as Record<string, unknown>[]) {
        delete account.confirmed;
        for (const grant of account.grants as Record<string, unknown>[]) delete grant.stale;
      }
  });
  try {
    const { access, runtime, engineId, ownerSecret } = desk;
    await desk.set(desk.made[0]!, "read", "allow");
    const gmail = access.getByRole("switch", { name: "Read Gmail", exact: true });
    await expect(gmail).toHaveAttribute("aria-checked", "true");
    await runtime.reattach({ port: proxy.port, engineId, ownerSecret });
    await expect.poll(proxy.held).toBeGreaterThan(0);
    // Connected to it, and nothing from the last connection drawn: no state word, no control.
    await expect.poll(() => runtime.client.state.connection.serverVersion).toBe("0.2.151");
    await expect(access.getByRole("switch")).toHaveCount(0);
    await expect(access.getByRole("button", { name: /^Remove / })).toHaveCount(0);
    await expect(access.getByTestId("access-account-state")).toHaveCount(0);
    proxy.release();
    await expect(access.getByTestId("access-update")).toBeVisible();
    await expect(access.getByTestId("access-account-state")).toHaveCount(0);
    await expect(access.getByRole("switch")).toHaveCount(0);
    expect(proxy.removes).toEqual([]);
  } finally {
    await desk.remove();
    await proxy.close();
  }
});

/** Disconnect's controls in App access, and its answer line in the account card. */
const disconnecting = (access: ReturnType<Page["getByTestId"]>) => ({
  opener: access.getByRole("button", { name: "Disconnect account", exact: true }),
  confirm: access
    .getByTestId("access-confirm")
    .getByRole("button", { name: "Disconnect", exact: true }),
  cancel: access.getByTestId("access-confirm").getByRole("button", { name: "Cancel", exact: true }),
  answer: access.getByTestId("access-answer"),
  picker: access.getByRole("combobox", { name: "Account" }),
});

test("#3881 review: a Disconnect refused while Today is open shows on Today, in the account card", async ({
  page,
}) => {
  const desk = await crowdedDesk(page, 1);
  const reply = Promise.withResolvers<void>();
  try {
    const { opener, confirm, answer } = disconnecting(desk.access);
    desk.remote.fake.revokeStatus = 500;
    desk.remote.fake.beforeRevoke = () => reply.promise;
    await opener.click();
    await confirm.click();
    await expect.poll(() => desk.remote.fake.revocations).toBe(1);
    await desk.access.getByRole("tab", { name: /^Today/ }).click();
    await expect(desk.access.getByRole("heading", { name: "No attempts today" })).toBeVisible();
    reply.resolve();
    await expect(answer).toHaveText(/\S/);
    await expect(desk.access.getByRole("alert")).toHaveCount(1);
    await desk.access.getByRole("tab", { name: "Access", exact: true }).click();
    await expect(answer).toHaveText(/\S/);
    await expect(desk.access.getByRole("alert")).toHaveCount(1);
  } finally {
    reply.resolve();
    await desk.remove();
  }
});

test("#3881 review: opening and cancelling a Disconnect keeps its earlier refusal, and a new Disconnect clears it once sent", async ({
  page,
}) => {
  const desk = await crowdedDesk(page, 1);
  const reply = Promise.withResolvers<void>();
  try {
    const { opener, confirm, cancel, answer } = disconnecting(desk.access);
    desk.remote.fake.revokeStatus = 500;
    await opener.click();
    await confirm.click();
    await expect(answer).toHaveText(/\S/);
    const said = await answer.textContent();
    await cancel.click();
    await expect(answer).toHaveText(said!);
    await opener.click();
    await expect(answer).toHaveText(said!);
    await cancel.click();
    await expect(answer).toHaveText(said!);
    // Sent again, and held: the earlier answer goes as it is sent.
    desk.remote.fake.beforeRevoke = () => reply.promise;
    await opener.click();
    await confirm.click();
    await expect.poll(() => desk.remote.fake.revocations).toBe(2);
    await expect(answer).toHaveCount(0);
    reply.resolve();
    await expect(answer).toHaveText(/\S/);
  } finally {
    reply.resolve();
    await desk.remove();
  }
});

for (const outcome of ["HTTP 500", "the engine shut down", "success"] as const)
  test(`#3881 review: confirming Disconnect puts focus on the account picker at once, and it stays there on ${outcome}`, async ({
    page,
  }) => {
    const desk = await crowdedDesk(page, 1);
    const reply = Promise.withResolvers<void>();
    try {
      const { opener, confirm, picker, answer } = disconnecting(desk.access);
      if (outcome === "HTTP 500") desk.remote.fake.revokeStatus = 500;
      desk.remote.fake.beforeRevoke = () => reply.promise;
      await opener.click();
      await confirm.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => desk.remote.fake.revocations).toBe(1);
      await expect(picker).toBeFocused();
      if (outcome === "the engine shut down") await desk.halt();
      reply.resolve();
      if (outcome === "success")
        await expect(desk.access.getByTestId("access-notice")).toContainText(
          "Account disconnected",
        );
      else await expect(answer).toHaveText(/\S/);
      await expect(picker).toBeFocused();
    } finally {
      reply.resolve();
      await desk.remove();
    }
  });

test("#3881 review: with the account picker gone after Disconnect, as on a reconnect, focus is on the App access heading", async ({
  page,
}) => {
  const desk = await crowdedDesk(page, 1);
  const proxy = await between(desk.port);
  try {
    const { opener, confirm, picker } = disconnecting(desk.access);
    await opener.click();
    await confirm.click();
    await expect(picker).toBeFocused();
    await expect(desk.access.getByTestId("access-notice")).toContainText("Account disconnected");
    // A reconnect: the account, and its picker, go until this connection's first shell.
    await desk.runtime.reattach({
      port: proxy.port,
      engineId: desk.engineId,
      ownerSecret: desk.ownerSecret,
    });
    await expect.poll(proxy.held).toBeGreaterThan(0);
    await expect(picker).toHaveCount(0);
    await expect.poll(() => focused(page)).toMatchObject({ tag: "H3", id: "b-section-title" });
    proxy.release();
    await expect(picker).toBeVisible();
    await expect.poll(() => focused(page)).toMatchObject({ tag: "H3", id: "b-section-title" });
  } finally {
    await desk.remove();
    await proxy.close();
  }
});

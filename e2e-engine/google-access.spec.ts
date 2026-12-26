// Settings › Connections on an engine of the check's own (#3635, #4249), with Google played by a
// stand-in on this computer: two accounts and two bots. From the list to an account's page, every
// bot starts off; Wren is allowed to read the calendar on one account and Moss is not; both try,
// and Activity shows one allowed and one refused. Wren's switch turned off acts at once, and Wren
// is refused after. The other account, whose identity was never confirmed, offers no access at
// all. No real account is used and nothing leaves this computer.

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
import { SYSTEM_CLOCK } from "../packages/engine-client/src/clock.ts";
import { createEngineClient, type EngineSocket } from "../packages/engine-client/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import type { BotAccess } from "../packages/engine/src/wire/frames.ts";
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

test("#3635: the owner allows one bot one ability, sees today's attempts and turns it off, and the bot is refused after", async ({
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
        permissions: "full",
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
    await settings.getByRole("button", { name: "Connections", exact: true }).click();
    const list = page.getByTestId("connections");
    // The list: one row for each account, the unconfirmed one waiting, no bot with access yet.
    const row = (address: string) => list.getByRole("button").filter({ hasText: address });
    await expect(row(DESK)).toContainText("No access");
    await expect(row(CLUB)).toContainText("Waiting to confirm");
    await row(DESK).click();
    const access = page.getByTestId("connections-account");
    await expect(access.getByTestId("access-address")).toHaveText(DESK);
    await expect(page.locator("#b-section-title")).toBeFocused();
    const pick = (name: string) => page.getByRole("tab", { name, exact: true }).click();
    const ability = (name: string) => access.getByRole("switch", { name, exact: true });
    const abilities = ["Read Gmail", "Save drafts", "Read calendar"];

    // Every bot starts off on both accounts: a sign-in alone gives nothing.
    for (const name of ["Wren", "Moss"]) {
      await pick(name);
      for (const each of abilities)
        await expect(ability(each)).toHaveAttribute("aria-checked", "false");
      await expect(
        access.getByText(`Everything here starts off. Choose only what ${name} needs.`),
      ).toBeVisible();
    }

    // Wren may read the calendar; Moss and the other abilities stay off.
    await pick("Wren");
    await ability("Read calendar").click();
    await expect(ability("Read calendar")).toHaveAttribute("aria-checked", "true");
    await expect(access.getByRole("button", { name: "Remove Wren's access" })).toBeVisible();
    for (const each of ["Read Gmail", "Save drafts"])
      await expect(ability(each)).toHaveAttribute("aria-checked", "false");
    await pick("Moss");
    for (const each of abilities)
      await expect(ability(each)).toHaveAttribute("aria-checked", "false");

    // Each bot tries to read the calendar.
    const attempts = async () =>
      (
        (await owner.read("connection.log", { connectionId: desk })) as {
          entries: BotAccess[];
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

    // Activity: today's attempts, newest first, by bot and ability, with no content.
    await page.getByRole("button", { name: "Back to Connections" }).click();
    await expect(row(DESK)).toBeFocused();
    await expect(row(DESK).getByRole("img", { name: "Wren has access" })).toBeVisible();
    await page.getByRole("button", { name: "Activity", exact: true }).click();
    const today = page.getByTestId("access-today").getByRole("listitem");
    await expect(today).toHaveCount(2);
    await expect(today.nth(0)).toContainText("Moss · Read calendar");
    await expect(today.nth(0)).toContainText(DESK);
    await expect(today.nth(0)).toContainText("Refused");
    await expect(today.nth(1)).toContainText("Wren");
    await expect(today.nth(1)).toContainText("Allowed");
    // Past midnight here, yesterday's attempts leave Today, though nothing was read again.
    await page.clock.fastForward("03:00");
    await expect(today).toHaveCount(0);
    expect(errors).toEqual([]);

    // Turning Wren's access off acts at once, with no question, then Wren is refused.
    await page.keyboard.press("Escape");
    await row(DESK).click();
    await pick("Wren");
    await ability("Read calendar").click();
    await expect(ability("Read calendar")).toHaveAttribute("aria-checked", "false");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await tries(wren, 3);
    expect((await attempts())[0]).toMatchObject({ botId: wren, outcome: "blocked" });

    // An Allow set before the bot's setup changed is refused at use: it shows off, asking to be
    // turned on again, and turning it on makes it current.
    await pick("Moss");
    await ability("Read Gmail").click();
    await expect(ability("Read Gmail")).toHaveAttribute("aria-checked", "true");
    await owner.command("bot.update", { botId: moss, agent: "claude" });
    await expect(ability("Read Gmail")).toHaveAttribute("aria-checked", "false");
    await expect(
      access.getByText(
        "Turned off when Moss's setup changed. Once it's on, Moss reads without asking each time.",
      ),
    ).toBeVisible();
    const grant = () => owner.state.connections!.accounts.find((each) => each.id === desk)!;
    const mossOf = () => grant().bots.find((each) => each.botId === moss);
    expect(mossOf()).toEqual({ botId: moss, allowed: [], renew: ["read"], stored: true });
    // The bot's settings are written after the change; until then the engine takes no new Allow.
    await expect(async () => {
      if ((await ability("Read Gmail").getAttribute("aria-checked")) === "false")
        await ability("Read Gmail").click();
      await expect(ability("Read Gmail")).toHaveAttribute("aria-checked", "true", {
        timeout: 1000,
      });
    }).toPass();
    expect(mossOf()).toEqual({ botId: moss, allowed: ["read"], renew: [], stored: true });

    // The account never confirmed offers no access at all.
    await access.getByRole("button", { name: `Switch, ${DESK}` }).click();
    await page.getByTestId("connections-accounts").getByRole("button", { name: CLUB }).click();
    await expect(access.getByTestId("access-address")).toHaveText(CLUB);
    await expect(access.getByTestId("access-notice")).toContainText(
      "Waiting to confirm this account",
    );
    await expect(access.getByRole("switch")).toHaveCount(0);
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
 * Settings › Connections open on its page. `close` stops it all and opens the record to read.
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
  const start = (port?: number) =>
    startEngine({
      home,
      ownerSecret,
      env: {},
      google: remote.google,
      agents: new Map([["codex", readsCalendar()]]),
      ...(port !== undefined && { port }),
    });
  try {
    engine = await start();
    const { port: enginePort } = engine;
    await owner.connect({ url: `ws://127.0.0.1:${enginePort}/ws` });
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
        permissions: "full",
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
    const url = `http://127.0.0.1:${port}/?token=${token}`;
    await page.goto(url);
    // The window is ready once it lists the bots: a shortcut pressed before its first state is lost.
    await expect(
      page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${names[0]}(,|$)`) }),
    ).toBeVisible();
    await page.keyboard.press("ControlOrMeta+,");
    await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
    await page.getByTestId("connections").getByRole("button").filter({ hasText: DESK }).click();
    const access = page.getByTestId("connections-account");
    await expect(access.getByTestId("access-address")).toHaveText(DESK);
    const set = async (botId: string, capability: string, mode: string, connectionId = desk) => {
      const { sequence } = await owner.command("grant.set", {
        connectionId,
        botId,
        capability,
        mode,
        reviewed: owner.state.connections!.reviewed,
      });
      await expect.poll(() => owner.state.connections!.reviewed).toBeGreaterThanOrEqual(sequence);
    };
    const pick = (botId: string) =>
      page.getByRole("tab", { name: names[made.indexOf(botId)]!, exact: true }).click();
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
      access,
      set,
      pick,
      close,
      remove,
      owner,
      signIn,
      remote,
      runtime: runtime!,
      url,
      port: engine.port,
      ownerSecret,
      engineId: engine.engineId,
      /** The engine stops, as one shut down while the window is open. */
      halt: async () => {
        await engine?.close();
        engine = undefined;
      },
      /** After `halt`, the engine started again on its record, where it was. */
      resume: async () => {
        engine = await start(enginePort);
      },
    };
  } catch (error) {
    await remove();
    throw error;
  }
}

test("#4696: Remove all on a bot's page takes its access on both accounts off the record", async ({
  page,
}) => {
  const desk = await crowdedDesk(page, 2);
  try {
    const { owner, made, names, set, signIn } = desk;
    await signIn(CLUB);
    const accounts = () => owner.state.connections!.accounts;
    const club = accounts().find((each) => each.address === CLUB)!.id;
    await set(made[0]!, "read", "allow");
    await set(made[0]!, "calendar-read", "allow", club);
    await set(made[1]!, "read", "allow");
    await page.getByRole("button", { name: "Back to Connections" }).click();
    await page.getByRole("radio", { name: "By bot" }).click();
    const row = (name: string) =>
      page.getByTestId("connections-by-bot").getByRole("button", { name: new RegExp(`^${name}`) });
    await expect(row(names[0]!)).toContainText("Gmail and Calendar");
    await row(names[0]!).click();
    const shown = page.getByTestId("connections-bot");
    await expect(shown.getByRole("group")).toHaveCount(2);
    const all = shown.getByRole("button", { name: `Remove all of ${names[0]}'s access` });
    await all.click();
    const ask = page.getByTestId("confirm");
    await expect(ask).toContainText(DESK);
    await expect(ask).toContainText(CLUB);
    await ask.getByRole("button", { name: "Remove access" }).click();
    await expect(all).toHaveCount(0);
    await expect(shown.getByRole("switch", { checked: true })).toHaveCount(0);
    await expect(shown.getByRole("alert")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(row(names[0]!)).toContainText("No access");
    await expect(row(names[1]!)).toContainText("Gmail");
    expect(desk.errors).toEqual([]);

    // The record keeps the other bot's alone.
    const record = await desk.close();
    try {
      const kept = record.prepare("SELECT bot_id FROM connection_grants").all();
      expect(kept.map((each) => each.bot_id)).toEqual([made[1]]);
    } finally {
      record.close();
    }
  } finally {
    await desk.remove();
  }
});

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

test("#3881 review: after Off, focus stays on its switch, also when the updated record comes after the answer", async ({
  page,
}) => {
  const wire = await heldBridge(page);
  const desk = await crowdedDesk(page, 1);
  try {
    const { access, made, set } = desk;
    await set(made[0]!, "read", "allow");
    const gmail = access.getByRole("switch", { name: "Read Gmail", exact: true });
    await expect(gmail).toHaveAttribute("aria-checked", "true");
    // The answer reaches the page before the record it changed.
    await wire.patches();
    await gmail.click();
    await expect(gmail).toBeFocused();
    await expect.poll(wire.waiting).toBeGreaterThan(0);
    await wire.release();
    await expect(gmail).toHaveAttribute("aria-checked", "false");
    await expect(gmail).toBeFocused();
  } finally {
    await wire.release().catch(() => {});
    await desk.remove();
  }
});

test("#3881 review: a refused Off shows only under its own bot, also when it answers once another is shown", async ({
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
    await wire.results();
    await gmail.click();
    await expect.poll(wire.waiting).toBeGreaterThan(0);
    // Ledger 2 shown when the refusal comes: it isn't Ledger 2's.
    await pick(made[1]!);
    await expect(page.getByRole("tab", { name: "Ledger 2", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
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

test.describe("#3881 review: Activity's today across a clock change", () => {
  test.use({ timezoneId: "America/New_York" });
  /** Attempts made at `times`, the engine's clock held at each, then Today opened at `at`. */
  const todayAt = async (page: Page, times: string[], at: string) => {
    const desk = await crowdedDesk(page, 1);
    const { owner, made } = desk;
    const { made: task } = await owner.command("task.create", { botId: made[0]!, title: "Today" });
    const log = async () =>
      (
        (await owner.read("connection.log", { connectionId: desk.desk })) as {
          entries: BotAccess[];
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
    await page.getByRole("button", { name: "Back to Connections" }).click();
    await page.getByRole("button", { name: "Activity", exact: true }).click();
    return { desk, today: page.getByTestId("access-today").getByRole("listitem") };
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
      // More than an hour apart, so the second is a line of its own.
      ["2027-03-13T23:05:00-05:00", "2027-03-14T00:15:00-05:00"],
      "2027-03-14T23:30:00-04:00",
    );
    try {
      await expect(today).toHaveCount(1);
    } finally {
      await desk.remove();
    }
  });
});

/**
 * A stand-in between the window and the engine at `port`: each connection's shell is held until
 * `release` (and, with `holdWelcome`, its welcome too), and `reshape` changes each frame the
 * engine sends. A command of a kind in `refuse` is
 * answered here as unknown; one in `swallow` is taken and never answered. Neither reaches the
 * engine. One in `cut` does, and then nothing the engine sends on that connection comes back.
 * `sent` has the kind of every command the window sent.
 */
async function between(
  port: number,
  reshape: (frame: Record<string, unknown>) => void = () => {},
  {
    refuse = ["grant.set"],
    swallow = [],
    cut = [],
    holdWelcome = false,
  }: { refuse?: string[]; swallow?: string[]; cut?: string[]; holdWelcome?: boolean } = {},
) {
  const require = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
  const { WebSocket: Socket, WebSocketServer } = require("ws");
  const proxy = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  const held: (() => void)[] = [];
  const refused: string[] = [];
  const swallowed: string[] = [];
  const sent: string[] = [];
  let holding = true;
  proxy.on("connection", (viewer: InstanceType<typeof Socket>) => {
    const engine = new Socket(`ws://127.0.0.1:${port}/ws`);
    let silent = false;
    viewer.on("message", (raw: Buffer) => {
      const frame = JSON.parse(String(raw)) as Record<string, unknown>;
      if (frame.t === "command") {
        sent.push(String(frame.kind));
        if (cut.includes(String(frame.kind))) silent = true;
      }
      if (frame.t === "command" && swallow.includes(String(frame.kind))) {
        swallowed.push(String(frame.kind));
        return;
      }
      if (frame.t === "command" && refuse.includes(String(frame.kind))) {
        refused.push(String(frame.kind));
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
      if (silent) return;
      const frame = JSON.parse(String(raw)) as Record<string, unknown>;
      reshape(frame);
      const send = () => viewer.send(JSON.stringify(frame));
      if (holding && (frame.t === "shell" || (holdWelcome && frame.t === "welcome")))
        held.push(send);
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
    refused,
    swallowed,
    sent,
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

test("#3881 review: a reconnect to an older engine draws no grant controls and sends no grant write before its first shell, then shows that engine's row", async ({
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
    // Connected to it, and nothing from the last connection drawn: no account, no control.
    await expect.poll(() => runtime.client.state.connection.serverVersion).toBe("0.2.151");
    await expect(access.getByRole("switch")).toHaveCount(0);
    await expect(access.getByTestId("access-address")).toHaveCount(0);
    proxy.release();
    await expect(access.getByTestId("access-update")).toBeVisible();
    await expect(access.getByRole("tab")).toHaveCount(0);
    await expect(access.getByRole("switch")).toHaveCount(0);
    expect(proxy.refused).toEqual([]);
  } finally {
    await desk.remove();
    await proxy.close();
  }
});

/** Ledger 1's Read Gmail, and the account card's answer line. */
const writing = (access: ReturnType<Page["getByTestId"]>) => ({
  gmail: access.getByRole("switch", { name: "Read Gmail", exact: true }),
  // In the switch's place once the account's sign-in doesn't hold it.
  addGmail: access.getByRole("button", { name: "Add permission, Read Gmail", exact: true }),
  answer: access.getByTestId("access-answer"),
});
type Desk = Awaited<ReturnType<typeof crowdedDesk>>;
type Wire = Awaited<ReturnType<typeof heldBridge>>;
type StandIn = Awaited<ReturnType<typeof between>>;

/** Where the page's keyboard focus is: its element's tag and id. */
const focused = (page: Page) =>
  page.evaluate(() => ({
    tag: document.activeElement?.tagName,
    id: document.activeElement?.id ?? "",
  }));

/** Two frames painted: what a render would do to the keyboard has happened. */
const settlePaint = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

/** Where the keyboard is: on an account's page, on the section's heading, or elsewhere. */
const keyboardAt = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (active?.id === "b-section-title") return "heading";
    return active?.closest('[data-testid="connections-account"]') ? "account" : "elsewhere";
  });

/** Every element the keyboard moves to from now on; `moves()` reads them. */
async function focusMoves(page: Page) {
  const seen = await page.evaluateHandle(() => {
    const moves: string[] = [];
    document.addEventListener(
      "focusin",
      (event) => {
        const target = event.target as HTMLElement;
        moves.push(target.dataset.testid || target.id || target.tagName);
      },
      true,
    );
    return moves;
  });
  return { moves: () => seen.jsonValue() };
}

/**
 * Ledger 1 allowed to read Gmail, then the account changed elsewhere while the page's view is
 * held: what the page sends next is refused, "The bot or account has changed."
 */
async function staleDraft(desk: Desk, wire: Wire) {
  await desk.set(desk.made[0]!, "read", "allow");
  await expect(writing(desk.access).gmail).toHaveAttribute("aria-checked", "true");
  await wire.patches();
  await desk.owner.command("grant.set", {
    connectionId: desk.desk,
    botId: desk.made[0]!,
    capability: "draft",
    mode: "allow",
    reviewed: desk.owner.state.connections!.reviewed,
  });
}

test("#3881 review: an Off refused while Activity is open shows on the account's page once back there", async ({
  page,
}) => {
  const wire = await heldBridge(page);
  const desk = await crowdedDesk(page, 1);
  try {
    const { gmail, answer } = writing(desk.access);
    await staleDraft(desk, wire);
    await wire.results();
    await gmail.press("Enter");
    await expect.poll(wire.waiting).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Back to Connections" }).click();
    await page.getByRole("button", { name: "Activity", exact: true }).click();
    await wire.release();
    await expect.poll(wire.waiting).toBe(0);
    await page.getByRole("button", { name: "Back to Connections" }).click();
    await page.getByTestId("connections").getByRole("button").filter({ hasText: DESK }).click();
    await expect(answer).toHaveText("The bot or account has changed.");
    await expect(desk.access.getByRole("alert")).toHaveCount(1);
  } finally {
    await wire.release().catch(() => {});
    await desk.remove();
  }
});

test("#3881 review: moving to another bot and back keeps an Off's earlier refusal, and a new Off clears it once sent", async ({
  page,
}) => {
  const wire = await heldBridge(page);
  const desk = await crowdedDesk(page, 2);
  try {
    const { gmail, answer } = writing(desk.access);
    await staleDraft(desk, wire);
    await gmail.click();
    await expect(answer).toHaveText("The bot or account has changed.");
    // The page hears the change now.
    await wire.release();
    await desk.pick(desk.made[1]!);
    await expect(answer).toHaveCount(0);
    await desk.pick(desk.made[0]!);
    await expect(answer).toHaveText("The bot or account has changed.");
    // Sent again with what the page now knows, its answer held: the earlier refusal goes as it's sent.
    await wire.results();
    await gmail.click();
    await expect(answer).toHaveCount(0);
    await expect.poll(wire.waiting).toBeGreaterThan(0);
    await wire.release();
    await expect(gmail).toHaveAttribute("aria-checked", "false");
    await expect(answer).toHaveCount(0);
  } finally {
    await wire.release().catch(() => {});
    await desk.remove();
  }
});

for (const ending of ["success", "a refusal", "the engine shutting down"] as const)
  test(`#3881 review: an Off pressed with Enter keeps focus on its switch, and nothing moves it on ${ending}`, async ({
    page,
  }) => {
    const wire = await heldBridge(page);
    const desk = await crowdedDesk(page, 1);
    // Through a stand-in that takes the write and never answers it, when the engine shuts down.
    const proxy =
      ending === "the engine shutting down"
        ? await between(desk.port, undefined, { refuse: [], swallow: ["grant.set"] })
        : null;
    try {
      const { gmail, answer } = writing(desk.access);
      if (proxy) {
        await desk.runtime.reattach({
          port: proxy.port,
          engineId: desk.engineId,
          ownerSecret: desk.ownerSecret,
        });
        await expect.poll(proxy.held).toBeGreaterThan(0);
        proxy.release();
      }
      if (ending === "a refusal") await staleDraft(desk, wire);
      else {
        await desk.set(desk.made[0]!, "read", "allow");
        await expect(gmail).toHaveAttribute("aria-checked", "true");
      }
      if (!proxy) await wire.results();
      await gmail.press("Enter");
      await expect(gmail).toBeFocused();
      const trace = await focusMoves(page);
      if (proxy) {
        await expect.poll(() => proxy.swallowed.length).toBe(1);
        await desk.halt();
        // The connection goes with the engine, and the account with it: Connections moves the
        // keyboard nowhere.
        await expect(gmail).toHaveCount(0);
        await settlePaint(page);
        expect(await trace.moves()).toEqual([]);
        expect(await keyboardAt(page)).toBe("elsewhere");
        return;
      }
      await expect.poll(wire.waiting).toBeGreaterThan(0);
      await wire.release();
      if (ending === "success") await expect(gmail).toHaveAttribute("aria-checked", "false");
      else await expect(answer).toHaveText("The bot or account has changed.");
      await expect(gmail).toBeFocused();
      expect(await trace.moves()).toEqual([]);
    } finally {
      await wire.release().catch(() => {});
      await desk.remove();
      await proxy?.close();
    }
  });

test("#3950: an Off with no answer lets the section go at its deadline, says so, and shows only what the record says", async ({
  page,
}) => {
  const desk = await crowdedDesk(page, 1);
  // The write is taken and never answered; everything else goes through.
  const proxy = await between(desk.port, undefined, { refuse: [], swallow: ["grant.set"] });
  // The host's thirty-second waits, ended by hand.
  const { after } = SYSTEM_CLOCK;
  const deadlines = new Set<() => void>();
  SYSTEM_CLOCK.after = (ms, fn) => {
    if (ms !== 30_000) return after(ms, fn);
    deadlines.add(fn);
    return () => deadlines.delete(fn);
  };
  try {
    const { gmail, answer } = writing(desk.access);
    const drafts = desk.access.getByRole("switch", { name: "Save drafts", exact: true });
    await desk.runtime.reattach({
      port: proxy.port,
      engineId: desk.engineId,
      ownerSecret: desk.ownerSecret,
    });
    await expect.poll(proxy.held).toBeGreaterThan(0);
    proxy.release();
    await desk.set(desk.made[0]!, "read", "allow");
    await expect(gmail).toHaveAttribute("aria-checked", "true");
    await gmail.press("Enter");
    await expect.poll(() => proxy.swallowed.length).toBe(1);
    // Other updates keep arriving, and the section still waits.
    await desk.set(desk.made[0]!, "draft", "allow");
    await expect(drafts).toHaveAttribute("aria-checked", "true");
    await expect(gmail).toHaveAttribute("aria-busy", "true");
    await expect(answer).toHaveCount(0);
    await expect(gmail).toBeFocused();
    const trace = await focusMoves(page);

    expect(deadlines.size).toBe(1);
    for (const end of deadlines) end();
    await expect(answer).toHaveText(
      "No answer came, so this may not have gone through. Check the access shown here before trying again.",
    );
    for (const each of [gmail, drafts]) {
      await expect(each).not.toHaveAttribute("aria-busy");
      await expect(each).toHaveAttribute("aria-checked", "true");
    }
    expect(await trace.moves()).toEqual([]);
    expect(proxy.swallowed).toHaveLength(1);
    // The record alone turns it off here.
    await desk.set(desk.made[0]!, "read", "off");
    await expect(gmail).toHaveAttribute("aria-checked", "false");
    // Another change can be made: it goes once, with a wait of its own.
    await gmail.click();
    await expect.poll(() => proxy.swallowed.length).toBe(2);
    await expect(answer).toHaveCount(0);
    expect(deadlines.size).toBe(1);
    expect(desk.errors).toEqual([]);
  } finally {
    SYSTEM_CLOCK.after = after;
    await desk.remove();
    await proxy.close();
  }
});

test("#3881 review: with the switch gone after Off, as on a reconnect, Connections moves the keyboard nowhere", async ({
  page,
}) => {
  const desk = await crowdedDesk(page, 1);
  const proxy = await between(desk.port);
  try {
    const { gmail } = writing(desk.access);
    await desk.set(desk.made[0]!, "read", "allow");
    await expect(gmail).toHaveAttribute("aria-checked", "true");
    await gmail.click();
    await expect(gmail).toHaveAttribute("aria-checked", "false");
    await expect(gmail).toBeFocused();
    const trace = await focusMoves(page);
    // A reconnect: the account, and its switches, go until this connection's first shell.
    await desk.runtime.reattach({
      port: proxy.port,
      engineId: desk.engineId,
      ownerSecret: desk.ownerSecret,
    });
    await expect.poll(proxy.held).toBeGreaterThan(0);
    await expect(gmail).toHaveCount(0);
    await settlePaint(page);
    expect(await keyboardAt(page)).toBe("elsewhere");
    proxy.release();
    await expect(gmail).toBeVisible();
    await settlePaint(page);
    expect(await keyboardAt(page)).toBe("elsewhere");
    expect(await trace.moves()).toEqual([]);
  } finally {
    await desk.remove();
    await proxy.close();
  }
});

test("#3881 review: a refused Off that answers after its account left the list says nothing, even once the account is back", async ({
  page,
}) => {
  const wire = await heldBridge(page);
  const desk = await crowdedDesk(page, 1);
  let omitDesk = false;
  // The stand-in refuses the write; the engine's list of accounts changes apart from it.
  const proxy = await between(desk.port, (frame) => {
    if (omitDesk && frame.t === "shell")
      frame.connections = (frame.connections as { id: string }[]).filter(
        (row) => row.id !== desk.desk,
      );
  });
  try {
    await desk.signIn(CLUB);
    await desk.set(desk.made[0]!, "read", "allow");
    await desk.runtime.reattach({
      port: proxy.port,
      engineId: desk.engineId,
      ownerSecret: desk.ownerSecret,
    });
    await expect.poll(proxy.held).toBeGreaterThan(0);
    proxy.release();
    // The page was opened on desk, and stays on it while it is listed.
    const address = desk.access.getByTestId("access-address");
    const { gmail, answer } = writing(desk.access);
    await expect(desk.access.getByRole("button", { name: `Switch, ${DESK}` })).toBeVisible();
    await expect(address).toHaveText(DESK);
    await expect(gmail).toHaveAttribute("aria-checked", "true");
    await wire.results();
    await gmail.press("Enter");
    await expect.poll(() => proxy.refused.length).toBe(1);
    await expect.poll(wire.waiting).toBeGreaterThan(0);
    // The account leaves the list before its refusal reaches the page: the page shows the other.
    omitDesk = true;
    await desk.set(desk.made[0]!, "draft", "allow");
    await expect(address).toHaveText(CLUB);
    await wire.release();
    await expect.poll(wire.waiting).toBe(0);
    await expect(answer).toHaveCount(0);
    // It comes back, and the page with it: still nothing from that write.
    omitDesk = false;
    await desk.set(desk.made[0]!, "draft", "off");
    await expect(address).toHaveText(DESK);
    await expect(gmail).toBeVisible();
    await expect(answer).toHaveCount(0);
  } finally {
    await wire.release().catch(() => {});
    await desk.remove();
    await proxy.close();
  }
});

test("#3881 review: reattaching with the welcome held draws no account in either window, and sends no grant write", async ({
  page,
}) => {
  const desk = await crowdedDesk(page, 1);
  const second = await page.context().newPage();
  const proxy = await between(desk.port, undefined, {
    refuse: [],
    swallow: ["grant.set"],
    holdWelcome: true,
  });
  try {
    await second.goto(desk.url);
    await expect(
      second.getByTestId("bot-list").getByRole("button", { name: /^Ledger 1(,|$)/ }),
    ).toBeVisible();
    await second.keyboard.press("ControlOrMeta+,");
    await settingsPage(second).getByRole("button", { name: "Connections", exact: true }).click();
    await second.getByTestId("connections").getByRole("button").filter({ hasText: DESK }).click();
    const other = second.getByTestId("connections-account");
    await desk.set(desk.made[0]!, "read", "allow");
    await expect(writing(other).gmail).toHaveAttribute("aria-checked", "true");
    const attach = desk.runtime.reattach({
      port: proxy.port,
      engineId: desk.engineId,
      ownerSecret: desk.ownerSecret,
    });
    void attach.catch(() => {});
    await expect.poll(proxy.held).toBeGreaterThan(0);
    expect(desk.runtime.client.state.connection.status).toBe("connecting");
    // Neither window draws the last connection's account, nor offers its switches.
    for (const access of [desk.access, other]) {
      await expect(access.getByTestId("access-address")).toHaveCount(0);
      await expect(access.getByRole("switch")).toHaveCount(0);
    }
    expect(proxy.swallowed).toEqual([]);
  } finally {
    proxy.release();
    await second.close();
    await desk.remove();
    await proxy.close();
  }
});

test("#3881 review: a refused Off whose ability then goes from the account moves the keyboard nowhere", async ({
  page,
}) => {
  const wire = await heldBridge(page);
  const desk = await crowdedDesk(page, 2);
  try {
    const { gmail, addGmail, answer } = writing(desk.access);
    await staleDraft(desk, wire);
    // The account gives up reading Gmail, unseen here yet.
    const signedIn = await signInGoogle(
      desk.owner,
      { kind: "connection.scope.remove", connectionId: desk.desk, scope: "gmail.readonly" },
      { remote: false },
      new AbortController().signal,
      desk.remote.browser,
    );
    expect(signedIn.kind).toBe("connected");
    await expect
      .poll(() => desk.owner.state.connections?.accounts[0]?.offered)
      .not.toContain("read");
    await gmail.press("Enter");
    await expect(answer).toHaveText("The bot or account has changed.");
    await expect(gmail).toBeFocused();
    const trace = await focusMoves(page);
    // The page hears it: the way to add the permission stands in the switch's place, and
    // Connections moves the keyboard to nothing else.
    await wire.release();
    await expect(addGmail).toBeVisible();
    await expect(gmail).toHaveCount(0);
    await settlePaint(page);
    expect(await trace.moves()).toEqual([]);
    expect(await keyboardAt(page)).not.toBe("heading");
  } finally {
    await wire.release().catch(() => {});
    await desk.remove();
  }
});

test("#3881 review: a click outside the account's page is left where it put the keyboard through a later account update", async ({
  page,
}) => {
  const desk = await crowdedDesk(page, 1);
  try {
    const { gmail } = writing(desk.access);
    await gmail.focus();
    await expect(gmail).toBeFocused();
    await page.getByRole("heading", { name: "Settings", exact: true }).click();
    expect(await focused(page)).toMatchObject({ tag: "BODY" });
    await desk.set(desk.made[0]!, "read", "allow");
    await expect(gmail).toHaveAttribute("aria-checked", "true");
    await settlePaint(page);
    expect(await focused(page)).toMatchObject({ tag: "BODY" });
  } finally {
    await desk.remove();
  }
});

test("#3881 review: tabbing out of the account's page, and a dialog opened over it, keep their keyboard through an account update", async ({
  page,
}) => {
  const desk = await crowdedDesk(page, 1);
  try {
    const { gmail } = writing(desk.access);
    await desk.access.getByRole("tab", { selected: true }).focus();
    await page.keyboard.press("Shift+Tab");
    expect(
      await page.evaluate(() => {
        const active = document.activeElement;
        return active !== document.body && !active?.closest('[data-testid="connections-account"]');
      }),
    ).toBe(true);
    const outside = await focused(page);
    await desk.set(desk.made[0]!, "read", "allow");
    await expect(gmail).toHaveAttribute("aria-checked", "true");
    expect(await focused(page)).toEqual(outside);
    // A dialog of its own takes the keyboard while the account's page stays underneath.
    await gmail.focus();
    await page.evaluate(() => {
      const dialog = document.createElement("dialog");
      dialog.setAttribute("aria-label", "Outside dialog");
      const button = document.createElement("button");
      button.textContent = "Outside action";
      dialog.append(button);
      document.body.append(dialog);
      dialog.showModal();
    });
    const button = page.getByRole("button", { name: "Outside action", exact: true });
    await expect(button).toBeFocused();
    await desk.set(desk.made[0]!, "read", "off");
    await expect(gmail).toHaveAttribute("aria-checked", "false");
    await expect(button).toBeFocused();
  } finally {
    await desk.remove();
  }
});

test("#3881 review: with the keyboard dropped as the window goes to the background, Connections moves it nowhere, also once its switch can't hold it", async ({
  page,
}) => {
  const desk = await crowdedDesk(page, 1);
  try {
    const { gmail, addGmail } = writing(desk.access);
    await gmail.focus();
    await gmail.evaluate((control: HTMLElement) => {
      control.blur();
      window.dispatchEvent(new FocusEvent("blur"));
    });
    expect(await focused(page)).toMatchObject({ tag: "BODY" });
    const trace = await focusMoves(page);
    await desk.set(desk.made[0]!, "read", "allow");
    await expect(gmail).toHaveAttribute("aria-checked", "true");
    await settlePaint(page);
    // Connections leaves it for the browser to give back.
    expect(await focused(page)).toMatchObject({ tag: "BODY" });
    // Reading Gmail is taken away elsewhere: the switch it last held is gone, with the way to add
    // the permission in its place.
    const signedIn = await signInGoogle(
      desk.owner,
      { kind: "connection.scope.remove", connectionId: desk.desk, scope: "gmail.readonly" },
      { remote: false },
      new AbortController().signal,
      desk.remote.browser,
    );
    expect(signedIn.kind).toBe("connected");
    await expect(addGmail).toBeVisible();
    await expect(gmail).toHaveCount(0);
    await settlePaint(page);
    expect(await focused(page)).toMatchObject({ tag: "BODY" });
    expect(await trace.moves()).toEqual([]);
  } finally {
    await desk.remove();
  }
});

test("#3881 review: an Off's answer doesn't move the keyboard once the person is in another Settings section", async ({
  page,
}) => {
  const wire = await heldBridge(page);
  const desk = await crowdedDesk(page, 1);
  try {
    const { gmail } = writing(desk.access);
    await desk.set(desk.made[0]!, "read", "allow");
    await expect(gmail).toHaveAttribute("aria-checked", "true");
    await wire.results();
    await gmail.press("Enter");
    await expect.poll(wire.waiting).toBeGreaterThan(0);
    await expect(gmail).toBeFocused();
    await settingsPage(page).getByRole("button", { name: "Advanced", exact: true }).click();
    const thinking = page.getByRole("switch", { name: "Show thinking", exact: true });
    await thinking.focus();
    await expect(thinking).toBeFocused();
    await wire.release();
    await settlePaint(page);
    await expect(thinking).toBeFocused();
  } finally {
    await wire.release().catch(() => {});
    await desk.remove();
  }
});

/**
 * The page's animation frames held from now on: a focus put off to a frame waits until `release`
 * runs them, so later presses come first.
 */
async function holdFrames(page: Page) {
  await page.evaluate(() => {
    const original = window.requestAnimationFrame.bind(window);
    const held: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (callback) => -held.push(callback);
    Object.assign(window, {
      releaseFrames: () => {
        window.requestAnimationFrame = original;
        for (const callback of held.splice(0)) original(callback);
      },
    });
  });
  return () =>
    page.evaluate(() => (window as unknown as { releaseFrames: () => void }).releaseFrames());
}

/** The element with the keyboard: its label or text, and whether it's on the account's page. */
const holder = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    return {
      name: active?.getAttribute("aria-label") ?? active?.textContent ?? null,
      inside: !!active?.closest('[data-testid="connections-account"]'),
    };
  });

for (const out of [
  { to: "Manage Google", presses: 1 },
  { to: "Back to Connections", presses: 2 },
] as const)
  test(`#3881 review: an arrow key moves to the next bot at once, and a Shift+Tab to ${out.to} right after keeps the keyboard there`, async ({
    page,
  }) => {
    const desk = await crowdedDesk(page, 2);
    const release = await holdFrames(page);
    try {
      const next = page.getByRole("tab", { name: "Ledger 2", exact: true });
      await page.getByRole("tab", { name: "Ledger 1", exact: true }).press("ArrowRight");
      await expect(next).toHaveAttribute("aria-selected", "true");
      await expect(next).toBeFocused();
      for (let at = 0; at < out.presses; at++) await page.keyboard.press("Shift+Tab");
      const there = await holder(page);
      await expect(page.getByRole("button", { name: out.to, exact: true })).toBeFocused();
      expect(there.inside).toBe(false);
      await release();
      await settlePaint(page);
      expect(await holder(page)).toEqual(there);
    } finally {
      await release().catch(() => {});
      await desk.remove();
    }
  });

test("#3881 review: a focus moved in the same task as the arrow key stays there after the next frame", async ({
  page,
}) => {
  const desk = await crowdedDesk(page, 2);
  try {
    const first = page.getByRole("tab", { name: "Ledger 1", exact: true });
    const next = page.getByRole("tab", { name: "Ledger 2", exact: true });
    await first.focus();
    const moved = await first.evaluate((tab) => {
      tab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      const back = document.querySelector<HTMLElement>('[aria-label="Back to Connections"]')!;
      back.focus();
      return document.activeElement === back;
    });
    expect(moved).toBe(true);
    await expect(next).toHaveAttribute("aria-selected", "true");
    await settlePaint(page);
    await expect(page.getByRole("button", { name: "Back to Connections" })).toBeFocused();
  } finally {
    await desk.remove();
  }
});

/** The page's connection to the engine goes through the stand-in from here on. */
async function goThrough({ runtime, engineId, ownerSecret }: Desk, proxy: StandIn) {
  await runtime.reattach({ port: proxy.port, engineId, ownerSecret });
  await expect.poll(proxy.held).toBeGreaterThan(0);
  proxy.release();
}

/** Remove Ledger 1's access on the account's page: its button, and its question answered yes. */
const removing = (page: Page, access: ReturnType<Page["getByTestId"]>) => {
  const button = access.getByRole("button", { name: "Remove Ledger 1's access", exact: true });
  return {
    button,
    async confirm() {
      await button.press("Enter");
      const ask = page.getByTestId("confirm");
      await expect(ask).toContainText(`Ledger 1 will lose access to ${DESK}.`);
      await ask.getByRole("button", { name: "Remove access", exact: true }).press("Enter");
      await expect(ask).toHaveCount(0);
    },
  };
};
const removes = ({ sent }: StandIn) => sent.filter((kind) => kind === "grant.remove").length;

/** Everything stopped, and what the record keeps: each bot with an ability it holds. */
async function grantsKept(desk: Desk) {
  const record = await desk.close();
  try {
    return record
      .prepare("SELECT bot_id, capability FROM connection_grants ORDER BY capability")
      .all()
      .map(({ bot_id, capability }) => [bot_id, capability]);
  } finally {
    record.close();
  }
}

test("#4026: Remove takes all of one bot's access in one command, leaves another bot's, and the keyboard goes to the bot's tab with it", async ({
  page,
}) => {
  const wire = await heldBridge(page);
  const desk = await crowdedDesk(page, 2);
  const proxy = await between(desk.port, undefined, { refuse: [] });
  try {
    const { access, made, set, errors } = desk;
    const [first, second] = made as [string, string];
    await goThrough(desk, proxy);
    await set(second, "read", "allow");
    await set(first, "read", "allow");
    await set(first, "calendar-read", "allow");
    const { gmail, answer } = writing(access);
    const { button, confirm } = removing(page, access);
    // The page has heard the last of them: a Remove on an older look would be refused.
    const calendar = access.getByRole("switch", { name: "Read calendar", exact: true });
    for (const each of [gmail, calendar])
      await expect(each).toHaveAttribute("aria-checked", "true");
    // The question gives the keyboard back to the button first; then the access goes, and the
    // button with it.
    await wire.patches();
    await wire.results();
    await confirm();
    await expect(button).toBeFocused();
    await expect.poll(wire.waiting).toBeGreaterThan(0);
    await wire.release();
    await expect(button).toHaveCount(0);
    await expect(access.getByRole("switch", { checked: true })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Ledger 1", exact: true })).toBeFocused();
    await expect(answer).toHaveCount(0);
    await desk.pick(second);
    await expect(gmail).toHaveAttribute("aria-checked", "true");
    expect(removes(proxy)).toBe(1);
    expect(errors).toEqual([]);
    expect(await grantsKept(desk)).toEqual([[second, "read"]]);
  } finally {
    await wire.release().catch(() => {});
    await desk.remove();
    await proxy.close();
  }
});

test("#4026: a refused Remove says so on the account's page under its own bot, whose access still shows, with the keyboard on Remove", async ({
  page,
}) => {
  const wire = await heldBridge(page);
  const desk = await crowdedDesk(page, 2);
  try {
    const { access, made, pick, errors } = desk;
    const [first, second] = made as [string, string];
    const { gmail, answer } = writing(access);
    const { button, confirm } = removing(page, access);
    await staleDraft(desk, wire);
    await confirm();
    await expect(answer).toHaveText("The bot or account has changed.");
    await expect(button).toBeFocused();
    await wire.release();
    // The page hears what changed: the access is all there, and the answer stays.
    const drafts = access.getByRole("switch", { name: "Save drafts", exact: true });
    for (const each of [gmail, drafts]) await expect(each).toHaveAttribute("aria-checked", "true");
    await expect(answer).toHaveText("The bot or account has changed.");
    await expect(button).toBeFocused();
    await pick(second);
    await expect(answer).toHaveCount(0);
    await pick(first);
    await expect(answer).toHaveText("The bot or account has changed.");
    expect(errors).toEqual([]);
    expect(await grantsKept(desk)).toEqual([
      [first, "draft"],
      [first, "read"],
    ]);
  } finally {
    await wire.release().catch(() => {});
    await desk.remove();
  }
});

for (const taken of [false, true])
  test(`#4026: a Remove cut off ${taken ? "after" : "before"} the engine took it, as the engine shuts down, says no answer came, isn't sent again, and leaves what the record says`, async ({
    page,
  }) => {
    const desk = await crowdedDesk(page, 1);
    const proxy = await between(desk.port, undefined, {
      refuse: [],
      ...(taken ? { cut: ["grant.remove"] } : { swallow: ["grant.remove"] }),
    });
    try {
      const { access, made, owner, errors } = desk;
      const first = made[0]!;
      const { gmail, answer } = writing(access);
      const { button, confirm } = removing(page, access);
      await goThrough(desk, proxy);
      await desk.set(first, "read", "allow");
      await expect(gmail).toHaveAttribute("aria-checked", "true");
      await confirm();
      await expect.poll(() => removes(proxy)).toBe(1);
      const held = () => owner.state.connections?.accounts[0]?.bots.length;
      if (taken) await expect.poll(held).toBe(0);
      else expect(held()).toBe(1);
      // Under way still, with nothing said.
      await expect(gmail).toHaveAttribute("aria-busy", "true");
      await expect(answer).toHaveCount(0);

      await desk.halt();
      await expect(gmail).toHaveCount(0);
      await desk.resume();
      await desk.runtime.reattach({
        port: proxy.port,
        engineId: desk.engineId,
        ownerSecret: desk.ownerSecret,
      });
      await expect(gmail).toHaveAttribute("aria-checked", String(!taken));
      await expect(button).toHaveCount(taken ? 0 : 1);
      await expect(answer).toHaveText(
        "No answer came, so this may not have gone through. Check the access shown here before trying again.",
      );
      // Another change goes on this connection, and still no second Remove before it.
      await access.getByRole("switch", { name: "Save drafts", exact: true }).click();
      await expect.poll(() => proxy.sent).toContain("grant.set");
      await expect(answer).toHaveCount(0);
      await expect(access.getByRole("switch", { name: "Save drafts" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      expect(removes(proxy)).toBe(1);
      expect(errors).toEqual([]);
      expect(await grantsKept(desk)).toEqual([
        [first, "draft"],
        ...(taken ? [] : [[first, "read"]]),
      ]);
    } finally {
      await desk.remove();
      await proxy.close();
    }
  });

for (const alone of [false, true])
  test(`#4026: a Remove that answers after its account${alone ? ", the only one," : ""} left the list says nothing, even once the account is back`, async ({
    page,
  }) => {
    const wire = await heldBridge(page);
    const desk = await crowdedDesk(page, 1);
    let omitDesk = false;
    // The stand-in refuses the Remove; the engine's list of accounts changes apart from it.
    const proxy = await between(
      desk.port,
      (frame) => {
        if (omitDesk && frame.t === "shell")
          frame.connections = (frame.connections as { id: string }[]).filter(
            (row) => row.id !== desk.desk,
          );
      },
      { refuse: ["grant.remove"] },
    );
    try {
      const { access, made, set, signIn, errors } = desk;
      if (!alone) await signIn(CLUB);
      await set(made[0]!, "read", "allow");
      await goThrough(desk, proxy);
      const address = access.getByTestId("access-address");
      const { gmail, answer } = writing(access);
      const { button, confirm } = removing(page, access);
      if (!alone)
        await expect(access.getByRole("button", { name: `Switch, ${DESK}` })).toBeVisible();
      await expect(gmail).toHaveAttribute("aria-checked", "true");
      await wire.results();
      await confirm();
      await expect.poll(() => proxy.refused).toEqual(["grant.remove"]);
      await expect.poll(wire.waiting).toBeGreaterThan(0);
      // The account leaves the list before the answer reaches the page: the page shows the other, or
      // none.
      omitDesk = true;
      await set(made[0]!, "draft", "allow");
      if (alone) await expect(address).toHaveCount(0);
      else await expect(address).toHaveText(CLUB);
      await wire.release();
      await expect.poll(wire.waiting).toBe(0);
      if (!alone) await expect(gmail).not.toHaveAttribute("aria-busy");
      await expect(answer).toHaveCount(0);
      // It comes back, and the page with it, its access as it was: still nothing from that Remove.
      omitDesk = false;
      await set(made[0]!, "draft", "off");
      await expect(address).toHaveText(DESK);
      await expect(button).toBeVisible();
      await expect(gmail).toHaveAttribute("aria-checked", "true");
      await expect(gmail).not.toHaveAttribute("aria-busy");
      await expect(answer).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await wire.release().catch(() => {});
      await desk.remove();
      await proxy.close();
    }
  });

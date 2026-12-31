// A bot changes the settings the app keeps on the person's own device when they ask it to in the
// chat (#3873): the app they write from makes the change its own control makes, the chat shows a
// line with Undo, and Undo has the same app put it back. The page here is the app's own, asked
// through the desktop's own host code, with a global in place of the desktop window's channel. The
// engine (accounts-engine.ts) runs scripted agents; nothing is signed in for real.

import { expect, test, type Page } from "@playwright/test";
import { EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  carryOn,
  pageSettings,
  type AppSettingsPart,
} from "../apps/desktop/src/host/app-settings.ts";
import { notificationSettings } from "../apps/desktop/src/main/notification-settings.ts";
import {
  NO_SYSTEM_NOTIFICATIONS,
  startNotifications,
} from "../apps/desktop/src/main/notifications.ts";
import { speechKeyAsks } from "../apps/desktop/src/main/speech-key-asks.ts";
import { bindSpeechServices, speechServices } from "../apps/desktop/src/main/speech-services.ts";
import { updateSettings } from "../apps/desktop/src/main/update/update-settings.ts";
import type {
  AppSettingAnswer,
  AppSettingAsk,
  DesktopUpdateSnapshot,
} from "../packages/core/src/index.ts";
import type { EngineClient } from "../packages/engine-client/src/index.ts";
import { startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });

/** The settings the app on `page` keeps, asked as the desktop app asks its window. */
function settingsOf(page: Page) {
  const part = pageSettings((id, ask) => {
    void page
      .evaluate(
        (given) =>
          (
            globalThis as unknown as {
              clawtrateAppSetting(ask: AppSettingAsk): Promise<AppSettingAnswer>;
            }
          ).clawtrateAppSetting(given),
        ask as AppSettingAsk,
      )
      .then((answer) => part.answered(id, answer));
    return true;
  });
  return part;
}

type Engine = Awaited<ReturnType<typeof startAccountsEngine>>;

/**
 * The owner's app on `page` with the bot Pip open, and `parts` of its settings carried for the
 * engine as the desktop app carries them, until `stop`.
 */
async function withPip(
  page: Page,
  engine: Engine,
  parts: (client: EngineClient) => readonly AppSettingsPart[],
  ownMac = false,
) {
  // "#call <tool> <json>": the bot calls that engine tool, then says what it answered.
  engine.plays.push((text) => {
    const called = /^#call (\S+) (.+)$/.exec(text);
    if (called === null) return undefined;
    const input = JSON.parse(called[2]!) as Record<string, unknown>;
    return [{ type: "tool", id: `call-${called[1]}`, tool: called[1]!, input, tell: true }];
  });
  const url = await engine.openAsOwner(page, { ownMac });
  const client = engine.ownerHost().client as EngineClient;
  if (ownMac)
    client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, bundledEngine: true },
    }));
  const stop = carryOn(client, parts(client), (work) => work(), HOME);
  for (const name of ["Pip", "Otto"])
    await command(url, ({ connection }) => ({
      ...{ type: "createBot", name, avatar: null, account: null, provider: "claude" },
      ...{ model: "default", effort: null, job: "Keeps the notes.", permissions: "ask" },
      stamp: { gatewayId: connection.gatewayId, target: connection.target },
    }));
  await botRow(page, "Pip").click();
  const field = page.getByTestId("composer-input");
  const send = async (text: string) => {
    await field.fill(text);
    await field.press("Enter");
  };
  return { send, stop, lines: page.getByTestId("engine-line") };
}
/** The id the app keeps this engine under. */
const HOME = "a".repeat(32);

for (const width of [1440, 390]) {
  test(`#3873: a bot changes the look of the app and what the chat shows when asked, each with its line, and Undo puts each back, ${width} wide`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      const { send, stop, lines } = await withPip(page, engine, () => [settingsOf(page)]);
      await page.setViewportSize({ width, height: 900 });
      const mode = () => page.evaluate(() => document.documentElement.dataset.theme);

      // Dark until the person picks one. The page follows at once, and the line says so.
      await expect.poll(mode).toBe("dark");
      await send('#call change_app_setting {"setting":"appearance","value":"light"}');
      const look = lines.nth(0);
      const changed = "Pip set Appearance to Light on studio.";
      await expect(look.getByRole("status")).toHaveText(changed);
      await expect.poll(mode).toBe("light");
      await testInfo.attach("done line", {
        body: await page.screenshot(),
        contentType: "image/png",
      });
      await look.getByRole("button", { name: `Undo: ${changed}` }).click();
      await expect(look.getByRole("status")).toHaveText("Appearance is Dark again on studio.");
      await expect(look.getByRole("button")).toHaveCount(0);
      await expect.poll(mode).toBe("dark");
      await testInfo.attach("undone line", {
        ...{ body: await page.screenshot(), contentType: "image/png" },
      });

      // Show commands: the bot's own call shows in the chat, and goes again with Undo.
      await send('#call change_app_setting {"setting":"show_commands","value":"on"}');
      const commands = lines.nth(1);
      await expect(commands.getByRole("status")).toHaveText(
        "Pip turned on Show commands on studio.",
      );
      const kept = () => page.evaluate(() => localStorage.getItem("clawtrate.commands"));
      await expect.poll(kept).toBe("show");
      await commands.getByRole("button", { name: /^Undo/ }).click();
      await expect(commands.getByRole("status")).toHaveText(
        "Show commands is off again on studio.",
      );
      await expect.poll(kept).toBeNull();

      // With the app no longer there, Undo stays, says what to do and changes nothing.
      await send('#call change_app_setting {"setting":"your_messages","value":"neutral"}');
      const messages = lines.nth(2);
      const said = "Pip set Your messages to Neutral on studio.";
      await expect(messages.getByRole("status")).toHaveText(said);
      stop();
      await messages.getByRole("button", { name: `Undo: ${said}` }).click();
      await expect(messages.getByRole("status")).toContainText("Undo didn't go through:");
      await expect(messages.getByRole("button", { name: `Undo: ${said}` })).toBeVisible();
      await expect(lines).toHaveCount(3);
    } finally {
      await engine.remove();
    }
  });
}

test("#3873: a bot turns this device's notifications off for another bot and sets quiet hours when asked, each with its line, and Undo puts each back", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    let kept: string | null = null;
    const saved = () => JSON.parse(kept ?? "{}") as Record<string, unknown>;
    const { send, lines } = await withPip(page, engine, (client) => {
      const current = () => ({ ...client.state, botHomeId: HOME });
      // The desktop app's own notifications, which show none here, over a file of this check's.
      const notifications = startNotifications({
        system: NO_SYSTEM_NOTIFICATIONS,
        file: {
          read: async () => kept,
          write: async (text) => {
            kept = text;
          },
        },
        platform: "darwin",
        focused: () => true,
        current,
        homes: {
          homeClients: () => new Map([[HOME, { state: current(), handlingEvent: () => false }]]),
          useBotHome: () => true,
        },
        now: () => Date.now(),
        setTimer: () => 0,
        clearTimer: () => {},
        changed: () => {},
        chosen: () => {},
      });
      return [notificationSettings(notifications, () => ({ locale: "en-US" }), Date.now)];
    });

    await send(
      '#call change_app_setting {"setting":"bot_notifications","value":"off","bot":"Otto"}',
    );
    const otto = lines.nth(0);
    const off = "Pip turned off notifications from Otto on studio.";
    await expect(otto.getByRole("status")).toHaveText(off);
    await expect.poll(() => (saved().off as unknown[] | undefined)?.length).toBe(1);
    await otto.getByRole("button", { name: `Undo: ${off}` }).click();
    await expect(otto.getByRole("status")).toHaveText(
      "Notifications from Otto are on again on studio.",
    );
    await expect.poll(() => (saved().off as unknown[]).length).toBe(0);

    // Off for a while (#5081): the line has its end, and the bot's switch stays as it was.
    await send(
      '#call change_app_setting {"setting":"bot_notifications","value":"off","until":"hour","bot":"Otto"}',
    );
    const hour = lines.nth(1);
    await expect(hour.getByRole("status")).toHaveText(
      /^Pip turned off notifications from Otto on studio until [A-Z][a-z]+day, \d{1,2}(:\d\d)? [AP]M\.$/,
    );
    await expect.poll(() => (saved().offFor as unknown[] | undefined)?.length).toBe(1);
    expect(saved().off).toEqual([]);
    await hour.getByRole("button", { name: /^Undo: Pip turned off/ }).click();
    await expect(hour.getByRole("status")).toHaveText(
      "Notifications from Otto are on again on studio.",
    );
    await expect.poll(() => saved().offFor).toBeUndefined();

    await send('#call change_app_setting {"setting":"quiet_hours","value":"22:00-08:00"}');
    const quiet = lines.nth(2);
    const hours = "Pip set quiet hours on studio: 10 PM to 8 AM.";
    await expect(quiet.getByRole("status")).toHaveText(hours);
    await expect.poll(() => saved().quiet).toMatchObject({ on: true });
    await quiet.getByRole("button", { name: `Undo: ${hours}` }).click();
    await expect(quiet.getByRole("status")).toHaveText("Quiet hours are off again on studio.");
    await expect(lines).toHaveCount(3);
  } finally {
    await engine.remove();
  }
});

test("#3873: a bot sets this app's updates to Beta and back and downloads one when asked, each with its line, and the restart stays the person's", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    // A copy of the app that can update itself; no feed is read and nothing is downloaded.
    let at: DesktopUpdateSnapshot = {
      revision: 0,
      runningVersion: "1.3.0",
      runningTrack: "stable",
      selectedTrack: "stable",
      pendingTrack: null,
      tracks: [
        { track: "stable", source: "updates.example" },
        { track: "nightly", source: "updates.example" },
      ],
      ...{ lastCheck: null, preferenceIssue: null, lastAttempt: null },
      state: { kind: "not-checked" },
      install: { kind: "unavailable-in-this-build", reason: "no-verified-download" },
    };
    const becomes = async (next: Partial<DesktopUpdateSnapshot>) => {
      at = { ...at, ...next, revision: at.revision + 1 };
      return { outcome: "accepted" as const, snapshot: at };
    };
    const version = "1.4.0";
    const { send, lines } = await withPip(page, engine, () => [
      updateSettings({
        get: () => at,
        chooseTrack: (track) => becomes({ selectedTrack: track }),
        check: () =>
          becomes({ state: { kind: "offered", version, releaseDate: "", offerId: "one" } }),
        download: () =>
          becomes({ state: { kind: "downloading", version, received: 0, expected: 9 } }),
      }),
    ]);

    await send('#call change_app_setting {"setting":"update_channel","value":"beta"}');
    const beta = "Pip set updates to Beta on studio.";
    const channel = lines.nth(0);
    await expect(channel.getByRole("status")).toHaveText(beta);
    expect(at.selectedTrack).toBe("nightly");
    await channel.getByRole("button", { name: `Undo: ${beta}` }).click();
    await expect(channel.getByRole("status")).toHaveText(
      "Updates are set to Stable again on studio.",
    );
    expect(at.selectedTrack).toBe("stable");

    await send('#call check_app_update {"download":true}');
    await expect(
      page.getByText("Pip started downloading Clawtrate 1.4.0 on studio.", { exact: true }).first(),
    ).toBeVisible();
    // The bot started a download. Only the person can restart, if the app offers it later.
    await expect(
      page
        .getByText("The person can check Settings › Updates there and restart if offered.")
        .first(),
    ).toBeVisible();
    expect(at.state.kind).toBe("downloading");
    expect(at.install).toEqual({
      kind: "unavailable-in-this-build",
      reason: "no-verified-download",
    });
    // It is only told: there is nothing to undo.
    await expect(page.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
  } finally {
    await engine.remove();
  }
});

/**
 * Made up. No service gave it out, and none is asked. It has no digit and no letter from a to f, so
 * no id, hash or time holds a piece of it by chance.
 */
const KEY = "zonk-yurt-VOWS-grunt-moth-quiz";

/**
 * The desktop's own main process side of the speech services for `page`, in `folder`, on a stand-in
 * for the system's storage and one for the service, which answers `answer.status`.
 */
async function speechHost(page: Page, folder: string) {
  const answer = { status: 401 };
  const sent: string[] = [];
  const box = {
    available: async () => true,
    encrypt: async (text: string) => Buffer.from(text).map((byte) => byte ^ 0xa5),
    decrypt: async (data: Uint8Array) => Buffer.from(data.map((byte) => byte ^ 0xa5)).toString(),
  };
  let host: ReturnType<typeof bindSpeechServices> | undefined;
  const store = speechServices(
    folder,
    () => box as never,
    () => host?.tell(),
    async (url) => {
      sent.push(String(url));
      return Response.json({ text: "" }, { status: answer.status });
    },
  );
  const asks = speechKeyAsks({
    services: () => store.now(),
    microphone: () => false,
    hasPage: () => true,
    changed: () => host?.tell(),
  });
  let handle: (event: unknown, ...args: unknown[]) => unknown = () => null;
  const contents = Object.assign(new EventEmitter(), {
    ipc: { handle: (_: string, given: typeof handle) => void (handle = given) },
    send: (_: string, now: unknown) =>
      void page
        .evaluate(
          (said) =>
            (
              globalThis as unknown as { clawtrateSpeechSaid?(now: unknown): void }
            ).clawtrateSpeechSaid?.(said),
          now,
        )
        .catch(() => {}),
  });
  host = bindSpeechServices({ webContents: contents } as never, store, () => () => true, asks);
  await page.exposeFunction("clawtrateSpeechHost", (...args: unknown[]) =>
    handle({ sender: contents }, ...args),
  );
  return { answer, sent, store, part: asks.part };
}

for (const width of [1440, 390]) {
  test(`#5132: asked for dictation with the person's own key, a bot shows the way to its page, hears only what came of it, and no part of the key is in the engine or on its socket, ${width} wide`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const folder = mkdtempSync(join(tmpdir(), "clawtrate-voice-key-"));
    const engine = await startAccountsEngine({ claude: true, codex: true });
    const frames: string[] = [];
    page.on("websocket", (socket) => {
      for (const event of ["framesent", "framereceived"] as const)
        socket.on(event as "framesent", ({ payload }) => void frames.push(String(payload)));
    });
    try {
      const host = await speechHost(page, folder);
      const { send, lines } = await withPip(page, engine, () => [host.part], true);
      await page.setViewportSize({ width, height: 900 });
      const line = page.getByTestId("voice-key-line");
      const sheet = page.getByTestId("speech-sheet");
      const field = sheet.getByLabel("OpenAI API key");
      const said = (text: string) =>
        expect(page.getByTestId("transcript").getByText(text).first()).toBeVisible();
      // A phone's page is one step further from the chat.
      const leaveSettings = async () => {
        for (let press = 0; press < (width < 640 ? 2 : 1); press += 1)
          await page.keyboard.press("Escape");
        await expect(page.getByTestId("voice-page")).toHaveCount(0);
      };
      const ask = () => send('#call open_voice_settings {"service":"openai"}');

      await ask();
      await expect(line.getByRole("status")).toHaveText(
        "In Voice settings, paste your OpenAI API key and press Use OpenAI.",
      );
      await line.getByRole("button", { name: "Open Voice settings" }).click();
      await field.fill(KEY);
      await sheet.getByRole("button", { name: "Use OpenAI" }).click();
      await expect(sheet.getByRole("alert")).toHaveText(
        "OpenAI refused the key. Paste another one.",
      );
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
      await leaveSettings();
      await said("OpenAI refused the key. This is for Clawtrate on studio.");
      // The line stays, and the next try waits on it.
      await expect(line).toHaveCount(1);
      await ask();
      host.answer.status = 200;
      await line.getByRole("button", { name: "Open Voice settings" }).click();
      await field.fill(KEY);
      await sheet.getByRole("button", { name: "Use OpenAI" }).click();
      await expect(sheet).toHaveCount(0);
      await leaveSettings();
      const hidden =
        "The Dictate button is hidden because Show microphone is off. This is for Clawtrate on studio.";
      await said(`Your OpenAI key works. Dictation uses it now. ${hidden}`);
      await expect(line).toHaveCount(0);
      // It is no line of the record: nothing to undo, and nothing after the page loads again.
      await expect(lines).toHaveCount(0);
      expect(host.store.now()).toMatchObject({ dictation: "openai", keys: ["openai"] });
      expect(host.sent).toHaveLength(2);

      // The key stays while this Mac does the work, and the line asks for the press alone.
      await host.store.leave("device");
      await ask();
      await expect(line.getByRole("status")).toHaveText(
        "Your OpenAI key is saved. In Voice settings, press Use OpenAI.",
      );
      await line.getByRole("button", { name: "Open Voice settings" }).click();
      await sheet.getByRole("button", { name: "Use OpenAI" }).click();
      await expect(sheet).toHaveCount(0);
      await leaveSettings();
      const saved = "Dictation uses the OpenAI key you saved earlier.";
      await said(`${saved} ${hidden}`);
      // Already in use. Wait for this reply's link, since the earlier refusal has one too.
      const speechLinks = page
        .getByTestId("transcript")
        .getByRole("button", { name: "Open speech key" });
      const before = await speechLinks.count();
      await ask();
      await expect(speechLinks).toHaveCount(before + 1);
      await expect(line).toHaveCount(0);
      expect(host.sent).toHaveLength(2);
      await expect(speechLinks.last()).toBeVisible();

      const shown = await page.evaluate(() => document.documentElement.outerHTML);
      await engine.close();
      const kept = [engine.home, folder].flatMap((at) =>
        readdirSync(at, { recursive: true, withFileTypes: true })
          .filter((each) => each.isFile())
          .map((each) => [each.name, readFileSync(join(each.parentPath, each.name), "latin1")]),
      );
      expect(frames.length).toBeGreaterThan(0);
      expect(kept.length).toBeGreaterThan(1);
      const everywhere = [["the page", shown], ["the socket", frames.join("\n")], ...kept];
      const found = everywhere.flatMap(([where, text]) =>
        Array.from({ length: KEY.length - 5 }, (_, at) => KEY.slice(at, at + 6))
          .filter((piece) => text!.includes(piece))
          .map((piece) => `${piece} in ${where}`),
      );
      expect(found, "parts of the key").toEqual([]);
    } finally {
      await engine.remove();
      rmSync(folder, { recursive: true, force: true });
    }
  });
}

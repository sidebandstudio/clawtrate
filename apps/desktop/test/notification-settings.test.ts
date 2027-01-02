// The notifications a bot changes on this device when the person asks it to (#3873), over the
// host's own notifications with a stand-in for the system's: no real one is ever shown by a test.
import type { AppSettingAnswer, AppSettingAsk, NoticeState, Task } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  clockName,
  NOTIFICATION_SETTINGS,
  notificationSettings,
} from "../src/main/notification-settings.ts";
import { startNotifications } from "../src/main/notifications.ts";
import { APP_SETTINGS } from "../../../packages/engine/src/app-settings.ts";

const HERE = "a".repeat(32);
const THERE = "b".repeat(32);
const chat = (key: string, botId: string) => ({ key, botId, sessionId: `s-${key}` }) as Task;

/** What the app shows of one engine: Ada and Otto, with a chat of Ada's. */
function shows(gatewayId: string, chatKey: string): NoticeState & { botHomeId: string } {
  const stamp = { gatewayId, target: 1, connectedAt: 5 };
  return {
    connection: { status: "connected", ...stamp },
    discovery: { tasksRead: stamp, botsRead: stamp },
    bots: [
      { id: "ada", name: "Ada" },
      { id: "otto", name: "Otto" },
    ],
    tasksByBot: { ada: [chat(chatKey, "ada")], otto: [] },
    botHomeId: gatewayId === "g-here" ? HERE : THERE,
  } as never;
}

async function app(
  file: object | null = null,
  { failing = false, unread = false, platform = "darwin", supported = true } = {},
) {
  const [here, there] = [shows("g-here", "t-1"), shows("g-there", "t-2")];
  const clients = new Map(
    [here, there].map((state) => [state.botHomeId, { state, handlingEvent: () => true }]),
  );
  let kept = file === null ? null : JSON.stringify(file);
  const clock = { now: 0 };
  const notifications = startNotifications({
    system: { show: () => null, supported: () => supported },
    file: {
      read: async () => {
        if (unread) throw new Error("EBUSY");
        return kept;
      },
      async write(text) {
        if (failing) throw new Error("disk full");
        kept = text;
      },
    },
    platform,
    focused: () => false,
    // The window shows the first engine.
    current: () => here,
    homes: { homeClients: () => clients, useBotHome: () => true },
    now: () => clock.now,
    setTimer: () => 0,
    clearTimer: () => {},
    changed: () => {},
    chosen: () => {},
  });
  await notifications.ready;
  await notifications.get();
  const part = notificationSettings(
    notifications,
    () => ({ locale: "en-US" }),
    () => clock.now,
  );
  const from =
    (state: NoticeState & { botHomeId: string }) =>
    async (ask: AppSettingAsk): Promise<AppSettingAnswer> =>
      part.ask(ask, { id: state.botHomeId, state });
  const asks = { ask: from(here), askThere: from(there) };
  return { notifications, ...asks, clock, kept: () => JSON.parse(kept!) };
}
const set = (setting: string, value: string, of?: string) =>
  ({ do: "set", setting, value, ...(of !== undefined && { of }) }) as const;
const ON = { value: "on", name: "On" };
const OFF = { value: "off", name: "Off" };

describe("#3873: a bot changes the notifications of the device it was asked from", () => {
  it("#7235: a bot never reports or changes guesses while the settings are unreadable", async () => {
    const { ask } = await app(null, { unread: true });
    expect(await ask({ do: "read" })).toEqual({ refused: "not-here" });
    expect(await ask(set("notifications", "on"))).toEqual({ refused: "not-here" });
  });

  it("#3873: every one of them is one the engine's tools name", () => {
    expect(Object.keys(APP_SETTINGS)).toEqual(expect.arrayContaining([...NOTIFICATION_SETTINGS]));
  });

  it("#3873: all notifications go off and on again, and what was set for each bot stays", async () => {
    const { ask, kept } = await app({ off: ["otto"] });
    expect(await ask(set("notifications", "off"))).toEqual({ set: { from: ON, to: OFF } });
    expect(kept()).toMatchObject({ enabled: false, off: ["otto"] });
    const back = { do: "put-back", setting: "notifications", value: "on", was: "off" } as const;
    expect(await ask(back)).toEqual({ set: { from: OFF, to: ON } });
    expect(kept()).toMatchObject({ enabled: true, off: ["otto"] });
  });

  it("#3873: one bot's go off on the engine that asked alone, also one the window doesn't show", async () => {
    const { ask, askThere, notifications } = await app();
    expect(await askThere(set("bot_notifications", "off", "otto"))).toEqual({
      set: { from: ON, to: OFF },
    });
    expect(notifications.offIn(THERE)).toEqual([{ id: "otto", until: null }]);
    expect(notifications.offIn(HERE)).toEqual([]);
    expect(await ask(set("bot_notifications", "off", "nobody"))).toEqual({ refused: "not-found" });
    expect(await ask(set("bot_notifications", "off"))).toEqual({ refused: "not-found" });
  });

  it("#3873: a chat gets a setting of its own and follows its bot again, and another engine's chat isn't touched", async () => {
    const { ask, askThere, notifications } = await app();
    const FOLLOWS = { value: "bot", name: "the same as Ada's" };
    expect(await askThere(set("chat_notifications", "off", "t-2"))).toEqual({
      set: { from: FOLLOWS, to: OFF },
    });
    expect((await notifications.get()).tasks).toEqual([
      { gatewayId: "g-there", taskKey: "t-2", sessionId: "s-t-2", on: false },
    ]);
    expect(await ask(set("chat_notifications", "off", "t-2"))).toEqual({ refused: "not-found" });
    const back = {
      ...set("chat_notifications", "bot", "t-2"),
      do: "put-back",
      was: "off",
    } as const;
    expect(await askThere(back)).toEqual({ set: { from: OFF, to: FOLLOWS } });
    expect((await notifications.get()).tasks).toEqual([]);
  });

  it("#3873: quiet hours take their times, go off keeping them, and Undo brings both back", async () => {
    const { ask, notifications } = await app();
    const first = await ask(set("quiet_hours", "23:30-07:00"));
    expect(first).toEqual({
      set: {
        from: { value: "off 22:00-08:00", name: "Off" },
        to: { value: "on 23:30-07:00", name: "11:30 PM to 7 AM" },
      },
    });
    expect(await ask(set("quiet_hours", "off"))).toMatchObject({
      set: { to: { value: "off 23:30-07:00", name: "Off" } },
    });
    expect(await ask(set("quiet_hours", "on"))).toMatchObject({
      set: { to: { value: "on 23:30-07:00" } },
    });
    const back = { value: "off 22:00-08:00", was: "on 23:30-07:00" };
    await ask({ do: "put-back", setting: "quiet_hours", ...back });
    expect((await notifications.get()).quiet).toEqual({
      ...{ on: false, from: { hour: 22, minute: 0 }, to: { hour: 8, minute: 0 } },
    });
    for (const bad of ["", "25:00-08:00", "10-8", "on tomorrow", "on 22:00"])
      expect(await ask(set("quiet_hours", bad)), bad).toEqual({ refused: "not-found" });
  });

  it("#3873: while notifications are off here nothing else of them changes, as their controls can't be pressed", async () => {
    const { ask, kept } = await app({ enabled: false, off: [] });
    for (const each of [
      set("bot_notifications", "off", "otto"),
      set("chat_notifications", "off", "t-1"),
      set("quiet_hours", "on"),
    ])
      expect(await ask(each), each.setting).toEqual({ refused: "notifications-off" });
    expect(kept()).toEqual({ enabled: false, off: [] });
  });

  it("#3873: one that couldn't be kept changes nothing, and one changed since isn't put back", async () => {
    const full = await app(null, { failing: true });
    expect(await full.ask(set("notifications", "off"))).toEqual({ refused: "not-saved" });
    expect((await full.notifications.get()).enabled).toBe(true);
    const { ask } = await app({ quiet: { on: true } });
    const back = { value: "off 22:00-08:00", was: "on 21:00-06:00" };
    expect(await ask({ do: "put-back", setting: "quiet_hours", ...back })).toEqual({
      refused: "changed",
    });
  });

  it("#3873: a read gives each by name, with the bots they are off for and the chat it is asked in", async () => {
    const { ask, askThere, clock } = await app({ off: [`${HERE}:otto`], quiet: { on: true } });
    clock.now = new Date(2026, 11, 23, 17, 5).getTime();
    expect(await ask({ do: "read", of: "t-1" })).toEqual({
      settings: [
        { setting: "notifications", name: "On" },
        { setting: "bot_notifications", name: "Off for some bots", choices: ["Otto"] },
        { setting: "chat_notifications", name: "the same as Ada's" },
        { setting: "quiet_hours", name: "10 PM to 8 AM" },
        // For a time the person means, such as "for two hours".
        { setting: "device_time", name: "Wednesday, 17:05" },
      ],
    });
    expect(await askThere({ do: "read" })).toMatchObject({
      settings: [{}, { name: "On for every bot" }, { setting: "quiet_hours" }, {}],
    });
  });

  it("#6985: on a Linux computer that can't show notifications a read says so, not only On", async () => {
    /** The name a read gives this device's notifications. */
    const said = async ({ ask }: Awaited<ReturnType<typeof app>>) => {
      const answer = await ask({ do: "read" });
      return "settings" in answer
        ? answer.settings.find(({ setting }) => setting === "notifications")?.name
        : answer;
    };
    const without = await app(null, { platform: "linux", supported: false });
    expect(await said(without)).toBe("On, but this system can't show notifications");
    // Turned off here, it is off whatever the system can show.
    await without.ask(set("notifications", "off"));
    expect(await said(without)).toBe("Off");
    // One that can, and a Mac whatever Electron says, are only On.
    expect(await said(await app(null, { platform: "linux" }))).toBe("On");
    expect(await said(await app(null, { platform: "darwin", supported: false }))).toBe("On");
  });

  describe("off for a while (#5081)", () => {
    /** Monday 21 December 2026 by this device's clock. */
    const at = (hour: number, minute = 0) => new Date(2026, 11, 21, hour, minute).getTime();
    const ending = (until: number, name: string, then = "") => ({
      ...{ value: `off until ${until}${then}`, name },
    });
    const FOLLOWS = { value: "bot", name: "the same as Ada's" };
    const back = (setting: string, value: string, was: string, of?: string) =>
      ({ ...set(setting, value, of), do: "put-back", was }) as const;
    const started = async (file: object | null = null) => {
      const run = await app(file);
      run.clock.now = at(17, 40);
      return run;
    };

    it("#5081: each of the three is the moment its own menu makes", async () => {
      const { ask, notifications } = await started();
      const morning = at(8) + 86_400_000;
      expect(await ask(set("notifications", "off morning"))).toEqual({
        set: { from: ON, to: ending(morning, "Tuesday, 8 AM") },
      });
      expect((await notifications.get()).forAWhile).toMatchObject({ device: morning });
      expect(await ask(set("notifications", "off 21:30"))).toMatchObject({
        set: { to: ending(at(21, 30), "Monday, 9:30 PM") },
      });
      expect(await ask(set("notifications", "off hour"))).toMatchObject({
        set: { to: ending(at(18, 40), "Monday, 6:40 PM") },
      });
      for (const bad of ["off", "off soon", "off 25:00", `off until ${at(20)}`].slice(1))
        expect(await ask(set("notifications", bad)), bad).toEqual({ refused: "not-found" });
    });

    it("#5081: what is off for a while isn't on: turned on by a bot it comes on, and Undo brings its end back", async () => {
      const { ask, askThere, notifications } = await started();
      const until = ending(at(18, 40), "Monday, 6:40 PM");
      // A bot of an engine the window doesn't show, there alone.
      await askThere(set("bot_notifications", "off hour", "otto"));
      expect(notifications.offIn(THERE)).toEqual([{ id: "otto", until: at(18, 40) }]);
      expect(notifications.offIn(HERE)).toEqual([]);
      expect(await askThere(set("bot_notifications", "on", "otto"))).toEqual({
        set: { from: until, to: ON },
      });
      expect(notifications.offIn(THERE)).toEqual([]);
      expect(await askThere(back("bot_notifications", until.value, "on", "otto"))).toEqual({
        set: { from: ON, to: until },
      });
      expect(notifications.offIn(THERE)).toEqual([{ id: "otto", until: at(18, 40) }]);
      // This device's the same way; while it is off for a while nothing else of them changes.
      await ask(set("notifications", "off hour"));
      expect(await ask(set("bot_notifications", "off", "otto"))).toEqual({
        refused: "notifications-off",
      });
      expect(await ask(set("notifications", "on"))).toEqual({ set: { from: until, to: ON } });
    });

    it("#5081: a chat of any engine takes an end, and Undo knows whether it follows its bot or was on", async () => {
      const { ask, askThere, notifications } = await started();
      const until = ending(at(18, 40), "Monday, 6:40 PM");
      expect(await askThere(set("chat_notifications", "off hour", "t-2"))).toEqual({
        set: { from: FOLLOWS, to: until },
      });
      const undone = back("chat_notifications", "bot", until.value, "t-2");
      expect(await askThere(undone)).toEqual({ set: { from: until, to: FOLLOWS } });
      await ask(set("chat_notifications", "on", "t-1"));
      const then = ending(at(18, 40), "Monday, 6:40 PM", " then on");
      expect(await ask(set("chat_notifications", "off hour", "t-1"))).toEqual({
        set: { from: ON, to: then },
      });
      await ask(set("chat_notifications", "bot", "t-1"));
      await ask(back("chat_notifications", then.value, "bot", "t-1"));
      expect(await notifications.get()).toMatchObject({
        tasks: [{ taskKey: "t-1", on: true }],
        forAWhile: { tasks: [{ taskKey: "t-1", until: at(18, 40) }] },
      });
    });

    it("#5081: an end that is over by the Undo isn't put back, and says so", async () => {
      const { ask, clock, notifications } = await started();
      await ask(set("notifications", "off hour"));
      await ask(set("notifications", "on"));
      clock.now = at(18, 40);
      const undo = back("notifications", `off until ${at(18, 40)}`, "on");
      expect(await ask(undo)).toEqual({ refused: "passed" });
      expect((await notifications.get()).forAWhile).toBeUndefined();
    });

    it("#5081: a read says until when", async () => {
      const { ask } = await started();
      await ask(set("bot_notifications", "off hour", "otto"));
      await ask(set("chat_notifications", "off morning", "t-1"));
      await ask(set("notifications", "off 21:00"));
      expect(await ask({ do: "read", of: "t-1" })).toMatchObject({
        settings: [
          { setting: "notifications", name: "Off until Monday, 9 PM" },
          { setting: "bot_notifications", choices: ["Otto until Monday, 6:40 PM"] },
          { setting: "chat_notifications", name: "Off until Tuesday, 8 AM" },
          {},
          { setting: "device_time", name: "Monday, 17:40" },
        ],
      });
    });

    it("#5081: after an end has passed by itself, Undo still puts back what was there before it", async () => {
      const { ask, askThere, clock, notifications } = await started({ off: ["otto"] });
      const hour = ending(at(18, 40), "Monday, 6:40 PM");
      const morning = at(8) + 86_400_000;
      // What was off without an end is off again.
      expect(await ask(set("bot_notifications", "off hour", "otto"))).toEqual({
        set: { from: OFF, to: hour },
      });
      await ask(set("chat_notifications", "off", "t-1"));
      await ask(set("chat_notifications", "off hour", "t-1"));
      // An hour in place of an end that still stands gives way to that one, also in a chat that was on.
      await askThere(set("chat_notifications", "on", "t-2"));
      await askThere(set("chat_notifications", "off morning", "t-2"));
      await askThere(set("chat_notifications", "off hour", "t-2"));
      await ask(set("notifications", "off morning"));
      await ask(set("notifications", "off hour"));
      clock.now = at(18, 40);
      expect(await ask(back("bot_notifications", "off", hour.value, "otto"))).toEqual({
        set: { from: ON, to: OFF },
      });
      expect(notifications.offIn(HERE)).toEqual([{ id: "otto", until: null }]);
      expect(await ask(back("chat_notifications", "off", hour.value, "t-1"))).toEqual({
        set: { from: FOLLOWS, to: OFF },
      });
      const on = " then on";
      const chat = back("chat_notifications", `off until ${morning}${on}`, hour.value + on, "t-2");
      expect(await askThere(chat)).toEqual({
        set: { from: ON, to: ending(morning, "Tuesday, 8 AM", on) },
      });
      expect(await ask(back("notifications", `off until ${morning}`, hour.value))).toEqual({
        set: { from: ON, to: ending(morning, "Tuesday, 8 AM") },
      });
    });

    it("#5081: an Undo of an end that has passed is refused once somebody set something else", async () => {
      const { ask, clock } = await started();
      const { value } = ending(at(18, 40), "");
      await ask(set("bot_notifications", "off hour", "otto"));
      // Before its end, what it leaves behind is a change by somebody.
      await ask(set("bot_notifications", "on", "otto"));
      expect(await ask(back("bot_notifications", "off", value, "otto"))).toEqual({
        refused: "changed",
      });
      await ask(set("chat_notifications", "off hour", "t-1"));
      clock.now = at(18, 40);
      await ask(set("chat_notifications", "off", "t-1"));
      expect(await ask(back("chat_notifications", "on", value, "t-1"))).toEqual({
        refused: "changed",
      });
    });
  });

  it("#3873: a time is written the way this device writes it", () => {
    const [ten, half] = [
      { hour: 22, minute: 0 },
      { hour: 7, minute: 30 },
    ];
    expect([ten, half].map((at) => clockName(at, { locale: "en-US" }))).toEqual([
      "10 PM",
      "7:30 AM",
    ]);
    expect([ten, half].map((at) => clockName(at, { locale: "en-GB" }))).toEqual(["22:00", "07:30"]);
    expect(clockName(ten, { locale: "en-US", hour12: false })).toBe("22:00");
    expect(clockName(ten, { locale: "en-GB", hour12: true })).toBe("10 pm");
  });
});

// The notifications a bot changes on this device when the person asks it to from here (#3873), each
// with the write its own control in Settings or a chat's Details makes. A bot and a chat are taken
// only from what the app shows of the engine that asked, never of another one.
import {
  changeAppSetting,
  endOnWeekday,
  DEVICE_TIME,
  offUntil,
  QUIET_HOURS_DEFAULT,
  stillOff,
  timeWords,
  type AppSettingAnswer,
  type AppSettingValue,
  type ClockStyle,
  type ClockTime,
  type NoticeState,
  type NotificationsSnapshot,
  type NotifyTask,
  type OffFor,
  type OffWhat,
  type QuietHours,
  type TaskNotify,
} from "@clawtrate/core";
import type { AppSettingsPart, AskingHome } from "../host/app-settings.ts";
import { parseClockTime, type DesktopNotifier } from "./notifications.ts";

export const NOTIFICATION_SETTINGS = [
  "notifications",
  "bot_notifications",
  "chat_notifications",
  "quiet_hours",
] as const;

/** A time of day as Settings shows it on this device. */
export const clockName = ({ hour, minute }: ClockTime, style: ClockStyle): string =>
  timeWords(new Date(2000, 0, 1, hour, minute), style);

/**
 * The system's locale as a tag a clock can be written in, or none. On Linux it can carry a POSIX
 * modifier, as `en-US@posix` does where LANG is C.UTF-8, and a time written in it would throw.
 */
export function clockLocale(system: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(system.split("@")[0])[0];
  } catch {
    return undefined;
  }
}

const two = (n: number) => String(n).padStart(2, "0");
const timesOf = ({ from, to }: QuietHours) =>
  [from, to].map(({ hour, minute }) => `${two(hour)}:${two(minute)}`).join("-");
/** Quiet hours as a value: whether they are on, and their times, which stay while they are off. */
const quietValue = (quiet: QuietHours) => `${quiet.on ? "on" : "off"} ${timesOf(quiet)}`;
/** Quiet hours from `on`, `off`, their times, or both as `quietValue` has them. */
function quietOf(given: string, now: QuietHours): QuietHours | undefined {
  const [, state, times] = /^(?:(on|off)(?: |$))?(\d\d:\d\d-\d\d:\d\d)?$/.exec(given) ?? [];
  if (state === undefined && times === undefined) return undefined;
  const on = state !== "off";
  if (times === undefined) return { ...now, on };
  const [from, to] = times.split("-").map((time) => {
    const [hour, minute] = time.split(":").map(Number);
    return parseClockTime({ hour, minute });
  });
  return from && to ? { on, from, to } : undefined;
}

const switched = (on: boolean): AppSettingValue =>
  on ? { value: "on", name: "On" } : { value: "off", name: "Off" };

/** Off until a moment, as a value: a chat's own setting is on afterwards where it says so. */
const endValue = (until: number, on = false) => `off until ${until}${on ? " then on" : ""}`;
function endOf(value: string): { until: number; on: boolean } | undefined {
  const [, until, on] = /^off until (\d{1,16})( then on)?$/.exec(value) ?? [];
  return until === undefined ? undefined : { until: Number(until), on: on !== undefined };
}
/** For how long a bot asked them to be off: `off hour`, `off morning` or `off 21:30`. */
function offForOf(given: string): OffFor | undefined {
  const [, how, hour, minute] = /^off (hour|morning|(\d\d):(\d\d))$/.exec(given) ?? [];
  if (how === "hour" || how === "morning") return how;
  return parseClockTime({ hour: Number(hour), minute: Number(minute) }) ?? undefined;
}

/** One setting as it is in `at`, and its write; null where this app has nothing of the kind. */
type Setting = {
  now(at: NotificationsSnapshot): AppSettingValue;
  /** What an end leaves behind once it has passed, by whether it says that it is on then. */
  after(on: boolean): string;
  /** The value given, as `now` has it; undefined for one there isn't. */
  find(given: string, at: NotificationsSnapshot): string | undefined;
  set(value: string): Promise<NotificationsSnapshot>;
} | null;

export function notificationSettings(
  notifications: Pick<
    DesktopNotifier,
    "get" | "setEnabled" | "setBotIn" | "offIn" | "setQuiet" | "setTask" | "setOffUntilIn"
  >,
  clock: () => ClockStyle,
  time: () => number,
): AppSettingsPart {
  /** Off until a moment. Its name is that end by its weekday, as it is read after that day too. */
  const ended = (until: number, on?: boolean): AppSettingValue => ({
    value: endValue(until, on),
    name: endOnWeekday(until, clock()),
  });
  const named = (value: AppSettingValue) =>
    endOf(value.value) ? `Off until ${value.name}` : value.name;
  /** On, off, or off for a while, which is from now on. */
  const switchOf = (given: string, { quiet }: NotificationsSnapshot, on = false) => {
    if (["on", "off"].includes(given) || endOf(given)) return given;
    const offFor = offForOf(given);
    return offFor && endValue(offUntil(offFor, new Date(time()), quiet), on);
  };
  const pause = (home: AskingHome, what: OffWhat, value: string) => {
    const end = endOf(value);
    return end && notifications.setOffUntilIn(home, what, end.until, end.on);
  };
  const deviceNow = ({ enabled, forAWhile }: NotificationsSnapshot) =>
    forAWhile?.device == null ? switched(enabled) : ended(forAWhile.device);
  const quietName = (quiet: QuietHours) =>
    quiet.on ? `${clockName(quiet.from, clock())} to ${clockName(quiet.to, clock())}` : "Off";
  const settings: Record<
    (typeof NOTIFICATION_SETTINGS)[number],
    (home: AskingHome, of: string | undefined) => Setting
  > = {
    notifications: (home) => ({
      now: deviceNow,
      after: () => "on",
      find: switchOf,
      set: (value) => pause(home, "device", value) ?? notifications.setEnabled(value === "on"),
    }),
    bot_notifications(home, of) {
      const { id, state } = home;
      const bot = state.bots.find((each) => each.id === of);
      return bot === undefined
        ? null
        : {
            now() {
              const off = notifications.offIn(id).find((each) => each.id === bot.id);
              return off?.until == null ? switched(off === undefined) : ended(off.until);
            },
            after: () => "on",
            find: switchOf,
            set: (value) =>
              pause(home, { botId: bot.id }, value) ??
              notifications.setBotIn(id, bot.id, value === "on"),
          };
    },
    chat_notifications(home, of) {
      const chat = chatIn(home.state, of);
      if (chat === undefined) return null;
      const { task } = chat;
      const same = (each: NotifyTask) =>
        each.gatewayId === task.gatewayId &&
        each.taskKey === task.taskKey &&
        each.sessionId === task.sessionId;
      return {
        now({ tasks, forAWhile }) {
          const own = tasks.find(same);
          const until = forAWhile?.tasks.find(same)?.until;
          if (until !== undefined) return ended(until, own?.on);
          return own === undefined
            ? { value: "bot", name: `the same as ${chat.bot}'s` }
            : switched(own.on);
        },
        after: (on) => (on ? "on" : "bot"),
        find: (given, at) =>
          given === "bot" ? given : switchOf(given, at, at.tasks.find(same)?.on),
        set: (value) =>
          pause(home, { task }, value) ??
          notifications.setTask(task, value as TaskNotify, home.state),
      };
    },
    quiet_hours: () => ({
      now: ({ quiet }) => ({ value: quietValue(quiet), name: quietName(quiet) }),
      // They have none.
      after: () => "",
      find(given, { quiet }) {
        const next = quietOf(given, quiet);
        return next && quietValue(next);
      },
      set: (value) => notifications.setQuiet(quietOf(value, QUIET_HOURS_DEFAULT)),
    }),
  };

  return {
    settings: NOTIFICATION_SETTINGS,
    async ask(ask, home): Promise<AppSettingAnswer> {
      let at = await notifications.get();
      if (at.unread) return { refused: "not-here" };
      if (ask.do === "read") {
        const off = notifications.offIn(home.id);
        const names = home.state.bots.flatMap(({ id, name }) => {
          const until = off.find((each) => each.id === id)?.until;
          if (until === undefined) return [];
          return until === null ? [name] : [`${name} until ${endOnWeekday(until, clock())}`];
        });
        const chat = settings.chat_notifications(home, ask.of);
        const { system, quiet } = at;
        const device = deviceNow(at);
        return {
          settings: [
            {
              setting: "notifications",
              // On here, and yet none come: the person turned them off for the app in the system.
              name:
                device.value === "on" && system === "off"
                  ? "On, but off in the system's settings"
                  : named(device),
            },
            {
              setting: "bot_notifications",
              ...(names.length === 0
                ? { name: "On for every bot" }
                : { name: "Off for some bots", choices: names.slice(0, MAX_NAMED) }),
            },
            ...(chat ? [{ setting: "chat_notifications", name: named(chat.now(at)) }] : []),
            { setting: "quiet_hours", name: quietName(quiet) },
            {
              setting: DEVICE_TIME,
              name: endOnWeekday(time(), { locale: "en-GB", hour12: false }),
            },
          ],
        };
      }
      const name = NOTIFICATION_SETTINGS.find((each) => each === ask.setting);
      const setting = name && settings[name](home, ask.of);
      const value = setting?.find(ask.value, at);
      if (!setting || value === undefined) return { refused: "not-found" };
      // An end is put back as the moment it was, and is never one a request made up.
      const end = endOf(ask.value);
      if (end && ask.do !== "put-back") return { refused: "not-found" };
      if (end && !stillOff(end.until, time())) return { refused: "passed" };
      const now = () => setting.now(at);
      // An end that has passed leaves what it was over: that is no change by anybody since.
      const was = ask.do === "put-back" ? ask.was : undefined;
      const over = was === undefined ? undefined : endOf(was);
      const left = over && !stillOff(over.until, time()) ? setting.after(over.on) : was;
      // As its control, which can't be pressed while notifications are off here.
      if (name !== "notifications" && deviceNow(at).value !== "on" && now().value !== value)
        return { refused: "notifications-off" };
      return changeAppSetting(
        now,
        (next) =>
          setting.set(next).then(
            (kept) => {
              at = kept;
              return true;
            },
            // Its file wasn't written, and nothing was taken.
            () => false,
          ),
        value,
        left,
      );
    },
  };
}

/** The most bots named in an answer. */
const MAX_NAMED = 64;

/** The chat `of` as the app lists it for the engine that asked, and its bot's name. */
function chatIn(
  { bots, tasksByBot, connection }: NoticeState,
  of: string | undefined,
): { task: NotifyTask; bot: string } | undefined {
  for (const [botId, tasks] of Object.entries(tasksByBot)) {
    const task = tasks.find(({ key }) => key === of);
    if (task === undefined || !connection.gatewayId || !task.sessionId) continue;
    return {
      task: { gatewayId: connection.gatewayId, taskKey: task.key, sessionId: task.sessionId },
      bot: bots.find(({ id }) => id === botId)?.name ?? "its bot",
    };
  }
  return undefined;
}

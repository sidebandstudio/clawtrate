// The settings Clawtrate's app keeps on the device it runs on, as a bot changes them from its chat
// (#3873). They are the app's, never the engine's: the engine hands one request to the app the
// person's own message came from, and to no other, and reads back what that app did. The app decides
// what it does. Nothing of a request is written to the record: it lives while the call that made it
// waits, so an app that opens later is never sent it. The line of a change is the one every bot-made
// change has (`setting-changes.ts`), written from the app's answer; for its Undo the server first has
// the same app put back what was there, and only then marks the line.

import { randomUUID } from "node:crypto";
import { cleanText } from "@clawtrate/agents";
import type { NotPutBack } from "./computer-renames.ts";
import { THIS_COMPUTER } from "./computer-requests.ts";
import { SETTING_CHANGE_CHANGED_SINCE, settingKey, settingWritten } from "./setting-written.ts";
import type { TurnClock } from "./turns/runner.ts";
import type { Decider } from "./types.ts";
import type { AppSettingsRequest, SettingChange } from "./wire/frames.ts";

/** One of the app's settings, as a bot names it and a line says it. */
export interface AppSetting {
  /** Where the person changes it. */
  readonly place: string;
  /** What it is called where a sentence starts, and inside one where that differs. */
  readonly title: string;
  readonly inside?: string;
  /** What a sentence says between it and its value; "is" where absent. */
  readonly are?: string;
  /** The values a bot may give; absent where they are the app's own names. */
  readonly values?: readonly string[];
  /** Whose it is, where a device has one for each: a bot's or a chat's. */
  readonly of?: "bot" | "chat";
}

const SWITCH = ["on", "off"] as const;
const APPEARANCE = "Settings › Appearance";
const ADVANCED = "Settings › Advanced";
const NOTIFICATIONS = "Settings › Notifications";
/** Where the app's own updates are, and its Restart to Update. */
export const APP_UPDATES_PLACE = "Settings › Updates";

/** Every setting of the app's a bot changes. The app keeps its own list of them. */
export const APP_SETTINGS = {
  appearance: { place: APPEARANCE, title: "Appearance", values: ["light", "dark", "system"] },
  theme: { place: APPEARANCE, title: "The theme", inside: "the theme" },
  your_messages: { place: APPEARANCE, title: "Your messages", values: ["accent", "neutral"] },
  sidebar_pictures: {
    place: APPEARANCE,
    title: "Sidebar pictures",
    values: ["small", "medium", "large"],
  },
  show_commands: { place: ADVANCED, title: "Show commands", values: SWITCH },
  show_thinking: { place: ADVANCED, title: "Show thinking", values: SWITCH },
  notifications: {
    ...{ place: NOTIFICATIONS, title: "Notifications", inside: "notifications" },
    ...{ are: "are", values: SWITCH },
  },
  bot_notifications: {
    ...{ place: NOTIFICATIONS, title: "Notifications", inside: "notifications" },
    ...{ are: "are", values: SWITCH, of: "bot" },
  },
  chat_notifications: {
    ...{ place: "the chat's Details", title: "Notifications", inside: "notifications" },
    ...{ are: "are", values: ["on", "off", "bot"], of: "chat" },
  },
  quiet_hours: {
    ...{ place: NOTIFICATIONS, title: "Quiet hours", inside: "quiet hours", are: "are" },
  },
  update_channel: {
    ...{ place: APP_UPDATES_PLACE, title: "Updates", inside: "updates", are: "are set to" },
    values: ["stable", "beta"],
  },
} as const satisfies Record<string, AppSetting>;
export type AppSettingName = keyof typeof APP_SETTINGS;

export const isAppSettingName = (value: unknown): value is AppSettingName =>
  typeof value === "string" && Object.hasOwn(APP_SETTINGS, value);
const settingOf = (name: AppSettingName): AppSetting => APP_SETTINGS[name];

/** The most characters of a value as its app keeps it, and of what a line calls it. */
export const APP_VALUE_CHARS = 300;
export const APP_NAME_CHARS = 60;
/** The most names one setting's answer lists. */
const MAX_CHOICES = 64;

/** A setting's value: as the app keeps it, to put it back, and as a line says it. */
export interface AppValue {
  value: string;
  name: string;
}

/** The times quiet hours are from and until, as a bot gives them. */
const HOURS = /^([01]?\d|2[0-3]):([0-5]\d)\s*[-–]\s*([01]?\d|2[0-3]):([0-5]\d)$/;
/** A time of day, as a bot gives one. */
const CLOCK = /^([01]?\d|2[0-3]):([0-5]\d)$/;
/** Quiet hours as an app keeps them: whether they are on, and their times, which stay while off. */
const QUIET = /^(on|off) ([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;

/** What an app's read has beside its settings: its device's clock, as "Wednesday, 17:40". */
const DEVICE_TIME = "device_time";
/** Off until a moment (#5081), as an app keeps it; a chat's own setting may be on after it. */
const OFF_UNTIL = /^off until \d{1,16}(?: then on)?$/;
/** Whether `value` is off until a moment. Its name is that end, by the device's clock. */
export const hasEnd = ({ value }: Pick<AppValue, "value">): boolean => OFF_UNTIL.test(value);

/**
 * The end a bot gave notifications that go off, as the app is sent it: in an hour, tomorrow morning
 * or the next time the device's clock shows a time. Undefined for anything else.
 */
export function appEndOf(name: AppSettingName, until: string): string | undefined {
  const given = until.trim().toLowerCase();
  const time = CLOCK.exec(given);
  const end = time ? `${time[1]!.padStart(2, "0")}:${time[2]}` : given;
  return isNotifications(name) && (time || ["hour", "morning"].includes(end))
    ? `off ${end}`
    : undefined;
}
/** Whether it is about whether notifications come, which can be off for a while. */
const isNotifications = (name: string) => name.endsWith("notifications");

/** A value a bot gave, as the app is sent it; undefined for one the setting doesn't have. */
export function appValueOf(name: AppSettingName, given: string): string | undefined {
  const { values } = settingOf(name);
  const value = given.trim();
  if (name === "quiet_hours") {
    if (["on", "off"].includes(value.toLowerCase())) return value.toLowerCase();
    const [from, to] = [HOURS.exec(value)].flatMap(
      (at) => at && [`${at[1]!.padStart(2, "0")}:${at[2]}`, `${at[3]!.padStart(2, "0")}:${at[4]}`],
    );
    // From and until the same minute is no time at all.
    return from == null || from === to ? undefined : `${from}-${to}`;
  }
  if (values === undefined) return nameOf(value) === value ? value : undefined;
  return values.find((each) => each === value.toLowerCase());
}

export type AppRefusal =
  /** It isn't on the app's own list of what a bot may change, or the app doesn't know it. */
  | "not-allowed"
  /** The app has no such value: `choices` are the ones it has. */
  | "not-found"
  /** It isn't what an Undo says it was set to any more. */
  | "changed"
  /** The person is editing a theme, which a pick would close. */
  | "busy"
  /** Notifications are off on that device, where nothing else of them can be changed. */
  | "notifications-off"
  /** The end an Undo would put back is over. */
  | "passed"
  /** That copy of the app doesn't show the setting now. */
  | "not-here"
  /** The device didn't keep it, so nothing was changed. */
  | "not-saved"
  /** The app has no window open, which holds this setting. */
  | "no-window"
  /** Its window didn't answer: whether it was changed isn't known. */
  | "no-answer";
const REFUSALS: readonly AppRefusal[] = [
  "not-allowed",
  "not-found",
  "changed",
  "busy",
  "notifications-off",
  "passed",
  "not-here",
  "not-saved",
  "no-window",
  "no-answer",
];

/** What the app says of its own update. */
const UPDATE_STATES = ["none", "offered", "downloading", "ready", "failed", "busy"] as const;
export interface AppUpdate {
  state: (typeof UPDATE_STATES)[number];
  /** The version it is of; with `none`, the one that is running. */
  version?: string;
  /** This request began the download. */
  started?: true;
  /** That Mac installs it by itself once it is idle, as the person set it. */
  byItself?: true;
}

/** The setting an app names when it has a page for a speech service's key (#5132). */
export const SPEECH_KEY = "speech_key";
/** The speech services with such a page, by what the app knows each as, and what each is called. */
export const SPEECH_SERVICES = { openai: "OpenAI", elevenlabs: "ElevenLabs" } as const;
/**
 * What came of the person's key on that page: all the engine and a bot are ever told of one. An
 * answer with anything beside these is dropped whole (`checkedAppAnswer`).
 */
const KEY_RESULTS = [
  "works",
  "refused",
  "unchecked",
  "no-credit",
  "not-allowed",
  "kept",
  "in-use",
  "closed",
  "later",
] as const;
export interface AppKey {
  result: (typeof KEY_RESULTS)[number];
  /** Whether that app shows its microphone, which Dictate needs. */
  microphone: boolean;
}
/** How long a bot waits for the person to add a key: as long as for a sign-in. */
export const KEY_LIMIT_MS = 10 * 60_000;

/** What an app answered, after the engine checked its shape. */
export type AppAnswer =
  /** `time`: what that device's clock shows. */
  | { settings: { setting: AppSettingName; name: string; choices?: string[] }[]; time?: string }
  /** `stays`: the Beta version that goes on running until a newer Stable one is out. */
  | { set: { from: AppValue; to: AppValue; stays?: string } }
  | { update: AppUpdate }
  | { key: AppKey }
  | { refused: AppRefusal; choices?: string[] };

/** How a request ended, for the tool to word. */
export type AppOutcome =
  | { kind: "answered"; answer: AppAnswer }
  /** That app isn't connected. */
  | { kind: "closed" }
  /** It is, and doesn't carry this: an older one. */
  | { kind: "older" }
  /** Its connection went before it answered: whether it was done isn't known. */
  | { kind: "gone" }
  /** The call ended first. */
  | { kind: "ended" }
  /** The person added no key in time (`KEY_LIMIT_MS`). */
  | { kind: "late" };

/** What the engine server knows of the app a message came from. */
export interface AppDevice {
  /** Its device's name as the engine has it. */
  name: string | undefined;
  phone: boolean;
  /** Whether that app is connected now, whatever it carries. */
  open: boolean;
}

/** One connection whose app carries these requests, as the engine server knows it. */
export interface AppCarrier {
  /** Where its messages come from: a device's id, or `THIS_COMPUTER`. */
  readonly from: string;
  /** Whether it may still be asked, by the server's own checks. */
  eligible(): boolean;
  carries(setting: string): boolean;
  send(request: AppSettingsRequest): void;
}

export interface AppRequests {
  /** Adds a carrier; what it returns takes it away again, as its connection closes. */
  join(carrier: AppCarrier): () => void;
  /** Takes the answer to `requestId` once, only from the connection it was sent to; else false. */
  answer(carrier: AppCarrier, requestId: unknown, answer: unknown): boolean;
  /** Tells it how the server knows an app by where its messages come from. */
  knows(look: (from: string) => AppDevice | undefined): void;
  device(from: string): AppDevice | undefined;
  /**
   * Asks the app `from`, never another one. With `signal`, it ends once that aborts; without, only
   * the answer or the end of its connection settles it, so what an app did is never left unsaid.
   */
  ask(
    from: string,
    asked: Omit<AppSettingsRequest, "requestId">,
    signal?: AbortSignal,
  ): Promise<AppOutcome>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const keysAre = (value: Record<string, unknown>, required: string[], optional: string[] = []) =>
  required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every((key) => required.includes(key) || optional.includes(key));

function nameOf(value: unknown): string | undefined {
  const name = typeof value === "string" ? cleanText(value, APP_NAME_CHARS) : "";
  return name === "" ? undefined : name;
}

/** The first of the names an app lists: it may have more, as with themes the person made. */
const choicesOf = (value: unknown): string[] | undefined =>
  Array.isArray(value)
    ? value.slice(0, MAX_CHOICES).flatMap((each: unknown) => nameOf(each) ?? [])
    : undefined;

const valueOf = (value: unknown): AppValue | undefined => {
  if (!isRecord(value) || !keysAre(value, ["value", "name"])) return undefined;
  const name = nameOf(value.name);
  const kept = value.value;
  return name !== undefined &&
    typeof kept === "string" &&
    kept !== "" &&
    kept.length <= APP_VALUE_CHARS
    ? { value: kept, name }
    : undefined;
};

/** An app's answer to `asked`, checked and cleaned; undefined for anything else. */
export function checkedAppAnswer(
  { do: act, setting }: Pick<AppSettingsRequest, "do" | "setting">,
  value: unknown,
): AppAnswer | undefined {
  if (!isRecord(value)) return undefined;
  // Fixed words and a yes or no, with nothing beside them: whatever else came in it, came from
  // where a key was typed.
  if (act === "open" && !Object.hasOwn(value, "refused")) {
    const { key } = value;
    if (!keysAre(value, ["key"]) || !isRecord(key) || !keysAre(key, ["result", "microphone"]))
      return undefined;
    const result = KEY_RESULTS.find((each) => each === key.result);
    const { microphone } = key;
    return result === undefined || typeof microphone !== "boolean"
      ? undefined
      : { key: { result, microphone } };
  }
  if (Object.hasOwn(value, "refused")) {
    const refused = REFUSALS.find((each) => each === value.refused);
    if (act === "open" && Object.keys(value).length > 1) return undefined;
    if (refused === undefined || !keysAre(value, ["refused"], ["choices"])) return undefined;
    if (value.choices === undefined) return { refused };
    const choices = choicesOf(value.choices);
    return choices && { refused, choices };
  }
  if (act === "read") {
    if (!keysAre(value, ["settings"]) || !Array.isArray(value.settings)) return undefined;
    const settings = value.settings.flatMap((each: unknown) => {
      // One a newer app has that this engine doesn't know is left out.
      if (!isRecord(each) || !isAppSettingName(each.setting)) return [];
      const [name, choices] = [nameOf(each.name), choicesOf(each.choices)];
      return name === undefined
        ? []
        : [{ setting: each.setting, name, ...(choices && { choices }) }];
    });
    const clock = value.settings.find((each) => isRecord(each) && each.setting === DEVICE_TIME);
    const time = nameOf((clock as Record<string, unknown> | undefined)?.name);
    return { settings: settings.slice(0, MAX_CHOICES), ...(time !== undefined && { time }) };
  }
  if (act === "check" || act === "download") {
    const { update } = value;
    if (!keysAre(value, ["update"]) || !isRecord(update)) return undefined;
    const state = UPDATE_STATES.find((each) => each === update.state);
    const version = nameOf(update.version);
    const bare = state === "failed" || state === "busy";
    if (state === undefined || !keysAre(update, ["state"], ["version", "started", "byItself"]))
      return undefined;
    if (!bare && version === undefined) return undefined;
    const started = act === "download" && state === "downloading" && update.started === true;
    const byItself = (started || state === "ready") && update.byItself === true;
    return {
      update: {
        state,
        ...(!bare && version !== undefined && { version }),
        ...(started && { started }),
        ...(byItself && { byItself }),
      },
    };
  }
  if (
    !keysAre(value, ["set"]) ||
    !isRecord(value.set) ||
    !keysAre(value.set, ["from", "to"], ["stays"])
  )
    return undefined;
  const stays = nameOf(value.set.stays);
  const [from, to] = [valueOf(value.set.from), valueOf(value.set.to)];
  if (from === undefined || to === undefined || !isAppSettingName(setting)) return undefined;
  // A line goes by the value where the setting has fixed ones: anything else isn't one.
  const { values } = settingOf(setting);
  const fits = ({ value: each }: AppValue) =>
    setting === "quiet_hours"
      ? QUIET.test(each)
      : values === undefined ||
        values.includes(each) ||
        (isNotifications(setting) && hasEnd({ value: each }));
  return fits(from) && fits(to) ? { set: { from, to, ...(stays && { stays }) } } : undefined;
}

/** `after` runs what it is given once so many milliseconds have passed; what it returns calls that off. */
export function createAppRequests(after: TurnClock["after"]): AppRequests {
  /** Each carrier, by when it joined: the newest last. */
  const carriers: AppCarrier[] = [];
  const waiting = new Map<
    string,
    {
      asked: Omit<AppSettingsRequest, "requestId">;
      carrier: AppCarrier;
      settle: (outcome: AppOutcome) => void;
    }
  >();
  let look: (from: string) => AppDevice | undefined = () => undefined;
  return {
    join(carrier) {
      carriers.push(carrier);
      return () => {
        const at = carriers.indexOf(carrier);
        if (at === -1) return;
        carriers.splice(at, 1);
        for (const each of waiting.values())
          if (each.carrier === carrier) each.settle({ kind: "gone" });
      };
    },
    answer(carrier, requestId, value) {
      const held = typeof requestId === "string" ? waiting.get(requestId) : undefined;
      if (held === undefined || held.carrier !== carrier) return false;
      const answer = carrier.eligible() ? checkedAppAnswer(held.asked, value) : undefined;
      // A shape it doesn't know is as good as no answer: whether it did anything isn't known.
      held.settle(answer === undefined ? { kind: "gone" } : { kind: "answered", answer });
      return true;
    },
    knows(how) {
      look = how;
    },
    device: (from) => look(from),
    ask(from, asked, signal) {
      if (signal?.aborted) return Promise.resolve({ kind: "ended" });
      // The newest connection of that app: an earlier one may not have been seen to close yet.
      const carrier = carriers.findLast((each) => each.from === from && each.eligible());
      if (carrier === undefined)
        return Promise.resolve({ kind: look(from)?.open === true ? "older" : "closed" });
      // An app that carries the channel its updates come from looks for one too.
      const update = asked.do === "check" || asked.do === "download";
      const setting = update ? "update_channel" : asked.setting;
      if (setting !== undefined && !carrier.carries(setting))
        return Promise.resolve({ kind: "older" });
      const requestId = randomUUID();
      // The chat a read is asked in says nothing to an app that keeps nothing of a chat.
      const { of: _, ...rest } = asked;
      const sent = asked.do === "read" && !carrier.carries("chat_notifications") ? rest : asked;
      return new Promise<AppOutcome>((resolve) => {
        const ended = () => settle({ kind: "ended" });
        const settle = (outcome: AppOutcome) => {
          if (!waiting.delete(requestId)) return;
          signal?.removeEventListener("abort", ended);
          cancel?.();
          resolve(outcome);
        };
        const cancel =
          asked.do === "open" ? after(KEY_LIMIT_MS, () => settle({ kind: "late" })) : undefined;
        waiting.set(requestId, { asked, carrier, settle });
        signal?.addEventListener("abort", ended);
        carrier.send({ requestId, ...sent });
      });
    },
  };
}

const PREFIX = settingKey("app-setting", "");
/** Whether a line's setting is one of the app's, which only that app can put back. */
export const isAppSettingKey = (setting: string): boolean => setting.startsWith(PREFIX);

/** Where a change was made, and the name then of the bot it is about, or whose chat it is. */
export interface AppChangeAt {
  device?: string;
  about?: string;
}

/**
 * What a line keeps of the change: its app, the setting, the bot or chat it is `of`, and its value
 * before and after.
 */
export function appSettingChange({ setting: key, from, to }: SettingChange) {
  const [app, setting, of] = key.slice(PREFIX.length).split("/") as [
    ...[app: string, setting: AppSettingName],
    of?: string,
  ];
  return { app, setting, of, from: from as AppValue, to: to as AppValue & AppChangeAt };
}

const onDevice = (device: string | undefined) => (device === undefined ? "" : ` on ${device}`);
const isSwitch = (setting: AppSettingName) => settingOf(setting).values === SWITCH;
/** Whether quiet hours are off, by the value the app keeps. */
const isOff = ({ value }: AppValue) => value.startsWith("off ");
/** What a setting is called where a sentence starts, of the bot or chat `about`. */
export const appSettingTitle = (setting: AppSettingName, about?: string): string => {
  const { title, of } = settingOf(setting);
  if (of === undefined) return title;
  return of === "chat" ? `${title} for this chat` : `${title} from ${about ?? "that bot"}`;
};
export const isOrAre = (setting: AppSettingName): string => settingOf(setting).are ?? "is";

/** What a person reads of a change and of its Undo. */
export const APP_SETTING_WORDS = {
  said(
    bot: string,
    setting: AppSettingName,
    to: AppValue,
    { device, about, own }: AppChangeAt & { own?: boolean },
  ) {
    const { title, inside = title } = settingOf(setting);
    const until = hasEnd(to) ? ` until ${to.name}` : "";
    const turned = `${bot} turned ${until === "" ? to.value : "off"}`;
    if (setting === "quiet_hours")
      return isOff(to)
        ? `${bot} turned off ${inside}${onDevice(device)}.`
        : `${bot} set ${inside}${onDevice(device)}: ${to.name}.`;
    if (setting === "bot_notifications")
      return own
        ? `${turned} its own ${inside}${onDevice(device)}${until}.`
        : `${turned} ${inside} from ${about ?? "that bot"}${onDevice(device)}${until}.`;
    if (setting === "chat_notifications")
      return to.value === "bot"
        ? `${appSettingTitle(setting)} now follow ${bot}'s${onDevice(device)}.`
        : `${turned} ${inside} for this chat${onDevice(device)}${until}.`;
    return isSwitch(setting)
      ? `${turned} ${inside}${onDevice(device)}${until}.`
      : `${bot} set ${inside} to ${to.name}${onDevice(device)}.`;
  },
  undone(setting: AppSettingName, from: AppValue, { device, about }: AppChangeAt) {
    const title = appSettingTitle(setting, about);
    if (hasEnd(from))
      return `${title} ${isOrAre(setting)} off again${onDevice(device)} until ${from.name}.`;
    if (setting === "chat_notifications" && from.value === "bot")
      return `${title} follow ${about ?? "its bot"}'s again${onDevice(device)}.`;
    const fixed = isSwitch(setting) || setting === "chat_notifications";
    const now = setting === "quiet_hours" && isOff(from) ? "off" : fixed ? from.value : from.name;
    return `${title} ${isOrAre(setting)} ${now} again${onDevice(device)}.`;
  },
  /** Why an Undo is refused, said after "Undo didn't go through:". */
  noApp: (device: string | undefined) =>
    `Open Clawtrate on ${device ?? "that device"} to change this back.`,
  olderApp: (device: string | undefined) =>
    `Update Clawtrate on ${device ?? "that device"} to change this back.`,
  notPaired: "That app isn't paired here any more. Change it in its own Settings.",
  /** Said by itself (`undo-unknown`): the app may have put it back before it closed. */
  gone: (device: string | undefined) =>
    `Clawtrate on ${device ?? "that device"} closed before it answered, so Undo may not have gone ` +
    "through. Open it there, then try again.",
  busy: (device: string | undefined) =>
    `A theme is being edited on ${device ?? "that device"}. Try again once that's done.`,
  notificationsOff: (device: string | undefined) =>
    `Notifications are off on ${device ?? "that device"}. Turn them on there first.`,
  passed: "That time has passed, so nothing was changed.",
  notSaved: (device: string | undefined) =>
    `Clawtrate on ${device ?? "that device"} couldn't save it. Try again.`,
  /** The line of a download a bot began. It has no Undo: the person restarts to it, or doesn't. */
  downloading: (bot: string, version: string, device: string | undefined) =>
    `${bot} started downloading Clawtrate ${version}${onDevice(device)}.`,
  notThere: (name: string) => `${name} isn't there any more, so nothing was changed.`,
} as const;

/** The sentence of a change's line once it is undone. */
export const appSettingUndone = (change: SettingChange): string => {
  const { setting, from, to } = appSettingChange(change);
  return APP_SETTING_WORDS.undone(setting, from, to);
};

export const APP_SETTING_DECIDERS: Record<string, Decider> = {
  /**
   * The engine's, for a setting the app `app` changed for the bot `botId` in its task `taskId`; no
   * client sends it. It is only told: the app did it, so the line comes also after a Stop. The lines
   * of earlier changes of that setting there lose their Undo.
   */
  "app-setting.changed.bot"(state, command, newId) {
    const { botId, taskId, app, setting, of, from, to, device } = command.payload;
    const bot = typeof botId === "string" ? state.bot(botId) : undefined;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (bot === undefined || task === undefined || task.botId !== bot.id)
      return { refused: "That task is not the bot's." };
    const name = setting as AppSettingName;
    // The bot it is about, by its name now; a chat's is its own bot, whose setting it may follow.
    const about = settingOf(name).of === "chat" ? bot : state.bot(String(of));
    const at: AppChangeAt = {
      ...(typeof device === "string" && { device }),
      ...(about !== undefined && { about: about.name }),
    };
    const key = [`${PREFIX}${String(app)}`, name, ...(typeof of === "string" ? [of] : [])].join(
      "/",
    );
    const after = to as AppValue;
    const change: SettingChange = {
      ...{ changeId: command.id, setting: key, botId: bot.id, from },
      ...{ to: { ...after, ...at }, undone: false },
    };
    return {
      events: [
        ...settingWritten(state, key, command.id),
        {
          kind: "message.sent",
          taskId: task.id,
          payload: {
            messageId: newId(),
            role: "system",
            text: APP_SETTING_WORDS.said(bot.name, name, after, { ...at, own: of === bot.id }),
            status: "whole",
            ordinal: (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1,
            change,
          },
        },
      ],
      effects: [],
    };
  },
  /** The engine's, told of a download the app of `device` began for a bot; no client sends it. */
  "app-update.downloading.bot"(state, { payload }, newId) {
    const { botId, taskId, version, device } = payload;
    const bot = typeof botId === "string" ? state.bot(botId) : undefined;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (bot === undefined || task === undefined || task.botId !== bot.id)
      return { refused: "That task is not the bot's." };
    const on = typeof device === "string" ? device : undefined;
    return {
      events: [
        {
          kind: "message.sent",
          taskId: task.id,
          payload: {
            messageId: newId(),
            role: "system",
            text: APP_SETTING_WORDS.downloading(bot.name, String(version), on),
            status: "whole",
            ordinal: (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1,
          },
        },
      ],
      effects: [],
    };
  },
};

/**
 * Has the app of the change `change` put back what was there, while what the change set still stands;
 * undefined once it has. An app where it is back already says so too, so an Undo pressed again after
 * its answer was lost ends the same.
 */
export async function putAppSettingBack(
  requests: AppRequests,
  change: SettingChange,
): Promise<NotPutBack | undefined> {
  const W = APP_SETTING_WORDS;
  const { app, setting, of, from, to } = appSettingChange(change);
  const known = requests.device(app);
  if (known === undefined && app !== THIS_COMPUTER) return { reason: W.notPaired };
  const device = known?.name ?? to.device;
  const again = (reason: string): NotPutBack => ({ reason, kind: "undo-unfinished" });
  const unknown: NotPutBack = { reason: W.gone(device), kind: "undo-unknown" };
  const outcome = await requests.ask(app, {
    ...{ do: "put-back", setting, value: from.value, was: to.value },
    ...(of !== undefined && { of }),
  });
  if (outcome.kind === "closed") return again(W.noApp(device));
  if (outcome.kind === "older") return again(W.olderApp(device));
  if (outcome.kind !== "answered") return unknown;
  const { answer } = outcome;
  if ("set" in answer) return undefined;
  if (!("refused" in answer)) return unknown;
  switch (answer.refused) {
    case "no-window":
      return again(W.noApp(device));
    case "no-answer":
      return unknown;
    case "busy":
      return again(W.busy(device));
    case "notifications-off":
      return again(W.notificationsOff(device));
    case "passed":
      return { reason: W.passed };
    case "not-saved":
      return again(W.notSaved(device));
    case "not-allowed":
      return again(W.olderApp(device));
    case "not-here":
      return { reason: W.notThere("That setting") };
    case "not-found":
      return {
        reason: W.notThere(
          of === undefined ? from.name : setting === "chat_notifications" ? "That chat" : to.about!,
        ),
      };
    case "changed":
      return { reason: SETTING_CHANGE_CHANGED_SINCE };
  }
}

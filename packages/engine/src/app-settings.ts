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
import type { Decider } from "./types.ts";
import type { AppSettingsRequest, SettingChange } from "./wire/frames.ts";

/** One of the app's settings, as a bot names it and a line says it. */
export interface AppSetting {
  /** Where the person changes it. */
  readonly place: string;
  /** What it is called where a sentence starts, and inside one where that differs. */
  readonly title: string;
  readonly inside?: string;
  /** The values a bot may give; absent where they are the app's own names. */
  readonly values?: readonly string[];
}

const SWITCH = ["on", "off"] as const;
const APPEARANCE = "Settings › Appearance";
const ADVANCED = "Settings › Advanced";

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

/** A value a bot gave, as the app is sent it; undefined for one the setting doesn't have. */
export function appValueOf(name: AppSettingName, given: string): string | undefined {
  const { values } = settingOf(name);
  const value = given.trim();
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
  "not-saved",
  "no-window",
  "no-answer",
];

/** What an app answered, after the engine checked its shape. */
export type AppAnswer =
  | { settings: { setting: AppSettingName; name: string; choices?: string[] }[] }
  | { set: { from: AppValue; to: AppValue } }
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
  | { kind: "ended" };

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
  if (Object.hasOwn(value, "refused")) {
    const refused = REFUSALS.find((each) => each === value.refused);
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
    return { settings: settings.slice(0, MAX_CHOICES) };
  }
  if (!keysAre(value, ["set"]) || !isRecord(value.set) || !keysAre(value.set, ["from", "to"]))
    return undefined;
  const [from, to] = [valueOf(value.set.from), valueOf(value.set.to)];
  if (from === undefined || to === undefined || !isAppSettingName(setting)) return undefined;
  // A line says a switch's own value: anything else isn't one.
  const { values } = settingOf(setting);
  const fits = ({ value: each }: AppValue) => values !== SWITCH || values.includes(each as "on");
  return fits(from) && fits(to) ? { set: { from, to } } : undefined;
}

export function createAppRequests(): AppRequests {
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
      if (asked.setting !== undefined && !carrier.carries(asked.setting))
        return Promise.resolve({ kind: "older" });
      const requestId = randomUUID();
      return new Promise<AppOutcome>((resolve) => {
        const ended = () => settle({ kind: "ended" });
        const settle = (outcome: AppOutcome) => {
          if (!waiting.delete(requestId)) return;
          signal?.removeEventListener("abort", ended);
          resolve(outcome);
        };
        waiting.set(requestId, { asked, carrier, settle });
        signal?.addEventListener("abort", ended);
        carrier.send({ requestId, ...asked });
      });
    },
  };
}

const PREFIX = settingKey("app-setting", "");
/** Whether a line's setting is one of the app's, which only that app can put back. */
export const isAppSettingKey = (setting: string): boolean => setting.startsWith(PREFIX);

/** What a line keeps of the change: its app, the setting, and its value before and after. */
export function appSettingChange({ setting: key, from, to }: SettingChange) {
  const [app, setting] = key.slice(PREFIX.length).split("/") as [string, AppSettingName];
  return { app, setting, from: from as AppValue, to: to as AppValue & { device?: string } };
}

const onDevice = (device: string | undefined) => (device === undefined ? "" : ` on ${device}`);
const isSwitch = (setting: AppSettingName) => settingOf(setting).values === SWITCH;

/** What a person reads of a change and of its Undo. */
export const APP_SETTING_WORDS = {
  said(bot: string, setting: AppSettingName, to: AppValue, device: string | undefined) {
    const { title, inside = title } = settingOf(setting);
    return isSwitch(setting)
      ? `${bot} turned ${to.value} ${inside}${onDevice(device)}.`
      : `${bot} set ${inside} to ${to.name}${onDevice(device)}.`;
  },
  undone: (setting: AppSettingName, from: AppValue, device: string | undefined) =>
    `${settingOf(setting).title} is ${isSwitch(setting) ? from.value : from.name} again${onDevice(device)}.`,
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
  notSaved: (device: string | undefined) =>
    `Clawtrate on ${device ?? "that device"} couldn't save it. Try again.`,
  notThere: (name: string) => `${name} isn't there any more, so nothing was changed.`,
} as const;

/** The sentence of a change's line once it is undone. */
export const appSettingUndone = (change: SettingChange): string => {
  const { setting, from, to } = appSettingChange(change);
  return APP_SETTING_WORDS.undone(setting, from, to.device);
};

export const APP_SETTING_DECIDERS: Record<string, Decider> = {
  /**
   * The engine's, for a setting the app `app` changed for the bot `botId` in its task `taskId`; no
   * client sends it. It is only told: the app did it, so the line comes also after a Stop. The lines
   * of earlier changes of that setting there lose their Undo.
   */
  "app-setting.changed.bot"(state, command, newId) {
    const { botId, taskId, app, setting, from, to, device } = command.payload;
    const bot = typeof botId === "string" ? state.bot(botId) : undefined;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (bot === undefined || task === undefined || task.botId !== bot.id)
      return { refused: "That task is not the bot's." };
    const named = typeof device === "string" ? device : undefined;
    const key = `${PREFIX}${String(app)}/${String(setting)}`;
    const after = to as AppValue;
    const change: SettingChange = {
      ...{ changeId: command.id, setting: key, botId: bot.id, from },
      ...{ to: { ...after, ...(named !== undefined && { device: named }) }, undone: false },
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
            text: APP_SETTING_WORDS.said(bot.name, setting as AppSettingName, after, named),
            status: "whole",
            ordinal: (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1,
            change,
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
  const { app, setting, from, to } = appSettingChange(change);
  const known = requests.device(app);
  if (known === undefined && app !== THIS_COMPUTER) return { reason: W.notPaired };
  const device = known?.name ?? to.device;
  const again = (reason: string): NotPutBack => ({ reason, kind: "undo-unfinished" });
  const unknown: NotPutBack = { reason: W.gone(device), kind: "undo-unknown" };
  const outcome = await requests.ask(app, {
    ...{ do: "put-back", setting, value: from.value, was: to.value },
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
    case "not-saved":
      return again(W.notSaved(device));
    case "not-allowed":
      return again(W.olderApp(device));
    case "not-found":
      return { reason: W.notThere(from.name) };
    case "changed":
      return { reason: SETTING_CHANGE_CHANGED_SINCE };
  }
}

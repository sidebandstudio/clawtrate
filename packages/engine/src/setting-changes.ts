// A bot's change to one of Clawtrate's settings from its chat (#3873). One table holds every
// setting a bot changes this way: the command a person's own button sends for it, and its
// sentences. A change is that command and its line, in one commit: a refused write, as after a
// Stop, writes no line. The line keeps the whole sentence as the message's text and the change
// beside it (`Message.change`), never in `line`, so an app that doesn't know it shows the sentence
// as it is, without Undo. One Undo, `setting.undo`, puts any of them back while no newer write of
// the same setting stands: the setting's own command marks the lines it comes after
// (`settingWritten`), whoever sent it, a person in Settings too.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { INSTALL_CALL, isInstallKey } from "./agents/install-line.ts";
import { appSettingUndone, isAppSettingKey } from "./app-settings.ts";
import { ACCESS_SETTINGS, NAMES_SHOWN } from "./bots/access-settings.ts";
import { ANOTHER_BOT, isOtherFileKey, otherFileBack, otherFileUndone } from "./bots/another-bot.ts";
import { FAST_MODE } from "./bots/fast-mode.ts";
import { LIMIT_SETTINGS } from "./bots/limit-settings.ts";
import { MAC_ACCESS, macPermission } from "./bots/mac-access.ts";
import {
  BOT_DECIDERS,
  BOT_DELETED,
  BOT_NAME,
  BOT_PICTURE,
  deletionUndone,
  nameUndone,
  pictureUndone,
  type BotRow,
} from "./bots/record.ts";
import {
  isOwnSkillKey,
  OWN_SKILL,
  ownSkillUndone,
  skillGone,
  skillMoved,
} from "./bots/skill-changes.ts";
import type { ENGINE_CARD } from "./chat/tables.ts";
import { isComputerName, renameUndone } from "./computer-renames.ts";
import { DEVICE_CALLS, deviceRenameUndone, isDeviceNameKey } from "./device-changes.ts";
import { SETTING_CHANGE_CHANGED_SINCE, settingKey } from "./setting-written.ts";
import { SETTINGS_DECIDERS } from "./settings.ts";
import {
  subscriptionDeciders,
  subscriptionName,
  type Subscription,
} from "./subscriptions/record.ts";
import { TASK_DECIDERS } from "./tasks/commands.ts";
import { CHAT_MODEL } from "./tasks/own-model.ts";
import { personBegan } from "./turns/run-limit.ts";
import { ownersTurn, wordsMayManage } from "./turns/speaker.ts";
import { UPDATE_CALL, UPDATE_KEY } from "./update-calls.ts";
import type {
  Command,
  Decider,
  Decision,
  NewEvent,
  Payload,
  Projector,
  StateView,
  Task,
  Turn,
} from "./types.ts";
import { type BotAgent, SETTING_CARD, type SettingChange } from "./wire/frames.ts";
import { settingRefusal } from "./setting-refusal.ts";
import { AGENT_NAMES } from "./wire/subscription-name.ts";

/** Why an Undo is refused, in the words the other lines' Undo uses. */
export const SETTING_CHANGE_NOTHING_TO_UNDO = "There is nothing to undo.";
export { SETTING_CHANGE_CHANGED_SINCE };
const NOT_THE_BOTS = { refused: "That task is not the bot's." };
const NO_SUCH_SETTING = { refused: "That is not a setting a bot changes." };
/** As its limits' refusal (`LIMIT_NOT_ASKED` in `bots/run-settings.ts`), but for a routine's run. */
const NOT_ASKED = {
  refused: "You can change this only when the person asks you to in the chat. Nothing was changed.",
};
const RUN_OVER = { refused: "That run was stopped or ended, so it changes nothing." };
/** As a subscription a bot adds (`ADD_REFUSALS.notTheOwner`): the original owner's alone to ask for. */
export const settingNotTheOwner = (_place: string) =>
  "Only the owner can ask for this change in a run with nobody else's words.";

/** The request itself must not reveal whether a subscription exists. */
export function ownerChangeRefusal(setting: string) {
  const refused = settingNotTheOwner(SETTINGS[setting]!.place);
  if (
    setting === "new-bots-start" ||
    setting === "subscription-name" ||
    setting === "subscription-removed"
  )
    return settingRefusal(refused, { place: "subscriptions" });
  if (setting === "messages-from") return settingRefusal(refused, { part: "messages" });
  if (setting === "asks-first") return settingRefusal(refused, { part: "rules" });
  if (setting === "run-limit" || setting === "week-limit")
    return settingRefusal(refused, { part: setting });
  if (setting === "fast-mode") return settingRefusal(refused, { part: "fast-mode" });
  if (setting === "uses-mac") return settingRefusal(refused, { part: "mac-level" });
  return { refused };
}

/** What a change's sentences say, with each name as it is when they are read. */
export interface SettingWords {
  /** The line, once the bot called `bot` made the change. */
  readonly said: (bot: string) => string;
  /** The line once Undo put back what was there. */
  readonly undone: string;
  /**
   * The card, when the change asks first: the change, and what the person chose before, if any. What
   * a yes covers, where the change doesn't say it, is on a second line.
   */
  readonly card: string;
  /** The whole of what the card shows only part of, which it opens to. */
  readonly whole?: string;
  /** What the card's names stand for, where the record can change it and leave the words the same. */
  readonly standsFor?: readonly string[];
}

export interface SettingEntry {
  /** The command a person's own button sends: its scope is the right a change and its Undo need. */
  readonly command: string;
  /** Where a person changes it. */
  readonly place: string;
  /** What the setting `of` is now; undefined when there is no such one. */
  read(state: StateView, of: string): unknown;
  /** The person's own command's payload that sets `of`, which is `from`, to `value`. */
  write(of: string, value: unknown, from: unknown, state: StateView): Payload;
  /** It can't be undone: it always asks on a card, and its line has no Undo from the start. */
  final?: true;
  /**
   * How Undo puts `was` back, for a setting whose own command only ever takes away; undefined when
   * the command itself does it.
   */
  putBack?(state: StateView, of: string, was: unknown, commandId: string): Decision | undefined;
  /** Whether `putBack` only starts work, whose own report marks the line undone once it is done. */
  readonly putBackLater?: true;
  /**
   * Whether the change gives the bot more access than it has, which always asks on a card, or less,
   * which never asks only because the bot asks before changes. Absent for a setting of neither. One
   * that says is refused in a run another bot's message began (`NOT_ASKED`).
   */
  access?(from: unknown, to: unknown): "more" | "less";
  /**
   * Only a person's own message asks for it, each of whose words may change settings: refused with
   * no card in any other run, a routine's too. In theirs only more access asks on a card.
   */
  readonly personsOnly?: true;
  /**
   * Whether the change is, or may be, billed on top of the person's plan, which always asks on a
   * card that says so.
   */
  billed?(state: StateView, of: string, to: unknown): boolean;
  /** Anyone who may change a bot's settings may ask for it, where else only the original owner may. */
  readonly managers?: true;
  /** What is left now of a value a line keeps, for one that names what a person may delete since. */
  left?(state: StateView, value: unknown): unknown;
  /**
   * The sentences of a change of `of` from `from` to `to`; undefined when `to` isn't one there is.
   * `signedOut`: for the card, the ids of the subscriptions last found signed out.
   */
  words(
    state: StateView,
    of: string,
    from: unknown,
    to: unknown,
    signedOut?: ReadonlySet<string>,
  ): SettingWords | undefined;
}

const minutes = (count: number) => `${count} ${count === 1 ? "minute" : "minutes"}`;

const isAgent = (of: string): of is BotAgent => Object.hasOwn(AGENT_NAMES, of);

/**
 * Where a subscription's bots go when it is removed, as its Remove in Settings has it (`movesTo` in
 * the app): where its agent's new bots start, or, when that is this one, its agent's own.
 */
const botsGoTo = (state: StateView, { id, agent }: Pick<Subscription, "id" | "agent">): string => {
  const starts = state.newBotSubscription(agent);
  return starts === null || starts === id ? agent : starts;
};

/** "Ana and Kit", "Ana, Kit, 2 more and 1 deleted bot": every one of `on`, named or counted. */
function moving(on: readonly BotRow[], deleted: number): string {
  const parts = on.filter((bot) => bot.status !== "removed").map((bot) => bot.name);
  if (parts.length > NAMES_SHOWN) parts.splice(2, Infinity, `${parts.length - 2} more`);
  if (deleted > 0) parts.push(deleted === 1 ? "1 deleted bot" : `${deleted} deleted bots`);
  const last = parts.pop()!;
  return parts.length === 0 ? last : `${parts.join(", ")} and ${last}`;
}

/** The person's own deciders of the settings below, which take no options; made at first use. */
let OWN: Record<string, Decider> | undefined;

/** Every setting a bot changes from its chat, by its id. */
export const SETTINGS: Readonly<Record<string, SettingEntry>> = {
  /** Where an agent's new bots start: `of` is the agent, the value a subscription's id. */
  "new-bots-start": {
    command: "subscription.default.set",
    place: "Settings › Providers",
    read: (state, of) => (isAgent(of) ? (state.newBotSubscription(of) ?? of) : undefined),
    write: (of, value) => ({ agent: of, subscription: value }),
    words(state, of, from, to) {
      if (!isAgent(of) || typeof from !== "string" || typeof to !== "string") return undefined;
      const [was, now] = [state.subscription(from), state.subscription(to)];
      if (was === undefined || now === undefined || now.agent !== of) return undefined;
      const agent = AGENT_NAMES[of];
      // Each named as Settings names it ("Codex · Work").
      const [before, after] = [subscriptionName(was), subscriptionName(now)];
      // The agent's own default is no choice: the record keeps none for it.
      const chosen = state.newBotSubscription(of) !== null;
      return {
        said: () => `New ${agent} bots now use ${after}.`,
        undone: `New ${agent} bots use ${before} again.`,
        card: `Use ${after} for new ${agent} bots?${chosen ? ` They use ${before} now.` : ""}`,
      };
    },
  },
  /** What a named subscription is called: `of` is its id, the value the name a person gave it. */
  "subscription-name": {
    command: "subscription.rename",
    place: "Settings › Providers",
    read: (state, of) => state.subscription(of)?.name,
    write: (of, value) => ({ subscriptionId: of, name: value }),
    words(state, of, from, to) {
      const found = state.subscription(of);
      if (found === undefined || typeof from !== "string" || typeof to !== "string")
        return undefined;
      const named = (name: string) => subscriptionName({ ...found, name });
      const [before, after] = [named(from), named(to)];
      return {
        said: (bot) => `${bot} renamed ${before} to ${after}.`,
        undone: `${after} is called ${before} again.`,
        card: `Rename ${before} to ${after}?`,
      };
    },
  },
  /**
   * A named subscription taken off Clawtrate's list, its bots moved off it: `of` is its id, the
   * value "there" or "gone". Nothing puts it back, as its folder may go with it.
   */
  "subscription-removed": {
    command: "subscription.remove",
    place: "Settings › Providers",
    final: true,
    read: (state, of) => (state.subscription(of) === undefined ? "gone" : "there"),
    write(of, _value, _from, state) {
      const found = state.subscription(of);
      // A deleted bot that can still come back is on it too, and would keep it there.
      const moves = found !== undefined && state.bots().some((bot) => bot.subscription === of);
      return { subscriptionId: of, ...(moves && { moveBotsTo: botsGoTo(state, found) }) };
    },
    words(state, of, _from, to, signedOut) {
      const found = state.subscription(of);
      const next = found && state.subscription(botsGoTo(state, found));
      if (found === undefined || next === undefined || to !== "gone") return undefined;
      const on = state.bots().filter((bot) => bot.subscription === of);
      const [name, there] = [subscriptionName(found), subscriptionName(next)];
      const deleted = on.filter((bot) => bot.status === "removed");
      const bots = on.length === 1 ? "1 bot" : `${on.length} bots`;
      const agent = AGENT_NAMES[found.agent];
      const startsHere = state.newBotSubscription(found.agent) === of;
      // A deleted one has nothing that waits.
      const wait = signedOut?.has(next.id) ? on.length - deleted.length : 0;
      return {
        said: (bot) =>
          `${bot} removed ${name}${on.length === 0 ? "" : `; ${bots} moved to ${there}`}.`,
        // Never said: it can't be undone.
        undone: "",
        card:
          `Remove ${name}?` +
          (on.length === 0
            ? ""
            : ` ${moving(on, deleted.length)} ${on.length === 1 ? "moves" : "move"} to ${there}.`) +
          (wait === 0
            ? ""
            : ` ${there} is signed out, so ${on.length === 1 ? "it waits" : "they wait"} until you sign in.`) +
          (startsHere ? ` New ${agent} bots start on ${agent} again.` : "") +
          " This can't be undone. Sign-in data may stay on the bot's computer.",
        // Each by name where the sentence only counts it.
        ...((on.length - deleted.length > NAMES_SHOWN || deleted.length > 0) && {
          whole: `Moving to ${there}: ${on
            .map((bot) => (bot.status === "removed" ? `${bot.name} (deleted)` : bot.name))
            .join(", ")}`,
        }),
        standsFor: [next.id, ...on.map((bot) => bot.id)],
      };
    },
  },
  /** How long any bot's reply may take before it is stopped, in minutes; of every bot at once. */
  "turn-limit": {
    command: "settings.set",
    place: "Settings › General",
    read: (state, of) => (of === "every-bot" ? state.settings().turnLimitMinutes : undefined),
    write: (_of, value) => ({ turnLimitMinutes: value }),
    words(_state, _of, from, to) {
      if (typeof from !== "number" || typeof to !== "number") return undefined;
      return {
        said: () => `Replies stop after ${minutes(to)} now, for every bot. It was ${from}.`,
        undone: `Replies stop after ${minutes(from)} again, for every bot.`,
        card: `Stop every bot's replies after ${minutes(to)}? They stop after ${from} now.`,
      };
    },
  },
  /**
   * Whether the bots on this computer may use T3 Code. A bot only ever turns it off this way: on is
   * the owner's press, on the card of `set_t3_code` or this line's Undo (`tools/t3code.ts`).
   */
  "t3-code": {
    command: "settings.set",
    place: "Settings › Connections",
    read: (state, of) => (of === "every-bot" ? state.settings().t3Code === true : undefined),
    write: (_of, value) => ({ t3Code: value }),
    access: (_from, to) => (to === true ? "more" : "less"),
    words(_state, _of, from, to) {
      if (from !== true || to !== false) return undefined;
      return {
        said: (bot) => `${bot} turned T3 Code off for your bots.`,
        undone: "T3 Code is on again for your bots.",
        card: "Turn T3 Code off for your bots?",
      };
    },
  },
  ...ACCESS_SETTINGS,
  ...LIMIT_SETTINGS,
  ...ANOTHER_BOT,
  /** Its fast mode, which a bot turns on here: `of` is the bot. */
  "fast-mode": FAST_MODE,
  /** Whether it uses its engine's Mac without asking: `of` is the bot, the value every yes it has. */
  "uses-mac": MAC_ACCESS,
  /** The model one chat has for itself: `of` is the chat, the value its own model and effort. */
  "chat-model": CHAT_MODEL,
  /**
   * A bot deleted with `delete_bot`: `of` is its id. Only its line and Undo go through here: the
   * tool's own command deletes it (`bot.delete`), and `deletionLines` says what became of it.
   */
  [BOT_DELETED]: {
    command: "bot.remove",
    place: "the bot's settings",
    read(state, of) {
      const bot = state.bot(of);
      return bot && (bot.status === "removed" ? "removed" : "here");
    },
    write: (of) => ({ botId: of }),
    putBack: deletionUndone,
    putBackLater: true,
    words: () => undefined,
  },
  /** A bot's own picture (`set_bot_picture`), the same way: `pictureLines` says what became of it. */
  [BOT_PICTURE]: {
    command: "bot.picture",
    place: "the bot's settings",
    read: (state, of) => state.bot(of)?.picture,
    write: (of) => ({ botId: of }),
    putBack: pictureUndone,
    putBackLater: true,
    words: () => undefined,
  },
  /** The name another bot gave it (`rename_bot`), the same way. */
  [BOT_NAME]: {
    command: "bot.rename",
    place: "the bot's settings",
    read: (state, of) => state.bot(of)?.name,
    write: (of, value) => ({ botId: of, name: value }),
    putBack: nameUndone,
    putBackLater: true,
    words: () => undefined,
  },
};

/** The entry and what it is of, for a line's key; undefined for one this engine doesn't know. */
export function settingOf(
  key: string,
): { entry: SettingEntry; setting: string; of: string } | undefined {
  const at = key.indexOf(":");
  const setting = key.slice(0, at);
  const entry = at > 0 && Object.hasOwn(SETTINGS, setting) ? SETTINGS[setting] : undefined;
  return entry && { entry, setting, of: key.slice(at + 1) };
}

/** The changes that are no setting of the table above, each by the command or call it stands for. */
const OTHER_CARDS: Readonly<Record<string, string>> = {
  "bot-copied": "bot.duplicate",
  [OWN_SKILL]: "bot.skill.remove",
  "bot-job": "bot.file.write",
  "bot-instructions": "bot.file.write",
  ...DEVICE_CALLS,
};

/**
 * The command, or for an agent's install the call, whose right a change of the setting `key` and
 * its Undo need; none for one unknown. A computer's name and an app's own setting are put back by
 * the person's app, with the right of the Undo itself.
 */
export function settingCommand(key: string): string | undefined {
  if (isComputerName(key) || isAppSettingKey(key)) return "setting.undo";
  if (isInstallKey(key)) return INSTALL_CALL;
  if (key === UPDATE_KEY) return UPDATE_CALL;
  const setting = key.slice(0, key.indexOf(":"));
  return (
    settingOf(key)?.entry.command ??
    (Object.hasOwn(OTHER_CARDS, setting) ? OTHER_CARDS[setting] : undefined)
  );
}

/** An engine's own card, as its other tools', so a yes to it lets nothing into its chat (`letInByYes`). */
const CARD: `${typeof ENGINE_CARD}${string}` = SETTING_CARD;

/**
 * A card's request id for a change of the setting `key`. The server reads the setting from it, to
 * take Allow only from a connection that may send that setting's own command.
 */
export const settingCardId = (key: string) => `${CARD}${key}:${randomUUID()}`;

/** The setting a card's request id names; undefined for a request that is no setting's card. */
export function cardSetting(requestId: string): string | undefined {
  if (!requestId.startsWith(CARD)) return undefined;
  const rest = requestId.slice(CARD.length);
  return rest.slice(0, rest.lastIndexOf(":"));
}

/**
 * Runs the person's own command of `entry` under `command`, as their button sends it; `update`, for
 * a bot's settings where the engine holds that command to more than the record alone can tell.
 */
const own = (
  state: StateView,
  command: Command,
  entry: SettingEntry,
  payload: Payload,
  newId: () => string,
  update?: Decider,
): Decision => {
  if (update !== undefined && entry.command === "bot.update")
    return update(state, { ...command, payload }, newId);
  OWN ??= {
    ...subscriptionDeciders(),
    ...SETTINGS_DECIDERS,
    ...BOT_DECIDERS,
    "computer.set": macPermission,
    "task.model.set": TASK_DECIDERS["task.model.set"]!,
  };
  return OWN[entry.command]!(state, { ...command, payload }, newId);
};

/** What a change's line is found by: its message, its task, and the change it keeps. */
export interface SettingChangeView {
  settingChange(
    changeId: string,
  ): { messageId: string; taskId: string; change: SettingChange } | undefined;
  /** The lines of the setting `key` that can still be undone: not undone, and none newer. */
  settingLinesOpen(key: string): { changeId: string; messageId: string; taskId: string }[];
}

export function settingChangeView(db: DatabaseSync): SettingChangeView {
  return {
    settingChange(changeId) {
      const row = db
        .prepare(
          `SELECT id, task_id, change_json FROM messages
           WHERE change_json IS NOT NULL AND json_extract(change_json, '$.changeId') = ?`,
        )
        .get(changeId);
      return row === undefined
        ? undefined
        : {
            messageId: String(row.id),
            taskId: String(row.task_id),
            change: JSON.parse(String(row.change_json)) as SettingChange,
          };
    },
    settingLinesOpen: (key) =>
      db
        .prepare(
          `SELECT id, task_id, json_extract(change_json, '$.changeId') AS change_id FROM messages
           WHERE change_json IS NOT NULL AND json_extract(change_json, '$.setting') = ?
             AND json_extract(change_json, '$.undone') = 0
             AND json_extract(change_json, '$.replacedBy') IS NULL`,
        )
        .all(key)
        .map((row) => ({
          changeId: String(row.change_id),
          messageId: String(row.id),
          taskId: String(row.task_id),
        })),
  };
}

/** The bot, its task and the run going there that a change of a bot's names; or why it changes nothing. */
export function runOf(
  state: StateView,
  { botId, taskId, turnId }: Payload,
): { refused: string } | { bot: BotRow; task: Task; turn: Turn } {
  const bot = typeof botId === "string" ? state.bot(botId) : undefined;
  const task = typeof taskId === "string" ? state.task(taskId) : undefined;
  if (bot === undefined || task === undefined || task.botId !== bot.id) return NOT_THE_BOTS;
  const turn = typeof turnId === "string" ? state.turn(turnId) : undefined;
  if (turn?.taskId !== task.id || turn.status !== "running" || turn.stopRequested) return RUN_OVER;
  return { bot, task, turn };
}

/** Why the run changes nothing that only a person or a routine of theirs may ask for. */
export const notBegun = (state: StateView, turn: Turn): { refused: string } | undefined =>
  personBegan(state, turn) || state.message(turn.messageId)?.checkInId != null
    ? undefined
    : NOT_ASKED;

/** Whether the words of the run may ask for a change of `entry`. */
export const mayAskFor = (state: StateView, entry: SettingEntry, turnId: string): boolean =>
  entry.managers ? wordsMayManage(state, turnId) : ownersTurn(state, turnId);

/** Why a change of `entry` is refused in the run for how it began; undefined when it isn't. */
function unasked(state: StateView, entry: SettingEntry, turn: Turn) {
  if (entry.personsOnly)
    return personBegan(state, turn) && wordsMayManage(state, turn.id) ? undefined : NOT_ASKED;
  return entry.access === undefined ? undefined : notBegun(state, turn);
}

/**
 * The engine's, for a bot's change of the setting `setting` of `of` to `to` from its task
 * `taskId`, in the run `turnId`; no client sends it. The person's own command for it, then the
 * line that says it, in one commit. Nothing is written when the setting is already `to`, and it
 * is refused once that run ended or its Stop was asked for, and in a run with words that aren't the
 * original owner's (`ownersTurn`). A change of the bot's own access is refused too in a run that
 * neither a person's message nor a routine began: another bot's, or its reply. `update` is the
 * `bot.update` a person's own is held to (`botUpdate`), so a bot is held to the same.
 */
export const settingChangeBot =
  (update?: Decider): Decider =>
  (state, command, newId) => {
    const { setting, of, to } = command.payload;
    const run = runOf(state, command.payload);
    if ("refused" in run) return run;
    const { bot, task, turn } = run;
    const entry =
      typeof setting === "string" && Object.hasOwn(SETTINGS, setting)
        ? SETTINGS[setting]
        : undefined;
    if (entry === undefined || typeof of !== "string") return NO_SUCH_SETTING;
    if (!mayAskFor(state, entry, turn.id)) return ownerChangeRefusal(String(setting));
    const refused = unasked(state, entry, turn);
    if (refused !== undefined) return refused;
    const from = entry.read(state, of);
    if (from === undefined) return NO_SUCH_SETTING;
    if (isDeepStrictEqual(from, to)) return { events: [], effects: [] };
    const put = own(state, command, entry, entry.write(of, to, from, state), newId, update);
    if ("refused" in put) return put;
    // Read after the write's own checks: a value it refused never gets here.
    const words = entry.words(state, of, from, to);
    if (words === undefined) return NO_SUCH_SETTING;
    const change: SettingChange = {
      changeId: command.id,
      setting: settingKey(setting as string, of),
      botId: bot.id,
      from,
      to,
      undone: false,
      // Said to be replaced by itself, so every app that knows such a line offers no Undo.
      ...(entry.final && { replacedBy: command.id }),
    };
    const said: NewEvent = {
      kind: "message.sent",
      taskId: task.id,
      payload: {
        messageId: newId(),
        role: "system",
        text: words.said(bot.name),
        status: "whole",
        ordinal: (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1,
        change,
      },
    };
    return { ...put, events: [...put.events, said] };
  };

export const SETTING_CHANGE_DECIDERS: Record<string, Decider> = {
  "setting.change.bot": settingChangeBot(),

  /**
   * Puts back what a bot's change `changeId` replaced, with the person's own command for it, and
   * marks its line undone in the same commit, with the sentence that says what is back. Refused for
   * a line that isn't there or is undone, once a newer write of the setting stands, and when the
   * setting isn't what the change set. A computer's name and an app's own setting are its app's,
   * and a paired device's name the server's: `putBack`, which only the server says, once the old one is back. One put back by work
   * is marked once that is done.
   */
  "setting.undo"(state, command, newId) {
    const { changeId, putBack } = command.payload;
    const found = typeof changeId === "string" ? state.settingChange(changeId) : undefined;
    const putElsewhere =
      found &&
      (isComputerName(found.change.setting)
        ? renameUndone
        : isDeviceNameKey(found.change.setting)
          ? deviceRenameUndone
          : isAppSettingKey(found.change.setting)
            ? appSettingUndone
            : isOwnSkillKey(found.change.setting)
              ? ownSkillUndone
              : isOtherFileKey(found.change.setting)
                ? otherFileUndone
                : undefined);
    if (found !== undefined && putElsewhere !== undefined) {
      const { change, messageId, taskId } = found;
      if (change.replacedBy !== undefined) return { refused: SETTING_CHANGE_CHANGED_SINCE };
      if (change.undone || putBack !== true) return { refused: SETTING_CHANGE_NOTHING_TO_UNDO };
      const skill = isOwnSkillKey(change.setting) ? skillMoved(change) : undefined;
      const keptOther = skill?.back === true && command.payload.keptOther === true;
      const payload = { changeId, messageId, undoneText: putElsewhere(change, state, keptOther) };
      return {
        events: [
          { kind: "setting.undone", taskId, payload },
          ...(skill?.back && !(keptOther && state.bot(change.botId)?.agent === "codex")
            ? [skillGone(change.botId, skill.name)]
            : []),
          ...(isOtherFileKey(change.setting)
            ? [otherFileBack(change.changeId, messageId, taskId)]
            : []),
        ],
        effects: [],
      };
    }
    const kept = found && settingOf(found.change.setting);
    if (found === undefined || kept === undefined || kept.entry.final || found.change.undone) {
      return { refused: SETTING_CHANGE_NOTHING_TO_UNDO };
    }
    const { change } = found;
    if (change.replacedBy !== undefined) return { refused: SETTING_CHANGE_CHANGED_SINCE };
    const { entry, of } = kept;
    const left = (value: unknown) => (entry.left ? entry.left(state, value) : value);
    const [was, set] = [left(change.from), left(change.to)];
    if (!isDeepStrictEqual(entry.read(state, of), set)) {
      return { refused: SETTING_CHANGE_CHANGED_SINCE };
    }
    const put =
      entry.putBack?.(state, of, was, command.id) ??
      own(state, command, entry, entry.write(of, was, set, state), newId);
    if ("refused" in put || entry.putBackLater) return put;
    const words = entry.words(state, of, was, set);
    if (words === undefined) return { refused: SETTING_CHANGE_NOTHING_TO_UNDO };
    const undone: NewEvent = {
      kind: "setting.undone",
      taskId: found.taskId,
      payload: {
        changeId: change.changeId,
        messageId: found.messageId,
        undoneText: words.undone,
      },
    };
    return { ...put, events: [...put.events, undone] };
  },
};

export const SETTING_CHANGE_PROJECTORS: Record<string, Projector> = {
  /** A newer write came after the line's change. It is no news in the line's task, only seen there. */
  "setting.replaced"(db, event) {
    db.prepare(
      "UPDATE messages SET change_json = json_set(change_json, '$.replacedBy', ?) WHERE id = ?",
    ).run(String(event.payload.by), String(event.payload.messageId));
    db.prepare("UPDATE tasks SET last_sequence = ? WHERE id = ?").run(event.sequence, event.taskId);
  },
  /**
   * The line is undone. The Undo's own write marked it and the lines the change came after: with
   * the change taken back, those it alone came after can be undone again.
   */
  "setting.undone"(db, event) {
    const messageId = String(event.payload.messageId);
    db.prepare(
      `UPDATE messages SET change_json =
         json_set(change_json, '$.undone', json('true'), '$.undoneText', ?) WHERE id = ?`,
    ).run(String(event.payload.undoneText), messageId);
    db.prepare(
      `UPDATE messages SET change_json = json_remove(change_json, '$.replacedBy')
       WHERE change_json IS NOT NULL AND json_extract(change_json, '$.replacedBy') IN (?, ?)`,
    ).run(String(event.payload.changeId), event.commandId);
    db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  },
};

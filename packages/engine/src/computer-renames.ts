// The line of a bot's rename of one of the person's computers, and its Undo (#3873). A computer's
// name is the Mac app's, never the engine's, so the app renames first and the line says what it did.
// The line is the one every bot-made change has (`setting-changes.ts`), with the same `setting.undo`:
// the server first has the app that renamed it put the old name back, and only then marks the line.
import {
  clawtrateOn,
  startClawtrateOn,
  type ComputerCalled,
  type ComputerOutcome,
  type ComputerRequests,
  THIS_COMPUTER,
} from "./computer-requests.ts";
import { SETTING_CHANGE_CHANGED_SINCE, settingKey, settingWritten } from "./setting-written.ts";
import type { Decider } from "./types.ts";
import type { RefusalKind, SettingChange } from "./wire/frames.ts";

/** The setting's id in a line's key; what it is of is the app and that app's own id for the computer. */
const COMPUTER_NAME = "computer-name";
const PREFIX = settingKey(COMPUTER_NAME, "");

/** What a person reads of a rename and of its Undo. */
export const COMPUTER_NAME_WORDS = {
  said: (bot: string, from: string, to: string) => `${bot} renamed ${from} to ${to}.`,
  undone: (from: string, to: string) => `${to} is called ${from} again.`,
  /** Why an Undo is refused, said after "Undo didn't go through:". */
  noApp: (mac: string | undefined) =>
    mac
      ? `Clawtrate on ${mac} is unavailable for this change.`
      : "The Clawtrate app for this change is unavailable.",
  olderApp: (mac: string | undefined) =>
    mac
      ? `This version of Clawtrate on ${mac} can't make this change.`
      : "That version of Clawtrate can't make this change.",
  busy: (mac: string | undefined) =>
    `${startClawtrateOn(mac)} is already changing a computer. Try again once that's done.`,
  notSaved: "The name couldn't be saved. Try again.",
  /** Its id is no longer listed: removed, and perhaps added again under another. */
  notListed: (mac: string | undefined) =>
    `That computer is no longer in ${clawtrateOn(mac)}, so there's nothing to undo.`,
  /** The app that has the name is a device whose pairing ended: it never answers here again. */
  notPaired: "The app that renamed it isn't paired here any more.",
  notKnown: (mac: string | undefined) =>
    `${startClawtrateOn(mac)} didn't answer, so the name may already have changed back.`,
} as const;

/** Whether a line's setting is a computer's name, which only its app can put back. */
export const isComputerName = (setting: string): boolean => setting.startsWith(PREFIX);

/**
 * What a line of a rename keeps of it: the computer's place, and its name before and after. The
 * place holds no address: the app is a device's id, and the computer that app's own hashed id.
 */
export const renameOf = ({ setting, from, to }: SettingChange) => {
  const of = setting.slice(PREFIX.length);
  const at = of.indexOf("/");
  return {
    place: { app: of.slice(0, at), computer: of.slice(at + 1) },
    from: from as ComputerCalled,
    to: to as ComputerCalled,
  };
};

/** The sentence of a rename's line once it is undone. */
export const renameUndone = (change: SettingChange): string => {
  const { from, to } = renameOf(change);
  return COMPUTER_NAME_WORDS.undone(from.name, to.name);
};

export const COMPUTER_NAME_DECIDERS: Record<string, Decider> = {
  /**
   * The engine's, for a rename the person's app made for the bot `botId` in its task `taskId`; no
   * client sends it. It is only told: the app did it, so the line comes also after a Stop. The lines
   * of earlier renames of that computer lose their Undo.
   */
  "computer.renamed.bot"(state, command, newId) {
    const { botId, taskId, app, computer, from, to } = command.payload;
    const bot = typeof botId === "string" ? state.bot(botId) : undefined;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (bot === undefined || task === undefined || task.botId !== bot.id)
      return { refused: "That task is not the bot's." };
    const setting = settingKey(COMPUTER_NAME, `${String(app)}/${String(computer)}`);
    const change: SettingChange = {
      ...{ changeId: command.id, setting, botId: bot.id },
      ...{ from, to, undone: false },
    };
    const [before, after] = [from as ComputerCalled, to as ComputerCalled];
    return {
      events: [
        ...settingWritten(state, setting, command.id),
        {
          kind: "message.sent",
          taskId: task.id,
          payload: {
            messageId: newId(),
            role: "system",
            text: COMPUTER_NAME_WORDS.said(bot.name, before.name, after.name),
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

/** A lost answer leaves the result unknown. Both retryable kinds keep Undo available. */
export type NotPutBack = { reason: string; kind?: RefusalKind };

/**
 * Has the app that made the rename `change` put the old name back, while the new one still stands
 * there; undefined once it has. An app where the old name is back already says so too, so an Undo
 * pressed again after its answer was lost ends the same. `mac`: that app's computer, for the words;
 * undefined for a device that is no longer paired.
 */
export async function putNameBack(
  computers: ComputerRequests,
  change: SettingChange,
  mac: string | undefined,
): Promise<NotPutBack | undefined> {
  const W = COMPUTER_NAME_WORDS;
  const { place, from, to } = renameOf(change);
  if (place.app !== THIS_COMPUTER && mac === undefined) return { reason: W.notPaired };
  const outcome: ComputerOutcome = await computers.renameBack(place, from.called, to.called);
  const again = (reason: string): NotPutBack => ({ reason, kind: "undo-unfinished" });
  if (outcome.kind === "no-app")
    return again(outcome.older ? W.olderApp(outcome.mac ?? mac) : W.noApp(mac));
  if (outcome.kind !== "answered") return { reason: W.notKnown(mac), kind: "undo-unknown" };
  const { answer } = outcome;
  if ("renamed" in answer) return undefined;
  if (!("refused" in answer)) return again(W.notSaved);
  if (answer.refused === "busy") return again(W.busy(mac));
  if (answer.refused === "not-found") return { reason: W.notListed(mac) };
  return { reason: SETTING_CHANGE_CHANGED_SINCE };
}

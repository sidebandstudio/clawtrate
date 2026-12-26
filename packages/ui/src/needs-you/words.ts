// What needs the person, in the rail's words: each request a task waits on, led by the decision
// itself, then what answering it changes, then the task it came from. Only the request's own
// words and what the engine says it would do: nothing is guessed.

import {
  approvalHeadline,
  fileName,
  ownersLines,
  toolUse,
  webAsk,
  type TaskAsking,
  type TaskServiceWait,
} from "@clawtrate/core";
import { questionStart } from "@clawtrate/engine/question-words";
import { BOTS_COMPUTER } from "../bots-computer.ts";
import { macControlTitle } from "../cards/mac-control-words.ts";
import { stopAskingTitle } from "../cards/stop-asking-words.ts";
import { SERVICE_NAMES } from "../connections/service-words.ts";

export const NEEDS_YOU = "Needs you";
/** A row whose request was answered or closed, here or on another device. */
export const NO_LONGER_WAITING = "No longer waiting";

/** A row of the list: the request, its task, and its bot's name. */
export type NeedsYouRow = {
  asking: TaskAsking;
  /** Set when it waits from Slack or Discord (#4187), and not on a run of the task. */
  service?: TaskServiceWait;
  botId: string;
  botName: string;
  taskKey: string;
  /** The task's name as the rail lists it (`railTaskTitle`). */
  taskTitle: string;
};

/** That computer after the bot's own name, where "the bot" would read as another one. */
const itsOwn = (on: string): string => (on === BOTS_COMPUTER ? "the computer it runs on" : on);

/** The setting that says whether a bot uses its engine's Mac without asking. */
const USES_MAC = "uses-mac";

/** Whether the engine's words are about the Mac a bot works on: its request to use it, or that setting. */
export const aboutItsMac = (of: { action?: { computer?: string }; setting?: string }): boolean =>
  of.action?.computer === "consent" || of.setting === USES_MAC;

/** Name the bot's computer on a paired device, keeping the bot's and the person's names. */
export function macAsk(words: string, on: string | undefined): string {
  if (on === undefined) return words;
  // Consent can end with whose message or routine this is. That name can include "this PC" too.
  const consent = /^(.* wants to (?:see|use) )this (?:Mac|PC)( for .*)?$/su.exec(words);
  if (consent) return `${consent[1]}${itsOwn(on)}${consent[2] ?? ""}`;
  // In a setting or its Undo, the computer always follows the last name.
  return words.replace(/this (?:Mac|PC)(?!.*this (?:Mac|PC))/su, () => itsOwn(on));
}

/** What allowing an approval does, from what the engine says it asks to do. */
function allowing(asking: TaskAsking, bot: string, on: string | undefined): string {
  const action = asking.action;
  if (asking.stopAsking) return `Allowing gives ${bot} more access.`;
  if (action === undefined) return `${bot} waits until you allow or decline it.`;
  if (action.computer !== undefined || action.macControl !== undefined) {
    const does = action.macControl ? "control" : action.macLevel === "view" ? "see" : "use";
    return `Allowing lets ${bot} ${does} ${on === undefined ? "this computer" : itsOwn(on)}.`;
  }
  switch (action.kind) {
    case "command":
      return action.command
        ? `Allowing runs ${oneLine(action.command)}.`
        : `Allowing lets ${bot} run a command.`;
    case "file_change": {
      const paths = action.paths ?? [];
      if (paths.length === 1) return `Allowing changes ${fileName(paths[0]!)}.`;
      if (paths.length > 1) return `Allowing changes ${paths.length} files.`;
      return `Allowing lets ${bot} change files.`;
    }
    case "tool": {
      const site = webAsk(action, asking.prompt)?.site;
      if (site) return `Allowing lets ${bot} open ${site}.`;
      return action.tool
        ? `Allowing lets ${bot} ${toolUse(action.tool).once}.`
        : `Allowing lets ${bot} use a tool.`;
    }
    case "access":
      return `Allowing gives ${bot} more access.`;
  }
}

/** Characters of an address or a search in a row, and in one that no longer waits. */
export const ROW_CHARS = 100;
const SETTLED_ROW_CHARS = 40;

/**
 * What it asks, in words: a question's own (an engine from before `inWords` sends its Markdown), the
 * file a change names, or an approval's call without the agent program's name for its tool.
 */
function asksWords({ kind, prompt, inWords, action }: TaskAsking, settled: boolean): string {
  if (kind === "question") return inWords ? prompt : questionStart(prompt);
  const web = webAsk(action, prompt);
  if (web) return web.short(settled ? SETTLED_ROW_CHARS : ROW_CHARS);
  if (action?.kind === "file_change") return approvalHeadline(action, prompt).words;
  return action?.kind === "tool" ? approvalHeadline(action, prompt).call : prompt;
}

/** What a yes does to what waits from Slack or Discord. */
const serviceChange = ({ place, service, stands }: TaskServiceWait, bot: string): string =>
  stands === "post"
    ? `Posting lets everyone ${place === null ? "there" : `in ${place}`} see it.`
    : `It got here late from ${SERVICE_NAMES[service]}, so ${bot} hasn't started.`;

const oneLine = (text: string): string => text.replace(/\s+/gu, " ").trim();

/**
 * A row's words: its kind, the decision, what answering changes, and where it came from. `on`, on a
 * device that isn't the owner's: the computer the bots live on, where what only the owner may
 * allow is allowed (`allowedOn`).
 */
export function needsYouWords(
  row: NeedsYouRow,
  settled = false,
  on?: string,
  /** The engine's own computer to its owner (`ownMac`). */
  here?: string,
) {
  const { asking, botName } = row;
  const kind = asking.kind === "approval" ? "Approval" : "Question";
  // The engine's own question: the question, then what a yes allows.
  const [question, ...allows] = ownersLines(asking, asking.prompt);
  const prompt = asking.stopAsking
    ? stopAskingTitle(botName)
    : asking.action?.macControl
      ? macControlTitle(botName, on === undefined ? here : itsOwn(on))
      : oneLine(question ?? asksWords(asking, settled));
  const asked = aboutItsMac(asking) ? macAsk(prompt, on) : prompt;
  const decision = asked || (asking.kind === "approval" ? "Allow this?" : "");
  const change = row.service
    ? serviceChange(row.service, botName)
    : asking.kind !== "approval"
      ? `Your answer lets ${botName} go on.`
      : asking.ownerOnly && on !== undefined
        ? `${botName} waits until you allow it on ${on}.`
        : allows.length > 0
          ? oneLine(allows.join(" "))
          : allowing(asking, botName, on);
  const from = `${botName} · ${row.taskTitle}`;
  return {
    kind: settled ? NO_LONGER_WAITING : kind,
    // It names a site, so the row shows it to its end.
    ...(webAsk(asking.action, asking.prompt) && { whole: true }),
    decision,
    change: settled ? null : change,
    from,
    label: settled
      ? `${NO_LONGER_WAITING}: ${decision} From ${from}. Opens the task.`
      : `${kind}: ${decision} ${change} From ${from}. Opens the task to answer.`,
  };
}

/** The footer of a long list: how many more there are, or that it folds back. */
export const moreLine = (hidden: number, open: boolean): string =>
  open ? "Show fewer" : `Show ${hidden} more`;

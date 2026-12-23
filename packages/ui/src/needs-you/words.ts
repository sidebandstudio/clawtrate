// What needs the person, in the rail's words: each request a task waits on, led by the decision
// itself, then what answering it changes, then the task it came from. Only the request's own
// words and what the engine says it would do: nothing is guessed.

import { fileName, toolUse, type TaskAsking, type TaskServiceWait } from "@clawtrate/core";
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

/**
 * A bot's request to use its Mac, as this device reads it. The engine writes "this Mac": on a device
 * that isn't the owner's, that is the computer the bots live on, `on` (`allowedOn`).
 */
export const macAsk = (title: string, on: string | undefined): string =>
  on === undefined ? title : title.replace(/this Mac$/u, () => itsOwn(on));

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
    case "tool":
      return action.tool
        ? `Allowing lets ${bot} ${toolUse(action.tool).once}.`
        : `Allowing lets ${bot} use a tool.`;
    case "access":
      return `Allowing gives ${bot} more access.`;
  }
}

/** What it asks, in words. An engine from before `inWords` sends a question's Markdown. */
const asksWords = ({ kind, prompt, inWords }: TaskAsking): string =>
  kind === "question" && !inWords ? questionStart(prompt) : prompt;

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
export function needsYouWords(row: NeedsYouRow, settled = false, on?: string) {
  const { asking, botName } = row;
  const kind = asking.kind === "approval" ? "Approval" : "Question";
  // The engine's own question to its owner: the question, then what a yes allows.
  const [question, ...allows] = asking.byOwner ? asking.prompt.split("\n") : [];
  const prompt = asking.stopAsking
    ? stopAskingTitle(botName)
    : asking.action?.macControl
      ? macControlTitle(botName, on === undefined ? undefined : itsOwn(on))
      : oneLine(question ?? asksWords(asking));
  const asked = asking.action?.computer === "consent" ? macAsk(prompt, on) : prompt;
  const decision = asked || (asking.kind === "approval" ? "Allow this?" : "");
  const change = row.service
    ? serviceChange(row.service, botName)
    : asking.kind !== "approval"
      ? `Your answer lets ${botName} go on.`
      : allows.length > 0
        ? oneLine(allows.join(" "))
        : asking.ownerOnly && on !== undefined
          ? `${botName} waits until you allow it on ${on}.`
          : allowing(asking, botName, on);
  const from = `${botName} · ${row.taskTitle}`;
  return {
    kind: settled ? NO_LONGER_WAITING : kind,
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

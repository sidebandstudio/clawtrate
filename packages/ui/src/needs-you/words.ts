// What needs the person, in the rail's words: each request a task waits on, led by the decision
// itself, then what answering it changes, then the task it came from. Only the request's own
// words and what the engine says it would do: nothing is guessed.

import { fileName, toolWords, type TaskAsking } from "@clawtrate/core";

export const NEEDS_YOU = "Needs you";
/** A row whose request was answered or closed, here or on another device. */
export const NO_LONGER_WAITING = "No longer waiting";

/** A row of the list: the request, its task, and its bot's name. */
export type NeedsYouRow = {
  asking: TaskAsking;
  botId: string;
  botName: string;
  taskKey: string;
  /** The task's name as the rail lists it (`railTaskTitle`). */
  taskTitle: string;
};

/** What allowing an approval does, from what the engine says it asks to do. */
function allowing(asking: TaskAsking, bot: string): string {
  const action = asking.action;
  if (action === undefined) return `${bot} waits until you allow or decline it.`;
  if (action.computer !== undefined) return `Allowing lets ${bot} use this computer.`;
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
        ? `Allowing lets ${bot} use ${toolWords(action.tool)}.`
        : `Allowing lets ${bot} use a tool.`;
    case "access":
      return `Allowing gives ${bot} more access.`;
  }
}

const oneLine = (text: string): string => text.replace(/\s+/gu, " ").trim();

/**
 * A row's words: its kind, the decision, what answering changes, and where it came from. `on`, on a
 * device that isn't the owner's: the computer where what only the owner may allow is allowed
 * (`allowedOn`).
 */
export function needsYouWords(row: NeedsYouRow, settled = false, on?: string) {
  const { asking, botName } = row;
  const kind = asking.kind === "approval" ? "Approval" : "Question";
  const decision = oneLine(asking.prompt) || (asking.kind === "approval" ? "Allow this?" : "");
  const change =
    asking.kind !== "approval"
      ? `Your answer lets ${botName} go on.`
      : asking.ownerOnly && on !== undefined
        ? `${botName} waits until you allow it on ${on}.`
        : allowing(asking, botName);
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

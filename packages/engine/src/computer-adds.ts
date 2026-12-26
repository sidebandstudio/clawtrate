// The line of a bot's add or removal of one of the person's computers (#3873). The person's own Mac
// app does it (`computer-requests.ts`), so the line says only what that app answered, and has no
// Undo. When the call that asked ends before the app is done, a line says at once that it goes on,
// and the one that says how it ended takes its place. An engine that starts with such a line left
// has nothing to wait for, so it says that this isn't known.
import {
  startClawtrateOn,
  type ComputerAdded,
  type ComputerOutcome,
  type NotAddedStep,
} from "./computer-requests.ts";
import { COMPUTER_REMOVE_WORDS, REMOVE_GOES_ON, STILL_REMOVED } from "./computer-removals.ts";
import { addNeedsYou, addStopped, notAdded } from "./computer-stop-words.ts";
import type { Decider, NewEvent, StateView } from "./types.ts";

/** What the id of a line that says an add goes on starts with: a start finds those left by it. */
export const GOES_ON = "computer-add:";
/** What follows the computer's name on that line. */
const STILL = " is still being added. How it ends will show here.";

const has = ({ connected, bots }: ComputerAdded): string => {
  if (!connected) return "It isn't connected right now.";
  if (bots === undefined) return "It's connected.";
  return `It's connected and has ${bots === 0 ? "no bots yet" : bots === 1 ? "1 bot" : `${bots} bots`}.`;
};

/** What is said of an add, by its line and to the bot. */
export const COMPUTER_ADD_WORDS = {
  said: (bot: string, added: ComputerAdded) => `${bot} added ${added.name}. ${has(added)}`,
  already: (name: string) => `${name} is in Computers already. Nothing was changed.`,
  /** `step` is left out where the app gave none. */
  notAdded: (name: string, step?: NotAddedStep) => addStopped(name, step),
  /** Asked and made by an app on another computer, which says no more of it than this. */
  saidThere: (bot: string, name: string) => `${bot} added ${name}.`,
  notDoneThere: (name: string, mac: string | undefined) =>
    `${notAdded(name)} ${startClawtrateOn(mac)} said why.`,
  /** The call ended first. */
  goesOn: (name: string) => `${name}${STILL}`,
  /** Read by the person, on the line. */
  needsYou: addNeedsYou,
  /** The app's connection went first. */
  notKnown: (name: string, mac: string | undefined) =>
    `${startClawtrateOn(mac)} didn't say whether ${name} was added. ` +
    "Look in Settings › Computers.",
} as const;

/** The line of an add that ended after its call had: what became of it, in every case. */
export function addEnded(bot: string, name: string, outcome: ComputerOutcome): string {
  const W = COMPUTER_ADD_WORDS;
  if (outcome.kind === "gone") return W.notKnown(name, outcome.mac);
  if (outcome.kind !== "answered") return W.notAdded(name);
  const { answer } = outcome;
  if ("added" in answer) return W.said(bot, answer.added);
  if (!("outcome" in answer)) return W.notAdded(name);
  if (answer.outcome === "already") return W.already(answer.name);
  if (answer.outcome === "needs-person") return W.needsYou(answer.name, answer.installed);
  return W.notAdded(answer.name, answer.outcome === "not-added" ? answer.step : undefined);
}

/** A system line of one in the task, whole: a new one, or in the place `at` of one that goes. */
const line = (
  state: StateView,
  taskId: string,
  messageId: string,
  text: unknown,
  at?: number,
): NewEvent => ({
  kind: "message.sent",
  taskId,
  payload: {
    messageId,
    role: "system",
    text,
    status: "whole",
    ordinal: at ?? (state.messages(taskId).at(-1)?.ordinal ?? 0) + 1,
  },
});

/**
 * `text` in place of the line `goesOn`, which goes as a waiting message does, so every app drops it.
 * The task is left read or unread as it was. A line that isn't there any more is only followed.
 */
function ended(
  state: StateView,
  taskId: string,
  goesOn: unknown,
  text: unknown,
  newId: () => string,
): NewEvent[] {
  const left = typeof goesOn === "string" ? state.message(goesOn) : undefined;
  const goesOnLine = [GOES_ON, REMOVE_GOES_ON].some((prefix) => left?.id.startsWith(prefix));
  if (left === undefined || left.taskId !== taskId || !goesOnLine)
    return [line(state, taskId, newId(), text)];
  const payload = { turnId: left.id, messageId: left.id, stoppedFrom: taskId };
  return [
    { kind: "turn.cancelled", taskId, payload },
    line(state, taskId, newId(), text, left.ordinal),
  ];
}

/** The task `taskId` when it is the bot `botId`'s. */
const taskOf = (state: StateView, { botId, taskId }: Record<string, unknown>) => {
  const task = typeof taskId === "string" ? state.task(taskId) : undefined;
  return task !== undefined && task.botId === botId && state.bot(task.botId) !== undefined
    ? task
    : undefined;
};
const NOT_ITS_TASK = "That task is not the bot's.";

/**
 * The call of an add or a removal the bot `botId` asked for in its task `taskId` ended before the
 * app was done: the line `says` of the computer `name`, under an id that starts with `prefix`.
 */
const goingOn =
  (prefix: string, says: (name: string) => string): Decider =>
  (state, { payload }, newId) => {
    const task = taskOf(state, payload);
    if (task === undefined) return { refused: NOT_ITS_TASK };
    const text = says(String(payload.name));
    return { events: [line(state, task.id, `${prefix}${newId()}`, text)], effects: [] };
  };

/**
 * How it ended, which `text` says. It is only told, so it comes also after a Stop. `goesOn`: the
 * line that said it goes on, which this one takes the place of.
 */
const over: Decider = (state, { payload }, newId) => {
  const task = taskOf(state, payload);
  if (task === undefined) return { refused: NOT_ITS_TASK };
  return { events: ended(state, task.id, payload.goesOn, payload.text, newId), effects: [] };
};

/** All the engine's own; no client sends one. */
export const COMPUTER_ADD_DECIDERS: Record<string, Decider> = {
  "computer.add.goes-on.bot": goingOn(GOES_ON, COMPUTER_ADD_WORDS.goesOn),
  "computer.add.ended.bot": over,
  "computer.remove.goes-on.bot": goingOn(REMOVE_GOES_ON, COMPUTER_REMOVE_WORDS.goesOn),
  "computer.remove.ended.bot": over,
  /**
   * At a start: each add and removal whose end this engine can't be told any more says so. `mac`:
   * this computer.
   */
  "computer.adds.left"(state, command, newId) {
    const mac = typeof command.payload.mac === "string" ? command.payload.mac : undefined;
    return {
      events: state.computersGoingOn().flatMap(({ id, taskId, text }) => {
        const [still, words] = id.startsWith(REMOVE_GOES_ON)
          ? [STILL_REMOVED, COMPUTER_REMOVE_WORDS]
          : [STILL, COMPUTER_ADD_WORDS];
        const name = text.endsWith(still) ? text.slice(0, -still.length) : "that computer";
        return ended(state, taskId, id, words.notKnown(name, mac), newId);
      }),
      effects: [],
    };
  },
};

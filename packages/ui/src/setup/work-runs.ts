// Whether removing a computer can interrupt a run, as Remove's sheet says it.
import type { ClawtrateState, Task, WorkMachine } from "@clawtrate/core";
import { botListStamp } from "../stamp.ts";
import { MACHINES_WORDS as W } from "./machine-words.ts";

/** A run of it is in progress, where only its status says: a question can stay open after its run. */
const inProgress = ({ status, asking }: Task): boolean =>
  status === "running" || (status === "waiting" && asking?.live === true);

/**
 * The bots with a run in progress on `machine`, by where the engine says each run is: a bot that
 * moved finishes its run where it began. An engine that doesn't say leaves only where the bot works
 * now, so its run may be there while that computer is connected: a run whose computer is lost is no
 * longer in progress. Undefined where none is known, which doesn't say that none is.
 */
export function runWarning(
  { connection, bots, tasksByBot }: Pick<ClawtrateState, "connection" | "bots" | "tasksByBot">,
  machine: WorkMachine,
): string | undefined {
  // What the app last heard may have changed since.
  if (connection.status !== "connected") return W.runsUnknown(machine.name);
  const named = (has: (task: Task, worksOn: string | undefined) => boolean) =>
    bots
      .filter((bot) => tasksByBot[bot.id]?.some((task) => has(task, bot.worksOn)))
      .map((bot) => bot.name);
  const there = named((task) => task.runningOn === machine.id);
  if (there.length > 0) return W.runsThere(there, machine.name, false);
  if (!machine.connected) return undefined;
  const maybe = named(
    (task, worksOn) => task.runningOn === undefined && worksOn === machine.id && inProgress(task),
  );
  return maybe.length > 0 ? W.runsThere(maybe, machine.name, true) : undefined;
}

/**
 * The same of a computer added over SSH, called `name`, whose engine a removal stops: the bots there
 * with a run in progress, wherever it is, by that engine's own list read on this connection.
 */
export function stopWarning(
  state: Pick<ClawtrateState, "connection" | "discovery" | "bots" | "tasksByBot" | "botHomes">,
  machine: { homeId?: string | undefined; current: boolean },
  name: string,
): string | undefined {
  const home = state.botHomes?.find((each) => each.id === machine.homeId);
  const known = machine.current
    ? botListStamp(state.connection, state.discovery) !== null
    : home?.connected === true && home.tasksRead === true;
  if (!known) return W.stopUnknown(name);
  const { bots, tasksByBot } = machine.current ? state : home!;
  const there = bots.filter((bot) =>
    tasksByBot[bot.id]?.some((task) => task.runningOn !== undefined || inProgress(task)),
  );
  return there.length > 0
    ? W.runsStopped(
        there.map((bot) => bot.name),
        name,
      )
    : undefined;
}

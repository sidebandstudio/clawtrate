// On the engine, where a bot works: this engine's own machine, or a machine that works for it. Its
// Works on row, the sheet that moves it, and what its chats say while that machine is away.

import {
  MAX_WORK_MACHINES,
  type Bot,
  type ConnectionState,
  type WorkMachine,
} from "@clawtrate/core";
import { clockTime, computerLabel, daysAgo, stampTime } from "../format.ts";
import { MACHINES_WORDS } from "../setup/machine-words.ts";
import { ENGINE_AGENT_NAMES } from "./words.ts";

export const WORKS_ON_WORDS = {
  group: "Where it works",
  row: "Works on",
  home: "Your bots live here",
  connected: "Connected",
  lastSeen: (when: string) => `Last seen ${when}`,
  moveTitle: (bot: string, machine: string) => `Move ${bot} to ${machine}?`,
  moveLead: (bot: string, machine: string, from: string) =>
    `From its next task, ${bot} works on ${machine} on the subscription you choose, and its working files stay on ${from}.`,
  /** The sheet for another sign-in on the machine it works on: its Runs on. */
  runsOnLead: (bot: string) =>
    `${bot} moves from its next task, and a task that's running finishes where it started.`,
  moveTo: (machine: string) => `Move to ${machine}`,
  signedInOn: (machine: string) => `Signed in on ${machine}`,
  notSignedIn: (agent: string, machine: string) =>
    `${agent} isn't signed in on ${machine}, so it can't run this bot`,
  nothingSignedIn: (machine: string) => `Nothing is signed in on ${machine} yet.`,
  /** A machine linked that has said nothing of its sign-ins, as one on an older build. */
  notReported: (machine: string) => `${machine} hasn't said what is signed in there`,
  notConnected: (machine: string) => `${machine} isn't connected`,
  seen: (when: string) => `last seen ${when}`,
  movedNote: (bot: string, machine: string) => `${bot} works on ${machine} from its next task`,
  needsSubscription: (bot: string, machine: string) =>
    `${bot} needs a subscription on ${machine} before it can work there`,
  choose: "Choose…",
  waitingFor: (machine: string) => `Waiting for ${machine}`,
  removed:
    "That computer is no longer in your list. Edit this message to send it where the bot works now, or cancel it.",
  cannotEdit:
    "That computer is no longer in your list, so this can't be sent. Cancel it and write it again.",
  waiting: "Waiting",
} as const;

/** "5:31 PM" today, "yesterday 9:02 AM", "Mon, Nov 9 2:14 PM": when the engine last heard from it. */
export const seenWords = (at: number, now = Date.now()): string =>
  daysAgo(at, now) <= 0 ? clockTime(at) : stampTime(at, now).replace(/^Yesterday\b/, "yesterday");

/** "MacBook Air isn't connected · last seen 5:31 PM" */
export const awayLine = (machine: WorkMachine): string =>
  `${WORKS_ON_WORDS.notConnected(machine.name)} · ${WORKS_ON_WORDS.seen(seenWords(machine.lastSeenAt))}`;

/** The machine `id` names, while it isn't connected; undefined at home, connected or unknown. */
export function awayMachine(
  machines: readonly WorkMachine[] | undefined,
  id: string | undefined,
): WorkMachine | undefined {
  const found = id === undefined ? undefined : machines?.find((each) => each.id === id);
  return found?.connected === false ? found : undefined;
}

export function waitingComputer(
  machines: readonly WorkMachine[] | undefined,
  id: string | undefined,
  canEdit: boolean,
) {
  if (!machines || id === undefined) return undefined;
  const machine = machines.find((each) => each.id === id);
  if (machine?.connected === false)
    return { label: WORKS_ON_WORDS.waitingFor(machine.name), removed: false };
  // A full list may have been cut short by the client.
  if (!machine && machines.length < MAX_WORK_MACHINES)
    return { label: canEdit ? WORKS_ON_WORDS.removed : WORKS_ON_WORDS.cannotEdit, removed: true };
  return undefined;
}

/** The computer a bot works on, as the Computer tab's first row says it on every device. */
export type WorkPlace = { name: string; connected: boolean; state: string; seen: string | null };

/**
 * Where `bot` works, from what the engine recorded: that computer's name, whether it's connected,
 * and, while it isn't, when the engine last heard from it. Undefined where the engine doesn't say:
 * it names machines only to a connection that manages it, and a machine it no longer lists is gone.
 */
export function workPlace(
  bot: Pick<Bot, "worksOn"> | undefined,
  machines: readonly WorkMachine[] | undefined,
  connection: Pick<ConnectionState, "status" | "computer">,
): WorkPlace | undefined {
  if (!bot || !machines) return undefined;
  const machine = machines.find((each) => each.id === bot.worksOn);
  if (bot.worksOn !== undefined && !machine) return undefined;
  const connected = connection.status === "connected" && machine?.connected !== false;
  return {
    name: machine?.name ?? computerLabel(connection.computer),
    connected,
    state: connected ? MACHINES_WORDS.connectedWord : MACHINES_WORDS.notConnected,
    seen:
      machine?.connected === false ? WORKS_ON_WORDS.lastSeen(seenWords(machine.lastSeenAt)) : null,
  };
}

export const agentWord = (agent: string): string => ENGINE_AGENT_NAMES[agent] ?? agent;

// On the engine, where a bot works: this engine's own machine, or a machine that works for it. Its
// Works on row, the sheet that moves it, and what its chats say while that machine is away.

import {
  MAX_WORK_MACHINES,
  type AccountsState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type GatewayAccount,
  type MeantFor,
  type RunWait,
  type WorkMachine,
} from "@clawtrate/core";
import { clockTime, computerLabel, daysAgo, machineName, stampTime } from "../format.ts";
import { useKeyedRead } from "../routines/read.ts";
import { MACHINES_WORDS } from "../setup/machine-words.ts";
import { notYetLine, notYetThere } from "@clawtrate/engine/ask-words";
import { tooOldLine } from "./rule-words.ts";
import {
  programNames,
  providerName,
  RUNS_ON_WORDS,
  signedOut,
  subscriptionGroups,
  subscriptionName,
} from "./runs-on-words.ts";
import { engineState, ENGINE_AGENT_NAMES } from "./words.ts";

type Stays = { skills: boolean; files: boolean };

export function useWhatStays(invoke: ClawtrateBridge["invoke"], bot: Bot, to: string | null) {
  const { id: botId, worksOn, botSequence } = bot;
  // Moved home, it is back with them.
  const key = to === null || to === worksOn ? null : JSON.stringify([botId, botSequence]);
  const [read] = useKeyedRead(
    key,
    async () => {
      const [skills, references] = await Promise.all([
        invoke({ type: "listBotSkills", botId }).catch(() => null),
        invoke({ type: "listBotReferences", botId }).catch(() => null),
      ]);
      return {
        skills: !!skills?.own.length,
        files: !!references?.files.some((file) => !file.missing),
      };
    },
    invoke,
  );
  return read.status === "ready" ? read.value : undefined;
}

export const WORKS_ON_WORDS = {
  group: "Where it works",
  row: "Works on",
  home: "Your bots live here",
  connected: "Connected",
  lastSeen: (when: string) => `Last seen ${when}`,
  moveTitle: (bot: string, machine: string) => `Move ${bot} to ${machine}?`,
  moveLead: (bot: string, machine: string, from: string, stays?: Stays) => {
    const lead = `From your next message, also in the chats it has, ${bot} works on ${machine} on the subscription you choose, and its working files stay on ${from}.`;
    if (stays?.skills && stays.files)
      return `${lead} Its skills and the files you gave it stay where they are.`;
    if (stays?.skills) return `${lead} Its skills stay where they are.`;
    if (stays?.files) return `${lead} The files you gave it stay where they are.`;
    return lead;
  },
  /** The sheet for another sign-in on the machine it works on: its Runs on. */
  runsOnLead: (bot: string, kept: boolean) =>
    kept
      ? `${bot} moves from your next message, and messages you already sent finish where they started.`
      : `${bot} moves from its next run, and a run that's going finishes where it started.`,
  moveTo: (machine: string) => `Move to ${machine}`,
  signedInOn: (machine: string) => `Signed in on ${machine}`,
  notSignedIn: (agent: string, machine: string) =>
    `${agent} isn't signed in on ${machine}, so it can't run this bot`,
  nothingSignedIn: (machine: string) => `Nothing is signed in on ${machine} yet.`,
  /** A machine linked that has said nothing of its sign-ins, as one on an older build. */
  notReported: (machine: string) => `${machine} hasn't said what is signed in there`,
  /** Under a bot's model menu while its machine's models aren't known: `here` is whose are shown. */
  noModels: (machine: string, here: string) =>
    `${machine}'s models aren't known here yet. These are ${here}'s.`,
  notConnected: (machine: string) => `${machine} isn't connected`,
  seen: (when: string) => `last seen ${when}`,
  movedNote: (bot: string, machine: string) => `${bot} works on ${machine} from your next message`,
  needsSubscription: (bot: string, machine: string) =>
    `${bot} needs a subscription on ${machine} before it can work`,
  choose: "Choose…",
  /** On a waiting message that can't run on what it was sent for; `now`: what its bot runs on. */
  meantFor: (then: string, now: string) =>
    `This was meant for ${then}. Send it with ${now} instead?`,
  /** Two computers this app isn't told the names of, or knows by the same words. */
  elsewhere: "another computer",
  whereNow: (bot: string) => `the computer ${bot} works on now`,
  meantForOnly: (then: string, bot: string) =>
    `This was meant for ${then}. To send it, choose what ${bot} runs on.`,
  waitingFor: (machine: string) => `Waiting for ${machine}`,
  /** On a waiting message, like "Sends when it's done". */
  sendsOnceBack: (machine: string) => `Sends when ${machine} is back`,
  /** The chat's line; `opens`: this person can open Settings › Computers. */
  twoWaits: (machine: string, bot: string, opens: boolean) =>
    `${MACHINES_WORDS.twoConnected(machine)}, so ${bot} waits.${opens ? " Choose one in Settings › Computers." : ""}`,
  removed:
    "That computer is no longer in your list. Edit this message to send it where the bot works now, or cancel it.",
  cannotEdit:
    "That computer is no longer in your list, so this can't be sent. Cancel it and write it again.",
  waiting: "Waiting",
} as const;

/** "5:31 PM" today, "yesterday 9:02 AM", "Mon, Nov 9 2:14 PM": when the engine last heard from it. */
export const seenWords = (at: number, now = Date.now()): string =>
  daysAgo(at, now) <= 0 ? clockTime(at) : stampTime(at, now).replace(/^Yesterday\b/, "yesterday");

/** Whether a run starts there: it is connected, and one computer is on its join. */
const runsThere = (machine: WorkMachine): boolean => machine.connected && !machine.twoConnected;

/** "MacBook Air isn't connected · last seen 5:31 PM", or that two computers have connected as it. */
export const awayLine = (machine: WorkMachine): string =>
  machine.twoConnected
    ? MACHINES_WORDS.twoConnected(machine.name)
    : `${WORKS_ON_WORDS.notConnected(machine.name)} · ${WORKS_ON_WORDS.seen(seenWords(machine.lastSeenAt))}`;

/** The machine `id` names, while it isn't connected; undefined at home, connected or unknown. */
export function awayMachine(
  machines: readonly WorkMachine[] | undefined,
  id: string | undefined,
): WorkMachine | undefined {
  const found = id === undefined ? undefined : machines?.find((each) => each.id === id);
  return found?.connected === false ? found : undefined;
}

/**
 * The computer a run's agent was missing or signed out on (`RunError.worksOn`), as its card names
 * it: by its name in the list, or as the other computer once the list no longer has it.
 */
export const ranOnComputer = (
  machines: readonly Pick<WorkMachine, "id" | "name">[] | undefined,
  id: string,
): string => machines?.find((each) => each.id === id)?.name ?? "the other computer";

/** The machine `id` names, while a run for it waits: `awayMachine`, or two connected as it. */
export function waitingMachine(
  machines: readonly WorkMachine[] | undefined,
  id: string | undefined,
): WorkMachine | undefined {
  const found = id === undefined ? undefined : machines?.find((each) => each.id === id);
  return found && !runsThere(found) ? found : undefined;
}

/** The line in the chats of `bot`, whose runs wait for `machine`. */
export const waitingLine = (
  machine: WorkMachine,
  bot: string,
  opens: boolean,
): { text: string; more: string | null; whole?: true } =>
  machine.twoConnected
    ? { text: WORKS_ON_WORDS.twoWaits(machine.name, bot, opens), more: null, whole: true }
    : {
        text: WORKS_ON_WORDS.notConnected(machine.name),
        more: WORKS_ON_WORDS.seen(seenWords(machine.lastSeenAt)),
      };

/** What a run waits for before it begins, as its chat says it. */
export const RUN_WAIT_WORDS: Record<RunWait, string> = {
  work: "Waiting for earlier work",
  answer: "Waiting for your answer",
  approval: "Waiting for your approval",
  place: "Waiting for its turn",
  start: "Waiting for its turn",
};

/** "Due at 8:15 AM. Waiting for earlier work", or with no time it was due, `words` alone. */
export const dueAndWait = (due: number | undefined, words: string, now = Date.now()): string =>
  due === undefined
    ? words
    : `Due ${daysAgo(due, now) <= 0 ? "at " : ""}${seenWords(due, now)}. ${words}`;

/**
 * What a run that hasn't begun waits for, outside its chat, after when it was due: "Waiting for
 * Spare laptop", for one that starts there once it connects, or "Waiting for earlier work in “Shelf
 * counts”"; undefined for one that began, or whose engine doesn't say.
 */
export function awayWait(
  machines: readonly WorkMachine[] | undefined,
  run: { waitsFor?: string; waitsOn?: RunWait; waitsIn?: string; waitsDue?: number },
): string | undefined {
  const machine = waitingMachine(machines, run.waitsFor);
  if (machine) return dueAndWait(run.waitsDue, WORKS_ON_WORDS.waitingFor(machine.name));
  if (run.waitsOn === undefined) return undefined;
  const where =
    run.waitsOn === "start"
      ? ""
      : run.waitsOn === "place"
        ? " behind other chats"
        : ` in ${run.waitsIn ? `“${run.waitsIn}”` : "its chat"}`;
  return dueAndWait(run.waitsDue, `${RUN_WAIT_WORDS[run.waitsOn]}${where}`);
}

/** What a message for a computer that isn't connected says; undefined for any other. */
export function sendsOnceBack(
  machines: readonly WorkMachine[] | undefined,
  id: string | undefined,
): string | undefined {
  const machine = waitingMachine(machines, id);
  // Two connected as it: it is there, and the chat says to choose one.
  return machine && !machine.twoConnected ? WORKS_ON_WORDS.sendsOnceBack(machine.name) : undefined;
}

export function waitingComputer(
  machines: readonly WorkMachine[] | undefined,
  id: string | undefined,
  canEdit: boolean,
) {
  if (!machines || id === undefined) return undefined;
  const machine = machines.find((each) => each.id === id);
  if (machine && !runsThere(machine))
    return { label: WORKS_ON_WORDS.waitingFor(machine.name), removed: false };
  // A full list may have been cut short by the client.
  if (!machine && machines.length < MAX_WORK_MACHINES)
    return { label: canEdit ? WORKS_ON_WORDS.removed : WORKS_ON_WORDS.cannotEdit, removed: true };
  return undefined;
}

/** The bot of a chat in its list. The engine's key for a chat doesn't name its bot. */
export const botOfChat = <B extends Pick<Bot, "id">>(
  { bots, tasksByBot }: { bots: readonly B[]; tasksByBot: ClawtrateState["tasksByBot"] },
  taskKey: string,
): B | undefined => bots.find((each) => tasksByBot[each.id]?.some((task) => task.key === taskKey));

/**
 * What a waiting message asks that can't run on what it was sent for, and what its Send takes: what
 * its bot runs on now, as the line names it, or null while that is nothing. Each is named with its
 * computer only when the two aren't on the same one, or in words that tell them apart where this app
 * isn't told their names.
 */
export function askedWhere(
  { agent, name, subscriptionId, worksOn }: MeantFor,
  bot: Pick<Bot, "id" | "name" | "worksOn" | "needsSubscription"> | undefined,
  { accounts, bindings }: Pick<AccountsState, "accounts" | "bindings">,
  machines: readonly WorkMachine[] | undefined,
  connection: Pick<ConnectionState, "computer">,
): { line: string; send: { account: string; worksOn?: string | null } | null } {
  const named = programNames(accounts);
  const apart = machines !== undefined && (worksOn ?? null) !== (bot?.worksOn ?? null);
  const account = bindings.find((each) => each.botId === bot?.id)?.account;
  const now = accounts.find((each) => each.id === account);
  const at = (id: string | null | undefined) =>
    id == null ? machineName(connection) : ranOnComputer(machines, id);
  // It asks as one of the two is another: on the same subscription, that is the computer.
  const untold = machines === undefined && account === `${agent}:${subscriptionId}`;
  const alike = apart && at(worksOn) === at(bot?.worksOn);
  const [there, here] =
    untold || alike
      ? [WORKS_ON_WORDS.elsewhere, WORKS_ON_WORDS.whereNow(bot?.name ?? "the bot")]
      : [at(worksOn), at(bot?.worksOn)];
  const on = (where: string) => (untold || apart ? ` on ${where}` : "");
  const then = `${named(agent, name, undefined, subscriptionId)}${on(there)}`;
  if (!now || bot?.needsSubscription)
    return { line: WORKS_ON_WORDS.meantForOnly(then, bot?.name ?? "the bot"), send: null };
  return {
    line: WORKS_ON_WORDS.meantFor(then, `${providerName(now, accounts)}${on(here)}`),
    send: { account: now.id, ...(machines && { worksOn: bot?.worksOn ?? null }) },
  };
}

/** The computer a bot works on, as the Computer tab's first row says it on every device. */
export type WorkPlace = { name: string; connected: boolean; state: string; seen: string | null };

/**
 * Where `bot` works, from what the engine recorded: that computer's name, whether it's connected,
 * and, while it isn't, when the engine last heard from it; or that two computers have connected as
 * it, and its runs wait. Undefined where the engine doesn't say: it names machines only to a
 * connection that manages it, and a machine it no longer lists is gone.
 */
export function workPlace(
  bot: Pick<Bot, "worksOn"> | undefined,
  machines: readonly WorkMachine[] | undefined,
  connection: Pick<ConnectionState, "status" | "computer">,
): WorkPlace | undefined {
  if (!bot || !machines) return undefined;
  const machine = machines.find((each) => each.id === bot.worksOn);
  if (bot.worksOn !== undefined && !machine) return undefined;
  if (machine?.twoConnected)
    return {
      name: machine.name,
      connected: false,
      state: WORKS_ON_WORDS.waiting,
      seen: MACHINES_WORDS.twoConnected(machine.name),
    };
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

/** Under a machine in Works on: "Connected", "Last seen 5:31 PM", or that two connected as it. */
export const machineNote = (machine: WorkMachine): string =>
  machine.twoConnected
    ? MACHINES_WORDS.twoConnected(machine.name)
    : machine.connected
      ? WORKS_ON_WORDS.connected
      : WORKS_ON_WORDS.lastSeen(seenWords(machine.lastSeenAt));

/** Runs on's line for a bot on `machine` running `agent`: that machine's own sign-in of it. */
export function machineRunsOnLine(agent: string, machine: WorkMachine): string {
  const state = machine.agents?.find((each) => each.agent === agent)?.state;
  return !runsThere(machine)
    ? awayLine(machine)
    : machine.agents === undefined
      ? WORKS_ON_WORDS.notReported(machine.name)
      : state === "ready"
        ? WORKS_ON_WORDS.signedInOn(machine.name)
        : WORKS_ON_WORDS.notSignedIn(agentWord(agent), machine.name);
}

export type MoveChoice = { account: string; agent: string; name: string };

/**
 * The sheet that moves `bot` to `to` (null: this engine's computer): what is signed in there, as it
 * was said. One there is chosen already; with several, none is, until the person picks (`picked`;
 * undefined before any pick). A machine not connected, or that hasn't said, can't be moved to. One
 * picked that went from the list before Move says why, and nothing is chosen in its place. Another
 * of the sign-ins on the machine it works on is its Runs on; a bot back from a machine with none
 * chosen here has nothing chosen, so the one it was left on chooses it too. Each state is a plain
 * line; Move is the engine's to refuse, in its own words, when what was chosen went first.
 */
export function moveSheet({
  bot,
  to,
  machines,
  accounts,
  connection,
  picked,
  stays,
  nameOf = subscriptionName,
}: {
  bot: Pick<
    Bot,
    "id" | "name" | "worksOn" | "needsSubscription" | "askFirst" | "rules" | "permissions"
  >;
  to: string | null;
  machines: readonly WorkMachine[];
  accounts: Pick<AccountsState, "accounts" | "bindings">;
  connection: Pick<ConnectionState, "computer" | "canManage" | "waitsAsSent">;
  picked: string | null | undefined;
  stays?: Stays | undefined;
  /** What a subscription here is called; as the iPhone names it where none is given. */
  nameOf?: (account: GatewayAccount, accounts: readonly GatewayAccount[]) => string;
}) {
  // In a sentence: "this Mac", or the engine's computer by its name.
  const home = machineName(connection);
  const target = to === null ? undefined : machines.find((each) => each.id === to);
  const name = to === null ? home : (target?.name ?? "");
  const from = machines.find((each) => each.id === bot.worksOn)?.name ?? home;
  const same = to === (bot.worksOn ?? null);
  const computer = connection.computer ?? "this computer";
  const choices: MoveChoice[] =
    to === null
      ? subscriptionGroups(accounts.accounts)
          .flatMap((group) => group.accounts)
          .filter((each) => engineState(each, computer) === null && !signedOut(each))
          .map((each) => ({
            account: each.id,
            agent: each.provider,
            name: nameOf(each, accounts.accounts),
          }))
      : target && runsThere(target)
        ? (target.agents ?? [])
            .filter((each) => each.state === "ready")
            .map(({ agent }) => ({ account: `${agent}:${agent}`, agent, name: agentWord(agent) }))
        : [];
  const current =
    same && bot.needsSubscription !== true
      ? (accounts.bindings.find((each) => each.botId === bot.id)?.account ?? null)
      : null;
  const pick = picked === undefined ? current : picked;
  const away = target !== undefined && !runsThere(target) ? awayLine(target) : null;
  const kept = choices.find((each) => each.account === pick);
  const gone =
    away === null && pick !== null && pick !== current && kept === undefined
      ? WORKS_ON_WORDS.notSignedIn(agentWord(pick.split(":")[0]!), name)
      : null;
  const chosen =
    kept?.account ?? (pick === null && choices.length === 1 ? choices[0]!.account : null);
  // What is signed in there is chosen, and Clawtrate there can't ask about the bot's list yet.
  const there = target?.agents?.find((each) => `${each.agent}:${each.agent}` === chosen);
  const tooOld = there?.tooOldToAsk ? tooOldLine(bot, there.tooOldToAsk, name) : null;
  // Nor can one that asks before changes go where that agent's bots can't yet, nor any bot where
  // full access isn't allowed either.
  const on = choices.find((each) => each.account === chosen)?.agent;
  const cant =
    on !== undefined &&
    chosen !== current &&
    !(same && accounts.bindings.find((each) => each.botId === bot.id)?.provider === on) &&
    (to === null
      ? accounts.accounts.some((each) => each.id === chosen && each.asksNotYet)
      : notYetThere(target?.asksNotYet, on));
  const held = cant === "limited" || bot.permissions === "ask" ? cant : false;
  const notYet = held && on !== undefined ? notYetLine(held, agentWord(on), bot.name) : null;
  const notReported = target?.connected === true && target.agents === undefined;
  const states =
    away !== null
      ? [away]
      : notReported
        ? [WORKS_ON_WORDS.notReported(name)]
        : choices.length > 0
          ? [gone, tooOld, notYet].filter((line) => line !== null)
          : target?.agents?.length
            ? target.agents.map(({ agent }) => WORKS_ON_WORDS.notSignedIn(agentWord(agent), name))
            : [WORKS_ON_WORDS.nothingSignedIn(name)];
  return {
    name,
    same,
    choices,
    current,
    chosen,
    states,
    away,
    canMove:
      chosen !== null &&
      chosen !== current &&
      tooOld === null &&
      notYet === null &&
      connection.canManage,
    title: same ? RUNS_ON_WORDS.sheetTitle(bot.name) : WORKS_ON_WORDS.moveTitle(bot.name, name),
    lead: same
      ? WORKS_ON_WORDS.runsOnLead(bot.name, connection.waitsAsSent === true)
      : WORKS_ON_WORDS.moveLead(bot.name, name, from, stays),
    confirm: same ? RUNS_ON_WORDS.confirm : WORKS_ON_WORDS.moveTo(name),
  };
}

// The Clawtrate tools for the person's computers (#3873). The list, the SSH runs and the codes are
// the Mac app's, so each call is a request the owner's own open app carries out with the function
// its button calls (`computer-requests.ts`). The app decides what it does: these tools only ask and
// word its answer. Only the owner's own words in a running turn let a call ask at all.
import { noDeviceMarkWords } from "@clawtrate/core";
import { z } from "zod";
import { settingRefusal } from "../setting-refusal.ts";
import { notAdded } from "../computer-stop-words.ts";
import {
  APPS_COMPUTER,
  clawtrateOn as on,
  startClawtrateOn as On,
  type ComputerAction,
  type ComputerAnswer,
  type ComputerOutcome,
  type ComputerRemoval,
  type ListedComputer,
} from "../computer-requests.ts";
import { COMPUTER_NAME_WORDS } from "../computer-renames.ts";
import { fromUnmarked } from "../turns/speaker.ts";
import { DEVICE_NAME_MAX_CHARS, isDeviceName } from "../wire/frames.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";

/** Every sentence of these tools. A name in them is the app's, as the engine checked it. */
export const COMPUTERS_WORDS = {
  noApp: (mac: string | undefined) =>
    mac
      ? `The computer list in Clawtrate on ${mac} is unavailable.`
      : "The original app’s computer list is unavailable.",
  olderApp: (mac: string | undefined) =>
    mac
      ? `This version of Clawtrate on ${mac} can't list computers in chat.`
      : "That version of Clawtrate can't list computers in chat.",
  listGone: (mac: string | undefined) => `${On(mac)} closed before it answered.`,
  gone: (mac: string | undefined) =>
    `${On(mac)} closed before it answered, so it isn't known whether that happened.`,
  /**
   * As for an email's card: `computer` is the engine's computer. With the owner's app open there,
   * that app marks a device; else the device asks for a code itself.
   */
  notTheOwner: (computer: string | undefined, appHere: boolean, noDeviceMark = false) =>
    noDeviceMark
      ? `Only the owner can ask for this, from a device marked as theirs. ${noDeviceMarkWords(computer)}`
      : appHere
        ? `Only the owner can ask for this. If that's you, use Clawtrate on ${computer?.trim() || "this bot's computer"}, or mark this device as yours there.`
        : `Only the owner can ask for this, from a device marked as theirs. If that's you, open Clawtrate on your own computer, go to Settings › Computers, choose ${computer?.trim() || "this bot's computer"} and press Mark as yours.`,
  /** For a run that no message from an unmarked device keeps from it, as a routine's. */
  notAsked:
    "This run didn't begin with a message from the person, so it can't do this. " +
    "Tell the person what you'd do and ask them.",
  stopped: "This run was stopped. Nothing was asked.",
  ended: "This run ended before the app answered, so it isn't known whether that happened.",
  notAllowed: (mac: string | undefined) => `${On(mac)} doesn't let a bot do that.`,
  notFound: "That computer isn't listed. Call list_computers for the ids.",
  none: (mac: string | undefined) => `${On(mac)} has no other computers yet.`,
  listed: (mac: string | undefined) => `The computers in ${on(mac)}:`,
  /** Named again, not "that computer", which could be the last one listed. */
  found: (mac: string | undefined) => `Found on ${mac ?? APPS_COMPUTER} and not added yet:`,
  connected: (name: string) => `${name} is connected.`,
  notConnected: (name: string, mac: string | undefined) =>
    `${name} couldn't be connected again. ${On(mac)} shows why.`,
  /** Still not connected, where the app shows no reason: said only as far as it is known. */
  away: (name: string, answered: boolean, trying: boolean, mac: string | undefined) =>
    `${name} ${answered ? "couldn't be connected again" : "didn't answer"}.` +
    (trying ? ` ${On(mac)} keeps trying.` : ""),
  needsPerson: (name: string, mac: string | undefined) =>
    `${name} needs the person to connect it again, in Computers in ${on(mac, "their")}: it asks ` +
    "for something only they can give, such as a password or a check of its key.",
  busy: (mac: string | undefined) =>
    `${On(mac)} is already changing a computer. Try again once that's done.`,
  tooSoon: (mac: string | undefined) =>
    `${On(mac)} tried a computer a moment ago. Try again in a minute.`,
  /** The app was told the computer by an id it gave, which only that app may be asked about. */
  listAgain: "That computer's id is no longer known. Call list_computers for the ids.",
  /** The approval card of a bot that asks before changes: the computer as its app last called it. */
  card: (name: string) => `Connect ${name} again`,
  renameCard: (name: string, to: string) => `Rename ${name} to ${to}`,
  badName: `A computer's name is one line of at most ${DEVICE_NAME_MAX_CHARS} characters. Nothing was changed.`,
  sameName: (name: string) => `It is called ${name} already. Nothing was changed.`,
  notSaved: (name: string, mac: string | undefined) =>
    `${On(mac)} couldn't save the new name. It is still called ${name}.`,
  /** What a yes does stands under what is asked. The address goes beside it (`AgentRequest.address`). */
  addCard: (name: string) =>
    `Add ${name} to your computers\nClawtrate connects to it over SSH, and installs itself there ` +
    "if it isn't yet.",
  /** The name isn't in the app's list now, or is none a list could have given. */
  notFoundThere: (mac: string | undefined) =>
    `That isn't one of the computers found on ${mac ?? APPS_COMPUTER}. Call list_computers for the ones ` +
    "that can be added.",
  /** From an app on another computer, which asks the person itself (`askThere`). */
  nothingToAdd: (name: string, mac: string | undefined) =>
    `${On(mac, "their")} finds no computer called ${name} that it can add. ` +
    "It may be on their list already.",
  nothingToRemove: (name: string, mac: string | undefined) =>
    `${On(mac)} has no computer called ${name} to remove, or more than one.`,
  asking: (mac: string | undefined) => `${On(mac)} is already asking about a computer.`,
  oneAMinute: (mac: string | undefined) =>
    `${On(mac)} takes one request a minute. Try again in a minute.`,
  /** The person said no there, or nothing in time. They read it in the chat too. */
  notAllowedThere: "This wasn't allowed. Nothing was done.",
  /**
   * What a yes to a removal does. Its own name stands first, where the person called it something
   * else, and then whether the app shows its bots now.
   */
  removeCard: ({ name, kind, ownName, shown }: ComputerRemoval, mac: string | undefined) =>
    [
      kind === "ssh" ? `Remove Clawtrate from ${name}` : `Take ${name} off your computers`,
      ...(ownName === undefined ? [] : [`Its own name is ${ownName}.`]),
      kind === "ssh"
        ? `Clawtrate and its bots stop there, including any bot that's working. The bots and their files stay on ${name}.`
        : `Its bots keep working there. ${On(mac)} no longer shows them.`,
      ...(shown ? [`${On(mac)} is showing ${name} now, and leaves it.`] : []),
      kind === "ssh"
        ? `This can't be undone, but adding ${name} again brings its bots back.`
        : `This can't be undone, but you can add ${name} again with a new code.`,
    ].join("\n"),
  /** What a yes does where only the app's list changes, after a removal that failed. */
  onlyHereCard: ({ name, ownName, shown, failed }: ComputerRemoval, mac: string | undefined) =>
    [
      `Only remove ${name} from ${mac ?? APPS_COMPUTER}`,
      ...(ownName === undefined ? [] : [`Its own name is ${ownName}.`]),
      // Without an answer to that removal, nobody knows whether it is still there.
      `Clawtrate ${failed === "unknown" ? "may still be" : "stays"} on ${name}. ` +
        `To remove it from there later, add ${name} again over SSH.`,
      ...(shown ? [`${On(mac)} is showing ${name} now, and leaves it.`] : []),
      "This can't be undone.",
    ].join("\n"),
  /** Its page offers that only then. */
  onlyAfterFailed: (name: string) =>
    `${name} can be taken off the list alone only after removing Clawtrate from it has failed. ` +
    "Nothing was changed.",
  /** The app is on another computer than the bot. Said in full: `name` is a computer too. */
  onlyHereThere: (name: string) =>
    `The person does this in Clawtrate on the computer they use it on: Settings › Computers, ${name}, ` +
    "Remove. If that fails, it offers to only remove it from the computer they use Clawtrate on.",
  /** After a removal that failed, for the bot alone. */
  offersOnlyHere: (said: string) =>
    `${said} If the person wants it off their list all the same, call this again with only_here.`,
  /** Its card would read the same as another's. */
  alike: (name: string) =>
    `Several of your computers are called ${name}. Remove the one you mean in Settings › Computers.`,
  removed: (said: string) => `${said} The task shows a line saying so. It can't be undone.`,
  addNeedsPerson: (name: string, installed: boolean | undefined, mac: string | undefined) =>
    `${notAdded(name, installed)} It asks for something only the person can give, such as a password ` +
    `or a check of its key. They can add it in ${on(mac, "their")}, under Settings › Computers.`,
  notAdded: (said: string, mac: string | undefined) =>
    `${said} ${On(mac, "their")} shows more when the person adds it there, ` +
    "under Settings › Computers.",
  added: (said: string) => `${said} The task shows a line saying so.`,
  renamed: (said: string) => `${said} The task shows a line saying so, and the person can undo it.`,
} as const;

/**
 * The key a turn's refusal is kept under among its sign-ins (`signInsOf`): no subscription's id
 * starts with a control character. Refused once for someone else's words, a call stays refused for
 * the rest of the turn, whatever joins or leaves it.
 */
const REFUSED_IN_TURN = "\u0000computers";

/**
 * What a call is told where the running turn's words aren't the owner's own (`ownersWords`): how to
 * mark a device only where one that isn't marked is why (`fromUnmarked`), else to ask the person.
 */
export function notOwnersLine({
  record,
  turnId,
  computerName,
  computers,
  devices,
}: Pick<ToolContext, "record" | "turnId" | "computerName" | "computers" | "devices">): string {
  const message =
    turnId === undefined ? undefined : record.view((state) => fromUnmarked(state, turnId));
  if (message === undefined) return COMPUTERS_WORDS.notAsked;
  if (devices?.noDeviceMark?.()) {
    const id = computers?.cameFrom([message]);
    if (id === undefined || !devices.noDeviceMark(id)) return "Only the owner can ask for this.";
    return COMPUTERS_WORDS.notTheOwner(computerName?.(), false, true);
  }
  return COMPUTERS_WORDS.notTheOwner(computerName?.(), computers?.appHere() === true);
}

/**
 * Why a call can't ask the app now, or the turn's words, newest first, when it may: as
 * `sign_in_agent`'s check, but the owner's words on a device they marked count as theirs too.
 */
export function computersRefusal(
  context: ToolContext,
): { refused: string } | { words: readonly string[] } {
  const { turnId } = context;
  const turn = turnId === undefined ? undefined : context.record.view((s) => s.turn(turnId));
  if (turn?.status !== "running") return { refused: notOwnersLine(context) };
  if (turn.stopRequested) return { refused: COMPUTERS_WORDS.stopped };
  const kept = context.signInsOf(turn.id);
  const words = context.ownersWords?.(turn.id);
  if (kept.get(REFUSED_IN_TURN) === "refused" || words === undefined) {
    kept.set(REFUSED_IN_TURN, "refused");
    return { refused: notOwnersLine(context) };
  }
  return { words };
}

/** Aborts once the call or its turn stops or ends; `release` as soon as nothing waits for that. */
export function whileAsked(context: ToolContext): { signal: AbortSignal; release(): void } {
  const { turnId } = context;
  const over = new AbortController();
  const ended = () => over.abort();
  if (context.signal.aborted) ended();
  context.signal.addEventListener("abort", ended);
  void context
    .nextEvent(
      ({ kind, taskId, payload }) =>
        (kind === "task.deleted" && taskId === context.taskId) ||
        ((kind === "turn.stopping" || kind === "turn.ended") && payload.turnId === turnId),
    )
    .then(ended);
  return {
    signal: over.signal,
    release() {
      context.signal.removeEventListener("abort", ended);
      ended();
    },
  };
}

/** Asks the owner's app, until it answers, its connection goes, or the turn stops or ends. */
async function asked(
  action: ComputerAction,
  computer: string | undefined,
  context: ToolContext,
): Promise<ComputerOutcome> {
  const may = computersRefusal(context);
  if ("refused" in may) return refuse(may.refused);
  const { computers } = context;
  if (computers === undefined) return refuse(COMPUTERS_WORDS.noApp(undefined));
  const { signal, release } = whileAsked(context);
  try {
    // A list asks the app the owner's newest word came from, as far as this engine remembers.
    return await computers.ask(action, computer, signal, may.words);
  } finally {
    release();
  }
}

/** The refusals any answer may be, in words; undefined for an answer that is not one. */
function refusalOf(answer: ComputerAnswer, mac: string | undefined): string | undefined {
  if (!("refused" in answer)) return undefined;
  if (answer.refused === "not-found") return COMPUTERS_WORDS.notFound;
  if (answer.refused === "busy") return COMPUTERS_WORDS.busy(mac);
  if (answer.refused === "too-soon") return COMPUTERS_WORDS.tooSoon(mac);
  if (answer.refused === "asking") return COMPUTERS_WORDS.asking(mac);
  return COMPUTERS_WORDS.notAllowed(mac);
}

/** Only the app that lacks the action can offer its own update. */
export function unavailableComputerApp(
  outcome: Extract<ComputerOutcome, { kind: "no-app" }>,
  list = false,
) {
  const words = list ? COMPUTERS_WORDS : COMPUTER_NAME_WORDS;
  if (!outcome.older) return words.noApp(outcome.mac);
  const reason = words.olderApp(outcome.mac);
  return outcome.app ? settingRefusal(reason, { place: "updates", app: outcome.app }) : reason;
}

/** The outcome's answer, or the tool's refusal for every other end, `gone` once the app has gone. */
export function answerOf(
  outcome: ComputerOutcome,
  gone: (mac: string | undefined) => string,
): { answer: ComputerAnswer; mac: string | undefined } {
  switch (outcome.kind) {
    case "no-app":
      return refuse(unavailableComputerApp(outcome, true));
    case "unknown-id":
      return refuse(COMPUTERS_WORDS.listAgain);
    case "gone":
      return refuse(gone(outcome.mac));
    case "ended":
      return refuse(COMPUTERS_WORDS.ended);
    case "answered": {
      const refused = refusalOf(outcome.answer, outcome.mac);
      if (refused !== undefined) return refuse(refused);
      return { answer: outcome.answer, mac: outcome.mac };
    }
  }
}

const line = ({ id, name, kind, connected }: ListedComputer) =>
  `- ${name} (id ${id}): ${connected ? "connected" : "not connected"}, ` +
  `${kind === "ssh" ? "added over SSH" : "added with a code"}`;

export const listComputers = defineTool({
  name: "list_computers",
  description:
    "Lists the person's other computers as Clawtrate on the computer they use it on shows them " +
    "in Computers: each one's id and name, whether it is connected, and how it was added. When the " +
    "computer they use Clawtrate on is the one you run on, it also names computers found there " +
    "that aren't added yet. Call it only when the person asks about their computers. It changes nothing. Two things there only " +
    "the person does, on a computer's page in Settings › Computers: Bring your bots over, which " +
    "copies bots of OpenClaw or Hermes and moves none of Clawtrate's, with its Stop and Undo while " +
    "it is open, and Verify with Tailscale. They paste a setup code " +
    "under Add a computer there.",
  input: {},
  async run(_input, context) {
    const { answer, mac } = answerOf(
      await asked("list", undefined, context),
      COMPUTERS_WORDS.listGone,
    );
    if (!("listed" in answer)) return refuse(COMPUTERS_WORDS.listGone(mac));
    const found = answer.found ?? [];
    if (answer.listed.length === 0 && found.length === 0) return COMPUTERS_WORDS.none(mac);
    return [
      ...(answer.listed.length === 0
        ? [COMPUTERS_WORDS.none(mac)]
        : [COMPUTERS_WORDS.listed(mac), ...answer.listed.map(line)]),
      ...(found.length === 0
        ? []
        : [COMPUTERS_WORDS.found(mac), ...found.map((name) => `- ${name}`)]),
    ].join("\n");
  },
});

export const connectComputerAgain = defineTool({
  name: "connect_computer_again",
  description:
    "Connects one of the person's computers again, as its button in Computers does, and waits " +
    "until that has ended. Name it by its id from list_computers. Call it only when the person " +
    "asks for it. Returns whether it is connected again, or why not.",
  input: {
    computer: z.string().describe("The computer's id, from list_computers."),
  },
  refusal: ({ computer }, context) => {
    const may = computersRefusal(context);
    if ("refused" in may) return may.refused;
    // No card for a computer it couldn't name.
    return context.computers?.nameOf(computer) === undefined
      ? COMPUTERS_WORDS.listAgain
      : undefined;
  },
  async run({ computer }, context) {
    // An id the engine gave: it goes only to the app that listed it, as that app's own id, and the
    // app looks that up in its own list.
    const { answer, mac } = answerOf(
      await asked("connect-again", computer, context),
      COMPUTERS_WORDS.gone,
    );
    if (!("outcome" in answer)) return refuse(COMPUTERS_WORDS.gone(mac));
    if (answer.outcome === "connected") return COMPUTERS_WORDS.connected(answer.name);
    if (answer.outcome === "needs-person")
      return refuse(COMPUTERS_WORDS.needsPerson(answer.name, mac));
    if (answer.outcome === "away")
      return refuse(COMPUTERS_WORDS.away(answer.name, answer.answered, answer.trying, mac));
    return refuse(COMPUTERS_WORDS.notConnected(answer.name, mac));
  },
});

export const renameComputer = defineTool({
  name: "rename_computer",
  description:
    "Gives one of the person's computers a name in Clawtrate on the computer they use it on, as " +
    "Rename in Settings › Computers does; nothing on the renamed computer changes. Name it by " +
    "its id from list_computers. Call it only when the person asks for it. The task shows a line " +
    "saying so, and the person can undo it. Returns what it is called now, or why nothing was " +
    "changed.",
  input: {
    computer: z.string().describe("The computer's id, from list_computers."),
    name: z.string().describe("Its new name, on one line."),
  },
  refusal: ({ computer, name }, context) => {
    const may = computersRefusal(context);
    if ("refused" in may) return may.refused;
    if (!isDeviceName(name.trim())) return COMPUTERS_WORDS.badName;
    return context.computers?.nameOf(computer) === undefined
      ? COMPUTERS_WORDS.listAgain
      : undefined;
  },
  async run({ computer, name }, context) {
    const may = computersRefusal(context);
    if ("refused" in may) return refuse(may.refused);
    const to = name.trim();
    if (!isDeviceName(to)) return refuse(COMPUTERS_WORDS.badName);
    const { botId, taskId, computers } = context;
    const place = computers?.placeOf(computer);
    if (computers === undefined || place === undefined) return refuse(COMPUTERS_WORDS.listAgain);
    // Once sent, its answer is waited for whatever becomes of the run: the app writes one name, and
    // no rename it made goes without its line.
    const outcome = await context.waitsFor(computers.rename(computer, to));
    if (outcome.kind === "no-app") return refuse(unavailableComputerApp(outcome));
    const { answer, mac } = answerOf(outcome, COMPUTERS_WORDS.gone);
    if ("outcome" in answer) return refuse(COMPUTERS_WORDS.notSaved(answer.name, mac));
    if (!("renamed" in answer)) return refuse(COMPUTERS_WORDS.gone(mac));
    const { renamed } = answer;
    if (renamed.from.called === renamed.to.called) return COMPUTERS_WORDS.sameName(renamed.to.name);
    context.commit("computer.renamed.bot", { botId, taskId, ...place, ...renamed });
    const bot = context.record.view((state) => state.bot(botId))?.name ?? "";
    return COMPUTERS_WORDS.renamed(
      COMPUTER_NAME_WORDS.said(bot, renamed.from.name, renamed.to.name),
    );
  },
});

/** With `add_computer` and `remove_computer`, the tools for the person's computers (`COMPUTERS_TOOLS`). */
export const LISTED_COMPUTER_TOOLS = [listComputers, connectComputerAgain, renameComputer] as const;

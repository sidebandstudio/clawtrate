// The Clawtrate tools for the person's computers (#3873). The list, the SSH runs and the codes are
// the Mac app's, so each call is a request the owner's own open app carries out with the function
// its button calls (`computer-requests.ts`). The app decides what it does: these tools only ask and
// word its answer. Only the owner's own words in a running turn let a call ask at all.
import { z } from "zod";
import {
  type ComputerAction,
  type ComputerAnswer,
  type ComputerOutcome,
  type ListedComputer,
} from "../computer-requests.ts";
import { COMPUTER_NAME_WORDS } from "../computer-renames.ts";
import { fromUnmarked } from "../turns/speaker.ts";
import { DEVICE_NAME_MAX_CHARS, isDeviceName } from "../wire/frames.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";

/** What the words call a Mac whose name the engine doesn't have. */
const YOUR_MAC = "your Mac";
const on = (mac: string | undefined) => `Clawtrate on ${mac ?? YOUR_MAC}`;

/** Every sentence of these tools. A name in them is the app's, as the engine checked it. */
export const COMPUTERS_WORDS = {
  noApp: (mac: string | undefined) => `Open Clawtrate on ${mac ?? YOUR_MAC} to see your computers.`,
  olderApp: (mac: string | undefined) =>
    `Update Clawtrate on ${mac ?? YOUR_MAC} to see your computers.`,
  /** A list changes nothing, so it can be asked for again as it is. */
  listGone: (mac: string | undefined) => `${on(mac)} closed before it answered. Try again.`,
  gone: (mac: string | undefined) =>
    `${on(mac)} closed before it answered, so it isn't known whether that happened. ` +
    "Call list_computers before you try again.",
  /**
   * As for an email's card: `computer` is the engine's computer. With the owner's app open there,
   * that app marks a device; else the device asks for a code itself.
   */
  notTheOwner: (computer: string | undefined, appHere: boolean) =>
    appHere
      ? `Only the owner can ask for this. If that's you, use Clawtrate on ${computer?.trim() || "this bot's computer"}, or mark this device as yours there.`
      : `Only the owner can ask for this, from a device marked as theirs. If that's you, open Clawtrate on your own computer, go to Settings › Computers, choose ${computer?.trim() || "this bot's computer"} and press Mark as yours.`,
  /** For a run that no message from an unmarked device keeps from it, as a routine's. */
  notAsked:
    "This run didn't begin with a message from the person, so it can't do this. " +
    "Tell the person what you'd do and ask them.",
  stopped: "This run was stopped. Nothing was asked.",
  ended: "This run ended before the app answered, so it isn't known whether that happened.",
  notAllowed: (mac: string | undefined) => `${on(mac)} doesn't let a bot do that.`,
  notFound: "That computer isn't listed. Call list_computers for the ids.",
  none: (mac: string | undefined) => `${on(mac)} has no other computers yet.`,
  listed: (mac: string | undefined) => `The computers in ${on(mac)}:`,
  found: "Found on that Mac and not added yet:",
  connected: (name: string) => `${name} is connected.`,
  notConnected: (name: string, mac: string | undefined) =>
    `${name} couldn't be connected again. ${on(mac)} shows why.`,
  /** Still not connected, where the app shows no reason: said only as far as it is known. */
  away: (name: string, answered: boolean, trying: boolean, mac: string | undefined) =>
    `${name} ${answered ? "couldn't be connected again" : "didn't answer"}.` +
    (trying ? ` ${on(mac)} keeps trying.` : ""),
  needsPerson: (name: string, mac: string | undefined) =>
    `${name} needs the person to connect it again, in Computers in ${on(mac)}: it asks for ` +
    "something only they can give, such as a password or a check of its key.",
  busy: (mac: string | undefined) =>
    `${on(mac)} is already changing a computer. Try again once that's done.`,
  tooSoon: (mac: string | undefined) =>
    `${on(mac)} tried a computer a moment ago. Try again in a minute.`,
  /** The app was told the computer by an id it gave, which only that app may be asked about. */
  listAgain: "That computer's id is no longer known. Call list_computers for the ids.",
  /** The approval card of a bot that asks before changes: the computer as its app last called it. */
  card: (name: string) => `Connect ${name} again`,
  renameCard: (name: string, to: string) => `Rename ${name} to ${to}`,
  badName: `A computer's name is one line of at most ${DEVICE_NAME_MAX_CHARS} characters. Nothing was changed.`,
  sameName: (name: string) => `It is called ${name} already. Nothing was changed.`,
  notSaved: (name: string, mac: string | undefined) =>
    `${on(mac)} couldn't save the new name. It is still called ${name}.`,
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
}: Pick<ToolContext, "record" | "turnId" | "computerName" | "computers">): string {
  const unmarked = turnId !== undefined && record.view((state) => fromUnmarked(state, turnId));
  return unmarked
    ? COMPUTERS_WORDS.notTheOwner(computerName?.(), computers?.appHere() === true)
    : COMPUTERS_WORDS.notAsked;
}

/**
 * Why a call can't ask the app now, or the turn's words, newest first, when it may: as
 * `sign_in_agent`'s check, but the owner's words on a device they marked count as theirs too.
 */
function computersRefusal(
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

/** Asks the owner's app, until it answers, its connection goes, or the turn stops or ends. */
async function asked(
  action: ComputerAction,
  computer: string | undefined,
  context: ToolContext,
): Promise<ComputerOutcome> {
  const may = computersRefusal(context);
  if ("refused" in may) return refuse(may.refused);
  const { computers, turnId } = context;
  if (computers === undefined) return refuse(COMPUTERS_WORDS.noApp(undefined));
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
  try {
    // A list asks the app the owner's newest word came from, as far as this engine remembers.
    return await computers.ask(action, computer, over.signal, may.words);
  } finally {
    context.signal.removeEventListener("abort", ended);
    over.abort();
  }
}

/** The refusals any answer may be, in words; undefined for an answer that is not one. */
function refusalOf(answer: ComputerAnswer, mac: string | undefined): string | undefined {
  if (!("refused" in answer)) return undefined;
  if (answer.refused === "not-found") return COMPUTERS_WORDS.notFound;
  if (answer.refused === "busy") return COMPUTERS_WORDS.busy(mac);
  if (answer.refused === "too-soon") return COMPUTERS_WORDS.tooSoon(mac);
  return COMPUTERS_WORDS.notAllowed(mac);
}

/** The outcome's answer, or the tool's refusal for every other end, `gone` once the app has gone. */
function answerOf(
  outcome: ComputerOutcome,
  gone: (mac: string | undefined) => string,
): { answer: ComputerAnswer; mac: string | undefined } {
  switch (outcome.kind) {
    case "no-app":
      return refuse(
        outcome.older ? COMPUTERS_WORDS.olderApp(outcome.mac) : COMPUTERS_WORDS.noApp(outcome.mac),
      );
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
    "Lists the person's other computers as Clawtrate on their Mac shows them in Computers: each " +
    "one's id and name, whether it is connected, and how it was added. On the Mac the engine runs " +
    "on, it also names computers found there that aren't added yet. Call it only when the person " +
    "asks about their computers. It changes nothing.",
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
      ...(found.length === 0 ? [] : [COMPUTERS_WORDS.found, ...found.map((name) => `- ${name}`)]),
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
    "Gives one of the person's computers a name in Clawtrate on their Mac, as Rename in Settings › " +
    "Computers does; nothing on that computer changes. Name it by its id from list_computers. Call " +
    "it only when the person asks for it. The task shows a line saying so, and the person can undo " +
    "it. Returns what it is called now, or why nothing was changed.",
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
    if (outcome.kind === "no-app") return refuse(COMPUTER_NAME_WORDS.olderApp(outcome.mac));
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

/**
 * Offered to every session at home, with or without an app open: the call says what to open or
 * update. Never on a machine's session, where Settings tools aren't either.
 */
export const COMPUTERS_TOOLS = [listComputers, connectComputerAgain, renameComputer] as const;

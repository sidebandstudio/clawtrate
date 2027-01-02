import { settingIn, type SettingTarget } from "../setting-refusal.ts";
import { createHash } from "node:crypto";
import type { RequestAnswer } from "@clawtrate/agents";
import type { z } from "zod";
import type { AgentWork } from "../agents/setup.ts";
import type { AskedUpdates } from "../asked-update.ts";
import type { AskingBot } from "../bots/can-ask.ts";
import type { OwnSkills } from "../bots/own-skills.ts";
import { readBotBytes } from "../bots/index.ts";
import type { AppRequests } from "../app-settings.ts";
import type { Chat } from "../chat/chat.ts";
import type { ComputerRequests } from "../computer-requests.ts";
import type { PairedDevices } from "../device-changes.ts";
import type { EngineRecord } from "../record.ts";
import type {
  CommitResult,
  Handoff,
  Message,
  Payload,
  Receipt,
  StateView,
  StoredEvent,
  Turn,
} from "../types.ts";
import type { OwnWords } from "../turns/speaker.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import type { FileStore } from "./files.ts";
import type { OfferedFile } from "../offer.ts";
import type { OutgoingFile } from "./outgoing.ts";
import type { CanAsk, ChatGoing, FilesRefused } from "../wire/frames.ts";
import type { ChatApproved } from "../turns/chat-note.ts";
import type { TurnSignIn } from "./sign-in.ts";
import type { HelpReach } from "./check-bot.ts";
import type { RunChecks } from "./run-checks.ts";
import type { TurnReads } from "./turn-reads.ts";
import type { T3CodeReach } from "./t3code.ts";

/** What a call that ran nothing is told, after the reason. */
export const NOTHING_DONE = "Nothing was done.";
export const DECLINED = `The person declined this. ${NOTHING_DONE}`;
export const NOT_ANSWERED = `This call ended before the person answered. ${NOTHING_DONE}`;
export const STOPPED = `This run was stopped or ended first. ${NOTHING_DONE}`;

/** What a tool may use. The bot and task are the token's; a tool never takes them from its input. */
export interface ToolContext {
  readonly botId: string;
  readonly taskId: string;
  /**
   * The turn this call was made in: its ticket's, else the task's running turn when the call came;
   * undefined with neither.
   */
  readonly turnId?: string;
  readonly record: EngineRecord;
  /**
   * The agents' programs on this computer, as Settings › Providers reaches them: their looks,
   * sign-ins and the models they listed. Absent where the engine looks at none.
   */
  readonly programs?: ToolPrograms;
  /**
   * The owner's Mac apps that carry out a change to their computers (#3873): the engine only asks
   * one, and that app decides. Absent where the engine has none.
   */
  readonly computers?: ComputerRequests;
  /** The app a person's message came from, for the settings it keeps on its device (#3873). */
  readonly appSettings?: AppRequests;
  /** The devices paired with the engine and its sharing (#3873), as `places` is found. */
  readonly devices?: PairedDevices | undefined;
  /** The engine's own update (#3873); absent where it has none to make. */
  readonly updates?: AskedUpdates;
  /** The skills in the bots' own folders here; absent before the engine has opened its library. */
  readonly skills?: OwnSkills | undefined;
  /** The engine's time. */
  now?(): number;
  /** The engine's log. A line holds nothing of a page, a file, a person or a bot. */
  readonly log?: (line: string) => void;
  /** What `check_bot` looks at besides the programs; undefined until the engine server listens. */
  help?(): HelpReach | undefined;
  /** What a run that called `check_bot` is held to from there (`run-checks.ts`). */
  readonly checks?: RunChecks;
  /** What a sentence calls the engine's computer now (`computerNames`), if known. */
  computerName?(): string | undefined;
  /** Whether other people can be invited here. */
  readonly people?: boolean;
  /** Which bots can be linked to Slack or Discord; absent until the engine serves them. */
  readonly chats?: Pick<Chat, "linkable" | "notLinkable" | "programs"> | undefined;
  /** What a bot can be made to ask about before each use, as its Rules page offers it. */
  canAsk?(): (bot: AskingBot) => CanAsk;
  /** How T3 Code is reached on the engine's computer (#49); absent where the engine reaches none. */
  readonly t3Code?: T3CodeReach;
  /** Where the bots' folders are. */
  readonly botsRoot: string;
  /**
   * The session runs on a machine bots work on: the bot's folder its program sees is there, so no
   * file of the folder here is read for it (`botFile`).
   */
  readonly elsewhere?: true;
  /** For such a session: the file this call names on that machine, as it offers it (`offer.ts`). */
  readonly offered?: OfferedFile;
  /** Whether the other computer can give files to its bot as sent by another bot. */
  takesBotFiles?(machineId: string): boolean;
  /** The session is one for real work from a person's private chat (`tools/work.ts`). */
  readonly work?: true;
  /**
   * The session's program was opened to ask before changes. It goes on as it was opened, whatever
   * the bot's setting says since: a change of that counts from the next run. "never": it can't be
   * held to that, and its bot has no such setting.
   */
  readonly asksChanges?: boolean | "never";
  /** The folder of the person's profile, in the engine's home. */
  readonly profile: string;
  readonly files: Pick<FileStore, "hold" | "release" | "read">;
  /** The folder the person's files in this task are given to the bot from (`turns/files.ts`). */
  readonly taskFiles: string;
  /**
   * The bot's program asks before changes as its own settings say, not the engine: no card of the
   * engine's own comes before a call.
   */
  readonly ownAsk?: true;
  /**
   * The call began with no access to the account it names (`google.ts`), and gets none however long
   * it waits: `TurnReads.use` didn't look at it.
   */
  readonly noAccess?: true;
  /** The files the call would send, as they were when the person said yes to it (`asking.ts`). */
  readonly approved?: readonly OutgoingFile[];
  /**
   * What of its chat the call may send along: what would have gone as the card said it
   * (`Tool.sends`). Absent for a call nobody was asked about.
   */
  readonly approvedChat?: ChatApproved;
  /** Runs a write of the bot's memory (`MemoryPlace.saving`); absent where none is told. */
  saving?(saved: readonly string[], save: () => void): void;
  /** Removes the stored files no task holds. */
  sweepFiles(): void;
  /**
   * Aborted when the call ends: the request closed, the token ended or the engine stopped. Its
   * reason is `SESSION_ENDED` for the last two, where the program didn't give the call up.
   */
  readonly signal: AbortSignal;
  /** Show this turn's app check until released, or null while it already has one. */
  checkingApp?(): (() => void) | null;
  /** Commits a command with the engine's own scope, under `id` when given, else one of its own. */
  commit(kind: string, payload: Payload, id?: string): CommitResult;
  /**
   * Why `commit` of the same command would be refused now, by its own decider, with nothing
   * written; undefined when it would not be. A refusal with a control for the person throws
   * ToolRefusal to keep the control with its words.
   */
  refusal(kind: string, payload: Payload): string | undefined;
  /** Counts the call as one that waits, not one at work, until `work` ends (`MAX_CALLS_IN_FLIGHT`). */
  waitsFor<T>(work: Promise<T>): Promise<T>;
  /** The first event from now on that `match` takes; undefined when the call ends first. */
  nextEvent(match: (event: StoredEvent) => boolean): Promise<StoredEvent | undefined>;
  /**
   * Opens the question with `open`, then waits for the person's answer given to the running turn;
   * undefined when the call or the turn ends first.
   */
  awaitAnswer(
    turnId: string,
    requestId: string,
    open: () => boolean,
    until?: AbortSignal,
  ): Promise<RequestAnswer | undefined>;
  /**
   * For a tool with a card of its own: whether the bot's rules refuse its call now, and the task's
   * chat says so then, as for any call they refuse. Asked again right before what the answer was
   * for is done, once more was waited for after it.
   */
  ruledOut?(): boolean;
  /** For such a tool: whether the bot asks before each use of it, as `askPerson` does for others. */
  ruleAsked?(): boolean;
  /**
   * A place among the calls waiting on another task's turn, and what gives it back; undefined
   * when `MAX_WAITING_CALLS` already wait.
   */
  holdWait(): (() => void) | undefined;
  /**
   * The tasks this token's turn has started so far, with `start_task` and `message_bot`; `count`
   * counts its sends with `message_task` too.
   */
  startedThisTurn(turnId: string): {
    count: number;
    handedOff?: boolean;
    replies?: Map<string, Message>;
    /** Tasks, routines and files an earlier attempt of this turn made, as its calls found them. */
    found?: Set<string>;
  };
  /**
   * What the turn's calls left of each subscription's sign-in, by its id (`sign_in_agent`): one map
   * a turn, whichever session the turn is in.
   */
  signInsOf(turnId: string): Map<string, TurnSignIn>;
  /**
   * Puts the task this call started on its work item at once, so a call that never returns still
   * names it. Only a call that came with its ticket is known by its item before it is done.
   */
  tellStarted?(taskId: string): void;
  /** The call's work item, when the call came with its ticket and the item's id is a short name. */
  readonly itemId?: string;
  /** The call's work item is known: now (`itemId`), or by its receipt once the call is done. */
  readonly itemKnown?: true;
  /**
   * Whether the running turn has only the original owner's own words (`turns/speaker.ts`).
   * Absent, or not known, it has not.
   */
  ownerOnly?(turnId: string): boolean;
  /**
   * The message ids of the words that started and joined the running turn, newest first, when the
   * owner sent every one from an app, by their credential or on a device they marked as theirs
   * (`turns/speaker.ts`). Absent, or not known, they did not.
   */
  ownersWords?(turnId: string): readonly string[] | undefined;
  /**
   * The same when a person, whoever they are, sent every one from an app, and whether anyone else's
   * words count beside them (`turns/speaker.ts`). Absent, or not known, they did not.
   */
  ownWords?(turnId: string): OwnWords | undefined;
  /** The bot asks first, and this call had no card as `Tool.allowed` said it needs none. */
  readonly unasked?: true;
  /** The bot doesn't ask before this call, and it had no card as `Tool.mustAsk` didn't want one. */
  readonly unheld?: true;
  /** Whether the run waited for an answer when its routine's next run began: it asks nothing more. */
  gaveWay?(turnId: string): boolean;
  /** Whether the run still asks before changes after a card turned that off for the next one. */
  stillAsks?(turnId: string | undefined): boolean;
  /**
   * Ends the bot's use of this Mac on a yes for one run alone, in whichever chat, and answers whether
   * there was one; absent where no bot can use it.
   */
  endMacUse?(): boolean;
  /** Holds each turn to reading others' chats or using the owner's accounts (`turn-reads.ts`). */
  readonly turnReads?: TurnReads;
}

/** What the tools use of the agents' programs: the same looks and sign-ins the app's calls run. */
export type ToolPrograms = Pick<
  AgentWork,
  | "list"
  | "signInOf"
  | "asksToInstall"
  | "isInstalling"
  | "installUnlessStopped"
  | "subscribe"
  | "callers"
  | "signInUntilEnded"
>;

/** Why a call's signal aborts when its session's token ends, or the engine stops. */
export const SESSION_ENDED = "session-ended";

/**
 * One turn starts or sends to at most this many tasks, with `start_task`, `message_bot` and
 * `message_task` together.
 */
export const MAX_TASKS_PER_TURN = 5;

export const OTHER_COMPUTER = "You can only message bots on the computer you work on.";
export const MOVED_DURING_RUN =
  "This bot moved to another computer. Only a new run there can do that.";

/** The tools that start a task of a bot, as a started task's binding names them. */
export type StartingTool = "message_bot" | "start_task";

/** The turns `turn` retries, each stopped on a usage limit, oldest first; none for any other turn. */
export function retriedTurns(state: StateView, turn: Turn): string[] {
  const earlier: string[] = [];
  for (let id = turn.retryOf; id !== undefined; id = state.turn(id)?.retryOf) earlier.unshift(id);
  return earlier;
}

/** The turns the task's running turn retries, oldest first, then that turn; none with none running. */
export function attempts(state: StateView, taskId: string): string[] {
  const turn = state.runningTurn(taskId);
  return turn === undefined ? [] : [...retriedTurns(state, turn), turn.id];
}

/**
 * `made`, but nothing from before a later attempt of the task's running turn that the person spoke
 * in: they may have asked for it again.
 */
export function unlessSpoken<T>(
  taskId: string,
  made: (state: StateView, turnId: string) => readonly T[],
): (state: StateView, turnId: string) => readonly T[] {
  return (state, turnId) => {
    const turns = attempts(state, taskId);
    const later = turns.slice(turns.indexOf(turnId) + 1);
    return later.some((id) => state.personSpokeIn(id)) ? [] : made(state, turnId);
  };
}

/**
 * What an earlier attempt of the task's running turn made already, when that turn retries one
 * stopped on a usage limit: the first `made` gives for the turns it retries, oldest first, that no
 * call of this turn found before. Undefined for any other turn. It only reads.
 */
export function madeAlready<T extends { id: string }>(
  context: ToolContext,
  made: (state: StateView, turnId: string) => readonly T[],
): (T & { turnId: string }) | undefined {
  return context.record.view((state) => {
    const turn = state.runningTurn(context.taskId);
    const earlier = turn === undefined ? [] : retriedTurns(state, turn);
    if (turn === undefined || earlier.length === 0) return undefined;
    const { found } = context.startedThisTurn(turn.id);
    const first = earlier.flatMap((id) => made(state, id)).find((each) => !found?.has(each.id));
    return first && { ...first, turnId: turn.id };
  });
}

/** What `madeAlready` gives, found by this call: no later call of the turn finds it again. */
export function madeBefore<T extends { id: string }>(
  context: ToolContext,
  made: (state: StateView, turnId: string) => readonly T[],
): T | undefined {
  const first = madeAlready(context, made);
  if (first !== undefined)
    (context.startedThisTurn(first.turnId).found ??= new Set()).add(first.id);
  return first;
}

/**
 * The command id of the `n`th time the turn asks `tool` for `same`: its receipt, which is never
 * pruned, ties what was made to that turn and to exactly what was asked, whatever becomes of it.
 */
export function askId(tool: string, turnId: string, same: unknown, n: number): string {
  const digest = createHash("sha256").update(JSON.stringify(same)).digest("hex");
  return `${REPORT_ID_PREFIX}tool:${tool}:${turnId}:${digest}:${n}`;
}

/** What each ask of the turn to `tool` for `same` made, its ids in order, and how many it asked. */
export function askedIn(
  state: StateView,
  tool: string,
  turnId: string,
  same: unknown,
): { made: string[][]; asks: number } {
  const made: string[][] = [];
  for (let asks = 0; ; asks += 1) {
    const receipt = state.receipt(askId(tool, turnId, same, asks + 1));
    if (receipt === undefined) return { made, asks };
    // A refused one made nothing.
    if (receipt.status === "accepted" && receipt.made[0] !== undefined) made.push(receipt.made);
  }
}

/** The command id of the call's own ask for `same`; undefined with no turn, for one of its own. */
export function nextAskId(context: ToolContext, tool: string, same: unknown): string | undefined {
  const { turnId, record } = context;
  if (turnId === undefined) return undefined;
  const { asks } = record.view((state) => askedIn(state, tool, turnId, same));
  return askId(tool, turnId, same, asks + 1);
}

/**
 * The task an earlier attempt of `turn` started already for the same request, when `turn` retries a
 * turn that stopped on a usage limit: from the failed turns it retries, oldest first, each in the
 * order it made them, the first task started with the same tool, for the same bot, from exactly the
 * same text with the same files, by their names and bytes, that `found` does not hold yet. With no
 * such task, one whose text is otherwise the same (`sameWords`), while every one like it was asked
 * in the same text: of two that differ, neither is taken for the other. The text
 * is the message the task's first turn was started with, never a later one. A `start_task` that
 * hands the work over is never found: its turn ends handed off, not on a usage limit. Nor is a task
 * whose first turn stopped on a usage limit itself, or was cancelled, its message with it.
 * Undefined for any other turn, and when no earlier request is the same.
 */
export function askedBefore(
  state: StateView,
  turn: Turn,
  ask: {
    tool: StartingTool;
    botId: string;
    text: unknown;
    handoff?: unknown;
    files?: readonly OutgoingFile[] | undefined;
  },
  found: ReadonlySet<string>,
): Handoff | string | undefined {
  if (ask.tool === "start_task" && ask.handoff !== undefined) return undefined;
  const body = typeof ask.text === "string" ? ask.text.trim() : "";
  if (body === "") return undefined;
  // `message_bot` sends its text as given, `start_task` without the blanks at its ends.
  const text = ask.tool === "message_bot" ? String(ask.text) : body;
  const files = ask.files ?? [];
  const alike: { handoff: Handoff; ran: Turn; text: string }[] = [];
  for (const handoff of retriedTurns(state, turn).flatMap((id) => state.handoffsOf(id))) {
    if (handoff.tool !== ask.tool || handoff.botId !== ask.botId) continue;
    if (handoff.tool === "start_task" && (handoff.replyBack || handoff.taskOnly)) continue;
    const ran = handoff.turnId === null ? undefined : state.turn(handoff.turnId);
    if (ran === undefined) continue;
    // Its own run stopped on a usage limit too. Outside a bot team's chat nothing runs it again, so
    // this turn asks again.
    if (ran.status === "failed" && ran.failureKind === "usage-limit") continue;
    const asked = state.message(ran.messageId);
    const same =
      asked?.files.length === files.length &&
      asked.files.every(
        ({ id, name }, at) => name === files[at]!.name && state.fileHash(id) === files[at]!.hash,
      );
    if (same && sameWords(asked.text) === sameWords(text)) {
      alike.push({ handoff, ran, text: asked.text });
    }
  }
  const left = alike.filter(({ handoff }) => !found.has(handoff.taskId));
  const first =
    left.find((each) => each.text === text) ??
    (new Set(alike.map((each) => each.text)).size === 1 ? left[0] : undefined);
  if (first === undefined) return undefined;
  // A retry must neither read a reply from another computer nor repeat the request.
  if (turn.worksOn !== undefined && first.ran.worksOn !== turn.worksOn) return OTHER_COMPUTER;
  return first.handoff;
}

/**
 * `text` without the blanks at its ends that change nothing it says. The first line of several
 * keeps its indentation: in code or YAML that is part of what was asked.
 */
function sameWords(text: string): string {
  const body = text.trim();
  return body.includes("\n") ? text.trimEnd().replace(/^(?:[^\S\n]*\n)+/, "") : body;
}

/** A task a call started, or found started already by an earlier attempt of its turn. */
export interface Started {
  taskId: string;
  /** The task's first turn, as the task's start made it. */
  firstTurnId: string | undefined;
  /** An earlier attempt of the call's turn started it: this call started nothing. */
  found?: true;
  /** Found, and asked with no wait: its reply starts a turn of its own where it was asked. */
  comesBack?: boolean;
}

/**
 * Starts a task with `task.start` as the token's bot, counted against the running turn's limit,
 * or a refusal the agent reads. The task is bound to that turn and `tool` in the same commit that
 * makes it. A turn that retries one stopped on a usage limit starts nothing for a request an
 * earlier attempt made already: it finds that task, once for each time the request was made
 * (`askedBefore`), and the find counts against no limit.
 */
export function startCounted(context: ToolContext, payload: Payload, tool: StartingTool): Started {
  const turnId = runningTurn(context);
  const started = context.startedThisTurn(turnId);
  const { botId, taskId } = context;
  const found = foundStarted(context, turnId, payload, tool);
  if (typeof found === "string") return refuse(found);
  if (found !== undefined) {
    (started.found ??= new Set()).add(found.taskId);
    const { taskId: at, turnId: first, replyBack: comesBack } = found;
    return { taskId: at, firstTurnId: first ?? undefined, found: true, comesBack };
  }
  const full = startsLeft(context, turnId);
  if (full !== undefined) return refuse(full);
  const startedBy = { botId, taskId, turnId, tool };
  const result = context.commit("task.start", { ...payload, startedBy });
  if (result.receipt.status === "refused") {
    const refused = result.receipt.error ?? "Refused.";
    tellRunsUsed(context, payload.botId, refused);
    return refuse(refused);
  }
  started.count += 1;
  if (tool === "start_task" && payload.handoff !== undefined) started.handedOff = true;
  const sent = result.events.find((event) => event.kind === "message.sent");
  const firstTurnId = sent?.payload.startsTurn;
  return {
    taskId: String(result.events[0]?.taskId),
    firstTurnId: typeof firstTurnId === "string" ? firstTurnId : undefined,
  };
}

/** The task an earlier attempt of the running turn `turnId` started for `payload` (`askedBefore`). */
function foundStarted(
  context: ToolContext,
  turnId: string,
  payload: Payload,
  tool: StartingTool,
): Handoff | string | undefined {
  const ask = {
    tool,
    botId: String(payload.botId),
    text: payload.text,
    handoff: payload.handoff,
    files: payload.files as readonly OutgoingFile[] | undefined,
  };
  const known = context.startedThisTurn(turnId).found ?? new Set<string>();
  return context.record.view((state) => {
    const turn = state.turn(turnId);
    return turn && askedBefore(state, turn, ask, known);
  });
}

/**
 * Why the running turn `turnId` can start or send to no more tasks; undefined while it can. Its
 * `start_task`, `message_bot` and `message_task` calls count together.
 */
export function startsLeft(context: ToolContext, turnId: string): string | undefined {
  return context.startedThisTurn(turnId).count >= MAX_TASKS_PER_TURN
    ? `This turn has already started or sent to ${MAX_TASKS_PER_TURN} tasks, the most one turn may.`
    : undefined;
}

/** Whether the call's own run is still going and isn't being stopped, and its bot may go on. */
export function goesOn(context: ToolContext): boolean {
  const { botId, taskId, turnId } = context;
  return context.record.view((state) => {
    const turn = turnId === undefined ? undefined : state.turn(turnId);
    return (
      turn?.status === "running" &&
      !turn.stopRequested &&
      state.task(taskId)?.archivedAt === null &&
      state.bot(botId)?.status === "ready"
    );
  });
}

/**
 * Why `startCounted` with `payload` would be refused now: no turn running, the turn's tasks all
 * started, or `task.start`'s own refusal. One that finds the task an earlier attempt started starts
 * none, but it still needs permission to read the answer. It only reads, but for the line that a
 * bot's runs are used: a call refused here never runs, so nothing else would say it. `tells` false
 * leaves that line out, for a call that asks once more before it is refused.
 */
export function startRefusal(
  context: ToolContext,
  payload: Payload,
  tool: StartingTool,
  tells = true,
): string | undefined {
  const turnId = context.record
    .snapshot(context.taskId, 1)
    .turns.find((turn) => turn.status === "running")?.id;
  if (turnId === undefined) return NO_TURN;
  const found = foundStarted(context, turnId, payload, tool);
  if (found !== undefined) return typeof found === "string" ? found : undefined;
  const full = startsLeft(context, turnId);
  if (full !== undefined) return full;
  const { botId, taskId } = context;
  const startedBy = { botId, taskId, turnId, tool };
  const refused = context.refusal("task.start", { ...payload, startedBy });
  if (tells && refused !== undefined) tellRunsUsed(context, payload.botId, refused);
  return refused;
}

/** Has the bot's chat say that its runs are used, when that is why a start was `refused`. */
function tellRunsUsed(context: ToolContext, botId: unknown, refused: string): void {
  const told = { botId, refused };
  if (context.refusal("bot.runs-used.tell", told) === undefined)
    context.commit("bot.runs-used.tell", told);
}

/**
 * A refusal the agent reads, as the tool's error. `title`, only when the call may have done its work
 * without the engine being told: what it would have acted on, kept as a done call's title is.
 */
export class ToolRefusal extends Error {
  override readonly name = "ToolRefusal";
  readonly title: string | undefined;
  /** For a message to another bot, when it was refused for its files: why. */
  readonly files: FilesRefused | undefined;
  /** As `ToolResult.placed`: a refused call that keeps what it did by its work item. */
  readonly placed: ((itemId: string) => void) | undefined;
  /** What went wrong as the call's row says it, where the message also tells the bot what to do. */
  readonly forPerson: string | undefined;
  readonly setting: SettingTarget | undefined;
  readonly advice: string | undefined;
  constructor(
    message?: string,
    {
      title,
      files,
      placed,
      forPerson,
      setting,
      advice,
      ...options
    }: ErrorOptions & {
      title?: string | undefined;
      files?: FilesRefused;
      placed?: (itemId: string) => void;
      forPerson?: string;
      setting?: SettingTarget | undefined;
      advice?: string | undefined;
    } = {},
  ) {
    super(message, options);
    this.title = title;
    this.files = files;
    this.placed = placed;
    this.forPerson = forPerson;
    this.setting = setting;
    this.advice = advice;
  }
}

/**
 * A call of a tool with a card of its own that the bot's rules refuse once the card was answered:
 * a rule came while it waited. The tool ends its card, and does nothing the answer was for.
 */
export class RuledOut extends ToolRefusal {}

export const refuse = (
  message: string | { refused: string; refusedDetail?: Payload },
  files?: FilesRefused,
): never => {
  if (typeof message !== "string")
    throw new ToolRefusal(message.refused, { setting: settingIn(message.refusedDetail) });
  throw new ToolRefusal(message, files && { files });
};

export function receiptRefusal(receipt: Receipt, fallback = "Refused."): ToolRefusal {
  return new ToolRefusal(receipt.error ?? fallback, { setting: settingIn(receipt.refusedDetail) });
}

/** Why a call from a session on another machine can't take a file of its bot's folder (#2531). */
export const FILES_ELSEWHERE =
  "This bot works on another machine, and its files there can't be sent or read from here yet.";

/**
 * A file of the bot's own folder, at most `max` bytes. Refused for a session on another machine:
 * a file here of the same name is not the one its program means.
 */
export function botFile(
  context: Pick<ToolContext, "botsRoot" | "botId" | "elsewhere">,
  path: string,
  max: number,
): Uint8Array {
  if (context.elsewhere) refuse(FILES_ELSEWHERE);
  return readBotBytes(context.botsRoot, context.botId, path, max);
}

/**
 * A tool can return its text with a started task or a private PNG preview, and the title of the
 * record it acted on, as the record had it at this call: a task's name, a published page's or a
 * sent file's name, a check-in's or a made bot's; for a saved Gmail draft, who it is to. Never an
 * argument of a call that is known not to have done its work, but for `Tool.failedTitle`.
 */
export type ToolResult =
  | string
  | {
      readonly text: string;
      /** A useful next step after a look or a change, kept out of the action's text. */
      readonly setting?: SettingTarget;
      readonly startedTaskId?: string;
      readonly png?: string;
      /** A Mac action that couldn't finish, even when the bot gets a normal reply. */
      readonly forPerson?: string;
      readonly title?: string;
      /** It made nothing: what it was to make was there already, or was only suggested. */
      readonly existed?: true;
      /** Told the work item of this call once the engine knows it, for a call that did its work. */
      readonly placed?: (itemId: string) => void;
    };

export interface Tool<Shape extends z.ZodRawShape = z.ZodRawShape> {
  readonly name: string;
  /** For the agent: plain and exact about what it does and returns. */
  readonly description: string;
  readonly input: Shape;
  /**
   * A title for the call's card from its start, kept when the call fails too: words of
   * Clawtrate's own, or the record's, that the input picks, never the input's.
   */
  title?(input: z.infer<z.ZodObject<Shape>>, record: EngineRecord): string | undefined;
  /**
   * A title for the card of a call that failed, when the input is all there is to say what it was
   * about. Not for one the person declined: its card says it.
   */
  failedTitle?(input: z.infer<z.ZodObject<Shape>>, record: EngineRecord): string | undefined;
  run(input: z.infer<z.ZodObject<Shape>>, context: ToolContext): Promise<ToolResult> | ToolResult;
  /**
   * For a tool that asks first: why a call would be refused now, so it is refused before anyone is
   * asked; undefined when it may be asked. It throws the refusal itself when that says more than its
   * words (`ToolRefusal.files`). It only reads: it commits, counts and holds nothing.
   * `run` makes the same check, by the same function or by its command's own decider, as things
   * can change while a card is up.
   */
  refusal?(input: z.infer<z.ZodObject<Shape>>, context: ToolContext): string | undefined;
  /**
   * For a tool that asks first: whether what the person set already allows this very call, so nobody
   * is asked about it. It only reads. `run` checks the same again, with `context.unasked` set.
   */
  allowed?(input: z.infer<z.ZodObject<Shape>>, context: ToolContext): boolean;
  /**
   * For a tool that asks first: the files the call would send, read as they are now, or a refusal
   * with nobody asked. The card lists them, and `refusal` and `run` get them as `context.approved`.
   */
  outgoing?(
    input: z.infer<z.ZodObject<Shape>>,
    context: ToolContext,
  ): Promise<readonly OutgoingFile[] | undefined>;
  /**
   * For a tool that messages another bot: what of its chat the call would send along now, for the
   * card to say (`said`, undefined for none). `run` gets `approved` as `context.approvedChat`.
   */
  sends?(
    input: z.infer<z.ZodObject<Shape>>,
    context: ToolContext,
  ): { said?: ChatGoing; approved: ChatApproved } | undefined;
  /**
   * Whether a call would find what an earlier attempt of its turn did already, and so do nothing
   * (`madeAlready`), or only show the person a card to make it from: nobody is asked about it, and it
   * isn't counted for a card. It only reads.
   */
  doneBefore?(input: z.infer<z.ZodObject<Shape>>, context: ToolContext): boolean;
  /**
   * Whether the call waits for a yes also where its bot doesn't ask before changes: once its run
   * called `check_bot`, whose card names the bot it is about, or for a read of a Google account on an
   * engine several people use. It only reads. A read checks the same again, with `context.unheld` set.
   */
  mustAsk?(input: z.infer<z.ZodObject<Shape>>, context: ToolContext): boolean;
  /** It puts up a card of its own for what it does, so no other card is shown for its calls. */
  readonly ownCard?: true;
}

/** Keeps the input's type for `run` and erases it for the list. */
export const defineTool = <Shape extends z.ZodRawShape>(tool: Tool<Shape>): Tool =>
  tool as unknown as Tool;

/** Why a tool that acts in the running turn can't, when its task has none. */
export const NO_TURN = "This task has no turn running.";

/** The running turn of the token's task, or a refusal. */
export function runningTurn(context: ToolContext): string {
  const { turns } = context.record.snapshot(context.taskId, 1);
  const turn = turns.find((each) => each.status === "running");
  return turn?.id ?? refuse(NO_TURN);
}

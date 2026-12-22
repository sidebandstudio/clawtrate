import { createHash } from "node:crypto";
import type { RequestAnswer } from "@clawtrate/agents";
import type { z } from "zod";
import type { AgentWork } from "../agents/setup.ts";
import { readBotBytes } from "../bots/index.ts";
import type { EngineRecord } from "../record.ts";
import type {
  CommitResult,
  Handoff,
  Message,
  Payload,
  StateView,
  StoredEvent,
  Turn,
} from "../types.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import type { FileStore } from "./files.ts";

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
   * The agents' programs on this computer, as Settings › Subscriptions reaches them: their looks,
   * sign-ins and the models they listed. Absent where the engine looks at none.
   */
  readonly programs?: ToolPrograms;
  /** Where the bots' folders are. */
  readonly botsRoot: string;
  /**
   * The session runs on a machine bots work on: the bot's folder its program sees is there, so no
   * file of the folder here is read for it (`botFile`).
   */
  readonly elsewhere?: true;
  /** The folder of the person's profile, in the engine's home. */
  readonly profile: string;
  readonly files: Pick<FileStore, "hold" | "release">;
  /** Removes the stored files no task holds. */
  sweepFiles(): void;
  /**
   * Aborted when the call ends: the request closed, the token ended or the engine stopped. Its
   * reason is `SESSION_ENDED` for the last two, where the program didn't give the call up.
   */
  readonly signal: AbortSignal;
  /** Commits a command with the engine's own scope, under `id` when given, else one of its own. */
  commit(kind: string, payload: Payload, id?: string): CommitResult;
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
   * A place among the calls waiting on another task's turn, and what gives it back; undefined
   * when `MAX_WAITING_CALLS` already wait.
   */
  holdWait(): (() => void) | undefined;
  /** The tasks this token's turn has started so far, with `start_task` and `message_bot`. */
  startedThisTurn(turnId: string): {
    count: number;
    handedOff?: boolean;
    replies?: Map<string, Message>;
    /** Tasks, routines and files an earlier attempt of this turn made, as its calls found them. */
    found?: Set<string>;
  };
}

/** What the tools use of the agents' programs: the same looks and sign-ins the app's calls run. */
export type ToolPrograms = Pick<AgentWork, "list" | "signInOf" | "subscribe" | "callers">;

/** Why a call's signal aborts when its session's token ends, or the engine stops. */
export const SESSION_ENDED = "session-ended";

/** One turn starts at most this many tasks, with `start_task` and `message_bot` together. */
export const MAX_TASKS_PER_TURN = 5;

/** The tools that start a task of a bot, as a started task's binding names them. */
export type StartingTool = "message_bot" | "start_task";

/** The turns `turn` retries, each stopped on a usage limit, oldest first; none for any other turn. */
export function retriedTurns(state: StateView, turn: Turn): string[] {
  const earlier: string[] = [];
  for (let id = turn.retryOf; id !== undefined; id = state.turn(id)?.retryOf) earlier.unshift(id);
  return earlier;
}

/**
 * What an earlier attempt of the task's running turn made already, when that turn retries one
 * stopped on a usage limit: the first `made` gives for the turns it retries, oldest first, that no
 * call of this turn found before. Undefined for any other turn.
 */
export function madeBefore<T extends { id: string }>(
  context: ToolContext,
  made: (state: StateView, turnId: string) => readonly T[],
): T | undefined {
  return context.record.view((state) => {
    const turn = state.runningTurn(context.taskId);
    const earlier = turn === undefined ? [] : retriedTurns(state, turn);
    if (turn === undefined || earlier.length === 0) return undefined;
    const found = (context.startedThisTurn(turn.id).found ??= new Set());
    const first = earlier.flatMap((id) => made(state, id)).find((each) => !found.has(each.id));
    if (first !== undefined) found.add(first.id);
    return first;
  });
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
 * The task an earlier attempt of `turn` started already for the same request, when `turn` retries
 * a turn that stopped on a usage limit: from the failed turns it retries, oldest first, each in
 * the order it made them, the first task started with the same tool, for the same bot, from
 * exactly the same text with no files, that `found` does not hold yet. The text is the message the
 * task's first turn was started with, never a later one. A `start_task` that hands the work over is
 * never found: its turn ends handed off, not on a usage limit. Nor is a task whose first turn
 * stopped on a usage limit itself, or was cancelled, its message with it. Undefined for any other
 * turn, and when no earlier request is the same.
 */
export function askedBefore(
  state: StateView,
  turn: Turn,
  ask: { tool: StartingTool; botId: string; text: unknown; handoff?: unknown },
  found: ReadonlySet<string>,
): Handoff | undefined {
  if (ask.tool === "start_task" && ask.handoff !== undefined) return undefined;
  const body = typeof ask.text === "string" ? ask.text.trim() : "";
  if (body === "") return undefined;
  for (const handoff of retriedTurns(state, turn).flatMap((id) => state.handoffsOf(id))) {
    if (found.has(handoff.taskId) || handoff.tool !== ask.tool || handoff.botId !== ask.botId) {
      continue;
    }
    if (handoff.tool === "start_task" && (handoff.replyBack || handoff.taskOnly)) continue;
    const ran = handoff.turnId === null ? undefined : state.turn(handoff.turnId);
    if (ran === undefined) continue;
    // Its own run stopped on a usage limit too. Nothing runs it again, so this turn asks again.
    if (ran.status === "failed" && ran.failureKind === "usage-limit") continue;
    const asked = state.message(ran.messageId);
    if (asked?.text === body && asked.files.length === 0) return handoff;
  }
  return undefined;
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
  const ask = { tool, botId: String(payload.botId), text: payload.text, handoff: payload.handoff };
  const found = context.record.view((state) => {
    const turn = state.turn(turnId);
    return turn && askedBefore(state, turn, ask, started.found ?? new Set());
  });
  if (found !== undefined) {
    (started.found ??= new Set()).add(found.taskId);
    const { taskId: at, turnId: first, replyBack: comesBack } = found;
    return { taskId: at, firstTurnId: first ?? undefined, found: true, comesBack };
  }
  if (started.count >= MAX_TASKS_PER_TURN) {
    return refuse(
      `This turn has already started ${MAX_TASKS_PER_TURN} tasks, the most one turn may.`,
    );
  }
  const startedBy = { botId, taskId, turnId, tool };
  const result = context.commit("task.start", { ...payload, startedBy });
  if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
  started.count += 1;
  if (tool === "start_task" && payload.handoff !== undefined) started.handedOff = true;
  const sent = result.events.find((event) => event.kind === "message.sent");
  const firstTurnId = sent?.payload.startsTurn;
  return {
    taskId: String(result.events[0]?.taskId),
    firstTurnId: typeof firstTurnId === "string" ? firstTurnId : undefined,
  };
}

/** A refusal the agent reads, as the tool's error. */
export class ToolRefusal extends Error {
  override readonly name = "ToolRefusal";
}

export const refuse = (message: string): never => {
  throw new ToolRefusal(message);
};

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
 * sent file's name, a check-in's or a made bot's. Never one of the call's arguments.
 */
export type ToolResult =
  | string
  | {
      readonly text: string;
      readonly startedTaskId?: string;
      readonly png?: string;
      readonly title?: string;
      /** It found what it was to make already there, and made nothing. */
      readonly existed?: true;
      /** Told the work item of this call once the engine knows it, for a call that did its work. */
      readonly placed?: (itemId: string) => void;
    };

export interface Tool<Shape extends z.ZodRawShape = z.ZodRawShape> {
  readonly name: string;
  /** For the agent: plain and exact about what it does and returns. */
  readonly description: string;
  readonly input: Shape;
  run(input: z.infer<z.ZodObject<Shape>>, context: ToolContext): Promise<ToolResult> | ToolResult;
}

/** Keeps the input's type for `run` and erases it for the list. */
export const defineTool = <Shape extends z.ZodRawShape>(tool: Tool<Shape>): Tool =>
  tool as unknown as Tool;

/** The running turn of the token's task, or a refusal. */
export function runningTurn(context: ToolContext): string {
  const { turns } = context.record.snapshot(context.taskId, 1);
  const turn = turns.find((each) => each.status === "running");
  return turn?.id ?? refuse("This task has no turn running.");
}

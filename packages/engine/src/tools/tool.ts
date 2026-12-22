import type { RequestAnswer } from "@clawtrate/agents";
import type { z } from "zod";
import type { AgentWork } from "../agents/setup.ts";
import { readBotBytes } from "../bots/index.ts";
import type { EngineRecord } from "../record.ts";
import type { CommitResult, Message, Payload, StoredEvent } from "../types.ts";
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
  /** Aborted when the call ends: the request closed, the token ended or the engine stopped. */
  readonly signal: AbortSignal;
  /** Commits a command with the engine's own scope. */
  commit(kind: string, payload: Payload): CommitResult;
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
  };
}

/** What the tools use of the agents' programs: the same looks and sign-ins the app's calls run. */
export type ToolPrograms = Pick<AgentWork, "list" | "signInOf" | "subscribe" | "callers">;

/** One turn starts at most this many tasks, with `start_task` and `message_bot` together. */
export const MAX_TASKS_PER_TURN = 5;

/** The tools that start a task of a bot, as a started task's binding names them. */
export type StartingTool = "message_bot" | "start_task";

/**
 * Starts a task with `task.start` as the token's bot, counted against the running turn's limit;
 * the commit's events, or a refusal the agent reads. The task is bound to that turn and `tool`
 * in the same commit that makes it.
 */
export function startCounted(
  context: ToolContext,
  payload: Payload,
  tool: StartingTool,
): CommitResult["events"] {
  const turnId = runningTurn(context);
  const started = context.startedThisTurn(turnId);
  if (started.count >= MAX_TASKS_PER_TURN) {
    return refuse(
      `This turn has already started ${MAX_TASKS_PER_TURN} tasks, the most one turn may.`,
    );
  }
  const { botId, taskId } = context;
  const startedBy = { botId, taskId, turnId, tool };
  const result = context.commit("task.start", { ...payload, startedBy });
  if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
  started.count += 1;
  if (tool === "start_task" && payload.handoff !== undefined) started.handedOff = true;
  return result.events;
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

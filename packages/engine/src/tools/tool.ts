import type { RequestAnswer } from "@clawtrate/agents";
import type { z } from "zod";
import type { EngineRecord } from "../record.ts";
import type { CommitResult, Payload, StoredEvent } from "../types.ts";
import type { FileStore } from "./files.ts";

/** What a tool may use. The bot and task are the token's; a tool never takes them from its input. */
export interface ToolContext {
  readonly botId: string;
  readonly taskId: string;
  readonly record: EngineRecord;
  /** Where the bots' folders are. */
  readonly botsRoot: string;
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
  ): Promise<RequestAnswer | undefined>;
  /** The tasks this token's turn has started so far, counted by `start_task`. */
  startedThisTurn(turnId: string): { count: number };
}

/** A refusal the agent reads, as the tool's error. */
export class ToolRefusal extends Error {
  override readonly name = "ToolRefusal";
}

export const refuse = (message: string): never => {
  throw new ToolRefusal(message);
};

export interface Tool<Shape extends z.ZodRawShape = z.ZodRawShape> {
  readonly name: string;
  /** For the agent: plain and exact about what it does and returns. */
  readonly description: string;
  readonly input: Shape;
  run(input: z.infer<z.ZodObject<Shape>>, context: ToolContext): Promise<string> | string;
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

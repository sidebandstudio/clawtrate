// What the session knows about its running turn.

import type { TokensUsed, TurnFailure } from "../adapter.ts";
import { Untaken } from "../untaken.ts";
import type { TurnError } from "./protocol/v2/TurnError.ts";

/** How a turn ended. */
export type Ending = { outcome: "finished" | "stopped" } | { failure: TurnFailure };

export interface Turn {
  /** Ours, from the turn's input. */
  readonly id: string;
  codexId: string | null;
  /** Codex has said `turn/started`; a stop sent before that can be ignored. */
  started: boolean;
  /** The session said the turn started: once Codex answered `turn/start` or said `turn/started`. */
  announced: boolean;
  /** A Stop asked before Codex had the turn, settled once Codex takes it or the turn ends. */
  stopWanted: { resolve(): void; reject(error: unknown): void } | undefined;
  /** A Stop was asked. */
  stopping: boolean;
  /** The Stop as sent to Codex: one, however many are asked. */
  stop: Promise<void> | undefined;
  /** What the Stop still waits for: the turn and each helper's, with the commands of each. */
  waiting: number;
  /** How Codex said the turn ended, kept while the Stop waits. */
  over: Ending | undefined;
  /** Stopping, `STOP_TASKS_WAIT_MS` has passed since the Stop. */
  late: boolean;
  /** Each streaming message's text so far, by Codex's item id. */
  readonly messages: Map<string, string>;
  /** The paths each file change names, moves' new paths included, by Codex's item id. */
  readonly changes: Map<string, readonly string[]>;
  /** The steers Codex hasn't said it took, by the ids they went with. */
  readonly untaken: Untaken;
  /** The engine's `start_task` and `message_task` calls this turn made, let through or asked. */
  startedTasks: number;
  /** Its conversation's running total before it, once Codex said one under its id. */
  usedBefore: TokensUsed | undefined;
  /** It worked with a helper, whose use Codex counts in the helper's own conversation. */
  helped: boolean;
  /** Codex reported an item the turn's events don't show and that may have done something. */
  acted: boolean;
  /** The session said Codex asks its model again, and not yet that it answered. */
  tryingAgain: boolean;
  /** The last error Codex said it will not retry. */
  lastError: TurnError | null;
  /** Codex's id for the turn, once known; fails when the turn ends first. */
  readonly known: Promise<string>;
  learn(codexId: string): void;
  forget(): void;
}

export function newTurn(id: string): Turn {
  let learn = (_codexId: string) => {};
  let forget = () => {};
  const known = new Promise<string>((resolve, reject) => {
    learn = resolve;
    forget = () => reject(new Error("the turn has ended"));
  });
  known.catch(() => {});
  const turn: Turn = {
    id,
    codexId: null,
    started: false,
    announced: false,
    stopWanted: undefined,
    stopping: false,
    stop: undefined,
    waiting: 0,
    over: undefined,
    late: false,
    messages: new Map(),
    changes: new Map(),
    untaken: new Untaken(),
    startedTasks: 0,
    usedBefore: undefined,
    helped: false,
    acted: false,
    tryingAgain: false,
    lastError: null,
    known,
    learn(codexId) {
      turn.codexId ??= codexId;
      learn(turn.codexId);
    },
    forget,
  };
  return turn;
}

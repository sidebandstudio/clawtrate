// pi's RPC mode over a transport (pi.dev/docs: rpc, rpc-commands): each command we send and pi's
// response to it matched by the command's own id, and everything else pi writes, its events and
// its extensions' requests, passed on as it comes. pi writes one JSON object a line and splits
// only on a line feed, as the transport reads it.

import type { Clock } from "../clock.ts";
import { SYSTEM_CLOCK } from "../codex/rpc.ts";
import type { AgentTransport, ProgramExit } from "../transport.ts";

/**
 * How long pi has to answer each command we send. A prompt has none: pi answers it once its run
 * has started, after it has shortened its conversation where it needs to. An abort has none: pi
 * answers it once the run has ended, and the session waits for that by its own time.
 */
export const PI_DEADLINES_MS: Readonly<Record<string, number>> = {
  get_state: 30_000,
  get_available_models: 30_000,
  get_available_thinking_levels: 30_000,
  set_model: 30_000,
  set_thinking_level: 30_000,
  clear_queue: 30_000,
};

/** pi refused a command, in its own words. */
export class PiCommandError extends Error {
  readonly command: string;
  constructor(command: string, message: string) {
    super(message);
    this.name = "PiCommandError";
    this.command = command;
  }
}

/** pi did not answer `step` within its deadline. */
export class PiNoAnswerError extends Error {
  readonly step: string;
  constructor(program: string, step: string) {
    super(`${program} did not answer ${step} in time`);
    this.name = "PiNoAnswerError";
    this.step = step;
  }
}

/** pi ended, or the session stopped listening, before it answered. */
export class PiEndedError extends Error {
  override readonly name = "PiEndedError";
}

export interface PiHandlers {
  /** An event, or an extension's request: anything pi writes that is no response of ours. */
  event(frame: Readonly<Record<string, unknown>>): void;
  exit(exit: ProgramExit): void;
}

/** How pi answered a command, as it is read: its data, or its refusal. */
export type PiAnswer = { readonly data: unknown } | { readonly refused: PiCommandError };

/** A response to one of our commands: pi's own `response`, with the id we gave. */
const isResponse = (frame: Readonly<Record<string, unknown>>): boolean => frame.type === "response";

export class PiRpc {
  readonly #program: string;
  readonly #transport: AgentTransport;
  readonly #clock: Clock;
  readonly #pending = new Map<
    string,
    {
      readonly command: string;
      resolve(value: unknown): void;
      reject(error: Error): void;
      readonly answered?: (answer: PiAnswer) => void;
    }
  >();
  readonly #unsubscribe: (() => void)[];
  #next = 1;
  #ended: Error | null = null;
  /** How many lines pi wrote that were read. */
  #heard = 0;

  constructor(
    program: string,
    transport: AgentTransport,
    handlers: PiHandlers,
    clock: Clock = SYSTEM_CLOCK,
  ) {
    this.#program = program;
    this.#transport = transport;
    this.#clock = clock;
    this.#unsubscribe = [
      transport.onFrame((frame) => this.#receive(frame, handlers)),
      transport.onExit((exit) => {
        this.#end(new PiEndedError(`the ${program} process ended`));
        try {
          handlers.exit(exit);
        } catch {
          // Nothing is left to tell.
        }
      }),
    ];
  }

  /**
   * Sends `command` with `fields`, and resolves with the `data` of pi's response. Fails with a
   * `PiCommandError` when pi refused it, a `PiNoAnswerError` past its deadline (`PI_DEADLINES_MS`,
   * unless `deadlineMs` says another), and a `PiEndedError` when pi ended first. `answered` is told
   * the response as it is read, before anything pi wrote after it: the promise is heard only later.
   */
  request<Data>(
    command: string,
    fields: Readonly<Record<string, unknown>> = {},
    deadlineMs: number | undefined = PI_DEADLINES_MS[command],
    answered?: (answer: PiAnswer) => void,
  ): Promise<Data> {
    if (this.#ended) return Promise.reject(this.#ended);
    const id = `clawtrate-${this.#next++}`;
    const answer = new Promise<Data>((resolve, reject) => {
      this.#pending.set(id, {
        command,
        resolve: resolve as (value: unknown) => void,
        reject,
        ...(answered && { answered }),
      });
    });
    try {
      this.#transport.send({ ...fields, id, type: command });
    } catch (error) {
      this.#pending.delete(id);
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    if (deadlineMs !== undefined) {
      void this.#clock.sleep(deadlineMs).then(() => {
        const waiting = this.#pending.get(id);
        this.#pending.delete(id);
        waiting?.reject(new PiNoAnswerError(this.#program, command));
      });
    }
    return answer;
  }

  /** Writes a record that has no response, as an answer to an extension's request. */
  send(frame: Readonly<Record<string, unknown>>): void {
    if (this.#ended) return;
    try {
      this.#transport.send(frame);
    } catch {
      // The transport is gone.
    }
  }

  /** Whether a command of ours still waits for its response. */
  get waiting(): boolean {
    return this.#pending.size > 0;
  }

  /** Whether pi wrote anything that was read. */
  get heard(): boolean {
    return this.#heard > 0;
  }

  /** Stops listening; commands still waiting fail. */
  detach(): void {
    for (const unsubscribe of this.#unsubscribe) unsubscribe();
    this.#end(new PiEndedError("the session is closed"));
  }

  #end(error: Error) {
    this.#ended ??= error;
    for (const { reject } of this.#pending.values()) reject(this.#ended);
    this.#pending.clear();
  }

  #receive(frame: unknown, handlers: PiHandlers) {
    if (typeof frame !== "object" || frame === null || Array.isArray(frame)) return;
    const record = frame as Readonly<Record<string, unknown>>;
    this.#heard += 1;
    if (!isResponse(record)) {
      try {
        handlers.event(record);
      } catch {
        // Nothing pi says may throw out into the host.
      }
      return;
    }
    // A response with no id of ours, as pi's own to a line it could not read, answers nothing.
    const { id, success, data, error } = record;
    if (typeof id !== "string") return;
    const waiting = this.#pending.get(id);
    if (waiting === undefined) return;
    this.#pending.delete(id);
    const message =
      typeof error === "string" && error !== ""
        ? error
        : `${this.#program} refused ${waiting.command}`;
    const refused = success === true ? undefined : new PiCommandError(waiting.command, message);
    try {
      waiting.answered?.(refused === undefined ? { data } : { refused });
    } catch {
      // Nothing pi says may throw out into the host.
    }
    if (refused === undefined) waiting.resolve(data);
    else waiting.reject(refused);
  }
}

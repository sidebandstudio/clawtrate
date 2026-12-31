// JSON-RPC 2.0 over a transport, as ACP uses it: our requests and their answers matched by id,
// the agent's notifications, and its requests to us, each answered once.

import type { Clock } from "../clock.ts";
import { SYSTEM_CLOCK } from "../codex/rpc.ts";
import { ProgramEndedError, type AgentTransport, type ProgramExit } from "../transport.ts";
import { ACP_ERRORS } from "./protocol.ts";

export type RpcId = string | number;

/** JSON-RPC's own code for a request that is not a valid one. */
const INVALID_REQUEST = -32600;

export class AcpRpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "AcpRpcError";
    this.code = code;
    this.data = data;
  }
}

/** How long the agent has to answer each request; a prompt itself has no deadline. */
export const ACP_DEADLINES_MS: Readonly<Record<string, number>> = {
  // A first launch can be slow.
  initialize: 30_000,
  "session/new": 60_000,
  // The agent replays the whole conversation before it answers.
  "session/load": 120_000,
  "session/resume": 60_000,
  "session/set_config_option": 30_000,
  "session/set_model": 30_000,
  "session/delete": 10_000,
};

/** The agent did not answer `step` within its deadline. */
export class AcpNoAnswerError extends Error {
  readonly step: string;
  constructor(program: string, step: string) {
    super(`${program} did not answer ${step} in time`);
    this.name = "AcpNoAnswerError";
    this.step = step;
  }
}

export interface RpcHandlers {
  notification(method: string, params: unknown): void;
  request(id: RpcId, method: string, params: unknown): void;
  exit(exit: ProgramExit): void;
}

export class AcpRpc {
  readonly #program: string;
  readonly #transport: AgentTransport;
  readonly #clock: Clock;
  readonly #pending = new Map<
    RpcId,
    { resolve(value: unknown): void; reject(e: Error): void; answered?: (result?: unknown) => void }
  >();
  readonly #unsubscribe: (() => void)[];
  /** The agent's requests not answered yet: each is answered once. */
  readonly #asked = new Set<RpcId>();
  #nextId = 1;
  #ended: Error | null = null;

  constructor(
    program: string,
    transport: AgentTransport,
    handlers: RpcHandlers,
    clock: Clock = SYSTEM_CLOCK,
  ) {
    this.#program = program;
    this.#transport = transport;
    this.#clock = clock;
    this.#unsubscribe = [
      transport.onFrame((frame) => this.#receive(frame, handlers)),
      transport.onExit((exit) => {
        this.#end(new ProgramEndedError(`the ${program} process ended`));
        try {
          handlers.exit(exit);
        } catch {
          // Nothing is left to tell.
        }
      }),
    ];
  }

  /**
   * Fails with an `AcpNoAnswerError` when the agent does not answer within the method's deadline.
   * `answered` is called as its answer is read, before the next frame of the same read, with the
   * result, or with nothing for an error; the promise is heard only after all of them.
   */
  request<Result>(
    method: string,
    params: unknown,
    answered?: (result?: unknown) => void,
  ): Promise<Result> {
    if (this.#ended) return Promise.reject(this.#ended);
    const id = this.#nextId++;
    const answer = new Promise<Result>((resolve, reject) => {
      this.#pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        ...(answered && { answered }),
      });
    });
    try {
      this.#transport.send({ jsonrpc: "2.0", id, method, params });
    } catch (error) {
      this.#pending.delete(id);
      return Promise.reject(error);
    }
    const deadline = ACP_DEADLINES_MS[method];
    if (deadline !== undefined) {
      void this.#clock.sleep(deadline).then(() => {
        const waiting = this.#pending.get(id);
        this.#pending.delete(id);
        waiting?.reject(new AcpNoAnswerError(this.#program, method));
      });
    }
    return answer;
  }

  notify(method: string, params: unknown): void {
    if (this.#ended) return;
    this.#transport.send({ jsonrpc: "2.0", method, params });
  }

  /** Answers the agent's request `id`, once; a second answer is not sent. */
  respond(id: RpcId, result: unknown): void {
    if (!this.#asked.delete(id)) return;
    this.#send({ jsonrpc: "2.0", id, result });
  }

  respondError(id: RpcId, code: number, message: string): void {
    if (!this.#asked.delete(id)) return;
    this.#send({ jsonrpc: "2.0", id, error: { code, message } });
  }

  /** Whether a request of ours still waits for its answer. */
  get waiting(): boolean {
    return this.#pending.size > 0;
  }

  /** Stops listening; requests still waiting fail. */
  detach(): void {
    for (const unsubscribe of this.#unsubscribe) unsubscribe();
    this.#end(new Error("the session is closed"));
  }

  #send(frame: unknown) {
    try {
      this.#transport.send(frame);
    } catch {
      // The transport is gone.
    }
  }

  #end(error: Error) {
    this.#ended ??= error;
    for (const { reject } of this.#pending.values()) reject(this.#ended);
    this.#pending.clear();
  }

  #receive(frame: unknown, handlers: RpcHandlers) {
    if (typeof frame !== "object" || frame === null) return;
    const { id, method, params, result, error } = frame as Record<string, unknown>;
    const hasId = typeof id === "string" || typeof id === "number";
    if (typeof method === "string") {
      // A second request under the id of one still open would be one entry with it, and only
      // one would ever be answered. It is refused at once, and the open one is left as it was.
      if (hasId && this.#asked.has(id)) {
        const message = `request ${JSON.stringify(id)} is still open: an id is used once until it is answered`;
        return this.#send({ jsonrpc: "2.0", id, error: { code: INVALID_REQUEST, message } });
      }
      // Nothing the agent sends may throw out of here: a request that cannot be handled is
      // answered with an error, so the agent does not wait for ever.
      if (hasId) this.#asked.add(id);
      try {
        if (hasId) handlers.request(id, method, params);
        else handlers.notification(method, params);
      } catch {
        if (hasId) this.respondError(id, ACP_ERRORS.internal, `could not handle ${method}`);
      }
      return;
    }
    if (!hasId) return;
    const waiting = this.#pending.get(id);
    if (!waiting) return;
    this.#pending.delete(id);
    waiting.answered?.(error === undefined ? result : undefined);
    if (error === undefined) return waiting.resolve(result);
    const { code, message, data } = (error ?? {}) as Record<string, unknown>;
    waiting.reject(
      new AcpRpcError(
        typeof code === "number" ? code : 0,
        typeof message === "string" ? message : `${this.#program} refused the request`,
        data,
      ),
    );
  }
}

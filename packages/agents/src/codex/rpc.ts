// Codex's JSON-RPC over a transport: our requests and their answers, its notifications, and its
// requests to us. Codex leaves out the "jsonrpc" field, and so do we.

import { UnansweredError } from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { ProgramNeedsError, programNeedsLine } from "../find.ts";
import { refuseUntried, TRIED } from "../tried.ts";
import { ProgramEndedError, type AgentTransport, type ProgramExit } from "../transport.ts";
import type { InitializeParams } from "./protocol/InitializeParams.ts";
import type { InitializeResponse } from "./protocol/InitializeResponse.ts";

export type RpcId = string | number;

export class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }
}

/** How long Codex has to answer each request; a turn itself has no deadline. */
export const ANSWER_DEADLINES_MS: Readonly<Record<string, number>> = {
  // A first launch can be slow.
  initialize: 30_000,
  "thread/start": 60_000,
  "thread/resume": 60_000,
  "turn/start": 60_000,
  "turn/steer": 30_000,
  "turn/interrupt": 30_000,
  "mcpServerStatus/list": 30_000,
  "account/read": 30_000,
  "account/rateLimits/read": 30_000,
  "account/login/start": 30_000,
  "account/login/cancel": 5_000,
};

/** Codex did not answer `step` within its deadline. */
export class NoAnswerError extends Error {
  readonly kind = "no_answer";
  readonly step: string;
  /** Its answer, if one still comes. */
  readonly later: Promise<unknown>;
  constructor(step: string, later: Promise<unknown>) {
    super(`Codex did not answer ${step} in time`);
    this.name = "NoAnswerError";
    this.step = step;
    this.later = later;
  }
}

/** Waits that never end on their own; timers that do not keep the program running. */
export const SYSTEM_CLOCK: Clock = {
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms).unref();
      signal?.addEventListener("abort", () => clearTimeout(timer), { once: true });
    }),
};

interface Handlers {
  notification(method: string, params: unknown): void;
  request(id: RpcId, method: string, params: unknown): void;
  exit(exit: ProgramExit): void;
}

export class Rpc {
  readonly #transport: AgentTransport;
  readonly #pending = new Map<
    RpcId,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  readonly #unsubscribe: (() => void)[];
  readonly #clock: Clock;
  #nextId = 1;
  #ended: Error | null = null;
  /** Notifications that could not be handled, and were dropped. */
  dropped = 0;

  constructor(transport: AgentTransport, handlers: Handlers, clock: Clock = SYSTEM_CLOCK) {
    this.#transport = transport;
    this.#clock = clock;
    this.#unsubscribe = [
      transport.onFrame((frame) => this.#receive(frame, handlers)),
      transport.onExit((exit) => {
        this.#end(new ProgramEndedError("the Codex process ended"));
        try {
          handlers.exit(exit);
        } catch {
          // Nothing is left to tell.
        }
      }),
    ];
  }

  /** Fails with a NoAnswerError when Codex does not answer within the method's deadline. */
  request<Result>(method: string, params: unknown): Promise<Result> {
    if (this.#ended) return Promise.reject(this.#ended);
    const id = this.#nextId++;
    const answer = new Promise<Result>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    });
    try {
      this.#transport.send({ id, method, params });
    } catch (error) {
      this.#pending.delete(id);
      return Promise.reject(error);
    }
    const deadline = ANSWER_DEADLINES_MS[method];
    if (deadline !== undefined) {
      void this.#clock.sleep(deadline).then(() => {
        const waiting = this.#pending.get(id);
        if (waiting === undefined) return;
        const later = Promise.withResolvers<unknown>();
        // Nobody has to listen for it.
        later.promise.catch(() => {});
        this.#pending.set(id, later);
        waiting.reject(new NoAnswerError(method, later.promise));
      });
    }
    return answer;
  }

  notify(method: string, params?: unknown): void {
    this.#transport.send(params === undefined ? { method } : { method, params });
  }

  respond(id: RpcId, result: unknown): void {
    this.#transport.send({ id, result });
  }

  respondError(id: RpcId, code: number, message: string): void {
    this.#transport.send({ id, error: { code, message } });
  }

  #tryRespondError(id: RpcId, code: number, message: string) {
    try {
      this.respondError(id, code, message);
    } catch {
      // The transport is gone.
    }
  }

  /** Stops listening; requests still waiting fail, each as one Codex may have (`UnansweredError`). */
  detach(): void {
    for (const unsubscribe of this.#unsubscribe) unsubscribe();
    this.#end(new Error("the session is closed"));
  }

  #end(error: Error) {
    this.#ended ??= error;
    for (const { reject } of this.#pending.values()) reject(new UnansweredError(error.message));
    this.#pending.clear();
  }

  #receive(frame: unknown, handlers: Handlers) {
    if (typeof frame !== "object" || frame === null) return;
    const { id, method, params, result, error } = frame as Record<string, unknown>;
    const hasId = typeof id === "string" || typeof id === "number";
    if (typeof method === "string") {
      // What a peer sends must never throw out of here: a request that cannot be handled is
      // answered with an error so Codex does not wait for ever, a notification is dropped.
      try {
        if (hasId) handlers.request(id, method, params);
        else handlers.notification(method, params);
      } catch {
        if (!hasId) this.dropped += 1;
        else this.#tryRespondError(id, -32603, `could not handle ${method}`);
      }
      return;
    }
    if (!hasId) return;
    const waiting = this.#pending.get(id);
    if (!waiting) return;
    this.#pending.delete(id);
    if (error === undefined) return waiting.resolve(result);
    const { code, message, data } = (error ?? {}) as Record<string, unknown>;
    waiting.reject(
      new RpcError(
        typeof code === "number" ? code : 0,
        typeof message === "string" ? message : "Codex refused the request",
        data,
      ),
    );
  }
}

/**
 * The lowest Codex known to answer `mcpServerStatus/list` about one server from the session's own
 * connections. An earlier one starts every server again to answer, so it is never asked.
 */
export const SAYS_TOOLS_SINCE = "0.159.0";

/** Whether the Codex that calls itself `userAgent` in its answer to `initialize` is one of those. */
export const saysTools = (userAgent: unknown): boolean => isFrom(SAYS_TOOLS_SINCE, userAgent);

/** Whether the Codex that calls itself `userAgent` is `oldest` or later; false for one not known. */
export function isFrom(oldest: string, userAgent: unknown): boolean {
  const [, version, early] =
    /^[^/]*\/(\d+\.\d+\.\d+)(-\S+)?(?:\s|$)/u.exec(String(userAgent)) ?? [];
  if (version === undefined) return false;
  const order = version.localeCompare(oldest, "en", { numeric: true });
  return order > 0 || (order === 0 && early === undefined);
}

/** The version in what Codex calls itself; undefined when none can be read there. */
export const versionIn = (userAgent: unknown): string | undefined =>
  /^[^/]*\/(\d\S*)/u.exec(String(userAgent))?.[1];

/**
 * Refuses, for a bot that asks before changes, the Codex that calls itself `userAgent` when its
 * version is later than any tried (`TRIED`) or can't be read.
 */
export function refuseUntriedCodex(userAgent: unknown): void {
  const version = versionIn(userAgent);
  if (version === undefined)
    throw new ProgramNeedsError(programNeedsLine("Codex", "version"), "version");
  refuseUntried("Codex", version, [TRIED.codex], true);
}

/** `initialize` and then `initialized`, as every connection to Codex begins. */
export async function handshake(rpc: Rpc, version: string): Promise<InitializeResponse> {
  const params: InitializeParams = {
    clientInfo: { name: "Clawtrate", title: "Clawtrate", version },
    capabilities: {
      experimentalApi: true,
      requestAttestation: false,
      optOutNotificationMethods: ["turn/diff/updated"],
    },
  };
  const response = await rpc.request<InitializeResponse>("initialize", params);
  rpc.notify("initialized");
  return response;
}

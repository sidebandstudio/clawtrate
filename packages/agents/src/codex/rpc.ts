// Codex's JSON-RPC over a transport: our requests and their answers, its notifications, and its
// requests to us. Codex leaves out the "jsonrpc" field, and so do we.

import type { AgentTransport, ProgramExit } from "../transport.ts";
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
  #nextId = 1;
  #ended: Error | null = null;

  constructor(transport: AgentTransport, handlers: Handlers) {
    this.#transport = transport;
    this.#unsubscribe = [
      transport.onFrame((frame) => this.#receive(frame, handlers)),
      transport.onExit((exit) => {
        this.#end(new Error("the Codex process ended"));
        handlers.exit(exit);
      }),
    ];
  }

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

  /** Stops listening; requests still waiting fail. */
  detach(): void {
    for (const unsubscribe of this.#unsubscribe) unsubscribe();
    this.#end(new Error("the session is closed"));
  }

  #end(error: Error) {
    this.#ended ??= error;
    for (const { reject } of this.#pending.values()) reject(this.#ended);
    this.#pending.clear();
  }

  #receive(frame: unknown, handlers: Handlers) {
    if (typeof frame !== "object" || frame === null) return;
    const { id, method, params, result, error } = frame as Record<string, unknown>;
    const hasId = typeof id === "string" || typeof id === "number";
    if (typeof method === "string") {
      if (hasId) handlers.request(id, method, params);
      else handlers.notification(method, params);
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

// One conversation with Codex over one `codex app-server` process.

import type {
  AgentEvent,
  AgentSession,
  OpenSessionInput,
  RequestAnswer,
  RequestEvent,
  SessionEvent,
  TurnFailure,
  TurnInput,
} from "../adapter.ts";
import { OpenWork } from "../settle.ts";
import type { ProgramExit } from "../transport.ts";
import { mergeLimits, turnFailure } from "./failure.ts";
import { textInput, turnInput } from "./items.ts";
import { permissionPolicy } from "./permissions.ts";
import type { RateLimitSnapshot } from "./protocol/v2/RateLimitSnapshot.ts";
import type { ThreadStartResponse } from "./protocol/v2/ThreadStartResponse.ts";
import type { TurnError } from "./protocol/v2/TurnError.ts";
import type { TurnStartResponse } from "./protocol/v2/TurnStartResponse.ts";
import type { CodexAsk } from "./requests.ts";
import { describeAsk } from "./requests.ts";
import { handshake, Rpc, type RpcId } from "./rpc.ts";
import { scrubbed } from "./scrub.ts";
import { notificationEffect } from "./notifications.ts";
import type { CodexProcess } from "./transport.ts";

/** Codex settings every conversation gets, as the recordings show them. */
const THREAD_CONFIG = {
  "tools.update_plan.enabled": true,
  // Gives slow-starting tool servers time before the first model request.
  mcp_optional_startup_grace_ms: 10_000,
  "features.concurrent_reasoning_summaries": true,
};

export interface Turn {
  readonly id: string;
  codexId: string | null;
  /** Codex has said `turn/started`; a stop sent before that can be ignored. */
  started: boolean;
  stopWanted: boolean;
  readonly messages: Map<string, string>;
  lastError: TurnError | null;
  readonly known: Promise<string>;
  learn(codexId: string): void;
  forget(): void;
}

interface Asked {
  readonly rpcId: RpcId;
  readonly ask: CodexAsk;
  readonly turn: Turn;
  readonly answers: (RequestAnswer | null | undefined)[];
  readonly events: RequestEvent[];
}

export class CodexSession implements AgentSession {
  readonly #process: CodexProcess;
  readonly #input: OpenSessionInput;
  readonly #rpc: Rpc;
  readonly #listeners = new Set<(event: AgentEvent) => void>();
  readonly #open = new OpenWork();
  readonly #asked = new Map<string, Asked>();
  readonly #secret: string;
  #state: SessionEvent = { type: "session", status: "starting" };
  #threadId: string | null = null;
  #turn: Turn | null = null;
  #limits: RateLimitSnapshot | null = null;

  constructor(process: CodexProcess, input: OpenSessionInput) {
    this.#process = process;
    this.#input = input;
    this.#secret = input.toolServer?.bearerToken ?? "";
    this.#rpc = new Rpc(process.transport, {
      notification: (method, params) => this.#onNotification(method, params),
      request: (id, method, params) => this.#onRequest(id, method, params),
      exit: (exit) => this.#onExit(exit),
    });
  }

  /** The handshake, then a new or resumed conversation. */
  async open(version: string): Promise<void> {
    try {
      await handshake(this.#rpc, version);
      const { cwd, model, instructions, resumeSessionId } = this.#input;
      const params = {
        config: THREAD_CONFIG,
        cwd,
        ...(model ? { model } : {}),
        ...(instructions ? { developerInstructions: instructions } : {}),
      };
      const { thread } = resumeSessionId
        ? await this.#rpc.request<ThreadStartResponse>("thread/resume", {
            ...params,
            threadId: resumeSessionId,
            excludeTurns: true,
          })
        : await this.#rpc.request<ThreadStartResponse>("thread/start", params);
      this.#threadId = thread.id;
      this.#emit({ type: "session", status: "ready", agentSessionId: thread.id });
    } catch (error) {
      await this.close();
      throw this.#error(error);
    }
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener);
    listener(this.#state);
    return () => this.#listeners.delete(listener);
  }

  async startTurn(input: TurnInput): Promise<void> {
    if (this.#state.status !== "ready" || !this.#threadId)
      throw new Error("the session is not ready");
    if (this.#turn) throw new Error(`turn ${this.#turn.id} is still running`);
    const turn = newTurn(input.turnId);
    this.#turn = turn;
    this.#emit({ type: "turn_started", turnId: turn.id });
    const { cwd, model, effort, permissionMode } = this.#input;
    try {
      const response = await this.#rpc.request<TurnStartResponse>("turn/start", {
        threadId: this.#threadId,
        input: turnInput(input.text, input.files),
        cwd,
        ...permissionPolicy(permissionMode),
        approvalsReviewer: "user",
        summary: "auto",
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
      });
      turn.learn(response.turn.id);
    } catch (error) {
      // When the process ended, its ending already ended the turn.
      this.#end(turn, { failure: { kind: "other", message: this.#error(error).message } });
    }
  }

  async steerTurn(input: { readonly text: string }): Promise<void> {
    const turn = this.#turn;
    if (!turn) throw new Error("no turn is running");
    try {
      const expectedTurnId = await turn.known;
      await this.#rpc.request("turn/steer", {
        threadId: this.#threadId,
        input: [textInput(input.text)],
        expectedTurnId,
      });
    } catch (error) {
      throw this.#error(error);
    }
  }

  async interruptTurn(): Promise<void> {
    const turn = this.#turn;
    if (!turn) return;
    if (!turn.started) {
      turn.stopWanted = true;
      return;
    }
    await this.#interrupt(turn);
  }

  async respond(input: {
    readonly requestId: string;
    readonly answer: RequestAnswer;
  }): Promise<void> {
    const asked = this.#asked.get(input.requestId);
    if (!asked) throw new Error(`no open request ${input.requestId}`);
    const index = asked.events.findIndex((event) => event.id === input.requestId);
    const part = asked.ask.parts[index]!;
    const { answer } = input;
    const fits =
      "optionId" in answer
        ? part.options.some((option) => option.id === answer.optionId)
        : part.freeText;
    if (!fits) throw new Error(`request ${input.requestId} does not take that answer`);
    this.#asked.delete(input.requestId);
    asked.answers[index] = answer;
    this.#emit({ ...asked.events[index]!, status: "answered" });
    if (asked.answers.every((given) => given !== undefined)) {
      this.#rpc.respond(asked.rpcId, asked.ask.reply(asked.answers as (RequestAnswer | null)[]));
    }
  }

  async close(): Promise<void> {
    if (this.#state.status === "closed") return;
    if (this.#turn) this.#end(this.#turn, { outcome: "stopped" });
    this.#rpc.detach();
    this.#process.stop();
    this.#emit({ ...this.#state, status: "closed" });
  }

  #interrupt(turn: Turn): Promise<void> {
    return this.#rpc
      .request<unknown>("turn/interrupt", { threadId: this.#threadId, turnId: turn.codexId })
      .then(
        () => {},
        (error: unknown) => {
          throw this.#error(error);
        },
      );
  }

  #onNotification(method: string, params: unknown) {
    const effect = notificationEffect(method, params, {
      threadId: this.#threadId,
      turn: this.#turn,
    });
    if (!effect) return;
    if (effect.limits) this.#limits = mergeLimits(this.#limits, effect.limits);
    const turn = this.#turn;
    if (effect.resolvedRequest !== undefined) this.#dismiss(effect.resolvedRequest);
    if (!turn) return;
    for (const event of effect.events ?? []) this.#emit(event);
    if (effect.started && turn.stopWanted) {
      turn.stopWanted = false;
      // After the frames that arrived with the start signal.
      void Promise.resolve()
        .then(() => this.#interrupt(turn))
        .catch(() => {});
    }
    if (effect.ended) {
      const { status, error } = effect.ended;
      if (status === "completed") this.#end(turn, { outcome: "finished" });
      else if (status === "interrupted") this.#end(turn, { outcome: "stopped" });
      else this.#end(turn, { failure: turnFailure(error ?? turn.lastError, this.#limits) });
    }
  }

  #onRequest(rpcId: RpcId, method: string, params: unknown) {
    const ask = describeAsk(method, params);
    if (!ask) return this.#rpc.respondError(rpcId, -32601, `${method} is not supported`);
    const turn = this.#turn;
    const elsewhere = ask.codexTurnId && turn?.codexId && ask.codexTurnId !== turn.codexId;
    // Nobody can answer a request outside the running turn, so it is declined at once.
    if (!turn || elsewhere) return this.#rpc.respond(rpcId, ask.reply(ask.parts.map(() => null)));
    const single = ask.parts.length === 1;
    const events = ask.parts.map((part, index): RequestEvent => ({
      type: "request",
      turnId: turn.id,
      id: single ? String(rpcId) : `${rpcId}/${index + 1}`,
      kind: part.kind,
      prompt: part.prompt,
      options: part.options,
      status: "open",
    }));
    const asked: Asked = { rpcId, ask, turn, answers: events.map(() => undefined), events };
    for (const event of events) this.#asked.set(event.id, asked);
    for (const event of events) this.#emit(event);
  }

  /** Codex settled a request itself (the turn moved on); what is still open is dismissed. */
  #dismiss(rpcId: RpcId) {
    for (const [id, asked] of this.#asked) {
      if (asked.rpcId !== rpcId) continue;
      this.#asked.delete(id);
      const event = asked.events.find((shown) => shown.id === id)!;
      this.#emit({ ...event, status: "dismissed" });
    }
  }

  #onExit(exit: ProgramExit) {
    if (this.#state.status === "closed") return;
    if (this.#turn) {
      const message = exit.status === "success" ? undefined : "Codex stopped unexpectedly";
      const failure: TurnFailure = { kind: "process_ended", ...(message ? { message } : {}) };
      this.#end(this.#turn, { failure });
    }
    this.#rpc.detach();
    this.#emit({ ...this.#state, status: "closed" });
  }

  #end(turn: Turn, ending: { outcome: "finished" | "stopped" } | { failure: TurnFailure }) {
    if (this.#turn !== turn) return;
    this.#turn = null;
    turn.forget();
    for (const [id, asked] of this.#asked) if (asked.turn === turn) this.#asked.delete(id);
    for (const event of this.#open.settle(turn.id)) this.#emit(event);
    this.#emit(
      "failure" in ending
        ? { type: "turn_ended", turnId: turn.id, outcome: "failed", failure: ending.failure }
        : { type: "turn_ended", turnId: turn.id, outcome: ending.outcome },
    );
  }

  /** An error for the caller, without the tool server's token. */
  #error(error: unknown): Error {
    const message = error instanceof Error ? error.message : String(error);
    return new Error(scrubbed(message, this.#secret));
  }

  /** Nothing follows the session's closed event, and no event carries the token. */
  #emit(event: AgentEvent) {
    if (this.#state.status === "closed") return;
    const shown = scrubbed(event, this.#secret);
    this.#open.track(shown);
    if (shown.type === "session") this.#state = shown;
    for (const listener of [...this.#listeners]) listener(shown);
  }
}

function newTurn(id: string): Turn {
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
    stopWanted: false,
    messages: new Map(),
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

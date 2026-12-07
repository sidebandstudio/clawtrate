// One conversation with Codex over one `codex app-server` process.

import type {
  AgentEvent,
  AgentSession,
  OpenSessionInput,
  RequestAnswer,
  SessionEvent,
  TurnFailure,
  TurnInput,
} from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { OpenWork } from "../settle.ts";
import type { ProgramExit } from "../transport.ts";
import { OpenAsks } from "./asks.ts";
import { mergeLimits, turnFailure } from "./failure.ts";
import { textInput, turnInput } from "./items.ts";
import { permissionPolicy } from "./permissions.ts";
import type { RateLimitSnapshot } from "./protocol/v2/RateLimitSnapshot.ts";
import type { ThreadStartResponse } from "./protocol/v2/ThreadStartResponse.ts";
import type { TurnStartResponse } from "./protocol/v2/TurnStartResponse.ts";
import { describeAsk } from "./requests.ts";
import { handshake, NoAnswerError, Rpc, RpcError, type RpcId } from "./rpc.ts";
import { Secrets } from "./scrub.ts";
import { notificationEffect } from "./notifications.ts";
import type { CodexProcess } from "./transport.ts";
import { newTurn, type Turn } from "./turn.ts";

/** Codex settings every conversation gets, as the recordings show them. */
const THREAD_CONFIG = {
  "tools.update_plan.enabled": true,
  // Gives slow-starting tool servers time before the first model request.
  mcp_optional_startup_grace_ms: 10_000,
  "features.concurrent_reasoning_summaries": true,
};

export class CodexSession implements AgentSession {
  readonly #process: CodexProcess;
  readonly #input: OpenSessionInput;
  readonly #rpc: Rpc;
  readonly #listeners = new Set<(event: AgentEvent) => void>();
  readonly #open = new OpenWork();
  readonly #asks = new OpenAsks();
  readonly #secrets: Secrets;
  readonly #endedTurns = new Set<string>();
  #state: SessionEvent = { type: "session", status: "starting" };
  #threadId: string | null = null;
  #turn: Turn | null = null;
  #limits: RateLimitSnapshot | null = null;

  constructor(process: CodexProcess, input: OpenSessionInput, clock?: Clock) {
    this.#process = process;
    this.#input = input;
    this.#secrets = new Secrets([input.toolServer?.bearerToken, ...(input.secrets ?? [])]);
    this.#rpc = new Rpc(
      process.transport,
      {
        notification: (method, params) => this.#onNotification(method, params),
        request: (id, method, params) => this.#onRequest(id, method, params),
        exit: (exit) => this.#onExit(exit),
      },
      clock,
    );
  }

  /** Codex's notifications that could not be handled and were dropped. */
  get dropped(): number {
    return this.#rpc.dropped;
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
      let resumed: ThreadStartResponse | null = null;
      if (resumeSessionId) {
        resumed = await this.#rpc
          .request<ThreadStartResponse>("thread/resume", {
            ...params,
            threadId: resumeSessionId,
            excludeTurns: true,
          })
          .catch((error: unknown) => {
            if (conversationGone(error)) return null;
            throw error;
          });
      }
      const { thread } =
        resumed ?? (await this.#rpc.request<ThreadStartResponse>("thread/start", params));
      this.#threadId = thread.id;
      const gone = resumeSessionId && !resumed ? { conversationGone: true as const } : {};
      this.#emit({ type: "session", status: "ready", agentSessionId: thread.id, ...gone });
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
      const { message } = this.#error(error);
      const failure: TurnFailure =
        error instanceof NoAnswerError
          ? { kind: "no_answer", step: error.step, message }
          : { kind: "other", message };
      this.#end(turn, { failure });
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
    const { event, reply } = this.#asks.answer(input.requestId, input.answer);
    this.#emit(event);
    if (reply) this.#rpc.respond(reply.id, reply.result);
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
      endedTurns: this.#endedTurns,
      hide: (text) => this.#secrets.text(text),
    });
    if (!effect) return;
    if (effect.limits) this.#limits = mergeLimits(this.#limits, effect.limits);
    const turn = this.#turn;
    if (effect.resolvedRequest !== undefined) {
      for (const event of this.#asks.dismiss(effect.resolvedRequest)) this.#emit(event);
    }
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
    for (const event of this.#asks.add(rpcId, ask, turn)) this.#emit(event);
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
    if (turn.codexId) this.#endedTurns.add(turn.codexId);
    turn.forget();
    this.#asks.forget(turn);
    for (const event of this.#open.settle(turn.id)) this.#emit(event);
    this.#emit(
      "failure" in ending
        ? { type: "turn_ended", turnId: turn.id, outcome: "failed", failure: ending.failure }
        : { type: "turn_ended", turnId: turn.id, outcome: ending.outcome },
    );
  }

  /** An error for the caller, without a secret. A missed deadline keeps its kind and step. */
  #error(error: unknown): Error {
    if (error instanceof NoAnswerError) return error;
    const message = error instanceof Error ? error.message : String(error);
    return new Error(this.#secrets.text(message));
  }

  /** Nothing follows the session's closed event, and no event shows a secret, even in part. */
  #emit(event: AgentEvent) {
    if (this.#state.status === "closed") return;
    let shown = this.#secrets.value(event);
    if (shown.type === "message" && shown.streaming) {
      shown = { ...shown, text: this.#secrets.streamed(shown.text) };
    }
    this.#open.track(shown);
    if (shown.type === "session") this.#state = shown;
    for (const listener of [...this.#listeners]) listener(shown);
  }
}

/** Codex's answer when the conversation to resume no longer exists. */
function conversationGone(error: unknown): boolean {
  return (
    error instanceof RpcError &&
    error.code === -32600 &&
    /^thread not found|no rollout found/i.test(error.message)
  );
}

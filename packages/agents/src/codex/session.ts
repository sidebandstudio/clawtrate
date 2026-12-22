// One conversation with Codex over one `codex app-server` process.

import type {
  AgentEvent,
  AgentSession,
  LimitWindow,
  OpenSessionInput,
  RequestAnswer,
  SessionEvent,
  SteerInput,
  TurnFailure,
  TurnInput,
} from "../adapter.ts";
import { MAX_SUBSCRIPTION_WINDOWS, refusalNow, UNHEARD_NOTICES } from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { forConversation } from "../context.ts";
import { OpenWork } from "../settle.ts";
import { programEndedWords, type ProgramExit } from "../transport.ts";
import { OpenAsks } from "./asks.ts";
import { openConversation } from "./conversation.ts";
import { codexLimits, DEFAULT_QUOTA, mergeLimits, refusedChoice, turnFailure } from "./failure.ts";
import { turnInput } from "./items.ts";
import { codexTurnChoice } from "./models.ts";
import { permissionPolicy } from "./permissions.ts";
import type { RateLimitSnapshot } from "./protocol/v2/RateLimitSnapshot.ts";
import type { TurnStartResponse } from "./protocol/v2/TurnStartResponse.ts";
import { APPROVE_TOOL_CALL, describeAsk, engineToolCall, ownSettingsRefusal } from "./requests.ts";
import { handshake, NoAnswerError, Rpc, type RpcId } from "./rpc.ts";
import { Secrets } from "./scrub.ts";
import { engineRefusal, engineServer, runsWithNoCard, type EngineServer } from "../engine-tools.ts";
import { OwnSettings } from "../settings-files.ts";
import { notificationEffect } from "./notifications.ts";
import type { CodexProcess } from "./transport.ts";
import { newTurn, type Turn } from "./turn.ts";

export class CodexSession implements AgentSession {
  readonly #process: CodexProcess;
  readonly #input: OpenSessionInput;
  readonly #rpc: Rpc;
  readonly #listeners = new Set<(event: AgentEvent) => void>();
  readonly #open = new OpenWork();
  readonly #asks = new OpenAsks();
  readonly #secrets: Secrets;
  /** The bot's own settings files, looked up when asking: again at each turn's start. */
  readonly #own: OwnSettings | undefined;
  /** The engine's own tool server, when the session was given one. */
  readonly #engine: EngineServer | undefined;
  /** The engine's receipts are given back on its done calls. */
  readonly #receipts: boolean;
  readonly #endedTurns = new Set<string>();
  #state: SessionEvent = { type: "session", status: "starting" };
  #threadId: string | null = null;
  /** The conversation went on from the one it was asked to resume, not a new one. */
  #resumed = false;
  #turn: Turn | null = null;
  /**
   * The program's snapshot of each quota by its `limitId`, for a refused turn, independent of the
   * readings shown in Usage. Each update is sparse, and folds only into its own quota's.
   */
  readonly #limits = new Map<string, RateLimitSnapshot>();
  /** A session can report several different quotas before anyone subscribes. */
  readonly #windows = new Map<string, LimitWindow>();
  /** The limits last reported, so an update that changes nothing reports nothing. */
  #shownLimits = "";
  readonly #toolServers = new Set<string>();
  /** Notices said before anyone listened, at most `UNHEARD_NOTICES`, for the first listener. */
  #unheard: AgentEvent[] = [];

  constructor(process: CodexProcess, input: OpenSessionInput, clock?: Clock, receipts = false) {
    this.#receipts = receipts;
    this.#process = process;
    this.#input = input;
    this.#secrets = new Secrets([input.toolServer?.bearerToken, ...(input.secrets ?? [])]);
    this.#own = input.permissionMode === "ask" ? new OwnSettings(input.cwd) : undefined;
    this.#engine = engineServer(input);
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
      const { threadId, gone, ran } = await openConversation(this.#rpc, this.#input);
      this.#threadId = threadId;
      this.#resumed = Boolean(this.#input.resumeSessionId) && !gone;
      const said = gone ? { conversationGone: true as const } : {};
      this.#emit({ type: "session", status: "ready", agentSessionId: threadId, ...said, ...ran });
    } catch (error) {
      await this.close();
      throw this.#error(error);
    }
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener);
    listener(this.#state);
    // What Codex has said of its limits so far, sent before anyone was listening included.
    const plan =
      this.#limits.get(DEFAULT_QUOTA)?.planType ??
      [...this.#limits.values()].find((quota) => quota.planType != null)?.planType;
    if (this.#windows.size > 0 || plan != null) {
      const windows = [...this.#windows.values()];
      listener({ type: "limits", limits: plan == null ? { windows } : { windows, plan } });
    }
    for (const notice of this.#unheard.splice(0)) listener(notice);
    // Codex names its tool servers as the conversation starts, before anyone listens.
    if (this.#toolServers.size > 0) listener(this.#toolsEvent());
    return () => this.#listeners.delete(listener);
  }

  async startTurn(input: TurnInput): Promise<void> {
    if (this.#state.status !== "ready" || !this.#threadId)
      throw new Error("the session is not ready");
    if (this.#turn) throw new Error(`turn ${this.#turn.id} is still running`);
    this.#input.beforeActing?.();
    const turn = newTurn(input.turnId);
    this.#turn = turn;
    // A command allowed in an earlier turn may have moved a link on the way to a listed place.
    this.#own?.refresh();
    const { cwd, model, effort, fast, permissionMode } = this.#input;
    const choice = input.choice ?? {
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      fast: fast === true,
    };
    try {
      const response = await this.#rpc.request<TurnStartResponse>("turn/start", {
        threadId: this.#threadId,
        input: turnInput(forConversation(input, this.#resumed)),
        cwd,
        ...permissionPolicy(permissionMode),
        approvalsReviewer: "user",
        summary: "auto",
        ...codexTurnChoice(choice),
      });
      turn.learn(response.turn.id);
      this.#announce(turn);
    } catch (error) {
      // When the process ended, its ending already ended the turn.
      const { message } = this.#error(error);
      const failure: TurnFailure =
        error instanceof NoAnswerError
          ? { kind: "no_answer", step: error.step, message }
          : refusedChoice(error)
            ? { kind: "model_refused", message }
            : { kind: "other", message };
      this.#end(turn, { failure });
    }
  }

  async steerTurn(input: SteerInput): Promise<void> {
    const turn = this.#turn;
    if (!turn) throw new Error("no turn is running");
    try {
      const expectedTurnId = await turn.known;
      this.#input.beforeActing?.();
      await this.#rpc.request("turn/steer", {
        threadId: this.#threadId,
        input: turnInput(input),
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
      // One Stop is sent however many are asked; each hears how it went.
      const earlier = turn.stopWanted;
      return new Promise((resolve, reject) => {
        turn.stopWanted = {
          resolve: () => (earlier?.resolve(), resolve()),
          reject: (error) => (earlier?.reject(error), reject(error)),
        };
      });
    }
    await this.#interrupt(turn);
  }

  async respond(input: {
    readonly requestId: string;
    readonly answer: RequestAnswer;
  }): Promise<void> {
    this.#input.beforeActing?.();
    const { event, reply } = this.#asks.answer(input.requestId, input.answer);
    if (reply) this.#rpc.respond(reply.id, reply.result);
    this.#emit(event);
  }

  async close(): Promise<void> {
    if (this.#state.status === "closed") return;
    if (this.#turn) this.#end(this.#turn, { outcome: "stopped" });
    this.#rpc.detach();
    this.#process.stop();
    this.#emit({ ...this.#state, status: "closed" });
  }

  /**
   * Reports the session's tool servers, as `mcp__<server>`, once more each time Codex names a new
   * one starting: it names no tools of theirs, and its own are not named at all.
   */
  #toolServerSeen(params: unknown) {
    const { name, threadId } = (params ?? {}) as { name?: unknown; threadId?: unknown };
    if (typeof threadId === "string" && this.#threadId !== null && threadId !== this.#threadId)
      return;
    if (typeof name !== "string" || name === "" || name === this.#engine?.name) return;
    if (this.#toolServers.has(name)) return;
    this.#toolServers.add(name);
    if (this.#listeners.size > 0) this.#emit(this.#toolsEvent());
  }

  #toolsEvent(): AgentEvent {
    return { type: "tools", tools: [...this.#toolServers].map((each) => `mcp__${each}`) };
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
    if (method === "mcpServer/startupStatus/updated") this.#toolServerSeen(params);
    const effect = notificationEffect(method, params, {
      threadId: this.#threadId,
      turn: this.#turn,
      endedTurns: this.#endedTurns,
      hide: (text) => this.#secrets.text(text),
      engineServer: this.#engine?.name,
      receipts: this.#receipts,
    });
    if (!effect) return;
    if (effect.limits) {
      const quota = effect.limits.limitId || DEFAULT_QUOTA;
      this.#limits.set(quota, mergeLimits(this.#limits.get(quota) ?? null, effect.limits));
      // What this update said, and nothing it left out: the engine keeps the rest.
      const limits = codexLimits(effect.limits);
      const shown = JSON.stringify(limits);
      if (limits && shown !== this.#shownLimits) {
        this.#shownLimits = shown;
        for (const window of limits.windows) {
          if (this.#windows.size < MAX_SUBSCRIPTION_WINDOWS || this.#windows.has(window.id)) {
            this.#windows.set(window.id, window);
          }
        }
        this.#emit({ type: "limits", limits });
      }
    }
    for (const event of effect.notices ?? []) this.#emit(event);
    const turn = this.#turn;
    if (effect.resolvedRequest !== undefined) {
      for (const event of this.#asks.dismiss(effect.resolvedRequest)) this.#emit(event);
    }
    if (!turn) return;
    if (effect.started) this.#announce(turn);
    for (const event of effect.events ?? []) this.#emit(event);
    const wanted = effect.started ? turn.stopWanted : undefined;
    if (wanted !== undefined) {
      turn.stopWanted = undefined;
      // After the frames that arrived with the start signal.
      void Promise.resolve()
        .then(() => this.#interrupt(turn))
        .then(wanted.resolve, wanted.reject);
    }
    if (effect.ended) {
      const { status, error } = effect.ended;
      if (status === "completed") this.#end(turn, { outcome: "finished" });
      else if (status === "interrupted") this.#end(turn, { outcome: "stopped" });
      else
        this.#end(turn, {
          failure: turnFailure(error ?? turn.lastError, [...this.#limits.values()]),
        });
    }
  }

  /** Says the turn started, once, when Codex first has it: never before, so a start it refused never shows as one. */
  #announce(turn: Turn) {
    if (turn.announced || this.#turn !== turn) return;
    turn.announced = true;
    this.#emit({ type: "turn_started", turnId: turn.id });
  }

  #onRequest(rpcId: RpcId, method: string, params: unknown) {
    const own = this.#own;
    const changed = (itemId: string) => this.#turn?.changes.get(itemId);
    const ask = describeAsk(method, params, own, this.#engine, undefined, changed);
    if (!ask) return this.#rpc.respondError(rpcId, -32601, `${method} is not supported`);
    const turn = this.#turn;
    const elsewhere = ask.codexTurnId && turn?.codexId && ask.codexTurnId !== turn.codexId;
    // Nobody can answer a request outside the running turn, so it is declined at once.
    if (!turn || elsewhere) return this.#rpc.respond(rpcId, ask.reply(ask.parts.map(() => null)));
    // In ask, a change to the bot's own settings files is refused before the person sees it.
    const refused =
      own === undefined
        ? undefined
        : ownSettingsRefusal(method, params, own, this.#input.cwd, (id) => turn.changes.get(id));
    if (refused !== undefined) return this.#rpc.respond(rpcId, refused);
    // In ask, the engine's own tools that reach only the person or the bot run with no card; a
    // turn's tasks of its own past the first ask, saying which one each is.
    const call = own === undefined ? undefined : engineToolCall(method, params, this.#engine?.name);
    const count = call?.tool === "start_task" ? ++turn.startedTasks : undefined;
    if (call !== undefined && runsWithNoCard(call.tool, count)) {
      const result = refusalNow(this.#input) === undefined ? APPROVE_TOOL_CALL : ask.reply([null]);
      return this.#rpc.respond(rpcId, result);
    }
    // A call the engine would refuse anyway is declined before the person is asked. Codex's reply
    // carries no words, so the bot is told only that it was declined.
    if (call !== undefined && engineRefusal(this.#engine!, call.tool, call.input) !== undefined) {
      return this.#rpc.respond(rpcId, ask.reply([null]));
    }
    const shown =
      count === undefined ? ask : describeAsk(method, params, own, this.#engine, count, changed);
    for (const event of this.#asks.add(rpcId, shown ?? ask, turn)) this.#emit(event);
  }

  #onExit(exit: ProgramExit) {
    if (this.#state.status === "closed") return;
    if (this.#turn) {
      const message = exit.status === "success" ? undefined : programEndedWords("Codex", exit);
      const failure: TurnFailure = { kind: "process_ended", ...(message ? { message } : {}) };
      this.#end(this.#turn, { failure });
    }
    this.#rpc.detach();
    this.#emit({ ...this.#state, status: "closed" });
  }

  #end(turn: Turn, ending: { outcome: "finished" | "stopped" } | { failure: TurnFailure }) {
    if (this.#turn !== turn) return;
    this.#turn = null;
    // Ended before Codex had it: nothing is left running to stop.
    turn.stopWanted?.resolve();
    turn.stopWanted = undefined;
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
    let shown: AgentEvent;
    if (event.type === "message" && event.streaming) {
      const key = `${event.turnId}\0${event.id}`;
      const text = this.#secrets.streamedFor(key, event.text);
      const turnId = this.#secrets.text(event.turnId);
      const id = this.#secrets.text(event.id);
      shown =
        text === event.text && turnId === event.turnId && id === event.id
          ? event
          : { ...event, turnId, id, text };
    } else {
      if (event.type === "message") this.#secrets.endStream(`${event.turnId}\0${event.id}`);
      shown = this.#secrets.value(event);
    }
    this.#open.track(shown);
    if (shown.type === "session") this.#state = shown;
    if (shown.type === "notice" && this.#listeners.size === 0) {
      if (this.#unheard.length < UNHEARD_NOTICES) this.#unheard.push(shown);
      return;
    }
    for (const listener of [...this.#listeners]) listener(shown);
  }
}

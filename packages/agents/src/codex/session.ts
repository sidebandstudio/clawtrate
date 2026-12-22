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
import {
  MAX_SUBSCRIPTION_WINDOWS,
  refusalNow,
  STOP_TASKS_WAIT_MS,
  UNHEARD_NOTICES,
} from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { forConversation } from "../context.ts";
import { OpenWork } from "../settle.ts";
import { programEndedWords, type ProgramExit } from "../transport.ts";
import { OpenAsks } from "./asks.ts";
import type {
  ThreadBackgroundTerminal,
  ThreadBackgroundTerminalsListParams,
  ThreadBackgroundTerminalsListResponse,
  ThreadBackgroundTerminalsTerminateParams,
  ThreadBackgroundTerminalsTerminateResponse,
} from "./background-terminals.ts";
import { openConversation } from "./conversation.ts";
import { codexLimits, DEFAULT_QUOTA, mergeLimits, refusedChoice, turnFailure } from "./failure.ts";
import { turnInput } from "./items.ts";
import { codexTurnChoice } from "./models.ts";
import { permissionPolicy } from "./permissions.ts";
import type { RateLimitSnapshot } from "./protocol/v2/RateLimitSnapshot.ts";
import type { TurnInterruptParams } from "./protocol/v2/TurnInterruptParams.ts";
import type { TurnStartResponse } from "./protocol/v2/TurnStartResponse.ts";
import {
  APPROVE_TOOL_CALL,
  type CodexAsk,
  describeAsk,
  engineToolCall,
  ownSettingsRefusal,
} from "./requests.ts";
import { handshake, NoAnswerError, Rpc, SYSTEM_CLOCK, type RpcId } from "./rpc.ts";
import { Secrets } from "./scrub.ts";
import {
  engineServer,
  OWN_TASK_TOOLS,
  ownServer,
  runsWithNoCard,
  type EngineServer,
} from "../engine-tools.ts";
import {
  canTurnOff,
  deniedWords,
  isAboutServer,
  notHeldLine,
  RulesNotHeldError,
  serverForm,
} from "../rules.ts";
import { OwnSettings } from "../settings-files.ts";
import { notificationEffect, type ConversationUsed } from "./notifications.ts";
import type { CodexProcess } from "./transport.ts";
import { newTurn, type Ending, type Turn } from "./turn.ts";

/** Whether a command started during an earlier turn than `turn`; one not known to did not. */
const earlier = (turn: Turn, startedIn: string | null | undefined): boolean =>
  typeof startedIn === "string" && startedIn !== turn.id;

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
  /**
   * The bot's turn that was running when each command started, null when none was: by the thread it
   * runs in, the conversation's or a helper's, then by its item. Let go once the command has ended.
   */
  readonly #commands = new Map<string, Map<string, string | null>>();
  /** The turn each of the bot's helpers is running, by the helper's own thread. */
  readonly #helpers = new Map<string, string>();
  readonly #clock: Clock;
  readonly #used: ConversationUsed = {};
  #state: SessionEvent = { type: "session", status: "starting" };
  #threadId: string | null = null;
  /** The conversation went on from the one it was asked to resume, not a new one. */
  #resumed = false;
  #turn: Turn | null = null;
  /** The turn that ended last: a helper that starts after its Stop, before the next turn, ends too. */
  #lastTurn: Turn | null = null;
  /**
   * The program's snapshot of each quota by its `limitId`, for a refused turn, independent of the
   * readings shown in Usage. Each update is sparse, and folds only into its own quota's.
   */
  readonly #limits = new Map<string, RateLimitSnapshot>();
  /** A session can report several different quotas before anyone subscribes. */
  readonly #windows = new Map<string, LimitWindow>();
  /** The limits last reported, so an update that changes nothing reports nothing. */
  #shownLimits = "";
  /** The tool servers Codex has named, and those the bot's rules turned off, by their own names. */
  readonly #toolServers = new Set<string>();
  /** The person's own servers, which a rule can turn off; undefined until they are read. */
  #ownServers: readonly string[] | undefined;
  #readingServers = false;
  #toolsReported = false;
  /** Codex started a tool server the bot's rules deny. */
  #notHeld: RulesNotHeldError | undefined;
  /** Notices said before anyone listened, at most `UNHEARD_NOTICES`, for the first listener. */
  #unheard: AgentEvent[] = [];

  constructor(
    process: CodexProcess,
    input: OpenSessionInput,
    clock: Clock = SYSTEM_CLOCK,
    receipts = false,
    ownServers?: readonly string[],
  ) {
    this.#clock = clock;
    this.#receipts = receipts;
    this.#process = process;
    this.#input = input;
    this.#secrets = new Secrets([input.toolServer?.bearerToken, ...(input.secrets ?? [])]);
    this.#own =
      input.workSettings ??
      (input.permissionMode === "ask" ? new OwnSettings(input.cwd) : undefined);
    this.#engine = engineServer(input);
    this.#ownServers = ownServers;
    // A server the rules turn off is not named, and stays one a rule can name.
    for (const name of ownServers ?? [])
      if (this.#ruleAbout(name) !== undefined) this.#toolServers.add(name);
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
      if (this.#notHeld) throw this.#notHeld;
      this.#threadId = threadId;
      this.#resumed = Boolean(this.#input.resumeSessionId) && !gone;
      const said = gone ? { conversationGone: true as const } : {};
      this.#emit({ type: "session", status: "ready", agentSessionId: threadId, ...said, ...ran });
    } catch (error) {
      await this.close();
      throw this.#notHeld ?? this.#error(error);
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
    const tools = this.#toolServers.size > 0 ? this.#toolsEvent() : undefined;
    if (tools !== undefined) listener(tools);
    return () => this.#listeners.delete(listener);
  }

  async startTurn(input: TurnInput): Promise<void> {
    if (this.#notHeld) throw this.#notHeld;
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

  /**
   * Ends the turn, every helper's turn and the commands of either that started during this turn.
   * Once the turn is over, whatever Codex has not answered for `STOP_TASKS_WAIT_MS` after the Stop
   * goes with its program. One that never says the turn is over is the engine's to close.
   */
  async interruptTurn(): Promise<void> {
    const turn = this.#turn;
    if (!turn) return;
    if (!turn.stopping) {
      turn.stopping = true;
      void this.#clock.sleep(STOP_TASKS_WAIT_MS).then(() => {
        turn.late = true;
        this.#settle(turn);
      });
    }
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
    await this.#stop(turn);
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
   * one starting: it names no tools of theirs, and its own are not named at all. One that is turned
   * off is never named, so one the bot's rules deny is one they don't hold: nothing goes on.
   */
  #toolServerSeen(params: unknown) {
    const { name, threadId } = (params ?? {}) as { name?: unknown; threadId?: unknown };
    if (typeof name !== "string" || name === "") return;
    const pattern = this.#ruleAbout(name);
    if (pattern !== undefined) return this.#ruleNotHeld(pattern, name);
    if (typeof threadId === "string" && this.#threadId !== null && threadId !== this.#threadId)
      return;
    if (name === this.#engine?.name || this.#toolServers.has(name)) return;
    this.#toolServers.add(name);
    if (this.#ownServers === undefined) void this.#readServers();
    else this.#reportTools();
  }

  /** The bot's rule about the tool server `name`, or none. */
  #ruleAbout(name: string): string | undefined {
    return this.#input.rules?.deny.find((pattern) => isAboutServer(pattern, name));
  }

  /** Ends the running turn, if any, and the session; one still opening, or a turn's start, fails. */
  #ruleNotHeld(pattern: string, name: string) {
    this.#notHeld ??= new RulesNotHeldError(notHeldLine("Codex", [deniedWords(pattern)]), [
      pattern,
    ]);
    this.#toolServers.add(name);
    this.#reportTools();
    const { message } = this.#notHeld;
    if (this.#turn)
      this.#end(this.#turn, { failure: { kind: "other", rulesNotHeld: true, message } });
    void this.close();
  }

  /** Asks Codex, once, for the person's own servers. When it doesn't say, none is reported. */
  async #readServers() {
    if (this.#readingServers) return;
    this.#readingServers = true;
    const answer = await this.#rpc
      .request<{ config?: { mcp_servers?: unknown } } | null>("config/read", {
        cwd: this.#input.cwd,
        includeLayers: false,
      })
      .catch(() => undefined);
    const servers = answer?.config?.mcp_servers;
    if (typeof servers !== "object" || servers === null) return;
    this.#ownServers = Object.keys(servers);
    this.#reportTools();
  }

  #reportTools() {
    const event = this.#toolsEvent();
    if (event !== undefined && this.#listeners.size > 0) this.#emit(event);
  }

  /** What a rule can take away and what it can't, once it is known which are the person's own. */
  #toolsEvent(): AgentEvent | undefined {
    const own = this.#ownServers;
    if (own === undefined) return undefined;
    this.#toolsReported = true;
    const denied = this.#notHeld?.unheld ?? [];
    const seen = [...this.#toolServers];
    const holds = (name: string) =>
      own.includes(name) &&
      canTurnOff(name, seen) &&
      !denied.some((pattern) => isAboutServer(pattern, name));
    return {
      type: "tools",
      tools: seen.filter(holds).map((name) => `mcp__${name}`),
      unheld: [...new Set(seen.filter((name) => !holds(name)).map(serverForm))],
    };
  }

  #stop(turn: Turn): Promise<void> {
    return (turn.stop ??= this.#endWork(turn));
  }

  async #endWork(turn: Turn): Promise<void> {
    turn.waiting += 1;
    const answered = this.#interrupt(this.#threadId!, turn.codexId!).then(
      () => undefined,
      (error: unknown) => this.#error(error),
    );
    for (const [threadId, turnId] of this.#helpers) void this.#endHelper(turn, threadId, turnId);
    // A helper that ended by itself may have left a command running too.
    for (const [threadId, commands] of this.#commands) {
      if (threadId === this.#threadId || this.#helpers.has(threadId)) continue;
      if ([...commands.values()].some((startedIn) => !earlier(turn, startedIn)))
        void this.#endHelper(turn, threadId);
    }
    const refused = await answered;
    // Codex answers once the turn is over, so no command of it can start after this. It refuses
    // when the turn had just ended by itself: what that left running still ends.
    const over = refused === undefined || turn.over !== undefined;
    if (over && this.#turn === turn) await this.#endCommands(turn, this.#threadId!);
    turn.waiting -= 1;
    this.#settle(turn);
    // Refused as the turn had ended by itself, the Stop has nothing left to say.
    if (refused && !turn.over) throw refused;
  }

  #interrupt(threadId: string, turnId: string): Promise<unknown> {
    const params: TurnInterruptParams = { threadId, turnId };
    return this.#rpc.request("turn/interrupt", params);
  }

  /** Ends a helper's running turn, when it has one, then its commands. */
  async #endHelper(turn: Turn, threadId: string, turnId?: string): Promise<void> {
    turn.waiting += 1;
    // Refused, its turn has ended already.
    if (turnId !== undefined) await this.#interrupt(threadId, turnId).catch(() => {});
    await this.#endCommands(turn, threadId);
    turn.waiting -= 1;
    this.#settle(turn);
  }

  /**
   * Ends each command Codex still runs in a thread, by Codex's own ids, but one that started during
   * an earlier turn of the bot's. One never seen starting is ended. An older Codex refuses the list,
   * and nothing more is asked.
   */
  async #endCommands(turn: Turn, threadId: string): Promise<void> {
    const running: ThreadBackgroundTerminal[] = [];
    try {
      let cursor: string | null = null;
      do {
        const params: ThreadBackgroundTerminalsListParams = { threadId, cursor };
        const page: ThreadBackgroundTerminalsListResponse =
          await this.#rpc.request<ThreadBackgroundTerminalsListResponse>(
            "thread/backgroundTerminals/list",
            params,
          );
        running.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor);
    } catch {
      // What was listed before it still ends.
    }
    const started = this.#commands.get(threadId);
    await Promise.allSettled(
      running
        .filter(({ itemId }) => !earlier(turn, started?.get(itemId)))
        .map(({ processId }) => {
          const params: ThreadBackgroundTerminalsTerminateParams = { threadId, processId };
          return this.#rpc.request<ThreadBackgroundTerminalsTerminateResponse>(
            "thread/backgroundTerminals/terminate",
            params,
          );
        }),
    );
  }

  /**
   * The turn ends once Codex has said it is over and answered for all a Stop asked; or, said over
   * but not all answered past `STOP_TASKS_WAIT_MS`, by ending the program.
   */
  #settle(turn: Turn) {
    if (this.#turn !== turn || !turn.over) return;
    if (turn.waiting === 0) this.#end(turn, turn.over);
    else if (turn.late) void this.close();
  }

  /**
   * Keeps during which of the bot's turns each command started, and which turn each helper runs. A
   * thread other than the conversation's is a helper's: Codex tells this connection of no others.
   */
  #follow(method: string, params: unknown) {
    const { threadId, turn, item } = (params ?? {}) as {
      threadId?: unknown;
      turn?: { id?: unknown };
      item?: { type?: unknown; id?: unknown };
    };
    if (typeof threadId !== "string" || this.#threadId === null) return;
    if (item?.type === "commandExecution") {
      const id = String(item.id);
      const commands = this.#commands.get(threadId) ?? new Map<string, string | null>();
      if (method === "item/started") {
        this.#commands.set(threadId, commands.set(id, this.#turn?.id ?? null));
      } else if (method === "item/completed" && commands.delete(id) && commands.size === 0) {
        this.#commands.delete(threadId);
      }
      return;
    }
    if (threadId === this.#threadId || typeof turn?.id !== "string") return;
    if (method === "turn/started") {
      this.#helpers.set(threadId, turn.id);
      // Started while the Stop is under way, or after it and before the next turn: it ends too.
      const stopped = this.#turn ?? this.#lastTurn;
      if (stopped?.stop) void this.#endHelper(stopped, threadId, turn.id);
    } else if (method === "turn/completed" && this.#helpers.get(threadId) === turn.id) {
      this.#helpers.delete(threadId);
    }
  }

  #onNotification(method: string, params: unknown) {
    if (method === "mcpServer/startupStatus/updated") this.#toolServerSeen(params);
    this.#follow(method, params);
    const effect = notificationEffect(method, params, {
      threadId: this.#threadId,
      turn: this.#turn,
      endedTurns: this.#endedTurns,
      hide: (text) => this.#secrets.text(text),
      engineServer: this.#engine?.name,
      receipts: this.#receipts,
      used: this.#used,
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
      // After the frames that arrived with the start signal; the turn's end, should it be one of
      // them, waits for the Stop.
      turn.waiting += 1;
      void Promise.resolve()
        .then(() => {
          turn.waiting -= 1;
          return this.#stop(turn);
        })
        .then(wanted.resolve, wanted.reject);
    }
    if (effect.ended) {
      const { status, error } = effect.ended;
      const ending: Ending =
        status === "completed"
          ? { outcome: "finished" }
          : status === "interrupted"
            ? { outcome: "stopped" }
            : {
                failure: turnFailure(
                  error ?? turn.lastError,
                  [...this.#limits.values()],
                  turn.acted,
                ),
              };
      turn.over = ending;
      this.#settle(turn);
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
    const engine = ownServer(this.#engine);
    const ask = describeAsk(method, params, own, engine, changed);
    if (!ask) return this.#rpc.respondError(rpcId, -32601, `${method} is not supported`);
    const turn = this.#turn;
    const elsewhere = ask.codexTurnId && turn?.codexId && ask.codexTurnId !== turn.codexId;
    const { threadId } = (params ?? {}) as { threadId?: unknown };
    const helper = typeof threadId === "string" && threadId !== this.#threadId;
    // Nobody can answer a request outside the running turn, a helper's included, or one of a turn
    // being stopped, so it is declined at once.
    if (!turn || turn.stopping || elsewhere || helper)
      return this.#rpc.respond(rpcId, ask.reply(ask.parts.map(() => null)));
    // The machine's settings and, in ask, the bot's own files are protected before a card appears.
    const refusal = () =>
      own === undefined
        ? undefined
        : ownSettingsRefusal(method, params, own, this.#input.cwd, (id) => turn.changes.get(id));
    const refused = refusal();
    if (refused !== undefined) return this.#rpc.respond(rpcId, refused);
    // In ask, the engine's own tools that reach only the person or the bot run with no card, and so
    // does each one the engine asks about itself, as the call comes to it; else a turn's tasks of
    // its own past the first ask.
    const call =
      this.#input.permissionMode === "ask"
        ? engineToolCall(method, params, engine?.name)
        : undefined;
    const count =
      call !== undefined && OWN_TASK_TOOLS.has(call.tool) ? ++turn.startedTasks : undefined;
    if (
      call !== undefined &&
      (engine?.asks?.tools.includes(call.tool) || runsWithNoCard(call.tool, count))
    ) {
      const result = refusalNow(this.#input) === undefined ? APPROVE_TOOL_CALL : ask.reply([null]);
      return this.#rpc.respond(rpcId, result);
    }
    // A card can omit a move's destination or shorten a path. Check the original again at reply.
    const pending: CodexAsk = this.#input.workSettings
      ? { ...ask, reply: (answers) => refusal() ?? ask.reply(answers) }
      : ask;
    for (const event of this.#asks.add(rpcId, pending, turn)) this.#emit(event);
  }

  #onExit(exit: ProgramExit) {
    if (this.#state.status === "closed") return;
    if (this.#turn) {
      const message = exit.status === "success" ? undefined : programEndedWords("Codex", exit);
      const failure: TurnFailure = { kind: "process_ended", ...(message ? { message } : {}) };
      // Codex may have said how it ended already, with only a Stop's answers to come.
      this.#end(this.#turn, this.#turn.over ?? { failure });
    }
    this.#rpc.detach();
    this.#emit({ ...this.#state, status: "closed" });
  }

  #end(turn: Turn, ending: Ending) {
    if (this.#turn !== turn) return;
    this.#turn = null;
    this.#lastTurn = turn;
    // Ended before Codex had it: nothing is left running to stop.
    turn.stopWanted?.resolve();
    turn.stopWanted = undefined;
    if (turn.codexId) this.#endedTurns.add(turn.codexId);
    turn.forget();
    this.#asks.forget(turn);
    // Codex named no server at all: a list kept from before is out of date.
    if ("outcome" in ending && !this.#toolsReported) this.#reportTools();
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

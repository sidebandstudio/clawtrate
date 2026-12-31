// One conversation with Codex over one `codex app-server` process.

import { randomUUID } from "node:crypto";
import type {
  AgentEvent,
  AgentSession,
  LateAnswer,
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
  UnansweredError,
  UNHEARD_NOTICES,
} from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { forConversation } from "../context.ts";
import { CantAskEveryTimeError, ProgramNeedsError, RulesNotTakenError } from "../find.ts";
import { STOP_KILL_MS } from "../name.ts";
import { OpenWork } from "../settle.ts";
import { ProgramEndedError, programEndedWords, type ProgramExit } from "../transport.ts";
import { UntriedVersionError } from "../tried.ts";
import {
  allowedAbove,
  AskPlanError,
  CODEX_ASKS_FROM,
  type ConfigLayers,
  holdsAsking,
  hooksNotTaken,
  letsToolsRun,
  type ListedHook,
  nextPlan,
  samePlan,
  serversIn,
} from "./ask-plan.ts";
import type { Asking, HookAnswer, HookAsk } from "./asking.ts";
import { OpenAsks } from "./asks.ts";
import type {
  ThreadBackgroundTerminal,
  ThreadBackgroundTerminalsListParams,
  ThreadBackgroundTerminalsListResponse,
  ThreadBackgroundTerminalsTerminateParams,
  ThreadBackgroundTerminalsTerminateResponse,
} from "./background-terminals.ts";
import { openConversation, TOOL_SERVERS_GRACE_MS } from "./conversation.ts";
import { codexLimits, DEFAULT_QUOTA, mergeLimits, refusedChoice, turnFailure } from "./failure.ts";
import { HOOK_SERVER_NAME } from "./hook-server.ts";
import { turnInput } from "./items.ts";
import { codexTurnChoice } from "./models.ts";
import { permissionPolicy } from "./permissions.ts";
import type { RateLimitSnapshot } from "./protocol/v2/RateLimitSnapshot.ts";
import type { TurnInterruptParams } from "./protocol/v2/TurnInterruptParams.ts";
import type { TurnStartResponse } from "./protocol/v2/TurnStartResponse.ts";
import {
  APPROVE_TOOL_CALL,
  askThere,
  type CodexAsk,
  DECLINE,
  describeAsk,
  engineToolCall,
  ownSettingsRefusal,
} from "./requests.ts";
import {
  handshake,
  isFrom,
  NoAnswerError,
  refuseUntriedCodex,
  Rpc,
  RpcError,
  saysTools,
  SYSTEM_CLOCK,
  type RpcId,
} from "./rpc.ts";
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
  canTurnOffTool,
  deniedWords,
  heldByEngine,
  isAboutServer,
  isAboutTool,
  isRulePattern,
  isServerForm,
  notCheckedLine,
  notHeldLine,
  ruleKind,
  RulesNotHeldError,
  serverForm,
  toolOn,
  TOOLS_MAX,
} from "../rules.ts";
import { homeOf } from "../paths.ts";
import { OWN_SETTINGS_RULE, OwnSettings, WORK_SETTINGS_REFUSAL } from "../settings-files.ts";
import { notificationEffect, type ConversationUsed } from "./notifications.ts";
import { childEnded, type CodexProcess } from "./transport.ts";
import { newTurn, type Ending, type Turn } from "./turn.ts";

/** Whether a command started during an earlier turn than `turn`; one not known to did not. */
const earlier = (turn: Turn, startedIn: string | null | undefined): boolean =>
  typeof startedIn === "string" && startedIn !== turn.id;

/** How long `ended` waits for a program that was asked to stop: past when it is killed. */
const END_WAIT_MS = STOP_KILL_MS + 1_000;

/** What a run ends with once a command of the bot's started that never came through our hook. */
export const NOT_ASKED =
  "Codex took a step without checking with Clawtrate first, so this run was stopped.";

/** The answers a question of our own hook takes: each is for that one call. */
const ONCE: ReadonlySet<string> = new Set(["accept", DECLINE]);

/** The tools of the server `name` in an answer to `mcpServerStatus/list`; undefined when it doesn't say. */
function toolsIn(answer: unknown, name: string): string[] | undefined {
  const data = (answer as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return undefined;
  const { tools, toolsError } = data.find((server) => server?.name === name) ?? {};
  // Codex sends no tools with an error, which is not the same as having none.
  if (typeof tools !== "object" || tools === null || toolsError != null) return undefined;
  return Object.keys(tools);
}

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
  #provider: string | undefined;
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
  /** Those of them set up only in the bot's folder, whose settings a bot with rules runs without. */
  #folderServers: readonly string[] = [];
  #readingServers = false;
  #toolsReported = false;
  /**
   * Codex started a tool server the bot's rules deny, gave the bot a tool they deny, or ran a
   * command of a bot that asks without asking.
   */
  #notHeld: Error | undefined;
  /** What answers Codex's hooks, for a bot that asks before changes. */
  readonly #asking: Asking | undefined;
  #endedItself = false;
  /** Codex says of each message it takes which one it is. */
  #saysTaken = false;
  /** The questions our own hook has open, by the id each has instead of Codex's. */
  readonly #hookAsks = new Map<RpcId, (result: unknown) => void>();
  #hookAsked = 0;
  /** The servers Codex was started with tools of turned off by the bot's rules. */
  readonly #ruled: readonly string[];
  /** Those of them not known yet to have left the tools out, or not to have started. */
  readonly #unread: Set<string>;
  /** None is left in `#unread`, or the session has ended. */
  readonly #allRead = Promise.withResolvers<void>();
  /** What Codex is asked now about a server in `#ruled`. */
  readonly #reading = new Set<Promise<void>>();
  /** Why the session ended, once it has. */
  #over: Error | undefined;
  /** Whether Codex can be asked for a server's tools (`saysTools`). */
  #saysTools = false;
  /** Each server's tools, by their own names, once it has said them: none that is turned off. */
  readonly #tools = new Map<string, readonly string[]>();
  /** The servers named as starting that have not said their tools, or failed. */
  readonly #starting = new Set<string>();
  /** The one tool each of these rules means, by its own name, where the rule spells it another way. */
  readonly otherNames: { pattern: string; server: string; tool: string }[] = [];
  /** Notices said before anyone listened, at most `UNHEARD_NOTICES`, for the first listener. */
  #unheard: AgentEvent[] = [];

  constructor(
    process: CodexProcess,
    input: OpenSessionInput,
    clock: Clock = SYSTEM_CLOCK,
    receipts = false,
    ownServers?: readonly string[],
    ruledServers: readonly string[] = [],
    asking?: Asking,
  ) {
    this.#asking = asking;
    if (asking) {
      asking.ask = (question, gone) => this.#askFromHook(question, gone);
      process.onTrace?.((line) => asking.trace(line));
    }
    this.#clock = clock;
    this.#receipts = receipts;
    this.#process = process;
    this.#input = input;
    this.#secrets = new Secrets([input.toolServer?.bearerToken, ...(input.secrets ?? [])]);
    this.#own =
      input.workSettings ??
      (input.permissionMode === "ask"
        ? new OwnSettings(input.cwd, undefined, [], homeOf(input.env))
        : undefined);
    this.#engine = engineServer(input);
    this.#ownServers = ownServers;
    this.#ruled = ruledServers;
    this.#unread = new Set(ruledServers);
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

  /** The conversation's own id, once it is open. */
  get conversation(): string | undefined {
    return this.#threadId ?? undefined;
  }

  /** Codex's notifications that could not be handled and were dropped. */
  get dropped(): number {
    return this.#rpc.dropped;
  }

  /**
   * The handshake, then a new or resumed conversation. With a rule about one tool, it is ready once
   * the tool's server has started and Codex has said it leaves the tool out. One still starting is
   * waited for only as long as Codex's own first request waits, and is seen to as it starts. With a
   * Codex that can't be asked, the rule is not held, and no conversation starts.
   */
  async open(version: string): Promise<void> {
    try {
      const { userAgent } = (await handshake(this.#rpc, version)) ?? {};
      if (this.#input.permissionMode === "ask") refuseUntriedCodex(userAgent);
      if (this.#asking) await this.#setToAsk(this.#asking, userAgent);
      this.#saysTools = saysTools(userAgent);
      const unheld = this.#saysTools ? [] : this.#ruled.flatMap((name) => this.#toolRules(name));
      if (unheld.length > 0) {
        const line = notHeldLine("Codex", unheld.map(deniedWords));
        throw (this.#notHeld = new RulesNotHeldError(line, unheld));
      }
      const { threadId, gone, ran, provider } = await openConversation(this.#rpc, this.#input);
      this.#threadId = threadId;
      this.#provider = provider;
      if (this.#unread.size > 0 && !this.#notHeld)
        await Promise.race([
          this.#allRead.promise,
          this.#clock.sleep(TOOL_SERVERS_GRACE_MS).then(() => this.#answered()),
        ]);
      const over = this.#notHeld ?? this.#over;
      if (over) throw over;
      this.#resumed = Boolean(this.#input.resumeSessionId) && !gone;
      const said = gone ? { conversationGone: true as const } : {};
      this.#emit({ type: "session", status: "ready", agentSessionId: threadId, ...said, ...ran });
    } catch (error) {
      await this.close();
      // A pending request ends unanswered. One made after the exit fails before it goes out.
      if (
        !this.#notHeld &&
        this.#endedItself &&
        (error instanceof UnansweredError ||
          error instanceof ProgramEndedError ||
          error === this.#over)
      )
        throw new ProgramEndedError(this.#error(error).message);
      const kept =
        error instanceof AskPlanError ||
        error instanceof CantAskEveryTimeError ||
        error instanceof RulesNotTakenError;
      throw this.#notHeld ?? (kept ? error : this.#error(error));
    }
  }

  /**
   * Resolves once Codex has our hooks, on and trusted, and no setting that lets a tool run without
   * asking. Fails with `CantAskEveryTimeError` on a version without them, and with `AskPlanError` when
   * Codex has to be started with other settings.
   */
  async #setToAsk(asking: Asking, userAgent: unknown): Promise<void> {
    if (!isFrom(CODEX_ASKS_FROM, userAgent))
      throw new CantAskEveryTimeError(`Asking takes Codex ${CODEX_ASKS_FROM} or later`);
    const { plan, hooks, settings } = await this.#planNow(asking);
    if (!samePlan(plan, asking.plan)) throw new AskPlanError(plan);
    if (!holdsAsking(plan, hooks)) throw hooksNotTaken();
    if (letsToolsRun(settings)) throw allowedAbove();
    asking.settled([...serversIn(settings), ...(this.#engine ? [this.#engine.name] : [])]);
  }

  /** What a start of Codex that asks would be given, from the settings and hooks it has. */
  async #planNow(asking: Asking) {
    const { cwd } = this.#input;
    const [read, listed] = await Promise.all([
      this.#rpc.request<ConfigLayers | null>("config/read", { cwd, includeLayers: true }),
      this.#rpc.request<{ data?: { hooks?: ListedHook[] }[] } | null>("hooks/list", {
        cwds: [cwd],
      }),
    ]);
    const settings = read ?? {};
    const hooks = (listed?.data ?? []).flatMap((each) => each.hooks ?? []);
    return { settings, hooks, plan: nextPlan(asking.plan, settings, hooks) };
  }

  /** Whether Codex, as it was started, still asks: false once the person's settings need another start. */
  async stillAsks(): Promise<boolean> {
    if (!this.#asking || this.#state.status !== "ready") return true;
    const now = await this.#planNow(this.#asking).catch((error: unknown) => {
      // Their settings don't go together with those of its start.
      if (error instanceof RpcError) return undefined;
      throw error;
    });
    if (now === undefined) return false;
    const { plan, hooks, settings } = now;
    const same = samePlan(plan, this.#asking.plan);
    return same && holdsAsking(plan, hooks) && !letsToolsRun(settings);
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
    const named = this.#toolServers.size > 0 && this.#starting.size === 0;
    const tools = named ? this.#toolsEvent() : undefined;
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
    // Codex answers at once that it has the input, and says it took it as an item of its own under
    // this id.
    const id = randomUUID();
    // The item can come though the answer never does.
    const item = { came: false, ...Promise.withResolvers<LateAnswer>() };
    const taken = turn.untaken.wait(id, () => {
      item.came = true;
      item.resolve({ took: true });
      input.taken?.();
    });
    try {
      const expectedTurnId = await turn.known;
      this.#input.beforeActing?.();
      await this.#rpc.request("turn/steer", {
        threadId: this.#threadId,
        clientUserMessageId: id,
        input: turnInput(input),
        expectedTurnId,
      });
    } catch (error) {
      // Sent, and not answered: Codex may have it, and has it once its item came. Its own refusal,
      // or one never sent, is an error like any other.
      if (error instanceof NoAnswerError) {
        if (item.came) {
          input.written?.();
          return taken;
        }
        const answer = error.later.then(
          () =>
            taken.then(
              () => ({ took: true as const }),
              () => undefined,
            ),
          (late: unknown) =>
            late instanceof RpcError
              ? { took: false as const, why: this.#error(late).message }
              : undefined,
        );
        throw new UnansweredError(error.message, Promise.race([item.promise, answer]));
      }
      // Its program or its session ended first: the turn's end says whether Codex can have it, but
      // for one that finished before Codex said anything of this.
      const finished =
        turn.over !== undefined && "outcome" in turn.over && turn.over.outcome === "finished";
      if (error instanceof UnansweredError && !finished) return taken;
      const told = this.#error(error);
      throw error instanceof UnansweredError ? new UnansweredError(told.message) : told;
    }
    input.written?.();
    return taken;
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
  }): Promise<readonly string[]> {
    this.#input.beforeActing?.();
    const { event, given, reply } = this.#asks.answer(input.requestId, input.answer);
    if (reply?.result instanceof Promise) {
      const { id, result } = reply;
      const hook = this.#hookAsks.has(id);
      void result.then((said: unknown) => {
        // The call can have ended meanwhile, and a question of our hook's with it.
        if (this.#state.status === "closed" || (hook && !this.#hookAsks.has(id))) return;
        this.#reply(id, said);
      });
      this.#emit(event);
      return given;
    }
    if (reply) this.#reply(reply.id, reply.result);
    this.#emit(event);
    return given;
  }

  async close(): Promise<void> {
    if (this.#state.status === "closed") return;
    if (this.#turn) this.#end(this.#turn, { outcome: "stopped" });
    this.#overFor(new Error("the session is closed"));
    this.#rpc.detach();
    this.#asking?.close();
    this.#process.stop();
    this.#emit({ ...this.#state, status: "closed" });
  }

  /** Whether Codex ended by itself, not by `close`. */
  get endedItself(): boolean {
    return this.#endedItself;
  }

  /** Resolves once the program of a closed session has ended, or `END_WAIT_MS` later. */
  ended(): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#process.transport.onExit((exit) => {
      if (childEnded(exit)) resolve();
    });
    return Promise.race([promise, this.#clock.sleep(END_WAIT_MS)]);
  }

  /** The session has ended: one still opening waits for no server any more. */
  #overFor(error: Error) {
    this.#over ??= error;
    this.#allRead.resolve();
  }

  /** Resolves once Codex has answered for each server of `#ruled` that has started. */
  async #answered() {
    while (this.#reading.size > 0) await Promise.all(this.#reading);
  }

  /**
   * Reports the session's tool servers, as `mcp__<server>`, and their tools, as
   * `mcp__<server>__<tool>`: Codex names each server as it starts, and is asked for its tools once it
   * has. The report waits for every server that is starting, at most until the turn ends, and is made
   * again when one more is named. Codex's own tools are not named at all. A server that is turned off
   * is never named, so one the bot's rules deny is one they don't hold: nothing goes on.
   */
  #toolServerSeen(params: unknown) {
    const { name, threadId, status } = (params ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || name === "") return;
    if (this.#asking && name === HOOK_SERVER_NAME) {
      if (status === "failed") this.#endWith(hooksNotTaken(), { rulesLeft: true });
      return;
    }
    const isEngine = name === this.#engine?.name;
    const pattern =
      this.#ruleAbout(name) ??
      (isEngine || this.#ruled.includes(name) ? undefined : this.#toolRules(name)[0]);
    if (pattern !== undefined) return this.#ruleNotHeld(pattern, name);
    if (typeof threadId === "string" && this.#threadId !== null && threadId !== this.#threadId)
      return;
    if (isEngine) return;
    this.#toolServers.add(name);
    if (this.#ownServers === undefined) void this.#readServers();
    if (!this.#saysTools || status === "failed" || status === "cancelled")
      return this.#settled(name);
    this.#starting.add(name);
    // Asked only once it has started, so the answer waits for no server.
    if (status !== "ready") return;
    const read = this.#readTools(name, threadId ?? this.#threadId).finally(() =>
      this.#reading.delete(read),
    );
    if (this.#ruled.includes(name)) this.#reading.add(read);
  }

  /** The bot's rules about one tool of the tool server `name`. */
  #toolRules(name: string): string[] {
    return (this.#input.rules?.deny ?? []).filter(
      (pattern) => !heldByEngine(pattern) && toolOn(pattern, name) !== undefined,
    );
  }

  /** The server `name` has said its tools, or has none to say. */
  #settled(name: string) {
    this.#starting.delete(name);
    this.#unread.delete(name);
    if (this.#unread.size === 0) this.#allRead.resolve();
    if (this.#starting.size === 0) this.#reportTools();
  }

  /**
   * Asks Codex for the tools the server `name` gives the bot: what a rule can name, less the ones
   * turned off. One its rules deny is there only when Codex can't be held to the rule, or when the
   * rule spells its name another way. When Codex doesn't say, a server with such a rule stops the
   * run, and another's tools are not reported.
   */
  async #readTools(name: string, threadId: unknown) {
    const ruled = this.#ruled.includes(name) ? this.#toolRules(name) : [];
    const tools = await this.#rpc
      .request("mcpServerStatus/list", { threadId, serverName: name, detail: "toolsAndAuthOnly" })
      .then(
        (answer) => toolsIn(answer, name),
        () => undefined,
      );
    if (this.#state.status === "closed" || this.#notHeld) return;
    if (tools === undefined) {
      if (ruled.length === 0) return this.#settled(name);
      return this.#endWith(new RulesNotHeldError(notCheckedLine("Codex", ruled.map(deniedWords))));
    }
    this.#tools.set(name, tools);
    const given = ruled.map((pattern) => ({
      pattern,
      tools: tools.filter((tool) => isAboutTool(pattern, name, tool)),
    }));
    const alike = given.find((each) => each.tools.length > 1);
    const notHeld = alike ?? given.find((each) => each.tools.length > 0);
    if (notHeld === undefined) return this.#settled(name);
    if (alike === undefined)
      for (const { pattern, tools: named } of given)
        for (const tool of named) this.otherNames.push({ pattern, server: name, tool });
    this.#ruleNotHeld(notHeld.pattern, name);
  }

  /** The bot's rule about the tool server `name`, or none. */
  #ruleAbout(name: string): string | undefined {
    return this.#input.rules?.deny.find((pattern) => isAboutServer(pattern, name));
  }

  #ruleNotHeld(pattern: string, name: string) {
    this.#toolServers.add(name);
    this.#endWith(new RulesNotHeldError(notHeldLine("Codex", [deniedWords(pattern)]), [pattern]));
  }

  /** Ends the running turn, if any, and the session; one still opening, or a turn's start, fails. */
  #endWith(error: Error, mark?: { rulesLeft: true } | { notChecked: true }) {
    this.#notHeld ??= error;
    this.#reportTools();
    const { message } = this.#notHeld;
    const rules =
      this.#notHeld instanceof RulesNotHeldError ? { rulesNotHeld: true as const } : mark;
    if (this.#turn) this.#end(this.#turn, { failure: { kind: "other", ...rules, message } });
    void this.close();
  }

  /** Asks Codex, once, for the person's own servers. When it doesn't say, none is reported. */
  async #readServers() {
    if (this.#readingServers) return;
    this.#readingServers = true;
    const answer = await this.#rpc
      .request<{
        config?: { mcp_servers?: unknown };
        origins?: Record<string, { name?: { type?: string } } | null> | null;
      } | null>("config/read", {
        cwd: this.#input.cwd,
        includeLayers: false,
      })
      .catch(() => undefined);
    const servers = answer?.config?.mcp_servers;
    if (typeof servers !== "object" || servers === null) return;
    this.#ownServers = Object.keys(servers).filter((name) => name !== HOOK_SERVER_NAME);
    // The kind of file each setting comes from, by the setting's whole name.
    const origins = Object.entries(answer?.origins ?? {});
    this.#folderServers = this.#ownServers.filter((name) => {
      const its = origins.filter(([setting]) => setting.startsWith(`mcp_servers.${name}.`));
      return its.length > 0 && its.every(([, from]) => from?.name?.type === "project");
    });
    if (this.#starting.size === 0) this.#reportTools();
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
    const denied = this.#notHeld instanceof RulesNotHeldError ? this.#notHeld.unheld : [];
    const seen = [...this.#toolServers];
    const holds = (name: string) =>
      own.includes(name) &&
      canTurnOff(name, seen) &&
      !denied.some((pattern) => isAboutServer(pattern, name));
    const held = seen.filter(holds);
    // One a rule turns off is not named by its server, and stays one a rule can name.
    const withTools = held.filter((name) => !this.#folderServers.includes(name));
    const patterns = withTools.flatMap((name) => [
      ...(this.#tools.get(name) ?? []).map((tool) => `mcp__${name}__${tool}`),
      ...this.#toolRules(name)
        .filter((pattern) => !denied.includes(pattern))
        .map((pattern) => `mcp__${name}__${toolOn(pattern, name)}`),
    ]);
    // Two tools alike are both left out: a rule would mean either.
    const forms = Map.groupBy(new Set(patterns), serverForm);
    const isOne = (pattern: string) =>
      forms.get(serverForm(pattern))?.length === 1 &&
      !denied.some((each) => serverForm(each) === serverForm(pattern)) &&
      isRulePattern(pattern) &&
      held.some((name) => canTurnOffTool(pattern, name, seen));
    const unheldTools = [
      ...denied.filter((pattern) => ruleKind(pattern) === "tool").map(serverForm),
      ...[...forms].flatMap(([form, alike]) => (alike.length > 1 ? [form] : [])),
    ]
      .filter(isServerForm)
      .slice(0, TOOLS_MAX);
    return {
      type: "tools",
      // The servers first, so many tools leave none of them out.
      tools: [...held.map((name) => `mcp__${name}`), ...new Set(patterns.filter(isOne))].slice(
        0,
        TOOLS_MAX,
      ),
      unheld: [...new Set(seen.filter((name) => !holds(name)).map(serverForm))],
      ...(unheldTools.length === 0 ? {} : { unheldTools }),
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
      item?: { type?: unknown; id?: unknown; clientId?: unknown };
    };
    if (typeof threadId !== "string" || this.#threadId === null) return;
    if (
      item?.type === "userMessage" &&
      threadId === this.#threadId &&
      item.clientId !== undefined
    ) {
      this.#saysTaken = true;
      this.#turn?.untaken.took(String(item.clientId));
      return;
    }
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

  #onNotification(method: string, said: unknown) {
    if (method === "hook/started") return this.#asking?.hookStarted(said);
    const { params, passed } = this.#asking?.read(method, said) ?? { params: said, passed: true };
    if (method === "mcpServer/startupStatus/updated") {
      this.#toolServerSeen(params);
      // Clawtrate's own, which nobody is told of.
      if ((params as { name?: unknown } | null)?.name === HOOK_SERVER_NAME) return;
    }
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
    if (!effect)
      return passed ? undefined : this.#endWith(new Error(NOT_ASKED), { notChecked: true });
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
    if (!passed) return this.#endWith(new Error(NOT_ASKED), { notChecked: true });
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
                  this.#provider,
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

  /** Codex's reply to its own request, or our hook's to the question it put. */
  #reply(id: RpcId, result: unknown) {
    const answer = this.#hookAsks.get(id);
    if (answer === undefined) return this.#rpc.respond(id, result);
    this.#hookAsks.delete(id);
    answer(result);
  }

  /** Puts a question of our own hook as Codex would put it, for this one call. */
  async #askFromHook({ method, params, paths }: HookAsk, gone: AbortSignal): Promise<HookAnswer> {
    const id = `hook-${(this.#hookAsked += 1)}`;
    // The item it is about, which Codex hasn't named yet.
    if (paths !== undefined) this.#turn?.changes.set(String(params.itemId), paths);
    const answered = Promise.withResolvers<unknown>();
    this.#hookAsks.set(id, answered.resolve);
    gone.addEventListener("abort", () => {
      if (!this.#hookAsks.delete(id)) return;
      for (const event of this.#asks.dismiss(id)) this.#emit(event);
      answered.resolve(undefined);
    });
    this.#onRequest(id, method, params);
    const { decision, action, permissions, why } = ((await answered.promise) ?? {}) as Record<
      string,
      unknown
    >;
    if ([decision, action].includes("accept") || Object.keys(permissions ?? {}).length > 0)
      return { yes: true };
    return { yes: false, ...(typeof why === "string" && { why }) };
  }

  #onRequest(rpcId: RpcId, method: string, said: unknown) {
    const { params } = this.#asking?.read(method, said) ?? { params: said };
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
      return this.#reply(rpcId, ask.reply(ask.parts.map(() => null)));
    // The machine's settings and, in ask, the bot's own files are protected before a card appears.
    const refusal = () => {
      if (own === undefined) return undefined;
      const { cwd } = this.#input;
      const no = ownSettingsRefusal(method, params, own, cwd, (id) => turn.changes.get(id));
      if (no === undefined || !this.#hookAsks.has(rpcId)) return no;
      // Our hook can say why.
      return { why: own.working ? WORK_SETTINGS_REFUSAL : OWN_SETTINGS_RULE };
    };
    const refused = refusal();
    if (refused !== undefined) return this.#reply(rpcId, refused);
    // Its yes was given where our hook asked.
    const given = this.#hookAsks.has(rpcId)
      ? undefined
      : this.#asking?.alreadyAllowed(method, params);
    if (given !== undefined) return this.#reply(rpcId, given);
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
      return this.#reply(rpcId, result);
    }
    const there =
      own === undefined
        ? ask
        : askThere(ask, method, params, own, {
            folder: this.#input.cwd,
            changed: (id) => turn.changes.get(id),
            hook: this.#hookAsks.has(rpcId),
            over: () => turn.stopping || this.#turn !== turn,
            blocked: (row) =>
              this.#emit({
                ...{ type: "work_item", turnId: turn.id, id: `access-${rpcId}` },
                ...{ kind: "tool_call", status: "failed", title: "request_permissions" },
                blocked: row,
              }),
          });
    if ("refused" in there) return this.#reply(rpcId, there.refused);
    // A card can omit a move's destination or shorten a path. Check the original again at reply.
    const pending: CodexAsk = this.#input.workSettings
      ? { ...there, reply: (answers) => refusal() ?? there.reply(answers) }
      : there;
    const once = this.#hookAsks.has(rpcId)
      ? {
          ...pending,
          parts: pending.parts.map((part) => ({
            ...part,
            options: part.options.filter(({ id }) => ONCE.has(id)),
          })),
        }
      : pending;
    for (const event of this.#asks.add(rpcId, once, turn)) this.#emit(event);
  }

  #onExit(exit: ProgramExit) {
    if (this.#state.status === "closed") return;
    this.#endedItself = childEnded(exit);
    if (this.#turn) {
      const message = exit.status === "success" ? undefined : programEndedWords("Codex", exit);
      const failure: TurnFailure = { kind: "process_ended", ...(message ? { message } : {}) };
      // Codex may have said how it ended already, with only a Stop's answers to come.
      this.#end(this.#turn, this.#turn.over ?? { failure });
    }
    this.#overFor(new Error(programEndedWords("Codex", exit)));
    this.#rpc.detach();
    this.#asking?.close();
    this.#emit({ ...this.#state, status: "closed" });
  }

  #end(turn: Turn, ending: Ending) {
    if (this.#turn !== turn) return;
    this.#turn = null;
    this.#lastTurn = turn;
    // It has said all it will of the turn once it ended by itself, or answered the Stop.
    const stopped = turn.over !== undefined && "outcome" in turn.over;
    const never = this.#saysTaken && (this.#endedItself || stopped);
    turn.untaken.over("outcome" in ending && ending.outcome === "finished", () => never);
    // Ended before Codex had it: nothing is left running to stop.
    turn.stopWanted?.resolve();
    turn.stopWanted = undefined;
    if (turn.codexId) this.#endedTurns.add(turn.codexId);
    turn.forget();
    this.#asks.forget(turn);
    for (const id of [...this.#hookAsks.keys()]) this.#reply(id, undefined);
    this.#asking?.turnEnded();
    // Codex named no server at all, or one still hasn't started: a list kept from before is out of date.
    if ("outcome" in ending && (!this.#toolsReported || this.#starting.size > 0))
      this.#reportTools();
    for (const event of this.#open.settle(turn.id)) this.#emit(event);
    this.#emit(
      "failure" in ending
        ? { type: "turn_ended", turnId: turn.id, outcome: "failed", failure: ending.failure }
        : { type: "turn_ended", turnId: turn.id, outcome: ending.outcome },
    );
  }

  /** An error for the caller, without a secret. A missed deadline keeps its kind and step. */
  #error(error: unknown): Error {
    if (
      error instanceof NoAnswerError ||
      error instanceof ProgramNeedsError ||
      error instanceof UntriedVersionError
    )
      return error;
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

// An agent with no program behind it: it plays a script, for tests and for running the app with no
// agent installed.

import type {
  AgentAdapter,
  AgentCapabilities,
  AgentCommand,
  AgentEvent,
  AgentLimits,
  AgentSession,
  AskOnceAnswer,
  AskOnceInput,
  ChangedFile,
  MessageEvent,
  NameTaskInput,
  NoticeEvent,
  OpenSessionInput,
  RequestAction,
  RequestAnswer,
  RequestEvent,
  RequestOption,
  SessionEvent,
  SteerInput,
  TurnFailure,
  ToolServer,
  TryingAgainEvent,
  TurnInput,
  UsageEvent,
  WorkItemEvent,
  WorkItemKind,
  WorkItemStatus,
} from "./adapter.ts";
import { NotTakenError } from "./adapter.ts";
import type { Clock } from "./clock.ts";
import { forConversation, turnText } from "./context.ts";
import { ENGINE_TICKET, startedTaskOf, TOOL_SERVER_NAME } from "./engine-tools.ts";
import { ruleRefusal } from "./rule-check.ts";
import { type BotRules, refusalText } from "./rules.ts";
import { OpenWork } from "./settle.ts";

export type ScriptStep =
  /**
   * One message, streamed piece by piece; the last piece ends its streaming. With `found`, the
   * last engine tool call's result text comes after the pieces, as an agent says what it found.
   * With `unfinished`, the last piece streams too: the message is never whole, as when its run
   * ends first.
   */
  | {
      readonly type: "say";
      readonly pieces: readonly string[];
      readonly found?: true;
      readonly unfinished?: true;
      readonly id?: string;
      readonly phase?: MessageEvent["phase"];
      readonly responseId?: string;
    }
  /** Shows a work item, or updates one shown earlier with the same id. */
  | {
      readonly type: "work";
      readonly id: string;
      readonly kind: WorkItemKind;
      readonly title: string;
      readonly detail?: string;
      readonly input?: unknown;
      readonly status?: WorkItemStatus;
      readonly within?: string;
      readonly changes?: readonly ChangedFile[];
      readonly reads?: readonly string[];
      readonly onlyReads?: true;
    }
  /** Asks, and waits for the answer before the next step. */
  | {
      readonly type: "ask";
      readonly id: string;
      readonly kind: "question" | "approval";
      readonly prompt: string;
      readonly options?: readonly RequestOption[];
      /** A reply that depends on the answer. A stopped turn never calls it. */
      readonly reply?: (answer: RequestAnswer) => string;
      readonly action?: RequestAction;
      readonly itemId?: string;
      readonly within?: string;
      /** The whole text the prompt shows the first words of (`RequestEvent.text`). */
      readonly text?: string;
      readonly textCut?: true;
      readonly ownerOnly?: true;
      readonly ruleAsked?: true;
      readonly secret?: true;
      readonly optionsOnly?: true;
      readonly several?: true;
    }
  /** Waits on the injected clock. */
  | { readonly type: "pause"; readonly ms: number }
  /** Reports limits, as a program does when it learns them. */
  | { readonly type: "limits"; readonly limits: AgentLimits }
  /** Says what was used so far, as a program does once a call to its model came back. */
  | ({ readonly type: "usage" } & Pick<UsageEvent, "of" | "count" | "atLeast" | "covers">)
  /**
   * Says its model is asked again, or answers again, as a program does while it retries. It says by
   * itself that the model answers before its next words, call or question, a helper's left out.
   */
  | ({ readonly type: "trying_again" } & Pick<TryingAgainEvent, "trying">)
  /** Reports what it offers by name, as a program does when it learns it or it changes. */
  | { readonly type: "commands"; readonly commands: readonly AgentCommand[] }
  /** Says the tools the session has, by the program's names (`ToolsEvent`). */
  | {
      readonly type: "tools";
      readonly tools: readonly string[];
      readonly unheld?: readonly string[];
      readonly unheldTools?: readonly string[];
    }
  /** Compacts its conversation, as a program does as its context fills up. */
  | { readonly type: "compacted" }
  /** Says something of itself: a warning, or a tool server that did not start. */
  | { readonly type: "notice"; readonly notice: NoticeEvent["notice"] }
  /**
   * Calls one of the engine's own tools by name, as an agent's program does: over the tool server
   * the engine gave the session, with its token. Shown as a tool call that completes with the
   * call's result, or fails with the tool's words; the next step waits for it. With `tell`, it then
   * says the tool's words, as an agent tells the person what the tool found.
   */
  | {
      readonly type: "tool";
      readonly id: string;
      readonly tool: string;
      readonly input?: Readonly<Record<string, unknown>>;
      readonly tell?: boolean;
    }
  /**
   * Uses one of the agent program's own tools, by Claude Code's name for it (`mcp__mail__send`,
   * `Write`, `Bash`), with its input: refused by the bot's rules as Claude Code's hook refuses it,
   * shown as a failed call that names what was blocked and by which rule, or else shown as done.
   */
  | {
      readonly type: "use";
      readonly id: string;
      readonly tool: string;
      readonly input?: Readonly<Record<string, unknown>>;
    }
  /**
   * Waits for the turn to be steered, unless a steer came that no earlier `heed` took, then says
   * `saying` and the steer's words: what the agent did with the steer, shown. Only an agent that
   * can steer plays one.
   */
  | { readonly type: "heed"; readonly saying: string; readonly id?: string }
  | { readonly type: "end"; readonly outcome: "finished" | "stopped" }
  | { readonly type: "end"; readonly outcome: "failed"; readonly failure: TurnFailure };

export interface ScriptedAgentOptions {
  /** One script a turn, in the order a session's turns start. A script with no end finishes. */
  readonly turns: readonly (readonly ScriptStep[])[];
  /** Needed only by a script that pauses. */
  readonly clock?: Clock;
  /**
   * What it says it can do. Steering a turn keeps the text, in `steered`, and gives it to the
   * turn's next `heed` step.
   */
  readonly capabilities?: Partial<AgentCapabilities>;
  /** The agent's session id it reports, unless it is asked to resume another. */
  readonly sessionId?: string;
  /**
   * A conversation it is asked to resume is gone: it starts a new one, with `sessionId`, and says
   * so, as a program does when its stored conversation is no more.
   */
  readonly gone?: boolean;
  /** What it says, with that id, it started the session on. */
  readonly ran?: Pick<SessionEvent, "model" | "effort" | "tier">;
  /** How it names a task; without one it has no `nameTask`. */
  readonly nameTask?: (input: NameTaskInput) => Promise<string | undefined>;
  /** How it answers one question; without one it has no `askOnce`. */
  readonly askOnce?: (input: AskOnceInput) => Promise<AskOnceAnswer>;
}

const CAPABILITIES: AgentCapabilities = {
  canSteer: false,
  canResumeAfterRestart: false,
  permissionModes: [],
  hasSpeedOption: false,
  asksEveryTime: true,
  ownFolderOnly: true,
  engineTickets: true,
};

export class ScriptedAgent implements AgentAdapter {
  readonly kind = "scripted";
  /** What each session was opened with, in order. */
  readonly opened: OpenSessionInput[] = [];
  /** The text given to running turns, in order. */
  readonly steered: string[] = [];
  /** Each turn started, as it was given, in order. */
  readonly started: TurnInput[] = [];
  /**
   * Each turn's text as a program gets it, in order: with the conversation so far only when the
   * session's conversation is new.
   */
  readonly prompts: string[] = [];
  readonly nameTask?: (input: NameTaskInput) => Promise<string | undefined>;
  readonly askOnce?: (input: AskOnceInput) => Promise<AskOnceAnswer>;
  readonly #options: ScriptedAgentOptions;

  constructor(options: ScriptedAgentOptions) {
    this.#options = options;
    if (options.nameTask !== undefined) this.nameTask = options.nameTask;
    if (options.askOnce !== undefined) this.askOnce = options.askOnce;
  }

  capabilities(): AgentCapabilities {
    return { ...CAPABILITIES, ...this.#options.capabilities };
  }

  async openSession(input?: OpenSessionInput): Promise<AgentSession> {
    input?.beforeActing?.();
    if (input) this.opened.push(input);
    const asked = input?.resumeSessionId;
    const gone = asked !== undefined && this.#options.gone === true;
    const sessionId = gone ? this.#options.sessionId : (asked ?? this.#options.sessionId);
    const { canSteer } = this.capabilities();
    const steered = canSteer ? this.steered : undefined;
    const given = {
      started: this.started,
      prompts: this.prompts,
      resumed: asked !== undefined && !gone,
    };
    return new ScriptedSession(this.#options, sessionId, steered, given, gone, input);
  }
}

interface Turn {
  readonly id: string;
  messages: number;
  asking: RequestEvent | null;
  wake: ((answer?: RequestAnswer) => void) | null;
  /** The engine tool call in flight, ended with the turn. */
  calling: AbortController | null;
  /** The last engine tool call's result text, or its failure's: what a `found` say says. */
  found: string;
  /** Each steer no `heed` step has taken yet, in order. */
  steers: Pick<SteerInput, "text" | "taken">[];
  /** Resumes a `heed` step waiting for a steer. */
  heeding: (() => void) | null;
  /** It said its model is asked again, and no step of its own came since. */
  trying: boolean;
}

type Ending = Extract<ScriptStep, { type: "end" }>;

/** Whether the turn's own model answered for this step to come: words, a call begun or a question. */
function modelAnswered(step: ScriptStep): boolean {
  if (step.type === "work")
    return step.within === undefined && (step.status ?? "running") === "running";
  if (step.type === "ask") return step.within === undefined;
  return ["say", "tool", "use", "heed"].includes(step.type);
}

class ScriptedSession implements AgentSession {
  readonly #options: ScriptedAgentOptions;
  /** Where steered text goes; none when it cannot steer. */
  readonly #steered: string[] | undefined;
  readonly #given: { started: TurnInput[]; prompts: string[]; resumed: boolean };
  readonly #beforeActing: OpenSessionInput["beforeActing"];
  readonly #toolServer: ToolServer | undefined;
  /** The bot's rules and folder, when it has rules. */
  readonly #ruled: { rules: BotRules; folder: string } | undefined;
  readonly #listeners = new Set<(event: AgentEvent) => void>();
  readonly #open = new OpenWork();
  #state: SessionEvent;
  #turn: Turn | null = null;
  #turnsStarted = 0;
  #closing = false;

  constructor(
    options: ScriptedAgentOptions,
    sessionId: string | undefined,
    steered: string[] | undefined,
    given: { started: TurnInput[]; prompts: string[]; resumed: boolean },
    gone: boolean,
    input?: OpenSessionInput,
  ) {
    this.#options = options;
    this.#steered = steered;
    this.#given = given;
    this.#beforeActing = input?.beforeActing;
    this.#toolServer = input?.toolServer;
    this.#ruled =
      input?.rules === undefined ? undefined : { rules: input.rules, folder: input.cwd };
    const id = sessionId ? { agentSessionId: sessionId, ...options.ran } : {};
    const said = gone ? { conversationGone: true as const } : {};
    this.#state = { type: "session", status: "ready", ...id, ...said };
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener);
    listener(this.#state);
    return () => this.#listeners.delete(listener);
  }

  async startTurn(input: TurnInput): Promise<void> {
    if (this.#closing) throw new Error("the session is closed");
    if (this.#turn) throw new Error(`turn ${this.#turn.id} is still running`);
    const script = this.#options.turns[this.#turnsStarted];
    if (!script) throw new Error(`no script for turn ${this.#turnsStarted + 1}`);
    if (!this.#options.clock && script.some((step) => step.type === "pause")) {
      throw new Error("a script that pauses needs a clock");
    }
    if (!this.#steered && script.some((step) => step.type === "heed")) {
      throw new Error("a script that heeds a steer needs an agent that can steer");
    }
    this.#beforeActing?.();
    this.#turnsStarted += 1;
    this.#given.started.push(input);
    this.#given.prompts.push(turnText(forConversation(input, this.#given.resumed), input.files));
    const turn: Turn = {
      id: input.turnId,
      messages: 0,
      asking: null,
      wake: null,
      calling: null,
      found: "",
      steers: [],
      heeding: null,
      trying: false,
    };
    this.#turn = turn;
    this.#emit({ type: "turn_started", turnId: turn.id });
    void this.#run(turn, script);
  }

  async steerTurn(input: Pick<SteerInput, "text" | "taken">): Promise<void> {
    if (!this.#steered) throw new Error("the scripted agent cannot steer");
    const turn = this.#turn;
    if (!turn) throw new Error("no turn is running");
    this.#beforeActing?.();
    this.#steered.push(input.text);
    turn.steers.push(input);
    turn.heeding?.();
  }

  async interruptTurn(): Promise<void> {
    this.#stop();
  }

  async respond(input: {
    readonly requestId: string;
    readonly answer: RequestAnswer;
  }): Promise<void> {
    const turn = this.#turn;
    const asking = turn?.asking;
    if (!turn || asking?.id !== input.requestId) {
      throw new Error(`no open request ${input.requestId}`);
    }
    if (asking.optionsOnly && "text" in input.answer)
      throw new NotTakenError(`request ${input.requestId} does not take that answer`);
    this.#beforeActing?.();
    turn.asking = null;
    this.#emitFor(turn, { ...asking, status: "answered" });
    turn.wake?.(input.answer);
  }

  async close(): Promise<void> {
    if (this.#closing) return;
    this.#closing = true;
    this.#stop();
    this.#emit({ type: "session", status: "closed" });
  }

  #stop() {
    const turn = this.#turn;
    if (!turn) return;
    this.#end(turn, { type: "end", outcome: "stopped" });
    turn.wake?.();
    turn.heeding?.();
    turn.calling?.abort();
  }

  async #run(turn: Turn, script: readonly ScriptStep[]): Promise<void> {
    try {
      await this.#play(turn, script);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#end(turn, { type: "end", outcome: "failed", failure: { kind: "other", message } });
    }
  }

  async #play(turn: Turn, script: readonly ScriptStep[]): Promise<void> {
    for (const step of script) {
      if (this.#turn !== turn) return;
      if (step.type === "end") return this.#end(turn, step);
      if (turn.trying && modelAnswered(step)) {
        turn.trying = false;
        this.#emitFor(turn, { type: "trying_again", turnId: turn.id, trying: null });
      }
      if (step.type === "say") this.#say(turn, step);
      else if (step.type === "work") {
        const { id, kind, title, within, detail, input, changes, reads, onlyReads } = step;
        const status = step.status ?? "running";
        const shown = {
          type: "work_item",
          turnId: turn.id,
          id,
          kind,
          status,
          title,
          ...(within === undefined ? {} : { within }),
          ...(detail === undefined ? {} : { detail }),
          ...(input === undefined ? {} : { input }),
          ...(changes === undefined ? {} : { changes }),
          ...(reads === undefined ? {} : { reads }),
          ...(onlyReads && { onlyReads }),
        } as const;
        this.#emitFor(turn, shown);
      } else if (step.type === "ask") {
        const { id, kind, prompt, options = [], action, itemId, text, textCut } = step;
        const { ownerOnly, ruleAsked, secret, optionsOnly, several, within } = step;
        turn.asking = {
          type: "request",
          turnId: turn.id,
          id,
          kind,
          prompt,
          options,
          status: "open",
          ...(action === undefined ? {} : { action }),
          ...(itemId === undefined ? {} : { itemId }),
          ...(within === undefined ? {} : { within }),
          ...(text === undefined ? {} : { text }),
          ...(textCut === undefined ? {} : { textCut }),
          ...(ownerOnly === undefined ? {} : { ownerOnly }),
          ...(ruleAsked === undefined ? {} : { ruleAsked }),
          ...(secret === undefined ? {} : { secret }),
          ...(optionsOnly === undefined ? {} : { optionsOnly }),
          ...(several === undefined ? {} : { several }),
        };
        // The resume handle is set first: a listener may answer while the request is emitted.
        const answered = new Promise<RequestAnswer | undefined>((resolve) => (turn.wake = resolve));
        this.#emitFor(turn, turn.asking);
        const answer = await answered;
        turn.wake = null;
        if (this.#turn === turn && answer && step.reply)
          this.#say(turn, { type: "say", pieces: [step.reply(answer)] });
      } else if (step.type === "limits") {
        this.#emit({ type: "limits", limits: step.limits });
      } else if (step.type === "usage") {
        this.#emitFor(turn, { ...step, turnId: turn.id });
      } else if (step.type === "trying_again") {
        turn.trying = step.trying !== null;
        this.#emitFor(turn, { ...step, turnId: turn.id });
      } else if (step.type === "commands") {
        this.#emit({ type: "commands", commands: step.commands });
      } else if (step.type === "tools") {
        this.#emit(step);
      } else if (step.type === "compacted") {
        this.#emit({ ...this.#state, compacted: true });
      } else if (step.type === "notice") {
        this.#emit({ type: "notice", notice: step.notice });
      } else if (step.type === "tool") {
        await this.#call(turn, step);
      } else if (step.type === "use") {
        this.#use(turn, step);
      } else if (step.type === "heed") {
        if (turn.steers.length === 0) {
          await new Promise<void>((resolve) => (turn.heeding = resolve));
          turn.heeding = null;
          if (this.#turn !== turn) return;
        }
        const { text: words, taken } = turn.steers.shift()!;
        taken?.();
        const id = step.id === undefined ? {} : { id: step.id };
        this.#say(turn, { type: "say", pieces: [`${step.saying}${words}`], ...id });
      } else {
        await this.#options.clock!.sleep(step.ms);
      }
    }
    this.#end(turn, { type: "end", outcome: "finished" });
  }

  /** One call of the engine's tool, shown as Codex shows a call of a tool server's. */
  async #call(turn: Turn, step: Extract<ScriptStep, { type: "tool" }>) {
    const input = step.input ?? {};
    const item: WorkItemEvent = {
      type: "work_item",
      turnId: turn.id,
      id: step.id,
      kind: "tool_call",
      status: "running",
      title: `${TOOL_SERVER_NAME}: ${step.tool}`,
      input,
    };
    this.#emitFor(turn, item);
    const server = this.#toolServer;
    if (server === undefined) {
      const detail = "The engine gave this session no tool server.";
      return this.#emitFor(turn, { ...item, status: "failed", detail });
    }
    const calling = new AbortController();
    turn.calling = calling;
    try {
      // The engine's ticket for this item, sent with this call alone: the engine marks the item.
      const ticket = server.ticket?.(turn.id, step.id);
      const result = await callTool(server, step.tool, input, calling.signal, ticket);
      turn.found = result.text;
      if (result.isError) {
        this.#emitFor(turn, { ...item, status: "failed", detail: result.text });
      } else {
        const started = startedTaskOf(result.content);
        const done = { ...item, status: "completed" } as const;
        this.#emitFor(turn, started === undefined ? done : { ...done, startedTaskId: started });
      }
      if (step.tell === true) this.#say(turn, { type: "say", pieces: [result.text] });
    } catch (error) {
      // Ended with the turn: the turn's own end settles the item.
      if (calling.signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      const cause = error instanceof Error ? error.cause : undefined;
      const detail = cause instanceof Error ? `${message}: ${cause.message}` : message;
      this.#emitFor(turn, { ...item, status: "failed", detail });
    } finally {
      if (turn.calling === calling) turn.calling = null;
    }
  }

  #use(turn: Turn, step: Extract<ScriptStep, { type: "use" }>) {
    const { id, tool, input = {} } = step;
    const item = {
      type: "work_item",
      turnId: turn.id,
      id,
      kind: "tool_call",
      status: "running",
      title: tool,
      input,
    } as const;
    this.#emitFor(turn, item);
    const ruled = this.#ruled;
    const blocked = ruled && ruleRefusal(ruled.rules, ruled.folder, tool, input);
    this.#emitFor(
      turn,
      blocked === undefined
        ? { ...item, status: "completed" }
        : { ...item, status: "failed", detail: refusalText(blocked.what), blocked },
    );
  }

  #say(turn: Turn, step: Extract<ScriptStep, { type: "say" }>) {
    turn.messages += 1;
    const id = step.id ?? `${turn.id}:message:${turn.messages}`;
    const said = step.found ? [...step.pieces, turn.found] : step.pieces;
    const pieces = said.length > 0 ? said : [""];
    let text = "";
    for (const [index, piece] of pieces.entries()) {
      if (this.#turn !== turn) return;
      text += piece;
      const streaming = step.unfinished === true || index < pieces.length - 1;
      this.#emitFor(turn, {
        type: "message",
        turnId: turn.id,
        id,
        text,
        streaming,
        ...(!streaming && step.phase && { phase: step.phase }),
        ...(!streaming && step.responseId && { responseId: step.responseId }),
      });
    }
  }

  #end(turn: Turn, ending: Ending) {
    if (this.#turn !== turn) return;
    this.#turn = null;
    for (const event of this.#open.settle(turn.id)) this.#emit(event);
    this.#emit(
      ending.outcome === "failed"
        ? { type: "turn_ended", turnId: turn.id, outcome: "failed", failure: ending.failure }
        : { type: "turn_ended", turnId: turn.id, outcome: ending.outcome },
    );
  }

  /** A turn's event, dropped once that turn has ended. */
  #emitFor(turn: Turn, event: AgentEvent) {
    if (this.#turn === turn) this.#emit(event);
  }

  /** Nothing follows the session's closed event. */
  #emit(event: AgentEvent) {
    if (this.#state.status === "closed") return;
    this.#open.track(event);
    if (event.type === "session") this.#state = event;
    for (const listener of [...this.#listeners]) listener(event);
  }
}

/** The version of MCP a call asks for; the server answers with the one it speaks. */
const MCP_VERSION = "2025-06-18";

interface ToolCallResult {
  /** The result's text parts, joined. */
  readonly text: string;
  readonly isError: boolean;
  /** Every part of the result, as the server gave it. */
  readonly content: readonly unknown[];
}

/**
 * One call of a tool over MCP's HTTP transport, as an agent's program makes it: `initialize`, its
 * `initialized` notice, then `tools/call`, each a POST with the session's bearer token.
 */
async function callTool(
  server: ToolServer,
  tool: string,
  input: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
  ticket?: string,
): Promise<ToolCallResult> {
  /** One message; `version`, the one `initialize` agreed, on each after it. */
  const post = async (
    body: Record<string, unknown>,
    version?: string,
  ): Promise<Record<string, unknown> | null> => {
    const response = await fetch(server.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${server.bearerToken}`,
        ...(version === undefined ? {} : { "mcp-protocol-version": version }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...body }),
      signal,
    });
    if (response.status === 202) return null;
    if (!response.ok) throw new Error(`The tool server answered ${response.status}.`);
    const answer = (await response.json()) as Record<string, unknown>;
    const error = answer.error as { message?: unknown } | undefined;
    if (error !== undefined) throw new Error(`The tool server refused: ${String(error.message)}`);
    return (answer.result ?? {}) as Record<string, unknown>;
  };
  const opened = await post({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: MCP_VERSION,
      capabilities: {},
      clientInfo: { name: "clawtrate-scripted", version: "0.0.0" },
    },
  });
  const version =
    typeof opened?.protocolVersion === "string" ? opened.protocolVersion : MCP_VERSION;
  await post({ method: "notifications/initialized" }, version);
  const result = await post(
    {
      id: 2,
      method: "tools/call",
      params: {
        name: tool,
        arguments: input,
        ...(ticket === undefined ? {} : { _meta: { [ENGINE_TICKET]: ticket } }),
      },
    },
    version,
  );
  const content = Array.isArray(result?.content) ? (result.content as unknown[]) : [];
  const text = content
    .flatMap((part) => {
      const { type, text } = (part ?? {}) as { type?: unknown; text?: unknown };
      return type === "text" && typeof text === "string" ? [text] : [];
    })
    .join("\n");
  return { text, isError: result?.isError === true, content };
}

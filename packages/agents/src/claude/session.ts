// One conversation with Claude Code: one `query` in streaming input mode, each turn a user message
// pushed into its input, a steer another one, and the `result` message the end of the turn.

import type {
  SDKMessage,
  SDKRateLimitInfo,
  SDKResultMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  AgentEvent,
  AgentSession,
  OpenSessionInput,
  RequestAnswer,
  SessionEvent,
  TurnEndedEvent,
  TurnInput,
} from "../adapter.ts";
import { OpenWork } from "../settle.ts";
import { Asks } from "./asks.ts";
import { failureOf, Translator } from "./events.ts";
import { addToolServer, queryOptions, type QueryLike, type RunQuery } from "./launch.ts";
import { AsyncQueue } from "./queue.ts";

/** What Claude Code says when a conversation to resume is gone, before it had a reason code. */
const NOT_FOUND = "No conversation found with session ID:";

type Ending =
  | { readonly outcome: "finished" | "stopped" }
  | Pick<Extract<TurnEndedEvent, { outcome: "failed" }>, "outcome" | "failure">;

interface Turn {
  readonly id: string;
  /** The user messages pushed this turn, to push again into a fresh conversation. */
  readonly messages: SDKUserMessage[];
  /** User messages whose result has not come yet; the turn ends with the last. */
  pending: number;
  /** The SDK has sent a message since the turn started, so a stop now reaches the turn. */
  begun: boolean;
  stopping: boolean;
  readonly ended: Promise<void>;
  readonly end: () => void;
}

export interface SessionDeps {
  readonly executable: string;
  readonly run: RunQuery;
  readonly log: (line: string) => void;
}

export class ClaudeSession implements AgentSession {
  readonly #input: OpenSessionInput;
  readonly #deps: SessionDeps;
  readonly #listeners = new Set<(event: AgentEvent) => void>();
  readonly #open = new OpenWork();
  readonly #asks: Asks;
  #state: SessionEvent;
  #query: QueryLike | null = null;
  #prompts = new AsyncQueue<SDKUserMessage>();
  #translator = new Translator();
  #limit: SDKRateLimitInfo | undefined;
  #turn: Turn | null = null;
  /** Opened on a stored conversation that Claude Code has not yet confirmed. */
  #resuming: boolean;
  #missing = false;

  constructor(input: OpenSessionInput, deps: SessionDeps) {
    this.#input = input;
    this.#deps = deps;
    this.#asks = new Asks((event) => this.#emit(event), input.permissionMode === "ask");
    const resumed = input.resumeSessionId;
    this.#resuming = resumed !== undefined;
    this.#state = {
      type: "session",
      status: "ready",
      ...(resumed ? { agentSessionId: resumed } : {}),
    };
    this.#start(resumed);
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener);
    listener(this.#state);
    return () => this.#listeners.delete(listener);
  }

  async startTurn(input: TurnInput): Promise<void> {
    if (this.#state.status === "closed") throw new Error("the session is closed");
    if (this.#turn) throw new Error(`turn ${this.#turn.id} is still running`);
    let end = () => {};
    const ended = new Promise<void>((resolve) => (end = resolve));
    const turn: Turn = {
      id: input.turnId,
      messages: [],
      pending: 0,
      begun: false,
      stopping: false,
      ended,
      end,
    };
    this.#turn = turn;
    this.#limit = undefined;
    this.#translator.lastError = undefined;
    this.#emit({ type: "turn_started", turnId: turn.id });
    this.#push(turn, userMessage(input.text));
  }

  async steerTurn(input: { readonly text: string }): Promise<void> {
    const turn = this.#turn;
    if (!turn) throw new Error("no turn is running");
    this.#push(turn, { ...userMessage(input.text), priority: "next" });
  }

  /** Resolves once the turn has ended. A stop asked before Claude Code reports the turn waits for it. */
  async interruptTurn(): Promise<void> {
    const turn = this.#turn;
    if (!turn) return;
    if (!turn.stopping) {
      turn.stopping = true;
      if (turn.begun) this.#interrupt();
    }
    await turn.ended;
  }

  async respond(input: {
    readonly requestId: string;
    readonly answer: RequestAnswer;
  }): Promise<void> {
    this.#asks.answer(input.requestId, input.answer);
  }

  async close(): Promise<void> {
    if (this.#state.status === "closed") return;
    if (this.#turn) this.#endTurn(this.#turn, { outcome: "stopped" });
    const query = this.#query;
    this.#query = null;
    this.#prompts.end();
    query?.close();
    this.#emit({ type: "session", status: "closed" });
  }

  #start(resumeSessionId: string | undefined) {
    const { resumeSessionId: _stored, ...fresh } = this.#input;
    const input = resumeSessionId === undefined ? fresh : { ...fresh, resumeSessionId };
    const canUseTool = (
      toolName: string,
      toolInput: Record<string, unknown>,
      options: Parameters<Asks["decide"]>[3],
    ) => this.#asks.decide(this.#turn?.id ?? null, toolName, toolInput, options);
    const options = queryOptions(input, this.#deps.executable, canUseTool);
    this.#prompts = new AsyncQueue<SDKUserMessage>();
    this.#translator = new Translator();
    const query = this.#deps.run({ prompt: this.#prompts, options });
    this.#query = query;
    const server = this.#input.toolServer;
    if (server) void addToolServer(query, server, this.#deps.log);
    void this.#read(query);
  }

  async #read(query: QueryLike) {
    let error: { readonly error: unknown } | undefined;
    try {
      for await (const message of query) {
        if (this.#query !== query) return;
        this.#handle(message);
      }
    } catch (thrown) {
      error = { error: thrown };
    }
    if (this.#query === query) this.#ended(error);
  }

  #handle(message: SDKMessage) {
    const turn = this.#turn;
    if (turn && !turn.begun) {
      turn.begun = true;
      if (turn.stopping) this.#interrupt();
    }
    if (message.type === "system" && message.subtype === "init") {
      this.#resuming = false;
      if (message.session_id !== this.#state.agentSessionId) {
        this.#emit({ type: "session", status: "ready", agentSessionId: message.session_id });
      }
      return;
    }
    if (message.type === "rate_limit_event") {
      this.#limit = message.rate_limit_info;
      return;
    }
    if (message.type === "result") return this.#result(message);
    if (turn) for (const event of this.#translator.events(message, turn.id)) this.#emit(event);
  }

  #result(result: SDKResultMessage) {
    if (this.#resuming && isNotFound(result)) {
      // Claude Code ends this query; `#ended` starts a fresh one.
      this.#missing = true;
      return;
    }
    const turn = this.#turn;
    if (!turn) return;
    if (turn.stopping) return this.#endTurn(turn, { outcome: "stopped" });
    // A result can answer a steer together with the message it steered, and then names both.
    turn.pending -= Math.max(1, result.user_message_uuids?.length ?? 1);
    if (turn.pending > 0) return;
    if (result.subtype === "success" && !result.is_error) {
      return this.#endTurn(turn, { outcome: "finished" });
    }
    const failure = failureOf(result, this.#translator.lastError, this.#limit);
    const message = failure.message === undefined ? {} : { message: this.#hide(failure.message) };
    this.#endTurn(turn, { outcome: "failed", failure: { ...failure, ...message } });
  }

  /** The query ended: Claude Code's program is gone. */
  #ended(error: { readonly error: unknown } | undefined) {
    this.#query = null;
    const turn = this.#turn;
    if (this.#missing) {
      this.#missing = false;
      this.#resuming = false;
      this.#emit({ type: "session", status: "ready", resumedSessionMissing: true });
      this.#prompts.end();
      this.#start(undefined);
      if (turn) {
        turn.begun = false;
        turn.pending = 0;
        const messages = turn.messages.splice(0);
        for (const message of messages) this.#push(turn, message);
      }
      return;
    }
    this.#prompts.end();
    if (turn) {
      const why = error === undefined ? {} : { message: this.#hide(errorText(error.error)) };
      this.#endTurn(
        turn,
        turn.stopping
          ? { outcome: "stopped" }
          : { outcome: "failed", failure: { kind: "process_ended", ...why } },
      );
    }
    this.#emit({ type: "session", status: "closed" });
  }

  #push(turn: Turn, message: SDKUserMessage) {
    turn.messages.push(message);
    turn.pending += 1;
    this.#prompts.push(message);
  }

  #interrupt() {
    this.#query?.interrupt().catch(() => {});
  }

  #endTurn(turn: Turn, ending: Ending) {
    if (this.#turn !== turn) return;
    this.#turn = null;
    this.#asks.forget(turn.id);
    for (const event of this.#open.settle(turn.id)) this.#emit(event);
    this.#emit({ type: "turn_ended", turnId: turn.id, ...ending } as TurnEndedEvent);
    turn.end();
  }

  /** Text from Claude Code with the tool server's token taken out, should it ever echo it. */
  #hide(text: string): string {
    const token = this.#input.toolServer?.bearerToken;
    return token ? text.split(token).join("[hidden]") : text;
  }

  /** Nothing follows the session's closed event. */
  #emit(event: AgentEvent) {
    if (this.#state.status === "closed") return;
    this.#open.track(event);
    if (event.type === "session") this.#state = event;
    for (const listener of [...this.#listeners]) listener(event);
  }
}

function userMessage(text: string): SDKUserMessage {
  return { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
}

function isNotFound(result: SDKResultMessage): boolean {
  if (result.subtype === "success") return false;
  return (
    result.startup_failure_reason === "resume_target_not_found" ||
    result.errors.some((error) => error.startsWith(NOT_FOUND))
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

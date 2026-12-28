// The session of a bot that asks before changes. Codex's settings and hooks are read before every
// message: when the person changed what Codex has to be started with to ask, the same conversation
// goes on in a Codex started anew, and only then is the message given.

import type {
  AgentEvent,
  AgentSession,
  RequestAnswer,
  SessionEvent,
  SteerInput,
  TurnInput,
} from "../adapter.ts";
import type { CodexSession } from "./session.ts";

/**
 * Opens the conversation `resume`, or a new one, as the session was opened, until `signal` aborts:
 * a Stop of the message it is opened for, or the session's close.
 */
export type OpenAnew = (resume: string | undefined, signal: AbortSignal) => Promise<CodexSession>;

export class AskingSession implements AgentSession {
  #session: CodexSession;
  readonly #openAnew: OpenAnew;
  /** The conversation the session was asked to go on with. */
  #resume: string | undefined;
  #state: SessionEvent | undefined;
  readonly #listeners = new Map<(event: AgentEvent) => void, () => void>();
  /** The Stop of the message whose settings are being read, or whose Codex starts anew. */
  #starting: AbortController | undefined;
  /** A Stop ended a start anew after the Codex before had ended: the next message starts one. */
  #ended = false;
  readonly #closed = new AbortController();

  constructor(session: CodexSession, resume: string | undefined, openAnew: OpenAnew) {
    this.#session = session;
    this.#resume = resume;
    this.#openAnew = openAnew;
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#follow(listener);
    return () => {
      this.#listeners.get(listener)?.();
      this.#listeners.delete(listener);
    };
  }

  #follow(listener: (event: AgentEvent) => void) {
    this.#listeners.set(listener, () => {});
    const stop = this.#session.subscribe((event) => {
      if (event.type === "session") this.#state = event;
      listener(event);
    });
    this.#listeners.set(listener, stop);
  }

  async startTurn(input: TurnInput): Promise<void> {
    if (this.#starting) throw new Error("a turn is still starting");
    const stop = (this.#starting = new AbortController());
    try {
      if (this.#ended || !(await this.#session.stillAsks())) await this.#startAnew(stop.signal);
    } finally {
      this.#starting = undefined;
    }
    if (stop.signal.aborted)
      return this.#tell({ type: "turn_ended", turnId: input.turnId, outcome: "stopped" });
    await this.#session.startTurn(input);
    this.#resume = this.#session.conversation;
  }

  /** The conversation goes on in another Codex once the one before has ended. */
  async #startAnew(stopped: AbortSignal): Promise<void> {
    const before = this.#session;
    const signal = AbortSignal.any([stopped, this.#closed.signal]);
    for (const stop of this.#listeners.values()) stop();
    try {
      await before.close();
      await before.ended();
      signal.throwIfAborted();
      const after = await this.#openAnew(this.#resume, signal);
      if (signal.aborted) await after.close();
      signal.throwIfAborted();
      this.#session = after;
      this.#ended = false;
    } catch (error) {
      // A Stop ends only its message, and the session stays open.
      if (stopped.aborted && !this.#closed.signal.aborted) return void (this.#ended = true);
      this.#tell({ ...this.#state, type: "session", status: "closed" });
      throw error;
    }
    for (const listener of [...this.#listeners.keys()]) this.#follow(listener);
  }

  #tell(event: AgentEvent) {
    for (const listener of [...this.#listeners.keys()]) listener(event);
  }

  steerTurn(input: SteerInput): Promise<void> {
    return this.#session.steerTurn(input);
  }

  async interruptTurn(): Promise<void> {
    if (this.#starting) this.#starting.abort();
    else await this.#session.interruptTurn();
  }

  respond(input: { readonly requestId: string; readonly answer: RequestAnswer }): Promise<void> {
    return this.#session.respond(input);
  }

  async close(): Promise<void> {
    this.#closed.abort();
    await this.#session.close();
  }
}

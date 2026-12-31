// A scripted ACP agent: it stands in for an agent's program on the other end of the transport.
// Each request the adapter sends is a call the test answers, or one a default answers; the test
// sends the agent's updates and requests itself. Nothing here runs a program or a model.

import { existsSync, readFileSync } from "node:fs";
import { onTestFinished } from "vitest";
import type { AgentEvent, AgentSession, ProgramExit } from "../../src/index.ts";
import type { Clock } from "../../src/clock.ts";
import type { CodexProcess } from "../../src/codex/transport.ts";

/** Waits that end only when the test passes their time. */
export class ManualClock implements Clock {
  #waits: { ms: number; resolve: () => void }[] = [];
  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => this.#waits.push({ ms, resolve }));
  }
  /** Ends every wait of `ms`. */
  pass(ms: number): void {
    const due = this.#waits.filter((wait) => wait.ms === ms);
    this.#waits = this.#waits.filter((wait) => wait.ms !== ms);
    for (const wait of due) wait.resolve();
  }
}

export interface Call {
  readonly id: number | string;
  readonly method: string;
  readonly params: Record<string, unknown>;
  answer(result: unknown): void;
  fail(code: number, message: string): void;
}

export const SESSION = "ses_scripted";

/** OpenCode's settings as its handshake showed them: a model and a mode, each a `select`. */
export const CONFIG = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "local/small",
    options: [
      { value: "local/small", name: "Small" },
      { value: "local/large", name: "Large" },
    ],
  },
  {
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue: "build",
    options: [
      { value: "build", name: "Build" },
      { value: "plan", name: "Plan" },
    ],
  },
];

/** What OpenCode said it can do in its handshake. */
export const OPENCODE_CAPABILITIES = {
  loadSession: true,
  mcpCapabilities: { http: true, sse: true },
  promptCapabilities: { embeddedContext: true, image: true },
  sessionCapabilities: { close: {}, fork: {}, list: {}, resume: {} },
};

type Handler = (call: Call) => void;

export class ScriptedAcp {
  /** Every frame the adapter sent, in order. */
  readonly sent: Record<string, unknown>[] = [];
  readonly process: CodexProcess;
  /** How many times the adapter asked the program to stop. */
  stops = 0;
  /** Whether a stop ends it at once; false leaves it running until the test calls `exit`. */
  exitsOnStop = true;
  readonly #handlers = new Map<string, Handler>();
  readonly #unclaimed: Call[] = [];
  readonly #waiting: { method: string; resolve: (call: Call) => void }[] = [];
  readonly #frameListeners = new Set<(frame: unknown) => void>();
  readonly #exitListeners = new Set<(exit: ProgramExit) => void>();
  readonly #answers = new Map<number | string, (frame: Record<string, unknown>) => void>();
  #nextId = 1000;
  #exited = false;
  #ended: ProgramExit | undefined;

  constructor(capabilities: Record<string, unknown> = OPENCODE_CAPABILITIES) {
    // No program outlives its test, nor what its start was given.
    onTestFinished(() => this.exit({ status: "cancelled" }));
    this.on("initialize", (call) =>
      call.answer({
        protocolVersion: 1,
        agentCapabilities: capabilities,
        agentInfo: { name: "Scripted", version: "1.19.6" },
        authMethods: [],
      }),
    );
    this.on("session/new", (call) => call.answer({ sessionId: SESSION, configOptions: CONFIG }));
    this.on("session/load", (call) => call.answer({ configOptions: CONFIG }));
    // It keeps what it was set to, and says all its settings in each answer.
    let settings: Record<string, unknown>[] = CONFIG;
    this.on("session/set_config_option", (call) => {
      const { configId, value } = call.params;
      settings = settings.map((option) =>
        option.id === configId ? { ...option, currentValue: value } : option,
      );
      call.answer({ configOptions: settings });
    });
    this.process = {
      transport: {
        send: (frame) => this.#receive(frame as Record<string, unknown>),
        onFrame: (listener) => {
          this.#frameListeners.add(listener);
          return () => this.#frameListeners.delete(listener);
        },
        onExit: (listener) => {
          // Heard at once when it has ended, as a real one's is.
          if (this.#ended !== undefined) listener(this.#ended);
          this.#exitListeners.add(listener);
          return () => this.#exitListeners.delete(listener);
        },
      },
      stop: () => {
        this.stops += 1;
        if (this.exitsOnStop) this.exit({ status: "cancelled" });
      },
    };
  }

  /** Answers every call of `method` with `handler`; none leaves each call for `next`. */
  on(method: string, handler: Handler | undefined): this {
    if (handler) this.#handlers.set(method, handler);
    else this.#handlers.delete(method);
    return this;
  }

  /** The next call of `method` no handler answered, once the adapter sends it. */
  next(method: string): Promise<Call> {
    const index = this.#unclaimed.findIndex((call) => call.method === method);
    if (index !== -1) return Promise.resolve(this.#unclaimed.splice(index, 1)[0]!);
    return new Promise((resolve) => this.#waiting.push({ method, resolve }));
  }

  /** The frames sent of `method`, requests and notifications. */
  sentOf(method: string): Record<string, unknown>[] {
    return this.sent.filter((frame) => frame.method === method);
  }

  /** Sends a frame as the agent, while it runs. */
  send(frame: unknown): void {
    for (const listener of [...this.#frameListeners]) listener(frame);
  }

  /** Whether it has ended. */
  get exited(): boolean {
    return this.#exited;
  }

  update(update: Record<string, unknown>, sessionId = SESSION): void {
    this.send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
  }

  say(text: string, sessionId = SESSION): void {
    this.update(
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      sessionId,
    );
  }

  /** Asks the adapter, as the agent; resolves with the adapter's whole answer frame. */
  ask(
    method: string,
    params: unknown,
    id: number | string = this.#nextId++,
  ): Promise<Record<string, unknown>> {
    const answered = new Promise<Record<string, unknown>>((resolve) =>
      this.#answers.set(id, resolve),
    );
    this.send({ jsonrpc: "2.0", id, method, params });
    return answered;
  }

  /** Whether the adapter answered the agent's request `id` yet. */
  answered(id: number | string): boolean {
    return !this.#answers.has(id);
  }

  exit(exit: ProgramExit): void {
    if (this.#exited) return;
    this.#exited = true;
    this.#ended = exit;
    for (const listener of [...this.#exitListeners]) listener(exit);
  }

  #receive(frame: Record<string, unknown>) {
    if (this.#exited) return;
    this.sent.push(frame);
    const { id, method } = frame;
    const hasId = typeof id === "string" || typeof id === "number";
    if (typeof method !== "string") {
      const resolve = hasId ? this.#answers.get(id) : undefined;
      if (hasId && resolve) {
        this.#answers.delete(id);
        resolve(frame);
      }
      return;
    }
    if (!hasId) return;
    const call: Call = {
      id,
      method,
      params: (frame.params ?? {}) as Record<string, unknown>,
      answer: (result) => queueMicrotask(() => this.send({ jsonrpc: "2.0", id, result })),
      fail: (code, message) =>
        queueMicrotask(() => this.send({ jsonrpc: "2.0", id, error: { code, message } })),
    };
    const handler = this.#handlers.get(method);
    if (handler) return queueMicrotask(() => handler(call));
    const waiting = this.#waiting.findIndex((wait) => wait.method === method);
    if (waiting !== -1) return this.#waiting.splice(waiting, 1)[0]!.resolve(call);
    this.#unclaimed.push(call);
  }
}

/** A session's events as they come, and a wait for one. */
export class Heard {
  readonly events: AgentEvent[] = [];
  #waiting: { match: (event: AgentEvent) => boolean; resolve: (event: AgentEvent) => void }[] = [];

  constructor(session: AgentSession) {
    session.subscribe((event) => {
      this.events.push(event);
      const due = this.#waiting.filter((wait) => wait.match(event));
      this.#waiting = this.#waiting.filter((wait) => !wait.match(event));
      for (const wait of due) wait.resolve(event);
    });
  }

  /** The first event heard, or to come, that matches. */
  next(match: (event: AgentEvent) => boolean): Promise<AgentEvent> {
    const heard = this.events.find(match);
    if (heard) return Promise.resolve(heard);
    return new Promise((resolve) => this.#waiting.push({ match, resolve }));
  }

  /** The first event of `type`, heard or to come. */
  nextOf<T extends AgentEvent["type"]>(type: T): Promise<Extract<AgentEvent, { type: T }>> {
    return this.next((event) => event.type === type) as Promise<Extract<AgentEvent, { type: T }>>;
  }

  ended(turnId: string): Promise<AgentEvent> {
    return this.next((event) => event.type === "turn_ended" && event.turnId === turnId);
  }

  of<T extends AgentEvent["type"]>(type: T): Extract<AgentEvent, { type: T }>[] {
    return this.events.filter(
      (event): event is Extract<AgentEvent, { type: T }> => event.type === type,
    );
  }
}

/** Lets queued answers and what the adapter does with them run. */
export const flush = async (): Promise<void> => {
  for (let n = 0; n < 20; n++) await Promise.resolve();
};

/** Whether the process `pid` still runs. */
export function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The process numbers a stand-in wrote in `file`, one a line. */
export const numbersIn = (file: string): number[] =>
  existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number) : [];

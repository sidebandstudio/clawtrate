// The one owner of the connection to an engine: it says hello, follows the shell and the open
// tasks, folds what comes into the state, and after a drop reconnects and follows again from the
// sequences it holds. Every command carries an id, so one whose answer was lost is sent again once.
import {
  createStore,
  initialState,
  randomId,
  type ClawtrateState,
  type ConnectionSettings,
  type ConnectOptions,
  type Store,
  type Transcript,
} from "@clawtrate/core";
import {
  ENGINE_PROTOCOL,
  type ClientFrame,
  type Payload,
  type ShellBot,
} from "@clawtrate/engine/wire";
import { refusal, welcomed } from "./fold/connection.ts";
import { applyEvents, applyLive, fromSnapshot, type TaskRecord } from "./fold/record.ts";
import { foldShell } from "./fold/shell.ts";
import { loadingTranscript, transcriptOf } from "./fold/transcript.ts";
import { NotAvailable, OutcomeUnknownError } from "./errors.ts";
import type { HostClient } from "./host.ts";
import { decodeServerFrame, OPEN, type EngineSocket } from "./socket.ts";

/** The time and the timers the client uses; tests pass one they move by hand. */
export interface EngineClock {
  now(): number;
  /** Calls `fn` after `ms`; what it returns cancels that. */
  after(ms: number, fn: () => void): () => void;
}

const SYSTEM_CLOCK: EngineClock = {
  now: () => Date.now(),
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/** The first wait before a reconnect; each failed one doubles it, up to `RETRY_MAX_MS`. */
export const RETRY_FIRST_MS = 500;
export const RETRY_MAX_MS = 30_000;
export const NOT_CONNECTED = "Not connected to the engine.";

/** The engine refused a command, a read or a call, in its own words. */
export class EngineRefusal extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "EngineRefusal";
    this.reason = reason;
  }
}

/** A command the engine took: the sequence it reached and the ids it made, in order. */
export type Committed = { sequence: number; made: string[] };

type Request = Extract<ClientFrame, { t: "command" | "read" | "call" }>;

interface Pending {
  frame: Request;
  /** How many times it went out. */
  sends: number;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

export interface EngineClientOptions {
  /** A socket with the browser's shape, open on `url`. */
  open(url: string): EngineSocket;
  credential: string;
  clock?: EngineClock;
}

export interface EngineClient extends HostClient {
  readonly store: Store<ClawtrateState>;
  suspend(): void;
  retry(): void;
  disconnect(): void;
  command(kind: string, payload: Payload): Promise<Committed>;
  read(kind: string, payload: Payload): Promise<unknown>;
  call(kind: string, payload: Payload): Promise<unknown>;
  /** Follows a task for one more opener; the first one asks the engine for it. */
  follow(taskId: string): void;
  /** One opener less; the last one stops following it and drops its transcript. */
  unfollow(taskId: string): void;
  /** Reads a followed task again, whole. */
  reload(taskId: string): void;
  /** What the client holds of a followed task. */
  record(taskId: string): TaskRecord | undefined;
  /** A bot as the engine's latest shell has it, whatever its status. */
  bot(botId: string): ShellBot | undefined;
}

export function createEngineClient(options: EngineClientOptions): EngineClient {
  const { open, clock = SYSTEM_CLOCK } = options;
  let credential = options.credential;
  const store = createStore<ClawtrateState>(initialState);
  const pending = new Map<string, Pending>();
  const follows = new Map<string, number>();
  const records = new Map<string, TaskRecord>();
  const prefix = randomId();
  let count = 0;
  let bots: readonly ShellBot[] = [];
  let address: string | null = null;
  let socket: EngineSocket | null = null;
  let ready = false;
  let attempt = 0;
  let cancelRetry: (() => void) | null = null;

  const update = (change: (state: ClawtrateState) => ClawtrateState) => store.update(change);
  const connection = (change: Partial<ClawtrateState["connection"]>) =>
    update((state) => ({ ...state, connection: { ...state.connection, ...change } }));
  const send = (frame: ClientFrame) => socket?.send(JSON.stringify(frame));

  const setTranscript = (taskId: string, transcript: Transcript | undefined) =>
    update((state) => {
      const transcripts = { ...state.transcripts };
      if (transcript === undefined) delete transcripts[taskId];
      else transcripts[taskId] = transcript;
      return { ...state, transcripts };
    });
  const setRecord = (taskId: string, record: TaskRecord) => {
    if (records.get(taskId) === record) return;
    records.set(taskId, record);
    setTranscript(taskId, transcriptOf(taskId, record, clock.now()));
  };

  const followFrame = (taskId: string): ClientFrame => {
    const held = records.get(taskId);
    return held === undefined
      ? { t: "follow", stream: "task", taskId }
      : { t: "follow", stream: "task", taskId, after: held.sequence };
  };

  /** Every request still waiting fails: one that went out may have taken effect. */
  const failPending = (keep: (entry: Pending) => boolean = () => false) => {
    for (const [id, entry] of pending) {
      if (keep(entry)) continue;
      pending.delete(id);
      entry.reject(entry.sends > 0 ? new OutcomeUnknownError() : new Error(NOT_CONNECTED));
    }
  };

  const receive = (data: unknown) => {
    const frame = decodeServerFrame(data);
    if (frame === undefined) return;
    switch (frame.t) {
      case "welcome": {
        ready = true;
        attempt = 0;
        connection({ ...welcomed(store.get().connection, frame, clock.now()) });
        send({ t: "follow", stream: "shell" });
        for (const taskId of follows.keys()) send(followFrame(taskId));
        for (const entry of pending.values()) {
          send(entry.frame);
          entry.sends += 1;
        }
        return;
      }
      case "refused":
        address = null;
        connection({ status: "error", error: refusal(frame.reason), retryAt: null });
        return failPending();
      case "result":
      case "answer": {
        const entry = pending.get(frame.id);
        if (entry === undefined) return;
        pending.delete(frame.id);
        if (!frame.ok) {
          const unknown = frame.reason === `unknown ${entry.frame.t}`;
          return entry.reject(unknown ? new NotAvailable() : new EngineRefusal(frame.reason));
        }
        if (frame.t === "answer") return entry.resolve(frame.value);
        return entry.resolve({ sequence: frame.sequence, made: frame.made });
      }
      case "shell": {
        bots = frame.bots;
        const { gatewayId, target, connectedAt } = store.get().connection;
        return update((state) => foldShell(state, frame, { gatewayId, target, connectedAt }));
      }
      case "task.snapshot":
        if (follows.has(frame.taskId))
          setRecord(frame.taskId, fromSnapshot(frame, records.get(frame.taskId)));
        return;
      case "task.events":
      case "task.live": {
        const held = records.get(frame.taskId);
        if (held === undefined || !follows.has(frame.taskId)) return;
        setRecord(
          frame.taskId,
          frame.t === "task.live" ? applyLive(held, frame) : applyEvents(held, frame.events),
        );
        return;
      }
    }
  };

  const dropped = (from: EngineSocket) => {
    if (from !== socket) return;
    socket = null;
    ready = false;
    if (address === null) return;
    // Sent twice, or a call (which writes outside the record): its outcome is not known.
    failPending((entry) => entry.sends < (entry.frame.t === "call" ? 1 : 2));
    const wait = Math.min(RETRY_FIRST_MS * 2 ** attempt, RETRY_MAX_MS);
    attempt += 1;
    connection({ status: "reconnecting", retryAt: clock.now() + wait });
    cancelRetry = clock.after(wait, () => {
      cancelRetry = null;
      openSocket();
    });
  };

  const openSocket = () => {
    if (address === null) return;
    const opened = open(address);
    socket = opened;
    opened.onopen = () => {
      if (opened === socket) send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    };
    opened.onmessage = (event: { data: unknown }) => {
      if (opened === socket) receive(event.data);
    };
    opened.onclose = () => dropped(opened);
    opened.onerror = () => {};
  };

  /** Closes the socket this client chose to close: nothing reconnects by itself. */
  const close = () => {
    cancelRetry?.();
    cancelRetry = null;
    const closing = socket;
    socket = null;
    ready = false;
    closing?.close();
    failPending();
  };

  const request = (t: Request["t"], kind: string, payload: Payload) =>
    new Promise<unknown>((resolve, reject) => {
      if (address === null) return reject(new Error(NOT_CONNECTED));
      const frame = { t, id: `${prefix}:${++count}`, kind, payload };
      const entry: Pending = { frame, sends: 0, resolve, reject };
      pending.set(frame.id, entry);
      if (!ready || socket?.readyState !== OPEN) return;
      send(frame);
      entry.sends = 1;
    });

  const client: EngineClient = {
    store,
    get state() {
      return store.get();
    },
    async start() {},
    async savedSettings(): Promise<ConnectionSettings | null> {
      return address === null ? null : { url: address, token: null };
    },
    async connect({ url, token }: ConnectOptions) {
      close();
      if (token) credential = token;
      const target = store.get().connection.target + 1;
      const fresh = url !== store.get().connection.gatewayUrl;
      if (fresh) records.clear();
      address = url;
      attempt = 0;
      update((state) => ({
        ...(fresh ? { ...initialState, transcripts: openTranscripts() } : state),
        connection: {
          ...(fresh ? initialState : state).connection,
          status: "connecting",
          gatewayUrl: url,
          target,
          error: null,
          retryAt: null,
        },
      }));
      openSocket();
    },
    suspend() {
      close();
      connection({ status: "disconnected", retryAt: null });
    },
    retry() {
      if (address === null || socket !== null) return;
      cancelRetry?.();
      cancelRetry = null;
      connection({ status: "connecting", retryAt: null });
      openSocket();
    },
    disconnect() {
      close();
      address = null;
      records.clear();
      const { target } = store.get().connection;
      update(() => ({
        ...initialState,
        transcripts: openTranscripts(),
        connection: { ...initialState.connection, status: "disconnected", target: target + 1 },
      }));
    },
    stop() {
      close();
      address = null;
    },
    command: (kind, payload) => request("command", kind, payload) as Promise<Committed>,
    read: (kind, payload) => request("read", kind, payload),
    call: (kind, payload) => request("call", kind, payload),
    follow(taskId) {
      const openers = follows.get(taskId) ?? 0;
      follows.set(taskId, openers + 1);
      if (openers > 0) return;
      setTranscript(taskId, loadingTranscript(taskId));
      if (ready) send(followFrame(taskId));
    },
    unfollow(taskId) {
      const openers = follows.get(taskId) ?? 0;
      if (openers > 1) return void follows.set(taskId, openers - 1);
      if (openers === 0) return;
      follows.delete(taskId);
      records.delete(taskId);
      if (ready) send({ t: "unfollow", stream: "task", taskId });
      setTranscript(taskId, undefined);
    },
    reload(taskId) {
      if (!follows.has(taskId)) return;
      records.delete(taskId);
      setTranscript(taskId, loadingTranscript(taskId));
      if (ready) send(followFrame(taskId));
    },
    record: (taskId) => records.get(taskId),
    bot: (botId) => bots.find((bot) => bot.id === botId),
  };

  /** Each followed task starts again as loading, as on another engine. */
  function openTranscripts(): Record<string, Transcript> {
    return Object.fromEntries([...follows.keys()].map((key) => [key, loadingTranscript(key)]));
  }

  return client;
}

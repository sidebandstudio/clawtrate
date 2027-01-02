// The main process's side of the engine's own process (`utility.ts`): it makes an owner's secret
// for each start, hands it over the process's parent port, follows the engine where it listens,
// starts it again when it ends unasked, and stops it when the app quits.
import { serveComputer, type ComputerReply } from "./computer.ts";
import type { LocalWorkRequest, LocalWorkResult, WorkJoinResult } from "@clawtrate/core";
import type { ComputerHost } from "@clawtrate/engine";
import { FILE_NOT_REMOVED_LINE } from "@clawtrate/engine/file-not-removed";
import { RETRY_FIRST_MS, RETRY_MAX_MS, type EngineClock } from "@clawtrate/engine-client";
import { randomBytes } from "node:crypto";
import { startEngineRuntime } from "../host/engine-runtime.ts";
import type { EngineHostRuntime } from "../host/runtime.ts";
import type { EngineAgents } from "./mode.ts";
import type {
  EngineFileNotRemoved,
  EngineHeld,
  EngineNotStarted,
  EnginePortTaken,
  EngineReady,
  EngineStart,
  EngineStop,
  JoinWork,
  LocalWork,
  LocalWorkReply,
  WorkJoined,
  PauseRuns,
  RunsPaused,
} from "./utility.ts";

/** What is used of Electron's utility process, `Port` being the port it is handed. */
export interface EngineChild<Port> {
  postMessage(message: EngineStart, transfer: Port[]): void;
  once(event: "exit", listener: (code: number) => void): unknown;
  kill(): boolean;
}

/** What is used of the main process's end of a `MessageChannelMain`. */
export interface EngineChannelPort {
  on(event: "message", listener: (event: { data: unknown }) => void): unknown;
  postMessage(message: EngineStop | PauseRuns | ComputerReply | JoinWork | LocalWork): void;
  start(): void;
  close(): void;
}

export interface EngineProcessOptions<Port> {
  /** The engine's folder, the same at every start. */
  home: string;
  /** Which agents the engine gets, the same at every start (`engineAgents`). */
  agents: EngineAgents;
  /** Whether it reaches the person's own home, the same at every start (`engineReachesHome`). */
  reachesHome?: boolean;
  computerHost?: ComputerHost;
  /** Starts the utility process, with no arguments of ours. */
  fork(): EngineChild<Port>;
  /** A new channel: the first port stays here, the second goes to the engine. */
  channel(): { port1: EngineChannelPort; port2: Port };
  /** Each time the engine listens: once it has started, and again after each restart. */
  listening(engine: ListeningEngine): void;
  /**
   * Each time its process ends unasked: until it listens again, nothing reaches for it. `diskFull`:
   * a full disk kept its restart closed, and it is started again by itself (`FULL_LOOK_MS`).
   */
  down(diskFull: boolean): void;
  /**
   * A restart found the port it keeps held by another program: true starts it again at once, false
   * leaves it down for the app to leave. Without it, it stays down.
   */
  portTaken?(port: number): boolean;
  /**
   * A restart found the engine holding its record closed (`EngineHeld`), not for a full disk: true
   * starts it again at once, which tries again; false leaves it down for the app to leave. Without
   * it, it stays down.
   */
  held?(held: Omit<EngineHeld, "type" | "code">): boolean | Promise<boolean>;
  clock?: EngineClock;
}

/** An engine that listens: where, as which engine, and the owner's secret of its own start. */
export interface ListeningEngine {
  port: number;
  engineId: string;
  /** The engine it was copied from, for one that came from another Mac (`Engine.copiedFrom`). */
  copiedFrom?: string;
  /** Made for this start alone, and dropped once its process ends. */
  ownerSecret: string;
  /** The schema it keeps its record in, when it says it. */
  schema?: number;
}

export interface EngineProcess {
  /** Where the engine first listens; rejects when the process ends or is stopped before that. */
  ready: Promise<ListeningEngine>;
  /** The engine listening now; null while its process is starting, down or stopping. */
  running(): ListeningEngine | null;
  localWork(request: LocalWorkRequest): Promise<LocalWorkResult>;
  joinWork(text: string): Promise<WorkJoinResult>;
  /**
   * For an update about to end the engine: with `true`, resolves once it starts no run, or without
   * that when none listens. A live process that fails to confirm returns false. Turning it off releases waiting runs.
   * `holdsAnswers`: it takes no answer either (`Engine.pauseRuns`).
   */
  pauseRuns(on: boolean, startsOnly?: boolean, holdsAnswers?: boolean): Promise<boolean | void>;
  /** Asks the engine to stop, and ends its process only when it hasn't by `STOP_WAIT_MS`. */
  stop(): Promise<void>;
  /** A start waiting for its timer begins now (the person's Try again); any other is left as it is. */
  startNow(): void;
}

/** How long an update waits for the engine to say that it starts no run. */
export const PAUSE_WAIT_MS = 2_000;
/** A local read or Leave only needs a reply from this process's own engine. */
const LOCAL_WORK_WAIT_MS = 10_000;
/** How long a stop waits for the engine to close itself; past it, the process is ended. */
export const STOP_WAIT_MS = 5_000;
/** How long the end of the process is waited for after that. */
export const KILL_WAIT_MS = 2_000;
/** How long the engine stays up before an exit counts as a fresh one, its wait from the start. */
export const STEADY_MS = 60_000;
/** How long an engine a full disk keeps closed waits before it is started again. */
export const FULL_LOOK_MS = 5 * 60_000;

const SYSTEM_CLOCK: EngineClock = {
  now: () => Date.now(),
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/** The engine didn't start: another program holds the port it keeps for its devices. */
export class EnginePortTakenError extends Error {
  readonly code = "PORT_TAKEN";
  readonly port: number;
  constructor(port: number) {
    super(`Port ${port} is in use by another program.`);
    this.name = "EnginePortTakenError";
    this.port = port;
  }
}

/**
 * The engine didn't start: it holds its record closed, as it was before this version changed it
 * (`failing`; as this version changed it where the copy is gone), or unchanged for want of a copy
 * (`no-copy`), or as it was found where it can't read or change a file it needs (`blocked`), or it
 * had no room to change it or to put it back (`no-space`), or a newer version opened it
 * (`too-new`). Told apart from a start still under way and from an engine that can't be reached by
 * this code alone.
 */
export class EngineHeldError extends Error {
  readonly code = "HELD";
  readonly why: EngineHeld["why"];
  /** What the engine said of it by its fields, for the app's own words (`heldDetail`). */
  readonly held: Omit<EngineHeld, "type" | "code">;
  constructor(
    why: EngineHeld["why"],
    held: Omit<EngineHeld, "type" | "code" | "why"> = {},
    logged = false,
  ) {
    super(
      why === "failing"
        ? `The engine failed to start after changing its record, and ${held.copyGone ? "could not put it back" : "put it back"}.`
        : why === "no-space"
          ? "The engine had no room to change its record or to put it back."
          : why === "too-new"
            ? "A newer version of Clawtrate opened the record."
            : why === "blocked"
              ? `The engine is staying closed.${held.reason === undefined ? "" : ` ${held.reason}`}`
              : "The engine could not keep a copy of its record before changing it.",
    );
    // The reason is in the log already: here it would be said twice, in words made for the box.
    if (logged) this.message = "The engine is staying closed.";
    this.name = "EngineHeldError";
    this.why = why;
    this.held = { why, ...held };
  }
}

/** The engine didn't start: a file it keeps its record in is damaged. */
export class EngineDamagedError extends Error {
  constructor() {
    super("A file of the engine's record is damaged.");
    this.name = "EngineDamagedError";
  }
}

const isHeld = (data: unknown): data is EngineHeld => {
  const failed = data as Partial<EngineHeld> | null;
  const whole = (value: unknown) => value === undefined || Number.isSafeInteger(value);
  return (
    failed?.type === "failed" &&
    failed.code === "HELD" &&
    ["failing", "no-copy", "blocked", "no-space", "too-new"].includes(failed.why!) &&
    whole(failed.failures) &&
    whole(failed.needed) &&
    whole(failed.free) &&
    (failed.copyGone === undefined || failed.copyGone === true) &&
    (failed.record === undefined || failed.record === true) &&
    (failed.diskFull === undefined || failed.diskFull === true) &&
    (failed.reason === undefined ||
      (typeof failed.reason === "string" && failed.reason.length <= 500))
  );
};

/** What the held engine's fields carry on, past its code. */
const heldFields = ({ failures, reason, needed, free, copyGone, record }: EngineHeld) => ({
  ...(failures !== undefined && { failures }),
  ...(reason !== undefined && { reason }),
  ...(needed !== undefined && free !== undefined && { needed, free }),
  ...(copyGone && { copyGone }),
  ...(record && { record }),
});

const isPortTaken = (data: unknown): data is EnginePortTaken => {
  const failed = data as Partial<EnginePortTaken> | null;
  return failed?.type === "failed" && failed.code === "PORT_TAKEN" && Number.isInteger(failed.port);
};

const isNotStarted = (data: unknown): data is EngineNotStarted => {
  const failed = data as Partial<EngineNotStarted> | null;
  return (
    failed?.type === "failed" &&
    failed.code === "ERROR" &&
    typeof failed.message === "string" &&
    (failed.reason === undefined || typeof failed.reason === "string") &&
    (failed.damaged === undefined || failed.damaged === true)
  );
};

const isReady = (data: unknown): data is EngineReady => {
  const ready = data as Partial<EngineReady> | null;
  return (
    ready?.type === "ready" &&
    Number.isInteger(ready.port) &&
    typeof ready.engineId === "string" &&
    (ready.schema === undefined || Number.isInteger(ready.schema))
  );
};

/** Exactly `{ type: "file-not-removed" }`: a message with anything more is not one. */
const isFileNotRemoved = (data: unknown): data is EngineFileNotRemoved =>
  typeof data === "object" &&
  data !== null &&
  Object.keys(data).length === 1 &&
  (data as Partial<EngineFileNotRemoved>).type === "file-not-removed";

/** Lines of `sayFileNotRemoved` still being written; while any is, `dropped` is on standard error. */
let saying = 0;
const dropped = (): void => {
  saying = 0;
};

/**
 * Writes `[engine]` and `FILE_NOT_REMOVED_LINE` to standard error. A write that fails, as each one
 * does once a pipe's reader has closed, is dropped, whether it throws or standard error reports it
 * as its `error` after: one listener takes that report, and is on standard error only while the
 * line is being written, so other writes there fail as before.
 */
function sayFileNotRemoved(): void {
  const { stderr } = process;
  if (stderr.destroyed || stderr.errored !== null) return;
  if (saying === 0) stderr.once("error", dropped);
  saying += 1;
  const written = (): void => {
    // None left when `dropped` took the report.
    if (saying === 0) return;
    saying -= 1;
    if (saying === 0) stderr.off("error", dropped);
  };
  try {
    // A failed write is reported after its callback, and `dropped` takes the report.
    stderr.write(`[engine] ${FILE_NOT_REMOVED_LINE}\n`, (error) => {
      if (!error) written();
    });
  } catch {
    written();
  }
}

export function startEngineProcess<Port>(options: EngineProcessOptions<Port>): EngineProcess {
  const { clock = SYSTEM_CLOCK } = options;
  let first: { resolve(engine: ListeningEngine): void; reject(error: Error): void };
  const ready = new Promise<ListeningEngine>((resolve, reject) => (first = { resolve, reject }));
  let listened = false;
  /** The engine listening now, with its start's secret. */
  let up: ListeningEngine | null = null;
  /** When the running engine last said it listens; null until it has. */
  let upAt: number | null = null;
  let port: number | undefined;
  let child: {
    process: EngineChild<Port>;
    port: EngineChannelPort;
    exited: Promise<number>;
    endComputer: (() => void) | undefined;
  } | null = null;
  /** The pauses the engine hasn't confirmed yet, each by its message's id. */
  const pausing = new Map<number, () => void>();
  let requestId = 0;
  const pendingWork = new Map<number, (result: LocalWorkResult) => void>();
  const clearWork = () => {
    for (const answer of pendingWork.values()) answer("unavailable");
  };
  let joining: ((result: WorkJoinResult) => void) | undefined;
  let attempt = 0;
  let cancelRestart: (() => void) | null = null;
  let stopping: Promise<void> | null = null;

  const wait = (ms: number) => new Promise<void>((resolve) => clock.after(ms, resolve));

  const startAfter = (ms: number) => {
    cancelRestart = clock.after(ms, () => {
      cancelRestart = null;
      start();
    });
  };

  const start = () => {
    // A secret of this start's own: one caught from an earlier start opens nothing here.
    const secret = randomBytes(32).toString("base64url");
    const { port1, port2 } = options.channel();
    const forked = options.fork();
    const endComputer = options.computerHost && serveComputer(port1, options.computerHost);
    const exited = new Promise<number>((resolve) => forked.once("exit", resolve));
    child = { process: forked, port: port1, exited, endComputer };
    /** The port the engine kept, when this start found it taken. */
    let taken: number | undefined;
    /** Why the engine holds its record closed, when this start found it so. */
    let heldWhy: EngineHeld | undefined;
    void exited.then(async (code) => {
      if (child?.process === forked) child = null;
      up = null;
      clearWork();
      joining?.("unconfirmed");
      joining = undefined;
      endComputer?.();
      port1.close();
      if (stopping !== null) return;
      if (!listened)
        return first.reject(
          new Error(`The engine stopped before it listened. Its exit code was ${code}.`),
        );
      const full = heldWhy?.diskFull === true;
      options.down(full);
      // A restart that found its port taken waits for no timer: the person is asked.
      if (taken !== undefined) {
        if (options.portTaken?.(taken) === true) start();
        return;
      }
      // One a full disk held is tried again by itself: nobody may be there to ask. Its starts leave
      // nothing behind, and Try again (`startNow`) needn't wait.
      if (full) return startAfter(FULL_LOOK_MS);
      // Any other held one would only hold again, so the person is asked.
      if (heldWhy !== undefined) {
        const again = await options.held?.({ why: heldWhy.why, ...heldFields(heldWhy) });
        if (again && stopping === null && child === null) start();
        return;
      }
      // Unasked: again, in the same home with a secret of its own, after a wait that grows to a
      // cap. Only an engine that stayed up a while starts the wait over; one that ends soon after
      // it listens waits longer each time.
      if (upAt !== null && clock.now() - upAt >= STEADY_MS) attempt = 0;
      upAt = null;
      const delay = Math.min(RETRY_FIRST_MS * 2 ** attempt, RETRY_MAX_MS);
      attempt += 1;
      startAfter(delay);
    });
    port1.on("message", ({ data }) => {
      // A sweep left a stored file it can't remove: said in the app's log in these words alone,
      // whenever it comes, before the engine listens too.
      if (isFileNotRemoved(data)) return sayFileNotRemoved();
      const reply = data as Partial<WorkJoined | LocalWorkReply> | null;
      if (
        reply?.type === "local-work-result" &&
        child?.process === forked &&
        typeof reply.id === "number"
      ) {
        pendingWork.get(reply.id)?.(reply.result === undefined ? "unavailable" : reply.result);
        return;
      }
      if (reply?.type === "work-joined" && child?.process === forked) {
        joining?.(reply.result ?? "unconfirmed");
        joining = undefined;
        return;
      }
      const paused = data as Partial<RunsPaused> | null;
      if (paused?.type === "runs-paused" && child?.process === forked) {
        if (typeof paused.id === "number") pausing.get(paused.id)?.();
        return;
      }
      if (isHeld(data) && child?.process === forked) {
        heldWhy = data;
        if (!listened) first.reject(new EngineHeldError(data.why, heldFields(data)));
        // Its process waits for this to end, as for a taken port.
        return port1.postMessage({ type: "stop" });
      }
      if (isPortTaken(data) && child?.process === forked) {
        taken = data.port;
        if (!listened) first.reject(new EnginePortTakenError(data.port));
        // Its process waits for this to end; on a restart, its exit asks the person (`portTaken`).
        return port1.postMessage({ type: "stop" });
      }
      if (isNotStarted(data) && child?.process === forked) {
        console.error(`[engine] ${data.message}`);
        // At the app's own start the person is told why, where that is known.
        const { damaged, reason } = data;
        if (!listened && damaged) first.reject(new EngineDamagedError());
        else if (!listened && reason !== undefined)
          first.reject(new EngineHeldError("blocked", { reason, record: true }, true));
        // Its process waits for this to end, as for a taken port.
        return port1.postMessage({ type: "stop" });
      }
      if (!isReady(data) || stopping !== null || child?.process !== forked) return;
      listened = true;
      upAt = clock.now();
      port = data.port;
      const { copiedFrom, schema } = data;
      up = {
        ...{ port: data.port, engineId: data.engineId, ownerSecret: secret },
        ...(typeof copiedFrom === "string" && { copiedFrom }),
        ...(schema !== undefined && { schema }),
      };
      first.resolve(up);
      options.listening(up);
    });
    port1.start();
    // The secret goes over this port alone: never in arguments, the environment or a file.
    forked.postMessage(
      {
        home: options.home,
        secret,
        ...(port === undefined ? {} : { port }),
        agents: options.agents,
        ...(options.computerHost && { useComputer: true as const }),
        ...(options.computerHost?.activity && { computerActivity: true as const }),
        reachesHome: options.reachesHome === true,
      },
      [port2],
    );
  };

  start();
  return {
    ready,
    running: () => up,
    async localWork(request) {
      // Leave can overlap the Computers page's read. Don't queue polls behind a stalled engine.
      if (!up || !child || !options.reachesHome || stopping || pendingWork.size >= 2)
        return "unavailable";
      const { port } = child;
      const id = ++requestId;
      return new Promise<LocalWorkResult>((resolve) => {
        const answer = (result: LocalWorkResult) => {
          pendingWork.delete(id);
          cancel();
          resolve(result);
        };
        const cancel = clock.after(LOCAL_WORK_WAIT_MS, () => answer("unavailable"));
        pendingWork.set(id, answer);
        try {
          port.postMessage({ type: "local-work", id, request });
        } catch {
          answer("unavailable");
        }
      });
    },
    async joinWork(text) {
      if (!up || !child || joining || !options.reachesHome || stopping) return "unavailable";
      const { port } = child;
      return new Promise<WorkJoinResult>((resolve) => {
        joining = resolve;
        try {
          port.postMessage({ type: "join-work", text });
        } catch {
          joining = undefined;
          resolve("unconfirmed");
        }
      });
    },
    startNow: () => {
      if (stopping !== null || cancelRestart === null) return;
      cancelRestart();
      cancelRestart = null;
      start();
    },
    async pauseRuns(on, startsOnly, holdsAnswers) {
      if (up === null || child === null) return;
      const { port: there, exited } = child;
      const id = ++requestId;
      // Let go of before it was confirmed, a pause no longer holds: its confirmation comes too late.
      if (!on) pausing.clear();
      const said = new Promise<void>((resolve) => on && pausing.set(id, resolve));
      there.postMessage({
        type: "pause-runs",
        id,
        on,
        ...(startsOnly && { startsOnly: true }),
        ...(holdsAnswers && { holdsAnswers: true }),
      });
      if (on) {
        const confirmed = await Promise.race([
          said.then(() => true),
          exited.then(() => false),
          wait(PAUSE_WAIT_MS).then(() => false),
        ]);
        pausing.delete(id);
        return confirmed && child?.port === there;
      }
    },
    stop: () =>
      (stopping ??= (async () => {
        cancelRestart?.();
        up = null;
        clearWork();
        if (!listened) first.reject(new Error("The engine was stopped before it listened."));
        const running = child;
        if (running === null) return;
        running.endComputer?.();
        running.port.postMessage({ type: "stop" });
        const closed = await Promise.race([
          running.exited.then(() => true),
          wait(STOP_WAIT_MS).then(() => false),
        ]);
        if (closed) return;
        // Only this process, and only once it hasn't closed in time.
        running.process.kill();
        await Promise.race([running.exited, wait(KILL_WAIT_MS)]);
      })()),
  };
}

export interface DesktopEngine {
  localWork?: EngineProcess["localWork"];
  joinWork?: EngineProcess["joinWork"];
  /** The runtime, once its client is on the engine; rejects when that never comes or a stop did. */
  started: Promise<EngineHostRuntime>;
  /** As the process's (`EngineProcess.pauseRuns`). */
  pauseRuns(on: boolean, startsOnly?: boolean, holdsAnswers?: boolean): Promise<boolean | void>;
  /**
   * The schema the engine keeps its record in, as it last said: known while it is down too, since the
   * one started again is the same. Undefined until one says it.
   */
  schema?(): number | undefined;
  /** Closes the client once there is one, then stops the engine's process, from its very start. */
  stop(): Promise<void>;
}

/** How long a socket lost while the engine's process still runs waits before going back. */
export const DROP_GRACE_MS = 1_000;

/**
 * The desktop app's runtime on the engine in its own process. Its client dials the engine only
 * where and when the process says it listens, with that start's secret, and is let in only by
 * that engine: while the process is down it waits, and reaches for nothing. The process can be
 * stopped from the moment it starts.
 */
export function startDesktopEngine<Port>(
  options: Omit<EngineProcessOptions<Port>, "listening" | "down"> & {
    /** The version the app runs (`app.getVersion()`), as the host info says it. */
    version: string;
  },
): DesktopEngine {
  const { clock = SYSTEM_CLOCK, version, ...processOptions } = options;
  let runtime: EngineHostRuntime | undefined;
  let stopping: Promise<void> | null = null;
  let schema: number | undefined;
  const reattach = (engine: ListeningEngine) =>
    void runtime?.reattach(engine).catch((error: unknown) => {
      console.error(`[engine] ${error instanceof Error ? error.message : String(error)}`);
    });
  const engine = startEngineProcess({
    ...processOptions,
    clock,
    listening: (engine) => {
      schema = engine.schema ?? schema;
      reattach(engine);
    },
    down: (diskFull) => runtime?.detach(diskFull),
  });
  // A socket lost while the process runs: back to the engine listening now, if one still is
  // (when the process has ended meanwhile, the next start's `listening` brings the client back).
  const dropped = () =>
    clock.after(DROP_GRACE_MS, () => {
      const listening = engine.running();
      if (listening !== null && runtime?.client.state.connection.status !== "connected")
        reattach(listening);
    });
  // A window's Try again: back to the engine listening now, or its process started again at once.
  const retry = () => {
    const listening = engine.running();
    if (listening !== null) reattach(listening);
    else engine.startNow();
  };
  const started = (async () => {
    try {
      const listening = await engine.ready;
      const made = await startEngineRuntime({
        kind: "desktop",
        displayName: "Clawtrate Desktop",
        version,
        engine: { ...listening, bundledEngine: true, dropped, retry },
      });
      if (stopping !== null) {
        await made.stop();
        throw new Error("The engine was stopped while it started.");
      }
      return (runtime = made);
    } catch (error) {
      await engine.stop();
      throw error;
    }
  })();
  return {
    started,
    pauseRuns: engine.pauseRuns,
    joinWork: engine.joinWork,
    localWork: engine.localWork,
    schema: () => schema,
    stop: () =>
      (stopping ??= (async () => {
        await runtime?.stop();
        await engine.stop();
      })()),
  };
}

/** What is used of Electron's `dialog` to say the engine couldn't start. */
export interface StartFailureDialog {
  showErrorBox(title: string, content: string): void;
  showMessageBoxSync(options: {
    type: "error";
    title: string;
    message: string;
    detail: string;
    buttons: string[];
    defaultId: number;
    cancelId: number;
  }): number;
}

const START_FAILED = "Clawtrate couldn't start";

/** The button that leaves the app: the word Electron's menu gives its `quit` role there. */
export const quitWord = (platform: NodeJS.Platform): string =>
  platform === "win32" ? "Exit" : "Quit";

/**
 * Says another program holds the engine's `port`. True for "Try again", the default; the other
 * button, which Esc and a close box press too, is false.
 */
export function tryAgainOnTakenPort(
  dialog: StartFailureDialog,
  port: number,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const choice = dialog.showMessageBoxSync({
    type: "error",
    title: START_FAILED,
    message: START_FAILED,
    detail: `Another program is using port ${port}, which your phone and other apps connect through. Close it, then try again.`,
    buttons: ["Try again", quitWord(platform)],
    defaultId: 0,
    cancelId: 1,
  });
  return choice === 0;
}

const megabytes = (bytes: number): number => Math.ceil(bytes / (1024 * 1024));

/** A reason as the middle of a sentence: its own last full stop dropped. */
const clause = (reason: string): string => reason.trim().replace(/[.]+$/, "");

/** What the app says when its engine holds its record closed, from what the engine said of it. */
export function heldDetail(
  held: Omit<EngineHeld, "type" | "code">,
  platform: NodeJS.Platform = process.platform,
): string {
  if (held.why === "too-new") {
    return "These chats need a newer Clawtrate. Open the newer copy or install the latest version.";
  }
  if (held.why === "no-space") {
    return "Not enough space to update your chats. Free up some space, then try again. Your chats are safe.";
  }
  const here = platform === "darwin" ? "this Mac" : "this computer";
  const reason = held.reason === undefined ? "" : ` ${clause(held.reason)}.`;
  if (held.why === "blocked") {
    const what = held.record ? "open your chats" : "go on with this update";
    return `Clawtrate can't ${what} yet.${reason} Your chats are safe. Fix that, then try again. If it goes on, restart ${here}.`;
  }
  if (held.why === "no-copy") {
    if (held.needed !== undefined && held.free !== undefined) {
      return `Clawtrate needs ${megabytes(held.needed)} MB free to keep a copy of its records before this update changes them, and ${here} has ${megabytes(held.free)} MB, so the update wasn't installed. Free some space, then try again.`;
    }
    return `Clawtrate couldn't keep a copy of its records before this update changes them, so the update wasn't installed.${reason} Try again, or reinstall the version of Clawtrate you had before.`;
  }
  if (held.copyGone) {
    // The version before can't open these records, so going back to it is no way out.
    const last =
      held.reason === undefined
        ? "Try again."
        : `The last failure: ${clause(held.reason)}. Fix that and try again.`;
    return `Clawtrate's engine failed to start ${held.failures ?? 3} times after this update and stopped trying. It couldn't put its records back as they were, because the copy it made first is gone or can't be used. The records are still here, changed for this version, so the version you had before can't open them. ${last} If that doesn't help, install a newer version of Clawtrate once there is one.`;
  }
  const failed = `Clawtrate's engine failed to start ${held.failures ?? 3} times after this update, so it put its records back and stopped trying.`;
  return held.reason === undefined
    ? `${failed} Try again, or reinstall the version of Clawtrate you had before.`
    : `${failed} The last failure: ${clause(held.reason)}. Fix that and try again, or reinstall the version of Clawtrate you had before.`;
}

/** Opens `page`, or says `otherwise` where the browser couldn't open. */
async function openOrSay(
  dialog: StartFailureDialog,
  page: string,
  otherwise: string,
  openExternal?: (url: string) => Promise<void>,
): Promise<void> {
  try {
    if (openExternal) return await openExternal(page);
  } catch {
    // Leave an address the person can use.
  }
  dialog.showErrorBox(START_FAILED, otherwise);
}

/**
 * Only "Try again" starts this copy again. If only a newer one can read the chats,
 * wait for the download page to open before the app exits.
 */
export async function tryAgainWhenHeld(
  dialog: StartFailureDialog,
  held: Omit<EngineHeld, "type" | "code">,
  platform: NodeJS.Platform = process.platform,
  openExternal?: (url: string) => Promise<void>,
): Promise<boolean> {
  const newer = held.why === "too-new";
  const choice = dialog.showMessageBoxSync({
    type: "error",
    title: START_FAILED,
    message: START_FAILED,
    detail: heldDetail(held, platform),
    buttons: [newer ? "Get latest version" : "Try again", quitWord(platform)],
    defaultId: 0,
    cancelId: 1,
  });
  if (choice !== 0) return false;
  if (!newer) return true;
  const page = "https://clawtrate.dev/download/";
  await openOrSay(dialog, page, `Get the latest version of Clawtrate at ${page}`, openExternal);
  return false;
}

const REOPEN = "Reopen Clawtrate";
const GET_HELP = "Get help";
/** The docs' part on what goes wrong (`TROUBLESHOOTING_URL` in the interface). */
const HELP_PAGE = "https://clawtrate.dev/docs/#troubleshooting";

/**
 * Says that the chats' file is `damaged`, or that nobody knows why Clawtrate didn't start. True for
 * "Reopen Clawtrate", which a damaged file doesn't offer: it would only be found again. "Get help"
 * opens the docs, and the box comes back.
 */
async function reopenWhenNotStarted(
  dialog: StartFailureDialog,
  damaged: boolean,
  leaving: () => boolean,
  openExternal?: (url: string) => Promise<void>,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const here = platform === "darwin" ? "this Mac" : "this computer";
  const buttons = [...(damaged ? [] : [REOPEN]), GET_HELP, quitWord(platform)];
  while (!leaving()) {
    const choice = dialog.showMessageBoxSync({
      type: "error",
      title: START_FAILED,
      message: START_FAILED,
      detail: damaged
        ? "A file with your chats is damaged, so Clawtrate can't open them. It hasn't deleted anything. Get help says how to report this."
        : `Clawtrate couldn't find out why. Reopen it. If this comes up again, restart ${here} or choose Get help.`,
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
    });
    if (buttons[choice] !== GET_HELP) return buttons[choice] === REOPEN;
    await openOrSay(dialog, HELP_PAGE, `Find help at ${HELP_PAGE}`, openExternal);
  }
  return false;
}

/**
 * Starts the engine with `start`, and says so when it can't. When another program holds its port,
 * "Try again" starts it again (each start with a secret of its own); the other button, or any
 * other failure after its message, resolves null for the app to leave. Reopen schedules a fresh
 * launch after that exit, and Get help opens the docs. Nothing is said once the app is `leaving`.
 */
export async function startSayingWhy<T>(
  start: () => Promise<T>,
  dialog: StartFailureDialog,
  leaving: () => boolean,
  reopen: () => void,
  openExternal?: (url: string) => Promise<void>,
): Promise<T | null> {
  for (;;) {
    try {
      return await start();
    } catch (error) {
      if (leaving()) return null;
      console.error(`[engine] ${error instanceof Error ? error.message : String(error)}`);
      if (error instanceof EngineHeldError) {
        const again = await tryAgainWhenHeld(dialog, error.held, process.platform, openExternal);
        if (!again || leaving()) return null;
        continue;
      }
      if (!(error instanceof EnginePortTakenError)) {
        const damaged = error instanceof EngineDamagedError;
        const again = await reopenWhenNotStarted(dialog, damaged, leaving, openExternal);
        if (again && !leaving()) {
          try {
            reopen();
          } catch {
            dialog.showErrorBox(START_FAILED, "Clawtrate couldn't reopen.");
          }
        }
        return null;
      }
      if (!tryAgainOnTakenPort(dialog, error.port) || leaving()) return null;
    }
  }
}

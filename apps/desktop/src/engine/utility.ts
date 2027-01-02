// The engine in a process of its own beside the app's windows, so an agent's work never stalls
// them: an Electron utility process the main process starts (`process.ts`). It takes its start, the
// owner's secret with it, once over its parent port, with a port of the main process's for the rest:
// it says there where it listens, and closes when told to stop there or when that port closes.
import { join } from "node:path";
import {
  readWorkInvitation,
  type LocalWorkRequest,
  type LocalWorkResult,
  type WorkJoinResult,
} from "@clawtrate/core";
import { macGoogle } from "@clawtrate/engine/mac";
import type { AgentAdapter } from "@clawtrate/agents";
import {
  blockedBy,
  defaultWorkHome,
  DISK_FULL_LINE,
  FILE_NOT_REMOVED_LINE,
  HomeInUseError,
  NO_SPACE_LINE,
  ownEnvironment,
  realAgents,
  realEngineOptions,
  RecordTooNewError,
  SCHEMA_VERSION,
  setUpStarter,
  startEngine,
  tailscaleStarter,
  thisComputer,
  type Engine,
  type LanSetUp,
  type StartEngineOptions,
} from "@clawtrate/engine";
import { computerOnPort, type ComputerRequest } from "./computer.ts";
import { loginStart, type LoginStart, startsOnce } from "./login-path.ts";
import { offerUnreleased } from "@clawtrate/engine/wire";
import { agentsFor, type EngineAgents } from "./mode.ts";
import { scriptedAgents } from "./scripted-agents.ts";

/** What the main process sends first: the engine's home, the owner's secret, the port it had. */
export interface EngineStart {
  home: string;
  secret: string;
  /** The port it listened on before a restart, so the app's client finds it where it was. */
  port?: number;
  /** Which agents it gets, as the main process decided from the launch (`engineAgents`). */
  agents: EngineAgents;
  /** Whether it reaches the person's own home, as the main process decided (`engineReachesHome`). */
  reachesHome: boolean;
  useComputer?: true;
  /** Only a desktop host that owns the session can answer its local Stop. */
  computerActivity?: true;
}

/** Where it listens, sent back once the engine has started. */
export interface EngineReady {
  type: "ready";
  port: number;
  engineId: string;
  /** For an engine that was copied from another Mac: the id of the first one. */
  copiedFrom?: string;
  /** The schema it keeps its record in. */
  schema?: number;
}

/**
 * Sent back when the engine can't start because another program holds the port it keeps: the
 * process then waits for the main process's stop, so this reaches it before the process ends.
 */
export interface EnginePortTaken {
  type: "failed";
  code: "PORT_TAKEN";
  port: number;
}

/**
 * Sent back when the engine holds its record closed and does not start: it changed the record for
 * this version and failed to start after it three times in a row (`failing`), or could not keep a
 * copy of it first (`no-copy`), or can't read or change a file it needs to go on (`blocked`), or the
 * disk was full while it changed the record or put it back (`no-space`), or only a newer version can
 * open the record (`too-new`). Just the code and fields, never the engine's message. The process then waits
 * for the main process's stop, as for a taken port; the next start tries again.
 */
export interface EngineHeld {
  type: "failed";
  code: "HELD";
  why: "failing" | "no-copy" | "blocked" | "no-space" | "too-new";
  /** Its starts that failed in a row (`failing`). */
  failures?: number;
  /** The last failure's reason (`failing`), why the copy could not be made (`no-copy`), or what blocks it. */
  reason?: string;
  /** For a copy the disk had no room for: the bytes it needed, and the bytes free. */
  needed?: number;
  free?: number;
  /** The record couldn't be put back, as its copy is gone (`failing`): it is as this version changed it. */
  copyGone?: true;
  /** What blocks it is that another program has the record itself: no update need be under way. */
  record?: true;
  /** What blocks it is a full disk or quota, which more room ends by itself. */
  diskFull?: true;
}

/**
 * Sent back when the engine can't start for any other reason, with its error's message for the app's
 * log. By the port, as on Windows a utility process has no standard error of the app's to write to
 * (Electron's default `stdio` gives it none there). The process then waits for the main process's
 * stop, as for a taken port. Where the cause is known, also what the person is told of it.
 */
export interface EngineNotStarted {
  type: "failed";
  code: "ERROR";
  message: string;
  /** What keeps it from its files, as a person reads it. */
  reason?: string;
  /** A file it keeps its record in is no database any more, or a broken one. */
  damaged?: true;
}

/**
 * Sent each sweep that leaves a stored file it can't remove, before the engine listens too: its type
 * alone, never the file's name, its path or the system's words. The main process says it in its log.
 */
export interface EngineFileNotRemoved {
  type: "file-not-removed";
}

/** Sent back once no run starts any more, after a `PauseRuns` that is on, with that one's id. */
export interface RunsPaused {
  type: "runs-paused";
  id: number;
}

/** The main process's port, given with the start. */
export interface MainPort {
  on(event: "message", listener: (event: { data: unknown }) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  postMessage(
    message:
      | EngineReady
      | EnginePortTaken
      | EngineHeld
      | EngineNotStarted
      | EngineFileNotRemoved
      | ComputerRequest
      | WorkJoined
      | LocalWorkReply
      | RunsPaused,
  ): void;
  start(): void;
}

/** This process's parent port, as Electron gives it to a utility process. */
export interface ParentPort {
  once(
    event: "message",
    listener: (event: { data: unknown; ports: readonly MainPort[] }) => void,
  ): unknown;
}

export interface LocalWork {
  type: "local-work";
  id: number;
  request: LocalWorkRequest;
}
export interface LocalWorkReply {
  type: "local-work-result";
  id: number;
  result: LocalWorkResult;
}

export interface JoinWork {
  type: "join-work";
  text: string;
}
export interface WorkJoined {
  type: "work-joined";
  result: WorkJoinResult;
}

/** Sent on the main process's port to close the engine. */
export interface EngineStop {
  type: "stop";
}

/** Sent there for the update about to end the engine: it starts no run while `on` (`pauseRuns`). */
export interface PauseRuns {
  type: "pause-runs";
  id: number;
  on: boolean;
  startsOnly?: true;
  holdsAnswers?: true;
}

/** The agents a start names; a start that names none, or something else, gets the scripted one. */
function readAgents(agents: unknown): EngineAgents {
  if (agents === "real") return "real";
  const only = (agents as { only?: unknown } | null)?.only;
  return only === "codex" || only === "claude" ? { only } : "scripted";
}

function readStart(data: unknown): EngineStart | null {
  const { home, secret, port, agents, reachesHome, useComputer, computerActivity } = (data ??
    {}) as Partial<Record<keyof EngineStart, unknown>>;
  if (typeof home !== "string" || home === "" || typeof secret !== "string") return null;
  if (port !== undefined && !(Number.isInteger(port) && (port as number) > 0)) return null;
  return {
    home,
    secret,
    ...(port === undefined ? {} : { port: port as number }),
    agents: readAgents(agents),
    ...(useComputer === true && { useComputer: true as const }),
    ...(useComputer === true && computerActivity === true && { computerActivity: true as const }),
    reachesHome: reachesHome === true,
  };
}

/** What the engine gets of this computer besides its agents and their environment; a test, its times. */
export type FromThisComputer = Pick<
  StartEngineOptions,
  | "google"
  | "chat"
  | "computerHost"
  | "computer"
  | "importFrom"
  | "setUp"
  | "tunnel"
  | "lan"
  | "trash"
  | "pushUrl"
  | "workHome"
  | "serial"
  | "clock"
  | "homeWaitMs"
>;

/** The local network, listened on only once the person turns it on from the app. */
export const realLan = (platform: NodeJS.Platform): LanSetUp => ({ platform });

/**
 * What a start gets of this computer: every one, what it is; only one that reaches the person's
 * own home, the build's service for Slack and Discord and its sender of notifications to phones,
 * that home to import from, their Trash, the installs and sign-ins of agents' programs
 * there, the person's tunnel program, run with `programs`, the environment the engine's programs
 * get, and, except on Windows, the local network, where the engine can't listen there, and the
 * `work` home `clawtrate-engine work join` keeps the engine this computer joined in.
 */
export function fromThisComputer(
  reachesHome: boolean,
  env: NodeJS.ProcessEnv,
  programs: Readonly<Record<string, string>>,
  real = { realEngineOptions, setUpStarter, tailscaleStarter, thisComputer, realLan },
  platform: NodeJS.Platform = process.platform,
): FromThisComputer {
  if (!reachesHome) return { computer: real.thisComputer() };
  const { importFrom, computer, trash, chat, pushUrl, serial } = real.realEngineOptions(env);
  return {
    computer,
    importFrom,
    trash,
    ...(chat && { chat }),
    ...(pushUrl !== undefined && { pushUrl }),
    ...(serial && { serial }),
    setUp: { home: importFrom.home, start: real.setUpStarter() },
    tunnel: real.tailscaleStarter(programs),
    // `work` runs on macOS and Linux.
    ...(platform !== "win32" && {
      workHome: defaultWorkHome(importFrom.home),
      lan: real.realLan(platform),
    }),
  };
}

/**
 * What the engine's held outcome says by its fields (`EngineHeldError`), or its code for a full disk
 * (`NoSpaceError`), as the main process is sent it: never its message. Undefined for any other failure.
 */
function heldOf(error: unknown): EngineHeld | undefined {
  if (error instanceof RecordTooNewError) return { type: "failed", code: "HELD", why: "too-new" };
  const { code, why, failures, detail, room, copyGone, record } = (error ?? {}) as {
    code?: unknown;
    why?: unknown;
    failures?: unknown;
    detail?: unknown;
    room?: { needed?: unknown; free?: unknown };
    copyGone?: unknown;
    record?: unknown;
  };
  // A start held after failing for want of room says so too: more room is what it needs. Not once
  // its copy is gone: that has to be said as well.
  const full = detail === NO_SPACE_LINE;
  if (code === "NO_SPACE" || (code === "ENGINE_HELD" && full && copyGone !== true)) {
    return { type: "failed", code: "HELD", why: "no-space" };
  }
  if (code !== "ENGINE_HELD") return undefined;
  if (why !== "failing" && why !== "no-copy" && why !== "blocked") return undefined;
  const whole = (value: unknown): value is number => Number.isSafeInteger(value);
  return {
    type: "failed",
    code: "HELD",
    why,
    ...(whole(failures) && { failures }),
    // Of the line for a full disk only that: the rest of it says what to do, and that all is safe.
    ...(typeof detail === "string" &&
      detail !== "" && { reason: full ? detail.split(". ")[0] : detail.slice(0, 500) }),
    ...(whole(room?.needed) && whole(room?.free) && { needed: room.needed, free: room.free }),
    ...(copyGone === true && { copyGone }),
    ...(record === true && { record }),
    ...(why === "blocked" && detail === DISK_FULL_LINE && { diskFull: true }),
  };
}

/** The system's codes for a file another program has, or this user may not open or change. */
const KEPT_OUT: readonly unknown[] = ["EBUSY", "EACCES", "EPERM", "EROFS"];

/**
 * What a person is told of `error`, which ended a start in `home`, where its cause is known: another
 * engine that still has the home, a broken record, or a file there that can't be opened or changed.
 */
function causeOf(error: unknown, home: string): Pick<EngineNotStarted, "reason" | "damaged"> {
  if (error instanceof HomeInUseError) return { reason: "Another Clawtrate is still using them." };
  const { code, errcode, path } = (error ?? {}) as Record<string, unknown>;
  // SQLite's: a broken database or none at all, then one that is read-only or can't be opened.
  const sql = typeof errcode === "number" ? errcode & 255 : 0;
  if (sql === 11 || sql === 26) return { damaged: true };
  const keptOut = typeof path === "string" && path.startsWith(home) && KEPT_OUT.includes(code);
  return keptOut || sql === 8 || sql === 14 ? { reason: blockedBy(error, home) } : {};
}

/** An error the main process was sent for its log (`EngineNotStarted`): it isn't written here too. */
export class SentError extends Error {}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The port the engine kept when another program holds it (`PortTakenError`); else undefined. */
function takenPort(error: unknown): number | undefined {
  const { code, port } = (error ?? {}) as { code?: unknown; port?: unknown };
  return code === "PORT_TAKEN" && Number.isInteger(port) ? (port as number) : undefined;
}

/**
 * The engine's log, as the main process gets it: `FILE_NOT_REMOVED_LINE` as its type alone, and no
 * other line. A port that throws, as a closed one may, drops it, so the sweep that told it goes on.
 */
export const fileNotRemovedTo =
  (main: { postMessage(message: EngineFileNotRemoved): void }) =>
  (line: string): void => {
    if (line !== FILE_NOT_REMOVED_LINE) return;
    try {
      main.postMessage({ type: "file-not-removed" });
    } catch {
      // Nothing reads it any more.
    }
  };

function listen(
  start: EngineStart,
  agents: ReadonlyMap<string, AgentAdapter>,
  env: Readonly<Record<string, string>>,
  machine: FromThisComputer,
  log: (line: string) => void,
  stopWaiting: AbortSignal,
): Promise<Engine> {
  const options = {
    home: start.home,
    ownerSecret: start.secret,
    agents,
    env,
    log,
    stopWaiting,
    ...machine,
    desktopWork:
      process.platform === "darwin" && start.reachesHome && machine.workHome !== undefined,
  };
  if (start.port === undefined) return startEngine(options);
  // Back where it was; elsewhere when another program has taken that port since.
  return startEngine({ ...options, port: start.port }).catch((error: unknown) =>
    (error as NodeJS.ErrnoException).code === "EADDRINUSE"
      ? startEngine(options)
      : Promise.reject(error),
  );
}

/**
 * Waits for the start on `parent`, runs the engine, and resolves once it has closed: after a stop
 * on the main process's port, or that port's close, including one that comes while it starts.
 */
export function serveEngine(
  parent: ParentPort,
  /** The agents for the start's choice; the real ones are made only when it names them. */
  agents: (choice: EngineAgents) => ReadonlyMap<string, AgentAdapter>,
  /** The environment of the engine's programs, for the engine's home. */
  env: (
    home: string,
  ) => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>,
  /** What the start gets of this computer, for whether it reaches the person's home. */
  machine: (
    reachesHome: boolean,
    env: Readonly<Record<string, string>>,
    /** The engine's own home. */
    home: string,
  ) => FromThisComputer = () => ({}),
  /** Called once the engine is up. */
  started: () => void = () => {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    parent.once("message", ({ data, ports }) => {
      const start = readStart(data);
      const main = ports[0];
      if (start === null || main === undefined)
        return reject(new Error("The engine was started without its start."));
      let stopped = false;
      const waiting = new AbortController();
      /** Why it didn't start, said to the main process: its stop ends this process with the error. */
      let failed: { error: unknown } | null = null;
      const begin = async () => {
        const programs = await env(start.home);
        // Its start's sweep tells its log before it listens, so the port takes that too.
        return listen(
          start,
          agents(start.agents),
          programs,
          {
            ...machine(start.reachesHome, programs, start.home),
            ...(start.useComputer && {
              computerHost: computerOnPort(main, start.computerActivity),
            }),
          },
          fileNotRemovedTo(main),
          waiting.signal,
        );
      };
      const engine = begin();
      engine.then(started, () => {});
      // A stop during start-up waits for the start, then closes what it started. A start that only
      // waits for another engine to let go of the home ends at once.
      const stop = () => {
        if (failed !== null) return reject(failed.error);
        if (stopped) return;
        stopped = true;
        waiting.abort();
        void engine.then((started) => started.close()).then(resolve, reject);
      };
      main.on("message", ({ data: message }) => {
        const asked = message as Partial<EngineStop | PauseRuns | JoinWork | LocalWork> | null;
        if (asked?.type === "local-work" && !stopped && typeof asked.id === "number") {
          const id = asked.id;
          const request = asked.request;
          const answer = (result: LocalWorkResult) => {
            if (!stopped) main.postMessage({ type: "local-work-result", id, result });
          };
          void engine
            .then((local): LocalWorkResult => {
              if (!request || stopped || !start.reachesHome || !local.localWork)
                return "unavailable";
              return local.localWork(request);
            })
            .then(answer, () => answer("unavailable"));
          return;
        }
        if (asked?.type === "join-work" && !stopped) {
          const invitation = readWorkInvitation(asked.text);
          const answer = (result: WorkJoinResult) => {
            if (!stopped) main.postMessage({ type: "work-joined", result });
          };
          void engine
            .then(async (local): Promise<WorkJoinResult> => {
              if (!invitation || stopped || !start.reachesHome || !local.joinWork)
                return "unavailable";
              return local.joinWork(invitation);
            })
            .then(answer, () => answer("unconfirmed"));
          return;
        }
        if (asked?.type === "stop") stop();
        if (asked?.type !== "pause-runs" || typeof asked.id !== "number") return;
        const { id } = asked;
        const on = asked.on === true;
        // An engine that didn't start is said below.
        void engine.then(
          (started) => {
            started.pauseRuns?.(on, asked.startsOnly === true, asked.holdsAnswers === true);
            if (on) main.postMessage({ type: "runs-paused", id });
          },
          () => {},
        );
      });
      main.on("close", stop);
      main.start();
      engine.then(
        ({ port, engineId, copiedFrom }) => {
          if (!stopped)
            main.postMessage({
              ...{ type: "ready", port, engineId, schema: SCHEMA_VERSION },
              ...(copiedFrom !== undefined && { copiedFrom }),
            });
        },
        (error: unknown) => {
          if (stopped) return reject(error);
          stopped = true;
          const port = takenPort(error);
          const held = heldOf(error);
          if (held === undefined && port === undefined) {
            const message = messageOf(error);
            failed = { error: new SentError(message, { cause: error }) };
            const cause = causeOf(error, start.home);
            return main.postMessage({ type: "failed", code: "ERROR", message, ...cause });
          }
          failed = { error };
          main.postMessage(held ?? { type: "failed", code: "PORT_TAKEN", port: port! });
        },
      );
    });
  });
}

/** Makes `env` what `now` is, in place: everything the engine started holds this one object. */
export function correct(env: Record<string, string>, now: Readonly<Record<string, string>>): void {
  for (const name of Object.keys(env)) if (!Object.hasOwn(now, name)) delete env[name];
  Object.assign(env, now);
}

/** A development run's switch (electron.vite.config.ts); a build fixes it off, a test has none. */
declare const __CLAWTRATE_OFFER_UNRELEASED__: boolean | undefined;

// Only in the utility process Electron started; a test calls `serveEngine` itself.
const parentPort = (process as { parentPort?: ParentPort }).parentPort;
if (parentPort !== undefined) {
  // Before the agents are made: they are the offered ones.
  if (typeof __CLAWTRATE_OFFER_UNRELEASED__ === "boolean" && __CLAWTRATE_OFFER_UNRELEASED__)
    offerUnreleased(true);
  // One object for the engine's life: a correction of it reaches every program started after.
  let programs: Record<string, string> = {};
  let login: LoginStart;
  let corrected: Promise<void>;
  serveEngine(
    parentPort,
    (choice) =>
      new Map(
        [...agentsFor(choice, realAgents, scriptedAgents)].map(
          ([kind, adapter]) => [kind, startsOnce(corrected, adapter)] as const,
        ),
      ),
    async (home) => {
      login = await loginStart(home, process.env, process.platform);
      programs = ownEnvironment(login.env);
      corrected = login.now.then((now) => {
        if (now !== null) correct(programs, ownEnvironment(now));
      });
      return programs;
    },
    (reachesHome, programs, home) => ({
      ...fromThisComputer(reachesHome, process.env, programs),
      ...(reachesHome &&
        macGoogle(join(process.resourcesPath, "..", "Helpers", "connections.node"), home)),
    }),
    () => void login.keep(),
  ).then(
    () => process.exit(0),
    (error: unknown) => {
      if (!(error instanceof SentError)) process.stderr.write(`[engine] ${messageOf(error)}\n`);
      process.exit(1);
    },
  );
}

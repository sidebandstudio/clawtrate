// Puts the engine together in its home: the record, the bots, the turns, the worker and the socket.
import { endWork } from "./chat/chat.ts";
import { limitedInput } from "./chat/limited.ts";
import type { ChatServiceConfig } from "./chat/service-config.ts";
import { chatCallers, ChatServices } from "./chat/service.ts";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { type AgentAdapter, asksNotYet, unusedSkills } from "@clawtrate/agents";
import { googleAccounts, offeredGroups, type GoogleOptions } from "./connections/accounts.ts";
import { grantSet } from "./connections/record.ts";
import { retryEffectHandlers } from "./turns/retry.ts";
import {
  canAskEveryTimeNow,
  canAskFirst,
  createAgentWork,
  knownToAskEveryTime,
  type AgentSetUp,
  type AgentWork,
} from "./agents/setup.ts";
import { diskNames, linkBotSkills, removeHalfMade, skillLinksEnded } from "./bots/index.ts";
import { openingWait, prepareFolderReads } from "./bots/hold-windows.ts";
import { keepBefore, keepCutOff, keepRun, lookBefore, lookOutside } from "./bots/changes.ts";
import { readSkills } from "./bots/learned.ts";
import { readProjectFolder } from "./bots/from-folder.ts";
import { putOtherBack, settingChange } from "./bots/own-settings.ts";
import { createOwnSkills } from "./bots/own-skills.ts";
import { type CantAskYet, notYetThere } from "./bots/ask-words.ts";
import { type AskingBot, askStatus, canAsk } from "./bots/can-ask.ts";
import {
  botCreate,
  botUpdate,
  heldToAsking,
  CAN_COME_TO_ASK,
  heldWhereItAsks,
  moveFromTwoLine,
  onceChosen,
  STARTS_ON_AGENT,
} from "./bots/record.ts";
import { folderHeldNow } from "./bots/look-at-folder.ts";
import { asReviewed, type ReviewedAt } from "./bots/reviewed.ts";
import { settingChangeBot } from "./setting-changes.ts";
import type { TrashPlace } from "./bots/trash.ts";
import {
  BOT_WORK_POOLS,
  botCallers,
  botEffectHandlers,
  botReaders,
  checkBots,
  createBotResolver,
  recheckFolder,
  checkReportedFiles,
  taskFileReaders,
} from "./bots/work.ts";
import { PROFILE_FOLDER, watchMemory } from "./memory/index.ts";
import { newlyLost } from "./checkins/files.ts";
import { createCheckInScheduler, type CheckInScheduler } from "./checkins/scheduler.ts";
import type { WaitForYes } from "./devices/devices.ts";
import type { TerminalWay } from "./devices/mark.ts";
import { pushUrlAllowed, PUSH_URL_UNUSABLE_LINE } from "./devices/push.ts";
import { startControlSocket, type ControlOptions, type ControlSocket } from "./control.ts";
import { HomeInUseError, prepareHome } from "./home.ts";
import { createServer as createNetServer, type Server as NetServer } from "node:net";

import {
  clearAttempt,
  CLOSED_MS,
  endIfCan,
  HeldStart,
  EARLIER_ANSWERS_FOUND,
  HOME_LOCK,
  lockForStart,
  markOpened,
  openForStart,
  removeUnneeded,
  restoreOwn,
  retireAtCommit,
  sentBackFrom,
  writeAttempt,
  type HeldWhy,
  type HomeLock,
  type Opened,
} from "./record-switch.ts";
import { EARLIER_ANSWERS_MIGRATION, ENGINE_ID, readMeta, SCHEMA_VERSION } from "./schema.ts";
import { ENGINE_VERSION } from "./version.ts";
import {
  cleanAsides,
  EXPIRED_LOOK_MS,
  DISK_FULL_LINE,
  endedByFullDisk,
  freeBytes,
  isFull,
  noSpaceOr,
  removeCopies,
  removeExpired,
} from "./record-copy.ts";
import { lowOnSpace } from "./help.ts";
import {
  ACTIVATION_LOOK_MS,
  endAbandoned,
  mayRunWork,
  SWITCH_NOT_ENDED_LINE,
} from "./activation.ts";
import {
  checkImports,
  IMPORT_UNAVAILABLE,
  importEffectHandlers,
  importReaders,
  retireGatewayGuides,
  type ImportFrom,
} from "./import/work.ts";
import { ANEW_LEFT_LINE } from "./import/anew.ts";
import { WRITERS_LEFT_LINE } from "./import/writers.ts";
import { engineKey } from "./lan/key.ts";
import { createLan, LAN_NOT_AVAILABLE, type Lan, type LanSetUp } from "./lan/lan.ts";
import { EngineRecord } from "./record.ts";
import type { CopiedState, Payload } from "./wire/frames.ts";
import { COMPUTER_USE, type ComputerHost } from "./computer.ts";
import { askedUpdates } from "./asked-update.ts";
import { computerNames } from "./computer-names.ts";
import { PEOPLE } from "./devices/people-on.ts";
import {
  copiedPhones,
  copiedState,
  holdCopied,
  keepCopiedAnswer,
  lookForCopy,
  passOverRoutines,
  type ReadComputer,
} from "./copied.ts";
import { createAppRequests } from "./app-settings.ts";
import { createComputerRequests } from "./computer-requests.ts";
import { ENGINE_RULES } from "./rules.ts";
import { botsToAsk, createSituation, type Computer } from "./situation.ts";
import { checkOwnerSecret, startEngineServer, type EngineServer } from "./server.ts";
import { subscriptionEffectHandlers } from "./subscriptions/home.ts";
import { subscriptionDeciders } from "./subscriptions/record.ts";
import { checkMainTasks } from "./tasks/main.ts";
import { recoverQuestionFolders } from "./tasks/question-folders.ts";
import { createAsker, type Asker, type AskerOptions } from "./tasks/asking.ts";
import { createNamer, type Namer } from "./tasks/naming.ts";
import { VIEW_UNAVAILABLE_CALLERS } from "./tools/computer-view.ts";
import { FOLDER_RULES, type PersonFolders } from "./tools/check-folder.ts";
import { TOOLS_RULES, TOOLS_RULES_ELSEWHERE, TOOLS_RULES_SENDING } from "./tools/index.ts";
import { createFileStore, FILE_NOT_REMOVED_LINE, sweepUnused } from "./tools/files.ts";
import { createLibrary, type Library } from "./library/library.ts";
import { createReplyFiles } from "./tools/reply-files.ts";
import { createToolEndpoint, notGivenTo, T3_CHANGES, type ToolEndpoint } from "./tools/server.ts";
import { keepWork, moveWords, type KeptWork } from "./keep-work.ts";
import { MOVE_NOT_JOINED, moveLander, moveSaid, ownBots, type OwnBots } from "./move.ts";
import {
  createMachineHub,
  ITS_MACHINE,
  MOVE_BOTS_MAX,
  NO_ANSWER_THERE,
  REMOTE_TURNS_OFF,
} from "./remote.ts";
import { createUploads, type Uploads } from "./tools/uploads.ts";
import { virtualScreen } from "./tools/virtual-screen.ts";
import { createTaskFiles, type TaskFiles } from "./turns/files.ts";
import { Live } from "./turns/live.ts";
import { limitNear } from "./turns/limit-near.ts";
import { loadingTasks } from "./turns/loading.ts";
import {
  createTunnel,
  tunnelHolds,
  TUNNEL_UNAVAILABLE_CALLERS,
  type Tunnel,
  type TunnelStarter,
} from "./tunnel/tunnel.ts";
import {
  createTurnRunner,
  SESSION_OPEN_WAIT_MS,
  type TurnClock,
  type TurnRunner,
} from "./turns/runner.ts";
import { awakeTime, readAwake } from "./turns/awake.ts";
import { createLimitReads } from "./subscriptions/limit-reads.ts";
import type { Command, CommitResult, Decider } from "./types.ts";
import { DECIDERS } from "./commands.ts";
import { IN_APP_UPDATE, updateCallers, type StartUpdate } from "./update-calls.ts";
import { updateRuns } from "./update.ts";
import { EngineClosingError, REPORT_ID_PREFIX, type Worker } from "./worker.ts";
import { findT3 } from "./t3code/find.ts";
import { createT3Watcher, type T3Watcher } from "./t3code/watch.ts";
import { t3CodeReaders, type T3CodeReach } from "./tools/t3code.ts";
import { DIAL_MS, RECONNECT_MAX_MS } from "./work.ts";

export interface StartEngineOptions {
  google?: GoogleOptions;
  /** The channel service, as the build names it; without it neither Slack nor Discord is offered. */
  chat?: ChatServiceConfig;
  /** The engine's folder, made when missing. One engine at a time may run in it. */
  home: string;
  /**
   * The engine was started by its own service, which keeps it running whether or not Clawtrate
   * is open. Only `serve` under the unit it installed says so; anything else is not known to.
   */
  runsOnItsOwn?: boolean;
  /** Gives the app that started the engine every scope. */
  ownerSecret: string;
  /**
   * When a device that joins with a code from the control socket waits for a yes from a device
   * already connected (`WaitForYes`); "never" without it.
   */
  waitForYes?: WaitForYes;
  /** What the administrator types to let a device in with no yes (`servedCommand`). */
  administratorCommand?: string;
  /** False where no app holds the owner's credential, which turning sharing off needs. */
  sharingOffByApp?: boolean;
  /** Whether the administrator's Terminal can confirm a device as the owner's (`sudoTerminal`). */
  markTerminal?: () => Promise<TerminalWay>;
  /** Whether the bots' account is an administrator, as far as that is known (`administratorsGroup`). */
  markAdministrator?: () => Promise<boolean | undefined>;
  /** The program the administrator runs for that, by its absolute path (`servedProgram`). */
  markProgram?: string;
  /** This engine's version; `ENGINE_VERSION`, but for tests. */
  version?: string;
  /**
   * Where a packaged engine's version folders are: a start that finds its record opened by a newer
   * version points `current` there at it (`record-switch.ts`).
   */
  programRoot?: string;
  /**
   * Aborts a start still closed after a migration: its record is put back as it was before, and
   * the start fails. `serve` gives its own stop.
   */
  stop?: AbortSignal;
  /** How long a start stays closed after a migration (`CLOSED_MS`); for tests. */
  closedMs?: number;
  /** How long a start waits for a home another engine holds (`HOME_WAIT_MS`); for tests. */
  homeWaitMs?: number;
  /** Ends only that wait, and the start with it; `stop` ends it too. */
  stopWaiting?: AbortSignal;
  /** Told once the mark is on disk, before the engine opens; for tests. */
  committed?: () => void;
  host?: string;
  /**
   * Without it, the port the engine kept from an earlier start while a device session or a tunnel
   * entry points at it; with none kept, one the system picks.
   */
  port?: number;
  allowedHosts?: readonly string[];
  allowedOrigins?: readonly string[];
  /** The adapter for each agent kind a bot can run on. */
  agents: ReadonlyMap<string, AgentAdapter>;
  /** Only tests opt in while remote turns are off. */
  remoteTurns?: boolean;
  /**
   * The environment an agent's program is started with: nothing else reaches it. Read at each start
   * of one, so a change its owner makes in it holds for the next.
   */
  env: Readonly<Record<string, string>>;
  /** Where other products' homes are looked for; without it, importing is not available. */
  importFrom?: ImportFrom;
  clock?: TurnClock;
  /** A scripted engine can advance a question without moving the rest of its clocks. */
  questionTimers?: Pick<AskerOptions, "after" | "firstReplyMs" | "longTotalMs">;
  /** The computer the engine runs on, which each bot is told; left out when unknown. */
  computer?: Computer;
  /**
   * The Desktop, Documents and Downloads of this Mac, for an engine that runs inside the app: only
   * there is macOS's answer about them the app's own. Without it, `check_folder` isn't offered.
   */
  personFolders?: PersonFolders;
  /** The app or packaged engine’s private channel to this Mac. */
  computerHost?: ComputerHost;
  /** Whether calls can be started here: `CALLS`, and only a test says otherwise. */
  calls?: boolean;
  /** Whether the people of a shared engine are managed here: `PEOPLE`, and only a test says otherwise. */
  people?: boolean;
  /** How far apart a growing reply's pieces go (`EngineServerOptions`): only a test says it. */
  liveEveryMs?: number;
  /**
   * The person's Trash, where a bot deleted for good goes. Without it, or where it has no Trash,
   * the bot's folder is deleted.
   */
  trash?: TrashPlace;
  /**
   * This Mac's serial number, by which a home that was copied from another one is found
   * (`copied.ts`). Without it, none is looked for.
   */
  serial?: ReadComputer;
  /**
   * Lets the engine install an agent's program and start its sign-in, for an engine started for
   * the person at this computer. Without it, both are refused; nothing a client sends turns them on.
   */
  setUp?: AgentSetUp;
  /**
   * How the bots reach T3 Code on this computer (#49). Without it, an engine with `setUp`, started
   * for the person at this computer, finds T3 Code's command in their home and on its PATH; any
   * other engine offers no T3 Code tools.
   */
  t3Code?: T3CodeReach;
  /**
   * Listens on `<home>/control.sock` as well, where the person at this computer may make a code,
   * read the status and turn sharing off, as the owner. Only `serve` asks for it.
   */
  control?: Pick<ControlOptions, "platform" | "terminal">;
  /**
   * Lets the engine look at Tailscale on this computer and add or remove its own entry there
   * (`tunnel.on`, `tunnel.off`, `tunnel.look`), for an engine started for the person at this
   * computer. Without it, the shell has no `tunnel` and the calls are refused; nothing a client
   * sends turns it on.
   */
  tunnel?: TunnelStarter;
  /**
   * Lets the engine listen on the local network once a person turns it on (`lan.on`, `lan.off`),
   * with its own key and certificate, for an engine started for the person at this computer.
   * Without it, the shell has no `lan` and the calls are refused.
   */
  lan?: LanSetUp;
  /**
   * This computer's `work` home (`work.ts`), for an engine started for the person at this
   * computer: once it has joined another engine there, this engine moves its own bots there when a
   * person asks, on the link it holds for work or the move (`bots.move`, `keep-work.ts`). Without
   * it, the shell has no `work` and `bots.move` is refused.
   */
  workHome?: string;
  /** Accept and maintain work invitations from the local desktop process only. */
  desktopWork?: boolean;
  /**
   * Starts `clawtrate-engine update` outside the engine's service, for `engine.update.check` and
   * `engine.update`: given by the program a release package runs. Without it, both answer
   * `not-packaged`, as that program would for an engine run from anything else. Neither is there
   * while `IN_APP_UPDATE` is off.
   */
  update?: StartUpdate;
  /** This engine's program as a person types it on this computer (`typedProgram`). */
  program?: string;
  /**
   * The port stays the one from the last start, kept in the record whatever points at it, or
   * `fallback` when none is kept; `free` is asked before listening, and a port it says is held
   * fails the start as a taken port does. For `serve`, whose person's own tunnel may point at it.
   */
  fixedPort?: { fallback: number; free(port: number): Promise<boolean> };
  /**
   * The sender that notifies a device with a push address and no socket open: https, or http on
   * this computer's loopback. Without it nothing is sent and nothing is kept to send.
   */
  pushUrl?: string;
  /**
   * Told a fixed line when something the engine does on its own fails, such as a notification.
   * Without it those lines go nowhere, but `FILE_NOT_REMOVED_LINE` and why a page's temporary
   * browser failed go to standard error.
   */
  log?: (line: string) => void;
  /** `CLAWTRATE_ENGINE_PUSH_URL` was set but can't be used: `log` is told so once, at the start. */
  pushUnusable?: boolean;
}

/** The exit code when the port the engine kept is held by another program; any other failure exits with 1. */
export const PORT_TAKEN_EXIT = 3;

/** The port the engine kept is taken: it does not move, since a device or a tunnel points at it. */
export class PortTakenError extends Error {
  readonly code = "PORT_TAKEN";
  readonly port: number;
  constructor(port: number) {
    super(`Port ${port} is in use by another program; the engine keeps its port for its devices.`);
    this.name = "PortTakenError";
    this.port = port;
  }
}

export interface Engine {
  port: number;
  engineId: string;
  /** The id of the engine it is a copy of (`copied.ts`), by which its own app kept things before. */
  copiedFrom?: string;
  /** Set for an engine that holds its record closed: it listens nowhere, and `status` says why. */
  held?: { why: HeldWhy };
  /**
   * Its bots as a move to the engine this computer joined takes them, for the `work` that holds
   * the link there (`startWork`'s `own`); none while it holds its record closed.
   */
  own?: OwnBots;
  localWork?: KeptWork["localWork"];
  joinWork?: KeptWork["join"];
  /**
   * With `true`, starts no run until `false` or for `RUNS_PAUSED_MS`: for what is about to end this
   * engine, an update or the end of the Windows session. A run going on goes on, one whose agent
   * program ends first is left for the next start to say so (`TurnRunner.leaveEnded`), and what
   * would start one waits in the record, as the next start finds it. The pause itself is this
   * engine's alone. While asking for consent, `startsOnly` keeps reporting real program exits.
   * With `holdsAnswers`, for an installer about to end this engine, nor does it take an answer or a
   * skip, as each could have a bot work on (`ANSWER_AFTER_UPDATE`).
   * None while it holds its record closed.
   */
  pauseRuns?(on: boolean, startsOnly?: boolean, holdsAnswers?: boolean): void;
  /** Stops everything it started, the agents' sessions included. Safe to call again. */
  close(): Promise<void>;
}

/**
 * The longest a pause of the runs lasts (`Engine.pauseRuns`): more than an update takes to start its
 * installer and quit the app. An app that stays open after that has its messages answered again.
 */
export const RUNS_PAUSED_MS = 2 * 60_000;

export const SYSTEM_CLOCK: TurnClock = {
  now: Date.now,
  elapsed: () => performance.now(),
  awake: readAwake,
  up: () => uptime() * 1000,
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

/**
 * The record, which stops taking commands once the engine is closing, apart from the worker's
 * reports. A turn cut short by the close is left running in it, and the next start stops it with
 * its line, as after any other restart; other work refused this way waits for the next start.
 */
class EngineHomeRecord extends EngineRecord {
  closing = false;

  override commit(command: Command): CommitResult {
    if (this.closing) throw new EngineClosingError();
    return super.commit(command);
  }
}

/** The calls without a way to listen on the local network: all refused, and nothing in the shell. */
const LAN_UNAVAILABLE_CALLERS = {
  "lan.on": async () => LAN_NOT_AVAILABLE,
  "lan.off": async () => LAN_NOT_AVAILABLE,
};

const isObject = (value: unknown): boolean =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Each output with lines of a log still being written: how many, and the listener they share. */
const writing = new WeakMap<Writable, { lines: number; drop(): void }>();

/**
 * A log that writes each line it is told to `out`. A write that fails, as one does once a pipe's
 * reader has closed, is dropped, whether `out` throws it or reports it as its `error` after: one
 * listener takes that report for every line still being written to `out`, by any log, and is on
 * `out` only until then, so other writes to `out` fail as before. Nothing is written to an `out`
 * already destroyed or failed.
 */
export const logTo =
  (out: Writable) =>
  (line: string): void => {
    if (out.destroyed || out.errored !== null) return;
    let these = writing.get(out);
    if (these === undefined) {
      const drop = (): void => void writing.delete(out);
      these = { lines: 0, drop };
      writing.set(out, these);
      out.once("error", drop);
    }
    const shared = these;
    shared.lines += 1;
    const written = (): void => {
      shared.lines -= 1;
      if (shared.lines > 0 || writing.get(out) !== shared) return;
      writing.delete(out);
      out.off("error", shared.drop);
    };
    try {
      // A failed write is reported after its callback, and `drop` takes the report.
      out.write(`${line}\n`, (error) => {
        if (!error) written();
      });
    } catch {
      written();
    }
  };

/**
 * Where the store's line goes in an engine started without `log`: standard error, and only
 * `FILE_NOT_REMOVED_LINE`, whatever it is handed. Through `logTo`, so a closed standard error never
 * ends the engine, however many sweeps say it.
 */
const fileNotRemovedToStderr = (): void => logTo(process.stderr)(FILE_NOT_REMOVED_LINE);

/**
 * A server on `port` that takes each connection and ends it: bound, and closed to every app. A port
 * held to (`kept`) that another program has fails as `PortTakenError`.
 */
async function bindRefusing(host: string, port: number, kept: boolean): Promise<NetServer> {
  const server = createNetServer((socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) =>
      reject(kept && error.code === "EADDRINUSE" ? new PortTakenError(port) : error),
    );
    server.listen(port, host, resolve);
  });
  return server;
}

/**
 * The start of an engine with no control socket, as the app's own, that holds its record closed
 * (`record-switch.ts`): why, by its code, for the app to say and to try again.
 */
export class EngineHeldError extends Error {
  readonly code = "ENGINE_HELD";
  readonly why: HeldWhy;
  readonly failures: number;
  /** The last failure's reason (`failing`), why the copy could not be made (`no-copy`), or what blocks it. */
  readonly detail: string;
  /** For a copy the disk had no room for: the room it needed and the room there was, in bytes. */
  readonly room: { needed: number; free: number } | undefined;
  /** The record is as the migration left it: the copy to put back is gone (`failing`). */
  readonly copyGone: boolean;
  /** Another program has the record itself (`blocked`): no update need be under way. */
  readonly record: boolean;
  constructor(
    why: HeldWhy,
    failures: number,
    detail: string,
    room?: { needed: number; free: number },
    copyGone = false,
    record = false,
  ) {
    super(
      why === "failing"
        ? `The engine failed to start ${failures} times in a row after changing its record, and ${copyGone ? "could not put it back: the copy it made first is gone or can't be used" : "put it back"}.${detail === "" ? "" : ` The last failure: ${detail}`}`
        : why === "blocked"
          ? `The engine is staying closed. ${detail}`
          : `The engine could not keep a copy of its record before changing it, so the update wasn't installed.${detail === "" ? "" : ` ${detail}`}`,
    );
    this.name = "EngineHeldError";
    this.why = why;
    this.failures = failures;
    this.detail = detail;
    this.room = room;
    this.copyGone = copyGone;
    this.record = record;
  }
}

const closeServer = (server: NetServer | undefined): Promise<void> =>
  new Promise((resolve) => (server === undefined ? resolve() : server.close(() => resolve())));

/** Waits `ms` on `clock`; rejects at once when `stop` aborts. */
function closedFor(clock: TurnClock, ms: number, stop: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (stop?.aborted) return reject(new Error("The engine was stopped before it opened."));
    if (ms <= 0) return resolve();
    const cancel = clock.after(ms, () => {
      stop?.removeEventListener("abort", aborted);
      resolve();
    });
    const aborted = (): void => {
      cancel();
      reject(new Error("The engine was stopped before it opened."));
    };
    stop?.addEventListener("abort", aborted, { once: true });
  });
}

/**
 * How long a start waits for a home another engine holds: longer than one that ends takes, which
 * gives a session `SESSION_OPEN_WAIT_MS` to open and then closes what is left.
 */
export const HOME_WAIT_MS = 15_000;
/** How often it asks for it meanwhile. */
export const HOME_ASK_MS = 200;
/** Told to the start's log once, as it begins to wait. */
export const HOME_WAIT_LINE = `Another engine still has this folder. Waiting up to ${HOME_WAIT_MS / 1000} seconds for it to end.`;

/**
 * The home's lock for a start, asked for again while another engine holds it: one that ends, as after
 * a crash of its app, lets go of it last (`shutDown`). An engine that runs there refuses the start
 * with the same `HomeInUseError` once the wait is over.
 */
async function lockOnceFree(
  home: string,
  clock: TurnClock,
  { homeWaitMs = HOME_WAIT_MS, stop, stopWaiting, log }: StartEngineOptions,
): Promise<HomeLock> {
  const stops = AbortSignal.any([stop, stopWaiting].filter((signal) => signal !== undefined));
  for (let left = homeWaitMs; ; left -= HOME_ASK_MS) {
    try {
      return lockForStart(home, HOME_LOCK);
    } catch (error) {
      if (!(error instanceof HomeInUseError) || left <= 0) throw error;
      if (left === homeWaitMs) log?.(HOME_WAIT_LINE);
    }
    await closedFor(clock, HOME_ASK_MS, stops);
  }
}

const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, 500);

/**
 * An engine that holds its record and stays closed (`record-switch.ts`): its control socket says
 * why to a status request, and refuses everything else; nothing else starts.
 */
async function holdClosed(
  home: string,
  held: Extract<Opened, { mode: "held" }>,
  version: string,
  options: StartEngineOptions,
  clock: TurnClock,
): Promise<Engine> {
  const engineId = readMeta(held.db, ENGINE_ID) ?? "";
  let control: ControlSocket | undefined;
  let stopLooking = (): void => {};
  try {
    // As an engine that is open looks, but for the copy it may still put back: held may last.
    const lookForExpired = (): void => {
      removeUnneeded(home, clock.now(), held.lock);
      stopLooking = clock.after(EXPIRED_LOOK_MS, lookForExpired);
    };
    lookForExpired();
    if (options.control !== undefined) {
      const said = {
        ok: false as const,
        reason: "held",
        why: held.why,
        version,
        failures: held.failures,
        schema: held.schema,
        reads: SCHEMA_VERSION,
        detail: held.detail,
        ...(held.room && { needed: held.room.needed, free: held.room.free }),
        ...(held.copyGone && { copyGone: true }),
        // Run by its own service: a restart of it, `service install`, tries again.
        service: options.runsOnItsOwn === true,
      };
      control = await startControlSocket(
        home,
        { status: () => said },
        { clock, platform: options.control.platform },
      );
    }
  } catch (error) {
    stopLooking();
    held.db.close();
    held.lock.release();
    throw error;
  }
  let closing: Promise<void> | undefined;
  return {
    port: 0,
    engineId,
    held: { why: held.why },
    close: () =>
      (closing ??= (async () => {
        stopLooking();
        await control?.close();
        held.db.close();
        held.lock.release();
      })()),
  };
}

/** Starts the engine in `options.home` and resolves once its socket is listening. */
export async function startEngine(options: StartEngineOptions): Promise<Engine> {
  const { home: folder, ownerSecret, agents, env, importFrom, clock = SYSTEM_CLOCK } = options;
  if (typeof folder !== "string" || folder === "") throw new Error("The engine needs a home.");
  checkOwnerSecret(ownerSecret);
  if (!(agents instanceof Map)) throw new Error("The engine needs its agents.");
  if (!isObject(env)) throw new Error("The engine needs the agents' environment.");
  const { pushUrl, log } = options;
  if (pushUrl !== undefined && !pushUrlAllowed(pushUrl)) {
    throw new Error("The notifications' sender must be an https address.");
  }
  if (options.pushUnusable === true) log?.(PUSH_URL_UNUSABLE_LINE);

  let record: EngineHomeRecord | undefined;
  let runner: TurnRunner | undefined;
  let namer: Namer | undefined;
  let asker: Asker | undefined;
  let worker: Worker | undefined;
  /** Whether answers wait for an update (`Engine.pauseRuns`). */
  let answersHeld = false;
  let accounts: ReturnType<typeof googleAccounts> | undefined;
  let server: EngineServer | undefined;
  let tools: ToolEndpoint | undefined;
  let taskFiles: TaskFiles | undefined;
  let uploads: Uploads | undefined;
  let library: Library | undefined;
  let scheduler: CheckInScheduler | undefined;
  let t3Watcher: T3Watcher | undefined;
  let programs: AgentWork | undefined;
  const loading = loadingTasks();
  const near = limitNear();
  // The owner's apps that carry out a change to their computers, as the server and the tools share it.
  const computers = createComputerRequests();
  // And the one app a message came from, for the settings it keeps itself.
  const appSettings = createAppRequests((ms, fn) => clock.after(ms, fn));
  let asked: ReturnType<typeof askedUpdates> | undefined;
  let control: ControlSocket | undefined;
  let tunnel: Tunnel | undefined;
  let lan: Lan | undefined;
  let own: OwnBots | undefined;
  let ownWork: KeptWork | undefined;
  let chats: ChatServices | undefined;
  const chatsChanged = new Set<() => void>();
  // What the control socket says of this start (`ControlEngine`).
  const start = randomUUID();
  let running = false;
  let stopThinning = (): void => {};
  let stopLooking = (): void => {};
  /** Stops a start held for an update's decision from looking again (`activation.ts`). */
  let stopWaiting = (): void => {};
  /** Resolves once this start runs work: turns, effects, check-ins and agent calls wait for it. */
  let markWorking!: () => void;
  const working = new Promise<void>((resolve) => (markWorking = resolve));
  /** A caller that starts agent programs, held until this start runs work. */
  const heldUntilWorking = <C extends Record<string, (...args: never[]) => Promise<unknown>>>(
    callers: C,
  ): C =>
    Object.fromEntries(
      Object.entries(callers).map(([kind, call]) => [
        kind,
        async (...args: never[]) => (await working, call(...args)),
      ]),
    ) as C;
  /** Runs work after the person said that a copy's bots work here; before that, nothing to go on. */
  let goOn = (): void => {};
  // The home's lock, held from the start's first look at the record to its close.
  let homeLock: HomeLock | undefined;
  /** A port only suggested, given way to a free one when a closed start found it taken. */
  let suggested = options.port;
  const folderReads = new Map<AbortSignal, Promise<unknown>>();
  let closeFolderReads: ReturnType<typeof prepareFolderReads> | undefined;

  const folderChecks = new AbortController();
  const shutDown = async (): Promise<void> => {
    folderChecks.abort();
    running = false;
    stopLooking();
    stopThinning();
    stopWaiting();
    asked?.close();
    // From here no folder read waits for a helper to start.
    const rest = Promise.withResolvers<void>();
    const folderReadsClosed = closeFolderReads?.(rest.promise);
    try {
      // No check-in fires once the close has begun.
      scheduler?.stop();
      // Nor is T3 Code asked again; a command under way ends with it.
      const t3Closed = t3Watcher?.stop();
      // Nothing more comes in or is posted.
      chats?.close();
      const controlClosed = control?.close();
      // Name calls end first and at once: none is waited on, and none touches the record after.
      namer?.close();
      // So do questions asked of an agent outside a task.
      asker?.close();
      // Looks and sign-ins end with the engine; an install runs on to its end.
      const programsClosed = programs?.close();
      // All begin at once, so nothing new starts once the close has begun.
      const accountsClosed = accounts?.close();
      const serverClosed = server?.close();
      // Every token ends with the engine, and every unfinished upload.
      tools?.close();
      uploads?.close();
      library?.close();
      taskFiles?.close();
      tunnel?.close();
      const lanClosed = lan?.close();
      const workClosed = ownWork?.close();
      // What the runs going on have shown (#5889), and what a run reported while the disk was full,
      // is written while the record still takes it. No wait before it stops: nothing can come between.
      runner?.save();
      if (record !== undefined) record.closing = true;
      const stopped = worker?.stop();
      // The work in hand ends with its agent's session; work that would not end is given up on.
      const sessionsClosed = runner?.close();
      let cancel = () => {};
      const giveUp = new Promise<void>((resolve) => {
        cancel = clock.after(SESSION_OPEN_WAIT_MS, resolve);
      });
      await accountsClosed;
      await serverClosed;
      // On Windows a pending folder read can hold an open handle after disconnect.
      if (process.platform === "win32") await Promise.allSettled(folderReads.values());
      await lanClosed;
      await workClosed;
      await controlClosed;
      await sessionsClosed;
      await programsClosed;
      await t3Closed;
      await Promise.race([stopped, giveUp]);
      cancel();
    } finally {
      rest.resolve();
      await folderReadsClosed;
      record?.close();
      homeLock?.release();
    }
  };

  try {
    const { botsRoot } = prepareHome(folder);
    if (process.platform === "win32") closeFolderReads = prepareFolderReads();
    const checkFolders = (record: EngineRecord) => {
      const checks = checkBots({ record, botsRoot, at: clock.now(), signal: folderChecks.signal });
      void checks?.catch(() => log?.("Some bot folders could not be checked at startup."));
    };
    const says = (agent: string) => agents.get(agent)?.capabilities?.();
    const reachesT3 = options.t3Code !== undefined || options.setUp !== undefined;
    /** Whether a bot that works there can send a file from there, as that computer last said. */
    const sendsFiles = (machine: string | null | undefined): boolean | undefined =>
      machine == null ? undefined : (machines || undefined)?.sendsFiles(machine);
    const asking = {
      here: says,
      there: (worksOn: string, { id, agent }: Pick<AskingBot, "id" | "agent">) =>
        (machines || undefined)
          ?.adapter(worksOn, { botId: id, agent, subscription: agent })
          ?.capabilities(),
    };
    // What `bot.update` takes and the shell offers.
    const canAskOf = canAsk({
      ...asking,
      notGiven: ({ agent, rules, worksOn }, here) =>
        // One that hasn't said counts as one that can, as an agent there does (`there`).
        notGivenTo(here, reachesT3)(agent, rules, worksOn != null, sendsFiles(worksOn) !== false),
    });
    const asksFirst = (agent: unknown) => canAskFirst(agents, agent);
    const keepsAsking = heldToAsking(asksFirst);
    /** Whether a bot on `agent` can't ask before changes there yet; another computer is away or not. */
    const cantAskYet: CantAskYet = (agent, worksOn) => {
      if (worksOn === null) return asksNotYet(says(agent));
      return notYetThere((machines || undefined)?.asksNotYet(worksOn), agent);
    };
    const whereItAsks = heldWhereItAsks(cantAskYet);
    // A bot's change of its own list is held to the same as a person's.
    const onlyFree = (agent: unknown) => programs?.foundOnlyFree(agent);
    const reviewedAt: ReviewedAt = {
      engine: () => record!.engineId,
      signedOut: (subscription) => programs?.foundSignedOut(subscription) === true,
    };
    const updateBot = asReviewed(
      keepsAsking(onceChosen(botUpdate(canAskOf), onlyFree)),
      reviewedAt,
    );
    // A subscription's home is never the engine's own folder or inside it. A bot's add is undone
    // only while its own last look hasn't found it signed in.
    const deciders: Record<string, Decider> = {
      ...subscriptionDeciders({
        engineHome: folder,
        signedIn: (subscription) => programs?.foundSignedIn(subscription) === true,
      }),
      ...Object.fromEntries(
        STARTS_ON_AGENT.map((kind) => {
          const decide = onceChosen(DECIDERS[kind]!, onlyFree);
          const reviews = kind === "import.start" || kind === "import.bot";
          return [kind, reviews ? asReviewed(decide, reviewedAt) : decide];
        }),
      ),
      "bot.create": asReviewed(onceChosen(botCreate(asksFirst), onlyFree), reviewedAt),
      "bot.update": updateBot,
      "bot.relocate": keepsAsking(onceChosen(DECIDERS["bot.relocate"]!, onlyFree)),
      "bot.runs-on.undo": keepsAsking(onceChosen(DECIDERS["bot.runs-on.undo"]!, onlyFree)),
      "setting.change.bot": settingChangeBot(updateBot),
      "bot.setting.change": settingChange(asksFirst),
      "move.said": moveSaid(asksFirst, cantAskYet),
      // A new grant only for a group this build offers, never on an account being disconnected.
      "grant.set": grantSet(offeredGroups(options.google), (id) => accounts?.stopping(id) === true),
      ...(importFrom === undefined ? IMPORT_UNAVAILABLE.deciders : {}),
    };
    for (const kind of CAN_COME_TO_ASK) deciders[kind] = whereItAsks(deciders[kind]!);
    const version = options.version ?? ENGINE_VERSION;
    homeLock = await lockOnceFree(folder, clock, options);
    // Read only now: what held the home can have been an update that moved this.
    const sentBack = sentBackFrom(folder, version, options.programRoot);
    const opened = openForStart(
      folder,
      {
        version,
        now: clock.now(),
        ...(options.programRoot === undefined ? {} : { root: options.programRoot }),
        ...(log && { log }),
      },
      homeLock,
    );
    if (opened.mode === "held") {
      // Nobody could ask it why without a control socket, as for the app's own engine: the start
      // fails with what held it, and the next start, the app's Try again, tries again.
      if (options.control === undefined) {
        // It ends here, so this is its one look: what earlier tries set aside goes at its date.
        removeUnneeded(folder, clock.now(), opened.lock);
        opened.db.close();
        homeLock = undefined;
        opened.lock.release();
        const { why, failures, detail, room, copyGone } = opened;
        throw new EngineHeldError(why, failures, detail, room, copyGone);
      }
      // It reads no folder: its helper ends here, also one that still starts.
      await closeFolderReads?.();
      closeFolderReads = undefined;
      return await holdClosed(folder, opened, version, options, clock);
    }
    record = new EngineHomeRecord(opened.db, { deciders, botsRoot, holdsAccess: true });
    // A start that migrated stays closed until it commits: see `record-switch.ts`.
    const checked = opened.mode === "closed";
    if (opened.mode === "closed") {
      const { attempt } = opened;
      let closedControl: ControlSocket | undefined;
      let probe: NetServer | undefined;
      try {
        // Its start checks first, which change only the record.
        checkFolders(record);
        checkMainTasks(record, clock.now());
        checkImports({ record, at: clock.now() });
        // Its port bound, refusing every connection: a port another program holds fails here.
        // A port kept or fixed is held to, and one taken fails the start, as the server's own bind
        // does; one only suggested gives way to a free one, and nothing failed.
        const keptPort = options.port === undefined ? record.rememberedPort() : undefined;
        const fixed =
          keptPort ??
          (options.fixedPort === undefined
            ? undefined
            : (options.port ?? options.fixedPort.fallback));
        const host = options.host ?? "127.0.0.1";
        if (fixed !== undefined) probe = await bindRefusing(host, fixed, true);
        else if (options.port !== undefined) {
          probe = await bindRefusing(host, options.port, false).catch(() => {
            suggested = undefined;
            return bindRefusing(host, 0, false);
          });
        }
        if (options.control !== undefined) {
          const closed = { ok: false as const, reason: "settling", version, start };
          closedControl = await startControlSocket(
            folder,
            { status: () => ({ ...closed, schema: SCHEMA_VERSION }) },
            { clock, platform: options.control.platform },
          );
        }
        // Then a few seconds on this one start, before anything opens.
        await closedFor(clock, options.closedMs ?? CLOSED_MS, options.stop);
        markOpened(opened.db, SCHEMA_VERSION);
        options.committed?.();
      } catch (error) {
        folderChecks.abort();
        await closedControl?.close();
        await closeServer(probe);
        record.close();
        record = undefined;
        let failure = noSpaceOr(error);
        // Never opened to apps: the record goes back to as it was before this version migrated it.
        try {
          restoreOwn(folder, attempt, SCHEMA_VERSION, clock.now());
        } catch (notBack) {
          // Put back by the version it came from, or held at a later start. For want of room, that
          // is what the person has to know first.
          if (isFull(notBack)) failure = noSpaceOr(notBack);
        }
        // Put back or not: a later start that holds says it.
        try {
          writeAttempt(folder, { ...attempt, reason: reasonOf(failure) });
        } catch {
          // Its note stays as it was, without the reason.
        }
        throw failure;
      }
      await closedControl?.close();
      await closeServer(probe);
      // Opened for good: a note that can't go now ends nothing.
      endIfCan(
        () => clearAttempt(folder),
        () => retireAtCommit(folder, version, options.programRoot),
      );
    }
    // Retry after a stop at the mark, without shortening the life of a later migration's copy.
    if (readMeta(opened.db, EARLIER_ANSWERS_FOUND) !== "0")
      removeCopies(folder, EARLIER_ANSWERS_MIGRATION);
    // Before any app is let in, and while no call of this process can send: an email the process
    // that ended left sending had no answer from Gmail recorded, and ends as not confirmed. A card
    // it left waiting has no call to send it, and closes unanswered. Each email's entry in the access
    // log that it left under way ends as its card did.
    if (
      record.sendsPending() ||
      record.view((state) => state.sendingMail().length + state.unansweredMail().length > 0)
    )
      record.commit({
        id: `mail-restarted:${randomUUID()}`,
        kind: "mail.restarted",
        payload: {},
        at: clock.now(),
      });
    record.markLoggedReads();
    if (options.serial) await lookForCopy(opened.db, record, folder, options.serial, clock.now);
    holdCopied(opened.db, record, clock.now);
    const copyChanged = new Set<() => void>();
    const copied = (): CopiedState | undefined => copiedState(opened.db);
    /**
     * What a start clears away or settles from the last one, and what goes with its time. In a copy
     * all of it waits for the answer, and after a no for another one.
     */
    const later = (work: () => void): void =>
      copied() === undefined ? work() : void working.then(work);
    later(() => record?.expireAccess());
    const live = new Live();
    const rules =
      `${ENGINE_RULES}\n${TOOLS_RULES}` + (options.personFolders ? `\n${FOLDER_RULES}` : "");
    const elsewhereRules = (machine: string) =>
      `${ENGINE_RULES}\n${sendsFiles(machine) ? TOOLS_RULES_SENDING : TOOLS_RULES_ELSEWHERE}`;
    const profile = join(folder, PROFILE_FOLDER);
    const resolveBot = createBotResolver({ record, botsRoot, rules, elsewhereRules, profile });
    // Ends with the record: what a turn changed in its bot's memory files is that turn's.
    watchMemory({ record, botsRoot, profile }, clock.now, later);
    namer = createNamer({ record, agents, resolveBot, env, now: clock.now });
    const questionLog = log ?? logTo(process.stderr);
    if (copied() === undefined) await recoverQuestionFolders(folder, questionLog);
    else later(() => void recoverQuestionFolders(folder, questionLog));
    // Whether a run found running may go on is held to the time this computer was awake since. The
    // start doesn't wait for that, which can take seconds: only such a run does (`pastLimit`).
    record.awake = awakeTime(clock);
    const wasRunning = record.view((state) =>
      state.unfinishedTurns().some(({ id }) => state.awakeAt(id) !== undefined),
    );
    if (wasRunning) void record.awake.look();
    asker = createAsker({
      home: folder,
      log: questionLog,
      ...options.questionTimers,
      record,
      agents,
      env,
      now: clock.now,
    });
    // The agents' tools, on the socket's listener; handed-over files and a person's are kept in
    // one store in the home. A file a sweep can't remove is told to `log`, or with none on standard
    // error, never thrown from the record's listener or an upload's end.
    const files = createFileStore(folder, { log: log ?? fileNotRemovedToStderr });
    const lostFiles = (checkInId: string, stop: AbortSignal) => {
      const kept = held.view((state) => state.keptFiles(checkInId));
      if (!kept.length || kept.some((file) => file.lost)) return [];
      const edit = new AbortController();
      const unsubscribe = held.subscribe(({ kind, payload }) => {
        if (
          payload.checkInId === checkInId &&
          (kind === "checkin.changed" || kind === "checkin.removed")
        )
          edit.abort();
      });
      const signal = AbortSignal.any([stop, edit.signal]);
      return newlyLost(kept, files.path, signal).finally(unsubscribe);
    };
    accounts = googleAccounts(record, options.google, later);
    const { setUp } = options;
    // Before the tools: a bot's Subscriptions tools reach the programs as the app's calls do.
    const limitReads = createLimitReads({ record, clock });
    programs = createAgentWork({
      record,
      limitReads,
      agents,
      env,
      cwd: folder,
      clock,
      ...(setUp === undefined ? {} : { setUp }),
    });
    const names = computerNames(record.deviceRows(), options.computer?.host);
    // Every engine but the desktop app's own is started with the program.
    const inApp = options.update === undefined;
    // The process that waited for them has ended: no app tells this one how those end.
    if (record.view((state) => state.computersGoingOn().length > 0))
      record.commit({
        id: `computer-adds-left:${randomUUID()}`,
        kind: "computer.adds.left",
        payload: { mac: names.own() },
        at: clock.now(),
      });
    const updates = updateCallers({
      record,
      home: folder,
      ...(options.update === undefined ? {} : { start: options.update }),
    });
    asked = askedUpdates({
      ...{ record, updates, version, computer: names.own, clock },
      ...(options.program !== undefined && { program: options.program }),
      runs: () => options.programRoot !== undefined && updateRuns(options.programRoot),
      inApp,
    });
    const t3Code: T3CodeReach | undefined =
      options.t3Code ??
      (setUp === undefined
        ? undefined
        : {
            find: () => findT3({ env, home: setUp.home, platform: process.platform }),
            get env() {
              return { ...env, HOME: setUp.home };
            },
            cwd: setUp.home,
          });
    tools = createToolEndpoint({
      record,
      programs,
      computers,
      appSettings,
      devices: () => server?.pairedDevices,
      help: () => server?.help,
      ...(IN_APP_UPDATE && { updates: asked }),
      skills: () => ownSkills,
      botsRoot,
      home: folder,
      files,
      clock,
      log: questionLog,
      ...(accounts.use && { google: accounts.use }),
      chat: options.chat,
      chats: () => chats?.chat,
      ...(options.computerHost
        ? { computerHost: options.computerHost }
        : COMPUTER_USE && options.control?.platform === "darwin"
          ? { computerHost: null }
          : {}),
      computerName: names.own,
      personFolders: options.personFolders,
      people: options.people ?? PEOPLE,
      canAsk: canAskOf,
      ...(t3Code && { t3Code }),
      offered: (word) => (machines || undefined)?.offered(word),
      takesBotFiles: (machine) => machines && machines.takesBotFiles(machine),
    });
    const held = record;
    /** The bytes of a file in a task. */
    const fileBytes = (taskId: string, fileId: string): Uint8Array | undefined => {
      const found = held.readers()["file.stored"]!({ taskId, fileId });
      const row = "value" in found ? (found.value as { hash: string } | null) : null;
      return row === null ? undefined : readFileSync(files.path(row.hash));
    };
    uploads = createUploads({
      record,
      files,
      sweep: () => sweepUnused(held, files),
      home: folder,
      clock,
      later,
    });
    // The skills bots share, their bytes in a store of their own in the home.
    library = createLibrary({
      record,
      botsRoot,
      store: createFileStore(folder, { under: "library", log: log ?? fileNotRemovedToStderr }),
      now: clock.now,
      later,
    });
    const ownSkills = createOwnSkills({
      ...{ record, botsRoot, shared: library.copies },
      moved: (botId, name) => runner?.skillMoved(botId, name),
    });
    /** When each machine's link last closed. */
    const lostAt = new Map<string, number>();
    const joinRows = record.deviceRows();
    const machines =
      options.remoteTurns === true &&
      createMachineHub({
        name: (botId) => held.view((state) => state.bot(botId)?.name),
        names: (botId, machineId) =>
          held.view((state) =>
            botsToAsk(state.bots(), botId, machineId).map(({ id, name }) => ({ id, name })),
          ),
        // Before the runner, a restart's `turns.recover` starts what waits for it.
        back: (machineId) => {
          if (runner === undefined) return;
          try {
            // Nothing is written for a link nothing waits for.
            const waits = held.view((state) =>
              state
                .unfinishedTurns()
                .some((turn) => turn.status === "queued" && turn.worksOn === machineId),
            );
            if (!waits) return;
            held.commit({
              id: `${REPORT_ID_PREFIX}machine.back:${randomUUID()}`,
              kind: "machine.back",
              payload: { machineId },
              at: clock.now(),
            });
          } catch {
            // The record was closed first: the next start's `turns.recover` starts them.
          }
        },
        saidSignIns: () => runner?.lookAtHeld(),
        lost: (machineId) => lostAt.set(machineId, clock.now()),
        twoConnected: (machineId) => joinRows.twoConnected(machineId),
        foundTwo: (machineId) => joinRows.setTwoConnected(machineId),
        asksNotYet: (machineId) => joinRows.asksNotYet(machineId),
        keepAsksNotYet: (machineId, said) => joinRows.setAsksNotYet(machineId, said),
        machineName: names.machine,
        free: () => freeBytes(folder),
        land: moveLander({ record, botsRoot, machineName: names.machine, now: clock.now }),
      });
    if (machines) {
      record.modelsThere = machines.models;
      record.chatArriving = machines.chatArriving;
    }
    own = ownBots({
      record,
      botsRoot,
      closeBot: async (botId) => runner?.closeBot(botId),
      now: clock.now,
    });
    if (options.workHome !== undefined) {
      ownWork = keepWork({
        home: options.workHome,
        ...(options.desktopWork && { desktopEngineId: record.engineId }),
        agents,
        env,
        own,
        name: (botId) => held.view((state) => state.bot(botId)?.name),
        computerName: names.own,
        clock,
        later,
        ...(log && { log }),
      });
    }
    const kept = suggested === undefined ? record.rememberedPort() : undefined;
    const { fixedPort } = options;
    let port = suggested ?? kept ?? fixedPort?.fallback;
    if (fixedPort !== undefined && port !== undefined && !(await fixedPort.free(port))) {
      // A copy has no port yet that anything knows, so any free one will do.
      if (copied() === undefined || port === suggested || port === kept)
        throw new PortTakenError(port);
      port = undefined;
    }
    /** Whether the start has done all it does: until then, the port kept before it stays. */
    let started = false;
    /**
     * The port is kept while something points at it (a device session, an entry or a leftover of
     * the tunnel on record) and forgotten once nothing does.
     */
    const settlePort = (): void => {
      try {
        if (!started || server === undefined || record === undefined) return;
        const needed =
          fixedPort !== undefined || record.deviceRows().all().length > 0 || tunnelHolds(folder);
        if (needed) record.rememberPort(server.port);
        else record.forgetPort();
      } catch {
        // The record was closed first: what it last held stands.
      }
    };
    if (options.tunnel !== undefined) {
      tunnel = createTunnel({
        starter: options.tunnel,
        home: folder,
        clock,
        keepPort: () => record!.rememberPort(server!.port),
        released: settlePort,
      });
    }
    const key = engineKey(folder, record);
    const found = key.now();
    if ("refused" in found) log?.(found.refused);
    if (options.lan !== undefined) {
      lan = createLan({
        setUp: options.lan,
        key,
        record,
        engineId: record.engineId,
        clock,
        ...(log && { log }),
      });
    }
    const screen =
      options.control?.platform === "linux" &&
      !tools.computer &&
      virtualScreen(env, record, names.own);
    checkReportedFiles(record, botsRoot);
    server = await startEngineServer({
      skillSamples: env.CLAWTRATE_SKILL_SAMPLES === "1",
      lostFiles,
      record,
      stopUnsaved: (command) => runner?.stopUnsaved(command) === true,
      ownerSecret,
      key,
      ...(options.host === undefined ? {} : { host: options.host }),
      ...(port === undefined ? {} : { port }),
      ...(options.allowedHosts === undefined ? {} : { allowedHosts: options.allowedHosts }),
      ...(options.allowedOrigins === undefined ? {} : { allowedOrigins: options.allowedOrigins }),
      ...(options.computer === undefined ? {} : { computer: options.computer }),
      withApp: inApp,
      ...(screen && { virtualScreen: true as const }),
      ...(options.calls === undefined ? {} : { calls: options.calls }),
      ...(options.people === undefined ? {} : { people: options.people }),
      ...(options.liveEveryMs === undefined ? {} : { liveEveryMs: options.liveEveryMs }),
      lowOnSpace: () => lowOnSpace(folder),
      google: accounts.offered,
      ...(options.control?.platform === "darwin" &&
        tools.computer &&
        (options.computerHost?.preview
          ? { macComputer: true as const }
          : options.computerHost?.installation && { macComputer: "access" as const })),
      readers: {
        ...botReaders({
          record,
          botsRoot,
          folderReads,
          profile,
          preview: async (taskId, title, profile) => runner?.preview(taskId, title, profile),
          unusedSkills: (folder) => unusedSkills(folder, env),
        }),
        ...taskFileReaders({ record, botsRoot }),
        ...library.readers,
        ...tools.readers(),
        ...t3CodeReaders(t3Code),
        ...(importFrom === undefined
          ? IMPORT_UNAVAILABLE.readers
          : {
              ...importReaders({ record, importFrom, engineHome: folder, botsRoot }),
              "bot.folder.preview": async ({ path }: Payload) => {
                const homes = held.view((state) =>
                  state.subscriptions().flatMap(({ home }) => (home ? [home] : [])),
                );
                const value = await readProjectFolder(path, {
                  ...importFrom,
                  excluded: [folder, botsRoot, ...homes],
                });
                return value
                  ? { value }
                  : { refused: "Choose a project folder you can open on this computer." };
              },
            }),
      },
      callers: {
        ...accounts.callers,
        ...botCallers({
          ...{ record, botsRoot, profile, shared: library.copies },
          reopen: (botId) => runner?.reopen(botId),
          skillMoved: (botId, name, main) => runner?.skillMoved(botId, name, main),
        }),
        ...library.callers,
        // A host may come without a view, so one that has it, or a virtual screen, takes this over.
        ...VIEW_UNAVAILABLE_CALLERS,
        ...tools.computer,
        ...(screen && { "computer.view": screen }),
        ...uploads.callers,
        ...heldUntilWorking(namer.callers),
        ...heldUntilWorking(asker.callers),
        ...heldUntilWorking(programs.callers),
        // A person here lets a machine bring its own engine's bots, while it is linked.
        "machine.move.allow": async ({ machineId, bots, linkId }: Payload) => {
          if (!machines) return { refused: REMOTE_TURNS_OFF };
          if (
            !Number.isSafeInteger(bots) ||
            (bots as number) < 1 ||
            (bots as number) > MOVE_BOTS_MAX
          ) {
            return { refused: `Allow from 1 to ${MOVE_BOTS_MAX} bots.` };
          }
          if (typeof machineId === "string") {
            if (linkId !== undefined && machines.moveLink(machineId)?.id !== linkId)
              return { refused: "The connection changed. Press Allow again." };
            if (machines.allowMoves(machineId, bots as number)) return { value: null };
            if (joinRows.twoConnected(machineId))
              return { refused: moveFromTwoLine(names.machine(machineId)) };
          }
          return { refused: "That machine isn't connected." };
        },
        // What a machine's programs list, for an app to choose a bot's model from; `look` asks them.
        "machine.models": async ({ machineId, look }: Payload) => {
          if (!machines) return { refused: REMOTE_TURNS_OFF };
          const id = String(machineId);
          if (look === true && !(await machines.look(id, "first"))) {
            if (machines.linked(id)) return { refused: NO_ANSWER_THERE };
            return { refused: `${names.machine(id) ?? "That machine"} isn't connected.` };
          }
          return { value: machines.allModels(id) ?? { mark: null, agents: [] } };
        },
        "bots.move": async () => ({ refused: moveWords(names.own())(MOVE_NOT_JOINED) }),
        // A move drops bots from the record: only on the engine an update ends on.
        ...(ownWork && heldUntilWorking(ownWork.callers)),
        ...(options.chat && heldUntilWorking(chatCallers(() => chats))),
        ...(tunnel?.callers ?? TUNNEL_UNAVAILABLE_CALLERS),
        ...(lan?.callers ?? LAN_UNAVAILABLE_CALLERS),
        // The local network left on listens again with the new key, as at a start: why it can't is in
        // the shell, and a taken port is tried again.
        async "key.renew"() {
          const had = !("refused" in key.now());
          const made = key.renew();
          if ("refused" in made) return made;
          if ("byHand" in made) return { value: made };
          await lan?.start();
          return { value: { key: made.pin, ...(!had && { made: true }) } };
        },
        ...(IN_APP_UPDATE && updates.callers),
        async "copied.answer"({ here }: Payload) {
          if (typeof here !== "boolean") return { refused: "Say whether the bots work here." };
          if (copied() === undefined)
            return here ? { value: null } : { refused: "The bots work here already." };
          keepCopiedAnswer(opened.db, here);
          try {
            if (here) goOn();
          } catch {
            keepCopiedAnswer(opened.db, false);
            return { refused: "The bots couldn't start. Restart Clawtrate, then choose again." };
          }
          for (const changed of copyChanged) changed();
          return { value: null };
        },
      },
      answersHeld: () => answersHeld,
      copied: {
        state: copied,
        from: () => record?.copiedFrom(),
        phones: () => copiedPhones(opened.db),
        subscribe: (changed) => {
          copyChanged.add(changed);
          return () => copyChanged.delete(changed);
        },
      },
      clock,
      live,
      loading,
      near,
      tools,
      programs,
      canAskEveryTime: (agent) => knownToAskEveryTime(agents, agent),
      cantAskYet,
      canAsk: canAskOf,
      askStatus: askStatus(asking),
      canAskEveryTimeNow: (agent, botId) =>
        canAskEveryTimeNow(agents, agent, { env, cwd: join(botsRoot, botId) }),
      runsOnItsOwn: options.runsOnItsOwn === true,
      ...(tunnel === undefined ? {} : { tunnel }),
      ...(lan === undefined ? {} : { lan }),
      ...(ownWork && { ownWork }),
      updates,
      ...(options.chat && {
        serviceLinks: {
          shown: (from) => chats?.shown(from),
          subscribe: (changed) => {
            chatsChanged.add(changed);
            return () => chatsChanged.delete(changed);
          },
        },
      }),
      sessionsChanged: settlePort,
      skills: ownSkills,
      otherFileBack: (change) => putOtherBack(held, botsRoot, change, clock.now()),
      ...(machines && { machines, diskNames: () => diskNames(botsRoot) }),
      computers,
      appSettings,
      ...(pushUrl === undefined ? {} : { push: { url: pushUrl, ...(log && { log }) } }),
      ...(log && { log }),
      ...(options.waitForYes && { waitForYes: options.waitForYes }),
      ...(options.administratorCommand && {
        administratorCommand: options.administratorCommand,
      }),
      ...(options.sharingOffByApp !== undefined && { sharingOffByApp: options.sharingOffByApp }),
      ...(options.markTerminal && { markTerminal: options.markTerminal }),
      ...(options.markAdministrator && { markAdministrator: options.markAdministrator }),
      ...(options.markProgram !== undefined && { markProgram: options.markProgram }),
    }).catch((error: unknown) => {
      const taken = (error as NodeJS.ErrnoException).code === "EADDRINUSE";
      const fixed = kept ?? (fixedPort === undefined ? undefined : port);
      throw fixed !== undefined && taken ? new PortTakenError(fixed) : error;
    });
    tunnel?.listening(server.port);
    // On the local network again when it was on, with the key and certificate kept: a taken port or
    // a missing certificate is said, and the engine serves on as it does without it.
    await lan?.start();
    // Only once the home's lock is held: a socket file left in the home is then this engine's.
    if (options.control !== undefined) {
      const { port, owner } = server;
      const { platform, terminal } = options.control;
      control = await startControlSocket(
        folder,
        {
          port,
          engineId: record.engineId,
          owner,
          start,
          running: () => running,
          turnsRunning: (waiting) => (waiting ? updates.turnsWait() : record!.turnsRunning()),
          version,
          copied,
        },
        { clock, platform, ...(terminal && { terminal }) },
      );
    }
    // Before an update or a person decides on this start: that wait can outlast it.
    const folderWait = openingWait();
    // Last, once nothing else can fail, and only on the engine an update ends on: what changes the
    // record and starts agents, a restart's turns put back first (`activation.ts`).
    const made = { record, namer, tools, shared: library.copies };
    const runWork = (): void => {
      const { record, namer, tools, shared } = made;
      // First, before anything here writes to a bot's folder.
      keepCutOff(record, botsRoot);
      removeHalfMade(botsRoot);
      if (!checked) checkFolders(record);
      retireGatewayGuides(record, botsRoot, clock.now());
      // Nothing it meets stops a start: what it left, the next one tries again.
      try {
        if (record.keepWriters() > 0) log?.(WRITERS_LEFT_LINE);
      } catch {
        log?.(WRITERS_LEFT_LINE);
      }
      // Check expiry on startup and daily for records set aside and any remaining copies.
      const lookForExpired = (): void => {
        removeExpired(folder, clock.now());
        stopLooking = clock.after(EXPIRED_LOOK_MS, lookForExpired);
      };
      lookForExpired();
      // Yield to sockets and turns between batches, even with years of events to clear.
      const thin = (): void => {
        let delay = 60_000;
        try {
          if (record.thin(clock.now())) delay = 25;
        } catch {
          log?.("Could not clear old events. Will try again in a minute.");
        }
        stopThinning = clock.after(delay, thin);
      };
      stopThinning = clock.after(1000, thin);
      cleanAsides(folder, () => log?.("A record set aside could not be cleaned."));
      // This is the engine the update ended on: the bot's task says how it went.
      asked?.sayRestarted(sentBack);
      if (!checked) {
        checkMainTasks(record, clock.now());
        // An import left running by a process that ended has stopped, whether or not this one
        // imports.
        checkImports({ record, at: clock.now() });
      }
      passOverRoutines(opened.db, record, clock.now);
      const { computer } = options;
      const situation = createSituation({
        record,
        botsRoot,
        clock,
        ...(computer && { computer }),
        computerName: names.own,
        notGiven(bot, machine) {
          const { agent, botRules } = bot;
          return bot.forWork !== undefined && machine === undefined
            ? T3_CHANGES
            : notGivenTo(says, reachesT3)(
                agent,
                botRules,
                machine !== undefined,
                sendsFiles(machine),
              );
        },
      });
      runner = createTurnRunner({
        record,
        limitReads,
        hasOnlyFree: (agent) => programs?.foundOnlyFree(agent) === true,
        agents,
        signIns: {
          isSignedIn: (id) => programs?.isSignedIn(id) ?? "unchecked",
          signsInByKeyHelper: (id) => programs?.signsInByKeyHelper(id) === true,
          lookAt: async (id) => programs?.lookAt(id),
          lookAtUnpaid: async (id) => programs?.lookAtUnpaid(id),
          ran: (id, run) => programs?.ran(id, run),
        },
        resolveBot,
        folderWait,
        live,
        loading,
        near,
        clock,
        env,
        situation,
        tools,
        files: (taskFiles = createTaskFiles(folder, record, files, botsRoot)),
        replyFiles: createReplyFiles({
          record,
          botsRoot,
          files,
          sweep: () => sweepUnused(held, files),
        }),
        skills: {
          link: (botId, signal, incomplete) =>
            linkBotSkills(
              botsRoot,
              botId,
              { incomplete },
              signal,
              () => shared.waiting(botId),
              record.view((state) => state.bot(botId)?.createdAt),
            ),
          ended: (botId, signal) => skillLinksEnded(botsRoot, botId, signal),
          read: (botId) => readSkills(botsRoot, botId),
          place: shared.place,
        },
        onlyAnswers: (turn) => limitedInput(made.record, botsRoot, turn, fileBytes, chats?.channel),
        changes: {
          outside: (botId) => lookOutside(record, botsRoot, botId, clock.now()),
          look: (botId, turnId, seen) =>
            keepBefore(record, turnId, seen ?? lookBefore(record, botsRoot, botId)),
          keep: (before, turnId, beside) => {
            keepRun(record, botsRoot, before, { turnId, beside });
          },
        },
        ...(machines && { machines, machineName: names.machine }),
        computerName: names.own,
        updated: async (agent, signal) => (await programs?.updated(agent, signal)) ?? 0,
      });
      const turns = runner;
      // Nothing it meets stops a start: what it left, the next one tries again.
      try {
        record.beginAnew();
      } catch {
        log?.(ANEW_LEFT_LINE);
      }
      if (!options.chat?.work) endWork(opened.db, clock.now());
      programs?.subscribe(runner.lookAtHeld);
      worker = record.startWorker({
        wakes: runner.wakes,
        handlers: {
          ...runner.handlers,
          ...namer.handlers,
          ...retryEffectHandlers(record),
          ...botEffectHandlers(record, botsRoot, (botId) => turns.closeBot(botId), options.trash),
          ...subscriptionEffectHandlers(folder, {
            endSignIn: (id) => programs?.endSignInOf(id) ?? Promise.resolve(true),
          }),
          ...(importFrom === undefined
            ? {}
            : importEffectHandlers({
                record,
                botsRoot,
                importFrom,
                engineHome: folder,
                profile,
                now: clock.now,
              })),
        },
        now: clock.now,
        wait: (ms) => new Promise((resolve) => clock.after(ms, resolve)),
        pools: { ...namer.pools, ...BOT_WORK_POOLS },
      });
      // The check-ins that come due from now on.
      const scheduledFrom = clock.now();
      scheduler = createCheckInScheduler({
        record,
        clock,
        recheckBot: (botId, signal) => recheckFolder(record, botsRoot, botId, signal),
        bootedAt: scheduledFrom - uptime() * 1000,
        // A bot asks before a step on this Mac's screen: a later answer would find another screen.
        mayEnd: (turnId) => turns.onlyAsks(turnId) && tools?.usedMac(turnId) !== true,
        lostFiles,
        ...(machines && {
          away: (botId) => {
            const machine = record.view((state) => state.bot(botId)?.worksOn ?? null);
            if (machine === null) return undefined;
            const name = names.machine(machine) ?? ITS_MACHINE;
            if (joinRows.twoConnected(machine)) return { away: name, two: true };
            if (machines.connected(machine)) return undefined;
            // Until a machine has had time to dial again after the home starts or its link is lost
            // (its longest wait between dials, and the dial), a routine's run waits for it as a
            // message does.
            const since = lostAt.get(machine) ?? scheduledFrom;
            if (clock.now() - since < RECONNECT_MAX_MS + DIAL_MS) return undefined;
            return { away: name };
          },
        }),
      });
      scheduler.start();
      if (t3Code !== undefined) {
        t3Watcher = createT3Watcher({ record, clock, t3: t3Code });
        t3Watcher.start();
      }
      const { chat } = options;
      if (chat) {
        chats = new ChatServices({
          config: chat,
          home: folder,
          record,
          db: opened.db,
          clock,
          onlyAnswers: (agent) => agents.get(agent)?.capabilities().answersOnly === true,
          ...(chat.work && {
            works: (agent) => {
              const can = agents.get(agent)?.capabilities();
              return can?.ownFolderOnly === true && (can.asksEveryTime ?? false);
            },
          }),
          look: (botId) => void folderHeldNow(record, botsRoot, botId),
          uploads: uploads!,
          bytes: fileBytes,
          // A choice, an answer kept here or one that may not have arrived.
          notify: ({ taskId, what, brief }, personId) => {
            if (personId !== undefined)
              server?.notifyPerson(
                personId,
                taskId,
                what === "here" ? "finished" : "approval",
                brief,
              );
          },
          changed: () => {
            for (const changed of chatsChanged) changed();
          },
          ...(log && { log }),
        });
        for (const changed of chatsChanged) changed();
      }
      markWorking();
    };
    let isDecided = false;
    /** Runs work once an update has decided on this start and, in a copy, the person has. */
    const decided = (): void => {
      isDecided = true;
      if (copied() === undefined) runWork();
    };
    goOn = () => {
      if (isDecided) runWork();
    };
    if (mayRunWork(folder, version, options.programRoot)) decided();
    else {
      const { holdRuns } = server;
      holdRuns(true);
      // Running as the update watching it needs, its health said, but held until it decides.
      const look = (): void => {
        stopWaiting = () => {};
        let may = false;
        try {
          may = mayRunWork(folder, version, options.programRoot);
        } catch {
          // Looked at again next time.
        }
        // Once: a failure here ends the process, and its service starts it again, decided.
        if (may) {
          holdRuns(false);
          return decided();
        }
        stopWaiting = clock.after(ACTIVATION_LOOK_MS, look);
      };
      stopWaiting = clock.after(ACTIVATION_LOOK_MS, look);
    }
    running = true;
    started = true;
    settlePort();
    // Open to apps now. A failure here changes nothing for this start, so it never ends it.
    try {
      endAbandoned(folder, version, options.programRoot);
    } catch {
      try {
        log?.(SWITCH_NOT_ENDED_LINE);
      } catch {
        // Nor does a log that fails.
      }
    }
    // No agent program is looked at until a client follows the shell.
  } catch (error) {
    await shutDown();
    // What is blocked is the record itself, so nothing holds it: said all the same.
    if (error instanceof HeldStart)
      throw new EngineHeldError(error.why, 0, error.message, undefined, false, error.record);
    // Said the same way of a full disk (`record`: no update need be under way), at any start.
    if (endedByFullDisk(error, folder))
      throw new EngineHeldError("blocked", 0, DISK_FULL_LINE, undefined, false, true);
    throw error;
  }

  let closing: Promise<void> | undefined;
  let runsGoOn = () => {};
  const from = record.copiedFrom();
  return {
    port: server.port,
    engineId: record.engineId,
    ...(from !== undefined && { copiedFrom: from }),
    ...(own && { own }),
    ...(options.desktopWork && ownWork && { joinWork: ownWork.join, localWork: ownWork.localWork }),
    pauseRuns(on, startsOnly, holdsAnswers) {
      const pause = (now: boolean) => {
        answersHeld = now && holdsAnswers === true;
        worker?.pause(now ? ["turn.start"] : []);
        runner?.leaveEnded(now && !startsOnly);
      };
      runsGoOn();
      pause(on);
      runsGoOn = on ? clock.after(RUNS_PAUSED_MS, () => pause(false)) : () => {};
    },
    close: () => (closing ??= shutDown()),
  };
}

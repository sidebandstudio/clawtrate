// `engine.update.check` and `engine.update`: a paired app asks whether a newer engine is offered,
// and has the engine update itself (`update.ts`). Each runs `clawtrate-engine update` with `--json`
// as a program of its own, outside the engine's service, so the restart of the service that the
// update makes, which stops this engine, does not stop the update.
import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isFull } from "./record-copy.ts";
import type { EngineRecord } from "./record.ts";
import type { DirectCall } from "./server.ts";
import { roomSaid, type UpdateRoomSaid } from "./update-words.ts";
import { VERSION_PATTERN } from "./version.ts";

/**
 * Whether the engine has the two calls at all. Off, neither is registered nor given a scope, so a
 * connected app gets what an engine from before them answers to a call it has never heard of, and
 * takes this engine for one of those. The command itself is the same either way. On: an update
 * that migrates the record keeps the version that reads it, and puts the record back only while
 * it was never opened (`record-switch.ts`).
 */
export const IN_APP_UPDATE: boolean = true;

/** The person's own call that updates, whose scope is the right a bot's card for it needs. */
export const UPDATE_CALL = "engine.update";
/** The key of a bot's line and card for it (`asked-update.ts`), as a setting's: what, and of what. */
export const UPDATE_KEY = "engine-update:engine";

/** What either call answers, from what `clawtrate-engine update --json` printed. */
export type UpdateOutcome =
  | { result: "available"; current: string; newest: string }
  | { result: "current"; current: string }
  /**
   * Only when the update did not restart this engine: no service of its layout runs its home, so
   * the new version runs once it next starts. Both calls answer it again until then. An update that
   * restarts it stops this engine, and the call is never answered.
   */
  | { result: "updated"; from: string; to: string }
  /**
   * The program's refusal (`refusal.ts`), `cut-off`, `turns-running`, or `not-supported`; `missing`
   * with `no-room`: how many bytes more have to be free, and `room` how many have to be and are.
   * `inApp`, with `not-packaged`: the desktop app runs this engine, and updates it with itself.
   */
  | { result: "failed"; reason: string; missing?: number; room?: UpdateRoomSaid; inApp?: true };

/**
 * Starts `clawtrate-engine update <args>` as a program outside the engine's service, its output to a
 * file in `home`, and gives what it printed once it ends; undefined when it could not be started
 * here, and then nothing started. Tests give a stand-in.
 */
export type StartUpdate = (args: readonly string[], home: string) => Promise<string | undefined>;

/** `engine.update` without `now` while a turn runs: the restart would stop it. */
export const TURNS_RUNNING: UpdateOutcome = { result: "failed", reason: "turns-running" };
/** No program could be started outside the service on this system. */
const NOT_SUPPORTED: UpdateOutcome = { result: "failed", reason: "not-supported" };
/** What an engine with no way to start the program answers: the desktop app's own. */
const NOT_PACKAGED: UpdateOutcome = { result: "failed", reason: "not-packaged", inApp: true };
/** An answer that can't be read, or a program that could not be started: no file is the matter. */
const UNEXPECTED: UpdateOutcome = { result: "failed", reason: "unexpected" };
/** The program of `engine.update` had begun, and ended before it gave its answer: ended or crashed. */
const CUT_OFF: UpdateOutcome = { result: "failed", reason: "cut-off" };
/** What `update --json` prints first when an engine started it, so that one can be told (`CUT_OFF`). */
export const UPDATE_BEGUN = "\n";

/** What the program printed last, one JSON object, as an answer; `unexpected` for anything else. */
export function outcomeOf(printed: string | undefined): UpdateOutcome {
  if (printed === undefined) return NOT_SUPPORTED;
  if (printed === UPDATE_BEGUN) return CUT_OFF;
  let said: Record<string, unknown>;
  try {
    said = JSON.parse(printed.trim().split("\n").at(-1) ?? "") as Record<string, unknown>;
  } catch {
    return UNEXPECTED;
  }
  const version = (value: unknown): value is string =>
    typeof value === "string" && VERSION_PATTERN.test(value);
  if (said === null || typeof said !== "object") return UNEXPECTED;
  if (version(said.available) && version(said.current)) {
    return { result: "available", current: said.current, newest: said.available };
  }
  if (said.updated === false && version(said.current)) {
    return { result: "current", current: said.current };
  }
  if (said.updated === true && version(said.from) && version(said.to)) {
    return { result: "updated", from: said.from, to: said.to };
  }
  if (typeof said.refused === "string" && /^[a-z-]{1,32}$/.test(said.refused)) {
    const { missing } = said;
    const more = Number.isSafeInteger(missing) && (missing as number) > 0;
    const room = roomSaid(said.room);
    return {
      ...{ result: "failed", reason: said.refused },
      ...(more && { missing: missing as number }),
      ...(room && { room }),
    };
  }
  return UNEXPECTED;
}

/** The two calls, and an update of this engine's own as it waits for turns before its restart. */
export interface EngineUpdates {
  callers: Readonly<Record<string, DirectCall>>;
  /**
   * What the program is told as it waits for turns (`update.ts`): whether it waits on. Not once an
   * app asked the update under way to go now, which ends its wait at its next ask.
   */
  turnsWait(): boolean;
  /** Whether an update this engine runs waits for turns now, as the shell says to the apps. */
  waits(): boolean;
  subscribe(listener: () => void): () => void;
}

/** `start` from the program that runs the engine, none in a test of its own. */
export function updateCallers(options: {
  record: Pick<EngineRecord, "turnsRunning">;
  home: string;
  start?: StartUpdate;
}): EngineUpdates {
  const { record, home, start } = options;
  const run = async (args: readonly string[]): Promise<UpdateOutcome> => {
    // Only `serve` and the bare engine of `bin.ts` give it, the ones a release package runs.
    if (start === undefined) return NOT_PACKAGED;
    try {
      return outcomeOf(await start([...args, "--json"], home));
    } catch (error) {
      return isFull(error) ? { result: "failed", reason: "disk-full" } : UNEXPECTED;
    }
  };
  // One of each at a time: a second call while one runs gets the first one's answer.
  let checking: Promise<UpdateOutcome> | undefined;
  let updating: Promise<UpdateOutcome> | undefined;
  // Another version is `current` now, and this engine's own runs until it ends: a later call gets
  // the same answer, and starts no second update.
  let installed: UpdateOutcome | undefined;
  // An app asked the update under way to go now.
  let hurried = false;
  let waiting = false;
  const listeners = new Set<() => void>();
  const wait = (on: boolean) => {
    if (on === waiting) return;
    waiting = on;
    for (const listener of [...listeners]) listener();
  };
  return {
    callers: {
      async "engine.update.check"() {
        if (installed !== undefined) return { value: installed };
        checking ??= run(["--check"]).finally(() => (checking = undefined));
        return { value: await checking };
      },
      async "engine.update"(payload) {
        if (installed !== undefined) return { value: installed };
        const now = payload.now === true;
        if (updating === undefined) {
          if (!now && record.turnsRunning()) return { value: TURNS_RUNNING };
          // Without `--now` the program waits, for a while, for turns started since to end.
          updating = run(["--home", home, ...(now ? ["--now"] : [])]).finally(() => {
            updating = undefined;
            hurried = false;
            wait(false);
          });
        } else if (now) {
          hurried = true;
          wait(false);
        }
        const outcome = await updating;
        if (outcome.result === "updated") installed = outcome;
        return { value: outcome };
      },
    },
    turnsWait() {
      const on = !hurried && record.turnsRunning();
      // The apps hear only of an update one of them asked for, not one run from a terminal.
      if (updating !== undefined) wait(on);
      return on;
    },
    waits: () => waiting,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** How much of the end of the program's output is read: its answer is one short line there. */
const MAX_READ = 64 * 1024;

/**
 * Runs `<node> <entry> update <args>` in a session of its own, which a stop of the service's
 * process group leaves alone: on macOS, launchd ends the job's process group when it takes the job
 * out. On Linux systemd ends every process in the service's control group whatever its session, so
 * there it runs as a scope of its own, `systemd-run --user --scope`, which starts it as this
 * engine's child in a control group apart. Nowhere else, and where `systemd-run` can't be started,
 * nothing starts. Its standard output goes to a file in `home`, never a pipe: a pipe's reader ends
 * with this engine, and a write to it then would end the update in the middle of its rollback.
 */
export const updateStarter =
  (
    node: string,
    entry: string,
    platform: NodeJS.Platform,
    spawn: typeof nodeSpawn = nodeSpawn,
  ): StartUpdate =>
  async (args, home) => {
    const program = [node, entry, "update", ...args];
    const command =
      platform === "darwin"
        ? program
        : platform === "linux"
          ? ["systemd-run", "--user", "--scope", "--collect", "--quiet", "--", ...program]
          : undefined;
    if (command === undefined) return undefined;
    const file = join(home, `.update-${randomBytes(6).toString("hex")}.out`);
    const fd = openSync(file, "wx+", 0o600);
    try {
      // Named only until the program holds it open: nothing is left in the home, even when the
      // restart stops this engine before it could remove it.
      rmSync(file);
      const child = spawn(command[0]!, command.slice(1), {
        detached: true,
        stdio: ["ignore", fd, "ignore"],
        shell: false,
      });
      const started = await new Promise<boolean>((resolve) => {
        child.once("exit", () => resolve(true));
        // Only an error before it ran is its end: once it runs, it is never signalled from here.
        child.once("error", () => {
          if (child.pid === undefined) resolve(false);
        });
      });
      if (!started) return undefined;
      const size = fstatSync(fd).size;
      const bytes = Buffer.alloc(Math.min(size, MAX_READ));
      readSync(fd, bytes, 0, bytes.length, size - bytes.length);
      return bytes.toString("utf8");
    } finally {
      closeSync(fd);
    }
  };

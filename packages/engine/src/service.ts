// `clawtrate-engine service install`, `uninstall` and `status`: `serve` as a service of the person's
// own, started at login and started again when it stops. A launch agent on macOS, a systemd user
// unit on Linux; nothing here needs or asks for administrator rights. Every program that starts,
// stops or looks at a service is run through the starter given, and every folder is given. Each
// command takes `--json`: one JSON object on standard output in place of the sentences.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fchmodSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
  type Stats,
} from "node:fs";
import { uptime } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { NoAnswerError, NoEngineError, type ControlAnswer } from "./control.ts";
import { launcherFile, SERVICE_LABEL } from "./control-client.ts";
import { prepareHome } from "./home.ts";
import {
  CARRIED_ENV,
  MAC_MARKER,
  macUnitOurs,
  macUnitProgram,
  SERVICE_MARKER,
  statOf,
  unitText,
} from "./mac-unit.ts";
import { CURRENT_LINK } from "./program-folder.ts";
import { CLOSED_MS } from "./record-switch.ts";
import { Refusal, type RefusalReason } from "./refusal.ts";
import { closedLine, defaultServeHome } from "./serve.ts";
import { shellWord } from "./shell-word.ts";
import { PORT_TAKEN_EXIT, PortTakenError } from "./start.ts";
import { updateRunning } from "./update-lock.ts";

export { CARRIED_ENV, SERVICE_LABEL };
/** The systemd user unit's name. */
export const SYSTEMD_UNIT = "clawtrate-engine.service";
/** The service's output, in the engine's home. */
export const SERVICE_LOG = "service.log";
/** In the engine's home while the unit `service install` wrote is not loaded yet: its hash, a line. */
export const SERVICE_UNLOADED = "service.unloaded";
/**
 * Set to `1` by our own unit and by nothing else: how `serve` knows it runs under the service. It
 * is ours, not copied from the person's environment, of which only `HOME`, `PATH` and
 * `CARRIED_ENV` are kept.
 */
export const SERVICE_ENV = "CLAWTRATE_ENGINE_SERVICE";
/** Past this size, the log is moved aside when `serve` starts under the service. */
export const SERVICE_LOG_LIMIT = 10 * 1024 * 1024;

/** What has macOS name the app where it lists the engine: the app's own bundle identifier. */
const APP_LINES = `  <key>AssociatedBundleIdentifiers</key>
  <string>dev.clawtrate.desktop</string>
`;

/** How a command ended; `code` is null when it could not be started. */
export interface ServiceRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs a command, its program first, never through a shell, ended past `deadline` milliseconds
 * (`SERVICE_COMMAND_MS` when none is given); tests give a stand-in.
 */
export type ServiceStarter = (command: readonly string[], deadline?: number) => Promise<ServiceRun>;

/** A service program that has not finished by then is ended. */
export const SERVICE_COMMAND_MS = 30_000;
// A blocking systemctl restart can spend systemd's default 90 seconds just stopping the old engine.
const SYSTEMD_RESTART_MS = 100_000;
/** `loginctl enable-linger` has this long of its own: it asks nothing and is tried only once. */
export const LINGER_COMMAND_MS = 10_000;
/** A service program that prints more than this, both outputs together, is ended. */
export const MAX_SERVICE_OUTPUT = 64 * 1024;

/**
 * Runs `command`, never through a shell, and gives how it ended. One that runs past `deadline` or
 * prints past `limit` is ended through its own handle, and gives a null code and why. With `env`,
 * the program has that environment alone, and is looked for on its `PATH`.
 */
export function runBounded(
  command: readonly string[],
  {
    deadline = SERVICE_COMMAND_MS,
    limit = MAX_SERVICE_OUTPUT,
    env,
    cwd,
  }: {
    deadline?: number;
    limit?: number;
    env?: Readonly<Record<string, string>>;
    cwd?: string;
  } = {},
): Promise<ServiceRun> {
  const program = command[0]!;
  return new Promise((resolve) => {
    const child = spawn(program, command.slice(1), {
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
      ...(env !== undefined && { env }),
      ...(cwd !== undefined && { cwd }),
    });
    const kept = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    let size = 0;
    let ended: string | undefined;
    const end = (why: string): void => {
      ended ??= why;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(
      () => end(`${program} did not finish within ${Math.ceil(deadline / 1000)} seconds`),
      deadline,
    );
    for (const name of ["stdout", "stderr"] as const) {
      child[name].on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > limit) end(`${program} printed more than ${limit} bytes`);
        else kept[name].push(chunk);
      });
    }
    child.once("error", () => {
      clearTimeout(timer);
      resolve({ code: null, stdout: "", stderr: `${program} could not be started` });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      const text = (name: "stdout" | "stderr") => Buffer.concat(kept[name]).toString("utf8");
      resolve(
        ended === undefined
          ? { code, stdout: text("stdout"), stderr: text("stderr") }
          : { code: null, stdout: "", stderr: ended },
      );
    });
  });
}

/** The longest line of a program's output that is ever printed. */
const MAX_SAID = 300;

/** The first line of a program's output with something in it, without control characters. */
const oneLine = (text: string): string | undefined => {
  for (const line of text.split("\n")) {
    const clean = [...line]
      .map((char) => (char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f ? " " : char))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (clean !== "") return clean.length > MAX_SAID ? `${clean.slice(0, MAX_SAID)}…` : clean;
  }
  return undefined;
};

export interface ServiceOptions {
  /** The arguments after `service`. */
  argv: readonly string[];
  platform: NodeJS.Platform;
  /** The person's home folder: the service's working folder and its `HOME`. */
  personHome: string;
  /** This program as its lines tell the person to type it (`typedProgram`); else its name alone. */
  program?: string;
  /**
   * The program the service runs: the Node program and the engine's entry file. From a packaged
   * folder the unit names them through its `current` link (`stableProgram`).
   */
  node: string;
  entry: string;
  /** This program's version: a running engine of another is started again by `install`. */
  version: string;
  /** The `PATH` the command was run with: the service finds the agents' programs through it. */
  path: string;
  /** The environment the command was run with: only `CARRIED_ENV` is read from it. */
  env: Readonly<Record<string, string | undefined>>;
  /** Where the unit is kept: `~/Library/LaunchAgents` on macOS, `~/.config/systemd/user` on Linux. */
  unitFolder: string;
  uid: number;
  /** The effective user id, where the system has one: `install` refuses root, 0. */
  euid: number;
  user: string;
  starter: ServiceStarter;
  /** How long `install` watches the service it started (`PORT_WATCH_MS` when none is given). */
  watchMs?: number;
  /** How long a restart or `uninstall` waits for launchd to stop the service (`STOP_WAIT_MS` when none is given). */
  stopWaitMs?: number;
  /** When the computer started, in ms (by the system's own uptime when none is given). */
  bootedAt?: number;
  /** Asks the engine on `home` for its status; rejects when none answers. */
  ask: (home: string) => Promise<ControlAnswer>;
  stdout: Writable;
}

interface UnitValues {
  program: readonly string[];
  personHome: string;
  path: string;
  log: string;
  /** Each of `CARRIED_ENV` that is set, in that order, with its value. */
  carried: readonly (readonly [string, string])[];
  /** Whether a Mac's launch file names the app (`APP_LINES`): only one written anew does. */
  namesApp: boolean;
}

interface System {
  file: string;
  marker: string;
  render(values: UnitValues): string;
  /** The program a unit of ours runs; undefined when it can't be read. */
  program(text: string): string[] | undefined;
  /** Whether a unit with this text carries our marker and label. */
  ours(text: string): boolean;
  start: string[][];
  restart: string[][];
  stop: string[];
  /**
   * Starts the service's program again in one step the service manager carries out by itself, so
   * a kill of the program that asked can't leave it stopped with nothing set to start it; how it
   * starts with the system is left as it was. Its first command fails for a job not loaded.
   */
  again: string[][];
  /** Asks the system, read only, whether the service is loaded and running. */
  state: string[];
  stateOf(run: ServiceRun): ServiceState;
  /** The exit code of the service's last run that ended, from `state`'s answer; undefined for none. */
  ended(run: ServiceRun): number | undefined;
  /** Whether the system's answer to `state` says the service is not loaded or not active. */
  gone(run: ServiceRun): boolean;
  /** The service's process, from `state`'s answer. */
  process(run: ServiceRun): ServiceProcess;
}

/** The id of the service's process; `none` while none runs; `unread` for an answer that doesn't say. */
export type ServiceProcess = number | "none" | "unread";

/** Loaded and running; loaded and not running; not loaded; or the system did not say. */
export type ServiceState = "running" | "stopped" | "unloaded" | "unknown";

/** The exit status `launchctl print` gives for a service that is not loaded: "Could not find service". */
const LAUNCHCTL_NOT_FOUND = 113;
/**
 * How long a launch agent taken out by `launchctl bootout` has to be gone before it is loaded again:
 * `bootout` returns while launchd is still stopping it, which ends a job still running 20 s after
 * `TERM` (its default `ExitTimeOut`).
 */
export const STOP_WAIT_MS = 30_000;
/** How often that wait looks. */
const STOP_WAIT_STEP_MS = 250;
/**
 * The exit statuses `launchctl bootstrap gui/<uid>` gives when the person has no session at the
 * screen, which is where that domain lives: 112, "Could not find specified domain", and 125,
 * "Domain does not support specified action". launchctl exits with its error's code.
 */
const LAUNCHCTL_NO_SESSION = new Set([112, 125]);
/** The sentence for a Mac with nobody logged in at its screen. */
export const NO_SESSION_LINE =
  "Nobody is logged in at this Mac's screen, so the service has no session to start in; it starts when you next log in there.";

const hasControlCharacter = (value: string): boolean =>
  [...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);

const xml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** A word of a unit's command line as systemd reads it: quoted, with specifiers and variables kept literal. */
const systemdWord = (value: string): string =>
  `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("$", "$$$$").replaceAll("%", "%%")}"`;
/**
 * The first word of a unit's command line, the program's path: systemd expands no variables in it
 * and refuses one holding a backslash, a quote or a glob character, so those are refused before.
 */
const systemdProgram = (value: string): string => `"${value.replaceAll("%", "%%")}"`;
/** Why systemd can't take `path` as the first word of its command line; undefined when it can. */
const systemdProgramRefused = (path: string): string | undefined =>
  /[\\"'*?[]/.test(path) || hasControlCharacter(path)
    ? `${path} can't be the program of a systemd unit: its path holds a backslash, a quote, *, ? or [. Install with a Node program at another path.`
    : undefined;
/** A value systemd unquotes but does not expand variables in. */
const systemdValue = (value: string): string =>
  `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`;

/** The words of a command line `systemdWord` wrote, its quotes and escapes taken off. */
function systemdWords(line: string): string[] {
  const words: string[] = [];
  let at = 0;
  while (at < line.length) {
    if (line[at] === " ") {
      at += 1;
      continue;
    }
    const quoted = line[at] === '"';
    if (quoted) at += 1;
    let word = "";
    while (at < line.length && line[at] !== (quoted ? '"' : " ")) {
      const char = line[at]!;
      const next = line[at + 1];
      // The first word, the program's path, has no variables: its `$` is never doubled.
      const doubled = (char === "%" || (char === "$" && words.length > 0)) && next === char;
      const escaped = quoted && char === "\\" && next !== undefined;
      word += escaped ? next : char;
      at += doubled || escaped ? 2 : 1;
    }
    if (quoted) at += 1;
    words.push(word);
  }
  return words;
}

function macSystem(folder: string, uid: number): System {
  const file = join(folder, `${SERVICE_LABEL}.plist`);
  const target = `gui/${uid}/${SERVICE_LABEL}`;
  const bootstrap = ["launchctl", "bootstrap", `gui/${uid}`, file];
  return {
    file,
    marker: MAC_MARKER,
    render: ({ program, personHome, path, log, carried, namesApp }) =>
      [
        `<?xml version="1.0" encoding="UTF-8"?>`,
        `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
        MAC_MARKER,
        `<plist version="1.0">`,
        `<dict>`,
        `  <key>Label</key>`,
        `  <string>${SERVICE_LABEL}</string>`,
        `  <key>ProgramArguments</key>`,
        `  <array>`,
        ...program.map((word) => `    <string>${xml(word)}</string>`),
        `  </array>`,
        `  <key>EnvironmentVariables</key>`,
        `  <dict>`,
        `    <key>HOME</key>`,
        `    <string>${xml(personHome)}</string>`,
        `    <key>PATH</key>`,
        `    <string>${xml(path)}</string>`,
        `    <key>${SERVICE_ENV}</key>`,
        `    <string>1</string>`,
        ...carried.flatMap(([name, value]) => [
          `    <key>${name}</key>`,
          `    <string>${xml(value)}</string>`,
        ]),
        `  </dict>`,
        `  <key>WorkingDirectory</key>`,
        `  <string>${xml(personHome)}</string>`,
        `  <key>RunAtLoad</key>`,
        `  <true/>`,
        `  <key>KeepAlive</key>`,
        `  <true/>`,
        `  <key>ThrottleInterval</key>`,
        `  <integer>5</integer>`,
        `  <key>StandardOutPath</key>`,
        `  <string>${xml(log)}</string>`,
        `  <key>StandardErrorPath</key>`,
        `  <string>${xml(log)}</string>`,
        `${namesApp ? APP_LINES : ""}</dict>`,
        `</plist>`,
        ``,
      ].join("\n"),
    program: macUnitProgram,
    ours: macUnitOurs,
    start: [bootstrap],
    // Taking out a job that is not loaded fails, and is no failure here.
    restart: [["launchctl", "bootout", target], bootstrap],
    stop: ["launchctl", "bootout", target],
    // launchd ends the running program and starts the job again itself.
    again: [["launchctl", "kickstart", "-k", target]],
    state: ["launchctl", "print", target],
    stateOf: (run) =>
      run.code === 0
        ? /^\s*state = running\s*$/m.test(run.stdout)
          ? "running"
          : "stopped"
        : run.code === LAUNCHCTL_NOT_FOUND
          ? "unloaded"
          : "unknown",
    // Kept by launchd across the runs it starts again, until the job is taken out. Some macOS
    // versions name the code after it ("78: EX_CONFIG").
    ended: (run) =>
      run.code === 0
        ? codeOf(/^\s*last exit code = (\d+)(?:: [^\n]*)?\s*$/m.exec(run.stdout)?.[1])
        : undefined,
    gone: (run) => run.code === LAUNCHCTL_NOT_FOUND,
    process(run) {
      if (run.code !== 0) return run.code === LAUNCHCTL_NOT_FOUND ? "none" : "unread";
      const pid = /^\s*pid = (\d+)\s*$/m.exec(run.stdout)?.[1];
      if (pid !== undefined) return Number(pid);
      const state = /^\s*state = (.+?)\s*$/m.exec(run.stdout)?.[1];
      return state === undefined || state === "running" ? "unread" : "none";
    },
  };
}

/** An exit code as the system printed it, digits alone; undefined for anything else. */
const codeOf = (said: string | undefined): number | undefined =>
  said !== undefined && /^\d{1,3}$/.test(said) ? Number(said) : undefined;

/** The properties `systemctl show` printed; undefined when it failed or printed none. */
function systemdSaid(run: ServiceRun): Map<string, string> | undefined {
  const said = new Map(
    run.stdout.split("\n").map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1).trim()] as const;
    }),
  );
  return run.code === 0 && said.has("LoadState") ? said : undefined;
}

function linuxSystem(folder: string): System {
  const file = join(folder, SYSTEMD_UNIT);
  const marker = `# ${SERVICE_MARKER}`;
  const user = (...args: string[]) => ["systemctl", "--user", ...args];
  // Starting again after the start limit was reached needs the failure reset first.
  const start = [
    user("daemon-reload"),
    user("enable", SYSTEMD_UNIT),
    user("reset-failed", SYSTEMD_UNIT),
    user("restart", SYSTEMD_UNIT),
  ];
  return {
    file,
    marker,
    render: ({ program, personHome, path, log, carried }) =>
      [
        marker,
        "[Unit]",
        "Description=Clawtrate engine",
        "StartLimitIntervalSec=300",
        "StartLimitBurst=5",
        "",
        "[Service]",
        "Type=simple",
        "WorkingDirectory=%h",
        `Environment=${systemdValue(`HOME=${personHome}`)}`,
        `Environment=${systemdValue(`PATH=${path}`)}`,
        `Environment=${systemdValue(`${SERVICE_ENV}=1`)}`,
        ...carried.map(([name, value]) => `Environment=${systemdValue(`${name}=${value}`)}`),
        `ExecStart=${[systemdProgram(program[0]!), ...program.slice(1).map(systemdWord)].join(" ")}`,
        "Restart=always",
        "RestartSec=5",
        // One program of the engine's that runs out of memory, an installer say, ends alone.
        "OOMPolicy=continue",
        `StandardOutput=append:${log.replaceAll("%", "%%")}`,
        `StandardError=append:${log.replaceAll("%", "%%")}`,
        "",
        "[Install]",
        "WantedBy=default.target",
        "",
      ].join("\n"),
    program(text) {
      const line = text.split("\n").find((each) => each.startsWith("ExecStart="));
      return line === undefined ? undefined : systemdWords(line.slice("ExecStart=".length));
    },
    ours: (text) => text.split("\n").includes(marker),
    start,
    restart: start,
    stop: user("disable", "--now", SYSTEMD_UNIT),
    // One job for systemd, which carries it out whether or not the program that asked is there.
    // Not `enable`: whether it starts with the person's session stays as it was.
    again: [user("reset-failed", SYSTEMD_UNIT), user("restart", SYSTEMD_UNIT)],
    state: user(
      "show",
      SYSTEMD_UNIT,
      "--property=LoadState",
      "--property=ActiveState",
      "--property=UnitFileState",
      "--property=ExecMainCode",
      "--property=ExecMainStatus",
      "--property=MainPID",
    ),
    stateOf(run) {
      const said = systemdSaid(run);
      if (said === undefined) return "unknown";
      // Not known to the user manager, or not set to start with it.
      if (said.get("LoadState") !== "loaded" || said.get("UnitFileState") !== "enabled") {
        return "unloaded";
      }
      return said.get("ActiveState") === "active" ? "running" : "stopped";
    },
    // Its status, when its main process exited (code 1, CLD_EXITED) rather than was killed; systemd
    // keeps it until the next run starts, `RestartSec` later.
    ended(run) {
      const said = systemdSaid(run);
      return said?.get("ExecMainCode") === "1" ? codeOf(said.get("ExecMainStatus")) : undefined;
    },
    gone(run) {
      const said = systemdSaid(run);
      return said?.get("LoadState") === "not-found" || said?.get("ActiveState") === "inactive";
    },
    process(run) {
      const pid = systemdSaid(run)?.get("MainPID");
      if (pid === undefined || !/^\d+$/.test(pid)) return "unread";
      return pid === "0" ? "none" : Number(pid);
    },
  };
}

type Found =
  | { kind: "none" }
  | { kind: "other"; what: string }
  | { kind: "ours"; text: string; program: string[] | undefined };

/** What is at the unit's path, read without following a link. */
function readUnit(system: System): Found {
  const found = unitText(system.file);
  if ("kind" in found) return found;
  const { text } = found;
  if (!system.ours(text)) return { kind: "other", what: "was not written by clawtrate-engine" };
  return { kind: "ours", text, program: system.program(text) };
}

/** Writes `text` to a new file beside `file`, then renames it into place: no path there is followed. */
function writeUnit(file: string, text: string): void {
  const folder = dirname(file);
  mkdirSync(folder, { recursive: true });
  const fresh = join(folder, `.${basename(file)}.${randomBytes(6).toString("hex")}.tmp`);
  const fd = openSync(fresh, "wx", 0o644);
  try {
    try {
      writeSync(fd, text);
      fchmodSync(fd, 0o644);
    } finally {
      closeSync(fd);
    }
    renameSync(fresh, file);
  } catch (error) {
    rmSync(fresh, { force: true });
    throw error;
  }
}

/**
 * Moves the service's log aside, once, when `serve` runs under the service and the log is past
 * `limit`. Under the service means both that the unit said so (`SERVICE_ENV`, which only our own
 * unit sets) and that the output, `fd`, is the log in `home`: both service managers open that file
 * for appending (systemd by `append:`; a launch agent's output path too, which could not be run
 * here to confirm), so emptying it leaves the next write at its start. The log is copied to
 * `service.log.1`, the one older copy kept, and emptied in place: the service still holds it open.
 * A `serve` run by hand, redirected or not, has no such variable, and its output is never touched.
 */
export function rotateServiceLog(
  home: string,
  underService: boolean,
  fd = 1,
  limit = SERVICE_LOG_LIMIT,
): void {
  if (!underService) return;
  const log = join(home, SERVICE_LOG);
  const aside = `${log}.1`;
  const fresh = `${aside}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const output = fstatSync(fd);
    const found = statOf(log);
    if (!found?.isFile() || found.ino !== output.ino || found.dev !== output.dev) return;
    if (found.size <= limit) return;
    copyFileSync(log, fresh, constants.COPYFILE_EXCL);
    renameSync(fresh, aside);
    ftruncateSync(fd, 0);
  } catch {
    // A log that can't be moved aside never keeps the engine from starting.
    rmSync(fresh, { force: true });
  }
}

/** The engine's program by its name alone, as a person types it where its folder is on their `PATH`. */
export const PROGRAM_NAME = "clawtrate-engine";

/**
 * Whether the person's launcher (`launcherFile`) leads to the packaged program in `programRoot`: the
 * same file, however each path is spelled.
 */
export function launcherLeads(programRoot: string, personHome: string): boolean {
  try {
    const [launcher, program] = [
      statSync(launcherFile(personHome)),
      statSync(join(programRoot, CURRENT_LINK, "bin", PROGRAM_NAME)),
    ];
    return launcher.dev === program.dev && launcher.ino === program.ino;
  } catch {
    return false;
  }
}

/**
 * This program as a line for the person to type names it: the launcher's whole path from `~`, which
 * works whatever their `PATH` holds, when it leads here; else the name alone.
 */
export const typedProgram = (programRoot: string | undefined, personHome: string): string =>
  programRoot !== undefined && launcherLeads(programRoot, personHome)
    ? `~/${relative(personHome, launcherFile(personHome))}`
    : PROGRAM_NAME;

/** How `stableProgram` looks at a path: without following a link, and following it. */
export interface StableLook {
  lstat(path: string): Pick<Stats, "isSymbolicLink">;
  stat(path: string): Pick<Stats, "dev" | "ino" | "isFile">;
}

/**
 * The Node program and entry file a unit names. Run from a packaged folder, where `entry` is
 * `<root>/<version>/lib/engine.mjs`, its Node is `lib/node` beside it, and `<root>/current` is a
 * link that resolves to `<root>/<version>`, they are named through that link, so an update that
 * points it at another version keeps the unit as it is. Anything else, a checkout among them, is
 * named as it is.
 */
export function stableProgram(
  node: string,
  entry: string,
  look: StableLook = { lstat: lstatSync, stat: statSync },
): { node: string; entry: string; current: boolean } {
  const lib = dirname(entry);
  const version = dirname(lib);
  const root = dirname(version);
  const asItIs = { node, entry, current: false };
  if (basename(entry) !== "engine.mjs" || basename(lib) !== "lib") return asItIs;
  const current = join(root, CURRENT_LINK);
  try {
    if (!look.lstat(current).isSymbolicLink()) return asItIs;
    // The same folder by its device and file numbers, never by the spelling of its path, which a
    // file system that does not tell case apart may give either way.
    const [named, own] = [look.stat(current), look.stat(version)];
    if (named.dev !== own.dev || named.ino !== own.ino) return asItIs;
    if (!look.stat(join(lib, "node")).isFile()) return asItIs;
  } catch {
    return asItIs;
  }
  const named = join(current, "lib");
  return { node: join(named, "node"), entry: join(named, "engine.mjs"), current: true };
}

/**
 * How the service of ours that runs `home` is, as its system says, read only; undefined when no
 * unit of ours runs that home, or on a system with no service.
 */
export async function serviceStateOf(
  options: Pick<ServiceOptions, "platform" | "unitFolder" | "uid" | "starter">,
  home: string,
): Promise<ServiceState | undefined> {
  const { platform, unitFolder, uid, starter } = options;
  if (platform !== "darwin" && platform !== "linux") return undefined;
  const system = platform === "darwin" ? macSystem(unitFolder, uid) : linuxSystem(unitFolder);
  let found: Found;
  try {
    found = readUnit(system);
  } catch {
    return undefined;
  }
  const runs = found.kind === "ours" ? found.program?.at(-1) : undefined;
  if (runs === undefined || resolve(runs) !== resolve(home)) return undefined;
  return system.stateOf(await starter(system.state));
}

/** The service of a packaged engine: the home it serves, and its restart. */
export interface PackagedService {
  home: string;
  /**
   * Starts its program again in one step of the service manager's own (`System.again`); a job
   * not loaded is loaded, as `install` would.
   */
  restart(): Promise<void>;
  /** Its process now, as the service manager says; nothing of the engine is asked. */
  process(): Promise<ServiceProcess>;
  /** Adds a line to its log, where it has one; what stands in the way is not said. */
  log(line: string): void;
}

/** How long the service manager has to say which process the service runs. */
const PROCESS_LOOK_MS = 5_000;

/**
 * The service installed for the packaged engine at `root`: a unit of ours whose program is
 * `<root>/current/lib/node`. Undefined when there is none, or it runs another program.
 */
export function packagedService(
  options: Pick<ServiceOptions, "platform" | "unitFolder" | "uid" | "starter" | "stopWaitMs">,
  root: string,
): PackagedService | undefined {
  const { platform, unitFolder, uid, starter, stopWaitMs } = options;
  if (platform !== "darwin" && platform !== "linux") return undefined;
  const system = platform === "darwin" ? macSystem(unitFolder, uid) : linuxSystem(unitFolder);
  const found = readUnit(system);
  const program = found.kind === "ours" ? found.program : undefined;
  if (program === undefined || program[0] !== join(root, CURRENT_LINK, "lib", "node")) {
    return undefined;
  }
  const home = program.at(-1)!;
  return {
    home,
    process: async () => system.process(await starter(system.state, PROCESS_LOOK_MS)),
    log(line) {
      try {
        const { O_WRONLY, O_APPEND, O_NOFOLLOW, O_NONBLOCK } = constants;
        const fd = openSync(join(home, SERVICE_LOG), O_WRONLY | O_APPEND | O_NOFOLLOW | O_NONBLOCK);
        try {
          writeSync(fd, `${line}\n`);
        } finally {
          closeSync(fd);
        }
      } catch {
        // No log, or none it can write to.
      }
    },
    restart: async () => {
      const ran = await starter(system.again[0]!);
      // Not loaded, so not running: loaded and started, never stopped first.
      const commands = ran.code !== 0 ? system.start : system.again.slice(1);
      const start: ServiceStarter = (command, deadline) =>
        starter(
          command,
          platform === "linux" && command[2] === "restart" ? SYSTEMD_RESTART_MS : deadline,
        );
      await runAll(start, system, commands, stopWaitMs);
    },
  };
}

const shown = (program: readonly string[]): string =>
  program.map((word) => (/[\s"'\\$]/.test(word) ? JSON.stringify(word) : word)).join(" ");

const leftAlone = (system: System, what: string): Error =>
  new Refusal(`${system.file} ${what}; it is left as it is.`, "unit-not-ours");

const failed = (command: readonly string[], run: ServiceRun): string => {
  const said = oneLine(`${run.stderr}\n${run.stdout}`);
  return `${command.join(" ")} failed${said === undefined ? "" : `: ${said}`}`;
};

const stillStopping = (command: readonly string[], limit: number): string =>
  `it was still stopping ${Math.ceil(limit / 1000)} seconds after ${command.join(" ")}`;

/**
 * Whether the system says the service is not loaded, looking every `STOP_WAIT_STEP_MS` until
 * `limit` milliseconds have passed; false when it still is then.
 */
async function goneWithin(
  starter: ServiceStarter,
  system: System,
  limit: number,
): Promise<boolean> {
  const until = Date.now() + limit;
  for (;;) {
    if (system.gone(await starter(system.state, Math.max(until - Date.now(), 1_000)))) return true;
    const left = until - Date.now();
    if (left <= 0) return false;
    await sleep(Math.min(STOP_WAIT_STEP_MS, left));
  }
}

async function runAll(
  starter: ServiceStarter,
  system: System,
  commands: readonly string[][],
  stopWaitMs = STOP_WAIT_MS,
): Promise<void> {
  for (const command of commands) {
    const run = await starter(command);
    if (command[1] === "bootstrap" && run.code !== null && LAUNCHCTL_NO_SESSION.has(run.code)) {
      throw new Refusal(NO_SESSION_LINE, "no-session");
    }
    // A launch agent that was not loaded can't be taken out; starting it says what is wrong.
    if (run.code !== 0 && command[1] !== "bootout") {
      throw new Error(`The service is in ${system.file}, but ${failed(command, run)}.`);
    }
    // `bootout` returns while launchd is still stopping the job, and loading it again before it
    // is gone fails: "Bootstrap failed: 5: Input/output error".
    if (
      command[1] === "bootout" &&
      run.code === 0 &&
      !(await goneWithin(starter, system, stopWaitMs))
    ) {
      throw new Error(
        `The service is in ${system.file}, but ${stillStopping(command, stopWaitMs)}.`,
      );
    }
  }
}

/** Whether the user manager outlives a logout: on, off, or the system did not say. */
type Lingering = "on" | "off" | "unknown";

/** Whether lingering is on for the person, as `loginctl` says. */
async function lingeringNow(options: ServiceOptions): Promise<Lingering> {
  const run = await options.starter([
    "loginctl",
    "show-user",
    options.user,
    "--property=Linger",
    "--value",
  ]);
  const said = run.code === 0 ? run.stdout.trim() : "";
  return said === "yes" ? "on" : said === "no" ? "off" : "unknown";
}

/**
 * Lingering after `install` has tried to turn it on for the person's own user, when it was not on:
 * with no `sudo`, nothing asked (`--no-ask-password`, standard input closed) and a short wait of
 * its own; then it is looked at again.
 */
async function lingeringTried(options: ServiceOptions): Promise<Lingering> {
  if ((await lingeringNow(options)) === "on") return "on";
  const enable = ["loginctl", "--no-ask-password", "enable-linger", options.user];
  await options.starter(enable, LINGER_COMMAND_MS);
  return lingeringNow(options);
}

/** The line an administrator runs to turn lingering on for `user`. */
const lingerCommand = (user: string): string => `sudo loginctl enable-linger ${shellWord(user)}`;

function lingerLine(user: string, lingering: Lingering): string {
  if (lingering === "on") {
    return `Lingering is on for ${user}, so the service keeps running after they log out.`;
  }
  if (lingering === "off") {
    return `Lingering is off for ${user}, so the service stops when they log out; an administrator turns it on with: ${lingerCommand(user)}`;
  }
  return `The system did not say whether lingering is on for ${user}; to check: loginctl show-user ${shellWord(user)} --property=Linger`;
}

/** Lingering as `--json` gives it, with the administrator's line when it is off. */
const lingerJson = (user: string, lingering: Lingering) => ({
  lingering,
  ...(lingering === "off" && { lingerCommand: lingerCommand(user) }),
});

/** One JSON object, on its own line. */
const jsonLine = (value: object): string => `${JSON.stringify(value)}\n`;

/** The version the engine on `home` runs, or why it could not be learned; `held`: by its service. */
async function runningVersion(
  options: ServiceOptions,
  home: string,
): Promise<{ version?: string; unknown?: RefusalReason; held?: boolean }> {
  let answer: ControlAnswer;
  try {
    answer = await options.ask(home);
  } catch (error) {
    if (error instanceof NoAnswerError) return { unknown: "slow" };
    return { unknown: error instanceof NoEngineError ? "no-engine" : "failed" };
  }
  if (answer.ok && typeof answer.version === "string") return { version: answer.version };
  if (isHeld(answer) && answer.service === true) return { held: true };
  return { unknown: !answer.ok && answer.reason === "busy" ? "busy" : "failed" };
}

/** Whether the answer is an engine's that stays closed to apps until it is started again (`HeldStart`). */
const isHeld = (answer: ControlAnswer | undefined): answer is ControlAnswer & { ok: false } =>
  answer?.ok === false && answer.reason === "held";

/** Whether an engine answers on `home`'s control socket. */
const answering = (options: ServiceOptions, home: string): Promise<ControlAnswer | undefined> =>
  options.ask(home).catch(() => undefined);

const USE = "Use: clawtrate-engine service install|uninstall|status [--home <folder>] [--json]";

/** `service install`, `uninstall` or `status`, as `argv` says. */
export async function runService(options: ServiceOptions): Promise<void> {
  const [command, ...rest] = options.argv;
  if (options.platform === "win32") {
    throw new Refusal("clawtrate-engine service is not available on Windows yet.", "platform");
  }
  if (options.platform !== "darwin" && options.platform !== "linux") {
    throw new Refusal(
      `clawtrate-engine service is not available on ${options.platform}.`,
      "platform",
    );
  }
  if (command !== "install" && command !== "uninstall" && command !== "status")
    throw new Refusal(USE, "usage");
  const { values } = parseArgs({
    args: rest,
    options: { home: { type: "string" }, json: { type: "boolean" } },
    strict: true,
    allowPositionals: false,
  });
  if (values.home === "") throw new Refusal("--home takes a folder.", "usage");
  const json = values.json === true;
  const system =
    options.platform === "darwin"
      ? macSystem(options.unitFolder, options.uid)
      : linuxSystem(options.unitFolder);
  const found = readUnit(system);
  const unitHome = found.kind === "ours" ? found.program?.at(-1) : undefined;
  const given = values.home === undefined ? undefined : resolve(values.home);
  // With no --home, the home our unit names: a command never moves the service unasked.
  const fallback = defaultServeHome(options.personHome);
  const home = given ?? unitHome ?? fallback;
  const homeFlag = home === fallback ? "" : ` --home ${shellWord(home)}`;
  const repair = `${options.program ?? PROGRAM_NAME} service install --home ${shellWord(home)}`;
  if (command === "install") {
    const moves = unitHome !== undefined && unitHome !== home ? unitHome : undefined;
    return install(options, system, found, { home, homeFlag, moves, json });
  }
  if (command === "uninstall") return uninstall(options, system, found, home, json);
  return status(options, system, found, home, repair, json);
}

/**
 * Each of `CARRIED_ENV` set in `env`, with its value, a leading `~/` (or `~` alone) made the
 * person's home, as a shell that quoted it never did; and the names of the ones left out, which
 * are still not an absolute path of printable characters. The service runs without those, as it
 * did before any was carried.
 */
function carriedEnv(
  env: Readonly<Record<string, string | undefined>>,
  personHome: string,
): { carried: (readonly [string, string])[]; left: string[] } {
  const carried: (readonly [string, string])[] = [];
  const left: string[] = [];
  for (const name of CARRIED_ENV) {
    const given = env[name];
    if (given === undefined || given === "") continue;
    const value =
      given === "~"
        ? personHome
        : given.startsWith("~/")
          ? join(personHome, given.slice(2))
          : given;
    const printable = [...value].every((char) => {
      const code = char.codePointAt(0) as number;
      return code >= 0x20 && code !== 0x7f && (code < 0x80 || code > 0x9f);
    });
    if (value.startsWith("/") && printable) carried.push([name, value]);
    else left.push(name);
  }
  return { carried, left };
}

/** The line `install` prints for the variables it left out of the unit. */
export const notCarriedLine = (names: readonly string[]): string =>
  `Not carried into the service, as not an absolute folder: ${names.join(", ")}.`;

interface InstallHome {
  home: string;
  /** What `pair` needs to find this home: nothing for the default one. */
  homeFlag: string;
  /** The home our unit names now, when the service moves from it to `home`. */
  moves: string | undefined;
  json: boolean;
}

async function install(
  options: ServiceOptions,
  system: System,
  found: Found,
  { home, homeFlag, moves, json }: InstallHome,
): Promise<void> {
  if (options.euid === 0) throw rootRefused();
  const { personHome, path, starter } = options;
  const log = join(home, SERVICE_LOG);
  const { node, entry, current } = stableProgram(options.node, options.entry);
  const program = [node, entry, "serve", "--home", home];
  for (const value of [...program, personHome, path]) {
    if (hasControlCharacter(value)) {
      throw new Refusal(
        `${JSON.stringify(value)} holds a line break or another control character, which a service unit can't carry.`,
        "unit-value",
      );
    }
  }
  // An empty or relative entry would have the service look for programs in its working folder.
  const loose = path.split(":").find((entry) => !entry.startsWith("/"));
  if (loose !== undefined) {
    throw new Refusal(
      `This terminal's PATH holds ${loose === "" ? "an empty entry" : `a relative entry, ${JSON.stringify(loose)}`}, which the service would look for programs in; take it out of PATH and install again.`,
      "unit-value",
    );
  }
  const refused = options.platform === "linux" ? systemdProgramRefused(node) : undefined;
  if (refused !== undefined) throw new Refusal(refused, "unit-value");
  const { carried, left } = carriedEnv(options.env, personHome);
  // A launch file that is there keeps naming the app or not: macOS can take one that names it anew
  // for a new item, and one a person switched off must stay off.
  const namesApp = found.kind !== "ours" || found.text.includes(APP_LINES);
  const text = system.render({ program, personHome, path, log, carried, namesApp });
  // Said once, before anything else: in `--json`, as `notCarried`.
  const notCarried = left.length === 0 ? {} : { notCarried: left };
  if (left.length > 0 && !json) options.stdout.write(`${notCarriedLine(left)}\n`);
  if (found.kind === "other") throw leftAlone(system, found.what);
  const unloaded = join(home, SERVICE_UNLOADED);
  const hash = createHash("sha256").update(text).digest("hex");
  /**
   * The units, by hash, that an install since the computer's start was cut off on: about to be
   * written, or written and not loaded. The computer's start loads the one that is there.
   */
  const leftUnloaded = (): string[] => {
    const at = statSync(unloaded, { throwIfNoEntry: false })?.mtimeMs;
    const booted = options.bootedAt ?? Date.now() - uptime() * 1_000;
    return at === undefined || at < booted ? [] : readFileSync(unloaded, "utf8").split("\n");
  };
  const load = async (commands: readonly string[][]) => {
    await runAll(starter, system, commands, options.stopWaitMs);
    rmSync(unloaded, { force: true });
  };
  const ask = () => answering(options, home);
  const stateNow = async () => system.stateOf(await starter(system.state));
  const finish = (first: string, retriedAt?: number): Promise<void> =>
    finishInstall(options, system, { home, homeFlag, json }, first, notCarried, retriedAt);
  /**
   * An update that goes on, or a going back, starts the engine itself, on the version it ends on.
   * Started here meanwhile, that could be the version it leaves, or cut the other one's start short.
   */
  const leaveToUpdate = () => {
    if (updateRunning(dirname(dirname(dirname(options.entry)))) === undefined) return;
    throw new Refusal(
      `The engine's program is being updated or going back, which starts the engine itself; nothing is changed. To see how it went: ${options.program ?? PROGRAM_NAME} status${homeFlag}`,
      "busy",
    );
  };
  if (found.kind === "ours" && found.text === text) {
    // The same unit: started when the system has not loaded it or it is not running. One whose
    // runs end on a taken port, its engine not answering, is started afresh and watched below.
    const said = await starter(system.state);
    const looping = system.ended(said) === PORT_TAKEN_EXIT && (await ask()) === undefined;
    const state = looping ? "stopped" : system.stateOf(said);
    // The same unit after an update: the engine it runs is of another version, so it is started
    // again, once, on this one.
    const older = state === "running" ? await runningVersion(options, home) : undefined;
    // Its service's engine stays closed until a restart, which tries again. Nothing is asked in
    // between, and a start still under way says so instead (`settling`): it is left to finish.
    if (older?.held === true) {
      leaveToUpdate();
      const logged = statSync(log, { throwIfNoEntry: false })?.size ?? 0;
      await load(system.restart);
      return finish(
        `The engine was staying closed to apps, so its service in ${system.file} is started again.`,
        logged,
      );
    }
    if (older?.version !== undefined && older.version !== options.version) {
      leaveToUpdate();
      await load(system.restart);
      return finish(
        `The service in ${system.file} ran version ${older.version}; it is started again on ${options.version}.`,
      );
    }
    // An install before this one was cut off between writing the unit and loading it: what runs is
    // still as the unit before it said.
    if (state === "running" && leftUnloaded().includes(hash)) {
      leaveToUpdate();
      await load(system.restart);
      return finish(
        `The system had not loaded the last change to ${system.file}; the service is started again with it.`,
      );
    }
    // Through `current`, an update is never taken for done unasked: the version running has to be
    // known for it to be the one installed.
    if (older?.unknown !== undefined && current) {
      throw new Refusal(
        `The service still runs the version it had, as its engine did not say which version it runs; run ${options.program ?? PROGRAM_NAME} service install again to apply ${options.version}.`,
        older.unknown,
      );
    }
    if (state === "running") {
      rmSync(unloaded, { force: true });
      const lingering = options.platform === "linux" ? await lingeringTried(options) : undefined;
      options.stdout.write(
        json
          ? jsonLine({
              installed: true,
              running: true,
              unit: system.file,
              ...(lingering !== undefined && lingerJson(options.user, lingering)),
              ...notCarried,
            })
          : [
              `The engine is already installed as a service, in ${system.file}, and the system says it is running.`,
              // Still not on after the try: said as the first install says it.
              ...(lingering === undefined || lingering === "on"
                ? []
                : [lingerLine(options.user, lingering)]),
              "",
            ].join("\n"),
      );
      return;
    }
    if ((await ask()) !== undefined) throw runningAlready(home);
    leaveToUpdate();
    await load(state === "stopped" ? system.restart : system.start);
    return finish(
      state === "stopped"
        ? `The service in ${system.file} was loaded but not running; it is started again.`
        : state === "unloaded"
          ? `The service in ${system.file} was not loaded; it is loaded now.`
          : `The service in ${system.file} is started; the system had not said whether it was loaded.`,
    );
  }
  // The answering engine is the service's own only when the service runs on this home.
  if ((await ask()) !== undefined) {
    const servicesOwn =
      found.kind === "ours" && found.program?.at(-1) === home && (await stateNow()) === "running";
    if (!servicesOwn) throw runningAlready(home);
  }
  if (moves !== undefined && !json) {
    options.stdout.write(`The service runs on ${moves}; it moves to ${home}.\n`);
  }
  // Run by a version no longer in use, the unit would name that version's own folder.
  if (found.kind === "ours" && !current) leaveToUpdate();
  prepareHome(home);
  // One left before stays beside it: cut off before the file is there, that one still counts.
  writeFileSync(unloaded, [...leftUnloaded(), hash].join("\n"));
  writeUnit(system.file, text);
  await load(found.kind === "ours" ? system.restart : system.start);
  return finish(
    found.kind === "ours"
      ? `The service in ${system.file} is rewritten.`
      : `The service is in ${system.file}.`,
  );
}

/** `serve` and `service install` are never run as root. */
export const rootRefused = (): Error => new Refusal("Clawtrate doesn't run bots as root.", "root");

const runningAlready = (home: string): Error =>
  new Refusal(
    `An engine is already running in ${home}; stop it first, as a running engine and the service can't both hold its home.`,
    "engine-running",
  );

/**
 * How long `install` watches the service it started for a run that ended, and how often it looks.
 * A `serve` whose port is taken ends within its first moments, past Node's start and its port's
 * look (`PORT_LOOK_MS`); both service managers then wait 5 s before the next run, while the system
 * still gives that run's end (launchd keeps it after, systemd until then). So a run that ends on
 * its port is seen inside this wait, and an engine that answers ends the wait at once.
 */
export const PORT_WATCH_MS = 5_000;
export const PORT_WATCH_STEP_MS = 500;
/** How much of the end of the service's log is read for its taken port. */
const LOG_TAIL_BYTES = 8 * 1024;

/** The end of the service's log, past its first `from` bytes unless it was emptied since. */
function logEnd(home: string, from = 0): string {
  try {
    const fd = openSync(join(home, SERVICE_LOG), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const { size } = fstatSync(fd);
      const buffer = Buffer.alloc(Math.min(size - (from > size ? 0 : from), LOG_TAIL_BYTES));
      readSync(fd, buffer, 0, buffer.length, size - buffer.length);
      return buffer.toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

/** The port the service's `serve` last said was taken (`PortTakenError`), in its log's end. */
function loggedTakenPort(home: string): number | undefined {
  const text = logEnd(home);
  const said = [...text.matchAll(/^Port (\d{1,5}) is in use by another program;/gm)].at(-1);
  const port = Number(said?.[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : undefined;
}

/**
 * Why a run that ended with 1 failed, from what it added to the log past `from`: `serve` says it
 * last, in one line. Undefined for none, and after a crash, whose last line is Node's version.
 */
function loggedFailure(home: string, from: number): string | undefined {
  const last = logEnd(home, from).trimEnd().split("\n").at(-1)!.trim();
  if (last === "" || hasControlCharacter(last) || last.startsWith("Node.js v")) return undefined;
  return last.slice(0, 500);
}

/**
 * Watches the service just started, for at most `watchMs`: the port its engine said was taken
 * when a run of it ended with `PORT_TAKEN_EXIT`, and the engine's own answer. One `retried` is
 * waited for past its time closed (`CLOSED_MS`), to say whether it opened. `failed`: no engine
 * answers, and a run of it `ended`, with that code, or the system says it is not running.
 */
async function watchStart(
  options: ServiceOptions,
  system: System,
  home: string,
  retried: boolean,
): Promise<{
  taken: number | undefined;
  answer?: ControlAnswer | undefined;
  failed?: boolean;
  ended?: number | undefined;
}> {
  const until = Date.now() + (options.watchMs ?? PORT_WATCH_MS + (retried ? CLOSED_MS : 0));
  for (;;) {
    // Each look is held to the watch's time left (a second at least), so a stalled system program
    // can't hold the install long past it.
    const said = await options.starter(system.state, Math.max(until - Date.now(), 1_000));
    const ended = system.ended(said);
    if (ended === PORT_TAKEN_EXIT) return { taken: loggedTakenPort(home), failed: true, ended };
    const left = until - Date.now();
    const over = ended !== undefined || left <= 0;
    const answer = over && !retried ? undefined : await answering(options, home);
    const undecided = retried && answer?.ok === false && !isHeld(answer);
    if (over || (answer !== undefined && !undecided)) {
      const down = ended !== undefined || ["stopped", "unloaded"].includes(system.stateOf(said));
      return { taken: undefined, answer, failed: answer === undefined && down, ended };
    }
    await sleep(Math.min(PORT_WATCH_STEP_MS, left));
  }
}

async function finishInstall(
  options: ServiceOptions,
  system: System,
  { home, homeFlag, json }: Omit<InstallHome, "moves">,
  first: string,
  notCarried: { notCarried?: string[] },
  /** For an engine held closed that was tried again: how long the log was before. */
  retriedAt: number | undefined,
): Promise<void> {
  const retried = retriedAt !== undefined;
  const { taken, answer, failed, ended } = await watchStart(options, system, home, retried);
  if (taken !== undefined) {
    options.stdout.write(
      json
        ? jsonLine({
            installed: true,
            running: false,
            unit: system.file,
            refused: "port-in-use" satisfies RefusalReason,
            port: taken,
            ...notCarried,
          })
        : `The service in ${system.file} can't start. ${new PortTakenError(taken).message}\n`,
    );
    return;
  }
  // Read before anything else is waited for: the next run writes to the log too.
  const why = retried && ended === 1 ? loggedFailure(home, retriedAt) : undefined;
  const lingering = options.platform === "linux" ? await lingeringTried(options) : undefined;
  if (json) {
    // Asked again after the lingering try: a service the watch saw stopped may have started since.
    const running = system.stateOf(await options.starter(system.state)) === "running";
    options.stdout.write(
      jsonLine({
        installed: true,
        running,
        unit: system.file,
        ...(retried &&
          isHeld(answer) && {
            held: { why: answer.why, ...(answer.copyGone === true && { copyGone: true }) },
          }),
        ...(lingering !== undefined && lingerJson(options.user, lingering)),
        ...notCarried,
      }),
    );
    return;
  }
  const typed = options.program ?? PROGRAM_NAME;
  const starting = `The engine is starting in ${home}; its log is ${join(home, SERVICE_LOG)}.`;
  const pair = `To let a device in, run: ${typed} pair${homeFlag}`;
  const lines = [first];
  if (!retried) lines.push(starting, pair);
  else if (answer?.ok === true) lines.push("It is open to apps now.", pair);
  else if (isHeld(answer)) {
    lines.push(`It tried again. ${closedLine(answer, typed).trimEnd()}`);
  } else if (failed === true) {
    lines.push(
      `It tried again and failed to start${why === undefined ? "." : `: ${why}`}`,
      `Fix the cause first; its log is ${join(home, SERVICE_LOG)}. The system starts it again by itself a few times.`,
      `Once it is fixed, see whether it opened: ${typed} status${homeFlag}`,
    );
  } else lines.push(starting, `To see whether it opened, run: ${typed} status${homeFlag}`);
  if (lingering === undefined) lines.push("It runs while you are logged in on this Mac.");
  else lines.push(lingerLine(options.user, lingering));
  options.stdout.write(`${lines.join("\n")}\n`);
}

async function uninstall(
  options: ServiceOptions,
  system: System,
  found: Found,
  home: string,
  json: boolean,
): Promise<void> {
  if (found.kind === "none") {
    options.stdout.write(
      json
        ? jsonLine({ installed: false, unit: system.file, removed: false })
        : "The engine is not installed as a service.\n",
    );
    return;
  }
  if (found.kind === "other") throw leftAlone(system, found.what);
  const { starter } = options;
  const stopped = await starter(system.stop);
  // A stop that failed counts as done only when the system says the service is not loaded or
  // not active; when it can't tell, the unit stays.
  if (stopped.code !== 0 && !system.gone(await starter(system.state))) {
    throw new Error(
      `The service could not be stopped, so ${system.file} is left as it is: ${failed(system.stop, stopped)}.`,
    );
  }
  // Stopped only once launchd says so, so that an install straight after can load it again.
  const limit = options.stopWaitMs ?? STOP_WAIT_MS;
  if (
    stopped.code === 0 &&
    system.stop[1] === "bootout" &&
    !(await goneWithin(starter, system, limit))
  ) {
    throw new Error(
      `The service could not be stopped, so ${system.file} is left as it is: ${stillStopping(system.stop, limit)}.`,
    );
  }
  unlinkSync(system.file);
  if (options.platform === "linux") await starter(["systemctl", "--user", "daemon-reload"]);
  options.stdout.write(
    json
      ? jsonLine({ installed: false, unit: system.file, removed: true })
      : `The service is stopped and ${system.file} is removed.\nThe engine's home ${home} is left as it is, with its record and its bots.\n`,
  );
}

async function status(
  options: ServiceOptions,
  system: System,
  found: Found,
  home: string,
  repair: string,
  json: boolean,
): Promise<void> {
  let state: ServiceState | undefined;
  let unit: string;
  if (found.kind === "none") unit = "The engine is not installed as a service.";
  else if (found.kind === "other") {
    unit = `${system.file} ${found.what}; the engine is not installed as a service.`;
  } else if (found.program === undefined || found.program.length < 2) {
    unit = `The service in ${system.file} can't be read; install again to repair it: ${repair}`;
  } else {
    const program = shown(found.program);
    const missing = found.program.slice(0, 2).find((each) => !existsSync(each));
    if (missing !== undefined) {
      unit = `The service is installed to run ${program}, but ${missing} is no longer there; install again to repair it: ${repair}`;
    } else {
      state = system.stateOf(await options.starter(system.state));
      unit = {
        running: `The service runs ${program}; the system says it is running.`,
        stopped: `The service runs ${program}; the system has it loaded but says it is not running. To start it again: ${repair}`,
        unloaded: `The service is installed to run ${program}, but the system has not loaded it. To load it: ${repair}`,
        unknown: `The service is installed to run ${program}; the system did not say whether it is loaded or running.`,
      }[state];
    }
  }
  // Asked on Linux when the unit is ours, and for `--json` always there.
  const lingering =
    options.platform === "linux" && (found.kind === "ours" || json)
      ? await lingeringNow(options)
      : undefined;
  if (json) {
    options.stdout.write(
      jsonLine({
        installed: found.kind === "ours",
        running: state === "running",
        unit: system.file,
        ...(lingering !== undefined && lingerJson(options.user, lingering)),
      }),
    );
    return;
  }
  if (found.kind === "ours" && lingering !== undefined) {
    unit += ` ${lingerLine(options.user, lingering)}`;
  }
  const answer = await answering(options, home);
  let engine: string;
  if (answer === undefined) engine = `No engine answers in ${home}.`;
  else if (!answer.ok) engine = `The engine in ${home} answers, but refused: ${answer.reason}.`;
  else {
    const devices = answer.devices as number;
    const sharing =
      answer.sharing === true
        ? `Sharing is on, with ${devices} ${devices === 1 ? "device" : "devices"}.`
        : "Sharing is off.";
    engine = `The engine ${String(answer.engineId)} listens on 127.0.0.1:${String(answer.port)}. ${sharing}`;
  }
  options.stdout.write(`${unit}\n${engine}\n`);
}

// `clawtrate-engine service install`, `uninstall` and `status`: `serve` as a service of the person's
// own, started at login and started again when it stops. A launch agent on macOS, a systemd user
// unit on Linux, a task of theirs in Task Scheduler on Windows (`service-windows.ts`); nothing here
// needs or asks for administrator rights. Every program that starts, stops or looks at a service is
// run through the starter given, or on Windows the Task Scheduler given, and every folder is given.
// Each command takes `--json`: one JSON object on standard output in place of the sentences.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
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
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
  type Stats,
} from "node:fs";
import { basename, dirname, join, resolve, win32 } from "node:path";
import { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { NoAnswerError, NoEngineError, type ControlAnswer } from "./control.ts";
import { runWindowsPowerShell } from "./control-windows.ts";
import { prepareHome } from "./home.ts";
import { checkWindowsHome } from "./home-windows.ts";
import { Refusal, type RefusalReason } from "./refusal.ts";
import { defaultServeHome } from "./serve.ts";
import {
  drivePath,
  LAUNCHER_FILE,
  launcherArgs,
  launcherFiles,
  parseLauncherArgs,
  powerShellTasks,
  TASK_DISABLED,
  TASK_PREFIX,
  TASK_RUNNING,
  taskEnded,
  taskXml,
  windowsArg,
  WINDOWS_KEPT,
  type LauncherFiles,
  type LauncherSpec,
  type TaskDone,
  type TaskFound,
  type TaskLook,
  type WindowsTasks,
} from "./service-windows.ts";
import { LAUNCHER_EXIT } from "./service-windows/launcher.ts";
import { PORT_TAKEN_EXIT, PortTakenError } from "./start.ts";

/** The launch agent's label: apart from the desktop app's bundle identifier, `dev.clawtrate.desktop`. */
export const SERVICE_LABEL = "dev.clawtrate.engine";
/** The systemd user unit's name. */
export const SYSTEMD_UNIT = "clawtrate-engine.service";
/** The service's output, in the engine's home. */
export const SERVICE_LOG = "service.log";
/**
 * Set to `1` by our own unit and by nothing else: how `serve` knows it runs under the service. It
 * is ours, not copied from the person's environment, of which only `HOME`, `PATH` and
 * `CARRIED_ENV` are kept.
 */
export const SERVICE_ENV = "CLAWTRATE_ENGINE_SERVICE";
/**
 * The variables that say where the person keeps the homes bots are brought over from, copied into
 * the unit when they are set where `install` runs, so the service's engine finds the same homes.
 * Nothing else of the environment is copied. One that is not an absolute folder once a leading
 * `~/` is made the person's home is left out, and `install` says so; it never fails over one.
 */
export const CARRIED_ENV = ["OPENCLAW_STATE_DIR", "OPENCLAW_WORKSPACE_DIR", "HERMES_HOME"] as const;
/** Past this size, the log is moved aside when `serve` starts under the service. */
export const SERVICE_LOG_LIMIT = 10 * 1024 * 1024;
/** A unit larger than this is not one of ours. */
const MAX_UNIT_BYTES = 64 * 1024;
/** In each unit, task and launcher we write: how one is known for ours. */
export const MARKER =
  "Written by clawtrate-engine service install; clawtrate-engine service uninstall removes it.";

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
  /** Task Scheduler, on Windows, where the service is a task and no unit is kept (`windowsTasks`). */
  tasks?: WindowsTasks;
  /** The task's launcher in the engine's home, on Windows; this computer's when none is given. */
  launchers?: LauncherFiles;
  uid: number;
  /** The effective user id, where the system has one: `install` refuses root, 0. */
  euid: number;
  user: string;
  starter: ServiceStarter;
  /** How long `install` watches the service it started (`PORT_WATCH_MS` when none is given). */
  watchMs?: number;
  /** How long a restart or `uninstall` waits for launchd to stop the service (`STOP_WAIT_MS` when none is given). */
  stopWaitMs?: number;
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
}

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
const unXml = (value: string): string =>
  value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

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
  const marker = `<!-- ${MARKER} -->`;
  const target = `gui/${uid}/${SERVICE_LABEL}`;
  const bootstrap = ["launchctl", "bootstrap", `gui/${uid}`, file];
  return {
    file,
    marker,
    render: ({ program, personHome, path, log, carried }) =>
      [
        `<?xml version="1.0" encoding="UTF-8"?>`,
        `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
        marker,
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
        `</dict>`,
        `</plist>`,
        ``,
      ].join("\n"),
    program(text) {
      const lines = text.split("\n");
      const start = lines.indexOf("  <key>ProgramArguments</key>");
      const end = lines.indexOf("  </array>", start);
      if (start === -1 || end === -1 || lines[start + 1] !== "  <array>") return undefined;
      const words = lines
        .slice(start + 2, end)
        .map((line) => /^ {4}<string>(.*)<\/string>$/.exec(line));
      return words.every((word) => word !== null)
        ? words.map((word) => unXml(word[1]!))
        : undefined;
    },
    ours: (text) =>
      text.split("\n").includes(marker) &&
      text.includes(`<key>Label</key>\n  <string>${SERVICE_LABEL}</string>\n`),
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
  const marker = `# ${MARKER}`;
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
  };
}

const statOf = (path: string): Stats | undefined => {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

type Found =
  | { kind: "none" }
  | { kind: "other"; what: string }
  | { kind: "ours"; text: string; program: string[] | undefined };

/** What is at the unit's path, read without following a link. */
function readUnit(system: System): Found {
  const { file } = system;
  const found = statOf(file);
  if (found === undefined) return { kind: "none" };
  const leftAlone = (what: string): Found => ({ kind: "other", what });
  if (found.isSymbolicLink()) return leftAlone("is a link");
  if (found.isDirectory()) return leftAlone("is a folder");
  if (!found.isFile()) return leftAlone("is not a regular file");
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  let text: string;
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile()) return leftAlone("is not a regular file");
    if (opened.size > MAX_UNIT_BYTES) return leftAlone("was not written by clawtrate-engine");
    text = readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
  if (!system.ours(text)) return leftAlone("was not written by clawtrate-engine");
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

/** How `stableProgram` looks at a path: without following a link, and following it. */
export interface StableLook {
  lstat(path: string): Pick<Stats, "isSymbolicLink">;
  stat(path: string): Pick<Stats, "dev" | "ino" | "isFile">;
}

/** The link beside a packaged engine's version folders that names the version in use. */
export const CURRENT_LINK = "current";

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
 * unit of ours runs that home, or on a system with no service. On Windows the service is our task
 * in `tasks`, looked at without holding or changing it.
 */
export async function serviceStateOf(
  options: Pick<ServiceOptions, "platform" | "unitFolder" | "uid" | "starter" | "tasks">,
  home: string,
): Promise<ServiceState | undefined> {
  const { platform, unitFolder, uid, starter } = options;
  if (platform === "win32") {
    if (options.tasks === undefined) return undefined;
    const { found } = await options.tasks.look();
    const runs = found.kind === "ours" && found.actions === 1 ? taskHome(found.program) : undefined;
    if (runs === undefined || !samePath(win32.resolve(runs), win32.resolve(home))) return undefined;
    return taskState(found);
  }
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
}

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
  return {
    home: program.at(-1)!,
    restart: async () => {
      const ran = await starter(system.again[0]!);
      // Not loaded, so not running: loaded and started, never stopped first.
      if (ran.code !== 0) return runAll(starter, system, system.start, stopWaitMs);
      await runAll(starter, system, system.again.slice(1), stopWaitMs);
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

/** The version the engine on `home` runs, or why it could not be learned. */
async function runningVersion(
  options: ServiceOptions,
  home: string,
): Promise<{ version: string; unknown?: never } | { version?: never; unknown: RefusalReason }> {
  let answer: ControlAnswer;
  try {
    answer = await options.ask(home);
  } catch (error) {
    if (error instanceof NoAnswerError) return { unknown: "slow" };
    return { unknown: error instanceof NoEngineError ? "no-engine" : "failed" };
  }
  if (answer.ok && typeof answer.version === "string") return { version: answer.version };
  return { unknown: !answer.ok && answer.reason === "busy" ? "busy" : "failed" };
}

/** Whether an engine answers on `home`'s control socket. */
const answering = (options: ServiceOptions, home: string): Promise<ControlAnswer | undefined> =>
  options.ask(home).catch(() => undefined);

const USE = "Use: clawtrate-engine service install|uninstall|status [--home <folder>] [--json]";

/** `service install`, `uninstall` or `status`, as `argv` says. */
export async function runService(options: ServiceOptions): Promise<void> {
  const [command, ...rest] = options.argv;
  const { platform } = options;
  if (platform !== "darwin" && platform !== "linux" && platform !== "win32") {
    throw new Refusal(`clawtrate-engine service is not available on ${platform}.`, "platform");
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
  if (platform === "win32") return windowsService(options, command, values.home, json);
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
  const repair = `clawtrate-engine service install --home ${shellWord(home)}`;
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
 * did before any was carried. On Windows an absolute path is a full one on a drive, and `~\`
 * names the person's home too.
 */
function carriedEnv(
  env: Readonly<Record<string, string | undefined>>,
  personHome: string,
  windows = false,
): { carried: (readonly [string, string])[]; left: string[] } {
  const carried: (readonly [string, string])[] = [];
  const left: string[] = [];
  for (const name of CARRIED_ENV) {
    const given = env[name];
    if (given === undefined || given === "") continue;
    const value =
      given === "~"
        ? personHome
        : given.startsWith("~/") || (windows && given.startsWith("~\\"))
          ? (windows ? win32.join : join)(personHome, given.slice(2))
          : given;
    const printable = [...value].every((char) => {
      const code = char.codePointAt(0) as number;
      return code >= 0x20 && code !== 0x7f && (code < 0x80 || code > 0x9f);
    });
    if ((windows ? drivePath(value) : value.startsWith("/")) && printable) {
      carried.push([name, value]);
    } else left.push(name);
  }
  return { carried, left };
}

/** The line `install` prints for the variables it left out of the unit. */
export const notCarriedLine = (names: readonly string[]): string =>
  `Not carried into the service, as not an absolute folder: ${names.join(", ")}.`;

/** `value` as one word a shell reads back as it is. */
const shellWord = (value: string): string =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;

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
  const text = system.render({ program, personHome, path, log, carried });
  // Said once, before anything else: in `--json`, as `notCarried`.
  const notCarried = left.length === 0 ? {} : { notCarried: left };
  if (left.length > 0 && !json) options.stdout.write(`${notCarriedLine(left)}\n`);
  if (found.kind === "other") throw leftAlone(system, found.what);
  const ask = () => answering(options, home);
  const stateNow = async () => system.stateOf(await starter(system.state));
  const finish = (first: string): Promise<void> =>
    finishInstall(options, system, { home, homeFlag, json }, first, notCarried);
  if (found.kind === "ours" && found.text === text) {
    // The same unit: started when the system has not loaded it or it is not running. One whose
    // runs end on a taken port, its engine not answering, is started afresh and watched below.
    const said = await starter(system.state);
    const looping = system.ended(said) === PORT_TAKEN_EXIT && (await ask()) === undefined;
    const state = looping ? "stopped" : system.stateOf(said);
    // The same unit after an update: the engine it runs is of another version, so it is started
    // again, once, on this one.
    const older = state === "running" ? await runningVersion(options, home) : undefined;
    if (older?.version !== undefined && older.version !== options.version) {
      await runAll(starter, system, system.restart, options.stopWaitMs);
      return finish(
        `The service in ${system.file} ran version ${older.version}; it is started again on ${options.version}.`,
      );
    }
    // Through `current`, an update is never taken for done unasked: the version running has to be
    // known for it to be the one installed.
    if (older?.unknown !== undefined && current) {
      throw new Refusal(
        `The service still runs the version it had, as its engine did not say which version it runs; run clawtrate-engine service install again to apply ${options.version}.`,
        older.unknown,
      );
    }
    if (state === "running") {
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
    await runAll(
      starter,
      system,
      state === "stopped" ? system.restart : system.start,
      options.stopWaitMs,
    );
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
  prepareHome(home);
  writeUnit(system.file, text);
  await runAll(
    starter,
    system,
    found.kind === "ours" ? system.restart : system.start,
    options.stopWaitMs,
  );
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

/** The port the service's `serve` last said was taken (`PortTakenError`), in its log's end. */
function loggedTakenPort(home: string): number | undefined {
  let text: string;
  try {
    const fd = openSync(join(home, SERVICE_LOG), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const { size } = fstatSync(fd);
      const buffer = Buffer.alloc(Math.min(size, LOG_TAIL_BYTES));
      readSync(fd, buffer, 0, buffer.length, size - buffer.length);
      text = buffer.toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
  const said = [...text.matchAll(/^Port (\d{1,5}) is in use by another program;/gm)].at(-1);
  const port = Number(said?.[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : undefined;
}

/**
 * Watches the service just started, for at most `watchMs`: the port its engine said was taken
 * when a run of it ended with `PORT_TAKEN_EXIT`, with the system's last answer to `state`.
 */
async function watchStart(
  options: ServiceOptions,
  system: System,
  home: string,
): Promise<{ taken: number | undefined; said: ServiceRun }> {
  const until = Date.now() + (options.watchMs ?? PORT_WATCH_MS);
  for (;;) {
    // Each look is held to the watch's time left (a second at least), so a stalled system program
    // can't hold the install long past it.
    const said = await options.starter(system.state, Math.max(until - Date.now(), 1_000));
    const ended = system.ended(said);
    if (ended === PORT_TAKEN_EXIT) return { taken: loggedTakenPort(home), said };
    const left = until - Date.now();
    if (ended !== undefined || left <= 0 || (await answering(options, home)) !== undefined) {
      return { taken: undefined, said };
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
): Promise<void> {
  const { taken } = await watchStart(options, system, home);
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
  const lingering = options.platform === "linux" ? await lingeringTried(options) : undefined;
  if (json) {
    // Asked again after the lingering try: a service the watch saw stopped may have started since.
    const running = system.stateOf(await options.starter(system.state)) === "running";
    options.stdout.write(
      jsonLine({
        installed: true,
        running,
        unit: system.file,
        ...(lingering !== undefined && lingerJson(options.user, lingering)),
        ...notCarried,
      }),
    );
    return;
  }
  const lines = [
    first,
    `The engine is starting in ${home}; its log is ${join(home, SERVICE_LOG)}.`,
    `To let a device in, run: clawtrate-engine pair${homeFlag}`,
  ];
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
  options.stdout.write(`${unit}\n${await engineLine(options, home)}\n`);
}

/** Whether an engine answers on `home`, and with what, as `status` says it. */
async function engineLine(options: ServiceOptions, home: string): Promise<string> {
  const answer = await answering(options, home);
  if (answer === undefined) return `No engine answers in ${home}.`;
  if (!answer.ok) return `The engine in ${home} answers, but refused: ${answer.reason}.`;
  const devices = answer.devices as number;
  const sharing =
    answer.sharing === true
      ? `Sharing is on, with ${devices} ${devices === 1 ? "device" : "devices"}.`
      : "Sharing is off.";
  return `The engine ${String(answer.engineId)} listens on 127.0.0.1:${String(answer.port)}. ${sharing}`;
}

/** Task Scheduler on this computer, as `clawtrate-engine service` uses it on Windows. */
export const windowsTasks = (): WindowsTasks =>
  powerShellTasks(TASK_PREFIX, MARKER, runWindowsPowerShell);

/** The launcher of the engine's task on this computer, as `clawtrate-engine service` builds it. */
export const windowsLaunchers = (): LauncherFiles => launcherFiles(MARKER, runWindowsPowerShell);

/**
 * On Windows, where a task's action has no output of its own, what `serve` writes to under the
 * service: `service.log` in its checked home, moved aside past its size first, and appended to.
 * Each line is written before `write` returns, so a failure said just before the process ends is
 * there. Destroying it closes the file.
 */
export function openServiceLog(home: string): Writable {
  const fd = openSync(join(home, SERVICE_LOG), "a");
  rotateServiceLog(home, true, fd);
  return new Writable({
    write(chunk: Buffer, _encoding, done) {
      try {
        writeSync(fd, chunk);
        done();
      } catch (error) {
        done(error as Error);
      }
    },
    destroy(error, done) {
      closeSync(fd);
      done(error);
    },
  });
}

/** The sentence for a task Task Scheduler runs elevated, whose launcher therefore starts nothing. */
const elevatedLine = (name: string): string =>
  `Task Scheduler runs the task ${name} with administrator rights, as it does when User Account Control is off, and Clawtrate doesn't run bots with them, so its launcher started nothing; turn User Account Control on, or install the service as an account without administrator rights.`;

/** The sentence for a Windows computer the person is not logged in to. */
export const NO_SESSION_WINDOWS_LINE =
  "You are not logged in to this computer, so the service has no session to start in; it starts when you next log in.";

/**
 * How long `install` and `uninstall` wait on Windows for another of the person's to finish: longer
 * than one takes, its stop wait included.
 */
export const HOLD_WAIT_MS = 4 * STOP_WAIT_MS;

/** The longest command line Windows starts a program with. */
const COMMAND_LINE_LIMIT = 32_767;

/** `value` as one word PowerShell reads back as it is: in single quotes, each one written twice. */
const powerShellWord = (value: string): string => `'${value.replace(/['‘-‛]/g, "$&$&")}'`;

/** The program as `status` prints it on Windows: as the launcher starts it. */
const shownWindows = (program: readonly string[]): string => program.map(windowsArg).join(" ");

/** What the launcher of a task of ours starts, from the task's program; undefined for any other. */
function taskSpec(program: readonly string[] | undefined): LauncherSpec | undefined {
  return program === undefined || program.length < 2
    ? undefined
    : parseLauncherArgs(program.slice(1));
}

/**
 * The home a task of ours runs `serve` in, from its program: its launcher in that home, starting
 * `serve --home` on it. Undefined for any other program.
 */
function taskHome(program: readonly string[] | undefined): string | undefined {
  const args = taskSpec(program)?.args;
  if (args?.length !== 4 || args[1] !== "serve" || args[2] !== "--home") return undefined;
  const launcher = program![0]!;
  const inHome =
    win32.dirname(launcher) === args[3] &&
    /^clawtrate-service-[0-9a-f]{8}\.exe$/.test(win32.basename(launcher));
  return inHome ? args[3] : undefined;
}

const taskLeftAlone = (name: string, what: "denied" | "not-ours"): Error =>
  new Refusal(
    `The task ${name} in Task Scheduler ${what === "denied" ? "can't be read" : "was not written by clawtrate-engine"}; it is left as it is.`,
    "unit-not-ours",
  );

/** Another `install` or `uninstall` of the person's still held the service when the wait ended. */
const heldElsewhere = (name: string): Error =>
  new Refusal(
    `Another clawtrate-engine service install or uninstall is changing the task ${name}; run this again once it has finished.`,
    "busy",
  );

/** A task of ours as `ServiceState` says it. */
function taskState(found: TaskFound): ServiceState {
  if (found.kind !== "ours") return "unloaded";
  if (!found.enabled || found.state === TASK_DISABLED) return "unloaded";
  if (found.state === TASK_RUNNING) return "running";
  return found.state === 2 || found.state === 3 ? "stopped" : "unknown";
}

/** What `put` gives once the task is registered, whether or not it could start now. */
const REGISTERED: readonly TaskDone[] = ["done", "no-session", "no-scheduler", "unstarted"];

/** Whether a task of ours, as it is now, runs `launcher`; true when Task Scheduler can't say. */
async function namesLauncher(tasks: WindowsTasks, launcher: string): Promise<boolean> {
  try {
    const { found } = await tasks.look();
    const program = found.kind === "ours" ? found.program?.[0] : undefined;
    return found.kind !== "none" && (program === undefined || samePath(program, launcher));
  } catch {
    return true;
  }
}

/** A change to the task that did not happen as asked, as the error that says why. */
function notDone(done: TaskDone, name: string, waitMs: number): Error | undefined {
  if (done === "done") return undefined;
  if (done === "no-session") return new Refusal(NO_SESSION_WINDOWS_LINE, "no-session");
  if (done === "no-scheduler") {
    return new Error(
      `The task ${name} is in Task Scheduler, but Task Scheduler's service is not running, so it can't start now; it starts once that service runs again.`,
    );
  }
  if (done === "unstarted") {
    return new Error(
      `The task ${name} is in Task Scheduler, but Task Scheduler did not start it now; its triggers start it within a minute.`,
    );
  }
  if (done === "stuck") {
    return new Error(
      `The task ${name} in Task Scheduler was still running ${Math.ceil(waitMs / 1000)} seconds after it was asked to stop; it is left as it was.`,
    );
  }
  if (done === "unsure") {
    return new Error(
      `A run of the task ${name} in Task Scheduler could not be told for certain, or its program could not be watched to its end; the task is left as it was.`,
    );
  }
  return new Refusal(
    `The task ${name} in Task Scheduler changed while the engine changed it; it is left as it is.`,
    "unit-not-ours",
  );
}

/** The PATH the task's engine is given: this one, without its empty entries. */
function windowsPath(path: string): string {
  const entries = path.split(";").filter((entry) => entry !== "");
  const loose = entries.find((entry) => {
    const bare = /^"(.*)"$/.exec(entry)?.[1] ?? entry;
    return !drivePath(bare) && !/^\\\\[^\\]+\\[^\\]+/.test(bare);
  });
  if (loose !== undefined) {
    throw new Refusal(
      `This terminal's PATH holds a relative entry, ${JSON.stringify(loose)}, which the service would look for programs in; take it out of PATH and install again.`,
      "unit-value",
    );
  }
  return entries.join(";");
}

/** Whether a full path Windows gave for a file is `path`, whose case Windows ignores. */
const samePath = (given: string, path: string): boolean =>
  given.toLowerCase() === path.toLowerCase();

/**
 * Removes the launcher of ours at `launcher`, in `home`, which is checked again first as a command
 * that reaches it checks it: never made, and refused with a link or a folder another account could
 * change on the way to it. The launcher goes only through a handle to the file whose full path,
 * through every folder on the way, is still `launcher`, which `install` made sure was its own, and
 * only when that file is ours; anything else is left. Says why one is left.
 */
async function removeLauncher(
  launchers: LauncherFiles,
  home: string,
  launcher: string,
): Promise<string | undefined> {
  try {
    const checked = await checkWindowsHome(home, "reach");
    if (checked.found === "missing") return undefined;
  } catch (error) {
    return `is in a home the engine could not check: ${error instanceof Error ? error.message : String(error)}`;
  }
  const result = await launchers.remove(launcher, launcher);
  return "removed" in result || result.why === "is no longer there" ? undefined : result.why;
}

/** `service install`, `uninstall` or `status` on Windows. */
async function windowsService(
  options: ServiceOptions,
  command: "install" | "uninstall" | "status",
  given: string | undefined,
  json: boolean,
): Promise<void> {
  const { tasks } = options;
  if (tasks === undefined) throw new Error("No Task Scheduler was given.");
  /** The home a command is for, from what is at the task's name now. */
  const homeOf = (found: TaskFound) => {
    const unitHome = found.kind === "ours" ? taskHome(found.program) : undefined;
    const fallback = defaultServeHome(options.personHome);
    // With no --home, the home our task names: a command never moves the service unasked.
    const home = (given === undefined ? undefined : win32.resolve(given)) ?? unitHome ?? fallback;
    return {
      unitHome,
      home,
      homeFlag: home === fallback ? "" : ` --home ${powerShellWord(home)}`,
      repair: `clawtrate-engine service install --home ${powerShellWord(home)}`,
    };
  };
  if (command === "status") {
    const look = await tasks.look();
    const { home, repair } = homeOf(look.found);
    return statusWindows(options, look, home, repair, json);
  }
  // One install or uninstall of the person's at a time, whatever session or home each is for. What
  // is at the task's name, and so the home a command without --home is for, is read once it is
  // held, so that another's move can't change it under this one.
  const release = await tasks.hold(HOLD_WAIT_MS);
  if (release === undefined) throw heldElsewhere((await tasks.look()).name);
  try {
    const look = await tasks.look();
    const { unitHome, home, homeFlag } = homeOf(look.found);
    if (look.found.kind === "other") throw taskLeftAlone(look.name, look.found.what);
    if (command === "uninstall") return await uninstallWindows(options, tasks, look, home, json);
    const moves = unitHome !== undefined && unitHome !== home ? unitHome : undefined;
    return await installWindows(options, tasks, { home, homeFlag, moves, json });
  } finally {
    await release();
  }
}

async function installWindows(
  options: ServiceOptions,
  tasks: WindowsTasks,
  { home: asked, homeFlag, moves, json }: InstallHome,
): Promise<void> {
  const { node, entry, personHome } = options;
  for (const value of [node, entry, asked, personHome]) {
    if (hasControlCharacter(value) || /[%"]/.test(value)) {
      throw new Refusal(
        `${JSON.stringify(value)} holds a line break, another control character, % or ", which a task in Task Scheduler can't carry as it is.`,
        "unit-value",
      );
    }
  }
  for (const value of [node, entry, personHome]) {
    if (!drivePath(value)) {
      throw new Refusal(
        `${value} is not a full path on a drive, which a task in Task Scheduler needs.`,
        "unit-value",
      );
    }
  }
  const path = windowsPath(options.path);
  const { carried, left } = carriedEnv(options.env, personHome, true);
  const notCarried = left.length === 0 ? {} : { notCarried: left };
  /** What the launcher starts, for the engine's home at `home`, and its arguments. */
  const launching = (home: string) => {
    const spec: LauncherSpec = {
      program: node,
      args: [entry, "serve", "--home", home],
      kept: WINDOWS_KEPT,
      values: { HOME: personHome, PATH: path, ...Object.fromEntries(carried), [SERVICE_ENV]: "1" },
    };
    const launcher = win32.join(home, LAUNCHER_FILE);
    const args = launcherArgs(spec);
    return { launcher, args, long: `"${launcher}" ${args.join(" ")}`.length > COMMAND_LINE_LIMIT };
  };
  if (launching(win32.resolve(asked)).long) {
    throw new Refusal(
      "This terminal's PATH is longer than a program Task Scheduler starts can be given; shorten it and install again.",
      "unit-value",
    );
  }
  if (left.length > 0 && !json) options.stdout.write(`${notCarriedLine(left)}\n`);
  // Made private when missing, refused when another account could open or replace it, or reached
  // through a link. From then on it is the folder's own full path, as Windows gives it through
  // every folder on the way, short names spelled out: the launcher is removed later only at that.
  const home = realpathSync.native((await checkWindowsHome(asked, "serve")).home);
  const { launcher, args, long } = launching(home);
  if (long) {
    throw new Refusal(
      "This terminal's PATH is longer than a program Task Scheduler starts can be given; shorten it and install again.",
      "unit-value",
    );
  }
  const want = taskXml(MARKER, { program: launcher, args, folder: personHome });
  const launchers = options.launchers ?? windowsLaunchers();
  const there = await launchers.look(launcher);
  const theirs =
    there.kind === "other"
      ? there.what
      : there.kind !== "file"
        ? undefined
        : !samePath(there.final, launcher)
          ? "is reached through a link to another folder"
          : there.links !== 1
            ? "has more than one name"
            : !there.ours || !there.current
              ? "was not written by clawtrate-engine"
              : !there.mine
                ? "is owned by another account"
                : undefined;
  if (theirs !== undefined) {
    throw new Refusal(`${launcher} ${theirs}; it is left as it is.`, "unit-not-ours");
  }
  const { name, found } = await tasks.look(want);
  if (found.kind === "other") throw taskLeftAlone(name, found.what);
  const waitMs = options.stopWaitMs ?? STOP_WAIT_MS;
  const ask = () => answering(options, home);
  const finish = (line: string): Promise<void> =>
    finishWindows(options, tasks, name, { home, homeFlag, json }, line, notCarried);
  const changed = (done: TaskDone): void => {
    const error = notDone(done, name, waitMs);
    if (error !== undefined) throw error;
  };
  if (found.kind === "ours" && found.same === true && there.kind === "file") {
    // The same task: started when it is off or not running. One whose runs end on a taken port, its
    // engine not answering, is started afresh and watched below.
    const looping = taskEnded(found) === PORT_TAKEN_EXIT && (await ask()) === undefined;
    const state = looping ? "stopped" : taskState(found);
    const reply = state === "running" ? await ask() : undefined;
    // A held engine still owns the home and answers status, but cannot serve apps. Only a
    // deliberate install should retry it. Let a migration in progress finish on its own.
    if (reply?.ok === false && reply.reason === "held" && reply.service === true) {
      changed(await tasks.restart(waitMs));
      return finish(`The engine was closed to apps. The task ${name} is started again to retry.`);
    }
    if (reply?.ok && typeof reply.version === "string" && reply.version !== options.version) {
      changed(await tasks.restart(waitMs));
      return finish(
        `The task ${name} in Task Scheduler ran version ${reply.version}; it is started again on ${options.version}.`,
      );
    }
    if (state === "running") {
      options.stdout.write(
        json
          ? jsonLine({ installed: true, running: true, unit: name, ...notCarried })
          : `The engine is already installed as a service, as the task ${name} in Task Scheduler, and Task Scheduler says it is running.\n`,
      );
      return;
    }
    if ((await ask()) !== undefined) throw runningAlready(home);
    changed(await tasks.start());
    return finish(
      state === "unloaded"
        ? `The task ${name} in Task Scheduler was turned off; it is turned on and started.`
        : `The task ${name} in Task Scheduler was not running; it is started again.`,
    );
  }
  // The answering engine is the service's own only when the service runs on this home.
  if ((await ask()) !== undefined) {
    const servicesOwn =
      found.kind === "ours" && taskHome(found.program) === home && found.state === TASK_RUNNING;
    if (!servicesOwn) throw runningAlready(home);
  }
  if (moves !== undefined && !json) {
    options.stdout.write(`The service runs on ${moves}; it moves to ${home}.\n`);
  }
  // A launcher built now is this install's own, and goes again, by its file index, if the task
  // can't be put in place; one that was there stays.
  let built: { final: string; id: string } | undefined;
  if (there.kind === "none") {
    const made = await launchers.build(launcher);
    if (made === "taken") {
      throw new Refusal(
        `Something was put at ${launcher} while the engine built its launcher there; it is left as it is.`,
        "unit-not-ours",
      );
    }
    built = { final: made.final, id: made.id };
    if (!samePath(made.final, launcher)) {
      const gone = await launchers.remove(launcher, made.final, made.id);
      const left = "removed" in gone ? "it is removed again" : `${made.final} ${gone.why}`;
      throw new Refusal(
        `${home} was reached through a link to another folder while the engine built its launcher; ${left}.`,
        "unit-not-ours",
      );
    }
  }
  const ours = found.kind === "ours";
  let done: TaskDone;
  try {
    done = await tasks.put(want, ours ? "update" : "create", waitMs);
  } catch (error) {
    // Whether the task was registered before the failure is not known: the launcher built now
    // goes only when no task of ours names it.
    if (built !== undefined && !(await namesLauncher(tasks, launcher))) {
      await launchers.remove(launcher, built.final, built.id);
    }
    throw error;
  }
  const isRegistered = REGISTERED.includes(done);
  if (!isRegistered && built !== undefined) {
    await launchers.remove(launcher, built.final, built.id);
  }
  // The launcher the task ran before, in the home it left or of an older text, goes once nothing
  // runs it: the change stopped its run first.
  const before = ours ? found.program?.[0] : undefined;
  const beforeHome = ours ? taskHome(found.program) : undefined;
  const leftAlone =
    isRegistered && before !== undefined && beforeHome !== undefined && !samePath(before, launcher)
      ? await removeLauncher(launchers, beforeHome, before)
      : undefined;
  if (leftAlone !== undefined && !json) {
    options.stdout.write(`${before} ${leftAlone}; it is left as it is.\n`);
  }
  changed(done);
  return finish(
    ours
      ? `The task ${name} in Task Scheduler is rewritten.`
      : `The service is the task ${name} in Task Scheduler.`,
  );
}

/**
 * Watches the task just started, for at most `watchMs`, as `watchStart` does: a run that ended with
 * `PORT_TAKEN_EXIT` is a taken port, read from the log's end. Then says what was done.
 */
async function finishWindows(
  options: ServiceOptions,
  tasks: WindowsTasks,
  name: string,
  { home, homeFlag, json }: Omit<InstallHome, "moves">,
  first: string,
  notCarried: { notCarried?: string[] },
): Promise<void> {
  const until = Date.now() + (options.watchMs ?? PORT_WATCH_MS);
  let found: TaskFound;
  for (;;) {
    ({ found } = await tasks.look());
    const ended = taskEnded(found);
    if (ended === LAUNCHER_EXIT.elevated) {
      options.stdout.write(
        json
          ? jsonLine({
              installed: true,
              running: false,
              unit: name,
              ...notCarried,
            })
          : `${elevatedLine(name)}\n`,
      );
      return;
    }
    if (ended === PORT_TAKEN_EXIT) {
      const taken = loggedTakenPort(home);
      if (taken !== undefined) {
        options.stdout.write(
          json
            ? jsonLine({
                installed: true,
                running: false,
                unit: name,
                refused: "port-in-use" satisfies RefusalReason,
                port: taken,
                ...notCarried,
              })
            : `The task ${name} in Task Scheduler can't start the engine. ${new PortTakenError(taken).message}\n`,
        );
        return;
      }
    }
    const left = until - Date.now();
    if (ended !== undefined || left <= 0 || (await answering(options, home)) !== undefined) break;
    await sleep(Math.min(PORT_WATCH_STEP_MS, left));
  }
  if (json) {
    options.stdout.write(
      jsonLine({
        installed: true,
        running: taskState(found) === "running",
        unit: name,
        ...notCarried,
      }),
    );
    return;
  }
  options.stdout.write(
    [
      first,
      `The engine is starting in ${home}, with no window; its log is ${join(home, SERVICE_LOG)}.`,
      `To let a device in, give the address a tunnel serves its port at, with: clawtrate-engine pair${homeFlag} --host <name>`,
      "It runs while you are logged in to this computer, and Task Scheduler starts it again within a minute when it stops.",
      "",
    ].join("\n"),
  );
}

function notInstalled(options: ServiceOptions, name: string, json: boolean): void {
  options.stdout.write(
    json
      ? jsonLine({ installed: false, unit: name, removed: false })
      : "The engine is not installed as a service.\n",
  );
}

async function uninstallWindows(
  options: ServiceOptions,
  tasks: WindowsTasks,
  { name, found }: TaskLook,
  home: string,
  json: boolean,
): Promise<void> {
  if (found.kind === "none") return notInstalled(options, name, json);
  if (found.kind === "other") throw taskLeftAlone(name, found.what);
  const waitMs = options.stopWaitMs ?? STOP_WAIT_MS;
  const done = await tasks.remove(waitMs);
  if (done === "stuck") {
    throw new Error(
      `The service could not be stopped, so the task ${name} is left as it is: it was still running ${Math.ceil(waitMs / 1000)} seconds after it was asked to stop.`,
    );
  }
  const error = notDone(done, name, waitMs);
  if (error !== undefined) throw error;
  // Its launcher goes too, once nothing runs it; the home, its record and its bots stay.
  const launcher = found.program?.[0];
  const launcherHome = taskHome(found.program);
  const why =
    launcher !== undefined && launcherHome !== undefined
      ? await removeLauncher(options.launchers ?? windowsLaunchers(), launcherHome, launcher)
      : undefined;
  if (json) {
    options.stdout.write(
      jsonLine({
        installed: false,
        unit: name,
        removed: true,
        ...(why !== undefined && { leftAlone: [launcher] }),
      }),
    );
    return;
  }
  options.stdout.write(
    [
      `The service is stopped and the task ${name} is removed from Task Scheduler.`,
      ...(why === undefined ? [] : [`${launcher} ${why}; it is left as it is.`]),
      `The engine's home ${home} is left as it is, with its record and its bots.`,
      "",
    ].join("\n"),
  );
}

async function statusWindows(
  options: ServiceOptions,
  { name, found }: TaskLook,
  home: string,
  repair: string,
  json: boolean,
): Promise<void> {
  let state: ServiceState | undefined;
  let unit: string;
  const program = found.kind === "ours" ? found.program : undefined;
  if (found.kind === "none") unit = "The engine is not installed as a service.";
  else if (found.kind === "other") {
    unit = `The task ${name} in Task Scheduler ${found.what === "denied" ? "can't be read" : "was not written by clawtrate-engine"}; the engine is not installed as a service.`;
  } else if (found.actions !== 1 || taskHome(program) === undefined) {
    unit = `The task ${name} in Task Scheduler can't be read; install again to repair it: ${repair}`;
  } else {
    const spec = taskSpec(program)!;
    const shown = shownWindows([spec.program, ...spec.args]);
    const missing = [program![0]!, spec.program, spec.args[0]!].find((each) => !existsSync(each));
    if (missing !== undefined) {
      unit = `The task ${name} in Task Scheduler is set to run ${shown}, but ${missing} is no longer there; install again to repair it: ${repair}`;
    } else if (taskEnded(found) === LAUNCHER_EXIT.elevated) {
      state = taskState(found);
      unit = elevatedLine(name);
    } else {
      state = taskState(found);
      unit = {
        running: `The task ${name} in Task Scheduler runs ${shown}; Task Scheduler says it is running.`,
        stopped: `The task ${name} in Task Scheduler runs ${shown}; Task Scheduler says it is not running, and starts it again within a minute. To start it now: ${repair}`,
        unloaded: `The task ${name} in Task Scheduler is set to run ${shown}, but it is turned off. To turn it on: ${repair}`,
        unknown: `The task ${name} in Task Scheduler is set to run ${shown}; Task Scheduler did not say whether it is running.`,
      }[state];
    }
  }
  if (json) {
    options.stdout.write(
      jsonLine({ installed: found.kind === "ours", running: state === "running", unit: name }),
    );
    return;
  }
  options.stdout.write(`${unit}\n${await engineLine(options, home)}\n`);
}

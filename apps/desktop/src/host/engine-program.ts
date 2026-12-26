// The program of this Mac's background engine (`launcherFile`), as the app runs it for the person's
// presses (#4124): one of the fixed lines below, never through a shell, with an environment that
// holds nothing of the app's own. Its one JSON answer is read; its words are never shown.
//
// It runs in a session of its own with its output in a file, so it goes on when Clawtrate quits or
// restarts: an update waits for bots at work and may switch versions long after.

import { launcherFile, macServiceFile } from "@clawtrate/engine/control";
import { endedUpdate } from "@clawtrate/engine/last-update";
import {
  CARRIED_ENV,
  macUnitEnv,
  macUnitNamesApp,
  macUnitOurs,
  macUnitProgram,
  unitText,
} from "@clawtrate/engine/mac-unit";
import { versionKept } from "@clawtrate/engine/program-folder";
import { updateRunning } from "@clawtrate/engine/update-lock";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  captureCommand,
  capturedValues,
  loginShells,
  SHELL_TIMEOUT_MS,
} from "../engine/login-path.ts";

/** Every line the app runs of it, whole: nothing is ever added to one. */
export const ENGINE_LINES = {
  start: ["service", "install", "--json"],
  update: ["update", "--json"],
  back: ["update", "--back", "--json"],
} as const;

/** The system's own programs, and none of the person's. */
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
/** What is read from the login shell for a service that isn't there yet. */
const SHELL_NAMES = ["PATH", ...CARRIED_ENV];
/** How much of the end of an output is read: an answer is one short line there. */
const MAX_READ = 64 * 1024;

type Env = Readonly<Record<string, string>>;

/**
 * Runs `file` in a session of its own, through the app's `helper` where there is one
 * (`engine-launcher.ts`), its output in a file nothing else can open, and gives what it printed once
 * it ends; null when it couldn't be started. Past `limitMs`, it is ended by its handle: the helper
 * becomes the program, so that is the same.
 */
async function printedBy(
  file: string,
  args: readonly string[],
  {
    helper,
    cwd,
    env,
    limitMs,
  }: { helper: string | undefined; cwd: string; env: Env; limitMs?: number },
): Promise<string | null> {
  const output = join(tmpdir(), `.clawtrate-${randomBytes(12).toString("hex")}.out`);
  const fd = openSync(output, "wx+", 0o600);
  try {
    // Named only until the program holds it open.
    rmSync(output);
    const [program, ...given] = helper === undefined ? [file, ...args] : [helper, file, ...args];
    const child = spawn(program!, given, {
      cwd,
      env,
      detached: true,
      shell: false,
      stdio: ["ignore", fd, "ignore"],
    });
    // Clawtrate doesn't stay open for it.
    child.unref();
    const limit =
      limitMs === undefined ? undefined : setTimeout(() => child.kill("SIGKILL"), limitMs);
    const ran = await new Promise<boolean>((resolve) => {
      child.once("exit", () => resolve(true));
      child.once("error", () => child.pid === undefined && resolve(false));
    });
    clearTimeout(limit);
    if (!ran) return null;
    const { size } = fstatSync(fd);
    const bytes = Buffer.alloc(Math.min(size, MAX_READ));
    readSync(fd, bytes, 0, bytes.length, size - bytes.length);
    return bytes.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** What the program answered: its one JSON object; empty for anything else it printed, or nothing. */
export type Said = Readonly<Record<string, unknown>>;

const saidIn = (printed: string | null): Said => {
  try {
    const said: unknown = JSON.parse(printed?.trim().split("\n").at(-1) ?? "");
    return typeof said === "object" && said !== null && !Array.isArray(said) ? (said as Said) : {};
  } catch {
    return {};
  }
};

/**
 * The person's own `PATH`, and where they keep the homes bots come from, as a login shell of theirs
 * has them in a new Terminal window: nothing of this app's environment reaches it. Empty when no
 * shell can say.
 */
export async function askLoginShell(
  personHome: string,
  helper?: string,
  platform: NodeJS.Platform = process.platform,
): Promise<Partial<Record<string, string>>> {
  const { username, shell: account } = userInfo();
  for (const shell of loginShells(platform, undefined, account ?? undefined)) {
    const printed = await printedBy(shell, ["-ilc", captureCommand(shell, SHELL_NAMES)], {
      helper,
      cwd: personHome,
      env: { HOME: personHome, USER: username, LOGNAME: username, SHELL: shell, PATH: SYSTEM_PATH },
      limitMs: SHELL_TIMEOUT_MS,
    }).catch(() => null);
    const values = capturedValues(printed ?? "", SHELL_NAMES);
    if (values.PATH) return values;
  }
  return {};
}

/** Each absolute folder of a `PATH`, once: a service can't have any other entry in its own. */
const absolute = (path: string): string =>
  [...new Set(path.split(":").filter((entry) => entry.startsWith("/")))].join(":");

export type EngineProgram = {
  /** Whether the program's link on the person's `PATH` is there and leads somewhere. */
  there(): boolean;
  /**
   * The service that starts an engine at login: this one's own, none, or one that isn't its own,
   * which the app then neither starts nor updates.
   */
  service(): "own" | "none" | "other";
  /** Whether macOS lists this engine's own service by the app's name. */
  namesApp(): boolean;
  /** Whether an update of the program goes on, whoever began it. */
  updating(): boolean;
  /** The version kept from before, which `back` goes to; null for none that can be told. */
  kept(): string | null;
  /**
   * How the program's last update ended, whoever began it, as `update` and `back` answer it; null
   * for none that ended since `since`, and once another version is in use than the one it left.
   */
  ended(since: number): Said | null;
  /**
   * `service install`: what it answered. A service that is there is installed again with what it
   * carries, so its file stays as it is; a new one gets what the login shell has, and none is
   * installed when no shell can say.
   */
  start(): Promise<Said>;
  /** `update`: what it answered, which may take many minutes. */
  update(): Promise<Said>;
  /** `update --back`: the same, for going back to the version before. */
  back(): Promise<Said>;
};

export function engineProgram({
  home,
  personHome,
  helper,
  loginShell,
}: {
  /** The engine's own folder. */
  home: string;
  personHome: string;
  /** The packaged app's launcher (`engineLauncher`); without one the app starts the program itself. */
  helper?: string | undefined;
  /** `askLoginShell`, but for a test. */
  loginShell(): Promise<Partial<Record<string, string>>>;
}): EngineProgram {
  const launcher = launcherFile(personHome);
  const unit = () => {
    try {
      const found = unitText(macServiceFile(personHome));
      if (!("text" in found)) return { kind: found.kind };
      const runs = macUnitOurs(found.text) ? macUnitProgram(found.text)?.at(-1) : undefined;
      if (runs === undefined || resolve(runs) !== resolve(home)) return { kind: "other" as const };
      return {
        kind: "own" as const,
        env: macUnitEnv(found.text),
        namesApp: macUnitNamesApp(found.text),
      };
    } catch {
      return { kind: "other" as const };
    }
  };
  /** `<program>/<version>/bin/clawtrate-engine`, where the link leads. */
  const root = () => dirname(dirname(dirname(realpathSync(launcher))));
  const run = async (line: keyof typeof ENGINE_LINES, env: Env) =>
    saidIn(
      await printedBy(launcher, ENGINE_LINES[line], {
        helper,
        cwd: personHome,
        env: { ...env, HOME: personHome },
      }).catch(() => null),
    );
  return {
    there: () => existsSync(launcher),
    service: () => unit().kind,
    namesApp() {
      const found = unit();
      return found.kind === "own" && found.namesApp;
    },
    updating() {
      try {
        return updateRunning(root()) !== undefined;
      } catch {
        return false;
      }
    },
    kept() {
      try {
        return versionKept(root()) ?? null;
      } catch {
        return null;
      }
    },
    ended(since) {
      try {
        const last = endedUpdate(root(), home);
        if (last === undefined || last.endedAt < since) return null;
        const { result, reason, missing, to } = last;
        if (result === "failed") return { refused: reason, missing };
        if (result === "rolled-back") return { refused: result };
        return result === "back" ? { back: true, to } : { updated: true, to };
      } catch {
        return null;
      }
    },
    async start() {
      const found = unit();
      const kept = found.kind === "own" ? found.env : undefined;
      if (kept !== undefined) return run("start", kept);
      const { PATH = "", ...homes } = await loginShell();
      const path = absolute(PATH);
      // With a short PATH its bots wouldn't find their agent programs.
      if (path === "") return {};
      const carried = CARRIED_ENV.flatMap((name) =>
        homes[name] === undefined ? [] : [[name, homes[name]] as const],
      );
      return run("start", { ...Object.fromEntries(carried), PATH: path });
    },
    update: () => run("update", { PATH: SYSTEM_PATH }),
    back: () => run("back", { PATH: SYSTEM_PATH }),
  };
}

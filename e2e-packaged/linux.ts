// What the launch check reads of the Linux app from outside it: its processes from the kernel's
// own account in /proc, its window from the X server, and the desktop entry its package installs.

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";

/** The program in the app's folder, as `linux.executableName` in apps/desktop/packaging/config.ts names it. */
export const LINUX_EXECUTABLE = "clawtrate";
/** Where the package installs the app. */
export const INSTALLED_APP = "/opt/Clawtrate";
/**
 * The app's desktop entry, as the package installs it and the app names itself (`desktopName` in
 * apps/desktop/package.json). Without `.desktop` it is the class of the app's windows.
 */
export const DESKTOP_ENTRY = "clawtrate.desktop";

/** A path as the system resolves it, links followed, or as written once nothing is there. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * Whether `name` started this process or one above it. A script such as `xvfb-run` runs as its
 * shell, with its own path second on the command line.
 */
function underProgram(name: string, pid: number): boolean {
  for (let at = pid; at > 1;) {
    try {
      const [program = "", script = ""] = readFileSync(`/proc/${at}/cmdline`, "utf8").split("\0");
      if (basename(program) === name || basename(script) === name) return true;
      const text = readFileSync(`/proc/${at}/stat`, "utf8");
      at = Number(text.slice(text.lastIndexOf(")") + 2).split(" ")[1]);
    } catch {
      return false;
    }
  }
  return false;
}

/** Whether a `dbus-run-session` started this process or one above it, and so a bus of its own. */
export const underDbusRunSession = (pid = process.ppid): boolean =>
  underProgram("dbus-run-session", pid);

/** Whether an `xvfb-run` started this process or one above it, and so an X server of its own. */
export const underXvfbRun = (pid = process.ppid): boolean => underProgram("xvfb-run", pid);

/**
 * Why the launch check can't run in this session, or null. The app needs an X server of the run's
 * own, which `xvfb-run -a` starts: on the person's own display it would open windows on their
 * screen, and a bus that display names could reach their desktop. It must not reach the account's
 * own session bus, where a notification or a keyring question from the app would reach the
 * person's desktop: `dbus-run-session` starts a bus of the run's own, and the check runs only
 * under it. Even there, a bus at the account's own path, links followed, is refused.
 */
export function linuxSessionProblem(
  env: NodeJS.ProcessEnv,
  uid = process.getuid?.() ?? -1,
  ownBus = underDbusRunSession(),
  ownDisplay = underXvfbRun(),
): string | null {
  if (!env.DISPLAY || !ownDisplay)
    return "the launch check needs an X server of its own: run it under `xvfb-run -a`";
  const refused =
    "the launch check must not reach this account's session bus: run it under `dbus-run-session`";
  if (!ownBus) return refused;
  const account = new Set([`/run/user/${uid}/bus`].map(real));
  if (env.XDG_RUNTIME_DIR) account.add(real(join(env.XDG_RUNTIME_DIR, "bus")));
  for (const address of (env.DBUS_SESSION_BUS_ADDRESS ?? "").split(";").filter(Boolean)) {
    const colon = address.indexOf(":");
    const transport = colon === -1 ? address : address.slice(0, colon);
    let path: string | undefined;
    try {
      for (const pair of address.slice(colon + 1).split(",")) {
        const [key, value] = pair.split("=", 2);
        if (key === "path" && value !== undefined) path = decodeURIComponent(value);
      }
    } catch {
      return refused;
    }
    if (transport === "unix" && path !== undefined && account.has(real(path))) return refused;
  }
  return null;
}

/** What Chromium logs as it stops for want of a sandbox: a helper it can't use, or none at all. */
const NO_SANDBOX =
  /SUID sandbox helper binary was found, but is not configured correctly|No usable sandbox!/;

/**
 * What a run's app log says when Chromium found no sandbox it could use and stopped, as it does
 * rather than run without one, or null. The words are the check's own: the log's lines name paths.
 */
export function sandboxRefusal(log: string): string | null {
  if (!NO_SANDBOX.test(log)) return null;
  return (
    "the app found no sandbox it could use and stopped. Give its chrome-sandbox to root with mode " +
    "4755, or let this account make user namespaces; docs/development/testing.md says how. Never " +
    "--no-sandbox."
  );
}

/** A process the check saw: its PID, its start time in clock ticks after boot, and its command line. */
export type TreeProcess = { pid: number; start: string; command: string };

/** A process's state, parent and start time, from /proc/<pid>/stat, or null once it is gone. */
function stat(pid: number): { state: string; ppid: number; start: string } | null {
  let text: string;
  try {
    text = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch {
    return null;
  }
  // The name, in parentheses, may hold spaces and parentheses: the other fields follow the last ")".
  // After it come field 3, the state, field 4, the parent's PID, and field 22, the start time.
  const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
  const start = fields[19];
  return start === undefined ? null : { state: fields[0]!, ppid: Number(fields[1]), start };
}

/** A process's command line with its arguments joined by spaces, as `ps` shows it, or null once it is gone. */
function commandLine(pid: number): string | null {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0+$/, "").replaceAll("\0", " ");
  } catch {
    return null;
  }
}

/**
 * `root` and every process under it, at any depth. Chromium starts its renderers under its zygotes,
 * not under the app, and the zygotes' command lines don't name the app's data folder.
 */
export function processTree(root: number): TreeProcess[] {
  const all = readdirSync("/proc").flatMap((name) => {
    if (!/^\d+$/.test(name)) return [];
    const found = stat(Number(name));
    return found ? [{ pid: Number(name), ...found }] : [];
  });
  const tree: TreeProcess[] = [];
  let level = all.filter(({ pid }) => pid === root);
  while (level.length > 0) {
    for (const { pid, start } of level) {
      const command = commandLine(pid);
      if (command !== null) tree.push({ pid, start, command });
    }
    const parents = new Set(level.map(({ pid }) => pid));
    level = all.filter(({ ppid }) => parents.has(ppid));
  }
  return tree;
}

/** The PIDs of those of `processes` still running: the same PID, started at the same time, not yet ended. */
export function stillRunning(processes: readonly TreeProcess[]): number[] {
  return processes.flatMap(({ pid, start }) => {
    const now = stat(pid);
    return now !== null && now.start === start && now.state !== "Z" ? [pid] : [];
  });
}

/**
 * How the kernel confines a process, from /proc/<pid>/status: its seccomp mode (0 for none, 2 for
 * a filter) and its PID in each PID namespace from this one inward, so a process in a namespace of
 * its own has two or more.
 */
export function confinement(pid: number): { seccomp: number | null; nspid: number[] } {
  const status = readFileSync(`/proc/${pid}/status`, "utf8");
  const field = (name: string) => new RegExp(`^${name}:[ \\t]*(.*)$`, "m").exec(status)?.[1];
  const seccomp = field("Seccomp");
  return {
    seccomp: seccomp === undefined ? null : Number(seccomp),
    nspid: (field("NSpid") ?? "").split(/\s+/).filter(Boolean).map(Number),
  };
}

/** A window as the X server has it: its title and its class's two names, instance and class. */
export type X11Window = { title: string | null; class: string[] };

/** The strings of one `xprop` line, unescaped. */
function strings(line: string | undefined): string[] {
  return [...(line ?? "").matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) =>
    match[1]!.replace(/\\(.)/g, "$1"),
  );
}

/**
 * The windows of `pid` a desktop lists, as the X server has them: each window, at any depth, whose
 * `_NET_WM_PID` names it, that is mapped and viewable, that the window manager is not told to leave
 * alone, and that is of the normal type or none. A tooltip or a menu the app shows is a window of
 * its own, of another type. Read with `xwininfo` and `xprop` from x11-utils, which ask for these
 * properties alone.
 */
export function shownWindows(pid: number): X11Window[] {
  // A tool that is missing says so; any other failure of a look at one window means it went away.
  const missing = (error: unknown) =>
    (error as NodeJS.ErrnoException).code === "ENOENT"
      ? new Error("the check reads the window with xwininfo and xprop: install x11-utils", {
          cause: error,
        })
      : null;
  let tree: string;
  try {
    tree = execFileSync("xwininfo", ["-root", "-tree"], { encoding: "utf8" });
  } catch (error) {
    throw missing(error) ?? error;
  }
  const ids = [...tree.matchAll(/^\s+(0x[0-9a-f]+)\s/gm)].map((match) => match[1]!);
  return ids.flatMap((id) => {
    let props: string;
    try {
      props = execFileSync(
        "xprop",
        ["-id", id, "_NET_WM_PID", "_NET_WM_WINDOW_TYPE", "WM_CLASS", "_NET_WM_NAME", "WM_NAME"],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
    } catch (error) {
      const tool = missing(error);
      if (tool) throw tool;
      // The window went away between the two looks.
      return [];
    }
    const line = (name: string) => props.split("\n").find((each) => each.startsWith(`${name}(`));
    if (Number(/=\s*(\d+)/.exec(line("_NET_WM_PID") ?? "")?.[1]) !== pid) return [];
    // The first type is the one the app prefers.
    const type = /=\s*([A-Z_]+)/.exec(line("_NET_WM_WINDOW_TYPE") ?? "")?.[1];
    if (type !== undefined && type !== "_NET_WM_WINDOW_TYPE_NORMAL") return [];
    let shown: string;
    try {
      shown = execFileSync("xwininfo", ["-id", id], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (error) {
      const tool = missing(error);
      if (tool) throw tool;
      return [];
    }
    if (!/^\s*Map State: IsViewable$/m.test(shown)) return [];
    if (/^\s*Override Redirect State: yes$/m.test(shown)) return [];
    const title = strings(line("_NET_WM_NAME"))[0] ?? strings(line("WM_NAME"))[0] ?? null;
    return [{ title, class: strings(line("WM_CLASS")) }];
  });
}

/** The keys of a desktop entry file's `[Desktop Entry]` group, as the file writes them. */
export function desktopEntry(text: string): Map<string, string> {
  const keys = new Map<string, string>();
  let group = "";
  for (const line of text.split("\n")) {
    const header = /^\[(.+)\]\s*$/.exec(line);
    if (header) group = header[1]!;
    else if (group === "Desktop Entry" && !line.startsWith("#")) {
      const pair = /^([A-Za-z0-9-]+(?:\[[^\]]+\])?)\s*=\s*(.*)$/.exec(line);
      if (pair && !keys.has(pair[1]!)) keys.set(pair[1]!, pair[2]!);
    }
  }
  return keys;
}

/**
 * The app's desktop entry as the system has it, the first in the folders `env`'s XDG_DATA_DIRS
 * names, or null when none holds it.
 */
export function installedEntry(env: NodeJS.ProcessEnv): string | null {
  const dirs = (env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":").filter(Boolean);
  for (const dir of dirs) {
    try {
      return readFileSync(join(dir, "applications", DESKTOP_ENTRY), "utf8");
    } catch {
      // not in this folder
    }
  }
  return null;
}

// A Windows app started from a console, PowerShell or Command Prompt, with its output not
// redirected is attached to that console by Electron before any of the app's code runs
// (shell/app/electron_main_win.cc). Closing the console then ends the app and its engine with it.
// Electron leaves the console alone only when ELECTRON_NO_ATTACH_CONSOLE is already set as it
// starts, which the app can't do for itself, so a launch that finds itself attached starts the app
// again with it set, apart from the console, and leaves.
import type { App } from "electron";
import { isatty } from "node:tty";

/** The variable Electron reads before the app's code runs: set, the app attaches to no console. */
export const NO_ATTACH = "ELECTRON_NO_ATTACH_CONSOLE";

/** The launch's own switches as Chromium read them: before any `--`, in each form Windows allows. */
export interface Switches {
  has(name: string): boolean;
  /** The switch's value; empty when it has none or isn't given. */
  value(name: string): string;
}

/**
 * Whether Electron logs this launch to standard error, as shell/common/logging.cc decides:
 * `--enable-logging`, or else `ELECTRON_ENABLE_LOGGING` set to anything, unless its value is `file`
 * or a log file is named with `--log-file` or `ELECTRON_LOG_FILE`.
 */
export function logsToStandardError(
  env: Readonly<Record<string, string | undefined>>,
  switches: Switches,
): boolean {
  const destination = switches.has("enable-logging")
    ? switches.value("enable-logging")
    : env.ELECTRON_ENABLE_LOGGING;
  if (destination === undefined || destination === "file") return false;
  // Electron's HasExplicitLogFile reads the switch as ASCII, unlike app.commandLine.
  const hasFileSwitch = /^\p{ASCII}+$/u.test(switches.value("log-file"));
  return !(hasFileSwitch || env.ELECTRON_LOG_FILE);
}

/**
 * Whether this launch leaves its console: a packaged app on Windows whose standard output and
 * error are both a console, as Electron's attach leaves them. Not when the variable is set already,
 * by a launch that left or by the person, nor when the launch logs to standard error, which the
 * person reads in that console. A redirected output, as an automated launch has, is never attached.
 */
export function leavesConsole(
  platform: NodeJS.Platform,
  packaged: boolean,
  env: Readonly<Record<string, string | undefined>>,
  switches: Switches,
  terminal: (fd: number) => boolean = isatty,
): boolean {
  return (
    platform === "win32" &&
    packaged &&
    env[NO_ATTACH] === undefined &&
    !logsToStandardError(env, switches) &&
    terminal(1) &&
    terminal(2)
  );
}

/**
 * Starts the app again, told not to attach, and exits. Electron's relauncher waits for this process
 * to end, then starts the same executable with the same arguments in the same folder, and passes it
 * none of this process's handles, so nothing of the copy keeps the console open. Called before
 * Electron's message loop exists, `exit` ends this process at once. When the relauncher could not
 * start, this launch carries on in the console as it would have, with its environment as it was.
 */
export function leaveConsole(
  env: Record<string, string | undefined>,
  app: Pick<App, "relaunch" | "exit">,
): void {
  env[NO_ATTACH] = "1";
  // Electron's binding returns whether its relauncher started (shell/browser/api/electron_api_app.cc),
  // though its declaration returns nothing.
  const started: unknown = app.relaunch();
  if (started !== false) return app.exit(0);
  delete env[NO_ATTACH];
  console.warn("[console] could not start apart from this console; closing it closes the app");
}

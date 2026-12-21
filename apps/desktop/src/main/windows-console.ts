// A Windows app started from a console, PowerShell or Command Prompt, with its output not
// redirected is attached to that console by Electron before any of the app's code runs
// (shell/app/electron_main_win.cc). Closing the console then ends the app and its engine with it.
// Electron leaves the console alone only when ELECTRON_NO_ATTACH_CONSOLE is already set as it
// starts, which the app can't do for itself, so a launch that finds itself attached starts the app
// again with it set, apart from the console, and leaves.
import { spawn as nodeSpawn } from "node:child_process";
import { isatty } from "node:tty";

/** The variable Electron reads before the app's code runs: set, the app attaches to no console. */
export const NO_ATTACH = "ELECTRON_NO_ATTACH_CONSOLE";

/**
 * Whether this launch leaves its console: a packaged app on Windows whose standard output and
 * error are both a console, as Electron's attach leaves them. Not when the variable is set already,
 * by a launch that left or by the person, nor when the person asked for Electron's logging there.
 * A redirected output, as an automated launch has, is never attached.
 */
export function leavesConsole(
  platform: NodeJS.Platform,
  packaged: boolean,
  env: Readonly<Record<string, string | undefined>>,
  terminal: (fd: number) => boolean = isatty,
): boolean {
  return (
    platform === "win32" &&
    packaged &&
    !env[NO_ATTACH] &&
    !env.ELECTRON_ENABLE_LOGGING &&
    terminal(1) &&
    terminal(2)
  );
}

/**
 * Starts the app again with the same arguments, apart from this process and its console: detached,
 * so it outlives this one, with no standard streams, and told not to attach. True once it started;
 * false when it could not, and this launch carries on as it is.
 */
export function startApart(
  execPath: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  spawn: typeof nodeSpawn = nodeSpawn,
): boolean {
  const child = spawn(execPath, [...args], {
    env: { ...env, [NO_ATTACH]: "1" },
    detached: true,
    stdio: "ignore",
  });
  // A start that failed is also reported a tick later, which must not end this launch.
  child.on("error", () => {});
  child.unref();
  return child.pid !== undefined;
}

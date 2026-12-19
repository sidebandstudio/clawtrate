// How an ACP agent's program is found and started on Windows, where its package manager may give
// it only a `.cmd` launcher, which runs through `cmd.exe`. Claude Code and Codex never start this
// way: `find.ts` finds their programs, and they start directly.

import { win32 } from "node:path";
import type { ProgramLaunch } from "../adapter.ts";
import type { LaunchHost } from "../find.ts";

/** Windows finds only `.exe` and `.com` without a shell; npm installs an agent as `<name>.cmd`. */
export function resolveOnWindows(
  command: string,
  env: Readonly<Record<string, string>>,
  host: LaunchHost,
): string {
  const variable = (name: string) =>
    Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1];
  const extensions = (variable("PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  const named = win32.extname(command) === "" ? extensions : ["", ...extensions];
  const folders =
    command.includes("\\") || command.includes("/")
      ? [""]
      : (variable("PATH") ?? "").split(";").filter(Boolean);
  for (const folder of folders) {
    for (const extension of named) {
      const candidate = folder ? win32.join(folder, command + extension) : command + extension;
      if (host.exists(candidate)) return candidate;
    }
  }
  return command;
}

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
// npm's `.cmd` shims hand their arguments to `cmd.exe` a second time.
const NPM_SHIM = /(node_modules[\\/]\.bin|[\\/]npm)[\\/][^\\/]+\.cmd$/i;

/**
 * A `.cmd` or `.bat` runs through `cmd.exe /d /s /c`, each argument quoted on its own. The
 * quoting is ported from cross-spawn 7.0.6 (lib/util/escape.js, lib/parse.js; MIT).
 */
export function windowsCommand(
  resolved: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
): Pick<ProgramLaunch, "command" | "args" | "windowsVerbatimArguments"> {
  if (!/\.(cmd|bat)$/i.test(resolved)) return { command: resolved, args };
  const twice = NPM_SHIM.test(resolved);
  const quoted = args.map((arg) => {
    let escaped = arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"').replace(/(?=(\\+?)?)\1$/, "$1$1");
    escaped = `"${escaped}"`.replace(CMD_META, "^$1");
    return twice ? escaped.replace(CMD_META, "^$1") : escaped;
  });
  const line = [win32.normalize(resolved).replace(CMD_META, "^$1"), ...quoted].join(" ");
  const shell = Object.entries(env).find(([key]) => key.toUpperCase() === "COMSPEC")?.[1];
  return {
    command: shell ?? "cmd.exe",
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

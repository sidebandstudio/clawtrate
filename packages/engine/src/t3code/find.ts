// Finding T3 Code's `t3` command on the engine's computer, for the tools that hand a bot's work to
// T3 Code (#49). The command first, where its installs put it; then the copy inside T3 Code's
// desktop app, run as the app's own launcher runs it. Nothing is downloaded, and nothing in T3
// Code's own folder is opened: the command finds the running T3 Code itself.
import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { isProgram, pathOf } from "@clawtrate/agents";

/** How the engine starts T3 Code's command: the command itself, or the copy inside the app. */
export type T3Found =
  | { readonly kind: "command"; readonly file: string }
  | { readonly kind: "app"; readonly executable: string; readonly entry: string };

/** The command's name, wherever it is. */
export const T3_COMMAND = "t3";

/** Where T3 Code's installs put the command, after the PATH: in the home, then Homebrew's. */
const commandFolders = (home: string, root: string) => [
  join(home, ".local", "bin"),
  join(home, "bin"),
  join(root, "opt", "homebrew", "bin"),
  join(root, "usr", "local", "bin"),
];

/** The names T3 Code's desktop app has on a Mac: stable, nightly, and the name with neither. */
export const T3_APP_NAMES = ["T3 Code (Beta)", "T3 Code (Nightly)", "T3 Code"] as const;

/**
 * The app's command inside it, as the app's own launcher starts it: its executable run as Node,
 * with the server's entry. The entry is inside the app's archive, which only the app reads.
 */
const APP_ARCHIVE = join("Contents", "Resources", "app.asar");
const APP_ENTRY = join(APP_ARCHIVE, "apps", "server", "dist", "bin.mjs");

async function isFile(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Where T3 Code's command is on this computer, or undefined when it is nowhere the engine looks.
 * `path` is the PATH as the engine has it. The app is looked for only in `/Applications` and the
 * home's `Applications`, by its own names, on a Mac. `root` is the computer's own top folder, `/`;
 * only a check gives another, never a setting or the environment.
 */
export async function findT3(input: {
  readonly env: Readonly<Record<string, string>>;
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly root?: string;
}): Promise<T3Found | undefined> {
  const root = input.root ?? "/";
  const folders = [
    ...pathOf(input.env)
      .split(delimiter)
      .filter((dir) => isAbsolute(dir)),
    ...commandFolders(input.home, root),
  ];
  for (const dir of new Set(folders)) {
    const file = join(dir, T3_COMMAND);
    if (await isProgram(file)) return { kind: "command", file };
  }
  if (input.platform !== "darwin") return undefined;
  for (const apps of [join(root, "Applications"), join(input.home, "Applications")]) {
    for (const name of T3_APP_NAMES) {
      const app = join(apps, `${name}.app`);
      const executable = join(app, "Contents", "MacOS", name);
      if ((await isProgram(executable)) && (await isFile(join(app, APP_ARCHIVE))))
        return { kind: "app", executable, entry: join(app, APP_ENTRY) };
    }
  }
  return undefined;
}

// The person's PATH for the engine's agents. An app started from the Dock or a desktop file gets a
// short PATH, so on macOS and Linux it is read from the person's login shell, as a terminal would
// have it, and put in front of this process's own. When the shell can't say, the process's own PATH
// stays. A start takes the shell's last answer, kept in the engine's home, and corrects it once the
// shell has answered again (#7237). Ported from T3 Code (MIT): packages/shared/src/shell.ts and
// apps/server/src/os-jank.ts, the parts that read PATH.
import { spawn } from "node:child_process";
import { readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { basename, isAbsolute, join } from "node:path";

/**
 * Runs a program and gives its standard output, once it ends or `whole` says that all of it is
 * there: a program its profile leaves running may hold the output open. Rejects when it fails or
 * runs past its timeout.
 */
export type RunProgram = (
  file: string,
  args: readonly string[],
  options: { timeout: number; detached: boolean; whole?: (output: string) => boolean },
) => Promise<string>;

/** More than a profile prints by mistake: past it the program is stopped. */
const MAX_OUTPUT = 1_048_576;

const runProgram: RunProgram = (file, args, { timeout, detached, whole }) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached, stdio: ["ignore", "pipe", "ignore"] });
    let output = "";
    const stop = () => {
      child.kill("SIGKILL");
      child.stdout.destroy();
      reject(new Error("The program was stopped."));
    };
    // Also for one that has said it all and doesn't end.
    const late = setTimeout(stop, timeout);
    child.once("error", (error) => {
      clearTimeout(late);
      reject(error);
    });
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      output += text;
      if (whole?.(output)) resolve(output);
      if (output.length > MAX_OUTPUT) stop();
    });
    child.once("close", (code) => {
      clearTimeout(late);
      if (code === 0) resolve(output);
      else reject(new Error("The program failed."));
    });
  });

/**
 * What is read from the login shell. `__MISE_DIFF` travels with mise's PATH, or `mise x` can
 * rebuild PATH behind a wrapper that then runs itself; fnm gives each shell its own folder; a
 * Homebrew JDK is reachable only through the JAVA_HOME a profile sets.
 */
const NAMES = ["PATH", "__MISE_DIFF", "FNM_MULTISHELL_PATH", "JAVA_HOME"] as const;
type LoginValues = Partial<Record<string, string>>;
export const SHELL_TIMEOUT_MS = 5_000;
const DEBUG_TRAP_SHELLS = new Set(["bash", "zsh", "sh", "ksh", "ksh93"]);

const nonEmpty = (value: string | null | undefined): string | undefined =>
  value?.trim() ? value.trim() : undefined;

const startMarker = (name: string) => `__CLAWTRATE_ENV_${name}_START__`;
const endMarker = (name: string) => `__CLAWTRATE_ENV_${name}_END__`;

/** The shells to ask, in order: the environment's, the account's, then the system's usual one. */
export function loginShells(
  platform: NodeJS.Platform,
  shell: string | undefined,
  accountShell: string | undefined,
): string[] {
  const fallback = platform === "darwin" ? "/bin/zsh" : "/bin/bash";
  const found = [nonEmpty(shell), nonEmpty(accountShell), fallback];
  return [...new Set(found.filter((name): name is string => name !== undefined))];
}

/** The command a login shell runs to print each name's value between its own two markers. */
export function captureCommand(shell: string, names: readonly string[] = NAMES): string {
  const capture = names
    .map((name) =>
      [
        `printf '%s\\n' '${startMarker(name)}'`,
        `printenv ${name} || true`,
        `printf '%s\\n' '${endMarker(name)}'`,
      ].join("; "),
    )
    .join("; ");
  // A DEBUG trap that echoes each command (into a terminal title, say) would print the markers.
  return DEBUG_TRAP_SHELLS.has(basename(shell).toLowerCase())
    ? `(trap - DEBUG) 2>/dev/null && trap - DEBUG; ${capture}`
    : capture;
}

/** The values the capture printed; a name unset or empty is left out. */
export function capturedValues(output: string, names: readonly string[] = NAMES): LoginValues {
  const values: LoginValues = {};
  for (const name of names) {
    const start = output.indexOf(startMarker(name));
    if (start === -1) continue;
    const from = start + startMarker(name).length;
    // The end marker is a line of its own; the same text may appear inside the value.
    const end = new RegExp(`\\r?\\n${endMarker(name)}(?=\\r?\\n|$)`, "g");
    end.lastIndex = from;
    const match = end.exec(output);
    if (match === null) continue;
    const value = output.slice(from, match.index).replace(/^\r?\n/, "");
    if (value.length > 0) values[name] = value;
  }
  return values;
}

/** The names' values from one login shell; rejects when it fails or runs past its timeout. */
async function readLoginShell(shell: string, run: RunProgram): Promise<LoginValues> {
  // Interactive start-up sets PATH entries; detached, so job control on an inherited terminal
  // can't stop it.
  return capturedValues(
    await run(shell, ["-ilc", captureCommand(shell)], {
      timeout: SHELL_TIMEOUT_MS,
      detached: true,
      whole: (output) => new RegExp(`\\n${endMarker(NAMES.at(-1)!)}\\r?\\n`).test(output),
    }),
  );
}

/** Every entry of `preferred`, then those of `inherited` it lacks, each once and in order. */
export function mergePathEntries(
  preferred: string | undefined,
  inherited: string | undefined,
): string | undefined {
  const merged = new Set<string>();
  for (const value of [preferred, inherited])
    for (const entry of value?.split(":") ?? []) if (entry !== "") merged.add(entry);
  return merged.size > 0 ? [...merged].join(":") : undefined;
}

/** launchd's PATH on macOS, when a shell gave none: often unset on recent releases. */
const launchdPath = (run: RunProgram): Promise<string | undefined> =>
  run("/bin/launchctl", ["getenv", "PATH"], { timeout: 2_000, detached: false }).then(
    nonEmpty,
    () => undefined,
  );

/** What the first login shell with a PATH says; none of them may have one. */
async function askShells(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  run: RunProgram,
  accountShell: () => string | undefined,
): Promise<LoginValues> {
  let account: string | undefined;
  try {
    account = accountShell();
  } catch {
    // An account the system can't describe: the environment's shell and the usual one remain.
  }
  let values: LoginValues = {};
  for (const shell of loginShells(platform, env.SHELL, account)) {
    // One that failed or was too slow says nothing: the next shell is asked.
    values = await readLoginShell(shell, run).catch(() => values);
    if (values.PATH) break;
  }
  return values;
}

/** `env` with the shell's PATH, or `other`, in front of its own, and the few names that go with it. */
function withValues(env: NodeJS.ProcessEnv, values: LoginValues, other?: string) {
  const next = { ...env };
  const path = mergePathEntries(values.PATH ?? other, env.PATH);
  if (path !== undefined) next.PATH = path;
  if (values.PATH && values.__MISE_DIFF) next.__MISE_DIFF = values.__MISE_DIFF;
  if (values.PATH && values.FNM_MULTISHELL_PATH)
    next.FNM_MULTISHELL_PATH = values.FNM_MULTISHELL_PATH;
  if (!next.JAVA_HOME && values.JAVA_HOME) next.JAVA_HOME = values.JAVA_HOME;
  return next;
}

/** The shell's last answer, in the engine's home. */
export const LOGIN_PATH_FILE = "login-path.json";
/** What is kept of an answer: names of folders. Never `__MISE_DIFF`, which can hold a person's keys. */
const KEPT = ["PATH", "FNM_MULTISHELL_PATH", "JAVA_HOME"] as const;
/** The longest a start waits for a PATH's folders: one on a share that is gone may never answer. */
const FOLDERS_MS = 500;

const entriesOf = (path: string): string[] => path.split(":").filter((entry) => isAbsolute(entry));

/** Where each folder of `path` leads, null for one that isn't there; null when they don't answer. */
async function foldersOf(path: string): Promise<(string | null)[] | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, FOLDERS_MS, null);
  });
  const found = entriesOf(path).map((entry) => realpath(entry).catch(() => null));
  return Promise.race([Promise.all(found), late]).finally(() => clearTimeout(timer));
}

type Kept = { values: LoginValues; folders: string };
const asOne = (folders: readonly (string | null)[]): string =>
  folders.filter((folder) => folder !== null).join(":");

/** The answer kept in `home`; null when there is none, or when one of its folders is gone. */
async function keptIn(home: string): Promise<Kept | null> {
  try {
    const found = JSON.parse(await readFile(join(home, LOGIN_PATH_FILE), "utf8")) as LoginValues;
    const values: LoginValues = {};
    for (const name of KEPT) {
      const value: unknown = found[name];
      if (typeof value === "string") values[name] = value;
    }
    const folders = values.PATH ? await foldersOf(values.PATH) : null;
    return folders?.length && !folders.includes(null) ? { values, folders: asOne(folders) } : null;
  } catch {
    return null;
  }
}

/** Keeps `values` in `home` with the folders of its PATH that are there; one that can't be kept, goes. */
async function keep(home: string, values: LoginValues, folders: (string | null)[] | null) {
  const file = join(home, LOGIN_PATH_FILE);
  try {
    // mise's PATH is of no use without the value that isn't kept.
    if (values.__MISE_DIFF || folders === null) return await rm(file, { force: true });
    const there = entriesOf(values.PATH!).filter((_, index) => folders[index] !== null);
    const kept = { ...values, PATH: there.join(":") };
    await writeFile(`${file}.new`, JSON.stringify(kept, [...KEPT]), { mode: 0o600 });
    await rename(`${file}.new`, file);
  } catch {
    // Not kept: the next start waits for the shell, or takes the answer before this one.
  }
}

export type LoginStart = {
  env: NodeJS.ProcessEnv;
  /**
   * Once the engine has its home: keeps what the shell says now. For a start on a kept answer it
   * gives the environment by the new one, and whether its PATH leads to other folders; null when
   * `env` holds.
   */
  after(): Promise<{ env: NodeJS.ProcessEnv; moved: boolean } | null>;
};

/**
 * `env` with the login shell's PATH in front of its own, and the few names that go with it: by the
 * answer kept in `home`, with the shell asked beside the start, or by the shell when none is kept.
 * On Windows, or when no shell answers, `env` as it is.
 */
export async function loginStart(
  home: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  run: RunProgram = runProgram,
  accountShell: () => string | undefined = () => userInfo().shell ?? undefined,
): Promise<LoginStart> {
  if (platform !== "darwin" && platform !== "linux") return { env, after: async () => null };
  const asked = askShells(env, platform, run, accountShell);
  const kept = await keptIn(home);
  const start =
    kept?.values ??
    // Waited for: the first start, and one whose kept answer names a folder that has gone.
    (await asked);
  const other = start.PATH || platform !== "darwin" ? undefined : await launchdPath(run);
  return {
    env: withValues(env, start, other),
    async after() {
      const said = await asked;
      // It couldn't say this time: what was kept holds.
      if (!said.PATH) return null;
      const folders = await foldersOf(said.PATH);
      await keep(home, said, folders);
      if (kept === null) return null;
      const moved = folders === null || asOne(folders) !== kept.folders;
      return { env: withValues(env, said), moved };
    },
  };
}

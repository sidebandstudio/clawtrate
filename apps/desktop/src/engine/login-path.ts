// The person's PATH for the engine's agents. An app started from the Dock or a desktop file gets a
// short PATH, so on macOS and Linux it is read once from the person's login shell, as a terminal
// would have it, and put in front of this process's own. When the shell can't say, the process's
// own PATH stays. Ported from T3 Code (MIT): packages/shared/src/shell.ts and
// apps/server/src/os-jank.ts, the parts that read PATH.
import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";
import { basename } from "node:path";

/** Runs a program and gives its standard output; throws when it fails or runs past its timeout. */
export type RunProgram = (
  file: string,
  args: readonly string[],
  options: {
    encoding: "utf8";
    timeout: number;
    killSignal: NodeJS.Signals;
    detached: boolean;
    stdio: ["ignore", "pipe", "ignore"];
  },
) => string;

/**
 * What is read from the login shell. `__MISE_DIFF` travels with mise's PATH, or `mise x` can
 * rebuild PATH behind a wrapper that then runs itself; fnm gives each shell its own folder; a
 * Homebrew JDK is reachable only through the JAVA_HOME a profile sets.
 */
const NAMES = ["PATH", "__MISE_DIFF", "FNM_MULTISHELL_PATH", "JAVA_HOME"] as const;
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
export function capturedValues(
  output: string,
  names: readonly string[] = NAMES,
): Partial<Record<string, string>> {
  const values: Partial<Record<string, string>> = {};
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

/** The names' values from one login shell; throws when it fails or runs past its timeout. */
export function readLoginShell(shell: string, run: RunProgram): Partial<Record<string, string>> {
  // Interactive start-up sets PATH entries; detached, so job control on an inherited terminal
  // can't stop it while this process waits.
  return capturedValues(
    run(shell, ["-ilc", captureCommand(shell)], {
      encoding: "utf8",
      timeout: SHELL_TIMEOUT_MS,
      killSignal: "SIGKILL",
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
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
function launchdPath(run: RunProgram): string | undefined {
  try {
    return nonEmpty(
      run("/bin/launchctl", ["getenv", "PATH"], {
        encoding: "utf8",
        timeout: 2_000,
        killSignal: "SIGKILL",
        detached: false,
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  } catch {
    return undefined;
  }
}

/**
 * `env` with the login shell's PATH in front of its own, and the few names that go with it. On
 * Windows, or when no shell answers, `env` as it is.
 */
export function withLoginPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  run: RunProgram = execFileSync,
  accountShell: () => string | undefined = () => userInfo().shell ?? undefined,
): NodeJS.ProcessEnv {
  if (platform !== "darwin" && platform !== "linux") return env;
  let shellValues: Partial<Record<string, string>> = {};
  let account: string | undefined;
  try {
    account = accountShell();
  } catch {
    // An account the system can't describe: the environment's shell and the usual one remain.
  }
  for (const shell of loginShells(platform, env.SHELL, account)) {
    try {
      shellValues = readLoginShell(shell, run);
    } catch {
      // Failed or too slow: the next shell is asked.
    }
    if (shellValues.PATH) break;
  }
  const preferred = shellValues.PATH ?? (platform === "darwin" ? launchdPath(run) : undefined);
  const next = { ...env };
  const path = mergePathEntries(preferred, env.PATH);
  if (path !== undefined) next.PATH = path;
  if (shellValues.PATH && shellValues.__MISE_DIFF) next.__MISE_DIFF = shellValues.__MISE_DIFF;
  if (shellValues.PATH && shellValues.FNM_MULTISHELL_PATH)
    next.FNM_MULTISHELL_PATH = shellValues.FNM_MULTISHELL_PATH;
  if (!next.JAVA_HOME && shellValues.JAVA_HOME) next.JAVA_HOME = shellValues.JAVA_HOME;
  return next;
}

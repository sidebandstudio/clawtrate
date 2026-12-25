// Whether git and rg start another program for a command that only looks (`looks.ts`), by what the
// person has set for them outside the bot's folder: in the environment, and for git in its own
// settings. Git is asked for those itself, as it finds them, by two calls that start nothing. What
// can't be told is a yes, and the command is put to the person.

import { execFile } from "node:child_process";

/** The environment a command runs in; a name that isn't set may be there as undefined. */
type Environment = Readonly<Record<string, string | undefined>>;

const ASK_GIT_MS = 5_000;
const ANSWER_MAX_BYTES = 1024 * 1024;

/** Names git reads that change nothing of a look: who commits, an editor, a sign-in, its settings. */
const GIT_NAMES =
  /^GIT_(?:(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL|DATE)|EDITOR|SEQUENCE_EDITOR|PAGER|MERGE_AUTOEDIT|TERMINAL_PROMPT|ASKPASS|SSH|SSH_COMMAND|SSH_VARIANT|OPTIONAL_LOCKS|CEILING_DIRECTORIES|CONFIG_(?:GLOBAL|SYSTEM|NOSYSTEM|COUNT|PARAMETERS|KEY_\d+|VALUE_\d+))$/u;

/** What git prints for `args`, parted by its ends; undefined when it doesn't say. */
const git = (env: Environment, cwd: string, args: readonly string[]) =>
  new Promise<string[] | undefined>((resolve) => {
    const options = { cwd, env: { ...env }, timeout: ASK_GIT_MS, maxBuffer: ANSWER_MAX_BYTES };
    execFile("git", [...args], options, (error, stdout) =>
      resolve(error === null ? stdout.split("\0").filter((each) => each !== "") : undefined),
    );
  });

const OFF = /^(?:false|no|off|0|)$/iu;

/** Whether one of git's settings may start a program for a look, or have it write. */
function starts(name: string, value: string | undefined): boolean {
  if (name === "diff.external" || name === "core.hookspath") return true;
  if (name.startsWith("hook.") || name.startsWith("trace2.")) return true;
  if (name === "core.fsmonitor" || name === "log.showsignature")
    return value === undefined || !OFF.test(value);
  if (/^diff\..+\.(?:textconv|command)$/u.test(name)) return true;
  // How a signature is told runs the program that checks it.
  if (name === "format.pretty" || name.startsWith("pretty.")) return /%G/u.test(value ?? "");
  if (name === "branch.sort" || name === "tag.sort") return /signature/iu.test(value ?? "");
  // Shows a merge by making it once more, with the program that is set for it.
  if (name === "log.diffmerges") return /^r/iu.test(value ?? "");
  return /^filter\..+\.(?:clean|smudge|process)$/u.test(name) && !isLargeFiles(name, value);
}

/** Git LFS as it sets itself up: it runs only for a file marked for it (`marksLargeFiles`). */
const isLargeFiles = (name: string, value: string | undefined): boolean =>
  name.startsWith("filter.lfs.") && value?.startsWith("git-lfs ") === true;

async function gitStarts(env: Environment, cwd: string): Promise<boolean> {
  if (Object.keys(env).some((name) => /^GIT_/iu.test(name) && !GIT_NAMES.test(name))) return true;
  const listed = await git(env, cwd, ["config", "--list", "--includes", "-z"]);
  if (listed === undefined) return true;
  const settings = listed.map((each): [string, string | undefined] => {
    const end = each.indexOf("\n");
    const name = end === -1 ? each : each.slice(0, end);
    return [name.toLowerCase(), end === -1 ? undefined : each.slice(end + 1)];
  });
  if (settings.some(([name, value]) => starts(name, value))) return true;
  if (!settings.some(([name, value]) => isLargeFiles(name, value))) return false;
  const marked = await git(env, cwd, ["ls-files", "-z", "--", ":(top,attr:filter=lfs)"]);
  return marked === undefined || marked.length > 0;
}

/** Whether one of `programs`, run in `cwd` with `env`, may start another for a look. */
export async function mayStartAnother(
  programs: ReadonlySet<string>,
  env: Environment,
  cwd: string,
): Promise<boolean> {
  if (programs.has("rg") && (env.RIPGREP_CONFIG_PATH ?? "") !== "") return true;
  return programs.has("git") && (await gitStarts(env, cwd));
}

/** Whether a name in the environment has a say in this: only these are read of what is set there. */
export const isLookName = (name: string): boolean =>
  /^(?:GIT_.*|RIPGREP_CONFIG_PATH|HOME|PATH|XDG_CONFIG_HOME)$/iu.test(name);

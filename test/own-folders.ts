// Keeps every unit test to its own temporary folder when a session looks for instruction files
// (#6935). Before Claude Code starts, the app looks at the bot's folder and each one above it, up to
// the home in the session's environment (`packages/agents/src/claude/plain.ts`). With a home that
// doesn't hold the bot's folder that search goes on to the root of the disk. Where the temporary
// folder lies below the person's own home, as on Windows, it passes through that home.
//
// Vitest loads this before each test file. A look at such a file by its path, above the temporary
// folder, finds nothing, whatever is there, and the test that did it fails with the path. Nothing of
// the file is read, so none of it can be in a test's result or output.
//
// It covers the calls the app looks with: `ASYNC` and `SYNC` below. It doesn't see another call of
// `node:fs`, a link in the temporary folder that leads above it, or what a program a test starts reads.
import fs, { realpathSync } from "node:fs";
import promises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, onTestFinished } from "vitest";

/** What the search looks for in each folder. */
const NAMES: ReadonlySet<string> = new Set([
  ".claude",
  ".mcp.json",
  "AGENTS.md",
  "CLAUDE.local.md",
  "CLAUDE.md",
]);
const ASYNC = ["lstat", "open", "readdir", "readFile", "readlink", "realpath", "stat"] as const;
const SYNC = [
  "existsSync",
  "lstatSync",
  "openSync",
  "readdirSync",
  "readFileSync",
  "statSync",
] as const;

type Call = (path: unknown, ...rest: unknown[]) => unknown;

const isWithin = (folder: string, path: string): boolean => {
  const rest = relative(folder, path);
  return !isAbsolute(rest) && rest.split(sep)[0] !== "..";
};

/**
 * Where `folder` leads, or itself where it isn't there. By the system's own call, as the search does:
 * the other one keeps a Windows short name, such as `LONGNA~1`, as it is spelled.
 */
function real(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch {
    return folder;
  }
}

/** Whether `path` is one of those files, or in one, in a folder above one of `roots`. */
function isAbove(roots: readonly string[], path: string): boolean {
  if (roots.some((root) => isWithin(root, path))) return false;
  for (let at = path; dirname(at) !== at; at = dirname(at)) {
    if (!NAMES.has(basename(at))) continue;
    const holders = [dirname(at), real(dirname(at))];
    if (roots.some((root) => holders.some((holder) => isWithin(holder, root)))) return true;
  }
  return false;
}

/**
 * Every system's own temporary folder counts as above too, wherever the run's is: a test that looks
 * there fails on each machine or on none.
 */
const SHARED = process.platform === "win32" ? [] : ["/tmp/a-test"];

/** From now on nothing of an instruction file above `folder` is found, and each look is kept. */
export function keepBelow(folder: string): { looks: string[]; restore: () => void } {
  const roots = [folder, real(folder), ...SHARED];
  const looks: string[] = [];
  const refused = (given: unknown): string | undefined => {
    if (typeof given !== "string" && !(given instanceof URL)) return undefined;
    const path = resolve(typeof given === "string" ? given : fileURLToPath(given));
    if (!isAbove(roots, path)) return undefined;
    looks.push(path);
    return path;
  };
  const undo: (() => void)[] = [];
  /** Has each of these calls answer with `absent` for such a path, and as before for any other. */
  const replace = (
    from: unknown,
    names: readonly string[],
    absent: (name: string, missing: Error, options: unknown) => unknown,
  ) => {
    const calls = from as Record<string, Call>;
    for (const name of names) {
      const call = calls[name]!;
      calls[name] = (given, ...rest) => {
        const path = refused(given);
        if (path === undefined) return call(given, ...rest);
        const missing = new Error(`ENOENT: no such file or directory, ${name} '${path}'`);
        return absent(name, Object.assign(missing, { code: "ENOENT" }), rest[0]);
      };
      undo.push(() => {
        calls[name] = call;
      });
    }
  };
  replace(promises, ASYNC, (_name, missing) => Promise.reject(missing));
  replace(fs, SYNC, (name, missing, options) => {
    if (name === "existsSync") return false;
    if ((options as { throwIfNoEntry?: boolean } | undefined)?.throwIfNoEntry === false)
      return undefined;
    throw missing;
  });
  syncBuiltinESMExports();
  return {
    looks,
    restore: () => {
      for (const each of undo) each();
      syncBuiltinESMExports();
    },
  };
}

/**
 * For a test of a search with no home to end at, as of a folder that lies in none or of a session
 * kept to its bot's folder: the folders above the temporary one hold nothing.
 */
export const nothingAbove = (): void => onTestFinished(keepBelow(tmpdir()).restore);

/** Why a test that made these looks fails. */
export const looksMessage = (looks: readonly string[]): string =>
  [
    "This test looked for instruction files above its temporary folder:",
    ...[...new Set(looks)].map((path) => `  ${path}`),
    "They may be the person's own. Give the session a home that holds its bot's folder, as `OWN` and `bot` do (packages/agents/test/claude/harness.ts).",
  ].join("\n");

const { looks, restore } = keepBelow(tmpdir());
const check = () => {
  const made = looks.splice(0);
  if (made.length > 0) throw new Error(looksMessage(made));
};
afterEach(check);
afterAll(() => {
  restore();
  check();
});

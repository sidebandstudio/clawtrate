// What `clean-runner.ts` holds an installer's three streams to. It starts nothing itself, so a test
// can read it on any computer.
import type { SpawnOptions } from "node:child_process";
import { fstatSync } from "node:fs";

/**
 * Why `stdio` isn't what an installer may be given, or undefined when it is: no input, and one
 * file for both outputs that only its person can open, with its name already gone, and that none of
 * `own`, the engine's own streams, is. A terminal or a pipe is never a file. Asked as the installer
 * starts: the engine closes that file at its end.
 */
export function streamsRefused(
  stdio: SpawnOptions["stdio"],
  own: readonly number[] = [0, 1, 2],
): string | undefined {
  if (!Array.isArray(stdio) || stdio.length !== 3) return "not three streams of its own";
  const [input, output, errors] = stdio;
  if (input !== "ignore") return "an input";
  if (typeof output !== "number" || errors !== output) return "outputs that aren't one open file";
  const file = fstatSync(output);
  if (!file.isFile()) return "an output that is no file";
  if (own.some((each) => each === output || same(fstatSync(each), file)))
    return "a stream of the engine's";
  if (file.nlink !== 0) return "an output file with a name";
  if ((file.mode & 0o777) !== 0o600) return "an output file others can open";
  return undefined;
}

const same = (a: { dev: number; ino: number }, b: { dev: number; ino: number }): boolean =>
  a.dev === b.dev && a.ino === b.ino;

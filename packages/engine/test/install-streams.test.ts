import { spawn } from "node:child_process";
import { closeSync, openSync, readSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { streamsRefused } from "../proofs/install-streams.ts";
import { outputOf } from "../src/agents/install.ts";
import { setUpStarter } from "../src/agents/setup.ts";
import { tempDir } from "../../../test/temp-dir.ts";

// `clean-runner.ts` installs real programs and runs only on GitHub's own runner. Here `/bin/sh`
// stands in for an installer, and made-up streams for what it must never be given.

/** An open file at `path`, closed when the test ends; with `gone`, its name is removed. */
function open(path: string, mode = 0o600, gone = true): number {
  const fd = openSync(path, "ax+", mode);
  onTestFinished(() => closeSync(fd));
  if (gone) unlinkSync(path);
  return fd;
}

describe("the streams the install proof lets an installer have", () => {
  it("#6602: an installer the engine starts has no input, one private file for its output, and no terminal", async () => {
    const script = join(tempDir("attempt-"), "install.sh");
    writeFileSync(
      script,
      'for n in 0 1 2; do [ -t $n ] && echo "terminal $n"; done; read -r line || echo no input; echo error >&2\n',
    );
    const output = outputOf(script)!;
    onTestFinished(() => closeSync(output));
    const seen: (string | undefined)[] = [];
    const watched = ((command: string, args: string[], options: Parameters<typeof spawn>[2]) => {
      seen.push(streamsRefused(options.stdio));
      return spawn(command, args, options);
    }) as unknown as typeof spawn;
    const launch = { command: "/bin/sh", args: [script], cwd: dirname(script), env: {} };
    expect(await setUpStarter(watched)(launch, output).exited).toMatchObject({ code: 0 });
    expect(seen).toEqual([undefined]);
    const said = Buffer.alloc(100);
    const length = readSync(output, said, 0, said.length, 0);
    expect(said.toString("utf8", 0, length)).toBe("no input\nerror\n");
  });

  it("#6602: any other stream is refused, each for its own reason", () => {
    const folder = tempDir("streams-");
    const file = open(join(folder, "output"));
    const other = open(join(folder, "other"));
    const device = openSync("/dev/null", "r+");
    onTestFinished(() => closeSync(device));
    expect(streamsRefused(["ignore", file, file])).toBeUndefined();
    const refused: [Parameters<typeof streamsRefused>[0], string][] = [
      ["ignore", "not three streams of its own"],
      ["inherit", "not three streams of its own"],
      [["ignore", file, file, "ipc"], "not three streams of its own"],
      [["pipe", file, file], "an input"],
      [["inherit", file, file], "an input"],
      [[file, file, file], "an input"],
      [["ignore", "ignore", "ignore"], "outputs that aren't one open file"],
      [["ignore", "pipe", "pipe"], "outputs that aren't one open file"],
      [["ignore", "inherit", "inherit"], "outputs that aren't one open file"],
      [["ignore", file, other], "outputs that aren't one open file"],
      [["ignore", file, "inherit"], "outputs that aren't one open file"],
      [["ignore", device, device], "an output that is no file"],
    ];
    for (const [stdio, why] of refused) expect(streamsRefused(stdio)).toBe(why);
    const named = open(join(folder, "named"), 0o600, false);
    expect(streamsRefused(["ignore", named, named])).toBe("an output file with a name");
    const shared = open(join(folder, "shared"), 0o644);
    expect(streamsRefused(["ignore", shared, shared])).toBe("an output file others can open");
    // The engine's own, by its number, and by the file when another number is open on it.
    expect(streamsRefused(["ignore", file, file], [file])).toBe("a stream of the engine's");
    const path = join(folder, "log");
    const log = open(path, 0o600, false);
    const again = openSync(path, "r+");
    onTestFinished(() => closeSync(again));
    unlinkSync(path);
    expect(streamsRefused(["ignore", again, again], [log])).toBe("a stream of the engine's");
  });
});

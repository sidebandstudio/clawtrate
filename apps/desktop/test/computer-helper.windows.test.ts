import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import {
  buildComputerHelper,
  checkComputerHelper,
  COMPILE,
  compileWindows,
  readImage,
} from "../packaging/windows/computer-helper.ts";
import { tempDir } from "../../../test/temp-dir.ts";

// The Windows computer helper (#2880), built with the Microsoft compiler on the runner. None of
// these cases sends input. The helper is never told which processes are Clawtrate's, so every
// place input could land is unknown, and every send also names a display that can't be current:
// each is refused before SendInput.
describe.runIf(process.platform === "win32")("the Windows computer helper", () => {
  const TOKEN = "0123456789abcdef0123456789abcdef";
  const NO_DISPLAY = "5000 4294967295 1 1 1";
  let helper: string;
  let rules: string;

  beforeAll(() => {
    const folder = tempDir("computer-helper-");
    helper = join(folder, "computer-helper.exe");
    rules = join(folder, "computer-helper-rules.exe");
    buildComputerHelper(helper);
    compileWindows(
      join(import.meta.dirname, "windows/computer-helper-rules.c"),
      rules,
      COMPILE,
      [],
    );
  }, 300_000);

  /** The helper on pipes, asked one line at a time. */
  function start() {
    const child = spawn(helper, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
    onTestFinished(async () => {
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await closed;
    });

    const lines: string[] = [];
    let errors = "";
    let waiting: PromiseWithResolvers<string> | undefined;
    let failure: Error | undefined;
    function fail(error: Error) {
      failure ??= error;
      waiting?.reject(error);
    }
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stderr.on("error", fail);
    child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    const output = createInterface({ input: child.stdout });
    output.on("error", fail);
    output.on("line", (line) => {
      if (waiting) waiting.resolve(line);
      else lines.push(line);
      waiting = undefined;
    });
    output.once("close", () => waiting?.reject(new Error("helper closed before answering")));

    async function ask(line: string) {
      if (failure) throw failure;
      if (!child.stdout.readable) throw new Error("helper output already closed");
      const answer = Promise.withResolvers<string>();
      waiting = answer;
      const timer = setTimeout(
        () => answer.reject(new Error(`no answer to ${line.split(" ")[0]}`)),
        10_000,
      );
      try {
        child.stdin.write(line + "\n");
        return await answer.promise;
      } finally {
        clearTimeout(timer);
      }
    }

    async function finish() {
      const code = await closed;
      if (failure) throw failure;
      return code;
    }
    return { child, ask, finish, lines, errors: () => errors };
  }

  it("#2880: the computer helper builds with every protection the build asks for", () => {
    const bytes = readFileSync(helper);
    expect(readImage(bytes).machine).toBe(0x8664);
    expect(checkComputerHelper(bytes)).toEqual([]);
  });

  it("#2880: the computer helper's rules hold under the Microsoft compiler", () => {
    const run = spawnSync(rules, [], { encoding: "utf8", timeout: 120_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  }, 150_000);

  it("#2880: the computer helper answers and refuses on the runner, and sends no input", async () => {
    const { ask, child, finish, lines, errors } = start();
    expect(await ask("check")).toMatch(
      /^(ready \d+ [1-9]\d* [1-9]\d* [1-9]\d*|service|locked|dialog|display|unknown)$/,
    );
    expect(await ask("use")).toMatch(/^use (\d+ \d+|unknown)$/);
    expect(await ask("land keyboard")).toBe("land unknown");
    expect(await ask("land 1 1")).toBe("land unknown");
    expect(await ask("mark")).toBe("marked");
    const send = (token: string, generation: number) =>
      `send ${token} ${generation} ${NO_DISPLAY} key 65`;
    expect(await ask(send(TOKEN, 1))).toBe("refused cancelled"); // nothing armed yet
    expect(await ask(`arm ${TOKEN} 5`)).toBe("armed");
    expect(await ask(send("f".repeat(32), 5))).toBe("refused token");
    expect(await ask(send(TOKEN, 4))).toBe("refused token");
    // Armed and current, it is still refused, by the desktop, the session or the display.
    expect(await ask(send(TOKEN, 5))).toMatch(/^refused (service|session|locked|dialog|display)$/);
    expect(await ask(`send ${TOKEN} 5 ${NO_DISPLAY} click 0 0 left 1`)).toMatch(
      /^refused (service|session|locked|dialog|display)$/,
    );
    expect(await ask("cancel")).toBe("cancelled");
    expect(await ask(send(TOKEN, 5))).toBe("refused cancelled");
    // An arm must name a newer generation. Anything else ends the helper, unanswered.
    child.stdin.write(`arm ${TOKEN} 5\n`);
    expect(await finish()).toBe(3);
    expect(lines).toEqual([]);
    expect(errors()).toBe("");
  }, 60_000);

  it("#2880: the computer helper exits at the end of input and at any line it doesn't expect, and sends no input", async () => {
    const cases: [string, number][] = [
      ["", 0],
      ["check\n", 0],
      ["bogus\n", 2],
      ["check\r\n", 2],
      ["check \n", 2],
      ["a".repeat(8449), 2],
      [`send ${TOKEN} 1 ${NO_DISPLAY} key 1\n`, 2],
      [`arm ${TOKEN} 2\narm ${TOKEN} 1\n`, 3],
    ];
    for (const [input, code] of cases) {
      const { child, finish, errors } = start();
      child.stdin.end(input);
      expect(await finish(), JSON.stringify(input.slice(0, 40))).toBe(code);
      expect(errors()).toBe("");
    }
  }, 120_000);
});

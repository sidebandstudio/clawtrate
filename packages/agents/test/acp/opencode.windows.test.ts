// OpenCode as npm installs it, on a real Windows disk (#3024): npm's own `opencode.cmd`, and Node
// itself under the program's name, where a script loaded before anything else runs a made-up
// OpenCode in it. No real OpenCode, npm or account is there. Every case runs on Windows, and none
// anywhere else; finding it on made-up files is checked in ../windows-find.test.ts.
import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, onTestFailed, onTestFinished, vi } from "vitest";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { findAcpProgram } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { CANCEL_WAIT_MS } from "../../src/acp/session.ts";
import { spawnCodex } from "../../src/codex/transport.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import { npmLauncher } from "../windows-installs.ts";
import { Heard, ManualClock, numbersIn, running } from "./scripted.ts";

const FAKE = fileURLToPath(new URL("./fake-opencode.mjs", import.meta.url));
/** A hosted runner can stand still for some seconds, and each case starts programs. */
const CASE_MS = 60_000;

/**
 * What the stand-in runs before anything else: it writes down how it was started, then is the
 * made-up OpenCode. Node takes its first argument for a script's name, so that is put back, and it
 * never gets to look for that script. With `STAND_IN_STAYS` it doesn't end when its input closes,
 * so only ending the program itself ends it.
 */
const PRELOAD = `
import { appendFileSync } from "node:fs";
import { basename } from "node:path";
const [node, first, ...rest] = process.argv;
const { pid, ppid, env } = process;
appendFileSync(env.STAND_IN_LOG, JSON.stringify({ pid, ppid, profile: env.STAND_IN_PROFILE }) + "\\n");
process.argv = [node, "opencode", basename(first), ...rest];
if (env.STAND_IN_STAYS) setInterval(() => {}, 60_000);
await import(env.STAND_IN_OPENCODE);
await new Promise(() => {});
`;

/**
 * Starts programs as the app does, and writes down what became of each: its command, its exit, a
 * start that failed and its error output. A case that fails prints that.
 */
function watched(): typeof spawn {
  const began = performance.now();
  const seen: string[] = [];
  const note = (what: string) => seen.push(`${Math.round(performance.now() - began)} ms: ${what}`);
  onTestFailed(() => console.error(["What became of OpenCode:", ...seen].join("\n")));
  return ((command: string, args: string[], options: object) => {
    note(`starts ${[command, ...args].join(" ")}`);
    // Its error output is read here; the app itself lets it go.
    const child = spawn(command, args, { ...options, stdio: "pipe" });
    child.on("error", (error) => note(`could not be started or ended: ${error.message}`));
    child.on("exit", (code, signal) => note(`exited with ${code ?? signal}`));
    child.stderr.on("data", (chunk) => note(`error output: ${chunk}`));
    return child;
  }) as typeof spawn;
}

type Start = { pid: number; ppid: number; profile?: string };

/** npm's folder of global programs with OpenCode in it, a bot's folder, and what a session gets. */
function installed() {
  const root = realpathSync.native(tempDir("win-opencode-"));
  const npm = join(root, "Zoë & Ünal", "AppData", "Roaming", "npm");
  const program = join(npm, "node_modules", "opencode-ai", "bin", "opencode.exe");
  const launcher = join(npm, "opencode.cmd");
  mkdirSync(dirname(program), { recursive: true });
  try {
    linkSync(process.execPath, program);
  } catch {
    copyFileSync(process.execPath, program);
  }
  writeFileSync(launcher, npmLauncher("node_modules\\opencode-ai\\bin\\opencode.exe"));
  const preload = join(root, "preload.mjs");
  writeFileSync(preload, PRELOAD);
  const bot = join(root, "bot");
  mkdirSync(bot);
  const log = join(root, "starts.jsonl");
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const env = {
    Path: `${join(system, "System32")};${npm}`,
    SystemRoot: system,
    ComSpec: join(system, "System32", "cmd.exe"),
    NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
    STAND_IN_LOG: log,
    STAND_IN_OPENCODE: pathToFileURL(FAKE).href,
    FAKE_COMMANDS: join(root, "commands"),
  };
  const starts = (): Start[] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Start)
      : [];
  /** The command a turn runs, and the program that command started. */
  const commands = () => numbersIn(env.FAKE_COMMANDS);
  // Only the stand-ins this test started, by their own ids, before their folder goes.
  onTestFinished(async () => {
    for (const pid of [...starts().map((start) => start.pid), ...commands()]) {
      if (running(pid)) process.kill(pid);
      await vi.waitFor(() => expect(running(pid)).toBe(false), 10_000);
    }
  });
  const spawning = watched();
  const open = async (more: Record<string, string>, clock?: ManualClock) => {
    // The adapter looks for no program when a test gives it a `start`: this is the one it finds in
    // the app. With a `start` it also isn't asked for its version, which Node would answer with
    // its own.
    const programPath = await findAcpProgram(OPENCODE, env);
    if (programPath === undefined) throw new Error("The made-up OpenCode was not found");
    const adapter = new AcpAdapter({
      agent: OPENCODE,
      version: "1",
      programPath,
      start: (launch) => spawnCodex(launch, spawning),
      ...(clock && { clock }),
    });
    const session = await adapter.openSession({
      cwd: bot,
      instructions: "",
      env: { ...env, ...more },
      model: "local/small",
    });
    onTestFinished(() => session.close());
    return { session, heard: new Heard(session) };
  };
  return { program, launcher, bot, env, starts, commands, open };
}

describe.runIf(process.platform === "win32")(
  "#3024: OpenCode from npm on Windows' own disk",
  () => {
    it(
      "#3024: closing a bot's session ends OpenCode itself, and the bot's folder can go at once",
      async () => {
        const { program, bot, env, starts, open } = installed();
        expect(await findAcpProgram(OPENCODE, env)).toBe(realpathSync.native(program));
        const { session, heard } = await open({ STAND_IN_STAYS: "1" });
        await session.startTurn({ turnId: "t1", text: "hi", files: [] });
        expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
        // Started by this process, with nothing between.
        expect(starts()).toEqual([{ pid: expect.any(Number), ppid: process.pid }]);
        await session.close();
        expect(running(starts()[0]!.pid)).toBe(false);
        // Windows removes no folder a running program is in. It tries for a second, as a virus
        // scanner can be looking at it.
        rmSync(bot, { recursive: true, maxRetries: 4, retryDelay: 100 });
        expect(existsSync(bot)).toBe(false);
      },
      CASE_MS,
    );

    it(
      "#3024: a Stop that OpenCode never answers ends OpenCode itself",
      async () => {
        const { starts, open } = installed();
        const clock = new ManualClock();
        const { session, heard } = await open({ STAND_IN_STAYS: "1", FAKE_DEAF: "1" }, clock);
        await session.startTurn({ turnId: "t1", text: "used up until", files: [] });
        const stopping = session.interruptTurn();
        clock.pass(CANCEL_WAIT_MS);
        await stopping;
        expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
        // The session is closing by itself: this waits for the same end.
        await session.close();
        expect(running(starts()[0]!.pid)).toBe(false);
      },
      CASE_MS,
    );

    it.each([
      ["gets the time to end its command, and leaves by itself", {}],
      ["that hears nothing is ended with its command", { FAKE_DEAF: "1", STAND_IN_STAYS: "1" }],
    ])(
      "#3024: closing in the middle of a command: an OpenCode %s",
      async (_, more) => {
        const { starts, commands, open } = installed();
        // On this clock the close waits for the program's end, however slow the computer is.
        const { session } = await open(more, new ManualClock());
        await session.startTurn({ turnId: "t1", text: "runs a command", files: [] });
        await vi.waitFor(() => expect(commands()).toHaveLength(2), 20_000);
        await session.close();
        expect(running(starts()[0]!.pid)).toBe(false);
        await vi.waitFor(() => expect(commands().filter(running)).toEqual([]), 5_000);
      },
      CASE_MS,
    );

    it(
      "#3024: a launcher of the person's own still starts OpenCode its way",
      async () => {
        const { launcher, env, starts, open } = installed();
        // By its own folder, as cmd.exe doesn't read a launcher's text as UTF-8.
        const starting = '"%~dp0node_modules\\opencode-ai\\bin\\opencode.exe" %*';
        const text = ["@echo off", "set STAND_IN_PROFILE=work", starting, ""].join("\r\n");
        writeFileSync(launcher, text);
        expect((await findAcpProgram(OPENCODE, env))?.toLowerCase()).toBe(launcher.toLowerCase());
        const { session, heard } = await open({});
        await session.startTurn({ turnId: "t1", text: "hi", files: [] });
        expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
        expect(starts()).toMatchObject([{ profile: "work" }]);
        expect(starts()[0]!.ppid).not.toBe(process.pid);
      },
      CASE_MS,
    );
  },
);

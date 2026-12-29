// The look for Codex on Windows ends when what it is for ends, and is made once (#5623). The files
// are made up, a folder that never answers too, so nothing here finds or starts a real Codex.
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodexAdapter } from "../../src/index.ts";
import { CODEX_FIND_MS, CODEX_NOT_INSTALLED, type CodexHost } from "../../src/codex/launch.ts";
import type { ProgramCall, StartProgram } from "../../src/name.ts";

/** A share that is gone: no read of it ever ends. */
const GONE = "\\\\server\\tools";
const FOLDER = "D:\\Tools\\Codex";
const PROGRAM = `${FOLDER}\\codex.exe`;

/** A made-up Windows computer with Codex in `FOLDER`, and each path a look asked it for. */
function computer() {
  const asked: string[] = [];
  /** Lets each read that waits, and each after it, answer. */
  const answer = Promise.withResolvers<void>();
  const read = async <T>(path: string, found: T, none: T): Promise<T> => {
    asked.push(path);
    if (path.startsWith(GONE)) await answer.promise;
    return path === PROGRAM ? found : none;
  };
  const host: CodexHost = {
    platform: "win32",
    arch: "x64",
    files: {
      isFile: (path) => read(path, true, false),
      real: (path) => read<string | undefined>(path, path, undefined),
      head: (path) => read<Uint8Array | undefined>(path, undefined, undefined),
    },
  };
  return { host, asked, answer: () => answer.resolve() };
}

/**
 * Codex on that computer, its one-call programs stood in for by `startProgram`. `servers` keeps the
 * program of each `codex app-server`, which never starts here.
 */
function codexOn(
  host: CodexHost,
  startProgram: StartProgram = () => expect.fail("a program was started"),
  servers: string[] = [],
) {
  const start = ({ command }: { command: string }): never => {
    servers.push(command);
    throw new Error("no program starts here");
  };
  return new CodexAdapter({ version: "0.0.0", host, start, startProgram });
}

const env = { Path: `${GONE};${FOLDER}` };
const session = { cwd: "D:\\bots\\ada", instructions: "", env };
const naming = { cwd: "D:\\bots\\ada", env, text: "Person: why does login fail?" };
const asking = { cwd: "D:\\empty", env, prompt: "What color?", model: "m" };

/** How `work` ends, or `waiting` when it hasn't in a second. */
const endOf = (work: Promise<unknown>) => {
  const { promise, resolve } = Promise.withResolvers<string>();
  const timer = setTimeout(resolve, 1_000, "waiting");
  const ended = work.then(
    () => "gave an answer",
    () => "rejected",
  );
  return Promise.race([ended, promise]).finally(() => clearTimeout(timer));
};

afterEach(() => vi.useRealTimers());

describe("#5623: the look for Codex ends with what it is for", () => {
  it.each([
    [
      "a turn's session",
      (codex: CodexAdapter, signal: AbortSignal) => codex.openSession({ ...session, signal }),
    ],
    [
      "a task's name",
      (codex: CodexAdapter, signal: AbortSignal) => codex.nameTask({ ...naming, signal }),
    ],
    [
      "a question",
      (codex: CodexAdapter, signal: AbortSignal) => codex.askOnce({ ...asking, signal }),
    ],
    [
      "a picture",
      (codex: CodexAdapter, signal: AbortSignal) => codex.illustrate({ ...asking, signal }),
    ],
    [
      "a sign-in",
      (codex: CodexAdapter, signal: AbortSignal) =>
        codex.signInLaunch({ cwd: "D:\\engine", env, signal }),
    ],
  ])("#5623: Stop ends %s that waits for a folder that never answers", async (_, begin) => {
    const { host, asked, answer } = computer();
    const stop = new AbortController();
    const work = begin(codexOn(host), stop.signal);
    work.catch(() => {});
    await vi.waitFor(() => expect(asked).toEqual([`${GONE}\\codex.exe`]));
    stop.abort();
    expect(await endOf(work)).toBe("rejected");
    // The folder answers after all: nothing more is read for a look nobody waits for.
    answer();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked.filter((path) => path.startsWith(FOLDER))).toEqual([]);
  });

  it("#5623: a deadline ends a name, a question and a picture that wait for a folder that never answers", async () => {
    const { host } = computer();
    const codex = codexOn(host);
    for (const work of [
      codex.nameTask({ ...naming, deadlineMs: 20 }),
      codex.askOnce({ ...asking, deadlineMs: 20 }),
      codex.illustrate({ ...asking, deadlineMs: 20 }),
    ])
      expect(await endOf(work)).toBe("rejected");
  });

  it("#5623: nothing is read for a turn stopped before the look", async () => {
    const { host, asked } = computer();
    const opened = codexOn(host).openSession({ ...session, signal: AbortSignal.abort() });
    expect(await endOf(opened)).toBe("rejected");
    expect(asked).toEqual([]);
  });

  it("#5623: a look at Codex cut short doesn't say that Codex isn't there", async () => {
    const { host, asked } = computer();
    const cut = new AbortController();
    const looked = codexOn(host).look({ cwd: "D:\\engine", env, signal: cut.signal });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    cut.abort();
    expect(await looked).toEqual({ found: true, couldNotLook: true });
  });

  it("#5623: a sign-in with a code gives the look its own deadline, and says that it passed", async () => {
    vi.useFakeTimers();
    const { host } = computer();
    const input = { cwd: "D:\\engine", env, signal: new AbortController().signal };
    const late = codexOn(host).deviceSignIn(input);
    let settled = false;
    void late.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(CODEX_FIND_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await late).toEqual({ failed: "find-late" });
    // A Stop meanwhile is not a deadline that passed.
    const stop = new AbortController();
    const stopped = codexOn(host).deviceSignIn({ ...input, signal: stop.signal });
    stop.abort();
    expect(await stopped).toEqual({ failed: "could-not-start" });
  });
});

describe("#5623: Codex is looked for once", () => {
  /** What Codex's `mcp` commands say, with every call kept: one server, with a tool of its own. */
  function programs() {
    const calls: ProgramCall[] = [];
    const start: StartProgram = (call) => {
      calls.push(call);
      const stdout = call.args.includes("get")
        ? JSON.stringify({ enabled_tools: ["read", "send"], disabled_tools: [] })
        : JSON.stringify([{ name: "mail", enabled: true }]);
      return { ended: Promise.resolve({ code: 0, stdout }), stop: () => {} };
    };
    return { calls, start };
  }

  it.each([
    [
      "a turn's session with a rule about a tool",
      4,
      (codex: CodexAdapter) =>
        codex.openSession({ ...session, rules: { deny: ["mcp__mail__send"] } }),
    ],
    ["a task's name", 2, (codex: CodexAdapter) => codex.nameTask(naming)],
    ["a question", 2, (codex: CodexAdapter) => codex.askOnce(asking)],
    ["a picture", 2, (codex: CodexAdapter) => codex.illustrate(asking)],
  ])(
    "#5623: %s starts the program it found each time, with no second look",
    async (_, starts, begin) => {
      const { host, asked, answer } = computer();
      answer();
      const { calls, start } = programs();
      const servers: string[] = [];
      await begin(codexOn(host, start, servers)).catch(() => {});
      const started = [...calls.map(({ command }) => command), ...servers];
      expect(started).toEqual(Array(starts).fill(PROGRAM));
      expect(asked.filter((path) => path === PROGRAM)).toHaveLength(1);
    },
  );

  it("#5623: a name and a question asked where Codex isn't start nothing", async () => {
    const { host, answer } = computer();
    answer();
    const { calls, start } = programs();
    const codex = codexOn(host, start);
    const nowhere = { Path: "D:\\Nothing" };
    await expect(codex.nameTask({ ...naming, env: nowhere })).rejects.toThrow(CODEX_NOT_INSTALLED);
    await expect(codex.askOnce({ ...asking, env: nowhere })).rejects.toThrow(CODEX_NOT_INSTALLED);
    expect(calls).toEqual([]);
  });
});

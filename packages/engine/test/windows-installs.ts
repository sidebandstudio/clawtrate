// A made-up Windows computer for the tests of an install there: neither agent is on it until a test
// says so, and its programs are stand-ins that end when a test says. No program is started.
import { existsSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import {
  ClaudeAdapter,
  CodexAdapter,
  type AgentAdapter,
  type ProgramLaunch,
} from "@clawtrate/agents";
import { expect, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { InstallerGet } from "../src/agents/install.ts";
import type { WindowsInstalls } from "../src/agents/install-windows.ts";
import { createAgentWork, type SetUpEnd } from "../src/agents/setup.ts";
import { subscriptionDeciders } from "../src/subscriptions/record.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

export const POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
export const ICACLS = "C:\\Windows\\System32\\icacls.exe";
const ENV = {
  Path: "C:\\Windows\\System32",
  SystemRoot: "C:\\Windows",
  USERPROFILE: "C:\\Users\\Ada",
  LOCALAPPDATA: "C:\\Users\\Ada\\AppData\\Local",
  ENGINE_MARKER: "from-the-engine",
};

/** A program that was started: what with, and its end, by a test or by the engine (`ended`). */
export interface Started {
  readonly launch: ProgramLaunch;
  exit(code: number): void;
  /** The system wouldn't start it. */
  refuse(): void;
  ended: number;
  /** Of one the engine talks with: prints a line, and what it was written. */
  print(line: string): void;
  readonly written: string[];
}

export function windowsComputer({
  installs,
  get,
  without = [],
  home = realpathSync(tempDir("person-")),
  cwd = mkdtempSync(join(home, "engine-")),
  isPlain = () => true,
}: {
  installs?: WindowsInstalls;
  get?: InstallerGet;
  /** The programs that can't be run. */
  without?: readonly string[];
  /** The person's folder and the engine's in it, as an engine before left them. */
  home?: string;
  cwd?: string;
  isPlain?: (path: string) => boolean;
}) {
  const there = new Set<string>();
  const started: Started[] = [];
  /** How Windows closes a folder: 0 is well; undefined, and it takes until a test ends it. */
  const computer = {
    closes: 0 as number | undefined,
    /** Whether a program ends when it is told to; what a look waits for, and what it finds then. */
    ends: true,
    look: undefined as Promise<void> | undefined,
    /** Each program asked for: whether it is there and can be run. */
    asked: [] as string[],
  };
  const start = (
    launch: ProgramLaunch,
    pick: (line: string) => string | undefined = () => undefined,
  ) => {
    const end = Promise.withResolvers<SetUpEnd>();
    const said = Promise.withResolvers<string | undefined>();
    const child: Started = {
      ...{ launch, ended: 0, written: [] },
      exit: (code) => end.resolve({ code, signal: null, started: true }),
      refuse: () => end.resolve({ code: null, signal: null, started: false }),
      print(line) {
        const picked = pick(line);
        if (picked !== undefined) said.resolve(picked);
      },
    };
    started.push(child);
    void end.promise.then(() => said.resolve(undefined));
    if (launch.command === ICACLS && computer.closes !== undefined) child.exit(computer.closes);
    return {
      exited: end.promise,
      async end() {
        child.ended += 1;
        if (computer.ends) end.resolve({ code: null, signal: "SIGTERM", started: true });
      },
      address: said.promise,
      write: (text: string) => child.written.push(text) === 1,
    };
  };
  const agent = (kind: "claude" | "codex"): AgentAdapter => {
    const real = kind === "claude" ? new ClaudeAdapter() : new CodexAdapter({ version: "0.0.0" });
    return {
      kind,
      capabilities: () => real.capabilities(),
      openSession: () => Promise.reject(new Error("No test here runs a turn.")),
      async look() {
        // What it finds is what is there as it begins.
        const found = there.has(kind);
        await computer.look;
        return found ? { found, signedIn: false } : { found };
      },
    };
  };
  const clock = manualClock();
  const record = testRecord(recordPath(), { deciders: subscriptionDeciders({ engineHome: cwd }) });
  const work = createAgentWork({
    ...{ record, env: ENV, cwd, clock },
    agents: new Map([
      ["claude", agent("claude")],
      ["codex", agent("codex")],
    ]),
    setUp: {
      ...{ start: (launch) => start(launch), startAway: start, platform: "win32", home },
      isPlain,
      canRun(program) {
        computer.asked.push(program);
        return !without.includes(program);
      },
      windows: { find: async () => undefined, realpath: async (path) => path },
      ...(installs && { windowsInstalls: installs }),
      ...(get && { fetch: get }),
    },
  });
  onTestFinished(() => work.close());
  const root = join(cwd, "installs");
  return {
    ...{ work, clock, computer, started, there, cwd, home },
    install: async (agent: string) => {
      const answer = await work.callers["agent.install"]!({ agent }, new AbortController().signal);
      return "value" in answer ? answer.value : answer;
    },
    row: (agent: string) => work.list().find((each) => each.agent === agent)!,
    /** What installs left on the disk. */
    left: () => (existsSync(root) ? readdirSync(root) : []),
    /** The program `command`, by its path or its file's name, once the engine has started it. */
    begun: (command: string) =>
      vi.waitFor(() => {
        const found = started.findLast(({ launch }) =>
          [launch.command, basename(launch.command)].includes(command),
        );
        expect(found, command).toBeDefined();
        return found!;
      }),
  };
}

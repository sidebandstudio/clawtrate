// A made-up Windows computer for the tests of an install there: neither agent is on it until a test
// says so, and its programs are stand-ins that end when a test says. No program is started.
import { existsSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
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
import { JOB_EMPTY } from "../src/agents/install-windows-check.ts";
import type { WindowsInstalls } from "../src/agents/install-windows.ts";
import { createAgentWork, type SetUpEnd } from "../src/agents/setup.ts";
import { subscriptionDeciders } from "../src/subscriptions/record.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

export const POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
export const ICACLS = "C:\\Windows\\System32\\icacls.exe";
/** A job as the first PowerShell names it. */
export const JOB = `Local\\Clawtrate-${"0A".repeat(16)}`;
const ENV = {
  Path: "C:\\Windows\\System32",
  SystemRoot: "C:\\Windows",
  USERPROFILE: "C:\\Users\\Ada",
  ENGINE_MARKER: "from-the-engine",
};

/** A program that was started: what with, and its end, by a test or by the engine (`ended`). */
export interface Started {
  readonly launch: ProgramLaunch;
  exit(code: number): void;
  /** Its process ends, and its output stays open: `exit` comes later. */
  leave(): void;
  /** The system wouldn't start it. */
  refuse(): void;
  ended: number;
  /** Of one the engine talks with: prints a line, and what it was written. */
  print(line: string): void;
  readonly written: string[];
}

/** What the PowerShell `started` does once its check of the installer has passed. */
export function passes({ launch }: Started) {
  const [, checked] = /\[IO\.File\]::WriteAllText\('([^']+)',''\)/u.exec(launch.args.at(-1)!)!;
  writeFileSync(checked!, "");
}

/**
 * What holds the installer's job. Asked to end it, it counts nothing in it at once, unless `counts` is
 * off: then a test says when and how it ends.
 */
export function madeUpJob() {
  const end = Promise.withResolvers<SetUpEnd>();
  const job = {
    ...{ counts: true, runs: true, written: [] as string[] },
    ...{ exited: end.promise, address: Promise.resolve(undefined) },
    end: vi.fn<() => Promise<void>>(async () => {}),
    isRunning: () => job.runs,
    write(text: string) {
      if (job.counts) job.exit(JOB_EMPTY);
      return job.written.push(text) === 1;
    },
    exit(code: number) {
      job.runs = false;
      end.resolve({ code, signal: null, started: true });
    },
  };
  return Object.assign(job, { name: JOB, holder: job });
}

/** The name of the file a start runs, whichever system's path it has. */
export const nameOf = ({ command }: ProgramLaunch): string =>
  basename(command.replaceAll("\\", "/"));

export function windowsComputer({
  installs,
  get,
  without = [],
  home = realpathSync(tempDir("person-")),
  local = join(home, "AppData", "Local"),
  isPlain = () => true,
  arch = "x64",
  emulates = false,
  engine: cwd = tempDir("engine-"),
  jobIs = "gone",
}: {
  installs?: WindowsInstalls;
  get?: InstallerGet;
  /** The programs that can't be run. */
  without?: readonly string[];
  /** The person's folder, as an engine before or beside this one uses it. */
  home?: string;
  /** Where Windows says that programs keep their local data. */
  local?: string;
  isPlain?: (path: string) => boolean;
  /** The processor the engine is built for, and whether Windows has its emulator for x64 programs. */
  arch?: string;
  emulates?: boolean;
  /** The engine's own folder, as the one before a restart left it. */
  engine?: string;
  /** What PowerShell says from the start to the question whether a job is still there. */
  jobIs?: string;
}) {
  const there = new Set<string>();
  const started: Started[] = [];
  /** How Windows closes a folder: 0 is well; undefined, and it takes until a test ends it. */
  const computer = {
    closes: 0 as number | undefined,
    /** What PowerShell says at once to the question before any download; undefined, and a test does. */
    may: undefined as string | undefined,
    /** What PowerShell says to the question whether a job is still there. */
    jobIs: jobIs as string | undefined,
    /** Whether it then counts nothing in the job at once when it is asked to end it. */
    counts: true,
    /** What a start throws at once, if anything, as Node does for some that Windows refuses. */
    refuses: undefined as ((launch: ProgramLaunch) => unknown) | undefined,
    /** The programs, by their files' names, that don't end when they are told to. */
    stubborn: [] as string[],
    /** What a look waits for; what it finds is what is there as it begins. And how many began. */
    look: undefined as Promise<void> | undefined,
    /** Claude Code's file is there, and Windows doesn't start it. */
    broken: false,
    looks: 0,
    /** Each program asked for: whether it is there and can be run. */
    asked: [] as string[],
  };
  const start = (
    launch: ProgramLaunch,
    pick: (line: string) => string | undefined = () => undefined,
  ) => {
    const refused = computer.refuses?.(launch);
    if (refused !== undefined) throw refused;
    const end = Promise.withResolvers<SetUpEnd>();
    const said = Promise.withResolvers<string | undefined>();
    let runs = true;
    void end.promise.then(() => (runs = false));
    const child: Started = {
      ...{ launch, ended: 0, written: [] },
      exit: (code) => end.resolve({ code, signal: null, started: true }),
      leave: () => void (runs = false),
      refuse: () => end.resolve({ code: null, signal: null, started: false }),
      print(line) {
        const picked = pick(line);
        if (picked !== undefined) said.resolve(picked);
      },
    };
    started.push(child);
    void end.promise.then(() => said.resolve(undefined));
    if (launch.command === ICACLS && computer.closes !== undefined) child.exit(computer.closes);
    const holds = launch.args.at(-1)?.includes("CreateJobObjectW") === true;
    if (computer.may !== undefined && holds) {
      child.print(computer.may);
      if (!computer.may.startsWith("can ")) child.exit(0);
    }
    if (launch.args.at(-1)?.includes("'gone'") && computer.jobIs !== undefined) {
      child.print(computer.jobIs);
      child.exit(0);
    }
    return {
      exited: end.promise,
      async end() {
        child.ended += 1;
        if (!computer.stubborn.includes(nameOf(launch)))
          end.resolve({ code: null, signal: "SIGTERM", started: true });
      },
      address: said.promise,
      isRunning: () => runs,
      write(text: string) {
        if (holds && computer.counts) child.exit(JOB_EMPTY);
        return child.written.push(text) === 1;
      },
    };
  };
  const agent = (kind: "claude" | "codex"): AgentAdapter => {
    const real = kind === "claude" ? new ClaudeAdapter() : new CodexAdapter({ version: "0.0.0" });
    return {
      kind,
      capabilities: () => real.capabilities(),
      openSession: () => Promise.reject(new Error("No test here runs a turn.")),
      async look() {
        if (kind === "claude") computer.looks += 1;
        const found = there.has(kind);
        await computer.look;
        if (kind === "claude" && computer.broken)
          return { found: false, launcherRefused: true, brokenCopy: "made up" };
        return found ? { found, signedIn: false } : { found };
      },
    };
  };
  const clock = manualClock();
  const record = testRecord(recordPath(), { deciders: subscriptionDeciders({ engineHome: cwd }) });
  const work = createAgentWork({
    ...{ record, env: { ...ENV, LOCALAPPDATA: local }, cwd, clock },
    agents: new Map([
      ["claude", agent("claude")],
      ["codex", agent("codex")],
    ]),
    setUp: {
      ...{ start: (launch) => start(launch), startAway: start, platform: "win32", home },
      ...{ isPlain, arch },
      canRun(program) {
        computer.asked.push(program);
        if (program.endsWith("xtajit64.dll")) return emulates;
        return !without.includes(program);
      },
      windows: { find: async () => undefined, realpath: async (path) => path },
      ...(installs && { windowsInstalls: installs }),
      ...(get && { fetch: get }),
    },
  });
  onTestFinished(() => work.close());
  const temp = join(local, "Temp");
  return {
    ...{ work, record, clock, computer, started, there, home, temp, engine: cwd },
    install: async (agent: string) => {
      const answer = await work.callers["agent.install"]!({ agent }, new AbortController().signal);
      return "value" in answer ? answer.value : answer;
    },
    row: (agent: string) => work.list().find((each) => each.agent === agent)!,
    /** What installs left on the disk. */
    left: () => (existsSync(temp) ? readdirSync(temp) : []),
    /** The program `command`, by its path or its file's name, once the engine has started it. */
    begun: (command: string) =>
      vi.waitFor(() => {
        const found = started.findLast(({ launch }) =>
          [launch.command, nameOf(launch)].includes(command),
        );
        expect(found, command).toBeDefined();
        return found!;
      }),
  };
}

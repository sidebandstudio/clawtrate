// An agent's sign-in started on a real Windows disk. No agent program runs: Node itself, linked
// under the program's name, stands in for it, and a script loaded before anything else writes down
// how it was started, then waits to be ended. Elsewhere these cases are skipped; the same rules
// are checked with a made-up computer in agents.test.ts and sign-in-away.test.ts.
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
  ClaudeAdapter,
  CodexAdapter,
  type AgentAdapter,
  type ProgramLaunch,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createAgentWork, spawnSetUpProgram } from "../src/agents/setup.ts";
import { sameWindowsProgram, THIS_WINDOWS } from "../src/agents/windows-sign-in.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const until = (check: () => void) => vi.waitFor(check, { timeout: 15_000, interval: 20 });

/** Node, under `name` in `folder`: linked where the disk allows it, else copied. */
function standIn(folder: string, name: string): string {
  const path = join(folder, name);
  try {
    linkSync(process.execPath, path);
  } catch {
    copyFileSync(process.execPath, path);
  }
  return path;
}

/** Whether the process `pid` still runs. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * What the stand-in writes down before anything else of it runs: its arguments, its own program,
 * whether each of its three streams is a terminal or a pipe, and its process id. Then it waits.
 */
const PROBE = `
const fs = require("node:fs");
const tty = require("node:tty");
const kind = (fd) => {
  try {
    const stat = fs.fstatSync(fd);
    return stat.isFIFO() ? "pipe" : stat.isSocket() ? "socket" : "other";
  } catch {
    return "none";
  }
};
fs.writeFileSync(process.env.PROBE_OUT, JSON.stringify({
  argv: process.argv.slice(1),
  program: process.execPath,
  terminals: [0, 1, 2].map((fd) => tty.isatty(fd)),
  streams: [0, 1, 2].map(kind),
  pid: process.pid,
}));
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);
`;

/** A made-up link, as Claude Code prints one beside opening its page. */
const LINK = "https://claude.com/cai/oauth/authorize?code=true&state=made-up-4f1b";
/** That, in place of the wait: it prints the link, then writes down the one line it is given. */
const PRINTS = `${PROBE.slice(0, PROBE.indexOf("Atomics.wait"))}
fs.writeSync(1, "Opening browser to sign in\\r\\n${LINK}\\r\\n");
const given = Buffer.alloc(200);
let size = 0;
while (!given.subarray(0, size).includes(10)) size += fs.readSync(0, given, size, 100);
fs.writeFileSync(process.env.PROBE_OUT + ".code", given.subarray(0, size));
${PROBE.slice(PROBE.indexOf("Atomics.wait"))}`;

/** An agent whose look finds it signed out; its sign-in's command is the real adapter's. */
function signedOut(kind: "claude" | "codex"): AgentAdapter {
  const real = kind === "claude" ? new ClaudeAdapter() : new CodexAdapter({ version: "0.0.0" });
  return {
    kind,
    capabilities: () => real.capabilities(),
    openSession: (input) => real.openSession(input),
    look: async () => ({ found: true, signedIn: false }),
    signInLaunch: (input) => real.signInLaunch(input),
  };
}

/** An engine on this computer whose agents' PATH is `folder`, its look done. */
async function engineWith(folder: string, start = spawnSetUpProgram, script = PROBE) {
  const scratch = realpathSync(tempDir("win-sign-in-"));
  const out = join(scratch, "probe.json");
  const probe = join(scratch, "probe.cjs");
  writeFileSync(probe, script);
  const env = {
    PATH: folder,
    SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
    // Inside quotes Node takes a backslash as an escape: forward slashes name the same file.
    NODE_OPTIONS: `--require "${probe.replaceAll("\\", "/")}"`,
    PROBE_OUT: out,
  };
  const launches: ProgramLaunch[] = [];
  const work = createAgentWork({
    record: testRecord(recordPath()),
    agents: new Map([
      ["claude", signedOut("claude")],
      ["codex", signedOut("codex")],
    ]),
    env,
    cwd: realpathSync(tempDir("win-engine-")),
    clock: manualClock(),
    setUp: {
      start: (launch, output) => {
        launches.push(launch);
        return start(launch, output);
      },
      platform: "win32",
      home: realpathSync(tempDir("win-person-")),
    },
  });
  const pids: number[] = [];
  // Before the folders go: Windows keeps a running program's file.
  onTestFinished(async () => {
    await work.close();
    for (const pid of pids) if (running(pid)) process.kill(pid);
  });
  const call = (kind: string, payload: Record<string, unknown>) =>
    work.callers[kind]!(payload, new AbortController().signal);
  const entry = (agent: string) => work.list().find((each) => each.agent === agent)!;
  /** What the started stand-in wrote down. */
  const probed = async () => {
    type Probed = {
      argv: string[];
      program: string;
      terminals: boolean[];
      streams: string[];
      pid: number;
    };
    // The file exists before its text is in it, so a read that comes too early is tried again.
    let read!: Probed;
    await until(() => {
      read = JSON.parse(readFileSync(out, "utf8")) as Probed;
    });
    pids.push(read.pid);
    return read;
  };
  await work.lookAll();
  return { work, call, entry, launches, probed, out };
}

describe.runIf(process.platform === "win32")("a sign-in on a Windows disk", () => {
  it("#2108: starts the claude.exe a session would find, directly, with no terminal, and Cancel ends it", async () => {
    const folder = realpathSync(tempDir("win-claude-"));
    const program = standIn(folder, "claude.exe");
    const { call, entry, launches, probed } = await engineWith(folder, spawnSetUpProgram, PRINTS);
    expect(entry("claude")).toMatchObject({ state: "not-signed-in", canSignIn: true });
    expect(await call("agent.sign-in", { agent: "claude" })).toMatchObject({
      value: { result: "started", id: expect.any(String) },
    });
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({ command: program, args: ["auth", "login"] });
    expect(launches[0]!.windowsVerbatimArguments).toBeUndefined();
    const seen = await probed();
    // Node names its first argument as a script: the program got `auth login` as it was given.
    expect(basename(seen.argv[0]!)).toBe("auth");
    expect(seen.argv.slice(1)).toEqual(["login"]);
    expect(realpathSync.native(seen.program)).toBe(realpathSync.native(program));
    expect(seen.terminals).toEqual([false, false, false]);
    expect(entry("claude").signingIn).toBe(true);
    expect(running(seen.pid)).toBe(true);
    expect(await call("agent.sign-in.stop", { agent: "claude" })).toEqual({
      value: { result: "stopped" },
    });
    await until(() => expect(running(seen.pid)).toBe(false));
    expect(entry("claude")).toMatchObject({ signingIn: false, lastSignIn: "not-finished" });
  });

  it("#8994: answers with the link that program prints, and the code it is given reaches it", async () => {
    const folder = realpathSync(tempDir("win-claude-"));
    standIn(folder, "claude.exe");
    const { call, probed, out } = await engineWith(folder, spawnSetUpProgram, PRINTS);
    const start = await call("agent.sign-in", { agent: "claude" });
    expect(start).toEqual({
      value: { result: "started", id: expect.any(String), link: LINK, takesCode: true },
    });
    await probed();
    const attempt = (start as { value: { id: string } }).value.id;
    const code = { agent: "claude", code: "made-up-code-73e1", attempt };
    expect(await call("agent.sign-in.code", code)).toEqual({ value: { result: "sent" } });
    await until(() => expect(readFileSync(`${out}.code`, "utf8")).toBe(`${code.code}\n`));
  });

  it("#2108: ends a sign-in's program when the engine closes", async () => {
    const folder = realpathSync(tempDir("win-claude-"));
    standIn(folder, "claude.exe");
    const { work, call, probed } = await engineWith(folder, spawnSetUpProgram, PRINTS);
    expect(await call("agent.sign-in", { agent: "claude" })).toMatchObject({
      value: { result: "started" },
    });
    const { pid } = await probed();
    expect(running(pid)).toBe(true);
    await work.close();
    await until(() => expect(running(pid)).toBe(false));
  });

  it("#2108: offers no Sign in and starts nothing where the only Codex is a codex.cmd", async () => {
    const folder = realpathSync(tempDir("win-codex-"));
    writeFileSync(join(folder, "codex.cmd"), "@echo off\r\nexit /b 3\r\n");
    // Beside it a Claude Code that can be started, so the look is seen to offer one.
    standIn(folder, "claude.exe");
    const { call, entry, launches } = await engineWith(folder);
    expect(entry("claude").canSignIn).toBe(true);
    expect(entry("codex")).toMatchObject({ state: "not-signed-in", canSignIn: false });
    expect(await call("agent.sign-in", { agent: "codex" })).toEqual({
      value: { result: "failed", reason: "not-supported" },
    });
    expect(launches).toEqual([]);
  });

  it("#2108: says it could not start when the program is gone at its start, and holds no sign-in", async () => {
    const folder = realpathSync(tempDir("win-claude-"));
    standIn(folder, "claude.exe");
    let gone = true;
    const { call, entry, probed } = await engineWith(folder, (launch) => {
      if (gone) rmSync(launch.command);
      gone = false;
      return spawnSetUpProgram(launch);
    });
    expect(await call("agent.sign-in", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "could-not-start" },
    });
    expect(entry("claude")).toMatchObject({ signingIn: false, lastSignIn: null });
    standIn(folder, "claude.exe");
    expect(await call("agent.sign-in", { agent: "claude" })).toMatchObject({
      value: { result: "started" },
    });
    await probed();
  });

  it("#2108: takes the same program in another letter case, and neither another program nor another path to it", async () => {
    const root = realpathSync.native(tempDir("win-same-"));
    const here = join(root, "Here");
    const there = join(root, "There");
    mkdirSync(here);
    mkdirSync(there);
    const program = standIn(here, "claude.exe");
    const other = standIn(there, "claude.exe");
    const linked = join(root, "Linked");
    symlinkSync(here, linked, "junction");
    expect(await sameWindowsProgram(program.toUpperCase(), program, THIS_WINDOWS)).toBe(true);
    expect(await sameWindowsProgram(program.toLowerCase(), program, THIS_WINDOWS)).toBe(true);
    expect(await sameWindowsProgram(other, program, THIS_WINDOWS)).toBe(false);
    expect(await sameWindowsProgram(join(linked, "claude.exe"), program, THIS_WINDOWS)).toBe(false);
    expect(
      await sameWindowsProgram(join(here, "missing.exe"), join(here, "missing.exe"), THIS_WINDOWS),
    ).toBe(false);
  });
});

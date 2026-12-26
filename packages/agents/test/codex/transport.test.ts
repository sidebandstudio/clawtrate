// The child process transport with a scripted child in place of a program: the order of its last
// frames and its end, and the longest line it reads.

import { EventEmitter } from "node:events";
import type { spawn } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProgramExit } from "../../src/index.ts";
import {
  exitOf,
  MAX_LINE_CHARS,
  OUTPUT_CLOSE_WAIT_MS,
  spawnCodex,
} from "../../src/codex/transport.ts";

/** A child the test plays: what it writes, its exit, and the close of its output. */
function scriptedChild() {
  const stdout = Object.assign(new EventEmitter(), {
    destroyed: false,
    setEncoding: () => {},
    destroy() {
      stdout.destroyed = true;
    },
  });
  const child = Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), { write: () => true }),
    stdout,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kills: [] as (NodeJS.Signals | undefined)[],
    kill(signal?: NodeJS.Signals) {
      child.kills.push(signal);
      return true;
    },
  });
  const program = spawnCodex(
    { command: "agent", args: [], cwd: "/", env: {} },
    (() => child) as unknown as typeof spawn,
  );
  const heard: unknown[] = [];
  program.transport.onFrame((frame) => heard.push(frame));
  program.transport.onExit((exit) => heard.push({ end: exit }));
  return {
    program,
    child,
    heard,
    write: (text: string) => void (!stdout.destroyed && stdout.emit("data", text)),
    exit(code: number | null, signal: NodeJS.Signals | null = null) {
      child.exitCode = code;
      child.signalCode = signal;
      child.emit("exit", code, signal);
    },
    /** Its output closes: Node's `close`, which comes after its exit. */
    close: () => child.emit("close", child.exitCode, child.signalCode),
  };
}

const ends = (heard: unknown[]) =>
  heard.filter((said): said is { end: ProgramExit } => typeof said === "object" && "end" in said!);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a program's end", () => {
  it("is told after everything it wrote has been read, a large last frame too", () => {
    const { heard, write, exit, close } = scriptedChild();
    write('{"n":1}\n');
    exit(0);
    // Read after its exit: written before it, still in the pipe.
    write('{"n":2}\n{"answer":"');
    const last = "y".repeat(8 * 1024 * 1024);
    write(`${last}"}\n`);
    expect(ends(heard)).toEqual([]);
    close();
    expect(heard).toEqual([{ n: 1 }, { n: 2 }, { answer: last }, { end: { status: "success" } }]);
  });

  it("is told after a short wait when its output is held open, and the engine's log says so", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setImmediate"] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { heard, write, exit, child } = scriptedChild();
    exit(1);
    write('{"late":true}\n');
    vi.advanceTimersByTime(OUTPUT_CLOSE_WAIT_MS - 1);
    expect(ends(heard)).toEqual([]);
    vi.advanceTimersByTime(1);
    vi.runOnlyPendingTimers();
    expect(heard).toEqual([
      { late: true },
      { end: { status: "error", error: { code: 1, signal: null } } },
    ]);
    expect(child.stdout.destroyed).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      `agent exited, but its output was still open ${OUTPUT_CLOSE_WAIT_MS} ms later, probably held by a program it started: its end is reported without waiting longer`,
    );
  });

  it("is told at once when it was stopped, as before", () => {
    const { program, heard, exit, child } = scriptedChild();
    program.stop();
    expect(child.kills).toEqual([undefined]);
    exit(null, "SIGTERM");
    expect(heard).toEqual([{ end: { status: "cancelled" } }]);
  });

  it("is told at once, as its own end, when it is stopped while its output is still being read", () => {
    const { program, heard, write, exit, child } = scriptedChild();
    exit(0);
    program.stop();
    write('{"late":true}\n');
    expect(child.kills).toEqual([]);
    expect(heard).toEqual([{ end: { status: "success" } }, { late: true }]);
  });

  it("#6117: a transport error leaves Delete waiting until the child itself exits", async () => {
    const { program, child, exit, heard } = scriptedChild();
    const ended = vi.fn();
    void exitOf(program).then(ended);
    child.emit("error", new Error("kill EPERM"));
    await Promise.resolve();
    expect(ended).not.toHaveBeenCalled();
    exit(null, "SIGTERM");
    await Promise.resolve();
    expect(ended).toHaveBeenCalledWith(true);
    expect(ends(heard)).toHaveLength(1);
    expect(await exitOf(program)).toBe(true);
  });

  it("#6117: a failed spawn leaves no child for Delete to wait for after close", async () => {
    const { program, child, close } = scriptedChild();
    const ended = vi.fn();
    void exitOf(program).then(ended);
    child.emit("error", new Error("spawn agent ENOENT"));
    close();
    await Promise.resolve();
    expect(ended).toHaveBeenCalledWith(true);
  });

  it("is told at once when it could not be started", () => {
    const { heard, child } = scriptedChild();
    child.emit("error", new Error("spawn agent ENOENT"));
    expect(heard).toEqual([{ end: { status: "error", error: "spawn agent ENOENT" } }]);
  });
});

describe("the longest line read", () => {
  const MIB = 1024 * 1024;
  /** A line of `MAX_LINE_CHARS` characters, written a mebibyte at a time. */
  const writeLine = (write: (text: string) => void, chars: number, end: string) => {
    const spaces = " ".repeat(MIB);
    write(`{${" ".repeat(MIB - 1)}`);
    for (let written = MIB; written < chars - MIB; written += MIB) write(spaces);
    write(`${" ".repeat(chars - MIB * Math.floor((chars - 1) / MIB) - 1)}}${end}`);
  };

  it("takes a line just at the limit", () => {
    expect(MAX_LINE_CHARS % MIB).toBe(0);
    const { heard, write, child } = scriptedChild();
    writeLine(write, MAX_LINE_CHARS, "\n");
    write('{"after":true}\n');
    expect(heard).toEqual([{}, { after: true }]);
    expect(child.kills).toEqual([]);
  });

  it("ends the program through its handle when a line is longer, and says why", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { heard, write, exit, child } = scriptedChild();
    write('{"before":true}\n');
    writeLine(write, MAX_LINE_CHARS + 1, "\n");
    expect(child.kills).toEqual([undefined]);
    expect(child.stdout.destroyed).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      `agent sent a line longer than ${MAX_LINE_CHARS} characters, more than the engine reads in one line: it is being ended`,
    );
    exit(null, "SIGTERM");
    expect(heard).toEqual([
      { before: true },
      { end: { status: "error", error: { code: null, signal: "SIGTERM" }, lineTooLong: true } },
    ]);
  });

  it("ends the program when a line grows past the limit with no end in sight", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { heard, write, exit, child } = scriptedChild();
    const piece = "x".repeat(MIB);
    for (let written = 0; written <= MAX_LINE_CHARS; written += MIB) write(piece);
    expect(child.kills).toEqual([undefined]);
    exit(0);
    expect(heard).toEqual([
      { end: { status: "error", error: { code: 0, signal: null }, lineTooLong: true } },
    ]);
  });
});

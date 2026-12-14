// A program asked to stop is killed by its own handle if it has not ended a moment later. No
// program is started: each test gives its own stand-in for `spawn`.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnCodex } from "../src/codex/transport.ts";
import { programStarter, STOP_KILL_MS } from "../src/name.ts";

/** A child that records the signals it is sent and ends only when the test says. */
function standInChild() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    pid: 7,
    signals: [] as (NodeJS.Signals | undefined)[],
    kill(signal?: NodeJS.Signals) {
      child.signals.push(signal);
      return true;
    },
    end() {
      child.exitCode = 0;
      child.emit("exit", 0, null);
      child.emit("close", 0, null);
    },
  });
  return child;
}

const call = { command: "/x/program", args: [], cwd: "/x", env: {}, stdin: "" };

afterEach(() => {
  vi.useRealTimers();
});

describe("a stopped program", () => {
  it("is killed once its moment has passed without an end", () => {
    vi.useFakeTimers();
    const child = standInChild();
    const started = programStarter((() => child) as never)(call);
    started.ended.catch(() => {});
    started.stop();
    expect(child.signals).toEqual([undefined]);
    vi.advanceTimersByTime(STOP_KILL_MS - 1);
    expect(child.signals).toEqual([undefined]);
    vi.advanceTimersByTime(1);
    expect(child.signals).toEqual([undefined, "SIGKILL"]);
  });

  it("is not killed when it ended within its moment", () => {
    vi.useFakeTimers();
    const child = standInChild();
    const started = programStarter((() => child) as never)(call);
    started.stop();
    child.end();
    vi.advanceTimersByTime(STOP_KILL_MS);
    expect(child.signals).toEqual([undefined]);
  });

  it("is the same for the program a look reads an account over", () => {
    vi.useFakeTimers();
    const child = standInChild();
    const process = spawnCodex(
      { command: "/x/codex", args: ["app-server"], cwd: "/x", env: {} },
      (() => child) as never,
    );
    process.stop();
    vi.advanceTimersByTime(STOP_KILL_MS);
    expect(child.signals).toEqual([undefined, "SIGKILL"]);
  });
});

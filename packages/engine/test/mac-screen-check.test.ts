// Drive the helper's deadline and reply separately. No process or real Mac grant is used.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import type { ComputerAction } from "../src/computer.ts";
import { appComputer, macPermissions, openPermission } from "../src/mac/host.ts";
import { installedComputer } from "../src/mac/installed.ts";

const helper = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn() }));
vi.mock("node:child_process", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  ...helper,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  helper.execFile.mockReset();
  helper.spawn.mockReset();
});

function checks(...answers: ("timeout" | "late" | "ready" | "recording" | "stop" | "failed")[]) {
  const stop = new AbortController();
  let alarm: AbortController;
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    alarm = new AbortController();
    return alarm.signal;
  });
  helper.execFile.mockImplementation(
    (
      _file: string,
      args: string[],
      { signal }: { signal: AbortSignal },
      done: (error: Error | null, reply?: { stdout: string }) => void,
    ) => {
      expect(args).toEqual([]);
      const next = answers.shift();
      if (next === "stop") stop.abort();
      if (next === "late" || next === "timeout") alarm.abort();
      // Even a late "ready" cannot authorize an action.
      if (next === "failed" || next === "timeout" || !next) done(new Error("unavailable"));
      else if (signal.aborted) done(null, { stdout: "ready" });
      else done(null, { stdout: next });
    },
  );
  return stop.signal;
}

it("#8694: a second passive check can confirm or deny access, and only its reply counts", async () => {
  checks("late", "recording", "timeout", "ready");
  expect(await macPermissions("helpers", () => true)).toEqual({
    recording: false,
    accessibility: true,
  });
  expect(await macPermissions("helpers", () => true)).toEqual({
    recording: true,
    accessibility: true,
  });
  expect(helper.execFile).toHaveBeenCalledTimes(4);
  expect(helper.spawn).not.toHaveBeenCalled();
});

it("#8694: two late answers leave recording unknown, keep Accessibility and never open a pane or start the driver", async () => {
  const signal = checks("timeout", "late", "timeout", "timeout", "late", "timeout");
  const open = vi.fn(async () => {});
  expect(await macPermissions("helpers", () => true)).toEqual({
    recording: null,
    accessibility: true,
  });
  await openPermission("helpers", "recording", () => true, open);
  const host = appComputer("test.app", "helpers", () => false, open);
  expect(await host.perform({ action: "screenshot" }, signal)).toEqual({ status: "check-timeout" });
  expect(helper.execFile).toHaveBeenCalledTimes(6);
  expect(helper.spawn).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  host.close();
});

it("#8694: Stop and a broken helper each end the check without a retry or a missing grant", async () => {
  const signal = checks("stop", "failed");
  const host = appComputer("test.app", "helpers", () => false, vi.fn());
  expect(await host.perform({ action: "check" }, signal)).toEqual({ status: "failed" });
  expect(helper.execFile).toHaveBeenCalledOnce();
  expect(await host.perform({ action: "check" }, new AbortController().signal)).toEqual({
    status: "failed",
  });
  expect(helper.execFile).toHaveBeenCalledTimes(2);
  expect(helper.spawn).not.toHaveBeenCalled();
  host.close();
});

function silentHelper() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn(),
  });
  child.stdin.setEncoding("utf8");
  helper.spawn.mockReturnValueOnce(child);
  return child;
}

it("#8694: when the installed app's passive check expires the request ends without a capture or another helper", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const child = silentHelper();
  const host = installedComputer("test.app", "helpers", vi.fn());
  const pending = host.perform({ action: "screenshot" }, new AbortController().signal);
  expect(child.stdin.read()).toBe("?");
  vi.advanceTimersToNextTimer();
  expect(await pending).toEqual({ status: "check-timeout" });
  expect(helper.spawn).toHaveBeenCalledOnce();
  expect(child.kill).toHaveBeenCalledOnce();
  host.close();
});

it("#8694: silence about a prompt blocks every kind of bot input without a retry or driver start", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const at = { x: 1, y: 1 };
  const actions: ComputerAction[] = [
    { action: "click", ...at },
    { action: "double_click", ...at },
    { action: "right_click", ...at },
    { action: "move", ...at },
    { action: "drag", ...at, to: { x: 2, y: 2 } },
    { action: "scroll", ...at, direction: "down", amount: 1 },
    { action: "key", key: "enter", modifiers: [] },
    { action: "type", text: "a line longer than one piece" },
  ];
  const host = installedComputer("test.app", "helpers", vi.fn());
  const signal = new AbortController().signal;
  for (const action of actions) {
    const child = silentHelper();
    const pending = host.perform(action, signal);
    expect(child.stdin.read()).toBe("i");
    vi.advanceTimersToNextTimer();
    expect(await pending, action.action).toEqual({ status: "failed" });
    expect(child.kill).toHaveBeenCalledOnce();
  }
  expect(helper.spawn).toHaveBeenCalledTimes(actions.length);
  host.close();
});

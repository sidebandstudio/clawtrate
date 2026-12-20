// The real packaged Windows setup with a stand-in app, port and process
// snapshots. No executable in these folders is ever run.
import type { FullConfig } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import globalSetup from "../e2e-packaged/global-setup.ts";
import { askToClose, forceEnd, observeEnergySaver } from "../e2e-packaged/windows.ts";

vi.mock(import("node:child_process"), async (actual) => ({
  ...(await actual()),
  spawn: vi.fn(),
  execFileSync: vi.fn(),
}));
vi.mock(import("../e2e-packaged/desktop-driver.ts"), async (actual) => ({
  ...(await actual()),
  debuggingPort: vi.fn(async () => 1),
}));
vi.mock(import("../e2e-packaged/windows.ts"), async (actual) => ({
  ...(await actual()),
  askToClose: vi.fn(),
  forceEnd: vi.fn(),
}));

let app: string;
const energy = "ClawtrateEnergySaver.exe";
const parent = () => ({
  ProcessId: 8,
  ParentProcessId: process.pid,
  ExecutablePath: join(app, "Clawtrate.exe"),
  Created: "134000000000000000",
});
const child = () => ({
  ProcessId: 12,
  ParentProcessId: 8,
  ExecutablePath: join(app, energy).toUpperCase(),
  Created: "134000000000000001",
});

beforeEach(() => {
  app = mkdtempSync(join(tmpdir(), "packaged app-"));
  writeFileSync(parent().ExecutablePath, "");
  writeFileSync(join(app, energy), "");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  rmSync(app, { recursive: true, force: true });
});

it("#312: requires the Energy Saver executable beside the selected copy of Clawtrate", async () => {
  rmSync(join(app, energy));
  const missing = "the packaged app is missing ClawtrateEnergySaver.exe";
  await expect(observeEnergySaver(app, 8)).rejects.toThrow(missing);
  mkdirSync(join(app, energy));
  await expect(observeEnergySaver(app, 8)).rejects.toThrow(missing);
  expect(execFileSync).not.toHaveBeenCalled();
});

it("#312: recognizes only the packaged app's own new Energy Saver child after a cold query", async () => {
  const others = [
    { ...child(), ProcessId: 16, ParentProcessId: 4 },
    {
      ...child(),
      ProcessId: 20,
      ExecutablePath: join(app, "other", energy),
      CommandLine: child().ExecutablePath,
    },
    { ...child(), ProcessId: 24, Created: "133999999999999999" },
    { ...child(), ProcessId: 28, Created: null },
  ];
  vi.mocked(execFileSync)
    .mockImplementationOnce(() => {
      throw Object.assign(new Error("private"), { code: "ETIMEDOUT" });
    })
    .mockReturnValueOnce(JSON.stringify([parent(), ...others]))
    .mockReturnValueOnce(JSON.stringify([parent(), ...others, child()]));
  await expect(observeEnergySaver(app, 8)).resolves.toEqual({ pid: 12, created: child().Created });
  expect(execFileSync).toHaveBeenCalledTimes(3);
});

it("#312: refuses an unverified parent, duplicate children and unreadable process lists without printing their contents", async () => {
  for (const rows of [
    [{ ...parent(), ParentProcessId: 4 }, child()],
    [{ ...parent(), ExecutablePath: "private" }, child()],
    [parent(), child(), { ...child(), ProcessId: 16 }],
  ]) {
    vi.mocked(execFileSync).mockReturnValueOnce(JSON.stringify(rows));
    await expect(observeEnergySaver(app, 8)).rejects.toThrow(
      /^(could not identify the packaged app for Energy Saver|the packaged app started multiple Energy Saver helpers)$/,
    );
  }
  vi.mocked(execFileSync).mockReturnValueOnce("private command");
  await expect(observeEnergySaver(app, 8)).rejects.toThrow(
    /^could not read the packaged app's processes for Energy Saver$/,
  );
});

it("#312: fails if the packaged app never starts its helper within the launch deadline", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.mocked(execFileSync).mockImplementation(() => {
    now += 15_000;
    return JSON.stringify([parent()]);
  });
  await expect(observeEnergySaver(app, 8)).rejects.toThrow("within 15 seconds");
  expect(execFileSync).toHaveBeenCalledTimes(1);
});

it.each([
  ["a helper that quit", [], null],
  [
    "another process with the helper's PID",
    [{ ProcessId: 12, Created: "134000000000000002" }],
    null,
  ],
  [
    "the same helper",
    [{ ProcessId: 12, Created: "134000000000000001" }],
    "the Energy Saver helper (pid 12) is still running and was not ended",
  ],
  [
    "a different process naming the run's data folder",
    [{ ProcessId: 16, UsesFolder: true }],
    "were not ended: pid 16",
  ],
  [
    "a missing creation time",
    [{ ProcessId: 12, Created: null }],
    "could not confirm that the Energy Saver helper quit",
  ],
] as const)(
  "#312: after the app quits cleanly, the last check distinguishes %s without signaling it",
  async (_case, last, problem) => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const listeners = process.listeners("exit");
    const standIn = Object.assign(new EventEmitter(), {
      pid: 8,
      exitCode: null as number | null,
      signalCode: null,
      kill: vi.fn(),
    });
    vi.mocked(spawn).mockImplementationOnce(() => {
      queueMicrotask(() => standIn.emit("spawn"));
      return standIn as unknown as ChildProcess;
    });
    vi.mocked(askToClose).mockImplementationOnce(() => {
      standIn.exitCode = 0;
      standIn.emit("exit", 0, null);
      return null;
    });
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.mocked(execFileSync)
      .mockReturnValueOnce(JSON.stringify([parent(), child()]))
      .mockReturnValueOnce(
        JSON.stringify([{ ProcessId: 12, Created: child().Created, UsesFolder: false }]),
      )
      .mockImplementationOnce(() => {
        now += 10_000;
        return JSON.stringify(last);
      })
      .mockReturnValueOnce(JSON.stringify(last));
    vi.spyOn(console, "log").mockImplementation(() => {});
    for (const key of ["SANDBOX", "PLACE", "CDP", "USER_DATA", "PID", "EXIT"])
      vi.stubEnv("CLAWTRATE_PACKAGED_" + key, undefined);
    vi.stubEnv("CLAWTRATE_PACKAGED_APP", app);
    try {
      Object.defineProperty(process, "platform", { value: "win32", configurable: true });
      const teardown = await globalSetup({ projects: [] } as unknown as FullConfig);
      if (problem) await expect(teardown()).rejects.toThrow(problem);
      else await teardown();
      expect(execFileSync).toHaveBeenCalledTimes(4);
      expect(vi.mocked(execFileSync).mock.calls.map(([file]) => file)).toEqual(
        Array(4).fill("powershell.exe"),
      );
      expect(vi.mocked(askToClose).mock.calls).toEqual([[8]]);
      expect(forceEnd).not.toHaveBeenCalled();
      expect(standIn.kill).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, "platform", platform);
      for (const listener of process.listeners("exit"))
        if (!listeners.includes(listener)) process.off("exit", listener);
    }
  },
);

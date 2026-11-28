import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import type * as ChildProcesses from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";
import {
  mainWindowTitle,
  taskbarOverlayReader,
  windowsProcesses,
  type OverlayRead,
} from "../e2e-packaged/windows.ts";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn(), spawn: vi.fn() }));

beforeEach(() => {
  vi.mocked(execFileSync).mockReset();
  vi.mocked(spawn).mockReset();
});

/**
 * A stand-in for the next reader's PowerShell: the requests written to it, a
 * way to print its answers, and its end as Node reports it.
 */
function standInReader() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(() => true),
  });
  const asked: string[] = [];
  child.stdin.on("data", (chunk) => asked.push(String(chunk)));
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess);
  return {
    child,
    asked,
    answer: (out: string) => child.stdout.write(out),
    end: (status: number | null, signal: string | null) => child.emit("close", status, signal),
  };
}

const outcomes = (reads: OverlayRead[]) =>
  reads.map((read) => ("error" in read ? read.error : read.value));

it("asks one PowerShell for every read, one request a read, and takes an answer printed in pieces", async () => {
  const reader = standInReader();
  const taskbar = taskbarOverlayReader("app.id");
  const reads: OverlayRead[] = [];
  const first = taskbar.read(reads);
  reader.answer("found:3 un");
  reader.answer("read\r\n");
  expect(await first).toBe("3 unread");
  const second = taskbar.read(reads);
  reader.answer("found:\r\n");
  expect(await second).toBe("");
  expect(spawn).toHaveBeenCalledTimes(1);
  expect(reader.asked.join("")).toBe("read\nread\n");
  const [file, args, options] = vi.mocked(spawn).mock.calls[0]!;
  expect(file).toBe("powershell.exe");
  expect(args!.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"]);
  expect(options).toMatchObject({
    env: { CLAWTRATE_CHECK_APP_ID: "app.id" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  expect(reads).toEqual([
    { at: expect.any(String), ms: expect.any(Number), value: "3 unread" },
    { at: expect.any(String), ms: expect.any(Number), value: "" },
  ]);
});

it("counts a read with no answer in 5 seconds as not yet, and takes the late answer at the next read without asking again", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const reader = standInReader();
    const taskbar = taskbarOverlayReader("app.id");
    const reads: OverlayRead[] = [];
    let settled = false;
    const first = taskbar.read(reads).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await first).toBeUndefined();
    const second = taskbar.read(reads);
    reader.answer("found:3 unread\r\n");
    expect(await second).toBe("3 unread");
    expect(reader.asked.join("")).toBe("read\n");
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(outcomes(reads)).toEqual(["timed out", "3 unread"]);
  } finally {
    vi.useRealTimers();
  }
});

it("reports no button as null only when the finished search says so", async () => {
  const reader = standInReader();
  const reads: OverlayRead[] = [];
  const read = taskbarOverlayReader("app.id").read(reads);
  reader.answer("absent\r\n");
  expect(await read).toBeNull();
  expect(reads).toEqual([{ at: expect.any(String), ms: expect.any(Number), value: null }]);
  // Errors end the script before any answer, which it prints only after the whole search.
  const script = vi.mocked(spawn).mock.calls[0]![1]![3]!;
  expect(script.trimStart().startsWith("$ErrorActionPreference = 'Stop'")).toBe(true);
  const answer = script.indexOf(
    "[Console]::Out.WriteLine($(if ($null -ne $found) { $found } else { 'absent' }))",
  );
  expect(answer).toBeGreaterThan(script.lastIndexOf("FindFirst"));
});

it("counts empty or unexpected output as no answer, never as no button, and keeps none of it", async () => {
  const reader = standInReader();
  const taskbar = taskbarOverlayReader("app.id");
  const reads: OverlayRead[] = [];
  for (const out of ["\r\n", "Add-Type : C:\\Users\\someone\r\n", "found\r\n", "absent:\r\n"]) {
    const read = taskbar.read(reads);
    reader.answer(out);
    expect(await read, JSON.stringify(out)).toBeUndefined();
  }
  expect(outcomes(reads)).toEqual([
    "no output",
    "unexpected output",
    "unexpected output",
    "unexpected output",
  ]);
  expect(JSON.stringify(reads)).not.toMatch(/Add-Type|Users/);
});

// A real Windows PowerShell, with Add-Type replaced by a stand-in that fails as
// a .NET call does: the reader's own script then never loads UI Automation. Only
// the script's error preference ends it there; without that, it goes on to
// answer absent. The marker is joined when the call runs, so an error that
// merely quotes the stand-in's line doesn't carry it.
it.runIf(process.platform === "win32")(
  "ends the reader's script with an error, not the absent answer, when a step of it fails",
  async () => {
    standInReader();
    void taskbarOverlayReader("app.id").read([]);
    const script = vi.mocked(spawn).mock.calls[0]![1]![3]!;
    const { spawnSync } = await vi.importActual<typeof ChildProcesses>("node:child_process");
    const run = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `function Add-Type { [void][Enum]::Parse([DayOfWeek], 'synthetic-uia-' + 'load-failed') }\n${script}`,
      ],
      { encoding: "utf8", input: "read\n", timeout: 30_000 },
    );
    expect(run.status).toBe(1);
    expect(run.stderr.includes("synthetic-uia-load-failed")).toBe(true);
    expect(run.stdout.includes("absent")).toBe(false);
  },
  40_000,
);

it("records a reader that ended by its exit status, signal or error code, never its script or PowerShell's complaint, and starts another for the next read", async () => {
  const taskbar = taskbarOverlayReader("app.id");
  const reads: OverlayRead[] = [];
  const ends: ((child: EventEmitter) => void)[] = [
    (child) => child.emit("close", 1, null),
    (child) => {
      child.emit(
        "error",
        Object.assign(new Error("spawn powershell.exe ENOENT"), { code: "ENOENT" }),
      );
      child.emit("close", -4058, null);
    },
    (child) => child.emit("close", null, "SIGKILL"),
    (child) =>
      child.emit(
        "error",
        Object.assign(new Error("odd"), { code: "not a code: C:\\Users\\someone" }),
      ),
  ];
  for (const end of ends) {
    const reader = standInReader();
    const read = taskbar.read(reads);
    end(reader.child);
    expect(await read).toBeUndefined();
  }
  expect(spawn).toHaveBeenCalledTimes(4);
  expect(outcomes(reads)).toEqual([
    "failed with exit 1",
    "failed with ENOENT",
    "failed with SIGKILL",
    "failed",
  ]);
  expect(JSON.stringify(reads)).not.toMatch(/Add-Type|powershell|Users|\$env/i);
});

it("ends the reader's PowerShell when the check closes it, and leaves one that has ended alone", async () => {
  const reader = standInReader();
  const taskbar = taskbarOverlayReader("app.id");
  taskbar.close();
  expect(spawn).not.toHaveBeenCalled();
  const read = taskbar.read([]);
  taskbar.close();
  expect(reader.child.kill).toHaveBeenCalledWith("SIGKILL");
  reader.end(null, "SIGKILL");
  expect(await read).toBeUndefined();
  taskbar.close();
  expect(reader.child.kill).toHaveBeenCalledTimes(1);
});

it("lists every process with its parent and command line, and bounds the query with a timeout", () => {
  vi.mocked(execFileSync).mockReturnValueOnce(
    JSON.stringify([
      { ProcessId: 4, ParentProcessId: 0, CommandLine: null },
      { ProcessId: 812, ParentProcessId: 700, CommandLine: "stand-in.exe --type=renderer" },
    ]) + "\r\n",
  );
  expect(windowsProcesses()).toEqual([
    { pid: 4, ppid: 0, command: "" },
    { pid: 812, ppid: 700, command: "stand-in.exe --type=renderer" },
  ]);
  expect(vi.mocked(execFileSync).mock.calls[0]![2]).toMatchObject({
    timeout: 5_000,
    killSignal: "SIGKILL",
  });
});

it("throws when the process list times out or fails, never returns a list", () => {
  for (const failure of [
    Object.assign(new Error("spawnSync powershell.exe ETIMEDOUT"), { code: "ETIMEDOUT" }),
    Object.assign(new Error("Command failed: powershell.exe"), { status: 1, signal: null }),
  ]) {
    vi.mocked(execFileSync).mockImplementationOnce(() => {
      throw failure;
    });
    expect(() => windowsProcesses()).toThrow(failure);
  }
});

it("bounds the process list's query by the time it is given, at most 5 seconds and never none, and drops what it writes to stderr, alone of the PowerShell calls", async () => {
  for (const [given, limit] of [
    [undefined, 5_000],
    [9_999, 5_000],
    [1_234, 1_234],
    [1, 1],
  ] as const) {
    vi.mocked(execFileSync).mockReturnValueOnce("[]");
    windowsProcesses(given);
    expect(vi.mocked(execFileSync).mock.lastCall![2]).toMatchObject({
      timeout: limit,
      stdio: ["ignore", "pipe", "ignore"],
    });
  }
  // execFileSync takes 0 as no limit at all, and whole milliseconds alone: none of these runs.
  for (const given of [0, -1, 0.5, Number.NaN])
    expect(() => windowsProcesses(given)).toThrow(RangeError);
  expect(execFileSync).toHaveBeenCalledTimes(4);
  vi.mocked(execFileSync).mockReturnValueOnce("title");
  mainWindowTitle(4);
  expect(vi.mocked(execFileSync).mock.lastCall![2]).toMatchObject({
    stdio: ["ignore", "pipe", "inherit"],
  });
  const reader = standInReader();
  const read = taskbarOverlayReader("app.id").read([]);
  reader.answer("absent\r\n");
  await read;
  expect(vi.mocked(spawn).mock.lastCall![2]).toMatchObject({ stdio: ["pipe", "pipe", "inherit"] });
});

// A real Windows PowerShell, with Get-CimInstance replaced by a stand-in that
// lists two made-up processes and then, unless told not to, reports an error.
it.runIf(process.platform === "win32")(
  "ends the process list's script with an error, not the part listed, when the query reports one",
  async () => {
    vi.mocked(execFileSync).mockReturnValueOnce("[]");
    windowsProcesses();
    const script = vi.mocked(execFileSync).mock.calls[0]![1]![3]!;
    const { spawnSync } = await vi.importActual<typeof ChildProcesses>("node:child_process");
    const run = (error: string) =>
      spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `function Get-CimInstance { [pscustomobject]@{ ProcessId = 4; ParentProcessId = 0; CommandLine = $null }; [pscustomobject]@{ ProcessId = 8; ParentProcessId = 4; CommandLine = 'stand-in' }; ${error} }\n${script}`,
        ],
        { encoding: "utf8", timeout: 30_000 },
      );
    const failed = run("Write-Error ('synthetic-cim-' + 'list-failed')");
    expect(failed.status).toBe(1);
    expect(failed.stderr.includes("synthetic-cim-list-failed")).toBe(true);
    expect(failed.stdout).not.toContain("ProcessId");
    const listed = run("");
    expect(listed.status).toBe(0);
    expect(JSON.parse(listed.stdout)).toEqual([
      { ProcessId: 4, ParentProcessId: 0, CommandLine: null },
      { ProcessId: 8, ParentProcessId: 4, CommandLine: "stand-in" },
    ]);
  },
  40_000,
);

import { execFileSync } from "node:child_process";
import type * as ChildProcesses from "node:child_process";
import { beforeEach, expect, it, vi } from "vitest";
import {
  mainWindowTitle,
  taskbarOverlayDescription,
  windowsProcesses,
  type OverlayRead,
} from "../e2e-packaged/windows.ts";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));

beforeEach(() => {
  vi.mocked(execFileSync).mockReset();
});

it("bounds each taskbar overlay read with a timeout", () => {
  vi.mocked(execFileSync).mockReturnValueOnce("found:3 tasks need attention\r\n");
  const reads: OverlayRead[] = [];
  expect(taskbarOverlayDescription("app.id", reads)).toBe("3 tasks need attention");
  expect(vi.mocked(execFileSync).mock.calls[0]![2]).toMatchObject({
    timeout: 5_000,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
    killSignal: "SIGKILL",
  });
  expect(reads).toEqual([
    { at: expect.any(String), ms: expect.any(Number), value: "3 tasks need attention" },
  ]);
});

it("#448: removes only the reader's line ending, including when the badge is blank", () => {
  for (const value of ["", " ", "3 tasks need attention ", "3 tasks need attention\r\n"]) {
    vi.mocked(execFileSync).mockReturnValueOnce("found:" + value + "\r\n");
    expect(taskbarOverlayDescription("app.id", [])).toBe(value);
  }
});

it("counts a timed-out read as not yet, and records it", () => {
  vi.mocked(execFileSync).mockImplementationOnce(() => {
    throw Object.assign(new Error("spawnSync powershell.exe ETIMEDOUT"), { code: "ETIMEDOUT" });
  });
  const reads: OverlayRead[] = [];
  expect(taskbarOverlayDescription("app.id", reads)).toBeUndefined();
  expect(reads).toEqual([{ at: expect.any(String), ms: expect.any(Number), error: "timed out" }]);
});

it("reports no button as null only when the finished search says so", () => {
  vi.mocked(execFileSync).mockReturnValueOnce("absent\r\n");
  const reads: OverlayRead[] = [];
  expect(taskbarOverlayDescription("app.id", reads)).toBeNull();
  expect(reads).toEqual([{ at: expect.any(String), ms: expect.any(Number), value: null }]);
  // Errors end the script before its answer, which comes after the whole search.
  const script = vi.mocked(execFileSync).mock.calls[0]![1]![3]!;
  expect(script.trimStart().startsWith("$ErrorActionPreference = 'Stop'")).toBe(true);
  expect(script.trimEnd().endsWith("if ($null -ne $found) { $found } else { 'absent' }")).toBe(
    true,
  );
});

it("counts empty or unexpected output as no answer, never as no button, and keeps none of it", () => {
  const reads: OverlayRead[] = [];
  for (const out of ["", "\r\n", "Add-Type : C:\\Users\\someone", "found", "absent:"]) {
    vi.mocked(execFileSync).mockReturnValueOnce(out);
    expect(taskbarOverlayDescription("app.id", reads), JSON.stringify(out)).toBeUndefined();
  }
  expect(reads.map((read) => ("error" in read ? read.error : read))).toEqual([
    "no output",
    "no output",
    "unexpected output",
    "unexpected output",
    "unexpected output",
  ]);
  expect(JSON.stringify(reads)).not.toMatch(/Add-Type|Users/);
});

// A real Windows PowerShell, with Add-Type replaced by a stand-in that fails as
// a .NET call does: the read's own script then never loads UI Automation. Only
// the script's error preference ends it there; without that, it goes on to
// answer absent. The marker is joined when the call runs, so an error that
// merely quotes the stand-in's line doesn't carry it.
it.runIf(process.platform === "win32")(
  "ends the read's script with an error, not the absent answer, when a step of it fails",
  async () => {
    vi.mocked(execFileSync).mockReturnValueOnce("absent");
    taskbarOverlayDescription("app.id", []);
    const script = vi.mocked(execFileSync).mock.calls[0]![1]![3]!;
    const { spawnSync } = await vi.importActual<typeof ChildProcesses>("node:child_process");
    const run = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `function Add-Type { [void][Enum]::Parse([DayOfWeek], 'synthetic-uia-' + 'load-failed') }\n${script}`,
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
    expect(run.status).toBe(1);
    expect(run.stderr.includes("synthetic-uia-load-failed")).toBe(true);
    expect(run.stdout.includes("absent")).toBe(false);
  },
  40_000,
);

it("records a failed read by its exit status or error code, never its script or PowerShell's complaint", () => {
  const failures = [
    // As execFileSync throws them: the message names the command line, script included.
    Object.assign(new Error("Command failed: powershell.exe -Command Add-Type ... $env:X"), {
      status: 1,
      signal: null,
      stderr: "Add-Type : Cannot add type. C:\\Users\\someone\\secret",
    }),
    Object.assign(new Error("spawnSync powershell.exe ENOENT"), { code: "ENOENT" }),
    Object.assign(new Error("killed"), { status: null, signal: "SIGKILL" }),
    Object.assign(new Error("unknown code"), { code: "HIDDEN_LABEL" }),
    Object.assign(new Error("odd"), { code: "not a code: C:\\Users\\someone" }),
  ];
  const reads: OverlayRead[] = [];
  for (const failure of failures) {
    vi.mocked(execFileSync).mockImplementationOnce(() => {
      throw failure;
    });
    expect(taskbarOverlayDescription("app.id", reads)).toBeUndefined();
  }
  expect(reads.map((read) => ("error" in read ? read.error : read))).toEqual([
    "failed with exit 1",
    "failed with ENOENT",
    "failed with SIGKILL",
    "failed",
    "failed",
  ]);
  expect(JSON.stringify(reads)).not.toMatch(/Add-Type|powershell|Users|\$env/i);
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

it("bounds the process list's query by the time it is given, at most 5 seconds and never none, and drops what it writes to stderr", () => {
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
  vi.mocked(execFileSync).mockReturnValueOnce("title").mockReturnValueOnce("absent");
  mainWindowTitle(4);
  taskbarOverlayDescription("app.id", []);
  const [title, overlay] = vi.mocked(execFileSync).mock.calls.slice(4);
  expect(title![2]).toMatchObject({ stdio: ["ignore", "pipe", "inherit"] });
  expect(overlay![2]).toMatchObject({ stdio: ["ignore", "pipe", "ignore"] });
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

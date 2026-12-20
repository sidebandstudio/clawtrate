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
  vi.mocked(execFileSync).mockReturnValueOnce("found:3 unread\r\n");
  const reads: OverlayRead[] = [];
  expect(taskbarOverlayDescription("app.id", reads)).toBe("3 unread");
  expect(vi.mocked(execFileSync).mock.calls[0]![2]).toMatchObject({
    timeout: 5_000,
    killSignal: "SIGKILL",
  });
  expect(reads).toEqual([{ at: expect.any(String), ms: expect.any(Number), value: "3 unread" }]);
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
  ]);
  expect(JSON.stringify(reads)).not.toMatch(/Add-Type|powershell|Users|\$env/i);
});

it("#311: asks CIM only for the packaged app's direct children and bounds the query", () => {
  vi.mocked(execFileSync).mockReturnValueOnce(
    JSON.stringify([
      { ProcessId: 804, ParentProcessId: 700, CommandLine: null },
      { ProcessId: 812, ParentProcessId: 700, CommandLine: "stand-in.exe --type=renderer" },
    ]) + "\r\n",
  );
  expect(windowsProcesses(undefined, { parent: 700 })).toEqual([
    { pid: 804, ppid: 700, command: "" },
    { pid: 812, ppid: 700, command: "stand-in.exe --type=renderer" },
  ]);
  const [, args, options] = vi.mocked(execFileSync).mock.lastCall!;
  expect(args![3]).toContain('Get-CimInstance Win32_Process -Filter "ParentProcessId = 700"');
  expect(options).toMatchObject({
    timeout: 5_000,
    killSignal: "SIGKILL",
  });
});

it("#311: rejects a missing scope, invalid PIDs and unsafe sandbox names before asking CIM", () => {
  expect(() => Reflect.apply(windowsProcesses, undefined, [])).toThrow();
  const dir = "X:\\run\\clawtrate-setup-Abc123\\app-data";
  for (const pid of [0, -1, 0.5, Number.NaN, Infinity, 0x1_0000_0000]) {
    expect(() => windowsProcesses(undefined, { parent: pid })).toThrow("invalid process id");
    expect(() => windowsProcesses(undefined, { app: pid })).toThrow("invalid process id");
    expect(() => windowsProcesses(undefined, { dir, helper: pid })).toThrow("invalid process id");
  }
  for (const name of [
    "other-Abc123",
    "clawtrate-setup-",
    "clawtrate-e2e-Abc1234",
    "spelling-Abc12%",
    "spelling-Abc12_",
    "spelling-Abc[0]",
    "spelling-Abc12'",
  ]) {
    expect(() => windowsProcesses(undefined, { dir: `X:\\run\\${name}\\data` })).toThrow(
      "invalid process list sandbox",
    );
  }
  expect(execFileSync).not.toHaveBeenCalled();
});

it.each([
  ["clawtrate-e2e-Abc123", "user-data"],
  ["clawtrate-setup-Xx1234", "app-data"],
  ["spelling-xYz456", "data"],
])(
  "#311: scopes the folder query to %s and keeps paths out of the script and WQL",
  (sandbox, leaf) => {
    const dir = `X:\\run's [%_]\\${sandbox}\\${leaf}`;
    vi.mocked(execFileSync).mockReturnValueOnce("[]");
    expect(windowsProcesses(123, { dir })).toEqual([]);
    const [, args, options] = vi.mocked(execFileSync).mock.lastCall!;
    const script = args![3]!;
    expect(script).toContain(
      `Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%$env:CLAWTRATE_CHECK_SANDBOX%'"`,
    );
    expect(script).not.toContain(sandbox);
    const env = (options as ChildProcesses.ExecFileSyncOptions).env!;
    expect(env.CLAWTRATE_CHECK_SANDBOX).toBe(sandbox);
    expect(env.CLAWTRATE_CHECK_FOLDER).toBe(dir);
    expect(options).toMatchObject({ timeout: 123, stdio: ["ignore", "pipe", "ignore"] });
  },
);

it("throws when the process list times out or fails, never returns a list", () => {
  for (const failure of [
    Object.assign(new Error("spawnSync powershell.exe ETIMEDOUT"), { code: "ETIMEDOUT" }),
    Object.assign(new Error("Command failed: powershell.exe"), { status: 1, signal: null }),
  ]) {
    vi.mocked(execFileSync).mockImplementationOnce(() => {
      throw failure;
    });
    expect(() => windowsProcesses(undefined, { parent: 4 })).toThrow(failure);
  }
});

it("bounds the process list's query by the time it is given, at most 5 seconds and never none, and drops what it writes to stderr, alone of the PowerShell calls", () => {
  for (const [given, limit] of [
    [undefined, 5_000],
    [9_999, 5_000],
    [1_234, 1_234],
    [1, 1],
  ] as const) {
    vi.mocked(execFileSync).mockReturnValueOnce("[]");
    windowsProcesses(given, { parent: 4 });
    expect(vi.mocked(execFileSync).mock.lastCall![2]).toMatchObject({
      timeout: limit,
      stdio: ["ignore", "pipe", "ignore"],
    });
  }
  // execFileSync takes 0 as no limit at all, and whole milliseconds alone: none of these runs.
  for (const given of [0, -1, 0.5, Number.NaN])
    expect(() => windowsProcesses(given, { parent: 4 })).toThrow(RangeError);
  expect(execFileSync).toHaveBeenCalledTimes(4);
  vi.mocked(execFileSync).mockReturnValueOnce("title").mockReturnValueOnce("absent");
  mainWindowTitle(4);
  taskbarOverlayDescription("app.id", []);
  for (const call of vi.mocked(execFileSync).mock.calls.slice(4))
    expect(call[2]).toMatchObject({ stdio: ["ignore", "pipe", "inherit"] });
});

// A real Windows PowerShell, with Get-CimInstance replaced by a stand-in that
// lists two made-up processes and then, unless told not to, reports an error.
it.runIf(process.platform === "win32")(
  "ends the process list's script with an error, not the part listed, when the query reports one",
  async () => {
    vi.mocked(execFileSync).mockReturnValueOnce("[]");
    windowsProcesses(undefined, { parent: 4 });
    const script = vi.mocked(execFileSync).mock.calls[0]![1]![3]!;
    const { spawnSync } = await vi.importActual<typeof ChildProcesses>("node:child_process");
    const run = (error: string) =>
      spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `function Get-CimInstance($ClassName, $Filter) {
  if ($ClassName -ne 'Win32_Process' -or $Filter -ne 'ParentProcessId = 4') { throw 'unexpected filter' }
  [pscustomobject]@{ ProcessId = 12; ParentProcessId = 4; CommandLine = $null }
  [pscustomobject]@{ ProcessId = 8; ParentProcessId = 4; CommandLine = 'stand-in' }
  ${error}
}
${script}`,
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
      { ProcessId: 12, ParentProcessId: 4, CommandLine: null },
      { ProcessId: 8, ParentProcessId: 4, CommandLine: "stand-in" },
    ]);
  },
  40_000,
);

it.runIf(process.platform === "win32")(
  "#311: the spelling query requires its sandbox and matches the full folder after CIM filters",
  async () => {
    const dir = "X:\\run's [%_]\\spelling-Abc123\\data";
    vi.mocked(execFileSync).mockReturnValueOnce("[]");
    windowsProcesses(undefined, { dir });
    const [, args, options] = vi.mocked(execFileSync).mock.lastCall!;
    const env = (options as ChildProcesses.ExecFileSyncOptions).env!;
    const { spawnSync } = await vi.importActual<typeof ChildProcesses>("node:child_process");
    const run = (sandbox: string | undefined) =>
      spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `function Get-CimInstance($ClassName, $Filter) {
  if ($Filter -cne "CommandLine LIKE '%spelling-Abc123%'") { throw 'unexpected filter' }
  [pscustomobject]@{ ProcessId=16; ParentProcessId=4; CommandLine='other ' + $env:CLAWTRATE_CHECK_FOLDER + '2' }
  [pscustomobject]@{ ProcessId=20; ParentProcessId=8; CommandLine='other spelling-Abc123' }
  [pscustomobject]@{ ProcessId=24; ParentProcessId=8; CommandLine=$env:CLAWTRATE_CHECK_FOLDER.ToUpperInvariant() }
}
${args![3]}`,
        ],
        {
          encoding: "utf8",
          timeout: 30_000,
          env: { ...env, CLAWTRATE_CHECK_SANDBOX: sandbox },
        },
      );
    const listed = run(env.CLAWTRATE_CHECK_SANDBOX);
    expect(listed.status).toBe(0);
    vi.mocked(execFileSync).mockReturnValueOnce(listed.stdout);
    expect(windowsProcesses(undefined, { dir })).toEqual([
      { pid: 16, ppid: 4, command: "", usesFolder: true },
    ]);
    const missing = run(undefined);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("missing process scope");
    expect(missing.stdout).toBe("");
  },
  40_000,
);

it.runIf(process.platform === "win32")(
  "#312: the Energy Saver queries keep exact creation times and send no command lines back",
  async () => {
    const { spawnSync } = await vi.importActual<typeof ChildProcesses>("node:child_process");
    const read = (scope: Parameters<typeof windowsProcesses>[1]) => {
      vi.mocked(execFileSync).mockReturnValueOnce("[]");
      windowsProcesses(800, scope);
      const [, args, options] = vi.mocked(execFileSync).mock.lastCall!;
      expect(options).toMatchObject({
        timeout: 800,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
      const run = spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `
function Get-CimInstance($ClassName, $Filter) {
  $launch = $Filter -eq 'ProcessId = 8 OR ParentProcessId = 8'
  if (!$launch -and $Filter -cne "ProcessId = 12 OR CommandLine LIKE '%clawtrate-setup-Abc123%'") { throw 'unexpected filter' }
  $created = [DateTime]::FromFileTimeUtc(134000000000000001L)
  [pscustomobject]@{ ProcessId=12; ParentProcessId=8; CreationDate=$created; ExecutablePath='helper'; CommandLine='private' }
  if (!$launch) {
    [pscustomobject]@{ ProcessId=16; ParentProcessId=4; CreationDate=$created; CommandLine='private ' + $env:CLAWTRATE_CHECK_FOLDER + '\\debug.log' }
    [pscustomobject]@{ ProcessId=20; ParentProcessId=4; CreationDate=$created; CommandLine=$env:CLAWTRATE_CHECK_FOLDER.ToUpperInvariant() }
    [pscustomobject]@{ ProcessId=24; ParentProcessId=8; CreationDate=$created; CommandLine='private clawtrate-setup-Abc123' }
  }
}
${args![3]}`,
        ],
        {
          encoding: "utf8",
          timeout: 30_000,
          env: (options as ChildProcesses.ExecFileSyncOptions).env,
        },
      );
      expect(run.status).toBe(0);
      expect(run.stdout).not.toMatch(/private|CommandLine|run folder/);
      return JSON.parse(run.stdout);
    };
    const helper = { ProcessId: 12, ParentProcessId: 8, Created: "134000000000000001" };
    expect(read({ app: 8 })).toEqual([{ ...helper, ExecutablePath: "helper" }]);
    expect(read({ helper: 12, dir: "X:\\run folder\\clawtrate-setup-Abc123\\app-data" })).toEqual([
      { ...helper, UsesFolder: false },
      { ...helper, ProcessId: 16, ParentProcessId: 4, UsesFolder: true },
    ]);
  },
  70_000,
);

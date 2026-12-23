import { execFileSync } from "node:child_process";
import type * as ChildProcesses from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildComputerHelper,
  checkComputerHelper,
  COMPILE,
  compileWindows,
  readImage,
} from "../apps/desktop/packaging/windows/computer-helper.ts";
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

it("bounds the process list's query by the time it is given, at most 5 seconds and never none, and drops what it writes to stderr, alone of the PowerShell calls", () => {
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
  for (const call of vi.mocked(execFileSync).mock.calls.slice(4))
    expect(call[2]).toMatchObject({ stdio: ["ignore", "pipe", "inherit"] });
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

// The Windows computer helper (#2880), built with the Microsoft compiler on the runner. None of
// these cases sends input. The helper is never told which processes are Clawtrate's, so every
// place input could land is unknown, and every send also names a display that can't be current:
// each is refused before SendInput.
describe.runIf(process.platform === "win32")("the Windows computer helper", () => {
  const TOKEN = "0123456789abcdef0123456789abcdef";
  const NO_DISPLAY = "5000 4294967295 1 1 1";
  let folder: string;
  let helper: string;
  let rules: string;
  let real: typeof ChildProcesses;

  beforeAll(async () => {
    real = await vi.importActual<typeof ChildProcesses>("node:child_process");
    // The build runs cl through execFileSync, which this file replaces with a stand-in.
    vi.mocked(execFileSync).mockImplementation(real.execFileSync);
    folder = mkdtempSync(join(tmpdir(), "computer-helper-"));
    helper = join(folder, "computer-helper.exe");
    rules = join(folder, "computer-helper-rules.exe");
    buildComputerHelper(helper);
    compileWindows(
      join(import.meta.dirname, "../apps/desktop/test/windows/computer-helper-rules.c"),
      rules,
      COMPILE,
      [],
    );
  }, 300_000);
  afterAll(() => {
    if (folder) rmSync(folder, { recursive: true, force: true });
  });

  /** The helper on pipes, asked one line at a time. */
  function start() {
    const child = real.spawn(helper, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const lines: string[] = [];
    const waiting: ((line: string) => void)[] = [];
    let errors = "";
    child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    createInterface({ input: child.stdout }).on("line", (line) => {
      const next = waiting.shift();
      if (next) next(line);
      else lines.push(line);
    });
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    const ask = (line: string) =>
      new Promise<string>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`no answer to ${line.split(" ")[0]}`)),
          10_000,
        );
        waiting.push((answer) => {
          clearTimeout(timer);
          resolve(answer);
        });
        child.stdin.write(line + "\n");
      });
    return { child, ask, exited, lines, errors: () => errors };
  }

  it("#2880: the computer helper builds with every protection the build asks for", () => {
    const bytes = readFileSync(helper);
    expect(readImage(bytes).machine).toBe(0x8664);
    expect(checkComputerHelper(bytes)).toEqual([]);
  });

  it("#2880: the computer helper's rules hold under the Microsoft compiler", () => {
    const run = real.spawnSync(rules, [], { encoding: "utf8", timeout: 120_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  }, 150_000);

  it("#2880: the computer helper answers and refuses on the runner, and sends no input", async () => {
    const { ask, child, exited, lines, errors } = start();
    expect(await ask("check")).toMatch(
      /^(ready \d+ [1-9]\d* [1-9]\d* [1-9]\d*|service|locked|dialog|display|unknown)$/,
    );
    expect(await ask("use")).toMatch(/^use (\d+ \d+|unknown)$/);
    expect(await ask("land keyboard")).toBe("land unknown");
    expect(await ask("land 1 1")).toBe("land unknown");
    expect(await ask("mark")).toBe("marked");
    const send = (token: string, generation: number) =>
      `send ${token} ${generation} ${NO_DISPLAY} key 65`;
    expect(await ask(send(TOKEN, 1))).toBe("refused cancelled"); // nothing armed yet
    expect(await ask(`arm ${TOKEN} 5`)).toBe("armed");
    expect(await ask(send("f".repeat(32), 5))).toBe("refused token");
    expect(await ask(send(TOKEN, 4))).toBe("refused token");
    // Armed and current, it is still refused, by the desktop, the session or the display.
    expect(await ask(send(TOKEN, 5))).toMatch(/^refused (service|session|locked|dialog|display)$/);
    expect(await ask(`send ${TOKEN} 5 ${NO_DISPLAY} click 0 0 left 1`)).toMatch(
      /^refused (service|session|locked|dialog|display)$/,
    );
    expect(await ask("cancel")).toBe("cancelled");
    expect(await ask(send(TOKEN, 5))).toBe("refused cancelled");
    // An arm must name a newer generation. Anything else ends the helper, unanswered.
    child.stdin.write(`arm ${TOKEN} 5\n`);
    expect(await exited).toBe(3);
    expect(lines).toEqual([]);
    expect(errors()).toBe("");
  }, 60_000);

  it("#2880: the computer helper exits at the end of input and at any line it doesn't expect, and sends no input", async () => {
    const cases: [string, number][] = [
      ["", 0],
      ["check\n", 0],
      ["bogus\n", 2],
      ["check\r\n", 2],
      ["check \n", 2],
      ["a".repeat(8449), 2],
      [`send ${TOKEN} 1 ${NO_DISPLAY} key 1\n`, 2],
      [`arm ${TOKEN} 2\narm ${TOKEN} 1\n`, 3],
    ];
    for (const [input, code] of cases) {
      const { child, exited, errors } = start();
      child.stdin.end(input);
      expect(await exited, JSON.stringify(input.slice(0, 40))).toBe(code);
      expect(errors()).toBe("");
    }
  }, 120_000);
});

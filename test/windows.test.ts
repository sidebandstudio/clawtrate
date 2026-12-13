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
 * way to print its output, and its end as Node reports it. `streams: false`
 * gives it no standard input and output, as a spawn with other stdio would.
 */
function standInReader({ streams = true } = {}) {
  const child = Object.assign(new EventEmitter(), {
    pid: 4242,
    stdin: streams ? new PassThrough() : null,
    stdout: streams ? new PassThrough() : null,
    kill: vi.fn(() => true),
  });
  const asked: string[] = [];
  child.stdin?.on("data", (chunk) => asked.push(String(chunk)));
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess);
  return {
    child,
    asked,
    print: (out: string) => child.stdout!.write(out),
    ready: () => child.stdout!.write("ready\r\n"),
    end: (status: number | null, signal: string | null) => child.emit("close", status, signal),
  };
}

/** The reader's answer to request `id`: the help text as UTF-8 in base64, or no button. */
const answer = (id: number, text: string | null) =>
  text === null ? `${id}:absent\r\n` : `${id}:found:${Buffer.from(text).toString("base64")}\r\n`;

const outcomes = (reads: OverlayRead[]) =>
  reads.map((read) => ("error" in read ? read.error : read.value));

it("asks one PowerShell for every read, one numbered request a read, and takes an answer printed in pieces", async () => {
  const reader = standInReader();
  const taskbar = taskbarOverlayReader("app.id");
  const reads: OverlayRead[] = [];
  const first = taskbar.read(reads);
  const whole = "ready\r\n" + answer(1, "3 unread");
  for (const piece of [whole.slice(0, 3), whole.slice(3, 12), whole.slice(12)]) reader.print(piece);
  expect(await first).toBe("3 unread");
  const second = taskbar.read(reads);
  reader.print(answer(2, ""));
  expect(await second).toBe("");
  expect(spawn).toHaveBeenCalledTimes(1);
  expect(reader.asked.join("")).toBe("1\n2\n");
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

it("keeps help text with line breaks whole, so neither its first line nor the rest answers a phase", async () => {
  const reader = standInReader();
  const taskbar = taskbarOverlayReader("app.id");
  const set: OverlayRead[] = [];
  const clear: OverlayRead[] = [];
  const first = taskbar.read(set);
  reader.ready();
  reader.print(answer(1, "3 unread\r\nfound:\r\n"));
  expect(await first).toBe("3 unread\r\nfound:\r\n");
  // Nothing of that answer is left to answer the clear phase's read: it waits for its own.
  let settled = false;
  const second = taskbar.read(clear).finally(() => (settled = true));
  await new Promise((resolve) => setImmediate(resolve));
  expect(settled).toBe(false);
  reader.print(answer(2, "3 unread"));
  expect(await second).toBe("3 unread");
  expect(reader.asked.join("")).toBe("1\n2\n");
});

it("never takes an unframed answer, or the lines after it, for a read: the reader is ended and another started", async () => {
  // As the old reader printed help text with a line break: its first line looked like the set
  // phase's answer and the rest like the clear phase's.
  const first = standInReader();
  const taskbar = taskbarOverlayReader("app.id");
  const set: OverlayRead[] = [];
  const read = taskbar.read(set);
  first.ready();
  first.print("found:3 unread\r\nfound:\r\n");
  expect(await read).toBeUndefined();
  expect(first.child.kill).toHaveBeenCalledWith("SIGKILL");
  const second = standInReader();
  const clear: OverlayRead[] = [];
  const next = taskbar.read(clear);
  second.ready();
  second.print(answer(1, "3 unread"));
  expect(await next).toBe("3 unread");
  expect(spawn).toHaveBeenCalledTimes(2);
  expect(outcomes(set)).toEqual(["unexpected output"]);
});

it("ends a reader that answers another request, or none, and keeps none of its text for a later read", async () => {
  const taskbar = taskbarOverlayReader("app.id");
  const reads: OverlayRead[] = [];
  // An answer numbered for another request.
  const wrong = standInReader();
  const first = taskbar.read(reads);
  wrong.ready();
  wrong.print(answer(7, ""));
  expect(await first).toBeUndefined();
  expect(wrong.child.kill).toHaveBeenCalledWith("SIGKILL");
  // An answer to a request no read made, printed between reads, then more of the same.
  const early = standInReader();
  const second = taskbar.read(reads);
  early.ready();
  early.print(answer(1, "3 unread"));
  expect(await second).toBe("3 unread");
  early.print(answer(2, ""));
  await new Promise((resolve) => setImmediate(resolve));
  expect(early.child.kill).toHaveBeenCalledWith("SIGKILL");
  const fresh = standInReader();
  const third = taskbar.read(reads);
  fresh.ready();
  fresh.print(answer(1, "3 unread"));
  expect(await third).toBe("3 unread");
  expect(spawn).toHaveBeenCalledTimes(3);
  expect(outcomes(reads)).toEqual(["unexpected output", "3 unread", "3 unread"]);
});

it("reports no button as null only when the finished search says so", async () => {
  const reader = standInReader();
  const reads: OverlayRead[] = [];
  const read = taskbarOverlayReader("app.id").read(reads);
  reader.ready();
  reader.print(answer(1, null));
  expect(await read).toBeNull();
  expect(reads).toEqual([{ at: expect.any(String), ms: expect.any(Number), value: null }]);
  // Errors end the script before any answer, which it prints only after the whole search.
  const script = vi.mocked(spawn).mock.calls[0]![1]![3]!;
  expect(script.trimStart().startsWith("$ErrorActionPreference = 'Stop'")).toBe(true);
  const printed = script.indexOf("[Console]::Out.WriteLine($(if ($null -ne $found)");
  expect(printed).toBeGreaterThan(script.lastIndexOf("FindFirst"));
});

it("counts any other output as no answer, never as no button, and keeps none of it", async () => {
  const taskbar = taskbarOverlayReader("app.id");
  const reads: OverlayRead[] = [];
  for (const out of [
    "\r\n",
    "Add-Type : C:\\Users\\someone\r\n",
    "1:absent:\r\n",
    "1:found:%%%%\r\n",
    "1:found:QQ\r\n",
    // "A" is QQ==; QR== decodes to it too, but is not what the reader prints.
    "1:found:QR==\r\n",
    // Not UTF-8.
    "1:found:/w==\r\n",
  ]) {
    const reader = standInReader();
    const read = taskbar.read(reads);
    reader.ready();
    reader.print(out);
    expect(await read, JSON.stringify(out)).toBeUndefined();
  }
  // An answer before the reader said it was ready.
  const early = standInReader();
  const read = taskbar.read(reads);
  early.print(answer(1, null));
  expect(await read).toBeUndefined();
  expect(outcomes(reads)).toEqual(Array(8).fill("unexpected output"));
  expect(JSON.stringify(reads)).not.toMatch(/Add-Type|Users|QR|%/);
});

it("counts a read with no answer in 5 seconds as not yet, says whether the reader had loaded UI Automation, and takes the late answer at the next read without asking again", async () => {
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
    reader.ready();
    const second = taskbar.read(reads);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await second).toBeUndefined();
    const third = taskbar.read(reads);
    reader.print(answer(1, "3 unread"));
    expect(await third).toBe("3 unread");
    expect(reader.asked.join("")).toBe("1\n");
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(outcomes(reads)).toEqual(["timed out starting", "timed out", "3 unread"]);
  } finally {
    vi.useRealTimers();
  }
});

it("never answers a phase's read with a search another phase asked for", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const old = standInReader();
    const taskbar = taskbarOverlayReader("app.id");
    const set: OverlayRead[] = [];
    const first = taskbar.read(set);
    old.ready();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await first).toBeUndefined();
    // The clear phase starts while the set phase's search is still going.
    const fresh = standInReader();
    const clear: OverlayRead[] = [];
    const second = taskbar.read(clear);
    expect(old.child.kill).toHaveBeenCalledWith("SIGKILL");
    old.print(answer(1, ""));
    fresh.ready();
    fresh.print(answer(1, "3 unread"));
    expect(await second).toBe("3 unread");
    expect(outcomes(set)).toEqual(["timed out"]);
    expect(outcomes(clear)).toEqual(["3 unread"]);
  } finally {
    vi.useRealTimers();
  }
});

it("records the read still waiting when the check closes the reader at its poll's cutoff, at once and only once", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const taskbar = taskbarOverlayReader("app.id");
    const searching = standInReader();
    const reads: OverlayRead[] = [];
    const read = taskbar.read(reads);
    searching.ready();
    await vi.advanceTimersByTimeAsync(2_000);
    taskbar.close();
    // Kept before anything else runs: the report is written right after.
    expect(reads).toEqual([{ at: expect.any(String), ms: 2_000, error: "no answer at cutoff" }]);
    expect(searching.child.kill).toHaveBeenCalledWith("SIGKILL");
    searching.end(null, "SIGKILL");
    expect(await read).toBeUndefined();
    taskbar.close();
    expect(reads.length).toBe(1);

    const starting = standInReader();
    const more: OverlayRead[] = [];
    const late = taskbar.read(more);
    await vi.advanceTimersByTimeAsync(1_500);
    taskbar.close();
    starting.end(null, "SIGKILL");
    expect(await late).toBeUndefined();
    expect(outcomes(more)).toEqual(["no answer at cutoff, starting"]);
  } finally {
    vi.useRealTimers();
  }
});

// A real Windows PowerShell, with Add-Type replaced by a stand-in that fails as
// a .NET call does: the reader's own script then never loads UI Automation. Only
// the script's error preference ends it there; without that, it goes on to
// say it is ready and answer absent. The marker is joined when the call runs, so
// an error that merely quotes the stand-in's line doesn't carry it.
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
      { encoding: "utf8", input: "1\n", timeout: 30_000 },
    );
    expect(run.status).toBe(1);
    expect(run.stderr.includes("synthetic-uia-load-failed")).toBe(true);
    expect(run.stdout.includes("absent")).toBe(false);
    expect(run.stdout.includes("ready")).toBe(false);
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

it("records a spawn that throws, or a reader without its pipes, as a failed read, and tries again at the next", async () => {
  const taskbar = taskbarOverlayReader("app.id");
  const reads: OverlayRead[] = [];
  vi.mocked(spawn).mockImplementationOnce(() => {
    throw Object.assign(new Error("spawn C:\\Users\\someone EPERM"), { code: "EPERM" });
  });
  expect(await taskbar.read(reads)).toBeUndefined();
  const piped = standInReader({ streams: false });
  expect(await taskbar.read(reads)).toBeUndefined();
  expect(piped.child.kill).toHaveBeenCalledWith("SIGKILL");
  const reader = standInReader();
  const read = taskbar.read(reads);
  reader.ready();
  reader.print(answer(1, ""));
  expect(await read).toBe("");
  expect(spawn).toHaveBeenCalledTimes(3);
  expect(outcomes(reads)).toEqual(["failed with EPERM", "failed", ""]);
  expect(JSON.stringify(reads)).not.toMatch(/Users|spawn/);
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

/** Node's error when Windows refuses to end a process: the child emits it, and its kill returns false. */
const refused = () => Object.assign(new Error("kill EPERM"), { code: "EPERM", syscall: "kill" });

it("keeps a reader whose kill Windows refused until its PowerShell closes, and ends it again when the check closes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const old = standInReader();
    old.child.kill.mockImplementation(() => (old.child.emit("error", refused()), false));
    const taskbar = taskbarOverlayReader("app.id");
    const set: OverlayRead[] = [];
    const first = taskbar.read(set);
    old.ready();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await first).toBeUndefined();
    // The clear phase asks a new reader, and the set phase's PowerShell refuses to end.
    const fresh = standInReader();
    const clear: OverlayRead[] = [];
    const second = taskbar.read(clear);
    expect(old.child.kill).toHaveBeenCalledTimes(1);
    fresh.ready();
    fresh.print(answer(1, ""));
    expect(await second).toBe("");
    taskbar.close();
    expect(old.child.kill).toHaveBeenCalledTimes(2);
    expect(fresh.child.kill).toHaveBeenCalledTimes(1);
    // Closed, neither is ended again.
    old.end(null, "SIGKILL");
    fresh.end(null, "SIGKILL");
    taskbar.close();
    expect(old.child.kill).toHaveBeenCalledTimes(2);
    expect(fresh.child.kill).toHaveBeenCalledTimes(1);
    expect(outcomes(set)).toEqual(["timed out"]);
    expect(outcomes(clear)).toEqual([""]);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a reader that failed with a child error while its PowerShell ran on, through the next read's retry, and ends it when the check closes", async () => {
  const taskbar = taskbarOverlayReader("app.id");
  const reads: OverlayRead[] = [];
  const failed = standInReader();
  const first = taskbar.read(reads);
  failed.ready();
  failed.child.emit("error", refused());
  expect(await first).toBeUndefined();
  const next = standInReader();
  const second = taskbar.read(reads);
  next.ready();
  next.print(answer(1, "3 unread"));
  expect(await second).toBe("3 unread");
  // A third reader, after the second refused its kill, while the first has still not closed.
  next.child.kill.mockImplementation(() => (next.child.emit("error", refused()), false));
  next.print("unframed\r\n");
  await new Promise((resolve) => setImmediate(resolve));
  expect(next.child.kill).toHaveBeenCalledTimes(1);
  const last = standInReader();
  const third = taskbar.read(reads);
  last.ready();
  last.print(answer(1, "3 unread"));
  expect(await third).toBe("3 unread");
  taskbar.close();
  for (const each of [failed, next, last]) expect(each.child.kill).toHaveBeenCalledWith("SIGKILL");
  expect(next.child.kill).toHaveBeenCalledTimes(2);
  expect(outcomes(reads)).toEqual(["failed with EPERM", "3 unread", "3 unread"]);
  expect(JSON.stringify(reads)).not.toMatch(/kill/);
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
  reader.ready();
  reader.print(answer(1, null));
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

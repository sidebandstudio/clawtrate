// The Windows lookup that `list` uses, run for real with Windows' own PowerShell: on this test's
// own process, and on a child of its own that exits when asked. Nothing else is looked up, and no
// other PID is read: from the child's start until a test's checks end, nothing returns to the
// event loop, so Node keeps the child's handle open and its PID stays the child's, even after it
// exits. Elsewhere these are skipped.
import type * as ChildProcess from "node:child_process";
import { once } from "node:events";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Lookup } from "../src/state-guard.ts";

// Every PowerShell run of the lookup is the real one, kept with how it ended.
vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof ChildProcess>();
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) };
});

const real = await vi.importActual<typeof ChildProcess>("node:child_process");
const { spawnSync } = await import("node:child_process");
const { processVerdict, windowsIdentity } = await import("../src/state-guard.ts");
const { tempDir } = await import("./fixtures.ts");

const runs = vi.mocked(spawnSync);
const statuses = () =>
  runs.mock.results.map((result) => (result.value as { status: unknown }).status);

/** What the lookup records for a process: its creation time to 100 ns, in UTC. */
const WINDOWS_IDENTITY = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{7})Z$/;

/** A recorded identity as Windows keeps the time: 100 ns intervals since 1601. */
function ticksOf(identity: string): string {
  const [, second, fraction] = WINDOWS_IDENTITY.exec(identity)!;
  const since1970 = BigInt(Date.parse(`${second}Z`)) * 10_000n + BigInt(fraction!);
  return String(since1970 + 116_444_736_000_000_000n);
}

function identityOf(found: Lookup): string {
  expect(found).toEqual({ state: "alive", identity: expect.stringMatching(WINDOWS_IDENTITY) });
  return (found as { identity: string }).identity;
}

/** The child: it runs until the file named after it exists, and for a minute at most. */
const UNTIL_STOPPED = [
  "const { existsSync } = require('node:fs');",
  "const stop = process.argv[1];",
  "setInterval(() => existsSync(stop) && process.exit(0), 10);",
  "setTimeout(() => process.exit(0), 60_000);",
].join(" ");

/** How long a child may take to exit, and how long Windows' own wait for one lasts. */
const WAIT_MS = 20_000;

async function within(exited: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(resolve, ms, false)));
  try {
    return await Promise.race([exited.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs `use` on a child of this test's own. Then, whatever `use` did, it asks the child to stop
 * and waits for it to exit. Only a child that hasn't exited by then is ended, through its own
 * handle.
 */
async function withChild(
  use: (child: ChildProcess.ChildProcess, stop: () => void) => void,
): Promise<ChildProcess.ChildProcess> {
  const file = join(tempDir("clawtrate-native-identity-"), "stop");
  const stop = () => {
    if (!existsSync(file)) writeFileSync(file, "");
  };
  // An environment of its own: Node adds the few variables Windows needs, such as SystemRoot, PATH
  // and TEMP, so nothing this process inherited, such as NODE_OPTIONS, reaches the child.
  const child = real.spawn(process.execPath, ["-e", UNTIL_STOPPED, file], {
    env: {},
    stdio: "ignore",
    windowsHide: true,
  });
  const exited = once(child, "exit");
  let failure: { error: unknown } | undefined;
  try {
    use(child, stop);
  } catch (error) {
    failure = { error };
  }
  try {
    stop();
  } catch (error) {
    failure ??= { error };
  }
  if (!(await within(exited, WAIT_MS))) {
    child.kill();
    if (!(await within(exited, WAIT_MS))) {
      throw new Error(`child ${child.pid} did not exit`, { cause: failure?.error });
    }
  }
  if (failure) throw failure.error;
  return child;
}

/**
 * Windows' own wait, up to WAIT_MS, on a handle of its own to `pid`, apart from the lookup under
 * test and from Node, which reports a PID gone once its exit code is set, before its handle is
 * signalled. Once the handle is signalled, it prints the creation time read on that handle.
 */
function signalled(pid: number): { status: number | null; created: string } {
  const root = realpathSync.native("\\\\?\\GLOBALROOT\\SystemRoot");
  const kernel32 = (name: string, returns: string, takes: string) =>
    `$kernel.DefinePInvokeMethod('${name}', 'kernel32.dll', 'Public, Static, PinvokeImpl', 'Standard', ${returns}, [Type[]]@(${takes}), 'Winapi', 'Unicode').SetImplementationFlags('PreserveSig')`;
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$kernel = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('ChildWait'), 'Run').DefineDynamicModule('ChildWait').DefineType('Kernel32', 'Public, Class')",
    kernel32("OpenProcess", "[IntPtr]", "[UInt32], [Boolean], [UInt32]"),
    kernel32("GetProcessTimes", "[Boolean]", `[IntPtr]${", [Int64].MakeByRefType()".repeat(4)}`),
    kernel32("WaitForSingleObject", "[UInt32]", "[IntPtr], [UInt32]"),
    kernel32("CloseHandle", "[Boolean]", "[IntPtr]"),
    "$kernel = $kernel.CreateType()",
    `$handle = $kernel::OpenProcess(0x101000, $false, ${pid})`,
    "if ($handle -eq [IntPtr]::Zero) { exit 2 }",
    "$created = [Int64]0; $unused = [Int64]0",
    "$read = $kernel::GetProcessTimes($handle, [ref]$created, [ref]$unused, [ref]$unused, [ref]$unused)",
    `$wait = $kernel::WaitForSingleObject($handle, ${WAIT_MS})`,
    "$null = $kernel::CloseHandle($handle)",
    "if (-not $read) { exit 3 }",
    // WAIT_OBJECT_0: signalled. A timeout or a failure is not.
    "if ($wait -ne 0) { exit 5 }",
    "[Console]::Out.Write($created.ToString([Globalization.CultureInfo]::InvariantCulture))",
  ].join("\n");
  const result = real.spawnSync(
    `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", timeout: 2 * WAIT_MS, windowsHide: true, env: { SystemRoot: root } },
  );
  return { status: result.status, created: result.stdout };
}

beforeEach(() => {
  runs.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe.skipIf(process.platform !== "win32")("Windows' own process lookup, run for real", () => {
  it("reads this process as running, with the same creation time each time", () => {
    const lookup = windowsIdentity();
    const identity = identityOf(lookup(process.pid));
    expect(lookup(process.pid)).toEqual({ state: "alive", identity });
    expect(processVerdict(process.pid, identity, lookup).state).toBe("alive");
    expect(statuses()).toEqual([0, 0, 0]);
  }, 60_000);

  it("reads its child while it runs, and once its handle is signalled never as running, though the handle is still open", async () => {
    const lookup = windowsIdentity();
    const child = await withChild((child, stop) => {
      const pid = child.pid!;
      const identity = identityOf(lookup(pid));
      stop();
      // The same process, by its creation time on Windows' own handle, and that handle signalled.
      expect(signalled(pid)).toEqual({ status: 0, created: ticksOf(identity) });
      // The kernel's own answer: gone, so PowerShell isn't run.
      expect(lookup(pid)).toEqual({ state: "exited", how: "absent" });
      expect(statuses()).toEqual([0]);
      // It exits between the kernel's first look and PowerShell's. No real exit can be timed to
      // fall between them, so the first answer is the one the kernel gave while the child ran.
      // PowerShell opens the exited child and reads its creation time, but doesn't print it; only
      // the kernel's second look then says it is gone.
      const kernel = vi.spyOn(process, "kill");
      kernel.mockImplementationOnce(() => true);
      expect(lookup(pid)).toEqual({ state: "exited", how: "absent" });
      expect(statuses()).toEqual([0, 4]);
      kernel.mockImplementationOnce(() => true);
      expect(processVerdict(pid, identity, lookup).state).toBe("dead");
      expect(statuses()).toEqual([0, 4, 4]);
    });
    expect([child.exitCode, child.signalCode]).toEqual([0, null]);
  }, 90_000);

  it("reads this process as neither running nor exited when the wait on its handle fails", () => {
    // Opened without SYNCHRONIZE, the handle can't be waited on, so Windows answers WAIT_FAILED.
    runs.mockImplementationOnce(((program: string, argv: string[], options: object) =>
      real.spawnSync(
        program,
        argv.map((arg) => arg.replace("OpenProcess(0x101000,", "OpenProcess(0x1000,")),
        options,
      )) as typeof real.spawnSync);
    expect(windowsIdentity()(process.pid)).toEqual({
      state: "unknown",
      reason: `PowerShell for pid ${process.pid} exited with 5`,
    });
    expect(statuses()).toEqual([5]);
  }, 60_000);
});

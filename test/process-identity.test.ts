// A process is identified by the system's own ps, run by its fixed path with a
// fixed environment, so a PATH or a locale of the caller's can't change which
// program answers or how it writes the start time. On Windows a lookup learns
// only whether the kernel has the PID.
import type * as ChildProcess from "node:child_process";
import type * as Fs from "node:fs";
import { afterEach, expect, it, vi } from "vitest";

const launch = vi.hoisted(() =>
  vi.fn(() => ({ error: undefined, status: 0, stdout: "S Mon Nov 16 21:27:01 2026\n" })),
);
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof ChildProcess>()),
  spawnSync: launch,
}));
// Which system tools are present, and where the kernel's link to the running Windows leads, so
// each system's choice and each Windows layout can be checked on any system. Nothing found
// unless a test says so.
const present = vi.hoisted(() => vi.fn((_path: string) => false));
const resolve = vi.hoisted(() =>
  vi.fn((path: string): string => {
    throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
  }),
);
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof Fs>();
  const realpathSync = Object.assign(
    (...args: Parameters<typeof fs.realpathSync>) => fs.realpathSync(...args),
    { native: resolve },
  );
  return { ...fs, existsSync: present, realpathSync };
});

const { ownIdentity, processIdentity, processVerdict, systemIdentity } =
  await import("../e2e/processes.ts");

const SYSTEM_ROOT = "\\\\?\\GLOBALROOT\\SystemRoot";
const powerShellIn = (root: string) => `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
/** 2026-11-16T21:27:01.1234567Z as Windows keeps it: 100 ns intervals since 1601. */
const CREATED = 134393380211234567n;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  launch.mockReset();
  present.mockReset();
  resolve.mockReset();
});

type Launch = [string, string[], { env: NodeJS.ProcessEnv; timeout: number; windowsHide: boolean }];
const launched = (call = 0) => launch.mock.calls[call] as unknown as Launch;

function onlyPresent(...paths: string[]) {
  present.mockImplementation((path) => paths.includes(path));
}

/** The running Windows is in `root`, as the kernel's link says, with its PowerShell there. */
function windowsIn(root: string, ...alsoPresent: string[]) {
  resolve.mockImplementation((path) => {
    if (path === SYSTEM_ROOT) return root;
    throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
  });
  onlyPresent(powerShellIn(root), ...alsoPresent);
}

function printed(stdout: string) {
  launch.mockReturnValue({ error: undefined, status: 0, stdout });
}

/** The kernel's answers to signal 0, in turn: an error code, or none when the PID exists. */
function kernel(...answers: Array<string | null>) {
  return vi.spyOn(process, "kill").mockImplementation(() => {
    const code = answers.length > 1 ? answers.shift() : answers[0];
    if (!code) return true;
    throw Object.assign(new Error(code), { code });
  });
}

it("S5: setup identifies processes by absolute system ps with a fixed environment", () => {
  onlyPresent("/bin/ps", "/usr/bin/ps");
  vi.spyOn(process, "kill").mockReturnValue(true);
  vi.stubEnv("PATH", "/tmp/elsewhere");
  vi.stubEnv("LANG", "de_DE.UTF-8");
  try {
    expect(systemIdentity("linux")(4343)).toEqual({
      state: "alive",
      identity: "2026-11-16T21:27:01Z",
    });
  } finally {
    vi.unstubAllEnvs();
  }
  expect(launch).toHaveBeenCalledTimes(1);
  const [program, argv, options] = launched();
  expect(["/bin/ps", "/usr/bin/ps"]).toContain(program);
  expect(argv).toEqual(["-o", "stat=", "-o", "lstart=", "-p", "4343"]);
  expect(Object.hasOwn(options.env, "PATH")).toBe(false);
  expect(Object.hasOwn(options.env, "LANG")).toBe(false);
  expect(options.env.LC_ALL).toBe("C");
});

it("F-492: a start identity is the same in any time zone, and one recorded in a local zone is unknown", () => {
  onlyPresent("/bin/ps", "/usr/bin/ps");
  vi.spyOn(process, "kill").mockReturnValue(true);
  const seen: Array<string | undefined> = [];
  for (const zone of ["America/New_York", "Asia/Tokyo", undefined]) {
    if (zone) vi.stubEnv("TZ", zone);
    launch.mockClear();
    expect(systemIdentity("darwin")(4343)).toEqual({
      state: "alive",
      identity: "2026-11-16T21:27:01Z",
    });
    seen.push(launched()[2].env.TZ);
    vi.unstubAllEnvs();
  }
  // ps always reads in UTC, whatever zone the caller has.
  expect(seen).toEqual(["UTC", "UTC", "UTC"]);
  const identify = () => ({ state: "alive" as const, identity: "2026-11-16T21:27:01Z" });
  expect(processVerdict(4343, "2026-11-16T21:27:01Z", identify).state).toBe("alive");
  // A marker or run record of an earlier version, in its writer's local time: neither a match
  // nor a mismatch, so nothing is started over, signalled or deleted on its word.
  expect(processVerdict(4343, "Mon Nov 16 21:27:01 2026", identify).state).toBe("unknown");
  expect(processVerdict(4343, "Mon Nov 16 16:27:01 2026", identify).state).toBe("unknown");
});

it.each(["absent", "zombie"] as const)(
  "an older run can be cleaned up when its recorded PID is %s",
  (how) => {
    expect(
      processVerdict(4343, "Mon Nov 16 21:27:01 2026", () => ({ state: "exited", how })),
    ).toEqual({ state: "dead" });
  },
);

it("each system uses its own lookup: ps on macOS and Linux, none on Windows", () => {
  windowsIn("C:\\Windows", "/bin/ps", "/usr/bin/ps");
  vi.spyOn(process, "kill").mockReturnValue(true);
  for (const platform of ["win32", "darwin", "linux"] as const) systemIdentity(platform)(4343);
  expect(launch.mock.calls.map((_, call) => launched(call)[0])).toEqual(["/bin/ps", "/bin/ps"]);
  // This system's lookups are the ones for the system it runs on.
  const windows = process.platform === "win32";
  launch.mockClear();
  processIdentity(4343);
  expect(launch.mock.calls.map((_, call) => launched(call)[0])).toEqual(windows ? [] : ["/bin/ps"]);
});

it("on Windows, a decision learns only the kernel's proof of absence, and nothing is run", () => {
  windowsIn("C:\\Windows", "/bin/ps", "/usr/bin/ps");
  printed(String(CREATED));
  const decide = systemIdentity("win32");
  // Alive, someone else's, or not checkable: unknown, never an identity to act on.
  for (const exists of [null, "EPERM", "EINVAL"]) {
    kernel(exists);
    expect(decide(4343).state).toBe("unknown");
  }
  kernel("ESRCH");
  expect(decide(4343)).toEqual({ state: "exited", how: "absent" });
  const signals = kernel(null);
  expect(decide(0).state).toBe("unknown");
  expect(signals.mock.calls.every(([, signal]) => signal === 0)).toBe(true);
  // So this process can't record itself, and a start can't begin on Windows.
  expect(() => ownIdentity(decide, 0)).toThrow("could not determine this process's start time");
  expect(launch).not.toHaveBeenCalled();
  expect(resolve).not.toHaveBeenCalled();
  expect(present).not.toHaveBeenCalled();
});

const LIVE = "2026-11-16T21:27:01.1234567Z";

it("on macOS and Linux, start times compare as before", () => {
  const ps = () => ({ state: "alive" as const, identity: "2026-11-16T21:27:01Z" });
  expect(processVerdict(4343, "2026-11-16T21:27:01Z", ps).state).toBe("alive");
  expect(processVerdict(4343, "2026-11-16T21:27:02Z", ps).state).toBe("dead");
  expect(processVerdict(4343, LIVE, ps).state).toBe("dead");
});

// Nothing may automate a packaged app without the sandbox switch: started
// with none of the markers, it is a person's app and looks at the real
// computer (docs/development/setup.md). Every launch of the packaged app the
// launch check makes carries `--clawtrate-setup-sandbox`.
import { ChildProcess, spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  exitedWithin,
  launchArgs,
  launchPlace,
  recordExit,
  reportExit,
  setupSandbox,
  windowsQuitProblem,
  withCheckBundle,
} from "../e2e-packaged/global-setup.ts";
import { APP_ID } from "../apps/desktop/src/main/identity.ts";

const ROOT = join(import.meta.dirname, "..");

describe("the packaged app's launches", () => {
  it("refuses a person's Clawtrate, or any bundle not built for the check, before touching preferences", () => {
    const use = vi.fn();
    const check = `${APP_ID}.check.0123456789abcdef`;
    for (const refused of [
      APP_ID,
      `${APP_ID}.check`,
      `${APP_ID}.check.0123456789ABCDEF`,
      `${check}0`,
      check.slice(0, -1),
      `${check}\n`,
      `x${check}`,
      check.replace("dev.", "devX"),
    ]) {
      expect(() => withCheckBundle(refused, use), refused).toThrow(/only a check build/);
    }
    expect(use).not.toHaveBeenCalled();
  });

  it("hands the preference work a check build's identifier and no other", () => {
    const use = vi.fn(() => "ran");
    const check = `${APP_ID}.check.0123456789abcdef`;
    expect(withCheckBundle(check, use)).toBe("ran");
    expect(use.mock.calls).toEqual([[check]]);
  });

  it("starts the Mac run, the only code that touches preferences, through that guard alone", () => {
    const source = readFileSync(join(ROOT, "e2e-packaged/global-setup.ts"), "utf8");
    expect(source.match(/\bmacSetup\(/g)).toHaveLength(2);
    expect(source).toContain(
      "withCheckBundle(bundleIdentifier(app), (domain) => macSetup(app, domain))",
    );
    expect(source.match(/\bpreferencesForgetter\(/g)).toHaveLength(2);
    expect(source.indexOf("preferencesForgetter(domain)")).toBeGreaterThan(
      source.indexOf("async function macSetup("),
    );
    // Every file at any depth, the real update check's folder too.
    for (const entry of readdirSync(join(ROOT, "e2e-packaged"), {
      recursive: true,
      withFileTypes: true,
    }).filter((each) => each.isFile())) {
      const file = entry.name;
      const text = readFileSync(join(entry.parentPath, file), "utf8");
      const uses = (text.match(/"defaults"|Library\/Preferences/g) ?? []).length;
      expect(uses, file).toBe(file === "global-setup.ts" ? 2 : 0);
    }
  });

  it("on Windows, replaces the inherited profile, AppData and temporary folders whatever their case", () => {
    const names = ["Home", "UserProfile", "HomeDrive", "HomePath", "AppData", "LocalAppData"];
    const inherited = {
      Path: "C:\\Windows",
      ...Object.fromEntries(names.map((name) => [name, "C:\\inherited"])),
      ...Object.fromEntries(["tmpdir", "temp", "tmp"].map((name) => [name, "C:\\Temp"])),
    };
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-windows-place-"));
    try {
      const { env } = launchPlace(dir, "win32", inherited);
      const home = join(dir, "home");
      const tmp = join(dir, "tmp");
      expect(env).toEqual({
        Path: "C:\\Windows",
        HOME: home,
        USERPROFILE: home,
        HOMEDRIVE: expect.any(String),
        HOMEPATH: expect.any(String),
        APPDATA: join(home, "AppData", "Roaming"),
        LOCALAPPDATA: join(home, "AppData", "Local"),
        TMPDIR: tmp,
        TEMP: tmp,
        TMP: tmp,
      });
      expect(env.HOMEDRIVE! + env.HOMEPATH!).toBe(home);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("on macOS, points the app's Library at the run's home, which HOME alone does not", () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-mac-place-"));
    try {
      const { env } = launchPlace(dir, "darwin", { CFFIXED_USER_HOME: "/inherited/home" });
      expect(env.CFFIXED_USER_HOME).toBe(join(dir, "home"));
      expect(env.HOME).toBe(join(dir, "home"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("#6985: on Linux, puts the app's XDG folders in the run's own, keeps the X server and the session bus, and leaves out a Wayland session", () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-linux-place-"));
    try {
      const { env } = launchPlace(dir, "linux", {
        PATH: "/usr/bin",
        DISPLAY: ":99",
        XAUTHORITY: "/tmp/xvfb-run.abc/Xauthority",
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/dbus-abc",
        WAYLAND_DISPLAY: "wayland-0",
        XDG_SESSION_TYPE: "wayland",
        XDG_CONFIG_HOME: "/inherited/.config",
        XDG_DATA_HOME: "/inherited/.local/share",
        XDG_CACHE_HOME: "/inherited/.cache",
        XDG_STATE_HOME: "/inherited/.local/state",
        XDG_RUNTIME_DIR: "/run/user/1000",
      });
      const home = join(dir, "home");
      const tmp = join(dir, "tmp");
      const folders = {
        XDG_CONFIG_HOME: join(home, ".config"),
        XDG_DATA_HOME: join(home, ".local", "share"),
        XDG_CACHE_HOME: join(home, ".cache"),
        XDG_STATE_HOME: join(home, ".local", "state"),
        XDG_RUNTIME_DIR: join(dir, "runtime"),
      };
      expect(env).toEqual({
        PATH: "/usr/bin",
        DISPLAY: ":99",
        XAUTHORITY: "/tmp/xvfb-run.abc/Xauthority",
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/dbus-abc",
        HOME: home,
        ...folders,
        TMPDIR: tmp,
        TEMP: tmp,
        TMP: tmp,
      });
      for (const folder of Object.values(folders)) {
        expect(statSync(folder).isDirectory(), folder).toBe(true);
        if (process.platform !== "win32") expect(statSync(folder).mode & 0o777, folder).toBe(0o700);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Windows keeps no mode bits.
  it.runIf(process.platform !== "win32")(
    "#6985: puts the app's setup sandbox in folders no other account can write to, whatever the umask",
    () => {
      // A group may write what this account makes under 002, the umask of an Ubuntu desktop's
      // user, and the app keeps no update under such a folder.
      const umask = process.umask(0o002);
      onTestFinished(() => void process.umask(umask));
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "clawtrate-setup-place-")));
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
      const { appData } = setupSandbox(dir, "e2e-0123abcd");
      const folders: string[] = [];
      for (let folder = appData; folder !== dir; folder = dirname(folder)) folders.push(folder);
      expect(folders).toHaveLength(3);
      for (const folder of folders) expect(statSync(folder).mode & 0o777, folder).toBe(0o700);
    },
  );

  it("always carry the sandbox switch, beside the data folder and the debugging port", () => {
    expect(launchArgs("/data", "/tmp/run/sandbox.json", "/checkout")).toEqual([
      "--user-data-dir=/data",
      "--remote-debugging-port=0",
      "--clawtrate-setup-sandbox=/tmp/run/sandbox.json",
      "--clawtrate-setup-checkout=/checkout",
    ]);
  });

  it("every spawn of the packaged executable in the launch check names a sandbox", () => {
    const folder = join(ROOT, "e2e-packaged");
    const launches: string[] = [];
    for (const file of readdirSync(folder).filter((name) => name.endsWith(".ts"))) {
      const lines = readFileSync(join(folder, file), "utf8").split("\n");
      lines.forEach((line, index) => {
        if (!/spawn\(|gatedSpawn\(/.test(line)) return;
        const call = lines.slice(index, index + 8).join("\n");
        if (!/packagedExecutable\(|\bexe\b/.test(call)) return;
        launches.push(`${file}:${index + 1}`);
        expect(call, `${file}:${index + 1}`).toMatch(/launchArgs\(|--clawtrate-setup-sandbox=/);
      });
    }
    // The Mac and Windows launches, the second instance and the newer Mac build.
    expect(launches.length).toBeGreaterThanOrEqual(4);
  });

  it("every packaged launch, the second included, gets the run's own home, temporary folder and working folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-launch-place-"));
    try {
      const place = launchPlace(dir);
      expect(place.cwd).toBe(join(dir, "work"));
      expect(place.env.HOME).toBe(join(dir, "home"));
      expect(place.env.TMPDIR).toBe(join(dir, "tmp"));
      expect(Object.keys(place.env).filter((key) => key.startsWith("CLAWTRATE_"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const folder = join(ROOT, "e2e-packaged");
    let launches = 0;
    for (const file of readdirSync(folder).filter((name) => name.endsWith(".ts"))) {
      const lines = readFileSync(join(folder, file), "utf8").split("\n");
      lines.forEach((line, index) => {
        if (!/spawn\(|gatedSpawn\(/.test(line)) return;
        const call = lines.slice(index, index + 12).join("\n");
        if (!/packagedExecutable\(|\bexe\b/.test(call)) return;
        launches += 1;
        expect(call, `${file}:${index + 1}`).toMatch(/cwd: place\.cwd/);
        expect(call, `${file}:${index + 1}`).toMatch(/env: place\.env/);
      });
    }
    expect(launches).toBeGreaterThanOrEqual(4);
  });

  it("an app that exited before its teardown asked is seen as exited, from the exit recorded at its spawn", async () => {
    const child = recordExit(spawn(process.execPath, ["-e", ""], { stdio: "ignore" }));
    await new Promise((resolve) => setTimeout(resolve, 500));
    const started = Date.now();
    expect(await exitedWithin(child, 5_000)).toBe(true);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("reports how the app ended to the test that quit it, which runs in another process", async () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-exit-"));
    try {
      const file = join(dir, "app-exit.json");
      const cases: [string, { code: number | null; signal: string | null }][] = [
        ["process.exit(0)", { code: 0, signal: null }],
        ["process.exit(3)", { code: 3, signal: null }],
      ];
      // libuv sends no SIGSEGV on Windows: the child would throw and exit 1.
      if (process.platform !== "win32")
        cases.push(["process.kill(process.pid, 'SIGSEGV')", { code: null, signal: "SIGSEGV" }]);
      for (const [script, ended] of cases) {
        rmSync(file, { force: true });
        const child = spawn(process.execPath, ["-e", script], { stdio: "ignore" });
        reportExit(child, file);
        await new Promise((resolve) => child.once("exit", resolve));
        expect(existsSync(file), script).toBe(true);
        expect(JSON.parse(readFileSync(file, "utf8")), script).toEqual(ended);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an app still running at the end of the wait has not exited", async () => {
    const child = recordExit(
      spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { stdio: "ignore" }),
    );
    try {
      expect(await exitedWithin(child, 300)).toBe(false);
    } finally {
      process.kill(child.pid!, "SIGKILL");
    }
  });

  it("the launch check signals a PID only for the run's own app, never one a process list showed", () => {
    // A command line says only how a process was started, and a PID can be reused. A child the
    // check started is ended through its own handle, and a helper still listed fails the test.
    const source = readFileSync(join(ROOT, "e2e-packaged/launch.spec.ts"), "utf8");
    const targets = [...source.matchAll(/process\.kill\(\s*([^,)]+)/g)].map(([, pid]) => pid);
    expect(targets.length).toBeGreaterThan(0);
    expect(new Set(targets)).toEqual(new Set(["APP_PID"]));
  });
});

// Windows can end the app before Node reports how it ended (#326): until the
// exit event, its exit code reads null, which is no answer about the quit.
describe("the Windows packaged quit", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** A recorded app whose PID the system already says is gone, before Node reports its exit. */
  function childWithGonePid() {
    vi.useFakeTimers();
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("no such process"), { code: "ESRCH" });
    });
    return recordExit(Object.assign(new ChildProcess(), { pid: 42 }));
  }

  /** In Node's own order: the exit code and signal are set, then the exit event. */
  function nodeReportsExit(child: ChildProcess, code: number | null, signal: string | null) {
    Object.assign(child, { exitCode: code, signalCode: signal });
    child.emit("exit", code, signal);
  }

  it("waits for Node to report the exit of an app whose PID is gone, then accepts exit 0", async () => {
    const child = childWithGonePid();
    const settled = vi.fn();
    const problem = windowsQuitProblem(child).then((found) => (settled(), found));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled, "judged before Node reported the exit").not.toHaveBeenCalled();
    expect(child.listenerCount("exit"), "a listener added for the wait").toBe(1);
    nodeReportsExit(child, 0, null);
    expect(await problem).toBeNull();
    expect(vi.getTimerCount(), "the deadline still running after the exit").toBe(0);
  });

  it("reports a timeout if the PID is gone but Node never reports an exit", async () => {
    const child = childWithGonePid();
    const settled = vi.fn();
    void windowsQuitProblem(child).then(settled);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith(
      `the app (pid ${child.pid}) did not quit within 15 seconds`,
    );
    expect(vi.getTimerCount()).toBe(0);
    expect(child.listenerCount("exit"), "only the exit recorded at spawn").toBe(1);
  });

  it("judges an app that already exited by the code Node recorded, without waiting", async () => {
    const child = recordExit(
      spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore", windowsHide: true }),
    );
    await new Promise((resolve) => child.once("exit", resolve));
    vi.useFakeTimers();
    expect(await windowsQuitProblem(child)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects a nonzero exit", async () => {
    const child = recordExit(
      spawn(process.execPath, ["-e", "process.exit(7)"], { stdio: "ignore", windowsHide: true }),
    );
    expect(await windowsQuitProblem(child)).toBe("the app exited with 7");
  });

  it("rejects an app ended by a signal", async () => {
    const child = recordExit(
      spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], {
        stdio: "ignore",
        windowsHide: true,
      }),
    );
    child.kill("SIGKILL");
    expect(await windowsQuitProblem(child)).toBe("the app exited with SIGKILL");
  });
});

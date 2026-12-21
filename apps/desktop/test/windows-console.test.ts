// A packaged Windows app that Electron attached to a console starts again apart from it (#312). The
// packaged launch check (e2e-packaged/console-close.spec.ts) closes a real console; these are the
// decision and the order of the calls, with stand-ins for Chromium's switches and Electron's app.
import { afterEach, expect, it, vi } from "vitest";
import {
  leaveConsole,
  leavesConsole,
  logsToStandardError,
  NO_ATTACH,
  type Switches,
} from "../src/main/windows-console.ts";

const both = () => true;

/** Switches as Chromium would have read them from a launch's arguments. */
const given = (switches: Record<string, string> = {}): Switches => ({
  has: (name) => Object.hasOwn(switches, name),
  value: (name) => switches[name] ?? "",
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("#312: only a packaged Windows app with both outputs on a console leaves it", () => {
  expect(leavesConsole("win32", true, {}, given(), both)).toBe(true);
  expect(leavesConsole("darwin", true, {}, given(), both)).toBe(false);
  expect(leavesConsole("linux", true, {}, given(), both)).toBe(false);
  // A development build runs under electron-vite, which follows its output.
  expect(leavesConsole("win32", false, {}, given(), both)).toBe(false);
  // Redirected output is never attached: the packaged check gives the app its error output alone.
  expect(leavesConsole("win32", true, {}, given(), (fd) => fd === 2)).toBe(false);
  expect(leavesConsole("win32", true, {}, given(), (fd) => fd === 1)).toBe(false);
  expect(leavesConsole("win32", true, {}, given(), () => false)).toBe(false);
});

it("#312: a launch that already left stays, the variable counting once set, as Electron counts it", () => {
  expect(leavesConsole("win32", true, { [NO_ATTACH]: "1" }, given(), both)).toBe(false);
  expect(leavesConsole("win32", true, { [NO_ATTACH]: "" }, given(), both)).toBe(false);
});

it("#312: a launch Electron logs to standard error stays in its console, one that logs to a file leaves", () => {
  // The switch, bare or with any value but `file`, logs to standard error.
  expect(logsToStandardError({}, given({ "enable-logging": "" }))).toBe(true);
  expect(logsToStandardError({}, given({ "enable-logging": "stderr" }))).toBe(true);
  expect(leavesConsole("win32", true, {}, given({ "enable-logging": "" }), both)).toBe(false);
  // Electron reads the switch as ASCII, but accepts a Unicode path in its environment.
  const unicode = given({ "enable-logging": "", "log-file": "C:\\日志.log" });
  expect(logsToStandardError({}, unicode)).toBe(true);
  expect(logsToStandardError({ ELECTRON_LOG_FILE: "C:\\日志.log" }, unicode)).toBe(false);
  expect(logsToStandardError({}, given({ "enable-logging": "file" }))).toBe(false);
  expect(logsToStandardError({}, given({ "enable-logging": "", "log-file": "C:\\a.log" }))).toBe(
    false,
  );
  expect(
    logsToStandardError({ ELECTRON_LOG_FILE: "C:\\a.log" }, given({ "enable-logging": "" })),
  ).toBe(false);
  expect(leavesConsole("win32", true, {}, given({ "enable-logging": "file" }), both)).toBe(true);
  // Without the switch the variable decides, set to anything, even nothing.
  expect(logsToStandardError({ ELECTRON_ENABLE_LOGGING: "1" }, given())).toBe(true);
  expect(logsToStandardError({ ELECTRON_ENABLE_LOGGING: "" }, given())).toBe(true);
  expect(logsToStandardError({ ELECTRON_ENABLE_LOGGING: "file" }, given())).toBe(false);
  // With the switch, the variable is not read.
  expect(
    logsToStandardError({ ELECTRON_ENABLE_LOGGING: "1" }, given({ "enable-logging": "file" })),
  ).toBe(false);
});

it("#312: the variable is set before the relaunch, which comes before the exit", () => {
  for (const started of [true, undefined]) {
    const env: Record<string, string | undefined> = { PATH: "C:\\Windows" };
    const calls: unknown[] = [];
    leaveConsole(env, {
      relaunch: (...args: unknown[]) => {
        calls.push(["relaunch", args, env[NO_ATTACH]]);
        return started as unknown as void;
      },
      exit: (code?: number) => void calls.push(["exit", code]),
    });
    // No arguments: the copy gets this launch's own, in its own folder.
    expect(calls).toEqual([
      ["relaunch", [], "1"],
      ["exit", 0],
    ]);
    expect(env).toEqual({ PATH: "C:\\Windows", [NO_ATTACH]: "1" });
  }
});

it("#312: a relauncher that could not start leaves this launch running, its environment as it was", () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const env: Record<string, string | undefined> = { PATH: "C:\\Windows" };
  const calls: string[] = [];
  leaveConsole(env, {
    relaunch: () => {
      calls.push("relaunch");
      return false as unknown as void;
    },
    exit: () => void calls.push("exit"),
  });
  expect(calls).toEqual(["relaunch"]);
  expect(env).toEqual({ PATH: "C:\\Windows" });
  expect(warned).toHaveBeenCalledOnce();
});

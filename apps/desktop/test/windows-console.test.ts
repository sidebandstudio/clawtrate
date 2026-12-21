// A packaged Windows app that Electron attached to a console starts again apart from it (#312). The
// packaged launch check (e2e-packaged/console-close.spec.ts) closes a real console; these are the
// decision and the order of the calls, with a stand-in for Electron's app.
import { expect, it } from "vitest";
import { leaveConsole, leavesConsole, NO_ATTACH } from "../src/main/windows-console.ts";

const both = () => true;

it("#312: only a packaged Windows app with both outputs on a console leaves it", () => {
  expect(leavesConsole("win32", true, {}, both)).toBe(true);
  expect(leavesConsole("darwin", true, {}, both)).toBe(false);
  expect(leavesConsole("linux", true, {}, both)).toBe(false);
  // A development build runs under electron-vite, which follows its output.
  expect(leavesConsole("win32", false, {}, both)).toBe(false);
  // Redirected output is never attached: the packaged check gives the app its error output alone.
  expect(leavesConsole("win32", true, {}, (fd) => fd === 2)).toBe(false);
  expect(leavesConsole("win32", true, {}, (fd) => fd === 1)).toBe(false);
  expect(leavesConsole("win32", true, {}, () => false)).toBe(false);
});

it("#312: a launch that already left, or that asked for Electron's logging, stays", () => {
  expect(leavesConsole("win32", true, { [NO_ATTACH]: "1" }, both)).toBe(false);
  expect(leavesConsole("win32", true, { ELECTRON_ENABLE_LOGGING: "1" }, both)).toBe(false);
  expect(leavesConsole("win32", true, { [NO_ATTACH]: "", ELECTRON_ENABLE_LOGGING: "" }, both)).toBe(
    true,
  );
});

it("#312: the variable is set before the relaunch, which comes before the exit", () => {
  const env: Record<string, string | undefined> = { PATH: "C:\\Windows" };
  const calls: unknown[] = [];
  leaveConsole(env, {
    relaunch: (...args: unknown[]) => void calls.push(["relaunch", args, env[NO_ATTACH]]),
    exit: (code?: number) => void calls.push(["exit", code]),
  });
  // No arguments: the copy gets this launch's own, in its own folder.
  expect(calls).toEqual([
    ["relaunch", [], "1"],
    ["exit", 0],
  ]);
  expect(env).toEqual({ PATH: "C:\\Windows", [NO_ATTACH]: "1" });
});

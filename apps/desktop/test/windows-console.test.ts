// A packaged Windows app that Electron attached to a console starts again apart from it (#312). The
// packaged launch check (e2e-packaged/console-close.spec.ts) closes a real console; these are the
// decision and the start, with a stand-in for spawn.
import { EventEmitter } from "node:events";
import type { spawn } from "node:child_process";
import { expect, it } from "vitest";
import { leavesConsole, NO_ATTACH, startApart } from "../src/main/windows-console.ts";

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

/** A stand-in for spawn that records its call and returns a child with `pid`. */
function recording(pid: number | undefined) {
  const calls: Parameters<typeof spawn>[] = [];
  const child = Object.assign(new EventEmitter(), { pid, unrefs: 0, unref: () => child.unrefs++ });
  const start = ((...args: Parameters<typeof spawn>) => {
    calls.push(args);
    return child;
  }) as unknown as typeof spawn;
  return { calls, child, start };
}

it("#312: the copy gets the same arguments and environment, detached, with no streams and told not to attach", () => {
  const { calls, child, start } = recording(4242);
  const args = ["--user-data-dir=C:\\a folder\\data", "clawtrate://chat/1"];
  const env = { PATH: "C:\\Windows", USERPROFILE: "C:\\Users\\someone" };
  expect(startApart("C:\\Apps\\Clawtrate\\Clawtrate.exe", args, env, start)).toBe(true);
  expect(calls).toEqual([
    [
      "C:\\Apps\\Clawtrate\\Clawtrate.exe",
      args,
      { env: { ...env, [NO_ATTACH]: "1" }, detached: true, stdio: "ignore" },
    ],
  ]);
  // Its window shows: nothing asks Windows to hide it.
  expect(calls[0]![2]).not.toHaveProperty("windowsHide");
  expect(env).not.toHaveProperty(NO_ATTACH);
  expect(child.unrefs).toBe(1);
});

it("#312: a copy that could not start leaves this launch running, and its error event is caught", () => {
  const { child, start } = recording(undefined);
  expect(startApart("C:\\missing.exe", [], {}, start)).toBe(false);
  expect(() => child.emit("error", new Error("spawn C:\\missing.exe ENOENT"))).not.toThrow();
});

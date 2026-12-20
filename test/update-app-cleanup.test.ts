import { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { stopElectron } from "../apps/desktop/test/update/stop-electron.ts";
import { updateAppCleanup } from "../e2e-updates/update-app-cleanup.ts";
import { tempDir } from "./temp-dir.ts";

// Only stand-ins here. No process is spawned or signalled.
vi.mock("../apps/desktop/test/update/stop-electron.ts", () => ({ stopElectron: vi.fn() }));
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn() }));

afterEach(() => {
  vi.resetAllMocks();
});

const locked = (code: string) => Object.assign(new Error(code), { code });

it("#577: waits for the update app to exit and retries a locked profile without following the build's link", async () => {
  const root = tempDir("update-cleanup-");
  const dir = join(root, "app");
  const modules = join(root, "modules");
  mkdirSync(modules);
  writeFileSync(join(modules, "keep"), "");
  mkdirSync(join(dir, "profile"), { recursive: true });
  symlinkSync(
    modules,
    join(dir, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const app = new ChildProcess();
  const exit = Promise.withResolvers<void>();
  vi.mocked(stopElectron).mockReturnValueOnce(exit.promise);
  const remove = vi
    .fn(rm)
    .mockRejectedValueOnce(locked("EPERM"))
    .mockRejectedValueOnce(locked("EBUSY"));
  const { cleanup, track } = updateAppCleanup(dir, remove);
  track(app);
  const done = cleanup.disposeAsync();
  expect(stopElectron).toHaveBeenCalledWith(app);
  expect(remove).not.toHaveBeenCalled();
  exit.resolve();
  await done;
  expect(remove).toHaveBeenCalledTimes(3);
  expect(pause).toHaveBeenCalledTimes(2);
  expect(existsSync(dir)).toBe(false);
  expect(existsSync(join(modules, "keep"))).toBe(true);
});

it("#577: a failed stop leaves the app's files alone even as earlier disposers run", async () => {
  const failure = new Error("Electron did not exit");
  const remove = vi.fn<typeof rm>();
  const { cleanup, track } = updateAppCleanup("app", remove);
  const first = new ChildProcess();
  const second = new ChildProcess();
  track(first);
  track(second);
  vi.mocked(stopElectron).mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined);
  await expect(cleanup.disposeAsync()).rejects.toBe(failure);
  expect(vi.mocked(stopElectron).mock.calls).toEqual([[second], [first]]);
  expect(remove).not.toHaveBeenCalled();
});

it("#577: a persistent lock fails cleanup after a bounded wait", async () => {
  const failure = locked("EPERM");
  const remove = vi.fn<typeof rm>().mockRejectedValue(failure);
  const { cleanup } = updateAppCleanup("app", remove);
  await expect(cleanup.disposeAsync()).rejects.toBe(failure);
  expect(remove).toHaveBeenCalledTimes(9);
  expect(vi.mocked(pause).mock.calls.map(([ms]) => ms)).toEqual([
    100, 200, 300, 400, 500, 600, 700, 800,
  ]);
});

it("#577: cleanup reports an unrelated removal error immediately", async () => {
  const failure = locked("EIO");
  const remove = vi.fn<typeof rm>().mockRejectedValue(failure);
  const { cleanup } = updateAppCleanup("app", remove);
  await expect(cleanup.disposeAsync()).rejects.toBe(failure);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(pause).not.toHaveBeenCalled();
});

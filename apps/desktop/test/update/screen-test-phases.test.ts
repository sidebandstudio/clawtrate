import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DesktopUpdateService } from "../../src/main/update/service.ts";
import { tempDir } from "./harness.ts";
import { startDesktopUpdates } from "./screen-test-host.ts";
import { printPhases, timePhase, timePowerShell } from "./screen-test-phases.ts";
import { readSteps } from "./screen-test-steps.ts";

let profile: ReturnType<typeof tempDir>;
beforeEach(() => {
  profile = tempDir();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  profile.remove();
});

function lines() {
  const result: string[] = [];
  printPhases(profile.path, (line) => result.push(line));
  return result;
}

it("#577: a folder run times launch and script separately and returns the original answer once", async () => {
  const root = join(profile.path, "updates");
  const values = { CLAWTRATE_PRIVATE_DIRECTORIES: [root, join(root, "offer")].join("\n") };
  const answer = { stdout: "unchanged", stderr: "also unchanged" };
  const signal = new AbortController().signal;
  const original = "$ErrorActionPreference='Stop'\nDo-Work";
  const run = vi.fn(async (script: string, env: Record<string, string>) => {
    expect(script.split(original)).toHaveLength(2);
    expect(script.indexOf("UtcNow")).toBeLessThan(script.indexOf(original));
    expect(script.indexOf("StartNew")).toBeLessThan(script.indexOf(original));
    expect(script.indexOf("ElapsedMilliseconds")).toBeGreaterThan(script.indexOf(original));
    expect(env).toMatchObject(values);
    appendFileSync(env.UPDATE_SCREEN_PHASE!, "launch 1300\r\nscript 27\r\n");
    return answer;
  });
  expect(await timePowerShell(run)(original, values, 60_000, signal)).toBe(answer);
  expect(run).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    expect.any(Object),
    60_000,
    signal,
  );
  expect(lines()).toEqual([
    "Update timing folders-launch 1300ms ok",
    "Update timing folders-script 27ms ok",
  ]);
  expect(readSteps(profile.path)).toBeNull();
});

it("#577: a held read-back reports the last marker and preserves a later failure without its text", async () => {
  const path = join(profile.path, "updates", "offer", "private.exe");
  const held = Promise.withResolvers<void>();
  const error = new Error(path);
  let marker = "";
  const run = timePowerShell(async (_script, env) => {
    marker = env.UPDATE_SCREEN_PHASE!;
    await held.promise;
    throw error;
  });
  const reading = run("read", { CLAWTRATE_UPDATE_FILE: path }, 120_000);
  expect(lines()).toEqual([
    "Update timing read-back-launch ?ms incomplete",
    "Update timing read-back-script ?ms incomplete",
  ]);
  appendFileSync(marker, "launch 44\r\n");
  expect(lines()).toEqual([
    "Update timing read-back-launch 44ms ok",
    "Update timing read-back-script ?ms incomplete",
  ]);
  appendFileSync(marker, "script 10534\r\n");
  held.resolve();
  await expect(reading).rejects.toBe(error);
  expect(lines()).toEqual([
    "Update timing read-back-launch 44ms ok",
    "Update timing read-back-script 10534ms failed",
  ]);
});

it("#577: a pending cleanup has no invented duration and an unreadable log cannot repeat it", async () => {
  const held = Promise.withResolvers<void>();
  const cleanup = timePhase(profile.path, "cleanup", () => held.promise);
  expect(lines()).toEqual(["Update timing cleanup ?ms incomplete"]);
  held.resolve();
  await cleanup;
  expect(lines()).toEqual([expect.stringMatching(/^Update timing cleanup \d+ms ok$/)]);
  const work = vi.fn(async () => 17);
  expect(await timePhase(join(profile.path, "missing"), "cleanup", work)).toBe(17);
  expect(work).toHaveBeenCalledOnce();
  writeFileSync(join(profile.path, "update-phase-1-2-3"), "private\nok 99\n");
  writeFileSync(join(profile.path, "update-phase-1-2-4"), "folders\nlaunch private\nscript 12");
  expect(lines()).toEqual([
    "Update timing folders-launch ?ms incomplete",
    "Update timing folders-script ?ms incomplete",
    expect.stringMatching(/^Update timing cleanup \d+ms ok$/),
  ]);
});

it("#577: track and attempt saves exclude a held choice and never report preference values", async () => {
  vi.stubEnv("UPDATE_SCREEN_TEST_PORT", "1234");
  // Capture just the store the standalone build supplies, without starting a service.
  const stop = new Error("stop before start");
  const start = vi.spyOn(DesktopUpdateService, "start").mockRejectedValue(stop);
  const set = vi.fn(async () => {});
  await expect(
    startDesktopUpdates({
      platform: "win32",
      arch: "x64",
      version: "1.0.0",
      packaged: false,
      downloadDir: join(profile.path, "updates"),
      changed: () => {},
      store: { get: async () => null, set },
    }),
  ).rejects.toBe(stop);
  const store = start.mock.calls[0]![0].store;
  const hold = join(profile.path, "hold-choice");
  writeFileSync(hold, "");
  const saving = store.set("selectedTrack", "nightly");
  expect(lines()).toEqual([]);
  expect(set).not.toHaveBeenCalled();
  rmSync(hold);
  await saving;
  const error = new Error("private failure");
  set.mockRejectedValueOnce(error);
  await expect(store.set("attempt", "private attempt")).rejects.toBe(error);
  expect(set.mock.calls).toEqual([
    ["selectedTrack", "nightly"],
    ["attempt", "private attempt"],
  ]);
  expect(lines()).toEqual([
    expect.stringMatching(/^Update timing save-track \d+ms ok$/),
    expect.stringMatching(/^Update timing save-attempt \d+ms failed$/),
  ]);
});

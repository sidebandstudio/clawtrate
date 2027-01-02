// The record of the quit after an update's handoff, on a file another program holds. The failure
// is a stand-in: only Windows can lock a file against a reader for real.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type * as FileSystem from "node:fs/promises";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { attemptOutcome, readAttempt } from "../../src/main/update/attempt.ts";
import {
  createUpdatePreferenceStore,
  MAX_PREFERENCE_BYTES,
} from "../../src/main/update/preferences.ts";
import { DesktopUpdateService } from "../../src/main/update/service.ts";
import { tempDir } from "./harness.ts";

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof FileSystem>();
  return { ...real, open: vi.fn(real.open) };
});

const time = "2026-11-01T00:00:00.000Z";
const handed = { target: "1.1.0", from: "1.0.0", time, track: "stable", phase: "handoff" } as const;
const attempt = readAttempt({ ...handed, marksQuit: true });

let dir: ReturnType<typeof tempDir>;
const store = () => createUpdatePreferenceStore(join(dir.path, "preferences.json"));
const record = () => join(dir.path, "preferences.json.quit");
const failed = (code: string) => Object.assign(Error(code), { code });

/** What a start of the old version says of the update. */
async function lastResult() {
  const service = await DesktopUpdateService.start({
    packaged: true,
    version: "1.0.0",
    platform: "darwin",
    arch: "arm64",
    downloadDir: join(dir.path, "updates"),
    releaseDate: null,
    changed: () => {},
    feeds: { stable: null, nightly: null },
    store: store(),
  });
  service.shutdown();
  return service.get();
}

beforeEach(() => {
  dir = tempDir();
  vi.mocked(open).mockClear();
});
afterEach(() => {
  vi.mocked(open).mockReset();
  dir.remove();
});

it.each(["EBUSY", "EACCES", "EPERM"])(
  "#6315: a record of the quit that stays unreadable (%s) is told as not read, not as a quit that didn't finish",
  async (code) => {
    store().markQuit({ attempt: time, ms: 4000 });
    vi.mocked(open).mockRejectedValue(failed(code));
    const quit = await store().readQuit();
    expect(quit).toEqual({ unread: true });
    expect(open).toHaveBeenCalledTimes(2);
    expect(attemptOutcome(attempt, "1.0.0", quit)).toMatchObject({
      kind: "old-version-running",
      quit: "not-read",
    });
    // An update that took, and a build that never records its quit, say nothing about it.
    expect(attemptOutcome(attempt, "1.1.0", quit)).not.toHaveProperty("quit");
    expect(attemptOutcome(readAttempt(handed), "1.0.0", quit)).not.toHaveProperty("quit");
  },
);

it("#6315: a start that can't read the record of the quit says so in the update's last result", async () => {
  await store().set("attempt", JSON.stringify(attempt));
  store().markQuit({ attempt: time, ms: 4000 });
  const real = vi.mocked(open).getMockImplementation()!;
  vi.mocked(open).mockImplementation((path, ...rest) =>
    path === record() ? Promise.reject(failed("EBUSY")) : real(path, ...rest),
  );
  const { lastAttempt, preferenceIssue } = await lastResult();
  expect(lastAttempt).toMatchObject({ kind: "old-version-running", quit: "not-read" });
  expect(lastAttempt).not.toHaveProperty("quitMs");
  expect(preferenceIssue).toBeNull();
});

it.each([
  [
    "of this attempt from a version that had no word for an early quit",
    { attempt: time },
    "finished",
  ],
  ["of an early quit from another attempt", { attempt: "2026-10-01", early: true }, "not-finished"],
])("#9443: a record %s keeps the result of the restart", async (_, mark, quit) => {
  await store().set("attempt", JSON.stringify(attempt));
  writeFileSync(record(), JSON.stringify(mark));
  expect((await lastResult()).lastAttempt).toMatchObject({ kind: "old-version-running", quit });
});

it("#9443: the record of an early quit still names its attempt, which is all an older version reads", async () => {
  store().markQuit({ attempt: time, early: true });
  const { early, ...older } = JSON.parse(readFileSync(record(), "utf8"));
  expect([early, older]).toEqual([true, { attempt: time }]);
  await store().set("attempt", JSON.stringify(attempt));
  expect((await lastResult()).lastAttempt).toBeNull();
});

it("#6315: a record of the quit held for a moment is read at a second look", async () => {
  store().markQuit({ attempt: time, ms: 4000 });
  vi.mocked(open).mockRejectedValueOnce(failed("EBUSY"));
  const quit = await store().readQuit();
  expect(quit).toEqual({ attempt: time, ms: 4000 });
  expect(attemptOutcome(attempt, "1.0.0", quit)).toMatchObject({ quit: "finished", quitMs: 4000 });
});

it("#6315: a record of the quit that opens but fails to be read gets the second look too", async () => {
  store().markQuit({ attempt: time });
  const file = await open(record());
  const close = vi.spyOn(file, "close");
  vi.spyOn(file, "read").mockRejectedValue(failed("EBUSY"));
  vi.mocked(open).mockClear().mockResolvedValueOnce(file);
  expect(await store().readQuit()).toEqual({ attempt: time });
  expect(open).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledOnce();
});

it("#6315: no record of the quit, or one that makes no sense, is still a quit that didn't finish, at the first look", async () => {
  const none = async () => {
    vi.mocked(open).mockClear();
    const quit = await store().readQuit();
    expect(quit).toBeNull();
    expect(open).toHaveBeenCalledOnce();
    expect(attemptOutcome(attempt, "1.0.0", quit)).toMatchObject({ quit: "not-finished" });
  };
  await none();
  for (const text of ["", "{", "[]", '{"attempt":7}', " ".repeat(MAX_PREFERENCE_BYTES + 1)]) {
    writeFileSync(record(), text);
    await none();
  }
  rmSync(record());
  mkdirSync(record());
  await none();
});

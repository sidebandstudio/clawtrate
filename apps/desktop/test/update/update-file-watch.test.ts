import {
  appendFileSync,
  chmodSync,
  lstatSync,
  renameSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchUpdateFile } from "../../src/main/update-file-watch.ts";
import { tempDir } from "./harness.ts";

vi.mock(import("node:fs"), async (original) => {
  const fs = { ...(await original()) };
  vi.spyOn(fs, "lstatSync");
  return fs;
});

let dir: ReturnType<typeof tempDir>;
let path: string;
beforeEach(() => {
  dir = tempDir();
  path = join(dir.path, "update.zip");
  writeFileSync(path, "verified");
  chmodSync(path, 0o600);
});
afterEach(() => dir.remove());

// A real watch on the file: on macOS it is kqueue, on Linux inotify, and on Windows the
// folder's change list filtered to this name. Each change reaches it as an event. libuv
// registers the watch with the system at the event loop's next poll, which has passed once
// a second turn's setImmediate runs; a change made earlier is missed.
it.each<[string, () => void]>([
  [
    "replaced",
    () => {
      writeFileSync(path + ".new", "another");
      renameSync(path + ".new", path);
    },
  ],
  ["renamed", () => renameSync(path, path + ".moved")],
  ["deleted", () => rmSync(path)],
  ["written", () => appendFileSync(path, "more")],
  ["truncated", () => truncateSync(path, 1)],
  ["made read-only", () => chmodSync(path, 0o400)],
  ["given other times", () => utimesSync(path, new Date(1000), new Date(1000))],
])("the download's watch withdraws it as soon as the file is %s", async (_, change) => {
  const changed = vi.fn();
  const watch = watchUpdateFile(path, changed);
  try {
    for (let turn = 0; turn < 2; turn++) await new Promise(setImmediate);
    change();
    // Linux's inotify can report one delete or replace as several events; the service withdraws
    // once, since a withdrawn offer isn't offered any more.
    await vi.waitFor(() => expect(changed).toHaveBeenCalled(), { timeout: 3000 });
    expect(watch.current()).toBe(false);
  } finally {
    watch.close();
  }
});

// A coarse clock can give the file's last write and a read-only change the same change time,
// and then only its mode differs. Every other field the watch reads stays fixed here.
function watchWithMode(mode: bigint) {
  const real = lstatSync(path, { bigint: true });
  const as = (permissions: bigint) =>
    Object.assign(Object.create(Object.getPrototypeOf(real)), real, {
      mode: (real.mode & ~0o777n) | permissions,
    });
  vi.mocked(lstatSync).mockImplementation(() => as(0o600n));
  try {
    const watch = watchUpdateFile(path, () => {});
    vi.mocked(lstatSync).mockImplementation(() => as(mode));
    try {
      return watch.current();
    } finally {
      watch.close();
    }
  } finally {
    vi.mocked(lstatSync).mockReset();
  }
}

it("#312: the download's watch withdraws it when the file is made read-only within one clock tick", () => {
  expect(watchWithMode(0o400n)).toBe(false);
});

it("#312: the download's watch keeps offering it while the file and its mode stay the same", () => {
  expect(watchWithMode(0o600n)).toBe(true);
});

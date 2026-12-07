// The app switcher's snapshot as the Simulator checks read it: iOS replaces its snapshots as the app
// leaves the front, so one can go between being listed, read and converted (#1235). `sips` is a
// stand-in here; no Simulator runs.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { newestSnapshot, snapshotAsPng } from "../simulator/harness.ts";

/** A file saved at `seconds`. */
function saved(path: string, seconds: number): string {
  writeFileSync(path, path);
  utimesSync(path, seconds, seconds);
  return path;
}

// Symlinks and shell scripts stand in, and the Simulator checks run only on a Mac.
describe.skipIf(process.platform === "win32")("the app switcher's snapshot", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is the newest in any folder under the root, and not another file", () => {
    const root = tempDir("switcher-");
    const scene = join(root, "sceneID");
    mkdirSync(scene);
    saved(join(root, "old.ktx"), 100);
    const newest = saved(join(scene, "new.ktx"), 300);
    saved(join(scene, "newer.txt"), 400);
    expect(newestSnapshot(root)).toEqual({ path: newest, time: 300_000 });
    expect(newestSnapshot(join(root, "none"))).toBeUndefined();
  });

  it("is never one that went between being listed and read", () => {
    const root = tempDir("switcher-");
    // Listed, and gone when it is read, as a link to nothing is.
    symlinkSync(join(root, "replaced"), join(root, "gone.ktx"));
    expect(newestSnapshot(root)).toBeUndefined();
    const left = saved(join(root, "left.ktx"), 100);
    expect(newestSnapshot(root)).toEqual({ path: left, time: 100_000 });
  });

  /** `sips` as this shell script, first on the PATH. */
  function sips(script: string): string {
    const dir = tempDir("switcher-sips-");
    writeFileSync(join(dir, "sips"), `#!/bin/sh\n${script}\n`);
    chmodSync(join(dir, "sips"), 0o755);
    vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH}`);
    return join(dir, "switcher.png");
  }

  it("is converted from a copy, over the last one's picture", () => {
    const png = sips('rm "$FROM" && cp "$4" "$6"');
    const snapshot = saved(join(tempDir("switcher-"), "a.ktx"), 100);
    vi.stubEnv("FROM", snapshot);
    writeFileSync(png, "the last one's picture");
    // The snapshot itself goes while it is being converted.
    expect(snapshotAsPng(snapshot, png)).toBe(true);
    expect(existsSync(snapshot)).toBe(false);
    expect(readFileSync(png, "utf8")).toBe(snapshot);
  });

  it("is looked for again when it has gone before it is converted, and nothing is converted", () => {
    const png = sips("exit 1");
    expect(snapshotAsPng(join(tempDir("switcher-"), "gone.ktx"), png)).toBe(false);
  });

  it.each([
    ["fails", "echo unreadable >&2; exit 1", "unreadable"],
    [
      "ends well having written nothing",
      "echo 'not a valid file - skipping' >&2",
      "not a valid file",
    ],
  ])("fails the check when sips %s, and is never the last one's picture", (_, script, said) => {
    const png = sips(script);
    writeFileSync(png, "the last one's picture");
    const snapshot = saved(join(tempDir("switcher-"), "a.ktx"), 100);
    expect(() => snapshotAsPng(snapshot, png)).toThrow(
      new RegExp(`^Could not read the snapshot: ${said}`),
    );
    expect(existsSync(png)).toBe(false);
  });
});

// The window opens on the chosen theme's background, as the page last gave it, and on the default
// dark for anything else.
import fs, {
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_WINDOW_BACKGROUND,
  readWindowBackground,
  windowBackgroundOf,
  writeWindowBackground,
} from "../src/main/window-background.ts";

vi.mock(import("node:fs"), async (original) => {
  const fs = await original();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});

let folder: string | null = null;
const here = () => (folder ??= mkdtempSync(join(tmpdir(), "window-background-")));
afterEach(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
  folder = null;
});

describe("the window's background", () => {
  it("takes only an opaque #rrggbb colour from the page", () => {
    expect(windowBackgroundOf("#14202C")).toBe("#14202c");
    for (const raw of ["#14202c80", "red", "#fff", "", null, 12, { color: "#000000" }])
      expect(windowBackgroundOf(raw)).toBeNull();
  });

  it("is the default dark until a background is kept", () => {
    expect(readWindowBackground(join(here(), "window-background"))).toBe(DEFAULT_WINDOW_BACKGROUND);
    expect(DEFAULT_WINDOW_BACKGROUND).toBe("#101112");
  });

  it("opens on the background kept last time", () => {
    const path = join(here(), "window-background");
    writeWindowBackground(path, "#f4f7fb");
    expect(readFileSync(path, "utf8")).toBe("#f4f7fb");
    expect(readWindowBackground(path)).toBe("#f4f7fb");
    writeWindowBackground(path, "#14202c");
    expect(readWindowBackground(path)).toBe("#14202c");
  });

  it("falls back to the default for a file it cannot trust", () => {
    const path = join(here(), "window-background");
    writeFileSync(path, "url(evil)");
    expect(readWindowBackground(path)).toBe(DEFAULT_WINDOW_BACKGROUND);
    writeFileSync(path, "#ffffff".repeat(20));
    expect(readWindowBackground(path)).toBe(DEFAULT_WINDOW_BACKGROUND);
    const target = join(here(), "elsewhere");
    writeFileSync(target, "#ffffff");
    const link = join(here(), "linked");
    symlinkSync(target, link);
    expect(readWindowBackground(link)).toBe(DEFAULT_WINDOW_BACKGROUND);
  });

  it("#312: ignores a background replaced by a link just before opening", () => {
    const path = join(here(), "window-background");
    const target = join(here(), "elsewhere");
    writeFileSync(path, "#14202c");
    writeFileSync(target, "#ffffff");
    vi.mocked(openSync).mockImplementationOnce((...args) => {
      rmSync(path);
      symlinkSync(target, path);
      return fs.openSync(...args);
    });

    expect(readWindowBackground(path)).toBe(DEFAULT_WINDOW_BACKGROUND);
    expect(fs.lstatSync(path).isSymbolicLink()).toBe(true);
  });
});

// What closing the window does on Windows, as kept in the app's data folder (#5498).
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { windowCloseFile } from "../src/main/window-close.ts";

vi.mock("node:fs", async (actual) => {
  const real = await actual<typeof fs>();
  return { ...real, writeFileSync: vi.fn(real.writeFileSync) };
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clawtrate-window-close-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("#5498: closing keeps Clawtrate running until the person turns it off, and the choice is kept", () => {
  const path = join(dir, "window-close.json");
  const first = windowCloseFile(path);
  expect(first.keepsRunning()).toBe(true);
  expect(first.told()).toBe(false);
  expect(first.setKeepsRunning(false)).toBe(true);
  first.markTold();
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ keepRunning: false, told: true });
  if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  const next = windowCloseFile(path);
  expect(next.keepsRunning()).toBe(false);
  expect(next.told()).toBe(true);
  expect(next.setKeepsRunning(true)).toBe(true);
  expect(windowCloseFile(path).keepsRunning()).toBe(true);
});

it("#5498: a file it can't read keeps Clawtrate running, and a change it can't write is not made", () => {
  const path = join(dir, "window-close.json");
  writeFileSync(path, "{not json");
  expect(windowCloseFile(path).keepsRunning()).toBe(true);
  writeFileSync(path, JSON.stringify({ keepRunning: "no", told: 1 }));
  const odd = windowCloseFile(path);
  expect([odd.keepsRunning(), odd.told()]).toEqual([true, false]);
  // Its folder is gone: nothing can be written there.
  const lost = windowCloseFile(join(dir, "gone", "window-close.json"));
  expect(lost.setKeepsRunning(false)).toBe(false);
  expect(lost.keepsRunning()).toBe(true);
  // Said once is said for this start, also when it can't be kept.
  lost.markTold();
  expect(lost.told()).toBe(true);
});

it("#5665: a choice that is there and can't be read isn't known, and is left as it is until the person sets it", () => {
  const path = join(dir, "window-close.json");
  // None kept yet is the default, and known.
  expect(windowCloseFile(path).choice()).toBe(true);
  for (const bad of ["\0".repeat(40), "", "null", "{}", '{"keepRunning":"no","told":true}']) {
    writeFileSync(path, bad);
    const odd = windowCloseFile(path);
    expect([odd.choice(), odd.keepsRunning()], JSON.stringify(bad)).toEqual([null, true]);
    odd.markTold();
    expect(readFileSync(path, "utf8")).toBe(bad);
  }
  const set = windowCloseFile(path);
  expect(set.setKeepsRunning(false)).toBe(true);
  expect(set.choice()).toBe(false);
  expect(windowCloseFile(path).choice()).toBe(false);
});

it("#5498: a write cut short leaves the choice and the line as they were", async () => {
  const real = await vi.importActual<typeof fs>("node:fs");
  const path = join(dir, "window-close.json");
  const first = windowCloseFile(path);
  expect(first.setKeepsRunning(false)).toBe(true);
  first.markTold();
  // The disk fills halfway through the next write.
  vi.mocked(fs.writeFileSync).mockImplementationOnce((file, data) => {
    real.writeFileSync(file, String(data).slice(0, 5));
    throw Object.assign(new Error("no room"), { code: "ENOSPC" });
  });
  expect(first.setKeepsRunning(true)).toBe(false);
  const after = windowCloseFile(path);
  expect([after.keepsRunning(), after.told()]).toEqual([false, true]);
  expect(readdirSync(dir)).toEqual(["window-close.json"]);
});

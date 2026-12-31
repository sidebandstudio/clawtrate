// The file with what a bot is always allowed is told from the bot's other files by exact file ids:
// on Windows two files' ids can be one number (`packages/agents/test/file-numbers.test.ts`).
import type * as fs from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { isKeptAlwaysFile } from "../src/bots/kept-always.ts";
import { tempDir } from "../../../test/temp-dir.ts";

const ids = vi.hoisted(() => new Map<string, bigint>());

vi.mock("node:fs", async (original) => {
  const real = await original<typeof fs>();
  const lstatSync = (path: string, options?: { bigint?: boolean }) => {
    const found = real.lstatSync(path, options);
    const id = ids.get(path);
    return id === undefined
      ? found
      : Object.assign(found!, { ino: options?.bigint === true ? id : Number(id) });
  };
  return { ...real, lstatSync };
});

it("#5997: a teammate can open a bot's file whose Windows id is close to that of its kept answers", () => {
  const bot = join(tempDir("kept-always-numbers-"), "bot");
  mkdirSync(join(bot, ".claude"), { recursive: true });
  const kept = ".claude/settings.local.json";
  writeFileSync(join(bot, kept), "{}");
  writeFileSync(join(bot, "notes.txt"), "notes");
  const id = (32n << 48n) | 120_000n;
  expect(Number(id + 1n)).toBe(Number(id));
  ids.set(join(bot, kept), id);
  ids.set(join(bot, "notes.txt"), id + 1n);

  expect(isKeptAlwaysFile(bot, "notes.txt")).toBe(false);
  expect(isKeptAlwaysFile(bot, kept)).toBe(true);
  expect(isKeptAlwaysFile(bot, "gone.txt")).toBe(false);
});

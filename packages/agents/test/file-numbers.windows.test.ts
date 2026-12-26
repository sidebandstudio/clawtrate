// Real file ids on Windows' own disk: files are made and deleted until two have ids that are one
// number, or for 80 rounds, and a bot's settings are told from its other file either way. Which of
// the two it was is in the log. Every case runs on Windows, and none anywhere else.
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OwnSettings } from "../src/settings-files.ts";
import { tempDir } from "../../../test/temp-dir.ts";

const ROUNDS = 80;
const FILES = 48;

describe.runIf(process.platform === "win32")("file ids on a Windows disk", () => {
  it("#5997: a bot's own file is not taken for its settings, however close their ids are", () => {
    const root = tempDir("file-ids-");
    let made: { path: string; id: bigint }[] = [];
    let pair: typeof made | undefined;
    let round = 0;
    while (pair === undefined && round < ROUNDS) {
      for (const { path } of made) rmSync(path);
      round += 1;
      made = Array.from({ length: FILES }, (_, at) => {
        const path = join(root, `${at}.txt`);
        writeFileSync(path, "x");
        return { path, id: lstatSync(path, { bigint: true }).ino };
      });
      expect(new Set(made.map(({ id }) => id)).size).toBe(FILES);
      const numbers = new Map<number, (typeof made)[number]>();
      for (const file of made) {
        // What a look without `bigint` gives is this same number.
        expect(lstatSync(file.path).ino).toBe(Number(file.id));
        const alike = numbers.get(Number(file.id));
        if (alike !== undefined) pair = [alike, file];
        numbers.set(Number(file.id), file);
      }
    }
    const uses = made.map(({ id }) => Number(BigInt.asUintN(64, id) >> 48n));
    console.log(
      `file ids: ${pair === undefined ? "no two were one number" : `${pair[0]!.id} and ${pair[1]!.id} are one number`} in round ${round}; records used ${Math.min(...uses)} to ${Math.max(...uses)} times`,
    );

    // A file keeps its id when it is renamed.
    const [first, second] = pair ?? made;
    const bot = join(root, "bot");
    mkdirSync(join(bot, ".claude"), { recursive: true });
    const settings = join(bot, ".claude", "settings.json");
    renameSync(first!.path, settings);
    renameSync(second!.path, join(bot, "notes.txt"));
    expect(lstatSync(settings, { bigint: true }).ino).toBe(first!.id);
    const own = new OwnSettings(bot);
    expect(own.path(join(bot, "notes.txt"))).toBe(false);
    expect(own.path(settings)).toBe(true);
  }, 120_000);
});

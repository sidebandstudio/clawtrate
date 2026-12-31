// A bot's own settings files are told from its other files by exact file ids. Windows' NTFS makes a
// file's id of how often its record was used, in the top 16 bits, and the record's place, in the
// rest. From the 32nd use the id is past 2^53, where a number can't hold every one. These ids are
// made up that way, on any system.
import type * as fs from "node:fs";
import { linkSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { OwnSettings } from "../src/settings-files.ts";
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

/** The id NTFS gives the file in record `record`, used for the `use`th time. */
const ntfsId = (use: bigint, record: bigint): bigint => (use << 48n) | record;

it("#5997: a bot's own file is not taken for its settings when Windows gives the two close ids", () => {
  // On a Mac the temp folder is behind a link, and the code reads files by their real path.
  const bot = join(realpathSync(tempDir("file-numbers-")), "bot");
  mkdirSync(join(bot, ".claude"), { recursive: true });
  const settings = join(bot, ".claude", "settings.json");
  const [notes, second] = [join(bot, "notes.txt"), join(bot, "second.json")];
  writeFileSync(settings, "{}");
  writeFileSync(notes, "notes");
  linkSync(settings, second);

  // Two files next to each other are told apart as numbers until the 32nd use, and not after.
  expect(Number(ntfsId(31n, 120_001n))).not.toBe(Number(ntfsId(31n, 120_000n)));
  expect(Number(ntfsId(32n, 120_001n))).toBe(Number(ntfsId(32n, 120_000n)));

  ids.set(settings, ntfsId(32n, 120_000n));
  ids.set(second, ntfsId(32n, 120_000n));
  ids.set(notes, ntfsId(32n, 120_001n));
  const own = new OwnSettings(bot);
  expect(own.path(notes)).toBe(false);
  expect(own.command("echo hello > notes.txt", [bot])).toBe("none");
  // The settings file is still found, also by a second name of it.
  for (const path of [settings, second]) expect(own.path(path)).toBe(true);
  expect(own.command("echo hello > second.json", [bot])).toBe("named");
});

import { renameSync, statSync, symlinkSync } from "node:fs";
import type * as Fs from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { WHY, whyNotThatFile } from "../src/files.ts";
import { readHermesHome, readOpenClawHome, type OpenClawHome } from "../src/index.ts";
import { makeHermesHome } from "./hermes/make-hermes-home.ts";
import { DECOY, makeHome, write } from "./make-home.ts";

// What another program does just before or just after the reader opens the file at `path`.
const during = vi.hoisted(() => ({
  open: undefined as { path: string; when: "before" | "after"; act: () => void } | undefined,
}));
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof Fs>();
  return {
    ...original,
    openSync(...args: Parameters<typeof original.openSync>) {
      const step = during.open?.path === args[0] ? during.open : undefined;
      if (step) during.open = undefined;
      if (step?.when === "before") step.act();
      const fd = original.openSync(...args);
      if (step?.when === "after") step.act();
      return fd;
    },
  };
});
afterEach(() => {
  during.open = undefined;
});

const homes = {
  OpenClaw() {
    const made = makeHome();
    return {
      brew: join(made.mainWorkspace, "skills/brew"),
      soul: join(made.mainWorkspace, "SOUL.md"),
      read: (): OpenClawHome => readOpenClawHome(made.dir, { home: made.root }),
    };
  },
  Hermes() {
    const made = makeHermesHome();
    return {
      brew: join(made.dir, "skills/brew"),
      soul: join(made.dir, "SOUL.md"),
      read: (): OpenClawHome => readHermesHome(made.dir),
    };
  },
};

const whyOf = (home: OpenClawHome, path: string) =>
  home.skipped.filter((entry) => entry.where === path).map((entry) => entry.why);
const found = (home: OpenClawHome, path: string) =>
  home.bots.flatMap((bot) => bot.skills).find((skill) => skill.dir === path);

it("#2112: a link at a file's path is said to be one, also when the file it leads to was opened", () => {
  const folder = tempDir("checked-files-");
  const [file, link] = [join(folder, "a.md"), join(folder, "b.md")];
  write(file, "A.\n");
  symlinkSync(file, link);
  const opened = statSync(link, { bigint: true });
  expect(whyNotThatFile(link, opened)).toBe(WHY.link);
  expect(whyNotThatFile(file, opened)).toBeUndefined();
});

describe.each(["OpenClaw", "Hermes"] as const)("a file in %s's home as it is read", (product) => {
  it("#2112: a skill's folder and a bot's file say which they are, and another in their place is another", () => {
    const { brew, soul, read } = homes[product]();
    const ids = (home: OpenClawHome) => [
      found(home, brew)?.id,
      home.bots.flatMap((bot) => bot.files).find((file) => file.path === soul)?.id,
    ];
    const first = ids(read());
    expect(first).toEqual([expect.any(String), expect.any(String)]);
    expect(ids(read())).toEqual(first);
    for (const path of [brew, soul]) renameSync(path, `${path}-before`);
    write(join(brew, "SKILL.md"), "---\nname: brew\n---\n");
    write(soul, "# Soul\n");
    const second = ids(read());
    expect(second).toEqual([expect.any(String), expect.any(String)]);
    expect(second[0]).not.toBe(first[0]);
    expect(second[1]).not.toBe(first[1]);
  });

  it.each(["another folder", "a link"])(
    "#2112: a skill whose folder becomes %s while it is read stays behind",
    (what) => {
      const { brew, read } = homes[product]();
      const act = () => {
        renameSync(brew, `${brew}-before`);
        const other = what === "a link" ? tempDir("elsewhere-") : brew;
        write(join(other, "SKILL.md"), `---\nname: ${DECOY}\n---\n`);
        if (what === "a link") symlinkSync(other, brew);
      };
      during.open = { path: join(brew, "SKILL.md"), when: "before", act };
      const home = read();
      expect(whyOf(home, brew)).toEqual(["replaced while it was read"]);
      expect(JSON.stringify(home.bots)).not.toContain(DECOY);
    },
  );

  it("#2112: a SKILL.md that becomes a link while it is read is not followed", () => {
    const { brew, read } = homes[product]();
    const file = join(brew, "SKILL.md");
    const act = () => {
      const other = join(tempDir("elsewhere-"), "SKILL.md");
      write(other, `---\nname: ${DECOY}\n---\n`);
      renameSync(file, join(brew, "before.md"));
      symlinkSync(other, file);
    };
    during.open = { path: file, when: "before", act };
    const home = read();
    expect(found(home, brew)).toBeUndefined();
    expect(whyOf(home, brew)).toHaveLength(1);
    expect(JSON.stringify(home.bots)).not.toContain(DECOY);
  });

  it("#2112: a bot's file replaced while it is read stays behind", () => {
    const { soul, read } = homes[product]();
    const act = () => {
      renameSync(soul, `${soul}-before`);
      write(soul, "# Another\n");
    };
    during.open = { path: soul, when: "after", act };
    const home = read();
    expect(whyOf(home, soul)).toEqual(["replaced while it was read"]);
    expect(home.bots.flatMap((bot) => bot.files.map((file) => file.path))).not.toContain(soul);
  });
});

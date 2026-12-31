// The files in a bot's OpenClaw workspace that don't come over: each ordinary one is counted, by
// where it is, and none is opened.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readOpenClawHome } from "../src/index.ts";
import { DECOY, makeHome, write } from "./make-home.ts";

/** What the reader left of `bot` as an ordinary file, each by its place and how many it stands for. */
const besideOf = (home: ReturnType<typeof readOpenClawHome>, bot: string) =>
  home.skipped
    .filter((each) => each.left === "filesBeside" && each.bot === bot)
    .map((each) => [each.where, each.count]);

describe("ordinary files beside a bot's instructions", () => {
  it("#6688: counts each one that stays, by its place, and no hidden one", () => {
    const { dir, mainWorkspace } = makeHome();
    write(join(mainWorkspace, "packing-list.csv"), "item,count\nsocks,4\n");
    write(join(mainWorkspace, "trips/lisbon.txt"), "May\n");
    write(join(mainWorkspace, "memory/rates.csv"), "from,to\n");
    write(join(mainWorkspace, ".env"), `KEY=${DECOY}\n`);
    const home = readOpenClawHome(dir);
    expect(besideOf(home, "main")).toEqual(
      ["BOOT.md", "DREAMS.md", "HEARTBEAT.md"]
        .concat([join("memory", "photo.jpg"), join("memory", "rates.csv")])
        .concat(["packing-list.csv", "trips"])
        .map((name) => [join(mainWorkspace, name), 1]),
    );
    expect(home.summary.each[0]?.left.filesBeside).toBe(7);
    expect(JSON.stringify(home)).not.toContain(DECOY);
  });

  it("#6688: the bot's own picture isn't counted, and another file in its folder is", () => {
    const { dir, mainWorkspace } = makeHome();
    const avatars = join(mainWorkspace, "avatars");
    const places = () => besideOf(readOpenClawHome(dir), "main").map(([where]) => where);
    write(join(avatars, ".DS_Store"), "x");
    expect(places()).not.toContain(avatars);
    write(join(avatars, "sketch.png"), "x");
    expect(places()).toContain(avatars);
  });

  it("#6688: in a workspace outside the home, says how many and where, and names none", () => {
    const { dir, researchWorkspace } = makeHome();
    write(join(researchWorkspace, "packing-list.csv"), "item,count\n");
    write(join(researchWorkspace, "budget.pdf"), "x");
    write(join(researchWorkspace, ".env"), `KEY=${DECOY}\n`);
    const home = readOpenClawHome(dir);
    expect(besideOf(home, "research")).toEqual([[researchWorkspace, 2]]);
    expect(JSON.stringify(home.skipped)).not.toContain("packing-list");
  });
});

// The junctions in the agents' folders as a bot's own skill comes back from behind a shared one: the
// one that leads to the shared copy makes room for it, and any other stays. On the real disk, with
// the junctions the engine makes itself.
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot, linkBotSkills } from "../src/bots/index.ts";
import { createLibrary } from "../src/library/library.ts";
import { createFileStore } from "../src/tools/files.ts";
import { testRecord } from "./helpers.ts";

const botId = "bot-1";

/**
 * A bot whose own skill in `place`, or one in each place when `both`, stands aside for a shared one,
 * linked by the engine before and after.
 */
async function aside(place: string, both = false) {
  const home = tempDir("library-junction-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  createBot(botsRoot, { id: botId, name: "Bot", agent: "codex" });
  const folder = join(botsRoot, botId);
  const original = join(folder, place, "skills", "tide");
  const other = join(folder, place === ".claude" ? ".agents" : ".claude", "skills", "tide");
  const copy = join(folder, "skills", "tide");
  const archive = join(folder, "archive", "skills");
  mkdirSync(join(original, "notes"), { recursive: true });
  writeFileSync(join(original, "SKILL.md"), "Original.");
  writeFileSync(join(original, "notes", "moon.md"), "Full.");
  if (both) {
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "SKILL.md"), "The other.");
  }
  expect(await linkBotSkills(botsRoot, botId)).toEqual([]);
  if (!both) expect(readlinkSync(other)).toBe(original);
  const library = createLibrary({
    record: testRecord(join(home, "record.sqlite")),
    botsRoot,
    store: createFileStore(home, { under: "library" }),
    now: () => 1000,
  });
  onTestFinished(() => library.close());
  const share = library.callers["library.share"]!({
    name: "tide",
    description: "Reads tides.",
    text: "Shared.",
    botIds: [botId],
    archiveOwn: true,
  });
  if ("refused" in share) throw new Error(share.refused);
  const { skillId, versionId } = share.value as { skillId: string; versionId: string };
  await library.copies.place(botId, "share", false);
  // It says the other folder's link is in the way: that one leads to the original's place.
  await linkBotSkills(botsRoot, botId);
  // The engine's own, where the original stood; the other folder's still leads there.
  expect(readlinkSync(original)).toBe(copy);
  expect(readlinkSync(other)).toBe(both ? copy : original);
  const [kept] = readdirSync(archive);
  const ACTIONS = {
    Undo: () => library.callers["library.undo"]!({ botId, skillId }),
    Off: () => library.callers["library.switch"]!({ skillId, botId, on: false }),
    Delete: () => library.callers["library.delete"]!({ skillId }),
    Rename: () => library.callers["library.rename"]!({ skillId, versionId, name: "tides" }),
  };
  return {
    ...{ home, folder, original, other, copy, archive },
    run: () => library.copies.place(botId, "again", false),
    link: () => linkBotSkills(botsRoot, botId, {}, undefined, () => library.copies.waiting(botId)),
    keptText: () => readFileSync(join(archive, kept!, "SKILL.md"), "utf8"),
    after: async (action: keyof typeof ACTIONS) => {
      expect(ACTIONS[action]()).toHaveProperty("value");
      await library.copies.place(botId, action, false);
    },
  };
}

describe.runIf(process.platform === "win32")("a junction where the original skill stood", () => {
  it.each(
    (["Undo", "Off", "Delete", "Rename"] as const).flatMap((action) =>
      ([".claude", ".agents"] as const).map((place) => [action, place] as const),
    ),
  )(
    "#2112: %s brings the bot's own skill back to %s, where the engine's junction to the shared copy stood",
    async (action, place) => {
      const { folder, original, other, copy, archive, after } = await aside(place);
      await after(action);
      expect(readdirSync(join(folder, "skills"))).toEqual(action === "Rename" ? ["tides"] : []);
      expect(lstatSync(original).isDirectory()).toBe(true);
      expect(readFileSync(join(original, "SKILL.md"), "utf8")).toBe("Original.");
      expect(readFileSync(join(original, "notes", "moon.md"), "utf8")).toBe("Full.");
      expect(readdirSync(archive)).toEqual([]);
      expect(existsSync(copy)).toBe(false);
      expect(readlinkSync(other)).toBe(original);
      expect(readFileSync(join(other, "SKILL.md"), "utf8")).toBe("Original.");
    },
  );

  it("#2112: a junction to the shared copy that a person made makes room too", async () => {
    const { original, copy, archive, after } = await aside(".claude");
    rmSync(original);
    symlinkSync(copy, original, "junction");
    await after("Undo");
    expect(lstatSync(original).isDirectory()).toBe(true);
    expect(readFileSync(join(original, "SKILL.md"), "utf8")).toBe("Original.");
    expect(readdirSync(archive)).toEqual([]);
  });

  it("#2112: an original held open as it goes back gets no link in its place, and the next run brings it back", async () => {
    const { original, other, archive, after, link, run } = await aside(".claude", true);
    const held = readdirSync(archive).find(
      (name) => readFileSync(join(archive, name, "SKILL.md"), "utf8") === "The other.",
    )!;
    const fd = openSync(join(archive, held, "SKILL.md"), "r");
    try {
      await after("Off");
    } finally {
      closeSync(fd);
    }
    expect(readFileSync(join(original, "SKILL.md"), "utf8")).toBe("Original.");
    expect(readdirSync(archive)).toEqual([held]);
    expect(await link()).toEqual([]);
    expect(lstatSync(other, { throwIfNoEntry: false })).toBeUndefined();
    await run();
    expect(readFileSync(join(other, "SKILL.md"), "utf8")).toBe("The other.");
    expect(readdirSync(archive)).toEqual([]);
  });

  it.each([
    ["Off", ".claude", "another folder"],
    ["Delete", ".agents", "the other agent's folder"],
  ] as const)(
    "#2112: %s removes the shared copy despite a junction in %s to %s that blocks Undo",
    async (action, place, where) => {
      const { home, original, other, copy, archive, keptText, after } = await aside(place);
      const elsewhere = join(home, "elsewhere");
      mkdirSync(elsewhere);
      writeFileSync(join(elsewhere, "SKILL.md"), "Other.");
      const target = where === "another folder" ? elsewhere : other;
      rmSync(original);
      rmSync(other);
      // By way of the other agent's folder it is the shared copy as well.
      symlinkSync(copy, other, "junction");
      symlinkSync(target, original, "junction");
      const before = [original, other].map((path) => readlinkSync(path));
      const readCopy = () => readFileSync(join(copy, "SKILL.md"), "utf8");
      await after("Undo");
      expect(readCopy()).toContain("Shared.");
      await after(action);
      expect(existsSync(copy)).toBe(false);
      expect([original, other].map((path) => readlinkSync(path))).toEqual(before);
      expect(readdirSync(archive)).toHaveLength(1);
      expect(keptText()).toBe("Original.");
      expect(readFileSync(join(elsewhere, "SKILL.md"), "utf8")).toBe("Other.");
    },
  );
});

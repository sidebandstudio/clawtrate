// The junctions in the agents' folders as a bot's own skill comes back from behind a shared one: the
// one that leads to the shared copy makes room for it, and any other stays. On the real disk, with
// the junctions the engine makes itself. And a switch on while the bot's `skills` can't be looked in.
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot, linkBotSkills } from "../src/bots/index.ts";
import { libraryOnUnchecked, libraryOwnUnchecked, libraryOwnWaits } from "../src/library/copies.ts";
import { libraryLeftKey } from "../src/library/forget.ts";
import { createLibrary, libraryOwnSkill } from "../src/library/library.ts";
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
  createBot(botsRoot, { id: botId, name: "Bot", agent: "codex", at: 0 });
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
    /** Why a skill isn't as it should be in the bot's folder, as the record keeps it. */
    why: () => {
      const db = new DatabaseSync(join(home, "record.sqlite"));
      try {
        const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(libraryLeftKey(botId));
        return row && Object.values(JSON.parse(String(row.value)))[0];
      } finally {
        db.close();
      }
    },
    keptText: () => readFileSync(join(archive, kept!, "SKILL.md"), "utf8"),
    /** The shared skill's next edit, and the bot's run after it. */
    edit: async (words: string) => {
      const now = library.readers["library.skill"]!({ skillId });
      const { versionId, text } = (now as { value: { versionId: string; text: string } }).value;
      const edited = { skillId, versionId, text: text.replace(/\S+\s*$/, `${words}\n`) };
      expect(library.callers["library.edit"]!(edited)).toHaveProperty("value");
      await library.copies.place(botId, words, false);
    },
    act: (action: keyof typeof ACTIONS) => expect(ACTIONS[action]()).toHaveProperty("value"),
    /** Why the bot's own that wait aren't back, as an app is told. */
    said: async () => {
      const caller = { from: { deviceId: "d1", allowed: "manage" } } as never;
      const answer = await library.readers["library.own"]({ botId }, undefined, caller);
      if ("refused" in answer) throw new Error(answer.refused);
      return (answer.value as { waiting?: { why: string }[] }).waiting?.map(({ why }) => why);
    },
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

  it.each([".claude", ".agents"] as const)(
    "#2112: after a rename beside the bot's own skill in %s, each later edit of the shared one reaches the bot, by the engine's junctions too",
    async (place) => {
      const { folder, original, archive, after, link, edit, why } = await aside(place);
      await after("Rename");
      await link();
      const paths = ["skills", ".claude/skills", ".agents/skills"].map((each) =>
        join(folder, each, "tides"),
      );
      for (const words of ["Edited.", "Again."]) {
        await edit(words);
        expect(why()).toBeUndefined();
        for (const path of paths) {
          expect(readFileSync(join(path, "SKILL.md"), "utf8")).toContain(words);
        }
        expect(readdirSync(join(folder, "skills"))).toEqual(["tides"]);
        expect(readFileSync(join(original, "SKILL.md"), "utf8")).toBe("Original.");
        expect(readdirSync(archive)).toEqual([]);
      }
    },
  );

  it.each(["Off", "Delete", "Rename"] as const)(
    "#2112: %s with the bot's newer skill in the other place takes the engine's junction away, and once that one has gone the next run brings the original back",
    async (action) => {
      const { original, other, archive, after, run, why } = await aside(".claude");
      rmdirSync(other); // The engine's junction, which leads to where the original stood.
      mkdirSync(other);
      writeFileSync(join(other, "SKILL.md"), "Newer.");
      await after(action);
      expect(why()).toBe(libraryOwnWaits(".agents/skills/tide"));
      expect(lstatSync(original, { throwIfNoEntry: false })).toBeUndefined();
      expect(readFileSync(join(other, "SKILL.md"), "utf8")).toBe("Newer.");
      expect(readdirSync(archive)).toHaveLength(1);
      rmSync(other, { recursive: true });
      await run();
      expect(why()).toBeUndefined();
      expect(readFileSync(join(original, "SKILL.md"), "utf8")).toBe("Original.");
      expect(readdirSync(archive)).toEqual([]);
    },
  );

  it.each([".claude", ".agents"] as const)(
    "#2112: after Off nothing is said of the bot's own skill in %s before the bot's run, then only the newer skill in its way, and nothing once it is back",
    async (place) => {
      const { folder, original, other, act, run, said } = await aside(place);
      act("Off");
      expect(await said()).toBeUndefined();
      rmdirSync(other); // The engine's junction, which leads to where the original stood.
      mkdirSync(other);
      writeFileSync(join(other, "SKILL.md"), "Newer.");
      await run();
      const inWay = `${place === ".claude" ? ".agents" : ".claude"}/skills/tide`;
      expect(await said()).toEqual([libraryOwnWaits(inWay)]);
      expect(readFileSync(join(folder, inWay, "SKILL.md"), "utf8")).toBe("Newer.");
      rmSync(other, { recursive: true });
      await run();
      expect(await said()).toBeUndefined();
      expect(readFileSync(join(original, "SKILL.md"), "utf8")).toBe("Original.");
    },
  );

  it.each([".claude", ".agents"] as const)(
    "#2112: with the engine's junction left in %s only the bot's newer skill it leads to is said to be in the way",
    async (place) => {
      const { original, copy, archive, act, run, said } = await aside(place);
      const [kept] = readdirSync(archive);
      const fd = openSync(join(archive, kept!, "SKILL.md"), "r");
      try {
        act("Off");
        await run();
      } finally {
        closeSync(fd);
      }
      mkdirSync(copy);
      writeFileSync(join(copy, "SKILL.md"), "Newer.");
      symlinkSync(copy, original, "junction");
      expect(await said()).toEqual([libraryOwnWaits("skills/tide")]);
      rmSync(copy, { recursive: true });
      rmdirSync(original);
      await run();
      expect(await said()).toBeUndefined();
      expect(readFileSync(join(original, "SKILL.md"), "utf8")).toBe("Original.");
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

  it.each(
    (["Off", "Delete", "Rename"] as const).flatMap((action) =>
      ([".claude", ".agents"] as const).map((place) => [action, place] as const),
    ),
  )(
    "#2112: %s with the original of %s held open brings the other one back at once, puts no link in the held one's place, and the next run brings that back too",
    async (action, place) => {
      const at = await aside(".claude", true);
      const both = [
        { path: at.original, text: "Original." },
        { path: at.other, text: "The other." },
      ];
      const [first, free] = place === ".claude" ? both : both.toReversed();
      const held = readdirSync(at.archive).find(
        (name) => readFileSync(join(at.archive, name, "SKILL.md"), "utf8") === first!.text,
      )!;
      const fd = openSync(join(at.archive, held, "SKILL.md"), "r");
      try {
        await at.after(action);
        expect(readFileSync(join(free!.path, "SKILL.md"), "utf8")).toBe(free!.text);
        expect(readdirSync(at.archive)).toEqual([held]);
        // With "tides" there after a rename, it has something to link.
        await at.link();
        expect(lstatSync(first!.path, { throwIfNoEntry: false })).toBeUndefined();
      } finally {
        closeSync(fd);
      }
      await at.run();
      for (const { path, text } of both) {
        expect(lstatSync(path).isDirectory()).toBe(true);
        expect(readFileSync(join(path, "SKILL.md"), "utf8")).toBe(text);
      }
      expect(readdirSync(at.archive)).toEqual([]);
    },
  );

  it.each([".claude", ".claude/skills"])(
    "#2112: with a junction at %s itself the original waits in the archive, nothing behind it changes, and the reason names that folder",
    async (link) => {
      const { home, folder, original, copy, archive, keptText, after, run, why } =
        await aside(".claude");
      const elsewhere = join(home, "elsewhere");
      const behind = join(elsewhere, link === ".claude" ? "skills" : ".");
      mkdirSync(behind, { recursive: true });
      symlinkSync(copy, join(behind, "tide"), "junction");
      rmSync(original);
      rmSync(join(folder, link), { recursive: true, maxRetries: 8 });
      symlinkSync(elsewhere, join(folder, link), "junction");
      await after("Undo");
      expect(why()).toBe(libraryOwnUnchecked(link));
      expect(readFileSync(join(copy, "SKILL.md"), "utf8")).toContain("Shared.");
      expect(readlinkSync(join(behind, "tide"))).toBe(copy);
      expect(keptText()).toBe("Original.");
      // The junction itself, never what it leads to.
      rmdirSync(join(folder, link));
      await run();
      expect(why()).toBeUndefined();
      expect(readFileSync(join(original, "SKILL.md"), "utf8")).toBe("Original.");
      expect(readdirSync(archive)).toEqual([]);
    },
  );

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

/** What keeps the engine out of a bot's `skills`. Each answers how it goes away again. */
const IN_THE_WAY = {
  "held open by another program": (skills: string) => {
    mkdirSync(skills, { recursive: true });
    // Sharing nothing, so that no other program lists it.
    const fd = openSync(skills, constants.O_RDONLY | 0x10000000);
    return () => closeSync(fd);
  },
  "a file": (skills: string) => {
    rmSync(skills, { recursive: true, maxRetries: 8, force: true });
    writeFileSync(skills, "Mine.");
    return () => {
      expect(readFileSync(skills, "utf8")).toBe("Mine.");
      rmSync(skills);
    };
  },
  "a junction": (skills: string) => {
    const elsewhere = tempDir("library-elsewhere-");
    writeFileSync(join(elsewhere, "mine.txt"), "Mine.");
    rmSync(skills, { recursive: true, maxRetries: 8, force: true });
    symlinkSync(elsewhere, skills, "junction");
    return () => {
      // Nothing was put behind it.
      expect(readdirSync(elsewhere)).toEqual(["mine.txt"]);
      rmdirSync(skills);
    };
  },
};

/** A shared skill that is off for the bot, and what is in the way at the bot's `skills`. */
function shutOut(what: keyof typeof IN_THE_WAY, own?: string) {
  const home = tempDir("library-switch-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  createBot(botsRoot, { id: botId, name: "Bot", agent: "codex", at: 0 });
  const folder = join(botsRoot, botId);
  if (own !== undefined) {
    mkdirSync(join(folder, own), { recursive: true });
    writeFileSync(join(folder, own, "SKILL.md"), "Original.");
  }
  const library = createLibrary({
    record: testRecord(join(home, "record.sqlite")),
    botsRoot,
    store: createFileStore(home, { under: "library" }),
    now: () => 1000,
  });
  onTestFinished(() => library.close());
  const given = { name: "tide", description: "Reads tides.", text: "Shared.", botIds: [] };
  const share = library.callers["library.share"]!(given);
  if ("refused" in share) throw new Error(share.refused);
  const { skillId } = share.value as { skillId: string };
  const goes = IN_THE_WAY[what](join(folder, "skills"));
  let isThere = true;
  const free = () => {
    if (isThere) goes();
    isThere = false;
  };
  onTestFinished(free);
  return {
    ...{ folder, free },
    switchOn: (archiveOwn: boolean) =>
      library.callers["library.switch"]!({ skillId, botId, on: true, archiveOwn }),
    on: () =>
      (library.readers["library.skill"]!({ skillId }) as { value: { on: string[] } }).value.on,
    run: () => library.copies.place(botId, "run", false),
    shared: () => readFileSync(join(folder, "skills", "tide", "SKILL.md"), "utf8"),
  };
}

describe.runIf(process.platform === "win32")(
  "a switch on while `skills` can't be looked in",
  () => {
    const ways = Object.keys(IN_THE_WAY) as (keyof typeof IN_THE_WAY)[];

    it.each(ways)(
      "#2112: with `skills` %s, a switch on is refused with that folder, a yes included, and works once it is a folder again",
      async (what) => {
        const { free, switchOn, on, run, shared } = shutOut(what);
        for (const archiveOwn of [false, true]) {
          expect(switchOn(archiveOwn)).toEqual({ refused: libraryOnUnchecked("Bot", "skills") });
          expect(on()).toEqual([]);
        }
        await run();
        free();
        expect(switchOn(false)).toHaveProperty("value");
        await run();
        expect(shared()).toContain("Shared.");
      },
    );

    it.each(
      ways.flatMap((what) =>
        ([".claude", ".agents"] as const).map((place) => [what, place] as const),
      ),
    )(
      "#2112: with `skills` %s, a switch on asks about the bot's own skill in %s, which stays there until the shared one can come",
      async (what, place) => {
        const own = join(place, "skills", "tide");
        const { folder, free, switchOn, on, run, shared } = shutOut(what, own);
        const original = join(folder, own, "SKILL.md");
        expect(switchOn(false)).toEqual({
          ...{ refused: libraryOwnSkill(["Bot"], "tide"), kind: "own-skill", botIds: [botId] },
        });
        expect(on()).toEqual([]);
        expect(switchOn(true)).toHaveProperty("value");
        await run();
        expect(readFileSync(original, "utf8")).toBe("Original.");
        free();
        await run();
        expect(shared()).toContain("Shared.");
        const archive = join(folder, "archive", "skills");
        const kept = readdirSync(archive).map((name) => join(archive, name, "SKILL.md"));
        expect(kept.map((path) => readFileSync(path, "utf8"))).toEqual(["Original."]);
      },
    );
  },
);

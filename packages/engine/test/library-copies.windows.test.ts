// An agent folder keeps its junction even after the shared skill's folder goes.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot } from "../src/bots/index.ts";
import { createLibrary } from "../src/library/library.ts";
import { createFileStore } from "../src/tools/files.ts";
import { testRecord } from "./helpers.ts";

describe.runIf(process.platform === "win32")("a junction where the original skill stood", () => {
  it.each([
    ["Off", ".claude"],
    ["Delete", ".agents"],
  ])(
    "#2112: %s removes the shared copy despite a junction in %s that blocks Undo",
    async (action, place) => {
      const home = tempDir("library-junction-");
      const botsRoot = join(home, "bots");
      const botId = "bot-1";
      mkdirSync(botsRoot);
      createBot(botsRoot, { id: botId, name: "Bot", agent: "codex" });
      const folder = join(botsRoot, botId);
      const original = join(folder, place, "skills", "tide");
      const copy = join(folder, "skills", "tide");
      const archive = join(folder, "archive", "skills");
      mkdirSync(original, { recursive: true });
      writeFileSync(join(original, "SKILL.md"), "Original.");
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
      const { skillId } = share.value as { skillId: string };
      await library.copies.place(botId, "share", false);
      const [kept] = readdirSync(archive);
      const readCopy = () => readFileSync(join(copy, "SKILL.md"), "utf8");
      expect(readCopy()).toContain("Shared.");
      symlinkSync(copy, original, "junction");
      const before = readlinkSync(original);
      expect(library.callers["library.undo"]!({ botId, skillId })).toHaveProperty("value");
      await library.copies.place(botId, "undo", false);
      expect(readCopy()).toContain("Shared.");
      expect(readlinkSync(original)).toBe(before);
      const result =
        action === "Off"
          ? library.callers["library.switch"]!({ skillId, botId, on: false })
          : library.callers["library.delete"]!({ skillId });
      expect(result).toHaveProperty("value");
      await library.copies.place(botId, "remove", false);
      expect(existsSync(copy)).toBe(false);
      expect(lstatSync(original).isSymbolicLink()).toBe(true);
      expect(readlinkSync(original)).toBe(before);
      expect(readFileSync(join(archive, kept!, "SKILL.md"), "utf8")).toBe("Original.");
    },
  );
});

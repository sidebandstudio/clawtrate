import {
  existsSync,
  linkSync,
  rmSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  BotError,
  createBot,
  listBots,
  purgeRemovedBot,
  readBot,
  readBotFile,
  removeBot,
  restoreBot,
  setPicture,
  turnText,
  writeBot,
  writeBotFile,
} from "../../src/index.ts";

const refusal = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    if (error instanceof BotError) return error.code;
    throw error;
  }
  return undefined;
};

/** A bots root and, beside it, a folder the module must never touch. */
function setUp() {
  const parent = tempDir("bots-safety-");
  const root = join(parent, "bots");
  const outside = join(parent, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.md"), "secret");
  const { id } = createBot(root, { name: "Ada", job: "Job.", agent: "codex" });
  return { root, outside, id, folder: join(root, id) };
}

const outsideIsUntouched = (outside: string) => {
  expect(readdirSync(outside)).toEqual(["secret.md"]);
  expect(readFileSync(join(outside, "secret.md"), "utf8")).toBe("secret");
};

describe("bot folder safety", () => {
  it("keeps a caller's name, file name or path inside the bot's folder", () => {
    const { root, outside, id } = setUp();
    const parentRelative = "../outside";

    const made = createBot(root, { name: "../../outside", job: "", agent: "codex" });
    expect(made.id).toBe("outside");
    for (const badId of ["..", ".", parentRelative, "/tmp", "ada/..", "ada/../ada", "Ada", ""]) {
      expect(refusal(() => readBot(root, badId))).toBe("invalid");
      expect(refusal(() => writeBot(root, badId, made))).toBe("invalid");
      expect(refusal(() => removeBot(root, badId))).toBe("invalid");
    }
    for (const name of [
      "../outside/secret.md",
      "../../outside/secret.md",
      "/etc/hosts",
      join(outside, "secret.md"),
      "bot.json",
      "CLAUDE.md",
      "notes.md",
      "memory/../SOUL.md",
      "memory/../../../outside/secret.md",
      "memory/./x.md",
      "memory/.x.md",
      "memory\\..\\x.md",
      "memory/x.txt",
      "skills/../SKILL.md",
      "skills/a/b/SKILL.md",
      "./SOUL.md",
    ]) {
      expect(refusal(() => readBotFile(root, id, name))).toBe("invalid");
      expect(refusal(() => writeBotFile(root, id, name, "x", null))).toBe("invalid");
    }
    for (const entry of ["../outside-1", "../bots/ada-1", "/tmp-1", "ada", ".."]) {
      expect(refusal(() => restoreBot(root, entry))).toBe("invalid");
      expect(refusal(() => purgeRemovedBot(root, entry))).toBe("invalid");
    }
    outsideIsUntouched(outside);
  });

  it("never follows a link inside a bot's folder, for a read or a write", () => {
    const { root, outside, id, folder } = setUp();
    const secret = join(outside, "secret.md");
    renameSync(join(folder, "MEMORY.md"), join(folder, "old-memory.md"));
    symlinkSync(secret, join(folder, "MEMORY.md"));
    symlinkSync(outside, join(folder, "memory"), "junction");
    symlinkSync(secret, join(folder, "picture.png"));

    expect(refusal(() => readBotFile(root, id, "MEMORY.md"))).toBe("invalid");
    expect(refusal(() => writeBotFile(root, id, "MEMORY.md", "x", null))).toBe("invalid");
    expect(refusal(() => readBotFile(root, id, "memory/secret.md"))).toBe("invalid");
    expect(refusal(() => writeBotFile(root, id, "memory/new.md", "x", null))).toBe("invalid");
    expect(turnText(root, id)).toBe("Job.\n");
    // A picture that replaces a linked one removes the link, not what it points at.
    setPicture(root, id, { creature: "owl", colour: "teal" }, readBot(root, id));
    expect(existsSync(join(folder, "picture.png"))).toBe(false);
    outsideIsUntouched(outside);

    renameSync(join(folder, "bot.json"), join(folder, "old-bot.json"));
    symlinkSync(join(folder, "old-bot.json"), join(folder, "bot.json"));
    expect(listBots(root)).toEqual({ bots: [], notBots: [{ folder: id, reason: "invalid" }] });
  });

  it("never follows or writes through a linked bot folder", () => {
    const { root, outside, id, folder } = setUp();
    writeFileSync(
      join(outside, "bot.json"),
      readFileSync(join(folder, "bot.json"), "utf8").replace('"ada"', '"linked"'),
    );
    const botJson = readFileSync(join(outside, "bot.json"), "utf8");
    symlinkSync(outside, join(root, "linked"), "junction");

    expect(listBots(root).notBots).toEqual([{ folder: "linked", reason: "invalid" }]);
    expect(refusal(() => readBot(root, "linked"))).toBe("invalid");
    expect(refusal(() => writeBot(root, "linked", readBot(root, id)))).toBe("invalid");
    expect(refusal(() => readBotFile(root, "linked", "SOUL.md"))).toBe("invalid");
    expect(refusal(() => writeBotFile(root, "linked", "SOUL.md", "x", null))).toBe("invalid");
    expect(refusal(() => setPicture(root, "linked", null, readBot(root, id)))).toBe("invalid");
    expect(refusal(() => turnText(root, "linked"))).toBe("invalid");
    expect(refusal(() => removeBot(root, "linked"))).toBe("invalid");
    expect(readdirSync(outside).sort()).toEqual(["bot.json", "secret.md"]);
    expect(readFileSync(join(outside, "bot.json"), "utf8")).toBe(botJson);

    // A linked .removed is never moved into, restored from or emptied.
    mkdirSync(join(outside, "ada-1"));
    symlinkSync(outside, join(root, ".removed"), "junction");
    expect(refusal(() => removeBot(root, id))).toBe("invalid");
    expect(readBot(root, id).id).toBe(id);
    expect(refusal(() => restoreBot(root, "ada-1"))).toBe("not-found");
    expect(refusal(() => purgeRemovedBot(root, "ada-1"))).toBe("not-found");
    expect(existsSync(join(outside, "ada-1"))).toBe(true);
  });

  it("refuses a file that has another name elsewhere, a hard link", () => {
    const { root, outside, id, folder } = setUp();
    linkSync(join(outside, "secret.md"), join(folder, "USER.md"));
    expect(refusal(() => readBotFile(root, id, "USER.md"))).toBe("invalid");

    createBot(root, { name: "Bea", job: "", agent: "codex" });
    writeFileSync(join(root, "bea", "MEMORY.md"), "Bea's memory.");
    rmSync(join(folder, "MEMORY.md"));
    linkSync(join(root, "bea", "MEMORY.md"), join(folder, "MEMORY.md"));
    expect(refusal(() => readBotFile(root, id, "MEMORY.md"))).toBe("invalid");
    expect(turnText(root, id)).toBe("Job.\n");
    outsideIsUntouched(outside);
  });

  it("refuses a device name of Windows in any part of a path and never makes one a folder", () => {
    const { root, id } = setUp();
    for (const name of [
      "memory/CON.md",
      "memory/nul.md",
      "memory/com1.md",
      "memory/LPT9.notes.md",
      "memory/aux/notes.md",
      "skills/Prn/SKILL.md",
    ]) {
      expect(refusal(() => readBotFile(root, id, name))).toBe("invalid");
      expect(refusal(() => writeBotFile(root, id, name, "x", null))).toBe("invalid");
    }
    expect(createBot(root, { name: "Con", job: "", agent: "codex" }).id).toBe("con-2");
    expect(createBot(root, { name: "NUL", job: "", agent: "codex" }).id).toBe("nul-2");
    expect(refusal(() => readBot(root, "con"))).toBe("invalid");
  });
});

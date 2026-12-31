// A copy of a bot reads each file whole and checks it again after: one that changes while it is
// read fails the copy. The read is made to change the file by a stand-in for `readSync`.
import * as fs from "node:fs";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { walk } from "../../src/bots/files.ts";
import { ownFiles } from "../../src/bots/own-files.ts";
import { readSkillFiles, sumOf } from "../../src/bots/skill-files.ts";
import { BotError, createBot } from "../../src/bots/index.ts";

/**
 * The file a read changes, by its device and inode, exactly, as a number may give two files'
 * alike, and its path to append to.
 */
const change = vi.hoisted(() => ({ dev: -1n, ino: -1n, path: "", done: false }));
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  const readSync = ((fd: number, ...rest: unknown[]) => {
    const read = (original.readSync as (...args: unknown[]) => number)(fd, ...rest);
    const seen = original.fstatSync(fd, { bigint: true });
    if (!change.done && seen.dev === change.dev && seen.ino === change.ino) {
      change.done = true;
      original.appendFileSync(change.path, " More.");
    }
    return read;
  }) as typeof fs.readSync;
  return { ...original, readSync, default: { ...original, readSync } };
});

describe("a copy of a bot", () => {
  it("#2111: a nested skill keeps its file hashes and the full time of a large file", () => {
    const root = tempDir("bots-");
    const { id } = createBot(root, { name: "Notes", job: "", agent: "codex" });
    const skill = join(root, id, "skills", "plan");
    mkdirSync(join(skill, "notes"), { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "Plan.");
    const text = Buffer.from("Draft");
    const file = join(skill, "notes", "draft.md");
    writeFileSync(file, text);
    const expected = sumOf(text, fs.statSync(file).mode);
    const { whole } = readSkillFiles(walk(skill, [], false)!);
    expect(typeof whole === "object" && whole.files.get("notes/draft.md")?.sum).toBe(expected);
    const path = "skills/plan/notes/draft.md";
    expect(ownFiles(root, id).files.get(path)?.state).toBe(expected);
    fs.truncateSync(file, 1024 * 1024 + 1);
    fs.utimesSync(file, 1700000000, 1700000000.123456);
    const { size, mtimeMs } = fs.statSync(file);
    expect(ownFiles(root, id).files.get(path)?.state).toBe(`${size}:${mtimeMs}`);
  });

  it("#2111: a small file that cannot be read still tracks edits by size and fractional time", () => {
    const root = tempDir("bots-");
    const { id } = createBot(root, { name: "Notes", job: "", agent: "codex" });
    const file = join(root, id, "MEMORY.md");
    writeFileSync(file, "Draft");
    fs.linkSync(file, join(root, "other.md"));
    const state = () => ownFiles(root, id).files.get("MEMORY.md")?.state;
    fs.utimesSync(file, 1700000000, 1700000000.123456);
    expect(state()).toBe(`5:${fs.statSync(file).mtimeMs}`);
    writeFileSync(file, "Edited");
    fs.utimesSync(file, 1700000001, 1700000001.123456);
    expect(state()).toBe(`6:${fs.statSync(file).mtimeMs}`);
  });

  it("fails, leaving no folder, when a file changes while it is read", () => {
    const root = tempDir("bots-");
    createBot(root, { name: "Notes", job: "Keeps notes.", agent: "codex", id: "notes" });
    const skill = join(root, "notes", "skills", "plan");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "Plans.");
    const path = join(skill, "SKILL.md");
    const stat = fs.statSync(path, { bigint: true });
    Object.assign(change, { dev: stat.dev, ino: stat.ino, path, done: false });
    const before = readdirSync(root).sort();
    let failed: unknown;
    try {
      createBot(root, { name: "Copy", job: "", agent: "codex", copyOf: "notes" });
    } catch (error) {
      failed = error;
    }
    expect(change.done).toBe(true);
    expect(failed).toBeInstanceOf(BotError);
    expect((failed as BotError).code).toBe("changed");
    expect(readdirSync(root).sort()).toEqual(before);
  });
});

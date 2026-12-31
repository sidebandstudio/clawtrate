import { utimesSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import * as files from "../../src/bots/files.ts";
import { createBot, listBotFiles, readBotPiece, writeBotFile } from "../../src/bots/index.ts";

it("#8373: listing and opening a note agree on its time one nanosecond before the next millisecond", () => {
  const root = tempDir("note-time-");
  const { id } = createBot(root, { name: "Ada", job: "", agent: "claude" });
  const name = "memory/garden.md";
  const path = join(root, id, name);
  writeBotFile(root, id, name, "Beans.", null);

  // utimesSync can set the whole millisecond the reader sees. Supply the floating-point
  // stat for the same millisecond plus 999,999 ns, which rounds up at this date.
  const at = 1_796_053_560_000;
  utimesSync(path, at / 1000, at / 1000);
  const { entryAt } = files;
  const rounded = vi.spyOn(files, "entryAt").mockImplementation((file) => {
    const entry = entryAt(file);
    if (file === path && entry) entry.mtimeMs = at + 0.999_999;
    return entry;
  });
  onTestFinished(() => rounded.mockRestore());

  const listed = listBotFiles(root, id).find((file) => file.name === name);
  const opened = readBotPiece(root, id, name, 0, 100, 100);
  expect(opened.changedAt).toBe(at);
  expect(listed?.changedAt).toBe(opened.changedAt);
});

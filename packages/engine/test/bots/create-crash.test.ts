import type * as nodeFs from "node:fs";
import { readdirSync, renameSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { createBot, listBots } from "../../src/index.ts";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof nodeFs>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

it("leaves no bot when create fails at its last step", () => {
  const root = tempDir("bots-");
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw new Error("crashed");
  });

  expect(() => createBot(root, { name: "Ada", job: "Job.", agent: "codex" })).toThrow("crashed");
  expect(readdirSync(root)).toEqual([]);
  expect(listBots(root)).toEqual({ bots: [], notBots: [] });
  expect(createBot(root, { name: "Ada", job: "Job.", agent: "codex" }).id).toBe("ada");
});

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { ATTACH_PDF_PATH } from "../../../tools/scripted-files.ts";
import { closeHome, ENGINE_LINK_UPDATE, linker } from "../simulator/engine-fixture.ts";

it("#1479: the iPhone file check updates the linked PDF after the bot's session closes", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "clawtrate-link-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  async function inNewSession(turnId: string, text: string) {
    const session = await linker({ cwd, instructions: "", env: {} });
    try {
      await session.startTurn({ turnId, text, files: [] });
      return readFileSync(join(cwd, ATTACH_PDF_PATH), "utf8");
    } finally {
      await session.close();
    }
  }

  const draft = await inNewSession("first", "Link check");
  expect(draft).toContain("Lake loop review");
  const update = await inNewSession("second", ENGINE_LINK_UPDATE);
  expect(update).toBe(draft.replace("Lake loop review", "Lake loop update"));
});

it("#2074: a check's engine is closed and its home removed whatever fails first, and every failure is said", async () => {
  const home = mkdtempSync(join(tmpdir(), "clawtrate-close-"));
  const unlinked = new Error("The machine didn't unlink.");
  const open = new Error("The engine didn't close.");
  const closed: boolean[] = [];
  const fails = (error: Error) => async () => {
    closed.push(existsSync(home));
    throw error;
  };
  await expect(closeHome(home, fails(unlinked), async () => closed.push(true))).rejects.toBe(
    unlinked,
  );
  expect(closed).toEqual([true, true]);
  expect(existsSync(home)).toBe(false);
  // No system removes a path with a null character in it.
  await expect(closeHome("\0", fails(open))).rejects.toMatchObject({
    errors: [open, { code: "ERR_INVALID_ARG_VALUE" }],
  });
});

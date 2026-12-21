import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { ATTACH_PDF_PATH } from "../../../tools/scripted-files.ts";
import { ENGINE_LINK_UPDATE, linker } from "../simulator/engine-fixture.ts";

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

import { realpathSync } from "node:fs";
import { join } from "node:path";
import { parseBridgeCommand } from "@clawtrate/core";
import { assert, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { write } from "../../import/test/make-home.ts";
import { engine, peer, until } from "./engine.ts";

it("#312: imports a bot through the bridge from a chosen folder with spaces in its path", async () => {
  const path = realpathSync(tempDir("OpenClaw backup-"));
  write(
    join(path, "openclaw.json"),
    JSON.stringify({ agents: { entries: { main: { name: "Example" } } } }),
  );
  write(join(path, "workspace", "AGENTS.md"), "# Example\n");
  const { address } = await engine([], {
    importFrom: { home: realpathSync(tempDir("empty-")), env: {} },
  });
  const me = await peer(address);

  const choose = parseBridgeCommand({ type: "importHomes", path });
  assert(choose.type === "importHomes");
  const homes = await me.apply(choose);
  expect(homes).toMatchObject([{ product: "openclaw", readable: true }]);
  const home = homes[0]!.id;

  const preview = parseBridgeCommand({ type: "importPreview", home, path });
  assert(preview.type === "importPreview");
  const { bots } = await me.apply(preview);
  expect(bots).toMatchObject([{ name: "Example", before: false }]);
  const source = bots[0]!.source;

  const start = parseBridgeCommand({
    type: "importStart",
    home,
    path,
    bots: [source],
    agent: "codex",
  });
  assert(start.type === "importStart");
  const { importId } = await me.apply(start);
  assert.isNotNull(importId);
  await until(me.client, (state) => state.engineImport === undefined);
  const result = await me.apply({ type: "importResult", importId });
  expect(result.status).toBe("done");
  expect(result.bots).toMatchObject([{ source, botId: expect.stringMatching(/.+/) }]);
  expect(me.client.state.bots.map((bot) => bot.id)).toEqual([result.bots[0]!.botId]);
});

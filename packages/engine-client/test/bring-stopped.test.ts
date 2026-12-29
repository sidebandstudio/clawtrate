// What the client makes of an import that ended before it finished every bot: which bots it says
// are unfinished, from the count of finished ones that every engine gives.
import { expect, it } from "vitest";
import { IMPORT_COMMANDS } from "../src/commands/imports.ts";
import type { Viewer } from "../src/session.ts";

const bot = (name: string, botId: string | null = name) => ({
  source: `hermes:home:${name}`,
  botId,
  came: {},
  left: {},
});
/** The client's result of an import the engine gives as `status`, `done` of its bots finished. */
async function resultOf(status: string, done: number, bots = [bot("a"), bot("b"), bot("c", null)]) {
  const progress = { bots: { done, total: bots.length } };
  const client = { read: async () => ({ id: "i1", status, startedAt: 1, progress, bots }) };
  const result = await IMPORT_COMMANDS.importResult({ type: "importResult", importId: "i1" }, {
    client,
  } as unknown as Viewer);
  return result.bots.map((each) => [each.botId, each.unfinished === true]);
}

it("#6481: marks the bots past the finished ones of an import that stopped or failed", async () => {
  const cut = [
    ["a", false],
    ["b", true],
    [null, true],
  ];
  expect(await resultOf("stopped", 1)).toEqual(cut);
  expect(await resultOf("failed", 1)).toEqual(cut);
  // One done, or still running, has none.
  for (const status of ["done", "running"])
    expect((await resultOf(status, 1)).map(([, unfinished]) => unfinished)).toEqual([
      false,
      false,
      false,
    ]);
  expect(await resultOf("stopped", 0, [])).toEqual([]);
});

it("#6481: gives a source's bots with the ones left unfinished, and none from an older engine", async () => {
  const listed = (name: string, more = {}) => ({
    ...bot(name),
    name,
    skills: 0,
    schedules: 0,
    chats: 0,
    before: true,
    ...more,
  });
  const bots = [listed("a"), listed("b", { unfinished: true })];
  const client = { read: async () => ({ product: "hermes", name: ".hermes", bots, next: null }) };
  const preview = await IMPORT_COMMANDS.importPreview(
    { type: "importPreview", home: "hermes-0123456789abcdef" },
    { client } as unknown as Viewer,
  );
  expect(preview.bots.map((each) => each.unfinished)).toEqual([undefined, true]);
});

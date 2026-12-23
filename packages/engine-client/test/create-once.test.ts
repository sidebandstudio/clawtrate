// New bot's Create under its own id (#3734), against a real engine in this process: a second try
// of the same Create, as after a lost answer, is answered with the bot the first one made.
import {
  MADE_THEN_REMOVED,
  parseBridgeCommand,
  reviewOf,
  type BridgeCommand,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

/** New bot's Create of Ada on Codex's default, as the host takes it from the page. */
const createAda = (me: Peer, commandId?: string) =>
  me.apply(
    parseBridgeCommand({
      type: "createBot",
      name: "Ada",
      avatar: null,
      account: null,
      provider: "codex",
      model: "default",
      effort: null,
      job: "Keeps my reading list.",
      stamp: stamp(me.client),
      ...(commandId === undefined ? {} : { commandId }),
    }) as Extract<BridgeCommand, { type: "createBot" }>,
  );

const adas = (me: Peer) => me.client.state.bots.filter((bot) => bot.name === "Ada");

/** Deletes Ada as the delete dialog does, on another device; `forGood` deletes her files too. */
async function deleteAda(address: string, botId: string, forGood: boolean) {
  const other = await peer(address);
  await until(other.client, () => other.client.bot(botId));
  const read = await other.apply({ type: "readBotDelete", botId });
  const deleted = await other.apply({
    type: "deleteBot",
    botId,
    stamp: stamp(other.client),
    deleteFiles: forGood,
    reviewed: reviewOf(read),
    typed: "Ada",
  });
  expect(deleted).toMatchObject({ kind: "answered" });
}

describe("New bot's Create under its own id", () => {
  it("#3734: the host keeps the Create's id", () => {
    const command = parseBridgeCommand({
      type: "createBot",
      name: "Ada",
      avatar: null,
      account: null,
      provider: "codex",
      model: "default",
      effort: null,
      stamp: { gatewayId: "engine", target: 1 },
      commandId: "create-1",
    });
    expect(command).toMatchObject({ type: "createBot", commandId: "create-1" });
    expect(() => parseBridgeCommand({ ...command, commandId: "" })).toThrow(/create command/);
  });

  it("#3734: a Create tried again under its id is answered with the one bot it made", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    const first = await createAda(me, "create-ada");
    // Not refused for the name the first try took: it is the first try's answer.
    const again = await createAda(me, "create-ada");
    expect(again.botId).toBe(first.botId);
    await until(me.client, (state) => state.bots.some((bot) => bot.id === first.botId));
    expect(adas(me).map((bot) => bot.id)).toEqual([first.botId]);
  });

  it("#4268: a Create tried again after its bot was deleted, or deleted for good, says it was made, then removed", async () => {
    for (const forGood of [false, true]) {
      const { address } = await engine([]);
      const me = await peer(address);
      await connected(me.client);
      // The first answer is lost here; meanwhile another device deletes the bot.
      const { botId } = await createAda(me, "create-ada");
      await deleteAda(address, botId, forGood);
      await until(me.client, () => me.client.bot(botId)?.status !== "ready");
      await expect(createAda(me, "create-ada")).rejects.toThrow(MADE_THEN_REMOVED);
    }
  });

  it("#4268: a Create tried again after another bot took its bot's id is never answered with that bot", async () => {
    const { address, clock } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    const first = await createAda(me, "create-ada");
    await deleteAda(address, first.botId, true);
    clock.advance(1_000);
    // Another Ada, made since, under the id the first one had.
    const second = await createAda(me);
    expect(second.botId).toBe(first.botId);
    await expect(createAda(me, "create-ada")).rejects.toThrow(MADE_THEN_REMOVED);
    expect(adas(me).map((bot) => bot.createdAt)).toEqual([second.createdAt]);
  });

  it("#4268: from an engine whose answer says nothing of when it took the Create, the bot is made as before", async () => {
    const { address } = await engine([]);
    const me = await peer(address, {
      reshape: (frame) => {
        if (frame.t === "result") delete frame.at;
      },
    });
    await connected(me.client);
    const first = await createAda(me, "create-ada");
    expect(first.createdAt).toBe(me.client.bot(first.botId)?.createdAt);
    expect(await createAda(me, "create-ada")).toEqual(first);
    // A bot removed since is still said as one.
    await deleteAda(address, first.botId, false);
    await until(me.client, () => me.client.bot(first.botId)?.status === "removed");
    await expect(createAda(me, "create-ada")).rejects.toThrow(MADE_THEN_REMOVED);
  });

  it("#3734: without its id, a second try is a new Create, refused for the name the first one took (the control)", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    const first = await createAda(me);
    await expect(createAda(me)).rejects.toThrow();
    await until(me.client, (state) => state.bots.some((bot) => bot.id === first.botId));
    expect(adas(me).map((bot) => bot.id)).toEqual([first.botId]);
  });
});

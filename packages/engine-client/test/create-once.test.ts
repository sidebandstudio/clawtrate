// New bot's Create under its own id (#3734), against a real engine in this process: a second try
// of the same Create, as after a lost answer, is answered with the bot the first one made.
import { parseBridgeCommand, type BridgeCommand } from "@clawtrate/core";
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

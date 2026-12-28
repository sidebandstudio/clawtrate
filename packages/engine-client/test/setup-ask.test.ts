// New bot's ask to set up, on the engine: a message in the bot's main task, sent once, and only on
// the connection the screen was read on.
import {
  botMainConversation,
  CHANGED_WHILE_CHOOSING,
  newSendId,
  setupMessage,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const ASK = setupMessage("Helps with the garden.");

async function mainOpen(me: Peer) {
  const botId = await bot(me);
  const key = botMainConversation(botId, me.client.state.tasksByBot[botId] ?? []).key;
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  return key;
}

const sends = (me: Peer) =>
  me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === "message.send");

const said = (me: Peer, key: string) =>
  (me.client.state.transcripts[key]?.items ?? []).map((item) => [
    item.role,
    item.blocks[0]?.kind === "text" ? item.blocks[0].text : null,
  ]);

describe("the ask to set up on the engine", () => {
  it("sends it once in the main task, and the bot answers it", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["On it."] }]]);
    const me = await peer(address);
    const key = await mainOpen(me);

    const { messageId } = await me.apply({
      type: "sendSetupMessage",
      key,
      text: ASK,
      stamp: stamp(me.client),
    });
    expect(messageId).toEqual(expect.any(String));
    await until(me.client, (state) => (state.transcripts[key]?.items.length ?? 0) === 2);
    expect(said(me, key)).toEqual([
      ["user", ASK],
      ["assistant", "On it."],
    ]);
    expect(sends(me)).toHaveLength(1);
  });

  it("sends an ask with the same id once, however often it is pressed", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["On it."] }]]);
    const me = await peer(address);
    const key = await mainOpen(me);
    const ask = {
      type: "sendSetupMessage" as const,
      key,
      text: ASK,
      stamp: stamp(me.client),
      id: "o1",
    };

    const [first, second] = await Promise.all([me.apply(ask), me.apply(ask)]);
    const third = await me.apply(ask);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(sends(me)).toHaveLength(1);
  });

  it("sends nothing for a screen read on an earlier connection", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const key = await mainOpen(me);
    const earlier = stamp(me.client);
    me.client.disconnect();
    await me.client.connect({ url: address });
    await connected(me.client);
    await me.apply({ type: "openSession", key });

    await expect(
      me.apply({ type: "sendSetupMessage", key, text: ASK, stamp: earlier, id: "o2" }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(sends(me)).toEqual([]);
  });

  it("#6638: a first request goes under its own id, by which the engine says at the next start whether it has it", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["On it."] }]]);
    const me = await peer(address);
    const key = await mainOpen(me);
    const [id, never] = [newSendId(), newSendId()];
    await me.apply({ type: "sendSetupMessage", key, text: ASK, stamp: stamp(me.client), id });
    expect(sends(me).map((frame) => frame.id)).toEqual([id]);

    // Another start of the app, which knows only the ids.
    const next = await peer(address);
    await next.apply({ type: "openSession", key });
    await until(next.client, (state) => state.transcripts[key]?.status === "ready");
    expect(await next.apply({ type: "findSent", key, sendId: id })).toEqual({ found: "sent" });
    expect(await next.apply({ type: "findSent", key, sendId: never })).toMatchObject({
      found: "not-sent",
    });
    expect(sends(next)).toEqual([]);
  });
});

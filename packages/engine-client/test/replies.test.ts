// A reply in a thread, against a real engine in this process: it names the message it answers,
// which the engine keeps and gives back with the reply, live and from a fresh read.
import { describe, expect, it } from "vitest";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

const send = (me: Peer, key: string, text: string, replyToId?: string) =>
  me.apply({
    type: "sendMessage",
    key,
    text,
    mode: "auto",
    attachmentIds: [],
    ...(replyToId === undefined ? {} : { replyToId }),
  });

const replyTo = (me: Peer, key: string, messageId: string) =>
  me.client.state.transcripts[key]?.items.find((item) => item.messageId === messageId)?.replyTo;

describe("a reply in a thread, on the engine", () => {
  it("names the message it answers, with its words and its bot, live and after a fresh read", async () => {
    const turns = Array.from({ length: 2 }, () => [{ type: "say" as const, pieces: ["Read it."] }]);
    const { address } = await engine(turns);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
    await me.apply({ type: "openSession", key });
    await send(me, key, "Hi");
    const answer = await until(me.client, (state) =>
      state.transcripts[key]?.items.find((item) => item.role === "assistant"),
    );
    const { messageId } = await send(me, key, "Why?", answer.messageId);
    const quoted = { id: answer.messageId, text: "Read it.", sender: "Ada" };
    expect(await until(me.client, () => replyTo(me, key, messageId))).toEqual(quoted);
    const sent = me.sockets
      .flatMap((socket) => socket.sent)
      .filter((frame) => frame.kind === "message.send");
    expect(sent.at(-1)?.payload).toMatchObject({ replyTo: answer.messageId });

    const other = await peer(address);
    await other.apply({ type: "openSession", key });
    expect(await until(other.client, () => replyTo(other, key, messageId))).toEqual(quoted);
  });

  it("is refused in the engine's words for a message of another task, and the task holds nothing", async () => {
    const turns = [[{ type: "say" as const, pieces: ["Read it."] }]];
    const { address } = await engine(turns);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
    const { key: other } = await me.apply({ type: "newTask", botId, label: "Bed" });
    await me.apply({ type: "openSession", key: other });
    const { messageId } = await send(me, other, "Hi");
    await me.apply({ type: "openSession", key });
    await expect(send(me, key, "Why?", messageId)).rejects.toThrow(
      "That message is not in this task.",
    );
    expect(me.client.record(key)?.messages).toEqual([]);
  });
});

// Linking a thread in a message, against a real engine in this process: the tasks of the
// composer's chips, named on the send, are linked; the text is never read for a link.
import { withThreadLinks, type LinkedThread } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

/** A bot with a task to write in and `count` more to link, named "Bed 1", "Bed 2", … */
async function tasks(count: number) {
  const turns = Array.from({ length: 4 }, () => [{ type: "say" as const, pieces: ["Read it."] }]);
  const { address } = await engine(turns);
  const me = await peer(address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
  await me.apply({ type: "openSession", key });
  const others: string[] = [];
  for (let n = 1; n <= count; n += 1) {
    others.push((await me.apply({ type: "newTask", botId, label: `Bed ${n}` })).key);
  }
  await until(me.client, (state) => (state.tasksByBot[botId]?.length ?? 0) > count);
  return { me, key, others };
}

/** The chips for these tasks, as the composer asks the client for them. */
const chips = (me: Peer, keys: string[]) => me.apply({ type: "linkTasks", keys });

/** A message as the composer sends it: its text, with the chips' links after the words. */
const send = (me: Peer, key: string, words: string, chips: LinkedThread[] = []) =>
  me.apply({
    type: "sendMessage",
    key,
    text: withThreadLinks(words, chips),
    mode: "auto",
    attachmentIds: [],
    linkKeys: chips.map(({ link }) => link.key),
  });

const sends = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.kind === "message.send")
    .map((frame) => frame.payload as { links?: string[] });

const persons = (me: Peer, key: string) =>
  me.client.record(key)?.messages.filter((message) => message.role === "person") ?? [];

describe("a thread linked in a message, on the engine", () => {
  it("sends a chip's task as a link, and the message keeps its name as sent", async () => {
    const { me, key, others } = await tasks(1);
    const linked = await chips(me, others);
    expect(linked).toEqual([
      {
        link: { gateway: me.client.state.connection.gatewayId, key: others[0] },
        title: "Bed 1",
      },
    ]);
    const { messageId } = await send(me, key, "Look at this", linked);
    expect(sends(me).at(-1)!.links).toEqual(others);
    const sent = await until(me.client, () =>
      me.client.record(key)?.messages.find((message) => message.id === messageId),
    );
    expect(sent.links).toEqual([{ taskId: others[0], name: "Bed 1", state: "open" }]);
  });

  it("is refused in the engine's words when the task is archived, and nothing is sent", async () => {
    const { me, key, others } = await tasks(1);
    const linked = await chips(me, others);
    await me.apply({ type: "archiveTask", key: others[0]!, stop: false, stamp: stamp(me.client) });
    await expect(send(me, key, "Look", linked)).rejects.toThrow("That thread is archived.");
    expect(persons(me, key)).toEqual([]);
  });

  it("links nothing for a link pasted in the text, wherever it is; a chip links its task", async () => {
    const { me, key, others } = await tasks(2);
    const [first, second] = (await chips(me, others)) as [LinkedThread, LinkedThread];
    // The text alone, the link written exactly as a chip's: last, alone, or inside the words.
    const pasted = withThreadLinks("From the bot's reply", [first]);
    await send(me, key, pasted);
    await send(me, key, withThreadLinks("", [first]));
    await send(me, key, `See ${withThreadLinks("", [first])} today`);
    // The same text with a chip for the other task: only the chip's task is linked.
    await send(me, key, pasted, [second]);
    expect(sends(me).map((payload) => payload.links)).toEqual([
      undefined,
      undefined,
      undefined,
      [others[1]],
    ]);
    await until(me.client, () => persons(me, key).length === 4);
    expect(persons(me, key).map((message) => message.links)).toEqual([
      [],
      [],
      [],
      [{ taskId: others[1], name: "Bed 2", state: "open" }],
    ]);
  });

  it("sends a task linked twice once, and leaves more than 8 to the engine's refusal", async () => {
    const { me, key, others } = await tasks(9);
    const linked = await chips(me, others);
    expect(linked).toHaveLength(9);
    await send(me, key, "Twice", [linked[0]!, linked[0]!]);
    expect(sends(me).at(-1)!.links).toEqual([others[0]]);
    await expect(send(me, key, "All", linked)).rejects.toThrow(
      "A message links at most 8 threads.",
    );
    expect(sends(me).at(-1)!.links).toEqual(others);
    await until(me.client, () => persons(me, key).length === 1);
  });
});

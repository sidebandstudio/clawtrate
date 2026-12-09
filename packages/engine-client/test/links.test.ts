// Linking a thread in a message, against a real engine in this process: the composer's chips are
// the message's last paragraph of links, and only those to this engine's tasks are sent.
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

const send = (me: Peer, key: string, text: string) =>
  me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });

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
    const { messageId } = await send(me, key, withThreadLinks("Look at this", linked));
    expect(sends(me).at(-1)!.links).toEqual(others);
    const sent = await until(me.client, () =>
      me.client.record(key)?.messages.find((message) => message.id === messageId),
    );
    expect(sent.links).toEqual([{ taskId: others[0], name: "Bed 1" }]);
  });

  it("is refused in the engine's words when the task is archived, and nothing is sent", async () => {
    const { me, key, others } = await tasks(1);
    const linked = await chips(me, others);
    await me.apply({ type: "archiveTask", key: others[0]!, stop: false, stamp: stamp(me.client) });
    await expect(send(me, key, withThreadLinks("Look", linked))).rejects.toThrow(
      "That thread is archived.",
    );
    expect(persons(me, key)).toEqual([]);
  });

  it("links nothing for a link typed in the words, or one to another engine", async () => {
    const { me, key, others } = await tasks(1);
    const [chip] = (await chips(me, others)) as [LinkedThread];
    const elsewhere = { ...chip, link: { ...chip.link, gateway: crypto.randomUUID() } };
    // A link inside the words, with more words after it, is text as typed.
    const typed = withThreadLinks("See", [chip]).replace("See\n\n", "See ") + " today";
    await send(me, key, typed);
    await send(me, key, withThreadLinks("There", [elsewhere]));
    expect(sends(me).map((payload) => payload.links)).toEqual([undefined, undefined]);
    await until(me.client, () => persons(me, key).length === 2);
    expect(persons(me, key).map((message) => message.links)).toEqual([[], []]);
  });

  it("sends a task linked twice once, and leaves more than 8 to the engine's refusal", async () => {
    const { me, key, others } = await tasks(9);
    const linked = await chips(me, others);
    expect(linked).toHaveLength(9);
    await send(me, key, withThreadLinks("Twice", [linked[0]!, linked[0]!]));
    expect(sends(me).at(-1)!.links).toEqual([others[0]]);
    await expect(send(me, key, withThreadLinks("All", linked))).rejects.toThrow(
      "A message links at most 8 threads.",
    );
    expect(sends(me).at(-1)!.links).toEqual(others);
    await until(me.client, () => persons(me, key).length === 1);
  });
});

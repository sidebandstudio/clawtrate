// Linking a thread in a message, against a real engine in this process: the tasks of the
// composer's chips, named on the send, are linked; the text is never read for a link.
import { refusedTaskId, withThreadLinks, type LinkedThread } from "@clawtrate/core";
import { LINK_ARCHIVED, LINK_GONE, LINK_TOO_MANY } from "@clawtrate/engine/wire";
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

/** The links of the person's messages in the open task's transcript, as a screen draws them. */
const sentLinks = (me: Peer, key: string) =>
  (me.client.state.transcripts[key]?.items ?? [])
    .filter((item) => item.role === "user")
    .map((item) => item.links ?? []);

describe("a sent message's links, on the engine", () => {
  it("say what became of their threads, as the engine serves them when the task opens again", async () => {
    const { me, key, others } = await tasks(2);
    const [kept, gone] = others as [string, string];
    await send(me, key, "First", await chips(me, [kept]));
    await send(me, key, "Second", await chips(me, [gone]));
    await until(me.client, () => sentLinks(me, key).length === 2);
    expect(sentLinks(me, key)).toEqual([
      [{ key: kept, title: "Bed 1", state: "open", line: null }],
      [{ key: gone, title: "Bed 2", state: "open", line: null }],
    ]);
    await me.apply({ type: "archiveTask", key: kept, stop: false, stamp: stamp(me.client) });
    await me.apply({ type: "deleteTask", key: gone, stamp: stamp(me.client) });
    await me.apply({ type: "closeSession", key });
    await me.apply({ type: "openSession", key });
    await until(me.client, () => sentLinks(me, key)[1]?.[0]?.state === "gone");
    expect(sentLinks(me, key)).toEqual([
      [{ key: kept, title: "Bed 1", state: "archived", line: LINK_ARCHIVED }],
      [{ key: gone, title: "Bed 2", state: "gone", line: LINK_GONE }],
    ]);
  });

  it("are none for a chip whose task the engine doesn't list: no id is sent", async () => {
    const { me, key } = await tasks(0);
    const unknown = "0f0e0d0c-0b0a-4908-8706-050403020100";
    expect(await chips(me, [unknown])).toEqual([]);
    await me.apply({
      type: "sendMessage",
      key,
      text: "Look",
      mode: "auto",
      attachmentIds: [],
      linkKeys: (await chips(me, [unknown])).map(({ link }) => link.key),
    });
    expect(sends(me).at(-1)!.links).toBeUndefined();
    await until(me.client, () => sentLinks(me, key).length === 1);
    expect(sentLinks(me, key)).toEqual([[]]);
  });
});

describe("a refused link, on the engine", () => {
  it("names the task it was refused for; a refusal of the whole list names none", async () => {
    const { me, key, others } = await tasks(9);
    const linked = await chips(me, others);
    const archived = others[0]!;
    await me.apply({ type: "archiveTask", key: archived, stop: false, stamp: stamp(me.client) });
    const one = await send(me, key, "Look", [linked[0]!]).catch((error: unknown) => error);
    expect(one).toMatchObject({ message: LINK_ARCHIVED, taskId: archived });
    expect(refusedTaskId(one)).toBe(archived);
    const all = await send(me, key, "All", linked.slice(1).concat(linked[0]!)).catch(
      (error: unknown) => error,
    );
    expect(all).toMatchObject({ message: LINK_TOO_MANY });
    expect(refusedTaskId(all)).toBeNull();
    expect(persons(me, key)).toEqual([]);
  });

  it("starts no new task: the task and its first message are one write", async () => {
    const { me, others } = await tasks(1);
    const linked = await chips(me, others);
    const botId = me.client.state.bots[0]!.id;
    await me.apply({ type: "archiveTask", key: others[0]!, stop: false, stamp: stamp(me.client) });
    const count = () => me.client.state.tasksByBot[botId]?.length;
    const before = count();
    const refused = await me
      .apply({
        type: "createTask",
        botId,
        text: withThreadLinks("A new one", linked),
        label: null,
        linkKeys: [others[0]!],
      })
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({ message: LINK_ARCHIVED, taskId: others[0] });
    const creates = me.sockets
      .flatMap((socket) => socket.sent)
      .filter((frame) => frame.kind === "task.create");
    expect(creates.at(-1)!.payload).toMatchObject({ botId, text: expect.any(String) });
    expect(count()).toBe(before);
    expect(sends(me)).toEqual([]);
  });
});

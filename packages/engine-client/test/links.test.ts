// Linking a thread in a message, against a real engine in this process: the tasks of the
// composer's chips, named on the send, are linked; the text is never read for a link.
import { HELD_MARK, refusedTaskId, withThreadLinks, type LinkedThread } from "@clawtrate/core";
import { LINK_ARCHIVED, LINK_GONE, LINK_OWN_TASK, LINK_TOO_MANY } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { LINKS_NOT_READ } from "../src/commands/links.ts";
import { bot, engine, peer, SECRET, stamp, until, type Peer } from "./engine.ts";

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

  it("#1894: a linked task's title goes into the message with this device's credential hidden", async () => {
    const { me, key, others } = await tasks(1);
    await me.client.command("task.rename", { taskId: others[0]!, title: `Bed ${SECRET} plan` });
    await until(me.client, (state) =>
      Object.values(state.tasksByBot)
        .flat()
        .some((task) => task.key === others[0] && task.title !== "Bed 1"),
    );
    const linked = await chips(me, others);
    // A yes or no, so no credential is printed when it fails.
    expect(linked[0]?.title === `Bed ${HELD_MARK} plan`).toBe(true);
    await send(me, key, "Look at this", linked);
    const sent = sends(me).at(-1) as { text: string; links?: string[] };
    expect(sent.links).toEqual(others);
    expect(sent.text.startsWith("Look at this\n\n[Bed plan](clawtrate://thread/")).toBe(true);
    expect(sent.text.includes(SECRET)).toBe(false);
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

async function resume(me: Peer, key: string) {
  me.clock.advance(3_600_000);
  me.client.retry();
  await until(
    me.client,
    (state) =>
      state.connection.status === "connected" &&
      state.transcripts[key]?.status === "ready" &&
      !state.transcripts[key]?.behind,
  );
  return me.sockets.at(-1)!.sent.filter((frame) => frame.t === "follow" && frame.taskId === key);
}

it("#8368: a sent link opens again after a reconnect once its task was restored elsewhere", async () => {
  const { me, key, others } = await tasks(2);
  await send(me, key, "Look", await chips(me, others));
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  for (const taskId of others) await me.client.command("task.archive", { taskId });
  const reader = await peer(me.sockets[0]!.requested);
  await reader.apply({ type: "openSession", key });
  const states = () => sentLinks(reader, key)[0]?.map((link) => link.state);
  await until(reader.client, () => states()?.length);
  expect(states()).toEqual(["archived", "archived"]);

  reader.client.pause();
  expect(await resume(reader, key)).toEqual([
    expect.objectContaining({ after: expect.any(Number) }),
  ]);
  reader.client.pause();
  for (const taskId of others) await me.client.command("task.restore", { taskId });
  expect(await resume(reader, key)).toHaveLength(1);
  expect(states()).toEqual(["open", "open"]);
});

it("#8370: a draft link to a task beyond the first archive page is still archived", async () => {
  const { address, clock } = await engine([]);
  const writer = await peer(address);
  const botId = await bot(writer);
  const make = async (label: string) => (await writer.apply({ type: "newTask", botId, label })).key;
  const key = await make("Garden");
  const reader = await peer(address);
  await until(reader.client, (state) => state.tasksByBot[botId]?.some((task) => task.key === key));
  expect(await chips(reader, [key])).toHaveLength(1);
  reader.client.pause();
  await writer.client.command("task.archive", { taskId: key });
  clock.advance(1000);
  for (let i = 0; i < 50; i++) {
    const taskId = await make("Bed " + i);
    await writer.client.command("task.archive", { taskId });
  }
  reader.client.retry();
  await until(
    reader.client,
    (state) => state.bots.find((bot) => bot.id === botId)?.archivedTasks === 51,
  );
  const first = await reader.apply({ type: "listArchived", botId });
  expect(first.more).toBe(true);
  expect(first.tasks.map((task) => task.key)).not.toContain(key);
  await expect(
    reader.apply({ type: "linkTasks", keys: [key], refuseUnlisted: true }),
  ).rejects.toMatchObject({ linkState: "archived" });

  // Restored while those pages are read: it is there again, so the send can go again.
  const read = reader.client.read.bind(reader.client);
  reader.client.read = async (kind, payload) => {
    if (kind === "tasks.archived" && (payload as { after?: object }).after === undefined) {
      await writer.client.command("task.restore", { taskId: key });
      await until(reader.client, (state) => state.tasksByBot[botId]?.some((t) => t.key === key));
    }
    return read(kind, payload);
  };
  await expect(
    reader.apply({ type: "linkTasks", keys: [key], refuseUnlisted: true }),
  ).rejects.toThrow(LINKS_NOT_READ);
});

describe("a sent message's links, on the engine", () => {
  it("say what became of their threads, as the engine serves them when the task opens again", async () => {
    const { me, key, others } = await tasks(2);
    const [kept, gone] = others as [string, string];
    await send(me, key, "First", await chips(me, [kept]));
    await send(me, key, "Second", await chips(me, [gone]));
    await until(me.client, () => sentLinks(me, key).length === 2);
    expect(sentLinks(me, key)).toEqual([
      [{ key: kept, title: "Bed 1", state: "open" }],
      [{ key: gone, title: "Bed 2", state: "open" }],
    ]);
    await me.apply({ type: "archiveTask", key: kept, stop: false, stamp: stamp(me.client) });
    await me.apply({ type: "deleteTask", key: gone, stamp: stamp(me.client) });
    await me.apply({ type: "closeSession", key });
    await me.apply({ type: "openSession", key });
    await until(me.client, () => sentLinks(me, key)[1]?.[0]?.state === "gone");
    expect(sentLinks(me, key)).toEqual([
      [{ key: kept, title: "Bed 1", state: "archived" }],
      [{ key: gone, title: "Bed 2", state: "gone" }],
    ]);
  });

  it("send no id for a chip whose task the engine doesn't list: the message stops", async () => {
    const { me, key } = await tasks(0);
    const unknown = "0f0e0d0c-0b0a-4908-8706-050403020100";
    expect(await chips(me, [unknown])).toEqual([]);
    const refused = await me
      .apply({
        type: "sendMessage",
        key,
        text: "Look",
        mode: "auto",
        attachmentIds: [],
        linkKeys: [unknown],
      })
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({ message: LINK_GONE, taskId: unknown, linkState: "gone" });
    expect(sends(me)).toEqual([]);
  });
});

describe("a refused link, on the engine", () => {
  it("names the task the engine refused it for; a refusal of the whole list names none", async () => {
    const { me, key, others } = await tasks(9);
    const linked = await chips(me, others);
    const all = await send(me, key, "All", linked).catch((error: unknown) => error);
    expect(all).toMatchObject({ message: LINK_TOO_MANY });
    expect(refusedTaskId(all)).toBeNull();
    // Its own thread, which the list holds: the engine's refusal names it.
    const own = await me
      .apply({
        type: "sendMessage",
        key,
        text: "Me",
        mode: "auto",
        attachmentIds: [],
        linkKeys: [key],
      })
      .catch((error: unknown) => error);
    expect(own).toMatchObject({ message: LINK_OWN_TASK, taskId: key });
    expect((own as { linkState?: unknown }).linkState).toBeUndefined();
    expect(sends(me).at(-1)!.links).toEqual([key]);
    expect(persons(me, key)).toEqual([]);
  });

  it("stops a chip whose task was archived before anything is sent, in the engine's words", async () => {
    const { me, key, others } = await tasks(1);
    const linked = await chips(me, others);
    await me.apply({ type: "archiveTask", key: others[0]!, stop: false, stamp: stamp(me.client) });
    await until(
      me.client,
      (state) =>
        !Object.values(state.tasksByBot)
          .flat()
          .some((task) => task.key === others[0]),
    );
    const refused = await send(me, key, "Look", linked).catch((error: unknown) => error);
    expect(refused).toMatchObject({
      message: LINK_ARCHIVED,
      taskId: others[0],
      linkState: "archived",
    });
    expect(sends(me)).toEqual([]);
  });

  it("is refused for a send when its task is no longer listed, and is none while not connected", async () => {
    const { me, others } = await tasks(2);
    await me.apply({ type: "archiveTask", key: others[0]!, stop: false, stamp: stamp(me.client) });
    await until(
      me.client,
      (state) =>
        !Object.values(state.tasksByBot)
          .flat()
          .some((task) => task.key === others[0]),
    );
    const read = { type: "linkTasks", keys: others, refuseUnlisted: true } as const;
    const refused = await me.apply(read).catch((error: unknown) => error);
    expect(refused).toMatchObject({
      message: LINK_ARCHIVED,
      taskId: others[0],
      linkState: "archived",
    });
    // Without the flag it is left out, as before.
    expect((await chips(me, others)).map(({ link }) => link.key)).toEqual([others[1]]);
    me.client.disconnect();
    expect(await me.apply(read)).toEqual([]);
  });

  it("#6482: a task made while this app was away isn't called gone before the list is back", async () => {
    const { me, key } = await tasks(1);
    const botId = me.client.state.bots[0]!.id;
    const other = await peer(me.sockets[0]!.requested);
    await until(other.client, (state) => state.tasksByBot[botId]);
    me.sockets[0]!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    const made = (await other.apply({ type: "newTask", botId, label: "Bed 1" })).key;
    // The engine has welcomed this app again, and its list is still on its way.
    me.hold.when = (frame) => frame.t === "shell";
    me.clock.advance(1);
    me.client.retry();
    await until(me.client, (state) => state.connection.status === "connected");
    const keys = [made];
    const read = { type: "linkTasks", keys, refuseUnlisted: true } as const;
    const early = await me.apply(read).catch((error: unknown) => error);
    expect(early).toMatchObject({ message: LINKS_NOT_READ });
    expect(refusedTaskId(early)).toBeNull();
    me.hold.when = null;
    for (const held of me.hold.frames.splice(0)) held.deliver();
    await until(me.client, (state) => state.tasksByBot[botId]?.some((task) => task.key === made));
    // The same send, again: the very task it named, though another has its name.
    const linked = await me.apply(read);
    expect(linked.map(({ link }) => link.key)).toEqual([made]);
    await send(me, key, "Look", linked);
    expect(sends(me).map(({ links }) => links)).toEqual([[made]]);
    await until(me.client, () => persons(me, key).length === 1);
  });

  it("#6482: a chip isn't called gone when the connection ends before that is known", async () => {
    const { me, others } = await tasks(1);
    await me.apply({ type: "deleteTask", key: others[0]!, stamp: stamp(me.client) });
    await until(
      me.client,
      (state) =>
        !Object.values(state.tasksByBot)
          .flat()
          .some((task) => task.key === others[0]),
    );
    me.hold.when = (frame) => frame.t === "answer";
    const read = { type: "linkTasks", keys: others, refuseUnlisted: true } as const;
    const refused = me.apply(read).catch((error: unknown) => error);
    me.client.stop();
    const cut = await refused;
    expect(cut).toMatchObject({ message: LINKS_NOT_READ });
    expect(refusedTaskId(cut)).toBeNull();
  });

  it("starts no new task with an archived chip: nothing is sent", async () => {
    const { me, others } = await tasks(1);
    const linked = await chips(me, others);
    const botId = me.client.state.bots[0]!.id;
    const count = () => me.client.state.tasksByBot[botId]?.length ?? 0;
    const listed = count();
    await me.apply({ type: "archiveTask", key: others[0]!, stop: false, stamp: stamp(me.client) });
    await until(me.client, () => count() === listed - 1);
    const creates = () =>
      me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === "task.create")
        .length;
    const before = creates();
    const refused = await me
      .apply({
        type: "createTask",
        botId,
        text: withThreadLinks("A new one", linked),
        label: null,
        linkKeys: [others[0]!],
      })
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({
      message: LINK_ARCHIVED,
      taskId: others[0],
      linkState: "archived",
    });
    expect(creates()).toBe(before);
    expect(count()).toBe(listed - 1);
  });

  it("makes a new task and its message in one write when it links a task", async () => {
    const { me, others } = await tasks(1);
    const linked = await chips(me, others);
    const botId = me.client.state.bots[0]!.id;
    const { key } = await me.apply({
      type: "createTask",
      botId,
      text: withThreadLinks("A new one", linked),
      label: null,
      linkKeys: [others[0]!],
    });
    const create = me.sockets
      .flatMap((socket) => socket.sent)
      .filter((frame) => frame.kind === "task.create")
      .at(-1)!;
    expect(create.payload).toMatchObject({ botId, links: others });
    expect(sends(me)).toEqual([]);
    await until(me.client, () => persons(me, key).length === 1);
  });
});

it("#8369: a reconnect distinguishes a deleted branch source and sent links from a still archived task", async () => {
  const { me, key, others } = await tasks(3);
  await send(me, key, "Start");
  const messageId = await until(
    me.client,
    (state) => state.transcripts[key]?.items.find((item) => item.branchable)?.messageId,
  );
  const branch = await me.apply({ type: "branchTask", key, messageId });
  await me.apply({ type: "openSession", key: branch.key });
  const sent = await send(me, branch.key, "Look", await chips(me, [key, ...others]));
  await until(me.client, (state) => state.transcripts[branch.key]?.runs[0]?.state === "completed");
  await me.client.command("message.unlink", { messageId: sent.messageId, taskId: others[2]! });
  for (const taskId of [key, ...others]) await me.client.command("task.archive", { taskId });

  const reader = await peer(me.sockets[0]!.requested);
  await reader.apply({ type: "openSession", key: branch.key });
  const line = () =>
    reader.client.state.transcripts[branch.key]?.items.find(
      (item) => item.engineLine?.kind === "branched-from",
    )?.engineLine;
  const states = () =>
    sentLinks(reader, branch.key)
      .at(-1)
      ?.map((link) => link.state);
  await until(reader.client, line);
  expect(line()).toMatchObject({ state: "archived" });
  expect(states()).toEqual(["archived", "archived", "archived", "unlinked"]);

  reader.client.pause();
  for (const taskId of [key, others[0]!, others[2]!]) {
    await me.client.command("task.restore", { taskId });
    await me.client.command("task.delete", { taskId });
  }
  reader.client.retry();
  await expect.poll(line).toMatchObject({ state: "gone" });
  expect(states()).toEqual(["gone", "gone", "archived", "unlinked"]);
  const reads = reader.sockets.at(-1)!.sent.filter((frame) => frame.kind === "tasks.missing");
  expect(reads.map((read) => read.payload)).toEqual([{ taskIds: [key, others[0], others[1]] }]);
});

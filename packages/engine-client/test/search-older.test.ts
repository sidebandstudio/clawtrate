// A search through a record too large for one go, over a real engine: the client says how far each
// part of it read, and the next part goes on from there.
import { DatabaseSync } from "node:sqlite";
import { onTestFinished, expect, it } from "vitest";
import { parseBridgeCommand, type MessageSearch, type SearchedTo } from "@clawtrate/core";
import { recordPath, testRecord } from "../../engine/test/helpers.ts";
import { SECRET, serve } from "../../engine/test/socket.ts";
import { peer, until, type Peer } from "./engine.ts";

/** Messages one part of a search reads: `SEARCH_PAGES` pages of `SEARCH_SCAN_ROWS`. */
const PART = 10_000;
/** 100 messages past two parts of the search. */
const COUNT = 2 * PART + 100;

/** One message a second with the same newest time for every size. `plums` counts back from it. */
async function filled(
  count: number,
  plums: readonly number[],
  reshape?: (frame: Record<string, unknown>) => void,
) {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  for (const id of ["kept", "put-away"])
    db.prepare(
      `INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence, archived_at)
       VALUES (?, 'bot-1', ?, 'idle', 0, 0, 0, ?)`,
    ).run(id, id, id === "kept" ? null : 5);
  const insert = db.prepare(
    `INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
     VALUES (?, ?, 'person', ?, 'complete', ?, ?)`,
  );
  db.exec("BEGIN");
  for (let ago = 0; ago < count; ago += 1) {
    const match = plums.includes(ago);
    const task = match && ago % 2 === 1 ? "put-away" : "kept";
    const text = match ? "A plum" : "A pear";
    insert.run(`m-${ago}`, task, text, (COUNT - ago) * 1000, COUNT - ago);
  }
  db.exec("COMMIT");
  const me = await connect(record, reshape);
  await until(me.client, (state) => state.tasksByBot["bot-1"]?.length);
  return me;
}

async function connect(
  record: ReturnType<typeof testRecord>,
  reshape?: (frame: Record<string, unknown>) => void,
) {
  const { port } = await serve(record);
  const me = await peer(`ws://127.0.0.1:${port}/ws`, {
    credential: SECRET,
    ...(reshape && { reshape }),
  });
  await until(me.client, (state) => state.bots.some((bot) => bot.id === "bot-1"));
  return me;
}

const part = (me: Peer, after?: SearchedTo): Promise<MessageSearch> =>
  me.apply({
    type: "searchMessages",
    query: "plum",
    botId: null,
    readsOn: true,
    ...(after && { after }),
  });
const found = ({ hits }: MessageSearch) => hits.map(({ messageId }) => messageId);

it("#5362: a search that stops says how far it read, and goes on from there to the end, each message once", async () => {
  // The last of one part and the first of the next, and the oldest of all.
  const me = await filled(COUNT, [0, PART - 2, PART, COUNT - 2, 3, 2 * PART + 1]);
  const first = await part(me);
  expect(found(first)).toEqual(["m-0", `m-${PART - 2}`]);
  expect(first.searchedTo).toEqual({ at: (COUNT - PART + 1) * 1000, id: `m-${PART - 1}` });
  const second = await part(me, first.searchedTo);
  expect(found(second)).toEqual([`m-${PART}`]);
  const last = await part(me, second.searchedTo);
  expect(found(last)).toEqual([`m-${COUNT - 2}`]);
  expect(last).not.toHaveProperty("searchedTo");
  // The settled chat's messages are left out in each part, and it is one chat.
  expect([first, second, last].map(({ excluded }) => excluded)).toEqual([
    ["put-away"],
    undefined,
    ["put-away"],
  ]);
  // An app that doesn't read on is told nothing of it.
  const once = await me.apply({ type: "searchMessages", query: "plum", botId: null });
  expect(found(once)).toEqual(found(first));
  expect(once).toMatchObject({ truncated: true, archivedExcluded: 1 });
  expect(once).not.toHaveProperty("searchedTo");
  expect(once).not.toHaveProperty("excluded");
});

it("#5362: a part full of matches stops at the last of them", async () => {
  const me = await filled(
    120,
    Array.from({ length: 60 }, (_, n) => n * 2),
  );
  const first = await part(me);
  expect(found(first)).toHaveLength(25);
  expect(first.searchedTo?.id).toBe("m-48");
  const second = await part(me, first.searchedTo);
  expect(found(second)[0]).toBe("m-50");
});

it("#5362: with an engine from before the index the search says only that there may be more", async () => {
  const me = await filled(PART + 1, [0], (frame) => {
    const value = frame.value as { quick?: true } | undefined;
    if (frame.t === "answer" && value) delete value.quick;
  });
  const first = await part(me);
  expect(first.truncated).toBe(true);
  expect(first).not.toHaveProperty("searchedTo");
});

it("#5364: a search that asks for settled chats has their messages marked, and those with the words in their name, first part only", async () => {
  const me = await filled(PART + 2, [1, 2, PART + 1]);
  const search = (query: string, more: object = {}) =>
    me.apply({
      type: "searchMessages",
      query,
      botId: null,
      readsOn: true,
      settled: true,
      ...more,
    });
  const first = await search("plum");
  expect(first.hits.map(({ messageId, settled }) => [messageId, settled])).toEqual([
    ["m-1", true],
    ["m-2", undefined],
  ]);
  expect(first).toMatchObject({
    archivedExcluded: 0,
    settled: [],
    titles: { "put-away": "put-away" },
  });
  const second = await search("plum", { after: first.searchedTo });
  expect(second.hits).toMatchObject([{ messageId: `m-${PART + 1}`, settled: true }]);
  expect(second).not.toHaveProperty("settled");
  expect((await search("away")).settled).toMatchObject([
    { key: "put-away", botId: "bot-1", title: "put-away", archivedAt: 5 },
  ]);
  // Not asked for, as from the iPhone: left out and counted.
  const without = await part(me);
  expect(found(without)).toEqual(["m-2"]);
  expect(without).toMatchObject({ archivedExcluded: 1 });
  expect(without).not.toHaveProperty("settled");
});

it("#5364: a message in a settled chat the person can't reopen isn't offered", async () => {
  const me = await filled(3, [1, 2], (frame) => {
    const value = frame.value as { hits?: Record<string, unknown>[] } | undefined;
    for (const hit of value?.hits ?? []) if (hit.archived) hit.cantChange = true;
  });
  const command = { type: "searchMessages", query: "plum", botId: null, settled: true } as const;
  const reply = await me.apply(command);
  expect(found(reply)).toEqual(["m-2"]);
  expect(reply.archivedExcluded).toBe(0);
});

it("#5364: an engine that can't look for settled chats answers the rest of the search", async () => {
  const me = await filled(3, [1, 2], (frame) => {
    const value = frame.value as { hits?: Record<string, unknown>[]; tasks?: unknown } | undefined;
    for (const hit of value?.hits ?? []) delete hit.archived;
    if (frame.t === "answer" && value?.tasks) {
      delete frame.value;
      Object.assign(frame, { ok: false, reason: "Bad read." });
    }
  });
  const reply = await me.apply({
    type: "searchMessages",
    query: "plum",
    botId: null,
    settled: true,
  });
  expect(found(reply)).toEqual(["m-2"]);
  expect(reply).toMatchObject({ settled: [], archivedExcluded: 1 });
});

it("#7162: Search can read matching settled titles after the first 50 without rereading messages", async () => {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const insert = db.prepare(
    `INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence, archived_at)
       VALUES (?, 'bot-1', ?, 'idle', 0, 0, 0, 5)`,
  );
  // Every chat settled together. Only the engine's tie-breaker separates the pages.
  db.exec("BEGIN");
  for (let n = 100; n <= 150; n++) insert.run(`chat-${n}`, `Plum ${n}`);
  db.exec("COMMIT");
  const me = await connect(record);
  const command = { type: "searchMessages", query: "plum", botId: null, settled: true } as const;
  const first = await me.apply(command);
  expect(first.settled).toHaveLength(50);
  expect(first.settledNext).toEqual({ at: expect.any(Number), id: "chat-101" });
  const next = { ...command, settledAfter: first.settledNext! };
  expect(parseBridgeCommand(next)).toEqual(next);
  expect(() => parseBridgeCommand({ ...next, settledAfter: { at: -1, id: "chat" } })).toThrow();
  const second = await me.apply(next);
  expect(second.settled?.map((chat) => chat.title)).toEqual(["Plum 100"]);
  expect(second.settledNext).toBeUndefined();
  const reads = me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.kind === "messages.search");
  expect(reads).toHaveLength(1);
});

it("#9332: messages that hold each word are looked for only when none says them side by side, and read on the same way", async () => {
  // "A plum" is never said backwards: each one is found by its words, in parts as before.
  const me = await filled(COUNT, [0, 2, PART + 2]);
  const search = (query: string, after?: SearchedTo) =>
    me.apply(
      parseBridgeCommand({
        type: "searchMessages",
        query,
        botId: null,
        readsOn: true,
        ...(after && { after }),
      }) as Parameters<typeof me.apply>[0],
    ) as Promise<MessageSearch>;
  const first = await search("plum a");
  expect(found(first)).toEqual(["m-0", "m-2"]);
  expect(first.searchedTo).toMatchObject({ words: true });
  const second = await search("plum a", first.searchedTo);
  expect(found(second)).toEqual([`m-${PART + 2}`]);
  // Said as typed: nothing else is looked for.
  const typed = await search("a plum");
  expect(found(typed)).toEqual(["m-0", "m-2"]);
  expect(typed.searchedTo).not.toHaveProperty("words");
  // One word can't stand apart.
  expect((await search("quince")).searchedTo).not.toHaveProperty("words");
});

it("#9332: an older engine is asked once, as it can't look for the words apart", async () => {
  const me = await filled(4, [0], (frame) => {
    const value = frame.value as { apart?: true } | undefined;
    if (value?.apart) delete value.apart;
  });
  const search = { type: "searchMessages", query: "plum a", botId: null } as const;
  expect(found(await me.apply(search))).toEqual([]);
});

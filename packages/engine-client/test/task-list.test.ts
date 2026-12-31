// The task list's commands, search and earlier messages through the session, against a real
// engine in this process.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ActiveRunError,
  MAX_HISTORY_ITEMS,
  parseBridgeCommand,
  tasksUnderBot,
  type Task,
} from "@clawtrate/core";
import { SEARCH_SCAN_ROWS } from "@clawtrate/engine";
import { describe, expect, it, vi } from "vitest";
import type { EngineClient } from "../src/client.ts";
import { TASK_LIST_COMMANDS } from "../src/commands/task-list.ts";
import { OutcomeUnknownError } from "../src/errors.ts";
import { NO_SUCH_TASK } from "../src/fold/transcript.ts";
import { canRepeat, EngineRefusal } from "../src/requests.ts";
import { bot, connected, engine, peer, SECRET, stamp, until, type Peer } from "./engine.ts";

const row = (me: Peer, botId: string, key: string): Task | undefined =>
  me.client.state.tasksByBot[botId]?.find((task) => task.key === key);

/** Sends `texts` to an open task, one message each, in order. */
async function sendAll(me: Peer, key: string, texts: string[]) {
  for (const text of texts) {
    await me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
  }
}

const notes = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `Note ${from + i}`);

/** Each of these tasks has its first turn done, in its transcript and in the list. */
const settled = (me: Peer, botId: string, keys: string[]) =>
  until(me.client, (state) =>
    keys.every(
      (key) =>
        state.transcripts[key]?.runs[0]?.state === "completed" &&
        row(me, botId, key)?.status === "done",
    ),
  );

describe("the task list on the engine", () => {
  it("#7520: the engine checks the name seen before a chat was renamed on another Mac", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "newTask", botId, label: null });
    const other = await peer(address);
    await until(other.client, () => row(other, botId, key)?.title === "New task");
    await me.apply({
      type: "renameTask",
      key,
      label: "Plants",
      seen: "New task",
      stamp: stamp(me.client),
    });
    const rename = (seen: string) =>
      other.apply({ type: "renameTask", key, label: "Beds", seen, stamp: stamp(other.client) });
    await expect(rename("New task")).rejects.toThrow("changed");
    expect(row(me, botId, key)?.title).toBe("Plants");
    await rename("Plants");
    await until(me.client, () => row(me, botId, key)?.title === "Beds");
  });

  it("renames, pins and marks a task, keeping what did not change the same objects", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Done."] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    const first = (await me.apply({ type: "createTask", botId, text: "One", label: null })).key;
    const second = (await me.apply({ type: "createTask", botId, text: "Two", label: null })).key;
    await settled(me, botId, [first, second]);
    // A task's session is the task itself: an engine never gives its id to another.
    const rows = me.client.state.tasksByBot[botId] ?? [];
    expect(rows.map((task) => task.sessionId)).toEqual(rows.map((task) => task.key));

    const before = me.client.state;
    await me.apply({
      type: "renameTask",
      key: first,
      label: "  Seed  list ",
      stamp: stamp(me.client),
    });
    expect(row(me, botId, first)?.title).toBe("Seed list");
    const after = me.client.state;
    expect(after.bots).toBe(before.bots);
    expect(after.transcripts[second]).toBe(before.transcripts[second]);

    // The older task, pinned, is listed first.
    expect(me.client.state.tasksByBot[botId]?.[0]?.key).toBe(second);
    await me.apply({ type: "pinTask", key: first, pinned: true, stamp: stamp(me.client) });
    const listed = tasksUnderBot(me.client.state.tasksByBot[botId] ?? []);
    expect(listed.map((task) => [task.key, task.pinned])).toEqual([
      [first, true],
      [second, undefined],
    ]);

    const mark = { type: "markTask", key: second, opened: false, stamp: stamp(me.client) } as const;
    await me.apply({ ...mark, unread: true });
    expect(row(me, botId, second)?.unread).toBe(true);
    await me.apply({
      type: "markTask",
      key: second,
      unread: false,
      opened: true,
      unreadMarker: row(me, botId, second)!.unreadMarker!,
    });
    expect(row(me, botId, second)?.unread).toBe(false);
  });

  it("#6366: an automatic read only clears the unread mark seen by the viewer", async () => {
    const { address, clock } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const key = me.client.state.tasksByBot[botId]![0]!.key;
    const mark = { type: "markTask", key, opened: false, stamp: stamp(me.client) } as const;
    const read = { type: "markTask", key, opened: true, unread: false } as const;
    await me.apply({ ...mark, unread: true });
    const first = row(me, botId, key)!.unreadMarker;
    await me.apply({ ...mark, unread: false });
    clock.advance(1);
    await me.apply({ ...mark, unread: true });
    const latest = row(me, botId, key)!.unreadMarker;
    expect(latest).toBeGreaterThan(first!);

    const writes = () =>
      me.sockets.flatMap(({ sent }) => sent).filter((f) => f.kind === "task.mark");
    const before = writes().length;
    await me.apply(read);
    await me.apply(parseBridgeCommand({ ...read, unreadMarker: first }));
    expect(writes()).toHaveLength(before);
    expect(row(me, botId, key)?.unreadMarker).toBe(latest);
    await me.apply(parseBridgeCommand({ ...read, unreadMarker: latest }));
    expect(writes()).toHaveLength(before + 1);
    expect(writes().at(-1)).toMatchObject({ payload: { ifMarkedAt: latest } });
    expect(row(me, botId, key)?.unread).toBe(false);
  });

  it.each([true, false])(
    "#6366: a read delayed between window and host preserves a later reply (unread: %s)",
    async (unread) => {
      const { address } = await engine([
        [{ type: "say", pieces: ["Monday."] }],
        [{ type: "say", pieces: ["Tuesday."] }],
      ]);
      const other = await peer(address);
      const botId = await bot(other);
      const key = other.client.state.tasksByBot[botId]![0]!.key;
      const me = await peer(address);
      await other.apply({ type: "openSession", key, preview: true });
      await sendAll(other, key, ["When?"]);
      await until(
        me.client,
        () => row(me, botId, key)?.preview === "Monday." && row(me, botId, key)?.unread,
      );
      if (!unread)
        await me.apply({
          type: "markTask",
          key,
          opened: false,
          unread: false,
          stamp: stamp(me.client),
        });
      const first = row(me, botId, key)!;
      expect(first.unread).toBe(unread);
      const read = parseBridgeCommand({
        type: "markTask",
        key,
        opened: true,
        unread: false,
        readThrough: first.readThrough,
      });
      await sendAll(other, key, ["And the next day?"]);
      await until(
        me.client,
        () => row(me, botId, key)?.preview === "Tuesday." && row(me, botId, key)?.unread,
      );
      await me.apply(read);
      expect(row(me, botId, key)?.unread).toBe(true);
    },
  );

  it.each(["connected", "reconnecting"])(
    "#6366: an automatic read in flight leaves the next reply unread while %s",
    async (connection) => {
      const { address } = await engine([
        [{ type: "say", pieces: ["Monday."] }],
        [{ type: "say", pieces: ["Tuesday."] }],
      ]);
      const other = await peer(address);
      const botId = await bot(other);
      const key = other.client.state.tasksByBot[botId]![0]!.key;
      await other.apply({ type: "openSession", key, preview: true });
      await sendAll(other, key, ["When?"]);
      const held = Promise.withResolvers<Record<string, unknown>>();
      let waiting = true;
      const me = await peer(address, {
        withhold(frame) {
          if (!waiting || frame.kind !== "task.mark") return false;
          waiting = false;
          held.resolve(frame);
          return true;
        },
      });
      await until(me.client, () => row(me, botId, key)?.unread);
      const read = me
        .apply({ type: "markTask", key, opened: true, unread: false })
        .catch((error: unknown) => error);
      const frame = await held.promise;
      const { socket } = me.sockets[0]!;
      if (connection === "reconnecting") {
        socket.terminate();
        await until(me.client, (state) => state.connection.status === "reconnecting");
      }
      await sendAll(other, key, ["And the day after?"]);
      await until(
        other.client,
        (state) => state.transcripts[key]?.runs.length === 2 && row(other, botId, key)?.unread,
      );
      if (connection === "connected") socket.send(JSON.stringify(frame));
      else {
        me.client.retry();
        await connected(me.client);
      }
      const result = await read;
      expect(row(me, botId, key)?.unread).toBe(true);
      if (connection === "connected") expect(result).toBeUndefined();
      else {
        expect(me.sockets[1]!.sent.some((frame) => frame.kind === "task.mark")).toBe(false);
        expect(result).toBeInstanceOf(OutcomeUnknownError);
      }
    },
  );

  it("#108: names the turn that runs, also while it waits, without its chat open", async () => {
    const { address } = await engine([[{ type: "ask", id: "q", kind: "question", prompt: "Go?" }]]);
    const me = await peer(address);
    const list = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "One", label: null });
    const running = await until(list.client, () => {
      const task = row(list, botId, key);
      return task?.status === "waiting" && task.running;
    });
    const run = await until(me.client, (state) =>
      state.transcripts[key]?.runs.find(({ id, startedAt }) => id === running.turnId && startedAt),
    );
    expect(running.startedAt).toBe(run.startedAt);
    await me.apply({ type: "stopRun", key, runId: run.id });
    await until(list.client, () => row(list, botId, key)?.running === undefined);
    expect(list.client.state.transcripts[key]).toBeUndefined();
  });

  it("archives a task out of the list and into Archived, and restores it", async () => {
    const { address } = await engine([
      [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Water", label: "Beds" });
    await until(me.client, () => row(me, botId, key)?.waitingFor === "question");

    // A task waiting on the person is archived only with "Stop and archive".
    const archive = { type: "archiveTask", key, stamp: stamp(me.client) } as const;
    await expect(me.apply({ ...archive, stop: false })).rejects.toBeInstanceOf(ActiveRunError);
    expect(row(me, botId, key)).toBeDefined();
    expect(await me.apply({ ...archive, stop: true })).toEqual({ stoppedRun: false });
    expect(row(me, botId, key)).toBeUndefined();
    expect(me.client.state.bots.find((each) => each.id === botId)?.archivedTasks).toBe(1);

    const { tasks, more } = await me.apply({ type: "listArchived", botId });
    expect(more).toBe(false);
    expect(tasks).toEqual([
      {
        key,
        botId,
        sessionId: key,
        title: "Beds",
        preview: null,
        archivedAt: expect.any(Number),
        updatedAt: expect.any(Number),
      },
    ]);

    await me.apply({ type: "restoreTask", key, stamp: stamp(me.client) });
    expect(row(me, botId, key)?.title).toBe("Beds");
    expect(me.client.state.bots.find((each) => each.id === botId)?.archivedTasks).toBeUndefined();
    expect((await me.apply({ type: "listArchived", botId })).tasks).toEqual([]);
  });

  it("deletes a task with its transcript", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Done."] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Prune", label: null });
    await settled(me, botId, [key]);
    expect(me.client.state.transcripts[key]?.items).toHaveLength(2);

    await me.apply({ type: "deleteTask", key, stamp: stamp(me.client) });
    expect(row(me, botId, key)).toBeUndefined();
    const gone = await until(
      me.client,
      (state) => state.transcripts[key]?.status === "error" && state.transcripts[key],
    );
    expect([gone.items, gone.runs, gone.error]).toEqual([[], [], NO_SUCH_TASK]);
    expect((await me.apply({ type: "listArchived", botId })).tasks).toEqual([]);
  });

  it("finds a sent message and its reply, in the shape the palette reads", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Tomatoes like ", "sun."] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({
      type: "createTask",
      botId,
      text: "Plant the TOMATOES by the wall",
      label: "Planting",
    });
    await settled(me, botId, [key]);

    const found = await me.apply({ type: "searchMessages", query: "tomato", botId: null });
    const [sent, reply] = me.client.state.transcripts[key]!.items;
    const hit = (item: typeof sent, role: string, snippet: string) => ({
      sessionKey: key,
      sessionId: key,
      messageId: item!.messageId,
      botId,
      role,
      timestamp: item!.timestamp,
      snippet,
      plain: true,
    });
    // Both were stored at one time on this engine's clock: their order is not the point here.
    expect(found).toEqual({
      hits: expect.arrayContaining([
        hit(sent, "user", "Plant the TOMATOES by the wall"),
        hit(reply, "assistant", "Tomatoes like sun."),
      ]),
      titles: { [key]: "Planting" },
      truncated: false,
      indexing: false,
      archivedExcluded: 0,
    });
    expect(found.hits).toHaveLength(2);
    const other = await me.apply({ type: "searchMessages", query: "tomato", botId: "nobody" });
    expect(other.hits).toEqual([]);
  });

  it("brings in a long task's earlier messages in order, each once", async () => {
    const count = 120;
    const { address } = await engine(Array.from({ length: count }, () => []));
    const writer = await peer(address);
    const botId = await bot(writer);
    const { key } = await writer.apply({ type: "createTask", botId, text: "Note 1", label: null });
    for (let n = 2; n <= count; n += 1) {
      const text = `Note ${n}`;
      await writer.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    }
    const whole = await until(writer.client, (state) => {
      const runs = state.transcripts[key]?.runs ?? [];
      return runs.length === count && runs.every((run) => run.state === "completed") && runs;
    });
    expect(whole).toHaveLength(count);
    const texts = (me: Peer) =>
      me.client.state.transcripts[key]!.items.map((item) =>
        item.blocks[0]?.kind === "text" ? item.blocks[0].text : "",
      );
    expect(texts(writer)).toEqual(Array.from({ length: count }, (_, i) => `Note ${i + 1}`));

    const reader = await peer(address);
    await reader.apply({ type: "openSession", key });
    const page = await until(
      reader.client,
      (state) => state.transcripts[key]?.status === "ready" && state.transcripts[key],
    );
    expect(page.hasMore).toBe(true);
    expect(page.items.length).toBeLessThan(count);
    const newest = page.items.at(-1);

    await reader.apply({ type: "loadEarlier", key });
    const joined = reader.client.state.transcripts[key]!;
    expect(texts(reader)).toEqual(texts(writer));
    expect(joined.hasMore).toBe(false);
    expect(joined.items.at(-1)).toBe(newest);
    expect(joined.runs.map((run) => run.id)).toEqual(whole.map((run) => run.id));
    // Nothing older is left: asked again, nothing changes.
    await reader.apply({ type: "loadEarlier", key });
    expect(reader.client.state.transcripts[key]).toBe(joined);
  });

  it("calls a new task with no title what the list calls one made empty", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "newTask", botId, label: null });
    expect(row(me, botId, key)?.title).toBe("New task");
  });

  it("stops reading earlier messages at what a transcript keeps, and says so", async () => {
    const count = MAX_HISTORY_ITEMS + 50;
    const { address } = await engine(Array.from({ length: count }, () => []));
    const writer = await peer(address);
    const botId = await bot(writer);
    const { key } = await writer.apply({ type: "createTask", botId, text: "Note 1", label: null });
    await sendAll(writer, key, notes(2, count));
    await until(writer.client, (state) => {
      const runs = state.transcripts[key]?.runs ?? [];
      return runs.length === count && runs.every((run) => run.state === "completed");
    });

    const reader = await peer(address);
    await reader.apply({ type: "openSession", key });
    let shown = await until(
      reader.client,
      (state) => state.transcripts[key]?.status === "ready" && state.transcripts[key],
    );
    for (let asked = 0; asked < 10 && shown.earlierLimit !== true; asked += 1) {
      await reader.apply({ type: "loadEarlier", key });
      shown = reader.client.state.transcripts[key]!;
    }
    expect(shown.earlierLimit).toBe(true);
    expect(shown.hasMore).toBe(true);
    expect(shown.items).toHaveLength(MAX_HISTORY_ITEMS);
    expect(shown.items.at(-1)?.blocks[0]).toMatchObject({ text: `Note ${count}` });
    // Asked again, nothing is read.
    await reader.apply({ type: "loadEarlier", key });
    expect(reader.client.state.transcripts[key]).toBe(shown);
  }, 30_000);

  it("keeps runs in their order when an old turn still at work is joined by older messages", async () => {
    const { address } = await engine([
      [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }],
    ]);
    const writer = await peer(address);
    const botId = await bot(writer);
    const { key } = await writer.apply({ type: "createTask", botId, text: "Note 1", label: null });
    await until(writer.client, (state) => state.transcripts[key]?.questions.length === 1);
    await sendAll(writer, key, notes(2, 120));
    const runs = await until(
      writer.client,
      (state) => state.transcripts[key]?.runs.length === 120 && state.transcripts[key]!.runs,
    );

    const reader = await peer(address);
    await reader.apply({ type: "openSession", key });
    await until(reader.client, (state) => state.transcripts[key]?.hasMore === true);
    await reader.apply({ type: "loadEarlier", key });
    const joined = reader.client.state.transcripts[key]!;
    expect(joined.hasMore).toBe(false);
    expect(joined.runs.map((run) => run.id)).toEqual(runs.map((run) => run.id));
  }, 20_000);

  it("finds a word older than one read of the engine's search scans", async () => {
    const first = await engine([[{ type: "say", pieces: ["Done."] }]]);
    const me = await peer(first.address);
    const botId = await bot(me);
    const text = "Where did the turnip go";
    const { key } = await me.apply({ type: "createTask", botId, text, label: "Roots" });
    await settled(me, botId, [key]);
    // More messages after it than one search read scans, put straight in the record: sending each
    // takes seconds. An open engine holds its record, so it is closed first and started again.
    await first.close();
    const db = new DatabaseSync(join(first.home, "record.sqlite"));
    try {
      db.prepare(
        `WITH RECURSIVE note (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM note WHERE n < ?)
         INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
         SELECT 'note-' || n, ?, 'bot', 'Note ' || n, 'whole', ? + n, 2 + n FROM note`,
      ).run(SEARCH_SCAN_ROWS + 1, key, first.clock.now());
    } finally {
      db.close();
    }

    const reader = await peer((await engine([], { home: first.home })).address);
    await until(reader.client, () => row(reader, botId, key));
    const found = await reader.apply({ type: "searchMessages", query: "turnip", botId: null });
    expect(found.hits.map((hit) => [hit.sessionKey, hit.snippet])).toEqual([[key, text]]);
    expect(found.truncated).toBe(false);
  });

  it("leaves archived tasks out of a search and counts them", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Done."] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Carrots", label: null });
    const kept = (await me.apply({ type: "createTask", botId, text: "Carrot cake", label: null }))
      .key;
    await settled(me, botId, [key, kept]);
    await me.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });

    const found = await me.apply({ type: "searchMessages", query: "carrot", botId: null });
    expect(found.hits.map((hit) => hit.sessionKey)).toEqual([kept]);
    expect(found.archivedExcluded).toBe(1);
  });
});

describe("F-770: an archive the engine refuses", () => {
  /** `archiveTask` on a client whose engine refuses `task.archive` with `refusal`. */
  const archive = (refusal: EngineRefusal) => {
    const client = {
      state: { connection: { gatewayId: "engine-1", target: 1 } },
      command: () => Promise.reject(refusal),
    } as unknown as EngineClient;
    const command = { type: "archiveTask", key: "t1", stop: false, stamp: stamp(client) } as const;
    return TASK_LIST_COMMANDS.archiveTask(command, { client } as never);
  };

  it("is a working task's by its kind, whatever its words", async () => {
    for (const words of ["That task has a turn running.", "Some newer sentence."]) {
      await expect(
        archive(new EngineRefusal(words, undefined, undefined, "active-run")),
      ).rejects.toBeInstanceOf(ActiveRunError);
    }
  });

  it("fallback for an engine that sends no kind: a working task's by one of its two sentences", async () => {
    for (const words of ["That task has a turn running.", "That task has a question open."]) {
      await expect(archive(new EngineRefusal(words))).rejects.toBeInstanceOf(ActiveRunError);
    }
  });

  it("is the engine's own refusal with neither", async () => {
    const refusal = new EngineRefusal("That task does not exist.");
    await expect(archive(refusal)).rejects.toBe(refusal);
  });
});

it("#3612: editing the end of a task title keeps credential-shaped words byte for byte", async () => {
  const { address } = await engine([[{ type: "say", pieces: ["Done."] }]]);
  const me = await peer(address);
  const botId = await bot(me);
  const typed = `Read…${SECRET.slice(-4)} reviews`;
  const { key } = await me.apply({ type: "createTask", botId, text: "Garden", label: typed });
  await settled(me, botId, [key]);
  const label = row(me, botId, key)!.title + " Friday";
  await me.apply({ type: "renameTask", key, label, stamp: stamp(me.client) });
  const expected = typed + " Friday";
  const search = await me.apply({ type: "searchMessages", query: "Garden", botId });
  expect.soft(search.titles[key] === expected).toBe(true);
  await me.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });
  const archived = await me.apply({ type: "listArchived", botId });
  expect.soft(archived.tasks[0]?.title === expected).toBe(true);
  const stored = (await me.client.read("tasks.archived", { botId })) as {
    tasks: { title: string }[];
  };
  expect(Buffer.from(stored.tasks[0]!.title).equals(Buffer.from(expected))).toBe(true);
});

it("#5365: very many chats are settled and reopened in steps, all of them for one Undo, and those settled before a step fails too", async () => {
  const { address } = await engine([]);
  const me = await peer(address);
  await connected(me.client);
  let fails = 0;
  const sent: { kind: string; count: number; archivedAt?: unknown }[] = [];
  vi.spyOn(me.client, "commandOnce").mockImplementation(async (kind, payload) => {
    const { taskIds, ...rest } = payload as { taskIds: string[] };
    sent.push({ kind, count: taskIds.length, ...rest });
    if (sent.length === fails) throw new Error("Not connected.");
    // The first of each step got something new.
    return { sequence: 1, made: taskIds.slice(1), at: sent.length };
  });
  const keys = Array.from({ length: 2500 }, (_, n) => `chat-${n}`);
  const on = { stamp: stamp(me.client) };
  const settle = async (count = 2500) => {
    sent.length = 0;
    return me.apply({ type: "archiveTasks", keys: keys.slice(0, count), ...on });
  };
  const kind = "tasks.archive";
  const none = { failed: false, left: false };
  const at = [{ keys: keys.slice(1, 2000), at: 1 }];
  expect(await settle(2000)).toEqual({ archived: at, ...none });
  expect(sent).toEqual([{ kind, count: 2000 }]);
  const { archived, ...rest } = await settle();
  expect(rest).toEqual(none);
  expect(sent).toEqual([1000, 1000, 500].map((count) => ({ kind, count })));
  expect(archived).toEqual([
    { keys: keys.slice(1, 1000), at: 1 },
    { keys: keys.slice(1001, 2000), at: 2 },
    { keys: keys.slice(2001), at: 3 },
  ]);
  sent.length = 0;
  const undone = await me.apply({ type: "restoreTasks", archived, ...on });
  expect(undone).toHaveLength(2494);
  expect(sent).toEqual(
    [999, 999, 499].map((count, n) => ({ kind: "tasks.restore", count, archivedAt: n + 1 })),
  );
  fails = 3;
  expect(await settle()).toEqual({ ...none, archived: archived.slice(0, 2), failed: true });
  sent.length = 0;
  await expect(me.apply({ type: "restoreTasks", archived, ...on })).rejects.toThrow(
    "Not connected.",
  );
  fails = 1;
  await expect(settle()).rejects.toThrow("Not connected.");
});

it("#5365: with its answer lost and the engine left since, settling ends as not known and is never asked of another", async () => {
  const { address } = await engine([]);
  const me = await peer(address);
  await connected(me.client);
  const asked = vi.spyOn(me.client, "commandOnce").mockImplementation(async () => {
    me.client.disconnect();
    throw new OutcomeUnknownError();
  });
  const on = { stamp: stamp(me.client) };
  const settling = me.apply({ type: "archiveTasks", keys: ["one"], ...on });
  await expect(settling).rejects.toThrow(OutcomeUnknownError);
  expect(asked).toHaveBeenCalledTimes(1);
});

it("#6505: Search checks Settled only on the connection it asked on", async () => {
  const { address } = await engine([]);
  const me = await peer(address);
  const botId = await bot(me);
  const current = { ...stamp(me.client), hello: me.client.state.connection.hello };
  const request = { type: "listArchived", botId, stamp: current } as const;
  await expect(me.apply(request)).resolves.toEqual({ tasks: [], more: false });
  await expect(
    me.apply({ ...request, stamp: { ...current, hello: current.hello + 1 } }),
  ).rejects.toThrow();
});

it("#8366: an older engine gets no turn list and no repeated Stop and settle", async () => {
  const { address } = await engine([]);
  const me = await peer(address, {
    reshape(frame) {
      if (frame.t === "welcome") delete frame.stopTargets;
    },
  });
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
  await me.apply({ type: "archiveTask", key, stop: true, stamp: stamp(me.client) });
  const payload = { taskId: key, stop: true };
  const kind = "task.archive";
  expect(me.sockets[0]!.sent.find((frame) => frame.kind === kind)?.payload).toEqual(payload);
  expect(canRepeat({ frame: { kind, payload } }, {})).toBe(false);
  expect(canRepeat({ frame: { kind, payload: { ...payload, turnIds: [] } } }, {})).toBe(false);
});

/** A window whose first `kind` never reaches the engine, because its connection drops. */
async function losesFirst(address: string, kind: string) {
  const sent = Promise.withResolvers<void>();
  let first = true;
  const me = await peer(address, {
    withhold(frame) {
      if (!first || frame.kind !== kind) return false;
      first = false;
      sent.resolve();
      return true;
    },
  });
  const drop = async () => {
    await sent.promise;
    me.sockets[0]!.socket.terminate();
    await until(me.client, (s) => s.connection.status === "reconnecting");
  };
  const went = () => me.sockets.flatMap(({ sent }) => sent).filter((f) => f.kind === kind).length;
  return { me, drop, went };
}

it("#8367: a manual Mark read repeated after a reconnect leaves a newer reply unread", async () => {
  const { address } = await engine([
    [{ type: "say", pieces: ["Monday."] }],
    [{ type: "say", pieces: ["Tuesday."] }],
  ]);
  const writer = await peer(address);
  const botId = await bot(writer);
  const { key } = await writer.apply({ type: "newTask", botId, label: "Dates" });
  await writer.apply({ type: "openSession", key, preview: true });
  const send = (text: string) =>
    writer.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
  const replied = (at: Peer, preview: string) =>
    until(at.client, () => row(at, botId, key)?.preview === preview && row(at, botId, key)?.unread);
  await send("When?");
  const { me, drop, went } = await losesFirst(address, "task.mark");
  await replied(me, "Monday.");
  const mark = { type: "markTask", key, unread: false, opened: false } as const;
  const read = me.apply({ ...mark, stamp: stamp(me.client) });
  await drop();
  await send("And then?");
  await replied(writer, "Tuesday.");
  me.client.retry();
  await read;
  expect(went()).toBe(2);
  const fresh = await peer(address);
  await until(fresh.client, () => row(fresh, botId, key)?.preview === "Tuesday.");
  expect(row(fresh, botId, key)?.unread).toBe(true);
  await fresh.apply({ ...mark, stamp: stamp(fresh.client) });
  await until(fresh.client, () => row(fresh, botId, key)?.unread === false);
});

it("#8366: Stop and settle isn't sent again after a reconnect, so a later run goes on", async () => {
  const gate = Promise.withResolvers<void>();
  const { address } = await engine(
    [
      [
        { type: "pause", ms: 1 },
        { type: "say", pieces: ["Done."] },
      ],
      [{ type: "ask", id: "q", kind: "question", prompt: "Which day?" }],
    ],
    { agent: { clock: { sleep: () => gate.promise } } },
  );
  const writer = await peer(address);
  const botId = await bot(writer);
  const { key } = await writer.apply({ type: "createTask", botId, label: "Dates", text: "One" });
  const { me, drop, went } = await losesFirst(address, "task.archive");
  await until(me.client, () => row(me, botId, key)?.running);
  const settle = me
    .apply({ type: "archiveTask", key, stop: true, stamp: stamp(me.client) })
    .catch((error: unknown) => error);
  await drop();
  gate.resolve();
  await until(writer.client, (s) => s.transcripts[key]?.runs[0]?.state === "completed");
  await writer.apply({ type: "sendMessage", key, text: "Two", mode: "auto", attachmentIds: [] });
  await until(writer.client, () => row(writer, botId, key)?.status === "waiting");
  me.client.retry();
  expect(await settle).toBeInstanceOf(OutcomeUnknownError);
  expect(went()).toBe(1);
  await until(me.client, () => row(me, botId, key)?.status === "waiting");
});

it("#8366: only the commands that stop whatever runs are never repeated", () => {
  const repeats = (kind: string, payload: Record<string, unknown>) =>
    canRepeat({ frame: { kind, payload } }, {});
  expect(repeats("botTeam.stop", { taskId: "t1" })).toBe(false);
  expect(repeats("bot.make.undo", { makeId: "m1" })).toBe(false);
  expect(repeats("task.archive", { taskId: "t1", stop: true })).toBe(false);
  // Without `stop` the engine refuses a busy task, and one used since (#8480).
  const settle = { frame: { kind: "task.archive", payload: { taskId: "t1", stop: false } } };
  expect(canRepeat(settle, { repeatsSince: true })).toBe(true);
  expect(repeats("turn.stop", { turnId: "r1" })).toBe(true);
});

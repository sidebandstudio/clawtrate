// The task list's commands, search and earlier messages through the session, against a real
// engine in this process.
import { ActiveRunError, type Task } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { NO_SUCH_TASK } from "../src/fold/transcript.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const row = (me: Peer, botId: string, key: string): Task | undefined =>
  me.client.state.tasksByBot[botId]?.find((task) => task.key === key);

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
  it("renames, pins and marks a task, keeping what did not change the same objects", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Done."] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    const first = (await me.apply({ type: "createTask", botId, text: "One", label: null })).key;
    const second = (await me.apply({ type: "createTask", botId, text: "Two", label: null })).key;
    await settled(me, botId, [first, second]);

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
    expect(me.client.state.tasksByBot[botId]?.map((task) => [task.key, task.pinned])).toEqual([
      [first, true],
      [second, undefined],
    ]);

    const mark = { type: "markTask", key: second, opened: false, stamp: stamp(me.client) } as const;
    await me.apply({ ...mark, unread: true });
    expect(row(me, botId, second)?.unread).toBe(true);
    await me.apply({ type: "markTask", key: second, unread: false, opened: true });
    expect(row(me, botId, second)?.unread).toBe(false);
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

    const { tasks, more } = await me.apply({ type: "listArchived", botId });
    expect(more).toBe(false);
    expect(tasks).toEqual([
      {
        key,
        botId,
        sessionId: null,
        title: "Beds",
        preview: null,
        archivedAt: expect.any(Number),
        updatedAt: expect.any(Number),
      },
    ]);

    await me.apply({ type: "restoreTask", key, stamp: stamp(me.client) });
    expect(row(me, botId, key)?.title).toBe("Beds");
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
      sessionId: null,
      messageId: item!.messageId,
      botId,
      role,
      timestamp: item!.timestamp,
      snippet,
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
});

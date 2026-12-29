// A reply in a thread, against a real engine in this process: it names the message it answers,
// which the engine keeps and gives back with the reply, live and from a fresh read.
import { ScriptedAgent } from "@clawtrate/agents";
import { initialState } from "@clawtrate/core";
import type { ServerFrame } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { welcomed } from "../src/fold/connection.ts";
import { fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";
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

describe("#3866: whether a bot is given the page a reply is for", () => {
  it("#3866: is its welcome's `pageRevisions`, and false for an engine from before or any other value", () => {
    const welcome = (more: Record<string, unknown> = {}) =>
      ({
        t: "welcome",
        protocol: 1,
        engineId: "e1",
        startId: "s1",
        version: "1",
        scopes: ["operate"],
        ...more,
      }) as Extract<ServerFrame, { t: "welcome" }>;
    const first = welcomed(initialState.connection, welcome({ pageRevisions: true }), 0);
    expect(first.pageRevisions).toBe(true);
    for (const odd of [undefined, "true", 1, {}, null])
      expect(
        welcomed(initialState.connection, welcome({ pageRevisions: odd }), 0).pageRevisions,
      ).toBe(false);
    // Each welcome says it again: an older engine met later reads as false.
    expect(welcomed(first, welcome(), 1).pageRevisions).toBe(false);
  });
});

describe("#4210: a page's versions in the conversation", () => {
  it("#4210: each revision carries the page's first version, read from a fresh load", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const sent: string[] = [];
    for (const n of [1, 2, 3]) {
      const payload = {
        taskId,
        name: "Budget.html",
        type: "application/vnd.clawtrate.page",
        size: 10,
        hash: `hash-${n}`,
        ...(sent.length > 0 && { revises: sent.at(-1) }),
      };
      record.commit({ id: `page-${n}`, kind: "file.send", payload, at: 2000 + n });
      sent.push(record.snapshot(taskId).messages.at(-1)!.file!.id);
    }
    const snapshot = record.snapshot(taskId);
    const held = fromSnapshot({
      t: "task.snapshot",
      taskId,
      ...snapshot,
      task: snapshot.task ?? null,
    });
    const files = transcriptOf(taskId, held, null).items.flatMap((item) => item.files ?? []);
    expect(files.map(({ artifactId, updates, page }) => ({ artifactId, updates, page }))).toEqual([
      { artifactId: sent[0], updates: undefined, page: undefined },
      { artifactId: sent[1], updates: sent[0], page: sent[0] },
      { artifactId: sent[2], updates: sent[1], page: sent[0] },
    ]);
  });
});

describe("a reply in a thread, on the engine", () => {
  it("F-778: carries a quote without message text through a fresh read", async () => {
    const { address } = await engine([
      [{ type: "say", pieces: ["Again again."] }],
      [{ type: "say", pieces: ["Done."] }],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    expect(me.client.state.connection.replyQuotes).toBe(true);
    const { key } = await me.apply({ type: "createTask", botId, text: "Start", label: null });
    const answer = await until(me.client, (state) =>
      state.transcripts[key]?.items.find((item) => item.role === "assistant"),
    );
    const quotes = [{ messageId: answer.messageId!, at: 6, text: "again", comment: "Keep it." }];
    const sending = me.apply({
      type: "sendMessage",
      key,
      text: "",
      quotes,
      mode: "auto",
      attachmentIds: [],
    });
    const outgoing = await until(me.client, (state) =>
      state.transcripts[key]?.outbox.find((row) => row.onItsWay && row.quotes),
    );
    const { messageId } = await sending;
    const read = (client: Peer["client"]) =>
      until(
        client,
        (state) =>
          state.transcripts[key]?.items.find((item) => item.messageId === messageId)?.quotes,
      );
    const kept = [{ ...quotes[0], from: "Ada", cut: false }];
    expect(await read(me.client)).toEqual(kept);
    expect(
      me.client.state.transcripts[key]!.items.find((item) => item.messageId === messageId)
        ?.idempotencyKey,
    ).toBe(outgoing.id);
    const other = await peer(address);
    await other.apply({ type: "openSession", key });
    expect(await read(other.client)).toEqual(kept);
  });

  it("#6971: a quote counted with its reply's tags is kept so, and an engine from before says it takes none", async () => {
    const { address } = await engine([
      [{ type: "say", pieces: ["Put <Button> beside it."] }],
      [{ type: "say", pieces: ["Done."] }],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    const { connection } = me.client.state;
    expect(connection.quoteTags).toBe(true);
    const { key } = await me.apply({ type: "createTask", botId, text: "Start", label: null });
    const answer = await until(me.client, (state) =>
      state.transcripts[key]?.items.find((item) => item.role === "assistant"),
    );
    const quote = { messageId: answer.messageId!, at: 13, text: "beside", comment: "" };
    const quotes = [{ ...quote, tags: true as const }];
    const { messageId } = await me.apply({
      ...{ type: "sendMessage", key, text: "Why?", quotes, mode: "auto", attachmentIds: [] },
    });
    expect(
      await until(
        me.client,
        (state) =>
          state.transcripts[key]?.items.find((item) => item.messageId === messageId)?.quotes,
      ),
    ).toMatchObject(quotes);

    const older = { t: "welcome", protocol: 1, engineId: "e1", startId: "s1", version: "1" };
    const frame = { ...older, scopes: ["operate"], replyQuotes: true } as unknown as Extract<
      ServerFrame,
      { t: "welcome" }
    >;
    expect(welcomed(connection, frame, 0)).toMatchObject({ replyQuotes: true, quoteTags: false });
  });

  it("#3866 a reply sent under the caller's own id has it on its row, on its place in the queue and on its message", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const say = { type: "say" as const, pieces: ["Read it."] };
    const { address } = await engine([[say], [{ type: "pause", ms: 1 }, say], [say]], {
      agent: { clock: { sleep: () => held } },
    });
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
    await me.apply({ type: "openSession", key });
    await send(me, key, "Hi");
    const first = await until(me.client, (state) =>
      state.transcripts[key]?.items.find((item) => item.role === "assistant"),
    );
    // A turn that is held, so the next message waits for it.
    await send(me, key, "Work on it");
    const sending = me.apply({
      type: "sendMessage",
      key,
      text: "Then this",
      mode: "auto",
      attachmentIds: [],
      replyToId: first.messageId!,
      sendId: "send-1",
    });
    const rows = () => me.client.state.transcripts[key]?.outbox ?? [];
    await until(me.client, () => rows().find((row) => row.id === "send-1" && row.onItsWay));
    const { messageId } = await sending;
    const waiting = await until(me.client, () => rows().find((row) => row.id === messageId));
    expect(waiting.idempotencyKey).toBe("send-1");
    expect(rows().filter((row) => row.text === "Then this")).toHaveLength(1);
    release();
    const said = await until(me.client, (state) =>
      state.transcripts[key]?.items.find((item) => item.messageId === messageId),
    );
    expect(said.idempotencyKey).toBe("send-1");
  });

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

  it.each(["codex", "opencode"])(
    "#7782: has the bot's answer in its thread and in the chat, on %s, live and after a fresh read",
    async (kind) => {
      const agent = new ScriptedAgent({
        turns: ["First.", "In the thread.", "In the chat."].map((text) => [
          { type: "say", pieces: [text] },
        ]),
      });
      const { address } = await engine([], { agents: new Map([[kind, agent]]) });
      const me = await peer(address);
      const botId = await bot(me, "Ada", "Helps with the garden.", undefined, kind);
      const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
      await me.apply({ type: "openSession", key });
      const answered = (client: Peer["client"], text: string) =>
        until(client, (state) => {
          const { items = [], runs = [] } = state.transcripts[key] ?? {};
          const item = items.find(
            ({ role, blocks: [block] }) =>
              role === "assistant" && block?.kind === "text" && block.text === text,
          );
          return runs.every((run) => run.state === "completed") ? item : undefined;
        });
      await send(me, key, "Hi");
      const first = await answered(me.client, "First.");
      await send(me, key, "Why?", first.messageId);
      await answered(me.client, "In the thread.");
      await send(me, key, "And then?");
      await answered(me.client, "In the chat.");

      const other = await peer(address);
      await other.apply({ type: "openSession", key });
      for (const { client } of [me, other]) {
        const threadOf = async (text: string) => {
          const [block] = (await answered(client, text)).blocks;
          return block?.kind === "text" ? block.replyToId : null;
        };
        expect(await threadOf("First.")).toBeUndefined();
        expect(await threadOf("In the thread.")).toBe(first.messageId);
        expect(await threadOf("In the chat.")).toBeUndefined();
      }
    },
  );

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

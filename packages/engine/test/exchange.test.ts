// Every message two bots exchanged from one task, as one read of the record (#4326).
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import {
  EXCHANGE_PAGE,
  EXCHANGE_PAGE_BYTES,
  MAX_ASKED_CHARS,
  type Exchange,
} from "../src/wire/frames.ts";
import { ENGINE_PROTOCOL, READ_SCOPES } from "../src/index.ts";
import { REQUESTS } from "../src/tools/exchange.ts";
import { messageBot } from "../src/tools/message-bot.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { connect, SECRET, serve } from "./socket.ts";

// A caller given only some scopes, for the test of a read-only device.
const scopes = vi.hoisted(() => ({ only: null as string[] | null }));
vi.mock("../src/wire/scopes.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Scopes>();
  return {
    ...original,
    credentialScopes(credential: string, ownerSecret: string) {
      const given = original.credentialScopes(credential, ownerSecret);
      const { only } = scopes;
      return only === null ? given : given?.filter((scope) => only.includes(scope));
    },
  };
});

type Payload = Record<string, unknown>;

/** Otto, Fern and Cy; Otto's tasks, and what each asks another bot, at the times the clock says. */
function exchange() {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const raw = new DatabaseSync(path);
  for (const id of ["otto", "fern", "cy"]) {
    raw
      .prepare(
        `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
         VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready')`,
      )
      .run(id, id);
  }
  raw.close();
  onTestFinished(() => record.close());
  let at = 1000;
  const commit = (kind: string, payload: Payload) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at: ++at });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return { ...result, at };
  };
  /** The person's next message in a task, and the turn it begins. */
  const go = (taskId: string) => {
    commit("message.send", { taskId, text: "Go" });
    const turnId = String(record.snapshot(taskId).turns.at(-1)?.id);
    commit("turn.begin", { turnId });
    return turnId;
  };
  const source = (botId = "otto") => {
    const taskId = String(commit("task.create", { botId }).events[0]?.taskId);
    return { botId, taskId, turnId: go(taskId) };
  };
  /** What `from`'s turn asks `botId` with `tool`: the task it started and its first turn, running. */
  const ask = (
    from: ReturnType<typeof source>,
    botId: string,
    text: string,
    tool = "message_bot",
    replyBack = false,
    files?: string[],
  ) => {
    const { taskId: fromTask, turnId: fromTurn } = from;
    const startedBy = { botId: from.botId, taskId: fromTask, turnId: fromTurn, tool };
    const sent = commit("task.start", { botId, text, startedBy, ...(replyBack && { replyBack }) });
    const taskId = String(sent.events[0]?.taskId);
    const turnId = String(record.snapshot(taskId).turns[0]?.id);
    commit("turn.item", {
      turnId: fromTurn,
      itemId: `call-${taskId}`,
      kind: "tool_call",
      status: "completed",
      title: tool,
      detail: null,
      input: { bot: botId, message: text, ...(files && { files }) },
      engineTool: tool,
      startedTaskId: taskId,
    });
    return { taskId, turnId, at: sent.at };
  };
  const say = (turnId: string, text: string) =>
    commit("turn.message", { turnId, messageId: randomUUID(), text });
  const end = (turnId: string, status = "finished") => commit("turn.end", { turnId, status }).at;
  const answer = (asked: ReturnType<typeof ask>, ...words: string[]) => {
    commit("turn.begin", { turnId: asked.turnId });
    for (const each of words) say(asked.turnId, each);
    return end(asked.turnId);
  };
  const read = (payload: Payload) => record.readers()["task.exchange"]!(payload as never);
  const page = (taskId: string, more: Payload = {}, botId = "fern") => {
    const answered = read({ taskId, botId, ...more });
    expect(answered).toHaveProperty("value");
    return (answered as { value: Exchange }).value;
  };
  const texts = (value: Exchange) => value.messages.map(({ botId, text }) => `${botId}: ${text}`);
  return { path, record, commit, go, source, ask, say, end, answer, read, page, texts };
}

describe("task.exchange", () => {
  it("#4326: gives every message both ways that this task started, oldest first, each with its bot, its time and its task", () => {
    const e = exchange();
    const otto = e.source();
    const first = e.ask(otto, "fern", "Is the gate open?");
    const second = e.ask(otto, "fern", "And the harbour?");
    // The second is answered first: each stands where it was said.
    const harbour = e.answer(second, "The harbour is closed.");
    const gate = e.answer(first, "It is.", "Since nine.");
    const third = e.ask(otto, "fern", "Thanks. Who has the key?");
    const value = e.page(otto.taskId);
    expect(value.messages.map(({ n: _, ...each }) => each)).toEqual([
      {
        id: `${first.taskId}:asked`,
        botId: "otto",
        taskId: first.taskId,
        at: first.at,
        text: "Is the gate open?",
        files: [],
      },
      {
        id: `${second.taskId}:asked`,
        botId: "otto",
        taskId: second.taskId,
        at: second.at,
        text: "And the harbour?",
        files: [],
      },
      {
        id: `${second.taskId}:reply`,
        botId: "fern",
        taskId: second.taskId,
        at: harbour,
        text: "The harbour is closed.",
        files: [],
      },
      {
        id: `${first.taskId}:reply`,
        botId: "fern",
        taskId: first.taskId,
        at: gate,
        text: "It is.\n\nSince nine.",
        files: [],
      },
      {
        id: `${third.taskId}:asked`,
        botId: "otto",
        taskId: third.taskId,
        at: third.at,
        text: "Thanks. Who has the key?",
        files: [],
      },
    ]);
    expect(value).toMatchObject({ asked: 3, earlier: null });
  });

  it("#4326: leaves out another bot's messages, another task's, a task the bot was given to keep, what the person said there, and a request taken back", () => {
    const e = exchange();
    const otto = e.source();
    const kept = e.ask(otto, "fern", "Is the gate open?");
    e.answer(kept, "It is.");
    // The person writes in Fern's task afterwards, and Fern answers them.
    e.commit("message.send", { taskId: kept.taskId, text: "Sure?" });
    const own = e.record.snapshot(kept.taskId).turns.at(-1)!.id;
    e.commit("turn.begin", { turnId: own });
    e.say(own, "Quite sure.");
    e.end(own);
    e.answer(e.ask(otto, "cy", "For Cy"), "From Cy");
    e.answer(e.ask(otto, "fern", "A task", "start_task"), "Done");
    e.answer(e.ask(e.source(), "fern", "From another task"), "To another task");
    e.ask(otto, "fern", "Never mind");
    e.commit("turn.stop", { turnId: otto.turnId });
    const value = e.page(otto.taskId);
    expect(e.texts(value)).toEqual(["otto: Is the gate open?", "fern: It is."]);
    expect(value.asked).toBe(1);
    // From Fern's side it is Otto's exchange, not one of Fern's task.
    expect(e.page(kept.taskId, {}, "otto")).toEqual({ messages: [], asked: 0, earlier: null });
  });

  it("#4745: gives a reply without the notes on the way to it, and what there is when the run said nothing else", () => {
    const e = exchange();
    const otto = e.source();
    const replied = (asked: ReturnType<typeof e.ask>, said: [text: string, note: boolean][]) => {
      e.commit("turn.begin", { turnId: asked.turnId });
      const notes: string[] = [];
      for (const [text, note] of said) {
        const messageId = randomUUID();
        e.commit("turn.message", { turnId: asked.turnId, messageId, text, whole: true });
        if (note) notes.push(messageId);
      }
      if (notes.length > 0)
        e.commit("turn.progress", { turnId: asked.turnId, messageIds: notes, progress: true });
      e.end(asked.turnId);
    };
    const gate = e.ask(otto, "fern", "Is the gate open?");
    replied(gate, [
      ["I'll look at the gate first.", true],
      ["It is.", false],
      ["Since nine.", false],
    ]);
    const harbour = e.ask(otto, "fern", "And the harbour?");
    replied(harbour, [["Checking the harbour.", true]]);
    expect(e.texts(e.page(otto.taskId))).toEqual([
      "otto: Is the gate open?",
      "fern: It is.\n\nSince nine.",
      "otto: And the harbour?",
      "fern: Checking the harbour.",
    ]);
  });

  it("#4745: a reply that comes back after its call stopped waiting, or that its program gave up, leaves out the notes on the way to it", () => {
    const e = exchange();
    for (const back of [false, true]) {
      const otto = e.source();
      const asked = e.ask(otto, "fern", "Is the gate open?");
      e.commit("turn.begin", { turnId: asked.turnId });
      const note = randomUUID();
      e.commit("turn.message", {
        turnId: asked.turnId,
        messageId: note,
        text: "Looking.",
        whole: true,
      });
      e.commit("turn.progress", { turnId: asked.turnId, messageIds: [note], progress: true });
      e.say(asked.turnId, "It is.");
      e.end(asked.turnId);
      e.commit("handoff.late", { taskId: asked.taskId, ...(back && { back }) });
      const came = e.record
        .snapshot(otto.taskId)
        .messages.filter((message) => message.fromTask === asked.taskId);
      expect(came.map(({ text }) => text)).toEqual(["It is."]);
    }
  });

  it("#4326: has no reply until the other bot is done, and none from a run that failed", () => {
    const e = exchange();
    const otto = e.source();
    const asked = e.ask(otto, "fern", "Is the gate open?");
    e.commit("turn.begin", { turnId: asked.turnId });
    e.say(asked.turnId, "Let me look.");
    expect(e.texts(e.page(otto.taskId))).toEqual(["otto: Is the gate open?"]);
    e.end(asked.turnId, "failed");
    expect(e.texts(e.page(otto.taskId))).toEqual(["otto: Is the gate open?"]);
  });

  it("#4326: gives a long reply whole, and the files that came with it", () => {
    const e = exchange();
    const otto = e.source();
    const asked = e.ask(otto, "fern", "Send the plan");
    e.commit("turn.begin", { turnId: asked.turnId });
    const long = "The plan. ".repeat(3000).trim();
    e.say(asked.turnId, long);
    e.commit("file.send", {
      taskId: asked.taskId,
      name: "plan.txt",
      type: "text/plain",
      size: 3,
      hash: "a".repeat(64),
    });
    e.end(asked.turnId);
    const reply = e.page(otto.taskId).messages.at(-1)!;
    expect(reply.text).toBe(long);
    expect(reply.cut).toBeUndefined();
    expect(reply.files).toMatchObject([{ name: "plan.txt", type: "text/plain", size: 3 }]);
  });

  it("#4326: gives the newest page first and the ones before it from its place, each message once", () => {
    const e = exchange();
    const otto = e.source();
    for (let i = 0; i < EXCHANGE_PAGE; i += 1) {
      // One message starts so many tasks at most, so the person says a few.
      if (i > 0 && i % 20 === 0) {
        e.end(otto.turnId);
        otto.turnId = e.go(otto.taskId);
      }
      e.answer(e.ask(otto, "fern", `ask ${i}`), `reply ${i}`);
    }
    const newest = e.page(otto.taskId);
    expect(newest.messages).toHaveLength(EXCHANGE_PAGE);
    expect(newest.asked).toBe(EXCHANGE_PAGE);
    expect(newest.messages.at(-1)!.text).toBe(`reply ${EXCHANGE_PAGE - 1}`);
    // One said since doesn't move the page before.
    e.ask(otto, "fern", "one more");
    const older = e.page(otto.taskId, { before: newest.earlier });
    expect(older.earlier).toBeNull();
    expect(older.messages[0]!.text).toBe("ask 0");
    const ids = [...older.messages, ...newest.messages].map((each) => each.id);
    expect(new Set(ids).size).toBe(2 * EXCHANGE_PAGE);
    expect(e.page(otto.taskId, { limit: 1 }).messages.map(({ text }) => text)).toEqual([
      "one more",
    ]);
  });

  it("#4326: gives one message and its reply by the task it started, and counts the others", () => {
    const e = exchange();
    const otto = e.source();
    const first = e.ask(otto, "fern", "Is the gate open?");
    e.answer(first, "It is.");
    const second = e.ask(otto, "fern", "And the harbour?");
    const about = (startedTaskId: string) => e.page(otto.taskId, { startedTaskId });
    expect(e.texts(about(first.taskId))).toEqual(["otto: Is the gate open?", "fern: It is."]);
    expect(e.texts(about(second.taskId))).toEqual(["otto: And the harbour?"]);
    expect(about(second.taskId)).toMatchObject({ asked: 2, earlier: null });
    expect(about("another")).toEqual({ messages: [], asked: 2, earlier: null });
  });

  it("#4326: ends a page before it is too long for an answer, and cuts only a message longer than a page alone", () => {
    const e = exchange();
    const otto = e.source();
    e.answer(e.ask(otto, "fern", "one"), "é".repeat(EXCHANGE_PAGE_BYTES / 4));
    e.answer(e.ask(otto, "fern", "two"), "é".repeat(EXCHANGE_PAGE_BYTES / 3));
    const newest = e.page(otto.taskId);
    expect(newest.messages.map(({ id }) => id.split(":")[1])).toEqual(["asked", "reply"]);
    expect(newest.messages.some((each) => each.cut)).toBe(false);
    expect(e.page(otto.taskId, { before: newest.earlier }).messages).toHaveLength(2);
    e.answer(e.ask(otto, "fern", "three"), "x".repeat(EXCHANGE_PAGE_BYTES + 5));
    const cut = e.page(otto.taskId);
    expect(cut.messages).toMatchObject([{ cut: true }]);
    expect(cut.messages[0]!.text).toBe("x".repeat(EXCHANGE_PAGE_BYTES));
  });

  const removed = (e: ReturnType<typeof exchange>, kind: "bot.remove" | "move.dropped") => {
    e.commit(kind, { botId: "fern" });
    if (kind === "bot.remove")
      e.commit("bot.settle", { botId: "fern", work: "remove", ok: true, entry: "fern" });
    e.commit("bot.purge", { botId: "fern" });
    e.commit("bot.settle", { botId: "fern", work: "purge", ok: true });
  };
  for (const [name, go] of [
    ["is deleted", (e, taskId) => e.commit("task.delete", { taskId })],
    ["goes with its bot, removed for good", (e) => removed(e, "bot.remove")],
    ["goes with its bot, moved to another machine", (e) => removed(e, "move.dropped")],
  ] as [string, (e: ReturnType<typeof exchange>, taskId: string) => void][])
    it(`#4326: once the other bot's task ${name}, still gives what was asked, and says a reply the call was given is gone, never that one was when none was`, () => {
      const e = exchange();
      const otto = e.source();
      const asked = e.ask(otto, "fern", "Is the gate open?");
      e.answer(asked, "It is.");
      e.commit("handoff.replied", { taskId: asked.taskId });
      expect(e.texts(e.page(otto.taskId))).toEqual(["otto: Is the gate open?", "fern: It is."]);
      expect(e.page(otto.taskId).messages[0]).not.toHaveProperty("replyGone");
      const silent = e.ask(otto, "fern", "And the harbour?");
      e.answer(silent);
      go(e, asked.taskId);
      if (name === "is deleted") go(e, silent.taskId);
      const value = e.page(otto.taskId);
      expect(e.texts(value)).toEqual(["otto: Is the gate open?", "otto: And the harbour?"]);
      expect(value.messages.map(({ replyGone, cut }) => [replyGone, cut])).toEqual([
        [true, undefined],
        [undefined, undefined],
      ]);
    });

  it("#6522: deleting a helper task keeps the cut flag without splitting a Unicode character", () => {
    const prefix = "a".repeat(MAX_ASKED_CHARS - 1);
    for (const [text, preview, cut] of [
      [prefix + "🏠", prefix, true],
      [prefix + "b", prefix + "b", true],
      [prefix, prefix, undefined],
    ] as const) {
      const input = { bot: "fern", message: text };
      expect(z.object(messageBot.input).parse(input)).toEqual(input);
      const e = exchange();
      const otto = e.source();
      const asked = e.ask(otto, input.bot, input.message);
      const page = () => e.page(otto.taskId, { startedTaskId: asked.taskId }).messages[0]!;
      expect(page().text).toBe(text);
      expect(e.record.snapshot(otto.taskId).items[0]).toMatchObject({
        messagedBotId: "fern",
        asked: preview,
      });
      e.commit("task.delete", { taskId: asked.taskId });
      const kept = page();
      expect(kept.text).toBe(preview);
      expect(kept.cut).toBe(cut);
    }
  });

  it("#6522: a request keeps its indentation and last line break, before and after its task is deleted", () => {
    const e = exchange();
    const otto = e.source();
    const text = "    if ready:\n        run()\n";
    const asked = e.ask(otto, "fern", text);
    e.answer(asked, " Done. \n");
    const shown = () => e.page(otto.taskId).messages.map((each) => each.text);
    expect(shown()).toEqual([text, "Done."]);
    e.commit("task.delete", { taskId: asked.taskId });
    expect(shown()[0]).toBe(text);
  });

  it("#4325: once the other bot's task is deleted, a message still names the files that went with it", () => {
    const e = exchange();
    const otto = e.source();
    const files = ["survey/tide-table.csv", "photo-log.txt"];
    const asked = e.ask(otto, "fern", "Check these.", "message_bot", false, files);
    expect(e.page(otto.taskId).messages[0]).not.toHaveProperty("fileNames");
    e.commit("task.delete", { taskId: asked.taskId });
    expect(e.page(otto.taskId).messages).toMatchObject([
      { text: "Check these.", files: [], fileNames: ["tide-table.csv", "photo-log.txt"] },
    ]);
  });

  it("#4326: once the other bot's task is deleted, a reply that came back here stays, and one cut on its way says so", () => {
    const e = exchange();
    for (const [reply, cut] of [
      ["It is.", undefined],
      ["Since nine. ".repeat(1000), true],
    ] as const) {
      const otto = e.source();
      const asked = e.ask(otto, "fern", "Is the gate open?", "message_bot", true);
      e.end(otto.turnId);
      e.answer(asked, reply);
      e.commit("task.delete", { taskId: asked.taskId });
      const [request, back] = e.page(otto.taskId).messages;
      expect(request).not.toHaveProperty("replyGone");
      expect([back!.botId, back!.text.slice(0, 6), back!.cut]).toEqual([
        "fern",
        reply.slice(0, 6),
        cut,
      ]);
    }
  });

  it("#4326: finds a task's requests by an index, never by going through every one the engine has", () => {
    const e = exchange();
    e.ask(e.source(), "fern", "Hi");
    const raw = new DatabaseSync(e.path);
    onTestFinished(() => raw.close());
    const plan = raw
      .prepare(`EXPLAIN QUERY PLAN ${REQUESTS}`)
      .all("t", "fern")
      .map((row) => String(row.detail));
    expect(plan.filter((step) => step.startsWith("SCAN"))).toEqual([]);
  });

  it("#4444: finds a reply that came back by an index, never by going through the task it came to", () => {
    const e = exchange();
    const raw = new DatabaseSync(e.path);
    onTestFinished(() => raw.close());
    const plan = raw
      .prepare(`EXPLAIN QUERY PLAN ${REQUESTS}`)
      .all("t", "fern")
      .map((row) => String(row.detail));
    expect(plan).toContain(
      "SEARCH messages USING INDEX messages_by_from_task (task_id=? AND from_task=?)",
    );
  });

  it("#4444: says on its first page, and only there, that there were older messages it doesn't give", () => {
    const e = exchange();
    const otto = e.source();
    /** A task the bot started before the engine kept which turn started one. */
    const older = (botId: string) => {
      const startedBy = { botId: "otto", taskId: otto.taskId };
      const { events } = e.commit("task.start", { botId, text: "Is it shut?", startedBy });
      return String(events[0]?.taskId);
    };
    e.answer(e.ask(otto, "fern", "Is the gate open?"), "It is.");
    // A task of its own isn't something the two said to each other, nor is one of another bot's.
    older("otto");
    older("cy");
    expect(e.page(otto.taskId)).not.toHaveProperty("older");
    expect(e.page(otto.taskId, {}, "otto")).not.toHaveProperty("older");
    expect(e.page(otto.taskId, {}, "cy")).toEqual({
      messages: [],
      asked: 0,
      earlier: null,
      older: true,
    });
    const taskId = older("fern");
    expect(e.page(otto.taskId)).toMatchObject({ asked: 1, earlier: null, older: true });
    const newest = e.page(otto.taskId, { limit: 1 });
    expect(newest).not.toHaveProperty("older");
    const first = e.page(otto.taskId, { limit: 1, before: newest.earlier });
    expect(e.texts(first)).toEqual(["otto: Is the gate open?"]);
    expect(first.older).toBe(true);
    // The app says they are in the other bot's tasks: once theirs is deleted, they aren't.
    e.commit("task.delete", { taskId });
    expect(e.page(otto.taskId)).not.toHaveProperty("older");
  });

  it("#4326: needs the read scope, and refuses what isn't a task, a bot or a place", () => {
    const e = exchange();
    const { taskId } = e.source();
    expect(READ_SCOPES["task.exchange"]).toBe("read");
    for (const bad of [
      { taskId },
      { botId: "fern" },
      { taskId, botId: "fern", limit: 0 },
      { taskId, botId: "fern", startedTaskId: 1 },
      { taskId, botId: "fern", before: { at: 1 } },
      { taskId, botId: "fern", before: "m-1" },
    ])
      expect(e.read(bad)).toEqual({ refused: "Bad read." });
    expect(e.read({ taskId: "nope", botId: "fern" })).toEqual({
      refused: "That task does not exist.",
    });
  });

  it("#4326: a read-only device may read it, and one without read may not", async () => {
    const e = exchange();
    const otto = e.source();
    e.answer(e.ask(otto, "fern", "Is the gate open?"), "It is.");
    const { port } = await serve(e.record);
    onTestFinished(() => void (scopes.only = null));
    const ask = async (given: string[]) => {
      scopes.only = given;
      const peer = await connect(port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
      expect(await peer.next()).toMatchObject({ t: "welcome", scopes: given });
      const payload = { taskId: otto.taskId, botId: "fern" };
      peer.send({ t: "read", id: "r-1", kind: "task.exchange", payload });
      return peer.next();
    };
    expect(await ask(["read"])).toMatchObject({
      ok: true,
      value: { messages: [{ text: "Is the gate open?" }, { text: "It is." }] },
    });
    expect(await ask(["operate", "manage"])).toMatchObject({ ok: false, reason: "not allowed" });
  });
});

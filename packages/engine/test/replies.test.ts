import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { EVENT_RETENTION_MS, type EngineRecord } from "../src/index.ts";
import { SCHEMA_VERSION } from "../src/schema.ts";
import { NOT_IN_TASK } from "../src/turns/commands.ts";
import {
  MAX_MESSAGE_QUOTES,
  MAX_QUOTE_CHARS,
  QUOTE_COMMENT_TOO_LONG,
  QUOTE_TOO_MANY,
  REPLY_PREVIEW_CHARS,
} from "../src/wire/frames.ts";
import {
  BEFORE_HANDOFFS,
  BEFORE_QUOTES,
  BEFORE_REPLIES,
  createTask,
  recordPath,
  sendMessage,
  taskIdOf,
  testRecord,
} from "./helpers.ts";

let n = 0;
const run = (record: EngineRecord, kind: string, payload: Record<string, unknown>) =>
  record.commit({ id: `run-${++n}`, kind, payload, at: 3000 });

const reply = (record: EngineRecord, taskId: string, replyTo: unknown, text = "Why?") =>
  run(record, "message.send", { taskId, text, replyTo });

/** A task with the person's message and the bot's whole answer to it, its turn still running. */
function answered(record: EngineRecord, answer = "Done", canSteer = false) {
  const taskId = taskIdOf(createTask(record));
  const sent = sendMessage(record, taskId, "send-1").events[0]?.payload;
  const turnId = String(sent?.startsTurn);
  run(record, "turn.begin", { turnId, canSteer });
  run(record, "turn.message", { turnId, messageId: "answer-1", text: answer, whole: true });
  return { taskId, turnId, asked: String(sent?.messageId), answer: "answer-1" };
}

describe("passages quoted from a reply", () => {
  it("F-778 keeps a quote-only steer in the event, snapshot and history", () => {
    const record = testRecord();
    const { taskId, answer } = answered(record, "again again", true);
    const quotes = [{ messageId: answer, at: 6, text: "again", comment: "Keep it" }];
    const sent = run(record, "message.send", { taskId, text: "", quotes });
    const kept = [{ ...quotes[0], from: "Bot", cut: false }];
    expect(sent.events[0]?.payload).toMatchObject({ text: "", status: "steered", quotes: kept });
    expect(record.snapshot(taskId).messages.at(-1)?.quotes).toEqual(kept);
    const next = reply(record, taskId, answer);
    expect(
      record.readers()["task.history"]?.({ taskId, before: next.events[0]?.payload.messageId }),
    ).toMatchObject({ value: { messages: [{}, {}, { quotes: kept }] } });
  });

  it("F-778 accepts rendered Markdown and code, but refuses invented words and hidden link targets", () => {
    const record = testRecord();
    const { taskId, answer } = answered(
      record,
      "Read   **this** [page](https://example.invalid).\n\n```\na  = 1\nb = 2\n```",
    );
    const send = (at: number, text: string) =>
      run(record, "message.send", {
        taskId,
        quotes: [{ messageId: answer, at, text, comment: "" }],
      });
    expect(send(0, "Read this page").receipt.error).toBeNull();
    expect(send(16, "a  = 1\nb = 2").receipt.error).toBeNull();
    expect(send(0, "Read another page").events).toEqual([]);
    expect(send(5, "https://example.invalid").events).toEqual([]);
    expect(send(1, "Read this page").events).toEqual([]);
  });

  it("#6474: a line of a paragraph can be quoted with the next as lines or as one, is recorded as one, and altered words are refused", () => {
    const record = testRecord();
    const twice = "Sort books by size.  Keep\r\nsets **together**\nin one box.";
    const { taskId, answer } = answered(
      record,
      twice + "\n\n" + twice + "\n\nTwo  \nhard breaks.\n\n```\na = 1\nb = 2\n```\n\n`one\ntwo`",
    );
    const send = (at: number, text: string) =>
      run(record, "message.send", {
        taskId,
        text: "",
        quotes: [{ messageId: answer, at, text, comment: "" }],
      });
    const lines = "size. Keep\nsets together\nin one box.";
    const flat = lines.replaceAll("\n", " ");
    const second = "Sort books by size. Keep sets together in one box.".length + 1;
    for (const start of [0, second])
      for (const text of [lines, flat]) {
        const at = start + "Sort books by ".length;
        expect(send(at, text).receipt.error).toBeNull();
        expect(record.snapshot(taskId).messages.at(-1)?.quotes).toEqual([
          { messageId: answer, at, text: flat, comment: "", from: "Bot", cut: false },
        ]);
        for (const [place, altered] of [
          [at - 1, text],
          [at + 1, text],
          [at, text.replace("Keep", "Take")],
          [at, text.replace("size. Keep", "size.\nKeep")],
          [at, text.replace("size. Keep", "size.  Keep")],
          [at, text.replace("in one", "in\none")],
          [at, text.replace(/Keep\s/, "Keep\n\n")],
          [at, text.replace(/Keep\s/, "Keep\t")],
          [at, text.replace(/Keep\s/, "Keep")],
        ] as const)
          expect(send(place, altered).events, JSON.stringify([place, altered])).toEqual([]);
      }
    // A break between blocks, a hard break and code's own lines are never a space.
    const third = 2 * second;
    expect(send(second - 5, "box.\nSort").receipt.error).toBeNull();
    expect(send(second - 5, "box. Sort").events).toEqual([]);
    expect(send(third, "Two\nhard").receipt.error).toBeNull();
    expect(send(third, "Two hard").events).toEqual([]);
    const code = third + "Two\nhard breaks.\n".length;
    expect(send(code, "a = 1\nb = 2").receipt.error).toBeNull();
    expect(send(code, "a = 1 b = 2").events).toEqual([]);
    const inline = code + "a = 1\nb = 2\n".length;
    expect(send(inline, "one two").receipt.error).toBeNull();
    expect(send(inline, "one\ntwo").events).toEqual([]);
  });

  it("#6474: a changed line refuses both comments even if the original words still occur earlier", () => {
    const record = testRecord();
    const lines = "Keep sets\ntogether.";
    const { taskId, turnId } = answered(record, lines);
    const messageId = "answer-2";
    const source = { turnId, messageId, text: lines + "\n\n" + lines };
    run(record, "turn.message", { ...source, whole: false });
    expect(record.snapshot(taskId).messages.at(-1)).toMatchObject({
      id: messageId,
      text: source.text,
    });
    const quotes = [
      { messageId, at: 0, text: lines, comment: "First shelf" },
      { messageId, at: lines.length + 1, text: lines, comment: "Second shelf" },
    ];
    const text = lines + "\n\nKeep books\ntogether.";
    run(record, "turn.message", { ...source, text, whole: true });
    const before = record.snapshot(taskId).messages;
    expect(before.at(-1)).toMatchObject({ id: messageId, text });
    const refused = run(record, "message.send", { taskId, text: "Check both.", quotes });
    expect(refused.receipt.error).toBe("That passage doesn't match the reply.");
    expect(refused.events).toEqual([]);
    expect(record.snapshot(taskId).messages).toEqual(before);

    const corrected = [quotes[0]!, { ...quotes[1]!, text: "Keep books\ntogether." }];
    const sent = run(record, "message.send", { taskId, text: "Check both.", quotes: corrected });
    expect(sent.receipt.error).toBeNull();
    expect(record.snapshot(taskId).messages.at(-1)?.quotes).toEqual(
      corrected.map((quote) => ({
        ...{ ...quote, text: quote.text.replace("\n", " ") },
        ...{ from: "Bot", cut: false },
      })),
    );
  });

  it("#6474: an app from before finds each passage where it was taken, also one sent with its lines", () => {
    const record = testRecord();
    const shelf = "Keep sets together.\nLeave the tall shelf empty.";
    const { taskId, answer } = answered(
      record,
      `${shelf} Check it on Friday.\n\n${shelf}\n\nCount the tickets.  \nTwice.\n\nThen **stop**.`,
    );
    const flat = shelf.replace("\n", " ");
    // The reply as an engine, a Mac and an iPhone from before count it. Each compares with this alone.
    const counted = `${flat} Check it on Friday.\n${flat}\nCount the tickets.\nTwice.\nThen stop.`;
    const found = ({ at, text }: { at: number; text: string }) => counted.startsWith(text, at);
    const second = counted.lastIndexOf(flat);
    const across = "empty.\nCount the tickets.\nTwice.\nThen stop.";
    for (const text of [shelf, flat]) {
      const quotes = [
        { messageId: answer, at: second, text, comment: "Two low shelves" },
        { messageId: answer, at: counted.indexOf(across), text: across, comment: "" },
      ];
      expect(run(record, "message.send", { taskId, text: "", quotes }).receipt.error).toBeNull();
      const kept = record.snapshot(taskId).messages.at(-1)!.quotes!;
      expect(kept.map(({ at, text }) => [at, text])).toEqual([
        [second, flat],
        [counted.indexOf(across), across],
      ]);
      expect(kept.every(found)).toBe(true);
      // As it was sent, only the one with a space is there.
      expect(quotes.map(found)).toEqual([text === flat, true]);
    }
    // Neither passage reaches into the other's words, whatever stands at their edges.
    const edge = second + flat.length;
    for (const text of ["empty. Count", "empty.\n\nCount", "empty.\nCount the tickets. Twice."])
      expect(
        run(record, "message.send", {
          taskId,
          text: "",
          quotes: [{ messageId: answer, at: edge - "empty.".length, text, comment: "" }],
        }).events,
        text,
      ).toEqual([]);
  });

  it("#6971: a quote is counted with the tags its reply shows only where it says so", () => {
    const record = testRecord();
    const { taskId, answer } = answered(
      record,
      "Put <Button> beside <kbd>Save</kbd>.\n\n<p>Hi</p>\n\nThen Save",
    );
    const quote = (at: number, text: string, more: object = { tags: true }) => {
      const quotes = [{ messageId: answer, at, text, comment: "", ...more }];
      const { receipt } = run(record, "message.send", { taskId, quotes });
      if (receipt.error !== null) return receipt.error;
      return record.snapshot(taskId).messages.at(-1)?.quotes?.[0];
    };
    const refused = "That passage doesn't match the reply.";
    expect(quote(0, "Put <Button> beside Save.")).toMatchObject({ at: 0, tags: true });
    expect(quote(26, "<p>Hi</p>\nThen Save")).toMatchObject({ tags: true });
    expect(quote(4, "beside Save")).toBe(refused);
    expect(quote(20, "<kbd>Save")).toBe(refused);
    // As the iPhone, and an app from before, count them.
    expect(quote(4, "beside Save.\nThen Save", {})).not.toHaveProperty("tags");
    expect(quote(4, "beside Save", {})).toMatchObject({ at: 4, text: "beside Save" });
    expect(quote(13, "beside Save", {})).toBe(refused);
    expect(quote(13, "beside Save", { tags: "yes" })).toBe(refused);
  });

  it("#6971: a passage over a line break and a shown tag is recorded with the tag and a space", () => {
    const record = testRecord();
    const { taskId, answer } = answered(record, "Press <Save>\nbeside the shelf.");
    const send = (text: string, more: object) =>
      run(record, "message.send", {
        taskId,
        quotes: [{ messageId: answer, at: 6, text, comment: "", ...more }],
      });
    for (const text of ["<Save>\nbeside", "<Save> beside"]) {
      expect(send(text, { tags: true }).receipt.error).toBeNull();
      expect(record.snapshot(taskId).messages.at(-1)?.quotes).toMatchObject([
        { at: 6, text: "<Save> beside", tags: true },
      ]);
      expect(send(text, {}).events).toEqual([]);
    }
  });

  it("F-778 refuses a quoted command before it reaches the agent", () => {
    const record = testRecord();
    const { taskId, answer } = answered(record);
    run(record, "bot.commands.report", {
      botId: "bot-1",
      agent: "codex",
      subscription: "codex",
      commands: [{ name: "review", kind: "command", description: "Review changes" }],
    });
    const quotes = [{ messageId: answer, at: 0, text: "Done", comment: "" }];
    expect(run(record, "message.send", { taskId, text: "/review changes", quotes }).events).toEqual(
      [],
    );
    expect(
      run(record, "message.send", { taskId, text: "/notes/file", quotes }).receipt.error,
    ).toBeNull();
  });

  it("F-780 leaves a quoted message waiting unless the editor can restore its quotes", () => {
    const record = testRecord();
    const { taskId, answer } = answered(record);
    const quotes = [{ messageId: answer, at: 0, text: "Done", comment: "Keep it" }];
    const messageId = run(record, "message.send", { taskId, quotes }).receipt.made[0];
    expect(run(record, "queued.take-back", { messageId }).events).toEqual([]);
    expect(record.snapshot(taskId).messages.at(-1)?.quotes).toMatchObject(quotes);
    expect(
      run(record, "queued.take-back", { messageId, replyQuotes: true }).receipt.error,
    ).toBeNull();
    expect(record.snapshot(taskId).messages.at(-1)?.id).toBe(answer);
  });

  it("refuses a person's message, a different task, invalid places and overlong comments or lists", () => {
    const record = testRecord();
    const { taskId, asked, answer } = answered(record);
    const other = taskIdOf(createTask(record, "create-2"));
    const quote = { messageId: answer, at: 0, text: "Done", comment: "" };
    for (const quotes of [
      [{ ...quote, messageId: asked }],
      [{ ...quote, at: -1 }],
      [{ ...quote, at: 0.5 }],
      [{ ...quote, text: " " }],
      null,
    ]) {
      expect(run(record, "message.send", { taskId, text: "Keep", quotes }).events).toEqual([]);
    }
    const tooMany = Array(MAX_MESSAGE_QUOTES + 1).fill(quote);
    const tooLong = [{ ...quote, comment: "x".repeat(MAX_QUOTE_CHARS + 1) }];
    expect(run(record, "message.send", { taskId, quotes: tooMany }).receipt.error).toBe(
      QUOTE_TOO_MANY,
    );
    expect(run(record, "message.send", { taskId, quotes: tooLong }).receipt.error).toBe(
      QUOTE_COMMENT_TOO_LONG,
    );
    expect(
      run(record, "message.send", { taskId: other, text: "Keep", quotes: [quote] }).events,
    ).toEqual([]);
  });

  it("opens schema 50 and cuts long passages without splitting a character", () => {
    const path = recordPath();
    const before = testRecord(path);
    const text = "a".repeat(MAX_QUOTE_CHARS - 1) + "\u{1f600}";
    const { taskId, answer } = answered(before, text);
    before.close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_QUOTES} UPDATE meta SET value = '50' WHERE key = 'schema_version';`);
    db.close();
    const after = testRecord(path);
    expect(after.snapshot(taskId).messages[1]?.quotes).toBeUndefined();
    run(after, "message.send", {
      taskId,
      text: "",
      quotes: [{ messageId: answer, at: 0, text, comment: "" }],
    });
    expect(after.snapshot(taskId).messages.at(-1)?.quotes).toMatchObject([
      { text: "a".repeat(MAX_QUOTE_CHARS - 1), cut: true },
    ]);
  });
});

describe("a reply in a thread", () => {
  it("keeps the message it answers, its words and who wrote it, in the event, the snapshot and history", () => {
    const record = testRecord();
    const { taskId, turnId, asked, answer } = answered(record);
    run(record, "turn.end", { turnId, status: "finished" });
    const toAnswer = { messageId: answer, text: "Done", from: "Bot" };
    expect(reply(record, taskId, answer).events[0]).toMatchObject({
      kind: "message.sent",
      payload: { replyTo: toAnswer },
    });
    // The person's own message is written by no bot.
    reply(record, taskId, asked, "And this?");
    const messages = () => record.snapshot(taskId).messages;
    expect(messages().map((message) => message.replyTo)).toEqual([
      undefined,
      undefined,
      toAnswer,
      { messageId: asked, text: "Hello", from: null },
    ]);
    const history = record.readers()["task.history"]?.({ taskId, before: messages()[3]!.id });
    expect(history).toMatchObject({ value: { messages: [{}, {}, { replyTo: toAnswer }] } });
  });

  it("keeps it on a reply steered into the running turn, and cuts the words it keeps", () => {
    const record = testRecord();
    const long = "word ".repeat(REPLY_PREVIEW_CHARS);
    const { taskId, answer } = answered(record, long, true);
    const [sent] = reply(record, taskId, answer).events;
    expect(sent?.payload.status).toBe("steered");
    const kept = record.snapshot(taskId).messages.at(-1)?.replyTo;
    expect(kept?.text).toHaveLength(REPLY_PREVIEW_CHARS);
    expect(long.startsWith(kept!.text)).toBe(true);
  });

  it("names the bot that started its task on a reply to the task's brief, and no bot on the person's later message there", () => {
    const record = testRecord();
    const parent = taskIdOf(createTask(record));
    const turnId = String(sendMessage(record, parent, "send-1").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId });
    const startedBy = { botId: "bot-1", taskId: parent, turnId, tool: "start_task" };
    const started = run(record, "task.start", {
      botId: "bot-1",
      text: "Water the beds",
      startedBy,
    });
    const taskId = String(started.events[0]?.taskId);
    // The brief is kept in the person's place, with no `fromBot`.
    const brief = record.snapshot(taskId).messages[0]!;
    expect(brief).toMatchObject({ role: "person", fromBot: null, checkInId: null });
    const later = String(
      run(record, "message.send", { taskId, text: "Also the roses" }).events[0]?.payload.messageId,
    );
    expect(reply(record, taskId, brief.id).events[0]?.payload.replyTo).toEqual({
      messageId: brief.id,
      text: "Water the beds",
      from: "Bot",
    });
    expect(reply(record, taskId, later).events[0]?.payload.replyTo).toEqual({
      messageId: later,
      text: "Also the roses",
      from: null,
    });
  });

  it("names no bot on a reply to a routine's message, though the bot made the routine and its task", () => {
    const record = testRecord();
    const parent = taskIdOf(createTask(record));
    const schedule = { kind: "once", at: 5000 };
    const made = run(record, "checkin.schedule", {
      botId: "bot-1",
      taskId: parent,
      text: "Check the beds",
      target: "new-task",
      schedule,
    });
    expect(made.receipt.error).toBeNull();
    const checkInId = String((made.events[0]?.payload.checkIn as { id: string }).id);
    const fired = record.commit({
      id: "fire-1",
      kind: "checkin.fire",
      payload: { checkInId, slot: 5000 },
      at: 5000,
    });
    const sent = fired.events.find((event) => event.kind === "message.sent")!;
    const taskId = sent.taskId!;
    const routine = record.snapshot(taskId).messages[0]!;
    expect(routine).toMatchObject({ role: "person", fromBot: "bot-1", checkInId });
    expect(record.snapshot(taskId).task?.startedBy).toMatchObject({ botId: "bot-1" });
    expect(reply(record, taskId, routine.id).events[0]?.payload.replyTo).toEqual({
      messageId: routine.id,
      text: "Check the beds",
      from: null,
    });
  });

  it("is refused, and nothing is written, for a message of another task, one that does not exist or no id", () => {
    const record = testRecord();
    const { taskId } = answered(record);
    const other = taskIdOf(createTask(record, "create-2"));
    const elsewhere = String(sendMessage(record, other, "send-2").events[0]?.payload.messageId);
    for (const replyTo of [elsewhere, "nope", 7, null]) {
      const refused = reply(record, taskId, replyTo);
      expect(refused.receipt.error, String(replyTo)).toBe(NOT_IN_TASK);
      expect(refused.events).toEqual([]);
    }
    expect(record.snapshot(taskId).messages).toHaveLength(2);
  });
});

/**
 * A task the bot started for itself with `start_task`, written by today's writers into a record
 * taken back to before handoffs were kept, every event pruned, then opened at the current schema.
 * `before` runs on the old record first, `after` on its raw database before it is taken back.
 */
function startedBeforeHandoffs(
  before: (record: EngineRecord, taskId: string, brief: string) => void = () => {},
  after = "",
) {
  const path = recordPath();
  const old = testRecord(path);
  const parent = taskIdOf(createTask(old));
  const turnId = String(sendMessage(old, parent, "send-1").events[0]?.payload.startsTurn);
  run(old, "turn.begin", { turnId });
  const startedBy = { botId: "bot-1", taskId: parent, turnId, tool: "start_task" };
  const started = run(old, "task.start", { botId: "bot-1", text: "Water the beds", startedBy });
  const taskId = String(started.events[0]?.taskId);
  const brief = old.snapshot(taskId).messages[0]!.id;
  before(old, taskId, brief);
  expect(old.prune(3000 + EVENT_RETENTION_MS + 1)).toBeGreaterThan(0);
  old.close();
  const db = new DatabaseSync(path);
  db.exec(`${after} ${BEFORE_HANDOFFS} UPDATE meta SET value = '36' WHERE key = 'schema_version';`);
  db.close();
  const record = testRecord(path);
  onTestFinished(() => record.close());
  return { record, taskId, brief, messages: () => record.snapshot(taskId).messages };
}

describe("a reply to a started task's brief from before handoffs were kept", () => {
  it("names the bot from the exact task start that sent it, with every event pruned, and no bot on the person's later message", () => {
    let later = "";
    const { record, taskId, brief } = startedBeforeHandoffs((old, taskId) => {
      const sent = run(old, "message.send", { taskId, text: "Also the roses" });
      later = String(sent.events[0]?.payload.messageId);
    });
    expect(reply(record, taskId, brief).events[0]?.payload.replyTo).toEqual({
      messageId: brief,
      text: "Water the beds",
      from: "Bot",
    });
    expect(reply(record, taskId, later).events[0]?.payload.replyTo).toMatchObject({ from: null });
  });

  it("names no bot on the same words the person sent in the cancelled brief's place", () => {
    const { record, taskId, brief, messages } = startedBeforeHandoffs((old, taskId, brief) => {
      expect(run(old, "queued.cancel", { messageId: brief }).receipt.error).toBeNull();
      run(old, "message.send", { taskId, text: "Water the beds" });
    });
    const [again] = messages();
    expect(again?.text).toBe("Water the beds");
    expect(reply(record, taskId, again!.id).events[0]?.payload.replyTo).toMatchObject({
      from: null,
    });
    expect(reply(record, taskId, brief).receipt.error).toBe(NOT_IN_TASK);
  });

  it("names no bot when the task start's receipt kept no ids", () => {
    const { record, taskId, brief } = startedBeforeHandoffs(
      undefined,
      "UPDATE receipts SET made_json = '[]' WHERE kind = 'task.start';",
    );
    expect(reply(record, taskId, brief).events[0]?.payload.replyTo).toMatchObject({
      messageId: brief,
      from: null,
    });
  });
});

describe("the replies' migration", () => {
  it("adds the replies' references: a message sent before answers none, and one sent after keeps its own", () => {
    const path = recordPath();
    const before = testRecord(path);
    const { taskId, turnId, answer } = answered(before);
    run(before, "turn.end", { turnId, status: "finished" });
    before.close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_REPLIES} UPDATE meta SET value = '39' WHERE key = 'schema_version';`);
    db.close();
    const after = testRecord(path);
    expect(after.snapshot(taskId).messages.map((message) => message.replyTo)).toEqual([
      undefined,
      undefined,
    ]);
    reply(after, taskId, answer);
    expect(after.snapshot(taskId).messages.at(-1)?.replyTo).toEqual({
      messageId: answer,
      text: "Done",
      from: "Bot",
    });
    const raw = new DatabaseSync(path);
    onTestFinished(() => raw.close());
    expect(raw.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()).toEqual({
      value: String(SCHEMA_VERSION),
    });
  });
});

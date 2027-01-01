import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  EVENT_RETENTION_MS,
  FOLLOW_MAX_EVENTS,
  openRecord,
  RecordTooNewError,
  SCHEMA_VERSION,
} from "../src/index.ts";
import { saidAfter } from "../src/tasks/said-after.ts";
import {
  createTask,
  openTestRecord,
  recordPath,
  sendMessage,
  taskIdOf,
  testRecord,
} from "./helpers.ts";

const raw = (path: string, sql: string) => {
  const db = new DatabaseSync(path);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
};

describe("follow", () => {
  it("gives the events for a small gap", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    for (const id of ["a", "b", "c"]) sendMessage(record, taskId, id);
    const result = record.follow({ taskId, after: 1 });
    expect(result.mode === "events" && result.events.map((e) => e.sequence)).toEqual([2, 3, 4]);
  });

  it("gives a snapshot, with the sequence it is true at, for a gap too long or too large", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    for (let n = 0; n <= FOLLOW_MAX_EVENTS; n++) sendMessage(record, taskId, `send-${n}`);
    const long = record.follow({ taskId, after: 1 });
    expect(long.mode === "snapshot" && long.snapshot.sequence).toBe(FOLLOW_MAX_EVENTS + 2);
    expect(long.mode === "snapshot" && long.snapshot.messages).toHaveLength(FOLLOW_MAX_EVENTS + 1);

    const payload = { taskId, text: "x".repeat(1024 * 1024 + 1) };
    record.commit({ id: "big", kind: "message.send", payload, at: 3000 });
    const head = FOLLOW_MAX_EVENTS + 3;
    expect(record.follow({ taskId, after: head - 1 }).mode).toBe("snapshot");
    expect(record.follow({ taskId, after: head }).mode).toBe("events");
  });

  it("#5058: a commit and a snapshot prepare no more queries in a chat with many open cards", () => {
    const record = testRecord();
    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    onTestFinished(() => prepare.mockRestore());
    const taskId = taskIdOf(createTask(record));
    sendMessage(record, taskId, "send");
    const turnId = record.snapshot(taskId).turns[0]!.id;
    let at = 3000;
    const commit = (kind: string, payload: Record<string, unknown>) =>
      record.commit({ id: `${kind}-${++at}`, kind, payload: { turnId, ...payload }, at });
    commit("turn.begin", {});
    const card = { kind: "approval", prompt: "Run it?", options: [], status: "open" };
    const prepared = (cards: number) => {
      const open = () => record.snapshot(taskId, 100).requests.length;
      for (let n = open(); n < cards; n++)
        commit("turn.request", { requestId: `card-${at}`, ...card });
      commit("turn.message", { messageId: "reply", text: `${at}`, whole: false });
      prepare.mockClear();
      commit("turn.message", { messageId: "reply", text: `${at}`, whole: false });
      expect(open()).toBe(cards);
      return prepare.mock.calls.map(([sql]) => sql);
    };
    const one = prepared(1);
    expect(one.length).toBeGreaterThan(0);
    expect(prepared(20)).toEqual(one);
    // The largest, a turn's own, was prepared before.
    expect(one.filter((sql) => sql.includes("AS handoffs_json"))).toEqual([]);
  });
});

it("#8986: a big deletion's write-ahead file is cut again while the record stays open", () => {
  const path = recordPath();
  const record = testRecord(path);
  const text = "x".repeat(1024 * 1024);
  const taskId = taskIdOf(createTask(record));
  for (let n = 0; n < 20; n++)
    record.commit({
      id: `big-${n}`,
      kind: "message.send",
      payload: { taskId, text },
      at: 2000 + n,
    });
  record.commit({ id: "delete", kind: "task.delete", payload: { taskId }, at: 3000 });
  createTask(record, "after");
  expect(statSync(`${path}-wal`).size).toBeLessThanOrEqual(16 * 1024 * 1024);
});

it.each(["now", "before restart"])(
  "#9084: a bot purged %s loses only its chats and routines, across a stop mid-cleanup",
  (when) => {
    const path = recordPath();
    let record = testRecord(path);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    let at = 1000;
    const commit = (kind: string, payload: Record<string, unknown>) => {
      const result = record.commit({ id: String(++at), kind, payload, at });
      expect(result.receipt.error).toBeNull();
      return result.receipt.made[0]!;
    };
    const routine = (botId: string) =>
      commit("checkin.create", {
        botId,
        name: "Review",
        text: "Check totals.",
        target: "new-task",
        schedule: { kind: "cron", expression: "0 0 * * *", timeZone: "UTC" },
      });
    const botId = "bot-1";
    const deleted = commit("task.create", { botId });
    commit("task.delete", { taskId: deleted });
    const checkInId = routine(botId);
    const taskId = commit("task.create", { botId });
    for (let i = 0; i < 180; i++) commit("message.send", { taskId, text: "Old words" });
    db.exec("UPDATE turns SET status = 'finished'");
    commit("checkin.update", { checkInId, text: "New words" });
    commit("bot.settle", { botId, work: "remove", ok: true, entry: "old" });
    const events = () => db.prepare("SELECT * FROM events ORDER BY sequence").all();
    if (when === "now") {
      const removed = events();
      while (record.thin(at));
      expect(events()).toEqual(removed);
      expect(record.view((state) => state.bot(botId)?.removedEntry)).toBe("old");
    }

    db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
           VALUES ('other', 'Other', 'null', 'codex', 'full', 0, 'ready')`);
    const archived = commit("task.create", { botId: "other" });
    commit("task.archive", { taskId: archived });
    routine("other");
    commit("move.dropped", { botId: "other" });
    commit("bot.settle", { botId, work: "purge", ok: true });
    if (when === "before restart") {
      record.close();
      record = openTestRecord(path);
    }
    db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
           VALUES ('bot-1', 'New', 'null', 'codex', 'full', 0, 'ready')`);
    const fresh = commit("task.create", { botId });
    routine(botId);
    const before = events();
    const kept = before.filter((row) => {
      const payload = JSON.parse(String(row.payload_json));
      return (
        row.task_id !== taskId &&
        payload.checkIn?.id !== checkInId &&
        payload.checkInId !== checkInId
      );
    });
    expect(before.length - kept.length).toBeGreaterThanOrEqual(183);
    while (events().length === before.length) expect(record.thin(at)).toBe(true);
    expect(events().length).toBeGreaterThan(kept.length);
    record.close();
    record = openTestRecord(path);
    while (record.thin(at));
    expect(record.thin(at)).toBe(false);
    expect(events()).toEqual(kept);
    expect(kept.map((row) => row.kind)).toEqual(
      expect.arrayContaining(["task.deleted", "bot.purged"]),
    );
    expect(record.follow({ taskId, after: 1 })).toMatchObject({
      mode: "snapshot",
      snapshot: { messages: [] },
    });
    expect(record.follow({ taskId: fresh, after: 1 })).toMatchObject({
      mode: "events",
      events: [{ kind: "task.created" }],
    });
  },
);

it("#9084: every earlier purge is cleared in one pass over the record", () => {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.exec(
    `INSERT INTO receipts (command_id, kind, accepted_at, result_sequence, status)
     VALUES ('old', 'old', 1, 0, 'accepted')`,
  );
  const insert = db.prepare(
    `INSERT INTO events (event_id, command_id, task_id, kind, occurred_at, payload_json)
     VALUES (?, 'old', ?, ?, 1, ?)`,
  );
  let made = 0;
  const add = (taskId: string | null, kind: string, payload = "{}") =>
    insert.run(`old-${made++}`, taskId, kind, payload);
  // Each purge is further from the last than one look for them reaches.
  for (let bot = 0; bot < 5; bot++) {
    add(`gone-${bot}`, "task.created", JSON.stringify({ botId: `bot-${bot}` }));
    add(`gone-${bot}`, "message.sent");
    for (let i = 0; i < 150; i++) add(null, "device.seen");
    add(null, "bot.purged", JSON.stringify({ botId: `bot-${bot}` }));
  }
  const left = () =>
    db.prepare("SELECT count(*) AS n FROM events WHERE task_id LIKE 'gone-%'").get()!.n;
  let batches = 0;
  while (record.thin(1)) batches++;
  expect(left()).toBe(0);
  // Six looks, and about 770 events 32 at a time. A pass for each purge would take over 70.
  expect(batches).toBeLessThan(45);
  expect(db.prepare("SELECT count(*) AS n FROM meta WHERE key GLOB 'purge*'").get()!.n).toBe(1);
});

describe("thin", () => {
  const LATER = EVENT_RETENTION_MS + 10_000;
  /** A task with a run at work. */
  const working = (record: ReturnType<typeof testRecord>, name: string) => {
    const taskId = taskIdOf(createTask(record, `make-${name}`));
    sendMessage(record, taskId, `send-${name}`);
    const turnId = record.snapshot(taskId).turns[0]!.id;
    record.commit({ id: `begin-${name}`, kind: "turn.begin", payload: { turnId }, at: 2001 });
    const piece = (text: string, at: number, whole = false) => ({
      id: `${name}-${at}`,
      kind: "turn.message",
      at,
      payload: { turnId, messageId: `reply-${name}`, text, whole },
    });
    return { taskId, turnId, piece };
  };
  const all = (record: ReturnType<typeof testRecord>, now = LATER) => {
    while (record.thin(now));
  };
  const texts = (record: ReturnType<typeof testRecord>, taskId: string) =>
    record
      .eventsAfter(0, { taskId })
      .filter((event) => event.kind === "bot.message")
      .map((event) => event.payload.text);

  it("#8298: only the pieces between a reply's first and its last go, over a restart, and only once a day old", () => {
    const path = recordPath();
    const record = testRecord(path);
    const { taskId, turnId, piece } = working(record, "a");
    for (const detail of ["Looking", "Looking around"]) {
      const step = { turnId, itemId: "thought", kind: "thinking", title: "Thinking" };
      const payload = { ...step, status: "running", detail };
      record.commit({ id: detail, kind: "turn.item", payload, at: 2001 });
    }
    for (let n = 1; n <= 150; n++) record.commit(piece("x".repeat(n), 2001 + n));
    const receipt = record.commit(piece("xx", 2003)).receipt;
    const before = record.eventsAfter(0);
    const chat = record.snapshot(taskId);
    expect(record.thin(2005 + EVENT_RETENTION_MS)).toBe(true);
    expect(texts(record, taskId)).toHaveLength(149);
    expect(record.thin(2005 + EVENT_RETENTION_MS)).toBe(false);
    expect(record.thin(LATER)).toBe(true);
    record.close();

    const again = openRecord(path);
    onTestFinished(() => again.close());
    all(again);
    // The last piece met before the restart and the first after it stay too.
    const kept = new Set(texts(again, taskId));
    expect(kept.size).toBe(4);
    expect(kept).toContain("x");
    expect(kept).toContain("x".repeat(150));
    expect(again.eventsAfter(0)).toEqual(
      before.filter((e) => e.kind !== "bot.message" || kept.has(String(e.payload.text))),
    );
    expect({ ...again.snapshot(taskId), task: null }).toEqual({ ...chat, task: null });
    expect(again.commit(piece("xx", 2003))).toMatchObject({ committed: false, receipt });
  });

  it("#8984: a day-old thought keeps its first piece and its whole text, one at work its last, and the chat reads the same", () => {
    const record = testRecord();
    const { taskId, turnId } = working(record, "a");
    let n = 0;
    const item = (itemId: string, kind: string, status: string, detail: string) => {
      const payload = { turnId, itemId, kind, title: "Step", status, detail };
      record.commit({ id: `item-${++n}`, kind: "turn.item", payload, at: 2001 + n });
    };
    item("command", "command", "running", "one");
    for (const detail of ["I", "I look", "I look around"]) {
      item("thought", "thinking", "running", detail);
      item("command", "command", "running", detail);
      item("open", "thinking", "running", detail);
    }
    item("thought", "thinking", "completed", "I look around.");
    const chat = record.snapshot(taskId);
    const details = (itemId: string) =>
      record
        .eventsAfter(0, { taskId })
        .filter((event) => event.payload.itemId === itemId)
        .map((event) => event.payload.detail);
    all(record, 2000 + EVENT_RETENTION_MS);
    expect(details("thought")).toHaveLength(4);
    all(record);
    expect(details("thought")).toEqual(["I", "I look around."]);
    expect(details("open")).toEqual(["I", "I look around"]);
    expect(details("command")).toEqual(["one", "I", "I look", "I look around"]);
    expect(record.snapshot(taskId)).toEqual(chat);
  });

  it("#8984: a call an agent named thinking keeps its input, which comes only once, in a piece in between", () => {
    const record = testRecord();
    const { taskId, turnId } = working(record, "a");
    const pieces = [{}, { input: { question: "Tides?" } }, {}, {}];
    pieces.forEach((more, n) => {
      const status = n === 3 ? "completed" : "running";
      const payload = { turnId, itemId: "call", kind: "thinking", title: "Ask", status, ...more };
      record.commit({ id: `item-${n}`, kind: "turn.item", payload, at: 2001 + n });
    });
    all(record);
    const inputs = record
      .eventsAfter(0, { taskId })
      .filter((event) => event.payload.itemId === "call")
      .map((event) => event.payload.input);
    expect(inputs).toEqual([undefined, { question: "Tides?" }, undefined]);
  });

  it("#8984: a record an earlier engine went through, which passed over thoughts, is gone through once more", () => {
    const path = recordPath();
    const record = testRecord(path);
    const { taskId, turnId } = working(record, "a");
    ["I", "I look", "I look around", "I look around."].forEach((detail, n) => {
      const status = n === 3 ? "completed" : "running";
      const payload = {
        turnId,
        itemId: "thought",
        kind: "thinking",
        title: "Step",
        status,
        detail,
      };
      record.commit({ id: `item-${n}`, kind: "turn.item", payload, at: 2001 + n });
    });
    const db = new DatabaseSync(path);
    db.exec("INSERT INTO meta (key, value) VALUES ('events_thinned_through', '1000')");
    db.close();
    all(record);
    const thoughts = record
      .eventsAfter(0, { taskId })
      .filter((event) => event.payload.itemId === "thought");
    expect(thoughts.map((event) => event.payload.detail)).toEqual(["I", "I look around."]);
  });

  it("#8298: a device that had some of the reply reads on, and one in another chat loses nothing", () => {
    const record = testRecord();
    const [a, b] = [working(record, "a"), working(record, "b")];
    record.commit(b.piece("One", 2002));
    record.commit(b.piece("One more", 2003));
    const seen = record.sequence;
    for (const [i, text] of ["Two", "Two more", "Two more words"].entries())
      record.commit(a.piece(text, 2010 + i, i === 2));
    record.commit(b.piece("One more time", 2020));
    record.commit(b.piece("One more time, all", 2021, true));
    all(record);
    const back = record.follow({ taskId: b.taskId, after: seen });
    expect(back.mode === "events" && back.events.map((event) => event.payload.text)).toEqual([
      "One more time, all",
    ]);
    expect(record.follow({ taskId: a.taskId, after: seen }).mode).toBe("events");
  });

  it("#8298: a reply cut by a crash, in the middle of a character too, still counts as said", () => {
    const path = recordPath();
    const record = testRecord(path);
    const { taskId, piece } = working(record, "a");
    record.commit(piece("One", 2002));
    const seen = record.sequence;
    record.commit(piece("One more", 2003));
    record.commit(piece("One more \ud83d", 2004));
    record.close();
    const again = openRecord(path);
    onTestFinished(() => again.close());
    again.commit({ id: "recover", kind: "turns.recover", payload: {}, at: 3000 });
    all(again);
    expect(texts(again, taskId)).toHaveLength(2);
    expect(again.snapshot(taskId).messages.at(-1)!.text).toContain("One more ");
    expect(again.view((state) => state.newsAfter(taskId, seen))).toBe(true);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    expect(saidAfter(db, seen, { taskId })).toBe(true);
  });

  it("#8298: an event dated by a clock that was years ahead doesn't hold up the ones after it", () => {
    const record = testRecord();
    const { taskId, piece } = working(record, "a");
    record.commit({ ...piece("One", 2002), id: "first" });
    createTask(record, "ahead", Date.UTC(2099, 0));
    for (const [i, text] of ["One more", "One more time"].entries())
      record.commit(piece(text, 2003 + i));
    all(record);
    expect(texts(record, taskId)).toEqual(["One", "One more time"]);
  });

  it("#8298: a piece dated years ahead stays, and so does the last piece of a reply whose id only looks like another's", () => {
    const record = testRecord();
    const { taskId, piece } = working(record, "a");
    const say = (reply: string, text: string, at: number) => {
      const said = piece(text, at);
      record.commit({ ...said, payload: { ...said.payload, messageId: reply } });
    };
    say("m\ufffd\ufffd\ufffd", "a", 2002);
    say("m\ufffd\ufffd\ufffd", "ab", 2003);
    say("m\ud83d", "c", 2004);
    say("m\ud83d", "cd", Date.UTC(2099, 0));
    say("m\ud83d", "cde", 2005);
    say("m\ud83d", "cdef", 2006);
    all(record);
    expect(texts(record, taskId)).toEqual(["a", "ab", "c", "cd", "cdef"]);
  });
});

describe("prune", () => {
  it("removes old events, keeps recent ones and what a state row still needs", () => {
    const path = recordPath();
    const record = testRecord(path);
    const day = EVENT_RETENTION_MS;
    const taskId = taskIdOf(createTask(record, "create-1", 1000)); // 1
    sendMessage(record, taskId, "send-1", 1000); // 2
    const other = taskIdOf(createTask(record, "create-2", 1000)); // 3
    sendMessage(record, other, "send-2", 1000); // 4
    sendMessage(record, taskId, "send-3", 1000); // 5
    sendMessage(record, taskId, "send-4", 1000 + day); // 6
    // As if the other task's row had not yet taken in its message.
    raw(path, `UPDATE tasks SET last_sequence = 3 WHERE id = '${other}'`);

    expect(record.prune(1000 + day + 1)).toBe(3);
    expect(record.eventsAfter(0).map((e) => e.sequence)).toEqual([4, 5, 6]);
    expect(record.follow({ taskId, after: 2 }).mode).toBe("snapshot");
    expect(record.follow({ taskId, after: 3 }).mode).toBe("events");
    expect(record.snapshot(taskId).messages.map((m) => m.ordinal)).toEqual([1, 2, 3]);

    raw(path, `UPDATE tasks SET last_sequence = 4 WHERE id = '${other}'`);
    expect(record.prune(1000 + day + 1)).toBe(2);
    expect(record.eventsAfter(0).map((e) => e.sequence)).toEqual([6]);
    // Receipts stay, so a command already decided is still not decided again.
    expect(sendMessage(record, taskId, "send-1", 9000).committed).toBe(false);
  });

  it("refuses a database written by a newer schema and leaves it as it was", () => {
    const path = recordPath();
    testRecord(path).close();
    const newer = SCHEMA_VERSION + 1;
    raw(path, `UPDATE meta SET value = '${newer}' WHERE key = 'schema_version'`);
    expect(() => openRecord(path)).toThrow(RecordTooNewError);
    const db = new DatabaseSync(path, { readOnly: true });
    expect(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value).toBe(
      String(newer),
    );
    db.close();
  });
});

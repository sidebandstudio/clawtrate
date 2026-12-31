import { DatabaseSync, StatementSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import { ENGINE_PROTOCOL, EngineRecord } from "../src/index.ts";
import { shellTasks, type ShellTaskList } from "../src/tasks/state.ts";
import type { From } from "../src/turns/speaker.ts";
import {
  addDevice,
  addPerson,
  createTask,
  recordPath,
  sendMessage,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
import { connect, owner, serve, type Frame, type Peer } from "./socket.ts";

const follow = { t: "follow", stream: "shell" };

async function tasks(peer: Peer) {
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "shell") return JSON.stringify(frame.tasks);
  }
}

it("#8300: changing chats sends the same ordered rows as a full read to the owner, a member and an unmarked device", async () => {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, model, model_subscription, subscription, permissions, created_at, status)
      VALUES ('other', 'Other', 'null', 'opencode', 'test/model', 'opencode', 'opencode', 'full', 0, 'ready')`);
  addPerson(db, "sam");
  addPerson(db, "kit");
  const member = addDevice(record, db, "sam", ["read", "operate"]);
  const unmarked = addDevice(record, db, null, ["read"]);
  let n = 0;
  const send = (kind: string, payload: Frame, from?: From) => {
    const result = record.commit({
      id: `c-${++n}`,
      at: 1000 + Math.floor(n / 8),
      kind,
      payload,
      ...(from && { from }),
    });
    expect(result.receipt.error, kind).toBeNull();
    expect(result.events.length, kind).toBeGreaterThan(0);
    return result.events;
  };
  const people: From[] = [
    { owner: true, allowed: "owner" },
    { owner: false, person: "sam", allowed: "operate" },
    { owner: false, person: "kit", allowed: "operate" },
  ];
  const chats = Array.from({ length: 36 }, (_, i) => {
    const from = people[i % people.length]!;
    const botId = i % 4 === 0 ? "other" : "bot-1";
    const taskId = send("task.create", { botId, title: `Chat ${i}` }, from)[0]!.taskId!;
    const turnId = send("message.send", { taskId, text: `Line ${i}` }, from)[0]!.payload.startsTurn;
    send("turn.begin", { turnId, canSteer: false });
    send("turn.end", { turnId, status: "finished" });
    return { taskId, from };
  });

  const { port } = await serve(record);
  const peers = [await owner(port)];
  for (const credential of [member, unmarked]) {
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect((await peer.next()).t).toBe("welcome");
    peers.push(peer);
  }
  const read = record.shell.bind(record);
  // Following again with no previous list runs the original full query, including its SQL sort.
  const whole = async () => {
    const spy = vi
      .spyOn(record, "shell")
      .mockImplementation((at, computer, apps, widgets, teams) =>
        read(at, computer, apps, widgets, teams),
      );
    for (const peer of peers) peer.send(follow);
    const rows = await Promise.all(peers.map(tasks));
    spy.mockRestore();
    return rows;
  };
  const compare = async () => {
    const rows = await Promise.all(peers.map(tasks));
    expect(rows).toEqual(await whole());
    return rows;
  };
  for (const peer of peers) peer.send(follow);
  const initial = await compare();
  expect(new Set(initial).size).toBe(3);
  expect(initial[0]).toContain("Chat 0");
  expect(initial[2]).not.toContain("Chat 0");

  let seed = 8300;
  const pick = (count: number) => (seed = (seed * 16807) % 2147483647) % count;
  for (let i = 0; i < 90; i++) {
    const { taskId, from } = chats[pick(chats.length)]!;
    const chat = record.view((state) => state.task(taskId))!;
    if (chat.archivedAt !== null) send("task.restore", { taskId });
    else
      switch (pick(6)) {
        case 0:
          send("task.rename", { taskId, title: `Renamed ${i}` }, from);
          break;
        case 1:
          send("task.pin", { taskId, pinned: !chat.pinned }, from);
          break;
        case 2:
          send("task.mark", { taskId, unread: true }, from);
          break;
        case 3:
          send("task.archive", { taskId }, from);
          break;
        case 4:
          send("task.model.set", { taskId, model: `test/model-${i}` });
          break;
        default: {
          const turnId = send("message.send", { taskId, text: `Question ${i}` }, from)[0]!.payload
            .startsTurn;
          send("turn.begin", { turnId, canSteer: false });
          send("turn.request", {
            turnId,
            requestId: "ask",
            kind: "question",
            prompt: "When?",
            options: [],
            status: "open",
          });
          await compare();
          send("turn.end", { turnId, status: "finished" });
          await compare();
          send("task.archive", { taskId, stop: true });
        }
      }
    await compare();
  }
  const [made] = send(
    "checkin.create",
    {
      botId: "bot-1",
      name: "Plants",
      text: "Water them.",
      schedule: { kind: "every", ms: 3_600_000, anchor: 1000 },
      target: "new-task",
    },
    people[0],
  );
  const checkInId = (made!.payload.checkIn as Frame).id;
  for (let i = 0; i < 2; i++) {
    const run = send("checkin.run", { checkInId }, people[0]);
    const turnId = run.find((event) => event.kind === "message.sent")!.payload.startsTurn;
    send("turn.begin", { turnId, canSteer: false });
    send("turn.message", { turnId, messageId: `reply-${i}`, text: "Done.", whole: true });
    await compare();
    send("turn.end", { turnId, status: "finished" });
    const [rows] = await compare();
    expect(rows!.match(/"routineRun"/g)).toHaveLength(1);
  }
  send("person.remove", { personId: "kit" });
  await compare();
  send("bot.settle", { botId: "other", work: "remove", ok: true, entry: "other-1" });
  await compare();
  send("bot.settle", { botId: "other", work: "purge", ok: true });
  await compare();
});

it("#8300: a rename reads one task row even with 1500 chats", () => {
  const path = recordPath();
  testRecord(path).close();
  const db = new DatabaseSync(path);
  const record = new EngineRecord(db, {});
  onTestFinished(() => record.close());
  const taskId = taskIdOf(createTask(record));
  db.exec(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<1499)
      INSERT INTO tasks (id,bot_id,title,status,created_at,updated_at,last_sequence)
      SELECT 'task-'||n,'bot-1','Chat','idle',n,n,0 FROM ids`);
  const list: ShellTaskList = {};
  expect(shellTasks(db, false, list)).toHaveLength(1500);
  record.commit({
    id: "rename",
    at: 2000,
    kind: "task.rename",
    payload: { taskId, title: "Renamed" },
  });
  const all = vi.spyOn(StatementSync.prototype, "all");
  try {
    expect(shellTasks(db, false, list)).toHaveLength(1500);
    const rows = all.mock.contexts.flatMap((statement, i) =>
      (statement as StatementSync).sourceSQL.includes("AS last_message_at")
        ? (all.mock.results[i]!.value as unknown[])
        : [],
    );
    expect(rows).toMatchObject([{ id: taskId, title: "Renamed" }]);
  } finally {
    all.mockRestore();
  }
});

it("#8579: each step of a run reads one task row, and lists the same as a full read", () => {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const chats = Array.from({ length: 30 }, (_, i) => taskIdOf(createTask(record, `create-${i}`)));
  const taskId = chats[7]!;
  const list = (kept?: ShellTaskList) =>
    record.shell(0, false, false, false, undefined, kept).tasks;
  expect(list(record.taskList)).toHaveLength(30);
  let n = 0;
  const step = (kind: string, payload: Frame, made = kind) => {
    const { events } = record.commit({ id: `run-${++n}`, at: 2000 + n, kind, payload });
    expect(events.map((event) => event.kind)).toContain(made);
    const all = vi.spyOn(StatementSync.prototype, "all");
    let listed;
    let read;
    try {
      listed = list(record.taskList);
      read = all.mock.contexts.flatMap((statement, i) =>
        (statement as StatementSync).sourceSQL.includes("AS last_message_at")
          ? (all.mock.results[i]!.value as { id: string }[]).map((row) => row.id)
          : [],
      );
    } finally {
      all.mockRestore();
    }
    expect(read, made).toEqual([taskId]);
    expect(listed, made).toEqual(list());
    return events[0]!.payload;
  };
  const say = { taskId, text: "Pack for the trip" };
  const turnId = step("message.send", say, "message.sent").startsTurn;
  step("turn.begin", { turnId, canSteer: true }, "turn.began");
  step("turn.hand", { turnId, told: [] }, "turn.handed");
  step("turn.message", { turnId, messageId: "note", text: "Looking.", whole: true }, "bot.message");
  step("turn.progress", { turnId, messageIds: ["note"], progress: true }, "message.progress");
  const { messageId } = step("message.send", { ...say, queue: true }, "message.sent");
  step("queued.send-now", { messageId }, "message.steered");
  step("message.hand", { messageId }, "message.handed");
  step("turn.stop", { turnId }, "turn.stopping");
  step("turn.end", { turnId, status: "stopped" }, "turn.ended");
});

it("#8987: a file put, taken off, kept or handed over reads one task row, and lists the same as a full read", () => {
  const record = testRecord();
  const chats = Array.from({ length: 30 }, (_, i) => taskIdOf(createTask(record, `create-${i}`)));
  const taskId = chats[7]!;
  const list = (kept?: ShellTaskList) =>
    record.shell(0, false, false, false, undefined, kept).tasks;
  list(record.taskList);
  let n = 0;
  const step = (kind: string, payload: Frame, made: string) => {
    const { events } = record.commit({ id: `file-${++n}`, at: 2000 + n, kind, payload });
    expect(events.map((event) => event.kind)).toEqual([made]);
    const all = vi.spyOn(StatementSync.prototype, "all");
    let listed;
    let read;
    try {
      listed = list(record.taskList);
      read = all.mock.contexts.flatMap((statement, i) =>
        (statement as StatementSync).sourceSQL.includes("AS last_message_at")
          ? (all.mock.results[i]!.value as { id: string }[]).map((row) => row.id)
          : [],
      );
    } finally {
      all.mockRestore();
    }
    expect(read, made).toEqual([taskId]);
    expect(listed, made).toEqual(list());
    return events[0]!.payload.file as { id: string };
  };
  const file = { taskId, name: "trip.png", type: "image/png", size: 3, hash: "a".repeat(64) };
  const { id } = step("file.put", file, "file.put");
  step("file.keep", { taskId, fileIds: [id] }, "files.kept");
  step("file.drop", { fileId: id }, "file.dropped");
  step("file.send", { ...file, caption: "The map" }, "file.sent");
});

it("#8300: chats that begin anew at a start, and a Mac to use, are read again in full", () => {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const taskId = taskIdOf(createTask(record));
  sendMessage(record, taskId, "said");
  db.exec(`UPDATE messages SET source = 'openclaw:1';
    UPDATE tasks SET source = 'openclaw:1', agent_session_id = 'prior', can_use_mac = 1`);
  const listed = (computer = false) =>
    record.shell(0, computer, false, false, undefined, record.taskList).tasks;
  expect(listed()).toMatchObject([{ agentSessionId: "prior" }]);
  record.beginAnew();
  createTask(record, "create-2");
  expect(listed()[0]).toMatchObject({ id: taskId, agentSessionId: null });
  createTask(record, "create-3");
  expect(listed(true)[0]).toMatchObject({ id: taskId, mayUseMac: true });
});

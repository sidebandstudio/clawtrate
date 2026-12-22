// How many tasks one message can lead to, however deep (#4407): each bot's message keeps the first
// message its work came from, and the record counts the tasks that one has started. Against the
// record and a socket; no agent runs.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import type { EngineRecord } from "../src/index.ts";
import { MAX_TASKS_PER_TURN } from "../src/tools/tool.ts";
import { MAX_TASKS_PER_MESSAGE } from "../src/turns/first-message.ts";
import { BEFORE_FIRST_MESSAGES, recordPath, testRecord } from "./helpers.ts";
import { owner, serve, type Frame, type Peer } from "./socket.ts";

const FULL = "This message has already started 30 tasks. Ask again to start more.";

type At = { botId: string; taskId: string; turnId: string };
type Tool = "start_task" | "message_bot";

/** A record with two ready bots, Ada and Bo, whose turns run as the test says. */
function bots() {
  const path = recordPath();
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  onTestFinished(() => record.close());
  const raw = (run: (db: DatabaseSync) => void) => {
    const db = new DatabaseSync(path);
    run(db);
    db.close();
  };
  raw((db) => {
    for (const id of ["ada", "bo"]) {
      db.prepare(
        `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
         VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready')`,
      ).run(id, id);
    }
  });
  let at = 1000;
  const tried = (kind: string, payload: Frame) =>
    record.commit({ id: randomUUID(), kind, payload, at: ++at });
  const commit = (kind: string, payload: Frame) => {
    const result = tried(kind, payload);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  /** The task's newest turn, or the one named, begun: it takes what a person sends into it. */
  const begin = (
    botId: string,
    taskId: string,
    turnId = String(record.snapshot(taskId).turns.at(-1)?.id),
  ): At => {
    commit("turn.begin", { turnId, canSteer: true });
    return { botId, taskId, turnId };
  };
  const newTask = (botId = "ada") => String(commit("task.create", { botId }).events[0]?.taskId);
  /** The person's message to a task, whose turn runs. */
  const says = (taskId: string, text = "Hello", botId = "ada"): At => {
    commit("message.send", { taskId, text });
    return begin(botId, taskId);
  };
  const startOf = (from: At, tool: Tool, more: Frame = {}) => ({
    botId: tool === "message_bot" ? (from.botId === "ada" ? "bo" : "ada") : from.botId,
    text: "Look into it",
    startedBy: { ...from, tool },
    ...more,
  });
  /** A task the turn `from` starts, its first turn waiting. */
  const starts = (from: At, tool: Tool = "start_task", more: Frame = {}) => {
    const payload = startOf(from, tool, more);
    return {
      botId: payload.botId,
      taskId: String(commit("task.start", payload).events[0]?.taskId),
    };
  };
  const refusal = (from: At, tool: Tool = "start_task", more: Frame = {}) =>
    tried("task.start", startOf(from, tool, more)).receipt.error;
  const ends = ({ turnId }: At, reply?: string) => {
    if (reply !== undefined) {
      commit("turn.message", { turnId, messageId: randomUUID(), text: reply, whole: true });
    }
    return commit("turn.end", { turnId, status: "finished" });
  };
  /** Starts tasks from `from` until its message has started `total`. */
  const fill = (from: At, total = MAX_TASKS_PER_MESSAGE) => {
    while (started(from) < total) starts(from);
  };
  const started = ({ taskId, turnId }: At) =>
    record.view((state) => {
      const { messageId } = state.turn(turnId)!;
      return state.tasksStarted(state.firstMessage({ taskId, messageId }, [turnId]));
    });
  /** A question the running turn asks. */
  const asks = ({ turnId }: At) =>
    commit("turn.request", {
      turnId,
      requestId: "q1",
      kind: "question",
      prompt: "Shall I start more?",
      options: [],
      status: "open",
    });
  const answers = ({ turnId }: At) =>
    commit("request.answer", { turnId, requestId: "q1", answer: { text: "Yes" } });
  /** The turns that wait to run, oldest first. */
  const waiting = (): At[] => {
    let rows: At[] = [];
    raw((db) => {
      rows = db
        .prepare(
          `SELECT tasks.bot_id AS botId, turns.task_id AS taskId, turns.id AS turnId FROM turns
             JOIN tasks ON tasks.id = turns.task_id
           WHERE turns.status = 'queued' ORDER BY turns.rowid`,
        )
        .all() as unknown as At[];
    });
    return rows;
  };
  return {
    path,
    raw,
    record: () => record,
    commit,
    begin,
    newTask,
    says,
    starts,
    refusal,
    ends,
    fill,
    started,
    asks,
    answers,
    waiting,
    reopen: (change?: (db: DatabaseSync) => void) => {
      record.close();
      if (change) raw(change);
      record = testRecord(path, { newId: randomUUID });
    },
  };
}

describe("#4407: one message leads to at most 30 tasks", () => {
  it("#4407: the 31st is refused at every depth, by either tool, and what runs already goes on", () => {
    const e = bots();
    const first = e.says(e.newTask());
    const second = e.starts(first, "message_bot");
    const bo = e.begin(second.botId, second.taskId);
    const third = e.starts(bo);
    const deep = e.begin(third.botId, third.taskId);
    // Started from every depth, all of them count for the person's one message.
    for (const from of [first, bo, deep]) e.starts(from);
    e.fill(first, MAX_TASKS_PER_MESSAGE - 1);
    expect([first, bo, deep].map(e.started)).toEqual([29, 29, 29]);
    const last = e.starts(deep, "message_bot");
    for (const from of [first, bo, deep]) {
      expect(e.refusal(from, "start_task")).toBe(FULL);
      expect(e.refusal(from, "message_bot")).toBe(FULL);
    }
    expect(e.refusal(first, "start_task", { handoff: "here" })).toBe(FULL);
    expect(e.refusal(first, "start_task", { handoff: "task" })).toBe(FULL);
    e.ends(e.begin(last.botId, last.taskId), "Done.");
    expect(e.record().snapshot(last.taskId).turns[0]?.status).toBe("finished");
  });

  it("#4407: the count holds after the engine starts again, and once the message's task is deleted", () => {
    const e = bots();
    const first = e.says(e.newTask());
    const { botId, taskId } = e.starts(first, "message_bot");
    const bo = e.begin(botId, taskId);
    e.fill(first);
    e.reopen();
    expect(e.refusal(first)).toBe(FULL);
    expect(e.refusal(bo)).toBe(FULL);
    e.ends(first);
    e.commit("task.delete", { taskId: first.taskId });
    expect(e.refusal(bo)).toBe(FULL);
  });

  it("#4407: deleting a task it started makes no room for another", () => {
    const e = bots();
    const first = e.says(e.newTask());
    const gone = e.starts(first);
    e.fill(first);
    e.ends(e.begin(gone.botId, gone.taskId), "Done.");
    e.commit("task.delete", { taskId: gone.taskId });
    expect(e.refusal(first)).toBe(FULL);
  });

  it("#4407: two bots that keep asking each other start 30 tasks in all, and the person's next message starts from zero", () => {
    const e = bots();
    const chat = e.newTask();
    const run = (at: At) => {
      const said: (string | null)[] = [];
      for (let n = 0; n < MAX_TASKS_PER_TURN; n++) {
        said.push(e.refusal(at, "message_bot", { replyBack: true }));
      }
      // Its words go back to the task that asked, and start a turn there.
      e.ends(at, "And what about the next one?");
      return said;
    };
    const said = run(e.says(chat));
    const started = () => said.filter((each) => each === null).length;
    let answered = 0;
    for (let next = e.waiting()[0]; next !== undefined; next = e.waiting()[0]) {
      if (next.taskId === chat) answered += 1;
      said.push(...run(e.begin(next.botId, next.taskId, next.turnId)));
      if (started() > MAX_TASKS_PER_MESSAGE) break;
    }
    expect(started()).toBe(MAX_TASKS_PER_MESSAGE);
    expect(answered).toBe(MAX_TASKS_PER_TURN);
    expect(said).toContain(FULL);

    const next = e.says(chat, "Go on, start more");
    expect(e.started(next)).toBe(0);
    expect(e.refusal(next, "message_bot")).toBeNull();
    expect(e.started(next)).toBe(1);
  });

  it("#4407: each run of a routine starts from zero, and what a run starts counts for that run", () => {
    const e = bots();
    const taskId = e.newTask();
    const schedule = { kind: "cron", expression: "0 8 * * *", timeZone: "UTC" };
    const first = e.says(taskId);
    e.fill(first);
    // Made by the bot at its message's limit: setting one up starts no task.
    const [checkInId] = e.commit("checkin.schedule", {
      botId: "ada",
      taskId,
      name: "Morning",
      text: "Plan the day",
      schedule,
    }).receipt.made;
    e.ends(first);
    for (let n = 0; n < 2; n++) {
      const ran = e.commit("checkin.run", { checkInId }).events;
      const run = e.begin(
        "ada",
        String(ran.find((event) => event.kind === "message.sent")?.taskId),
      );
      expect(e.started(run)).toBe(0);
      const asked = e.starts(run, "message_bot");
      e.fill(run);
      expect(e.refusal(run)).toBe(FULL);
      expect(e.refusal(e.begin(asked.botId, asked.taskId))).toBe(FULL);
      e.ends(run);
    }
  });

  it("#4407: a message to a task it started is sent at the limit, and that task's work counts for the same message", () => {
    const e = bots();
    const first = e.says(e.newTask());
    const own = e.starts(first);
    e.ends(e.begin(own.botId, own.taskId), "Done.");
    e.fill(first, MAX_TASKS_PER_MESSAGE - 1);
    const from = { taskId: first.taskId, turnId: first.turnId };
    const write = { botId: "ada", taskId: own.taskId, text: "Now the next part", from };
    e.commit("task.write", write);
    const more = e.begin(own.botId, own.taskId);
    expect(e.started(more)).toBe(29);
    e.starts(more);
    expect(e.refusal(first)).toBe(FULL);
    expect(e.commit("task.write", write).receipt.error).toBeNull();
  });
});

describe("#4407: which message a task counts for", () => {
  it("#4407: tasks started after the person writes into the run count for that message, once its agent has it", () => {
    const e = bots();
    const first = e.says(e.newTask());
    e.fill(first);
    const sent = e.commit("message.send", { taskId: first.taskId, text: "Start some more" });
    const messageId = sent.receipt.made[0]!;
    // Not given yet: the run knows only the first message.
    expect(e.refusal(first)).toBe(FULL);
    e.commit("message.hand", { messageId });
    expect(e.started(first)).toBe(0);
    const { botId, taskId } = e.starts(first, "message_bot");
    const bo = e.begin(botId, taskId);
    e.fill(first);
    expect(e.refusal(first)).toBe(FULL);
    expect(e.refusal(bo)).toBe(FULL);
  });

  it("#4407: a yes to a bot's question makes no room, in the run that asked or after it ended", () => {
    const e = bots();
    // Answered while the run waits, which goes on with it.
    const during = e.says(e.newTask());
    e.fill(during);
    e.asks(during);
    e.answers(during);
    expect(e.refusal(during)).toBe(FULL);
    // The run ended before it took the answer, which then starts one of its own.
    e.ends(during);
    e.commit("request.forward", { turnId: during.turnId, requestId: "q1" });
    expect(e.refusal(e.begin("ada", during.taskId))).toBe(FULL);

    // Answered once the run is over.
    const after = e.says(e.newTask());
    e.fill(after);
    e.asks(after);
    e.ends(after);
    e.answers(after);
    expect(e.refusal(e.begin("ada", after.taskId))).toBe(FULL);
  });

  it("#4407: what the person writes in the task a bot was asked in makes no room where the reply goes", () => {
    const e = bots();
    const first = e.says(e.newTask());
    const { botId, taskId } = e.starts(first, "message_bot", { replyBack: true });
    const bo = e.begin(botId, taskId);
    e.fill(first);
    e.ends(first);
    const sent = e.commit("message.send", { taskId, text: "Take your time" });
    e.commit("message.hand", { messageId: sent.receipt.made[0]! });
    e.ends(bo, "Here it is.");
    expect(e.refusal(e.begin("ada", first.taskId))).toBe(FULL);
  });

  it("#4407: a reply that comes back late, with no turn of its own, counts for the message it joins", () => {
    const e = bots();
    const first = e.says(e.newTask());
    const { botId, taskId } = e.starts(first, "message_bot");
    const bo = e.begin(botId, taskId);
    e.fill(first);
    // The call that waited gave up: the reply comes to the chat and starts nothing.
    e.commit("handoff.late", { taskId });
    e.ends(first);
    const ended = e.ends(bo, "Here it is.");
    const reply = ended.events.find(
      (event) => event.kind === "message.sent" && event.taskId === first.taskId,
    )!;

    const next = e.says(first.taskId, "Go on");
    const replies = [String(reply.payload.messageId)];
    const given = e.commit("turn.hand", { turnId: next.turnId, replies });
    expect(given.events[0]?.payload).toMatchObject({ replies });
    // The person's own message has the count, neither the reply nor the message it came from.
    const counted = () =>
      e.record().view((state) => state.tasksStarted(state.turn(next.turnId)!.messageId));
    expect(counted()).toBe(0);
    e.starts(next);
    expect(counted()).toBe(1);
  });
});

describe("#4407: the record and what is sent of it", () => {
  it("#4407: a record from before the count opens, and its work under way starts from zero", () => {
    const e = bots();
    const first = e.says(e.newTask());
    const { botId, taskId } = e.starts(first, "message_bot");
    const bo = e.begin(botId, taskId);
    e.fill(first);
    e.reopen((db) =>
      db.exec(
        `${BEFORE_FIRST_MESSAGES} UPDATE meta SET value = '94' WHERE key = 'schema_version';`,
      ),
    );
    expect(e.started(first)).toBe(0);
    e.starts(first);
    expect(e.started(first)).toBe(1);
    // A task started before is its own first message.
    expect(e.started(bo)).toBe(0);
  });

  it("#4407: only a message that led to a task has a count", () => {
    const e = bots();
    const first = e.says(e.newTask());
    e.says(e.newTask());
    e.starts(first);
    e.starts(first);
    let rows: unknown[] = [];
    e.raw((db) => (rows = db.prepare("SELECT tasks FROM message_starts").all()));
    expect(rows.map((row) => ({ ...(row as Frame) }))).toEqual([{ tasks: 2 }]);
  });

  it("#4407: nothing an app is sent names the first message: no event, kept or as it happens, no snapshot and no shell", async () => {
    const e = bots();
    const first = e.says(e.newTask());
    const { taskId } = e.starts(first);
    const server = await serve(e.record());
    const me: Peer = await owner(server.port);
    /** Reads what comes for the task until events of all `kinds` have. */
    const events = async (...kinds: string[]) => {
      const left = new Set(kinds);
      while (left.size > 0) {
        const frame = await me.next();
        if (frame.t !== "task.events") continue;
        for (const event of frame.events as Frame[]) left.delete(String(event.kind));
      }
    };
    const shown = async (t: string) => {
      let frame = await me.next();
      while (frame.t !== t) frame = await me.next();
    };
    me.send({ t: "follow", stream: "task", taskId, after: 0 });
    await events("task.origin", "message.sent");
    const from = { taskId: first.taskId, turnId: first.turnId };
    const text = "Now the next part";
    const sent = e.commit("task.write", { botId: "ada", taskId, text, from });
    expect(sent.events.some((event) => "firstMessageId" in event.payload)).toBe(true);
    await events("message.sent");
    me.send({ t: "follow", stream: "task", taskId });
    await shown("task.snapshot");
    me.send({ t: "follow", stream: "shell" });
    await shown("shell");
    const all = me.texts.join("\n");
    expect(all).toContain(text);
    expect(all).not.toMatch(/firstMessageId|first_message_id/);
  });
});

// Each fold alone: the engine's frames in, the state's part out.
import {
  allowedActionOf,
  callFromStep,
  cutRow,
  engineRowTitle,
  firstUnseen,
  jsonTextLength,
  HELD_MARK,
  initialState,
  isPersonsOwn,
  kindPhrase,
  lineOf,
  MAX_PLUGIN_DETAIL_CHARS,
  replyRow,
  retryPlan,
  selectMessageCards,
  selectStartedTasks,
  unansweredMessage,
} from "@clawtrate/core";
import {
  MAX_MESSAGE_COMMAND_ID_CHARS,
  MAX_ENGINE_TITLE_CHARS,
  MAX_STARTED_TASK_ID_CHARS,
  RESTARTED_LINE,
  type AgentRequest,
  type Message,
  type ServerFrame,
  type StoredEvent,
  type Turn,
  type WorkItem,
} from "@clawtrate/engine/wire";
import {
  CARD_TEXT_MAX_CHARS,
  cardText,
  type AgentEvent,
  type WorkItemEvent,
} from "@clawtrate/agents";
import { describe, expect, it } from "vitest";
import { TurnUpdates } from "../../agents/src/acp/updates.ts";
import { Translator } from "../../agents/src/claude/events.ts";
import { Secrets } from "../../agents/src/codex/scrub.ts";
import { approvalCard, drawnAs, optionFor } from "../src/fold/cards.ts";
import { refusal, welcomed } from "../src/fold/connection.ts";
import {
  applyEvents,
  applyLive,
  earlierFrom,
  fromSnapshot,
  shownRecord,
  withoutOwn,
  type TaskRecord,
} from "../src/fold/record.ts";
import { stepOf } from "../src/fold/runs.ts";
import { foldShell } from "../src/fold/shell.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

const task = {
  id: "t1",
  botId: "ada",
  title: "Garden",
  status: "running",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "person",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: 1,
  updatedAt: 2,
  lastSequence: 3,
};
const empty = fromSnapshot({
  t: "task.snapshot",
  taskId: "t1",
  sequence: 0,
  task,
  messages: [],
  turns: [],
  items: [],
  requests: [],
  earlier: false,
});

let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: "t1",
  kind,
  occurredAt: 100 + sequence,
  payload,
});

describe("the task record", () => {
  it("#6491: folds only the report of the run that ended and ignores a later change of settings", () => {
    const done = (n: number, report: Record<string, unknown>) => {
      const turnId = "u" + n;
      return [
        event("message.sent", {
          messageId: "m" + n,
          role: "person",
          ordinal: n,
          text: "Go",
          startsTurn: turnId,
        }),
        event("turn.began", { turnId, canSteer: false, ...(n === 2 && { model: "alias" }) }),
        event("turn.ended", { turnId, status: "finished", ...report }),
      ];
    };
    const record = applyEvents(empty, [
      ...done(1, { ranModel: "gpt-5.4-2026-03-05", ranEffort: "high", tier: "private" }),
      ...done(2, { ranModel: "next" }),
      ...done(3, { ranEffort: "low" }),
      ...done(4, { ranModel: "https://private.invalid/path", ranEffort: "private/level" }),
      ...done(5, {}),
      ...done(6, { ranModel: "folder/name" }),
      ...done(7, { ranModel: "/folder/name" }),
      ...done(8, { ranModel: "folder/inner/name" }),
    ]);
    const changed = { ...record, task: { ...task, model: "later", effort: "medium" } };
    expect(
      transcriptOf("t1", changed, 5).runs.map(({ model, reportedEffort }) => [
        model,
        reportedEffort,
      ]),
    ).toEqual([
      ["gpt-5.4-2026-03-05", "high"],
      ["next", null],
      [null, "low"],
      [null, null],
      [null, null],
      [null, null],
      [null, null],
      [null, null],
    ]);
  });

  it("#6491: a refused request and an effort-only report never supply a model to the run", () => {
    const turnId = "u1";
    const began = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        ordinal: 1,
        text: "Go",
        startsTurn: turnId,
      }),
      event("turn.began", { turnId, model: "alias", subscriptionId: "first" }),
    ]);
    const refused = applyEvents(began, [
      event("turn.ended", {
        turnId,
        status: "failed",
        failureKind: "model-refused",
        failureChoice: "alias",
        handed: false,
      }),
    ]);
    expect(refused.turns[0]).toMatchObject({ model: "alias", failureChoice: "alias" });
    expect(transcriptOf("t1", refused, 1).runs[0]).toMatchObject({
      model: null,
      reportedEffort: null,
    });
    const partial = applyEvents(began, [
      event("turn.ended", { turnId, status: "finished", handed: true, ranEffort: "low" }),
    ]);
    expect(transcriptOf("t1", partial, 1).runs[0]).toMatchObject({
      model: null,
      reportedEffort: "low",
    });
  });

  it("#6788: a run keeps the model it asked for beside the one reported, and says so where none was recorded", () => {
    const started = (model?: string) =>
      applyEvents(empty, [
        event("message.sent", {
          ...{ messageId: "m1", role: "person", ordinal: 1, text: "Go", startsTurn: "u1" },
        }),
        event("turn.began", { turnId: "u1", ...(model !== undefined && { model }), handed: true }),
      ]);
    const ended = (model: string | undefined, end: Record<string, unknown>) =>
      applyEvents(started(model), [
        event("turn.ended", { turnId: "u1", status: "finished", handed: true, ...end }),
      ]);
    const run = (record: ReturnType<typeof started>) => {
      const { model, asked } = transcriptOf("t1", record, 1).runs[0]!;
      return { model, asked };
    };
    const model = "opencode/fern-1:free";
    // Until it ends, only what it asked for is known.
    expect(run(started(model))).toEqual({ model: null, asked: { model } });
    expect(run(ended(model, {}))).toEqual({ model: null, asked: { model, unrecorded: true } });
    // The same one reported needs no second name; another stands beside it.
    expect(run(ended("fern-1", { ranModel: "fern-1" }))).toEqual({
      model: "fern-1",
      asked: undefined,
    });
    expect(run(ended("fern-1", { ranModel: "moss-2" }))).toEqual({
      ...{ model: "moss-2", asked: { model: "fern-1" } },
    });
    // One with its maker, which the engine keeps only from the list of the run's subscription.
    const on = { subscriptionId: "opencode" };
    expect(run(ended(model, { ...on, ranModel: model }))).toEqual({ model, asked: undefined });
    expect(run(ended("fern-1", { ...on, ranModel: model }))).toEqual({
      ...{ model, asked: { model: "fern-1" } },
    });
    // From a run whose subscription isn't known, and what no list could have, count as none.
    for (const end of [
      { ranModel: model },
      ...["https://private.invalid/m", "/folder/name", "a/../b", "private.invalid/m", "a b/c"].map(
        (ranModel) => ({ ...on, ranModel }),
      ),
    ])
      expect(run(ended("fern-1", end)), JSON.stringify(end)).toEqual({
        ...{ model: null, asked: { model: "fern-1", unrecorded: true } },
      });
    // One that asked for the program's own pick names none, and none is taken from elsewhere.
    expect(run(ended(undefined, {}))).toEqual({ model: null, asked: undefined });
    // A model it refused, and a run its program never had, used none. What was typed as a model with
    // a slash may be a folder: it is one only once a program took it.
    for (const end of [
      { status: "failed", failureKind: "model-refused", failureChoice: model },
      { status: "stopped", handed: false },
    ]) {
      expect(run(ended("fern-1", end))).toEqual({ model: null, asked: { model: "fern-1" } });
      expect(run(ended(model, end))).toEqual({ model: null, asked: undefined });
    }
    // Put back to wait, its next attempt may ask for another.
    const waits = applyEvents(started(model), [event("turn.requeued", { turnId: "u1" })]);
    expect(run(waits).asked).toBeUndefined();
    // As the agents' lists have them.
    for (const id of ["gpt-5.4", "opus[1m]", "a/b-3.5", "a/b/c-3.5:free", "a/c:8b", "a/@b/c/d"])
      expect(run(ended(id, {})).asked, id).toEqual({ model: id, unrecorded: true });
    // Neither an address, a place on a disk nor free text is a model's name.
    const host = "private.invalid";
    const number = [192, 0, 2, 1].join(".");
    for (const odd of [
      ...[`https://${host}/m`, host, `${host}/m`, "localhost:8080/v1"],
      ...[number, `${number}:80`, `${number}/m`, `a/${number}/m`, "me@private/m"],
      ...["a/me:pw@private/m", "a/private:8080/m", `a/${host}/m`, `me@${host}`],
      ...["/folder/name", "~/m", "C:\\m", "C:/m", "./m", "../m", "a/../b", "a/./b", "a//b", "a/"],
      ...["src/index.ts", "folder/name/m.gguf", "a/b/c/d/e", ".env", "a\nb", "a b", "a/b c"],
      "x".repeat(101),
      `a/${"x".repeat(99)}`,
    ])
      expect(run(ended(odd, {})).asked, odd).toBeUndefined();
  });

  it("#6491: a new attempt replaces its request and an end replaces the whole report", () => {
    const turnId = "u1";
    const again = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        ordinal: 1,
        text: "Go",
        startsTurn: turnId,
      }),
      event("turn.began", { turnId, model: "alias", subscriptionId: "first" }),
      event("turn.requeued", { turnId }),
      event("turn.began", { turnId }),
    ]);
    expect(again.turns[0]).not.toHaveProperty("model");
    expect(again.turns[0]).not.toHaveProperty("subscriptionId");
    const resumed = applyEvents(again, [
      event("turn.resumed", { turnId, generation: 3, model: "last" }),
      event("turn.ended", { turnId, status: "finished", ranEffort: "low" }),
      event("turn.ended", { turnId, status: "finished", ranModel: "actual" }),
    ]);
    expect(resumed.turns[0]).toMatchObject({ model: "last", ranModel: "actual" });
    expect(resumed.turns[0]).not.toHaveProperty("ranEffort");
  });

  it("F-778 masks the device credential in waiting and sent quotes without changing the record", () => {
    const own = "example-device-credential";
    const quote = { messageId: "reply", at: 0, text: own, comment: own, from: own, cut: false };
    const queued = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        ordinal: 1,
        text: "",
        startsTurn: "u1",
        quotes: [quote],
      }),
    ]);
    const sent = applyEvents(queued, [event("turn.began", { turnId: "u1", canSteer: false })]);
    const shown = (record: TaskRecord) =>
      transcriptOf(
        "t1",
        shownRecord(record, (text) => withoutOwn(text, own)),
        5,
      );
    const masked = [{ ...quote, text: HELD_MARK, comment: HELD_MARK, from: HELD_MARK }];
    expect(shown(queued).outbox[0]?.quotes).toEqual(masked);
    expect(shown(sent).items[0]?.quotes).toEqual(masked);
    expect(sent.messages[0]?.quotes?.[0]?.text).toBe(own);
    expect(shownRecord(sent, (text) => text)).toBe(sent);
  });

  it("#4187: keeps the service a message came through while it waits and after, and none it doesn't know", () => {
    const came = (via: string) =>
      applyEvents(empty, [
        event("message.sent", {
          ...{ messageId: "m1", role: "person", ordinal: 1, text: "Hello", startsTurn: "u1" },
          ...{ via, from: { name: "Sam" } },
        }),
      ]);
    const began = (record: TaskRecord) =>
      applyEvents(record, [event("turn.began", { turnId: "u1", canSteer: false })]);
    const slack = came("slack");
    expect(transcriptOf("t1", slack, 5).outbox).toMatchObject([
      { id: "m1", via: "slack", from: { name: "Sam" } },
    ]);
    expect(transcriptOf("t1", began(slack), 5).items).toMatchObject([{ id: "m1", via: "slack" }]);
    const other = came("elsewhere");
    expect(transcriptOf("t1", other, 5).outbox[0]).not.toHaveProperty("via");
    expect(transcriptOf("t1", began(other), 5).items[0]).not.toHaveProperty("via");
  });

  it("applies each event once, and ends what a turn left open with it", () => {
    const sent = event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Hi",
      ordinal: 1,
      startsTurn: "u1",
    });
    const began = event("turn.began", { turnId: "u1", canSteer: false });
    const item = event("item.changed", {
      turnId: "u1",
      itemId: "i1",
      kind: "command",
      status: "running",
      title: "ls",
    });
    const asked = event("request.changed", {
      turnId: "u1",
      requestId: "r1",
      kind: "approval",
      prompt: "Run?",
      options: [],
      status: "open",
    });
    let record = applyEvents(empty, [sent, began, item, asked]);
    expect(applyEvents(record, [sent, began])).toBe(record);
    expect(record.turns[0]?.status).toBe("running");
    record = applyEvents(record, [event("turn.ended", { turnId: "u1", status: "stopped" })]);
    expect(record.items[0]?.status).toBe("interrupted");
    expect(record.requests[0]?.status).toBe("closed");
    expect(record.messages.map((message) => message.id)).toEqual(["m1"]);
  });

  it("keeps the task a call started on its item, and drops a value that is not one", () => {
    const began = [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Hi",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
    ];
    const call = (itemId: string, startedTaskId?: unknown) =>
      event("item.changed", {
        turnId: "u1",
        itemId,
        kind: "tool_call",
        status: "completed",
        title: "clawtrate: message_bot",
        ...(startedTaskId === undefined ? {} : { startedTaskId }),
      });
    const record = applyEvents(empty, [
      ...began,
      call("i1", "t2"),
      call("i2", 7),
      call("i3", "t".repeat(MAX_STARTED_TASK_ID_CHARS + 1)),
      call("i4"),
      // A later change that says nothing of it keeps it.
      call("i1"),
    ]);
    expect(record.items.map((item) => [item.id, item.startedTaskId])).toEqual([
      ["i1", "t2"],
      ["i2", undefined],
      ["i3", undefined],
      ["i4", undefined],
    ]);
  });

  it("keeps the engine's own call and its title on an item as the engine said them, the first holding", () => {
    const began = [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Hi",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
    ];
    const call = (itemId: string, status: string, more: Record<string, unknown> = {}) =>
      event("item.changed", {
        turnId: "u1",
        itemId,
        kind: "tool_call",
        status,
        title: "clawtrate: read_task",
        ...more,
      });
    const record = applyEvents(empty, [
      ...began,
      // Marked while it runs, its title once done; a later change that says nothing keeps both.
      call("i1", "running", { engineTool: "read_task" }),
      call("i1", "completed", { engineTool: "read_task", engineTitle: "Harbour notes" }),
      call("i1", "completed"),
      // Another tool, or another title, for an item already marked: the first holds.
      call("i1", "completed", { engineTool: "send_file", engineTitle: "Other" }),
      // Not the engine's: nothing says so, whatever it is called.
      call("i2", "completed"),
      // A title with no tool, a tool that is no name of the engine's, a title too long.
      call("i3", "completed", { engineTitle: "Harbour notes" }),
      call("i4", "completed", { engineTool: "Read Task", engineTitle: "Harbour notes" }),
      call("i5", "completed", {
        engineTool: "read_task",
        engineTitle: "x".repeat(MAX_ENGINE_TITLE_CHARS + 1),
      }),
    ]);
    expect(
      record.items.map(({ id, engineTool, engineTitle }) => [id, engineTool, engineTitle]),
    ).toEqual([
      ["i1", "read_task", "Harbour notes"],
      ["i2", undefined, undefined],
      ["i3", undefined, undefined],
      ["i4", undefined, undefined],
      ["i5", "read_task", undefined],
    ]);
    // Its step and call carry the record as kept, and nothing for a call it does not name.
    const run = { state: "completed", error: null, ending: null, origin: "gateway" } as const;
    const calls = record.items.map((item) => callFromStep(stepOf(item), run));
    expect(calls.map(({ engineTool, engineTitle }) => [engineTool, engineTitle])).toEqual([
      ["read_task", "Harbour notes"],
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
      ["read_task", undefined],
    ]);
  });

  it("#3546: keeps that an engine call found its item already there, only with its tool", () => {
    const remember = (itemId: string, more: Record<string, unknown>) =>
      event("item.changed", {
        turnId: "u1",
        itemId,
        kind: "tool_call",
        status: "completed",
        title: "clawtrate: remember",
        ...more,
      });
    const record = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Hi",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      remember("i1", { engineTool: "remember", engineTitle: "Likes tea." }),
      // Marked once it answered: a later change that says so adds it.
      remember("i1", { engineTool: "remember", engineTitle: "Likes tea.", engineExisted: true }),
      remember("i2", { engineTool: "remember", engineTitle: "Likes tea." }),
      remember("i3", { engineExisted: true }),
    ]);
    expect(record.items.map(({ id, existed }) => [id, existed])).toEqual([
      ["i1", true],
      ["i2", undefined],
      ["i3", undefined],
    ]);
    const run = { state: "completed", error: null, ending: null, origin: "gateway" } as const;
    const calls = record.items.map((item) => callFromStep(stepOf(item), run));
    expect(calls.map(({ existed }) => existed)).toEqual([true, undefined, undefined]);
  });

  it("#3617: keeps that a failed draft of someone else's account may be there, only with its tool", () => {
    const draft = (itemId: string, more: Record<string, unknown>) =>
      event("item.changed", {
        ...{ turnId: "u1", itemId, kind: "tool_call", title: "clawtrate: save_gmail_draft" },
        ...{ status: "failed", detail: null },
        ...more,
      });
    const engineTool = "save_gmail_draft";
    const record = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Hi",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      draft("i1", { status: "running", engineTool }),
      draft("i1", { engineTool, mayBeSaved: true }),
      draft("i2", { engineTool, mayBeSaved: true }),
      draft("i3", { engineTool }),
      draft("i4", { mayBeSaved: true }),
    ]);
    const run = { state: "completed", error: null, ending: null, origin: "gateway" } as const;
    const calls = record.items.map((item) => callFromStep(stepOf(item), run));
    expect(calls.map(({ mayBeSaved }) => mayBeSaved)).toEqual([true, true, undefined, undefined]);
  });

  it("#3617: an open chat's card of someone else's email takes each state the engine tells, and nothing for one it doesn't know", () => {
    const said = (more: Record<string, unknown>) =>
      event("request.changed", {
        ...{ turnId: "u1", requestId: "mail", kind: "approval", status: "answered" },
        ...{ prompt: "Robin was asked about an email.", options: [] },
        ...more,
      });
    let record = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Hi",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      said({
        ...{ status: "open", prompt: "Robin is asked about an email.", byOwner: true },
        options: [{ id: "decline", label: "Don't send" }],
      }),
    ]);
    const card = () => transcriptOf("t1", record, 5).approvals[0]!;
    expect(card()).toMatchObject({ status: "pending", byOwner: true });
    expect(card()).not.toHaveProperty("mailState");
    for (const mailState of ["sending", "sent", "not-sent", "unconfirmed"]) {
      record = applyEvents(record, [said({ mailState })]);
      expect(card().mailState).toBe(mailState);
      expect(card().action).toBeUndefined();
    }
    record = applyEvents(record, [said({ mailState: "lost" })]);
    expect(card().mailState).toBe("unconfirmed");
  });

  it("#3190: hides what the display filter hides in the title of the record an engine call acted on", () => {
    const record = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Hi",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      event("item.changed", {
        turnId: "u1",
        itemId: "i1",
        kind: "tool_call",
        status: "completed",
        title: "clawtrate: read_task",
        engineTool: "read_task",
        engineTitle: "Harbour notes",
      }),
    ]);
    // Only the record's title names what is hidden: the item is shown with it hidden all the same.
    const shown = shownRecord(record, (text) => text.replaceAll("Harbour", "Maple"));
    expect(shown.items[0]).not.toBe(record.items[0]);
    expect(shown.items[0]!.engineTitle).toBe("Maple notes");
    const step = transcriptOf("t1", shown, 10).runs[0]!.steps[0]!;
    expect(step.engineTitle).toBe("Maple notes");
    // Nothing to hide: the same item.
    expect(shownRecord(record, (text) => text).items[0]).toBe(record.items[0]);
  });

  it("#3190: gives a step the title its row shows, within the step's bound, from the longest the engine sends", () => {
    for (const raw of ["x".repeat(MAX_ENGINE_TITLE_CHARS), '"'.repeat(MAX_ENGINE_TITLE_CHARS)]) {
      const item: WorkItem = {
        id: "i1",
        turnId: "u1",
        taskId: "t1",
        kind: "tool_call",
        status: "completed",
        title: "clawtrate: read_task",
        detail: null,
        ordinal: 1,
        engineTool: "read_task",
        engineTitle: raw,
      };
      const title = stepOf(item).engineTitle!;
      expect(title).toBe(engineRowTitle(raw));
      expect(title).toHaveLength(60);
      expect(title.endsWith("…")).toBe(true);
      expect(jsonTextLength(title)).toBeLessThanOrEqual(128);
    }
  });

  it("keeps the command a client's message was sent by, the same live as in a snapshot", () => {
    const sent = (messageId: string, ordinal: number, more: Record<string, unknown> = {}) =>
      event("message.sent", { messageId, role: "person", text: "Hi", ordinal, ...more });
    const mine = sent("m1", 1, { byClient: true });
    // Not a client's: a check-in's message keeps no command, though its event has one.
    const routine = sent("m2", 2, { checkInId: "k1" });
    const live = applyEvents(empty, [mine, routine]);
    expect(live.messages.map((message) => [message.id, message.commandId])).toEqual([
      ["m1", mine.commandId],
      ["m2", null],
    ]);
    const snapshot = (messages: readonly unknown[]) =>
      fromSnapshot({
        t: "task.snapshot",
        taskId: "t1",
        sequence: routine.sequence,
        task,
        messages: messages as Message[],
        turns: [],
        items: [],
        requests: [],
        earlier: false,
      });
    expect(snapshot(live.messages).messages).toEqual(live.messages);
  });

  it("drops a message's command that is not one: too long, not text, or not sent", () => {
    const atBound = "c".repeat(MAX_MESSAGE_COMMAND_ID_CHARS);
    const tooLong = `${atBound}c`;
    const sent = (messageId: string, commandId: string) => ({
      ...event("message.sent", {
        messageId,
        role: "person",
        text: "Hi",
        ordinal: 1,
        byClient: true,
      }),
      commandId,
    });
    expect(applyEvents(empty, [sent("m1", atBound)]).messages[0]?.commandId).toBe(atBound);
    expect(applyEvents(empty, [sent("m1", tooLong)]).messages[0]?.commandId).toBeNull();

    const row = applyEvents(empty, [sent("m1", "c1")]).messages[0]!;
    const { commandId: _, ...older } = row;
    const record = fromSnapshot({
      t: "task.snapshot",
      taskId: "t1",
      sequence: 9,
      task,
      messages: [
        row,
        { ...row, id: "m2", ordinal: 2, commandId: atBound },
        { ...row, id: "m3", ordinal: 3, commandId: tooLong },
        { ...row, id: "m4", ordinal: 4, commandId: 7 as unknown as string },
        // From an engine that sends none.
        { ...older, id: "m5", ordinal: 5 } as Message,
      ],
      turns: [],
      items: [],
      requests: [],
      earlier: false,
    });
    expect(record.messages.map((message) => message.commandId)).toEqual([
      "c1",
      atBound,
      null,
      null,
      null,
    ]);
    // A row already right is the same row.
    expect(record.messages[0]).toBe(row);
  });

  it("folds a queued message sent now: steered into the running turn, or its turn first", () => {
    const sent = (id: string, turnId: string, ordinal: number) =>
      event("message.sent", {
        messageId: id,
        role: "person",
        text: id,
        ordinal,
        startsTurn: turnId,
      });
    let record = applyEvents(empty, [
      sent("m1", "u1", 1),
      event("turn.began", { turnId: "u1", canSteer: true }),
      sent("m2", "u2", 2),
      sent("m3", "u3", 3),
      sent("m4", "u4", 4),
    ]);
    record = applyEvents(record, [
      event("message.steered", { messageId: "m2", queuedTurnId: "u2", turnId: "u1" }),
    ]);
    expect(record.turns.map((turn) => turn.id)).toEqual(["u1", "u3", "u4"]);
    expect(record.messages[1]).toMatchObject({ id: "m2", status: "steered", turnId: "u1" });
    record = applyEvents(record, [
      event("turn.ended", { turnId: "u1", status: "finished" }),
      event("turn.moved-first", { turnId: "u4", behind: ["u3"] }),
    ]);
    expect(record.turns.map((turn) => [turn.id, turn.messageId, turn.status])).toEqual([
      ["u1", "m1", "finished"],
      ["u4", "m4", "queued"],
      ["u3", "m3", "queued"],
    ]);
    expect(record.messages.map((message) => message.id)).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("holds a reply's streamed text until the stored message is whole", () => {
    const piece = { taskId: "t1", turnId: "u1", messageId: "b1", text: "Hel" };
    let record: TaskRecord = applyLive(empty, piece);
    expect(record.live.b1?.text).toBe("Hel");
    record = applyEvents(record, [
      event("bot.message", {
        messageId: "b1",
        turnId: "u1",
        text: "Hello",
        status: "whole",
        ordinal: 2,
      }),
    ]);
    expect(record.live).toEqual({});
    expect(applyLive(record, { ...piece, text: "Hello" })).toBe(record);
  });
});

describe("a turn the engine stopped when it restarted", () => {
  const sent = (id: string, turnId: string, ordinal: number) =>
    event("message.sent", {
      messageId: id,
      role: "person",
      text: "Hi",
      ordinal,
      startsTurn: turnId,
    });
  const line = (id: string, text: string, ordinal: number) =>
    event("message.sent", { messageId: id, role: "system", text, status: "whole", ordinal });

  it("F-755: is a run that says so itself, and an earlier engine's line for it is left out", () => {
    const record = applyEvents(empty, [
      sent("m1", "u1", 1),
      event("turn.began", { turnId: "u1", canSteer: false }),
      event("turn.ended", { turnId: "u1", status: "stopped", failureKind: "engine-restarted" }),
      // What an engine before this one wrote beside it.
      line("s1", RESTARTED_LINE, 2),
      sent("m2", "u2", 3),
      event("turn.began", { turnId: "u2", canSteer: false }),
      event("turn.ended", { turnId: "u2", status: "stopped" }),
      line("s2", "Pip scheduled a routine.", 4),
    ]);
    const transcript = transcriptOf("t1", record, 5);
    expect(transcript.runs.map((run) => [run.state, run.restarted])).toEqual([
      ["stopped", true],
      ["stopped", undefined],
    ]);
    expect(transcript.items.map((item) => item.id)).toEqual(["m1", "m2", "s2"]);
  });
});

describe("a turn's handed flag", () => {
  const sent = (messageId: string, ordinal: number, startsTurn?: string) =>
    event("message.sent", {
      messageId,
      role: "person",
      text: "Hi",
      ordinal,
      ...(startsTurn === undefined ? {} : { startsTurn }),
    });
  const turn = (record: TaskRecord, id: string) => record.turns.find((each) => each.id === id)!;

  it("is set by a turn.handed event on its own", () => {
    const began = applyEvents(empty, [sent("m1", 1, "u1"), event("turn.began", { turnId: "u1" })]);
    expect(turn(began, "u1").handed).toBe(false);
    const handed = applyEvents(began, [event("turn.handed", { turnId: "u1" })]);
    expect(turn(handed, "u1").handed).toBe(true);
  });

  it("stays for a steered message queued again, through its turn's start", () => {
    const record = applyEvents(empty, [
      sent("m1", 1, "u1"),
      event("turn.began", { turnId: "u1", handed: true }),
      sent("m2", 2),
      event("turn.queued", { turnId: "u2", messageId: "m2", handed: true }),
    ]);
    expect(turn(record, "u2").handed).toBe(true);
    const began = applyEvents(record, [event("turn.began", { turnId: "u2" })]);
    expect(turn(began, "u2").handed).toBe(true);
  });
});

describe("streamed text after a drop", () => {
  it("gives way to a snapshot that holds more of the message, and goes when its turn ends", () => {
    const queued = event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Hi",
      ordinal: 1,
      startsTurn: "u3",
    });
    const began = event("turn.began", { turnId: "u3", canSteer: false });
    const held = applyLive(applyEvents(empty, [queued, began]), {
      taskId: "t1",
      turnId: "u3",
      messageId: "b3",
      text: "Hel",
    });
    const after = applyEvents(empty, [
      queued,
      began,
      event("bot.message", {
        messageId: "b3",
        turnId: "u3",
        text: "Hello wor",
        status: "streaming",
        ordinal: 2,
      }),
    ]);
    const snapshot = fromSnapshot(
      {
        t: "task.snapshot",
        taskId: "t1",
        sequence: after.sequence,
        task,
        messages: [...after.messages],
        turns: [...after.turns],
        items: [],
        requests: [],
        earlier: false,
      },
      held,
    );
    expect(snapshot.live).toEqual({});
    expect(transcriptOf("t1", snapshot, 1).live?.text).toBe("Hello wor");

    const streaming = applyLive(snapshot, {
      taskId: "t1",
      turnId: "u3",
      messageId: "b3",
      text: "Hello world, and",
    });
    expect(transcriptOf("t1", streaming, 1).live?.text).toBe("Hello world, and");
    const ended = applyEvents(streaming, [
      event("turn.ended", { turnId: "u3", status: "stopped" }),
    ]);
    expect(ended.live).toEqual({});
    expect(transcriptOf("t1", ended, 1).live).toBeNull();
  });

  it("#6447: a snapshot that doesn't go on top of the messages loaded here replaces them, the older ones too", () => {
    const message = (id: string, ordinal: number, text: string) =>
      event("message.sent", { messageId: id, role: "person", text, ordinal, startsTurn: `u${id}` });
    const held = applyEvents(empty, [
      message("m1", 1, "stand-in-alpha-lantern-901"),
      message("m2", 2, "Later."),
    ]);
    const page = {
      ...({ t: "task.snapshot", taskId: "t1", sequence: held.sequence, task } as const),
      ...{ messages: held.messages.slice(1), turns: held.turns.slice(1), items: [], requests: [] },
      earlier: true,
    };
    // What the engine sends then never says that it goes on top of all before it (`upToDate`).
    const now = fromSnapshot(page, held);
    expect(now.messages.map(({ id }) => id)).toEqual(["m2"]);
    expect(now.earlier).toBe(true);
    expect(JSON.stringify(now)).not.toContain("lantern");
    const kept = fromSnapshot({ ...page, upToDate: true }, held);
    expect(kept.messages.map(({ id }) => id)).toEqual(["m1", "m2"]);
  });

  it("#157: goes with a task a snapshot says is gone, as with task.deleted, and a later piece is not kept", () => {
    const queued = event("message.sent", {
      messageId: "m4",
      role: "person",
      text: "Hi",
      ordinal: 1,
      startsTurn: "u4",
    });
    const began = event("turn.began", { turnId: "u4", canSteer: false });
    const piece = { taskId: "t1", turnId: "u4", messageId: "b4", text: "Hel" };
    const streaming = applyLive(applyEvents(empty, [queued, began]), piece);
    expect(transcriptOf("t1", streaming, 1).live?.text).toBe("Hel");

    const deleted = applyEvents(streaming, [event("task.deleted", { botId: "ada" })]);
    const gone = fromSnapshot(
      {
        t: "task.snapshot",
        taskId: "t1",
        sequence: deleted.sequence,
        task: null,
        messages: [],
        turns: [],
        items: [],
        requests: [],
        earlier: false,
      },
      streaming,
    );
    for (const record of [deleted, gone]) {
      expect(record.task).toBeNull();
      expect(record.live).toEqual({});
      expect(transcriptOf("t1", record, 1).live).toBeNull();
      // A piece sent before the task went and read after it stays out.
      expect(applyLive(record, { ...piece, text: "Hello" })).toBe(record);
    }
  });
});

describe("the transcript", () => {
  it("says which rows in the person's place a bot sent: another bot's, a check-in's", () => {
    const sent = (messageId: string, more: Record<string, unknown>) =>
      event("message.sent", { messageId, role: "person", text: messageId, ordinal: 1, ...more });
    const record = applyEvents(empty, [
      sent("from-bot", { fromBot: "otto" }),
      sent("check-in", { checkInId: "daily" }),
      sent("person", {}),
    ]);
    expect(transcriptOf("t1", record, 1).items.map((item) => [item.id, item.sender])).toEqual([
      ["from-bot", "bot"],
      ["check-in", "check-in"],
      ["person", undefined],
    ]);
  });

  it("draws an open question as a pending card and its run as waiting", () => {
    const record = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Hi",
        ordinal: 1,
        startsTurn: "u2",
      }),
      event("turn.began", { turnId: "u2", canSteer: false }),
      event("request.changed", {
        turnId: "u2",
        requestId: "q",
        kind: "question",
        prompt: "Which?",
        options: [{ id: "a", label: "A" }],
        status: "open",
      }),
    ]);
    const transcript = transcriptOf("t1", record, 5);
    expect(transcript.runs[0]?.state).toBe("waiting");
    expect(transcript.runs[0]?.pendingCards).toEqual([
      { id: "u2:q", kind: "question", since: expect.any(Number) },
    ]);
    expect(transcript.questions[0]).toMatchObject({
      id: "u2:q",
      status: "pending",
      questions: [{ question: "Which?", options: [{ index: 0, label: "A", value: "a" }] }],
    });
    expect(transcript.items.map((item) => [item.role, item.id])).toEqual([["user", "m1"]]);
  });

  it("#4124: a question that arrives in an open chat keeps its program's mark that the answer is a secret", () => {
    const asked = (requestId: string, more: Record<string, unknown>) =>
      event("request.changed", {
        turnId: "u2",
        requestId,
        kind: "question",
        prompt: "Which key?",
        options: [],
        status: "open",
        ...more,
      });
    const record = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Hi",
        ordinal: 1,
        startsTurn: "u2",
      }),
      event("turn.began", { turnId: "u2", canSteer: false }),
      asked("key", { secret: true }),
      asked("other", {}),
    ]);
    const { questions } = transcriptOf("t1", record, 5);
    expect(questions.map((card) => card.questions[0]?.secret)).toEqual([true, undefined]);
  });
});

describe("F-721: an approval's action and when it was answered", () => {
  it("reach the approval card and its run's closed card; one kept before has neither", () => {
    const action = { kind: "command", command: "rm -rf ~/Downloads/old-receipts" };
    const asked = (requestId: string, more: Record<string, unknown>) =>
      event("request.changed", {
        turnId: "u3",
        requestId,
        kind: "approval",
        prompt: "rm -rf ~/Downloads/old-receipts",
        options: [
          { id: "accept", label: "Allow" },
          { id: "decline", label: "Decline" },
        ],
        status: "open",
        ...more,
      });
    let record = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Hi",
        ordinal: 1,
        startsTurn: "u3",
      }),
      event("turn.began", { turnId: "u3", canSteer: false }),
      asked("a", { action }),
      asked("b", {}),
    ]);
    expect(transcriptOf("t1", record, 5).approvals.map((card) => card.action)).toEqual([
      action,
      undefined,
    ]);
    const answered = event("request.answered", {
      turnId: "u3",
      requestId: "a",
      answer: { optionId: "accept" },
    });
    record = applyEvents(record, [answered]);
    expect(record.requests.map((request) => request.answeredAt)).toEqual([
      answered.occurredAt,
      undefined,
    ]);
    expect(transcriptOf("t1", record, 5).runs[0]?.closedCards).toEqual([
      expect.objectContaining({ id: "u3:a", answeredAt: answered.occurredAt }),
    ]);
  });
});

it("#5046: an approval that arrives in an open chat says why the bot asks and that only the owner may allow it, as after a reload", () => {
  const options = [
    { id: "accept", label: "Allow" },
    { id: "decline", label: "Decline" },
  ];
  const asked = (requestId: string, more: Record<string, unknown>) =>
    event("request.changed", {
      ...{ turnId: "u3", requestId, kind: "approval", prompt: "Open the garden calendar" },
      ...{ options, status: "open", ...more },
    });
  const record = applyEvents(empty, [
    event("message.sent", {
      ...{ messageId: "m1", role: "person", text: "Hi", ordinal: 1, startsTurn: "u3" },
    }),
    event("turn.began", { turnId: "u3", canSteer: false }),
    asked("rule", { ruleAsked: true }),
    asked("owner", { ownerOnly: true }),
    asked("other", {}),
  ]);
  const cards = transcriptOf("t1", record, 5).approvals;
  expect(cards.map(({ ruleAsked, ownerOnly }) => [ruleAsked, ownerOnly])).toEqual([
    [true, undefined],
    [undefined, true],
    [undefined, undefined],
  ]);
});

it("#4211: a call waiting for approval is its waiting card, then runs again once answered", () => {
  const command = "rm -rf /srv/media/cache/thumbs";
  let record = applyEvents(empty, [
    event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Clear the thumbnails",
      ordinal: 1,
      startsTurn: "u4",
    }),
    event("turn.began", { turnId: "u4", canSteer: false }),
    event("item.changed", {
      turnId: "u4",
      itemId: "exec-1",
      kind: "command",
      status: "running",
      title: command,
    }),
    event("request.changed", {
      turnId: "u4",
      requestId: "0",
      kind: "approval",
      prompt: command,
      options: [
        { id: "accept", label: "Allow" },
        { id: "decline", label: "Decline" },
      ],
      status: "open",
      action: { kind: "command", command },
      itemId: "exec-1",
    }),
  ]);
  let shown = transcriptOf("t1", record, 5);
  const run = shown.runs[0]!;
  expect(run.steps).toMatchObject([{ status: "waiting", approvalId: "u4:0" }]);
  expect(shown.approvals).toMatchObject([{ id: "u4:0", status: "pending", toolCallId: "exec-1" }]);
  expect(lineOf(callFromStep(run.steps[0]!, run))).toMatchObject({
    outcome: "waiting",
    spoken: `Wants to run ${command}, waiting for you`,
  });

  record = applyEvents(record, [
    event("request.answered", { turnId: "u4", requestId: "0", answer: { optionId: "accept" } }),
  ]);
  shown = transcriptOf("t1", record, 5);
  // Still linked, so its card can say which approval it waited on.
  expect(shown.runs[0]!.steps).toMatchObject([{ status: "running", approvalId: "u4:0" }]);
});

describe("#4144: a bot's card asking to turn its Ask before changes off", () => {
  const ids = { turnId: "u1", requestId: "asking-1" };
  const card = {
    ...ids,
    kind: "approval",
    prompt: "Let Ada work without asking you first?",
    options: [
      { id: "stop_asking", label: "Allow" },
      { id: "decline", label: "Don't allow" },
    ],
  };
  const opened = () =>
    applyEvents(empty, [
      event("turn.began", { turnId: ids.turnId, canSteer: false }),
      event("request.changed", { ...card, status: "open", stopAsking: "asked" }),
    ]);
  const shown = (record: TaskRecord) => transcriptOf("t1", record, 5);

  it("#4144: is drawn live as an approval with Allow and Don't allow, never always, each its own option", () => {
    const record = opened();
    expect(shown(record).questions).toEqual([]);
    expect(shown(record).approvals).toMatchObject([
      { status: "pending", stopAsking: "asked", allowedDecisions: ["allow-once", "deny"] },
    ]);
    const request = record.requests[0]!;
    expect(optionFor(request, "allow-once")).toBe("stop_asking");
    expect(optionFor(request, "deny")).toBe("decline");
    expect(optionFor(request, "allow-always")).toBeUndefined();
    // The same options on a request without the engine's mark are a question's.
    const { stopAsking: _, ...plain } = request;
    expect(drawnAs(plain)).toBe("question");
  });

  it("#4144: once settled, it says what the record holds: allowed, denied, or closed by a change", () => {
    const answered = (optionId: string) =>
      shown(applyEvents(opened(), [event("request.answered", { ...ids, answer: { optionId } })]))
        .approvals;
    expect(answered("stop_asking")).toMatchObject([{ status: "allowed", decision: "allow-once" }]);
    expect(answered("decline")).toMatchObject([{ status: "denied", decision: "deny" }]);
    const waiting = opened();
    const changed = { ...card, status: "dismissed", stopAsking: "changed" };
    const closed = applyEvents(waiting, [event("request.changed", changed)]);
    expect(shown(closed).approvals).toMatchObject([{ status: "closed", stopAsking: "changed" }]);
  });

  it("#4144: its line is drawn from its fields, with no device where the engine named none", () => {
    const said = (line: Record<string, unknown>) =>
      shown(
        applyEvents(empty, [
          event("message.sent", {
            messageId: "m1",
            role: "system",
            text: "Turned off.",
            ordinal: 1,
            line: { kind: "asking-turned-off", botId: "ada", ...line },
          }),
        ]),
      ).items.map((item) => item.engineLine);
    expect(said({ by: "device", device: "Kitchen iPad" })).toEqual([
      { kind: "asking-turned-off", botId: "ada", by: "device", device: "Kitchen iPad" },
    ]);
    expect(said({ by: "device" })).toEqual([
      { kind: "asking-turned-off", botId: "ada", by: "device" },
    ]);
  });
});

it("#2531: the line of a bot that moved here is drawn from its fields, with no computer where none was named", () => {
  const line = { kind: "bot-moved", botId: "ada", permissions: "ask", routines: 2 };
  const said = (more: Record<string, unknown>) =>
    transcriptOf(
      "t1",
      applyEvents(empty, [
        event("message.sent", {
          messageId: "m1",
          role: "system",
          text: "Moved.",
          ordinal: 1,
          line: { ...line, ...more },
        }),
      ]),
      5,
    ).items.map((item) => [item.blocks, item.engineLine]);
  const from = { from: "MacBook", rules: true };
  expect(said({ ...from, later: "field" })).toEqual([[[], { ...line, ...from }]]);
  expect(said({ decides: "Kiro" })).toEqual([[[], { ...line, decides: "Kiro" }]]);
  const waits = { notYet: "OpenCode", limited: true, others: true };
  expect(said(waits)).toEqual([[[], { ...line, ...waits }]]);
  expect(said({})).toEqual([[[], line]]);
});

it("#3348: Allow on a saved Mac grant waits for the verified installation on that request", () => {
  const ids = { turnId: "u1", requestId: "mac" };
  const action = {
    kind: "access",
    computer: "consent",
    installClawtrate: true,
    reinstallFor: "Ada",
    macAccess: "checking",
  };
  const opened = applyEvents(empty, [
    event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Write a note",
      ordinal: 1,
      startsTurn: ids.turnId,
    }),
    event("turn.began", { turnId: ids.turnId, canSteer: false }),
    event("request.changed", {
      ...ids,
      kind: "approval",
      prompt: "Ada wants to use this Mac",
      options: [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Stop" },
      ],
      status: "open",
      action,
    }),
  ]);
  const answered = event("request.answered", { ...ids, answer: { optionId: "allow_once" } });
  const record = applyEvents(opened, [answered]);
  const closed = event("request.closed", ids);
  const result = event("request.changed", {
    ...ids,
    status: "answered",
    action: { ...action, macAccess: "granted" },
  });
  expect(transcriptOf("t1", record, 5).approvals[0]?.action).toEqual(action);
  const installed = applyEvents(record, [result]);
  expect(installed.requests[0]?.answeredAt).toBe(answered.occurredAt);
  expect(transcriptOf("t1", installed, 5).approvals[0]?.action?.macAccess).toBe("granted");
  const stopped = applyEvents(record, [closed, result]);
  expect(transcriptOf("t1", stopped, 5).approvals[0]?.action?.macAccess).toBe("checking");
  expect(applyEvents(empty, [result]).requests).toEqual([]);
});

it("#4187: an open card whose chat's accounts were closed says so, and asks for what it did", () => {
  const ids = { turnId: "u1", requestId: "a1" };
  const action = { kind: "command", command: "ls" };
  const asked = (given?: object) =>
    event("request.changed", {
      ...ids,
      kind: "approval",
      prompt: "ls",
      options: [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Don't allow" },
      ],
      status: "open",
      ...(given && { action: given }),
    });
  const card = (given?: object) => {
    const events = [asked(given), event("request.accounts-closed", ids)];
    return transcriptOf("t1", applyEvents(empty, events), 5).approvals[0]!;
  };
  expect(card({ ...action, closesAccounts: true })).toMatchObject({
    status: "pending",
    accountsClosed: true,
  });
  expect(card({ ...action, closesAccounts: true }).action).toEqual(action);
  expect(card()).toMatchObject({ status: "pending", accountsClosed: true });
  expect(card()).not.toHaveProperty("action");
});

it("#6664: a draft's card closes with its reason as the bot's access ends, live and from a snapshot alike, and an answered one never does", () => {
  const ids = { turnId: "u1", requestId: "engine:d1" };
  const draft = { from: "desk@example.com", to: ["a@example.com"], cc: [], subject: "", body: "" };
  const asked = {
    ...ids,
    kind: "approval",
    prompt: "Save gmail draft: desk@example.com",
    options: [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
  };
  const action = { kind: "access", draft };
  const opened = event("request.changed", { ...asked, status: "open", action });
  const answered = event("request.answered", { ...ids, answer: { optionId: "allow_once" } });
  const ended = event("request.changed", {
    ...asked,
    status: "dismissed",
    action: { ...action, accessEnded: true },
  });
  const cards = (record: TaskRecord) => transcriptOf("t1", record, 5).approvals;
  const pending = cards(applyEvents(empty, [opened]));
  expect(pending).toMatchObject([{ status: "pending", draft }]);
  expect(pending[0]).not.toHaveProperty("accessEnded");
  const closed = applyEvents(empty, [opened, ended]);
  const reloaded = fromSnapshot({
    t: "task.snapshot",
    taskId: "t1",
    sequence: closed.sequence,
    task,
    messages: [],
    turns: [],
    items: [],
    requests: [...closed.requests],
    earlier: false,
  });
  for (const record of [closed, applyEvents(empty, [ended]), reloaded])
    expect(cards(record)).toMatchObject([{ status: "closed", draft, accessEnded: true }]);
  const afterAnswer = applyEvents(empty, [opened, answered, ended]);
  expect(afterAnswer.sequence).toBe(ended.sequence);
  const allowed = cards(afterAnswer);
  expect(allowed).toMatchObject([{ status: "allowed", decision: "allow-once", draft }]);
  expect(allowed[0]).not.toHaveProperty("accessEnded");
});

it("#4187: the card that asked for an account, closed with the accounts, keeps that it was", () => {
  const ids = { turnId: "u1", requestId: "clawtrate:account:c1" };
  const asked = event("request.changed", {
    ...ids,
    kind: "approval",
    prompt: "Can Ada use ada@example.com for this request from Slack?",
    options: [
      { id: "allow_request", label: "Allow for this request" },
      { id: "decline", label: "Don't allow" },
    ],
    status: "open",
    action: { kind: "access" },
  });
  const closed = [event("request.accounts-closed", ids), event("request.closed", ids)];
  const { approvals, questions } = transcriptOf("t1", applyEvents(empty, [asked, ...closed]), 5);
  expect(approvals).toEqual([]);
  expect(questions).toMatchObject([{ status: "closed", raw: { accountsClosed: true } }]);
});

describe("steps", () => {
  const item = (kind: string, title: string, status: string, detail?: string): WorkItem => ({
    id: "i1",
    turnId: "u",
    taskId: "t1",
    kind,
    status,
    title,
    detail: detail ?? null,
    ordinal: 1,
  });
  const ended = { state: "completed", error: null, ending: null, origin: "gateway" } as const;

  it("reads a finished command as its command, with its output's tail", () => {
    const call = callFromStep(
      stepOf(item("command", "ls -la src", "completed", "a.ts\nb.ts")),
      ended,
    );
    expect(call.text).toBe("a.ts\nb.ts");
    const line = lineOf(call);
    expect([line.kind, line.object, line.detail, line.mono]).toEqual([
      "command",
      "ls",
      "-la src",
      true,
    ]);
    expect(line.outcome).not.toBe("failed");
  });

  it("reads a file change, a search and a running command by what they did", () => {
    expect(
      lineOf(callFromStep(stepOf(item("file_change", "src/a.ts", "completed")), ended)).kind,
    ).toBe("edit");
    expect(
      lineOf(callFromStep(stepOf(item("search", "tomato beds", "completed")), ended)).kind,
    ).toBe("web");
    const running = callFromStep(stepOf(item("command", "npm test", "running", "1 passing")), {
      ...ended,
      state: "running",
    });
    expect([running.status, running.partial]).toEqual(["running", "1 passing"]);
  });

  it("#4209: reads Claude Code's Read as reading its file, named by the path it holds", () => {
    const path = "/var/log/backup/backup-2026-11-15.log";
    const running = callFromStep(stepOf(item("tool_call", "Read", "running", path)), {
      ...ended,
      state: "running",
    });
    expect(kindPhrase(running)).toBe("Reading files");
    expect(lineOf(running).running).toBe("Reading backup-2026-11-15.log");
    expect(running.partial).toBeNull();
    const done = lineOf(callFromStep(stepOf(item("tool_call", "Read", "completed", path)), ended));
    expect([done.verb, done.object, done.detail]).toEqual(["Read", "backup-2026-11-15.log", ""]);
    // A failed one holds its error instead: the file is not known.
    const failed = callFromStep(stepOf(item("tool_call", "Read", "failed", "No such file")), ended);
    expect([lineOf(failed).kind, failed.args, failed.text]).toEqual(["read", {}, "No such file"]);
  });

  /** The last item an adapter's events report, as the engine records it. */
  const recorded = (events: readonly AgentEvent[]): WorkItem => {
    const event = events.findLast((each): each is WorkItemEvent => each.type === "work_item")!;
    return { ...item(event.kind, event.title, event.status, event.detail), id: event.id };
  };
  const working = { ...ended, state: "running" } as const;

  it("#4222: reads Claude Code's Grep and Glob as the file searches they are, by their pattern", () => {
    const translator = new Translator(new Secrets([]));
    const use = (name: string, input: unknown) =>
      recorded(
        translator.events(
          {
            type: "assistant",
            parent_tool_use_id: null,
            message: { id: `msg_${name}`, content: [{ type: "tool_use", id: name, name, input }] },
          } as unknown as Parameters<Translator["events"]>[0],
          "u",
        ),
      );
    const grep = callFromStep(stepOf(use("Grep", { pattern: "TODO", path: "src" })), working);
    expect([kindPhrase(grep), lineOf(grep).running]).toEqual(["Using tools", "Using grep"]);
    expect(grep.partial).toBeNull();
    const glob = lineOf(callFromStep(stepOf(use("Glob", { pattern: "**/*.md" })), working));
    expect([glob.kind, glob.object, glob.detail]).toEqual(["tool", "glob", "**/*.md"]);
  });

  it("#4222: reads an ACP agent's read as reading the file it names", () => {
    const updates = new TurnUpdates("u");
    const read = updates.apply({
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "Read a.ts",
      kind: "read",
      status: "in_progress",
      locations: [{ path: "/work/src/a.ts" }],
    });
    const running = callFromStep(stepOf(recorded(read)), working);
    expect([kindPhrase(running), lineOf(running).running]).toEqual([
      "Reading files",
      "Reading a.ts",
    ]);
    const done = updates.apply({
      sessionUpdate: "tool_call_update",
      toolCallId: "c1",
      status: "completed",
    });
    const line = lineOf(callFromStep(stepOf(recorded(done)), ended));
    expect([line.verb, line.object]).toEqual(["Read", "a.ts"]);
  });

  it("#8972: reads an ACP agent's search of files as that, not as a search of the web", () => {
    const updates = new TurnUpdates("u");
    const call = { toolCallId: "c1", title: "grep", kind: "search" };
    updates.apply({ sessionUpdate: "tool_call", ...call, status: "pending", rawInput: {} });
    const searching = updates.apply({
      ...{ sessionUpdate: "tool_call_update", ...call, status: "in_progress" },
      rawInput: { pattern: "TODO", path: "src" },
    });
    const running = callFromStep(stepOf(recorded(searching)), working);
    expect(lineOf(running).running).toBe("Using grep");
    const done = updates.apply({
      ...{ sessionUpdate: "tool_call_update", toolCallId: "c1", title: "TODO" },
      status: "completed",
    });
    const line = lineOf(callFromStep(stepOf(recorded(done)), ended));
    expect([line.kind, line.object, line.detail]).toEqual(["tool", "grep", "TODO"]);
  });

  it("#8973: says why an ACP agent's step failed", () => {
    const failed = new TurnUpdates("u").apply({
      ...{ sessionUpdate: "tool_call", toolCallId: "c1", title: "a.ts", kind: "edit" },
      status: "failed",
      content: [{ type: "content", content: { type: "text", text: "oldString not found" } }],
    });
    const line = lineOf(callFromStep(stepOf(recorded(failed)), ended));
    expect([line.outcome, line.detail]).toEqual(["failed", "oldString not found"]);
  });
});

describe("approvals", () => {
  const ask = (
    options: { id: string; label: string }[],
    extra: Partial<AgentRequest> = {},
  ): AgentRequest => ({
    id: "a",
    turnId: "u",
    taskId: "t1",
    kind: "approval",
    prompt: "Run ls?",
    options,
    status: "open",
    answer: null,
    createdAt: 1,
    ...extra,
  });
  const o = (...ids: string[]) => ids.map((id) => ({ id, label: id }));

  it("#5153: a draft a bot asks to save is its card's own, with Allow and Decline and no action", () => {
    const draft = {
      from: "desk@example.com",
      to: ["ferry@example.com"],
      cc: [],
      subject: "Berths",
      body: "From nine.",
    };
    const asked = ask(o("allow_once", "decline"), { action: { kind: "access", draft } });
    const card = approvalCard(asked, null);
    expect(card.draft).toEqual(draft);
    expect(card).not.toHaveProperty("action");
    expect(card.allowedDecisions).toEqual(["allow-once", "deny"]);
    expect(approvalCard(ask(o("allow_once", "decline")), null)).not.toHaveProperty("draft");
  });

  it("offers only the decisions an agent's own options have, and sends that option", () => {
    const codex = ask(o("accept", "acceptForSession", "decline", "cancel"));
    expect(approvalCard(codex, null).allowedDecisions).toEqual(["allow-once", "deny"]);
    const older = ask(o("approved", "approved_for_session", "denied", "abort"));
    expect(optionFor(older, "deny")).toBe("denied");
    const elicitation = ask(o("accept", "decline", "cancel"));
    expect(approvalCard(elicitation, null).allowedDecisions).toEqual(["allow-once", "deny"]);
    expect(optionFor(elicitation, "allow-always")).toBeUndefined();
    expect(approvalCard(ask(o("allow_once", "decline")), null).allowedDecisions).toEqual([
      "allow-once",
      "deny",
    ]);
  });

  it("#5718: a Read from an older engine and a scoped Read both leave shared approvals at once or deny", () => {
    const read = { kind: "tool", tool: "Read" } as const;
    const readScope = { kind: "read_folder", path: "/work/May" } as const;
    for (const action of [{ ...read, exact: true as const }, { ...read, readScope }, read]) {
      const request = ask(o("allow_once", "always_allow", "decline"), { action });
      expect(approvalCard(request, null).allowedDecisions).toEqual(["allow-once", "deny"]);
      expect(optionFor(request, "allow-always")).toBeUndefined();
    }
    expect(allowedActionOf({ ...read, readScope, on: "studio" })).toEqual({
      ...readScope,
      on: "studio",
    });
    expect(allowedActionOf({ ...read, exact: true })).toEqual(read);
  });

  it("#3705: a connector approval from an older engine offers only Allow once and Deny", () => {
    const request = ask(o("allow_once", "always_allow", "decline"), {
      action: { kind: "tool", tool: "mcp__mail__send", exact: true },
    });
    expect(approvalCard(request, null).allowedDecisions).toEqual(["allow-once", "deny"]);
    expect(optionFor(request, "allow-always")).toBeUndefined();
    expect(optionFor(request, "allow-once")).toBe("allow_once");
    expect(optionFor(request, "deny")).toBe("decline");
  });

  it("#7288: Only these files leaves a change of a listed file with just one use, for the bot that has the rule", () => {
    const request = ask(o("allow_once", "always_allow", "decline"), {
      action: { kind: "file_change", paths: ["/work/notes.md"], exact: true },
    });
    const record = { ...empty, requests: [request] };
    const rules = { deny: [], writeOnly: ["notes.md"] };
    const ada = { id: "ada", name: "Ada" };
    const bo = { id: "bo", name: "Bo", rules };
    const offered = (bots: (typeof ada)[]) =>
      transcriptOf("t1", record, 1, undefined, bots).approvals[0]!.allowedDecisions;
    const limited = { ...ada, rules };
    expect(offered([bo, limited])).toEqual(["allow-once", "deny"]);
    expect(offered([bo, ada])).toEqual(["allow-once", "allow-always", "deny"]);
    expect(optionFor(request, "allow-always", rules)).toBeUndefined();
    expect(optionFor(request, "allow-once", rules)).toBe("allow_once");
    expect(optionFor(request, "deny", rules)).toBe("decline");
  });

  it("#7289: the last command that fits offers Always allow and one character more leaves Allow once and Deny", () => {
    const command = (size: number) =>
      ask(o("accept", "acceptForSession", "decline"), {
        action: { kind: "command", command: "x".repeat(size), exact: true },
      });
    expect(approvalCard(command(4096), null).allowedDecisions).toEqual([
      "allow-once",
      "allow-always",
      "deny",
    ]);
    expect(approvalCard(command(4097), null).allowedDecisions).toEqual(["allow-once", "deny"]);
    expect(optionFor(command(4097), "allow-always")).toBeUndefined();
  });

  it("#3705: offers Always allow, the engine's own, only for an exact action, sent as the option that allows once", () => {
    const action = { kind: "command" as const, command: "git status", exact: true as const };
    const exact = ask(o("accept", "acceptForSession", "decline", "cancel"), { action });
    expect(approvalCard(exact, null).allowedDecisions).toEqual([
      "allow-once",
      "allow-always",
      "deny",
    ]);
    expect(optionFor(exact, "allow-always")).toBe("accept");
    expect(
      optionFor(ask(o("allow_once", "always_allow", "decline"), { action }), "allow-always"),
    ).toBe("allow_once");
    const loose = ask(o("allow_once", "always_allow", "decline"), {
      action: { kind: "command", command: "ls" },
    });
    expect(approvalCard(loose, null).allowedDecisions).toEqual(["allow-once", "deny"]);
    // Answered "Always allow", and answered by the engine from the list without a card.
    const answered = ask(o("accept", "decline"), {
      action,
      status: "answered",
      answer: { optionId: "accept", always: true },
    });
    expect(approvalCard(answered, null).decision).toBe("allow-always");
    const standing = ask(o("accept", "decline"), {
      action,
      status: "answered",
      answer: { optionId: "accept", standing: true },
    });
    const record: TaskRecord = { ...empty, requests: [standing] };
    expect(transcriptOf("t1", record, 1).approvals).toEqual([]);
  });

  it("#2531: an Always allow given on another computer keeps which one, for the chat's line", () => {
    const action = { kind: "command" as const, command: "git status", exact: true as const };
    const given = (answer: object) =>
      approvalCard(ask(o("accept", "decline"), { action, status: "answered", answer }), null);
    const always = { optionId: "accept", always: true };
    expect(allowedActionOf(given({ ...always, on: "studio" }).action)).toEqual({
      ...{ kind: "command", command: "git status", on: "studio" },
    });
    expect(given(always).action).toEqual(action);
  });

  it("shows allowed or denied from the option chosen", () => {
    const answered = (optionId: string) =>
      approvalCard(
        ask(o("accept", "decline", "cancel"), { status: "answered", answer: { optionId } }),
        null,
      );
    expect([answered("accept").status, answered("accept").decision]).toEqual([
      "allowed",
      "allow-once",
    ]);
    expect(answered("cancel").status).toBe("denied");
    expect(answered("decline").status).toBe("denied");
  });

  it("draws an option set it does not know as a question with the agent's labels", () => {
    for (const options of [
      [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      [{ id: "ok", label: "OK" }],
    ]) {
      const request = ask(options);
      expect(drawnAs(request)).toBe("question");
      const record: TaskRecord = { ...empty, requests: [request] };
      const transcript = transcriptOf("t1", record, 1);
      expect(transcript.approvals).toEqual([]);
      expect(transcript.questions[0]?.questions[0]?.options.map((option) => option.label)).toEqual(
        options.map((option) => option.label),
      );
    }
  });

  it("#4168: an engine tool's card carries the whole text the engine kept, and says when it was cut", () => {
    const text = "Water the beds.\nThen the pots.";
    expect(approvalCard(ask(o("accept", "decline"), { text }), null).plugin).toMatchObject({
      detail: text,
    });
    expect(approvalCard(ask(o("accept", "decline")), null).plugin).toMatchObject({
      detail: null,
    });
    expect(approvalCard(ask(o("accept", "decline")), null).plugin).not.toHaveProperty("detailCut");
    const cut = ask(o("accept", "decline"), { text: "x".repeat(20_000), textCut: true });
    expect(approvalCard(cut, null).plugin).toMatchObject({ detailCut: true });
    // A card holds all the engine keeps.
    expect(MAX_PLUGIN_DETAIL_CHARS).toBe(CARD_TEXT_MAX_CHARS);
  });

  it("#4168: a card carries a message of any length whenever the app would write part of it as a code", () => {
    for (const char of [
      "\u0007",
      "\u00AD",
      "\u034F",
      "\u200B",
      "\u200D\u200D",
      "\u202E",
      "\u2028",
      "\u2800",
      "\u3164",
      "\uFE0F\uFE0F",
      "\u{E0041}",
      "\u{E0100}\u{E0100}",
    ]) {
      const message = `Hi${char}Bo`;
      expect(firstUnseen(message)).toBeDefined();
      expect(cardText("message_bot", { bot: "Bo", message })).toEqual({ text: message });
    }
    expect(cardText("message_bot", { bot: "Bo", message: "Hi Bo" })).toBeUndefined();
  });
});

describe("the shell and the connection", () => {
  const shell = (title: string): Extract<ServerFrame, { t: "shell" }> => ({
    t: "shell",
    sequence: 4,
    tasks: [{ ...task, title, lastMessageAt: 5, preview: "Hi" }],
    bots: [
      {
        id: "ada",
        name: "Ada",
        label: null,
        createdAt: 1,
        checkIns: 0,
        nextCheckInAt: null,
        picture: null,
        agent: "codex",
        model: null,
        effort: null,
        fast: false,
        permissions: "full",
        subscription: "codex",
        status: "ready",
        failure: null,
        nameBy: null,
        previousName: null,
        renameId: null,
        commandsRev: 0,
        pictureRev: 0,
      },
    ],
    subscriptions: [],
  });
  const read = { gatewayId: "engine", target: 1, connectedAt: 7 };

  it("#8669: the original owner's app knows when the engine gains or loses a team even with People hidden", () => {
    const alone = foldShell(initialState, shell("Garden"), read);
    const shared = foldShell(alone, { ...shell("Garden"), you: { owner: true, you: true } }, read);
    expect(shared.hasTeam).toBe(true);
    expect(foldShell(shared, shell("Garden"), read).hasTeam).toBe(false);
  });

  it("#4315: carries when each action was allowed beside the actions, and nothing from an engine that keeps no times", () => {
    const frame = shell("Garden");
    const allowed = [{ kind: "command" as const, command: "git status" }];
    const folded = (more: object) =>
      foldShell(initialState, { ...frame, bots: [{ ...frame.bots[0]!, ...more }] }, read).bots[0]!;
    expect(folded({ allowed, allowedAt: [5] })).toMatchObject({ allowed, allowedAt: [5] });
    expect(folded({ allowed })).not.toHaveProperty("allowedAt");
  });

  it("#2531: an action allowed on another computer carries which one, and one from the engine's own names none", () => {
    const frame = shell("Garden");
    const action = { kind: "command" as const, command: "git status" };
    const folded = (more: object) =>
      foldShell(initialState, { ...frame, bots: [{ ...frame.bots[0]!, ...more }] }, read).bots[0]!;
    const allowed = [action, action];
    expect(folded({ allowed, allowedOn: [null, "studio"] }).allowed).toEqual([
      action,
      { ...action, on: "studio" },
    ]);
    expect(folded({ allowed }).allowed).toEqual(allowed);
  });

  it("#4315: carries which programs may keep an always of their own, and nothing where none does", () => {
    const frame = shell("Garden");
    const folded = (more: object) =>
      foldShell(initialState, { ...frame, bots: [{ ...frame.bots[0]!, ...more }] }, read).bots[0]!;
    expect(folded({ keptAlways: ["claude"] }).keptAlways).toEqual(["claude"]);
    expect(folded({})).not.toHaveProperty("keptAlways");
  });

  it("#4320: carries what a bot asks about first and what else it can be asked about, and nothing from an engine that doesn't say", () => {
    const frame = shell("Garden");
    const folded = (more: object) =>
      foldShell(initialState, { ...frame, bots: [{ ...frame.bots[0]!, ...more }] }, read).bots[0]!;
    const says = {
      askFirst: ["mcp__mail__send"],
      askStatus: { mcp__mail__send: "bypassable" as const },
      canAsk: { without: ["send_file"], connected: "needs-update" as const },
    };
    expect(folded(says)).toMatchObject(says);
    for (const key of ["askFirst", "askStatus", "canAsk"])
      expect(folded({})).not.toHaveProperty(key);
  });

  it("#5080: carries what a bot works without while it asks first, in the engine's words", () => {
    const frame = shell("Garden");
    const folded = (more: object) =>
      foldShell(initialState, { ...frame, bots: [{ ...frame.bots[0]!, ...more }] }, read).bots[0]!;
    expect(folded({ asksWithout: "Without helpers." }).asksWithout).toBe("Without helpers.");
    expect(folded({})).not.toHaveProperty("asksWithout");
  });

  it("#5570: carries why a bot can't have some models, and nothing for one it isn't about", () => {
    const frame = shell("Garden");
    const folded = (more: object) =>
      foldShell(initialState, { ...frame, bots: [{ ...frame.bots[0]!, ...more }] }, read).bots[0]!;
    const google = {
      ...{ choice: "Turn off Ada's Google access first.", access: "Ada can't use it." },
      agents: { kiro: "Not on Kiro." },
    };
    expect(folded({ google }).google).toEqual(google);
    expect(folded({})).not.toHaveProperty("google");
  });

  it("keeps every part the shell did not change", () => {
    const first = foldShell(initialState, shell("Garden"), read);
    expect(first.tasksByBot.ada?.map((each) => [each.key, each.status])).toEqual([
      ["t1", "running"],
    ]);
    expect(foldShell(first, shell("Garden"), read)).toBe(first);
    const renamed = foldShell(first, shell("Beds"), read);
    expect(renamed.bots).toBe(first.bots);
    expect(renamed.tasksByBot.ada?.[0]?.title).toBe("Beds");
  });

  it("#8323: changing one task keeps the other bot and its list without reading its previews again", () => {
    const frame = shell("Garden");
    let previews = 0;
    frame.bots.push({ ...frame.bots[0]!, id: "pip", name: "Pip" });
    frame.tasks.push({
      ...frame.tasks[0]!,
      id: "p1",
      botId: "pip",
      get preview() {
        previews++;
        return "Hi";
      },
    });
    const first = foldShell(initialState, frame, read);
    previews = 0;
    const changed = { nth: 1, at: [0], gone: [], of: 2 };
    const tasks = [{ ...frame.tasks[0]!, title: "Beds" }, frame.tasks[1]!];
    const next = foldShell(first, { ...frame, tasks, changed }, read);
    expect(next.tasksByBot.ada?.[0]?.title).toBe("Beds");
    expect(next.bots[1]).toBe(first.bots[1]);
    expect(next.tasksByBot.pip).toBe(first.tasksByBot.pip);
    expect(previews).toBe(0);
  });

  it("#8323: incremental task lists match a full fold through random edits, moves, removals and defaults", () => {
    let seed = 8323;
    const pick = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const frame = shell("Garden");
    const base = frame.tasks[0]!;
    const { bots, tasks } = frame;
    bots.push({ ...bots[0]!, id: "pip", name: "Pip" });
    let state = foldShell(initialState, frame, read);
    for (let nth = 1; nth <= 200; nth++) {
      const bot = bots[pick(bots.length)]!;
      const at: number[] = [];
      const gone: string[] = [];
      const action = tasks.length ? pick(5) : 0;
      if (action === 0) {
        at.push(pick(tasks.length + 1));
        tasks.splice(at[0]!, 0, { ...base, id: `new-${nth}`, botId: bot.id });
      } else if (action === 1) {
        gone.push(tasks.splice(pick(tasks.length), 1)[0]!.id);
      } else if (action === 2) {
        bot.model = pick(2) ? "m" : null;
        bot.fast = !bot.fast;
        bot.agent = pick(2) ? "codex" : "claude";
      } else {
        const old = tasks.splice(pick(tasks.length), 1)[0]!;
        at.push(pick(tasks.length + 1));
        tasks.splice(at[0]!, 0, {
          ...old,
          title: String(nth),
          preview: `**${nth}**`,
          pinned: !old.pinned,
          fast: pick(2) ? true : null,
          model: pick(2) ? "own" : null,
          runsOn: { id: String(pick(3)) },
        });
      }
      const changed = { nth, at, gone, of: tasks.length };
      state = foldShell(state, { ...frame, changed }, read);
      expect(state).toEqual(foldShell(initialState, frame, read));
    }
  });

  it("#3612: the shell leaves a missed routine's literal preview out of Markdown cleanup", () => {
    const preview = 'The routine "A_B" was missed at 2026-12-07 07:30 (America/New_York).';
    const frame = shell("Garden");
    const missedRun = {
      kind: "routine-missed" as const,
      routineId: "c1",
      name: "A_B",
      timeZone: "America/New_York",
      dueAt: Date.UTC(2026, 11, 7, 12, 30),
      wallAt: Date.UTC(2026, 11, 7, 7, 30),
    };
    const state = foldShell(
      initialState,
      {
        ...frame,
        tasks: frame.tasks.map((task) => ({ ...task, preview, previewPlain: true, missedRun })),
      },
      read,
    );
    expect(state.tasksByBot.ada?.[0]?.preview).toBe(preview);
    expect(state.tasksByBot.ada?.[0]?.missedRun).toEqual(missedRun);
  });

  it("F-017 lists a task's preview as plain text, without its Markdown marks", () => {
    const markdown = "Done. Here's where things stand:\n- **Groceries:** $412\n- Run `pnpm test`";
    const frame = shell("Garden");
    const state = foldShell(
      initialState,
      { ...frame, tasks: frame.tasks.map((each) => ({ ...each, preview: markdown })) },
      read,
    );
    expect(state.tasksByBot.ada?.[0]?.preview).toBe(
      "Done. Here's where things stand: Groceries: $412 Run pnpm test",
    );
  });

  it("carries whether the local network is on and listens, and nothing else of it", () => {
    const address = [192, 168, 1, 20].join(".");
    const lan = { on: true, listening: true, port: 4791, addresses: [address] };
    const on = foldShell(initialState, { ...shell("Garden"), lan }, read);
    expect(on.connection.lan).toEqual({ on: true, listening: true });
    expect(JSON.stringify(on)).not.toContain(address);
    // The same again keeps the state; a change of what it shows is a new one.
    expect(foldShell(on, { ...shell("Garden"), lan }, read)).toBe(on);
    const off = foldShell(on, { ...shell("Garden"), lan: { on: false, listening: false } }, read);
    expect(off.connection.lan).toEqual({ on: false, listening: false });
    // To the engine's owner alone, why it doesn't listen and the port it keeps there.
    const asOwner = {
      ...initialState,
      connection: { ...initialState.connection, scopes: ["owner"] },
    };
    const taken = { on: true, listening: false, reason: "port-taken" as const, port: 4791 };
    expect(foldShell(asOwner, { ...shell("Garden"), lan: taken }, read).connection.lan).toEqual(
      taken,
    );
    expect(
      foldShell(initialState, { ...shell("Garden"), lan: taken }, read).connection.lan,
    ).toEqual({
      on: true,
      listening: false,
    });
    // An engine that can't listen there gives no `lan`, and the connection shows none.
    expect(foldShell(off, shell("Garden"), read).connection).not.toHaveProperty("lan");
  });

  it("#2112: carries Tailscale to the engine's owner alone, without its address or its command", () => {
    const asOwner = {
      ...initialState,
      connection: { ...initialState.connection, scopes: ["read", "operate", "manage", "owner"] },
    };
    const name = "desk-pc.pictures-only.ts.net";
    const command = "tailscale serve --bg --https=443 http://127.0.0.1:4790";
    const tunnel = {
      looking: false,
      working: false,
      available: true,
      on: true,
      host: name,
      ours: true,
      command,
      leftover: { httpsPort: 8443, command },
    };
    const on = foldShell(asOwner, { ...shell("Garden"), tunnel }, read);
    expect(on.connection.tunnel).toEqual({
      looking: false,
      working: false,
      available: true,
      on: true,
      ours: true,
    });
    expect(JSON.stringify(on)).not.toContain(name);
    expect(JSON.stringify(on)).not.toContain("tailscale serve");
    // The same again keeps the state.
    expect(foldShell(on, { ...shell("Garden"), tunnel }, read)).toBe(on);
    // A paired device, or any connection without the owner's grant, holds only whether it serves
    // the engine and could.
    const paired = foldShell(initialState, { ...shell("Garden"), tunnel }, read);
    expect(paired.connection.tunnel).toEqual({ on: true, available: true });
    expect(JSON.stringify(paired)).not.toContain(name);
    // Only what an engine sends a device, to an owner's connection: no more than it says.
    const device = { on: true, available: true };
    const told = foldShell(asOwner, { ...shell("Garden"), tunnel: device }, read);
    expect(told.connection.tunnel).toStrictEqual(device);
    // Off: whose entry it was goes with it. A reason this app doesn't know is only `failed`.
    const off = { looking: false, working: false, available: true, on: false, ours: true, command };
    expect(foldShell(on, { ...shell("Garden"), tunnel: off }, read).connection.tunnel).toEqual({
      looking: false,
      working: false,
      available: true,
      on: false,
    });
    const unknown = { ...off, available: false, reason: "permission" as never };
    expect(foldShell(on, { ...shell("Garden"), tunnel: unknown }, read).connection.tunnel).toEqual({
      looking: false,
      working: false,
      available: false,
      reason: "failed",
      on: false,
    });
    // An engine without a tunnel gives none, and the connection shows none, the local network's kept.
    const lan = { on: true, listening: true };
    const both = foldShell(on, { ...shell("Garden"), tunnel, lan }, read);
    const gone = foldShell(both, { ...shell("Garden"), lan }, read);
    expect(gone.connection).not.toHaveProperty("tunnel");
    expect(gone.connection.lan).toEqual(lan);
  });

  it("#2112: carries to the owner alone that Turn off waits on an add Tailscale may still finish", () => {
    const asOwner = {
      ...initialState,
      connection: { ...initialState.connection, scopes: ["read", "operate", "manage", "owner"] },
    };
    const command = "tailscale serve --bg --https=443 http://127.0.0.1:4790";
    const pending = {
      looking: false,
      working: false,
      offPending: true as const,
      available: true,
      on: false,
      command,
    };
    expect(
      foldShell(asOwner, { ...shell("Garden"), tunnel: pending }, read).connection.tunnel,
    ).toEqual({ looking: false, working: false, offPending: true, available: true, on: false });
    expect(
      foldShell(initialState, { ...shell("Garden"), tunnel: pending }, read).connection.tunnel,
    ).toEqual({ on: false, available: true });
    const { offPending: _settled, ...settled } = pending;
    expect(
      foldShell(asOwner, { ...shell("Garden"), tunnel: settled }, read).connection.tunnel,
    ).not.toHaveProperty("offPending");
  });

  it("#4124: carries whether Tailscale serves the engine and could, once the engine has looked", () => {
    const tunnelOf = (state: typeof initialState) => state.connection.tunnel;
    const with$ = (
      tunnel:
        | { on: boolean; available: boolean; reason?: "not-found" | "failed" | "unavailable" }
        | undefined,
      from = initialState,
    ) =>
      foldShell(
        from,
        {
          ...shell("Garden"),
          ...(tunnel && { tunnel: { looking: false, working: false, command: "", ...tunnel } }),
        },
        read,
      );
    // Not looked yet: neither there nor missing.
    expect(with$({ on: false, available: false }).connection).not.toHaveProperty("tunnel");
    const missing = with$({ on: false, available: false, reason: "not-found" });
    expect(tunnelOf(missing)).toEqual({ on: false, available: false });
    // As a paired device is told it (#5015).
    expect(with$({ on: false, available: false, reason: "unavailable" }, missing)).toBe(missing);
    const ready = with$({ on: false, available: true }, missing);
    expect(tunnelOf(ready)).toEqual({ on: false, available: true });
    expect(with$({ on: false, available: true }, ready)).toBe(ready);
    // A look that failed says nothing of it, and an engine that can't look gives none.
    const failed = with$({ on: false, available: false, reason: "failed" }, ready);
    expect(failed.connection).not.toHaveProperty("tunnel");
    expect(with$(undefined, ready).connection).not.toHaveProperty("tunnel");
  });

  it("F-713 #2535: carries whether this computer joined another engine, and its move there", () => {
    const moving = {
      joined: true,
      computer: "office.local",
      move: {
        id: "move-1",
        bots: [{ id: "wren", name: "Wren" }],
        moved: 0,
        state: "moving" as const,
        waitsForAllow: true as const,
      },
    };
    const on = foldShell(initialState, { ...shell("Garden"), work: moving }, read);
    expect(on.engineWork).toEqual(moving);
    expect(foldShell(on, { ...shell("Garden"), work: moving }, read)).toBe(on);
    const bots = [{ id: "wren", name: "Wren", closedToAll: true as const }];
    const moved = { ...moving, move: { ...moving.move, bots, moved: 1, state: "moved" as const } };
    delete (moved.move as { waitsForAllow?: true }).waitsForAllow;
    expect(foldShell(on, { ...shell("Garden"), work: moved }, read).engineWork).toEqual(moved);
    // An engine that moves no bots of this computer, as another computer's, gives no `work`.
    expect(foldShell(on, shell("Garden"), read)).not.toHaveProperty("engineWork");
  });

  it("#7319: carries that the engine was copied from another computer, while it says so", () => {
    const from = "the-first-engine";
    const asks = {
      ...shell("Garden"),
      ...{ copied: "asking" as const, copiedFrom: from, copiedPhones: true as const },
    };
    const on = foldShell(initialState, asks, read);
    expect(on.engineCopied).toEqual({ state: "asking", from, phones: true });
    expect(foldShell(on, asks, read)).toBe(on);
    const elsewhere = { ...shell("Garden"), copied: "not-here" as const };
    expect(foldShell(on, elsewhere, read).engineCopied).toEqual({ state: "not-here" });
    // Its bots work there since: this computer's own app still knows where it was copied from.
    const works = { ...shell("Garden"), copiedFrom: from };
    expect(foldShell(on, works, read).engineCopied).toEqual({ from });
    expect(foldShell(on, shell("Garden"), read)).not.toHaveProperty("engineCopied");
  });

  it("#1649: says whether a bot can check another, as each welcome does", () => {
    const welcome = {
      ...{ t: "welcome" as const, protocol: 1, engineId: "engine", startId: "s" },
      ...{ version: "0.0.0", scopes: [] },
    };
    const on = welcomed(initialState.connection, { ...welcome, checksBots: true }, 9);
    expect(on.checksBots).toBe(true);
    // An engine from before it says nothing, and leaves none from the one before.
    expect(welcomed(on, welcome, 10).checksBots).toBe(false);
  });

  it("says what the engine let this device do, or why it refused", () => {
    const welcome = {
      t: "welcome",
      protocol: 1,
      engineId: "engine",
      startId: "s",
      version: "0.0.0",
      scopes: ["read", "operate"],
    } as const;
    const connection = welcomed(
      initialState.connection,
      { ...welcome, scopes: [...welcome.scopes] },
      9,
    );
    expect(connection).toMatchObject({
      status: "connected",
      gatewayId: "engine",
      canOperate: true,
      canManage: false,
      connectedAt: 9,
      hello: 1,
      pushKinds: false,
      pushOffUntil: false,
      pushBotCode: false,
      pushWidgets: false,
      pushActivities: false,
      routineRestore: false,
      macComputer: false,
    });
    const manager = welcomed(connection, { ...welcome, scopes: ["manage"], macComputer: true }, 10);
    expect(manager.macComputer).toBe(true);
    const grants = welcomed(
      manager,
      { ...welcome, scopes: ["manage"], macComputer: true, macAccessOnly: true },
      11,
    );
    expect(grants.macAccessOnly).toBe(true);
    expect(
      welcomed(grants, { ...welcome, scopes: ["manage"], macComputer: true }, 12).macAccessOnly,
    ).toBe(false);
    const screen = welcomed(
      connection,
      { ...welcome, scopes: ["manage"], virtualScreen: true },
      10,
    );
    expect(screen.virtualScreen).toBe(true);
    expect(welcomed(screen, { ...welcome, scopes: ["manage"] }, 11).virtualScreen).toBe(false);
    expect(
      welcomed(screen, { ...welcome, scopes: ["read"], virtualScreen: true }, 11).virtualScreen,
    ).toBe(false);
    expect(welcomed(manager, { ...welcome, scopes: ["manage"] }, 11).macComputer).toBe(false);
    expect(
      welcomed(manager, { ...welcome, scopes: ["read"], macComputer: true }, 11).macComputer,
    ).toBe(false);
    expect(
      welcomed(initialState.connection, { ...welcome, scopes: [], pushKinds: true }, 9).pushKinds,
    ).toBe(true);
    expect(
      welcomed(connection, { ...welcome, scopes: [], pushActivities: true }, 10),
    ).toMatchObject({ pushWidgets: false, pushActivities: true });
    // An engine that keeps a deleted routine to put back says so; one from before says nothing.
    expect(
      welcomed(initialState.connection, { ...welcome, scopes: [], routineRestore: true }, 9)
        .routineRestore,
    ).toBe(true);
    expect(refusal("protocol")).toMatchObject({
      code: "PROTOCOL_MISMATCH",
      protocol: { gateway: null, client: 1 },
    });
  });
});

describe("the subscription a failed turn ran on", () => {
  const sent = event("message.sent", {
    messageId: "m1",
    role: "person",
    text: "Hi",
    ordinal: 1,
    startsTurn: "u1",
  });
  const errorOf = (record: TaskRecord) => transcriptOf("t1", record, 5).runs[0]?.error;

  it("is the one its begin named, live, and on the run's error once it fails", () => {
    const began = event("turn.began", { turnId: "u1", canSteer: false, subscriptionId: "work" });
    const record = applyEvents(empty, [sent, began]);
    expect(record.turns[0]?.subscriptionId).toBe("work");
    const ended = applyEvents(record, [
      event("turn.ended", {
        turnId: "u1",
        status: "failed",
        failureKind: "home-changed",
        failureMessage: "Work's folder has moved or changed.",
        subscriptionId: "work",
      }),
    ]);
    expect(errorOf(ended)).toEqual({
      message: "Work's folder has moved or changed.",
      kind: "home-changed",
      subscription: "work",
    });
  });

  it("is kept from the begin when the end doesn't repeat it, and the usage limit's reset with it", () => {
    const record = applyEvents(empty, [
      sent,
      event("turn.began", { turnId: "u1", canSteer: false, subscriptionId: "work" }),
      event("turn.ended", {
        turnId: "u1",
        status: "failed",
        failureKind: "usage-limit",
        failureMessage: "Out.",
        resetsAt: 4000,
      }),
    ]);
    expect(errorOf(record)).toEqual({
      message: "Out.",
      kind: "usage-limit",
      resetsAt: 4000,
      subscription: "work",
    });
  });

  it("is unknown for a turn an engine from before kept, live or read back", () => {
    const live = applyEvents(empty, [
      sent,
      event("turn.began", { turnId: "u1", canSteer: false }),
      event("turn.ended", { turnId: "u1", status: "failed", failureKind: "other" }),
    ]);
    expect(errorOf(live)).not.toHaveProperty("subscription");
    const snapshot = (subscriptionId?: unknown) =>
      fromSnapshot({
        t: "task.snapshot",
        taskId: "t1",
        sequence: 4,
        task,
        messages: [],
        turns: [
          {
            id: "u1",
            taskId: "t1",
            messageId: "m1",
            status: "failed",
            canSteer: false,
            stopRequested: false,
            stopReason: null,
            handed: true,
            failureKind: "usage-limit",
            failureMessage: "Out.",
            resetsAt: null,
            createdAt: 1,
            startedAt: 1,
            endedAt: 2,
            ...(subscriptionId === undefined ? {} : { subscriptionId }),
          } as never,
        ],
        items: [],
        requests: [],
        earlier: false,
      });
    expect(errorOf(snapshot())).not.toHaveProperty("subscription");
    expect(errorOf(snapshot(""))).not.toHaveProperty("subscription");
    expect(errorOf(snapshot(7))).not.toHaveProperty("subscription");
    expect(errorOf(snapshot("side"))).toMatchObject({ subscription: "side" });
  });
});

describe("a turn's reply", () => {
  /** A turn that wrote "Two folders were" and then ended as `status`. */
  const ended = (status: "finished" | "stopped" | "failed") =>
    transcriptOf(
      "t1",
      applyEvents(empty, [
        event("message.sent", {
          messageId: "m1",
          role: "person",
          text: "Check the backup",
          ordinal: 1,
          startsTurn: "u1",
        }),
        event("turn.began", { turnId: "u1", canSteer: false }),
        event("bot.message", {
          messageId: "b1",
          turnId: "u1",
          text: "Two folders were",
          status: "streaming",
          ordinal: 2,
        }),
        event("turn.ended", {
          turnId: "u1",
          status,
          ...(status === "failed" ? { failureMessage: "The agent stopped answering." } : {}),
        }),
      ]),
      5,
    );

  it("is complete only when its turn finished; stopped or failed, it was cut short", () => {
    expect(ended("finished").runs[0]?.textComplete).toBe(true);
    expect(ended("stopped").runs[0]?.textComplete).toBe(false);
    expect(ended("failed").runs[0]?.textComplete).toBe(false);
  });

  it("is drawn whole once its turn ends, marked Incomplete when a failure cut it short; a stop's note says it for a stop (#2430)", () => {
    for (const status of ["finished", "stopped", "failed"] as const) {
      const transcript = ended(status);
      const run = transcript.runs[0]!;
      // Nothing is still being written: the words are in the conversation at once.
      expect(transcript.live).toBeNull();
      expect(transcript.items.map((item) => item.id)).toEqual(["m1", "b1"]);
      expect(cutRow(run, transcript.items, null)).toEqual(
        status === "failed" ? { kind: "incomplete", itemId: "b1" } : null,
      );
    }
  });

  it("is the one being written while its turn runs", () => {
    const record = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Check the backup",
        ordinal: 1,
        startsTurn: "u2",
      }),
      event("turn.began", { turnId: "u2", canSteer: false }),
    ]);
    const writing = applyLive(record, {
      taskId: "t1",
      turnId: "u2",
      messageId: "b2",
      text: "Two folders",
    });
    const transcript = transcriptOf("t1", writing, 5);
    expect(transcript.runs[0]?.textComplete).toBe(false);
    expect(transcript.live).toEqual({ runId: "u2", text: "Two folders" });
  });
});

describe("an ended run while the next turn's reply streams (#2590)", () => {
  const call = { turnId: "u1", itemId: "i1", kind: "tool_call", title: "message_bot" };
  const record = applyEvents(empty, [
    event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Ask Pip",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("item.changed", { ...call, status: "completed", startedTaskId: "t9" }),
    event("request.changed", {
      turnId: "u1",
      requestId: "q",
      kind: "question",
      prompt: "Which?",
      options: [{ id: "a", label: "A" }],
      status: "open",
    }),
    event("bot.message", {
      messageId: "b1",
      turnId: "u1",
      text: "Asked.",
      status: "whole",
      ordinal: 2,
      callsBefore: 1,
    }),
    event("turn.ended", { turnId: "u1", status: "finished" }),
    event("message.sent", {
      messageId: "m2",
      role: "person",
      text: "And then?",
      ordinal: 3,
      startsTurn: "u2",
    }),
    event("turn.began", { turnId: "u2", canSteer: false }),
  ]);
  const streaming = (text: string) =>
    applyLive(record, { taskId: "t1", turnId: "u2", messageId: "b2", text });
  const bots = [
    { id: "ada", name: "Ada" },
    { id: "pip", name: "Pip" },
  ];
  const runs = (held: TaskRecord, named = bots) =>
    transcriptOf("t1", held, 5, undefined, named, { pip: [{ key: "t9" }] }).runs;

  it("keeps the same run while the reply streams", () => {
    const before = runs(streaming("Pip"));
    const after = runs(streaming("Pip said"));
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[1]?.text).toBe("Pip said");
  });

  it("is made again when its own part changes: a step, a card, the bot it messaged", () => {
    const held = streaming("Pip");
    /** The ended run folded from `change`, checked against the one `held` folds just before. */
    const changed = (change: TaskRecord, named = bots) => {
      const kept = runs(held)[0];
      const run = runs(change, named)[0];
      expect(run).not.toBe(kept);
      return run;
    };
    expect(runs(held)[0]?.steps[0]?.messaged).toEqual({ botId: "pip", taskId: "t9" });
    expect(runs(held)[0]?.pendingCards).toHaveLength(1);

    const stepped = changed(
      applyEvents(held, [
        event("item.changed", {
          ...call,
          status: "completed",
          detail: "Sent",
          startedTaskId: "t9",
        }),
      ]),
    );
    expect(stepped?.steps[0]?.result?.text).toBe("Sent");

    const answered = changed(
      applyEvents(held, [
        event("request.answered", { turnId: "u1", requestId: "q", answer: { optionId: "a" } }),
      ]),
    );
    expect(answered?.pendingCards).toEqual([]);
    expect(answered?.closedCards).toMatchObject([{ id: "u1:q", reason: "answered" }]);

    const renamed = changed(held, [bots[0]!, { id: "pip", name: "Pippa" }]);
    expect(renamed?.steps[0]?.args).toEqual({ label: "Pippa" });
  });

  it("is made again when the task is read again with a changed step and a new one", () => {
    const held = streaming("Pip");
    const kept = runs(held)[0];
    const sent = held.items[0]!;
    // The same turn rows, as a store that keeps a row nothing changed in would give them.
    const reread = fromSnapshot(
      {
        t: "task.snapshot",
        taskId: "t1",
        sequence: held.sequence,
        task: held.task,
        messages: [...held.messages],
        turns: [...held.turns],
        items: [
          { ...sent, detail: "Sent" },
          { ...sent, id: "i2", kind: "command", title: "ls", ordinal: 2 },
        ],
        requests: [...held.requests],
        earlier: false,
      },
      held,
    );
    const transcript = transcriptOf("t1", reread, 5, undefined, bots, { pip: [{ key: "t9" }] });
    expect(transcript.runs[0]).not.toBe(kept);
    expect(transcript.runs[0]?.steps.map((step) => step.result?.text)).toEqual(["Sent", ""]);
    // The reply came after the first call alone, as the engine kept it: a read says so too.
    expect(transcript.items.find((item) => item.id === "b1")?.followsCall).toBe("i1");
  });
});

describe("a turn's reply's place", () => {
  type Step =
    | { bot: string }
    | { command: string }
    | { steer: string }
    | { from: string }
    | { end: true };
  /** A turn of `steps` in the engine's order, as this client saw them happen. */
  const turn = (steps: Step[]) => {
    let ordinal = 1;
    let items = 0;
    const events = [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Read your instructions",
        ordinal: ordinal++,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: true }),
      ...steps.map((step) =>
        "bot" in step
          ? event("bot.message", {
              messageId: `b${ordinal}`,
              turnId: "u1",
              text: step.bot,
              status: "whole",
              ordinal: ordinal++,
              callsBefore: items,
            })
          : "command" in step
            ? event("item.changed", {
                turnId: "u1",
                itemId: `i${++items}`,
                kind: "command",
                status: "completed",
                title: step.command,
                detail: "# Ada",
              })
            : "steer" in step
              ? event("message.sent", {
                  messageId: `s${ordinal}`,
                  role: "person",
                  text: step.steer,
                  status: "steered",
                  turnId: "u1",
                  ordinal: ordinal++,
                  callsBefore: items,
                })
              : "from" in step
                ? event("message.sent", {
                    messageId: `f${ordinal}`,
                    role: "bot",
                    text: step.from,
                    fromBot: "pip",
                    ordinal: ordinal++,
                  })
                : event("turn.ended", { turnId: "u1", status: "finished" }),
      ),
    ];
    return {
      record: applyEvents(empty, events),
      transcript: transcriptOf("t1", applyEvents(empty, events), 5),
    };
  };
  /** How many times each bot message is drawn: by its row, unless the run draws it instead. */
  const drawnTimes = (transcript: ReturnType<typeof transcriptOf>) => {
    const run = transcript.runs[0]!;
    const hidden = replyRow(run, transcript.items)?.itemId;
    const counts = new Map<string, number>();
    for (const item of transcript.items)
      if (item.role === "assistant" && item.id !== hidden) counts.set(item.id, 1);
    if (run.text !== "" && run.textItemId !== null)
      counts.set(run.textItemId, (counts.get(run.textItemId) ?? 0) + 1);
    return counts;
  };
  const READ = { command: "cat AGENTS.md" };
  const REPLY = { bot: "The beds want water." };
  const END = { end: true } as const;

  it("is the reply's row, after the calls, while the turn runs and after it ends", () => {
    for (const steps of [
      [READ, REPLY],
      [READ, REPLY, END],
    ]) {
      const { transcript } = turn(steps);
      const run = transcript.runs[0]!;
      expect(run.text).toBe("The beds want water.");
      expect(run.textComplete).toBe(true);
      expect(replyRow(run, transcript.items)).toEqual({ itemId: "b2", block: 0 });
      expect([...drawnTimes(transcript).values()]).toEqual([1]);
      // Nothing is being written, so nothing is drawn as still coming.
      expect(transcript.live).toBeNull();
    }
  });

  it.each([
    ["text, a call, a reply, another call", [{ bot: "Reading them." }, READ, REPLY, READ]],
    ["text, a call, a reply", [{ bot: "Reading them." }, READ, REPLY]],
    ["a steer before the reply", [READ, { steer: "Only the first part" }, REPLY]],
    ["a message from another bot before the reply", [READ, { from: "Pip says hi." }, REPLY]],
    ["text written before its call", [{ bot: "I'll read it." }, READ]],
  ] as const)("draws each message once, with %s, running and ended", (_, steps) => {
    for (const shape of [[...steps], [...steps, END]]) {
      const { transcript } = turn(shape as Step[]);
      const run = transcript.runs[0]!;
      expect([...drawnTimes(transcript).values()].every((n) => n === 1)).toBe(true);
      // Not known to be the reply: history draws it where it stands, never the run.
      expect(run.text).toBe("");
      expect(replyRow(run, transcript.items)).toBeNull();
    }
  });

  it("is claimed from a read of the task as from its events, never for a message the engine kept no place of", () => {
    const { record } = turn([READ, REPLY, END]);
    const read = (messages: readonly Message[]) =>
      transcriptOf(
        "t1",
        fromSnapshot({
          t: "task.snapshot",
          taskId: "t1",
          sequence: record.sequence,
          task: record.task,
          messages: [...messages],
          turns: [...record.turns],
          items: [...record.items],
          requests: [...record.requests],
          earlier: record.earlier,
        }),
        5,
      );
    const opened = read(record.messages);
    expect(replyRow(opened.runs[0]!, opened.items)).toEqual({ itemId: "b2", block: 0 });
    // A message from before the engine kept where it came into its turn.
    const older = read(record.messages.map(({ callsBefore: _, ...message }) => message));
    expect(older.runs[0]!.text).toBe("");
    expect(replyRow(older.runs[0]!, older.items)).toBeNull();
  });

  it("a message brought over with no reply after it has no line that says the bot finished; one sent here has", () => {
    const people = [
      { id: "m1", writerUnknown: true, broughtOver: true },
      { id: "m2", broughtOver: true },
      { id: "m3" },
    ] as const;
    const at = (index: number) => ({ taskId: "t1", createdAt: index, ordinal: index });
    const record = fromSnapshot({
      ...{ t: "task.snapshot", taskId: "t1", sequence: 1, task: null, earlier: false },
      ...{ items: [], requests: [] },
      messages: people.map((each, index) => ({
        ...{ role: "person", text: "Hello?", status: "sent", turnId: null, fromBot: null },
        ...{ file: null, files: [], links: [], checkInId: null, line: null, reactions: [] },
        ...{ commandId: null, ...at(index), ...each },
      })),
      turns: people.map(({ id }, index) => ({
        ...{ id: `t-${id}`, messageId: id, status: "finished", canSteer: false, handed: true },
        ...{ stopRequested: false, startedAt: index, endedAt: index, failureKind: null },
        ...{ failureMessage: null, resetsAt: null, stopReason: null, ...at(index) },
      })),
    });
    const transcript = transcriptOf("t1", record, 5);
    expect(transcript.runs.map((run) => unansweredMessage(run, transcript))).toEqual([
      null,
      null,
      "m3",
    ]);
    expect(transcript.items.map((each) => [each.writerUnknown, each.broughtOver])).toEqual([
      [true, true],
      [undefined, true],
      [undefined, undefined],
    ]);
  });

  it("keeps where a steer came into its turn, and forgets it once the steer gets a turn of its own", () => {
    const steered = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Go",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: true }),
      event("item.changed", {
        turnId: "u1",
        itemId: "i1",
        kind: "command",
        status: "completed",
        title: "ls",
      }),
      event("message.sent", {
        messageId: "m2",
        role: "person",
        text: "Then",
        ordinal: 2,
        startsTurn: "u2",
      }),
      event("message.steered", {
        messageId: "m2",
        queuedTurnId: "u2",
        turnId: "u1",
        callsBefore: 1,
      }),
    ]);
    const m2 = (held: TaskRecord) => held.messages.find((message) => message.id === "m2");
    expect(m2(steered)).toMatchObject({ status: "steered", turnId: "u1", callsBefore: 1 });
    const requeued = applyEvents(steered, [
      event("turn.queued", { turnId: "u3", messageId: "m2" }),
    ]);
    expect(m2(requeued)).toMatchObject({ status: "sent", turnId: null });
    expect(m2(requeued)).not.toHaveProperty("callsBefore");
  });

  it("#6093: a message the bot's program answers late is back in its run as taken, or stays failed with nothing to check first", () => {
    const line = "Codex hasn't said whether Ada got this.";
    const failed = { status: "failed", failureKind: "other" };
    const unsaid = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Go",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: true }),
      event("message.sent", {
        messageId: "m2",
        role: "person",
        text: "Then",
        ordinal: 2,
        status: "steered",
        turnId: "u1",
      }),
      event("message.handed", { messageId: "m2" }),
      event("turn.queued", { turnId: "u2", messageId: "m2", handed: true }),
      event("turn.ended", {
        ...{ turnId: "u2", ...failed, handed: true },
        ...{ failureMessage: line, failureDetail: line },
      }),
    ]);
    expect(unsaid.turns[1]).toMatchObject({ ...failed, failureDetail: line });
    const back = event("message.steered", { messageId: "m2", queuedTurnId: "u2", turnId: "u1" });
    const taken = applyEvents(unsaid, [back, event("message.handed", { messageId: "m2" })]);
    expect(taken.turns.map((turn) => turn.id)).toEqual(["u1"]);
    expect(taken.messages[1]).toMatchObject({ status: "steered", turnId: "u1", handed: true });
    const refused = applyEvents(unsaid, [
      back,
      event("turn.queued", { turnId: "u3", messageId: "m2", handed: false }),
      event("turn.ended", { turnId: "u3", ...failed, failureMessage: "no turn", handed: false }),
    ]);
    expect(refused.turns.map((turn) => turn.id)).toEqual(["u1", "u3"]);
    expect(refused.turns[1]).toMatchObject({ ...failed, failureMessage: "no turn", handed: false });
    expect(refused.turns[1]).not.toHaveProperty("failureDetail");
    expect(refused.messages[1]).toMatchObject({ status: "sent", turnId: null });
  });

  it("F-616: a steer the turn ended without answering has the line under it; an answered one has none", () => {
    const STEER = { steer: "Only the first part" };
    const unanswered = (steps: Step[]) => {
      const { transcript } = turn(steps);
      return unansweredMessage(transcript.runs[0]!, transcript);
    };
    expect(unanswered([STEER, END])).toBe("s2");
    expect(unanswered([STEER, READ, END])).toBe("s2");
    expect(unanswered([STEER])).toBeNull();
    expect(unanswered([STEER, REPLY, END])).toBeNull();
  });
});

describe("F-616: what a turn gave the person with no message of its own", () => {
  // Ada's task t1. Ada's message_bot started Pip's task p2; its start_task started Ada's own a1.
  const bots = [
    { id: "ada", name: "Ada" },
    { id: "pip", name: "Pip" },
  ];
  const tasks = { ada: [{ key: "t1" }, { key: "a1" }], pip: [{ key: "p2" }] };
  type Step = "steer" | "command" | "messaged" | "started" | "asked";
  /** A turn of `steps` in the engine's order, as this client saw them happen, ended. */
  const ended = (steps: Step[]) => {
    let n = 1;
    const call = (title: string, startedTaskId?: string) =>
      event("item.changed", {
        turnId: "u1",
        itemId: `i${n++}`,
        kind: startedTaskId === undefined ? "command" : "tool_call",
        status: "completed",
        title,
        ...(startedTaskId === undefined ? {} : { startedTaskId }),
      });
    const events = [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Sort the photos",
        ordinal: n++,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: true }),
      ...steps.flatMap((step) => {
        if (step === "steer")
          return [
            event("message.sent", {
              messageId: "s1",
              role: "person",
              text: "Only this year's",
              status: "steered",
              turnId: "u1",
              ordinal: n++,
            }),
          ];
        if (step === "command") return [call("ls photos")];
        if (step === "messaged") return [call("message_bot", "p2")];
        if (step === "started") return [call("start_task", "a1")];
        const asked = { turnId: "u1", requestId: `q${n++}` };
        return [
          event("request.changed", {
            ...asked,
            kind: "question",
            prompt: "Which year?",
            options: [{ id: "a", label: "This one" }],
            status: "open",
          }),
          event("request.answered", { ...asked, answer: { optionId: "a" } }),
        ];
      }),
      event("turn.ended", { turnId: "u1", status: "finished" }),
    ];
    return applyEvents(empty, events);
  };
  const lineUnder = (record: TaskRecord) => {
    const transcript = transcriptOf("t1", record, 5, undefined, bots, tasks);
    return unansweredMessage(transcript.runs[0]!, transcript);
  };
  const GIVEN: Step[] = ["messaged", "started", "asked"];

  it("F-616: a Messaged call, a started task or a question is the turn's reply: no line", () => {
    const messaged = transcriptOf("t1", ended(["messaged"]), 5, undefined, bots, tasks);
    expect(messaged.runs[0]!.steps[0]!.messaged).toEqual({ botId: "pip", taskId: "p2" });
    for (const given of GIVEN) expect(lineUnder(ended([given]))).toBeNull();
  });

  it("F-616: one after a steer is the steer's reply: no line", () => {
    for (const given of GIVEN) expect(lineUnder(ended(["steer", given]))).toBeNull();
  });

  it("F-616: one before a steer does not answer it: the line under the steer", () => {
    for (const given of GIVEN) expect(lineUnder(ended([given, "steer"]))).toBe("s1");
  });

  it("F-616: commands alone answer nothing: the line under the message, or under the steer", () => {
    expect(lineUnder(ended(["command"]))).toBe("m1");
    expect(lineUnder(ended(["steer", "command"]))).toBe("s1");
    expect(lineUnder(ended(["command", "steer", "command"]))).toBe("s1");
  });

  it("#3888: a run another bot's message started, ended with no reply, has the line under that message", () => {
    const record = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Sort the photos",
        ordinal: 1,
        startsTurn: "u1",
        fromBot: "pip",
      }),
      event("turn.began", { turnId: "u1", canSteer: true }),
      event("turn.ended", { turnId: "u1", status: "finished" }),
    ]);
    expect(lineUnder(record)).toBe("m1");
  });

  it("F-616: a call read from a snapshot, whose place against the steer is not known, counts: no line", () => {
    const record = ended(["messaged", "steer"]);
    const snapshot = fromSnapshot({
      t: "task.snapshot",
      taskId: "t1",
      sequence: record.sequence,
      task: record.task!,
      messages: [...record.messages],
      turns: [...record.turns],
      items: [...record.items],
      requests: [...record.requests],
      earlier: false,
    });
    expect(lineUnder(snapshot)).toBeNull();
  });
});

describe("who wrote a message", () => {
  // Otto's task t1 that Pip started with message_bot from its task p1.
  const started = fromSnapshot({
    t: "task.snapshot",
    taskId: "t1",
    sequence: 0,
    task: { ...task, startedBy: { botId: "pip", taskId: "p1", depth: 1 } },
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const sent = (id: string, turnId: string, ordinal: number, from: Record<string, unknown> = {}) =>
    event("message.sent", {
      messageId: id,
      role: "person",
      text: id,
      ordinal,
      startsTurn: turnId,
      ...from,
    });
  const fromPip = (record: TaskRecord) =>
    transcriptOf("t1", record, 5).interSession.map((message) => [
      message.itemId,
      message.senderAgentId,
      message.sourceSessionKey,
    ]);

  it("#4033: a streaming update keeps unchanged transcript lists and tools", () => {
    const record = applyEvents(started, [
      sent("m1", "u1", 1, { fromBot: "pip" }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      sent("m2", "u2", 2),
    ]);
    const before = transcriptOf("t1", record, 5);
    const writing = applyEvents(record, [
      event("bot.message", {
        messageId: "b1",
        turnId: "u1",
        text: "Hello",
        status: "streaming",
        ordinal: 3,
      }),
    ]);
    const after = transcriptOf("t1", writing, 6, undefined, [], {}, before);
    expect(after.live?.text).toBe("Hello");
    expect(after.items).toBe(before.items);
    expect(after.outbox).toBe(before.outbox);
    expect(after.interSession).toBe(before.interSession);
    expect(after.mcpTools).toBe(before.mcpTools);

    const edited = { ...record, messages: record.messages.map((m) => ({ ...m, text: "Edited" })) };
    const previous = { ...after, mcpTools: { read: { server: "files", tool: "read" } } };
    const changed = transcriptOf("t1", edited, 7, undefined, [], {}, previous);
    expect(changed.items).not.toBe(after.items);
    expect(changed.items[0]?.blocks[0]).toMatchObject({ text: "Edited" });
    expect(changed.outbox).not.toBe(after.outbox);
    expect(changed.outbox[0]?.text).toBe("Edited");
    expect(changed.interSession).not.toBe(after.interSession);
    expect(changed.interSession[0]?.text).toBe("Edited");
    expect(changed.mcpTools).toEqual({});
  });

  it("F-125: another bot's message is that bot's, live; the person's after it stays theirs", () => {
    const record = applyEvents(started, [
      sent("m1", "u1", 1, { fromBot: "pip" }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      event("turn.ended", { turnId: "u1", status: "finished" }),
      sent("m2", "u2", 2),
    ]);
    expect(fromPip(record)).toEqual([["m1", "pip", "p1"]]);
    expect(transcriptOf("t1", record, 5).outbox.map((message) => message.id)).toEqual(["m2"]);
  });

  it("a reply that came back is the replying bot's, from the task it was written in, live and from the record", () => {
    // Pip's own task p1, which Otto's reply came back to from Otto's task t1.
    const own = fromSnapshot({
      t: "task.snapshot",
      taskId: "p1",
      sequence: 0,
      task: { ...task, id: "p1", botId: "pip" },
      messages: [],
      turns: [],
      items: [],
      requests: [],
      earlier: false,
    });
    const live = applyEvents(own, [
      { ...sent("r1", "u1", 1, { fromBot: "otto", fromTask: "t1" }), taskId: "p1" },
    ]);
    const back = (record: TaskRecord) =>
      transcriptOf("p1", record, 5).interSession.map((message) => [
        message.itemId,
        message.senderAgentId,
        message.sourceSessionKey,
      ]);
    expect(back(live)).toEqual([["r1", "otto", "t1"]]);
    const read = fromSnapshot({
      t: "task.snapshot",
      taskId: "p1",
      sequence: 1,
      task: { ...task, id: "p1", botId: "pip" },
      messages: [...live.messages],
      turns: [],
      items: [],
      requests: [],
      earlier: false,
    });
    expect(read.messages[0]?.fromTask).toBe("t1");
    expect(back(read)).toEqual([["r1", "otto", "t1"]]);
  });

  it("F-125: the same, read back from the record after a restart", () => {
    const message = (id: string, fromBot: string | null) => ({
      id,
      taskId: "t1",
      role: "person",
      text: id,
      status: "sent",
      turnId: null,
      fromBot,
      file: null,
      files: [],
      links: [],
      checkInId: null,
      line: null,
      reactions: [],
      commandId: null,
      createdAt: 1,
      ordinal: id === "m1" ? 1 : 2,
    });
    const record = fromSnapshot({
      t: "task.snapshot",
      taskId: "t1",
      sequence: 4,
      task: { ...task, startedBy: { botId: "pip", taskId: "p1", depth: 1 } },
      messages: [message("m1", "pip"), message("m2", null)],
      turns: [],
      items: [],
      requests: [],
      earlier: false,
    });
    expect(fromPip(record)).toEqual([["m1", "pip", "p1"]]);
    expect(transcriptOf("t1", record, 5).items.map((item) => [item.id, item.role])).toEqual([
      ["m1", "user"],
      ["m2", "user"],
    ]);
  });

  it("F-125: names the bot as the bots list does, in its card", () => {
    const record = applyEvents(started, [
      sent("m1", "u1", 1, { fromBot: "pip" }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      event("item.changed", {
        turnId: "u1",
        itemId: "i1",
        kind: "command",
        status: "completed",
        title: "df -h",
      }),
    ]);
    const transcript = transcriptOf("t1", record, 5, undefined, [{ id: "pip", name: "Pip" }]);
    expect(transcript.interSession[0]?.senderLabel).toBe("Pip");
  });

  it("F-437: names the task it came from only when the task says that bot started it", () => {
    const record = applyEvents(empty, [sent("m1", "u1", 1, { fromBot: "pip" })]);
    expect(fromPip(record)).toEqual([["m1", "pip", null]]);
  });

  it("F-125: a bot's own check-in is never another bot's message", () => {
    const record = applyEvents(started, [sent("m1", "u1", 1, { checkInId: "c1", fromBot: "ada" })]);
    expect(fromPip(record)).toEqual([]);
  });

  it("F-125: another bot's queued message never waits in the person's outbox; theirs does", () => {
    const record = applyEvents(started, [
      sent("m1", "u1", 1),
      event("turn.began", { turnId: "u1", canSteer: false }),
      sent("m2", "u2", 2, { fromBot: "marlow" }),
      sent("m3", "u3", 3),
    ]);
    const transcript = transcriptOf("t1", record, 5);
    expect(transcript.outbox.map((message) => message.id)).toEqual(["m3"]);
    expect(transcript.items.map((item) => item.id)).toEqual(["m1", "m2"]);
    expect(fromPip(record)).toEqual([["m2", "marlow", null]]);
  });

  it("F-125: in a task the bot started itself, the person's messages are theirs", () => {
    const own = fromSnapshot({
      t: "task.snapshot",
      taskId: "t1",
      sequence: 0,
      task: { ...task, startedBy: { botId: "ada", taskId: "a1", depth: 1 } },
      messages: [],
      turns: [],
      items: [],
      requests: [],
      earlier: false,
    });
    const record = applyEvents(own, [
      sent("m1", "u1", 1),
      event("turn.began", { turnId: "u1", canSteer: false }),
      event("turn.ended", { turnId: "u1", status: "finished" }),
      sent("m2", "u2", 2),
    ]);
    expect(fromPip(record)).toEqual([]);
  });
});

describe("a message to another bot", () => {
  // Ada's task t1. Pip's task p2 and Quill's q3 were started by Ada's calls; a1 is Ada's own.
  const bots = [
    { id: "ada", name: "Ada" },
    { id: "pip", name: "Pip" },
    { id: "quill", name: "Quill" },
  ];
  const tasks = {
    ada: [{ key: "t1" }, { key: "a1" }],
    pip: [{ key: "p2" }],
    quill: [{ key: "q3" }],
    // A bot the state does not list.
    gone: [{ key: "g4" }],
  };
  const began = [
    event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Ask the others",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: false }),
  ];
  const call = (
    itemId: string,
    title: string,
    status: string,
    startedTaskId?: string,
    detail?: string,
  ) =>
    event("item.changed", {
      turnId: "u1",
      itemId,
      kind: "tool_call",
      status,
      title,
      ...(detail === undefined ? {} : { detail }),
      ...(startedTaskId === undefined ? {} : { startedTaskId }),
    });
  const cards = (record: TaskRecord) =>
    selectMessageCards(transcriptOf("t1", record, 5, undefined, bots, tasks), {}).botMessages.map(
      (card) => [card.toolCallId, card.recipient, card.state],
    );
  const recipientRuns = (record: TaskRecord) =>
    selectMessageCards(transcriptOf("t1", record, 5, undefined, bots, tasks), {}).botMessages.map(
      (card) => card.recipientRunId,
    );
  const to = (botId: string, sessionKey: string) => ({
    agentId: botId,
    sessionKey,
    label: null,
    source: "result",
  });

  const sent = applyEvents(empty, [
    ...began,
    event("item.changed", {
      turnId: "u1",
      itemId: "i1",
      kind: "tool_call",
      status: "completed",
      title: "message_bot",
      startedTaskId: "p2",
      messagedBotId: "pip",
      startedTurnId: "pu1",
      targetState: "open",
    }),
  ]);
  const withoutPipTask = { ...tasks, pip: [] };
  function destination(record: TaskRecord, listed = tasks, names = bots) {
    const transcript = transcriptOf("t1", record, 5, undefined, names, listed);
    const { botMessages } = selectMessageCards(transcript, {});
    expect(botMessages).toHaveLength(1);
    const card = botMessages[0]!;
    expect(card).toMatchObject({
      state: "sent",
      recipient: to("pip", "p2"),
      recipientRunId: "pu1",
    });
    return {
      name: transcript.runs[0]!.steps[0]!.args?.label,
      open: card.unavailable ?? [card.recipient.sessionKey, card.recipientRunId],
    };
  }

  it("F-119 F-124: archiving keeps the send and restoring opens the exact message again", () => {
    expect(destination(sent).open).toEqual(["p2", "pu1"]);
    const archived = applyEvents(sent, [
      event("handoff.target", { taskId: "p2", targetState: "archived" }),
    ]);
    expect(destination(archived, withoutPipTask).open).toBe("archived");
    const restored = applyEvents(archived, [
      event("handoff.target", { taskId: "p2", targetState: "open" }),
    ]);
    expect(destination(restored).open).toEqual(["p2", "pu1"]);
  });

  it("F-119 F-124: deleting the task leaves a sent card with no destination to open", () => {
    const gone = applyEvents(sent, [
      event("handoff.target", { taskId: "p2", targetState: "gone" }),
    ]);
    expect(destination(gone, withoutPipTask).open).toBe("gone");
  });

  it("F-119 F-124: a rename changes the name but keeps the exact destination", () => {
    expect(destination(sent).name).toBe("Pip");
    const renamed = bots.map((bot) => (bot.id === "pip" ? { ...bot, name: "Otto" } : bot));
    expect(destination(sent, tasks, renamed)).toEqual({ name: "Otto", open: ["p2", "pu1"] });
  });

  it("F-119 F-124: the card precedes the list and opens the exact message when it arrives", () => {
    expect(destination(sent, withoutPipTask, [])).toEqual({
      name: "another bot",
      open: "unlisted",
    });
    expect(destination(sent)).toEqual({ name: "Pip", open: ["p2", "pu1"] });
  });

  it("F-119, F-124: names the bot and links the task the call started, live", () => {
    const record = applyEvents(empty, [
      ...began,
      call("i1", "clawtrate: message_bot", "running"),
      call("i1", "clawtrate: message_bot", "completed", "p2"),
    ]);
    expect(cards(record)).toEqual([["i1", to("pip", "p2"), "sent"]]);
  });

  it("F-124: opens at the run the call's message started, when the engine names it", () => {
    const named = (itemId: string, startedTurnId?: unknown) =>
      event("item.changed", {
        turnId: "u1",
        itemId,
        kind: "tool_call",
        status: "completed",
        title: "clawtrate: message_bot",
        startedTaskId: "p2",
        ...(startedTurnId === undefined ? {} : { startedTurnId }),
      });
    const record = applyEvents(empty, [
      ...began,
      named("i1", "pu1"),
      // An engine from before it named the run, and a value that is not one: the task alone.
      named("i2"),
      named("i3", "u".repeat(MAX_STARTED_TASK_ID_CHARS + 1)),
    ]);
    expect(recipientRuns(record)).toEqual(["pu1", null, null]);
  });

  it("F-119, F-124: the same, read back from the record after a restart, at the run its message started", () => {
    const item: WorkItem = {
      id: "i1",
      turnId: "u1",
      taskId: "t1",
      kind: "tool_call",
      status: "completed",
      title: "mcp__clawtrate__message_bot",
      detail: null,
      ordinal: 1,
      startedTaskId: "p2",
      startedTurnId: "pu1",
    };
    const record = fromSnapshot({
      t: "task.snapshot",
      taskId: "t1",
      sequence: 4,
      task,
      messages: [],
      turns: [
        {
          id: "u1",
          taskId: "t1",
          messageId: "m1",
          status: "finished",
          canSteer: false,
          stopRequested: false,
          stopReason: null,
          handed: true,
          failureKind: null,
          failureMessage: null,
          resetsAt: null,
          createdAt: 1,
          startedAt: 1,
          endedAt: 2,
        },
      ],
      items: [item],
      requests: [],
      earlier: false,
    });
    expect(cards(record)).toEqual([["i1", to("pip", "p2"), "sent"]]);
    expect(recipientRuns(record)).toEqual(["pu1"]);
  });

  it("F-119, F-124: a wait whose recipient ended without a reply still shows, linked", () => {
    const ended = "Pip's turn ended without a reply.";
    const record = applyEvents(empty, [
      ...began,
      call("i1", "clawtrate: message_bot", "completed", "p2", ended),
    ]);
    expect(cards(record)).toEqual([["i1", to("pip", "p2"), "sent"]]);
  });

  it("F-119: two calls in one turn each link their own task", () => {
    const record = applyEvents(empty, [
      ...began,
      call("i1", "clawtrate: message_bot", "completed", "p2"),
      call("i2", "clawtrate: message_bot", "completed", "q3"),
    ]);
    expect(cards(record)).toEqual([
      ["i1", to("pip", "p2"), "sent"],
      ["i2", to("quill", "q3"), "sent"],
    ]);
  });

  it("F-119: no card for a refusal, a start_task, or a task or bot the state does not list", () => {
    const record = applyEvents(empty, [
      ...began,
      // A refusal ends failed and names no task; one that somehow named it is still no send.
      call("i1", "clawtrate: message_bot", "failed"),
      call("i2", "clawtrate: message_bot", "failed", "p2"),
      // A task of the bot's own, which `start_task` starts, whatever the call is titled.
      call("i3", "clawtrate: start_task", "completed", "a1"),
      call("i4", "clawtrate: message_bot", "completed", "a1"),
      // Not in the list, and listed under a bot the state does not have.
      call("i5", "clawtrate: message_bot", "completed", "zz9"),
      call("i6", "clawtrate: message_bot", "completed", "g4"),
      call("i7", "clawtrate: message_bot", "running"),
    ]);
    expect(cards(record)).toEqual([]);
    const steps = transcriptOf("t1", record, 5, undefined, bots, tasks).runs[0]!.steps;
    expect(steps.map((step) => [step.toolName, step.messaged, step.startedTask])).toEqual(
      [
        ["message_bot", undefined],
        ["message_bot", undefined],
        // Its own task: the "Started a task" card's, never a Messaged card.
        ["start_task", "a1"],
        ["message_bot", "a1"],
        ["message_bot", undefined],
        ["message_bot", undefined],
        ["message_bot", undefined],
      ].map(([tool, started]) => [`clawtrate: ${tool}`, undefined, started]),
    );
  });
});

describe("a task a bot started with start_task", () => {
  // Ada's task t1, from which Ada's start_task started a1; Pip's p2 Pip started from Ada's t1.
  const shellTask = (
    id: string,
    botId: string,
    startedBy: { botId: string; taskId: string } | null,
  ) => ({
    ...task,
    id,
    botId,
    title: id === "t1" ? "Garden" : `Task ${id}`,
    status: "idle",
    startedBy: startedBy === null ? null : { ...startedBy, depth: 1 },
    lastMessageAt: 5,
    preview: "",
  });
  const bot = (id: string, name: string) => ({
    id,
    name,
    label: null,
    createdAt: 1,
    checkIns: 0,
    nextCheckInAt: null,
    picture: null,
    agent: "codex" as const,
    model: null,
    effort: null,
    fast: false,
    permissions: "full" as const,
    subscription: "codex",
    status: "ready" as const,
    failure: null,
    nameBy: null,
    previousName: null,
    renameId: null,
    commandsRev: 0,
    pictureRev: 0,
  });
  const state = foldShell(
    initialState,
    {
      sequence: 4,
      tasks: [
        shellTask("t1", "ada", null),
        shellTask("a1", "ada", { botId: "ada", taskId: "t1" }),
        shellTask("p2", "pip", { botId: "ada", taskId: "t1" }),
      ],
      bots: [bot("ada", "Ada"), bot("pip", "Pip")],
      subscriptions: [],
    },
    { gatewayId: "engine", target: 1, connectedAt: 7 },
  );
  const bots = [
    { id: "ada", name: "Ada" },
    { id: "pip", name: "Pip" },
  ];

  it("F-565: the task list says which task a bot started a task of its own from; one another bot's message started stays as it was", () => {
    const listed = Object.values(state.tasksByBot)
      .flat()
      .map((each) => [each.key, each.startedBy]);
    // p2 is Pip's, started by Ada's message: its Messaged card would read it as a follow-up.
    expect(listed).toEqual([
      ["t1", undefined],
      ["a1", { botId: "ada", fromKey: "t1" }],
      ["p2", undefined],
    ]);
  });

  it("#6512: an answer sent back from a bot's own task can be saved without a local run", () => {
    const answer = event("message.sent", {
      messageId: "m1",
      role: "bot",
      text: "The beans have sprouted.",
      status: "whole",
      fromTask: "a1",
      ordinal: 1,
    });
    const shown = transcriptOf(
      "t1",
      applyEvents(empty, [answer]),
      5,
      undefined,
      bots,
      state.tasksByBot,
    );
    expect(shown.runs).toEqual([]);
    expect(shown.items).toMatchObject([{ messageId: "m1", answerToSave: true }]);
  });

  it("F-587: the call is the Started a task card, with the task's state, and opens that task", () => {
    const record = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Start one",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      event("item.changed", {
        turnId: "u1",
        itemId: "i1",
        kind: "tool_call",
        status: "completed",
        title: "clawtrate: start_task",
        startedTaskId: "a1",
      }),
    ]);
    const transcript = transcriptOf("t1", record, 5, undefined, bots, state.tasksByBot);
    const cards = selectStartedTasks({
      runs: transcript.runs,
      items: transcript.items,
      taskKey: "t1",
      tasks: state.tasksByBot,
    });
    expect(
      cards.map((card) => [
        card.toolCallId,
        card.agentId,
        card.taskKey,
        card.task?.key,
        card.title,
        card.state,
      ]),
    ).toEqual([["i1", null, "a1", "a1", "Task a1", "idle"]]);
    // From another conversation, the list does not say it was started there: nothing to open.
    expect(
      selectStartedTasks({
        runs: transcript.runs,
        items: transcript.items,
        taskKey: "elsewhere",
        tasks: state.tasksByBot,
      }).map((card) => [card.task, card.state]),
    ).toEqual([[null, "started"]]);
  });

  it("F-587: the call's cached run is made again once the task list holds the task, live and after a reload", () => {
    const live = applyEvents(empty, [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Start one",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      event("item.changed", {
        turnId: "u1",
        itemId: "i1",
        kind: "tool_call",
        status: "completed",
        title: "clawtrate: start_task",
        startedTaskId: "a1",
      }),
      event("turn.ended", { turnId: "u1", status: "finished" }),
    ]);
    // Read back as a new client does, with rows of its own, before its task list has come.
    const reloaded = fromSnapshot({
      t: "task.snapshot",
      taskId: "t1",
      sequence: 99,
      task,
      messages: live.messages.map((each) => ({ ...each })),
      turns: live.turns.map((each) => ({ ...each })),
      items: live.items.map((each) => ({ ...each })),
      requests: [],
      earlier: false,
    });
    for (const record of [live, reloaded]) {
      const before = transcriptOf("t1", record, 5, undefined, bots, {}).runs[0]!;
      expect(before.steps[0]?.startedTask).toBeUndefined();
      const after = transcriptOf("t1", record, 5, undefined, bots, state.tasksByBot).runs[0]!;
      expect(after).not.toBe(before);
      expect(after.steps[0]?.startedTask).toBe("a1");
      // Folded again from the same, it is the same run.
      expect(transcriptOf("t1", record, 5, undefined, bots, state.tasksByBot).runs[0]).toBe(after);
    }
  });

  describe("its first message", () => {
    const message = (id: string, ordinal: number, more: Partial<Message> = {}): Message => ({
      id,
      taskId: "a1",
      role: "person",
      text: `${id} words`,
      status: "sent",
      turnId: null,
      fromBot: null,
      file: null,
      files: [],
      links: [],
      checkInId: null,
      line: null,
      reactions: [],
      commandId: null,
      createdAt: ordinal,
      ordinal,
      ...more,
    });
    const record = (
      messages: Message[],
      startedBy: { botId: string; taskId: string; depth: number } | null = {
        botId: "ada",
        taskId: "t1",
        depth: 1,
      },
      earlier = false,
    ) =>
      fromSnapshot({
        t: "task.snapshot",
        taskId: "a1",
        sequence: 4,
        task: { ...task, id: "a1", startedBy },
        messages,
        turns: [],
        items: [],
        requests: [],
        earlier,
      });
    const whose = (held: TaskRecord) => {
      const transcript = transcriptOf("a1", held, 5, undefined, bots);
      return transcript.items.map((item) => [
        item.id,
        item.brief ?? false,
        item.sender ?? "person",
        isPersonsOwn(item, transcript.interSession),
      ]);
    };

    it("F-565: is the bot's brief, not the person's; the person's later message is theirs", () => {
      expect(whose(record([message("m1", 1), message("m2", 2)]))).toEqual([
        ["m1", true, "bot", false],
        ["m2", false, "person", true],
      ]);
    });

    it("#4476: with the brief removed, the person's message there is theirs, live and in a snapshot", () => {
      const sent = (messageId: string, ordinal: number, more: Record<string, unknown> = {}) =>
        event("message.sent", { messageId, role: "person", text: "Hi", ordinal, ...more });
      const theirs = [["m2", false, "person", true]];
      const live = applyEvents(record([]), [
        sent("m1", 1, { startsTurn: "u1" }),
        event("turn.cancelled", { turnId: "u1", messageId: "m1" }),
        sent("m2", 2, { byClient: true }),
      ]);
      expect(whose(live)).toEqual(theirs);
      expect(whose(record(live.messages as Message[]))).toEqual(theirs);
    });

    it("#5980: the line for messages too large to show stays when the message below it is taken back", () => {
      const all = record([message("m1", 5), message("m2", 6), message("m3", 7)]);
      const gone = (messageId: string) => event("turn.cancelled", { turnId: "u9", messageId });
      const shown = (now: TaskRecord) =>
        transcriptOf("a1", now, 5, undefined, bots).items.map(({ id }) => id);
      const above = { below: "m1", from: "large", tooLarge: true as const };
      const held = { ...all, skipped: [above] };
      expect(shown(held)).toEqual(["too-large-messages:large", "m1", "m2", "m3"]);
      const once = applyEvents(held, [gone("m1")]);
      expect(shown(once)).toEqual(["too-large-messages:large", "m2", "m3"]);
      // The page before is still read from what was passed over, not from the message now below it.
      expect(earlierFrom(once)).toBe("large");
      expect(shown(applyEvents(once, [gone("m2")]))).toEqual(["too-large-messages:large", "m3"]);

      // Two such places that meet have one line, whichever of them was too large.
      const line = { below: "m2", from: "line" };
      const both = { ...all, skipped: [above, line] };
      expect(shown(applyEvents(both, [gone("m1")]))).toEqual([
        "too-large-messages:large",
        "m2",
        "m3",
      ]);
      const other = { ...line, tooLarge: true as const };
      const hidden = { ...all, skipped: [{ below: "m1", from: "hidden" }, other] };
      const met = applyEvents(hidden, [gone("m1")]);
      expect(shown(met)).toEqual(["too-large-messages:hidden", "m2", "m3"]);
      expect(earlierFrom(met)).toBe("hidden");
      // A message with nothing passed over above it takes no line with it.
      expect(applyEvents(both, [gone("m3")]).skipped).toBe(both.skipped);
    });

    it("#6307: a waiting message that moves to where it ran leaves the line for messages too large to show in its place", () => {
      const all = record([message("m1", 5), message("m2", 6), message("m3", 7)]);
      const waits = { id: "u9", messageId: "m1", status: "queued" } as Turn;
      const skipped = [{ below: "m1", from: "large", tooLarge: true as const }];
      const held = { ...all, turns: [waits], skipped };
      const moves = [
        event("turn.began", { turnId: "u9", handed: true, ordinal: 8 }),
        event("message.steered", { messageId: "m1", turnId: "u1", queuedTurnId: "u9", ordinal: 8 }),
      ];
      for (const moved of moves) {
        const now = applyEvents(held, [moved]);
        expect(now.messages.map(({ id }) => id)).toEqual(["m2", "m3", "m1"]);
        expect(now.skipped).toEqual([{ ...skipped[0], below: "m2" }]);
        // The page before is still read from what was passed over.
        expect(earlierFrom(now)).toBe("large");
      }
    });

    it("F-565: never waits in the person's outbox while its turn is queued", () => {
      const queued = applyEvents(record([]), [
        event("message.sent", {
          messageId: "m1",
          role: "person",
          text: "The brief",
          ordinal: 1,
          startsTurn: "u1",
        }),
      ]);
      const transcript = transcriptOf("a1", queued, 5, undefined, bots);
      expect(transcript.outbox).toEqual([]);
      expect(transcript.items.map((item) => [item.id, item.brief])).toEqual([["m1", true]]);
    });

    it("F-565 F-616: a brief whose turn ended with no reply has no finished-without-replying line", () => {
      const ended = applyEvents(record([]), [
        event("message.sent", {
          messageId: "m1",
          role: "person",
          text: "The brief",
          ordinal: 1,
          startsTurn: "u1",
        }),
        event("turn.began", { turnId: "u1", canSteer: false }),
        event("turn.ended", { turnId: "u1", status: "finished" }),
      ]);
      const transcript = transcriptOf("a1", ended, 5, undefined, bots);
      expect(transcript.runs.map((run) => unansweredMessage(run, transcript))).toEqual([null]);
    });

    it("F-565: is no brief in a task a person, a routine or another bot started, or when the record does not reach the start", () => {
      const none = [["m1", false]];
      const briefs = (held: TaskRecord) =>
        transcriptOf("a1", held, 5, undefined, bots).items.map((item) => [
          item.id,
          item.brief ?? false,
        ]);
      expect(briefs(record([message("m1", 1)], null))).toEqual(none);
      expect(briefs(record([message("m1", 1, { checkInId: "c1" })]))).toEqual(none);
      expect(
        briefs(
          record([message("m1", 1, { fromBot: "pip" })], { botId: "pip", taskId: "p1", depth: 1 }),
        ),
      ).toEqual(none);
      expect(briefs(record([message("m1", 5)], undefined, true))).toEqual(none);
    });
  });
});

describe("a routine's message", () => {
  // Ada's task t1. A routine Ada made names Ada in fromBot; one the person made, or Run now, names
  // no bot.
  const sent = (id: string, turnId: string, ordinal: number, from: Record<string, unknown> = {}) =>
    event("message.sent", {
      messageId: id,
      role: "person",
      text: `${id} words`,
      ordinal,
      startsTurn: turnId,
      ...from,
    });
  const ended = (turnId: string, status = "finished") => [
    event("turn.began", { turnId, canSteer: false }),
    event("turn.ended", { turnId, status, failureMessage: status === "failed" ? "down" : null }),
  ];
  const routines = [
    sent("byBot", "u1", 1, { checkInId: "c1", fromBot: "ada" }),
    ...ended("u1"),
    sent("byPerson", "u2", 2, { checkInId: "c2" }),
    ...ended("u2"),
    sent("runNow", "u3", 3, { checkInId: "c2" }),
    ...ended("u3"),
    sent("mine", "u4", 4),
    ...ended("u4"),
  ];
  const whose = (transcript: ReturnType<typeof transcriptOf>) =>
    transcript.items.map((item) => [
      item.id,
      item.sender ?? "person",
      isPersonsOwn(item, transcript.interSession),
    ]);
  const THEIRS = [
    ["byBot", "check-in", false],
    ["byPerson", "check-in", false],
    ["runNow", "check-in", false],
    ["mine", "person", true],
  ];

  it("F-125: a routine's, made by a bot or the person or run now, is the routine's, live; the person's after it stays theirs", () => {
    const transcript = transcriptOf("t1", applyEvents(empty, routines), 5);
    expect(whose(transcript)).toEqual(THEIRS);
    expect(transcript.items[0]?.blocks).toEqual([{ kind: "text", text: "byBot words" }]);
    expect(transcript.interSession).toEqual([]);
  });

  it("F-616 #3888: a routine's turn that ended with no reply has the line the person's own has", () => {
    const transcript = transcriptOf("t1", applyEvents(empty, routines), 5);
    expect(transcript.runs.map((run) => unansweredMessage(run, transcript))).toEqual([
      "byBot",
      "byPerson",
      "runNow",
      "mine",
    ]);
  });

  it("F-125: the same, read back from the record after a restart", () => {
    const live = applyEvents(empty, routines);
    const record = fromSnapshot({
      t: "task.snapshot",
      taskId: "t1",
      sequence: 99,
      task,
      messages: [...live.messages],
      turns: [...live.turns],
      items: [],
      requests: [],
      earlier: false,
    });
    expect(whose(transcriptOf("t1", record, 5))).toEqual(THEIRS);
  });

  it("F-125: one with a check-in and another bot is the routine's, never a message from that bot", () => {
    const record = applyEvents(empty, [sent("m1", "u1", 1, { checkInId: "c1", fromBot: "pip" })]);
    const transcript = transcriptOf("t1", record, 5);
    expect(transcript.items[0]?.sender).toBe("check-in");
    expect(transcript.interSession).toEqual([]);
  });

  it("F-125: never waits in the person's outbox; the person's queued message does", () => {
    const record = applyEvents(empty, [
      sent("m1", "u1", 1),
      event("turn.began", { turnId: "u1", canSteer: false }),
      sent("m2", "u2", 2, { checkInId: "c1" }),
      sent("m3", "u3", 3),
    ]);
    const transcript = transcriptOf("t1", record, 5);
    expect(transcript.outbox.map((message) => message.id)).toEqual(["m3"]);
    expect(transcript.items.map((item) => item.id)).toEqual(["m1", "m2"]);
  });

  it("F-125: Try again never sends a routine's or another bot's words as the person's", () => {
    const record = applyEvents(empty, [
      sent("m1", "u1", 1, { checkInId: "c1" }),
      ...ended("u1", "failed"),
      sent("m2", "u2", 2, { fromBot: "pip" }),
      ...ended("u2", "failed"),
      sent("m3", "u3", 3),
      ...ended("u3", "failed"),
    ]);
    const transcript = transcriptOf("t1", record, 5);
    expect(transcript.runs.map((run) => retryPlan(run, transcript))).toEqual([
      null,
      null,
      { kind: "text", text: "m3 words", replyToId: null },
    ]);
  });

  it("#3612: a missed run remains structured even when the reader cannot use its zone or instant", () => {
    const wallAt = Date.UTC(2026, 11, 7, 7, 30);
    const events = [
      { timeZone: "Unknown/Zone", dueAt: Date.UTC(2026, 11, 7, 12, 30) },
      { timeZone: "UTC", dueAt: -1 },
      { timeZone: "UTC" },
    ].map((fields, i) =>
      event("message.sent", {
        messageId: `s${i}`,
        ordinal: i + 1,
        role: "system",
        checkInId: "c1",
        status: "whole",
        text: "Earlier words",
        missedRun: { kind: "routine-missed", name: "A_B", wallAt, ...fields },
      }),
    );
    const items = transcriptOf("t1", applyEvents(empty, events), 5).items;
    expect(items.map((item) => item.missedRun)).toEqual(
      events.map(() => expect.objectContaining({ name: "A_B", wallAt })),
    );
  });

  it("#5276: a run its bot's plan was used up for carries that plan, and one without it keeps its words", () => {
    const text = "“A_B” didn't run: Codex was used up.";
    const row = { role: "system", checkInId: "c1", status: "whole", text };
    const fields = { name: "A_B", dueAt: 5, timeZone: "UTC", wallAt: 5 };
    const plan = { id: "codex", name: "Codex", until: 9 };
    const kind = "routine-plan-out";
    const missed = [
      { ...fields, kind, plan },
      { ...fields, kind },
      { ...fields, kind: "routine-later-kind", plan },
    ];
    const events = missed.map((missedRun, i) =>
      event("message.sent", { ...row, messageId: `s${i}`, ordinal: i + 1, missedRun }),
    );
    const items = transcriptOf("t1", applyEvents(empty, events), 5).items;
    expect(items.map((item) => item.missedRun)).toEqual([
      { ...fields, kind, routineId: "c1", plan },
      undefined,
      undefined,
    ]);
    expect(items[1]?.blocks).toEqual([{ kind: "text", text }]);
  });

  it("#9532: a one-time run skipped as its computer wasn't connected carries its routine, and keeps the engine's words", () => {
    const text = "“A_B” didn't run: Studio wasn't connected.";
    const fields = { kind: "routine-away", name: "A_B", dueAt: 5, timeZone: "UTC", wallAt: 5 };
    const sent = { messageId: "s1", ordinal: 1, role: "system", checkInId: "c1", status: "whole" };
    const said = event("message.sent", { ...sent, text, missedRun: fields });
    const [item] = transcriptOf("t1", applyEvents(empty, [said]), 5).items;
    expect(item).toMatchObject({
      blocks: [{ kind: "text", text }],
      missedRun: { ...fields, routineId: "c1" },
    });
  });

  it("#6703: a line for several missed days carries how many, the first and why, and leaves out what it can't read", () => {
    const row = { role: "system", checkInId: "c1", status: "whole", text: "Missed" };
    const fields = { kind: "routine-missed", name: "A_B", dueAt: 9, timeZone: "UTC", wallAt: 9 };
    const gap = { sinceWallAt: 5, days: 3, why: "closed" };
    const events = [gap, { sinceWallAt: "5", days: -1, why: "off" }].map((more, i) =>
      event("message.sent", {
        ...{ ...row, messageId: `s${i}`, ordinal: i + 1 },
        missedRun: { ...fields, ...more },
      }),
    );
    const items = transcriptOf("t1", applyEvents(empty, events), 5).items;
    expect(items.map((item) => item.missedRun)).toEqual([
      { ...fields, routineId: "c1", ...gap },
      { ...fields, routineId: "c1" },
    ]);
  });

  it("#3612: a missed run uses its recorded fields alone and an older row keeps its words", () => {
    const missedRun = {
      kind: "routine-missed",
      name: "Daily check",
      dueAt: Date.UTC(2026, 11, 7, 12, 30),
      timeZone: "America/New_York",
      wallAt: Date.UTC(2026, 11, 7, 7, 30),
    };
    const row = { role: "system", checkInId: "c1", status: "whole", text: "Earlier words" };
    const record = applyEvents(empty, [
      event("message.sent", { ...row, messageId: "s1", ordinal: 1, missedRun }),
      event("message.sent", { ...row, messageId: "s2", ordinal: 2 }),
    ]);
    const [current, old] = transcriptOf("t1", record, 5).items;
    expect(current).toMatchObject({
      role: "system",
      blocks: [{ kind: "text", text: row.text }],
      missedRun: { ...missedRun, routineId: "c1" },
    });
    expect(old?.blocks).toEqual([{ kind: "text", text: row.text }]);
    expect(current?.engineLine).toBeUndefined();
    expect(old?.missedRun).toBeUndefined();
    const shown = shownRecord(record, (text) => text.replace("Daily", "Morning"));
    expect(transcriptOf("t1", shown, 5).items[0]?.missedRun).toMatchObject({
      name: "Daily check",
    });
    expect(record.messages[0]?.missedRun?.name).toBe("Daily check");
  });

  it("leaves a missed run's line as it was", () => {
    const missed = 'The routine "Daily check" was missed at 9:00 AM.';
    const record = applyEvents(empty, [
      event("message.sent", {
        messageId: "s1",
        role: "system",
        text: missed,
        status: "whole",
        ordinal: 1,
        checkInId: "c1",
      }),
    ]);
    const [line] = transcriptOf("t1", record, 5).items;
    expect(line).toMatchObject({ role: "system", blocks: [{ kind: "text", text: missed }] });
    expect(line?.sender).toBeUndefined();
  });
});

describe("a bot's questions and the person's answers", () => {
  // Ada's long turn in t1: two questions, with the person's messages between them. Every name and
  // text is invented.
  const person = (messageId: string, text: string, ordinal: number, more = {}) =>
    event("message.sent", { messageId, role: "person", text, ordinal, ...more });
  const steer = (messageId: string, text: string, ordinal: number) =>
    person(messageId, text, ordinal, { status: "steered", turnId: "u1" });
  const bot = (messageId: string, text: string, ordinal: number) =>
    event("bot.message", { messageId, turnId: "u1", text, status: "whole", ordinal });
  const asked = (requestId: string, prompt: string, options: { id: string; label: string }[]) =>
    event("request.changed", {
      turnId: "u1",
      requestId,
      kind: "question",
      prompt,
      options,
      status: "open",
    });
  /** The person's answer as the engine keeps it while its turn runs: answered, and their message. */
  const answered = (
    requestId: string,
    answer: { optionId: string } | { text: string },
    messageId: string,
    words: string,
    ordinal: number,
  ) => [
    event("request.answered", { turnId: "u1", requestId, answer }),
    person(messageId, words, ordinal, {
      turnId: "u1",
      byClient: true,
      answers: { turnId: "u1", requestId },
    }),
  ];
  const ROSES = "Roses or tulips for the back bed?";
  const BENCH = "Where should the bench go? The pond side gets the evening sun.";
  const started = [
    person("m1", "Plan the garden", 1, { startsTurn: "u1" }),
    event("turn.began", { turnId: "u1", canSteer: true }),
    bot("b1", "I'll look at the beds first.", 2),
    steer("s1", "Only the back yard", 3),
    asked("q1", ROSES, [
      { id: "roses", label: "Roses" },
      { id: "tulips", label: "Tulips" },
    ]),
  ];
  const firstAnswered = [
    ...started,
    ...answered("q1", { optionId: "roses" }, "a1", "Roses", 4),
    bot("b2", "Roses it is.", 5),
    steer("s2", "And a bench", 6),
    asked("q2", BENCH, []),
  ];
  const rows = (transcript: ReturnType<typeof transcriptOf>) =>
    transcript.items.map((item) => [
      item.id,
      item.role,
      item.blocks.map((block) => (block.kind === "text" ? block.text : "")).join(""),
      item.answers ?? null,
    ]);

  it("#6368: only my answered question carries the recorded reply into the brief", () => {
    const events = [
      ...started,
      ...answered("q1", { optionId: "roses" }, "a1", "Roses", 4),
      bot("b2", "Roses it is.", 5),
    ];
    const link = (held: typeof empty) =>
      transcriptOf("t1", held, 5).items.find((item) => item.id === "a1")?.answers?.replyId;
    const end = { turnId: "u1", status: "finished" };
    expect(link(applyEvents(empty, [...events, event("turn.ended", end)]))).toBeUndefined();
    events.push(event("turn.ended", { ...end, answeredRequest: "q1", replyId: "b2" }));
    const done = applyEvents(empty, events);
    expect(link(done)).toBe("b2");
    const other = events.map((each) =>
      each.kind === "request.answered"
        ? { ...each, payload: { ...each.payload, answeredBy: { name: "Sam" } } }
        : each,
    );
    expect(link(applyEvents(empty, other))).toBeUndefined();
    for (const change of [
      { status: "closed" },
      { status: "skipped" },
      { answer: { text: "Roses" } },
    ])
      expect(
        link({ ...done, requests: done.requests.map((q) => ({ ...q, ...change })) }),
      ).toBeUndefined();
    expect(
      link({ ...done, messages: done.messages.map((m) => ({ ...m, from: { name: "Sam" } })) }),
    ).toBeUndefined();
  });

  it("keeps everything in time order across a long turn with steers, the open question last", () => {
    const transcript = transcriptOf("t1", applyEvents(empty, firstAnswered), 5);
    expect(rows(transcript)).toEqual([
      ["m1", "user", "Plan the garden", null],
      ["b1", "assistant", "I'll look at the beds first.", null],
      ["s1", "user", "Only the back yard", null],
      ["a1", "user", "Roses", { id: "u1:q1", question: ROSES }],
      ["b2", "assistant", "Roses it is.", null],
      ["s2", "user", "And a bench", null],
    ]);
    // The open question is pending; the answered one is settled, its answer a message of its own.
    expect(transcript.questions.map((card) => [card.id, card.status])).toEqual([
      ["u1:q1", "answered"],
      ["u1:q2", "pending"],
    ]);
    expect(transcript.runs[0]?.state).toBe("waiting");
  });

  it("an answer while the turn runs is the person's message, with its question, where it was given", () => {
    const record = applyEvents(empty, [
      ...firstAnswered,
      ...answered("q2", { text: "By the pond" }, "a2", "By the pond", 7),
      bot("b3", "The bench goes by the pond.", 8),
    ]);
    const transcript = transcriptOf("t1", record, 5);
    expect(rows(transcript).slice(-3)).toEqual([
      ["s2", "user", "And a bench", null],
      ["a2", "user", "By the pond", { id: "u1:q2", question: BENCH }],
      ["b3", "assistant", "The bench goes by the pond.", null],
    ]);
    expect(transcript.questions.map((card) => card.status)).toEqual(["answered", "answered"]);
    expect(transcript.runs[0]?.state).toBe("running");
    // The person's own message: no one else's, never a steer.
    const answer = transcript.items.find((item) => item.id === "a2");
    expect(answer).toMatchObject({ role: "user", messageId: "a2" });
    expect(answer).not.toHaveProperty("sender");
    expect(answer).not.toHaveProperty("steered");
  });

  it("F-113: forwarding moves the same answer with its reactions into the next turn", () => {
    const record = applyEvents(empty, [
      ...firstAnswered,
      event("message.reacted", { messageId: "a1", reactions: ["\u{1f44d}"] }),
      event("turn.ended", { turnId: "u1", status: "stopped" }),
      event("turn.queued", {
        turnId: "u2",
        messageId: "a1",
        forwardedAnswer: `Answer to "${ROSES}": Roses`,
        ordinal: 7,
      }),
    ]);
    expect(record.messages.at(-1)).toMatchObject({
      id: "a1",
      reactions: ["\u{1f44d}"],
      turnId: null,
      ordinal: 7,
      text: `Answer to "${ROSES}": Roses`,
    });
    expect(transcriptOf("t1", record, 5).outbox.map((message) => message.text)).toEqual(["Roses"]);
  });

  it("an answer after the turn ended looks the same: the answer's words, with its question", () => {
    const record = applyEvents(empty, [
      ...started,
      event("turn.ended", { turnId: "u1", status: "stopped" }),
      // The question stays open past its turn; the answer is a message of its own, starting a turn.
      event("request.answered", { turnId: "u1", requestId: "q1", answer: { optionId: "tulips" } }),
      person("a1", `Answer to "${ROSES}": Tulips`, 4, {
        startsTurn: "u2",
        byClient: true,
        answers: { turnId: "u1", requestId: "q1" },
      }),
    ]);
    // Waiting for a lane, it is on its way in the answer's words.
    expect(transcriptOf("t1", record, 5).outbox.map((message) => message.text)).toEqual(["Tulips"]);
    const transcript = transcriptOf(
      "t1",
      applyEvents(record, [event("turn.began", { turnId: "u2", canSteer: false })]),
      5,
    );
    expect(transcript.outbox).toEqual([]);
    expect(rows(transcript).at(-1)).toEqual([
      "a1",
      "user",
      "Tulips",
      { id: "u1:q1", question: ROSES },
    ]);
    expect(transcript.questions.map((card) => card.status)).toEqual(["answered"]);
  });

  it("a skipped question, and one its turn closed, leave nothing", () => {
    for (const [settled, status] of [
      [event("request.skipped", { turnId: "u1", requestId: "q1" }), "dismissed"],
      [event("request.closed", { turnId: "u1", requestId: "q1" }), "closed"],
    ] as const) {
      const transcript = transcriptOf("t1", applyEvents(empty, [...started, settled]), 5);
      expect(transcript.questions.map((card) => [card.status, card.answers])).toEqual([
        [status, null],
      ]);
      expect(rows(transcript).map(([id]) => id)).toEqual(["m1", "b1", "s1"]);
    }
  });

  it("an answer an older engine kept no message for is the person's, at the time it was asked", () => {
    // Asked after s1 and before b2; that engine kept no time for the answer.
    const held = applyEvents(empty, [
      ...started,
      bot("b2", "Roses it is.", 4),
      event("request.answered", { turnId: "u1", requestId: "q1", answer: { optionId: "roses" } }),
    ]);
    const record = {
      ...held,
      requests: held.requests.map(({ answeredAt: _, ...request }) => request),
    };
    const transcript = transcriptOf("t1", record, 5);
    expect(rows(transcript)).toEqual([
      ["m1", "user", "Plan the garden", null],
      ["b1", "assistant", "I'll look at the beds first.", null],
      ["s1", "user", "Only the back yard", null],
      ["answer:u1:q1", "user", "Roses", { id: "u1:q1", question: ROSES }],
      ["b2", "assistant", "Roses it is.", null],
    ]);
  });

  it("F-113: an answer an engine kept the time of, and no message for, is at the time it was given", () => {
    const record = applyEvents(empty, [
      ...started,
      bot("b2", "Which do you like?", 4),
      event("request.answered", { turnId: "u1", requestId: "q1", answer: { optionId: "roses" } }),
    ]);
    expect(rows(transcriptOf("t1", record, 5)).slice(-2)).toEqual([
      ["b2", "assistant", "Which do you like?", null],
      ["answer:u1:q1", "user", "Roses", { id: "u1:q1", question: ROSES }],
    ]);
  });

  it("F-113: an answer cancelled before its turn began leaves its question open, with no answer", () => {
    const record = applyEvents(empty, [
      ...started,
      event("turn.ended", { turnId: "u1", status: "stopped" }),
      event("request.answered", { turnId: "u1", requestId: "q1", answer: { optionId: "tulips" } }),
      person("a1", `Answer to "${ROSES}": Tulips`, 4, {
        startsTurn: "u2",
        byClient: true,
        answers: { turnId: "u1", requestId: "q1" },
      }),
      event("turn.cancelled", { turnId: "u2", messageId: "a1" }),
    ]);
    const transcript = transcriptOf("t1", record, 5);
    expect(rows(transcript).map(([id]) => id)).toEqual(["m1", "b1", "s1"]);
    expect(transcript.outbox).toEqual([]);
    expect(transcript.questions.map((card) => [card.status, card.answers])).toEqual([
      ["pending", null],
    ]);
  });

  it("#3617: a question open again no longer says who answered it", () => {
    const answered = applyEvents(empty, [
      ...started,
      event("turn.ended", { turnId: "u1", status: "stopped" }),
      event("request.answered", { turnId: "u1", requestId: "q1", answer: { optionId: "tulips" } }),
      person("a1", `Answer to "${ROSES}": Tulips`, 4, {
        startsTurn: "u2",
        byClient: true,
        answers: { turnId: "u1", requestId: "q1" },
      }),
    ]);
    const requests = answered.requests.map((each) => ({ ...each, answeredBy: { name: "sam" } }));
    const cancelled = event("turn.cancelled", { turnId: "u2", messageId: "a1" });
    const [open] = applyEvents({ ...answered, requests }, [cancelled]).requests;
    expect(open).toMatchObject({ status: "open", answer: null });
    expect(open).not.toHaveProperty("answeredBy");
  });

  it("#4331: an answer an archive set aside stays with its question, answered, and waits on no turn", () => {
    const record = applyEvents(empty, [
      ...started,
      event("turn.ended", { turnId: "u1", status: "stopped" }),
      event("request.answered", { turnId: "u1", requestId: "q1", answer: { optionId: "tulips" } }),
      person("a1", `Answer to "${ROSES}": Tulips`, 4, {
        startsTurn: "u2",
        byClient: true,
        answers: { turnId: "u1", requestId: "q1" },
      }),
      event("turn.cancelled", { turnId: "u2", messageId: "a1", answerKept: true }),
    ]);
    expect(record.turns.map((turn) => turn.id)).toEqual(["u1"]);
    const transcript = transcriptOf("t1", record, 5);
    expect(rows(transcript).at(-1)).toEqual([
      "a1",
      "user",
      "Tulips",
      { id: "u1:q1", question: ROSES },
    ]);
    expect(transcript.outbox).toEqual([]);
    expect(transcript.questions.map((card) => card.status)).toEqual(["answered"]);
  });

  it("draws every bot message as its words alone, short or long, whatever its turn", () => {
    const transcript = transcriptOf("t1", applyEvents(empty, firstAnswered), 5);
    const bots = transcript.items.filter((item) => item.role === "assistant");
    expect(bots.map((item) => item.blocks.map((block) => block.kind))).toEqual([
      ["text"],
      ["text"],
    ]);
    for (const item of bots) {
      expect(item).not.toHaveProperty("sender");
      expect(item).not.toHaveProperty("brief");
    }
  });
});

describe("#7782: a bot's answer to a question asked in a thread", () => {
  const person = (messageId: string, ordinal: number, more: Record<string, unknown>) =>
    event("message.sent", { messageId, role: "person", text: messageId, ordinal, ...more });
  const inThread = { replyTo: { messageId: "b1", text: "b1", from: "bot" } };
  const bot = (messageId: string, turnId: string, ordinal: number) =>
    event("bot.message", { messageId, turnId, text: messageId, status: "whole", ordinal });
  const began = (turnId: string) => event("turn.began", { turnId, canSteer: true });
  const ended = (turnId: string) => event("turn.ended", { turnId, status: "finished" });
  const first = [
    person("m1", 1, { startsTurn: "u1" }),
    began("u1"),
    bot("b1", "u1", 2),
    ended("u1"),
  ];
  /** Each of the bot's messages, with the message whose thread it is in. */
  const threads = (events: StoredEvent[], from = empty) => {
    const record = applyEvents(from, events);
    const { items } = transcriptOf("t1", record, 5);
    const said = items.flatMap(({ blocks: [block], role }) =>
      role === "assistant" && block?.kind === "text"
        ? [[block.text, block.replyToId ?? null] as const]
        : [],
    );
    return { record, items, said: Object.fromEntries(said) };
  };

  it("#7782: is in that thread, its progress and the answers in the chat are not", () => {
    const { said } = threads([
      ...first,
      person("m2", 3, { startsTurn: "u2", ...inThread }),
      began("u2"),
      bot("p2", "u2", 4),
      event("message.progress", { messageIds: ["p2"], progress: true }),
      bot("b2", "u2", 5),
      ended("u2"),
      person("m3", 6, { startsTurn: "u3" }),
      began("u3"),
      bot("b3", "u3", 7),
      ended("u3"),
    ]);
    expect(said).toEqual({ b1: null, p2: null, b2: "b1", b3: null });
  });

  it("#7782: goes by the last message the run was given, not one that still waits", () => {
    const steered = (messageId: string, ordinal: number, more = {}) =>
      person(messageId, ordinal, { status: "steered", turnId: "u2", ...more });
    const handed = (messageId: string) => event("message.handed", { messageId });
    const { record, said } = threads([
      ...first,
      person("m2", 3, { startsTurn: "u2" }),
      began("u2"),
      bot("b2", "u2", 4),
      steered("s1", 5, inThread),
      handed("s1"),
      bot("b3", "u2", 6),
      steered("s2", 7),
      handed("s2"),
      bot("b4", "u2", 8),
      steered("s3", 9, inThread),
      bot("b5", "u2", 10),
      ended("u2"),
    ]);
    expect(said).toEqual({ b1: null, b2: null, b3: "b1", b4: null, b5: null });
    expect(record.messages.find(({ id }) => id === "s3")?.handed).toBe(false);
  });

  it("#7816: is in that thread at once when the bot says it while it works, and stays there as it works on", () => {
    const thread = { messageId: "b1", text: "b1", from: "bot" };
    const asked = [
      ...first,
      person("m2", 3, { startsTurn: "u2" }),
      began("u2"),
      person("s1", 4, { status: "steered", turnId: "u2", ...inThread }),
      event("message.handed", { messageId: "s1" }),
      bot("b2", "u2", 5),
      event("bot.message", {
        ...{ messageId: "b3", turnId: "u2", text: "b", status: "streaming", ordinal: 6, thread },
      }),
      bot("b3", "u2", 6),
    ];
    const { record, said } = threads(asked);
    expect(said).toEqual({ b1: null, b2: null, b3: "b1" });
    const later = threads(
      [
        event("message.progress", { messageIds: ["b2", "b3"], progress: true }),
        bot("b4", "u2", 7),
        ended("u2"),
      ],
      record,
    );
    expect(later.said).toEqual({ b1: null, b2: null, b3: "b1", b4: "b1" });
    // The bot's words say whose thread they are in, and quote nothing in the chat.
    const item = transcriptOf("t1", later.record, 5).items.find(({ id }) => id === "b3");
    expect(item).toMatchObject({ progress: true });
    expect(item).not.toHaveProperty("replyTo");
  });

  it("#7782: joins the thread as its run ends, since until then its words can still be progress", () => {
    const asked = [
      ...first,
      person("m2", 3, { startsTurn: "u2", ...inThread }),
      began("u2"),
      bot("b2", "u2", 4),
    ];
    const { record, said } = threads(asked);
    expect(said).toEqual({ b1: null, b2: null });
    expect(threads([ended("u2")], record).said).toEqual({ b1: null, b2: "b1" });
  });

  it("#7782: stays in the thread past an answered question, in its run and after it", () => {
    const answers = { turnId: "u2", requestId: "q1" };
    const asking = [
      ...first,
      person("m2", 3, { startsTurn: "u2", ...inThread }),
      began("u2"),
      event("request.changed", {
        ...answers,
        kind: "question",
        prompt: "Which bed?",
        options: [{ id: "north", label: "North" }],
        status: "open",
      }),
    ];
    const answer = { optionId: "north" };
    const inRun = threads([
      ...asking,
      event("request.answered", { ...answers, answer }),
      person("a1", 4, { turnId: "u2", answers }),
      bot("b2", "u2", 5),
      ended("u2"),
    ]);
    expect(inRun.said).toEqual({ b1: null, b2: "b1" });
    const later = threads([
      ...asking,
      ended("u2"),
      event("request.answered", { ...answers, answer }),
      person("a1", 4, { startsTurn: "u3", answers }),
      began("u3"),
      bot("b3", "u3", 5),
      ended("u3"),
    ]);
    expect(later.said).toEqual({ b1: null, b3: "b1" });
    for (const { record, items } of [inRun, later]) {
      expect(record.requests).toMatchObject([{ id: "q1", status: "answered", answer }]);
      expect(items.find(({ id }) => id === "a1")?.answers?.id).toBe("u2:q1");
    }
  });

  it("#7782: joins the thread once an earlier page brings the question", () => {
    const { record } = threads([
      ...first,
      person("m2", 3, { startsTurn: "u2", ...inThread }),
      began("u2"),
      bot("b2", "u2", 4),
      ended("u2"),
    ]);
    const late = { ...record, messages: record.messages.filter(({ id }) => id !== "m2") };
    expect(threads([], late).said).toEqual({ b1: null, b2: null });
    expect(threads([], record).said).toEqual({ b1: null, b2: "b1" });
  });
});

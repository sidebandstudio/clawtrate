// A person's message sent from a task straight to another bot (#4324): through the session against
// a real engine in this process, its bots run by the scripted agent, and the fold of what the
// engine tells of it.
import { menuRowsOf } from "@clawtrate/core";
import type { ScriptStep } from "@clawtrate/agents";
import type { StoredEvent, Task } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";
import { HAND_TO_WORDS } from "../../ui/src/hand-to.ts";
import { unreadReplies } from "../../ui/src/unread.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const ASK = "Check the soil numbers for bed 3.";
const REPLY = "Bed 3 is pH 6.1.";
const say = (text: string): ScriptStep[] => [{ type: "say", pieces: [text] }];

/** A task of Ada's, open here, and Bo beside her; each bot's first run says `first`. */
async function adaAndBo(
  first: string | ScriptStep[] = "Hello.",
  options: Parameters<typeof peer>[1] = {},
) {
  const { address } = await engine([typeof first === "string" ? say(first) : first]);
  const me = await peer(address, options);
  const ada = await bot(me, "Ada");
  const bo = await bot(me, "Bo");
  const { key } = await me.apply({ type: "newTask", botId: ada, label: null });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  return { me, ada, bo, key };
}

const handTo = (me: Peer, key: string, bo: string, more: { attachmentIds?: string[] } = {}) =>
  me.apply({
    type: "sendMessage",
    key,
    text: ASK,
    mode: "auto",
    attachmentIds: more.attachmentIds ?? [],
    handTo: bo,
  });

describe("a message sent straight to another bot (#4324)", () => {
  it("#4324: the engine's welcome offers it to a connection that may operate", async () => {
    const { me } = await adaAndBo();
    expect(me.client.state.connection.handTo).toBe(true);
  });

  it("#4324: @ in a task lists every bot but the task's own, each with its id", async () => {
    const { me, bo, key } = await adaAndBo();
    const rows = menuRowsOf(await me.apply({ type: "readComposerMenu", key, trigger: "@" }));
    expect(rows.filter((row) => row.kind === "bot")).toEqual([
      { kind: "bot", name: "Bo", description: null, insert: "@Bo", botId: bo },
    ]);
  });

  it('#4324: @ in the task of a bot on another computer lists only the bots there, and "Messages from other bots" leaves none out', async () => {
    // Which computer each bot works on, as the engine says it; Fern and Dot are at home.
    const worksOn: Record<string, string> = { Ada: "studio", Bo: "studio", Cleo: "laptop" };
    const { address } = await engine([]);
    const me = await peer(address, {
      reshape: (frame) => {
        if (frame.t !== "shell") return;
        for (const each of frame.bots as { name: string; worksOn?: string }[]) {
          const computer = worksOn[each.name];
          if (computer !== undefined) each.worksOn = computer;
        }
      },
    });
    const ids: Record<string, string> = {};
    for (const name of ["Ada", "Bo", "Cleo", "Dot", "Fern"]) ids[name] = await bot(me, name);
    const listed = async (name: string) => {
      const { key } = await me.apply({ type: "newTask", botId: ids[name]!, label: null });
      await me.apply({ type: "openSession", key });
      const rows = menuRowsOf(await me.apply({ type: "readComposerMenu", key, trigger: "@" }));
      return rows.filter((row) => row.kind === "bot").map((row) => row.name);
    };
    const close = async (name: string, closedTo: "all" | string[]) => {
      await me.apply({
        type: "setBotClosedTo",
        botId: ids[name]!,
        closedTo,
        stamp: stamp(me.client),
      });
      await until(me.client, (state) =>
        state.bots.some((each) => each.name === name && each.closedTo?.length === closedTo.length),
      );
    };
    expect(await listed("Ada")).toEqual(["Bo"]);
    expect(await listed("Fern")).toEqual(["Ada", "Bo", "Cleo", "Dot"]);
    await close("Bo", [ids.Ada!, ids.Fern!]);
    await close("Dot", "all");
    expect(await listed("Ada")).toEqual(["Bo"]);
    expect(await listed("Fern")).toEqual(["Ada", "Bo", "Cleo", "Dot"]);
  });

  it.each(["idle", "stopped", "failed"] as const)(
    "#6366: Unread finds a reply from another bot while the original chat is %s",
    async (status) => {
      const script = say(REPLY);
      const { me, ada, bo, key } = await adaAndBo(script);
      if (status !== "idle") {
        script.unshift(
          status === "failed"
            ? { type: "end", outcome: status, failure: { kind: "model_refused" } }
            : { type: "end", outcome: status },
        );
        await me.apply({ type: "sendMessage", key, text: "Plan", mode: "auto", attachmentIds: [] });
        const ended = await until(me.client, (state) =>
          state.tasksByBot[ada]?.find((task) => task.key === key && task.status === status),
        );
        expect(ended.unread).toBe(false);
        script.shift();
      }
      await handTo(me, key, bo);
      const row = await until(me.client, (state) =>
        state.tasksByBot[ada]?.find(
          (task) => task.key === key && task.unread && task.preview === REPLY,
        ),
      );
      expect(row.status).toBe(status);
      const state = me.client.state;
      expect(unreadReplies(state.bots, state, {}, null).map(({ task }) => task.key)).toContain(key);
    },
  );

  it("#4324: it goes to that bot, and this task shows it once, with which message answered it and no run of its own bot", async () => {
    const { me, bo, key } = await adaAndBo(REPLY);
    await handTo(me, key, bo);
    const handed = await until(
      me.client,
      (state) => state.transcripts[key]?.items.find((item) => item.handedTo?.answer)?.handedTo,
    );
    const shown = me.client.state.transcripts[key]!;
    const texts = shown.items.map((item) => ({
      id: item.id,
      text: item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join(""),
    }));
    const [asked, answer, ...rest] = texts;
    expect([asked?.text, answer?.text, rest]).toEqual([ASK, REPLY, []]);
    expect(handed).toEqual({
      botId: bo,
      taskKey: expect.any(String),
      state: "open",
      answer: {
        messageId: answer!.id,
        at: expect.any(Number),
        theirId: expect.any(String),
      },
    });
    expect(shown.interSession).toMatchObject([{ itemId: answer!.id, text: REPLY }]);
    expect(shown.runs).toEqual([]);
    expect(shown.outbox).toEqual([]);
  });

  it("#6802: the message that answered is known by its id in that bot's task, after a later reply there with the same words and in an app opened since", async () => {
    const { address } = await engine([say(REPLY), say(REPLY)]);
    const me = await peer(address);
    const ada = await bot(me, "Ada");
    const bo = await bot(me, "Bo");
    const { key } = await me.apply({ type: "newTask", botId: ada, label: null });
    await me.apply({ type: "openSession", key });
    await until(me.client, (state) => state.transcripts[key]?.status === "ready");
    await handTo(me, key, bo);
    const handedOf = (peerOf: Peer) =>
      until(
        peerOf.client,
        (state) => state.transcripts[key]?.items.find((item) => item.handedTo?.answer)?.handedTo,
      );
    const handed = await handedOf(me);
    const theirs = handed.taskKey;
    await me.apply({ type: "openSession", key: theirs });
    const replies = (peerOf: Peer) =>
      peerOf.client.state.transcripts[theirs]!.items.filter((item) => item.role === "assistant");
    await until(me.client, (state) => state.transcripts[theirs]?.status === "ready");
    await me.apply({
      type: "sendMessage",
      key: theirs,
      text: "And once more?",
      mode: "auto",
      attachmentIds: [],
    });
    await until(me.client, () => replies(me).length === 2);
    const [answered, later] = replies(me);
    expect(handed.answer!.theirId).toBe(answered!.id);
    expect(handed.answer!.theirId).not.toBe(later!.id);
    expect(handed.answer!.messageId).not.toBe(answered!.id);
    const since = await peer(address);
    await since.apply({ type: "openSession", key });
    expect((await handedOf(since)).answer).toEqual(handed.answer);
  });

  it("#6802: an engine that doesn't say which message answered gives the answer with none", async () => {
    const { me, bo, key } = await adaAndBo(REPLY, {
      reshape: (frame) => {
        const messages = [
          ...((frame.messages as Record<string, unknown>[] | undefined) ?? []),
          ...((frame.events as { payload: Record<string, unknown> }[] | undefined) ?? []).map(
            (event) => event.payload,
          ),
        ];
        for (const message of messages) delete message.fromMessage;
      },
    });
    await handTo(me, key, bo);
    const handed = await until(
      me.client,
      (state) => state.transcripts[key]?.items.find((item) => item.handedTo?.answer)?.handedTo,
    );
    expect(handed.answer).toEqual({ messageId: expect.any(String), at: expect.any(Number) });
  });

  it("#4324: handed to another bot with Queue chosen while this task's turn would take a message, it goes straight there: no steer, and no wait for that turn", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    // Each bot's first run waits, then says the reply: this task's until `release`, the other's not.
    let waits = 0;
    const sleep = () => (waits++ === 0 ? held : Promise.resolve());
    const { address, agent } = await engine([[{ type: "pause", ms: 1 }, ...say(REPLY)]], {
      agent: { clock: { sleep }, capabilities: { canSteer: true } },
    });
    const me = await peer(address);
    const ada = await bot(me, "Ada");
    const bo = await bot(me, "Bo");
    const { key } = await me.apply({
      type: "createTask",
      botId: ada,
      text: "Plan",
      label: "Garden",
    });
    await me.apply({ type: "openSession", key });
    await until(me.client, () => me.client.record(key)?.turns[0]?.status === "running");
    // Only what is sent from here on: the task's own first message went as one.
    const from = me.sockets.map((socket) => socket.sent.length);
    const going = me.apply({
      type: "sendMessage",
      key,
      text: ASK,
      mode: "queue",
      attachmentIds: [],
      handTo: bo,
    });
    const row = await until(me.client, (state) => state.transcripts[key]?.outbox[0]);
    expect([row.handTo, row.mode]).toEqual([bo, "new"]);
    await going;
    const sent = me.sockets.flatMap((socket, at) => socket.sent.slice(from[at] ?? 0));
    const handed = sent.filter((frame) => frame.kind === "task.handTo");
    expect(handed).toHaveLength(1);
    expect(handed[0]!.payload).not.toHaveProperty("queue");
    expect(sent.some((frame) => frame.kind === "message.send")).toBe(false);
    // Answered while this task's own turn still runs, which never saw it.
    await until(me.client, (state) =>
      state.transcripts[key]?.items.some((item) => item.handedTo?.answer),
    );
    expect(me.client.record(key)!.turns.map((turn) => turn.status)).toEqual(["running"]);
    expect(agent.steered).toEqual([]);
    const answer = await until(me.client, (state) =>
      state.tasksByBot[ada]?.find((task) => task.key === key && task.unread),
    );
    const state = me.client.state;
    const replies = unreadReplies(state.bots, state, {}, null);
    release();
    expect(answer).toMatchObject({ status: "running", preview: REPLY });
    expect(replies.map(({ task }) => task.key)).toContain(key);
  });

  it("#4324: at that bot's daily run limit it is answered, as a message written to that bot is, and each run counts", async () => {
    const { me, ada, bo, key } = await adaAndBo(REPLY);
    await me.apply({ type: "setBotRunLimit", botId: bo, runsADay: 1, stamp: stamp(me.client) });
    const used = async (botId: string) =>
      (await me.apply({ type: "readBotRuns", botId, stamp: stamp(me.client) })).used;
    /** Written to Bo in a new task of its own. */
    const direct = async () => {
      const sent = await me.apply({ type: "createTask", botId: bo, label: null, text: ASK });
      await until(
        me.client,
        (state) => state.transcripts[sent.key]?.runs[0]?.state === "completed",
      );
    };
    await direct();
    expect(await used(bo)).toBe(1);
    // Bo has none left today.
    await direct();
    expect(await used(bo)).toBe(2);
    await handTo(me, key, bo);
    await until(me.client, (state) =>
      state.transcripts[key]?.items.some((item) => item.handedTo?.answer),
    );
    expect(await used(bo)).toBe(3);
    expect(await used(ada)).toBe(0);
  });

  it("#4324: a run of that bot's stopped at its plan's limit, which may be tried again, is a failed task and no end", async () => {
    const { me, bo, key } = await adaAndBo([
      {
        type: "end",
        outcome: "failed",
        failure: { kind: "usage_limit", resetsAt: "2100-01-01T00:00:00Z" },
      },
    ]);
    await handTo(me, key, bo);
    await until(me.client, (state) =>
      state.tasksByBot[bo]?.some((task) => task.status === "failed"),
    );
    const item = me.client.state.transcripts[key]!.items.find((each) => each.handedTo);
    expect(item?.handedTo).toEqual({ botId: bo, taskKey: expect.any(String), state: "open" });
  });

  it("#4324: a draft kept with its bot is sent nowhere on an engine that doesn't offer it", async () => {
    const { me, bo, key } = await adaAndBo("Hello.", {
      reshape: (frame) => void delete frame.handTo,
    });
    await expect(handTo(me, key, bo)).rejects.toThrow("This isn't available yet.");
    const kinds = me.sockets.flatMap(({ sent }) => sent.map((frame) => frame.kind));
    expect(kinds).not.toContain("task.handTo");
    expect(kinds).not.toContain("message.send");
  });

  it("#4324: with files it is refused in the engine's own words, the ones the box says", async () => {
    const { me, bo, key } = await adaAndBo();
    await expect(handTo(me, key, bo, { attachmentIds: ["file-1"] })).rejects.toThrow(
      HAND_TO_WORDS.carriesOnly,
    );
  });

  it("#4324: how the other bot's run ended, told live, reaches the message; a deleted task takes it away", () => {
    const task: Task = {
      id: "ada-task",
      botId: "ada",
      title: "Beds",
      status: "idle",
      waitingFor: null,
      agentSessionId: null,
      agentSubscription: null,
      titleSource: "first-message",
      pinned: false,
      unread: false,
      archivedAt: null,
      startedBy: null,
      isMain: false,
      model: null,
      effort: null,
      fast: null,
      fastUnavailable: false,
      createdAt: 0,
      updatedAt: 0,
      lastSequence: 0,
    };
    let sequence = 0;
    const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
      sequence: ++sequence,
      eventId: `e${sequence}`,
      commandId: `c${sequence}`,
      taskId: task.id,
      kind,
      occurredAt: sequence * 1000,
      payload,
    });
    const empty = fromSnapshot({
      t: "task.snapshot",
      taskId: task.id,
      sequence: 0,
      task,
      messages: [],
      turns: [],
      items: [],
      requests: [],
      earlier: false,
    });
    const sent = event("message.sent", {
      messageId: "m1",
      role: "person",
      text: ASK,
      ordinal: 1,
      byClient: true,
      handedTo: { botId: "bo", taskId: "bo-task", state: "open" },
    });
    const handedOf = (events: StoredEvent[]) =>
      transcriptOf(task.id, applyEvents(empty, events), 0).items[0]?.handedTo;
    const failed = event("handoff.target", {
      taskId: "bo-task",
      targetState: "open",
      targetEnd: "failed",
    });
    expect(handedOf([sent])).toEqual({ botId: "bo", taskKey: "bo-task", state: "open" });
    expect(handedOf([sent, failed])).toEqual({
      botId: "bo",
      taskKey: "bo-task",
      state: "open",
      end: "failed",
    });
    const archived = event("handoff.target", { taskId: "bo-task", targetState: "archived" });
    expect(handedOf([sent, failed, archived])).toMatchObject({ state: "archived", end: "failed" });
    const gone = event("handoff.target", { taskId: "bo-task", targetState: "gone" });
    expect(handedOf([sent, failed, gone])).toEqual({
      botId: "bo",
      taskKey: "bo-task",
      state: "gone",
    });
  });
});

it("#8156: the new task opens with both messages, no runs and a link to the exact source reply", async () => {
  const { me, key, ada } = await adaAndBo(REPLY);
  await me.apply({ type: "sendMessage", key, text: ASK, mode: "auto", attachmentIds: [] });
  const messageId = await until(
    me.client,
    (state) => state.transcripts[key]?.items.find((item) => item.branchable)?.messageId,
  );
  const branch = await me.apply({ type: "branchTask", key, messageId });
  await me.apply({ type: "openSession", key: branch.key });
  const line = await until(
    me.client,
    (state) => state.transcripts[branch.key]?.items.find((item) => item.engineLine)?.engineLine,
  );
  expect(line).toMatchObject({
    kind: "branched-from",
    taskId: key,
    messageId,
    state: "open",
    earlier: false,
  });
  expect(me.client.state.tasksByBot[ada]?.map((t) => t.key)).toContain(branch.key);
  expect(me.client.state.transcripts[branch.key]).toMatchObject({
    runs: [],
    items: [{ role: "user" }, { role: "assistant" }, { role: "system" }],
  });
  await me.client.command("task.rename", { taskId: key, title: "Soil tests" });
  await until(me.client, (state) =>
    state.transcripts[branch.key]?.items.some(
      ({ engineLine }) => engineLine?.kind === "branched-from" && engineLine.title === "Soil tests",
    ),
  );
  await me.client.command("task.archive", { taskId: key });
  await until(me.client, (state) =>
    state.transcripts[branch.key]?.items.some(
      ({ engineLine }) => engineLine?.kind === "branched-from" && engineLine.state === "archived",
    ),
  );
});

it("#8156: an older engine never receives a branch command", async () => {
  const { me, key } = await adaAndBo(REPLY, {
    reshape: (frame) => {
      if (frame.t === "welcome") delete frame.branchTask;
    },
  });
  expect(me.client.state.connection.branchTask).toBeFalsy();
  await expect(me.apply({ type: "branchTask", key, messageId: "m" })).rejects.toThrow(
    "This engine can't",
  );
});

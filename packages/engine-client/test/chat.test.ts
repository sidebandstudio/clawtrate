// Bots, tasks and chat through the session, against a real engine in this process.
import type { ClawtrateState, Transcript } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { endingOf } from "../../ui/src/live.ts";
import { ONE_ANSWER, TASK_COMMANDS } from "../src/commands/tasks.ts";
import { createRequests } from "../src/requests.ts";
import type { Viewer } from "../src/session.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

const reply = (transcript: Transcript | undefined, text: string) =>
  transcript?.items.filter(
    (item) =>
      item.role === "assistant" && item.blocks[0]?.kind === "text" && item.blocks[0].text === text,
  ) ?? [];

describe("chat on the engine", () => {
  it("#8104: Codex Skip after Stop dismisses the question without sending a new message", async () => {
    const command = vi.fn();
    const options = [
      { id: "1", label: "decline" },
      { id: "decline", label: "Skip" },
    ];
    const request = { id: "q", turnId: "old", kind: "question", status: "open", options };
    const turns = [{ id: "old", status: "stopped", stopRequested: true }];
    const viewer = {
      client: { command, record: () => ({ requests: [request], turns }) },
      mine: (key: string) => key,
    } as unknown as Viewer;
    const press = { type: "answerQuestion", key: "task", questionId: "old:q" } as const;
    const ids = { turnId: "old", requestId: "q" };
    for (const choice of [{ option: 1 }, { option: 0 }, "Skip"])
      await TASK_COMMANDS.answerQuestion({ ...press, answers: { answer: [choice] } }, viewer);
    expect(command.mock.calls).toEqual([
      ["request.skip", ids],
      ["request.answer", { ...ids, answer: { optionId: "1" } }],
      ["request.answer", { ...ids, answer: { text: "Skip" } }],
    ]);
  });

  it("#6447: a private answer goes only to an open question of a run that still waits", async () => {
    const command = vi.fn((_kind: string, _payload: object, _id: string) => {});
    const request = {
      ...{ id: "q", turnId: "old", kind: "question", secret: true, status: "open", options: [] },
    };
    const old = { id: "old", status: "stopped", stopRequested: false };
    const turns = [old, { id: "new", status: "running", stopRequested: false }];
    const viewer = {
      client: { command, commandOnce: command, record: () => ({ requests: [request], turns }) },
      mine: (key: string) => key,
    } as unknown as Viewer;
    const answers = { answer: ["stand-in-words"] };
    const send = () =>
      TASK_COMMANDS.answerQuestion(
        { type: "answerQuestion", key: "task", questionId: "old:q", answers },
        viewer,
      );
    await expect(send()).rejects.toThrow("no longer open");
    old.status = "running";
    old.stopRequested = true;
    await expect(send()).rejects.toThrow("no longer open");
    old.stopRequested = false;
    request.status = "answered";
    await expect(send()).rejects.toThrow("no longer open");
    expect(command).not.toHaveBeenCalled();
    request.status = "open";
    await send();
    expect(command.mock.calls.map(([kind, payload]) => [kind, payload])).toEqual([
      [
        "request.answer",
        {
          ...{ turnId: "old", requestId: "q" },
          answer: { text: "stand-in-words" },
        },
      ],
    ]);
  });

  it("#6447: an answer for the waiting run alone says so to the engine, and any other goes as before", async () => {
    const command = vi.fn((_kind: string, _payload: object) => {});
    const request = { id: "q", turnId: "run", kind: "question", status: "open", options: [] };
    const turns = [{ id: "run", status: "stopped", stopRequested: false }];
    const viewer = {
      client: { command, record: () => ({ requests: [request], turns }) },
      mine: (key: string) => key,
    } as unknown as Viewer;
    const given = {
      type: "answerQuestion" as const,
      key: "task",
      questionId: "run:q",
      answers: { answer: ["Blue"] },
    };
    await TASK_COMMANDS.answerQuestion({ ...given, liveOnly: true }, viewer);
    await TASK_COMMANDS.answerQuestion(given, viewer);
    const payload = { turnId: "run", requestId: "q", answer: { text: "Blue" } };
    expect(command.mock.calls).toEqual([
      ["request.answer", { ...payload, liveOnly: true }],
      ["request.answer", payload],
    ]);
  });

  it("#6447: a private answer cut off by a dropped connection is never sent again by itself, as an ordinary one is", async () => {
    const requests = createRequests("c");
    const sent: string[] = [];
    const send = (frame: { payload: object }) => {
      sent.push(JSON.stringify(frame.payload));
      return true;
    };
    const asked = { id: "q", turnId: "run", kind: "question", status: "open", options: [] };
    const turns = [{ id: "run", status: "running", stopRequested: false }];
    const answer = (words: string, more: object) =>
      TASK_COMMANDS.answerQuestion(
        {
          ...{ type: "answerQuestion", key: "task", questionId: "run:q" },
          answers: { answer: [words] },
        },
        {
          client: {
            command: (kind: string, payload: object) =>
              requests.add("command", kind, payload as never, send),
            commandOnce: (kind: string, payload: object, id: string) =>
              requests.addOnce(kind, payload as never, id, send),
            record: () => ({ requests: [{ ...asked, ...more }], turns }),
          },
          mine: (key: string) => key,
        } as unknown as Viewer,
      );
    const secret = answer("stand-in-words", { secret: true });
    void answer("Plain words", {}).catch(() => {});
    const ended = secret.then(
      () => "taken",
      (error: Error) => error.name,
    );
    requests.dropped();
    requests.resend((frame) => void send(frame), {});
    const times = (words: string) => sent.filter((each) => each.includes(words)).length;
    expect([times("stand-in-words"), times("Plain words")]).toEqual([1, 2]);
    expect(await ended).toBe("OutcomeUnknownError");
    requests.fail();
  });

  it("#5718: a scoped yes echoes the displayed folder as one use on the wire, never a generic always", async () => {
    const command = vi.fn();
    const readScope = { kind: "read_folder", path: "/work/May" } as const;
    const request = {
      id: "read",
      turnId: "run",
      kind: "approval",
      status: "open",
      action: { kind: "tool", tool: "Read", readScope },
      options: [
        { id: "allow_once", label: "Allow once" },
        { id: "decline", label: "Decline" },
      ],
    };
    const viewer = {
      client: { command, record: () => ({ requests: [request] }) },
      mine: (key: string) => key,
    } as unknown as Viewer;
    const yes = {
      type: "resolveApproval",
      key: "task",
      approvalId: "run:read",
      decision: "allow-always",
      expiresInDays: null,
    } as const;
    await expect(TASK_COMMANDS.resolveApproval(yes, viewer)).rejects.toThrow();
    await expect(
      TASK_COMMANDS.resolveApproval({ ...yes, readScope: { ...readScope, path: "/work" } }, viewer),
    ).rejects.toThrow();
    await TASK_COMMANDS.resolveApproval({ ...yes, readScope }, viewer);
    expect(command).toHaveBeenCalledWith("request.answer", {
      turnId: "run",
      requestId: "read",
      answer: { optionId: "allow_once", readScope },
    });
    Object.assign(request, { action: { kind: "tool", tool: "Read", exact: true } });
    await expect(TASK_COMMANDS.resolveApproval({ ...yes, readScope }, viewer)).rejects.toThrow();
    await expect(TASK_COMMANDS.resolveApproval(yes, viewer)).rejects.toThrow();
    expect(command).toHaveBeenCalledTimes(1);
  });

  it("#3348: the Allow button and the live card must agree about installing Clawtrate", async () => {
    const command = vi.fn();
    const action = {
      kind: "access",
      computer: "consent",
      installClawtrate: true as true | undefined,
    };
    const request = {
      id: "access",
      turnId: "run",
      kind: "approval",
      status: "open",
      action,
      options: [{ id: "allow_once", label: "Allow for this task" }],
    };
    const viewer = {
      client: { command, record: () => ({ requests: [request] }) },
      mine: (key: string) => key,
    } as unknown as Viewer;
    const allow = {
      type: "resolveApproval",
      key: "task",
      approvalId: "run:access",
      decision: "allow-once",
      expiresInDays: null,
    } as const;
    const install = { ...allow, installClawtrate: true as const };
    await expect(TASK_COMMANDS.resolveApproval(allow, viewer)).rejects.toThrow();
    expect(command).not.toHaveBeenCalled();
    await TASK_COMMANDS.resolveApproval(install, viewer);
    const answer = { turnId: "run", requestId: "access", answer: { optionId: "allow_once" } };
    expect(command).toHaveBeenCalledWith("request.answer", { ...answer, installClawtrate: true });
    action.installClawtrate = undefined;
    await expect(TASK_COMMANDS.resolveApproval(install, viewer)).rejects.toThrow();
    await TASK_COMMANDS.resolveApproval(allow, viewer);
    expect(command).toHaveBeenCalledTimes(2);
    expect(command).toHaveBeenLastCalledWith("request.answer", answer);
    // Its Don't allow, though the request lists no such option.
    await TASK_COMMANDS.resolveApproval({ ...allow, decision: "deny" }, viewer);
    expect(command).toHaveBeenLastCalledWith("request.skip", {
      turnId: "run",
      requestId: "access",
    });
    command.mockClear();
    Object.assign(action, { installClawtrate: true, reinstallFor: "Ada" });
    request.options = [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Stop" },
    ];
    await expect(
      TASK_COMMANDS.resolveApproval({ ...install, decision: "allow-always" }, viewer),
    ).rejects.toThrow();
    await expect(
      TASK_COMMANDS.resolveApproval({ ...install, decision: "deny" }, viewer),
    ).rejects.toThrow();
    expect(command).not.toHaveBeenCalled();
    await TASK_COMMANDS.resolveApproval({ ...allow, decision: "deny" }, viewer);
    expect(command).toHaveBeenLastCalledWith("request.skip", {
      turnId: "run",
      requestId: "access",
    });
    await TASK_COMMANDS.resolveApproval(install, viewer);
    expect(command).toHaveBeenLastCalledWith("request.answer", {
      ...answer,
      installClawtrate: true,
    });
  });

  it("makes a bot and a task, and shows the reply as it is written and then once, stored", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["Hello", " there"] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    expect(me.client.state.bots.map((each) => each.id)).toEqual([botId]);

    const seen: ClawtrateState[] = [];
    me.client.store.subscribe((state) => seen.push(state));
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Garden" });
    expect(me.session.openTasks()).toEqual(new Set([key]));
    await me.apply({ type: "openSession", key });
    const done = await until(me.client, (state) => {
      const transcript = state.transcripts[key];
      return (
        transcript?.runs[0]?.state === "completed" &&
        reply(transcript, "Hello there").length > 0 &&
        transcript
      );
    });

    expect(done.items.map((item) => item.role)).toEqual(["user", "assistant"]);
    expect(reply(done, "Hello there")).toHaveLength(1);
    expect(done.live).toBeNull();
    // Before it was stored whole, the reply was text being written, not an item.
    const writing = seen.find((state) => state.transcripts[key]?.live?.text === "Hello");
    expect(writing?.transcripts[key]?.items.map((item) => item.role)).toEqual(["user"]);
    // The list hears of the end on its own stream, maybe after the task's.
    const listed = await until(me.client, (state) =>
      state.tasksByBot[botId]?.find((task) => task.status === "done"),
    );
    expect([listed.key, listed.title]).toEqual([key, "Garden"]);
  });

  it("answers a question and an approval from their cards, and a stopped turn shows stopped", async () => {
    const { address } = await engine([
      [
        {
          type: "ask",
          id: "q",
          kind: "question",
          prompt: "Which bed?",
          options: [{ id: "north", label: "North" }],
        },
        {
          type: "ask",
          id: "a",
          kind: "approval",
          prompt: "Water it?",
          // Codex's older set: its Deny is `denied`, and nothing here may send `decline`.
          options: [
            { id: "approved", label: "Allow" },
            { id: "approved_for_session", label: "Allow for this session" },
            { id: "denied", label: "Decline" },
            { id: "abort", label: "Decline and stop" },
          ],
        },
        { type: "say", pieces: ["Watered."] },
      ],
      [{ type: "ask", id: "w", kind: "question", prompt: "Still there?" }],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({
      type: "createTask",
      botId,
      text: "Water the garden",
      label: null,
    });

    const question = await until(me.client, (state) => state.transcripts[key]?.questions[0]);
    expect(question.questions[0]?.question).toBe("Which bed?");
    expect(question.status).toBe("pending");
    expect(me.client.state.transcripts[key]?.runs[0]?.state).toBe("waiting");
    // The card has one question: a second answer, or another question's, is refused, not dropped.
    for (const answers of [
      { answer: [{ option: 0 }, "South"] },
      { answer: [{ option: 0 }, { option: 0 }] },
      { answer: ["North"], other: ["x"] },
    ]) {
      const given = { type: "answerQuestion", key, questionId: question.id, answers } as const;
      await expect(me.apply(given)).rejects.toThrow(ONE_ANSWER);
    }
    expect(me.client.state.transcripts[key]?.questions[0]?.status).toBe("pending");
    await me.apply({
      type: "answerQuestion",
      key,
      questionId: question.id,
      answers: { answer: [{ option: 0 }] },
    });

    const approval = await until(me.client, (state) => state.transcripts[key]?.approvals[0]);
    expect(approval.plugin?.title).toBe("Water it?");
    expect(approval.allowedDecisions).toEqual(["allow-once", "deny"]);
    await me.apply({
      type: "resolveApproval",
      key,
      approvalId: approval.id,
      decision: "deny",
      expiresInDays: null,
    });

    const done = await until(me.client, (state) => {
      const transcript = state.transcripts[key];
      return transcript?.runs[0]?.state === "completed" && transcript;
    });
    // Answered, the card is settled, and the answer is the person's message, under its question.
    expect(done.questions.map((card) => [card.status, card.answers])).toEqual([
      ["answered", { answer: ["North"] }],
    ]);
    const answered = done.items.find((item) => item.answers !== undefined);
    expect(answered).toMatchObject({
      role: "user",
      blocks: [{ kind: "text", text: "North" }],
      answers: { id: question.id, question: "Which bed?" },
    });
    expect([done.approvals[0]?.status, done.approvals[0]?.decision]).toEqual(["denied", "deny"]);
    expect(reply(done, "Watered.")).toHaveLength(1);

    await me.apply({ type: "sendMessage", key, text: "Again", mode: "auto", attachmentIds: [] });
    const asking = await until(
      me.client,
      (state) =>
        state.transcripts[key]?.runs[1]?.state === "waiting" && state.transcripts[key]!.runs[1]!,
    );
    await me.apply({ type: "stopRun", key, runId: asking.id });
    const stopped = await until(
      me.client,
      (state) =>
        state.transcripts[key]?.runs[1]?.state === "stopped" && state.transcripts[key]!.runs[1]!,
    );
    // The screen reads it as the person's own Stop, not one made somewhere else.
    expect(endingOf(stopped)).toMatchObject({ kind: "stopped", elsewhere: false });
  });

  it("keeps the bots and another task's transcript the same objects when a message arrives", async () => {
    const { address } = await engine([
      [{ type: "say", pieces: ["Done."] }],
      [{ type: "say", pieces: ["Again."] }],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    const first = (await me.apply({ type: "createTask", botId, text: "One", label: null })).key;
    const second = (await me.apply({ type: "createTask", botId, text: "Two", label: null })).key;
    await until(me.client, (state) =>
      [first, second].every((key) => state.transcripts[key]?.runs[0]?.state === "completed"),
    );

    const before = me.client.state;
    await me.apply({
      type: "sendMessage",
      key: first,
      text: "More",
      mode: "auto",
      attachmentIds: [],
    });
    await until(me.client, (state) => state.transcripts[first]?.runs[1]?.state === "completed");
    const after = me.client.state;
    expect(after.transcripts[first]).not.toBe(before.transcripts[first]);
    expect(after.bots).toBe(before.bots);
    expect(after.transcripts[second]).toBe(before.transcripts[second]);
    // An item that did not change keeps its object too.
    expect(after.transcripts[first]?.items[0]).toBe(before.transcripts[first]?.items[0]);
  });
});

describe("a chat held open out of sight", () => {
  /** Ada's main chat held as `opens` opens it, its first request sent there and answered. */
  async function answered(opens: (me: Peer, key: string) => Promise<void>) {
    const { address } = await engine([[{ type: "say", pieces: ["On it."] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await until(me.client, (state) =>
      state.tasksByBot[botId]?.find((task) => task.isMain),
    );
    await opens(me, key);
    await me.apply({
      type: "sendMessage",
      key,
      text: "Plan my week.",
      mode: "auto",
      attachmentIds: [],
    });
    return until(me.client, (state) =>
      state.tasksByBot[botId]?.find((task) => task.key === key && task.status === "done"),
    );
  }

  it("#4268: a reply in a chat only held, as a new bot's is until its first request goes, is left unread", async () => {
    const held = await answered((me, key) => me.apply({ type: "openSession", key, preview: true }));
    expect(held.unread).toBe(true);
  });

  it("#4069: a reply in a chat left and kept only for the way back from a search result is left unread", async () => {
    const kept = await answered(async (me, key) => {
      await me.apply({ type: "openSession", key });
      await me.apply({ type: "openSession", key, preview: true, spare: true });
    });
    expect(kept.unread).toBe(true);
  });

  it("#4760: a reply while the window is put away is unread on another device, and read once the window is back and reads it", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["On it."] }]]);
    const me = await peer(address);
    const phone = await peer(address);
    const botId = await bot(me);
    const { key } = await until(me.client, (state) =>
      state.tasksByBot[botId]?.find((task) => task.isMain),
    );
    await me.apply({ type: "openSession", key });
    me.session.away!(true);
    await me.apply({
      type: "sendMessage",
      key,
      text: "Plan my week.",
      mode: "auto",
      attachmentIds: [],
    });
    const away = await until(phone.client, (state) =>
      state.tasksByBot[botId]?.find((task) => task.key === key && task.status === "done"),
    );
    expect(away.unread).toBe(true);
    // This window has heard so too: its page marks only a chat it holds as unread.
    await until(me.client, (state) =>
      state.tasksByBot[botId]?.find((task) => task.key === key && task.unread === true),
    );
    // Back, the window reads its open chat again, as its page does once it shows.
    me.session.away!(false);
    await me.apply({ type: "markTask", key, unread: false, opened: true });
    const back = await until(phone.client, (state) =>
      state.tasksByBot[botId]?.find((task) => task.key === key && task.unread !== true),
    );
    expect(back.unread).not.toBe(true);
  });

  it("#5276: a window says somebody is at a chat only of one it has open as its own, and that nobody is once it closes", async () => {
    const { address } = await engine([[]]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await until(me.client, (state) =>
      state.tasksByBot[botId]?.find((task) => task.isMain),
    );
    const said = vi.spyOn(me.client, "present");
    me.session.present!(key);
    await me.apply({ type: "openSession", key, preview: true });
    me.session.present!(key);
    expect(said).not.toHaveBeenCalled();
    await me.apply({ type: "openSession", key });
    me.session.present!(key);
    me.session.dispose();
    me.session.present!(key);
    expect(said.mock.calls).toEqual([[key], [null]]);
  });

  it("#4268: a held chat the window opens as its own counts as read, as an open one does (the control)", async () => {
    const shown = await answered(async (me, key) => {
      await me.apply({ type: "openSession", key, preview: true });
      await me.apply({ type: "openSession", key });
    });
    expect(shown.unread).toBe(false);
  });
});

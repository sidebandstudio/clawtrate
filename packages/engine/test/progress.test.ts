// A bot's words on the way to its answer are marked progress notes in the record, by the same
// rule that picks a hand-off's answer (`TaskAnswer`), so a reload reads them as they were drawn.
import { randomUUID } from "node:crypto";
import {
  CodexAdapter,
  OpenWork,
  ScriptedAgent,
  type AgentAdapter,
  type MessageEvent,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createTurnRunner, Live, openRecord, type BotSetup } from "../src/index.ts";
import { TaskAnswer } from "../src/turns/task-result.ts";
import { normalize, playCodex } from "../../agents/test/codex/replay.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "claude", instructions: "Be brief." };

const say = (text: string, more: Partial<Extract<ScriptStep, { type: "say" }>> = {}) =>
  ({ type: "say", pieces: [text], ...more }) as const;
const work = (id: string, kind: "command" | "thinking" = "command") =>
  ({ type: "work", id, kind, title: id, status: "completed" }) as const;

async function played(
  steps: readonly ScriptStep[],
  agent: AgentAdapter = new ScriptedAgent({ turns: [steps] }),
  /**
   * Told each event's kind as it is recorded, with a way to send the person's words, and one to
   * press an option of the question open now: false when there is none.
   */
  during?: (
    kind: string,
    send: (text: string, inThread?: boolean) => void,
    press: (choice: string | { text: string }) => boolean,
  ) => void,
) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const runner = createTurnRunner({
    record,
    agents: new Map([[BOT.agent, agent]]),
    resolveBot: async () => BOT,
    live: new Live(),
    clock,
  });
  record.startWorker({ handlers: runner.handlers, now: clock.now });
  onTestFinished(() => runner.close());
  const taskId = taskIdOf(createTask(record));
  const kinds: string[] = [];
  /** `inThread`: as a reply to the bot's first words. */
  const send = (text: string, inThread = false) => {
    const replyTo = record.snapshot(taskId).messages.find(({ role }) => role === "bot")?.id;
    const payload = { taskId, text, ...(inThread && { replyTo }) };
    record.commit({ id: randomUUID(), kind: "message.send", payload, at: 6000 });
  };
  const press = (choice: string | { text: string }) => {
    const open = record.snapshot(taskId).requests.find((each) => each.status === "open");
    if (open === undefined) return false;
    const answer = typeof choice === "string" ? { optionId: choice } : choice;
    const payload = { turnId: open.turnId, requestId: open.id, answer };
    record.commit({ id: randomUUID(), kind: "request.answer", payload, at: 6000 });
    return true;
  };
  const ended = new Promise<void>((resolve) => {
    record.subscribe((event) => {
      kinds.push(event.kind);
      during?.(event.kind, send, press);
      if (event.kind === "turn.ended") resolve();
    });
  });
  record.commit({ id: "send", kind: "message.send", payload: { taskId, text: "Hi" }, at: 5000 });
  await ended;
  const words = (messages: { role: string; text: string; progress?: true }[]) =>
    messages.filter((m) => m.role === "bot").map(({ text, progress }) => ({ text, progress }));
  const messages = record.snapshot(taskId).messages;
  return {
    kinds,
    messages,
    words: words(messages),
    // A reload reads the record afresh.
    stored: () => openRecord(path).snapshot(taskId).messages,
    reloaded: () => words(openRecord(path).snapshot(taskId).messages),
  };
}

describe("#7816: the bot's words after a message sent in a thread while it works", () => {
  const play = (inThread: boolean) => {
    let sent = false;
    const steps: ScriptStep[] = [
      say("I'll look at the beds."),
      work("look"),
      { type: "heed", saying: "About that: " },
      work("dig"),
      say("All done."),
    ];
    return played(
      steps,
      new ScriptedAgent({ turns: [steps], capabilities: { canSteer: true } }),
      (kind, send) => {
        if (kind !== "item.changed" || sent) return;
        sent = true;
        send("Why?", inThread);
      },
    );
  };
  const threads = (messages: readonly { role: string; text: string; thread?: unknown }[]) =>
    messages.filter(({ role }) => role === "bot").map(({ text, thread }) => [text, thread]);

  it("#7816: only the first of them belong in its thread, also when the bot works on and after a restart", async () => {
    const { messages, words, stored } = await play(true);
    const first = messages.find(({ role }) => role === "bot")!;
    const thread = messages.find(({ status }) => status === "steered")?.replyTo;
    expect(thread).toMatchObject({ messageId: first.id, text: first.text });
    const expected = [
      ["I'll look at the beds.", undefined],
      ["About that: Why?", thread],
      ["All done.", undefined],
    ];
    expect(threads(messages)).toEqual(expected);
    expect(threads(stored())).toEqual(expected);
    expect(words[1]?.progress).toBe(true);
  });

  it("#7816: belong in no thread when it was sent to the chat", async () => {
    const { messages } = await play(false);
    expect(threads(messages).map(([, thread]) => thread)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("progress notes", () => {
  it("#3704: words an action followed are progress, the words after the last action the answer", async () => {
    const turn = await played([
      say("I'm checking what this machine runs.", { responseId: "r1" }),
      work("look"),
      say("Now comparing prices.", { responseId: "r2" }),
      work("thought", "thinking"),
      work("compare"),
      say("It was a good buy.", { responseId: "r3" }),
      say("Here is why.", { responseId: "r3" }),
    ]);
    const expected = [
      { text: "I'm checking what this machine runs.", progress: true },
      { text: "Now comparing prices.", progress: true },
      { text: "It was a good buy.", progress: undefined },
      { text: "Here is why.", progress: undefined },
    ];
    expect(turn.words).toEqual(expected);
    expect(turn.kinds.indexOf("message.progress")).toBeLessThan(turn.kinds.indexOf("item.changed"));
    expect(turn.reloaded()).toEqual(expected);
  });

  it("#3704: words the program calls commentary are progress as soon as they are whole", async () => {
    const turn = await played([
      say("Looking.", { phase: "commentary" }),
      say("Done.", { phase: "final_answer" }),
    ]);
    expect(turn.words).toEqual([
      { text: "Looking.", progress: true },
      { text: "Done.", progress: undefined },
    ]);
  });

  it("#3704: words no action followed stay the answer, a steer's reply among them", async () => {
    const turn = await played([say("Here is the first part."), say("And the rest.")]);
    expect(turn.words).toEqual([
      { text: "Here is the first part.", progress: undefined },
      { text: "And the rest.", progress: undefined },
    ]);
    expect(turn.kinds).not.toContain("message.progress");
  });

  it("#3704: words between an action's start and its later report stay the answer", async () => {
    const turn = await played([
      { ...work("look"), status: "running" },
      say("Here is the first part."),
      work("look"),
      say("And the rest."),
    ]);
    expect(turn.kinds).not.toContain("message.progress");
  });

  it("#3704: words before a last action with nothing after it are the answer again", async () => {
    const turn = await played([say("I'll write the report."), work("write")]);
    expect(turn.words).toEqual([{ text: "I'll write the report.", progress: undefined }]);
    expect(turn.kinds.filter((kind) => kind === "message.progress")).toHaveLength(2);
  });

  it("#4745: words said again right after themselves, as Codex says them while a command runs and as it ends, show once and are the answer", async () => {
    const turn = await played([
      { ...work("tests"), status: "running" },
      // Said while the command runs: the item carries the command's id.
      say("The tests pass.", { id: "tests", phase: "commentary" }),
      work("tests"),
      { type: "say", pieces: ["The tests ", "pass."], phase: "final_answer" },
    ]);
    expect(turn.words).toEqual([{ text: "The tests pass.", progress: undefined }]);
    expect(turn.reloaded()).toEqual(turn.words);
  });

  it("#4745: the same words twice stay twice with an action or other words between them, and words that only begin the same are kept whole", async () => {
    const acted = await played([say("Done."), work("look"), say("Done.")]);
    expect(acted.words.map(({ text }) => text)).toEqual(["Done.", "Done."]);
    const between = await played([say("Done."), say("Really."), say("Done.")]);
    expect(between.words.map(({ text }) => text)).toEqual(["Done.", "Really.", "Done."]);
    const more = await played([
      say("Done."),
      { type: "say", pieces: ["Done", ". And the report is sent."] },
    ]);
    expect(more.words.map(({ text }) => text)).toEqual(["Done.", "Done. And the report is sent."]);
  });

  it("#4745: a last message that is only the start of the one before it stays when the run finishes", async () => {
    const turn = await played([
      say("Done. The tests pass.", { phase: "commentary" }),
      say("Done.", { phase: "final_answer" }),
    ]);
    expect(turn.words).toEqual([
      { text: "Done. The tests pass.", progress: true },
      { text: "Done.", progress: undefined },
    ]);
    expect(turn.reloaded()).toEqual(turn.words);
  });

  const cut = (outcome: "stopped" | "failed"): ScriptStep[] => [
    say("The tests pass.", { phase: "commentary" }),
    { type: "say", pieces: ["The tests ", "pass"], unfinished: true },
    outcome === "stopped"
      ? { type: "end", outcome }
      : { type: "end", outcome, failure: { kind: "other", message: "It ended." } },
  ];

  it("#4745: words held back while they repeat the last are left out when the run is stopped first", async () => {
    const turn = await played(cut("stopped"));
    expect(turn.words).toEqual([{ text: "The tests pass.", progress: true }]);
    expect(turn.reloaded()).toEqual(turn.words);
  });

  it("#4745: words held back while they repeat the last are left out when the run fails first", async () => {
    const turn = await played(cut("failed"));
    expect(turn.words).toEqual([{ text: "The tests pass.", progress: true }]);
    expect(turn.reloaded()).toEqual(turn.words);
  });

  it("#4745: words that repeat the last after a person's message are kept, though the run stops first", async () => {
    let resume = () => {};
    const paused = new Promise<void>((resolve) => (resume = resolve));
    const agent = new ScriptedAgent({
      capabilities: { canSteer: true },
      clock: { sleep: () => paused },
      turns: [
        [
          say("The tests pass."),
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["The tests ", "pass"], unfinished: true },
          { type: "end", outcome: "stopped" },
        ],
      ],
    });
    let asked = false;
    const turn = await played([], agent, (kind, send) => {
      if (kind === "bot.message" && !asked) {
        asked = true;
        send("Are they all green?");
      }
      if (kind === "message.handed") resume();
    });
    expect(turn.words.map(({ text }) => text)).toEqual(["The tests pass.", "The tests pass"]);
    expect(agent.steered).toEqual(["Are they all green?"]);
  });

  it("#4745: words a run said again are its answer once, as a hand-off's answer", () => {
    const answer = new TaskAnswer();
    answer.act("tests");
    expect(
      answer.add("a", {
        type: "message",
        turnId: "t",
        id: "a",
        text: "Ok.",
        streaming: false,
        phase: "commentary",
      }),
    ).toBe(true);
    answer.act("tests");
    expect(answer.said).toBe("Ok.");
    expect(answer.repeated({ phase: "final_answer" })).toEqual(["a"]);
    expect(answer.ids).toEqual(["a"]);
    expect(answer.end()).toEqual([]);
    answer.heard();
    expect(answer.said).toBeUndefined();
  });

  it("#4745: words said again stay the answer with what follows them in the same reply, and as the part of it they were", () => {
    const said = (id: string, text: string, more: Partial<MessageEvent> = {}) =>
      ({ type: "message", turnId: "t", id, text, streaming: false, ...more }) as const;
    const next = { phase: "final_answer", responseId: "r2" } as const;
    const note = new TaskAnswer();
    note.add("a", said("a", "First section.", { phase: "commentary" }));
    expect(note.repeated(next)).toEqual(["a"]);
    note.add("b", said("b", "Last section.", next));
    expect(note.ids).toEqual(["a", "b"]);

    // Said first as the answer, in the reply before.
    const answer = new TaskAnswer();
    answer.add("a", said("a", "First section.", { responseId: "r1" }));
    expect(answer.repeated(next)).toEqual([]);
    answer.add("b", said("b", "Last section.", next));
    expect(answer.ids).toEqual(["a", "b"]);

    // Again as a part of the answer: a later whole one keeps it.
    const part = new TaskAnswer();
    part.add("a", said("a", "First section.", { phase: "commentary" }));
    expect(part.repeated({ phase: "partial_answer" })).toEqual(["a"]);
    part.add("b", said("b", "Last section.", { phase: "final_answer" }));
    expect(part.ids).toEqual(["a", "b"]);

    // The same, first said with no mark at all: Codex doesn't always give one.
    const unmarked = new TaskAnswer();
    unmarked.add("a", said("a", "First section."));
    expect(unmarked.repeated({ phase: "partial_answer" })).toEqual([]);
    unmarked.add("b", said("b", "Last section."));
    expect(unmarked.ids).toEqual(["a", "b"]);
  });

  it("#6368: a repeated reply cannot point to commentary from before the choice was taken", () => {
    const answer = new TaskAnswer();
    answer.heard({ id: "bed", kind: "question" });
    const message = { type: "message", turnId: "t", text: "Watered.", streaming: false } as const;
    answer.add("before", { ...message, id: "before", phase: "commentary" });
    answer.took("bed");
    expect(answer.said).toBeUndefined();
    answer.add("after", { ...message, id: "after", phase: "final_answer" });
    expect(answer.questionReply).toEqual({ answeredRequest: "bed", replyId: "after" });
  });

  it("#6368: only one selected option and one whole final reply get a link", async () => {
    const ask = {
      type: "ask",
      id: "bed",
      kind: "question",
      prompt: "Which bed?",
      options: [{ id: "north", label: "North bed" }],
    } as const;
    const reply = say("Watered the north bed.");
    const answer = async (steps: ScriptStep[], choice: string | { text: string } = "north") => {
      const { messages } = await played(steps, undefined, (_kind, _send, press) => {
        press(choice);
      });
      const given = messages.find((message) => message.answers)?.answers;
      expect(given?.requestId).toBe("bed");
      if (given?.replyId === undefined) return;
      const linked = messages.find((message) => message.id === given.replyId);
      expect(linked).toMatchObject({ role: "bot", status: "whole" });
      return linked?.text;
    };
    const final = say("Watered.", { phase: "final_answer" });
    expect(await answer([ask, reply])).toBe("Watered the north bed.");
    const allow = { ...ask, kind: "approval", id: "allow", prompt: "Water now?" } as const;
    expect(await answer([ask, allow, reply])).toBe("Watered the north bed.");
    expect(await answer([allow, ask, reply])).toBe("Watered the north bed.");
    expect(await answer([say("Which bed?"), ask, final])).toBe("Watered.");
    const turn = await played(
      [say("Which bed?"), ask, work("water"), final],
      undefined,
      (_kind, _send, press) => press("north"),
    );
    expect(turn.words).toEqual([
      { text: "Which bed?", progress: true },
      { text: "Watered.", progress: undefined },
    ]);
    expect(turn.messages.find((m) => m.answers)?.answers?.replyId).toBe(turn.messages.at(-1)?.id);
    expect(await answer([ask, reply, final])).toBeUndefined();
    expect(await answer([ask, say("I started thi", { unfinished: true })])).toBeUndefined();
    expect(await answer([ask, reply, { ...reply, unfinished: true }])).toBeUndefined();
    expect(
      await answer([say("Wat", { id: "r", unfinished: true }), ask, { ...final, id: "r" }]),
    ).toBeUndefined();
    expect(await answer([ask, reply], { text: "North bed" })).toBeUndefined();
    const skip = { ...ask, options: [...ask.options, { id: "decline", label: "Skip" }] };
    expect(await answer([skip, reply], "decline")).toBeUndefined();
    expect(await answer([ask, { ...ask, id: "again" }, reply])).toBeUndefined();
    expect(await answer([ask, reply, { type: "end", outcome: "stopped" }])).toBeUndefined();
    expect(await answer([ask, say("Just a part.", { phase: "partial_answer" })])).toBeUndefined();
    expect(await answer([ask, say("Checking.", { phase: "commentary" })])).toBeUndefined();
    expect(await answer([ask, reply, work("look")])).toBeUndefined();
    expect(
      await answer([ask, reply, { type: "end", outcome: "failed", failure: { kind: "other" } }]),
    ).toBeUndefined();
    // The answer to a secret one is in no message at all.
    const secret = await played(
      [{ ...ask, secret: true }, reply],
      undefined,
      (_kind, _send, press) => {
        press("north");
      },
    );
    expect(secret.words).toEqual([{ text: "Watered the north bed.", progress: undefined }]);
    expect(secret.messages.filter((message) => message.answers)).toEqual([]);
    // A program may end without closing a stream as the scripted agent normally does.
    const settle = vi.spyOn(OpenWork.prototype, "settle").mockReturnValue([]);
    onTestFinished(() => {
      settle.mockRestore();
    });
    expect(await answer([ask, reply, say("Still working", { unfinished: true })])).toBeUndefined();
    expect(await answer([ask, reply, say("Watered", { unfinished: true })])).toBeUndefined();
  });

  it("#4745: the same words after the person answered a question are said again", async () => {
    let pressed = false;
    const turn = await played(
      [
        say("Which shelf first?"),
        {
          type: "ask",
          id: "q1",
          kind: "question",
          prompt: "Start at the top?",
          options: [
            { id: "yes", label: "Yes" },
            { id: "no", label: "No" },
          ],
        },
        say("Which shelf first?"),
      ],
      undefined,
      (_kind, _send, press) => {
        if (!pressed) pressed = press("no");
      },
    );
    expect(pressed).toBe(true);
    expect(turn.words.map(({ text }) => text)).toEqual([
      "Which shelf first?",
      "Which shelf first?",
    ]);
  });

  it("#4745: Codex's sentence said while a command runs and again as the turn ends, played from its recording, shows once", async () => {
    // What the engine gives Codex is its own: only the order of the frames is the recording's.
    const loose = (frame: unknown) => {
      const { method } = frame as { method?: string };
      return method === "thread/start" || method === "turn/start"
        ? { ...(frame as object), params: {} }
        : normalize(frame);
    };
    const codex = playCodex("said_twice", { normalize: loose });
    const agent: AgentAdapter = {
      kind: "codex",
      capabilities: () => new CodexAdapter({ version: "1.2.3" }).capabilities(),
      openSession: (input) => codex.open(input),
    };
    const turn = await played([], agent);
    codex.player.finish();
    expect(turn.words).toEqual([{ text: "The tests pass.", progress: undefined }]);
  });
});

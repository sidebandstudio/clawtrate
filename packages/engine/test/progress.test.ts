// A bot's words on the way to its answer are marked progress notes in the record, by the same
// rule that picks a hand-off's answer (`TaskAnswer`), so a reload reads them as they were drawn.
import { randomUUID } from "node:crypto";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { createTurnRunner, Live, openRecord, type BotSetup } from "../src/index.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "claude", instructions: "Be brief." };

const say = (text: string, more: Partial<Extract<ScriptStep, { type: "say" }>> = {}) =>
  ({ type: "say", pieces: [text], ...more }) as const;
const work = (id: string, kind: "command" | "thinking" = "command") =>
  ({ type: "work", id, kind, title: id, status: "completed" }) as const;

async function played(steps: readonly ScriptStep[]) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const runner = createTurnRunner({
    record,
    agents: new Map([[BOT.agent, new ScriptedAgent({ turns: [steps] })]]),
    resolveBot: async () => BOT,
    live: new Live(),
    clock,
  });
  record.startWorker({ handlers: runner.handlers, now: clock.now });
  onTestFinished(() => runner.close());
  const taskId = taskIdOf(createTask(record));
  const kinds: string[] = [];
  const ended = new Promise<void>((resolve) => {
    record.subscribe((event) => {
      kinds.push(event.kind);
      if (event.kind === "turn.ended") resolve();
    });
  });
  record.commit({ id: "send", kind: "message.send", payload: { taskId, text: "Hi" }, at: 5000 });
  await ended;
  const words = (messages: { role: string; text: string; progress?: true }[]) =>
    messages.filter((m) => m.role === "bot").map(({ text, progress }) => ({ text, progress }));
  return {
    kinds,
    words: words(record.snapshot(taskId).messages),
    // A reload reads the record afresh.
    reloaded: () => words(openRecord(path).snapshot(taskId).messages),
  };
}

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
});

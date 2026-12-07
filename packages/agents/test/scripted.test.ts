import { describe, expect, it } from "vitest";
import { ScriptedAgent, type AgentEvent, type ScriptStep } from "../src/index.ts";

async function open(turns: ScriptStep[][], clock?: { sleep(ms: number): Promise<void> }) {
  const agent = new ScriptedAgent(clock ? { turns, clock } : { turns });
  const session = await agent.openSession();
  const events: AgentEvent[] = [];
  session.subscribe((event) => events.push(event));
  return { session, events };
}

const turn = { turnId: "t1", text: "hello", files: [] };
const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("the scripted agent", () => {
  it("streams text in pieces, then finishes", async () => {
    const { session, events } = await open([[{ type: "say", pieces: ["Hel", "lo", "!"] }]]);
    await session.startTurn(turn);
    const message = { type: "message", turnId: "t1", id: "t1:message:1" } as const;
    expect(events).toEqual([
      { type: "session", status: "ready" },
      { type: "turn_started", turnId: "t1" },
      { ...message, text: "Hel", streaming: true },
      { ...message, text: "Hello", streaming: true },
      { ...message, text: "Hello!", streaming: false },
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
  });

  it("waits on a question and continues on the answer", async () => {
    const options = [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ];
    const { session, events } = await open([
      [
        { type: "ask", id: "q1", kind: "question", prompt: "Go on?", options },
        { type: "say", pieces: ["Going on"] },
      ],
    ]);
    await session.startTurn(turn);
    const asked = {
      type: "request",
      turnId: "t1",
      id: "q1",
      kind: "question",
      prompt: "Go on?",
      options,
    };
    expect(events.at(-1)).toEqual({ ...asked, status: "open" });
    await settled();
    expect(events.at(-1)).toEqual({ ...asked, status: "open" });
    await expect(
      session.respond({ requestId: "q2", answer: { optionId: "yes" } }),
    ).rejects.toThrow();

    await session.respond({ requestId: "q1", answer: { optionId: "yes" } });
    await settled();
    expect(events.slice(-3)).toEqual([
      { ...asked, status: "answered" },
      { type: "message", turnId: "t1", id: "t1:message:1", text: "Going on", streaming: false },
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
  });

  it("stops in the middle and settles the open work item", async () => {
    const sleeps: number[] = [];
    let wake = () => {};
    const clock = {
      sleep: (ms: number) => (sleeps.push(ms), new Promise<void>((r) => (wake = r))),
    };
    const work = { type: "work", id: "w1", kind: "command", title: "pnpm test" } as const;
    const { session, events } = await open(
      [
        [
          work,
          { type: "pause", ms: 5_000 },
          { ...work, status: "completed" },
          { type: "say", pieces: ["done"] },
        ],
      ],
      clock,
    );
    await session.startTurn(turn);
    expect(sleeps).toEqual([5_000]);
    const item = { type: "work_item", turnId: "t1", id: "w1", kind: "command", title: "pnpm test" };
    expect(events.at(-1)).toEqual({ ...item, status: "running" });

    await session.interruptTurn();
    expect(events.slice(-2)).toEqual([
      { ...item, status: "interrupted" },
      { type: "turn_ended", turnId: "t1", outcome: "stopped" },
    ]);
    const count = events.length;
    wake();
    await settled();
    expect(events).toHaveLength(count);
  });

  it("fails on a usage limit with its reset time", async () => {
    const failure = { kind: "usage_limit", resetsAt: "2026-12-07T18:00:00.000Z" } as const;
    const { session, events } = await open([
      [
        { type: "say", pieces: ["Work", "ing"] },
        { type: "end", outcome: "failed", failure },
      ],
    ]);
    await session.startTurn(turn);
    expect(events.at(-1)).toEqual({ type: "turn_ended", turnId: "t1", outcome: "failed", failure });
  });

  it("offers no capability it lacks", async () => {
    const agent = new ScriptedAgent({ turns: [] });
    expect(agent.capabilities()).toEqual({
      canSteer: false,
      canResumeAfterRestart: false,
      permissionModes: [],
      hasSpeedOption: false,
    });
    const session = await agent.openSession();
    await expect(session.steerTurn({ text: "faster" })).rejects.toThrow("cannot steer");
  });
});

// A growing reply as a window is sent it (#7204): the first words at once, later ones together on a
// steady timer, and nothing held past what comes after it. The engine's own runner and server over a
// real socket, an agent whose every event the test gives, and a clock moved by hand: frames and
// letters are counted, never time measured.
import { randomUUID } from "node:crypto";
import type { AgentAdapter, AgentEvent } from "@clawtrate/agents";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { createTurnRunner, Live, type StoredEvent } from "../src/index.ts";
import { LIVE_EVERY_MS } from "../src/server.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock, owner, serve, type Frame } from "./socket.ts";

/** An event of the running turn's, its turn left out. */
type Given = AgentEvent extends infer Each
  ? Each extends { turnId: string }
    ? Omit<Each, "turnId">
    : never
  : never;

async function engine() {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const live = new Live();
  const clock = manualClock();
  clock.advance(10_000);
  let listener: (event: AgentEvent) => void = () => {};
  let turnId = "";
  const started = Promise.withResolvers<void>();
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () =>
      new ScriptedAgent({ turns: [], capabilities: { canSteer: true } }).capabilities(),
    openSession: async () => ({
      subscribe: (each) => ((listener = each), () => {}),
      startTurn: async (turn) => {
        turnId = turn.turnId;
        started.resolve();
      },
      steerTurn: async () => {},
      interruptTurn: async () => give({ type: "turn_ended", outcome: "stopped" } as Given),
      respond: async () => {},
      close: async () => {},
    }),
  };
  const give = (event: Given) => listener({ ...event, turnId } as AgentEvent);
  const runner = createTurnRunner({
    ...{ record, live, clock, agents: new Map([["scripted", adapter]]) },
    resolveBot: async () => ({ folder: "/bots/ada", agent: "scripted", instructions: "Be brief." }),
  });
  const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
  onTestFinished(() => runner.close());
  // The server's timers for growing replies, counted.
  const timers = new Set<() => void>();
  const after = (ms: number, run: () => void) => {
    const timer = () => (timers.delete(timer), run());
    if (ms === LIVE_EVERY_MS) timers.add(timer);
    const cancel = clock.after(ms, timer);
    return () => (timers.delete(timer), cancel());
  };
  const server = await serve(record, { live, clock: { now: clock.now, after } });
  const taskId = taskIdOf(createTask(record));
  let sent = 0;
  const command = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `person-${++sent}`, kind, payload, at: 5000 });
  /** A window that follows the task, and the frames of its growing replies and its events so far. */
  const window = async () => {
    const peer = await owner(server.port);
    peer.send({ t: "follow", stream: "task", taskId });
    await peer.next();
    const frames = async () => {
      // Its answer comes after all that was sent before it.
      await peer.call("nothing");
      return peer.texts.flatMap((text) => {
        const frame = JSON.parse(text) as Frame;
        return frame.t === "task.live" || frame.t === "task.events" ? [frame] : [];
      });
    };
    return {
      peer,
      frames,
      /** Each frame as the text of a growing reply, or the kind of its event. */
      told: async () =>
        (await frames()).flatMap((frame) =>
          frame.t === "task.live"
            ? [String(frame.text)]
            : (frame.events as StoredEvent[]).map(({ kind }) => kind),
        ),
    };
  };
  /** The turn a message starts, running. */
  const begin = async (more: Record<string, unknown> = {}) => {
    const message = command("message.send", { taskId, text: "Hello", ...more });
    void worker.drain();
    await started.promise;
    return String(message.events[0]!.payload.startsTurn);
  };
  const says = (text: string, id = "m1") =>
    give({ type: "message", id, text, streaming: true } as Given);
  const said = (text: string, id = "m1") =>
    give({ type: "message", id, text, streaming: false } as Given);
  const end = () => give({ type: "turn_ended", outcome: "finished" } as Given);
  return { record, clock, live, timers, taskId, command, window, begin, give, says, said, end };
}

/** What came after the turn's message was handed to the agent, in the order it was sent. */
const since = (told: string[]) => told.slice(told.indexOf("turn.handed") + 1);

describe("#7204: a growing reply, as a window is sent it", () => {
  it("#7204: 1,000 pieces of 20 letters go as a steady few, the first at once, and the end is whole", async () => {
    const at = await engine();
    const window = await at.window();
    await at.begin();
    const piece = "Nineteen letters... ";
    const whole = piece.repeat(1_000);
    at.says(piece);
    expect(since(await window.told())[0]).toBe(piece);
    for (let n = 2; n < 1_000; n += 1) {
      at.clock.advance(50);
      at.says(piece.repeat(n));
    }
    at.said(whole);
    const lives = (await window.frames()).filter((frame) => frame.t === "task.live");
    const texts = lives.map((frame) => String(frame.text));
    const seconds = (999 * 50) / 1_000;
    expect(texts.length).toBeLessThanOrEqual(1 + (seconds * 1_000) / LIVE_EVERY_MS);
    // Before, each piece: 1,000 frames and about 10 million letters.
    const steps = texts.length - 1;
    expect(texts.join("").length).toBeLessThanOrEqual(whole.length * (steps / 2 + 1));
    // Each is longer than the one before it, and none is more than a moment behind.
    expect(texts.every((text, n) => n === 0 || text.length > texts[n - 1]!.length)).toBe(true);
    expect(at.record.snapshot(at.taskId).messages.at(-1)).toMatchObject({
      ...{ text: whole, status: "whole" },
    });
    at.end();
    at.clock.advance(10 * LIVE_EVERY_MS);
    const told = since(await window.told());
    expect(
      told.slice(told.lastIndexOf("bot.message") + 1).filter((each) => /\s/.test(each)),
    ).toEqual([]);
  });

  it("#7204: words that come slower than the timer, and the first of each reply, go at once", async () => {
    const at = await engine();
    const window = await at.window();
    await at.begin();
    const live = async () => (await window.told()).filter((each) => !each.includes("."));
    at.says("One");
    at.clock.advance(LIVE_EVERY_MS);
    at.says("One two");
    expect(await live()).toEqual(["One", "One two"]);
    at.says("One two three");
    expect(await live()).toEqual(["One", "One two"]);
    // Another reply's first words, with the timer going: what is held of the last goes before them.
    at.says("Next", "m2");
    expect(await live()).toEqual(["One", "One two", "One two three", "Next"]);
  });

  const item = { type: "work_item", id: "i1", kind: "command", status: "running", title: "ls" };
  const ask = {
    ...{ type: "request", id: "q1", prompt: "Go on?", status: "open" },
    options: [{ id: "yes", label: "Yes" }],
  };
  it.each([
    ["a tool step", "item.changed", (at) => at.give(item as Given)],
    ["an approval", "request.changed", (at) => at.give({ ...ask, kind: "approval" } as Given)],
    ["a question", "request.changed", (at) => at.give({ ...ask, kind: "question" } as Given)],
    [
      "a person's words to a run at work",
      "message.sent",
      (at) => void at.command("message.send", { taskId: at.taskId, text: "Shorter" }),
    ],
  ] as [string, string, (at: Awaited<ReturnType<typeof engine>>) => void][])(
    "#7204: words before %s go before it, at once",
    async (_, kind, then) => {
      const at = await engine();
      const window = await at.window();
      await at.begin();
      at.says("Let me");
      at.says("Let me look");
      then(at);
      const told = since(await window.told()).filter((each) => each !== "bot.message");
      expect(told.slice(0, 3)).toEqual(["Let me", "Let me look", kind]);
    },
  );

  it.each(["stopped", "finished", "deleted"])(
    "#7204: nothing of a reply follows its end once %s, and no timer stays",
    async (how) => {
      const at = await engine();
      const window = await at.window();
      const turnId = await at.begin();
      at.says("High");
      at.says("High at");
      expect(at.timers.size).toBe(1);
      if (how === "stopped") at.command("turn.stop", { turnId });
      else if (how === "deleted") at.command("task.delete", { taskId: at.taskId });
      else {
        at.said("High at noon");
        at.end();
      }
      const last = how === "deleted" ? "task.deleted" : "turn.ended";
      await expect.poll(window.told).toContain(last);
      at.clock.advance(10 * LIVE_EVERY_MS);
      const told = await window.told();
      expect(told.slice(told.indexOf(last) + 1).filter((each) => each.startsWith("High"))).toEqual(
        [],
      );
      // The words shown are the ones kept: the last of them came with the stored reply.
      const { messages } = at.record.snapshot(at.taskId);
      if (how === "stopped") expect(messages.at(-1)?.text).toBe("High at");
      if (how === "finished") {
        expect(told.filter((each) => each.startsWith("High"))).toEqual(["High"]);
        expect(messages.at(-1)?.text).toBe("High at noon");
      }
      expect(at.timers.size).toBe(0);
    },
  );

  it("#7204: a reply on a call goes piece by piece, as it is read aloud while it is written", async () => {
    const at = await engine();
    const window = await at.window();
    const callId = String(
      at.command("call.start", { taskId: at.taskId, speech: "local" }).receipt.made[0],
    );
    await at.begin({ call: { id: callId } });
    at.says("Two");
    at.says("Two meetings.");
    at.says("Two meetings. The first");
    const told = since(await window.told()).filter((each) => each.startsWith("Two"));
    expect(told).toEqual(["Two", "Two meetings.", "Two meetings. The first"]);
  });

  it("#7204: a window that leaves takes no timer with it, and one that comes midway has the words so far at once", async () => {
    const at = await engine();
    const first = await at.window();
    await at.begin();
    at.says("High");
    at.says("High at");
    // One that comes midway has the words so far at once, before the timer sends them to the first.
    const second = await at.window();
    expect(await second.told()).toEqual(["High at"]);
    expect(await first.told()).not.toContain("High at");
    at.clock.advance(LIVE_EVERY_MS);
    expect(await first.told()).toContain("High at");
    at.says("High at noon");
    expect(at.timers.size).toBe(1);
    for (const { peer } of [first, second]) peer.socket.close();
    await expect.poll(() => at.timers.size).toBe(0);
  });
});

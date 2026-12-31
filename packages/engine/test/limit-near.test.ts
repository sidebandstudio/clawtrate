// The minutes before a run's time limit, on its task's row (#7312): as the engine counts them to stop
// the run, a wait for the person and a changed limit included, and only to an app that asks.
import { randomUUID } from "node:crypto";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { createTurnRunner, Live, TURN_LIMIT_CHECK_MS, type BotSetup } from "../src/index.ts";
import { limitNear } from "../src/turns/limit-near.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock, owner, serve, type Frame, type Peer } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "scripted", instructions: "Be brief." };
const MINUTE = 60_000;
const HOLD: ScriptStep = { type: "pause", ms: 1 };

/** An engine whose bot is at work on `steps`, each pause lasting until `go`, its limit `minutes`. */
async function working(steps: readonly ScriptStep[], minutes: number) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  let go = () => {};
  let pauses = 0;
  const sleep = () =>
    new Promise<void>((resolve) => {
      go = resolve;
      pauses += 1;
    });
  const near = limitNear();
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", new ScriptedAgent({ turns: [steps], clock: { sleep } })]]),
    resolveBot: async () => BOT,
    live: new Live(),
    clock,
    near,
  });
  record.startWorker({ handlers: runner.handlers, wakes: runner.wakes, now: clock.now });
  onTestFinished(() => runner.close());
  onTestFinished(() => go());
  const { port } = await serve(record, { near });
  let n = 0;
  const command = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `person-${++n}`, kind, payload, at: clock.now() });
  const taskId = taskIdOf(createTask(record));
  const turn = () => record.snapshot(taskId).turns[0];
  command("settings.set", { turnLimitMinutes: minutes });
  command("message.send", { taskId, text: "Hello" });
  /** Resolves once the bot is in its pause number `nth`. */
  const paused = (nth: number) => vi.waitFor(() => expect(pauses).toBe(nth));
  await paused(1);
  return { record, clock, command, taskId, turn, port, paused, go: () => go() };
}

/** An app that follows the list, and asks for the minutes, says it doesn't, or says nothing of them. */
async function app(port: number, asks: boolean | null = true) {
  const peer = await owner(port);
  if (asks !== null)
    expect(await peer.call("connection.understands", { limitIn: asks })).toMatchObject({
      value: { limitIn: asks },
    });
  peer.send({ t: "follow", stream: "shell" });
  return peer;
}

/** The minutes on the task's row in each list the app was sent since last asked, up to now. */
async function told(peer: Peer, taskId: string): Promise<(number | undefined)[]> {
  peer.send({ t: "ping" });
  const said: (number | undefined)[] = [];
  for (let frame: Frame = await peer.next(); frame.t !== "pong"; frame = await peer.next())
    if (frame.t === "shell")
      said.push(
        (frame.tasks as { id: string; limitIn?: number }[]).find(({ id }) => id === taskId)
          ?.limitIn,
      );
  return said;
}

it("#7312: a wait for the person in the middle takes the minutes away, and they go on from there", async () => {
  const e = await working(
    [HOLD, { type: "ask", id: "q", kind: "question", prompt: "Which one?" }, HOLD],
    10,
  );
  const peer = await app(e.port);
  e.clock.advance(4 * MINUTE);
  expect((await told(peer, e.taskId)).at(-1)).toBeUndefined();
  e.clock.advance(2 * MINUTE);
  expect(await told(peer, e.taskId)).toEqual([4]);
  // Less than a minute more: the same number is not sent again.
  e.clock.advance(TURN_LIMIT_CHECK_MS);
  expect(await told(peer, e.taskId)).toEqual([]);

  const request = () => e.record.snapshot(e.taskId).requests[0];
  e.go();
  await vi.waitFor(() => expect(request()?.status).toBe("open"));
  expect((await told(peer, e.taskId)).at(-1)).toBeUndefined();
  e.clock.advance(30 * MINUTE);
  expect((await told(peer, e.taskId)).filter((minutes) => minutes !== undefined)).toEqual([]);

  const answer = { text: "The first." };
  e.command("request.answer", { turnId: e.turn()!.id, requestId: request()!.id, answer });
  await e.paused(2);
  expect((await told(peer, e.taskId)).at(-1)).toBe(4);
  // The run is stopped when they are over, and the row says no more.
  e.clock.advance(4 * MINUTE);
  await vi.waitFor(() => expect(e.turn()).toMatchObject({ stopReason: "limit" }));
  await vi.waitFor(() => expect(e.turn()?.status).toBe("stopped"));
  expect((await told(peer, e.taskId)).at(-1)).toBeUndefined();
});

it("#7312: a limit changed while the run goes on counts at once", async () => {
  const e = await working([HOLD], 50);
  const peer = await app(e.port);
  e.clock.advance(6 * MINUTE);
  expect((await told(peer, e.taskId)).at(-1)).toBeUndefined();
  e.command("settings.set", { turnLimitMinutes: 9 });
  expect((await told(peer, e.taskId)).at(-1)).toBe(3);
  e.command("settings.set", { turnLimitMinutes: 20 });
  expect((await told(peer, e.taskId)).at(-1)).toBeUndefined();
});

it("#7312: an app that doesn't ask for the minutes is sent none", async () => {
  const e = await working([HOLD], 10);
  const asks = await app(e.port);
  const others = [await app(e.port, false), await app(e.port, null)];
  e.clock.advance(6 * MINUTE);
  expect((await told(asks, e.taskId)).at(-1)).toBe(4);
  for (const other of others) {
    const said = await told(other, e.taskId);
    expect(said.length).toBeGreaterThan(0);
    expect(said.filter((minutes) => minutes !== undefined)).toEqual([]);
  }
});

it("#7312: changing the minute preference updates a shell already being followed", async () => {
  const e = await working([HOLD], 10);
  const peer = await app(e.port, false);
  e.clock.advance(6 * MINUTE);
  await told(peer, e.taskId);
  for (const limitIn of [true, false]) {
    await peer.call("connection.understands", { limitIn });
    expect(await told(peer, e.taskId)).toEqual([limitIn ? 4 : undefined]);
  }
});

// Whether the engine's computer should be kept awake while a bot works on it (#6095), as a real
// engine tells its host. The bots run on the scripted agent; no computer is held here.
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine, TURN_LIMIT_CHECK_MS } from "../src/index.ts";
import { followKeepAwake } from "../src/keep-awake.ts";
import { createTask, recordPath, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const ASK: ScriptStep[] = [{ type: "ask", id: "q1", kind: "question", prompt: "Which one?" }];
const SAY: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];
const FAIL: ScriptStep[] = [
  { type: "end", outcome: "failed", failure: { kind: "other", message: "No." } },
];

const newHome = () => join(tempDir("engine-awake-"), "home");

/** An engine on `home` and what its host was told, in order. */
async function start(turns: ScriptStep[][], home = newHome(), holds = true) {
  const told: boolean[] = [];
  const clock = manualClock();
  const sleep = vi.fn(() => new Promise<void>(() => {}));
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", new ScriptedAgent({ turns, clock: { sleep } })]]),
    env: {},
    clock,
    ...(holds && { keepAwake: (awake: boolean) => void told.push(awake) }),
  });
  onTestFinished(() => engine.close());
  const me = await owner(engine.port);
  me.send({ t: "follow", stream: "shell" });
  return { engine, home, told, me, clock, sleep };
}

const until = async (peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> => {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
};
/** The next shell in which `holds` is true of its settings. */
const settings = async (peer: Peer, holds: (settings: Frame) => boolean = () => true) =>
  (await until(peer, (frame) => frame.t === "shell" && holds(frame.settings as Frame)))
    .settings as Frame;

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<string> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  expect(result).toMatchObject({ ok: true });
  return ((result.made ?? []) as string[])[0]!;
}

/** A ready bot's new tasks, as many as asked for. */
async function tasks(peer: Peer, count = 1): Promise<string[]> {
  const botId = await command(peer, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
  );
  const made: string[] = [];
  for (let i = 0; i < count; i += 1)
    made.push(await command(peer, "task.create", { botId, title: `Plan ${i}` }));
  return made;
}

const send = (peer: Peer, taskId: string) =>
  command(peer, "message.send", { taskId, text: "Go on" });
/** The task's run under way. */
async function runOf(peer: Peer, taskId: string): Promise<string> {
  peer.send({ t: "follow", stream: "task", taskId });
  const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
  return (shown.turns as Frame[]).at(-1)!.id as string;
}

describe("#6095: keeping the engine's computer awake", () => {
  it("#6095: says so as a run begins, and no longer once it finished or failed", async () => {
    for (const turn of [SAY, FAIL]) {
      const { told, me } = await start([turn]);
      const [task] = await tasks(me);
      expect(told).toEqual([]);
      await send(me, task!);
      await vi.waitFor(() => expect(told).toEqual([true, false]));
    }
  });

  it("#6095: a run that waits for the person's answer still counts, until it is stopped", async () => {
    const { told, me } = await start([ASK]);
    const [task] = await tasks(me);
    await send(me, task!);
    await until(me, (frame) => JSON.stringify(frame).includes('"waiting"'));
    expect(told).toEqual([true]);
    await command(me, "turn.stop", { turnId: await runOf(me, task!) });
    await vi.waitFor(() => expect(told).toEqual([true, false]));
  });

  it("#6095: a stalled run lets go when the engine stops it at the time limit", async () => {
    const { me, told, clock, sleep } = await start([[{ type: "pause", ms: 1 }]]);
    await command(me, "settings.set", { turnLimitMinutes: 1 });
    const [task] = await tasks(me);
    await send(me, task!);
    await vi.waitFor(() => expect(sleep).toHaveBeenCalledOnce());
    clock.advance(59_999);
    expect(told).toEqual([true]);
    clock.advance(TURN_LIMIT_CHECK_MS);
    await vi.waitFor(() => expect(told).toEqual([true, false]));
    me.send({ t: "follow", stream: "task", taskId: task! });
    const snapshot = await until(me, (frame) => frame.t === "task.snapshot");
    expect(snapshot.turns).toMatchObject([{ status: "stopped", stopReason: "limit" }]);
  });

  it("#6095: with two runs it ends with the last one, also when that one's chat is deleted", async () => {
    const { told, me } = await start([ASK, ASK]);
    const [one, two] = await tasks(me, 2);
    await send(me, one!);
    await send(me, two!);
    const first = await runOf(me, one!);
    await vi.waitFor(async () => expect(await runOf(me, two!)).toBeDefined());
    await command(me, "turn.stop", { turnId: first });
    await until(me, (frame) => JSON.stringify(frame).includes('"stopped"'));
    expect(told).toEqual([true]);
    await command(me, "task.delete", { taskId: two! });
    await vi.waitFor(() => expect(told).toEqual([true, false]));
  });

  it("#6095: ends as the engine closes with a run open, and the next start doesn't take the run it finds for one going on", async () => {
    const first = await start([ASK]);
    const [task] = await tasks(first.me);
    await send(first.me, task!);
    await vi.waitFor(() => expect(first.told).toEqual([true]));
    await first.engine.close();
    expect(first.told).toEqual([true, false]);

    const again = await start([], first.home);
    await settings(again.me);
    expect(again.told.at(-1) ?? false).toBe(false);
  });

  it("#6095: turned off during a run it ends at once, stays off for the next start, and on again it counts the run going on", async () => {
    const { engine, home, told, me } = await start([ASK]);
    expect(await settings(me)).toMatchObject({ staysAwake: true });
    const [task] = await tasks(me);
    await send(me, task!);
    await vi.waitFor(() => expect(told).toEqual([true]));
    await command(me, "settings.set", { staysAwake: false });
    await settings(me, ({ staysAwake }) => staysAwake === false);
    await vi.waitFor(() => expect(told).toEqual([true, false]));
    await command(me, "settings.set", { staysAwake: true });
    await vi.waitFor(() => expect(told).toEqual([true, false, true]));
    await command(me, "settings.set", { staysAwake: false });
    await engine.close();

    const again = await start([ASK], home);
    expect(await settings(again.me)).toMatchObject({ staysAwake: false });
    await send(again.me, task!);
    await until(again.me, (frame) => JSON.stringify(frame).includes('"waiting"'));
    expect(again.told).toEqual([]);
  });

  it("#6095: a run on another computer doesn't count, nor one that hasn't begun", async () => {
    for (const on of [null, "elsewhere"]) {
      const path = recordPath();
      const record = testRecord(path);
      const db = new DatabaseSync(path);
      db.prepare("UPDATE bots SET works_on = ?").run(on);
      db.close();
      const told: boolean[] = [];
      onTestFinished(followKeepAwake(record, (awake) => told.push(awake)));
      const taskId = taskIdOf(createTask(record));
      sendMessage(record, taskId, "send-1");
      const turnId = record.snapshot(taskId).turns[0]!.id;
      await Promise.resolve();
      expect(told).toEqual([]);
      record.commit({ id: "begin-1", kind: "turn.begin", payload: { turnId }, at: 3000 });
      expect(record.snapshot(taskId).turns[0]!.status).toBe("running");
      await Promise.resolve();
      expect(told).toEqual(on === null ? [true] : []);
    }
  });

  it("#6095: an engine whose host can't keep its computer awake has no such setting, on or off", async () => {
    const { me } = await start([], newHome(), false);
    expect(await settings(me)).not.toHaveProperty("staysAwake");
    await command(me, "settings.set", { staysAwake: false, turnLimitMinutes: 7 });
    const now = await settings(me, ({ turnLimitMinutes }) => turnLimitMinutes === 7);
    expect(now).not.toHaveProperty("staysAwake");
  });
});

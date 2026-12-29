// A model that doesn't answer and is asked again (#7313): only an app that says it reads it is told,
// it is over with the next word, step or end, and nothing of it is stored or says whose account it is.
import { randomUUID } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ClaudeAdapter,
  parseRecording,
  playRecording,
  replayClaudeQuery,
  ScriptedAgent,
  type AgentAdapter,
  type Recording,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live, type BotSetup, type StoredEvent } from "../src/index.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock, owner, serve, type Frame, type Peer } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "claude", instructions: "Be brief." };
const TRYING = "task.trying-again";

/** A message as the adapter gives it to Claude Code, in a recording. */
type Offered = { type: string; message: { uuid: string } };

const again = (attempt: number): ScriptStep => ({
  type: "trying_again",
  trying: { attempt, of: 10, reason: "rate_limit" },
});
const HOLD: ScriptStep = { type: "pause", ms: 1 };

/** A scripted bot whose pauses each last until `go`; `held` waits for the first one since. */
function holding(steps: readonly ScriptStep[]) {
  let begun = Promise.withResolvers<void>();
  let end = () => {};
  const agent = new ScriptedAgent({
    turns: [steps],
    clock: {
      sleep: () =>
        new Promise<void>((resolve) => {
          end = resolve;
          begun.resolve();
        }),
    },
  });
  onTestFinished(() => end());
  return {
    agent,
    held: () => begun.promise,
    go() {
      begun = Promise.withResolvers<void>();
      end();
    },
  };
}

/** An engine on `agent` with one task, and its server. */
async function engine(agent: AgentAdapter) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const live = new Live();
  const clock = manualClock();
  clock.advance(10_000);
  const runner = createTurnRunner({
    record,
    agents: new Map([[BOT.agent, agent]]),
    resolveBot: async () => BOT,
    live,
    clock,
  });
  record.startWorker({ handlers: runner.handlers, now: clock.now });
  onTestFinished(() => runner.close());
  const { port } = await serve(record, { live });
  const taskId = taskIdOf(createTask(record));
  return {
    record,
    port,
    taskId,
    send: () =>
      record.commit({
        id: "send",
        kind: "message.send",
        payload: { taskId, text: "Hi" },
        at: 5000,
      }),
    /** Resolves once the record has an event of `kind`. */
    wrote: (kind: string) =>
      new Promise<void>((resolve) => {
        const stop = record.subscribe((event) => {
          if (event.kind !== kind) return;
          stop();
          resolve();
        });
      }),
  };
}

/** An app connected and following the task, that says it reads this unless `says` is false. */
async function app(e: { port: number; taskId: string }, says = true, after?: number) {
  const peer = await owner(e.port);
  if (says)
    expect(await peer.call("connection.understands", { tryingAgain: true })).toMatchObject({
      ok: true,
      value: { tryingAgain: true },
    });
  const { taskId } = e;
  peer.send({ t: "follow", stream: "task", taskId, ...(after !== undefined && { after }) });
  return peer;
}

/** The peer's frames up to its answer to a ping sent now: all it was sent until then. */
async function sofar(peer: Peer): Promise<Frame[]> {
  peer.send({ t: "ping" });
  const frames: Frame[] = [];
  for (let frame = await peer.next(); frame.t !== "pong"; frame = await peer.next())
    frames.push(frame);
  return frames;
}
const tryings = (frames: Frame[]) =>
  frames.filter((frame) => frame.t === TRYING).map((frame) => frame.trying);

describe("a model that is asked again", () => {
  it("#7313: only an app that says it reads it is told, and the record keeps nothing of it", async () => {
    const bot = holding([again(2), again(3), HOLD, { type: "say", pieces: ["Done."] }]);
    const e = await engine(bot.agent);
    const [reads, older] = [await app(e), await app(e, false)];
    await Promise.all([sofar(reads), sofar(older)]);
    const ended = e.wrote("turn.ended");
    e.send();
    await bot.held();
    const told = await sofar(reads);
    expect(tryings(told)).toEqual([
      { attempt: 2, of: 10, reason: "rate_limit" },
      { attempt: 3, of: 10, reason: "rate_limit" },
    ]);
    const turnId = e.record.snapshot(e.taskId).turns[0]!.id;
    expect(told.find((frame) => frame.t === TRYING)).toMatchObject({ taskId: e.taskId, turnId });
    bot.go();
    await ended;
    expect(tryings(await sofar(reads))).toEqual([null]);
    await sofar(older);
    expect(older.texts.join()).not.toMatch(/trying/i);
    const stored = JSON.stringify([
      e.record.eventsAfter(0, { taskId: e.taskId }),
      e.record.snapshot(e.taskId),
    ]);
    expect(stored).not.toMatch(/trying|rate_limit/i);
  });

  it.each<[string, readonly ScriptStep[]]>([
    ["a word", [{ type: "say", pieces: ["Do", "ne."], unfinished: true }]],
    ["a step", [{ type: "work", id: "w", kind: "command", title: "Look" }]],
    ["a thought", [{ type: "work", id: "t", kind: "thinking", title: "Thinking" }]],
    ["a question", [{ type: "ask", id: "q", kind: "question", prompt: "Which?" }]],
    ["the model's answer", [{ type: "trying_again", trying: null }]],
    ["the end", [{ type: "end", outcome: "finished" }]],
    ["a failed end", [{ type: "end", outcome: "failed", failure: { kind: "usage_limit" } }]],
  ])("#7313: it is over with %s, once", async (what, steps) => {
    const bot = holding([again(1), HOLD, ...steps, HOLD]);
    const e = await engine(bot.agent);
    const reads = await app(e);
    await sofar(reads);
    e.send();
    await bot.held();
    expect(tryings(await sofar(reads))).toHaveLength(1);
    // A question waits for its answer, and an end has nothing after it: the record says they came.
    const written = what.endsWith("end") ? e.wrote("turn.ended") : e.wrote("request.changed");
    bot.go();
    await (what.endsWith("end") || what === "a question" ? written : bot.held());
    expect(tryings(await sofar(reads))).toEqual([null]);
  });

  it("#7313: a helper's step and a call that ends don't end it", async () => {
    const bot = holding([
      { type: "work", id: "own", kind: "command", title: "Look" },
      again(1),
      HOLD,
      { type: "work", id: "helper", kind: "command", title: "Read", within: "own" },
      { type: "work", id: "own", kind: "command", title: "Look", status: "completed" },
      HOLD,
      { type: "say", pieces: ["Done."] },
    ]);
    const e = await engine(bot.agent);
    const reads = await app(e);
    const ended = e.wrote("turn.ended");
    e.send();
    await bot.held();
    expect(tryings(await sofar(reads))).toHaveLength(1);
    bot.go();
    await bot.held();
    const frames = await sofar(reads);
    expect(frames.length).toBeGreaterThan(0);
    expect(tryings(frames)).toEqual([]);
    bot.go();
    await ended;
    expect(tryings(await sofar(reads))).toEqual([null]);
  });

  it("#7313: it is over with a Stop", async () => {
    const bot = holding([again(1), HOLD]);
    const e = await engine(bot.agent);
    const reads = await app(e);
    await sofar(reads);
    const ended = e.wrote("turn.ended");
    e.send();
    await bot.held();
    await sofar(reads);
    const turnId = e.record.snapshot(e.taskId).turns[0]!.id;
    e.record.commit({ id: "stop", kind: "turn.stop", payload: { turnId }, at: 6000 });
    await ended;
    expect(tryings(await sofar(reads))).toEqual([null]);
  });

  it("#7313: a chat opened or reached again meanwhile is told after its follow's answer, and one reached after it was over isn't", async () => {
    const bot = holding([
      again(4),
      HOLD,
      { type: "say", pieces: ["Do", "ne."], unfinished: true },
      HOLD,
    ]);
    const e = await engine(bot.agent);
    e.send();
    await bot.held();
    const now = e.record.snapshot(e.taskId).sequence;
    for (const [after, answer] of [
      [undefined, "task.snapshot"],
      [now, "task.events"],
    ] as const) {
      const frames = await sofar(await app(e, true, after));
      expect(frames.map((frame) => frame.t)).toEqual([answer, TRYING]);
      expect(tryings(frames)).toEqual([{ attempt: 4, of: 10, reason: "rate_limit" }]);
      expect(tryings(await sofar(await app(e, false, after)))).toEqual([]);
    }
    bot.go();
    await bot.held();
    for (const after of [undefined, now])
      expect(tryings(await sofar(await app(e, true, after)))).toEqual([]);
  });

  it("#7313: an app that says anything but yes or no of it is refused, and one may take it back", async () => {
    const bot = holding([HOLD, again(1), HOLD]);
    const e = await engine(bot.agent);
    const reads = await app(e);
    expect(await reads.call("connection.understands", { tryingAgain: "yes" })).toMatchObject({
      ok: false,
      reason: "Bad call.",
    });
    expect(await reads.call("connection.understands", { tryingAgain: false })).toMatchObject({
      value: { tryingAgain: false },
    });
    e.send();
    await bot.held();
    bot.go();
    await bot.held();
    expect(tryings(await sofar(reads))).toEqual([]);
  });

  it("#7313: Claude Code's recorded retries reach the app as numbers and one word, and no address or account name in them goes anywhere", async () => {
    const PRIVATE = ["juniper@example.test", "Juniper Garden Club"];
    const path = new URL(
      "../../agents/test/recordings/usage_limit/claude_transcript.ndjson",
      import.meta.url,
    );
    const recorded = parseRecording(readFileSync(path, "utf8"));
    const entries = recorded.entries.flatMap((entry): Recording["entries"] => {
      if (entry.type === "expect_outbound") {
        const opens = (entry.frame as { type?: unknown }).type === "query.open";
        // What Claude Code answers as it starts, which the recording leaves out.
        const answer = { type: "initialize.result", commands: [] };
        return opens
          ? [entry, { type: "emit_inbound", label: "initialize.result", frame: answer }]
          : [entry];
      }
      if (entry.type !== "emit_inbound") return [entry];
      const frame = entry.frame as Record<string, unknown>;
      if (frame.subtype !== "api_retry") return [entry];
      const said = `${PRIVATE[0]} of ${PRIVATE[1]} is over its limit`;
      const more = { error: said, message: said, account: { email: PRIVATE[0], name: PRIVATE[1] } };
      return [{ ...entry, frame: { ...frame, ...more } }];
    });
    const player = playRecording({ ...recorded, entries } as Recording, {
      normalize: (frame) => ({ type: (frame as { type?: unknown }).type }),
    });
    const claudePath = join(tempDir("trying-again-"), "claude");
    writeFileSync(claudePath, "#!/bin/sh\nexit 1\n");
    chmodSync(claudePath, 0o755);
    const logged: string[] = [];
    const { run } = replayClaudeQuery(player.transport);
    // The message carries the recorded id: Claude Code's frames say by it that they answer it.
    const uuids = recorded.entries.flatMap((entry) => {
      const frame = entry.type === "expect_outbound" && (entry.frame as Offered);
      return frame && frame.type === "prompt.offer" ? [frame.message.uuid] : [];
    });
    const newUuid = () => uuids.shift() ?? randomUUID();
    const log = (line: string) => void logged.push(line);
    const e = await engine(new ClaudeAdapter({ claudePath, run, newUuid, log }));
    const reads = await app(e);
    await sofar(reads);
    const ended = e.wrote("turn.ended");
    e.send();
    await ended;
    player.finish();
    expect(tryings(await sofar(reads))).toEqual([
      ...Array.from({ length: 10 }, (_, n) => ({ attempt: n + 1, of: 10, reason: "rate_limit" })),
      null,
    ]);
    const events: StoredEvent[] = e.record.eventsAfter(0, { taskId: e.taskId });
    const everywhere = [...reads.texts, ...logged, JSON.stringify(events)].join("\n");
    for (const words of PRIVATE) expect(everywhere).not.toContain(words);
  });
});

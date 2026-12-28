// The run a press of Run now made, and its chat, told by the engine's answer to that press and
// never by which run or chat came last, against a real engine in this process.
import type { ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const SAYS: ScriptStep = { type: "say", pieces: ["Checked."] };

/** An hourly routine on a new engine, each run playing `steps`, as two devices of one person see it. */
async function routine(steps: ScriptStep[], target: "isolated" | "other" = "isolated") {
  const paused = Promise.withResolvers<void>();
  const { address, clock } = await engine([steps, steps], {
    agent: { clock: { sleep: () => paused.promise } },
  });
  const me = await peer(address);
  const other = await peer(address);
  const botId = await bot(me);
  await until(me.client, (state) => state.routines.status === "loaded");
  const made = await me.apply({
    type: "createRoutine",
    input: {
      ...{ botId, name: "Backup check", text: "Look.", target, delivery: "none" },
      schedule: {
        ...{ kind: "every", everyMs: 3_600_000 },
        ...{ expr: null, tz: null, at: null, name: null },
      },
    },
    key: "draft-1",
    stamp: stamp(me.client),
  });
  if (made.status !== "saved") throw new Error("not saved");
  const { id } = made.routine;
  const lists = ({ client }: Peer) => client.state.routines.routines.find((each) => each.id === id);
  await until(other.client, () => lists(other) !== undefined);
  const press = ({ client, apply }: Peer) =>
    apply({
      type: "runRoutineNow",
      id,
      listedOn: client.state.routines.listedOn,
      stamp: stamp(client),
    });
  const runs = async () => (await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs;
  const done = (count: number) =>
    vi.waitFor(async () => {
      const all = await runs();
      expect(all.filter((run) => run.turn === "done")).toHaveLength(count);
      return all;
    });
  return { me, other, clock, paused, press, runs, done };
}

describe("the run a press of Run now made", () => {
  it("#6498: Run now names its own run and chat after another device started a later one", async () => {
    const { me, other, clock, press, done } = await routine([SAYS]);
    const held = Promise.withResolvers<void>();
    me.hold.when = (frame) => frame.t === "result";
    me.hold.onHeld = held.resolve;
    const mine = press(me);
    await held.promise;
    const [first] = await done(1);
    clock.advance(1_000);
    const theirs = await press(other);
    const all = await done(2);
    // The answer to the first press comes last, once the list's newest run is the other device's.
    me.hold.when = null;
    for (const { deliver } of me.hold.frames) deliver();
    const { runId, sessionKey } = first!;
    expect(await mine).toEqual({ status: "started", runId, sessionKey });
    const newest = all.find((run) => run.runId !== runId)!;
    expect(theirs).toEqual({
      status: "started",
      runId: newest.runId,
      sessionKey: newest.sessionKey,
    });
    expect(newest.sessionKey).not.toBe(sessionKey);
  });

  it("#6498: a routine that runs in one chat gives that same chat for each run", async () => {
    const { me, press, done } = await routine([SAYS], "other");
    const first = await press(me);
    await done(1);
    const second = await press(me);
    const all = await done(2);
    const chat = all[0]!.sessionKey;
    expect(first).toMatchObject({ status: "started", sessionKey: chat });
    expect(second).toMatchObject({ status: "started", sessionKey: chat });
    expect(new Set(all.map((run) => run.runId)).size).toBe(2);
  });

  it("#6498: a run skipped because the last one still works names no chat", async () => {
    const { me, paused, press, runs } = await routine([{ type: "pause", ms: 1 }, SAYS], "other");
    const first = await press(me);
    expect(first).toMatchObject({ status: "started", sessionKey: expect.any(String) });
    const second = await press(me);
    const skipped = (await runs()).find((run) => run.status === "skipped")!;
    // The record names the chat it would have gone to, where nothing of it is.
    expect(skipped.sessionKey).toBe(first.status === "started" && first.sessionKey);
    expect(second).toEqual({ status: "already-running" });
    paused.resolve();
  });

  it.each([
    ["the engine's answer names nothing it made", []],
    ["the answer names no recorded run", ["another-id"]],
    ["an old engine's answer leaves that out", undefined],
  ])("#6498: the run started, but names no run or chat, when %s", async (_, made) => {
    const { me, press, done } = await routine([SAYS]);
    const command = me.client.command.bind(me.client);
    vi.spyOn(me.client, "command").mockImplementation(async (kind, payload) => ({
      ...(await command(kind, payload)),
      made: made as string[],
    }));
    expect(await press(me)).toEqual({ status: "started", runId: null });
    await done(1);
  });

  it("#6498: a read of its runs that fails leaves the run started, once", async () => {
    const { me, press, done } = await routine([SAYS]);
    const read = me.client.read.bind(me.client);
    const reads = vi.spyOn(me.client, "read");
    reads.mockImplementation((kind, payload) =>
      kind === "checkin.runs" && payload.limit === 20
        ? Promise.reject(new Error("Not connected."))
        : read(kind, payload),
    );
    expect(await press(me)).toEqual({ status: "started", runId: null });
    reads.mockRestore();
    expect(await done(1)).toHaveLength(1);
  });
});

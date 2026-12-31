// What Routines says of a brief routine's run that ended without posting its brief, against a real
// engine in this process with the scripted agent. The engine tells it from that run's own turn: it
// finished, it was handed the routine's brief, and no brief is stored as its reply. Anything less
// says no more than how the turn went.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ScriptStep } from "@clawtrate/agents";
import type { RoutineRun, RoutineSchedule } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { noBriefNote } from "../../ui/src/cards/model.ts";
import { runOutcome } from "../../ui/src/routines/schedule.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const DAILY: RoutineSchedule = {
  kind: "cron",
  expr: "30 7 * * *",
  tz: "America/New_York",
  everyMs: null,
  at: null,
  name: null,
};
const PRIVATE = "Mira's scan results came back.";
const publish = (id: string, today: object[] = []): ScriptStep => ({
  type: "tool",
  id,
  tool: "publish_brief",
  input: { title: "Morning brief", needs_you: [], today, overnight: [] },
});
/** A brief the engine refuses: its row cites a task the run was never handed. */
const REFUSED = publish("refused", [
  { text: PRIVATE, sources: [{ kind: "task", id: "not-handed" }] },
]);
const POSTED = publish("posted");
const END: ScriptStep = { type: "end", outcome: "finished" };
const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });

const NO_BRIEF = { text: "No brief posted", mark: null };
const DONE = { text: "Done", mark: null };
const WHY = "The bot used a task it wasn't given for this brief.";
const NOTE = `This run finished without posting a brief. ${WHY}`;

const listed = (me: Peer, id: string) =>
  me.client.state.routines.routines.find((each) => each.id === id);

/**
 * Wren's routine in one task, a brief unless `plain`, on an engine that plays `turns`. A script
 * that pauses goes on no further.
 */
async function setUp(turns: ScriptStep[][], plain = false) {
  const started = await engine(turns, { agent: { clock: { sleep: () => new Promise(() => {}) } } });
  const me = await peer(started.address);
  const botId = await bot(me, "Wren", "Writes the morning brief.");
  const input = { botId, name: "Morning brief", text: "Write my brief.", schedule: DAILY };
  const made = plain
    ? await me.apply({
        type: "createRoutine",
        input: { ...input, target: "other", delivery: "none" },
        key: "plain",
        stamp: stamp(me.client),
      })
    : await me.apply({
        type: "createBriefRoutine",
        input: {
          ...input,
          target: "other",
          reads: [{ kind: "overnight" }],
          deliver: { chat: true, phone: false },
        },
        stamp: stamp(me.client),
      });
  if (made.status !== "saved") throw new Error(`not saved: ${JSON.stringify(made)}`);
  return { ...started, me, id: made.routine.id };
}

const runsOf = async (me: Peer, id: string): Promise<RoutineRun[]> =>
  (await me.apply({ type: "readRoutineRuns", id, offset: 0 })).runs;

/** Waits for the list's own reads, so none is still going as the engine or the client stops. */
const settled = (me: Peer) => me.apply({ type: "refreshRoutines" });

/** Runs the routine now, a minute after the last, and gives its runs once this one has ended. */
async function run(e: Awaited<ReturnType<typeof setUp>>): Promise<RoutineRun[]> {
  const { me, id, clock } = e;
  const before = (await runsOf(me, id)).length;
  clock.advance(60_000);
  await me.apply({
    type: "runRoutineNow",
    id,
    listedOn: me.client.state.routines.listedOn,
    stamp: stamp(me.client),
  });
  await expect
    .poll(async () => {
      const runs = await runsOf(me, id);
      return runs.length > before && runs[0]?.turn !== "running";
    })
    .toBe(true);
  await settled(me);
  return runsOf(me, id);
}

const outcome = (one: RoutineRun | undefined) => runOutcome(one!, true);

describe("#6494: a brief routine's run that posted no brief", () => {
  it("#6494: a refused brief with no retry says no brief was posted, everywhere, also after a restart", async () => {
    const e = await setUp([[REFUSED, END]]);
    const [first] = await run(e);
    expect(outcome(first)).toEqual(NO_BRIEF);
    await until(e.me.client, () => listed(e.me, e.id)?.lastTurn === "no-brief");
    const all = await e.me.apply({ type: "readRoutineHistory", botId: null, offset: 0 });
    expect(outcome(all.runs[0])).toEqual(NO_BRIEF);
    // What the engine sends keeps how the turn went, and none of the refusal or the brief's words.
    const wire = JSON.stringify(await e.me.client.read("checkin.runs", { checkInId: e.id }));
    expect(JSON.parse(wire)).toMatchObject({ runs: [{ turn: { state: "done", noBrief: true } }] });
    expect(wire).not.toContain(PRIVATE);
    expect(wire).not.toContain("not-handed");

    await e.close();
    const again = await engine([], { home: e.home });
    const me = await peer(again.address);
    await connected(me.client);
    // Read from the record: no chat was opened on this connection.
    expect(me.client.state.transcripts).toEqual({});
    expect((await runsOf(me, e.id)).map(outcome)).toEqual([NO_BRIEF]);
    await until(me.client, () => listed(me, e.id)?.lastTurn === "no-brief");
  });

  it("#6494: words without a brief are kept beside it, and a brief posted on a second try is done", async () => {
    const e = await setUp([
      [REFUSED, say("Your brief is ready.")],
      [REFUSED, POSTED],
    ]);
    const [worded] = await run(e);
    expect(outcome(worded)).toEqual(NO_BRIEF);
    expect(worded?.summary).toBe("Your brief is ready.");
    // The next run posts its own: each keeps its own outcome.
    expect((await run(e)).map(outcome)).toEqual([DONE, NO_BRIEF]);
    await until(e.me.client, () => listed(e.me, e.id)?.lastTurn === "done");
  });

  it("#6494: chat keeps each brief outcome live, on an older page and after restart", async () => {
    const e = await setUp([[POSTED], [REFUSED, say("Partial reply.")], [REFUSED, POSTED]]);
    const [first] = await run(e);
    const key = first!.sessionKey!;
    const older = await peer(e.address, {
      rewrite(frame) {
        if (frame.kind === "connection.understands") {
          delete (frame.payload as Record<string, unknown>).briefOutcomes;
        }
      },
    });
    const open = async (who: Peer) => {
      await connected(who.client);
      await who.apply({ type: "openSession", key });
      await until(who.client, (s) =>
        s.transcripts[key]?.runs.some((each) => each.id === first!.turnId),
      );
    };
    const completed = (who: Peer, id: string) =>
      until(who.client, (s) =>
        s.transcripts[key]?.runs.find((each) => each.id === id && each.state === "completed"),
      );
    await open(e.me);
    await open(older);
    const [missing] = await run(e);
    const id = missing!.turnId!;
    const live = await completed(e.me, id);
    expect(live.noBrief).toBe(true);
    expect(noBriefNote(live)).toBe(NOTE);
    expect(await completed(older, id)).not.toHaveProperty("noBrief");
    const [posted] = await run(e);
    const last = await completed(e.me, posted!.turnId!);
    expect(last).not.toHaveProperty("noBrief");
    expect((await completed(e.me, id)).noBrief).toBe(true);
    const page = { taskId: key, before: last.anchorItemId, steps: false };
    const history = await e.me.client.read("task.history", page);
    expect(history).toMatchObject({
      turns: expect.arrayContaining([expect.objectContaining({ id, noBrief: true })]),
    });
    expect(JSON.stringify(await older.client.read("task.history", page))).not.toContain("noBrief");
    await settled(older);
    await e.close();

    const again = await engine([], { home: e.home });
    const fresh = await peer(again.address);
    await open(fresh);
    const kept = await completed(fresh, id);
    expect(kept.noBrief).toBe(true);
    expect(noBriefNote(kept)).toBe(NOTE);
    // The run's page in Routines says the same reason.
    const read = await fresh.apply({
      type: "readRunConversation",
      id: e.id,
      runId: missing!.runId,
      runAt: missing!.runAt,
      sessionKey: key,
    });
    if (read.status !== "kept") throw new Error(`not kept: ${read.reason}`);
    expect(read.actions?.join()).toContain(WHY);
    expect(read.actions?.join()).not.toContain("not-handed");
    expect(await completed(fresh, posted!.turnId!)).not.toHaveProperty("noBrief");
    await settled(fresh);
  });

  it("#6494: a brief the person asks for later in the same chat leaves the run's own outcome", async () => {
    const e = await setUp([
      [REFUSED, END],
      [{ type: "tool", id: "start", tool: "start_brief", input: {} }, POSTED],
    ]);
    const [first] = await run(e);
    const key = first!.sessionKey!;
    await e.me.apply({ type: "openSession", key });
    await e.me.apply({
      type: "sendMessage",
      key,
      text: "Try my brief again.",
      mode: "auto",
      attachmentIds: [],
      stamp: stamp(e.me.client),
    });
    await until(e.me.client, (state) =>
      state.transcripts[key]?.items.some((item) => item.routineBrief !== undefined),
    );
    expect((await runsOf(e.me, e.id)).map(outcome)).toEqual([NO_BRIEF]);
  });

  it("#6494: a failed or stopped run says that, whether or not its brief was refused", async () => {
    const e = await setUp([
      [REFUSED, { type: "end", outcome: "stopped" }],
      [REFUSED, { type: "end", outcome: "failed", failure: { kind: "other", message: "Full." } }],
    ]);
    expect((await run(e)).map(outcome)).toEqual([{ text: "Stopped", mark: null }]);
    expect(outcome((await run(e))[0])).toEqual({ text: "Failed: Full.", mark: "failed" });
  });

  it("#6494: a run going when the engine stops isn't said to have posted no brief", async () => {
    const e = await setUp([[REFUSED, { type: "pause", ms: 1 }]]);
    e.clock.advance(60_000);
    await e.me.apply({
      type: "runRoutineNow",
      id: e.id,
      listedOn: e.me.client.state.routines.listedOn,
      stamp: stamp(e.me.client),
    });
    await until(e.me.client, () => listed(e.me, e.id)?.lastTurn === "running");
    expect((await runsOf(e.me, e.id)).map(outcome)).toEqual([{ text: "Running", mark: null }]);
    await settled(e.me);
    await e.close();
    const again = await engine([[POSTED]], { home: e.home });
    const me = await peer(again.address);
    await connected(me.client);
    await expect.poll(async () => (await runsOf(me, e.id))[0]?.turn).not.toBe("running");
    expect((await runsOf(me, e.id)).map(outcome)).toEqual([{ text: "Stopped", mark: null }]);
    await settled(me);
  });

  it("#6494: a brief with nothing in it is posted, and an ordinary routine that says nothing is done", async () => {
    const quiet = await setUp([[POSTED]]);
    expect((await run(quiet)).map(outcome)).toEqual([DONE]);
    // The second run gathers a brief of its bot's own accord: the routine never asked for one.
    const plain = await setUp(
      [[END], [{ type: "tool", id: "start", tool: "start_brief", input: {} }, REFUSED, END]],
      true,
    );
    await run(plain);
    expect((await run(plain)).map(outcome)).toEqual([DONE, DONE]);
  });

  it("#6494: with no record that the run was handed a brief, or once its chat is gone, it isn't said", async () => {
    const e = await setUp([[REFUSED, END]]);
    const [first] = await run(e);
    expect(outcome(first)).toEqual(NO_BRIEF);
    await e.close();
    // As a run from before the engine kept what a brief's run was handed.
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    db.exec("DELETE FROM brief_handoffs");
    db.close();
    const again = await engine([], { home: e.home });
    const me = await peer(again.address);
    await connected(me.client);
    expect((await runsOf(me, e.id)).map(outcome)).toEqual([DONE]);
    await me.apply({ type: "deleteTask", key: first!.sessionKey!, stamp: stamp(me.client) });
    expect((await runsOf(me, e.id)).map(outcome)).toEqual([{ text: "Started", mark: null }]);
    await settled(me);
  });
});

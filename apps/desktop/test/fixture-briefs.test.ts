// The fixture's briefs: the kinds the next screens draw, in the brief bot's chat, within what the
// state keeps, a brief routine that is on, and the question a brief answers waiting in its task;
// and the two brief routine commands answered as the engine would, or refused as the engine client
// refuses them on an engine from before briefs.
import {
  emptyActivity,
  type BridgeCommand,
  enforceState,
  gatewayStamp,
  initialState,
  type ClawtrateState,
  type NewBriefRoutine,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  ASKED,
  ASKED_CARD,
  ASKING_TASK,
  BRIEF_ROUTINE,
  BRIEF_TASK,
  briefCommands,
  fixtureBriefs,
  withBriefs,
} from "../src/fixture/briefs.ts";

const NOW = Date.parse("2026-12-18T10:00:00-05:00");

function open(key: string): Transcript {
  return {
    ...emptyActivity,
    sessionKey: key,
    status: "ready",
    items: [
      {
        id: `typed-${key}`,
        role: "user",
        timestamp: NOW - 100 * 60 * 60_000,
        blocks: [{ kind: "text", text: "Hello." }],
        model: null,
      },
    ],
    error: null,
    hasMore: false,
    live: null,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    loadedAt: NOW,
  };
}

function base(): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayId: "engine-1",
      canAdmin: true,
    },
    transcripts: { [BRIEF_TASK]: open(BRIEF_TASK), [ASKING_TASK]: open(ASKING_TASK) },
  };
}

/** A state the commands change, and the handler answering them. */
function bridge(state: ClawtrateState) {
  let held = state;
  const answer = briefCommands();
  return {
    apply: (command: Parameters<typeof answer>[0]) =>
      answer(
        command,
        () => held,
        (next) => (held = next),
      ),
    get state() {
      return held;
    },
  };
}

const briefs = () => fixtureBriefs(NOW).map((item) => item.routineBrief!);

describe("#3365: the fixture's briefs", () => {
  it("#3365: are one with all three sections, one that read nothing and one where nothing needs the person", () => {
    const [older, empty, quiet, full] = briefs();
    // Older than the two newest full briefs: the state cut its rows, so its words are drawn.
    expect(fixtureBriefs(NOW)[0]!.cut).toEqual(
      expect.arrayContaining(["routineBrief.needsYou", "routineBrief.overnight"]),
    );
    expect(older!.title).toBe("Friday brief");
    // All three sections; rows with one source and with several; a question answered there.
    expect(full!.needsYou.length).toBeGreaterThan(0);
    expect(full!.today.length).toBeGreaterThan(0);
    expect(full!.overnight.length).toBeGreaterThan(0);
    const rows = [...full!.needsYou, ...full!.today, ...full!.overnight];
    expect(rows.some((row) => row.sources.length === 1)).toBe(true);
    expect(rows.some((row) => row.sources.length > 1)).toBe(true);
    expect(full!.needsYou[0]!.answers).toEqual([{ ...ASKED, taskId: ASKING_TASK }]);
    expect(full!.needsYou[0]!.sources).toContainEqual(
      expect.objectContaining({ kind: "request", ...ASKED }),
    );
    // Every kind of source.
    expect(new Set(rows.flatMap((row) => row.sources.map((each) => each.kind)))).toEqual(
      new Set(["task", "message", "request", "file", "routine"]),
    );
    // A capped read: 20 of 21 tasks.
    expect(full!.read.overnight).toEqual({ handed: 20, total: 21 });
    // Read nothing: every count zero, and no row.
    expect([...empty!.needsYou, ...empty!.today, ...empty!.overnight]).toEqual([]);
    expect(
      Object.values(empty!.read).filter(
        (each) => typeof each === "object" && (each as { total: number }).total > 0,
      ),
    ).toEqual([]);
    // Nothing needs the person, and overnight still shows.
    expect(quiet!.needsYou).toEqual([]);
    expect(quiet!.overnight.length).toBeGreaterThan(0);
    // A source of a kind added after this app counts, and opens nothing.
    expect(quiet!.overnight.flatMap((row) => row.sources)).toContainEqual({ kind: "unknown" });
    // Every brief is its routine's, and every row rests on a source.
    for (const brief of briefs()) expect(brief.routineId).toBe(BRIEF_ROUTINE);
    for (const brief of briefs())
      for (const row of [...brief.needsYou, ...brief.today, ...brief.overnight])
        expect(row.sources.length).toBeGreaterThan(0);
  });

  it("#3365: sit in the brief bot's chat on an engine that keeps briefs, with its routine on and the question waiting, within what the state keeps", () => {
    const state = withBriefs(base(), NOW);
    expect(state.connection.briefs).toBe(true);
    const chat = state.transcripts[BRIEF_TASK]!;
    expect(chat.items.filter((item) => item.routineBrief)).toHaveLength(4);
    const times = chat.items.map((item) => item.timestamp ?? 0);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(state.transcripts[ASKING_TASK]!.questions.map((each) => each.id)).toEqual([ASKED_CARD]);
    expect(state.routines.routines).toEqual([
      expect.objectContaining({
        id: BRIEF_ROUTINE,
        enabled: true,
        purpose: "brief",
        reads: expect.any(Array),
        deliver: { chat: true, phone: true },
        sharedSessionKey: BRIEF_TASK,
      }),
    ]);
    // The state keeps all of it as it is, a source this app can't read included.
    expect(enforceState(state).transcripts).toEqual(state.transcripts);
    const unread = fixtureBriefs(NOW)[3]!;
    const odd = {
      ...unread,
      routineBrief: {
        ...unread.routineBrief!,
        today: [
          { text: "From a newer engine.", sources: [{ kind: "unknown" as const }], answers: [] },
        ],
      },
    };
    const kept = enforceState({
      ...state,
      transcripts: { [BRIEF_TASK]: { ...state.transcripts[BRIEF_TASK]!, items: [odd] } },
    });
    expect(kept.transcripts[BRIEF_TASK]!.items).toEqual([odd]);
    expect(enforceState(state).routines).toEqual(state.routines);
  });

  it("#3365: answer the brief routine commands as the engine would", async () => {
    const state = withBriefs(base(), NOW);
    const fixture = bridge(state);
    const stamp = gatewayStamp(state.connection);
    const input: NewBriefRoutine = {
      botId: "otto",
      name: "Evening brief",
      text: "Write my evening brief.",
      schedule: {
        kind: "cron",
        expr: "0 18 * * *",
        tz: "Europe/London",
        everyMs: null,
        at: null,
        name: null,
      },
      target: "other",
      reads: [{ kind: "tasks" }],
      deliver: { chat: true, phone: false },
    };
    const made = (await fixture.apply({ type: "createBriefRoutine", input, stamp })) as {
      status: string;
      routine: { id: string };
    };
    expect(made.status).toBe("saved");
    expect(made.routine).toMatchObject({ ...input, purpose: "brief", enabled: true });
    expect(fixture.state.routines.routines).toHaveLength(2);

    const edited = await fixture.apply({
      type: "updateBriefRoutine",
      id: BRIEF_ROUTINE,
      edit: { reads: [{ kind: "routines" }] },
      stamp,
    });
    expect(edited).toMatchObject({
      status: "saved",
      routine: {
        reads: [{ kind: "routines" }],
        deliver: { chat: true, phone: true },
        schedule: { expr: "30 7 * * 1-5" },
      },
    });
    expect(
      await fixture.apply({ type: "updateBriefRoutine", id: "gone", edit: {}, stamp }),
    ).toEqual({ status: "deleted" });
    expect(
      await fixture.apply({
        type: "createBriefRoutine",
        input,
        stamp: { gatewayId: "another", target: stamp.target },
      }),
    ).toEqual({ status: "not-sent", reason: "gateway" });

    const reader = bridge({
      ...state,
      connection: { ...state.connection, canAdmin: false },
    });
    expect(await reader.apply({ type: "createBriefRoutine", input, stamp })).toEqual({
      status: "not-sent",
      reason: "admin",
    });
  });

  it("#3558: send a brief routine's runs to the chat it names, only on an engine that takes one", async () => {
    const state = withBriefs(base(), NOW);
    expect(state.connection.briefRoutines).toBe(true);
    const stamp = gatewayStamp(state.connection);
    const input: NewBriefRoutine = {
      botId: "otto",
      name: "Evening brief",
      text: "Write my evening brief.",
      schedule: { kind: "cron", expr: "0 18 * * *", tz: null, everyMs: null, at: null, name: null },
      target: "other",
      reads: [{ kind: "tasks" }],
      deliver: { chat: true, phone: true },
      taskId: ASKING_TASK,
    };
    type Made = { status: string; routine: Record<string, unknown> };
    const view = bridge(state);
    const named = (await view.apply({ type: "createBriefRoutine", input, stamp })) as Made;
    expect(named.routine.sharedSessionKey).toBe(ASKING_TASK);
    expect(named.routine).not.toHaveProperty("taskId");
    const saved = view.state.routines;
    expect(await view.apply({ type: "createBriefRoutine", input, stamp })).toEqual({
      status: "refused",
      error: "That chat already has a brief routine.",
    });
    expect(
      await view.apply({
        type: "createBriefRoutine",
        input: { ...input, target: "isolated" },
        stamp,
      }),
    ).toEqual({
      status: "refused",
      error: "A routine that names its chat runs in that chat every time.",
    });
    expect(view.state.routines).toBe(saved);
    const older = { ...state, connection: { ...state.connection, briefRoutines: false } };
    const made = (await bridge(older).apply({ type: "createBriefRoutine", input, stamp })) as Made;
    expect(made.status).toBe("saved");
    expect(made.routine).not.toHaveProperty("sharedSessionKey");
    expect(made.routine).not.toHaveProperty("taskId");
  });

  it("#3365: refuse both brief routine commands as on an engine from before briefs, and change nothing", async () => {
    const state = base();
    const fixture = bridge(state);
    const stamp = gatewayStamp(state.connection);
    const commands: BridgeCommand[] = [
      {
        type: "createBriefRoutine",
        input: {
          botId: "otto",
          name: "Brief",
          text: "Go.",
          schedule: {
            kind: "cron",
            expr: "0 7 * * *",
            tz: null,
            everyMs: null,
            at: null,
            name: null,
          },
          target: "other",
          reads: [{ kind: "overnight" }],
          deliver: { chat: true, phone: false },
        },
        stamp,
      },
      { type: "updateBriefRoutine", id: BRIEF_ROUTINE, edit: {}, stamp },
    ];
    for (const command of commands) {
      await expect(fixture.apply(command)).rejects.toMatchObject({ name: "NotAvailable" });
    }
    expect(fixture.state).toBe(state);
    expect(fixture.apply({ type: "retry" })).toBeUndefined();
  });
});

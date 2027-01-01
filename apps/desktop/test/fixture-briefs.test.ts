// The fixture's briefs: the kinds the next screens draw, in the brief bot's chat, within what the
// state keeps, a brief routine that is on, and the question a brief answers waiting in its task;
// and the two brief routine commands answered as the engine would, or refused as the engine client
// refuses them on an engine from before briefs.
import {
  emptyActivity,
  fieldsOf,
  type BridgeCommand,
  enforceState,
  gatewayStamp,
  initialState,
  type ClawtrateState,
  type NewBriefRoutine,
  type Transcript,
} from "@clawtrate/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { outsideList, routineCommands, type RoutineParams } from "../src/fixture/routines.ts";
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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }).setTimerTickMode("nextTimerAsync");
  return () => {
    vi.useRealTimers();
  };
});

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
      canManage: true,
      canOperate: true,
    },
    transcripts: { [BRIEF_TASK]: open(BRIEF_TASK), [ASKING_TASK]: open(ASKING_TASK) },
  };
}

/** A state the commands change, and the handler answering them. */
function bridge(
  state: ClawtrateState,
  params: RoutineParams = { state: "ready" },
  mode: string | null = null,
) {
  let held = state;
  // As the fixture's bridge: both read the routines past the shared list from one place.
  const outside = outsideList(NOW, params);
  const answer = briefCommands(mode, params, outside);
  const routine = routineCommands(NOW, params, outside);
  return {
    apply: (command: BridgeCommand) => {
      const get = () => held;
      const set = (next: ClawtrateState) => (held = next);
      return answer(command, get, set) ?? routine(command, get, set);
    },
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
      connection: { ...state.connection, canManage: false },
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
      existingBrief: named.routine,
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

describe("#3604: the fixture's brief routine writes", () => {
  const state = withBriefs(base(), NOW);
  const target = { id: BRIEF_ROUTINE, stamp: gatewayStamp(state.connection) };
  const toggle = { ...target, type: "setRoutineEnabled" as const, listedOn: 0 };

  it("#3604: an empty edit leaves the brief alone and gives no change to undo", async () => {
    const fixture = bridge(state);
    expect(await fixture.apply({ ...target, type: "updateBriefRoutine", edit: {} })).toEqual({
      status: "saved",
      routine: state.routines.routines[0],
      change: null,
    });
    expect(fixture.state).toBe(state);
  });

  it("#3604: a second pause makes no change and a guarded repeat conflicts", async () => {
    const fixture = bridge(state);
    const pause = { ...toggle, enabled: false };
    await fixture.apply(pause);
    const paused = fixture.state.routines.routines[0]!;
    expect(await fixture.apply(pause)).toEqual({ status: "saved", routine: paused, change: null });
    expect(await fixture.apply({ ...pause, ifChange: paused.change! })).toEqual({
      status: "conflict",
      current: paused,
    });
    expect(fixture.state.routines.routines[0]).toBe(paused);
  });

  it("#3604: the listed brief records the next weekday morning after Friday's run", () => {
    expect(state.routines.routines[0]!.nextRunAt).toBe(Date.parse("2026-12-21T07:30:00-05:00"));
  });

  it("#3604: resuming after Friday's brief schedules Monday morning in its zone", async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const fixture = bridge(state);
      const pause = fixture.apply({ ...toggle, enabled: false });
      await vi.runAllTimersAsync();
      await pause;
      const resume = fixture.apply({ ...toggle, enabled: true });
      await vi.runAllTimersAsync();
      expect(await resume).toMatchObject({
        status: "saved",
        routine: { nextRunAt: Date.parse("2026-12-21T07:30:00-05:00") },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  const row = state.routines.routines[0]!;
  const permissions = (connection: Partial<ClawtrateState["connection"]>) =>
    bridge({ ...state, connection: { ...state.connection, ...connection } });

  it("#3604: the fixture lists briefs on the connection that granted restore and guards", () => {
    const welcome = withBriefs({ ...base(), connection: { ...base().connection, hello: 5 } }, NOW);
    expect(welcome.connection).toMatchObject({ routineGuards: true, routineRestore: true });
    expect(welcome.routines.listedOn).toBe(5);
  });

  it("#3604: a toggle without restore returns no change, even for a repeated pause", async () => {
    const view = permissions({ routineRestore: false });
    for (let i = 0; i < 2; i++)
      expect(await view.apply({ ...toggle, enabled: false })).not.toHaveProperty("change");
  });

  it("#3604: a brief edit without guards has no change, and guarded writes stay unsent", async () => {
    const view = permissions({ routineGuards: false });
    const update = { ...target, type: "updateBriefRoutine" as const, edit: { name: "Later" } };
    const blocked = { status: "not-sent", reason: "changed" };
    expect.soft(await view.apply({ ...update, ifChange: row.change! })).toEqual(blocked);
    expect
      .soft(
        await view.apply({ ...target, type: "removeRoutine", listedOn: 0, ifChange: row.change! }),
      )
      .toEqual(blocked);
    expect(await view.apply(update)).toEqual({
      status: "saved",
      routine: expect.objectContaining({ name: "Later" }),
    });
  });

  for (const command of [
    { ...toggle, enabled: false },
    { ...target, type: "removeRoutine" as const, listedOn: 0 },
    { ...target, type: "restoreRoutine" as const, listedOn: 0 },
  ])
    it(`#3604: ${command.type} needs the listed connection and its current stamp`, async () => {
      for (const stale of [{ listedOn: 1 }, { stamp: { ...target.stamp, target: 1 } }]) {
        const view = bridge(state);
        expect
          .soft(await view.apply({ ...command, ...stale }))
          .toEqual({ status: "not-sent", reason: "gateway" });
        expect.soft(view.state).toBe(state);
      }
    });

  it("#3604: a Routines edit retires the previous brief change", async () => {
    const view = bridge(state);
    const original = fieldsOf(row);
    await view.apply({
      ...target,
      type: "updateRoutine",
      original,
      edit: { ...original, name: "Later" },
      expected: { ...original, updatedAt: row.updatedAt },
    });
    const changed = view.state.routines.routines[0]!;
    expect(changed.name).toBe("Later");
    expect(changed.change).toBeTruthy();
    expect(changed.change).not.toBe(row.change);
    expect(await view.apply({ ...toggle, enabled: false, ifChange: row.change! })).toMatchObject({
      status: "conflict",
    });
  });

  it("#3604: deleting and restoring a brief each issue their own change", async () => {
    const view = bridge(state, { state: "ready", remove: "keep" });
    const removed = (await view.apply({ ...target, type: "removeRoutine", listedOn: 0 })) as {
      change: string;
    };
    expect(removed.change).toBeTruthy();
    expect(removed.change).not.toBe(row.change);
    const restore = { ...target, type: "restoreRoutine" as const, listedOn: 0 };
    expect(await view.apply({ ...restore, ifChange: row.change! })).toEqual({ status: "conflict" });
    expect(await view.apply({ ...restore, ifChange: removed.change })).toEqual({
      status: "restored",
    });
    const restored = view.state.routines.routines[0]!;
    expect(restored.change).toBeTruthy();
    expect([removed.change, row.change]).not.toContain(restored.change);
  });

  for (const [mode, timing] of [
    [null, "after a successful answer"],
    ["unlisted", "before a delayed brief is listed"],
    ["unknown", "while the first write is still pending"],
  ] as const)
    it(`#3604: the same create id returns the original row ${timing}`, async () => {
      vi.useFakeTimers({ now: NOW });
      try {
        const view = bridge(state, { state: "ready" }, mode);
        const input: NewBriefRoutine = {
          botId: "otto",
          name: "Evening brief",
          text: "Write it.",
          schedule: row.schedule,
          target: "other",
          reads: [{ kind: "tasks" }],
          deliver: { chat: true, phone: false },
        };
        const make = {
          type: "createBriefRoutine" as const,
          input,
          commandId: "one",
          stamp: target.stamp,
        };
        const first = view.apply(make);
        await vi.advanceTimersByTimeAsync(350);
        await first;
        const retry = view.apply({ ...make, input: { ...input, name: "Retry" } });
        await vi.runAllTimersAsync();
        expect(await retry).toMatchObject({ status: "saved", routine: { name: input.name } });
        await view.apply({ type: "refreshRoutines" });
        const made = view.state.routines.routines.filter((each) => each.botId === "otto");
        expect(made).toHaveLength(1);
        expect(made[0]!.name).toBe(input.name);
        expect(
          await view.apply({ type: "readRoutineCreate", commandId: "one", stamp: target.stamp }),
        ).toBe(made[0]!.id);
      } finally {
        vi.useRealTimers();
      }
    });
});

describe("#3624: brief schedules in the fixture", () => {
  const state = withBriefs(base(), NOW);
  const stamp = gatewayStamp(state.connection);
  const input: NewBriefRoutine = {
    botId: "otto",
    name: "Morning",
    text: "Write my morning brief.",
    target: "other",
    taskId: ASKING_TASK,
    reads: [{ kind: "tasks" }],
    deliver: { chat: true, phone: true },
    schedule: {
      kind: "cron",
      expr: "30 7 * * 1-5",
      tz: "UTC",
      everyMs: null,
      at: null,
      name: null,
    },
  };

  it("#3624: refuses a monthly schedule it cannot calculate on create and edit", async () => {
    const view = bridge(state);
    const schedule = { ...input.schedule, expr: "30 7 1 * *" };
    expect
      .soft(await view.apply({ type: "createBriefRoutine", input: { ...input, schedule }, stamp }))
      .toMatchObject({ status: "refused" });
    expect
      .soft(
        await view.apply({
          type: "updateBriefRoutine",
          id: BRIEF_ROUTINE,
          edit: { schedule },
          stamp,
        }),
      )
      .toMatchObject({ status: "refused" });
    expect(view.state).toBe(state);
  });

  it("#3624: a Sunday brief at a skipped wall time runs an hour later on create and edit", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-03-02T12:00:00-05:00"));
      const view = bridge(state);
      const schedule = { ...input.schedule, expr: "30 2 * * 0", tz: "America/New_York" };
      const create = view.apply({
        type: "createBriefRoutine",
        input: { ...input, schedule },
        stamp,
      });
      const edit = view.apply({
        type: "updateBriefRoutine",
        id: BRIEF_ROUTINE,
        edit: { schedule },
        stamp,
      });
      await vi.runAllTimersAsync();
      const saved = {
        status: "saved",
        routine: { nextRunAt: Date.parse("2026-03-08T03:30:00-04:00") },
      };
      expect.soft(await create).toMatchObject(saved);
      expect(await edit).toMatchObject(saved);
    } finally {
      vi.useRealTimers();
    }
  });

  it("#3624: an unlisted brief routine joins the shared list only when its edit saves", async () => {
    vi.useFakeTimers();
    try {
      const view = bridge(state, { state: "ready" }, "unlisted");
      const create = view.apply({ type: "createBriefRoutine", input, stamp });
      await vi.runAllTimersAsync();
      expect(await create).toMatchObject({ status: "unknown" });
      const update = { type: "updateBriefRoutine", id: "routine-brief-1", stamp } as const;
      const invalid = view.apply({
        ...update,
        edit: { schedule: { ...input.schedule, expr: "30 7 1 * *" } },
      });
      await vi.runAllTimersAsync();
      expect(await invalid).toMatchObject({ status: "refused" });
      expect(view.state).toBe(state);
      const valid = view.apply({ ...update, edit: { schedule: input.schedule } });
      await vi.runAllTimersAsync();
      expect(await valid).toMatchObject({ status: "saved" });
      expect(view.state.routines.routines.filter((row) => row.id === update.id)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("#3624: saves just one of two simultaneous creates in the same chat", async () => {
    const view = bridge(state);
    const create = () => view.apply({ type: "createBriefRoutine", input, stamp });
    const answers = await Promise.all([create(), create()]);
    expect(answers).toMatchObject([{ status: "saved" }, { status: "refused" }]);
    expect(
      view.state.routines.routines.filter((each) => each.sharedSessionKey === ASKING_TASK),
    ).toHaveLength(1);
  });

  it("#3624: a simultaneous phone change preserves a schedule edit", async () => {
    const view = bridge(state);
    const schedule = { ...input.schedule, expr: "30 8 * * 1-5" };
    const deliver = { chat: true, phone: false } as const;
    const update = { type: "updateBriefRoutine", id: BRIEF_ROUTINE, stamp } as const;
    const [first, second] = await Promise.all([
      view.apply({ ...update, edit: { schedule } }),
      view.apply({ ...update, edit: { deliver } }),
    ]);
    expect(first).toMatchObject({ status: "saved" });
    expect(second).toMatchObject({ status: "saved", routine: { schedule, deliver } });
    expect(view.state.routines.routines[0]).toMatchObject({ schedule, deliver });
  });
});

it("#3624: the brief fixture reads a bot's routines outside the shared list", async () => {
  const state = withBriefs(base(), NOW);
  const answer = briefCommands(null, { state: "truncated", botOmitted: 2 });
  expect(
    await answer(
      { type: "readBotRoutines", botId: "quartermaster" },
      () => state,
      () => {},
    ),
  ).toMatchObject({
    routines: [{ name: "Stores count" }],
    omitted: 2,
  });
});

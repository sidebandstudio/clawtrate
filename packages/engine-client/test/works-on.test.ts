// Where a bot works, as the engine's client folds it: the machines bots work on and their own
// sign-ins from the shell, a bot's machine, a bot back with no subscription chosen, a task whose
// machine cut its run off, a run its machine took back to waiting, and the machine a run is bound to.
import { initialState } from "@clawtrate/core";
import type { ServerFrame, StoredEvent, Task } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import type { EngineClient } from "../src/client.ts";
import { BOT_ADMIN_COMMANDS } from "../src/commands/bot-admin.ts";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { foldShell } from "../src/fold/shell.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

const AT = 1_795_000_000_000;
const MACHINE = "00000000-0000-4000-8000-000000000001";

const task: Task = {
  id: "t1",
  botId: "pip",
  title: "Plan",
  status: "failed",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "person",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: AT,
  updatedAt: AT,
  lastSequence: 0,
};

const shell = (more: Partial<Extract<ServerFrame, { t: "shell" }>> = {}) =>
  ({
    t: "shell",
    sequence: 4,
    tasks: [{ ...task, lastMessageAt: AT, preview: "Plan the launch.", cutOff: true }],
    bots: [
      {
        id: "pip",
        name: "Pip",
        label: null,
        createdAt: 1,
        checkIns: 0,
        nextCheckInAt: null,
        picture: null,
        agent: "claude",
        model: null,
        effort: null,
        fast: false,
        permissions: "full",
        subscription: "claude",
        status: "ready",
        failure: null,
        nameBy: null,
        previousName: null,
        renameId: null,
        commandsRev: 0,
        pictureRev: 0,
        worksOn: MACHINE,
      },
    ],
    subscriptions: [],
    ...more,
  }) as Extract<ServerFrame, { t: "shell" }>;
const read = { gatewayId: "engine", target: 1, connectedAt: 7 };

let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: "t1",
  kind,
  occurredAt: AT + sequence,
  payload,
});
const empty = () =>
  fromSnapshot({
    t: "task.snapshot",
    taskId: "t1",
    sequence: 0,
    task: { ...task, status: "idle" },
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  } as never);

describe("where a bot works", () => {
  it("F-046: the machines bots work on, with the sign-ins said there, each bot's machine and a run cut off reach the state", () => {
    const machines = [
      {
        id: MACHINE,
        name: "MacBook Air",
        createdAt: AT,
        lastSeenAt: AT + 5,
        connected: true,
        agents: [
          { agent: "claude" as const, state: "ready" as const },
          // A kind this app doesn't know is never listed.
          { agent: "later" as never, state: "ready" as const },
        ],
      },
    ];
    const state = foldShell(initialState, shell({ machines }), read);
    expect(state.workMachines).toEqual([
      {
        id: MACHINE,
        name: "MacBook Air",
        connected: true,
        lastSeenAt: AT + 5,
        agents: [{ agent: "claude", state: "ready" }],
      },
    ]);
    expect(state.bots[0]).toMatchObject({ worksOn: MACHINE });
    expect(state.bots[0]).not.toHaveProperty("needsSubscription");
    expect(state.tasksByBot.pip?.[0]).toMatchObject({ status: "failed", cutOff: true });
    // The same shell keeps the same state; one without machines, as a device that can't manage the
    // engine gets it, leaves none.
    expect(foldShell(state, shell({ machines }), read)).toBe(state);
    const back = shell();
    back.bots = [{ ...back.bots[0]!, worksOn: undefined, needsSubscription: true }] as never;
    const left = foldShell(state, back, read);
    expect(left).not.toHaveProperty("workMachines");
    expect(left.bots[0]).toMatchObject({ needsSubscription: true });
    expect(left.bots[0]).not.toHaveProperty("worksOn");
    expect(left.bots[0]).not.toHaveProperty("arriving");
  });

  it("#2531: a bot whose move here hasn't ended says so in the state and to the delete dialog, and no other does", async () => {
    const dialogOf = async (change: object) => {
      const now = shell();
      now.bots = [{ ...now.bots[0]!, ...change }] as never;
      const state = foldShell(initialState, now, read);
      const client = {
        ...{ state, bot: () => now.bots[0], seen: () => now.sequence },
        // Its routines: none.
        read: async () => ({ checkIns: [], next: null }),
      } as unknown as EngineClient;
      const facts = await BOT_ADMIN_COMMANDS.readBotDelete(
        { type: "readBotDelete", botId: "pip" },
        { client } as Parameters<typeof BOT_ADMIN_COMMANDS.readBotDelete>[1],
      );
      return [state.bots[0]?.arriving, facts.arriving];
    };
    expect(await dialogOf({ needsSubscription: true, arriving: true })).toEqual([true, true]);
    expect(await dialogOf({ needsSubscription: true })).toEqual([undefined, undefined]);
  });

  it("#2531: whether files can be sent from a computer bots work on reaches the state as it said, and not before", () => {
    const machine = { id: MACHINE, name: "Studio", createdAt: AT, lastSeenAt: AT, connected: true };
    const told = (sendsFiles?: boolean) =>
      foldShell(
        initialState,
        shell({ machines: [{ ...machine, ...(sendsFiles !== undefined && { sendsFiles }) }] }),
        read,
      ).workMachines;
    const same = { id: MACHINE, name: "Studio", connected: true, lastSeenAt: AT };
    expect(told(true)).toEqual([{ ...same, sendsFiles: true }]);
    expect(told(false)).toEqual([{ ...same, sendsFiles: false }]);
    expect(told()).toEqual([same]);
  });

  it("#2531: what Clawtrate on a computer is too old to ask first about, and how many of a bot's routines are on, reach the state", () => {
    const machine = { id: MACHINE, name: "Studio", createdAt: AT, lastSeenAt: AT, connected: true };
    const agent = { agent: "claude" as const, state: "ready" as const };
    const told = (tooOldToAsk?: string[], checkIns = 0) => {
      const now = shell({
        machines: [{ ...machine, agents: [{ ...agent, ...(tooOldToAsk && { tooOldToAsk }) }] }],
      });
      now.bots = now.bots.map((bot) => ({ ...bot, checkIns }));
      const state = foldShell(initialState, now, read);
      return [state.workMachines?.[0]?.agents, state.bots[0]?.routinesOn];
    };
    expect(told(["shell", "web"], 2)).toEqual([[{ ...agent, tooOldToAsk: ["shell", "web"] }], 2]);
    expect(told()).toEqual([[agent], undefined]);
  });

  it("that an agent's bots can't ask before changes on a computer yet reaches the state", () => {
    const machine = { id: MACHINE, name: "Studio", createdAt: AT, lastSeenAt: AT, connected: true };
    for (const limited of [{}, { limited: true as const }]) {
      const asksNotYet = { agents: ["opencode" as const], ...limited };
      // Also of one that is away, whose agents aren't told.
      const away = { ...machine, connected: false, asksNotYet };
      const state = foldShell(initialState, shell({ machines: [away] }), read);
      expect(state.workMachines?.[0]).toMatchObject({ connected: false, asksNotYet });
      expect(state.workMachines?.[0]?.agents).toBeUndefined();
    }
  });

  it("why a bot runs for nobody yet, and whom to ask, reaches the state in the engine's words", () => {
    const cantChatWhy = "Ask a Manager or the owner to choose another agent for Ada.";
    const now = shell();
    now.bots = now.bots.map((bot) => ({ ...bot, cantChat: true as const, cantChatWhy }));
    const [bot] = foldShell(initialState, now, read).bots;
    expect(bot).toMatchObject({ cantChat: true, cantChatWhy });
  });

  it("#4529: a machine that brings its bots here says so in the state, and stops saying it once the engine does", () => {
    const machine = {
      id: MACHINE,
      name: "MacBook Air",
      createdAt: AT,
      lastSeenAt: AT,
      connected: true,
    };
    const bringing = foldShell(
      initialState,
      shell({ machines: [{ ...machine, bringing: true }] }),
      read,
    );
    expect(bringing.workMachines).toEqual([
      { id: MACHINE, name: "MacBook Air", connected: true, lastSeenAt: AT, bringing: true },
    ]);
    const ended = foldShell(bringing, shell({ machines: [machine] }), read);
    expect(ended.workMachines).toEqual([
      { id: MACHINE, name: "MacBook Air", connected: true, lastSeenAt: AT },
    ]);
  });

  it("#2531: a machine two computers have connected as says so in the state, connected or not, until the engine no longer does", () => {
    const machine = { id: MACHINE, name: "MacBook Air", createdAt: AT, lastSeenAt: AT };
    const shown = { id: MACHINE, name: "MacBook Air", lastSeenAt: AT };
    for (const connected of [true, false]) {
      const one = shell({ machines: [{ ...machine, connected }] });
      const two = shell({ machines: [{ ...machine, connected, twoConnected: true }] });
      const before = foldShell(initialState, one, read);
      const state = foldShell(before, two, read);
      expect(state.workMachines).toEqual([{ ...shown, connected, twoConnected: true }]);
      expect(foldShell(state, two, read)).toBe(state);
      expect(foldShell(state, one, read).workMachines).toEqual([{ ...shown, connected }]);
    }
  });

  it("#2535: bots can work elsewhere in the state only while the engine says so: one that says no, or nothing, counts as no", () => {
    const yes = foldShell(initialState, shell({ machines: [], botsElsewhere: true }), read);
    expect(yes.botsElsewhere).toBe(true);
    expect(foldShell(yes, shell({ machines: [], botsElsewhere: true }), read)).toBe(yes);
    for (const says of [{}, { botsElsewhere: false as never }]) {
      const no = shell({ machines: [], ...says });
      expect(foldShell(initialState, no, read)).not.toHaveProperty("botsElsewhere");
      // Another engine's word, or this one's from before a restart, never stays.
      expect(foldShell(yes, no, read)).not.toHaveProperty("botsElsewhere");
    }
  });

  it("F-046: a run its machine took back to waiting no longer shows as running, and its message waits for that machine", () => {
    const begun = applyEvents(empty(), [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Plan the launch.",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: true }),
    ]);
    // Its machine, as a snapshot names it.
    const snapshot = {
      ...begun,
      turns: begun.turns.map((turn) => ({ ...turn, worksOn: MACHINE })),
    };
    const running = transcriptOf("t1", snapshot, AT, undefined, [{ id: "pip", name: "Pip" }], {});
    expect(running.runs.map((run) => run.state)).toEqual(["running"]);

    const requeued = applyEvents(snapshot, [event("turn.requeued", { turnId: "u1" })]);
    expect(requeued.turns).toMatchObject([
      { id: "u1", status: "queued", startedAt: null, canSteer: false, worksOn: MACHINE },
    ]);
    const waiting = transcriptOf("t1", requeued, AT, undefined, [{ id: "pip", name: "Pip" }], {});
    expect(waiting.runs.filter((run) => run.state === "running")).toEqual([]);
    expect(waiting.outbox).toMatchObject([
      { id: "m1", status: "queued", runId: "u1", waitsFor: MACHINE },
    ]);
  });

  it("F-046: a message sent live waits for the machine its turn was bound to as it was queued, and one bound to none waits for nothing", () => {
    const live = applyEvents(empty(), [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Plan the launch.",
        ordinal: 1,
        startsTurn: "u1",
        worksOn: MACHINE,
      }),
      event("message.sent", {
        messageId: "m2",
        role: "person",
        text: "Then the notes.",
        ordinal: 2,
        startsTurn: "u2",
      }),
      event("turn.queued", { turnId: "u3", messageId: "m2", handed: false, worksOn: MACHINE }),
    ]);
    expect(live.turns).toMatchObject([
      { id: "u1", worksOn: MACHINE },
      { id: "u2" },
      { id: "u3", worksOn: MACHINE },
    ]);
    expect(live.turns[1]).not.toHaveProperty("worksOn");
    const shown = transcriptOf("t1", live, AT, undefined, [{ id: "pip", name: "Pip" }], {});
    expect(shown.outbox.find((message) => message.id === "m1")).toMatchObject({
      waitsFor: MACHINE,
    });
  });

  it("#5612: a failed task is at rest while its message waits for the reset, and failed before and after", () => {
    const said = (more: Record<string, unknown>) => {
      const given = shell();
      given.tasks = [{ ...given.tasks[0]!, cutOff: undefined, ...more }] as never;
      return foldShell(initialState, given, read).tasksByBot.pip![0]!;
    };
    expect(said({ waitsForReset: true })).toMatchObject({ status: "idle", waitsForReset: true });
    // Without the word, as from an engine before it.
    expect(said({})).toMatchObject({ status: "failed" });
    expect(said({})).not.toHaveProperty("waitsForReset");
    // Only a failed run's message waits so.
    const running = said({ status: "running", waitsForReset: true });
    expect(running).toMatchObject({ status: "running" });
    expect(running).not.toHaveProperty("waitsForReset");
  });

  it("#7370 #7371: a task says how its last run ended as the shell does, and nothing it doesn't know", () => {
    const said = (endedAs: unknown) => {
      const given = shell();
      given.tasks = [
        { ...given.tasks[0]!, status: "stopped", cutOff: undefined, endedAs },
      ] as never;
      return foldShell(initialState, given, read).tasksByBot.pip![0]!;
    };
    expect(said("time-limit")).toMatchObject({ status: "stopped", endedAs: "time-limit" });
    expect(said("handed-on")).toMatchObject({ endedAs: "handed-on" });
    for (const other of [undefined, "another way"])
      expect(said(other)).not.toHaveProperty("endedAs");
  });

  it("#7387: a failed task keeps the try the engine gave up there, and no other task has one", () => {
    const notTriedAgain = { turnId: "u1", at: AT };
    const said = (more: Record<string, unknown>) => {
      const given = shell();
      given.tasks = [{ ...given.tasks[0]!, cutOff: undefined, ...more }] as never;
      return foldShell(initialState, given, read).tasksByBot.pip![0]!;
    };
    expect(said({ notTriedAgain })).toMatchObject({ status: "failed", notTriedAgain });
    const moved = { ...notTriedAgain, moved: true };
    expect(said({ notTriedAgain: moved }).notTriedAgain).toEqual(moved);
    expect(said({})).not.toHaveProperty("notTriedAgain");
    expect(said({ status: "running", notTriedAgain })).not.toHaveProperty("notTriedAgain");
  });

  it("#4626: a task whose bot waits while someone uses its Mac says so only as long as the shell does", () => {
    const waits = shell();
    const task = { ...waits.tasks[0]!, status: "running", cutOff: undefined };
    waits.tasks = [{ ...task, personAtMac: true }] as never;
    const held = foldShell(initialState, waits, read);
    expect(held.tasksByBot.pip?.[0]).toMatchObject({ status: "running", personAtMac: true });
    waits.tasks = [task] as never;
    expect(foldShell(held, waits, read).tasksByBot.pip?.[0]).not.toHaveProperty("personAtMac");
  });

  it("#5810: a task whose run waits for the person's tools to load says so only as long as the shell does", () => {
    const waits = shell();
    const task = { ...waits.tasks[0]!, status: "running", cutOff: undefined };
    waits.tasks = [{ ...task, loadsTools: true }] as never;
    const held = foldShell(initialState, waits, read);
    expect(held.tasksByBot.pip?.[0]).toMatchObject({ status: "running", loadsTools: true });
    waits.tasks = [task] as never;
    expect(foldShell(held, waits, read).tasksByBot.pip?.[0]).not.toHaveProperty("loadsTools");
  });

  it("#7312: a task says the minutes before its run's time limit only as long as the shell does", () => {
    const near = shell();
    const task = { ...near.tasks[0]!, status: "running", cutOff: undefined };
    near.tasks = [{ ...task, limitIn: 4 }] as never;
    const held = foldShell(initialState, near, read);
    expect(held.tasksByBot.pip?.[0]).toMatchObject({ status: "running", limitIn: 4 });
    near.tasks = [task] as never;
    expect(foldShell(held, near, read).tasksByBot.pip?.[0]).not.toHaveProperty("limitIn");
  });

  it("#3617: a task says it is another person's, and whose, only as long as the shell does", () => {
    const theirs = shell();
    const task = theirs.tasks[0]!;
    theirs.tasks = [{ ...task, cantWrite: true, whose: { name: "Sam" } }] as never;
    const held = foldShell(initialState, theirs, read);
    expect(held.tasksByBot.pip?.[0]).toMatchObject({ cantWrite: true, whose: { name: "Sam" } });
    theirs.tasks = [task] as never;
    const own = foldShell(held, theirs, read).tasksByBot.pip?.[0];
    expect(own).not.toHaveProperty("cantWrite");
    expect(own).not.toHaveProperty("whose");
  });

  it("F-046: a task whose next run waits for a machine says which, from the shell", () => {
    const waits = shell();
    waits.tasks = [
      { ...waits.tasks[0]!, status: "queued", cutOff: undefined, waitsFor: MACHINE },
    ] as never;
    const state = foldShell(initialState, waits, read);
    expect(state.tasksByBot.pip?.[0]).toMatchObject({ status: "queued", waitsFor: MACHINE });
  });
});

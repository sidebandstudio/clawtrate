// When a program is asked for its plan's limits, and what is kept of its answer. Stand-in agents and
// a clock the test moves: no program runs.
import { mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentLimits,
  type LookInput,
  type OpenSessionInput,
  type ScriptStep,
  type TurnInput,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createAgentWork, SIGN_INS } from "../src/agents/setup.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createTurnRunner,
  Live,
  type EngineRecord,
} from "../src/index.ts";
import {
  createLimitReads,
  LIMITS_KEEP_MS,
  LIMITS_REFUSED_MS,
} from "../src/subscriptions/limit-reads.ts";
import { callScope } from "../src/wire/scopes.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const START = Date.parse("2026-12-22T12:00:00.000Z");
const resetsAt = "2026-12-22T16:00:00.000Z";
const used = (usedPercent: number, id = "five_hour"): AgentLimits => ({
  windows: [{ id, usedPercent, resetsAt }],
});

function setUp() {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const clock = manualClock();
  clock.advance(START - clock.now());
  const reads = createLimitReads({ record, clock });
  const limits = (id = "claude") =>
    record.shell(clock.now()).subscriptions.find((each) => each.id === id)?.limits;
  const commit = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
  const add = (agent: string) => {
    const home = join(realpathSync.native(tempDir("limits-")), "home");
    mkdirSync(home);
    const made = commit("subscription.add", { agent, name: "Work", home });
    return { id: made.receipt.made[0] as string, home };
  };
  return { record, clock, reads, limits, commit, add };
}

describe("when a program is asked for its limits", () => {
  it("#4655: one ask at a time, and none for five minutes after an answer", () => {
    const { clock, reads, limits } = setUp();
    const answered = reads.take("claude")!;
    expect(reads.take("claude")).toBeUndefined();
    // Another subscription's ask is its own.
    expect(reads.take("codex")).toBeDefined();
    answered(used(42));
    expect(limits()?.windows).toMatchObject([{ id: "five_hour", usedPercent: 42 }]);
    clock.advance(LIMITS_KEEP_MS - 1);
    expect(reads.due("claude")).toBe(false);
    expect(reads.take("claude")).toBeUndefined();
    clock.advance(1);
    expect(reads.due("claude")).toBe(true);
    expect(reads.take("claude")).toBeDefined();
  });

  it("#4655: refused, it keeps the last reading with its time and waits fifteen minutes", () => {
    const { clock, reads, limits } = setUp();
    reads.take("claude")!(used(42));
    const kept = limits();
    clock.advance(LIMITS_KEEP_MS);
    reads.take("claude")!(undefined);
    expect(limits()).toEqual(kept);
    expect(kept?.windows[0]?.recordedAt).toBe(START);
    clock.advance(LIMITS_REFUSED_MS - 1);
    expect(reads.take("claude")).toBeUndefined();
    clock.advance(1);
    reads.take("claude")!(used(43));
    expect(limits()?.windows[0]?.usedPercent).toBe(43);
  });

  it("#4655: a clock put back doesn't stretch the wait after a refusal", () => {
    const { clock, reads } = setUp();
    reads.take("claude")!(undefined);
    expect(reads.due("claude")).toBe(false);
    clock.jump(-86_400_000);
    expect(reads.due("claude")).toBe(true);
  });

  it("#4655: another account ends the waits and the reading, and an ask under way isn't kept", () => {
    const { clock, reads, limits } = setUp();
    reads.take("claude")!(used(42));
    reads.forget("claude");
    expect(limits()).toBeNull();
    reads.take("claude")!(undefined);
    expect(reads.due("claude")).toBe(false);
    reads.forget("claude");
    const before = reads.take("claude")!;
    reads.forget("claude");
    // The new account can be asked at once, and only its answer counts.
    const after = reads.take("claude")!;
    before(used(95));
    expect(limits()).toBeNull();
    after(used(7));
    expect(limits()?.windows).toMatchObject([{ usedPercent: 7 }]);
    clock.advance(1);
    expect(reads.due("claude")).toBe(false);
    // Another subscription keeps its own.
    expect(reads.due("codex")).toBe(true);
  });

  it("#4655: the five minutes hold over a restart", () => {
    const { record, clock, reads } = setUp();
    reads.take("claude")!(used(42));
    expect(createLimitReads({ record, clock }).due("claude")).toBe(false);
  });

  it("#4655: an answer for a folder replaced meanwhile is dropped, and the new one can be asked", () => {
    const { reads, limits, commit, add } = setUp();
    const work = add("claude");
    const answered = reads.take(work.id)!;
    renameSync(work.home, `${work.home}-old`);
    mkdirSync(work.home);
    commit("subscription.home.confirm", { subscriptionId: work.id });
    answered(used(95));
    expect(limits(work.id)).toBeNull();
    expect(reads.due(work.id)).toBe(true);
  });
});

describe("what is kept of an answer", () => {
  it("#4655: an event whose reset is under a minute before an answer's is of the same period", () => {
    const { clock, reads, limits, commit } = setUp();
    reads.take("claude")!(used(42));
    const event = (usedPercent: number, before: number) => {
      const reset = new Date(Date.parse(resetsAt) - before).toISOString();
      const windows = [{ id: "five_hour", usedPercent, resetsAt: reset }];
      clock.advance(1);
      commit("subscription.limits", { subscriptionId: "claude", limits: { windows } });
      return limits()?.windows[0]?.usedPercent;
    };
    expect(event(85, 1000)).toBe(85);
    expect(event(3, 3_600_000)).toBe(85);
  });

  it("#4655: once every window has reset, the shell says there were some, and when", () => {
    const { clock, reads, limits } = setUp();
    reads.take("claude")!(used(42));
    expect(limits()).not.toHaveProperty("ended");
    clock.advance(Date.parse(resetsAt) - START);
    expect(limits()).toEqual({ windows: [], ended: true, seenAt: START });
    // An answer with a plan and no window never had one.
    reads.take("codex")!({ windows: [], plan: "plus" });
    expect(limits("codex")).not.toHaveProperty("ended");
  });

  it("#4655: the same numbers read again move their time, and the newest of an answer and an event wins", () => {
    const { clock, reads, limits, commit } = setUp();
    reads.take("claude")!(used(42));
    clock.advance(LIMITS_KEEP_MS);
    reads.take("claude")!(used(42));
    expect(limits()?.windows).toMatchObject([{ usedPercent: 42, recordedAt: clock.now() }]);
    clock.advance(1);
    commit("subscription.limits", { subscriptionId: "claude", limits: used(90) });
    expect(limits()?.windows).toMatchObject([{ usedPercent: 90, recordedAt: clock.now() }]);
    // The event is no answer to an ask: the five minutes still count from that.
    expect(reads.due("claude")).toBe(false);
    clock.advance(LIMITS_KEEP_MS);
    reads.take("claude")!(used(3));
    expect(limits()?.windows).toMatchObject([{ usedPercent: 3 }]);
  });

  it("#4655: a whole answer drops a window it no longer has; another keeps it, with its name", () => {
    const { clock, reads, limits } = setUp();
    const model = { id: "seven_day_big", usedPercent: 5, name: "Big" };
    reads.take("claude")!({ windows: [model, ...used(1).windows], whole: true });
    clock.advance(LIMITS_KEEP_MS);
    reads.take("claude")!(used(2));
    expect(limits()?.windows).toMatchObject([
      { id: "five_hour", usedPercent: 2 },
      { ...model, recordedAt: START },
    ]);
    clock.advance(LIMITS_KEEP_MS);
    reads.take("claude")!({ ...used(3), whole: true });
    expect(limits()?.windows.map(({ id }) => id)).toEqual(["five_hour"]);
  });

  it("#4655: a window answered with no share used leaves the reading kept", () => {
    const { clock, reads, limits } = setUp();
    reads.take("claude")!(used(42));
    const kept = limits()?.windows;
    clock.advance(LIMITS_KEEP_MS);
    reads.take("claude")!({ windows: [{ id: "five_hour" }] });
    expect(limits()?.windows).toEqual(kept);
  });

  it("#4655: a sign-in given no plan limits is kept as that, until a window is reported", () => {
    const { reads, limits, commit } = setUp();
    reads.take("claude")!({ windows: [], none: true });
    expect(limits()).toEqual({ windows: [], none: true, seenAt: START });
    commit("subscription.limits", { subscriptionId: "claude", limits: used(8) });
    expect(limits()).not.toHaveProperty("none");
  });

  describe("#7384: a plan marked as used up", () => {
    /** Claude Code's plan, a turn on which stopped on its limit until `until`. */
    const stopped = (until: number | null = START + 9 * LIMITS_KEEP_MS) => {
      const e = setUp();
      e.commit("subscription.out", { subscriptionId: "claude", until });
      e.clock.advance(1);
      const out = () =>
        e.record.shell(e.clock.now()).subscriptions.find(({ id }) => id === "claude")?.out;
      expect(out()).toMatchObject({ until });
      return { ...e, out, answers: e.reads.take("claude")! };
    };
    const full = { id: "seven_day_big", usedPercent: 100, name: "Big" };

    it.each([
      ["with its reset known", undefined],
      ["for now", null],
    ])("#7384: %s, a reading with room ends it in the same write", (_, until) => {
      const { answers, out, limits, record } = stopped(until);
      answers(used(42));
      expect(out()).toBeNull();
      expect(limits()?.windows).toMatchObject([{ usedPercent: 42 }]);
      const [seen, back] = record.eventsAfter(0).slice(-2);
      expect([seen!.kind, back!.kind]).toEqual(["subscription.limits.seen", "subscription.back"]);
      expect(seen!.commandId).toBe(back!.commandId);
    });

    it.each<[string, AgentLimits | undefined]>([
      ["its own window full", used(100)],
      ["one model's window full", { windows: [...used(42).windows, full] }],
      ["a window of one model alone", { windows: [{ ...full, usedPercent: 3 }] }],
      ["no plan limits given", { windows: [], none: true }],
      ["no answer", undefined],
    ])("#7384: %s doesn't end it", (_, answer) => {
      const { answers, out } = stopped();
      answers(answer);
      expect(out()).not.toBeNull();
    });

    it("#7384: a reading already under way cannot reopen a plan a run just used up", () => {
      const { reads, clock, record, commit, limits } = setUp();
      const earlier = reads.take("claude")!;
      const other = reads.take("codex")!;
      const until = Date.parse(resetsAt);
      commit("subscription.limits", { subscriptionId: "claude", limits: used(100) });
      commit("subscription.out", { subscriptionId: "claude", until });
      clock.advance(1);
      earlier(used(42));
      other(used(7, "primary"));
      const out = () =>
        record.shell(clock.now()).subscriptions.find((row) => row.id === "claude")?.out;
      expect(out()).toEqual({ until, skips: true });
      expect(limits()?.windows[0]?.usedPercent).toBe(100);
      expect(limits("codex")?.windows[0]?.usedPercent).toBe(7);
      // A fresh ask can still clear the stop.
      reads.take("claude")!(used(3));
      expect(out()).toBeNull();
    });

    it("#7384: room read before it stopped doesn't end it, beside an answer of one model alone", () => {
      const e = setUp();
      e.reads.take("claude")!(used(42));
      e.clock.advance(LIMITS_KEEP_MS);
      e.commit("subscription.out", { subscriptionId: "claude", until: null });
      e.reads.take("claude")!({ windows: [{ ...full, usedPercent: 3 }] });
      expect(e.limits()?.windows).toHaveLength(2);
      expect(
        e.record.shell(e.clock.now()).subscriptions.find(({ id }) => id === "claude")?.out,
      ).toEqual({ until: null });
    });

    it("#7384: what a run's own events say of a limit doesn't end it: its answer does", () => {
      const { commit, out } = stopped();
      commit("subscription.limits", { subscriptionId: "claude", limits: used(42) });
      expect(out()).not.toBeNull();
    });
  });

  describe("no plan limits given again", () => {
    const none: AgentLimits = { windows: [], none: true };
    const steps = () => {
      const { clock, reads, limits, commit } = setUp();
      return {
        clock,
        limits,
        answer(given: AgentLimits) {
          clock.advance(LIMITS_KEEP_MS);
          reads.take("claude")!(given);
        },
        event: () => commit("subscription.limits", { subscriptionId: "claude", limits: used(85) }),
      };
    };

    it("#4655: keeps what an event said before the first answer", () => {
      const { limits, answer, event } = steps();
      event();
      answer(none);
      expect(limits()?.windows).toMatchObject([{ id: "five_hour", usedPercent: 85 }]);
      expect(limits()).not.toHaveProperty("none");
    });

    it("#4655: keeps what an event said since the last time, until that has reset", () => {
      const { clock, limits, answer, event } = steps();
      answer(none);
      event();
      const said = limits()?.windows;
      expect(said).toMatchObject([{ id: "five_hour", usedPercent: 85 }]);
      for (let again = 0; again < 2; again += 1) {
        answer(none);
        expect(limits()?.windows).toEqual(said);
        expect(limits()).not.toHaveProperty("none");
      }
      clock.advance(Date.parse(resetsAt) - clock.now());
      expect(limits()).toMatchObject({ windows: [], none: true });
    });

    it("#4655: drops what an answer with limits gave, and an event after that answer", () => {
      const { limits, answer, event } = steps();
      answer({ ...used(20, "seven_day"), whole: true });
      event();
      answer(none);
      expect(limits()).toMatchObject({ windows: [], none: true });
    });

    it("#4655: an answer with limits takes the place of both", () => {
      const { limits, answer, event } = steps();
      answer(none);
      event();
      answer({ ...used(20, "seven_day"), whole: true });
      expect(limits()?.windows).toMatchObject([{ id: "seven_day", usedPercent: 20 }]);
      expect(limits()).not.toHaveProperty("none");
      // It cleared the "none" before it too, so the next one drops its windows.
      answer(none);
      expect(limits()).toMatchObject({ windows: [], none: true });
    });
  });
});

/** An agent whose look asks for the limits whenever it may, and which answers `answers` by its home. */
function looking(answers: (home: string | undefined) => AgentLimits | undefined, signedIn = true) {
  const asked: (string | undefined)[] = [];
  const adapter = {
    kind: "claude",
    readsLimits: true,
    async look(input: LookInput) {
      const models = signedIn && input.readModels?.({ signedIn }) === true ? [] : undefined;
      if (models === undefined || input.readLimits?.() !== true)
        return { found: true, signedIn, ...(models && { models }) };
      asked.push(input.home);
      const limits = answers(input.home);
      return { found: true, signedIn, models, ...(limits && { limits }) };
    },
  } as unknown as AgentAdapter;
  return { adapter, asked };
}

function work(e: ReturnType<typeof setUp>, adapter: AgentAdapter) {
  const made = createAgentWork({
    record: e.record,
    agents: new Map([[adapter.kind, adapter]]),
    env: {},
    cwd: tempDir("engine-home-"),
    clock: e.clock,
    limitReads: e.reads,
  });
  onTestFinished(() => made.close());
  const open = () => made.callers["limits.read"]!({}, new AbortController().signal);
  return { made, open };
}

/** A program of `agent` whose sign-in, plan, models and limits a test changes as it runs. */
function signIns(agent: "claude" | "codex") {
  const program = {
    signedIn: true,
    plan: "pro",
    models: [{ id: "model-a", name: "Model A" }] as { id: string; name: string }[] | undefined,
    limits: used(40) as AgentLimits | undefined,
    looks: 0,
    asks: 0,
    adapter: undefined as unknown as AgentAdapter,
  };
  program.adapter = {
    kind: agent,
    readsLimits: true,
    async look(input: LookInput) {
      program.looks += 1;
      const { signedIn, plan, models, limits } = program;
      const facts = { found: true, signedIn, ...(signedIn && { plan }) };
      // Claude Code is opened for its models only when they are read; Codex is open at every look.
      if (!signedIn || (agent === "claude" && input.readModels?.({ signedIn, plan }) === false))
        return facts;
      const asked = input.readLimits?.() === true;
      if (asked) program.asks += 1;
      return { ...facts, ...(models && { models }), ...(asked && limits && { limits }) };
    },
    signInLaunch: async () => ({
      cwd: "",
      command: "",
      env: {},
      args: SIGN_INS[agent].args,
    }),
  } as unknown as AgentAdapter;
  return program;
}

describe.each(["claude", "codex"] as const)("another account on the same folder, %s", (agent) => {
  const first = () => {
    const e = setUp();
    const program = signIns(agent);
    const { made } = work(e, program.adapter);
    const share = () => e.limits(agent)?.windows[0]?.usedPercent;
    return { e, program, made, share };
  };

  it("#4655: signed out, its limits go, and once signed in it is asked at once", async () => {
    const { program, made, share } = first();
    await made.lookAll();
    expect(share()).toBe(40);
    program.signedIn = false;
    await made.lookAll();
    expect(share()).toBeUndefined();
    program.signedIn = true;
    program.limits = used(5);
    await made.lookAll();
    expect(share()).toBe(5);
    // A refusal is of the account before too.
    program.signedIn = false;
    await made.lookAll();
    program.signedIn = true;
    program.limits = undefined;
    await made.lookAll();
    program.signedIn = false;
    await made.lookAll();
    program.signedIn = true;
    program.limits = used(6);
    await made.lookAll();
    expect(share()).toBe(6);
  });

  it("#4655: another plan drops the limits of the one before and asks again, once", async () => {
    const { e, program, made, share } = first();
    await made.lookAll();
    program.plan = "max";
    program.limits = used(5);
    await made.lookAll();
    await vi.waitFor(() => expect(share()).toBe(5));
    // Claude Code says its plan before it is asked, so the look that found it does the asking.
    if (agent === "claude") expect(program.looks).toBe(2);
    expect(program.asks).toBe(2);
    await made.lookAll();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(program.asks).toBe(2);
    // Over a restart, the plan kept with the models is the one before.
    made.close();
    program.plan = "pro";
    program.limits = undefined;
    const again = work(e, program.adapter);
    await again.made.lookAll();
    expect(share()).toBeUndefined();
    await vi.waitFor(() => expect(program.asks).toBe(3));
  });

  it("#4655: a sign-in from Clawtrate that finishes asks the account it signed in", async () => {
    const e = setUp();
    const program = signIns(agent);
    program.signedIn = false;
    e.reads.take(agent)!(used(40));
    const path = realpathSync.native(tempDir("limits-path-"));
    const cwd = realpathSync.native(tempDir("engine-home-"));
    const command = join(path, SIGN_INS[agent].program);
    writeFileSync(command, "", { mode: 0o700 });
    const launch = { cwd, command, env: { PATH: path }, args: SIGN_INS[agent].args };
    const exited = Promise.withResolvers<unknown>();
    const made = createAgentWork({
      record: e.record,
      agents: new Map([[agent, { ...program.adapter, signInLaunch: async () => launch }]]),
      env: { PATH: path },
      cwd,
      clock: e.clock,
      limitReads: e.reads,
      setUp: {
        home: cwd,
        platform: "darwin",
        start: () => ({ exited: exited.promise, end: async () => {} }),
        canRun: () => true,
      } as never,
    });
    onTestFinished(() => made.close());
    const call = () => made.callers["agent.sign-in"]!({ agent }, new AbortController().signal);
    expect(await call()).toMatchObject({ value: { result: "started" } });
    expect(e.limits(agent)).toBeNull();
    program.signedIn = true;
    program.limits = used(5);
    exited.resolve(undefined);
    await vi.waitFor(() => expect(e.limits(agent)?.windows[0]?.usedPercent).toBe(5));
    expect(made.list().find((each) => each.agent === agent)?.lastSignIn).toBe("finished");
  });
});

describe("Usage opening", () => {
  it("#4655: asks each signed-in subscription on its own home, never mixing two", async () => {
    const e = setUp();
    const { id, home } = e.add("claude");
    const { adapter, asked } = looking((at) => used(at === undefined ? 10 : 80));
    const { open } = work(e, adapter);
    expect(callScope("limits.read")).toBe("read");
    expect(await open()).toEqual({ value: {} });
    await vi.waitFor(() => expect(e.limits(id)?.windows[0]?.usedPercent).toBe(80));
    expect(e.limits("claude")?.windows[0]?.usedPercent).toBe(10);
    expect(asked).toEqual([undefined, home]);
    // Opened again within five minutes, it asks nothing.
    await open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked).toHaveLength(2);
    e.clock.advance(LIMITS_KEEP_MS);
    await open();
    await vi.waitFor(() => expect(asked).toHaveLength(4));
  });

  it("#4655: asks nothing of one signed out", async () => {
    const e = setUp();
    const { adapter, asked } = looking(() => used(1), false);
    const { made, open } = work(e, adapter);
    await open();
    await vi.waitFor(() => expect(made.list()[0]?.state).toBe("not-signed-in"));
    expect(asked).toEqual([]);
    expect(e.limits()).toBeNull();
  });

  it("#4655: a program last found signed out isn't started again", async () => {
    const e = setUp();
    const program = signIns("claude");
    program.signedIn = false;
    const { made, open } = work(e, program.adapter);
    await made.lookAll();
    expect(program.looks).toBe(1);
    await open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(program.looks).toBe(1);
  });

  it("#4655: models that don't come in a look made for the limits leave the list kept", async () => {
    const e = setUp();
    const program = signIns("claude");
    const { made, open } = work(e, program.adapter);
    const listed = () =>
      JSON.parse(e.record.view((state) => state.subscriptionState("claude")?.models) ?? "[]");
    await made.lookAll();
    expect(listed()).toHaveLength(1);
    program.models = undefined;
    e.clock.advance(LIMITS_KEEP_MS);
    await open();
    await vi.waitFor(() => expect(program.asks).toBe(2));
    // Over, so that the next look is one of its own.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(program.looks).toBe(2);
    expect(listed()).toHaveLength(1);
    // A person's own ask to look again still shows what the program gave.
    await made.callers["agents.look"]!({ fresh: true }, new AbortController().signal);
    expect(listed()).toEqual([]);
  });

  it("#4655: a look that reads no models asks for no limits", async () => {
    const e = setUp();
    const { adapter, asked } = looking(() => used(1));
    const { made } = work(e, adapter);
    await made.lookAll();
    expect(asked).toHaveLength(1);
    // The list kept still stands, so this look opens no query, and nothing asks by itself.
    e.clock.advance(LIMITS_KEEP_MS);
    await made.lookAll();
    expect(asked).toHaveLength(1);
  });
});

describe("a turn's end", () => {
  function turns(
    e: ReturnType<typeof setUp>,
    record: EngineRecord,
    ends: ("say" | "limits" | "signed-out" | "used-up")[],
  ) {
    const readLimits = vi.fn(async (): Promise<AgentLimits | undefined> => used(61));
    /** What happens as a turn's program is given its message. */
    const during = vi.fn();
    /** Each session runs these from the first. */
    const scripts = ends.map((end): ScriptStep[] =>
      end === "say" || end === "limits"
        ? [
            ...(end === "limits" ? [{ type: "limits" as const, limits: used(95) }] : []),
            { type: "say", pieces: ["Hi."] },
          ]
        : [
            {
              type: "end",
              outcome: "failed",
              failure: { kind: end === "used-up" ? "usage_limit" : "not_signed_in" },
            },
          ],
    );
    const scripted = new ScriptedAgent({
      sessionId: "conversation-1",
      capabilities: { canResumeAfterRestart: true },
      turns: scripts,
    });
    const adapter: AgentAdapter = {
      kind: "claude",
      capabilities: () => scripted.capabilities(),
      openSession: vi.fn(async (input: OpenSessionInput) => {
        const session = await scripted.openSession(input);
        const startTurn = session.startTurn.bind(session);
        return Object.assign(session, {
          readLimits,
          startTurn: (turn: TurnInput) => {
            during();
            return startTurn(turn);
          },
        });
      }),
    };
    const root = tempDir("bots-");
    const agents = new Map([["claude", adapter]]);
    const resolveBot = createBotResolver({ record, botsRoot: root, rules: "" });
    const runner = createTurnRunner({
      record,
      agents,
      resolveBot,
      live: new Live(),
      clock: e.clock,
      limitReads: e.reads,
    });
    onTestFinished(() => runner.close());
    const worker = record.startWorker({
      handlers: { ...runner.handlers, ...botEffectHandlers(record, root) },
      now: e.clock.now,
    });
    const task = async (name = "Iris") => {
      const bot = e.commit("bot.create", { name, job: "Helps.", agent: "claude" });
      await worker.drain();
      const made = e.commit("task.create", { botId: bot.receipt.made[0], title: "Hi" });
      return made.receipt.made[0] as string;
    };
    const turn = async (taskId: string) => {
      e.commit("message.send", { taskId, text: "Hello" });
      await worker.drain();
    };
    return { readLimits, during, scripts, opened: adapter.openSession, task, turn };
  }

  it("#4655: asks the session's own program, at most every five minutes", async () => {
    const e = setUp();
    const { readLimits, task, turn } = turns(e, e.record, ["say", "say", "say"]);
    const taskId = await task();
    await turn(taskId);
    await vi.waitFor(() => expect(e.limits()?.windows[0]?.usedPercent).toBe(61));
    await turn(taskId);
    expect(readLimits).toHaveBeenCalledTimes(1);
    e.clock.advance(LIMITS_KEEP_MS);
    await turn(taskId);
    expect(readLimits).toHaveBeenCalledTimes(2);
  });

  it("#4655: a session opened under the account before tells nothing of the one signed in since", async () => {
    const e = setUp();
    const { readLimits, during, task, turn } = turns(e, e.record, ["say", "limits", "say"]);
    const taskId = await task();
    await turn(taskId);
    await vi.waitFor(() => expect(e.limits()?.windows[0]?.usedPercent).toBe(61));
    during.mockImplementationOnce(() => e.reads.forget("claude"));
    await turn(taskId);
    expect(readLimits).toHaveBeenCalledTimes(1);
    // Nor does an event of its own.
    expect(e.limits()).toBeNull();
    // One opened since does.
    await turn(await task("Otto"));
    await vi.waitFor(() => expect(e.limits()?.windows[0]?.usedPercent).toBe(61));
  });

  it("#5276: a usage limit of the account before doesn't mark the one signed in since", async () => {
    const e = setUp();
    const { readLimits, during, task, turn } = turns(e, e.record, [
      "used-up",
      "used-up",
      "used-up",
    ]);
    // A reading with room would clear the mark before we change accounts.
    readLimits.mockResolvedValue(used(100));
    const marked = () => e.record.view((state) => state.subscriptionState("claude")?.outAt != null);
    const taskId = await task();
    await turn(taskId);
    expect(marked()).toBe(true);
    during.mockImplementationOnce(() => e.reads.forget("claude"));
    await turn(taskId);
    expect(marked()).toBe(false);
    await turn(await task("Otto"));
    expect(marked()).toBe(true);
  });

  it("#8847: a chat whose program runs since before a sign-in goes on in a new one, with its conversation", async () => {
    const e = setUp();
    const { opened, scripts, task, turn } = turns(e, e.record, ["say", "signed-out", "say", "say"]);
    const taskId = await task();
    await turn(taskId);
    await turn(taskId);
    expect(opened).toHaveBeenCalledTimes(1);
    e.reads.forget("claude");
    scripts.splice(0, 2);
    await turn(taskId);
    await turn(taskId);
    const statuses = e.record.snapshot(taskId).turns.map(({ status }) => status);
    expect(statuses).toEqual(["finished", "failed", "finished", "finished"]);
    expect(opened).toHaveBeenCalledTimes(2);
    expect(opened).toHaveBeenLastCalledWith(
      expect.objectContaining({ resumeSessionId: "conversation-1" }),
    );
  });

  it("#4655: a turn that failed signed out asks nothing", async () => {
    const e = setUp();
    const { readLimits, task, turn } = turns(e, e.record, ["signed-out"]);
    await turn(await task());
    expect(readLimits).not.toHaveBeenCalled();
  });
});

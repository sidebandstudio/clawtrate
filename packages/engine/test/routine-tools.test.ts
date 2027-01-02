// A bot's tools for its own routines (#4118): each change makes the write the Routines button makes,
// leaves the bot's line in its task with Undo, and reads the routine back. On the scripted agent,
// against a test record, with a manual clock.
import { randomUUID } from "node:crypto";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  COMMAND_SCOPES,
  createBotResolver,
  createToolEndpoint,
  createTurnRunner,
  Live,
  TOOLS_RULES,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import { parseSchedule, scheduleKind, type Schedule } from "../src/checkins/schedule.ts";
import { DECLINED } from "../src/tools/asking.ts";
import { TOOLS } from "../src/tools/index.ts";
import { MAX_TOOL_RESULT_CHARS } from "../src/tools/limits.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock, owner, serve, type Frame } from "./socket.ts";

// The fixed sentences a refusal gives, word for word.
const NOT_YOUR_ROUTINE =
  "That routine isn't one of yours. list_routines lists yours, with their ids.";
const ALREADY_PAUSED = "That routine is already paused.";
const ALREADY_ON = "That routine is already on.";
const CAME_OVER =
  "That routine came over with you turned off. Only the person can turn it on. Nothing was changed.";
const SAME_SCHEDULE = "That routine already runs then.";
const SAME_MESSAGE = "That routine's message is already that.";
const NOTHING_TO_UNDO = "The routine has changed since, so there is nothing to undo.";
const ALREADY_UNDONE = "That change is already undone.";
const TIME_REFUSED = "time is the time of day as HH:MM on a 24-hour clock, such as 08:30.";
const ZONE_REFUSED = "time_zone is one of the IANA time zones, such as Europe/Berlin.";

const HOLD: ScriptStep[] = [
  { type: "pause", ms: 1 },
  { type: "say", pieces: ["Done"] },
];
/** Monday 21 December 2026, 12:00 UTC. */
const NOON = Date.UTC(2026, 11, 21, 12, 0);
const HOUR = 60 * 60_000;
const DAILY_8 = { kind: "cron", expression: "0 8 * * *", timeZone: "Europe/Berlin" };

const until = (record: EngineRecord, match: (event: StoredEvent) => boolean) =>
  new Promise<StoredEvent>((resolve) => {
    const stop = record.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve(event);
    });
  });

/**
 * A record with the ready bots Ada and Bo, a held scripted turn of Ada's, and its tools. With
 * `canSteer`, a message to a running turn goes to it; with `asks`, a session's first turn asks
 * first; with `permissions` `ask`, the engine asks before a call that changes something.
 */
async function engine({
  canSteer = false,
  asks = [] as ScriptStep[],
  permissions = "full" as "ask" | "full",
} = {}) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.jump(NOON);
  /** Each turn is held in the order it started, until the test lets it go. */
  const held: (() => void)[] = [];
  const letGone = new Set<number>();
  const agent = new ScriptedAgent({
    turns: [[...asks, ...HOLD], ...Array.from({ length: 4 }, () => HOLD)],
    capabilities: { canSteer },
    clock: {
      sleep: () =>
        new Promise<void>((resolve) => {
          if (letGone.has(held.push(resolve) - 1)) resolve();
        }),
    },
  });
  /** Lets the turn started as number `turn`, from 0, finish. */
  const letGo = (turn: number) => {
    letGone.add(turn);
    held[turn]?.();
  };
  const endpoint = createToolEndpoint({ record, botsRoot: root, home: tempDir("home-"), clock });
  onTestFinished(() => endpoint.close());
  let given: ReturnType<typeof endpoint.grant>;
  /** Each task's tool grant, as its latest turn was given it. */
  const granted = new Map<string, ReturnType<typeof endpoint.grant>>();
  const tools = {
    ...endpoint,
    handle: endpoint.handle.bind(endpoint),
    grant(...args: Parameters<typeof endpoint.grant>) {
      given = endpoint.grant(...args);
      granted.set(args[1], given);
      return given;
    },
  };
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", agent]]),
    resolveBot: createBotResolver({ record, botsRoot: root, rules: TOOLS_RULES }),
    live: new Live(),
    clock,
    tools,
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({
    handlers: { ...botEffectHandlers(record, root), ...runner.handlers },
    now: clock.now,
  });
  const server = await serve(record, { tools, clock, readers: endpoint.readers() });
  endpoint.listening(`http://127.0.0.1:${server.port}/mcp`);
  let n = 0;
  /** A person's command, as the Routines page sends it, at the clock's time. */
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: clock.now() });
  for (const name of ["Ada", "Bo"]) {
    commit("bot.create", { name, job: "", agent: "codex", permissions });
  }
  await worker.drain();
  const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
  const began = until(record, (event) => event.kind === "turn.began" && event.taskId === taskId);
  commit("message.send", { taskId, text: "Look after my routines" });
  await began;
  const url = new URL(`http://127.0.0.1:${server.port}/mcp`);
  /** A tool call as the agent of the turn holding `bearer` makes one. */
  const caller = async (bearer: string | undefined) => {
    const mcp = new Client({ name: "test", version: "1" });
    const headers = { Authorization: `Bearer ${bearer}` };
    await mcp.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
    onTestFinished(() => mcp.close());
    return async (name: string, args: Frame, includeAdvice = false) => {
      try {
        const result = await mcp.callTool({ name, arguments: args });
        const text = (result.content as { text: string }[])[0]?.text ?? "";
        return {
          text,
          error: result.isError === true,
          ...(includeAdvice && {
            advice: (result.content as { text: string }[])[1]?.text,
          }),
        };
      } catch (error) {
        // Input that is not of the tool's kinds is refused before the tool runs.
        return { text: error instanceof Error ? error.message : String(error), error: true };
      }
    };
  };
  const call = await caller(given?.toolServer.bearerToken);
  /** Calls from the turn running in `inTask`, such as a routine's run. */
  const callIn = (inTask: string) => caller(granted.get(inTask)?.toolServer.bearerToken);
  /** A routine a person made for `botId`, on, as the Routines page makes one. */
  const routine = (fields: Frame = {}, botId = "ada") =>
    String(
      commit("checkin.create", {
        botId,
        name: "Morning tide",
        text: "Check the tide tables for the harbour.",
        schedule: DAILY_8,
        ...fields,
      }).receipt.made[0],
    );
  const checkIn = (id: string) => record.view((state) => state.checkIn(id));
  /** The task's routine lines, oldest first. */
  const lines = () =>
    record
      .snapshot(taskId)
      .messages.flatMap(({ id, text, line }) =>
        line?.kind === "routine-changed" ? [{ id, text, line }] : [],
      );
  /** Undo on a line, as the app sends it. */
  const undo = (messageId: string) => {
    const result = commit("checkin.line.undo", { messageId });
    return result.receipt.status === "refused" ? result.receipt.error : "undone";
  };
  /** The events one tool call committed. */
  const committing = async (run: () => Promise<unknown>) => {
    const seen: StoredEvent[] = [];
    const stop = record.subscribe((event) => seen.push(event));
    await run();
    stop();
    return seen;
  };
  return {
    record,
    clock,
    commit,
    call,
    callIn,
    letGo,
    routine,
    checkIn,
    lines,
    undo,
    committing,
    taskId,
    port: server.port,
  };
}

/** A change event's fields, without the change id each makes anew. */
const fieldsOf = (events: StoredEvent[]) =>
  events
    .filter((event) => event.kind === "checkin.changed")
    .map((event) => {
      const { changeId, ...rest } = event.payload.fields as Frame;
      expect(typeof changeId).toBe("string");
      return rest;
    });

describe("a bot's tools for its own routines", () => {
  it("#4118: list_routines lists the bot's own routines, whoever made them, and no other bot's", async () => {
    const e = await engine();
    const morning = e.routine();
    // Listed oldest first.
    e.clock.jump(60_000);
    const weekly = e.routine({
      name: "Week ahead",
      text: "Plan the week.",
      schedule: { kind: "cron", expression: "30 18 * * 0", timeZone: "Europe/London" },
    });
    e.commit("checkin.disable", { checkInId: weekly });
    e.routine({ name: "Bo's own" }, "bo");
    const listed = await e.call("list_routines", {});
    expect(listed.error).toBe(false);
    expect(JSON.parse(listed.text)).toEqual({
      routines: [
        {
          id: morning,
          name: "Morning tide",
          state: "on",
          runs: { days: expect.any(Array), time: "08:00", time_zone: "Europe/Berlin" },
          next_run: "2026-12-22 08:00 (Europe/Berlin)",
          made_by: "the person",
          message: "Check the tide tables for the harbour.",
        },
        {
          id: weekly,
          name: "Week ahead",
          state: "paused",
          runs: { days: ["sunday"], time: "18:30", time_zone: "Europe/London" },
          next_run: null,
          made_by: "the person",
          message: "Plan the week.",
        },
      ],
      left_out: 0,
      next: null,
    });
    expect(JSON.parse(listed.text).routines[0].runs.days).toHaveLength(7);
    // It reads; nothing is written, and the task has no line.
    expect(e.lines()).toEqual([]);
  });

  it("#7339: list_routines says that a routine's last time was missed", async () => {
    const e = await engine();
    // 13:01 in Berlin is a minute from now; the computer is back at 13:20.
    const id = e.routine({ schedule: { ...DAILY_8, expression: "1 13 * * *" } });
    e.clock.jump(20 * 60_000);
    e.commit("checkin.fire", { checkInId: id, slot: NOON + 60_000 });
    const listed = await e.call("list_routines", {});
    expect(JSON.parse(listed.text).routines).toMatchObject([
      {
        id,
        next_run: "2026-12-22 13:01 (Europe/Berlin)",
        last_run: { state: "skipped-missed", noted: "2026-12-21 13:20 (Europe/Berlin)" },
      },
    ]);
  });

  it("#7996: scheduling and listing a one-time reminder keep its seconds and fraction", async () => {
    const e = await engine();
    const answer = await e.call("schedule_check_in", {
      text: "Check the tide.",
      at: "2026-12-21T14:00:45.125+01:00",
    });
    const when = "2026-12-21 13:00:45.125 (UTC)";
    expect(answer.text).toContain(`Its first run is at ${when}.`);
    const listed = await e.call("list_routines", {});
    expect(JSON.parse(listed.text).routines).toMatchObject([
      { runs: { once_at: when }, next_run: when },
    ]);
  });

  it("#7339: a bot is told when a reminder is skipped, what bringing bots over copies, where the cost is, and no longer that an iPhone can't turn on a brief", () => {
    const described = (name: string) => TOOLS.find((tool) => tool.name === name)!.description;
    expect(described("schedule_check_in")).toContain(
      "Runs need Clawtrate running and its computer awake. After sleep, a one-time or repeating reminder can run late. A cron run more than 10 minutes late is skipped. When the person asks for something at a set time, say so once.",
    );
    expect(described("list_computers")).toContain(
      "copies bots of OpenClaw or Hermes and moves none of Clawtrate's",
    );
    expect(TOOLS_RULES).toContain("Settings › Usage shows the person tokens and cost.");
    expect(described("propose_brief")).not.toMatch(/iPhone|on their phone/u);
  });

  it("#4118: pause_routine makes the Routines pause, leaves the line with Undo, and reads back paused", async () => {
    const e = await engine();
    const id = e.routine();
    const byPerson = e.routine({ name: "Evening tide" });
    const events = await e.committing(() => e.call("pause_routine", { routine_id: id }));
    // The same single write the Pause button's `checkin.disable` makes.
    const button = e.commit("checkin.disable", { checkInId: byPerson }).events;
    expect(fieldsOf(events)).toEqual(fieldsOf(button as StoredEvent[]));
    expect(e.checkIn(id)).toMatchObject({
      enabled: false,
      pausedReason: "person",
      nextRunAt: null,
    });
    const [said] = e.lines();
    expect(said?.text).toBe('Ada paused the routine "Morning tide".');
    expect(said?.line).toEqual({
      kind: "routine-changed",
      botId: "ada",
      checkInId: id,
      name: "Morning tide",
      change: "paused",
      changeId: e.record.view((state) => state.changeOf(id)),
      undone: false,
    });

    // Undo turns it on again, and the line says so; a second press does nothing.
    expect(e.undo(said!.id)).toBe("undone");
    expect(e.checkIn(id)).toMatchObject({ enabled: true, pausedReason: null });
    expect(e.checkIn(id)?.nextRunAt).toBe(Date.UTC(2026, 11, 22, 7, 0));
    expect(e.lines()[0]?.line).toMatchObject({ undone: true });
    expect(e.undo(said!.id)).toBe(ALREADY_UNDONE);
  });

  it.each([false, true])(
    "#6513: restoring a helper respects the lead's skipped time (Undo during removal %s)",
    async (undo) => {
      const e = await engine();
      const members = ["ada", "bo"].map((botId) => ({ botId, role: "" }));
      const teamId = e.commit("botTeam.create", { name: "Harbour", leadBotId: "ada", members })
        .receipt.made[0]!;
      const taskId = e.commit("botTeam.chat", { teamId }).receipt.made[0]!;
      const checkInId = e.commit("checkin.schedule", {
        botId: "ada",
        taskId,
        text: "Check the tide.",
        schedule: DAILY_8,
        target: "one-task",
      }).receipt.made[0]!;
      const slot = e.checkIn(checkInId)!.nextRunAt!;
      const choose = (skip: boolean) =>
        e.commit("checkin.skip", {
          checkInId,
          slot,
          skip,
          ifChange: e.checkIn(checkInId)!.changeId,
        }).receipt;
      expect(choose(true).error).toBeNull();
      const following = e.checkIn(checkInId)!.nextRunAt!;
      expect(following).toBeGreaterThan(slot);
      e.commit("bot.settle", { botId: "bo", work: "remove", ok: true, entry: "bo-1" });
      expect(e.checkIn(checkInId)).toMatchObject({ enabled: false, pausedReason: "team" });
      if (undo) {
        const before = e.checkIn(checkInId)!.changeId;
        const receipt = choose(false);
        expect(receipt.error).toBeNull();
        expect(receipt.made[0]).not.toBe(before);
        expect(e.checkIn(checkInId)).toMatchObject({ changeId: receipt.made[0], enabled: false });
      }
      e.commit("bot.settle", { botId: "bo", work: "restore", ok: true });
      expect(e.checkIn(checkInId)).toMatchObject({
        enabled: true,
        nextRunAt: undo ? slot : following,
      });
    },
  );

  it("#6783: the lead's pause_routine survives Undo of a helper deletion until the pause itself is undone", async () => {
    const e = await engine();
    const members = ["ada", "bo"].map((botId) => ({ botId, role: "" }));
    const team = { name: "Harbour", leadBotId: "ada", members };
    const teamId = e.commit("botTeam.create", team).receipt.made[0]!;
    const taskId = e.commit("botTeam.chat", { teamId }).receipt.made[0]!;
    const { receipt } = e.commit("checkin.schedule", {
      botId: "ada",
      taskId,
      text: "Check the tide.",
      schedule: DAILY_8,
      target: "one-task",
    });
    expect(receipt.error).toBeNull();
    const id = receipt.made[0]!;
    const due = e.checkIn(id)!.nextRunAt;
    const removal = { botId: "bo", work: "remove", ok: true, entry: "bo-1" };
    e.commit("bot.settle", removal);
    const off = { enabled: false, pausedReason: "team", nextRunAt: null };
    expect(e.checkIn(id)).toMatchObject(off);
    expect((await e.call("pause_routine", { routine_id: id })).error).toBe(false);
    expect(await e.call("pause_routine", { routine_id: id })).toEqual({
      text: ALREADY_PAUSED,
      error: true,
    });
    expect(e.lines()).toHaveLength(1);
    e.commit("bot.settle", { botId: "bo", work: "restore", ok: true });
    expect(e.checkIn(id)).toMatchObject(off);
    expect(e.undo(e.lines()[0]!.id)).toBe("undone");
    expect(e.checkIn(id)).toMatchObject({ enabled: true, nextRunAt: due });
  });

  it("#4118: pause_routine returns what it read back: paused", async () => {
    const e = await engine();
    const id = e.routine();
    expect(await e.call("pause_routine", { routine_id: id })).toEqual({
      text: 'Paused the routine "Morning tide". Read back: it is paused.',
      error: false,
    });
    expect(await e.call("pause_routine", { routine_id: id })).toEqual({
      text: ALREADY_PAUSED,
      error: true,
    });
    expect(e.lines()).toHaveLength(1);
  });

  it("#4118: resume_routine turns it on as Resume does, reads back its next run, and Undo pauses it as it was", async () => {
    const e = await engine();
    const id = e.routine();
    e.commit("checkin.disable", { checkInId: id });
    expect(await e.call("resume_routine", { routine_id: id })).toEqual({
      text:
        'Resumed the routine "Morning tide". Read back: it is on, and its next run is ' +
        "2026-12-22 08:00 (Europe/Berlin).",
      error: false,
    });
    expect(await e.call("resume_routine", { routine_id: id })).toEqual({
      text: ALREADY_ON,
      error: true,
    });
    expect(e.checkIn(id)).toMatchObject({ enabled: true, pausedReason: null });
    const [said] = e.lines();
    expect(said?.text).toBe('Ada resumed the routine "Morning tide".');
    expect(e.undo(said!.id)).toBe("undone");
    expect(e.checkIn(id)).toMatchObject({
      enabled: false,
      pausedReason: "person",
      nextRunAt: null,
    });
  });

  it("#8662: only the bot's own imported routine gets an Open link before approval", async () => {
    const e = await engine({ permissions: "ask" });
    const own = e.routine();
    const other = e.routine({}, "bo");
    for (const checkInId of [own, other])
      e.commit("checkin.disable", { checkInId, pausedReason: "imported" });
    const ask = (routine_id: string) => e.call("resume_routine", { routine_id }, true);
    expect(await ask(own)).toEqual({
      text: CAME_OVER,
      error: true,
      advice:
        "End your reply with [Open in Routines](clawtrate-setting:routine/" +
        e.record.engineId +
        "/ada/" +
        own +
        ")",
    });
    expect(await ask(other)).toEqual({ text: NOT_YOUR_ROUTINE, error: true, advice: undefined });
    expect(e.checkIn(own)?.enabled).toBe(false);
    expect(e.lines()).toEqual([]);
  });

  it.each([
    [
      "openclaw:home:morning",
      "That routine came over from OpenClaw and may still run there, so it could run twice. " +
        "The person can turn it on here once it's off in OpenClaw. Nothing was changed.",
    ],
    [
      "hermes:home:morning",
      "That routine came over from Hermes and may still run there, so it could run twice. " +
        "The person can turn it on here once it's off in Hermes. Nothing was changed.",
    ],
    [
      "machine:m-1:ada:1:routine:r-1",
      "That routine came here turned off with you, from another computer. The person can turn it " +
        "on once they have checked its chat. Nothing was changed.",
    ],
  ])(
    "#9522: asked to turn on a routine that came over (%s), a bot says why it is off and opens it",
    async (source, why) => {
      const e = await engine();
      const made = e.record.commit({
        id: "effect:import-1",
        kind: "checkin.create",
        payload: {
          ...{ botId: "ada", name: "Morning tide", text: "Check the tides.", schedule: DAILY_8 },
          source,
        },
        at: e.clock.now(),
      });
      const id = String(made.receipt.made[0]);
      expect(await e.call("resume_routine", { routine_id: id }, true)).toEqual({
        text: why,
        error: true,
        advice: `End your reply with [Open in Routines](clawtrate-setting:routine/${e.record.engineId}/ada/${id})`,
      });
      expect(e.checkIn(id)).toMatchObject({ enabled: false, pausedReason: "imported" });
    },
  );

  it("#4118: resume_routine never turns on one brought over with its bot: only the person does", async () => {
    const e = await engine();
    const id = e.routine();
    // As an import leaves one: off until a person turns it on.
    e.commit("checkin.disable", { checkInId: id, pausedReason: "imported" });
    const before = e.checkIn(id);
    expect(before).toMatchObject({ enabled: false, pausedReason: "imported" });
    expect(await e.call("resume_routine", { routine_id: id })).toEqual({
      text: CAME_OVER,
      error: true,
    });
    expect(e.checkIn(id)).toEqual(before);
    expect(e.lines()).toEqual([]);
    // Once the person has turned it on, the bot pauses and resumes it as any other of its own.
    e.commit("checkin.enable", { checkInId: id });
    expect((await e.call("pause_routine", { routine_id: id })).error).toBe(false);
    expect((await e.call("resume_routine", { routine_id: id })).error).toBe(false);
    expect(e.checkIn(id)).toMatchObject({ enabled: true, pausedReason: null });
  });

  it("#4118: change_routine_schedule writes days, a time and a zone as Routines does, reads it back, and Undo puts the old one back", async () => {
    const e = await engine();
    const id = e.routine();
    const answer = await e.call("change_routine_schedule", {
      routine_id: id,
      days: ["friday", "monday", "wednesday", "tuesday", "thursday"],
      time: "07:30",
      time_zone: "America/New_York",
    });
    expect(answer).toEqual({
      text:
        'Changed when the routine "Morning tide" runs. Read back: it runs on weekdays at 07:30 ' +
        "(America/New_York), and it is on, and its next run is 2026-12-21 07:30 (America/New_York).",
      error: false,
    });
    expect(e.checkIn(id)?.schedule).toEqual({
      kind: "cron",
      expression: "30 7 * * 1-5",
      timeZone: "America/New_York",
    });
    // The days listed, in week order, and every day as the Routines page writes them.
    await e.call("change_routine_schedule", {
      routine_id: id,
      days: ["sunday", "saturday", "wednesday"],
      time: "21:05",
      time_zone: "UTC",
    });
    expect(e.checkIn(id)?.schedule).toMatchObject({ expression: "5 21 * * 0,3,6" });
    const [, last] = e.lines();
    expect(last?.text).toBe('Ada changed when the routine "Morning tide" runs.');

    // Undo puts back the schedule that change replaced, with its next run from now.
    expect(e.undo(last!.id)).toBe("undone");
    expect(e.checkIn(id)?.schedule).toMatchObject({ expression: "30 7 * * 1-5" });
    // The first change is no longer the routine's last: its Undo does nothing.
    expect(e.undo(e.lines()[0]!.id)).toBe(NOTHING_TO_UNDO);
    expect(e.checkIn(id)?.schedule).toMatchObject({ expression: "30 7 * * 1-5" });
  });

  it("#9323: a routine or brief in a zone's newer name is changed and proposed as in its older one", async () => {
    const e = await engine();
    const id = e.routine({ schedule: { ...DAILY_8, timeZone: "Asia/Kolkata" } });
    const { runs } = JSON.parse((await e.call("list_routines", {})).text).routines[0];
    const at = { days: runs.days, time_zone: runs.time_zone };
    expect(at.time_zone).toBe("Asia/Kolkata");
    expect(
      await e.call("change_routine_schedule", { ...at, routine_id: id, time: "09:00" }),
    ).toMatchObject({ error: false });
    expect(e.checkIn(id)?.schedule).toEqual({
      ...DAILY_8,
      expression: "0 9 * * *",
      timeZone: "Asia/Kolkata",
    });
    expect(
      await e.call("propose_brief", { days: [1], time: "08:00", time_zone: at.time_zone }),
    ).toMatchObject({ error: false });
  });

  it("#4118: change_routine_schedule refuses a time, a zone or a schedule it already has, in fixed sentences", async () => {
    const e = await engine();
    const id = e.routine();
    const at = { routine_id: id, days: ["monday"], time: "08:00", time_zone: "Europe/Berlin" };
    for (const time of ["8:00", "24:00", "08:60", "08:00:00", "eight"]) {
      expect(await e.call("change_routine_schedule", { ...at, time })).toEqual({
        text: TIME_REFUSED,
        error: true,
      });
    }
    for (const time_zone of ["Mars/Olympus", "", "+01:00", "CET; DROP"]) {
      expect(await e.call("change_routine_schedule", { ...at, time_zone })).toEqual({
        text: ZONE_REFUSED,
        error: true,
      });
    }
    const every = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    expect(await e.call("change_routine_schedule", { ...at, days: every })).toEqual({
      text: SAME_SCHEDULE,
      error: true,
    });
    expect((await e.call("change_routine_schedule", { ...at, days: ["someday"] })).error).toBe(
      true,
    );
    expect(e.checkIn(id)?.schedule).toEqual(DAILY_8);
    expect(e.lines()).toEqual([]);
  });

  it("#4118: change_routine_message takes free text as Routines does, reads it back, and Undo puts the old text back", async () => {
    const e = await engine();
    const id = e.routine();
    e.commit("checkin.disable", { checkInId: id });
    const message = "Check the tide tables.\n\nThen the wind for the harbour mouth.";
    expect(await e.call("change_routine_message", { routine_id: id, message })).toEqual({
      text:
        'Changed the message of the routine "Morning tide". Read back: its message is the one ' +
        "you gave, and it is paused.",
      error: false,
    });
    expect(e.checkIn(id)?.text).toBe(message);
    // What Routines refuses, refused in its words.
    expect(await e.call("change_routine_message", { routine_id: id, message: "  " })).toEqual({
      text: "A routine needs text.",
      error: true,
    });
    expect(await e.call("change_routine_message", { routine_id: id, message })).toEqual({
      text: SAME_MESSAGE,
      error: true,
    });
    const [said] = e.lines();
    expect(said?.text).toBe('Ada changed the message of the routine "Morning tide".');
    // The text it replaced is kept by the engine alone: the line on the wire never holds it.
    expect(JSON.stringify(said?.line)).not.toContain("harbour");
    expect(e.undo(said!.id)).toBe("undone");
    expect(e.checkIn(id)?.text).toBe("Check the tide tables for the harbour.");
  });

  it("#4118: when the bot asks first, resuming, rescheduling and rewording wait for the person's answer, and write nothing until then", async () => {
    const e = await engine({ permissions: "ask" });
    const id = e.routine();
    e.commit("checkin.disable", { checkInId: id });
    e.commit("checkin.update", { checkInId: id, name: "Harbour tide" });
    const open = () => e.record.view((state) => state.openRequests(e.taskId));
    const cases = [
      ["resume_routine", {}, 'Turn the routine "Harbour tide" back on'],
      [
        "change_routine_schedule",
        { days: ["monday", "friday"], time: "07:15", time_zone: "Europe/Berlin" },
        'Change when the routine "Harbour tide" runs: Mondays and Fridays at 7:15 AM Berlin',
      ],
      [
        "change_routine_message",
        { message: "Check the wind too." },
        'Change the message of the routine "Harbour tide": Check the wind too.',
      ],
    ] as const;
    for (const [tool, input, prompt] of cases) {
      for (const answer of ["decline", "allow_once"]) {
        const before = [e.checkIn(id), e.lines()] as const;
        let done = false;
        const up = until(e.record, (event) => event.kind === "request.changed");
        const called = e.call(tool, { routine_id: id, ...input }).finally(() => (done = true));
        await up;
        const [request] = open();
        expect(request, tool).toMatchObject({ kind: "approval", prompt });
        await new Promise((resolve) => setImmediate(resolve));
        expect(done, tool).toBe(false);
        expect([e.checkIn(id), e.lines()], tool).toEqual(before);
        const { turnId, id: requestId } = request!;
        e.commit("request.answer", { turnId, requestId, answer: { optionId: answer } });
        const result = await called;
        if (answer === "decline") {
          expect(result, tool).toEqual({ text: DECLINED, error: true });
          expect([e.checkIn(id), e.lines()], tool).toEqual(before);
        } else {
          expect(result, tool).toMatchObject({ error: false });
          expect(e.lines(), tool).toHaveLength(before[1].length + 1);
        }
      }
    }
    // Listing, pausing and removing put up no card.
    for (const tool of ["list_routines", "pause_routine", "remove_routine"]) {
      const input = tool === "list_routines" ? {} : { routine_id: id };
      expect(await e.call(tool, input), tool).toMatchObject({ error: false });
    }
    expect(open()).toEqual([]);
    expect(e.checkIn(id)).toBeUndefined();
  });

  it("#4118: a card names only the bot's own routine", async () => {
    const e = await engine({ permissions: "ask" });
    const theirs = e.routine({ name: "Bo's own" }, "bo");
    // Another's is refused with no card, as the change would be (#4168), and so is an id that is no
    // text.
    for (const routine_id of [theirs, "nowhere"]) {
      expect(await e.call("resume_routine", { routine_id })).toEqual({
        text: NOT_YOUR_ROUTINE,
        error: true,
      });
    }
    expect(await e.call("resume_routine", { routine_id: 4 })).toEqual({
      text: expect.stringContaining("Invalid arguments for tool resume_routine"),
      error: true,
    });
    expect(e.record.snapshot(e.taskId).requests).toEqual([]);
  });

  it("#4118: Undo of a change is refused once the person changed the routine since", async () => {
    const e = await engine();
    const id = e.routine();
    await e.call("change_routine_message", { routine_id: id, message: "New words." });
    e.commit("checkin.update", { checkInId: id, name: "Tides" });
    expect(e.undo(e.lines()[0]!.id)).toBe(NOTHING_TO_UNDO);
    expect(e.checkIn(id)?.text).toBe("New words.");
    expect(e.lines()[0]?.line).toMatchObject({ undone: false });
  });

  it("#4118: remove_routine deletes as Delete does, and Undo puts it back exactly, with its runs, within the hour", async () => {
    const e = await engine();
    const id = e.routine();
    // The run's turn has begun before anything is read.
    const began = until(
      e.record,
      (event) => event.kind === "turn.began" && event.taskId !== e.taskId,
    );
    expect(e.commit("checkin.run", { checkInId: id }).receipt.status).toBe("accepted");
    await began;
    const before = e.checkIn(id);
    const runs = () => e.record.readers()["checkin.runs"]!({ checkInId: id });
    const ran = runs();
    const answer = await e.call("remove_routine", { routine_id: id });
    expect(answer).toEqual({
      text:
        'Removed the routine "Morning tide". Read back: it is no longer listed. The person can ' +
        "put it back with Undo on the line in this task until 2026-12-21 13:00 (UTC).",
      error: false,
    });
    expect(e.checkIn(id)).toBeUndefined();
    expect(e.record.view((state) => state.removedCheckIn(id))).toBeDefined();
    const [said] = e.lines();
    expect(said?.text).toBe('Ada removed the routine "Morning tide".');
    expect(said?.line).toMatchObject({ change: "removed", until: NOON + HOUR, undone: false });

    // Put back as it was: the same routine, its runs and its next run, all but the change it is.
    e.clock.jump(10 * 60_000);
    expect(e.undo(said!.id)).toBe("undone");
    const { changeId: _was, ...kept } = before!;
    const { changeId: _now, ...back } = e.checkIn(id)!;
    expect(back).toEqual(kept);
    expect(runs()).toEqual(ran);
    expect(e.lines()[0]?.line).toMatchObject({ undone: true });
  });

  it("#4118: a removed routine can't be put back from its line past the hour", async () => {
    const e = await engine();
    const id = e.routine();
    await e.call("remove_routine", { routine_id: id });
    e.clock.jump(HOUR);
    expect(e.undo(e.lines()[0]!.id)).toBe("That routine can't be put back.");
    expect(e.checkIn(id)).toBeUndefined();
  });

  it("#4118: the tools refuse a routine that isn't the bot's own, or doesn't exist, and change nothing", async () => {
    const e = await engine();
    const bos = e.routine({ name: "Bo's own" }, "bo");
    const tried = [
      ["pause_routine", {}],
      ["resume_routine", {}],
      ["change_routine_message", { message: "Mine now." }],
      ["change_routine_schedule", { days: ["monday"], time: "09:00", time_zone: "UTC" }],
      ["remove_routine", {}],
    ] as const;
    for (const routine_id of [bos, "no-such-routine"]) {
      for (const [tool, args] of tried) {
        expect(await e.call(tool, { routine_id, ...args }), tool).toEqual({
          text: NOT_YOUR_ROUTINE,
          error: true,
        });
      }
    }
    expect(e.checkIn(bos)).toMatchObject({ enabled: true, text: expect.any(String) });
    expect(e.lines()).toEqual([]);
  });

  it("#4118: no app sends a bot's own change, and a line's Undo needs the manage scope", async () => {
    const e = await engine();
    const id = e.routine();
    expect(COMMAND_SCOPES["checkin.bot.change"]).toBeUndefined();
    expect(COMMAND_SCOPES["checkin.line.undo"]).toBe("manage");
    const peer = await owner(e.port);
    const payload = { botId: "ada", taskId: e.taskId, checkInId: id, change: "removed" };
    peer.send({ t: "command", id: "sock-change", kind: "checkin.bot.change", payload });
    expect(await peer.next()).toMatchObject({ ok: false, reason: "unknown command" });
    expect(e.checkIn(id)).toBeDefined();
    expect(e.lines()).toEqual([]);
  });

  it("#4118: a line's Undo is refused for any other message", async () => {
    const e = await engine();
    const first = e.record.snapshot(e.taskId).messages[0]!;
    expect(e.undo(first.id)).toBe("That line can't be undone.");
    expect(e.undo("no-such-message")).toBe("That line can't be undone.");
  });

  it("#4118: tells the bot in its rules to change its own routines itself and to say what the tool read back", () => {
    expect(TOOLS_RULES).toContain(
      "when the person asks for a change to a routine of yours, make it yourself rather than " +
        "sending them to Routines.",
    );
    expect(TOOLS_RULES).toContain(
      "after one, say what the tool read back: when the routine runs next, or that it is paused.",
    );
  });
});

/** Monday 21 December 2026, 13:00 in Berlin: when NOON is there. */
const BERLIN_1300 = "2026-12-21 13:00 (Europe/Berlin)";
const BRIEF = {
  purpose: "brief",
  reads: [{ kind: "tasks" }],
  deliver: { chat: true, phone: false },
  target: "one-task",
};

const NOT_AN_AFTER = {
  text:
    "after is the next that list_routines gave you, and works for a day. Leave it out to list them " +
    "from the start.",
  error: true,
};

/** A character with nine marks on it: one character of a name or a message, ten units long. */
const marked = (base: string) => `${base}${"\u0301".repeat(9)}`;

type Engine = Awaited<ReturnType<typeof engine>>;

/** The task of the next turn to begin outside Ada's first task once `act` is done. */
async function nextTask(e: Engine, act: () => unknown) {
  const began = until(
    e.record,
    (event) => event.kind === "turn.began" && event.taskId !== e.taskId,
  );
  await act();
  return String((await began).taskId);
}

/** Runs `id` now, as Run now does, and gives the task its run's turn began in. */
const runNow = (e: Engine, id: string) =>
  nextTask(e, () =>
    expect(e.commit("checkin.run", { checkInId: id }).receipt.status).toBe("accepted"),
  );

describe("a bot's changes to its routines, said clearly (#4168)", () => {
  it("#4168: Undo of a removal refused for the bot's full tenth place says to delete one, keeps its kind, and works once one is deleted", async () => {
    const e = await engine();
    // Ten routines Ada scheduled itself, the most it may hold.
    const made = Array.from({ length: 10 }, (_, n) =>
      String(
        e.commit("checkin.schedule", {
          botId: "ada",
          taskId: e.taskId,
          text: `Check gauge ${n}.`,
          schedule: DAILY_8,
          target: "one-task",
        }).receipt.made[0],
      ),
    );
    await e.call("remove_routine", { routine_id: made[0] });
    // Its tenth place filled again, by one it set up since.
    e.commit("checkin.schedule", {
      botId: "ada",
      taskId: e.taskId,
      text: "Check the new gauge.",
      schedule: DAILY_8,
      target: "one-task",
    });
    const removal = e.lines().find((line) => line.line.change === "removed")!;
    const refused = e.commit("checkin.line.undo", { messageId: removal.id }).receipt;
    expect(refused).toMatchObject({
      status: "refused",
      error:
        "Ada has already set up 10 routines, the most it can. Delete one of them, and Undo works " +
        "again. A removed routine can be put back for an hour.",
      refusedKind: "undo-blocked",
    });
    expect(e.checkIn(made[0]!)).toBeUndefined();

    // Once the person deletes one of them, Undo puts the routine back.
    e.commit("checkin.remove", { checkInId: made[1] });
    expect(e.undo(removal.id)).toBe("undone");
    expect(e.checkIn(made[0]!)).toMatchObject({ text: "Check gauge 0." });
  });

  it("#4168: Undo of a brief's removal refused for a new brief in its chat names that one, and works once it is deleted", async () => {
    const e = await engine();
    const brief = e.routine({ ...BRIEF, name: "Weekday brief", taskId: e.taskId });
    await e.call("remove_routine", { routine_id: brief });
    const other = e.routine({ ...BRIEF, name: "Evening brief", taskId: e.taskId });
    const [removal] = e.lines();
    const refused = e.commit("checkin.line.undo", { messageId: removal!.id }).receipt;
    expect(refused).toMatchObject({
      status: "refused",
      error:
        "The chat its briefs go to has another brief routine now, “Evening brief”. Delete that " +
        "one, and Undo works again. A removed routine can be put back for an hour.",
      refusedKind: "undo-blocked",
    });
    // The Routines page's own Undo of a delete keeps its words.
    expect(e.commit("checkin.restore", { checkInId: brief }).receipt).toMatchObject({
      error: "That chat already has a brief routine.",
      refusedKind: null,
    });

    e.commit("checkin.remove", { checkInId: other });
    expect(e.undo(removal!.id)).toBe("undone");
    expect(e.checkIn(brief)).toMatchObject({ name: "Weekday brief", taskId: e.taskId });
  });

  it("#4168: with the bot's places full and another brief in the chat, Undo names the brief only when deleting it alone lets it work", async () => {
    for (const byBot of [true, false]) {
      const e = await engine();
      /** One Ada scheduled itself, to this chat, which the person made a brief when `brief`. */
      const scheduled = (text: string, brief = false) => {
        const { receipt } = e.commit("checkin.schedule", {
          botId: "ada",
          taskId: e.taskId,
          text,
          schedule: DAILY_8,
          target: "one-task",
          name: text,
        });
        const id = String(receipt.made[0]);
        if (brief) {
          const { purpose, reads, deliver } = BRIEF;
          const made = e.commit("checkin.update", { checkInId: id, purpose, reads, deliver });
          expect(made.receipt).toMatchObject({ status: "accepted" });
        }
        return id;
      };
      const first = scheduled("Morning brief", true);
      for (let n = 1; n < 10; n++) scheduled(`Gauge ${n}`);
      await e.call("remove_routine", { routine_id: first });
      const removal = e.lines().find((line) => line.line.change === "removed")!;
      // Its place filled again, and its chat with another brief: Ada's own, or the person's.
      const other = byBot
        ? scheduled("Evening brief", true)
        : (scheduled("Gauge 10"), e.routine({ ...BRIEF, name: "Evening brief", taskId: e.taskId }));
      const undo = () => e.commit("checkin.line.undo", { messageId: removal.id }).receipt;
      if (byBot) {
        expect(undo()).toMatchObject({
          error:
            "The chat its briefs go to has another brief routine now, “Evening brief”. Delete " +
            "that one, and Undo works again. A removed routine can be put back for an hour.",
          refusedKind: "undo-blocked",
        });
        e.commit("checkin.remove", { checkInId: other });
        expect(e.undo(removal.id)).toBe("undone");
      } else {
        // Two deletions, not one: main's words, with nothing to delete named, and no Undo kept.
        expect(undo()).toMatchObject({
          error: "Ada has already set up 10 routines, the most it can.",
          refusedKind: null,
        });
      }
      // The Routines page keeps its order and words.
      if (!byBot) {
        expect(e.commit("checkin.restore", { checkInId: first }).receipt).toMatchObject({
          error: "Ada has already set up 10 routines, the most it can.",
          refusedKind: null,
        });
      }
    }
  });

  it("#4168: past the hour, Undo of a removal says only that it can't be put back, whatever is in its way", async () => {
    const e = await engine();
    const brief = e.routine({ ...BRIEF, name: "Weekday brief", taskId: e.taskId });
    await e.call("remove_routine", { routine_id: brief });
    e.routine({ ...BRIEF, name: "Evening brief", taskId: e.taskId });
    e.clock.jump(HOUR);
    const refused = e.commit("checkin.line.undo", { messageId: e.lines()[0]!.id }).receipt;
    expect(refused).toMatchObject({
      error: "That routine can't be put back.",
      refusedKind: null,
    });
  });

  it("#4168: a change of schedule that changes its kind says so in its line: from once, a set interval or a custom schedule to set days", async () => {
    const e = await engine();
    const cases = [
      ["Once", { kind: "once", at: NOON + 2 * HOUR }, "once"],
      ["Interval", { kind: "every", ms: 30 * 60_000, anchor: NOON }, "at a set interval"],
      [
        "Custom",
        { kind: "cron", expression: "*/30 9-17 * * 1-5", timeZone: "Europe/Berlin" },
        "on a custom schedule",
      ],
    ] as const;
    const from = { once: "once", every: "every", cron: "cron" } as const;
    for (const [name, schedule, words] of cases) {
      const id = e.routine({ name, schedule });
      const answer = await e.call("change_routine_schedule", {
        routine_id: id,
        days: ["monday", "wednesday"],
        time: "09:15",
        time_zone: "Europe/Berlin",
      });
      expect(answer.error, name).toBe(false);
      const said = e.lines().at(-1)!;
      expect(said.text).toBe(
        `Ada changed when the routine "${name}" runs: now on set days each week, instead of ${words}.`,
      );
      expect(said.line).toMatchObject({
        change: "schedule",
        kinds: { from: from[schedule.kind], to: "days" },
      });
    }
    // Undo puts back the kind it had: the one-off runs once, at its time.
    expect(e.undo(e.lines()[0]!.id)).toBe("undone");
    expect(e.checkIn(e.lines()[0]!.line.checkInId)?.schedule).toEqual({
      kind: "once",
      at: NOON + 2 * HOUR,
    });
  });

  it("#4168: a change of times within one kind keeps today's words, with no kinds on its line", async () => {
    const e = await engine();
    const id = e.routine();
    await e.call("change_routine_schedule", {
      routine_id: id,
      days: ["saturday", "sunday"],
      time: "10:00",
      time_zone: "Europe/London",
    });
    const [said] = e.lines();
    expect(said?.text).toBe('Ada changed when the routine "Morning tide" runs.');
    expect(said?.line).not.toHaveProperty("kinds");
  });

  it("#4168: list_routines gives whole entries only, says how many it left out, and lists the rest after the id it gives", async () => {
    const e = await engine();
    // Each name and message long enough to be cut, so not all ninety fit under the result limit,
    // and the rest do.
    const ids = Array.from({ length: 90 }, (_, n) => {
      e.clock.jump(1000);
      return e.routine({
        name: `Gauge ${n} ${marked("g").repeat(60)}`,
        text: marked("a").repeat(200),
      });
    });
    const first = await e.call("list_routines", {});
    expect(first.error).toBe(false);
    expect(first.text.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_CHARS);
    const page = JSON.parse(first.text) as {
      routines: { id: string }[];
      left_out: number;
      next: string | null;
    };
    const given = page.routines.map((each) => each.id);
    expect(given.length).toBeGreaterThan(0);
    expect(given.length).toBeLessThan(ids.length);
    expect(given).toEqual(ids.slice(0, given.length));
    expect(page.left_out).toBe(ids.length - given.length);

    // The rest, after the last one given, even once that one is removed.
    e.commit("checkin.remove", { checkInId: given.at(-1) });
    const rest = JSON.parse((await e.call("list_routines", { after: page.next })).text);
    expect(rest.routines.map((each: { id: string }) => each.id)).toEqual(ids.slice(given.length));
    expect(rest).toMatchObject({ left_out: 0, next: null });

    // Only what a call returned as next.
    for (const after of [ids[0], "nowhere", `0.${Number.MAX_SAFE_INTEGER}.${ids[0]}`]) {
      expect(await e.call("list_routines", { after })).toEqual(NOT_AN_AFTER);
    }
  });

  it("#4168: one routine at its longest is listed whole, its name and the start of its message cut with an ellipsis", async () => {
    const e = await engine();
    const id = e.routine({
      name: marked("e").repeat(80),
      text: marked("a").repeat(400),
      schedule: {
        kind: "cron",
        expression: "0,15,30,45 0-23 1-31 1-12 0-6",
        timeZone: "America/Argentina/Buenos_Aires",
      },
    });
    const listed = await e.call("list_routines", {});
    expect(listed.error).toBe(false);
    const [entry] = JSON.parse(listed.text).routines as {
      id: string;
      name: string;
      message: string;
    }[];
    expect(entry?.id).toBe(id);
    for (const text of [entry!.name, entry!.message]) {
      expect(text.length).toBeLessThanOrEqual(500);
      expect(text.endsWith("…")).toBe(true);
    }
    // The longest an entry can be: three cut texts at six JSON characters a unit, and the rest.
    expect(JSON.stringify(entry).length).toBeLessThan(9400);
  });

  it("#4168: a person's routine its own run reschedules keeps the ten-minute minimum, and the person still sets it to run every minute", async () => {
    const e = await engine();
    const daily = { ...DAILY_8, expression: "1 13 * * *" };
    const id = e.routine({ schedule: daily });
    const slot = NOON + 60_000;
    e.clock.jump(61_000);
    const run = await nextTask(e, () => e.commit("checkin.fire", { checkInId: id, slot }));
    const fromRun = await e.callIn(run);
    const at = (time: string) => ({
      routine_id: id,
      days: ["monday"],
      time,
      time_zone: "Europe/Berlin",
    });
    expect(await fromRun("change_routine_schedule", at("13:05"), true)).toEqual({
      advice:
        "End your reply with [Open in Routines](clawtrate-setting:routine/" +
        e.record.engineId +
        "/ada/" +
        id +
        ")",
      text:
        'That would run "Morning tide" at 2026-12-21 13:05 (Europe/Berlin), less than 10 minutes ' +
        "after its last planned run at 2026-12-21 13:01 (Europe/Berlin). A routine you change " +
        "runs no sooner than 10 minutes after its last planned run. The person can set a sooner " +
        "time on the Routines page.",
      error: true,
    });
    expect(e.checkIn(id)?.schedule).toEqual(daily);
    expect(e.lines()).toEqual([]);
    // From any task of the bot's, the same.
    expect((await e.call("change_routine_schedule", at("13:10"))).error).toBe(true);
    expect((await fromRun("change_routine_schedule", at("13:11"))).error).toBe(false);
    expect(e.checkIn(id)?.nextRunAt).toBe(slot + 10 * 60_000);

    // The person's own setting is not held to it: every minute, from now.
    const every = { kind: "every", ms: 60_000, anchor: NOON };
    expect(e.commit("checkin.update", { checkInId: id, schedule: every }).receipt.status).toBe(
      "accepted",
    );
    expect(e.checkIn(id)).toMatchObject({ schedule: every, nextRunAt: slot + 60_000 });
  });

  it("#7981: a bot’s routine needs ten minutes across midnight only on consecutive dates", async () => {
    const e = await engine();
    await e.call("schedule_check_in", {
      text: "Look.",
      every_minutes: 10,
      new_task_each_time: true,
    });
    const [made] = JSON.parse((await e.call("list_routines", {})).text).routines as {
      id: string;
    }[];
    const change = (expression: string) =>
      e.commit("checkin.update", {
        checkInId: made!.id,
        schedule: { kind: "cron", expression, timeZone: "UTC" },
      }).receipt;
    expect(change("0,59 0,23 * * 1").status).toBe("accepted");
    expect(e.checkIn(made!.id)?.nextRunAt).toBe(NOON + 11 * HOUR);
    expect(change("0,59 0,23 1 * *").status).toBe("accepted");
    for (const expression of [
      "0,59 0,23 * * *",
      "0,59 0,23 * * SAT,SUN",
      "0,59 0,23 1,31 * *",
      "0,59 0,1 * * 1",
    ]) {
      expect(change(expression).error).toContain("at least 10 minutes");
    }
  });

  it("#7427: changing a bot's routine refuses a time it would skip and keeps the saved routine", async () => {
    const e = await engine();
    await e.call("schedule_check_in", {
      text: "Look.",
      every_minutes: 10,
      new_task_each_time: true,
    });
    const [made] = JSON.parse((await e.call("list_routines", {})).text).routines as {
      id: string;
    }[];
    const id = made!.id;
    const slot = NOON + 10 * 60_000;
    // Scheduled at 12:10, started two seconds later. The ten minutes count from 12:10.
    e.clock.jump(10 * 60_000 + 2_000);
    await nextTask(e, () => e.commit("checkin.fire", { checkInId: id, slot }));
    const saved = e.checkIn(id);
    expect(saved).toMatchObject({ madeBy: "bot", lastStatus: "sent" });
    const advice = await e.call("change_routine_schedule", {
      routine_id: id,
      days: ["monday"],
      time: "12:15",
      time_zone: "UTC",
    });
    expect(advice.error).toBe(true);
    expect(advice.text).toContain("less than 10 minutes");
    expect(advice.text).not.toContain("The person can set a sooner time");

    const change = (schedule: Frame) =>
      e.commit("checkin.update", { checkInId: id, name: "New name", schedule }).receipt;
    for (const schedule of [
      { kind: "once", at: slot + 9 * 60_000 },
      { kind: "cron", expression: "15 12 * * *", timeZone: "UTC" },
      // Even with the first run far enough away, the repeats would be too close together.
      { kind: "every", ms: 5 * 60_000, anchor: slot + HOUR },
      { kind: "cron", expression: "0,5 14 * * *", timeZone: "UTC" },
    ]) {
      expect(change(schedule).error).toBe(
        "A bot made this routine. Leave at least 10 minutes between scheduled runs.",
      );
      expect(e.checkIn(id)).toEqual(saved);
    }
    const at = slot + 10 * 60_000;
    expect(change({ kind: "once", at }).status).toBe("accepted");
    expect(e.checkIn(id)).toMatchObject({ name: "New name", nextRunAt: at });
  });

  it("#4168: a check-in the bot schedules in a routine's run first runs no sooner than ten minutes after that run", async () => {
    const e = await engine();
    const run = await runNow(e, e.routine());
    const fromRun = await e.callIn(run);
    const sooner = { text: "Again.", at: "2026-12-21T12:01:00Z" };
    expect(await fromRun("schedule_check_in", sooner)).toEqual({
      text:
        "That would run it first at 2026-12-21 12:01 (UTC), less than 10 minutes after the run " +
        'of "Morning tide" that started this turn, at 2026-12-21 12:00 (UTC). A check-in you ' +
        "schedule in a routine's run runs no sooner than 10 minutes after that run.",
      error: true,
    });
    const later = { text: "Again.", at: "2026-12-21T12:10:00Z" };
    expect((await fromRun("schedule_check_in", later)).error).toBe(false);
    // In a turn the person started, the bot's own first run may be sooner.
    const soon = { text: "Soon.", at: "2026-12-21T12:01:00Z" };
    expect((await e.call("schedule_check_in", soon)).error).toBe(false);
  });
});

describe("how a routine's last run went (#9409)", () => {
  const listed = async (e: Engine) =>
    JSON.parse((await e.call("list_routines", {})).text).routines[0].last_run;

  it("#9409: list_routines tells a run that is still going or was stopped from one that finished", async () => {
    const e = await engine();
    const id = e.routine();
    const ended = (taskId: string) =>
      until(e.record, (event) => event.kind === "turn.ended" && event.taskId === taskId);
    const first = await runNow(e, id);
    expect(await listed(e)).toMatchObject({ state: "sent", run: "running" });
    const finished = ended(first);
    e.letGo(1);
    await finished;
    expect(await listed(e)).toMatchObject({ state: "sent", run: "finished" });
    const second = await runNow(e, id);
    const stopped = ended(second);
    e.commit("turn.stop", { turnId: e.record.snapshot(second).turns[0]!.id });
    await stopped;
    expect(await listed(e)).toMatchObject({ state: "sent", run: "stopped" });
  });
});

describe("a bot's routines over weeks", () => {
  /** Has the bot schedule a one-time reminder ten minutes on, runs it then, and gives its id. */
  const reminder = async (e: Awaited<ReturnType<typeof engine>>, text: string) => {
    const at = e.clock.now() + 10 * 60_000;
    const { text: said } = await e.call("schedule_check_in", {
      text,
      at: new Date(at).toISOString(),
    });
    const id = /^Scheduled the check-in (\S+)\./.exec(said)?.[1] ?? said;
    e.clock.jump(10 * 60_000);
    e.commit("checkin.fire", { checkInId: id, slot: at });
    expect(e.checkIn(id)).toMatchObject({ enabled: false, lastStatus: "sent" });
    return id;
  };

  it("#9522: a bot with ten routines of its own asks which to remove, and removing it makes room", async () => {
    const e = await engine();
    const hourly = { text: "Look at the tides.", every_minutes: 60 };
    for (let n = 1; n <= 10; n++)
      expect((await e.call("schedule_check_in", { ...hourly, name: `Look ${n}` })).error).toBe(
        false,
      );
    const full = await e.call("schedule_check_in", hourly);
    expect(full).toMatchObject({ error: true, text: expect.stringContaining("which of them") });
    expect(full.text).not.toContain("check-in");
    const { routines } = JSON.parse((await e.call("list_routines", {})).text) as {
      routines: { id: string }[];
    };
    const removed = await e.call("remove_routine", { routine_id: routines[0]!.id });
    expect(removed.error).toBe(false);
    expect((await e.call("schedule_check_in", hourly)).error).toBe(false);
  });

  it("#9522: asked for a routine every 5 minutes, a bot says who can make one and what it can do itself", async () => {
    const e = await engine();
    const often = { text: "Look at the tides.", every_minutes: 5 };
    expect(await e.call("schedule_check_in", often)).toEqual({
      text:
        "You can't set up a routine that runs more often than every 10 minutes. The person can make " +
        "one on the Routines page that runs every 5, or you can set up one for every 10.",
      error: true,
    });
    expect((await e.call("schedule_check_in", { ...often, every_minutes: 10 })).error).toBe(false);
  });

  it("#9522: a bot knows before it asks anything that the person can make a routine for every 5 minutes, and where", () => {
    const { description } = TOOLS.find(({ name }) => name === "schedule_check_in")!;
    expect(description).toContain(
      "none runs more often than every 10 minutes: for one more often, say that the person can make " +
        "it on the Routines page.",
    );
  });

  it("#8839: reminders that already ran don't use up the ten routines a bot may hold, and it reads them as finished", async () => {
    const e = await engine();
    for (let n = 1; n <= 10; n++) await reminder(e, `Reminder ${n}.`);
    const weekly = { text: "Weekly report.", cron: "0 8 * * 1", time_zone: "UTC" };
    for (let n = 1; n <= 10; n++) {
      const { text } = await e.call("schedule_check_in", { ...weekly, name: `Report ${n}` });
      expect(text).toMatch(/^Scheduled the check-in/);
    }
    expect((await e.call("schedule_check_in", weekly)).text).toBe(
      "You already have 10 routines you set up, the most you can have. Ask the person which of them " +
        "to remove: you can remove it for them.",
    );
    const { routines } = JSON.parse((await e.call("list_routines", {})).text) as {
      routines: { id: string; state: string }[];
    };
    expect(routines.map(({ state }) => state)).toEqual([
      ...Array<string>(10).fill("finished"),
      ...Array<string>(10).fill("on"),
    ]);
    // Full of routines that still run, a finished one deleted by mistake can be put back all the same.
    const { id } = routines[0]!;
    const removed = e.commit("checkin.remove", { checkInId: id }).receipt;
    expect(removed.status).toBe("accepted");
    expect(e.commit("checkin.restore", { checkInId: id }).receipt.error).toBeNull();
    // Given a new time it would run again, so that needs a free place.
    const again = { routine_id: id, days: ["monday"], time: "08:00", time_zone: "UTC" };
    expect((await e.call("change_routine_schedule", again)).text).toMatch(/^You already have 10 /);
    // One that is only paused still holds its place.
    e.commit("checkin.disable", { checkInId: routines.at(-1)!.id });
    expect((await e.call("schedule_check_in", weekly)).error).toBe(true);
  });

  it("#8841: a bot is told the next runs of a cron schedule that isn't a time on days of the week, by their weekdays", async () => {
    const e = await engine();
    const said = async (cron: string) =>
      (await e.call("schedule_check_in", { text: "Report.", cron, time_zone: "Europe/Berlin" }))
        .text;
    // Meant as the first Monday of each month, it runs on every Monday and on days 1 to 7.
    expect(await said("0 9 1-7 * 1")).toContain(
      "Its first run is at 2026-12-28 09:00 (Europe/Berlin). It runs Monday 2026-12-28 09:00, " +
        "Friday 2027-01-01 09:00, Saturday 2027-01-02 09:00, Sunday 2027-01-03 09:00, " +
        "Monday 2027-01-04 09:00, Tuesday 2027-01-05 09:00 and so on. If that isn't what was " +
        "asked for, remove it and schedule it again.",
    );
    expect(await said("0 9 * * 5#L")).toContain(
      "It runs Friday 2026-12-25 09:00, Friday 2027-01-29 09:00, Friday 2027-02-26 09:00, " +
        "Friday 2027-03-26 09:00, Friday 2027-04-30 09:00, Friday 2027-05-28 09:00 and so on.",
    );
    expect(await said("0 9 * * 1#1,1#3")).toContain(
      "It runs Monday 2027-01-04 09:00, Monday 2027-01-18 09:00, Monday 2027-02-01 09:00, ",
    );
    // A time on days of the week can't be misread so.
    expect(await said("0 9 * * 1-5")).toMatch(/Its first run is at 2026-12-22 09:00 \(\S+\)\.\n/);
  });
});

describe("a bot's changes to its routines, with nothing missed (#4242)", () => {
  /** What a bot reads when its check-in is too soon after `run`, which led to the turn it is in. */
  const tooSoonAfter = (run: string) => ({
    text:
      `That would run it first at 2026-12-21 12:01 (UTC), less than 10 minutes after ${run} that ` +
      "led to this turn, at 2026-12-21 12:00 (UTC). A check-in you schedule in work a routine's " +
      "run led to runs no sooner than 10 minutes after that run.",
    error: true,
  });
  const soon = { text: "Again.", at: "2026-12-21T12:01:00Z" };
  const later = { text: "Again.", at: "2026-12-21T12:10:00Z" };

  it("#4242: a check-in scheduled in a task a routine's run started keeps the ten-minute minimum, until the person writes there", async () => {
    const e = await engine();
    const fromRun = await e.callIn(await runNow(e, e.routine()));
    const started = await nextTask(e, () =>
      fromRun("start_task", { message: "Look again.", handoff: "background" }),
    );
    const there = await e.callIn(started);
    expect(await there("schedule_check_in", soon)).toEqual(
      tooSoonAfter('the run of "Morning tide"'),
    );
    expect((await there("schedule_check_in", later)).error).toBe(false);
    // The person's own message in that task starts work of theirs, not the routine's.
    e.letGo(2);
    await nextTask(e, () => e.commit("message.send", { taskId: started, text: "Once more" }));
    const asked = await e.callIn(started);
    expect((await asked("schedule_check_in", soon)).error).toBe(false);
  });

  /** Sends the person's message to the turn running in `taskId`, until its agent is given it. */
  const speak = async (e: Engine, taskId: string) => {
    const given = until(
      e.record,
      (event) => event.kind === "message.handed" && event.taskId === taskId,
    );
    e.commit("message.send", { taskId, text: "Remind me in a minute." });
    await given;
  };

  it("#4242: once the person writes in a turn as it runs, a time it sets may be sooner, in a routine's run and in a task the run started", async () => {
    const e = await engine({ canSteer: true });
    const run = await runNow(e, e.routine());
    const fromRun = await e.callIn(run);
    const started = await nextTask(e, () =>
      fromRun("start_task", { message: "Look again.", handoff: "background" }),
    );
    const there = await e.callIn(started);
    const refused = tooSoonAfter('the run of "Morning tide"');
    expect(await there("schedule_check_in", soon)).toEqual(refused);
    await speak(e, started);
    // It joined the running turn: no other began.
    expect(e.record.snapshot(started).turns).toHaveLength(1);
    expect((await there("schedule_check_in", soon)).error).toBe(false);
    // The run itself is still the routine's, until the person writes there too.
    expect((await fromRun("schedule_check_in", soon)).error).toBe(true);
    await speak(e, run);
    expect((await fromRun("schedule_check_in", soon)).error).toBe(false);
  });

  it("#4242: once the person answers a turn's question, a time it sets may be sooner", async () => {
    const question = { type: "ask", id: "q1", kind: "question", prompt: "When?" } as const;
    const e = await engine({ asks: [question] });
    const fromRun = await e.callIn(await runNow(e, e.routine()));
    const started = await nextTask(e, () =>
      fromRun("start_task", { message: "Look again.", handoff: "background" }),
    );
    const there = await e.callIn(started);
    const open = () => e.record.view((state) => state.openRequests(started))[0];
    if (open() === undefined) await until(e.record, () => open() !== undefined);
    // Asked and not answered, it is still the routine's work.
    expect((await there("schedule_check_in", soon)).error).toBe(true);
    const { turnId, id: requestId } = open()!;
    const answer = { text: "In a minute." };
    const answered = e.commit("request.answer", { turnId, requestId, answer });
    expect(answered.receipt.error).toBeNull();
    expect((await there("schedule_check_in", soon)).error).toBe(false);
  });

  it("#4242: the ten minutes count from the start of the run's minute, as the bot is told it, and the run set for then is made", async () => {
    const e = await engine();
    // The scheduler looks every few seconds, so a run is a little late.
    e.clock.jump(3000);
    const other = e.routine({ name: "Evening tide" });
    const id = e.routine();
    const fromRun = await e.callIn(await runNow(e, id));
    const at = (routine_id: string, time: string) => ({
      routine_id,
      days: ["monday"],
      time,
      time_zone: "Europe/Berlin",
    });
    for (const each of [id, other]) {
      expect((await fromRun("change_routine_schedule", at(each, "13:09"))).error).toBe(true);
      expect((await fromRun("change_routine_schedule", at(each, "13:10"))).error).toBe(false);
    }
    const early = { ...later, at: "2026-12-21T12:09:59Z" };
    expect((await fromRun("schedule_check_in", early)).error).toBe(true);
    expect((await fromRun("schedule_check_in", later)).error).toBe(false);

    // One the bot made is held to the minimum again as it fires.
    const own = await engine();
    await own.call("schedule_check_in", {
      text: "Look.",
      every_minutes: 30,
      new_task_each_time: true,
    });
    const [made] = JSON.parse((await own.call("list_routines", {})).text).routines as {
      id: string;
    }[];
    own.clock.jump(3000);
    const run = await runNow(own, made!.id);
    const ended = until(own.record, (event) => event.kind === "turn.ended" && event.taskId === run);
    own.letGo(1);
    await ended;
    const slot = NOON + 10 * 60_000;
    expect((await own.call("change_routine_schedule", at(made!.id, "13:10"))).error).toBe(false);
    expect(own.checkIn(made!.id)?.nextRunAt).toBe(slot);
    own.clock.jump(slot - own.clock.now());
    own.commit("checkin.fire", { checkInId: made!.id, slot });
    expect(own.checkIn(made!.id)?.lastStatus).toBe("sent");
  });

  it("#4242: a check-in another bot schedules for a routine's run keeps the minimum, and so does the turn its reply starts", async () => {
    const e = await engine();
    const run = await runNow(e, e.routine());
    const fromRun = await e.callIn(run);
    const bos = await nextTask(e, () =>
      fromRun("message_bot", { bot: "Bo", message: "Remind us both in a minute." }),
    );
    const bo = await e.callIn(bos);
    // Ada's routine is not named to Bo.
    expect(await bo("schedule_check_in", soon)).toEqual(tooSoonAfter("a routine's run"));
    expect((await bo("schedule_check_in", later)).error).toBe(false);
    // Bo's reply comes back to the run's task once the run is over, and starts a turn there.
    const back = await nextTask(e, () => {
      e.letGo(2);
      e.letGo(1);
    });
    expect(back).toBe(run);
    const answering = await e.callIn(run);
    expect(await answering("schedule_check_in", soon)).toEqual(
      tooSoonAfter('the run of "Morning tide"'),
    );
  });

  it("#4242: a routine's run can't move another routine to run within ten minutes of it, so two can't move each other on and on", async () => {
    const e = await engine();
    const other = e.routine({ name: "Evening tide" });
    const fromRun = await e.callIn(await runNow(e, e.routine()));
    const at = (time: string) => ({
      routine_id: other,
      days: ["monday"],
      time,
      time_zone: "Europe/Berlin",
    });
    expect(await fromRun("change_routine_schedule", at("13:05"), true)).toEqual({
      advice:
        "End your reply with [Open in Routines](clawtrate-setting:routine/" +
        e.record.engineId +
        "/ada/" +
        other +
        ")",
      text:
        'That would run "Evening tide" at 2026-12-21 13:05 (Europe/Berlin), less than 10 minutes ' +
        `after the run of "Morning tide" that started this turn, at ${BERLIN_1300}. A routine you ` +
        "change in a routine's run runs no sooner than 10 minutes after that run. The person can " +
        "set a sooner time on the Routines page.",
      error: true,
    });
    expect(e.checkIn(other)?.schedule).toEqual(DAILY_8);
    expect((await fromRun("change_routine_schedule", at("13:10"))).error).toBe(false);
    // In a turn the person started, it may be sooner.
    expect((await e.call("change_routine_schedule", at("13:05"))).error).toBe(false);
  });

  it("#4242: pausing and resuming a person's routine is allowed in its own run, and it runs only at the times the person set", async () => {
    const e = await engine();
    const every = { kind: "every", ms: 60_000, anchor: NOON };
    const id = e.routine({ schedule: every });
    const fromRun = await e.callIn(await runNow(e, id));
    const next = e.checkIn(id)?.nextRunAt;
    expect(next).toBe(NOON + 60_000);
    expect((await fromRun("pause_routine", { routine_id: id })).error).toBe(false);
    expect((await fromRun("resume_routine", { routine_id: id })).error).toBe(false);
    expect(e.checkIn(id)).toMatchObject({ enabled: true, schedule: every, nextRunAt: next });
  });

  it("#4242: a routine the bot scheduled, paused and resumed, still never runs within ten minutes of its last planned run", async () => {
    const e = await engine();
    await e.call("schedule_check_in", {
      text: "Look.",
      every_minutes: 10,
      new_task_each_time: true,
    });
    const [made] = JSON.parse((await e.call("list_routines", {})).text).routines as {
      id: string;
    }[];
    const id = made!.id;
    e.clock.jump(5 * 60_000);
    await runNow(e, id);
    await e.call("pause_routine", { routine_id: id });
    expect((await e.call("resume_routine", { routine_id: id })).error).toBe(false);
    const slot = NOON + 10 * 60_000;
    expect(e.checkIn(id)?.nextRunAt).toBe(slot);
    // The person's own run a few minutes before doesn't hold up the planned one, which is late.
    e.clock.jump(9 * 60_000);
    e.commit("checkin.fire", { checkInId: id, slot });
    expect(e.checkIn(id)?.lastStatus).toBe("sent");
    // That one does count: the next comes six minutes after it.
    const next = slot + 10 * 60_000;
    expect(e.checkIn(id)?.nextRunAt).toBe(next);
    e.clock.jump(6 * 60_000);
    e.commit("checkin.fire", { checkInId: id, slot: next });
    expect(e.checkIn(id)).toMatchObject({
      lastStatus: "skipped-too-soon",
      nextRunAt: next + 10 * 60_000,
    });
  });

  /** `count` routines made in one moment, each entry long, by id: the order they are listed in. */
  const many = (e: Engine, count: number) =>
    Array.from({ length: count }, (_, n) =>
      e.routine({
        name: `Gauge ${n} ${marked("g").repeat(60)}`,
        text: marked("a").repeat(200),
      }),
    ).sort();
  const part = async (e: Engine, after?: string) => {
    const answer = await e.call("list_routines", after === undefined ? {} : { after });
    expect(answer.error, answer.text).toBe(false);
    const { routines, next } = JSON.parse(answer.text) as {
      routines: { id: string }[];
      next: string | null;
    };
    return { ids: routines.map((each) => each.id), next };
  };
  /** Every part after `next`, to the last. */
  const restOf = async (e: Engine, next: string | null) => {
    const parts: string[][] = [];
    for (let after = next; after !== null;) {
      const given = await part(e, after);
      expect(given.ids.length).toBeGreaterThan(0);
      parts.push(given.ids);
      after = given.next;
    }
    return parts;
  };

  it("#4242: routines added, deleted and put back between two parts of a list are given in the next, and none is missed", async () => {
    const e = await engine();
    const ids = many(e, 90);
    const [back] = ids;
    e.commit("checkin.remove", { checkInId: back });
    const first = await part(e);
    expect(first.next).not.toBeNull();
    const last = first.ids.at(-1)!;
    const left = ids.filter((id) => id !== back && !first.ids.includes(id));

    // In the same moment as the last one listed, some before it in the list's order.
    const added = many(e, 20);
    expect(added.some((id) => id < last)).toBe(true);
    e.commit("checkin.restore", { checkInId: back });
    e.commit("checkin.remove", { checkInId: left[0] });
    // The last one listed goes for good.
    e.commit("checkin.remove", { checkInId: last });
    e.clock.jump(HOUR);
    e.commit("checkin.purge", { checkInId: last });

    const rest = (await restOf(e, first.next)).flat();
    expect([...rest].sort()).toEqual([back!, ...left.slice(1), ...added].sort());
  });

  it("#4242: more routines put back than one part holds are each given once, over the parts after", async () => {
    const e = await engine();
    const ids = many(e, 180);
    const away = ids.slice(0, 85);
    for (const checkInId of away) e.commit("checkin.remove", { checkInId });
    const first = await part(e);
    expect(first.next).not.toBeNull();
    for (const checkInId of away) e.commit("checkin.restore", { checkInId });
    const parts = await restOf(e, first.next);
    // The first of them stops among those put back.
    expect(parts[0]!.every((id) => away.includes(id))).toBe(true);
    expect(parts[0]!.length).toBeLessThan(away.length);
    expect([...first.ids, ...parts.flat()].sort()).toEqual(ids);
  });

  it("#4242: a list left for longer than the engine can say what joined it starts again", async () => {
    const e = await engine();
    many(e, 90);
    const { next } = await part(e);
    e.routine();
    e.record.prune(e.clock.now() + 25 * HOUR);
    expect(await e.call("list_routines", { after: next })).toEqual(NOT_AN_AFTER);
    expect((await part(e)).ids.length).toBeGreaterThan(0);
  });

  it("#4242: a routine on days written by name moves to another time with no change of kind, and is listed by its days", async () => {
    const e = await engine();
    const cron = (expression: string) => ({ kind: "cron", expression, timeZone: "Europe/Berlin" });
    const id = e.routine({ schedule: cron("0 8 * * MON") });
    const runs = async () =>
      (JSON.parse((await e.call("list_routines", {})).text).routines as { runs: object }[])[0]!
        .runs;
    expect(await runs()).toEqual({
      days: ["monday"],
      time: "08:00",
      time_zone: "Europe/Berlin",
    });
    await e.call("change_routine_schedule", {
      routine_id: id,
      days: ["monday"],
      time: "09:15",
      time_zone: "Europe/Berlin",
    });
    const [said] = e.lines();
    expect(said?.text).toBe('Ada changed when the routine "Morning tide" runs.');
    expect(said?.line).not.toHaveProperty("kinds");

    // The other ways of writing set days that the Routines page reads.
    for (const [days, kind] of [
      ["mon-fri", "days"],
      ["Sun,3", "days"],
      ["1-5/2", "days"],
      ["*/2", "days"],
      ["?", "days"],
      ["5-7", "days"],
      ["01", "days"],
      ["1-05", "days"],
      ["*/02", "days"],
      ["MON#1", "cron"],
      ["FRI-SUN", "days"],
    ] as const)
      expect(scheduleKind(parseSchedule(cron(`0 8 * * ${days}`)) as Schedule), days).toBe(kind);
  });
});

describe("#4320: a run of a bot in full access that is asked about messaging a bot", () => {
  const MESSAGE = { bot: "Bo", message: "The tide turned." };
  const asking = async () => {
    const e = await engine();
    e.commit("bot.update", { botId: "ada", askFirst: ["mcp__clawtrate__message_bot"] });
    return e;
  };
  /** The tasks Bo was given. */
  const given = (e: Engine) =>
    e.record.shell().tasks.filter(({ botId, isMain }) => botId === "bo" && !isMain);
  /** What Ada's run in `taskId` asks about its call, which waits and has done nothing. */
  const waits = async (e: Engine, taskId: string) => {
    const call = await e.callIn(taskId);
    const up = until(e.record, ({ kind }) => kind === "request.changed");
    let ended = false;
    const said = call("message_bot", MESSAGE).finally(() => (ended = true));
    await up;
    const still = async () => {
      await new Promise((resolve) => setImmediate(resolve));
      expect(ended).toBe(false);
      expect(e.record.snapshot(taskId).task?.status).toBe("waiting");
      expect(given(e)).toEqual([]);
    };
    await still();
    const [card] = e.record.view((state) => state.openRequests(taskId));
    expect(card).toMatchObject({ prompt: "Message Bo: The tide turned.", ruleAsked: true });
    return { card: card!, said, still };
  };

  it("#4320: a routine's run at night, with nobody there, waits for the person and never goes through", async () => {
    const e = await asking();
    const id = e.routine({ schedule: { ...DAILY_8, expression: "0 3 * * *" } });
    const slot = e.checkIn(id)!.nextRunAt!;
    e.clock.jump(slot - e.clock.now());
    const run = await nextTask(e, () => e.commit("checkin.fire", { checkInId: id, slot }));
    const { said, still } = await waits(e, run);
    e.clock.jump(6 * HOUR);
    await still();
    e.commit("task.archive", { taskId: run, stop: true });
    expect((await said).error).toBe(true);
    expect(given(e)).toEqual([]);
  });

  it("#4320: the lead of a team chat waits for the person's yes there too", async () => {
    const e = await asking();
    const members = ["ada", "bo"].map((botId) => ({ botId, role: "" }));
    const team = { name: "Harbour", goal: "Watch the tide.", leadBotId: "ada", members };
    const teamId = e.commit("botTeam.create", team).receipt.made[0]!;
    const chat = await nextTask(e, () => {
      const taskId = e.commit("botTeam.chat", { teamId }).receipt.made[0]!;
      e.commit("message.send", { taskId, text: "Tell Bo" });
    });
    const { card, said } = await waits(e, chat);
    const { turnId, id: requestId } = card;
    e.commit("request.answer", { turnId, requestId, answer: { optionId: "allow_once" } });
    expect(await said).toMatchObject({ error: false });
    expect(given(e)).toHaveLength(1);
  });
});

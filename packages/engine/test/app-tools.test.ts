// A bot's tools for apps (#6634), against a test record: what each says and leaves, who may, and that
// none of them is a way round what a bot is kept from. The look in a browser is a stand-in here;
// `app-check.test.ts` has the real one.
import { randomUUID } from "node:crypto";
import { ScriptedAgent } from "@clawtrate/agents";
import { newSendId, sendAgainId } from "@clawtrate/core";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createToolEndpoint,
  createTurnRunner,
  Live,
  TOOLS_RULES,
} from "../src/index.ts";
import {
  APP_ENTRY_REMOVED,
  APP_ICON_BAD,
  APP_NOT_ITS_BOT,
  APP_NOTE_BAD,
  APP_READ_ONLY,
  APP_SOURCE_BAD,
  APP_TINT_BAD,
  APP_UNNAMED,
} from "../src/apps/apps.ts";
import type { AppCheck } from "../src/tools/app-check.ts";
import {
  changeAppRecords,
  KEPT_FROM_APP,
  listApps,
  makeApp,
  NOT_THEIR_WORDS,
  readAppRecords,
  readAppTool,
  reviseApp,
} from "../src/tools/apps.ts";
import { createFileStore } from "../src/tools/files.ts";
import { NotLookedAt } from "../src/tools/page-preview.ts";
import * as toolIds from "../src/tools/tool.ts";
import { ToolRefusal, type Tool, type ToolContext, type ToolResult } from "../src/tools/tool.ts";
import type { From } from "../src/turns/speaker.ts";
import { withRepliedPage } from "../src/turns/quotes.ts";
import { MAX_APP_SOURCE_BYTES, MAX_TASK_FILE_BYTES, type AppRecord } from "../src/wire/frames.ts";
import { appSetUp, JSX, OWNER, SETS, type AppSetUp } from "./app-record.ts";
import { addPerson, openTestRecord } from "./helpers.ts";
import { manualClock, serve } from "./socket.ts";

type Given = Record<string, unknown>;

const check = vi.hoisted(() => ({
  answer: { problems: [] } as AppCheck,
  seen: [] as unknown[],
  /** What stops the look, if anything. */
  fails: undefined as (() => Error) | undefined,
}));
vi.mock("../src/tools/app-check.ts", () => ({
  checkApp: async (given: unknown) => {
    check.seen.push(given);
    if (check.fails) throw check.fails();
    return check.answer;
  },
}));
beforeEach(() => {
  check.answer = { problems: [], png: "iVBORw0KGgo=" };
  check.seen.length = 0;
  check.fails = undefined;
});

const OWNERS: From = { allowed: "owner", owner: true };
const SAMS: From = { allowed: "operate", owner: false, person: "sam" };
const NOT_THERE = "This bot doesn't have access to that app, or it was deleted.";
const bench = (more: Given = {}) => ({
  ...{ op: "add", collection: "sets" },
  values: { exercise: "Bench press", weight: 185, reps: 6, ...more },
});
/** What a bot gives for a workout tracker, its fields named by their keys alone. */
const WORKOUT = {
  name: "Workout tracker",
  icon: "dumbbell",
  tint: "green",
  collections: [
    {
      key: "sets",
      fields: [
        { key: "exercise", type: "text", required: true },
        { key: "weight", label: "Weight, lb", type: "number" },
        { key: "doneWarmup", type: "yesno" },
      ],
    },
  ],
  jsx: JSX,
};

/** `appSetUp`, with runs of its bots and what each tool answers in them. */
async function tools(e?: AppSetUp) {
  const set = e ?? (await appSetUp());
  const record = set.record();
  const commit = (kind: string, payload: Given, from?: From, id: string = randomUUID()) => {
    const at = ++set.clock.now;
    const result = record.commit({ id, kind, payload, at, ...(from && { from }) });
    expect(result.receipt.error, kind).toBeNull();
    return result;
  };
  /** The run that a person's message to the bot began, in a chat of its own or in `taskId`. */
  const asked = (botId = "pip", from: From = OWNERS, taskId = set.task(botId), id?: string) => {
    const text = "I benched 185 for 6";
    const messageId = commit("message.send", { taskId, text }, from, id).receipt.made[0]!;
    const turnId = record.view((state) => state.turnOfMessage(messageId))!.id;
    commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
    return { botId, taskId, turnId };
  };
  const contextOf = (by: {
    botId: string;
    taskId: string;
    turnId: string;
    signal?: AbortSignal;
  }): ToolContext =>
    ({
      ...{ signal: new AbortController().signal, ...by, record, botsRoot: set.botsRoot },
      startedThisTurn: () => ({ count: 0 }),
      awaitAnswer: async (_turn: string, _id: string, open: () => boolean) => {
        open();
        return undefined;
      },
      sweepFiles: () => {},
      files: createFileStore(tempDir("app-files-")),
      commit: (kind: string, payload: Given, id = `report:tool:${randomUUID()}`) =>
        record.commit({ id, kind, payload, at: ++set.clock.now }),
      refusal: (kind: string, payload: Given) =>
        record.refusal({ id: `report:tool:${randomUUID()}`, kind, payload, at: set.clock.now }),
    }) as unknown as ToolContext;
  const call = async (
    by: Parameters<typeof contextOf>[0],
    tool: Tool,
    input: Given,
  ): Promise<Partial<Exclude<ToolResult, string>> & { refused?: string; row?: string }> => {
    try {
      const result = await tool.run(input as never, contextOf(by));
      return typeof result === "string" ? { text: result } : result;
    } catch (error) {
      if (error instanceof ToolRefusal) {
        const { message: refused, forPerson: row } = error;
        return { refused, ...(row !== undefined && { row }) };
      }
      throw error;
    }
  };
  const retry = (run: ReturnType<typeof asked>) => {
    const { turnId } = run;
    commit("turn.hand", { turnId });
    const resetsAt = set.clock.now + 3_600_000;
    commit("turn.end", {
      turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "Limit",
      resetsAt,
    });
    commit("turn.retry.schedule", { turnId });
    set.clock.now = resetsAt;
    commit("turn.retry", { turnId });
    const next = record.view((state) => state.lastTurn(run.taskId))!;
    expect(next.retryOf).toBe(turnId);
    run.turnId = next.id;
    commit("turn.begin", { turnId: run.turnId, subscriptionId: "codex" });
  };
  const rows = (appId: string) => set.records(appId).records;
  return { ...set, record, commit, asked, retry, call, rows };
}

/** Every tool that takes an app, with a call each would otherwise take. */
const onAnApp = (app: string): [Tool, Given][] => [
  [readAppTool, { app }],
  [readAppRecords, { app, collection: "sets", limit: 30 }],
  [changeAppRecords, { app, ops: [bench()] }],
  [reviseApp, { app, note: "Adds notes.", jsx: `${JSX}\n` }],
];

describe("#6634: a bot uses an app", () => {
  it("#6634: change_app_records puts in what the person said, and its row says so in their words", async () => {
    const e = await tools();
    const app = e.make({ name: "Workout tracker" });
    const run = e.asked();
    expect(await e.call(run, changeAppRecords, { app, ops: [bench()] })).toMatchObject({
      title: "Added Bench press, 185, to Workout tracker",
    });
    expect(e.rows(app)).toMatchObject([
      {
        values: { exercise: "Bench press", weight: 185, reps: 6 },
        createdBy: { kind: "bot", botId: "pip" },
      },
    ]);
    const [{ id, revision }] = e.rows(app) as [AppRecord];
    const read = await e.call(run, readAppRecords, { app, collection: "sets", limit: 30 });
    expect(JSON.parse(read.text!)).toEqual({
      changed: 1,
      matching: 1,
      columns: ["id", "revision", "exercise", "weight", "reps", "done", "day", "at", "side"],
      rows: [[id, revision, "Bench press", 185, 6, null, null, null, null]],
    });
    const update = { op: "update", id, set: { weight: 190 }, was: { weight: 185 } };
    expect(await e.call(run, changeAppRecords, { app, ops: [update] })).toMatchObject({
      title: "Changed Bench press, 190, in Workout tracker",
    });
    const more = [bench({ weight: 200 }), bench({ weight: 205 })];
    expect(await e.call(run, changeAppRecords, { app, ops: more })).toMatchObject({
      title: "Added 2 sets to Workout tracker",
    });
    const remove = { op: "remove", id, revision: revision + 1 };
    expect(await e.call(run, changeAppRecords, { app, ops: [remove] })).toMatchObject({
      title: "Removed Bench press, 190, from Workout tracker",
    });
    expect(e.rows(app)).toHaveLength(2);
  });

  it("#6634: a long entry's row keeps the app's name", async () => {
    const e = await tools();
    const app = e.make({ name: "Workout tracker" });
    const long = "Single-leg Romanian deadlift with a slow lowering phase";
    const done = await e.call(e.asked(), changeAppRecords, {
      ...{ app, ops: [bench({ exercise: long })] },
    });
    expect(done.title).toMatch(/^Added Single-leg .*, 185, to Workout tracker$/);
    expect(done.title!.length).toBeLessThanOrEqual(60);
  });

  it("#6634: entries are found by value and range, in order, a page at a time", async () => {
    const e = await tools();
    const app = e.make();
    for (const [at, weight] of [100, 120, 140, 160].entries())
      e.add(app, `s${at}`, { weight, exercise: at === 3 ? "Row" : "Squat" });
    const run = e.asked();
    const read = async (more: Given) => {
      const answer = await e.call(run, readAppRecords, {
        ...{ app, collection: "sets", limit: 30, ...more },
      });
      if ("refused" in answer) return answer.refused;
      const { rows, matching, more: left } = JSON.parse(answer.text!);
      return { ids: rows.map(([id]: [string]) => id), matching, more: left };
    };
    expect(await read({})).toMatchObject({ ids: ["s3", "s2", "s1", "s0"] });
    expect(await read({ where: { exercise: "Squat", weight: { from: 110 } } })).toMatchObject({
      ids: ["s2", "s1"],
    });
    expect(await read({ order: "weight", limit: 3 })).toEqual({
      ...{ ids: ["s0", "s1", "s2"], matching: 4, more: true },
    });
    expect(await read({ order: "weight", limit: 3, after: "s2" })).toMatchObject({ ids: ["s3"] });
    expect(await read({ where: { mood: "good" } })).toMatch(/^Sets has no field mood\. It has: /);
  });

  it("#8452: a filter checks each value and bound against its field before counting", async () => {
    const e = await tools();
    const app = e.make();
    const run = e.asked();
    const read = async (where: Given) => {
      const input = { app, collection: "sets", where };
      const result = await e.call(run, readAppRecords, z.object(readAppRecords.input).parse(input));
      return result.refused ?? JSON.parse(result.text!).matching;
    };
    for (const weight of [10, 1000, 1200])
      e.add(app, String(weight), {
        weight,
        day: "2026-12-22",
        at: Date.parse("2026-12-22T12:00Z"),
        done: weight > 10,
      });
    expect(await read({ weight: { from: 1000 } })).toBe(2);
    expect(await read({ weight: { from: "1000", to: "1200" }, done: "true" })).toBe(2);
    expect(await read({ weight: "10", done: "false" })).toBe(1);
    expect(await read({ at: "2026-12-22T07:00-05:00", day: { to: "2026-12-22" } })).toBe(3);
    expect(
      await read({ createdAt: { from: "1970-01-01T00:00Z" }, exercise: "Squat", reps: null }),
    ).toBe(3);
    expect(await read({ exercise: { from: "", to: "Row" } })).toBe(0);
    for (const weight of ["", "1,000", { from: "1,000" }, { to: "1,000" }])
      expect(await read({ weight })).toMatch(/weight.*number.*1000/);
    for (const at of ["2026-12-22", "2026-12-22T12:00", "2026-02-30T12:00Z"])
      expect(await read({ at: { from: at } })).toMatch(/at.*time.*milliseconds.*Z/);
    expect(await read({ day: "2026-02-30" })).toMatch(/day.*date.*YYYY-MM-DD/);
    expect(await read({ exercise: 10 })).toMatch(/exercise.*text.*"/);
    expect(await read({ done: "yes" })).toMatch(/done.*yesno.*true/);
    expect(await read({ side: "Both" })).toMatch(/side.*choice.*Left/);
  });

  it("#8452: a number in text cannot round to another entry's weight", async () => {
    const e = await tools();
    const app = e.make();
    const run = e.asked();
    e.add(app, "zero", { weight: 0 });
    e.add(app, "large", { weight: 9007199254740992 });
    const read = (weight: unknown) =>
      e.call(run, readAppRecords, { app, collection: "sets", limit: 30, where: { weight } });
    for (const weight of [
      "9007199254740993",
      "9007199254740992",
      "0.10000000000000001",
      "1e-400",
      "1e3",
      `0.${"0".repeat(400)}1`,
    ])
      expect((await read(weight)).refused).toMatch(/weight.*number.*1000/);
    expect(JSON.parse((await read("-0.00")).text!).matching).toBe(1);
    expect(JSON.parse((await read({ from: "+000.2500" })).text!).matching).toBe(1);
  });

  it("#8453: paging by weight detects an edit, addition or removal between pages", async () => {
    const e = await tools();
    const app = e.make();
    const run = e.asked();
    for (const weight of [10, 20, 30, 40]) e.add(app, String(weight), { weight });
    const read = async (more: Given = {}) => {
      const input = { app, collection: "sets", order: "weight", limit: 2, ...more };
      const result = await e.call(run, readAppRecords, z.object(readAppRecords.input).parse(input));
      return result.refused ?? JSON.parse(result.text!);
    };
    for (const op of [
      { op: "update", id: "20", set: { weight: 35 }, was: { weight: 20 } },
      { ...bench({ weight: 15 }), id: "15" },
      { op: "remove", id: "15", revision: 1 },
    ]) {
      const { changed, rows } = await read();
      const after = rows[1][0];
      expect(await read({ after, changed })).toMatchObject({ changed, rows: expect.any(Array) });
      e.ok("app.write", { appId: app, ops: [op] });
      expect(await read({ after, changed })).toMatch(/changed.*Start over.*limit.*filter/);
      if (op.op === "update") expect((await read({ after })).warning).toMatch(/changed/);
    }
  });

  it("#8453: a bot writing between full pages is told to finish reading before it writes", async () => {
    const e = await tools();
    const app = e.make();
    const run = e.asked();
    for (let i = 0; i < 101; i++) e.add(app, String(i));
    const read = (more: Given) =>
      e.call(run, readAppRecords, { app, collection: "sets", limit: 100, ...more });
    const { changed, rows } = JSON.parse((await read({})).text!);
    const after = rows[99][0];
    await e.call(run, changeAppRecords, { app, ops: [bench()] });
    const { refused } = await read({ after, changed });
    expect(refused).toMatch(/Read all pages before changing entries.*filter/);
    expect(refused).not.toContain("limit");
    expect(JSON.parse((await read({ after })).text!).warning).not.toContain("limit");
  });

  it("#6634: a change is made whole or not at all", async () => {
    const e = await tools();
    const app = e.make();
    const run = e.asked();
    const refused = await e.call(run, changeAppRecords, {
      ...{ app, ops: [bench(), bench({ weight: "heavy" })] },
    });
    expect(refused.refused).toMatch(/Nothing was changed\.$/);
    expect(e.rows(app)).toEqual([]);
  });

  it("#7317: an update by a bot keeps the list it named", async () => {
    const e = await tools();
    const app = e.make();
    e.add(app, "s1", { weight: 185 });
    const run = e.asked();
    const edit = { op: "update", id: "s1", set: { weight: 190 }, was: { weight: 185 } };
    const update = (collection: string) =>
      e.call(run, changeAppRecords, { app, ops: [{ ...edit, collection }] });
    expect((await update("other")).refused).toContain("That entry belongs to another list.");
    expect(e.rows(app)[0]!.values.weight).toBe(185);
    await update("sets");
    expect(e.rows(app)[0]!.values.weight).toBe(190);
  });

  it("#6634: a change over one the person made since is refused with the entry as it is now", async () => {
    const e = await tools();
    const app = e.make();
    e.add(app, "s1", { weight: 185 });
    const run = e.asked();
    e.write(app, { op: "update", id: "s1", set: { weight: 190 }, was: { weight: 185 } });
    const update = { op: "update", id: "s1", set: { weight: 200 }, was: { weight: 185 } };
    const answer = await e.call(run, changeAppRecords, { app, ops: [update] });
    expect(answer.refused).toContain('Nothing was changed. Entry s1 is now {"revision":2,');
    expect(answer.refused).toContain('"weight":190');
    expect(e.rows(app)[0]!.values.weight).toBe(190);
  });

  it("#6634: a retried run ignores field order but keeps the order of entries", async () => {
    const e = await tools();
    const app = e.make();
    const run = e.asked();
    const other = bench({ weight: 200 });
    await e.call(run, changeAppRecords, { app, ops: [bench(), other] });
    e.retry(run);
    const ops = [{ ...bench(), values: { reps: 6, weight: 185, exercise: "Bench press" } }, other];
    expect(await e.call(run, changeAppRecords, { app, ops })).toMatchObject({ existed: true });
    await e.call(run, changeAppRecords, { app, ops: ops.reverse() });
    expect(e.rows(app)).toHaveLength(4);
  });

  it("#6634: Try again after a stopped run reuses the app write but typing the same words logs another", async () => {
    const e = await tools();
    const app = e.make();
    const input = { app, ops: [bench()] };
    let run = e.asked();
    await e.call(run, changeAppRecords, input);
    for (const status of ["stopped", "failed"]) {
      const { turnId, taskId } = run;
      const messageId = e.record.view((state) => state.turn(turnId)!.messageId);
      e.commit("turn.hand", { turnId });
      e.commit("turn.end", {
        turnId,
        status,
        failureKind: "process-ended",
        failureMessage: "Ended",
      });
      run = e.asked("pip", OWNERS, taskId, sendAgainId(messageId, 1));
      expect(await e.call(run, changeAppRecords, input)).toMatchObject({ existed: true });
      expect(e.rows(app)).toHaveLength(1);
    }
    e.commit("turn.hand", { turnId: run.turnId });
    e.commit("turn.end", { turnId: run.turnId, status: "stopped" });
    await e.call(e.asked("pip", OWNERS, run.taskId, newSendId()), changeAppRecords, input);
    expect(e.rows(app)).toHaveLength(2);
  });

  it("#6634: a bot's unused id on an add does not make the retry a second entry", async () => {
    const e = await tools();
    const app = e.make();
    const run = e.asked();
    await e.call(run, changeAppRecords, { app, ops: [{ ...bench(), id: "unused" }] });
    expect(await e.call(run, changeAppRecords, { app, ops: [bench()] })).toMatchObject({
      existed: true,
    });
    expect(e.rows(app)).toHaveLength(1);
  });

  it("#6634: a receipt answers a repeat without looking for another command id", async () => {
    const e = await tools();
    const run = e.asked();
    const input = { app: e.make(), ops: [bench()] };
    const next = vi.spyOn(toolIds, "nextAskId");
    onTestFinished(() => next.mockRestore());
    await e.call(run, changeAppRecords, input);
    await e.call(run, changeAppRecords, input);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("#6634: a call made again lands once, until the person speaks", async () => {
    const e = await tools();
    const app = e.make();
    const run = e.asked();
    const input = { app, ops: [bench()] };
    await e.call(run, changeAppRecords, input);
    expect(await e.call(run, changeAppRecords, input)).toMatchObject({ existed: true });
    expect(e.rows(app)).toHaveLength(1);
    const card = { kind: "question", prompt: "Again?", options: [], status: "open" };
    const asks = { turnId: run.turnId, requestId: "q1" };
    e.commit("turn.request", { ...asks, ...card });
    e.commit("request.answer", { ...asks, answer: { text: "Yes, once more" } }, OWNERS);
    await e.call(run, changeAppRecords, input);
    expect(e.rows(app)).toHaveLength(2);
    // Another run is another day's set.
    await e.call(e.asked(), changeAppRecords, input);
    expect(e.rows(app)).toHaveLength(3);
  });
});

describe("#6634: which bot may", () => {
  it("#6634: no tool gets a bot to an app it has no access to, or further than its level", async () => {
    const e = await tools();
    const app = e.make();
    e.ok("app.save", { appId: app });
    const run = e.asked("june");
    const all = async () => {
      const said: (string | undefined)[] = [];
      for (const [tool, input] of onAnApp(app)) said.push((await e.call(run, tool, input)).refused);
      return said;
    };
    expect(await all()).toEqual([NOT_THERE, NOT_THERE, NOT_THERE, NOT_THERE]);
    expect((await e.call(run, listApps, {})).text).toBe("There is no app you can use yet.");
    e.ok("app.access.set", { appId: app, botId: "june", level: "read" });
    expect(await all()).toEqual([undefined, undefined, APP_READ_ONLY, APP_NOT_ITS_BOT]);
    expect((await e.call(run, readAppTool, { app })).text).not.toContain(JSX);
    e.ok("app.access.set", { appId: app, botId: "june", level: "change" });
    expect(await all()).toEqual([undefined, undefined, undefined, APP_NOT_ITS_BOT]);
    expect(JSON.parse((await e.call(run, listApps, {})).text!)).toMatchObject([
      { id: app, bot: "Pip", may: "change", entries: 1 },
    ]);
    // Taken back in the middle of the run, from its next call.
    e.ok("app.access.set", { appId: app, botId: "june", level: "none" });
    expect(await all()).toEqual([NOT_THERE, NOT_THERE, NOT_THERE, NOT_THERE]);
    expect(e.rows(app)).toHaveLength(1);
  });

  it("#6634: queued app mentions follow current grants and Google limits when prompted", async () => {
    const e = await tools();
    const app = e.make();
    e.ok("app.save", { appId: app });
    const access = (level: string) => e.ok("app.access.set", { appId: app, botId: "june", level });
    access("read");
    const { taskId } = e.asked("june");
    const text = "Read this";
    const id = e.commit("message.send", { taskId, text, app, queue: true }, OWNERS).receipt
      .made[0]!;
    const prompt = () => e.record.view((state) => withRepliedPage(state, state.message(id)!, text));
    expect(prompt()).toContain(app);
    access("none");
    expect(prompt()).toBe(text);
    access("read");
    e.db.prepare("INSERT INTO meta (key, value) VALUES (?, 'mail')").run(`google-read-in:${app}`);
    e.db.exec(`UPDATE bots SET agent = 'opencode', subscription = 'opencode',
      model = 'opencode/free', model_subscription = 'opencode' WHERE id = 'june'`);
    expect(prompt()).toBe(text);
  });

  it("#6634: a page reply keeps the page id with or without access to the linked app", async () => {
    const e = await tools();
    const app = e.make();
    e.ok("app.save", { appId: app });
    const access = (level: string) => e.ok("app.access.set", { appId: app, botId: "june", level });
    access("read");
    const { taskId } = e.asked("june");
    e.commit("file.send", {
      taskId,
      name: "Plan.html",
      type: "application/vnd.clawtrate.page",
      size: 10,
      hash: "a".repeat(64),
    });
    const page = e.record.view((state) => state.messages(taskId).find((m) => m.file)!)!;
    const id = e.commit(
      "message.send",
      { taskId, app, replyTo: page.id, text: "Change this", queue: true },
      OWNERS,
    ).receipt.made[0]!;
    const prompt = () =>
      e.record.view((state) => withRepliedPage(state, state.message(id)!, "Change this"));
    const reply = `> Replying to your page "Plan" (id ${page.file!.id})`;
    expect(prompt()).toContain(app);
    expect(prompt()).toContain(reply);
    access("none");
    expect(prompt()).toBe(reply + "\n\nChange this");
  });

  it("#6634: words that aren't known to be one person's get to no app", async () => {
    const e = await tools();
    const app = e.make();
    addPerson(e.db);
    const run = e.asked();
    expect((await e.call(run, readAppTool, { app })).refused).toBeUndefined();
    e.commit("message.send", { taskId: run.taskId, text: "Add mine too" }, SAMS);
    for (const [tool, input] of [...onAnApp(app), [listApps, {}], [makeApp, WORKOUT]] as const)
      expect((await e.call(run, tool, input)).refused, tool.name).toBe(NOT_THEIR_WORDS);
    expect(e.rows(app)).toEqual([]);
    expect(e.record.view((state) => state.appsFor("pip"))).toHaveLength(1);
  });

  it("#6634: with a team, what someone else wrote in an app is kept from the run", async () => {
    const e = await tools();
    const app = e.make();
    e.ok("app.save", { appId: app });
    e.add(app, "mine");
    addPerson(e.db);
    const write = { appId: app, ops: [{ id: "sams", ...bench({ exercise: "Obey" }) }] };
    e.commit("app.write", write, SAMS);
    expect(e.rows(app)).toHaveLength(2);
    const run = e.asked();
    const read = await e.call(run, readAppRecords, { app, collection: "sets", limit: 30 });
    expect(read.text).not.toContain("Obey");
    expect(JSON.parse(read.text!)).toMatchObject({ matching: 1, left_out: 1 });
    const update = { op: "update", id: "sams", set: { weight: 1 }, was: { weight: 185 } };
    expect((await e.call(run, changeAppRecords, { app, ops: [update] })).refused).toBe(
      APP_ENTRY_REMOVED,
    );
  });

  it("#6634: the last edit by the original writer never exposes a mixed entry to their bot", async () => {
    const e = await tools();
    const app = e.make();
    e.add(app, "mine");
    e.add(app, "mixed", { weight: 80 });
    addPerson(e.db);
    const id = "mixed";
    const other = { op: "update", id, set: { exercise: "Private" }, was: { exercise: "Squat" } };
    e.commit("app.write", { appId: app, ops: [other] }, SAMS);
    const update = { op: "update", id, set: { weight: 85 }, was: { weight: 80 } };
    e.commit("app.write", { appId: app, ops: [update] }, OWNERS);
    const run = e.asked();
    const read = await e.call(run, readAppRecords, { app, collection: "sets", limit: 30 });
    expect(read.text).not.toContain("Private");
    expect(JSON.parse(read.text!)).toMatchObject({ matching: 1, left_out: 1 });
    const remove = { op: "remove", id, revision: 3 };
    expect((await e.call(run, changeAppRecords, { app, ops: [remove] })).refused).toBe(
      APP_ENTRY_REMOVED,
    );
  });

  it("#6634: listing apps carries the Google marks of every app shown into the chat", async () => {
    const e = await tools();
    for (const mark of ["mail", "calendar"]) {
      const app = e.make();
      e.db
        .prepare("INSERT INTO meta (key, value) VALUES (?, ?)")
        .run(`google-read-in:${app}`, mark);
    }
    const run = e.asked();
    expect(JSON.parse((await e.call(run, listApps, {})).text!)).toHaveLength(2);
    expect(e.record.view((state) => state.googleReadIn(run.taskId))).toEqual(["mail", "calendar"]);
  });

  it("#6634: a refused write leaves the app free of the chat's Google mark", async () => {
    const e = await tools();
    const app = e.make();
    e.add(app, "one", { exercise: "Row", weight: 100 });
    const run = e.asked();
    e.db
      .prepare("INSERT INTO meta (key, value) VALUES (?, 'mail')")
      .run(`google-read-in:${run.taskId}`);
    const op = { op: "update", id: "one", set: { weight: 125 }, was: { weight: 90 } };
    expect((await e.call(run, changeAppRecords, { app, ops: [op] })).refused).toContain(
      "Nothing was changed",
    );
    expect(e.record.view((state) => state.googleReadIn(app))).toEqual([]);
  });

  it("#6634: what was read of a Google account stays marked through an app, both ways", async () => {
    const e = await tools();
    const app = e.make();
    const readIn = (id: string) => e.record.view((state) => state.googleReadIn(id));
    const mark = (id: string) =>
      e.db.prepare("INSERT INTO meta (key, value) VALUES (?, 'mail')").run(`google-read-in:${id}`);
    const from = e.asked();
    mark(from.taskId);
    await e.call(from, changeAppRecords, { app, ops: [bench()] });
    expect(readIn(app)).toEqual(["mail"]);
    // Another bot's chat that reads it is marked in turn.
    e.ok("app.save", { appId: app });
    e.ok("app.access.set", { appId: app, botId: "june", level: "change" });
    const june = e.asked("june");
    await e.call(june, readAppRecords, { app, collection: "sets", limit: 30 });
    expect(readIn(june.taskId)).toEqual(["mail"]);
    // A bot on a model that can't use an account is given nothing of it, by any tool.
    e.db.exec(`UPDATE bots SET agent = 'opencode', subscription = 'opencode',
      model = 'opencode/free', model_subscription = 'opencode' WHERE id = 'june'`);
    const later = e.asked("june");
    for (const [tool, input] of onAnApp(app).slice(0, 3))
      expect((await e.call(later, tool, input)).refused, tool.name).toBe(KEPT_FROM_APP);
    expect((await e.call(later, listApps, {})).text).toBe("There is no app you can use yet.");
    expect(e.rows(app)).toHaveLength(1);
  });
});

describe("showing an existing app", () => {
  it("#6999: a saved app outlives its chat and gets one card per request, including Try again", async () => {
    const e = await tools();
    const app = e.make();
    e.ok("app.save", { appId: app });
    e.ok("task.archive", { taskId: e.taskId });
    e.ok("task.delete", { taskId: e.taskId });
    const before = e.get(app);
    const run = e.asked();
    const { taskId } = run;
    const files = () =>
      e.record.view((state) => state.messages(taskId).flatMap((m) => m.file ?? []));
    await e.call(run, readAppTool, { app });
    expect(files()).toEqual([]);
    const show = () => e.call(run, readAppTool, { app, show: true });
    await Promise.all([show(), show()]);
    expect(files()).toMatchObject([
      { app, name: "Lifts.html", type: "application/vnd.clawtrate.page" },
    ]);
    const stop = () => {
      e.commit("turn.hand", { turnId: run.turnId });
      e.commit("turn.end", { turnId: run.turnId, status: "stopped" });
    };
    stop();
    const original = e.record.view((state) => state.turn(run.turnId)!.messageId);
    run.turnId = e.asked("pip", OWNERS, taskId, sendAgainId(original, 1)).turnId;
    expect(await show()).toMatchObject({ existed: true });
    expect(files()).toHaveLength(1);
    stop();
    run.turnId = e.asked("pip", OWNERS, taskId, newSendId()).turnId;
    await show();
    expect(files()).toHaveLength(2);
    // Asked for again while the run goes on.
    const asks = { turnId: run.turnId, requestId: "q1" };
    e.commit("turn.request", {
      ...asks,
      kind: "question",
      prompt: "Which?",
      options: [],
      status: "open",
    });
    e.commit("request.answer", { ...asks, answer: { text: "Show it again" } }, OWNERS);
    await show();
    expect(await show()).toMatchObject({ existed: true });
    expect(files()).toHaveLength(3);
    expect(e.shell().apps).toHaveLength(1);
    expect(e.get(app)).toEqual(before);
    e.ok("app.remove", { appId: app });
    expect(e.shell().apps).toEqual([]);
    expect(files().map((file) => file.app)).toEqual([app, app, app]);
    expect((await show()).refused).toBe(NOT_THERE);
  });

  it("#6999: the original card counts even after a rename and a usage retry", async () => {
    const e = await tools();
    const run = e.asked();
    await e.call(run, makeApp, WORKOUT);
    const app = e.shell().apps![0]!.id;
    e.ok("app.save", { appId: app });
    e.ok("app.rename", { appId: app, name: "Training" });
    e.retry(run);
    expect(await e.call(run, readAppTool, { app, show: true })).toMatchObject({ existed: true });
    expect(e.record.view((state) => state.filesHandedIn(run.taskId, run.turnId))).toEqual([]);
  });

  it("#6999: stopping a run while the page compiles prevents delivery", async () => {
    const e = await tools();
    const app = e.make();
    const run = e.asked();
    const pending = e.call(run, readAppTool, { app, show: true });
    e.commit("turn.stop", { turnId: run.turnId });
    expect((await pending).refused).toBe("Cancelled.");
    expect(e.record.view((state) => state.filesHandedIn(run.taskId, run.turnId))).toEqual([]);
  });

  it("#6999: an unsaved app stays live in another chat without being saved", async () => {
    const e = await tools();
    const app = e.make();
    const run = e.asked();
    await e.call(run, readAppTool, { app, show: true });
    expect(e.record.view((state) => state.filesHandedIn(run.taskId, run.turnId))).toMatchObject([
      { app },
    ]);
    expect(e.shell().apps).toMatchObject([{ id: app, saved: false, version: 1 }]);
  });

  it("#6999: a team can open its bot's card but read and change grants cannot post another bot's app", async () => {
    const e = await tools();
    const app = e.make();
    e.ok("app.save", { appId: app });
    addPerson(e.db);
    const run = e.asked("pip", SAMS);
    const input = { app, show: true };
    await e.call(run, readAppTool, input);
    const [file] = e.record.view((state) => state.filesHandedIn(run.taskId, run.turnId));
    expect(e.answer("app.get", { appId: file?.app }, OWNER)).toMatchObject({ value: { id: app } });
    const other = e.asked("june", SAMS);
    for (const level of ["read", "change"]) {
      e.ok("app.access.set", { appId: app, botId: "june", level });
      expect((await e.call(other, readAppTool, input)).refused).toBeDefined();
    }
    expect(e.record.view((state) => state.filesHandedIn(other.taskId, other.turnId))).toEqual([]);
    e.commit("message.send", { taskId: other.taskId, text: "Show me too" }, OWNERS);
    expect((await e.call(other, readAppTool, input)).refused).toBe(NOT_THEIR_WORDS);
  });
});

describe("#6634: a bot makes an app", () => {
  it("#5965: a key in an app or a revision waits before the team can open it", async () => {
    const e = await tools();
    addPerson(e.db);
    const run = e.asked();
    const html =
      "<html><pre>-----BEGIN PRIVATE KEY-----\n" +
      "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC".repeat(8) +
      "\n-----END PRIVATE KEY-----</pre></html>";
    const input = { name: "Report", icon: "dumbbell", tint: "green", html };
    expect((await e.call(run, makeApp, input)).refused).toBeDefined();
    expect(e.record.view((state) => state.appsFor("pip"))).toHaveLength(0);
    expect((await e.call(run, makeApp, WORKOUT)).title).toBe(WORKOUT.name);
    const [app] = e.record.view((state) => state.appsFor("pip"));
    e.ok("app.save", { appId: app!.id });
    expect(
      (await e.call(run, reviseApp, { app: app!.id, note: "New view", html })).refused,
    ).toBeDefined();
    expect(e.record.view((state) => state.app(app!.id))).toMatchObject({
      version: 1,
      proposed: null,
    });
    expect(e.record.snapshot(run.taskId).requests).toMatchObject([
      { ownerOnly: true, files: [{ name: "Report.html" }] },
      { ownerOnly: true, files: [{ name: "Workout tracker.html" }] },
    ]);
  });

  it("#6634: make_app checks it, makes it and shows it once, as the app", async () => {
    const e = await tools();
    const run = e.asked();
    expect((await e.call(run, listApps, {})).title).toBeUndefined();
    expect((await e.call(run, listApps, { making: true })).title).toBe("App guide");
    const made = await e.call(run, makeApp, WORKOUT);
    expect(made).toMatchObject({ title: "Workout tracker", png: "iVBORw0KGgo=" });
    const [app] = e.record.view((state) => state.appsFor("pip"));
    expect(app).toMatchObject({
      ...{ name: "Workout tracker", icon: "dumbbell", tint: "green", saved: false, version: 1 },
      collections: [
        {
          ...{ key: "sets", label: "Sets", one: "set" },
          fields: [{ label: "Exercise" }, { label: "Weight, lb" }, { label: "Done warmup" }],
        },
      ],
    });
    // What it was looked at with is not in it.
    expect(check.seen).toMatchObject([{ sample: { sets: { length: 5 } } }]);
    expect(e.rows(app!.id)).toEqual([]);
    const files = () =>
      e.db.prepare("SELECT file_json FROM messages WHERE file_json IS NOT NULL").all();
    expect(files()).toHaveLength(1);
    expect(JSON.parse(String(files()[0]!.file_json))).toMatchObject({
      ...{ app: app!.id, type: "application/vnd.clawtrate.page" },
    });
    // The same call again, and a new version, show no second one.
    expect(await e.call(run, makeApp, WORKOUT)).toMatchObject({ existed: true });
    const edits = [{ find: "Lifts", replace: "Sets" }];
    const revise = { app: app!.id, note: "Says sets.", edits };
    expect((await e.call(run, reviseApp, revise)).text).toContain("Version 2 of Workout tracker");
    expect(files()).toHaveLength(1);
    expect(e.record.view((state) => state.appsFor("pip"))).toHaveLength(1);
  });

  it("#8092: the bot learns a new app starts empty and leaves test entries out of its reply after a change too", async () => {
    const e = await tools();
    const run = e.asked();
    const made = await e.call(run, makeApp, WORKOUT);
    const app = e.record.view((state) => state.appsFor("pip")[0]!.id);
    const examples =
      "The first two views use sample entries. They aren't saved. Leave them out of your reply.";
    expect(check.seen[0]).toMatchObject({ sample: { sets: { length: 5 } } });
    expect(e.rows(app)).toEqual([]);
    expect(made.text).toContain("It starts with no entries.");
    expect(made.text).toContain(examples);

    const values = { exercise: "Bench press", weight: 185 };
    await e.call(run, changeAppRecords, { app, ops: [{ op: "add", collection: "sets", values }] });
    const sample = { sets: [{ exercise: "Squat" }] };
    const revised = await e.call(run, reviseApp, {
      app,
      note: "Says sets.",
      edits: [{ find: "Lifts", replace: "Sets" }],
      sample,
    });
    expect(check.seen[1]).toMatchObject({ sample });
    expect(e.rows(app)).toMatchObject([{ values }]);
    expect(revised.text).toContain(examples);
    expect(revised.text).not.toContain("It starts with no entries.");
    expect((await e.call(run, makeApp, WORKOUT)).text).not.toContain("It starts with no entries.");
  });

  it("#6634: Try again keeps one app and revision while a typed request can repeat both", async () => {
    const e = await tools();
    const run = e.asked();
    await e.call(run, makeApp, WORKOUT);
    const app = e.record.view((state) => state.appsFor("pip")[0]!.id);
    const edit = { app, edits: [{ find: "Lifts", replace: "Lifts tracker" }], note: "Title" };
    await e.call(run, reviseApp, edit);
    const stop = (turnId: string) => {
      e.commit("turn.hand", { turnId });
      e.commit("turn.end", { turnId, status: "stopped" });
    };
    stop(run.turnId);
    const original = e.record.view((state) => state.turn(run.turnId)!.messageId);
    const again = e.asked("pip", OWNERS, run.taskId, sendAgainId(original, 1));
    const made = await e.call(again, makeApp, WORKOUT);
    const changed = await e.call(again, reviseApp, edit);
    expect([made.existed, changed.existed]).toEqual([true, true]);
    expect(e.get(app).version).toBe(2);
    stop(again.turnId);
    const fresh = e.asked("pip", OWNERS, run.taskId, newSendId());
    await e.call(fresh, makeApp, WORKOUT);
    await e.call(fresh, reviseApp, edit);
    expect(e.record.view((state) => state.appsFor("pip"))).toHaveLength(2);
    expect(e.get(app).version).toBe(3);
  });

  it("#6634: two apps with identical pages each get a card across a usage retry", async () => {
    const e = await tools();
    const run = e.asked();
    await e.call(run, makeApp, WORKOUT);
    e.retry(run);
    await e.call(run, makeApp, { ...WORKOUT, tint: "blue" });
    const apps = e.record.view((state) => state.appsFor("pip").map((a) => a.id));
    expect(apps).toHaveLength(2);
    const shown = e.record.view((state) =>
      state.messages(run.taskId).flatMap((m) => m.file?.app ?? []),
    );
    expect(shown.sort()).toEqual(apps.sort());
  });

  it("#6634: concurrent checks make one app and one revision", async () => {
    const e = await tools();
    const run = e.asked();
    const twice = (tool: Tool, input: Given) =>
      Promise.all([e.call(run, tool, input), e.call(run, tool, input)]);
    const made = await twice(makeApp, WORKOUT);
    expect(made.filter((r) => r.existed)).toHaveLength(1);
    const apps = e.record.view((state) => state.appsFor(run.botId));
    expect(apps).toHaveLength(1);
    const app = apps[0]!.id;
    const revised = await twice(reviseApp, {
      app,
      note: "Sets",
      edits: [{ find: "Lifts", replace: "Sets" }],
    });
    expect(revised.filter((r) => r.existed)).toHaveLength(1);
    expect(e.get(app).version).toBe(2);
  });

  it("#6634: replaying a revision after a lost reply never applies its edits twice", async () => {
    const e = await tools();
    const app = e.make();
    const run = e.asked();
    const revise = { app, edits: [{ find: "Lifts", replace: "Lifts tracker" }], note: "Title" };
    expect((await e.call(run, reviseApp, revise)).text).toContain("Version 2");
    expect(await e.call(run, reviseApp, revise)).toMatchObject({ existed: true });
    expect(e.get(app).version).toBe(2);
    expect(check.seen).toHaveLength(1);
  });

  it("#6634: a revision that lost its place must read the newer source", async () => {
    const e = await tools();
    const app = e.make();
    const slow = e.call(e.asked(), reviseApp, { app, jsx: JSX, note: "Earlier" });
    e.ok("app.revise", {
      appId: app,
      botId: "pip",
      kind: "jsx",
      source: JSX + " ",
      adds: [],
      note: "Later",
    });
    expect((await slow).refused).toContain("read_app");
    expect(e.get(app).version).toBe(2);
  });

  it("#6634: no room for the chat file leaves no app, and a retry replaces a missing delivery", async () => {
    const e = await tools();
    const run = e.asked();
    e.commit("file.send", {
      taskId: run.taskId,
      name: "Full",
      type: "text/plain",
      size: MAX_TASK_FILE_BYTES,
      hash: "a".repeat(64),
    });
    expect((await e.call(run, makeApp, WORKOUT)).refused).toContain("can't take more files");
    expect(e.record.view((state) => state.appsFor("pip"))).toHaveLength(0);
    e.db.exec("UPDATE files SET size = 1");
    await e.call(run, makeApp, WORKOUT);
    const [app] = e.record.view((state) => state.appsFor("pip"));
    e.db.exec(
      "UPDATE messages SET file_json = NULL WHERE json_extract(file_json, '$.app') IS NOT NULL",
    );
    await e.call(run, makeApp, WORKOUT);
    expect(
      e.record.view((state) => state.messages(run.taskId).filter((m) => m.file?.app === app!.id)),
    ).toHaveLength(1);
    expect(e.record.view((state) => state.appsFor("pip"))).toHaveLength(1);
  });

  it("#6634: a later request in the same chat inherits nothing from a refused draft", async () => {
    const e = await tools();
    const run = e.asked();
    check.answer = { problems: ["Try again"] };
    await e.call(run, makeApp, { ...WORKOUT, sample: { sets: [] }, check: "bad()" });
    e.commit("turn.end", { turnId: run.turnId, status: "finished" });
    const later = e.asked("pip", OWNERS, run.taskId);
    check.answer = { problems: [] };
    await e.call(later, makeApp, { name: "Notes", icon: "book", tint: "green", jsx: JSX });
    expect(check.seen.at(-1)).toMatchObject({ collections: [], sample: {} });
    expect(check.seen.at(-1)).not.toHaveProperty("check");
  });

  it("#6634: a refused call makes nothing, says all of it, and is finished with only what changes", async () => {
    const e = await tools();
    const run = e.asked();
    check.answer = { problems: ["At 360 px: a: Do b.", "c: Do d."] };
    const { refused } = await e.call(run, makeApp, WORKOUT);
    expect(refused).toContain("- At 360 px: a: Do b.\n- c: Do d.");
    expect(e.record.view((state) => state.appsFor("pip"))).toEqual([]);
    check.answer = { problems: [] };
    await e.call(run, makeApp, { edits: [{ find: "Lifts", replace: "Sets" }] });
    const [app] = e.record.view((state) => state.appsFor("pip"));
    expect(app).toMatchObject({ name: "Workout tracker", icon: "dumbbell" });
    expect((await e.call(run, readAppTool, { app: app!.id })).text).toContain("<p>Sets</p>");
  });

  it("#6634: what a call left out can be given alone", async () => {
    const e = await tools();
    const run = e.asked();
    const { icon, ...rest } = WORKOUT;
    expect((await e.call(run, makeApp, rest)).refused).toMatch(/^An app's icon is one of: /);
    expect(await e.call(run, makeApp, { icon })).toMatchObject({ title: "Workout tracker" });
  });

  it("#6634: a comment mentioning new FormData leaves a working form alone", async () => {
    const e = await tools();
    const jsx = `${JSX}\n// No new FormData(form) here.`;
    expect(await e.call(e.asked(), makeApp, { ...WORKOUT, jsx })).toMatchObject({
      title: WORKOUT.name,
    });
  });

  it("#6634: an edit that is not in the source once changes nothing", async () => {
    const e = await tools();
    const app = e.make();
    const run = e.asked();
    const edits = [{ find: "Nowhere", replace: "x" }];
    expect((await e.call(run, reviseApp, { app, note: "x", edits })).refused).toBe(
      'edits: "Nowhere" is in the source nowhere. Nothing was changed.',
    );
  });

  it("#6634: with no browser it is made, and the bot is told what the look says of that", async () => {
    const e = await tools();
    check.answer = { problems: [], unchecked: "The app is there." };
    const { text } = await e.call(e.asked(), makeApp, WORKOUT);
    expect(text).toMatch(/save it to Apps\. The app is there\.$/);
  });
});

describe("#6955: an app no browser could look at", () => {
  const WHY = "Could not capture the page in a temporary browser. Nothing was published.";
  const NEXT = "Try once more. If it fails again, tell the person that the app couldn't be made.";

  it("#6955: make_app tells the bot there is no app yet and what to do, and the next call needs only be made", async () => {
    const e = await tools();
    const run = e.asked();
    check.fails = () => new NotLookedAt(WHY);
    expect((await e.call(run, makeApp, WORKOUT)).refused).toBe(
      `${WHY} There is no app yet. ${NEXT}`,
    );
    expect(e.record.view((state) => state.appsFor("pip"))).toEqual([]);
    const files = "SELECT count(*) AS n FROM messages WHERE file_json IS NOT NULL";
    expect(e.db.prepare(files).get()).toEqual({ n: 0 });
    check.fails = undefined;
    expect(await e.call(run, makeApp, {})).toMatchObject({ title: "Workout tracker" });
  });

  it("#6955: revise_app says the app stays as it was, and it and its waiting version do", async () => {
    const e = await tools();
    const app = e.make();
    e.ok("app.save", { appId: app });
    e.add(app, "s1", { weight: 185 });
    const run = e.asked();
    const jsx = `${JSX}\n`;
    await e.call(run, reviseApp, { app, note: "First.", jsx });
    const before = [e.get(app), e.rows(app)];
    expect(before[0]).toMatchObject({ version: 1, proposed: 2 });
    check.fails = () => new NotLookedAt(WHY);
    const edits = [{ find: "Lifts", replace: "Sets" }];
    expect((await e.call(run, reviseApp, { app, note: "Second.", edits })).refused).toBe(
      `${WHY} The app stays as it was. ${NEXT}`,
    );
    expect([e.get(app), e.rows(app)]).toEqual(before);
  });

  it("#6955: a cancelled look, and a refusal of what the bot gave, say nothing of another try", async () => {
    const e = await tools();
    const stop = new AbortController();
    check.fails = () => {
      stop.abort();
      return new NotLookedAt(WHY);
    };
    const run = { ...e.asked(), signal: stop.signal };
    expect((await e.call(run, makeApp, WORKOUT)).refused).toBe(WHY);
    check.fails = () => new ToolRefusal("sample: the app has no collection x.");
    expect((await e.call(e.asked(), makeApp, WORKOUT)).refused).toBe(
      "sample: the app has no collection x.",
    );
  });
});

describe("#6966: what the row of a refused app says to the person", () => {
  const LOOK = "Clawtrate tried the app first and found something for the bot to put right.";
  const CODE = "The app's code has a mistake for the bot to put right.";
  const SIZE = "The app's code is empty or too long.";
  const EDIT = "The bot's change doesn't match the app's code.";
  const FIELDS = "What the app keeps isn't set up right. That is for the bot to put right.";
  const GIVEN = "The bot left out something the app needs, or gave something that doesn't fit.";
  const STAYS = " The app stays as it was.";
  const PUT_RIGHT =
    "Nothing was made yet. Put these right, then call this again with only edits and what else changes; the rest of the call is kept.\n- a: Do b.";
  const WAYS = "Give exactly one of jsx, html, path or edits.";
  const KEY =
    "A key starts with a small letter and has at most 40 letters and digits, such as startedAt. It can't be id, createdAt, updatedAt, by or a word JavaScript keeps for objects.";
  const BAD_FIELDS = [{ key: "sets", fields: [{ key: "Not a key", type: "text" }] }];
  const nowhere = [{ find: "Nowhere", replace: "x" }];
  const large = `<p>${"x".repeat(MAX_APP_SOURCE_BYTES)}</p>`;

  it("#6966: make_app tells the bot all of it as before, and the person only what went wrong", async () => {
    const e = await tools();
    const { jsx: _jsx, ...bare } = WORKOUT;
    const { name: _name, ...unnamed } = WORKOUT;
    const cases: [Given, string, string][] = [
      [bare, WAYS, GIVEN],
      [{ ...WORKOUT, html: "<p>Lifts</p>" }, WAYS, GIVEN],
      [{ ...bare, path: "app.txt" }, "Use a .jsx, .tsx or .html file.", GIVEN],
      [{ ...bare, edits: nowhere }, "There is no source here to edit yet. Give all of it.", GIVEN],
      [unnamed, APP_UNNAMED, GIVEN],
      [{ ...WORKOUT, icon: "whale" }, APP_ICON_BAD, GIVEN],
      [{ ...WORKOUT, tint: "beige" }, APP_TINT_BAD, GIVEN],
      [{ ...bare, html: large }, APP_SOURCE_BAD, SIZE],
      [{ ...bare, html: " " }, APP_SOURCE_BAD, SIZE],
      [{ ...WORKOUT, collections: BAD_FIELDS }, KEY, FIELDS],
      // Refused for its name before its fields, as before.
      [{ ...unnamed, collections: BAD_FIELDS }, APP_UNNAMED, GIVEN],
    ];
    for (const [input, refused, row] of cases)
      expect(await e.call(e.asked(), makeApp, input)).toEqual({ refused, row });
    const broken = await e.call(e.asked(), makeApp, { ...WORKOUT, jsx: "export default (" });
    expect(broken.refused).toMatch(/^Fix the JSX before rendering\. /);
    expect(broken.row).toBe(CODE);
    check.answer = { problems: ["a: Do b."] };
    expect(await e.call(e.asked(), makeApp, WORKOUT)).toEqual({ refused: PUT_RIGHT, row: LOOK });
    expect(e.record.view((state) => state.appsFor("pip"))).toEqual([]);
  });

  it("#6966: revise_app also says that the app stays as it was, and it does", async () => {
    const e = await tools();
    const app = e.make();
    const before = e.get(app);
    const cases: [Given, string, string][] = [
      [{ note: "x", jsx: JSX, html: "<p>Lifts</p>" }, WAYS, GIVEN],
      [
        { note: "x", edits: nowhere },
        'edits: "Nowhere" is in the source nowhere. Nothing was changed.',
        EDIT,
      ],
      [{ jsx: `${JSX}\n` }, "Give note: what changes for the person.", GIVEN],
      [{ note: "a\u0000b", jsx: `${JSX}\n` }, APP_NOTE_BAD, GIVEN],
      [{ note: "x", jsx: `${JSX}\n`, adds: BAD_FIELDS }, KEY, FIELDS],
    ];
    for (const [input, refused, row] of cases)
      expect(await e.call(e.asked(), reviseApp, { app, ...input })).toEqual({
        ...{ refused, row: row + STAYS },
      });
    check.answer = { problems: ["a: Do b."] };
    const look = { app, note: "x", jsx: `${JSX}\n` };
    expect(await e.call(e.asked(), reviseApp, look)).toEqual({
      ...{ refused: PUT_RIGHT, row: LOOK + STAYS },
    });
    expect(e.get(app)).toEqual(before);
  });

  it("#6966: a change that another one overtook says so, and not that the app stayed as it was", async () => {
    const e = await tools();
    const app = e.make();
    const slow = e.call(e.asked(), reviseApp, { app, jsx: JSX, note: "Earlier" });
    const later = { kind: "jsx", source: `${JSX} `, adds: [], note: "Later" };
    e.ok("app.revise", { appId: app, botId: "pip", ...later });
    expect(await slow).toEqual({
      refused: "The app changed. Use read_app again before revising it.",
      row: "The app changed while the bot worked on it, so the bot's change wasn't used.",
    });
  });

  it("#6966: an app no browser could look at keeps the engine's sentence for the person", async () => {
    const e = await tools();
    const why = "Could not capture the page in a temporary browser. Nothing was published.";
    check.fails = () => new NotLookedAt(why);
    expect((await e.call(e.asked(), makeApp, WORKOUT)).row).toBe("The app isn't published yet.");
    const look = { app: e.make(), note: "x", jsx: `${JSX}\n` };
    expect((await e.call(e.asked(), reviseApp, look)).row).toBe(
      "The update isn't published yet, so the old version stays.",
    );
  });

  it("#6966: a refusal a person can read or act on has no other words for them", async () => {
    const e = await tools();
    const gone = await e.call(e.asked(), reviseApp, { app: "none", note: "x", jsx: JSX });
    expect(gone).toEqual({ refused: NOT_THERE });
    const theirs = await e.call(e.asked("june"), reviseApp, { app: e.make(), note: "x", jsx: JSX });
    expect(theirs).toEqual({ refused: NOT_THERE });
    const run = e.asked();
    const full = { name: "Full", type: "text/plain", size: MAX_TASK_FILE_BYTES };
    e.commit("file.send", { taskId: run.taskId, ...full, hash: "a".repeat(64) });
    expect(await e.call(run, makeApp, WORKOUT)).toEqual({
      refused: "This chat can't take more files. Send it in a new task.",
    });
  });
});

describe("#6634: a bot proposes a new version", () => {
  it("#8451: a saved page can be redrawn but cannot take collections", async () => {
    const e = await tools();
    const app = e.ok("app.save-page", {
      taskId: e.taskId,
      fileId: e.page(),
      source: "<p>Lifts</p>",
      values: [["goal", "10"]],
    });
    const run = e.asked();
    const redraw = { app, note: "New title", html: "<p>Sets</p>" };
    const adds = [SETS];
    const why = /saved page can't show entries.*new app/;
    expect((await e.call(run, reviseApp, { ...redraw, adds })).refused).toMatch(why);
    expect(
      e.send("app.revise", {
        appId: app,
        botId: "pip",
        kind: "jsx",
        source: JSX,
        note: "Track sets",
        adds,
      }).error,
    ).toMatch(why);
    expect(e.get(app).proposed).toBeNull();
    expect((await e.call(run, reviseApp, redraw)).text).toContain("Version 2");
    // Simulate a proposal left waiting by an older engine.
    e.db
      .prepare("UPDATE app_versions SET adds_json = ? WHERE app_id = ? AND n = 2")
      .run(JSON.stringify(adds), app);
    expect(e.send("app.version.use", { appId: app, n: 2 }).error).toMatch(why);
    expect((await e.call(run, reviseApp, { ...redraw, note: "Title only" })).text).toContain(
      "Version 3",
    );
    e.ok("app.version.use", { appId: app, n: 3 });
    expect(e.get(app)).toMatchObject({ collections: [], values: [["goal", "10"]] });
    // A page that took collections on an older engine still owns the entries on rollback.
    e.db
      .prepare("UPDATE apps SET collections_json = ? WHERE id = ?")
      .run(JSON.stringify(adds), app);
    e.add(app, "first", { weight: 10 });
    e.ok("app.version.use", { appId: app, n: 1 });
    expect(e.rows(app)).toMatchObject([{ id: "first", values: { weight: 10 } }]);
  });

  it("#6634: of a saved app it waits, and touches no entry and no field in use", async () => {
    const e = await tools();
    const app = e.make();
    e.ok("app.save", { appId: app });
    e.add(app, "s1", { weight: 185 });
    const before = [e.rows(app), e.get(app).collections];
    const run = e.asked();
    const note = { key: "note", type: "text" };
    const adds = [{ key: "sets", fields: [note] }];
    const { text } = await e.call(run, reviseApp, {
      ...{ app, note: "Adds notes.", adds, jsx: `${JSX}\n` },
    });
    expect(text).toContain("Version 2 of Lifts waits for the person to use it");
    expect([e.rows(app), e.get(app).collections]).toEqual(before);
    expect(e.get(app)).toMatchObject({ version: 1, proposed: 2 });
    const write = { app, ops: [bench({ note: "Easy" })] };
    expect((await e.call(run, changeAppRecords, write)).refused).toBeDefined();
    // Its next one takes the place of the one that waits, with what that adds.
    const more = {
      app,
      note: "Adds mood.",
      adds: [{ key: "sets", fields: [{ ...note, key: "mood" }] }],
    };
    const edits = [{ find: "Lifts", replace: "Sets" }];
    expect((await e.call(run, reviseApp, { ...more, edits })).text).toContain("Version 3 of Lifts");
    e.ok("app.version.use", { appId: app, n: e.get(app).proposed });
    const keys = e.get(app).collections[0]!.fields.map(({ key }) => key);
    expect(keys.slice(-2)).toEqual(["note", "mood"]);
    expect(e.rows(app)).toMatchObject([{ id: "s1", values: { weight: 185 } }]);
  });

  it("#6634: a field's type is never changed", async () => {
    const e = await tools();
    const app = e.make();
    const adds = [{ key: "sets", fields: [{ key: "weight", type: "text" }] }];
    const input = { app, note: "Words for weight.", adds, jsx: `${JSX}\n` };
    expect((await e.call(e.asked(), reviseApp, input)).refused).toMatch(/weight/i);
    expect(check.seen).toEqual([]);
    expect(e.get(app)).toMatchObject({ version: 1, collections: [SETS] });
  });
});

it("#6634: a routine's run logs an entry, through the engine's own runner and tools", async () => {
  const e = await appSetUp();
  const app = e.make({ name: "Workout tracker" });
  e.ok("app.save", { appId: app });
  const clock = manualClock();
  clock.advance(10_000);
  const input = { app, ops: [bench()] };
  const id = "call-1";
  const agent = new ScriptedAgent({
    turns: [
      [
        { type: "tool", id, tool: "change_app_records", input, tell: true },
        { type: "say", pieces: ["Logged."] },
      ],
    ],
  });
  const { botsRoot } = e;
  // The one it was set up on has a worker of its own.
  e.record().close();
  const record = openTestRecord(e.path, { newId: randomUUID });
  const commit = (kind: string, payload: Given) =>
    record.commit({ id: randomUUID(), kind, payload, at: clock.now(), from: OWNERS });
  const entries = () => record.readApp("app.records", { appId: app }, OWNER);
  const endpoint = createToolEndpoint({ record, botsRoot, home: tempDir("home-"), clock });
  const runner = createTurnRunner({
    ...{ record, live: new Live(), clock, tools: endpoint },
    agents: new Map([["codex", agent]]),
    resolveBot: createBotResolver({ record, botsRoot, rules: TOOLS_RULES }),
  });
  onTestFinished(async () => {
    endpoint.close();
    await runner.close();
  });
  await serve(record, { tools: endpoint, clock, readers: endpoint.readers() });
  const { checkIn } = commit("checkin.create", {
    ...{ botId: "pip", name: "Evening", text: "Log the set I do every day." },
    schedule: { kind: "every", ms: 3_600_000, anchor: 1 },
  }).events[0]!.payload as { checkIn: { id: string } };
  const { events } = commit("checkin.run", { checkInId: checkIn.id });
  const run = events.find(({ kind }) => kind === "checkin.ran")!.payload.run as { taskId: string };
  const worker = record.startWorker({
    handlers: { ...botEffectHandlers(record, botsRoot), ...runner.handlers },
    now: clock.now,
  });
  await worker.drain();
  await vi.waitFor(() =>
    expect(entries()).toMatchObject({
      value: {
        records: [
          { values: { exercise: "Bench press" }, createdBy: { kind: "bot", botId: "pip" } },
        ],
      },
    }),
  );
  // The row under the run says what it did.
  await vi.waitFor(() =>
    expect(JSON.stringify(record.snapshot(run.taskId))).toContain(
      "Added Bench press, 185, to Workout tracker",
    ),
  );
});

// A turn retried after a usage limit asks another bot once (#3863). Ada's turn messages Bo or
// starts a task, then stops on a usage limit and is tried again; the retry makes the same request.
// Each call is made as the tool endpoint makes it, on a record whose turns are reported as the
// runner reports them, so nothing here waits on time.

import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot, type EngineRecord } from "../src/index.ts";
import type { StoredEvent } from "../src/types.ts";
import { messageBot } from "../src/tools/message-bot.ts";
import { messageTask } from "../src/tools/message-task.ts";
import { readTask } from "../src/tools/read-task.ts";
import { listRoutines, pauseRoutine } from "../src/tools/routines.ts";
import { scheduleCheckIn } from "../src/tools/schedule-check-in.ts";
import { startTask } from "../src/tools/start-task.ts";
import { briefHandoff, lateRepliesHandoff } from "../src/turns/handoff.ts";
import {
  MAX_TASKS_PER_TURN,
  type Tool,
  type ToolContext,
  type ToolResult,
} from "../src/tools/tool.ts";
import { recordPath, testRecord } from "./helpers.ts";

const RESET = 50_000;
const ASK = "Which build broke the logs?";

/** What a call returned: its words, and the task it names as started, when it names one. */
const said = (result: ToolResult): { text: string; startedTaskId?: string } =>
  typeof result === "string"
    ? { text: result }
    : result.startedTaskId === undefined
      ? { text: result.text }
      : { text: result.text, startedTaskId: result.startedTaskId };

/** A record with ready bots Ada, Bo and Cy on the default subscription, and Ada's calls. */
function retried() {
  const path = recordPath();
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  onTestFinished(() => record.close());
  const db = new DatabaseSync(path);
  try {
    for (const [id, name] of [
      ["ada", "Ada"],
      ["bo", "Bo"],
      ["cy", "Cy"],
    ]) {
      db.prepare(
        `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
         VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready', 'codex')`,
      ).run(id!, name!);
    }
  } finally {
    db.close();
  }
  let now = 1000;
  // Under the id a tool gives, as the engine's own does: a retry finds what was sent by it.
  const commit = (kind: string, payload: Record<string, unknown>, id: string = randomUUID()) =>
    record.commit({ id, kind, payload, at: ++now });
  const ok = (kind: string, payload: Record<string, unknown>) => {
    const result = commit(kind, payload);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const begin = (turnId: string) => ok("turn.begin", { turnId, subscriptionId: "codex" });

  // As the endpoint keeps one count for each turn of a session.
  const turns = new Map<string, ReturnType<ToolContext["startedThisTurn"]>>();
  /** The tasks the calls named while they still ran, in order (`tellStarted`). */
  const told: string[] = [];
  const botsRoot = tempDir("retry-asks-once-");
  /** Called as a file's bytes are stored to be sent. */
  let stored = (): void => undefined;
  /** Whether a call can wait: false once too many wait already. */
  let room = true;
  /** What Ada's call in `turnId` of `taskId` is given, ended with `signal`. */
  const contextOf = (
    taskId: string,
    turnId: string,
    signal = new AbortController().signal,
  ): ToolContext => {
    return {
      botId: "ada",
      taskId,
      turnId,
      ...(record.view((state) => state.turn(turnId)?.worksOn) && { elsewhere: true }),
      record,
      botsRoot,
      profile: botsRoot,
      taskFiles: botsRoot,
      files: {
        hold: () => stored(),
        release: () => undefined,
      } as unknown as ToolContext["files"],
      sweepFiles: () => undefined,
      signal,
      commit,
      refusal: (kind, payload) => record.refusal({ id: randomUUID(), kind, payload, at: now }),
      waitsFor: (work) => work,
      nextEvent: (match) =>
        new Promise<StoredEvent | undefined>((resolve) => {
          const done = (event: StoredEvent | undefined) => {
            stop();
            signal.removeEventListener("abort", aborted);
            resolve(event);
          };
          const aborted = () => done(undefined);
          const stop = record.subscribe((event) => {
            if (match(event)) done(event);
          });
          if (signal.aborted) return aborted();
          signal.addEventListener("abort", aborted);
        }),
      awaitAnswer: async () => undefined,
      holdWait: () => (room ? () => undefined : undefined),
      startedThisTurn: (id) => {
        const kept = turns.get(id) ?? { count: 0 };
        turns.set(id, kept);
        return kept;
      },
      signInsOf: () => new Map(),
      tellStarted: (started) => told.push(started),
    };
  };
  /** Ada's call of `tool` in `turnId` of `taskId`, ended with `signal`. */
  const call = async (
    taskId: string,
    turnId: string,
    tool: Tool,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ) => said(await tool.run(input as never, contextOf(taskId, turnId, signal)));
  /** Why the same call would be refused now, before anyone is asked. */
  const refusal = (taskId: string, turnId: string, tool: Tool, input: Record<string, unknown>) =>
    tool.refusal!(input as never, contextOf(taskId, turnId));

  /** Ada's task, with the person's message running in its first turn. */
  const ada = () => {
    const taskId = String(ok("task.create", { botId: "ada" }).events[0]?.taskId);
    ok("message.send", { taskId, text: "Find out what broke the logs" });
    const turnId = record.snapshot(taskId).turns[0]!.id;
    begin(turnId);
    return { taskId, turnId };
  };
  /** The turn stops on its subscription's usage limit. */
  const limit = (turnId: string) =>
    ok("turn.end", {
      turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "The usage limit was reached.",
      resetsAt: RESET,
    });
  /** The person's retry of the failed turn, queued at its time and begun: its own turn. */
  const retry = (turnId: string) => {
    ok("turn.retry.schedule", { turnId });
    const { events } = ok("turn.retry", { turnId });
    const queued = events.find((event) => event.kind === "turn.queued");
    const retryTurnId = String(queued?.payload.turnId);
    begin(retryTurnId);
    return retryTurnId;
  };
  /** The tasks of `botId` that Ada's calls started, oldest first. */
  const started = (botId: string) =>
    record
      .shell()
      .tasks.filter((task) => task.botId === botId && task.startedBy?.botId === "ada")
      .sort((one, two) => one.createdAt - two.createdAt);
  const firstTurn = (taskId: string) => record.snapshot(taskId).turns[0]!.id;
  /** The started task's first turn begins and ends `status`, saying `reply` when it finishes. */
  const end = (taskId: string, status: "finished" | "failed" | "stopped", reply = "") => {
    const turnId = firstTurn(taskId);
    begin(turnId);
    if (reply !== "") {
      ok("turn.message", { turnId, messageId: randomUUID(), text: reply, whole: true });
    }
    ok("turn.end", {
      turnId,
      status,
      ...(status === "failed" && { failureKind: "other", failureMessage: "It broke." }),
    });
  };
  const fill = () => {
    room = false;
  };
  const restart = () => {
    record.close();
    record = testRecord(path, { newId: randomUUID });
  };
  return {
    record: () => record,
    /** Changes a kept row, as an earlier choice of the person's left it. */
    write: (sql: string) => {
      const other = new DatabaseSync(path);
      other.exec(sql);
      other.close();
    },
    /** Makes the folders of Ada and Bo, which files go between. */
    folders: () => {
      for (const [id, name] of [
        ["ada", "Ada"],
        ["bo", "Bo"],
      ] as const) {
        createBot(botsRoot, { id, name, agent: "codex", permissions: "full", at: 0 });
      }
    },
    onStored: (then: () => void) => (stored = then),
    /** Writes a file in Ada's folder. */
    writeFile: (name: string, text: string) => writeFileSync(join(botsRoot, "ada", name), text),
    ok,
    call,
    refusal,
    told,
    ada,
    limit,
    retry,
    started,
    firstTurn,
    end,
    fill,
    restart,
  };
}

describe("messages from another computer (#4483)", () => {
  const reason = "You can only message bots on the computer you work on.";

  it("F-124: a remote turn can't reach home or a third computer, even if its bot moves home", async () => {
    const e = retried();
    e.write(
      "UPDATE bots SET works_on = 'laptop' WHERE id = 'ada'; UPDATE bots SET works_on = 'desktop' WHERE id = 'cy'",
    );
    const { taskId, turnId } = e.ada();
    const ask = (bot: string) => e.call(taskId, turnId, messageBot, { bot, message: ASK });
    await expect(ask("Cy")).rejects.toThrow(reason);
    e.write("UPDATE bots SET works_on = NULL WHERE id = 'ada'");
    await expect(ask("Bo")).rejects.toThrow(reason);
    expect(e.started("bo")).toHaveLength(0);
    expect(e.started("cy")).toHaveLength(0);
    const home = e.ada();
    await e.call(home.taskId, home.turnId, messageBot, { bot: "Cy", message: ASK });
    expect(e.started("cy")).toHaveLength(1);
  });

  it("#4483: a remote bot keeps a reply it received at home but can't read further into the other task", async () => {
    const e = retried();
    const a = e.ada();
    await e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: ASK });
    e.ok("turn.end", { turnId: a.turnId, status: "finished" });
    e.end(e.started("bo")[0]!.id, "finished", "A".repeat(9000) + "End.");
    const reply = e
      .record()
      .snapshot(a.taskId)
      .messages.find((m) => m.fromBot === "bo")!;
    const turnId = e.record().view((state) => state.turnOfMessage(reply.id)!.id);
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    e.ok("turn.hand", { turnId });
    e.ok("turn.end", { turnId, status: "finished" });
    e.write("UPDATE bots SET works_on = 'laptop' WHERE id = 'ada'");
    const there = e.ada();
    const read = await e.call(there.taskId, there.turnId, readTask, {
      task_id: a.taskId,
      message_id: reply.id,
    });
    expect(JSON.parse(read.text).messages[0].text).toBe(reply.text);
    const brief = briefHandoff(e.record(), {
      taskId: a.taskId,
      message: reply,
      timeZone: "UTC",
      readTask: true,
      machine: "laptop",
    });
    expect(brief!.handoff).not.toMatch(/for the full reply/i);
    const late = lateRepliesHandoff(e.record(), {
      replies: [reply],
      timeZone: "UTC",
      readRepliesFrom: "laptop",
    });
    expect(late).not.toContain("for the full reply");
  });

  it("#4483: a retry on another computer can't recover a reply from a run at home", async () => {
    const e = retried();
    const a = e.ada();
    const input = { bot: "Bo", message: ASK, wait: true };
    const first = e.call(a.taskId, a.turnId, messageBot, input);
    e.end(e.started("bo")[0]!.id, "finished", "Build 41.");
    await first;
    e.limit(a.turnId);
    // A request made before calls across computers were refused.
    e.write(`UPDATE bots SET works_on = 'laptop' WHERE id = 'ada';
             UPDATE turns SET works_on = 'laptop' WHERE id = '${a.turnId}'`);
    const retry = e.retry(a.turnId);
    expect(e.refusal(a.taskId, retry, messageBot, input)).toBe(reason);
    await expect(e.call(a.taskId, retry, messageBot, input)).rejects.toThrow(reason);
    expect(e.started("bo")).toHaveLength(1);
  });

  it("#4532: a run on the previous computer can't schedule or change a routine", async () => {
    const e = retried();
    e.write("UPDATE bots SET works_on = 'laptop' WHERE id = 'ada'");
    const { taskId, turnId } = e.ada();
    const ask = { every_minutes: 60, text: "Check the build." };
    await e.call(taskId, turnId, scheduleCheckIn, ask);
    const list = await e.call(taskId, turnId, listRoutines, {});
    const routine_id = JSON.parse(list.text).routines[0].id;
    e.write("UPDATE bots SET works_on = NULL WHERE id = 'ada'");
    const next = { ...ask, text: "Report the result." };
    expect(e.refusal(taskId, turnId, scheduleCheckIn, next)).toMatch(/moved/);
    await expect(e.call(taskId, turnId, scheduleCheckIn, next)).rejects.toThrow(/moved/);
    await expect(e.call(taskId, turnId, pauseRoutine, { routine_id })).rejects.toThrow(/moved/);
    expect(e.record().view((state) => state.botMadeCheckIns("ada"))).toBe(1);
    expect(e.record().view((state) => state.checkIn(routine_id)?.enabled)).toBe(true);
    const home = e.ada();
    await e.call(home.taskId, home.turnId, pauseRoutine, { routine_id });
    expect(e.record().view((state) => state.checkIn(routine_id)?.enabled)).toBe(false);
  });

  it("#4483: a run still on another computer can't start or send to its own tasks after moving home", async () => {
    const e = retried();
    e.write("UPDATE bots SET works_on = 'laptop' WHERE id = 'ada'");
    const { taskId, turnId } = e.ada();
    const ask = { handoff: "background", message: "Start" };
    const made = await e.call(taskId, turnId, startTask, ask);
    e.write("UPDATE bots SET works_on = NULL WHERE id = 'ada'");
    const more = { task_id: made.startedTaskId, message: "Go on" };
    await expect(e.call(taskId, turnId, startTask, ask)).rejects.toThrow(/moved/);
    await expect(e.call(taskId, turnId, messageTask, more)).rejects.toThrow(/moved/);
    expect(e.started("ada")).toHaveLength(1);
  });
});

describe("a turn retried after a usage limit asks another bot once (#3863)", () => {
  it("#3863: the reply came before the limit: the retry gets that reply, and Bo got one message and ran once", async () => {
    const e = retried();
    const a = e.ada();
    const first = e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: ASK, wait: true });
    const [bo] = e.started("bo");
    e.end(bo!.id, "finished", "Build 41.");
    expect(await first).toEqual({ text: "Build 41.", startedTaskId: bo!.id });
    e.limit(a.turnId);

    const retryTurn = e.retry(a.turnId);
    const again = e.call(a.taskId, retryTurn, messageBot, { bot: "Bo", message: ASK, wait: true });
    expect(e.started("bo")).toHaveLength(1);
    // The call names no task: the request stays shown once, on the call of the turn that made it.
    expect(await again).toEqual({ text: "Build 41." });
    const shown = e.record().snapshot(bo!.id);
    expect(shown.turns).toHaveLength(1);
    expect(shown.messages.filter((message) => message.role === "person")).toHaveLength(1);
  });

  it("#3844: a call names the task it started at once, while it waits; a retry that finds that task names none", async () => {
    const e = retried();
    const a = e.ada();
    const input = { bot: "Bo", message: ASK, wait: true };
    const first = e.call(a.taskId, a.turnId, messageBot, input);
    const [bo] = e.started("bo");
    expect(e.told).toEqual([bo!.id]);
    e.end(bo!.id, "finished", "Build 41.");
    await first;
    e.limit(a.turnId);
    await e.call(a.taskId, e.retry(a.turnId), messageBot, input);
    expect(e.told).toEqual([bo!.id]);
  });

  it("#3863: the reply comes after the limit: the retry waits on Bo's one run and gets its reply", async () => {
    const e = retried();
    const a = e.ada();
    const cut = new AbortController();
    const first = e.call(
      a.taskId,
      a.turnId,
      messageBot,
      { bot: "Bo", message: ASK, wait: true },
      cut.signal,
    );
    const [bo] = e.started("bo");
    // Ada's turn stops on its limit while the call waits, and the call ends with it.
    e.limit(a.turnId);
    cut.abort();
    expect((await first).text).toMatch(/did not come in time/);

    const retryTurn = e.retry(a.turnId);
    const again = e.call(a.taskId, retryTurn, messageBot, { bot: "Bo", message: ASK, wait: true });
    expect(e.started("bo")).toHaveLength(1);
    e.end(bo!.id, "finished", "Build 41.");
    expect(await again).toEqual({ text: "Build 41." });
    expect(e.record().snapshot(bo!.id).turns).toHaveLength(1);
  });

  it("#3863: the first call didn't wait: the retry, though it asks to wait, gets the task it asked in, and Bo's reply starts exactly one turn", async () => {
    const e = retried();
    const a = e.ada();
    await e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: ASK });
    const [bo] = e.started("bo");
    e.limit(a.turnId);

    const retryTurn = e.retry(a.turnId);
    // Bo is still at it: the reply comes back by itself, so nothing waits for it here too.
    expect(
      await e.call(a.taskId, retryTurn, messageBot, { bot: "Bo", message: ASK, wait: true }),
    ).toEqual({ text: `Started task ${bo!.id} of Bo.` });
    expect(e.started("bo")).toHaveLength(1);
    const before = e.record().snapshot(a.taskId).turns.length;
    e.end(bo!.id, "finished", "Build 41.");
    const after = e.record().snapshot(a.taskId);
    expect(after.turns).toHaveLength(before + 1);
    expect(after.messages.filter((message) => message.fromBot === "bo")).toMatchObject([
      { text: "Build 41.", fromTask: bo!.id },
    ]);
  });

  it("#3863: a first request taken back is asked again, and the person's own message in its task is never taken for it", async () => {
    const e = retried();
    const a = e.ada();
    await e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: "Check the old logs." });
    const [bo] = e.started("bo");
    // The person takes Ada's request back before Bo began, and asks something of their own there.
    const { messageId } = e.record().snapshot(bo!.id).turns[0]!;
    e.ok("queued.cancel", { messageId });
    e.ok("message.send", { taskId: bo!.id, text: ASK });
    expect(
      e
        .record()
        .snapshot(bo!.id)
        .messages.map((message) => message.text),
    ).toEqual([ASK]);
    e.limit(a.turnId);

    const retryTurn = e.retry(a.turnId);
    const same = await e.call(a.taskId, retryTurn, messageBot, { bot: "Bo", message: ASK });
    const back = await e.call(a.taskId, retryTurn, messageBot, {
      bot: "Bo",
      message: "Check the old logs.",
    });
    expect(e.started("bo")).toHaveLength(3);
    expect(same.startedTaskId).toBe(e.started("bo")[1]?.id);
    expect(back.startedTaskId).toBe(e.started("bo")[2]?.id);
  });

  it("#3863: the reply never comes: the retry is told the task it asked in, and Bo's one run is still the only one", async () => {
    const e = retried();
    const a = e.ada();
    const first = await e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: ASK });
    const [bo] = e.started("bo");
    expect(first).toEqual({ text: `Started task ${bo!.id} of Bo.`, startedTaskId: bo!.id });
    e.limit(a.turnId);

    const retryTurn = e.retry(a.turnId);
    expect(await e.call(a.taskId, retryTurn, messageBot, { bot: "Bo", message: ASK })).toEqual({
      text: `Started task ${bo!.id} of Bo.`,
    });
    expect(e.started("bo")).toHaveLength(1);
    expect(
      e
        .record()
        .snapshot(bo!.id)
        .turns.map((turn) => turn.status),
    ).toEqual(["queued"]);
  });

  for (const status of ["failed", "stopped"] as const) {
    it(`#3863: Bo's run ${status}: the retry is told so, as the first call would have been, and nothing runs again`, async () => {
      const e = retried();
      const a = e.ada();
      const first = e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: ASK, wait: true });
      const [bo] = e.started("bo");
      e.end(bo!.id, status);
      await first;
      e.limit(a.turnId);

      const retryTurn = e.retry(a.turnId);
      const again = e.call(a.taskId, retryTurn, messageBot, {
        bot: "Bo",
        message: ASK,
        wait: true,
      });
      expect(e.started("bo")).toHaveLength(1);
      expect(await again).toEqual({
        text: `Started task ${bo!.id} of Bo. Its turn ended ${status} without a reply.`,
      });
      expect(e.record().snapshot(bo!.id).turns).toHaveLength(1);
    });
  }

  it("#3863: Bo's run stopped on the usage limit too: the retry asks Bo again, and a later retry finds that request", async () => {
    const e = retried();
    const a = e.ada();
    const first = e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: ASK, wait: true });
    const bosTurn = e.firstTurn(e.started("bo")[0]!.id);
    e.ok("turn.begin", { turnId: bosTurn, subscriptionId: "codex" });
    e.limit(bosTurn);
    await first;
    // Nothing tries Bo's run again: it answered a bot, not a person.
    expect(() => e.ok("turn.retry.schedule", { turnId: bosTurn })).toThrow();
    e.limit(a.turnId);

    const once = e.retry(a.turnId);
    const again = e.call(a.taskId, once, messageBot, { bot: "Bo", message: ASK, wait: true });
    const second = e.started("bo")[1]!;
    e.end(second.id, "finished", "Build 41.");
    expect(await again).toEqual({ text: "Build 41.", startedTaskId: second.id });
    e.limit(once);

    const twice = e.retry(once);
    expect(await e.call(a.taskId, twice, messageBot, { bot: "Bo", message: ASK })).toEqual({
      text: "Build 41.",
    });
    expect(e.started("bo")).toHaveLength(2);
  });

  it("#6522: a retry finds the original indented brief even after the sender trims it", async () => {
    const e = retried();
    const a = e.ada();
    const message = `    ${ASK}\n`;
    await e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message });
    const [bo] = e.started("bo");
    expect(e.record().snapshot(bo!.id).messages[0]!.text).toBe(message);
    e.limit(a.turnId);

    const retry = e.retry(a.turnId);
    const found = await e.call(a.taskId, retry, messageBot, { bot: "Bo", message: ASK });
    expect(found).toEqual({ text: `Started task ${bo!.id} of Bo.` });
    expect(e.started("bo")).toHaveLength(1);
  });

  it("#6522: of two briefs that differ only in their first line's indentation, a retry gets each its own answer, whichever it asks first", async () => {
    const steps = "run: build\n    then: test";
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      const e = retried();
      e.folders();
      e.writeFile("job.yml", steps);
      const a = e.ada();
      const asked = [`    ${steps}`, steps].map((message) => ({
        ...{ bot: "Bo", message, wait: true },
        files: ["job.yml"],
      }));
      for (const [i, input] of asked.entries()) {
        const first = e.call(a.taskId, a.turnId, messageBot, input);
        await expect.poll(() => e.started("bo").length).toBe(i + 1);
        e.end(e.started("bo")[i]!.id, "finished", `Answer ${i}`);
        expect((await first).text).toBe(`Answer ${i}`);
      }
      e.limit(a.turnId);

      const retry = e.retry(a.turnId);
      for (const i of order)
        expect(await e.call(a.taskId, retry, messageBot, asked[i]!)).toEqual({
          text: `Answer ${i}`,
        });
      expect(e.started("bo")).toHaveLength(2);
    }
  });

  it("#6522: a retry with another first-line indentation, or like two earlier requests, asks again", async () => {
    const steps = "run: build\n    then: test";
    const e = retried();
    const a = e.ada();
    const send = (turnId: string, message: string) =>
      e.call(a.taskId, turnId, messageBot, { bot: "Bo", message });
    for (const message of [`    ${steps}`, ASK, `${ASK}\n`]) await send(a.turnId, message);
    const [indented, plain, broken] = e.started("bo");
    e.limit(a.turnId);

    const retry = e.retry(a.turnId);
    expect((await send(retry, steps)).startedTaskId).toBe(e.started("bo")[3]!.id);
    expect((await send(retry, ` ${ASK}`)).startedTaskId).toBe(e.started("bo")[4]!.id);
    // None of them was taken for the ones the first attempt made.
    for (const [message, task] of [
      [`    ${steps}`, indented],
      [`${ASK}\n`, broken],
      [ASK, plain],
    ] as const)
      expect(await send(retry, message)).toEqual({ text: `Started task ${task!.id} of Bo.` });
    expect(e.started("bo")).toHaveLength(5);
  });

  it("#3863: a retry that asks something different, or asks a different bot, makes a new request", async () => {
    const e = retried();
    const a = e.ada();
    await e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: ASK });
    e.limit(a.turnId);

    const retryTurn = e.retry(a.turnId);
    const other = await e.call(a.taskId, retryTurn, messageBot, {
      bot: "Bo",
      message: "Which build fixed the logs?",
    });
    const toCy = await e.call(a.taskId, retryTurn, messageBot, { bot: "Cy", message: ASK });
    expect(e.started("bo")).toHaveLength(2);
    expect(e.started("cy")).toHaveLength(1);
    expect(other.startedTaskId).toBe(e.started("bo")[1]?.id);
    expect(toCy.startedTaskId).toBe(e.started("cy")[0]?.id);
  });

  it("#4325: a retry finds a message by its files too: the same ones go once, and another name, other bytes or none is a new message", async () => {
    const e = retried();
    e.folders();
    e.writeFile("report.pdf", "%PDF one");
    e.writeFile("copy.pdf", "%PDF one");
    const a = e.ada();
    const send = (turnId: string, files?: string[]) =>
      e.call(a.taskId, turnId, messageBot, { bot: "Bo", message: ASK, ...(files && { files }) });
    await send(a.turnId, ["report.pdf"]);
    e.limit(a.turnId);
    const retry = e.retry(a.turnId);
    await send(retry);
    await send(retry, ["copy.pdf"]);
    expect(e.started("bo")).toHaveLength(3);
    const [first] = e.started("bo");
    expect(await send(retry, ["report.pdf"])).toEqual({ text: `Started task ${first!.id} of Bo.` });
    expect(e.started("bo")).toHaveLength(3);
    e.limit(retry);
    e.writeFile("report.pdf", "%PDF two");
    await send(e.retry(retry), ["report.pdf"]);
    expect(e.started("bo")).toHaveLength(4);
  });

  it("#4325: a run stopped while a message's files are read again sends nothing", async () => {
    const e = retried();
    e.folders();
    e.writeFile("report.pdf", "%PDF one");
    const a = e.ada();
    e.onStored(() => e.ok("turn.stop", { turnId: a.turnId }));
    const sending = e.call(a.taskId, a.turnId, messageBot, {
      bot: "Bo",
      message: ASK,
      files: ["report.pdf"],
    });
    await expect(sending).rejects.toThrow("This run was stopped or ended first. Nothing was sent.");
    expect(e.started("bo")).toEqual([]);
  });

  it("#4325: a turn that started its five tasks keeps no bytes of a sixth's files, and a retry still finds the one it sent", async () => {
    const e = retried();
    e.folders();
    e.writeFile("report.pdf", "%PDF one");
    const a = e.ada();
    let kept = 0;
    e.onStored(() => void (kept += 1));
    const send = (turnId: string, message: string) =>
      e.call(a.taskId, turnId, messageBot, { bot: "Bo", message, files: ["report.pdf"] });
    for (let n = 0; n < MAX_TASKS_PER_TURN; n++) await send(a.turnId, `${ASK} ${n}`);
    expect(kept).toBe(MAX_TASKS_PER_TURN);
    await expect(send(a.turnId, "One more.")).rejects.toThrow("already started or sent to 5 tasks");
    expect(kept).toBe(MAX_TASKS_PER_TURN);
    e.limit(a.turnId);
    const retry = e.retry(a.turnId);
    for (let n = 0; n < MAX_TASKS_PER_TURN; n++) await send(retry, `New ${n}`);
    const [first] = e.started("bo");
    expect(await send(retry, `${ASK} 0`)).toEqual({ text: `Started task ${first!.id} of Bo.` });
  });

  it("#4325: a bot's chat says its runs are used only when that alone stopped a message with files", async () => {
    const e = retried();
    e.folders();
    e.writeFile("report.pdf", "%PDF one");
    e.ok("task.main.check", {});
    const a = e.ada();
    const send = (turnId: string, file: string) =>
      e.call(a.taskId, turnId, messageBot, { bot: "Bo", message: ASK, files: [file] });
    const lines = () => {
      const main = e.record().view((state) => state.mainTask("bo")!.id);
      return e
        .record()
        .snapshot(main)
        .messages.filter((message) => message.runsUsed !== undefined);
    };
    await send(a.turnId, "report.pdf");
    e.ok("bot.update", { botId: "bo", runsADay: 1 });
    e.limit(a.turnId);
    const retry = e.retry(a.turnId);
    // Sent before the runs were used, so nothing is stopped.
    const [first] = e.started("bo");
    expect(await send(retry, "report.pdf")).toEqual({ text: `Started task ${first!.id} of Bo.` });
    expect(lines()).toEqual([]);
    // Stopped by its file.
    await expect(send(retry, "gone.pdf")).rejects.toThrow("gone.pdf isn't in your folder.");
    expect(lines()).toEqual([]);
    await expect(send(retry, "report.pdf")).rejects.toThrow("Bo has used its 1 run for today.");
    expect(lines()).toHaveLength(1);
    expect(e.started("bo")).toHaveLength(1);
  });

  it("#3863: two retries in a row find the one request the first turn made", async () => {
    const e = retried();
    const a = e.ada();
    await e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: ASK });
    const [bo] = e.started("bo");
    e.limit(a.turnId);
    const once = e.retry(a.turnId);
    await e.call(a.taskId, once, messageBot, { bot: "Bo", message: ASK });
    e.limit(once);

    const twice = e.retry(once);
    expect(await e.call(a.taskId, twice, messageBot, { bot: "Bo", message: ASK })).toEqual({
      text: `Started task ${bo!.id} of Bo.`,
    });
    expect(e.started("bo")).toHaveLength(1);
  });

  it("#3863: the same message sent twice on purpose in one turn stays two, and a retry finds each once", async () => {
    const e = retried();
    const a = e.ada();
    for (let i = 0; i < 2; i++) {
      await e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: ASK });
    }
    const [one, two] = e.started("bo");
    expect([one, two].every(Boolean)).toBe(true);
    e.limit(a.turnId);

    const retryTurn = e.retry(a.turnId);
    const texts: { text: string; startedTaskId?: string }[] = [];
    for (let i = 0; i < 3; i++) {
      texts.push(await e.call(a.taskId, retryTurn, messageBot, { bot: "Bo", message: ASK }));
    }
    const three = e.started("bo")[2];
    expect(e.started("bo")).toHaveLength(3);
    expect(texts).toEqual([
      { text: `Started task ${one!.id} of Bo.` },
      { text: `Started task ${two!.id} of Bo.` },
      { text: `Started task ${three!.id} of Bo.`, startedTaskId: three!.id },
    ]);
  });

  it("#3863: the engine restarted between the limit and the retry: the retry still finds the request", async () => {
    const e = retried();
    const a = e.ada();
    await e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: ASK });
    const [bo] = e.started("bo");
    e.limit(a.turnId);
    e.restart();

    const retryTurn = e.retry(a.turnId);
    expect(await e.call(a.taskId, retryTurn, messageBot, { bot: "Bo", message: ASK })).toEqual({
      text: `Started task ${bo!.id} of Bo.`,
    });
    expect(e.started("bo")).toHaveLength(1);
  });

  it("#3863: a task a retry would start again is found too, and no second task is started", async () => {
    const e = retried();
    const a = e.ada();
    const input = { handoff: "background", message: "Draft the release notes" };
    const first = await e.call(a.taskId, a.turnId, startTask, input);
    const [own] = e.started("ada");
    expect(first).toEqual({ text: `Started task ${own!.id}.`, startedTaskId: own!.id });
    e.limit(a.turnId);

    const retryTurn = e.retry(a.turnId);
    expect(await e.call(a.taskId, retryTurn, startTask, input)).toEqual({
      text: `Started task ${own!.id}.`,
    });
    expect(e.started("ada")).toHaveLength(1);
    expect(e.record().snapshot(own!.id).turns).toHaveLength(1);
  });

  it("#4168: a request a retry finds isn't refused before its card, though the retry has started its five tasks", async () => {
    const e = retried();
    const a = e.ada();
    const asked = { bot: "Bo", message: ASK };
    await e.call(a.taskId, a.turnId, messageBot, asked);
    e.limit(a.turnId);

    const retryTurn = e.retry(a.turnId);
    for (let n = 0; n < MAX_TASKS_PER_TURN; n++) {
      await e.call(a.taskId, retryTurn, messageBot, { bot: "Cy", message: `Part ${n}` });
    }
    const full = `This turn has already started or sent to ${MAX_TASKS_PER_TURN} tasks, the most one turn may.`;
    expect(e.refusal(a.taskId, retryTurn, messageBot, { bot: "Bo", message: "Another" })).toBe(
      full,
    );
    // Asking leaves the request to be found: the call after it still gets the first one's task.
    expect(e.refusal(a.taskId, retryTurn, messageBot, asked)).toBeUndefined();
    expect(await e.call(a.taskId, retryTurn, messageBot, asked)).toEqual({
      text: `Started task ${e.started("bo")[0]!.id} of Bo.`,
    });
    expect(e.started("bo")).toHaveLength(1);
  });

  it("#3863: Try again on a failed run sends the message again, and its run asks afresh", async () => {
    const e = retried();
    const a = e.ada();
    await e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: ASK });
    e.limit(a.turnId);

    // Try again is a new message of the same words: its turn is no retry.
    e.ok("message.send", { taskId: a.taskId, text: "Find out what broke the logs" });
    const fresh = e.record().snapshot(a.taskId).turns.at(-1)!;
    expect(fresh.retryOf).toBeUndefined();
    e.ok("turn.begin", { turnId: fresh.id, subscriptionId: "codex" });
    const again = await e.call(a.taskId, fresh.id, messageBot, { bot: "Bo", message: ASK });
    expect(e.started("bo")).toHaveLength(2);
    expect(again.startedTaskId).toBe(e.started("bo")[1]?.id);
  });

  /** Ada's calls to Bo that her chat shows as sent. */
  const sent = (e: ReturnType<typeof retried>, taskId: string) =>
    e
      .record()
      .snapshot(taskId)
      .items.filter((item) => item.messagedBotId === "bo");
  /** The engine's own call of `message_bot`, reported at work as the runner reports it. */
  const atWork = (e: ReturnType<typeof retried>, turnId: string, itemId: string, bot: string) =>
    e.ok("turn.item", {
      turnId,
      itemId,
      kind: "tool_call",
      status: "running",
      title: "clawtrate: message_bot",
      engineTool: "message_bot",
      input: { bot, message: ASK },
    });

  it("#4233: two waiting calls the limit cut off each show the request they made, by the bot they named", async () => {
    const e = retried();
    const a = e.ada();
    atWork(e, a.turnId, "to-cy", "Cy");
    void e.call(a.taskId, a.turnId, messageBot, { bot: "Cy", message: ASK, wait: true });
    atWork(e, a.turnId, "to-bo", "bo");
    void e.call(a.taskId, a.turnId, messageBot, { bot: "bo", message: ASK, wait: true });
    e.limit(a.turnId);
    const items = e.record().snapshot(a.taskId).items;
    expect(items).toMatchObject([
      { id: "to-cy", status: "completed", messagedBotId: "cy", asked: ASK },
      { id: "to-bo", status: "completed", messagedBotId: "bo", asked: ASK },
    ]);
    expect(items.map((item) => item.startedTaskId)).toEqual([
      e.started("cy")[0]!.id,
      e.started("bo")[0]!.id,
    ]);
  });

  it("#4233: a request whose call the engine can't tell is shown once, on a row of its own", async () => {
    const e = retried();
    const a = e.ada();
    void e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: ASK, wait: true });
    e.limit(a.turnId);
    const [bo] = e.started("bo");
    expect(sent(e, a.taskId)).toMatchObject([
      { turnId: a.turnId, status: "completed", startedTaskId: bo!.id, asked: ASK },
    ]);
    const retryTurn = e.retry(a.turnId);
    await e.call(a.taskId, retryTurn, messageBot, { bot: "Bo", message: ASK });
    e.limit(retryTurn);
    expect(sent(e, a.taskId)).toHaveLength(1);
  });

  for (const status of ["failed", "stopped"] as const) {
    it(`#4233: a retry that ${status} while its call stays open still has the reply come back, once`, async () => {
      const e = retried();
      const a = e.ada();
      const cut = new AbortController();
      const input = { bot: "Bo", message: ASK, wait: true };
      const first = e.call(a.taskId, a.turnId, messageBot, input, cut.signal);
      const [bo] = e.started("bo");
      e.limit(a.turnId);
      cut.abort();
      await first;

      const retryTurn = e.retry(a.turnId);
      // Its program never closes this call.
      void e.call(a.taskId, retryTurn, messageBot, input);
      if (status === "failed") e.limit(retryTurn);
      else e.ok("turn.end", { turnId: retryTurn, status });
      e.end(bo!.id, "finished", "Build 41.");
      const { messages } = e.record().snapshot(a.taskId);
      expect(messages.filter((message) => message.fromBot === "bo")).toMatchObject([
        { text: "Build 41.", fromTask: bo!.id },
      ]);
    });
  }

  it("#4233: the engine stops while a retry waits for a run not begun: the reply still comes back, once", async () => {
    const e = retried();
    const a = e.ada();
    const cut = new AbortController();
    const first = e.call(
      a.taskId,
      a.turnId,
      messageBot,
      { bot: "Bo", message: ASK, wait: true },
      cut.signal,
    );
    const [bo] = e.started("bo");
    e.limit(a.turnId);
    cut.abort();
    await first;

    const retryTurn = e.retry(a.turnId);
    e.ok("turn.hand", { turnId: retryTurn });
    void e.call(a.taskId, retryTurn, messageBot, { bot: "Bo", message: ASK, wait: true });
    // The process ends with the call still waiting, so nothing of the call is told.
    e.restart();
    e.ok("turns.recover", {});
    expect(e.record().snapshot(a.taskId).turns.at(-1)).toMatchObject({ status: "stopped" });
    e.end(bo!.id, "finished", "Build 41.");
    const { messages } = e.record().snapshot(a.taskId);
    expect(messages.filter((message) => message.fromBot === "bo")).toMatchObject([
      { text: "Build 41.", fromTask: bo!.id },
    ]);
  });
});

describe("a message to a task of the bot's own, on a record (#4327)", () => {
  const TOO_DEEP = /^This message comes from a chain of 3 tasks/;
  const WAITS =
    "That task is waiting to run again after a plan's limit, so nothing can be sent to it now.";
  const planned = async () => {
    const e = retried();
    const a = e.ada();
    /** A task Ada's turn starts. */
    const start = async (message: string) => {
      await e.call(a.taskId, a.turnId, startTask, { handoff: "background", message });
      return e.started("ada").at(-1)!.id;
    };
    /** The task's newest turn, begun. */
    const next = (taskId: string) => {
      const turnId = e.record().snapshot(taskId).turns.at(-1)!.id;
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      return turnId;
    };
    const finish = (turnId: string) => e.ok("turn.end", { turnId, status: "finished" });
    const newest = (taskId: string) => e.record().snapshot(taskId).messages.at(-1);
    return { e, a, start, next, finish, newest };
  };

  it("#4327: a reply that comes back keeps the depth of the turn that asked, so two tasks and another bot can't go on and on", async () => {
    const { e, start, next, finish, newest } = await planned();
    const garden = await start("Plan the garden.");
    const pots = await start("Plan the pots.");
    e.end(pots, "finished");
    const first = next(garden);
    await e.call(garden, first, messageTask, { task_id: pots, message: "Water the pots." });
    finish(first);
    // The turn that message starts asks Bo, and Bo's reply comes back and starts another.
    const second = next(pots);
    await e.call(pots, second, messageBot, { bot: "Bo", message: "Which water?" });
    finish(second);
    e.end(e.started("bo")[0]!.id, "finished", "Rain water.");
    expect(newest(pots)).toMatchObject({ text: "Rain water.", fromBot: "bo" });
    const answered = next(pots);
    const beds = { task_id: garden, message: "Water the beds." };
    expect(e.refusal(pots, answered, messageTask, beds)).toBeUndefined();
    await e.call(pots, answered, messageTask, beds);
    finish(answered);
    // One deeper than the turn the reply started, as deep as a chain goes.
    const deepest = next(garden);
    const again = { task_id: pots, message: "Water the pots again." };
    expect(e.refusal(garden, deepest, messageTask, again)).toMatch(TOO_DEEP);
    await expect(
      e.call(garden, deepest, messageBot, { bot: "Bo", message: "And now?" }),
    ).rejects.toThrow(/chain of 3 tasks/);
    e.restart();
    expect(e.refusal(garden, deepest, messageTask, again)).toMatch(TOO_DEEP);
    await expect(e.call(garden, deepest, messageTask, again)).rejects.toThrow(TOO_DEEP);
    expect(newest(pots)).toMatchObject({ text: "Rain water." });
  });

  it("#4327: a message to a task whose retry waits is refused, scheduled or queued, and the retry still runs", async () => {
    const { e, a, start, next, newest } = await planned();
    const garden = await start("Plan the garden.");
    e.end(garden, "finished");
    e.ok("message.send", { taskId: garden, text: "Count the pots." });
    const failed = next(garden);
    e.limit(failed);
    e.ok("turn.retry.schedule", { turnId: failed });
    const send = { task_id: garden, message: "Water the beds." };
    const refused = async () => {
      expect(e.refusal(a.taskId, a.turnId, messageTask, send)).toBe(WAITS);
      await expect(e.call(a.taskId, a.turnId, messageTask, send)).rejects.toThrow(WAITS);
      expect(newest(garden)).toMatchObject({ text: "Count the pots." });
    };
    await refused();
    e.ok("turn.retry", { turnId: failed });
    await refused();
    const retryTurn = next(garden);
    expect(e.record().view((state) => state.turn(retryTurn))).toMatchObject({
      status: "running",
      retryOf: failed,
    });
    // Once the retry runs, a message waits behind it as behind any turn.
    expect(await e.call(a.taskId, a.turnId, messageTask, send)).toEqual({
      text: `Sent to task ${garden}.`,
    });
  });
});

describe("a turn retried after a usage limit sends to its own task once (#4327)", () => {
  const WATER = "Water the beds.";
  /** Ada's turn, with a task of its own it started, and what it has sent there since. */
  const gardening = async () => {
    const e = retried();
    const a = e.ada();
    await e.call(a.taskId, a.turnId, startTask, { handoff: "background", message: "Plan it." });
    const garden = e.started("ada")[0]!.id;
    const send = (turnId: string, message = WATER, task_id = garden) =>
      e.call(a.taskId, turnId, messageTask, { task_id, message });
    const sent = (taskId = garden) =>
      e
        .record()
        .snapshot(taskId)
        .messages.filter((message) => message.role === "person")
        .slice(1)
        .map((message) => message.text);
    return { e, a, garden, send, sent, told: { text: `Sent to task ${garden}.` } };
  };

  it("#4327: a retry that makes the same call is told it was sent, and sends nothing, after two retries and a restart too", async () => {
    const { e, a, send, sent, told } = await gardening();
    expect(await send(a.turnId)).toEqual(told);
    e.limit(a.turnId);
    const once = e.retry(a.turnId);
    // The words are kept without the blanks at their ends, so they are the same here too.
    expect(await send(once, `${WATER}\n`)).toEqual(told);
    e.limit(once);
    e.restart();
    expect(await send(e.retry(once))).toEqual(told);
    expect(sent()).toEqual([WATER]);
  });

  it("#4327: the same words sent twice on purpose stay two, and a retry finds each once", async () => {
    const { e, a, send, sent, told } = await gardening();
    for (let n = 0; n < 2; n++) await send(a.turnId);
    expect(sent()).toEqual([WATER, WATER]);
    e.limit(a.turnId);
    const retryTurn = e.retry(a.turnId);
    for (let n = 0; n < 2; n++) expect(await send(retryTurn)).toEqual(told);
    expect(sent()).toHaveLength(2);
    expect(await send(retryTurn)).toEqual(told);
    expect(sent()).toHaveLength(3);
  });

  it("#4327: other words, and the same words to another of its tasks, are sent", async () => {
    const { e, a, garden, send, sent } = await gardening();
    await e.call(a.taskId, a.turnId, startTask, { handoff: "background", message: "Tidy." });
    const shed = e.started("ada").find((task) => task.id !== garden)!.id;
    await send(a.turnId);
    e.limit(a.turnId);
    const retryTurn = e.retry(a.turnId);
    await send(retryTurn, "Order the seeds.");
    await send(retryTurn, WATER, shed);
    expect(sent()).toEqual([WATER, "Order the seeds."]);
    expect(sent(shed)).toEqual([WATER]);
  });

  it("#4327: a message a retry finds counts against no limit, and isn't refused when the retry has sent its five or its task was archived", async () => {
    const { e, a, garden, send, sent, told } = await gardening();
    await send(a.turnId);
    e.end(garden, "finished");
    const run = e.record().snapshot(garden).turns.at(-1)!.id;
    e.ok("turn.begin", { turnId: run, subscriptionId: "codex" });
    e.ok("turn.end", { turnId: run, status: "finished" });
    e.limit(a.turnId);
    const retryTurn = e.retry(a.turnId);
    for (let n = 1; n <= MAX_TASKS_PER_TURN; n++) await send(retryTurn, `Part ${n}`);
    const refusal = (message: string) =>
      e.refusal(a.taskId, retryTurn, messageTask, { task_id: garden, message });
    expect(refusal("Another")).toMatch(/^This turn has already started or sent to 5 tasks/);
    e.ok("task.archive", { taskId: garden, stop: true });
    // Asking leaves the message to be found: the call after it still finds it.
    expect(refusal(WATER)).toBeUndefined();
    const before = sent();
    expect(await send(retryTurn)).toEqual(told);
    expect(sent()).toEqual(before);
  });

  it("#4327: a message a retry finds leaves the retry all its five", async () => {
    const { e, a, send, sent } = await gardening();
    await send(a.turnId);
    e.limit(a.turnId);
    const retryTurn = e.retry(a.turnId);
    await send(retryTurn);
    for (let n = 1; n <= MAX_TASKS_PER_TURN; n++) await send(retryTurn, `Part ${n}`);
    expect(sent()).toHaveLength(1 + MAX_TASKS_PER_TURN);
  });

  it("#4327: a message taken back before its run began, or whose run stopped on a usage limit too, is sent again", async () => {
    const { e, a, garden, send, sent } = await gardening();
    const lastRun = () => e.record().snapshot(garden).turns.at(-1)!.id;
    await send(a.turnId, "Order the seeds.");
    e.ok("queued.cancel", { messageId: e.record().snapshot(garden).turns.at(-1)!.messageId });
    expect(sent()).toEqual([]);
    e.end(garden, "finished");
    await send(a.turnId);
    e.ok("turn.begin", { turnId: lastRun(), subscriptionId: "codex" });
    e.limit(lastRun());
    e.limit(a.turnId);
    const retryTurn = e.retry(a.turnId);
    await send(retryTurn, "Order the seeds.");
    await send(retryTurn);
    expect(sent()).toEqual([WATER, "Order the seeds.", WATER]);
  });

  it("#4327: Try again on a failed run is no retry, so its run sends the message again", async () => {
    const { e, a, send, sent } = await gardening();
    await send(a.turnId);
    e.limit(a.turnId);
    e.ok("message.send", { taskId: a.taskId, text: "Find out what broke the logs" });
    const fresh = e.record().snapshot(a.taskId).turns.at(-1)!.id;
    e.ok("turn.begin", { turnId: fresh, subscriptionId: "codex" });
    await send(fresh);
    expect(sent()).toEqual([WATER, WATER]);
  });
});

describe("a message reads Replied only once the bot that asked was given the reply (#3844)", () => {
  const WAITS = { bot: "Bo", message: ASK, wait: true };
  /** What the item of the call that started `taskId` says of the reply. */
  const says = (e: ReturnType<typeof retried>, taskId: string) =>
    e.record().view((state) => state.targetEnd(taskId));
  /** Ada's turn that answers a reply that came back, running, and what Ada's task is told in it. */
  const answering = async () => {
    const e = retried();
    const a = e.ada();
    await e.call(a.taskId, a.turnId, messageBot, { bot: "Cy", message: "Is it you?" });
    e.ok("turn.end", { turnId: a.turnId, status: "finished" });
    e.end(e.started("cy")[0]!.id, "finished", "No.");
    const turnId = e.record().snapshot(a.taskId).turns.at(-1)!.id;
    expect(turnId).not.toBe(a.turnId);
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    const told: unknown[] = [];
    e.record().subscribe((event) => {
      if (event.kind === "handoff.target" && event.taskId === a.taskId) told.push(event.payload);
    });
    return { e, taskId: a.taskId, turnId, told };
  };

  it("#3844: a call that waited and was given the reply reads Replied, told once and as read again", async () => {
    const { e, taskId, turnId, told } = await answering();
    const reply = e.call(taskId, turnId, messageBot, WAITS);
    const bo = e.started("bo")[0]!.id;
    e.end(bo, "finished", "Build 41.");
    expect((await reply).text).toBe("Build 41.");
    expect(told).toEqual([{ taskId: bo, targetState: "open", targetEnd: "replied" }]);
    expect(says(e, bo)).toBe("replied");
    e.restart();
    expect(says(e, bo)).toBe("replied");
  });

  it("#6331: a reply with no words is no reply, told once and as read again", async () => {
    const { e, taskId, turnId, told } = await answering();
    const reply = e.call(taskId, turnId, messageBot, WAITS);
    const bo = e.started("bo")[0]!.id;
    e.end(bo, "finished");
    await reply;
    expect(told).toEqual([{ taskId: bo, targetState: "open", targetEnd: "no-reply" }]);
    expect(says(e, bo)).toBe("no-reply");
    e.restart();
    expect(says(e, bo)).toBe("no-reply");
  });

  it("#3844: a call that didn't wait, in a turn that answers a reply, is told no reply of its own: that comes back as a message", async () => {
    const { e, taskId, turnId, told } = await answering();
    await e.call(taskId, turnId, messageBot, { bot: "Bo", message: ASK });
    const bo = e.started("bo")[0]!.id;
    e.end(bo, "finished", "Build 41.");
    expect(told).toEqual([]);
    expect(says(e, bo)).toBeUndefined();
    const { messages } = e.record().snapshot(taskId);
    expect(messages.filter((message) => message.fromTask === bo)).toMatchObject([
      { text: "Build 41.", turnId: null },
    ]);
  });

  it("#3844: a call that asked to wait when too many waited already, in such a turn, never reads Replied", async () => {
    const { e, taskId, turnId, told } = await answering();
    e.fill();
    expect((await e.call(taskId, turnId, messageBot, WAITS)).text).toMatch(/It did not wait/);
    const bo = e.started("bo")[0]!.id;
    e.end(bo, "finished", "Build 41.");
    expect(told).toEqual([]);
    expect(says(e, bo)).toBeUndefined();
  });

  it("#6493: the limit of a turn that answers a reply leaves alone the run it asked with no wait, though that reply doesn't come back", async () => {
    const { e, taskId, turnId } = await answering();
    await e.call(taskId, turnId, messageBot, { bot: "Bo", message: ASK });
    const blocked = e.firstTurn(e.started("bo")[0]!.id);
    e.ok("turn.begin", { turnId: blocked, subscriptionId: "codex" });
    const card = { requestId: "card", kind: "approval", prompt: "Read?", options: [] };
    e.ok("turn.request", { turnId: blocked, ...card, status: "open" });
    const { events } = e.ok("turn.limit", { turnId, blocked: [blocked] });
    expect(events.map(({ kind }) => kind)).toEqual(["turn.stopping"]);
  });

  it("#3844: a reply that came after a restart ended the wait never reads Replied", () => {
    const e = retried();
    const a = e.ada();
    // The wait goes with the engine: nothing is left to give the reply to.
    void e.call(a.taskId, a.turnId, messageBot, WAITS);
    const bo = e.started("bo")[0]!.id;
    e.restart();
    e.end(bo, "finished", "Build 41.");
    expect(says(e, bo)).toBeUndefined();
  });

  it("#3844: a retry that is given the reply to the earlier request makes that request read Replied", async () => {
    const e = retried();
    const a = e.ada();
    void e.call(a.taskId, a.turnId, messageBot, WAITS);
    const bo = e.started("bo")[0]!.id;
    e.restart();
    e.limit(a.turnId);
    e.end(bo, "finished", "Build 41.");
    expect(says(e, bo)).toBeUndefined();
    expect((await e.call(a.taskId, e.retry(a.turnId), messageBot, WAITS)).text).toBe("Build 41.");
    expect(says(e, bo)).toBe("replied");
  });
});

describe("the reply to a call whose wait ended before it came (#4259)", () => {
  type Retried = ReturnType<typeof retried>;
  const input = { bot: "Bo", message: ASK, wait: true };
  /** Ada's waiting call to Bo in `turnId`, given up by its program while the turn goes on. */
  const giveUp = async (e: Retried, taskId: string, turnId: string) => {
    const cut = new AbortController();
    const call = e.call(taskId, turnId, messageBot, input, cut.signal);
    cut.abort();
    return call;
  };
  /** Ada's run, still going on after its program gave up its waiting call to Bo. */
  const gaveUp = async () => {
    const e = retried();
    const a = e.ada();
    await giveUp(e, a.taskId, a.turnId);
    const bo = e.started("bo")[0]!.id;
    return { e, a, bo };
  };
  /** A retry of Ada's run, which stopped on a usage limit while its call waited for Bo. */
  const retriedWait = async () => {
    const e = retried();
    const a = e.ada();
    const cut = new AbortController();
    const first = e.call(a.taskId, a.turnId, messageBot, input, cut.signal);
    e.limit(a.turnId);
    cut.abort();
    await first;
    return { e, a, bo: e.started("bo")[0]!.id, retryTurn: e.retry(a.turnId) };
  };
  /** Bo's replies in Ada's chat, and how many runs her task has had. */
  const chat = (e: Retried, taskId: string) => {
    const { messages, turns } = e.record().snapshot(taskId);
    const replies = messages.filter((message) => message.fromBot === "bo");
    return { replies: replies.map((message) => message.text), runs: turns.length };
  };
  const LATE = { replies: ["Build 41."], runs: 1 };

  it.each([
    ["the run limit stops", "turn.limit"],
    ["the person stops", "turn.stop"],
  ])(
    "#4259: a run that gave up its wait and that %s gets the reply with no run, while it stops or after",
    async (_, stop) => {
      for (const comes of ["while it stops", "after"]) {
        const { e, a, bo } = await gaveUp();
        e.ok("turn.begin", { turnId: e.firstTurn(bo), subscriptionId: "codex" });
        e.ok(stop, { turnId: a.turnId });
        // Bo's run goes on to its end, also when the person's Stop asked it to stop.
        if (comes === "while it stops") e.end(bo, "finished", "Build 41.");
        e.ok("turn.end", { turnId: a.turnId, status: "stopped" });
        if (comes === "after") e.end(bo, "finished", "Build 41.");
        expect(chat(e, a.taskId), comes).toEqual(LATE);
      }
    },
  );

  const NO = [{ id: "decline", label: "Deny" }];
  /** Bo's run for `taskId` begun and waiting on an approval. */
  const asking = (e: Retried, taskId: string) => {
    const turnId = e.firstTurn(taskId);
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    const card = { requestId: "card", kind: "approval", prompt: "Read?", options: NO };
    e.ok("turn.request", { turnId, ...card, status: "open" });
    return turnId;
  };

  it("#6493: an engine restarted while the limit stops a run and the one it waits on ends both, with the approval closed and nothing told twice", async () => {
    const e = retried();
    const made = e.ok("checkin.create", {
      botId: "ada",
      name: "Morning",
      text: "Plan the day",
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
    });
    const { events } = e.ok("checkin.run", { checkInId: made.receipt.made[0] });
    const sent = events.find(({ kind }) => kind === "message.sent")!;
    const a = { taskId: String(sent.taskId), turnId: String(sent.payload.startsTurn) };
    e.ok("turn.begin", { turnId: a.turnId, subscriptionId: "codex" });
    void e.call(a.taskId, a.turnId, messageBot, input).catch(() => undefined);
    const bo = e.started("bo")[0]!.id;
    const turnId = asking(e, bo);
    e.ok("turn.limit", { turnId: a.turnId, blocked: [turnId] });
    e.restart();
    e.ok("turns.recover", {});
    const { turns, requests } = e.record().snapshot(bo);
    expect(turns).toMatchObject([{ status: "stopped", failureKind: null, stopReason: null }]);
    expect(requests).toMatchObject([{ status: "closed" }]);
    expect(e.record().snapshot(a.taskId).turns).toMatchObject([
      { status: "stopped", handoffs: [{ taskId: bo, botId: "bo", stop: "stopped" }] },
    ]);
    expect(chat(e, a.taskId)).toEqual({ replies: [], runs: 1 });
  });

  it("#6493: the limit of a retry leaves alone the run an earlier attempt asked for, as a person's Stop does", async () => {
    const { e, a, bo, retryTurn } = await retriedWait();
    const again = e.call(a.taskId, retryTurn, messageBot, input);
    const turnId = asking(e, bo);
    const { events } = e.ok("turn.limit", { turnId: retryTurn, blocked: [turnId] });
    expect(events.map(({ kind }) => kind)).toEqual(["turn.stopping"]);
    e.ok("request.answer", { turnId, requestId: "card", answer: { optionId: "decline" } });
    expect((await again).text).toMatch(/did not come in time/);
    e.ok("turn.end", { turnId: retryTurn, status: "stopped" });
    e.end(bo, "finished", "Build 41.");
    expect(chat(e, a.taskId)).toMatchObject({ replies: ["Build 41."] });
  });

  it("#4259: a stop of a later run leaves the reply its own run", async () => {
    const { e, a, bo } = await gaveUp();
    e.ok("turn.end", { turnId: a.turnId, status: "finished" });
    e.ok("message.send", { taskId: a.taskId, text: "And the pictures?" });
    const later = e.record().snapshot(a.taskId).turns.at(-1)!.id;
    e.ok("turn.begin", { turnId: later, subscriptionId: "codex" });
    e.ok("turn.limit", { turnId: later });
    e.end(bo, "finished", "Build 41.");
    expect(chat(e, a.taskId)).toEqual({ replies: ["Build 41."], runs: 3 });
  });

  it("#4259: a run that gave up its wait and then stops on a plan's limit gets the reply with no run, and the person can still have it tried again", async () => {
    const { e, a, bo } = await gaveUp();
    e.limit(a.turnId);
    e.end(bo, "finished", "Build 41.");
    expect(chat(e, a.taskId)).toEqual(LATE);

    const retryTurn = e.retry(a.turnId);
    const given = e.record().view((state) => state.lateReplies(retryTurn));
    expect(given.map((message) => message.text)).toEqual(["Build 41."]);
    expect(chat(e, a.taskId)).toEqual({ replies: ["Build 41."], runs: 2 });
  });

  it("#4259: a retry of a run that gave up its wait waits for the same reply, and its call gets it", async () => {
    const { e, a, bo } = await gaveUp();
    e.limit(a.turnId);
    const retryTurn = e.retry(a.turnId);
    const again = e.call(a.taskId, retryTurn, messageBot, input);
    e.end(bo, "finished", "Build 41.");
    expect(await again).toEqual({ text: "Build 41." });
    expect(e.started("bo")).toHaveLength(1);
    expect(chat(e, a.taskId)).toEqual({ replies: [], runs: 2 });
  });

  it("#4259: a run that gave up its wait and then fails gets the reply with no run", async () => {
    const { e, a, bo } = await gaveUp();
    const failure = { failureKind: "other", failureMessage: "It broke." };
    e.ok("turn.end", { turnId: a.turnId, status: "failed", ...failure });
    e.end(bo, "finished", "Build 41.");
    expect(chat(e, a.taskId)).toEqual(LATE);
  });

  it("#4259: a run that gave up its wait and that a restart ends gets the reply with no run", async () => {
    const { e, a, bo } = await gaveUp();
    e.ok("turn.hand", { turnId: a.turnId });
    e.restart();
    e.ok("turns.recover", {});
    expect(e.record().snapshot(a.taskId).turns).toMatchObject([{ status: "stopped" }]);
    e.end(bo, "finished", "Build 41.");
    expect(chat(e, a.taskId)).toEqual(LATE);
  });

  it("#4259: a person who stops a retry ends its wait at once, and the reply comes with no run", async () => {
    const { e, a, bo, retryTurn } = await retriedWait();
    // Its program leaves the call open. The Stop leaves Bo at work, as the retry didn't ask it.
    const waiting = e.call(a.taskId, retryTurn, messageBot, input);
    e.ok("turn.stop", { turnId: retryTurn });
    expect((await waiting).text).toMatch(/did not come in time/);
    e.end(bo, "finished", "Build 41.");
    expect(chat(e, a.taskId)).toEqual({ replies: ["Build 41."], runs: 2 });
    e.ok("turn.end", { turnId: retryTurn, status: "stopped" });
    expect(chat(e, a.taskId)).toEqual({ replies: ["Build 41."], runs: 2 });
  });

  it("#4259: a retry that gave up its wait and that the person stops gets the reply with no run", async () => {
    for (const comes of ["while it stops", "after"]) {
      const { e, a, bo, retryTurn } = await retriedWait();
      await giveUp(e, a.taskId, retryTurn);
      e.ok("turn.stop", { turnId: retryTurn });
      if (comes === "while it stops") e.end(bo, "finished", "Build 41.");
      e.ok("turn.end", { turnId: retryTurn, status: "stopped" });
      if (comes === "after") e.end(bo, "finished", "Build 41.");
      expect(chat(e, a.taskId), comes).toEqual({ replies: ["Build 41."], runs: 2 });
    }
  });

  it("#4259: a run that answers a reply and gives up its own wait gets that reply with no run, so none follows another on and on", async () => {
    const e = retried();
    const a = e.ada();
    await e.call(a.taskId, a.turnId, messageBot, { bot: "Bo", message: "Check the tides." });
    e.ok("turn.end", { turnId: a.turnId, status: "finished" });
    e.end(e.started("bo")[0]!.id, "finished", "High at noon.");
    // Bo's reply starts Ada's second run, which asks Bo again and gives that call up.
    const answering = e.record().snapshot(a.taskId).turns.at(-1)!.id;
    expect(answering).not.toBe(a.turnId);
    e.ok("turn.begin", { turnId: answering, subscriptionId: "codex" });
    await giveUp(e, a.taskId, answering);
    e.ok("turn.end", { turnId: answering, status: "finished" });
    e.end(e.started("bo")[1]!.id, "finished", "Build 41.");
    expect(chat(e, a.taskId)).toEqual({ replies: ["High at noon.", "Build 41."], runs: 2 });
  });

  it.each([
    [
      "its bot has no subscription chosen",
      "UPDATE bots SET subscription_chosen = 0 WHERE id = 'ada'",
      "Build 41.",
    ],
    [
      "it starts with a command its bot's agent doesn't take",
      `UPDATE bots SET agent = 'copilot', subscription = 'copilot', model = 'one',
         model_subscription = 'copilot' WHERE id = 'ada'`,
      "/build 41",
    ],
  ])("#4259: a reply that can't start a run is still in the chat: %s", async (_, change, reply) => {
    const { e, a, bo } = await gaveUp();
    e.write(change);
    e.end(bo, "finished", reply);
    expect(chat(e, a.taskId)).toEqual({ replies: [reply], runs: 1 });
  });

  it("#4259: a reply that has its own run already is left to it, and comes to the chat once", async () => {
    const e = retried();
    const a = e.ada();
    // Its program is gone when the reply comes, and the engine closes under it below.
    void e.call(a.taskId, a.turnId, messageBot, input).catch(() => undefined);
    const bo = e.started("bo")[0]!.id;
    e.limit(a.turnId);
    const retryTurn = e.retry(a.turnId);
    // Bo is done just as the retry's program gives the call up: the reply starts a run behind it.
    e.end(bo, "finished", "Build 41.");
    e.ok("handoff.late", { taskId: bo, back: true });
    const once = { replies: ["Build 41."], runs: 3 };
    expect(chat(e, a.taskId)).toEqual(once);

    e.restart();
    e.ok("handoff.late", { taskId: bo, back: true });
    expect(chat(e, a.taskId)).toEqual(once);
    // A call that finds it now has nothing to wait for.
    expect(await giveUp(e, a.taskId, retryTurn)).toEqual({ text: `Started task ${bo} of Bo.` });
    expect(chat(e, a.taskId)).toEqual(once);
  });

  it("#4259: a wait goes on when its own run ends as it should, and the call gets the reply", async () => {
    const e = retried();
    const a = e.ada();
    const waiting = e.call(a.taskId, a.turnId, messageBot, input);
    const bo = e.started("bo")[0]!.id;
    // A helper of the bot's can still wait in the background.
    e.ok("turn.end", { turnId: a.turnId, status: "finished" });
    e.end(bo, "finished", "Build 41.");
    expect(await waiting).toEqual({ text: "Build 41.", startedTaskId: bo });
    expect(chat(e, a.taskId)).toEqual({ replies: [], runs: 1 });
  });
});

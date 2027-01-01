// What a bot does to the person's bots when they ask it to in its chat (#3873): `copy_bot`,
// `delete_bot` and `put_back_bot` (#9152), against the engine's record and real bot folders. Each command is committed as the tool endpoint and the
// runner commit it, and the bots' file work runs as the engine's worker runs it.
import type { RequestAnswer } from "@clawtrate/agents";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  createCheckInScheduler,
  type CheckIn,
  type CheckInRun,
  type EffectHandler,
  type StoredEvent,
} from "../src/index.ts";
import { botChanges, lookOutside } from "../src/bots/changes.ts";
import { removedBots } from "../src/bots/deleted.ts";
import { localPerson } from "../src/connections/record.ts";
import { cardSetting, settingCommand } from "../src/setting-changes.ts";
import { copyBot, deleteBot, putBackBot } from "../src/tools/asked-bots.ts";
import { CHANGED, DECLINED, NOT_ANSWERED } from "../src/tools/asking.ts";
import { messageBot } from "../src/tools/message-bot.ts";
import { setAsking, setInstructions, setJob } from "../src/tools/own-settings.ts";
import { renameBot } from "../src/tools/rename-bot.ts";
import { setEffort } from "../src/tools/run-settings.ts";
import { setBotPicture } from "../src/tools/set-bot-picture.ts";
import { ToolRefusal, type Tool, type ToolContext } from "../src/tools/tool.ts";
import type { From } from "../src/turns/speaker.ts";
import { callScope, commandScope } from "../src/wire/scopes.ts";
import { addPerson, recordPath, testConnection, testRecord } from "./helpers.ts";

const OWNERS: From = { allowed: "owner", owner: true };
const ALLOW: RequestAnswer = { optionId: "allow_once" };
const DECLINE: RequestAnswer = { optionId: "decline" };
type Payload = Record<string, unknown>;

/** Sam uses the engine too. */
function addPersonTo(path: string): void {
  const db = new DatabaseSync(path);
  addPerson(db);
  db.close();
}

/** A record with the bots Ana, Kit and Writer in their folders, and calls of a tool as Ana. */
async function bots({ permissions = "full" }: { permissions?: "full" | "ask" } = {}) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const root = tempDir("bots-");
  let at = 1000;
  const commit = (kind: string, payload: Payload, from?: From) =>
    record.commit({ id: randomUUID(), kind, payload, at: ++at, ...(from && { from }) });
  const ok = (kind: string, payload: Payload, from?: From) => {
    const result = commit(kind, payload, from);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const handlers = botEffectHandlers(record, root);
  /** What the next file work of a kind does instead of its own. */
  const instead = new Map<string, EffectHandler>();
  const worker = record.startWorker({
    handlers: Object.fromEntries(
      Object.entries(handlers).map(([kind, handler]): [string, EffectHandler] => [
        kind,
        (effect, ...rest) => {
          const other = instead.get(kind);
          instead.delete(kind);
          return (other ?? handler)(effect, ...rest);
        },
      ]),
    ),
    now: () => ++at,
  });
  onTestFinished(() => worker.drain());
  for (const name of ["Ana", "Kit", "Writer"])
    ok("bot.create", {
      ...{ name, job: `${name}'s job.`, agent: "codex" },
      permissions: name === "Ana" ? permissions : "full",
    });
  await worker.drain();
  const sql = (text: string, ...values: (string | number)[]) => {
    const db = new DatabaseSync(path);
    db.prepare(text).run(...values);
    db.close();
  };
  /** The engine's clock, which a test sets on by days. */
  const clock = { now: () => at, after: () => () => {}, set: (to: number) => void (at = to) };
  const mainOf = (botId: string) => record.view((state) => state.mainTask(botId)!.id);
  let taskId = mainOf("ana");
  /** The run a person's own message to the bot began; its id. */
  const asked = (botId = "ana", from?: From) => {
    const to = mainOf(botId);
    ok("message.send", { taskId: to, text: "Copy Writer." }, from);
    const turnId = record.snapshot(to).turns.at(-1)!.id;
    ok("turn.begin", { turnId });
    return turnId;
  };
  /** The run a routine of Ana's began, in a task of its own. */
  const routine = () => {
    const checkIn = ok("checkin.create", {
      ...{ botId: "ana", name: "Tidy", text: "Copy Writer." },
      schedule: { kind: "every", ms: 3_600_000, anchor: at },
    }).events[0]?.payload.checkIn as CheckIn;
    const { events } = ok("checkin.run", { checkInId: checkIn.id });
    const run = events.find((event) => event.kind === "checkin.ran")?.payload.run as CheckInRun;
    taskId = run.taskId!;
    ok("turn.begin", { turnId: run.turnId! });
  };
  /** The run a message from Kit began in Ana's own task for it. */
  const messaged = async () => {
    const from = asked("kit");
    const started = { count: 0 };
    await messageBot.run({ bot: "Ana", message: "Copy Writer." }, {
      ...{ ...context(), botId: "kit", taskId: mainOf("kit"), turnId: from },
      startedThisTurn: () => started,
    } as unknown as ToolContext);
    const main = mainOf("ana");
    taskId = record.shell().tasks.find((each) => each.botId === "ana" && each.id !== main)!.id;
    ok("turn.begin", { turnId: record.snapshot(taskId).turns.at(-1)!.id });
  };
  const cards: { requestId: string; prompt: string; text?: string | undefined }[] = [];
  const answers: RequestAnswer[] = [];
  /** What happens while the next card is up, before its answer comes. */
  const meanwhile: (() => unknown)[] = [];
  const context = (): ToolContext =>
    ({
      ...{ botId: "ana", taskId, record, botsRoot: root },
      turnId: record.view((state) => state.runningTurn(taskId)?.id),
      signal: new AbortController().signal,
      commit: (kind: string, payload: Payload) =>
        record.commit({ id: `effect:tool:${randomUUID()}`, kind, payload, at: ++at }),
      refusal: (kind: string, payload: Payload) =>
        record.refusal({ id: `report:tool:${randomUUID()}`, kind, payload, at }),
      nextEvent: (match: (event: StoredEvent) => boolean) =>
        new Promise<StoredEvent>((resolve) => {
          const stop = record.subscribe((event) => {
            if (!match(event)) return;
            stop();
            resolve(event);
          });
        }),
      async awaitAnswer(turnId: string, requestId: string, open: () => boolean) {
        if (!open()) return undefined;
        const request = record.view((state) => state.request(turnId, requestId))!;
        cards.push({ requestId, prompt: String(request.prompt), text: request.text });
        await meanwhile.shift()?.();
        const answer = answers.shift();
        if (answer !== undefined) ok("request.answer", { turnId, requestId, answer });
        return answer;
      },
    }) as unknown as ToolContext;
  /** The tool's answer as the agent reads it: its text, or its refusal as `refused`. */
  const call = async (tool: Tool, input: Payload) => {
    try {
      const result = await tool.run(input as never, context());
      return typeof result === "string" ? result : result.text;
    } catch (error) {
      if (error instanceof ToolRefusal) return { refused: error.message };
      throw error;
    }
  };
  const bot = (id: string) => record.view((state) => state.bot(id));
  const said = () =>
    record.snapshot(taskId).messages.filter((message) => message.role === "system");
  /** The bots made above and since: `testRecord` has one of its own. */
  const ids = () =>
    record.view((state) =>
      state
        .bots()
        .map(({ id }) => id)
        .filter((id) => id !== "bot-1"),
    );
  return {
    ...{
      record,
      path,
      root,
      handlers,
      ok,
      commit,
      sql,
      worker,
      instead,
      asked,
      routine,
      messaged,
      mainOf,
    },
    ...{ clock, cards, answers, meanwhile, call, bot, said, ids },
  };
}

describe("#3873: a bot copies a bot when the person asks", () => {
  it("#3873: copy_bot makes at once what Duplicate makes, and its line says of which bot, with Open and Undo", async () => {
    const e = await bots();
    writeFileSync(join(e.root, "writer", "AGENTS.md"), "Write short.\n");
    e.ok("bot.update", { botId: "writer", effort: "high", label: "Work" });
    await e.worker.drain();
    e.asked();
    expect(await e.call(copyBot, { bot: "writer" })).toBe(
      "Made a copy of Writer, called Writer copy. The task shows a line saying so, and the person " +
        "can undo it until someone uses Writer copy.",
    );
    // The person's own message began the run: no card.
    expect(e.cards).toEqual([]);
    expect(e.bot("writer-copy")).toMatchObject({
      ...{ name: "Writer copy", status: "ready", effort: "high", label: "Work" },
    });
    expect(readFileSync(join(e.root, "writer-copy", "AGENTS.md"), "utf8")).toBe("Write short.\n");
    const [line] = e.said();
    expect(line).toMatchObject({
      text: "Ana made a copy of Writer, called Writer copy.",
      line: {
        ...{ kind: "bot-made", botId: "writer-copy", name: "Writer copy", copyOf: "Writer" },
        // What an app from before copies shows under "Ana made Writer copy."
        ...{ job: "A copy of Writer", jobCut: false, undone: false },
      },
    });
    // It isn't the turn's one new bot.
    const turnId = e.record.snapshot(e.mainOf("ana")).turns.at(-1)!.id;
    expect(e.record.view((state) => state.madeInTurn(turnId))).toBe(false);

    const { makeId } = line!.line as { makeId: string };
    e.ok("bot.make.undo", { makeId });
    await e.worker.drain();
    expect(e.bot("writer-copy")?.status).toBe("removed");
    expect(e.bot("writer")?.status).toBe("ready");
    expect(e.said()[0]!.line).toMatchObject({ undone: true });
  });

  it("#9482: a second copy of a bot takes the first number free after its name, on its card too", async () => {
    const e = await bots({ permissions: "ask" });
    e.asked();
    for (const name of ["Writer copy", "Writer copy 2"]) {
      e.answers.push(ALLOW);
      expect(await e.call(copyBot, { bot: "Writer" })).toContain(`called ${name}.`);
      expect(e.cards.at(-1)!.prompt).toBe(`Make a copy of Writer, called ${name}?`);
    }
    // A name the person gave is theirs to change.
    expect(await e.call(copyBot, { bot: "Writer", name: "writer copy" })).toEqual({
      refused: "Another bot is already called Writer copy.",
    });
  });

  it("#3873: a copy a person has used stays: its Undo is refused", async () => {
    const e = await bots();
    e.asked();
    await e.call(copyBot, { bot: "Writer", name: "Poet" });
    e.ok("message.send", { taskId: e.mainOf("poet"), text: "Hello" });
    const { makeId } = e.said()[0]!.line as { makeId: string };
    expect(e.commit("bot.make.undo", { makeId }).receipt.error).toBe(
      "Poet has been used since it was made, so this can't be undone. Remove it instead.",
    );
  });

  it("#3873: a bot copies itself in its own run, and no bot with other work queued or running", async () => {
    const e = await bots();
    e.asked();
    expect(await e.call(copyBot, { bot: "Ana", name: "Ana two" })).toContain(
      "Made a copy of Ana, called Ana two.",
    );
    e.asked("writer");
    const busy = "That bot is working on a task. Try again when it is done.";
    expect(await e.call(copyBot, { bot: "Writer" })).toEqual({ refused: busy });
    const other = String(e.ok("task.create", { botId: "ana" }).events[0]?.taskId);
    e.ok("message.send", { taskId: other, text: "Something else" });
    expect(await e.call(copyBot, { bot: "Ana", name: "Ana three" })).toEqual({ refused: busy });
    expect(e.cards).toEqual([]);
  });

  it.each(["a routine's run", "a bot that asks before changes"])(
    "#3873: in %s a copy waits for the person's yes, from who may duplicate a bot",
    async (where) => {
      const e = await bots({ permissions: where === "a routine's run" ? "full" : "ask" });
      if (where === "a routine's run") e.routine();
      else e.asked();
      e.answers.push(DECLINE);
      expect(await e.call(copyBot, { bot: "Writer" })).toEqual({ refused: DECLINED });
      expect(e.ids()).not.toContain("writer-copy");
      expect(e.cards[0]).toMatchObject({ prompt: "Make a copy of Writer, called Writer copy?" });
      const command = settingCommand(cardSetting(e.cards[0]!.requestId)!)!;
      expect(command).toBe("bot.duplicate");
      expect(commandScope(command)).toBe("manage");
      // Another bot by the time of the yes: renamed, it isn't what the card said.
      e.meanwhile.push(() => e.sql("UPDATE bots SET name = 'Poet' WHERE id = 'writer'"));
      e.answers.push(ALLOW);
      expect(await e.call(copyBot, { bot: "Writer" })).toEqual({ refused: CHANGED });
      e.answers.push(ALLOW);
      expect(await e.call(copyBot, { bot: "Poet" })).toContain("called Poet copy.");
    },
  );

  it("#3873: a name several bots have is asked about, and a run another bot began copies nothing, with no card", async () => {
    const e = await bots();
    e.asked();
    e.sql("UPDATE bots SET name = 'writer' WHERE id = 'kit'");
    expect(await e.call(copyBot, { bot: "Writer" })).toEqual({
      refused: expect.stringMatching(/^More than one of the person's bots is called .*Ask them/),
    });
    e.sql("UPDATE bots SET name = 'Kit' WHERE id = 'kit'");
    // An id is no name the person gave.
    e.sql("UPDATE bots SET name = 'Poet' WHERE id = 'writer'");
    expect(await e.call(copyBot, { bot: "writer" })).toEqual({
      refused: "No bot has that name. Nothing was changed.",
    });
    expect(await e.call(copyBot, { bot: "Poet", name: "Kit" })).toEqual({
      refused: "Another bot is already called Kit.",
    });
    expect(await e.call(copyBot, { bot: "Poet", name: "Two\nlines" })).toEqual({
      refused: "A bot's name is one line of text.",
    });
    e.sql("UPDATE bots SET works_on = 'elsewhere' WHERE id = 'writer'");
    expect(await e.call(copyBot, { bot: "Poet" })).toEqual({
      refused: "Poet works on another computer, so it can't be copied from here.",
    });
    e.sql("UPDATE bots SET works_on = NULL WHERE id = 'writer'");

    const f = await bots();
    await f.messaged();
    expect(await f.call(copyBot, { bot: "Writer" })).toEqual({
      refused:
        "You can change this only when the person asks you to in the chat. Nothing was changed.",
    });
    expect([...e.cards, ...f.cards]).toEqual([]);
    expect(f.ids()).toHaveLength(3);
  });

  it("#3873: a copy has no access to accounts, no Slack or Discord link and nothing always allowed, stays closed to the bots its source is closed to, and is otherwise what Duplicate gives", async () => {
    const e = await bots();
    testConnection(e.record, "writer");
    e.sql(
      `INSERT INTO chat_links (id, service, installation_id, workspace_id, place_id, sender_id,
         person_id, bot_id, audience, name, linked_at)
       VALUES ('l1', 'slack', 'i1', 'w1', 'c1', 's1', 'p1', 'writer', 'shared', 'Plans', 1)`,
    );
    const rules = { deny: ["Bash"] };
    const set = { permissions: "ask", rules, runsADay: 5, closedTo: ["kit"] };
    e.ok("bot.update", { botId: "writer", ...set });
    await e.worker.drain();
    e.sql(
      "UPDATE bots SET can_use_mac = 1, allowed_json = ?, allowed_at_json = '[1]' WHERE id = 'writer'",
      JSON.stringify([{ kind: "tool", tool: "WebSearch" }]),
    );
    e.asked();
    await e.call(copyBot, { bot: "Writer", name: "Asked" });
    e.ok("bot.duplicate", { botId: "writer", name: "Pressed" });
    await e.worker.drain();
    const { id: _id, name: _name, ...asked } = e.bot("asked")!;
    const { id: _other, name: _called, ...pressed } = e.bot("pressed")!;
    // Of the two only when each was made differs.
    const made = { botSequence: 0, createdAt: 0 };
    expect({ ...asked, ...made }).toEqual({ ...pressed, ...made });
    expect([asked.closedTo, pressed.closedTo]).toEqual([["kit"], ["kit"]]);
    expect(JSON.parse(readFileSync(join(e.root, "asked", "bot.json"), "utf8"))).toMatchObject({
      closedTo: ["kit"],
    });
    expect(asked).toMatchObject({ permissions: "ask", rules, runsADay: 5 });
    expect(asked).toMatchObject({ allowed: [], keptAlways: [], canUseMac: false });
    // Its source has both, and keeps them.
    const db = new DatabaseSync(e.path);
    for (const table of ["connection_grants", "chat_links"])
      expect(db.prepare(`SELECT DISTINCT bot_id FROM ${table}`).all(), table).toEqual([
        { bot_id: "writer" },
      ]);
    db.close();
  });

  it("#3873: a copy of a bot that doesn't read About you doesn't either", async () => {
    const e = await bots();
    e.ok("bot.update", { botId: "writer", usesProfile: false });
    e.asked();
    await e.call(copyBot, { bot: "Writer" });
    expect(e.bot("writer-copy")).toMatchObject({ usesProfile: false });
  });

  it("a copy a bot made keeps both switches when its Undo is taken back, and a copy of an open bot is open", async () => {
    const e = await bots();
    e.asked();
    await e.call(copyBot, { bot: "Writer", name: "Open" });
    expect(e.bot("open")).toMatchObject({ usesProfile: true, closedTo: null });
    const shut = { usesProfile: false, closedTo: ["kit"] };
    e.ok("bot.update", { botId: "writer", ...shut });
    await e.worker.drain();
    await e.call(copyBot, { bot: "Writer", name: "Shut" });
    const { makeId } = e.said().at(-1)!.line as { makeId: string };
    e.ok("bot.make.undo", { makeId });
    await e.worker.drain();
    expect(e.bot("shut")).toMatchObject({ status: "removed", ...shut });
    e.ok("bot.restore", { botId: "shut" });
    await e.worker.drain();
    expect(e.bot("shut")).toMatchObject({ status: "ready", ...shut });
    expect(JSON.parse(readFileSync(join(e.root, "shut", "bot.json"), "utf8"))).toMatchObject({
      closedTo: ["kit"],
    });
  });

  it("#3873: a copy that fails leaves no bot, and the chat says it couldn't be made", async () => {
    const e = await bots();
    e.asked();
    e.instead.set("bot.create", async ({ payload }) => ({
      kind: "bot.settle",
      payload: {
        ...{ botId: payload.botId, work: "create", ok: false, failure: "unavailable" },
        copy: { failure: "unavailable" },
      },
    }));
    expect(await e.call(copyBot, { bot: "Writer" })).toEqual({
      refused: "The copy could not be made. Nothing was changed.",
    });
    expect(e.ids()).toHaveLength(3);
    expect(e.said()).toMatchObject([{ text: "Ana couldn't make a copy of Writer.", line: null }]);
  });
});

const DELETED =
  "Deleted Writer. Its folder stays on this computer. The task shows a line saying so with Undo, " +
  "and the person can put it back in Settings on their computer later. Only the person can delete its folder, after Undo.";

describe("#3873: a bot deletes a bot when the person asks, once they allow it", () => {
  /** The change its line keeps, in Ana's chat. */
  const changeOf = (e: Awaited<ReturnType<typeof bots>>) =>
    e.said()[0]!.change as { changeId: string };
  /** Writer deleted by Ana, at the person's word and yes. */
  async function deleted() {
    const e = await bots();
    e.ok("task.create", { botId: "writer", title: "Plan" });
    e.asked();
    e.answers.push(ALLOW);
    expect(await e.call(deleteBot, { bot: "writer" })).toBe(DELETED);
    return { ...e, undo: () => e.commit("setting.undo", changeOf(e)) };
  }

  it("#3873: delete_bot always asks, also in the person's own run, and its card says what goes, what stays and that it can be undone", async () => {
    const e = await bots();
    const member = (botId: string) => ({ botId, role: botId === "writer" ? "" : "Reads" });
    e.ok("botTeam.create", {
      ...{ name: "Homes", goal: "Find a flat.", leadBotId: "writer", route: "lead" },
      members: ["writer", "kit"].map(member),
    });
    e.asked();
    e.answers.push(DECLINE, undefined as never, ALLOW);
    expect(await e.call(deleteBot, { bot: "Writer" })).toEqual({ refused: DECLINED });
    expect(e.cards[0]).toMatchObject({
      prompt:
        "Delete Writer? It leaves your sidebar with its tasks and routines. You can put it back " +
        "in Settings on your computer.",
      text: [
        "Writer leads the team Homes. The team stays and needs a new lead.",
        "",
        "What goes",
        "- Writer, with its settings and its place in your sidebar",
        "- Any access to your accounts and any Slack or Discord link; Undo doesn't bring these back",
        "",
        "What stays",
        "- Its tasks, with the files sent in them, and its routines",
        "- Its folder, with its job, instructions, memory, skills and files",
        "- What Writer said in other bots' tasks",
      ].join("\n"),
    });
    // Only who may delete a bot in Settings may allow it.
    expect(settingCommand(cardSetting(e.cards[0]!.requestId)!)).toBe("bot.remove");
    expect(await e.call(deleteBot, { bot: "Writer" })).toEqual({ refused: NOT_ANSWERED });
    expect(e.bot("writer")?.status).toBe("ready");
    expect(e.said()).toEqual([]);

    expect(await e.call(deleteBot, { bot: "Writer" })).toBe(DELETED);
    expect(e.cards).toHaveLength(3);
    expect(e.bot("writer")?.status).toBe("removed");
    expect(existsSync(join(e.root, "writer"))).toBe(false);
    expect(readdirSync(join(e.root, ".removed"))).toHaveLength(1);
    expect(e.said()).toMatchObject([
      {
        text: "Ana deleted Writer.",
        line: null,
        change: {
          ...{ setting: "bot-deleted:writer", botId: "ana", from: "here", to: "removed" },
          undone: false,
        },
      },
    ]);
  });

  it("#7785: the card says how many saved apps stay and names none, and a yes covers only as many as it said", async () => {
    const e = await bots();
    const save = (name: string) => {
      const made = e.ok("app.make", {
        ...{ botId: "writer", taskId: e.mainOf("writer"), name, icon: "dumbbell", tint: "green" },
        ...{ kind: "html", source: "<p>Lifts</p>" },
      });
      return () => e.ok("app.save", { appId: made.receipt.made[0]! });
    };
    const goes = () =>
      e.cards
        .at(-1)!
        .text!.split("\n\n")
        .find((part) => part.startsWith("What goes"))!
        .split("\n")
        .slice(1);
    const without = [
      "- Writer, with its settings and its place in your sidebar",
      "- Any access to your accounts and any Slack or Discord link; Undo doesn't bring these back",
    ];
    const keepLifts = save("Lifts");
    const keepBudget = save("Budget");
    e.asked();
    // Made in a chat and kept by nobody: not one of the person's apps.
    e.answers.push(DECLINE);
    await e.call(deleteBot, { bot: "Writer" });
    expect(goes()).toEqual(without);

    keepLifts();
    // A second one is saved while the card is up.
    e.meanwhile.push(keepBudget);
    e.answers.push(ALLOW, DECLINE);
    expect(await e.call(deleteBot, { bot: "Writer" })).toEqual({ refused: CHANGED });
    expect(goes()).toEqual(without);
    expect(e.cards.at(-1)?.prompt).toContain("Your saved app stays in Apps.");
    expect(e.cards.at(-1)?.text).toContain("- Your saved app stays in Apps.");
    expect(e.bot("writer")?.status).toBe("ready");
    await e.call(deleteBot, { bot: "Writer" });
    expect(goes()).toEqual(without);
    expect(e.cards.at(-1)?.prompt).toContain("Your 2 saved apps stay in Apps.");
    expect(e.cards.at(-1)?.text).toContain("- Your 2 saved apps stay in Apps.");
    expect(e.cards.map((card) => `${card.prompt} ${card.text}`).join()).not.toMatch(/Lifts|Budget/);
  });

  it("#2531: the card of a bot whose move here hasn't ended says first that this may be its only full copy", async () => {
    const e = await bots();
    e.sql("UPDATE bots SET source = 'machine:studio:writer:1' WHERE id = 'writer'");
    e.asked();
    e.answers.push(DECLINE);
    expect(await e.call(deleteBot, { bot: "Writer" })).toEqual({ refused: DECLINED });
    expect(e.cards[0]?.prompt).toBe(
      "Delete Writer? This may be the only full copy of Writer. It leaves your sidebar with its " +
        "tasks and routines. You can put it back in Settings on your computer.",
    );
  });

  it("#3873: the line's Undo brings the bot back with its tasks and folder, and says so only once it is back", async () => {
    const e = await deleted();
    const { receipt } = e.undo();
    expect(receipt).toMatchObject({ status: "accepted", made: ["writer"] });
    // Its folder is on its way back.
    expect(e.said()[0]!.change).toMatchObject({ undone: false });
    await e.worker.drain();
    expect(e.bot("writer")?.status).toBe("ready");
    expect(existsSync(join(e.root, "writer", "bot.json"))).toBe(true);
    expect(e.record.shell().tasks.filter(({ botId }) => botId === "writer")).toHaveLength(2);
    expect(e.said()[0]!.change).toMatchObject({ undone: true, undoneText: "Writer is back." });
    expect(e.undo().receipt.error).toBe("There is nothing to undo.");
  });

  it("#3617: with a team, neither a copied bot nor a deleted one that came back is said to have changed outside its runs", async () => {
    const e = await bots();
    const db = new DatabaseSync(e.path);
    addPerson(db);
    db.close();
    const outside = (botId: string) =>
      e.record.view((state) => botChanges(state, botId)).filter((each) => each.outside);
    const looks = (botId: string) => lookOutside(e.record, e.root, botId, e.clock.now());
    writeFileSync(join(e.root, "writer", "AGENTS.md"), "Write short.\n");
    looks("writer");
    e.asked("ana", OWNERS);
    expect(await e.call(copyBot, { bot: "writer" })).toContain("Made a copy of Writer");
    looks("writer-copy");
    looks("writer-copy");
    e.answers.push(ALLOW);
    expect(await e.call(deleteBot, { bot: "writer" })).not.toHaveProperty("refused");
    await e.worker.drain();
    const { changeId } = e.said().at(-1)!.change!;
    e.ok("setting.undo", { changeId });
    await e.worker.drain();
    expect(e.bot("writer")?.status).toBe("ready");
    looks("writer");
    for (const botId of ["writer", "writer-copy"]) expect(outside(botId)).toEqual([]);
    // Such a change is told all the same.
    writeFileSync(join(e.root, "writer", "AGENTS.md"), "Write long.\n");
    looks("writer");
    expect(outside("writer")).toMatchObject([{ what: "instructions" }]);
  });

  it("#3873: Undo days later runs nothing that fell due meanwhile: a routine goes on at its next time, and a one-time one stays off", async () => {
    const HOUR = 3_600_000;
    const DAY = 24 * HOUR;
    const e = await bots();
    const routine = (name: string, schedule: Payload) => {
      const payload = { botId: "writer", name, text: "Plan the day.", schedule };
      const { events } = e.ok("checkin.create", payload);
      return (events[0]?.payload.checkIn as CheckIn).id;
    };
    const hourly = routine("Hourly", { kind: "every", ms: HOUR, anchor: 0 });
    const past = routine("Tomorrow", { kind: "once", at: DAY });
    const ahead = routine("Next week", { kind: "once", at: 7 * DAY });
    const read = (id: string) => {
      const answer = e.record.readers()["checkin.get"]!({ checkInId: id });
      return (answer as { value: CheckIn }).value;
    };
    const scheduler = createCheckInScheduler({ record: e.record, clock: e.clock });
    // Its rules hold in the very step that makes it ready again.
    e.ok("bot.update", { botId: "writer", permissions: "ask", rules: { deny: ["Bash"] } });
    await e.worker.drain();
    e.asked();
    e.answers.push(ALLOW);
    expect(await e.call(deleteBot, { bot: "Writer" })).toBe(DELETED);
    const held: unknown[] = [];
    e.record.subscribe(() => {
      const { status, permissions, rules } = e.bot("writer")!;
      if (status === "ready") held.push({ permissions, rules });
    });

    e.clock.set(3 * DAY);
    expect(scheduler.tick()).toBe(0);
    e.ok("setting.undo", changeOf(e));
    await e.worker.drain();
    expect(held[0]).toEqual({ permissions: "ask", rules: { deny: ["Bash"] } });
    expect(new Set(held.map((each) => JSON.stringify(each))).size).toBe(1);
    expect(e.said()[0]!.change).toMatchObject({ undone: true });
    expect(read(hourly)).toMatchObject({ enabled: true, nextRunAt: 3 * DAY + HOUR });
    expect(read(past)).toMatchObject({ enabled: false, nextRunAt: null });
    expect(read(ahead)).toMatchObject({ enabled: true, nextRunAt: 7 * DAY });
    expect(scheduler.tick()).toBe(0);
    expect(e.record.shell().tasks.filter(({ botId }) => botId === "writer")).toHaveLength(1);
    // Its next time runs once, for none of the hours that went by.
    e.clock.set(3 * DAY + HOUR);
    expect(scheduler.tick()).toBe(1);
  });

  it("#3873: Undo changes nothing while another bot has the name, or is getting it, and works once that one is renamed", async () => {
    const e = await deleted();
    const refused = (name: string) => ({
      status: "refused",
      error: `Another bot is called ${name} now. Rename it first, then press Undo.`,
      refusedKind: "undo-unfinished",
    });
    // A rename still being written counts too.
    e.ok("bot.rename", { botId: "kit", name: "writer" });
    expect(e.undo().receipt).toMatchObject(refused("writer"));
    await e.worker.drain();
    expect(e.undo().receipt).toMatchObject(refused("writer"));
    await e.worker.drain();
    expect(e.bot("writer")).toMatchObject({ name: "Writer", status: "removed" });
    expect(e.said()[0]!.change).toMatchObject({ undone: false });
    expect(e.said()[0]!.change).not.toHaveProperty("replacedBy");

    e.ok("bot.rename", { botId: "kit", name: "Kit" });
    await e.worker.drain();
    expect(e.undo().receipt.status).toBe("accepted");
    // On its way back it has its name already: nobody takes it meanwhile.
    const taken = "Another bot is already called Writer.";
    const asWriter = { name: "Writer", job: "Another.", agent: "codex", permissions: "full" };
    expect(e.commit("bot.create", asWriter).receipt.error).toBe(taken);
    expect(e.commit("bot.rename", { botId: "kit", name: "Writer" }).receipt.error).toBe(taken);
    await e.worker.drain();
    expect(e.bot("writer")).toMatchObject({ name: "Writer", status: "ready" });
    expect(e.said()[0]!.change).toMatchObject({ undone: true, undoneText: "Writer is back." });
  });

  it("#3873: a bot whose place is taken stays deleted and its line keeps Undo, which works once the place is free", async () => {
    const e = await deleted();
    mkdirSync(join(e.root, "writer"));
    e.undo();
    await e.worker.drain();
    expect(e.bot("writer")).toMatchObject({ status: "removed", failure: "exists" });
    expect(e.said()[0]!.change).toMatchObject({ undone: false });
    rmSync(join(e.root, "writer"), { recursive: true });
    // Brought back another way, the line says so too.
    e.ok("bot.restore", { botId: "writer" });
    await e.worker.drain();
    expect(e.said()[0]!.change).toMatchObject({ undone: true, undoneText: "Writer is back." });
  });

  it("#3873: once the bot is deleted for good the line has no Undo, and never brings back a later bot of its id", async () => {
    const e = await deleted();
    e.ok("bot.purge", { botId: "writer" });
    await e.worker.drain();
    expect(e.said()[0]!.change).toMatchObject({ undone: false, replacedBy: expect.any(String) });
    e.ok("bot.create", { name: "Writer", job: "Another.", agent: "codex", permissions: "full" });
    await e.worker.drain();
    e.ok("bot.remove", { botId: "writer" });
    await e.worker.drain();
    expect(e.undo().receipt.error).toBe("That was changed again since, so it was left as it is.");
    expect(e.bot("writer")?.status).toBe("removed");
  });

  it("#3873: a bot never deletes one at work, one whose folder is missing or one of another computer, and asks nothing", async () => {
    const e = await bots();
    e.asked();
    e.asked("writer");
    expect(await e.call(deleteBot, { bot: "Writer" })).toEqual({
      refused: "That bot is working on a task. Stop it first.",
    });
    e.sql("UPDATE bots SET status = 'failed', failure = 'missing' WHERE id = 'kit'");
    expect(await e.call(deleteBot, { bot: "Kit" })).toEqual({
      refused: "Kit's folder is missing. Only the person can delete it.",
    });
    e.sql("UPDATE bots SET status = 'ready', works_on = 'elsewhere' WHERE id = 'kit'");
    expect(await e.call(deleteBot, { bot: "Kit" })).toEqual({
      refused: "Kit works on another computer, so it can't be deleted from here.",
    });
    e.sql("UPDATE bots SET name = 'writer', works_on = NULL WHERE id = 'kit'");
    expect(await e.call(deleteBot, { bot: "Writer" })).toEqual({
      refused: expect.stringMatching(/^More than one of the person's bots is called .*Ask them/),
    });
    expect(e.cards).toEqual([]);
    expect(e.ids().map((id) => e.bot(id)?.status)).toEqual(["ready", "ready", "ready"]);
  });

  it("#9117: asked by the person, a bot deletes itself after one card that says what goes, its run stops, and it comes back", async () => {
    const e = await bots();
    const turnId = e.asked();
    e.answers.push(DECLINE, ALLOW);
    expect(await e.call(deleteBot, { bot: "Ana" })).toEqual({ refused: DECLINED });
    expect(e.cards[0]!.prompt).toBe(
      "Delete Ana? It leaves your sidebar with this chat, its other tasks and its routines. You " +
        "can put it back in Settings on your computer.",
    );
    expect(e.bot("ana")?.status).toBe("ready");
    expect(await e.call(deleteBot, { bot: "Ana" })).toBe(
      "You are being deleted, and this run ends now. Say nothing more.",
    );
    expect(e.record.view((state) => state.turn(turnId))?.stopRequested).toBe(true);
    await e.worker.drain();
    expect(e.cards).toHaveLength(2);
    expect(e.bot("ana")?.status).toBe("removed");
    expect(readdirSync(join(e.root, ".removed"))).toHaveLength(1);
    e.ok("bot.restore", { botId: "ana" });
    await e.worker.drain();
    expect(e.bot("ana")?.status).toBe("ready");
    expect(existsSync(join(e.root, "ana"))).toBe(true);
    expect(e.said().at(-1)).toMatchObject({ text: "Ana was deleted.", change: { undone: true } });
  });

  it("#9117: no routine or other bot can bring up the card that deletes a bot itself, nor can a run while it has more work", async () => {
    const e = await bots();
    e.routine();
    expect(await e.call(deleteBot, { bot: "Ana" })).toEqual({
      refused: expect.stringContaining("only when the person asks for it"),
    });
    const f = await bots();
    await f.messaged();
    expect(await f.call(deleteBot, { bot: "Ana" })).toEqual({ refused: expect.any(String) });
    const g = await bots();
    g.asked();
    const other = String(g.ok("task.create", { botId: "ana" }).events[0]?.taskId);
    g.ok("message.send", { taskId: other, text: "Count the birds." });
    expect(await g.call(deleteBot, { bot: "Ana" })).toEqual({
      refused: expect.stringContaining("You have more work going or waiting."),
    });
    for (const each of [e, f, g]) {
      expect(each.cards).toEqual([]);
      expect(each.bot("ana")?.status).toBe("ready");
    }
  });

  it("#3873: a run another bot began deletes nothing, with no card, and a bot renamed or at work by the yes stays", async () => {
    const f = await bots();
    await f.messaged();
    expect(await f.call(deleteBot, { bot: "Writer" })).toEqual({
      refused:
        "You can change this only when the person asks you to in the chat. Nothing was changed.",
    });
    expect(f.cards).toEqual([]);

    const e = await bots();
    e.asked();
    e.meanwhile.push(() => e.sql("UPDATE bots SET name = 'Poet' WHERE id = 'writer'"));
    e.answers.push(ALLOW);
    expect(await e.call(deleteBot, { bot: "Writer" })).toEqual({ refused: CHANGED });
    e.meanwhile.push(() => e.asked("writer"));
    e.answers.push(ALLOW);
    expect(await e.call(deleteBot, { bot: "Poet" })).toEqual({
      refused: "That bot is working on a task. Stop it first.",
    });
    expect(e.bot("writer")?.status).toBe("ready");
    expect(e.said()).toEqual([]);
  });

  it.each(["a chat it had", "a new chat"])(
    "#7003: a yes to delete_bot's card takes no messages that came to %s after it, and a new card does",
    async (where) => {
      const e = await bots();
      const main = e.mainOf("writer");
      e.ok("message.send", { taskId: main, text: "Seen before the card" });
      const over = (taskId: string) => {
        const turnId = e.record.snapshot(taskId).turns.at(-1)!.id;
        e.ok("turn.begin", { turnId });
        e.ok("turn.end", { turnId, status: "finished" });
      };
      over(main);
      e.asked();
      e.meanwhile.push(() => {
        const taskId =
          where === "a new chat"
            ? String(e.ok("task.create", { botId: "writer" }).events[0]?.taskId)
            : main;
        e.ok("message.send", { taskId, text: "Written while the card waited" });
        over(taskId);
      });
      e.answers.push(ALLOW);
      expect(await e.call(deleteBot, { bot: "Writer" })).toEqual({ refused: CHANGED });
      expect(e.bot("writer")?.status).toBe("ready");
      expect(e.said()).toEqual([]);
      e.answers.push(ALLOW);
      expect(await e.call(deleteBot, { bot: "Writer" })).toBe(DELETED);
    },
  );

  it("#3873: a yes to an old card deletes no new bot of the same name and id", async () => {
    const e = await bots();
    e.asked();
    e.meanwhile.push(async () => {
      e.ok("bot.remove", { botId: "writer" });
      await e.worker.drain();
      e.ok("bot.purge", { botId: "writer" });
      await e.worker.drain();
      e.ok("bot.create", { name: "Writer", job: "Another.", agent: "codex", permissions: "full" });
      await e.worker.drain();
    });
    e.answers.push(ALLOW);
    expect(await e.call(deleteBot, { bot: "Writer" })).toEqual({ refused: CHANGED });
    expect(e.bot("writer")).toMatchObject({ name: "Writer", status: "ready" });
    expect(e.said()).toEqual([]);
  });

  it("#3873: two yeses at once delete the bot once, with one line", async () => {
    const e = await bots();
    const turnId = e.asked();
    const asked = { botId: "ana", taskId: e.mainOf("ana"), turnId, targetId: "writer" };
    e.ok("bot.delete", asked);
    expect(e.commit("bot.delete", asked).receipt.error).toBe(
      "That bot is being changed or removed. Try again in a moment.",
    );
    await e.worker.drain();
    expect(e.bot("writer")).toMatchObject({ status: "removed", failure: null });
    expect(e.said().map(({ text }) => text)).toEqual(["Ana deleted Writer."]);
  });

  it("#3873: a delete whose folder can't be moved leaves the bot, and the chat says it couldn't be deleted", async () => {
    const e = await bots();
    e.asked();
    e.instead.set("bot.remove", async ({ payload }) => ({
      kind: "bot.settle",
      payload: { ...payload, work: "remove", ok: false, failure: "unavailable" },
    }));
    e.answers.push(ALLOW);
    expect(await e.call(deleteBot, { bot: "Writer" })).toEqual({
      refused: "That bot could not be deleted. It is still there.",
    });
    expect(e.bot("writer")?.status).toBe("ready");
    expect(e.said()).toMatchObject([{ text: "Ana couldn't delete Writer.", line: null }]);
    expect(e.said()[0]).not.toHaveProperty("change");
  });

  it("#3873: a delete the engine stopped in is said once it starts again, with its Undo", async () => {
    const e = await bots();
    const turnId = e.asked();
    await e.worker.drain();
    await e.worker.stop();
    const asked = { botId: "ana", taskId: e.mainOf("ana"), turnId, targetId: "writer" };
    const { receipt } = e.ok("bot.delete", asked);
    // Its folder moved, and nothing was written of that.
    const db = new DatabaseSync(e.path);
    const row = db.prepare("SELECT payload_json FROM effects WHERE kind = 'bot.remove'").get()!;
    db.close();
    const payload = JSON.parse(String(row.payload_json)) as Payload;
    await e.handlers["bot.remove"]!({ payload } as never, () => {});
    e.sql("UPDATE effects SET status = 'running' WHERE kind = 'bot.remove'");
    const again = testRecord(e.path, { newId: randomUUID });
    again.recoverRemovals(e.root, 9000);
    expect(e.bot("writer")?.status).toBe("removed");
    expect(e.said()).toMatchObject([
      { text: "Ana deleted Writer.", change: { changeId: receipt.commandId, undone: false } },
    ]);
  });
});

describe("#9114: a bot changes another bot when the person asks", () => {
  const EFFORTS = [{ id: "m-1", name: "M1", efforts: ["low", "medium", "high"], isDefault: true }];
  const lastLine = (e: Awaited<ReturnType<typeof bots>>) => e.said().at(-1);
  const undo = async (e: Awaited<ReturnType<typeof bots>>) => {
    const { receipt } = e.commit("setting.undo", { changeId: lastLine(e)!.change!.changeId });
    await e.worker.drain();
    return receipt;
  };

  it("#9114: renames it at once, with the line and its Undo in the chat the person asked in", async () => {
    const e = await bots();
    e.asked();
    const text = await e.call(renameBot, { name: "Hugo", bot: "kit" });
    expect(text).toBe("Kit's name is now Hugo.");
    expect(e.cards).toEqual([]);
    expect(e.bot("kit")?.name).toBe("Hugo");
    expect(e.bot("ana")?.name).toBe("Ana");
    expect(lastLine(e)).toMatchObject({
      text: "Ana renamed Kit to Hugo.",
      change: { setting: "bot-name:kit", botId: "ana", from: "Kit", to: "Hugo", undone: false },
    });
    expect(await undo(e)).toMatchObject({ status: "accepted" });
    expect(e.bot("kit")?.name).toBe("Kit");
    expect(lastLine(e)?.change).toMatchObject({
      undone: true,
      undoneText: "Hugo is called Kit again.",
    });
  });

  it("#9114: a name given since takes the Undo away, and a name another bot has is refused", async () => {
    const e = await bots();
    e.asked();
    expect(await e.call(renameBot, { name: "Writer", bot: "Kit" })).toEqual({
      refused: "Another bot is already called Writer.",
    });
    await e.call(renameBot, { name: "Hugo", bot: "Kit" });
    e.ok("bot.rename", { botId: "kit", name: "Otto" });
    await e.worker.drain();
    expect(lastLine(e)?.change?.replacedBy).toBeDefined();
    expect(await undo(e)).toMatchObject({ status: "refused" });
    expect(e.bot("kit")?.name).toBe("Otto");
  });

  it("#9114: changes its picture at once, with Undo", async () => {
    const e = await bots();
    const before = e.bot("kit")?.picture;
    e.asked();
    const owl = { creature: "owl", colour: "teal" };
    await e.call(setBotPicture, { ...owl, bot: "Kit" });
    expect(e.bot("kit")?.picture).toEqual(owl);
    expect(lastLine(e)).toMatchObject({
      text: "Ana changed Kit's picture.",
      change: { setting: "bot-picture:kit", botId: "ana" },
    });
    expect(await undo(e)).toMatchObject({ status: "accepted" });
    expect(e.bot("kit")?.picture).toEqual(before);
  });

  it("#9114: 'make Kit think harder' is one level up at once, with Undo", async () => {
    const e = await bots();
    e.ok("subscription.models", { subscriptionId: "codex", models: EFFORTS, at: 1 });
    e.ok("bot.update", { botId: "kit", model: "m-1", effort: "medium" });
    await e.worker.drain();
    e.asked();
    const text = await e.call(setEffort, { effort: "higher", bot: "Kit" });
    expect(text).toContain("Ana changed how hard Kit thinks from Medium to High.");
    expect(text).toContain("It holds from Kit's next run.");
    expect(e.cards).toEqual([]);
    expect(e.bot("kit")?.effort).toBe("high");
    expect(await e.call(setEffort, { effort: "higher", bot: "Kit" })).toBe(
      "Kit's effort is already High, the highest its model offers. Nothing was changed.",
    );
    expect(await undo(e)).toMatchObject({ status: "accepted" });
    expect(e.bot("kit")?.effort).toBe("medium");
    expect(lastLine(e)?.change?.undoneText).toBe("Kit thinks at Medium again.");
  });

  it("#9114: a new job goes only by the person's yes on a card that shows it", async () => {
    const e = await bots();
    const job = () => readFileSync(join(e.root, "kit", "SOUL.md"), "utf8");
    e.asked();
    e.answers.push(DECLINE, ALLOW);
    const given = { job: "Plans the garden.", bot: "Kit" };
    expect(await e.call(setJob, given)).toEqual({ refused: DECLINED });
    expect(job()).toBe("Kit's job.\n");
    expect(await e.call(setJob, given)).toBe("Kit's job is now: Plans the garden.");
    expect(e.cards[1]).toMatchObject({
      prompt: "Change Kit's job?\nIts new job: Plans the garden.",
      text: "New job:\nPlans the garden.\n\nJob now:\nKit's job.",
    });
    const key = cardSetting(e.cards[1]!.requestId)!;
    expect(callScope(settingCommand(key)!)).toBe("manage");
    expect(job()).toBe("Plans the garden.\n");
    expect(readFileSync(join(e.root, "ana", "SOUL.md"), "utf8")).toBe("Ana's job.\n");
    expect(lastLine(e)).toMatchObject({
      text: "Ana changed Kit's job.",
      change: { setting: "bot-job:kit", botId: "ana", undone: false },
    });
    // What the job was is kept in the record, never sent with the line.
    expect(JSON.stringify(lastLine(e)?.change)).not.toMatch(/Kit's job|Plans the garden/);
  });

  it("#9114: new instructions are shown whole on the card, and a job changed meanwhile isn't overwritten", async () => {
    const e = await bots();
    const file = join(e.root, "kit", "AGENTS.md");
    e.asked();
    const text = "Water on Mondays.\nNever on Sundays.\n";
    e.answers.push(ALLOW, ALLOW);
    await e.call(setInstructions, { text, bot: "Kit" });
    expect(e.cards[0]).toMatchObject({
      prompt: "Replace Kit's instructions with this text?",
      text,
    });
    expect(readFileSync(file, "utf8")).toBe(text);
    e.meanwhile.push(() => writeFileSync(file, "Mine.\n"));
    expect(await e.call(setInstructions, { text: "Other.\n", bot: "Kit" })).toMatchObject({
      refused: expect.stringContaining("Nothing was changed."),
    });
    expect(readFileSync(file, "utf8")).toBe("Mine.\n");
    const long = "a".repeat(20_001);
    expect(await e.call(setInstructions, { text: long, bot: "Kit" })).toMatchObject({
      refused: expect.stringContaining("too long to show the person on a card"),
    });
  });

  it("#9114: turning its asking on goes at once, and turning it off asks on a card", async () => {
    const e = await bots();
    e.asked();
    await e.call(setAsking, { on: true, bot: "Kit" });
    expect(e.cards).toEqual([]);
    expect(e.bot("kit")?.permissions).toBe("ask");
    expect(lastLine(e)?.text).toBe("Ana turned on Ask before changes for Kit.");
    e.answers.push(DECLINE, ALLOW);
    expect(await e.call(setAsking, { on: false, bot: "Kit" })).toEqual({ refused: DECLINED });
    expect(e.bot("kit")?.permissions).toBe("ask");
    await e.call(setAsking, { on: false, bot: "Kit" });
    expect(e.cards[1]?.prompt).toContain("Let Kit work without asking you first?");
    expect(e.bot("kit")?.permissions).toBe("full");
    expect(await undo(e)).toMatchObject({ status: "accepted" });
    expect(e.bot("kit")?.permissions).toBe("ask");
  });

  it("#9114: a routine's run and another bot's message change no other bot", async () => {
    const calls: [Tool, Payload][] = [
      [renameBot, { name: "Hugo", bot: "Kit" }],
      [setBotPicture, { creature: "owl", colour: "teal", bot: "Kit" }],
      [setEffort, { effort: "higher", bot: "Kit" }],
      [setJob, { job: "Plans.", bot: "Kit" }],
      [setInstructions, { text: "Plans.", bot: "Kit" }],
      [setAsking, { on: false, bot: "Kit" }],
    ];
    for (const begin of ["routine", "messaged"] as const) {
      const e = await bots();
      await e[begin]();
      const before = e.bot("kit");
      for (const [tool, input] of calls)
        expect(await e.call(tool, input), tool.name).toEqual({
          refused:
            "You can change another bot only when the person asks you to in the chat. Nothing was changed.",
        });
      expect(e.cards).toEqual([]);
      expect(e.bot("kit")).toEqual(before);
    }
  });

  it("#9114: a bot that asks before changes shows a card before it renames another", async () => {
    const e = await bots({ permissions: "ask" });
    e.asked();
    e.answers.push(ALLOW);
    await e.call(renameBot, { name: "Hugo", bot: "Kit" });
    expect(e.cards.map(({ prompt }) => prompt)).toEqual(["Rename Kit to Hugo?"]);
    expect(e.bot("kit")?.name).toBe("Hugo");
  });

  it("#9114: naming itself is changing itself, and a name no bot has changes nothing", async () => {
    const e = await bots();
    e.asked();
    expect(await e.call(renameBot, { name: "Anna", bot: "Ana" })).toBe("Your name is now Anna.");
    expect(lastLine(e)?.line?.kind).toBe("bot-renamed");
    expect(await e.call(renameBot, { name: "Hugo", bot: "Otto" })).toEqual({
      refused: "No bot has that name. Nothing was changed.",
    });
  });
});

describe("#9152: a bot puts a deleted bot back when the person asks", () => {
  /** Writer deleted in its settings, with a routine, access to an account and a Slack link. */
  async function gone() {
    const e = await bots();
    testConnection(e.record, "writer");
    e.sql(
      `INSERT INTO chat_links (id, service, installation_id, workspace_id, place_id, sender_id,
         person_id, bot_id, audience, name, linked_at)
       VALUES ('l1', 'slack', 'i1', 'w1', 'c1', 's1', 'p1', 'writer', 'shared', 'Plans', 1)`,
    );
    const schedule = { kind: "every", ms: 3_600_000, anchor: 0 };
    const { events } = e.ok("checkin.create", {
      ...{ botId: "writer", name: "Hourly", text: "Plan the day.", schedule },
    });
    const routineId = (events[0]?.payload.checkIn as CheckIn).id;
    writeFileSync(join(e.root, "writer", "notes.md"), "Kept.\n");
    e.ok("bot.remove", { botId: "writer" });
    await e.worker.drain();
    const routine = () =>
      (e.record.readers()["checkin.get"]!({ checkInId: routineId }) as { value: CheckIn }).value;
    return { ...e, scheduled: routine };
  }

  it("#9152: put_back_bot brings it back at once with no card, its chats and files with it and its routine paused, and says what has to be given again", async () => {
    const e = await gone();
    e.asked();
    expect(await e.call(putBackBot, { bot: " writer " })).toBe(
      "Writer is back, with its chats, memory and files. Tell the person so in one short sentence, " +
        "and this: Its routine stays paused. You have to give it access to your accounts and a " +
        "Slack or Discord link again.",
    );
    expect(e.cards).toEqual([]);
    expect(e.bot("writer")?.status).toBe("ready");
    expect(readFileSync(join(e.root, "writer", "notes.md"), "utf8")).toBe("Kept.\n");
    expect(e.record.shell().tasks.filter(({ botId }) => botId === "writer")).toHaveLength(1);
    expect(e.scheduled()).toMatchObject({ enabled: false, nextRunAt: null });
    expect(e.said()).toMatchObject([{ text: "Ana put Writer back.", line: null }]);
    // Nothing of what it lost came with it.
    const db = new DatabaseSync(e.path);
    for (const table of ["connection_grants", "chat_links"])
      expect(db.prepare(`SELECT * FROM ${table} WHERE bot_id = 'writer'`).all()).toEqual([]);
    db.close();
    // Deleted and put back once more, its routine was off already: nothing is left to say.
    e.ok("bot.remove", { botId: "writer" });
    await e.worker.drain();
    expect(await e.call(putBackBot, { bot: "Writer" })).toBe(
      "Writer is back, with its chats, memory and files. Tell the person so in one short sentence.",
    );
  });

  /** Writer deleted as a helper in Ana's team, where Ana has a routine, `names` of them. */
  async function helperGone(...names: string[]) {
    const e = await gone();
    e.ok("bot.restore", { botId: "writer", later: true });
    await e.worker.drain();
    const member = (botId: string) => ({ botId, role: "Reads" });
    const teamId = e.ok("botTeam.create", {
      ...{ name: "Homes", leadBotId: "ana", route: "open", members: ["ana", "writer"].map(member) },
    }).receipt.made[0]!;
    const taskId = e.ok("botTeam.chat", { teamId }).receipt.made[0]!;
    const schedule = { kind: "every", ms: 3_600_000, anchor: 0 };
    for (const name of names)
      e.ok("checkin.schedule", {
        ...{ botId: "ana", name, text: "Look for flats.", target: "one-task", taskId, schedule },
      });
    const remove = async () => {
      e.ok("bot.remove", { botId: "writer" });
      await e.worker.drain();
    };
    await remove();
    const team = () => {
      const { value } = e.record.readers()["checkins.list"]!({ botId: "ana", limit: 10 }) as {
        value: { checkIns: CheckIn[] };
      };
      return value.checkIns;
    };
    return { ...e, remove, team };
  }

  it("#9152: a helper put back later leaves its lead's team routine paused, and the list and the bot's answer name it", async () => {
    const e = await helperGone("Morning plan");
    expect(e.team()).toMatchObject([{ enabled: false, pausedReason: "team" }]);
    const listed = () => e.record.view((state) => removedBots(state, e.root, 0, true)).bots;
    expect(listed()).toMatchObject([{ teamRoutines: [{ bot: "Ana", name: "Morning plan" }] }]);
    e.asked();
    expect(await e.call(putBackBot, { bot: "Writer" })).toBe(
      "Writer is back, with its chats, memory and files. Tell the person so in one short sentence, " +
        "and this: Ana's routine Morning plan stays paused.",
    );
    expect(e.team()).toMatchObject([{ enabled: false, pausedReason: "person", nextRunAt: null }]);
    // The person turns it on again as any they paused.
    const checkInId = e.team()[0]!.id;
    e.ok("checkin.enable", { checkInId });
    expect(e.team()).toMatchObject([{ enabled: true, pausedReason: null }]);
    // Undo right after the delete still starts it again.
    await e.remove();
    expect(e.team()).toMatchObject([{ enabled: false, pausedReason: "team" }]);
    e.ok("bot.restore", { botId: "writer" });
    await e.worker.drain();
    expect(e.team()).toMatchObject([{ enabled: true, pausedReason: null }]);
    // One the person paused meanwhile, or before, was not paused by the delete.
    e.ok("checkin.disable", { checkInId });
    await e.remove();
    expect(listed()[0]).not.toHaveProperty("teamRoutines");
  });

  it("#9152: an engine stopped in the middle of a later put back ends it at its next start, with every routine still paused", async () => {
    const e = await helperGone("Morning plan", "Evening plan");
    e.sql(
      "UPDATE check_ins SET enabled = 0, paused_reason = 'bot-removed' WHERE bot_id = 'writer'",
    );
    await e.worker.drain();
    await e.worker.stop();
    e.ok("bot.restore", { botId: "writer", later: true });
    // Its folder moved, and nothing was written of that.
    const db = new DatabaseSync(e.path);
    const row = db
      .prepare("SELECT payload_json FROM effects WHERE kind = 'bot.restore' ORDER BY rowid DESC")
      .get()!;
    db.close();
    const payload = JSON.parse(String(row.payload_json)) as Payload;
    await e.handlers["bot.restore"]!({ payload } as never, () => {});
    expect(existsSync(join(e.root, "writer", "bot.json"))).toBe(true);
    e.sql(
      "UPDATE effects SET status = 'running' WHERE kind = 'bot.restore' AND status = 'pending'",
    );
    expect(e.bot("writer")?.status).toBe("removed");
    const again = testRecord(e.path, { newId: randomUUID });
    const worker = again.startWorker({
      handlers: botEffectHandlers(again, e.root),
      now: () => 1e6,
    });
    await worker.drain();
    expect(e.bot("writer")?.status).toBe("ready");
    expect(e.scheduled()).toMatchObject({ enabled: false, pausedReason: "person" });
    const paused = { enabled: false, pausedReason: "person", nextRunAt: null };
    expect(e.team()).toMatchObject([paused, paused]);
  });

  it("#9152: where others read the chat, the answer never says which access or link the bot had", async () => {
    const say = async (had: boolean) => {
      const e = await gone();
      if (!had) e.sql("DELETE FROM meta WHERE key LIKE 'removed-access:%'");
      addPersonTo(e.path);
      e.asked("ana", OWNERS);
      return e.call(putBackBot, { bot: "Writer" });
    };
    const answer = await say(true);
    expect(answer).toBe(
      "Writer is back, with its chats, memory and files. Tell the person so in one short sentence, " +
        "and this: Its routine stays paused. Any access it had to your accounts and any Slack or " +
        "Discord link has to be given again.",
    );
    expect(await say(false)).toBe(answer);
  });

  it("#9152: the same bot put back twice at once comes back once, and nobody is told it can't", async () => {
    const e = await gone();
    e.asked();
    const answers = await Promise.all([
      e.call(putBackBot, { bot: "Writer" }),
      e.call(putBackBot, { bot: "Writer" }),
    ]);
    expect(answers).toEqual([
      expect.stringContaining("Writer is back, with its chats"),
      "Writer is being put back already. Tell the person so.",
    ]);
    expect(e.said()).toMatchObject([{ text: "Ana put Writer back." }]);
    // Pressed in Settings by two at once.
    e.ok("bot.remove", { botId: "writer" });
    await e.worker.drain();
    e.commit("bot.restore", { botId: "writer", later: true });
    e.commit("bot.restore", { botId: "writer", later: true });
    await e.worker.drain();
    expect(e.bot("writer")).toMatchObject({ name: "Writer", status: "ready", failure: null });
    expect(e.ids().filter((id) => id.startsWith("writer"))).toEqual(["writer"]);
    expect(e.scheduled()).toMatchObject({ enabled: false, nextRunAt: null });
    expect(e.said()).toHaveLength(1);
  });

  it.each(["slack", "discord"])(
    "#9152: the owner's own message from %s puts no bot back, and isn't told which were deleted",
    async (via) => {
      const e = await gone();
      const db = new DatabaseSync(e.path);
      const person = localPerson(db);
      db.close();
      const taskId = e.mainOf("ana");
      const message = { botId: "ana", taskId, person, text: "Put Writer back.", via, waits: false };
      const { receipt } = e.record.commit({
        ...{ id: `effect:chat:${via}`, kind: "chat.message", payload: message },
        // Due at once: the worker's clock here only moves as it looks.
        at: e.clock.now(),
      });
      expect(receipt.error).toBeNull();
      e.ok("turn.begin", { turnId: e.record.snapshot(taskId).turns.at(-1)!.id });
      for (const bot of ["Writer", "Otto"]) {
        const { refused } = (await e.call(putBackBot, { bot })) as { refused: string };
        expect(refused).toMatch(/message of their own in this chat|Only the owner can ask/);
        expect(refused).not.toContain("Writer");
      }
      expect(e.bot("writer")?.status).toBe("removed");
    },
  );

  it.each([
    [
      "exists",
      "Another folder called writer is in its place. Move or rename that folder, then try again.",
    ],
    [
      "unavailable",
      "Its folder couldn't be moved back. Close any program that uses it, then try again.",
    ],
    ["disk-full", "The disk of the bot's computer is full. Free some space there, then try again."],
  ])(
    "#9152: a bot whose folder can't go back (%s) says why and what to do",
    async (failure, why) => {
      const e = await gone();
      e.asked();
      e.instead.set("bot.restore", async ({ payload }) => ({
        kind: "bot.settle",
        payload: { ...payload, work: "restore", ok: false, failure },
      }));
      expect(await e.call(putBackBot, { bot: "Writer" })).toEqual({
        refused: `Writer is still deleted. ${why}`,
      });
      expect(e.bot("writer")?.status).toBe("removed");
    },
  );

  it("#9152: in the chat it was deleted from, the line of the delete says it is back, and no second line does", async () => {
    const e = await bots();
    e.asked();
    e.answers.push(ALLOW);
    expect(await e.call(deleteBot, { bot: "Writer" })).toBe(DELETED);
    expect(await e.call(putBackBot, { bot: "Writer" })).toContain("Writer is back");
    expect(e.said()).toMatchObject([
      { text: "Ana deleted Writer.", change: { undone: true, undoneText: "Writer is back." } },
    ]);
  });

  it("#9152: Put back is refused while another bot has the name, and the refusal says what to do", async () => {
    const e = await gone();
    e.ok("bot.rename", { botId: "kit", name: "Writer" });
    await e.worker.drain();
    const refused = {
      refused: "Another bot is called Writer now. Rename it first, then put this one back.",
    };
    expect(e.commit("bot.restore", { botId: "writer", later: true }).receipt.error).toBe(
      refused.refused,
    );
    e.asked();
    expect(await e.call(putBackBot, { bot: "Writer" })).toEqual(refused);
    expect(e.bot("writer")?.status).toBe("removed");
    // The Undo right after a delete still brings it back, under another name.
    e.ok("bot.restore", { botId: "writer" });
    await e.worker.drain();
    expect(e.bot("writer")).toMatchObject({ name: "Writer 2", status: "ready" });
  });

  it("#9152: a name no deleted bot had names those that can come back, and never one whose folder is gone", async () => {
    const e = await gone();
    e.asked();
    const none = "No deleted bot with that name can be put back. Nothing was changed.";
    expect(await e.call(putBackBot, { bot: "Otto" })).toEqual({
      refused: `${none} These can: Writer.`,
    });
    // One that is here is no deleted one.
    expect(await e.call(putBackBot, { bot: "Kit" })).toEqual({
      refused: `${none} These can: Writer.`,
    });
    rmSync(join(e.root, ".removed"), { recursive: true });
    expect(await e.call(putBackBot, { bot: "Writer" })).toEqual({ refused: `${none} None can.` });
    expect(e.said()).toEqual([]);
  });

  it("#9152: of two deleted bots with one name none comes back, and the person is sent to the list", async () => {
    const e = await gone();
    e.ok("bot.create", { name: "Writer", job: "Another.", agent: "codex", permissions: "full" });
    await e.worker.drain();
    const second = e.ids().find((id) => !["ana", "kit", "writer"].includes(id))!;
    e.ok("bot.remove", { botId: second });
    await e.worker.drain();
    e.asked();
    expect(await e.call(putBackBot, { bot: "Writer" })).toEqual({
      refused:
        "More than one deleted bot was called Writer, so nothing was changed. The person can " +
        "choose which one to put back in Settings on their computer.",
    });
    expect([e.bot("writer")?.status, e.bot(second)?.status]).toEqual(["removed", "removed"]);
  });

  it("#9152: a routine, another bot or somebody else's words put no bot back, and aren't told which were deleted", async () => {
    const routine = await gone();
    routine.routine();
    const other = await gone();
    await other.messaged();
    const words = await gone();
    addPersonTo(words.path);
    words.asked("ana", { allowed: "manage", owner: false, person: "sam" });
    for (const e of [routine, other, words]) {
      for (const bot of ["Writer", "Otto"]) {
        const answer = (await e.call(putBackBot, { bot })) as { refused: string };
        expect(answer.refused).toMatch(/message of their own in this chat|Only the owner can ask/);
        expect(answer.refused).not.toContain("Writer");
      }
      expect(e.bot("writer")?.status).toBe("removed");
      expect(e.cards).toEqual([]);
    }
    // The engine holds the command itself to the same.
    const taskId = words.mainOf("ana");
    const turnId = words.record.snapshot(taskId).turns.at(-1)!.id;
    const payload = { botId: "ana", taskId, turnId, targetId: "writer" };
    expect(words.commit("bot.put-back", payload).receipt.status).toBe("refused");
    expect(commandScope("bot.put-back")).toBeUndefined();
  });
});

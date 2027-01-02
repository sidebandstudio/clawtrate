// A bot's change of one of Clawtrate's settings from its chat (#3873), mostly on `set_new_bots_start`: the
// change and its line in one commit, one Undo for every setting, `replacedBy` once a newer write of
// the same setting stands, and the card a run no person's own words began gets. Each command is
// committed as the tool endpoint and the runner commit it, against the engine's record alone.
import {
  ALLOWED_MAX,
  ASK_FIRST_TOOLS,
  ScriptedAgent,
  type AgentAdapter,
  type AgentCapabilities,
  type RequestAnswer,
  type ScriptStep,
} from "@clawtrate/agents";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  ENGINE_PROTOCOL,
  startEngine,
  type CheckIn,
  type CheckInRun,
  type EngineRecord,
} from "../src/index.ts";
import { APP_SETTINGS } from "../src/app-settings.ts";
import { canAsk } from "../src/bots/can-ask.ts";
import { botUpdate } from "../src/bots/record.ts";
import {
  cardSetting,
  SETTING_CHANGE_CHANGED_SINCE,
  SETTING_CHANGE_NOTHING_TO_UNDO,
  settingChangeBot,
  settingCommand,
  settingNotTheOwner,
  SETTINGS,
} from "../src/setting-changes.ts";
import { MODEL_COST, NAME_IN_USE, subscriptionDeciders } from "../src/subscriptions/record.ts";
import { CHANGED, DECLINED, NOT_ANSWERED, STOPPED } from "../src/tools/asking.ts";
import {
  askAgain,
  askBeforeEachUse,
  setMessagesFrom,
  setReadsAboutYou,
} from "../src/tools/access-settings.ts";
import {
  removeSubscription,
  renameSubscription,
  setNewBotsStart,
  setRunTimeLimit,
} from "../src/tools/change-setting.ts";
import { setMacAccess } from "../src/tools/mac-access.ts";
import { setBotModel } from "../src/tools/subscriptions.ts";
import { messageBot } from "../src/tools/message-bot.ts";
import { setEffort, setFastMode, setRunLimit, setWeekLimit } from "../src/tools/run-settings.ts";
import { notGivenTo } from "../src/tools/server.ts";
import { ToolRefusal, type Tool, type ToolContext } from "../src/tools/tool.ts";
import type { From } from "../src/turns/speaker.ts";
import { TURN_LIMIT_DEFAULT_MINUTES } from "../src/wire/frames.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { commandScope } from "../src/wire/scopes.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, owner, SECRET, until, type Frame, type Peer } from "./socket.ts";

// A second credential that may read and operate but not manage.
const OPERATOR = "operator-secret-3873-5d1a-4e7c-b290";
/** The right a tool is told every command needs; the real one when unset. */
const needs = vi.hoisted((): { scope?: ReturnType<typeof Scopes.commandScope> } => ({}));
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    commandScope: (kind: string) => needs.scope ?? real.commandScope(kind),
    credentialScopes: (credential: string, ownerSecret: string) =>
      credential === OPERATOR
        ? ["read", "operate"]
        : real.credentialScopes(credential, ownerSecret),
  };
});

/** What the engine calls a Codex subscription: the agent's own by its program alone. */
const NAME = (name: string) => (name === "Codex" ? name : `Codex\u00a0·\u00a0${name}`);
const SAID = (plan: string) => `New Codex bots now use ${NAME(plan)}.`;
const BACK = (plan: string) => `New Codex bots use ${NAME(plan)} again.`;
const ASKS = (plan: string, now?: string) =>
  `Use ${NAME(plan)} for new Codex bots?${now === undefined ? "" : ` They use ${NAME(now)} now.`}`;
const TOLD = " The task shows a line saying so, and the person can undo it.";
const ALLOW: RequestAnswer = { optionId: "allow_once" };
const DECLINE: RequestAnswer = { optionId: "decline" };

interface Card {
  requestId: string;
  prompt: string;
  options: unknown;
  /** The whole of what its words cut. */
  text?: string | undefined;
}

/**
 * A record with Ada on Codex, two more Codex subscriptions, Work and Home, and her main task; and a
 * call of `set_new_bots_start` as Ada, in the run going in that task.
 */
function setting({
  permissions = "full",
  more = [],
  agent = "codex",
  tools = [],
  says = {},
  notGiven = [],
}: {
  permissions?: "full" | "ask";
  /** More bots, by name; each one's id is its name's place here: "more-0". */
  more?: string[];
  /** What Ada runs on, the tools it last reported, and what a stand-in for its program can do. */
  agent?: "codex" | "claude" | "opencode";
  tools?: string[];
  says?: Partial<AgentCapabilities>;
  /** The engine's tools Ada hasn't got, as a rule names them. */
  notGiven?: readonly string[];
} = {}) {
  const path = recordPath();
  // As the engine's start puts them together.
  const canAskOf = canAsk({ here: () => says, there: () => undefined, notGiven: () => notGiven });
  const record = testRecord(path, {
    newId: randomUUID,
    deciders: {
      ...subscriptionDeciders({ engineHome: tempDir("engine-home-") }),
      "bot.update": botUpdate(canAskOf),
      "setting.change.bot": settingChangeBot(botUpdate(canAskOf)),
    },
  });
  const db = new DatabaseSync(path);
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
     VALUES ('ada', 'Ada', 'null', 'codex', ?, 0, 'ready', 'codex'),
       ('kit', 'Kit', 'null', 'codex', 'full', 0, 'ready', 'codex'),
       ('otto', 'Otto', 'null', 'codex', 'full', 0, 'ready', 'codex')`,
  ).run(permissions);
  if (agent !== "codex" || tools.length > 0)
    db.prepare("UPDATE bots SET agent = ?, subscription = ?, tools_json = ? WHERE id = 'ada'").run(
      agent,
      agent,
      JSON.stringify({ agent, tools }),
    );
  for (const [index, name] of more.entries())
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready', 'codex')`,
    ).run(`more-${index}`, name);
  db.close();
  /** Puts into the record what no command here can. */
  const write = (sql: string) => {
    const own = new DatabaseSync(path);
    own.exec(sql);
    own.close();
  };
  let at = 1000;
  const commit = (kind: string, payload: Record<string, unknown>, from?: From) =>
    record.commit({ id: randomUUID(), kind, payload, at: ++at, ...(from && { from }) });
  const ok = (kind: string, payload: Record<string, unknown>, from?: From) => {
    const result = commit(kind, payload, from);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const added = (name: string) =>
    String(ok("subscription.add", { agent: "codex", name }).receipt.made[0]);
  const work = added("Work");
  const home = added("Home");
  ok("task.main.check", {});
  /** The task the tool is called in: Ada's main chat, or the one a routine's run went to. */
  let taskId = record.view((state) => state.mainTask("ada")!.id);
  /** The run a person's own message in Ada's main chat began, `from`'s with a team; its id. */
  const asked = (from?: From) => {
    ok("message.send", { taskId, text: "Start new Codex bots on Work." }, from);
    const turnId = record.snapshot(taskId).turns.at(-1)!.id;
    ok("turn.begin", { turnId });
    return turnId;
  };
  /** From here on the tool is called in a new chat of Ada's. */
  const newChat = () => {
    const made = ok("task.create", { botId: "ada", title: "" });
    taskId = String(made.events.find((event) => event.kind === "task.created")!.taskId);
  };
  /** The run a routine of Ada's began, as Run now starts it, in a task of its own; its id. */
  const routine = () => {
    const checkIn = ok("checkin.create", {
      botId: "ada",
      name: "Tidy",
      text: "Start new Codex bots on Work.",
      schedule: { kind: "every", ms: 3_600_000, anchor: at },
    }).events[0]?.payload.checkIn as CheckIn;
    const { events } = ok("checkin.run", { checkInId: checkIn.id });
    const run = events.find((event) => event.kind === "checkin.ran")?.payload.run as CheckInRun;
    taskId = run.taskId!;
    ok("turn.begin", { turnId: run.turnId! });
    return run.turnId!;
  };
  /** The run a message from Kit began, sent as its `message_bot` sends it; its id. */
  const messaged = async () => {
    const kits = record.view((state) => state.mainTask("kit")!.id);
    ok("message.send", { taskId: kits, text: "Ask Ada." });
    const from = record.snapshot(kits).turns.at(-1)!.id;
    ok("turn.begin", { turnId: from });
    const started = { count: 0 };
    await messageBot.run({ bot: "Ada", message: "Change your settings." }, {
      ...{ ...context(), botId: "kit", taskId: kits, turnId: from },
      startedThisTurn: () => started,
    } as unknown as ToolContext);
    const main = record.view((state) => state.mainTask("ada")!.id);
    taskId = record.shell().tasks.find((each) => each.botId === "ada" && each.id !== main)!.id;
    const turnId = record.snapshot(taskId).turns.at(-1)!.id;
    ok("turn.begin", { turnId });
    return turnId;
  };
  const ended = (turnId: string) => ok("turn.end", { turnId, status: "finished" });
  /** The cards the tool put up, each as the record kept it when it was asked. */
  const cards: Card[] = [];
  /** What the person answers each card, in order; none ends the call unanswered. */
  const answers: (RequestAnswer | undefined)[] = [];
  /** What happens while the next card is up, before its answer comes. */
  const meanwhile: (() => void)[] = [];
  /** The subscriptions a look found signed out. */
  const signedOut = new Set<string>();
  /** The models Codex's own list has. */
  const models: unknown[] = [];
  const context = (): ToolContext =>
    ({
      botId: "ada",
      taskId,
      // As the endpoint gives it: the turn running when the call came.
      turnId: record.view((state) => state.runningTurn(taskId)?.id),
      record,
      signal: new AbortController().signal,
      now: () => at,
      canAsk: canAskOf,
      programs: {
        list: () => [{ agent: "codex", modelsListed: true, models }],
        // It reads the record, as the engine's own does.
        signInOf: ({ id }: { id: string }) =>
          record.view((state) => state.subscription(id)) && {
            state: signedOut.has(id) ? "not-signed-in" : "ready",
          },
      },
      commit: (kind: string, payload: Record<string, unknown>) =>
        record.commit({ id: `effect:tool:${randomUUID()}`, kind, payload, at: ++at }),
      refusal: (kind: string, payload: Record<string, unknown>) =>
        record.refusal({ id: `report:tool:${randomUUID()}`, kind, payload, at }),
      async awaitAnswer(turnId: string, requestId: string, open: () => boolean) {
        if (!open()) return undefined;
        const request = record.view((state) => state.request(turnId, requestId))!;
        cards.push({
          ...{ requestId, prompt: String(request.prompt), options: request.options },
          text: request.text,
        });
        meanwhile.shift()?.();
        const answer = answers.shift();
        // As the server takes a person's answer: the record first, then the call learns it.
        if (answer !== undefined) ok("request.answer", { turnId, requestId, answer });
        return answer;
      },
    }) as unknown as ToolContext;
  /** The tool's answer as the agent reads it: its text, or its refusal as `refused`. */
  const call = async (tool: Tool, input: Record<string, unknown>) => {
    try {
      const result = await tool.run(input as never, context());
      return typeof result === "string" ? result : result.text;
    } catch (error) {
      if (error instanceof ToolRefusal)
        return { refused: error.message, forPerson: error.forPerson };
      throw error;
    }
  };
  const run = (subscription: string, agent = "codex") =>
    call(setNewBotsStart, { agent, subscription });
  const startsOn = () => record.view((state) => state.newBotSubscription("codex") ?? "codex");
  /** The setting changes' lines in Ada's main chat, as the record keeps them. */
  const lines = () =>
    record.snapshot(taskId).messages.filter((message) => message.change !== undefined);
  const changeOf = (index: number) => lines()[index]!.change!.changeId;
  const undo = (changeId: string) => commit("setting.undo", { changeId });
  const requests = () => record.snapshot(taskId).requests;
  return {
    ...{ record, write, ok, commit, work, home, asked, newChat, routine, messaged, ended },
    taskId: () => taskId,
    ...{
      cards,
      answers,
      meanwhile,
      signedOut,
      models,
      call,
      run,
      startsOn,
      lines,
      changeOf,
      undo,
      requests,
    },
  };
}

describe("#3873: a bot changes a setting from its chat", () => {
  it("#3873: set_new_bots_start changes where new bots start at once, in one commit with its line, and reads it back", async () => {
    const s = setting();
    s.asked();
    expect(await s.run(s.work)).toBe(`${SAID("Work")}${TOLD}`);
    expect(s.startsOn()).toBe(s.work);
    // No card: a person's own message, of someone who may change it, began the run.
    expect(s.cards).toEqual([]);
    const [line] = s.lines();
    expect(line).toMatchObject({
      role: "system",
      text: SAID("Work"),
      line: null,
      change: {
        setting: "new-bots-start:codex",
        botId: "ada",
        from: "codex",
        to: s.work,
        undone: false,
      },
    });
    expect(line!.change!.replacedBy).toBeUndefined();
    // The write and the line are one commit: the change's own command id is the line's.
    const events = s.record
      .eventsAfter(0)
      .filter((event) => event.commandId === line!.change!.changeId);
    expect(events.map((event) => event.kind)).toEqual(["subscription.default.set", "message.sent"]);
  });

  it("#3873: an app that doesn't know a setting's line shows its whole sentence, with no Undo", () => {
    const s = setting();
    s.ok("setting.change.bot", {
      botId: "ada",
      turnId: s.asked(),
      taskId: s.taskId(),
      setting: "new-bots-start",
      of: "codex",
      to: s.work,
    });
    const [line] = s.lines();
    // The sentence is the message's own text, and nothing is in `line`, which an app from before
    // hides when it doesn't know its kind.
    expect(line).toMatchObject({ role: "system", text: SAID("Work"), line: null });
  });

  it("#3873: Undo puts back what was there, its line says so in place of the sentence, and a second press undoes nothing", async () => {
    const s = setting();
    s.asked();
    await s.run(s.work);
    const changeId = s.changeOf(0);
    const undone = s.undo(changeId);
    expect(undone.receipt.status).toBe("accepted");
    expect(undone.events.map((event) => event.kind)).toEqual([
      "subscription.default.set",
      "setting.replaced",
      "setting.undone",
    ]);
    expect(s.startsOn()).toBe("codex");
    expect(s.lines()[0]).toMatchObject({
      text: SAID("Work"),
      change: { undone: true, undoneText: BACK("Codex") },
    });
    expect(s.lines()[0]!.change!.replacedBy).toBeUndefined();
    for (const id of [changeId, "no-such-change"]) {
      expect(s.undo(id).receipt).toMatchObject({
        status: "refused",
        error: SETTING_CHANGE_NOTHING_TO_UNDO,
      });
    }
    expect(s.startsOn()).toBe("codex");
  });

  it("#3873: a person's own change of the setting in Settings takes the line's Undo away, even back to what the bot chose", async () => {
    const s = setting();
    s.asked();
    await s.run(s.work);
    const person = s.ok("subscription.default.set", { agent: "codex", subscription: s.home });
    expect(s.lines()[0]!.change).toMatchObject({ replacedBy: person.receipt.commandId });
    // In the line's own task, so a chat open on it takes Undo away too.
    expect(person.events.at(-1)).toMatchObject({
      kind: "setting.replaced",
      taskId: s.taskId(),
      payload: { messageId: s.lines()[0]!.id, by: person.receipt.commandId },
    });
    s.ok("subscription.default.set", { agent: "codex", subscription: s.work });
    expect(s.undo(s.changeOf(0)).receipt).toMatchObject({
      status: "refused",
      error: SETTING_CHANGE_CHANGED_SINCE,
    });
    expect(s.startsOn()).toBe(s.work);
    expect(s.lines()[0]!.change!.undone).toBe(false);
    // Another agent's setting is another setting: Claude Code's leaves Codex's line alone.
    const t = setting();
    t.asked();
    await t.run(t.work);
    t.ok("subscription.default.set", { agent: "claude", subscription: "claude" });
    expect(t.lines()[0]!.change!.replacedBy).toBeUndefined();
  });

  it("#3873: a bot's newer change takes the older line's Undo, and undoing the newer gives it back", async () => {
    const s = setting();
    s.asked();
    await s.run(s.work);
    await s.run(s.home);
    const [older, newer] = [s.changeOf(0), s.changeOf(1)];
    expect(s.lines()[0]!.change!.replacedBy).toBe(newer);
    expect(s.lines()[1]).toMatchObject({
      text: SAID("Home"),
      change: { from: s.work, to: s.home },
    });
    expect(s.undo(older).receipt).toMatchObject({ error: SETTING_CHANGE_CHANGED_SINCE });
    expect(s.undo(newer).receipt.status).toBe("accepted");
    expect(s.startsOn()).toBe(s.work);
    expect(s.lines()[0]!.change!.replacedBy).toBeUndefined();
    expect(s.lines()[1]!.change!.replacedBy).toBeUndefined();
    expect(s.undo(older).receipt.status).toBe("accepted");
    expect(s.startsOn()).toBe("codex");
  });

  it("#3873: removing the subscription new bots start on takes the line's Undo away, and removing another leaves it", async () => {
    const s = setting();
    s.asked();
    await s.run(s.work);
    s.ok("subscription.remove", { subscriptionId: s.home });
    expect(s.lines()[0]!.change!.replacedBy).toBeUndefined();
    const removed = s.ok("subscription.remove", { subscriptionId: s.work });
    expect(s.startsOn()).toBe("codex");
    expect(s.lines()[0]!.change!.replacedBy).toBe(removed.receipt.commandId);
    expect(s.undo(s.changeOf(0)).receipt).toMatchObject({
      status: "refused",
      error: SETTING_CHANGE_CHANGED_SINCE,
    });
  });

  it("#3873: a change the setting refuses writes no line, and one already made writes nothing", async () => {
    const s = setting();
    const turnId = s.asked();
    // A subscription of another agent: the tool refuses before anything is committed.
    expect(await s.run("claude")).toEqual({
      refused:
        "That isn't one of Codex's subscriptions. list_subscriptions lists them, with their ids.",
    });
    // The engine's command refuses what the person's own command refuses, with no line.
    const refused = s.commit("setting.change.bot", {
      botId: "ada",
      taskId: s.taskId(),
      turnId,
      setting: "new-bots-start",
      of: "codex",
      to: "no-such-subscription",
    });
    expect(refused.receipt.status).toBe("refused");
    expect(refused.events).toEqual([]);
    expect(await s.run("codex")).toBe(
      "New bots of that agent start there already. Nothing was changed.",
    );
    expect(s.lines()).toEqual([]);
    expect(s.startsOn()).toBe("codex");
  });

  it("#7307: an accepted change that reads differently afterwards doesn't say that nothing was changed", async () => {
    const s = setting();
    s.asked();
    const entry = SETTINGS["new-bots-start"]!;
    const { read } = entry;
    // Once it is on Work, it reads as Home.
    const reads = vi.spyOn(entry, "read").mockImplementation((state, of) => {
      const now = read(state, of);
      return now === s.work ? s.home : now;
    });
    onTestFinished(() => reads.mockRestore());
    const accepted = "The change was accepted, but the setting reads differently now.";
    expect(await s.run(s.work)).toEqual({
      refused: `${accepted} Read it again before you tell the person or change it again.`,
      forPerson: accepted,
    });
    expect(s.startsOn()).toBe(s.work);
    expect(s.lines()).toHaveLength(1);
  });

  it("#3873: in a routine's run the change asks with one card, and Allow makes exactly that", async () => {
    const s = setting();
    s.routine();
    s.answers.push(ALLOW);
    expect(await s.run(s.work)).toBe(`${SAID("Work")}${TOLD}`);
    expect(s.cards).toEqual([
      {
        requestId: expect.stringMatching(/^tool-setting:new-bots-start:codex:/),
        prompt: ASKS("Work"),
        // Allow and Don't allow only: never Always allow.
        options: [
          { id: "allow_once", label: "Allow" },
          { id: "decline", label: "Don't allow" },
        ],
      },
    ]);
    expect(s.startsOn()).toBe(s.work);
    expect(s.lines()).toHaveLength(1);
    // The card names its setting, whose own command's right Allow takes.
    expect(cardSetting(s.cards[0]!.requestId)).toBe("new-bots-start:codex");
    expect(commandScope(settingCommand("new-bots-start:codex")!)).toBe("manage");
    expect(cardSetting("approval-1")).toBeUndefined();
  });

  it("#3873: the card says where new bots start now only while one is chosen: the agent's own default is no choice", async () => {
    const s = setting();
    s.routine();
    s.answers.push(DECLINE, DECLINE);
    s.ok("subscription.default.set", { agent: "codex", subscription: s.home });
    await s.run(s.work);
    s.ok("subscription.default.set", { agent: "codex", subscription: "codex" });
    await s.run(s.work);
    expect(s.cards.map((card) => card.prompt)).toEqual([ASKS("Work", "Home"), ASKS("Work")]);
  });

  it("#3873: a call that comes after its run was stopped or ended changes nothing and asks nothing", async () => {
    for (const over of ["stopped", "ended"] as const) {
      const s = setting();
      const turnId = s.asked();
      if (over === "stopped") s.ok("turn.stop", { turnId });
      else s.ended(turnId);
      expect(await s.run(s.work), over).toEqual({ refused: STOPPED });
      // The write itself is refused too, for a Stop that comes after the tool looked.
      const late = s.commit("setting.change.bot", {
        ...{ botId: "ada", taskId: s.taskId(), turnId },
        ...{ setting: "new-bots-start", of: "codex", to: s.work },
      });
      expect(late.receipt.status, over).toBe("refused");
      expect(late.events).toEqual([]);
      expect(s.cards).toEqual([]);
      expect(s.lines()).toEqual([]);
      expect(s.startsOn()).toBe("codex");
    }
  });

  it("#3873: a setting whose own command needs another right than changing settings always asks", async () => {
    needs.scope = "owner";
    onTestFinished(() => void delete needs.scope);
    const s = setting();
    s.asked();
    s.answers.push(DECLINE);
    expect(await s.run(s.work)).toEqual({ refused: DECLINED });
    expect(s.cards).toHaveLength(1);
  });

  it("#3873: Undo's sentence names what is back as it is called at the Undo", async () => {
    const s = setting();
    s.ok("subscription.default.set", { agent: "codex", subscription: s.home });
    s.asked();
    await s.run(s.work);
    expect(s.lines()[0]!.change).not.toHaveProperty("undoneText");
    s.ok("subscription.rename", { subscriptionId: s.home, name: "Family" });
    expect(s.undo(s.changeOf(0)).receipt.status).toBe("accepted");
    expect(s.lines()[0]!.change).toMatchObject({ undone: true, undoneText: BACK("Family") });
  });

  it("#3873: a declined or unanswered card changes nothing and leaves no line", async () => {
    const s = setting();
    s.routine();
    s.answers.push(DECLINE, undefined);
    expect(await s.run(s.work)).toEqual({ refused: DECLINED });
    expect(await s.run(s.work)).toEqual({ refused: NOT_ANSWERED });
    expect(s.startsOn()).toBe("codex");
    expect(s.lines()).toEqual([]);
    // The unanswered card is taken down, never taken as a yes.
    expect(s.requests().map((request) => request.status)).toEqual(["answered", "closed"]);
  });

  it("#3873: Allow is refused once the setting changed while the card was up", async () => {
    const s = setting();
    s.routine();
    s.answers.push(ALLOW);
    s.meanwhile.push(() =>
      s.ok("subscription.default.set", { agent: "codex", subscription: s.home }),
    );
    expect(await s.run(s.work)).toEqual({ refused: CHANGED });
    expect(s.startsOn()).toBe(s.home);
    expect(s.lines()).toEqual([]);
  });

  it("#3873: a bot that asks before changes asks for this too, even when a person's message began the run", async () => {
    const s = setting({ permissions: "ask" });
    s.asked();
    s.answers.push(ALLOW);
    expect(await s.run(s.work)).toBe(`${SAID("Work")}${TOLD}`);
    expect(s.cards).toHaveLength(1);
    expect(s.startsOn()).toBe(s.work);
  });
});

describe("#3873: a bot renames a subscription", () => {
  const named = (s: ReturnType<typeof setting>, id: string) =>
    s.record.view((state) => state.subscription(id)?.name);
  const rename = (s: ReturnType<typeof setting>, name: string, id = s.work) =>
    s.call(renameSubscription, { subscription: id, name });
  const RENAMED = `Ada renamed ${NAME("Work")} to ${NAME("Client")}.`;

  it("#3873: rename_subscription renames it at once, with a line that names the bot and both names, and Undo gives the old name back", async () => {
    const s = setting();
    s.asked();
    // Kept as the person's own rename keeps it: with no spaces around it.
    expect(await rename(s, " Client ")).toBe(`${RENAMED}${TOLD}`);
    expect(named(s, s.work)).toBe("Client");
    expect(s.cards).toEqual([]);
    expect(s.lines()).toMatchObject([
      {
        text: RENAMED,
        change: { setting: `subscription-name:${s.work}`, from: "Work", to: "Client" },
      },
    ]);
    expect(s.undo(s.changeOf(0)).receipt.status).toBe("accepted");
    expect(named(s, s.work)).toBe("Work");
    expect(s.lines()[0]!.change).toMatchObject({
      undone: true,
      undoneText: `${NAME("Client")} is called ${NAME("Work")} again.`,
    });
  });

  it("#3873: Undo of a rename is refused once it is renamed again or removed, and saving the name it has leaves it", async () => {
    const s = setting();
    s.asked();
    await rename(s, "Client");
    s.ok("subscription.rename", { subscriptionId: s.work, name: "Client" });
    // Another subscription's name is another setting.
    s.ok("subscription.rename", { subscriptionId: s.home, name: "Family" });
    expect(s.lines()[0]!.change!.replacedBy).toBeUndefined();
    const again = s.ok("subscription.rename", { subscriptionId: s.work, name: "Studio" });
    expect(s.lines()[0]!.change!.replacedBy).toBe(again.receipt.commandId);
    expect(s.undo(s.changeOf(0)).receipt).toMatchObject({ error: SETTING_CHANGE_CHANGED_SINCE });
    expect(named(s, s.work)).toBe("Studio");
    await rename(s, "Private", s.home);
    const removed = s.ok("subscription.remove", { subscriptionId: s.home });
    expect(s.lines()[1]!.change!.replacedBy).toBe(removed.receipt.commandId);
    expect(s.undo(s.changeOf(1)).receipt).toMatchObject({ error: SETTING_CHANGE_CHANGED_SINCE });
  });

  it("#3873: a rename the person's own rename refuses changes nothing, and neither does Undo to a name taken since", async () => {
    const s = setting();
    s.asked();
    expect(await rename(s, "home")).toEqual({ refused: NAME_IN_USE });
    expect(await rename(s, "Client", "codex")).toEqual({
      refused: "The default subscription cannot be changed.",
    });
    expect(await rename(s, "Client", "no-such-subscription")).toEqual({
      refused: "That subscription isn't listed. Call list_subscriptions for the ids.",
    });
    expect(await rename(s, "Work")).toBe(
      "That subscription has that name already. Nothing was changed.",
    );
    expect(s.lines()).toEqual([]);
    await rename(s, "Client");
    s.ok("subscription.rename", { subscriptionId: s.home, name: "Work" });
    expect(s.undo(s.changeOf(0)).receipt).toMatchObject({ status: "refused", error: NAME_IN_USE });
    expect(named(s, s.work)).toBe("Client");
    expect(s.lines()[0]!.change!.undone).toBe(false);
  });

  it("#3873: in a routine's run a rename asks with one card that says both names", async () => {
    const s = setting();
    s.routine();
    s.answers.push(ALLOW);
    expect(await rename(s, "Client")).toBe(`${RENAMED}${TOLD}`);
    expect(s.cards.map((card) => card.prompt)).toEqual([
      `Rename ${NAME("Work")} to ${NAME("Client")}?`,
    ]);
    expect(cardSetting(s.cards[0]!.requestId)).toBe(`subscription-name:${s.work}`);
    expect(commandScope(settingCommand(`subscription-name:${s.work}`)!)).toBe("manage");
  });
});

describe("#3873: a bot removes a named subscription", () => {
  type Setting = ReturnType<typeof setting>;
  const remove = (s: Setting, subscription = s.work) =>
    s.call(removeSubscription, { subscription });
  /** Puts bots on Work, as their settings do. */
  const onWork = (s: Setting, ...bots: string[]) => {
    for (const botId of bots) s.ok("bot.update", { botId, agent: "codex", subscription: s.work });
  };
  const runsOn = (s: Setting, id: string) => s.record.view((state) => state.bot(id)!.subscription);
  const there = (s: Setting) => s.record.view((state) => state.subscription(s.work) !== undefined);
  const LEAVES = " This can't be undone. Sign-in data may stay on the bot's computer.";

  it("#3873: it always asks, saying which bots move and where, and Allow does that in one commit with a line without Undo", async () => {
    const s = setting();
    onWork(s, "ada", "kit");
    // The person's own message, to a bot that never asks.
    s.asked();
    s.answers.push(DECLINE, ALLOW);
    expect(await remove(s)).toEqual({ refused: DECLINED });
    expect(there(s)).toBe(true);
    expect(s.lines()).toEqual([]);

    const said = `Ada removed ${NAME("Work")}; 2 bots moved to Codex.`;
    expect(await remove(s)).toBe(`${said} The task shows a line saying so.`);
    expect(s.cards.map((card) => card.prompt)).toEqual(
      Array(2).fill(`Remove ${NAME("Work")}? Ada and Kit move to Codex.${LEAVES}`),
    );
    expect(cardSetting(s.cards[0]!.requestId)).toBe(`subscription-removed:${s.work}`);
    expect(commandScope(settingCommand(`subscription-removed:${s.work}`)!)).toBe("manage");
    expect(there(s)).toBe(false);
    expect([runsOn(s, "ada"), runsOn(s, "kit")]).toEqual(["codex", "codex"]);
    const [line] = s.lines();
    expect(line!.text).toBe(said);
    const { changeId, replacedBy } = line!.change!;
    // Said to be replaced by itself, so no app offers an Undo that couldn't be done.
    expect(replacedBy).toBe(changeId);
    const kinds = s.record
      .eventsAfter(0)
      .filter((event) => event.commandId === changeId)
      .map((event) => event.kind);
    expect(kinds).toContain("subscription.removed");
    expect(kinds.at(-1)).toBe("message.sent");
    expect(s.undo(changeId).receipt).toMatchObject({
      status: "refused",
      error: SETTING_CHANGE_NOTHING_TO_UNDO,
    });
  });

  it("#3873: its bots go where the agent's new bots start, and with none on it the card names none and says where new ones start", async () => {
    const s = setting();
    s.ok("subscription.default.set", { agent: "codex", subscription: s.home });
    onWork(s, "kit");
    s.asked();
    s.answers.push(ALLOW, ALLOW);
    await remove(s);
    expect(s.cards[0]!.prompt).toBe(
      `Remove ${NAME("Work")}? Kit moves to ${NAME("Home")}.${LEAVES}`,
    );
    expect(s.lines()[0]!.text).toBe(`Ada removed ${NAME("Work")}; 1 bot moved to ${NAME("Home")}.`);
    expect(runsOn(s, "kit")).toBe(s.home);

    const alone = setting();
    // Where new bots start itself: they start on the agent's own again.
    alone.ok("subscription.default.set", { agent: "codex", subscription: alone.work });
    alone.asked();
    alone.answers.push(ALLOW);
    await remove(alone);
    expect(alone.cards[0]!.prompt).toBe(
      `Remove ${NAME("Work")}? New Codex bots start on Codex again.${LEAVES}`,
    );
    expect(alone.lines()[0]!.text).toBe(`Ada removed ${NAME("Work")}.`);
    expect(alone.startsOn()).toBe("codex");
  });

  it("#7368: the card says that its bots wait where the subscription they move to is signed out", async () => {
    const s = setting();
    s.signedOut.add("codex");
    onWork(s, "kit");
    s.asked();
    s.answers.push(DECLINE, DECLINE, DECLINE, ALLOW);
    await remove(s);
    onWork(s, "ada");
    await remove(s);
    s.signedOut.clear();
    await remove(s);
    const moves = `Remove ${NAME("Work")}? Ada and Kit move to Codex.`;
    expect(s.cards.map((card) => card.prompt)).toEqual([
      `Remove ${NAME("Work")}? Kit moves to Codex. Codex is signed out, so it waits until you sign in.${LEAVES}`,
      `${moves} Codex is signed out, so they wait until you sign in.${LEAVES}`,
      `${moves}${LEAVES}`,
    ]);
    // Signed out while the card is up: Allow doesn't cover it.
    s.meanwhile.push(() => s.signedOut.add("codex"));
    expect(await remove(s)).toEqual({ refused: CHANGED });
    expect(there(s)).toBe(true);
  });

  it("#3873: the card opens to every bot that moves where it cuts their names", async () => {
    const s = setting({ more: ["Ana", "Bo"] });
    onWork(s, "ada", "kit", "more-0", "more-1");
    s.asked();
    s.answers.push(DECLINE);
    await remove(s);
    const [card] = s.cards;
    expect(card!.prompt).toMatch(/\? \w+, \w+ and 2 more move to Codex\. This can't be undone\./);
    const [where, all] = card!.text!.split(": ");
    expect(where).toBe("Moving to Codex");
    expect(all!.split(", ").sort()).toEqual(["Ada", "Ana", "Bo", "Kit"]);
  });

  it("#3873: a deleted bot that can come back moves too, and the card and the line count it", async () => {
    const s = setting();
    onWork(s, "kit", "otto");
    s.write("UPDATE bots SET status = 'removed' WHERE id = 'otto'");
    s.asked();
    s.answers.push(ALLOW);
    await remove(s);
    expect(s.cards[0]).toMatchObject({
      prompt: `Remove ${NAME("Work")}? Kit and 1 deleted bot move to Codex.${LEAVES}`,
      text: "Moving to Codex: Kit, Otto (deleted)",
    });
    expect(s.lines()[0]!.text).toBe(`Ada removed ${NAME("Work")}; 2 bots moved to Codex.`);
    expect([runsOn(s, "kit"), runsOn(s, "otto")]).toEqual(["codex", "codex"]);
  });

  it("#3873: Allow removes nothing once the bots on it aren't the card's, also where another has the same name", async () => {
    const s = setting({ more: ["Kit"] });
    onWork(s, "kit");
    s.asked();
    s.answers.push(ALLOW, ALLOW);
    s.meanwhile.push(
      () => onWork(s, "otto"),
      () => {
        s.ok("bot.update", { botId: "kit", agent: "codex", subscription: "codex" });
        onWork(s, "more-0");
      },
    );
    expect(await remove(s)).toEqual({ refused: CHANGED });
    expect([runsOn(s, "kit"), runsOn(s, "otto")]).toEqual([s.work, s.work]);
    s.ok("bot.update", { botId: "otto", agent: "codex", subscription: "codex" });
    expect(await remove(s)).toEqual({ refused: CHANGED });
    expect(runsOn(s, "more-0")).toBe(s.work);
    expect(there(s)).toBe(true);
    expect(s.lines()).toEqual([]);
  });

  it("#3873: an agent's own subscription is refused in the command's own words, with no card", async () => {
    const s = setting();
    s.asked();
    expect(await remove(s, "codex")).toEqual({
      refused: "The default subscription cannot be changed.",
    });
    expect(await remove(s, "no-such")).toEqual({
      refused: "That subscription isn't listed. Call list_subscriptions for the ids.",
    });
    expect(s.cards).toEqual([]);
  });
});

describe("#3873: a bot sets how long a reply may take", () => {
  const limit = (s: ReturnType<typeof setting>) =>
    s.record.view((state) => state.settings().turnLimitMinutes);
  const set = (s: ReturnType<typeof setting>, minutes: number) =>
    s.call(setRunTimeLimit, { minutes });

  it("#3873: set_run_time_limit sets the time limit at once, says what it was, and Undo puts that back", async () => {
    const s = setting();
    s.ok("settings.set", { turnLimitMinutes: 20 });
    s.asked();
    const said = "Replies stop after 30 minutes now, for every bot. It was 20.";
    expect(await set(s, 30)).toBe(`${said}${TOLD}`);
    expect(limit(s)).toBe(30);
    expect(s.cards).toEqual([]);
    expect(s.lines()).toMatchObject([
      { text: said, change: { setting: "turn-limit:every-bot", from: 20, to: 30 } },
    ]);
    // The bot's daily number of runs is another limit, and stays as it was.
    expect(s.record.view((state) => state.bot("ada")!.runsADay)).toBeNull();
    expect(await set(s, 30)).toBe("Replies stop after that long already. Nothing was changed.");
    expect(await set(s, 1)).toBe(
      `Replies stop after 1 minute now, for every bot. It was 30.${TOLD}`,
    );
    expect(s.undo(s.changeOf(1)).receipt.status).toBe("accepted");
    expect(s.undo(s.changeOf(0)).receipt.status).toBe("accepted");
    expect(limit(s)).toBe(20);
    expect(s.lines().map((line) => line.change!.undoneText)).toEqual([
      "Replies stop after 20 minutes again, for every bot.",
      "Replies stop after 30 minutes again, for every bot.",
    ]);
  });

  it("#3873: a person's own change of the time limit takes the line's Undo away, and another setting's leaves it", async () => {
    const s = setting();
    s.asked();
    await set(s, 30);
    s.ok("settings.set", { turnLimitMinutes: 30 });
    s.ok("settings.set", { t3Code: true });
    expect(s.lines()[0]!.change!.replacedBy).toBeUndefined();
    const person = s.ok("settings.set", { turnLimitMinutes: 45 });
    expect(s.lines()[0]!.change!.replacedBy).toBe(person.receipt.commandId);
    expect(s.undo(s.changeOf(0)).receipt).toMatchObject({ error: SETTING_CHANGE_CHANGED_SINCE });
    expect(limit(s)).toBe(45);
  });

  it("#3873: in a routine's run the time limit asks with one card that says what it is now", async () => {
    const s = setting();
    s.routine();
    s.answers.push(DECLINE);
    expect(await set(s, 30)).toEqual({ refused: DECLINED });
    expect(s.cards.map((card) => card.prompt)).toEqual([
      "Stop every bot's replies after 30 minutes? They stop after 50 now.",
    ]);
    expect(cardSetting(s.cards[0]!.requestId)).toBe("turn-limit:every-bot");
    expect(commandScope(settingCommand("turn-limit:every-bot")!)).toBe("manage");
    expect(limit(s)).toBe(50);
    expect(s.lines()).toEqual([]);
  });
});

it("#5467: no setting a bot can change, in the engine or in the app, chooses OpenCode's free models", async () => {
  const s = setting();
  const turnId = s.asked();
  const change = (name: string, to: unknown) =>
    s.commit("setting.change.bot", {
      ...{ botId: "ada", taskId: s.taskId(), turnId, setting: name, of: "every-bot", to },
      freeModels: true,
    });
  for (const name of ["free-models", "freeModels", "free_models"])
    expect(change(name, true).receipt.status, name).toBe("refused");
  for (const name of Object.keys(SETTINGS)) change(name, true);
  expect(change("turn-limit", 20).receipt.status).toBe("accepted");
  await s.call(setRunTimeLimit, { minutes: 25, freeModels: true });
  expect(s.record.view((state) => state.settings())).toEqual({ turnLimitMinutes: 25 });
  expect(JSON.stringify(APP_SETTINGS)).not.toMatch(/free/i);
  // The person's own choice, for contrast, is kept.
  s.ok("settings.set", { freeModels: true });
  expect(s.record.view((state) => state.settings().freeModels)).toBe(true);
});

describe("#9107: a bot turns on its fast mode", () => {
  const SAID =
    "Ada turned on fast mode. Quicker and costs more: it uses your limit faster, or you pay extra.";
  const ada = (s: ReturnType<typeof setting>) => s.record.view((state) => state.bot("ada"))!;
  /** What a program says of a plan's own limits, and of a sign-in that has none: an API key. */
  const PLAN = { windows: [{ id: "primary", windowMinutes: 300, usedPercent: 20 }], seenAt: 1 };
  const NO_PLAN = { windows: [], none: true, seenAt: 1 };
  const LEVELS = { efforts: ["low", "medium", "high"], defaultEffort: "high" };
  type Given = {
    agent?: "codex" | "claude";
    limits?: object | null;
    fast?: boolean;
    more?: object;
  };
  /** Ada on a model that runs fast, unless `fast` is false, paid for as `limits` says. */
  const fast = (given: Given = {}, permissions: "full" | "ask" = "full") => {
    const { agent = "codex", limits = PLAN, more = { efforts: [] } } = given;
    const s = setting({ permissions, agent });
    const model = {
      id: "quick",
      name: "Quick",
      isDefault: true,
      fast: given.fast !== false,
      ...more,
    };
    s.write(
      `INSERT INTO subscription_state (subscription_id, models_json, models_at, limits_json)
       VALUES ('${agent}', '${JSON.stringify([model])}', 1,
         ${limits === null ? "NULL" : `'${JSON.stringify(limits)}'`})`,
    );
    return s;
  };
  const on = (s: ReturnType<typeof setting>) => s.call(setFastMode, { on: true });
  const faster = (s: ReturnType<typeof setting>) => s.call(setFastMode, {});
  const efforts = (s: ReturnType<typeof setting>) =>
    s.record.snapshot(s.taskId()).messages.flatMap(({ line }) => (line ? [line] : []));
  const SHORT = "Tell the person in one short sentence.";
  const NOT_ASKED = {
    refused:
      "You can change this only when the person asks you to in the chat. Nothing was changed.",
  };
  /** What the bot reads once its effort is down and fast mode wasn't turned on by the card. */
  const lowerWith = (fast: "is on" | "stays off") =>
    "Your effort went down from High to Medium, from your next run. The task shows it with Undo. " +
    `Fast mode ${fast}, and no card for it is open here. Don't offer it again now. ${SHORT}`;

  it("#9107: asked for fast mode by name, a bot whose plan pays for it turns it on at once with what it costs, and Undo turns it off", async () => {
    // Its switch asks nothing either, so neither does a bot that asks before changes.
    for (const permissions of ["full", "ask"] as const) {
      const s = fast({}, permissions);
      s.asked();
      expect(await on(s)).toBe(
        `${SAID}${TOLD} It holds from your next run; this one keeps what it started with.`,
      );
      expect(s.cards).toEqual([]);
      expect(ada(s).fast).toBe(true);
      const [line] = s.lines();
      expect(line).toMatchObject({
        text: SAID,
        line: null,
        change: { setting: "fast-mode:ada", from: false, to: true, undone: false },
      });
      expect(settingCommand(line!.change!.setting)).toBe("bot.update");
      expect(s.undo(s.changeOf(0)).receipt.status).toBe("accepted");
      expect(ada(s).fast).toBe(false);
      expect(s.lines()[0]!.change).toMatchObject({
        undone: true,
        undoneText: "Fast mode is off again.",
      });
    }
  });

  it("#9107: where fast mode is billed on top of the plan, or nobody can tell, a card says so first and only Allow turns it on", async () => {
    const unknown = "It can be billed at a higher price for each reply.";
    for (const [given, cost] of [
      [{ agent: "claude" }, "It is billed on top of your plan, even while your plan has room."],
      [{ agent: "claude", limits: NO_PLAN }, unknown],
      [{ limits: NO_PLAN }, unknown],
      [{ limits: null }, unknown],
    ] as const) {
      const s = fast(given);
      s.asked();
      s.answers.push(DECLINE, ALLOW);
      expect(await on(s)).toMatchObject({ refused: expect.any(String) });
      expect([ada(s).fast, s.lines()]).toEqual([false, []]);
      expect(s.cards[0]!.prompt).toBe(`Turn on fast mode for Ada?\n${cost}`);
      expect(await on(s)).toContain(SAID);
      expect(ada(s).fast).toBe(true);
      expect(s.lines().map(({ text }) => text)).toEqual([SAID]);
    }
  });

  it("#9107: asked only to be faster, a bot goes one effort level down at once, and Undo puts it back", async () => {
    const s = fast({ fast: false, more: LEVELS });
    s.asked();
    const lowered = (from: string, to: string) =>
      `Your effort went down from ${from} to ${to}, from your next run. The task shows it with Undo. ${SHORT}`;
    expect(await faster(s)).toBe(lowered("High", "Medium"));
    expect(ada(s)).toMatchObject({ effort: "medium", fast: false });
    expect(await faster(s)).toBe(lowered("Medium", "Low"));
    expect(efforts(s)[1]).toMatchObject({ setting: "effort", from: "medium", to: "low" });
    // No level is lower, and there is no fast mode to offer: one sentence, and nothing changes.
    expect(await faster(s)).toBe(
      `You are as quick as you can be made here: no lower effort is offered. Nothing was changed. ${SHORT}`,
    );
    expect(s.cards).toEqual([]);
    const { changeId } = efforts(s)[1] as { changeId: string };
    s.ok("bot.run-setting.undo", { botId: "ada", changeId });
    expect(ada(s).effort).toBe("medium");
  });

  it("#9107: asked only to be faster, fast mode is never turned on without a press, even where the plan pays", async () => {
    for (const given of [{}, { agent: "claude" }] as const) {
      const s = fast({ ...given, more: LEVELS });
      s.asked();
      s.answers.push(DECLINE, ALLOW);
      // The effort is down before the card is answered.
      s.meanwhile.push(() => expect(ada(s)).toMatchObject({ effort: "medium", fast: false }));
      expect(await faster(s)).toBe(lowerWith("stays off"));
      expect(ada(s)).toMatchObject({ effort: "medium", fast: false });
      expect(s.lines()).toEqual([]);
      expect(await faster(s)).toBe(
        "Your effort went down from Medium to Low, and fast mode is on, from your next run. The " +
          `task shows it with Undo. ${SHORT}`,
      );
      expect(ada(s)).toMatchObject({ effort: "low", fast: true });
      expect(s.cards.map(({ prompt }) => prompt)).toEqual(
        Array(2).fill(
          "Turn on fast mode for Ada?\n" +
            ("agent" in given
              ? "It is billed on top of your plan, even while your plan has room."
              : "It uses your plan's limit faster."),
        ),
      );
    }
  });

  it("#9500: once the card for fast mode is over, or none came, the bot is told that none is open and whether it is on", async () => {
    type Given = ReturnType<typeof setting>;
    const stop = (s: Given) =>
      s.ok("turn.stop", { turnId: s.record.view((state) => state.runningTurn(s.taskId())!.id) });
    const turnOn = (s: Given) => s.ok("bot.update", { botId: "ada", fast: true });
    for (const [way, answer, meanwhile, now] of [
      ["Don't allow", DECLINE, () => {}, "stays off"],
      ["no answer", undefined, () => {}, "stays off"],
      ["the run was stopped", undefined, stop, "stays off"],
      [
        "Allow, but what it costs changed",
        ALLOW,
        (s: Given) => s.write("UPDATE subscription_state SET limits_json = NULL"),
        "stays off",
      ],
      [
        "Allow, but the bot was removed, so the change failed",
        ALLOW,
        (s: Given) => s.write("UPDATE bots SET status = 'removed' WHERE id = 'ada'"),
        "stays off",
      ],
      ["turned on in the settings, then Don't allow", DECLINE, turnOn, "is on"],
      ["turned on in the settings, then no answer", undefined, turnOn, "is on"],
    ] as const) {
      const s = fast({ more: LEVELS });
      s.asked();
      s.answers.push(answer);
      s.meanwhile.push(() => meanwhile(s));
      expect(await faster(s), way).toBe(lowerWith(now));
      expect(ada(s), way).toMatchObject({ effort: "medium", fast: now === "is on" });
      expect(s.cards, way).toHaveLength(1);
      expect(
        s.requests().filter(({ status }) => status === "open"),
        way,
      ).toEqual([]);
    }
    // With a team only the owner's words get the card: a Manager's lower the effort alone.
    const s = fast({ more: LEVELS });
    s.write("INSERT INTO people (id, name, role, added_at) VALUES ('kit', 'kit', 'manager', 0)");
    s.asked({ allowed: "manage", owner: false, person: "kit" });
    expect(await faster(s)).toBe(lowerWith("stays off"));
    expect(ada(s)).toMatchObject({ effort: "medium", fast: false });
    expect(s.cards).toEqual([]);
  });

  it("#9107: a routine or another bot's message never makes a bot faster, and no card offers it", async () => {
    for (const began of ["routine", "messaged"] as const) {
      const s = fast({ more: LEVELS });
      await s[began]();
      expect(await on(s)).toMatchObject(NOT_ASKED);
      expect(await faster(s)).toMatchObject(NOT_ASKED);
      expect(ada(s)).toMatchObject({ fast: false, effort: null });
      expect([s.cards, s.lines(), efforts(s)]).toEqual([[], [], []]);
    }
  });

  it("#9107: the switch in the bot's settings, or the bot turning it off, takes the line's Undo away", async () => {
    for (const off of ["person", "bot"] as const) {
      const s = fast();
      s.asked();
      await on(s);
      if (off === "person") s.ok("bot.update", { botId: "ada", fast: false });
      else await s.call(setFastMode, { on: false });
      expect(ada(s).fast).toBe(false);
      expect(s.undo(s.changeOf(0)).receipt).toMatchObject({
        status: "refused",
        error: SETTING_CHANGE_CHANGED_SINCE,
      });
    }
  });
});

describe("#3873: a bot changes its own access", () => {
  type Setting = ReturnType<typeof setting>;
  const ada = (s: Setting) => s.record.view((state) => state.bot("ada")!);
  const texts = (s: Setting) => s.lines().map(({ text }) => text);

  describe("which bots may message it", () => {
    const messages = (s: Setting, on: boolean, bot?: string) =>
      s.call(setMessagesFrom, { on, ...(bot !== undefined && { bot }) });

    it("#3873: a bot stops taking another bot's messages at once, also when it asks before changes, and Undo lets that bot in again", async () => {
      const s = setting({ permissions: "ask" });
      s.asked();
      const said = "Ada no longer takes messages from Kit.";
      expect(await messages(s, false, "kit")).toBe(`${said}${TOLD}`);
      expect(s.cards).toEqual([]);
      expect(ada(s).closedTo).toEqual(["kit"]);
      expect(s.lines()).toMatchObject([
        { text: said, change: { setting: "messages-from:ada", from: null, to: ["kit"] } },
      ]);
      expect(await messages(s, false, "Kit")).toBe("It is like that already. Nothing was changed.");
      expect(s.undo(s.changeOf(0)).receipt.status).toBe("accepted");
      expect(ada(s).closedTo).toBeNull();
      expect(s.lines()[0]!.change!.undoneText).toBe("Ada takes messages from Kit again.");
    });

    it("#3873: letting a bot message it again always asks on a card, also in the person's own run of a bot that never asks", async () => {
      const s = setting();
      s.ok("bot.update", { botId: "ada", closedTo: ["kit", "otto"] });
      s.asked();
      s.answers.push(DECLINE, ALLOW);
      expect(await messages(s, true, "Kit")).toEqual({ refused: DECLINED });
      expect(ada(s).closedTo).toEqual(["kit", "otto"]);
      const said = "Ada takes messages from Kit again.";
      expect(await messages(s, true, "Kit")).toBe(`${said}${TOLD}`);
      expect(s.cards.map((card) => card.prompt)).toEqual([
        "Let Ada take messages from Kit again?",
        "Let Ada take messages from Kit again?",
      ]);
      expect(ada(s).closedTo).toEqual(["otto"]);
      expect(cardSetting(s.cards[0]!.requestId)).toBe("messages-from:ada");
      expect(commandScope(settingCommand("messages-from:ada")!)).toBe("manage");
    });

    it("#3873: with no bot named it is every other bot, and one let in alone leaves the others out by name", async () => {
      const s = setting();
      s.ok("bot.update", { botId: "ada", closedTo: ["kit"] });
      s.asked();
      await messages(s, false);
      expect(ada(s).closedTo).toBe("all");
      s.answers.push(ALLOW, ALLOW);
      await messages(s, true, "Kit");
      expect(ada(s).closedTo).not.toContain("kit");
      expect(ada(s).closedTo).toContain("otto");
      await messages(s, true);
      expect(ada(s).closedTo).toBeNull();
      expect(texts(s)[0]).toBe("Ada no longer takes messages from other bots.");
      // "Bot" is the record's own first bot.
      expect(s.cards[0]).toMatchObject({ prompt: "Let Ada take messages from Kit again?" });
      expect(texts(s)[1]).toBe("Ada takes messages from Kit again.");
      expect(s.cards[1]!.prompt).toMatch(
        /^Let Ada take messages from (Bot and Otto|Otto and Bot) again\?$/,
      );
      // Undone from the last to the first, each puts back just what it replaced.
      for (const index of [2, 1, 0])
        expect(s.undo(s.changeOf(index)).receipt.status).toBe("accepted");
      expect(ada(s).closedTo).toEqual(["kit"]);
      expect(s.lines()[0]!.change!.undoneText).toBe(
        "Ada takes messages from other bots again, except Kit.",
      );
    });

    it("#3873: a card that lets several bots in and cuts their names opens to all of them, who is let in first", async () => {
      const s = setting({ more: ["Ana", "Bo", "Cy"] });
      const closedTo = ["more-0", "more-1", "more-2", "kit"];
      s.ok("bot.update", { botId: "ada", closedTo });
      s.asked();
      s.answers.push(DECLINE, DECLINE);
      await messages(s, true);
      expect(s.cards[0]).toMatchObject({
        prompt: "Let Ada take messages from Ana, Bo and 2 more again?",
        text: "Let in: Ana, Bo, Cy, Kit",
      });
      // One let in alone is in the sentence, however many stay out.
      await messages(s, true, "Kit");
      expect(s.cards[1]!.prompt).toBe("Let Ada take messages from Kit again?");
      expect(s.cards[1]!.text).toBeUndefined();
      // Several let in by a bot that took none.
      const words = (from: unknown, to: unknown) =>
        s.record.view((state) => SETTINGS["messages-from"]!.words(state, "ada", from, to))!;
      expect(words("all", closedTo)).toMatchObject({
        card: "Let Ada take messages from other bots again, except Ana, Bo and 2 more?",
        whole: expect.stringMatching(
          /^Let in: (Bot, Otto|Otto, Bot)\nStill left out: Ana, Bo, Cy, Kit$/,
        ),
      });
    });

    it("#3873: a card that lets one bot in is for that very bot, not for another of its name", async () => {
      const s = setting({ more: ["Kit"] });
      const others = s.record.view((state) => state.bots().map(({ id }) => id));
      const lets = (one: string) => {
        const to = others.filter((id) => id !== one && id !== "ada");
        return s.record.view((state) => SETTINGS["messages-from"]!.words(state, "ada", "all", to))!;
      };
      expect(lets("kit").card).toBe("Let Ada take messages from Kit again?");
      expect(lets("more-0").card).toBe(lets("kit").card);
      expect([lets("kit").standsFor, lets("more-0").standsFor]).toEqual([["kit"], ["more-0"]]);
    });

    it("#3873: a name two other bots have is refused, saying so", async () => {
      const s = setting({ more: ["kit"] });
      s.asked();
      expect(await messages(s, false, "KIT")).toEqual({
        refused: expect.stringMatching(
          /^More than one of your bots is called [Kk]it\. Nothing was changed\.$/,
        ),
      });
      expect(ada(s).closedTo).toBeNull();
      // By its id it is one bot.
      expect(await messages(s, false, "more-0")).toContain(
        "Ada no longer takes messages from kit.",
      );
    });

    it("#3873: a bot that isn't there, or itself, is refused, and the person's own choice in Settings takes the Undo", async () => {
      const s = setting();
      s.asked();
      for (const bot of ["Nobody", "Ada"])
        expect(await messages(s, false, bot)).toEqual({
          refused: "No other bot has that name. Nothing was changed.",
        });
      await messages(s, false, "Kit");
      // The same list again is no change, and neither is another setting of the bot.
      s.ok("bot.update", { botId: "ada", closedTo: ["kit"] });
      s.ok("bot.update", { botId: "ada", usesProfile: false });
      expect(s.lines()[0]!.change!.replacedBy).toBeUndefined();
      const person = s.ok("bot.update", { botId: "ada", edit: { closedTo: { add: ["otto"] } } });
      expect(s.lines()[0]!.change!.replacedBy).toBe(person.receipt.commandId);
      expect(s.undo(s.changeOf(0)).receipt).toMatchObject({ error: SETTING_CHANGE_CHANGED_SINCE });
      expect(ada(s).closedTo).toEqual(["kit", "otto"]);
    });
  });

  describe("whether it reads About you", () => {
    const reads = (s: Setting, on: boolean) => s.call(setReadsAboutYou, { on });

    it("#3873: a bot stops reading About you at once, and Undo gives it back", async () => {
      const s = setting({ permissions: "ask" });
      s.asked();
      const said = "Ada no longer reads About you.";
      expect(await reads(s, false)).toBe(`${said}${TOLD}`);
      expect(s.cards).toEqual([]);
      expect(ada(s).usesProfile).toBe(false);
      expect(texts(s)).toEqual([said]);
      expect(s.undo(s.changeOf(0)).receipt.status).toBe("accepted");
      expect(ada(s).usesProfile).toBe(true);
      expect(s.lines()[0]!.change!.undoneText).toBe("Ada reads About you again.");
    });

    it("#3873: reading About you again always asks on a card, and the person's own switch takes the Undo", async () => {
      const s = setting();
      s.ok("bot.update", { botId: "ada", usesProfile: false });
      s.asked();
      s.answers.push(DECLINE, ALLOW);
      expect(await reads(s, true)).toEqual({ refused: DECLINED });
      expect(ada(s).usesProfile).toBe(false);
      expect(await reads(s, true)).toBe(`Ada reads About you again.${TOLD}`);
      expect(s.cards[0]!.prompt).toBe("Let Ada read About you?");
      expect(ada(s).usesProfile).toBe(true);
      const person = s.ok("bot.update", { botId: "ada", usesProfile: false });
      expect(s.lines()[0]!.change!.replacedBy).toBe(person.receipt.commandId);
      expect(await reads(s, false)).toBe("It is like that already. Nothing was changed.");
    });
  });

  describe("what it does without asking", () => {
    const PUSH = { kind: "command", command: "git push" };
    const again = (s: Setting, action: string) => s.call(askAgain, { action });
    /** The agent asks to do `action`; whether a card opened for it. */
    const asks = (s: Setting, turnId: string, action: Record<string, unknown>) => {
      const requestId = randomUUID();
      const options = [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Decline" },
      ];
      s.ok("turn.request", {
        ...{ turnId, requestId, kind: "approval", prompt: "Allow this?", options, status: "open" },
        action: { ...action, exact: true },
      });
      const open = s.record.view((state) => state.request(turnId, requestId))!.status === "open";
      return { requestId, open };
    };
    /** The person's own "Always allow" of `action`. */
    const always = (s: Setting, turnId: string, action: Record<string, unknown>) => {
      const { requestId } = asks(s, turnId, action);
      const answer = { optionId: "allow_once", always: true };
      return s.ok("request.answer", { turnId, requestId, answer });
    };

    it("#3873: ask_again takes one action off at once, so the next one opens a card, and Undo allows it again", async () => {
      const s = setting({ permissions: "ask" });
      const turnId = s.asked();
      always(s, turnId, PUSH);
      always(s, turnId, { kind: "tool", tool: "WebSearch" });
      expect(asks(s, turnId, PUSH).open).toBe(false);
      const said = "Ada asks again before running git push.";
      expect(await again(s, "git push")).toBe(`${said}${TOLD}`);
      expect(s.cards).toEqual([]);
      expect(ada(s).allowed).toEqual([{ kind: "tool", tool: "WebSearch" }]);
      expect(asks(s, turnId, PUSH).open).toBe(true);
      expect(s.lines()).toMatchObject([{ text: said, change: { from: PUSH, to: null } }]);
      expect(s.undo(s.changeOf(0)).receipt.status).toBe("accepted");
      expect(ada(s).allowed).toEqual([{ kind: "tool", tool: "WebSearch" }, PUSH]);
      expect(s.lines()[0]!.change!.undoneText).toBe(
        "Ada may run git push without asking, as before.",
      );
      expect(asks(s, turnId, PUSH).open).toBe(false);
    });

    it("#8625: Undo of Ask again identifies a full list without restoring the action", async () => {
      const s = setting({ permissions: "ask" });
      const turnId = s.asked();
      always(s, turnId, PUSH);
      await again(s, "git push");
      for (let i = 0; i < ALLOWED_MAX; i++)
        always(s, turnId, { kind: "command", command: `echo ${i}` });
      const changeId = s.changeOf(0);
      expect(s.undo(changeId).receipt).toMatchObject({
        status: "refused",
        refusedKind: "undo-rules-full",
        error: "The Always allow list is full.",
      });
      expect(ada(s).allowed).not.toContainEqual(PUSH);
      expect(s.lines()[0]!.change).toMatchObject({ botId: "ada", undone: false });
      await again(s, "echo 0");
      expect(ada(s).allowed).not.toContainEqual(PUSH);
      expect(s.undo(changeId).receipt.status).toBe("accepted");
    });

    it("#3873: a person's newer Always allow of the same action takes the Undo, and another action's leaves it", async () => {
      const s = setting();
      const turnId = s.asked();
      always(s, turnId, PUSH);
      await again(s, "git push");
      always(s, turnId, { kind: "command", command: "git status" });
      expect(s.lines()[0]!.change!.replacedBy).toBeUndefined();
      const person = always(s, turnId, PUSH);
      expect(s.lines()[0]!.change!.replacedBy).toBe(person.receipt.commandId);
      expect(s.undo(s.changeOf(0)).receipt).toMatchObject({ error: SETTING_CHANGE_CHANGED_SINCE });
      expect(ada(s).allowed).toHaveLength(2);
    });

    it("#3873: ask_again never puts an action on the list: one that isn't there is refused, with what is", async () => {
      const s = setting();
      const turnId = s.asked();
      expect(await again(s, "git push")).toEqual({
        refused: "There is nothing you do without asking by an Always allow. Nothing was changed.",
      });
      always(s, turnId, { kind: "file_change", paths: ["/bots/ada/notes.md"] });
      expect(await again(s, "git push")).toEqual({
        refused:
          "That isn't on what you do without asking. Nothing was changed. On it: " +
          '"/bots/ada/notes.md".',
      });
      const { of, to } = { of: `ada:${"0".repeat(16)}`, to: PUSH };
      const forged = s.commit("setting.change.bot", {
        ...{ botId: "ada", taskId: s.taskId(), turnId, setting: "asks-again", of, to },
      });
      expect(forged.receipt.status).toBe("refused");
      expect(ada(s).allowed).toEqual([{ kind: "file_change", path: "/bots/ada/notes.md" }]);
      expect(await again(s, "/bots/ada/notes.md")).toBe(
        `Ada asks again before changing notes.md once Ask before changes is on.${TOLD}`,
      );
    });

    it("#4443: with a team, words that aren't the owner's are told so before anything is looked up, so a miss of ask_again holds nothing of the list, and the owner's own still get it", async () => {
      const s = setting();
      const first = s.asked();
      always(s, first, PUSH);
      always(s, first, { kind: "file_change", paths: ["/bots/ada/notes.md"] });
      s.ended(first);
      s.write(
        "INSERT INTO people (id, name, role, added_at) VALUES ('sam', 'sam', 'member', 0), ('kit', 'kit', 'manager', 0)",
      );
      const before = ada(s);
      const calls: [Tool, Record<string, unknown>, string][] = [
        // Not on the list, and on it.
        [askAgain, { action: "git status" }, "asks-again"],
        [askAgain, { action: "git push" }, "asks-again"],
        // No such bot, and as it is already.
        [setMessagesFrom, { on: false, bot: "Nobody" }, "messages-from"],
        [setMessagesFrom, { on: true, bot: "Kit" }, "messages-from"],
        [setReadsAboutYou, { on: true }, "reads-about-you"],
        // No such name, and one there is.
        [askBeforeEachUse, { name: "none" }, "asks-first"],
        [askBeforeEachUse, { name: "message_bot" }, "asks-first"],
        [setMacAccess, { without_asking: false }, "uses-mac"],
        // No such subscription, and as it is already.
        [setNewBotsStart, { agent: "codex", subscription: "none" }, "new-bots-start"],
        [setNewBotsStart, { agent: "codex", subscription: "codex" }, "new-bots-start"],
        [renameSubscription, { subscription: "none", name: "Client" }, "subscription-name"],
        [removeSubscription, { subscription: "none" }, "subscription-removed"],
        [setRunTimeLimit, { minutes: TURN_LIMIT_DEFAULT_MINUTES }, "turn-limit"],
      ];
      for (const from of [
        { allowed: "operate", owner: false, person: "sam" },
        { allowed: "manage", owner: false, person: "kit" },
      ] as const) {
        const turnId = s.asked(from);
        for (const [tool, input, of] of calls)
          expect(await s.call(tool, input), `${from.person}: ${tool.name}`).toEqual({
            refused: settingNotTheOwner(SETTINGS[of]!.place),
          });
        // Nor that the bot has no Mac here, as while it works on another machine.
        s.write("UPDATE bots SET works_on = 'elsewhere' WHERE id = 'ada'");
        expect(await s.call(setMacAccess, { without_asking: false }), from.person).toEqual({
          refused: settingNotTheOwner(SETTINGS["uses-mac"]!.place),
        });
        s.write("UPDATE bots SET works_on = NULL WHERE id = 'ada'");
        s.ended(turnId);
      }
      expect(s.cards).toEqual([]);
      expect(ada(s)).toEqual(before);
      s.asked({ allowed: "owner", owner: true });
      expect(await again(s, "git status")).toEqual({
        refused:
          "That isn't on what you do without asking. Nothing was changed. On it: " +
          '"git push", "/bots/ada/notes.md".',
      });
    });

    it("#3873: Undo of an action a rule has come to stop says only that it is back on the list", async () => {
      const s = setting();
      const turnId = s.asked();
      always(s, turnId, PUSH);
      always(s, turnId, { kind: "tool", tool: "WebSearch" });
      await again(s, "git push");
      await again(s, "WebSearch");
      s.ok("bot.update", { botId: "ada", rules: { deny: ["Bash", "WebSearch"] } });
      const undone = (index: number) => {
        expect(s.undo(s.changeOf(index)).receipt.status).toBe("accepted");
        return s.lines()[index]!.change!.undoneText;
      };
      const back = "is back on what Ada may do without asking. A rule still stops it.";
      expect(undone(0)).toBe(`git push ${back}`);
      expect(undone(1)).toBe(`Searching the web ${back}`);
      expect(ada(s).allowed).toHaveLength(2);
    });

    it("#3873: a command that ends with a line break comes off by its words, and the exact one first", async () => {
      const s = setting({ permissions: "ask" });
      const turnId = s.asked();
      const spaced = { kind: "command", command: " git push\n" };
      always(s, turnId, spaced);
      always(s, turnId, PUSH);
      const said = `Ada asks again before running git push.${TOLD}`;
      expect(await again(s, "git push")).toBe(said);
      expect(ada(s).allowed).toEqual([spaced]);
      expect(await again(s, "git push")).toBe(said);
      expect(ada(s).allowed).toEqual([]);
    });

    it("#3873: a file's card opens to its whole path", async () => {
      const s = setting({ permissions: "ask" });
      const first = s.asked();
      always(s, first, { kind: "file_change", paths: ["/bots/ada/notes.md"] });
      s.ended(first);
      s.routine();
      s.answers.push(DECLINE);
      await again(s, "/bots/ada/notes.md");
      expect(s.cards[0]).toMatchObject({
        prompt: "Make Ada ask again before changing notes.md?",
        text: "/bots/ada/notes.md",
      });
    });

    it("#3873: a long tool name is cut in the card, which opens to the whole of it", async () => {
      const s = setting({ permissions: "ask" });
      const tool = `Render${"a".repeat(80)}`;
      const first = s.asked();
      always(s, first, { kind: "tool", tool });
      s.ended(first);
      s.routine();
      s.answers.push(DECLINE);
      await again(s, tool);
      expect(s.cards[0]).toMatchObject({
        prompt: `Make Ada ask again before using ${tool.slice(0, 60)}…?`,
        text: tool,
      });
    });

    it("#3873: in a routine's run taking an action off asks with one card", async () => {
      const s = setting();
      const first = s.asked();
      always(s, first, { kind: "tool", tool: "WebSearch" });
      s.ended(first);
      s.routine();
      s.answers.push(DECLINE);
      expect(await again(s, "WebSearch")).toEqual({ refused: DECLINED });
      expect(s.cards[0]!.prompt).toBe(
        "Make Ada ask again before searching the web once Ask before changes is on?",
      );
      expect(ada(s).allowed).toHaveLength(1);
    });

    it("#3873: a long command is cut in the card, which opens to the whole of it, and in the line", async () => {
      const s = setting({ permissions: "ask" });
      const command = `git push origin ${"a".repeat(80)} --dry-run`;
      const first = s.asked();
      always(s, first, { kind: "command", command });
      always(s, first, PUSH);
      s.ended(first);
      s.routine();
      s.answers.push(ALLOW, DECLINE);
      const cut = `${command.slice(0, 60)}…`;
      expect(await again(s, command)).toBe(`Ada asks again before running ${cut}.${TOLD}`);
      expect(s.cards[0]).toMatchObject({
        prompt: `Make Ada ask again before running ${cut}?`,
        text: command,
      });
      // A command its card shows whole has nothing more to open.
      await again(s, "git push");
      expect(s.cards[1]!.text).toBeUndefined();
    });
  });

  describe("what it asks about before each use", () => {
    const own = (tool: string) => `mcp__clawtrate__${tool}`;
    const ROUTINES = ASK_FIRST_TOOLS.filter((tool) => /routine|check_in/u.test(tool)).map(own);
    /** Ada on Claude Code as it can be held to ask, with mail connected. */
    const CLAUDE = {
      agent: "claude",
      tools: ["mcp__mail__read_all", "mcp__mail__send"],
      says: { askFirst: true, asksShellAndWeb: true, asksEveryTime: true },
    } as const;
    const claude = () => setting({ ...CLAUDE, tools: [...CLAUDE.tools] });
    const first = (s: Setting, name: string) => s.call(askBeforeEachUse, { name });
    const HOOKS =
      " Tell the person: Hooks you set up in Claude Code don't run for Ada while it asks first, so only you can answer.";
    const NOTHING = " Nothing was changed.";

    it("#5129: a bot adds one of Clawtrate's own tools at once with no card, and Undo takes off only that", async () => {
      const s = setting({ permissions: "ask" });
      s.ok("bot.update", { botId: "ada", askFirst: [own("send_file")] });
      s.asked();
      const said = "Ada now asks each time before messaging another bot.";
      expect(await first(s, "message_bot")).toBe(`${said}${TOLD} It holds from the next use.`);
      expect(s.cards).toEqual([]);
      expect(ada(s).askFirst).toEqual([own("send_file"), own("message_bot")]);
      const [line] = s.lines();
      expect(line).toMatchObject({
        text: said,
        change: { setting: "asks-first:ada:message_bot", from: [], to: [own("message_bot")] },
      });
      expect(settingCommand(line!.change!.setting)).toBe("bot.update");
      // In one commit, as the person's own.
      const events = s.record
        .eventsAfter(0)
        .filter((event) => event.commandId === line!.change!.changeId);
      expect(events.map((event) => event.kind)).toEqual(["bot.asks-first", "message.sent"]);
      expect(s.undo(s.changeOf(0)).receipt.status).toBe("accepted");
      expect(ada(s).askFirst).toEqual([own("send_file")]);
      expect(s.lines()[0]!.change).toMatchObject({
        undone: true,
        undoneText: "Messaging another bot was taken off Ada's Ask first list.",
      });
    });

    it("#5129: on Claude Code a service, one of its tools, programs and the web go on too, from its next run", async () => {
      const said = {
        mcp__mail: ["using mail", "Using mail"],
        mcp__mail__read_all: ["using mail to read all", "Using mail to read all"],
        shell: ["running programs", "Running programs"],
        web: ["using the web", "Using the web"],
      };
      for (const [name, [doing, back]] of Object.entries(said)) {
        const s = claude();
        s.asked();
        const holds = `For this to hold, set Only these files in Ada's Rules${name === "shell" ? "" : ", and have it ask before running programs"}.`;
        const said = `From its next run, Ada asks each time before ${doing}.\n${holds}`;
        expect(await first(s, name)).toBe(`${said}${TOLD}${HOOKS}`);
        expect(texts(s)).toEqual([said]);
        expect(ada(s).askFirst).toEqual([name]);
        s.undo(s.changeOf(0));
        expect(ada(s).askFirst).toEqual([]);
        expect(s.lines()[0]!.change!.undoneText).toBe(
          `${back} was taken off Ada's Ask first list.`,
        );
      }
    });

    it("#5129: the line says what makes it hold only while the Rules page would", async () => {
      const files = "For this to hold, set Only these files in Ada's Rules.";
      const web = "From its next run, Ada asks each time before using the web.";
      for (const [before, line] of [
        [{ askFirst: ["shell"] }, `${web}\n${files}`],
        [{ rules: { deny: ["shell"] } }, `${web}\n${files}`],
        [
          { rules: { deny: [], writeOnly: ["notes.md"] } },
          `${web}\nFor this to hold, have Ada ask before running programs.`,
        ],
        [{ askFirst: ["shell"], rules: { deny: [], writeOnly: ["notes.md"] } }, web],
      ] as const) {
        const s = claude();
        s.ok("bot.update", { botId: "ada", ...before });
        s.asked();
        await first(s, "web");
        expect(texts(s)).toEqual([line]);
      }
    });

    it("#5129: only the person can change another bot's list", async () => {
      const s = setting();
      const askFirst = [own("message_bot")];
      for (const botId of ["ada", "kit"]) s.ok("bot.update", { botId, askFirst });
      s.asked();
      const asks = (more: Record<string, unknown>, name = "message_bot") =>
        s.call(askBeforeEachUse, { name, ...more });
      for (const on of [true, false, undefined])
        expect(await asks({ on, bot: "Kit" }, "send_file")).toEqual({
          refused: "You can only change your own list. Only the person can change Kit's list.",
        });
      expect(await asks({ bot: "Nobody" })).toEqual({
        refused: `No bot of the person's has that name.${NOTHING}`,
      });
      for (const id of ["ada", "kit"])
        expect(s.record.view((state) => state.bot(id)!.askFirst)).toEqual(askFirst);
      expect(s.lines()).toEqual([]);
    });

    it("#5129, #9112: a bot's change is of the one entry it names: nothing it sends takes another off or puts one in its place", () => {
      const s = claude();
      const askFirst = [own("message_bot"), "shell", "mcp__mail"];
      s.ok("bot.update", { botId: "ada", askFirst });
      const turnId = s.asked();
      const tries: [string, unknown][] = [
        ["ada:message_bot", null],
        ["ada:message_bot", ["web"]],
        ["ada:message_bot", [own("message_bot"), "web"]],
        ["ada:shell", ["web"]],
        ["ada:mcp__mail", ["mcp__mail__send"]],
        ["ada:web", { remove: ["shell"] }],
        ["ada:web", ["web", "mcp__mail__send"]],
        ["ada:", []],
        ["nobody:web", ["web"]],
      ];
      for (const [of, to] of tries) {
        const forged = s.commit("setting.change.bot", {
          ...{ botId: "ada", taskId: s.taskId(), turnId, setting: "asks-first", of, to },
        });
        expect([of, to, forged.events]).toEqual([of, to, []]);
      }
      expect(ada(s).askFirst).toEqual(askFirst);
      expect(s.lines()).toEqual([]);
      // What it writes takes off only what it is of, and whatever else it is given is an addition.
      const write = (value: unknown) =>
        s.record.view((state) =>
          SETTINGS["asks-first"]!.write("ada:shell", value, ["shell"], state),
        );
      expect(write([])).toEqual({ botId: "ada", edit: { askFirst: { remove: ["shell"] } } });
      for (const value of [null, ["web"], { remove: ["shell"] }]) {
        expect(write(value)).toEqual({ botId: "ada", edit: { askFirst: { add: value } } });
      }
    });

    it("#5129: any routine tool stands for all six, and Undo leaves the one the person had put there", async () => {
      const s = setting();
      s.ok("bot.update", { botId: "ada", askFirst: [own("remove_routine"), own("make_bot")] });
      s.asked();
      expect(await first(s, "pause_routine")).toContain(
        "Ada now asks each time before changing routines.",
      );
      expect([...ada(s).askFirst].sort()).toEqual([...ROUTINES, own("make_bot")].sort());
      expect(await first(s, own("resume_routine"))).toBe(
        `You ask before that each time already.${NOTHING}`,
      );
      s.undo(s.changeOf(0));
      expect(ada(s).askFirst).toEqual([own("remove_routine"), own("make_bot")]);
      expect(s.lines()[0]!.change!.undoneText).toBe("Ada's Ask first list is as it was before.");
    });

    it("#5129: what is on the list already, by itself or with its whole service, writes nothing", async () => {
      const s = claude();
      s.ok("bot.update", { botId: "ada", askFirst: ["mcp__mail", own("start_task")] });
      s.asked();
      const before = s.record.eventsAfter(0).length;
      for (const name of ["mcp__mail", "mcp__mail__send", "start_task", own("start_task")])
        expect(await first(s, name)).toBe(`You ask before that each time already.${NOTHING}`);
      expect(s.record.eventsAfter(0)).toHaveLength(before);
      expect(s.lines()).toEqual([]);
    });

    it("#5129: the person's own change of that entry takes the Undo, and one of another leaves it", async () => {
      const s = claude();
      s.asked();
      await first(s, "message_bot");
      const edit = (askFirst: Record<string, string[]>) =>
        s.ok("bot.update", { botId: "ada", edit: { askFirst } });
      edit({ add: ["shell"] });
      await first(s, "web");
      edit({ remove: ["shell"] });
      expect(s.lines().map((line) => line.change!.replacedBy)).toEqual([undefined, undefined]);
      const off = edit({ remove: [own("message_bot")] });
      expect(s.lines()[0]!.change!.replacedBy).toBe(off.receipt.commandId);
      edit({ add: [own("message_bot")] });
      expect(s.undo(s.changeOf(0)).receipt).toMatchObject({ error: SETTING_CHANGE_CHANGED_SINCE });
      expect(s.undo(s.changeOf(1)).receipt.status).toBe("accepted");
      expect(ada(s).askFirst).toEqual([own("message_bot")]);
    });

    it("#5129: half a name is refused with the names it could be, and an unknown one with what there is", async () => {
      const s = claude();
      s.asked();
      const half = (names: string) => ({
        refused:
          `That isn't a whole name.${NOTHING} It could be: ${names}. Ask the person which they ` +
          "mean when their words don't say.",
      });
      expect(await first(s, "mail")).toEqual(
        half("mcp__mail, mcp__mail__read_all, mcp__mail__send"),
      );
      expect(await first(s, "mcp__mail__sen")).toEqual(half("mcp__mail__send"));
      expect(await first(s, "T3")).toEqual(half("send_to_t3_thread, start_t3_thread"));
      const there =
        "message_bot, start_task, make_bot, schedule_check_in, send_file, send_to_t3_thread, " +
        "start_t3_thread, shell, web, mcp__mail, or one tool of a service";
      for (const name of ["calendar", "mcp__calendar__add", "Write", "rename_bot", "", "  "])
        expect(await first(s, name), name).toEqual({
          refused: `You can't be made to ask about that.${NOTHING} What can be on your list: ${there}.`,
        });
      expect(await first(s, "send_gmail")).toBe(
        `Sending from a connected Google account always asks the person already.${NOTHING}`,
      );
      expect(ada(s).askFirst).toEqual([]);
    });

    it("#5129: a service whose name can't be told from its tools' is not one to name", async () => {
      const s = setting({ ...CLAUDE, tools: ["mcp__my__docs__read"] });
      s.asked();
      expect(await first(s, "mcp__my")).toMatchObject({
        refused: expect.stringContaining("It could be: mcp__my__docs__read."),
      });
    });

    it("#5129: what its rules turn off is refused, by itself or with its whole service", async () => {
      const s = claude();
      s.ok("bot.update", { botId: "ada", rules: { deny: ["mcp__mail", own("message_bot")] } });
      s.asked();
      for (const name of ["mcp__mail", "mcp__mail__send", "message_bot"])
        expect(await first(s, name)).toEqual({
          refused: `That is turned off for you in Rules, so there is nothing to ask about.${NOTHING}`,
        });
    });

    it("#5129: where its program can't be held to ask, it says so in the Rules page's words", async () => {
      const codex = setting({ tools: ["mcp__mail__send"] });
      codex.asked();
      const cant = "Codex can't ask before";
      for (const [name, refused] of [
        [
          "shell",
          `${cant} running programs. With Ask before changes on, it asks before a command that changes something.${NOTHING}`,
        ],
        ["web", `${cant} using the web.${NOTHING}`],
        ["mcp__mail", `${cant} each use of a connected tool.${NOTHING}`],
        ["mcp__mail__send", `${cant} each use of a connected tool.${NOTHING}`],
      ] as const)
        expect(await first(codex, name)).toEqual({ refused });
      const old = setting({
        ...{ ...CLAUDE, tools: [] },
        says: { ...CLAUDE.says, asksEveryTime: "needs-update" },
      });
      old.asked();
      expect(await first(old, "shell")).toEqual({
        refused: `To be asked before running programs, update Claude Code.${NOTHING}`,
      });
      const open = setting({ agent: "opencode" });
      open.write(
        "UPDATE bots SET model = 'stand-in/one', model_subscription = 'opencode' WHERE id = 'ada'",
      );
      open.asked();
      expect(await first(open, "web")).toEqual({
        refused: `OpenCode can't ask before using the web.${NOTHING}`,
      });
      expect(await first(open, "shell")).toEqual({
        refused: `OpenCode can't ask before running programs.${NOTHING}`,
      });
      const without = setting({ notGiven: [own("send_to_t3_thread")] });
      without.asked();
      expect(await first(without, "send_to_t3_thread")).toEqual({
        refused: `You don't have that tool, so there is nothing to ask about.${NOTHING}`,
      });
    });

    it("#5129: a bot moved to another computer mid-run can be put on Ask first for sending files only where that one offers its files", async () => {
      for (const sends of [true, false]) {
        const notGiven = notGivenTo(() => undefined, true)("codex", null, true, sends);
        // A run that begins there has no such tool.
        expect(notGiven).toContain(own("ask_before_each_use"));
        const s = setting({ notGiven });
        s.asked();
        s.write("UPDATE bots SET works_on = 'far' WHERE id = 'ada'");
        expect(await first(s, "send_file")).toEqual(
          sends
            ? `Ada now asks each time before sending you a file.${TOLD} It holds from the next use.`
            : { refused: `You don't have that tool, so there is nothing to ask about.${NOTHING}` },
        );
        expect(ada(s).askFirst).toEqual(sends ? [own("send_file")] : []);
        expect(await first(s, "make_bot")).toEqual({
          refused: `You don't have that tool, so there is nothing to ask about.${NOTHING}`,
        });
      }
    });

    it("#5129: a bot can be put on Ask first only for what it can be asked about, whichever way it tries", () => {
      const s = setting({ notGiven: [own("send_to_t3_thread")] });
      const turnId = s.asked();
      const change = (name: string, pattern: string) =>
        s.commit("setting.change.bot", {
          ...{ botId: "ada", taskId: s.taskId(), turnId, setting: "asks-first" },
          ...{ of: `ada:${name}`, to: [pattern] },
        }).receipt;
      expect(change("send_to_t3_thread", own("send_to_t3_thread"))).toMatchObject({
        status: "refused",
        error: "Ada isn't given send_to_t3_thread.",
      });
      expect(change("shell", "shell").status).toBe("refused");
      expect(change("message_bot", own("message_bot")).status).toBe("accepted");
      expect(ada(s).askFirst).toEqual([own("message_bot")]);
    });

    describe("#9112: a bot told it needn't ask before one thing", () => {
      const stop = (s: Setting, name: string) => s.call(askBeforeEachUse, { name, on: false });
      const ON = [own("message_bot"), "web", "mcp__mail__send"];
      /** Ada, who asks before three things, in a run the person began. */
      const asking = (askFirst = ON) => {
        const s = claude();
        s.ok("bot.update", { botId: "ada", askFirst });
        s.asked();
        return s;
      };

      it("#9112: only the press on its card takes that one thing off, and Undo puts it back", async () => {
        const s = asking();
        s.answers.push(DECLINE, ALLOW);
        expect(await stop(s, "message_bot")).toEqual({ refused: DECLINED });
        expect(ada(s).askFirst).toEqual(ON);
        const said = "Ada no longer asks each time before messaging another bot.";
        expect(await stop(s, "message_bot")).toBe(`${said}${TOLD}`);
        expect(s.cards.map(({ prompt }) => prompt)).toEqual(
          Array(2).fill("Let Ada stop asking each time before messaging another bot?"),
        );
        expect(ada(s).askFirst).toEqual(["web", "mcp__mail__send"]);
        expect(texts(s)).toEqual([said]);
        expect(s.undo(s.changeOf(0)).receipt.error).toBeNull();
        expect([...ada(s).askFirst].sort()).toEqual([...ON].sort());
        expect(s.lines()[0]!.change).toMatchObject({
          undone: true,
          undoneText: "Ada asks each time before messaging another bot again.",
        });
      });

      it("#9112: what its program does holds from the next run, and the line says when Ask before changes stays on", async () => {
        const s = asking();
        s.answers.push(ALLOW, ALLOW);
        const web = "From its next run, Ada no longer asks each time before using the web.";
        expect(await stop(s, "web")).toBe(`${web}${TOLD}`);
        s.ok("bot.update", { botId: "ada", permissions: "ask" });
        await stop(s, "message_bot");
        expect(texts(s)[1]).toBe(
          "Ada no longer asks each time before messaging another bot.\nAsk before changes is still on, so it may still ask.",
        );
      });

      it("#9112: what isn't on the list changes nothing, and the bot is told what is", async () => {
        const s = asking();
        expect(await stop(s, "send_file")).toEqual({
          refused:
            "That isn't on what you ask about each time. Nothing was changed. On it: message_bot, web, mcp__mail__send.",
        });
        const all = asking(["mcp__mail", "mcp__mail__send"]);
        expect(await stop(all, "mcp__mail__send")).toMatchObject({
          refused: expect.stringContaining("All of mail is on your list too"),
        });
        for (const each of [s, all]) expect([each.cards, each.lines()]).toEqual([[], []]);
      });

      it("#9112: sending Gmail always asks, whatever the bot is told", async () => {
        const s = asking();
        expect(await stop(s, "send_gmail")).toEqual({
          refused:
            "Sending from a connected Google account always asks the person. Nothing was changed.",
        });
        expect(s.cards).toEqual([]);
      });

      it("#9112: a routine or another bot's message gets no card for it", async () => {
        for (const began of ["routine", "messaged"] as const) {
          const s = claude();
          s.ok("bot.update", { botId: "ada", askFirst: ON });
          await s[began]();
          expect(await stop(s, "message_bot"), began).toMatchObject({
            refused: expect.any(String),
          });
          expect(s.cards, began).toEqual([]);
          expect(ada(s).askFirst, began).toEqual(ON);
        }
      });
    });

    it("#5129: in a routine's run it is refused, never put on a card", async () => {
      const s = setting();
      s.routine();
      expect(await first(s, "message_bot")).toEqual({
        refused:
          "You can change this only when the person asks you to in the chat. Nothing was changed.",
      });
      expect(s.cards).toEqual([]);
      expect(ada(s).askFirst).toEqual([]);
    });
  });

  it("#3873: another bot's message changes none of them, and gets no card", async () => {
    const s = setting();
    const first = s.asked();
    const requestId = randomUUID();
    s.ok("turn.request", {
      ...{ turnId: first, requestId, kind: "approval", prompt: "Allow this?", status: "open" },
      options: [{ id: "allow_once", label: "Allow" }],
      action: { kind: "tool", tool: "WebSearch", exact: true },
    });
    const answer = { ...ALLOW, always: true };
    s.ok("request.answer", { turnId: first, requestId, answer });
    s.ended(first);
    await s.messaged();
    const before = ada(s);
    expect(before.allowed).toHaveLength(1);
    const calls: [Tool, Record<string, unknown>][] = [
      [setMessagesFrom, { on: false, bot: "Kit" }],
      [setReadsAboutYou, { on: false }],
      [askAgain, { action: "WebSearch" }],
      [askBeforeEachUse, { name: "message_bot" }],
    ];
    for (const [tool, input] of calls)
      expect(await s.call(tool, input)).toEqual({
        refused:
          "You can change this only when the person asks you to in the chat. Nothing was changed.",
      });
    expect(s.cards).toEqual([]);
    expect(s.lines()).toEqual([]);
    expect(ada(s)).toEqual(before);
  });
});

let ids = 0;
async function send(peer: Peer, t: "command" | "call", kind: string, payload: Frame = {}) {
  const id = `s-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => frame.id === id && (frame.t === "result" || frame.t === "answer"));
}

/**
 * An engine whose bot Ada, on Claude Code and not asking before changes unless told, plays what `plays` holds
 * for the text its message has when its run starts; a Codex subscription, Work; and Ada's main chat.
 */
async function engineWith(
  plays: Map<string, ScriptStep[]>,
  permissions = "full",
  /** Puts into the record what it opens on, before the engine starts. */
  before?: (record: EngineRecord, db: DatabaseSync) => void,
) {
  const home = join(tempDir("engine-setting-changes-"), "home");
  if (before !== undefined) {
    mkdirSync(home, { mode: 0o700 });
    const path = join(home, "record.sqlite");
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    before(record, db);
    db.close();
    record.close();
  }
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          // With a team, the text says who wrote it too.
          const played = [...plays].find(([text]) => turn.text.includes(text))?.[1];
          turns.push(played ?? [{ type: "say", pieces: ["Noted."] }]);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["claude", adapter]]),
    env: {},
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  const shell = async () => {
    peer.send({ t: "follow", stream: "shell" });
    const frame = await until(peer, (each) => each.t === "shell");
    peer.send({ t: "unfollow", stream: "shell" });
    return frame;
  };
  const create = { name: "Ada", job: "Plans.", agent: "claude", permissions };
  await send(peer, "command", "bot.create", create);
  let ada: Frame | undefined;
  while (ada?.status !== "ready") {
    ada = ((await shell()).bots as Frame[]).find((bot) => bot.name === "Ada");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const tasks = (await shell()).tasks as Frame[];
  let taskId = String(tasks.find((each) => each.botId === ada.id && each.isMain)!.id);
  const added = await send(peer, "command", "subscription.add", { agent: "codex", name: "Work" });
  const work = String((added.made as string[])[0]);
  /** A device the record holds, by its token. */
  const device = async (credential: string) => {
    const by = await connect(engine.port);
    by.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect(await by.next()).toMatchObject({ t: "welcome" });
    return by;
  };
  const operator = await connect(engine.port);
  operator.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: OPERATOR });
  expect(await operator.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
  const shown = async (done: (frame: Frame) => boolean): Promise<Frame> => {
    for (;;) {
      peer.send({ t: "follow", stream: "task", taskId });
      const frame = await until(
        peer,
        (each) => each.t === "task.snapshot" && each.taskId === taskId,
      );
      peer.send({ t: "unfollow", stream: "task", taskId });
      if (done(frame)) return frame;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  /** The chat once `count` of its runs ended. */
  const ended = (count: number) =>
    shown(
      (frame) =>
        (frame.turns as Frame[]).filter(({ status }) => status !== "running" && status !== "queued")
          .length >= count,
    );
  const open = async () => {
    const isOpen = (request: Frame) => request.status === "open";
    const frame = await shown((each) => (each.requests as Frame[]).some(isOpen));
    return (frame.requests as Frame[]).find(isOpen)!;
  };
  const answer = (from: Peer, request: Frame, given: Frame) =>
    send(from, "command", "request.answer", {
      turnId: request.turnId,
      requestId: request.id,
      answer: given,
    });
  const write = (from: Peer, text: string) =>
    send(from, "command", "message.send", { taskId, text });
  /** Goes on in a new chat of `from`'s: with a team, each person writes only in their own. */
  const inChatOf = async (from: Peer) => {
    const made = await send(from, "command", "task.create", { botId: ada.id });
    taskId = String((made.made as string[])[0]);
  };
  return { peer, operator, device, taskId, work, shown, ended, open, answer, write, inChatOf };
}

const changes = (frame: Frame) =>
  (frame.messages as Frame[]).filter((message) => message.change !== undefined);

describe("#3873: who may answer a setting's card and undo its line", () => {
  it("#3873: only someone who may make the change allows its card or undoes it; anyone who may answer declines", async () => {
    const plays = new Map<string, ScriptStep[]>();
    const e = await engineWith(plays);
    const call = (id: string): ScriptStep[] => [
      {
        type: "tool",
        id,
        tool: "set_new_bots_start",
        input: { agent: "codex", subscription: e.work },
        tell: true,
      },
    ];
    plays.set("Start new Codex bots on Work.", call("first"));
    plays.set("Start them on Work, please.", call("second"));

    // Words that may not change settings began the run: it asks, whoever's chat it is.
    expect(await e.write(e.operator, "Start new Codex bots on Work.")).toMatchObject({ ok: true });
    const card = await e.open();
    expect(card).toMatchObject({
      kind: "approval",
      prompt: ASKS("Work"),
      options: [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Don't allow" },
      ],
    });
    for (const given of [ALLOW, { ...ALLOW, always: true }])
      expect(await e.answer(e.operator, card, given)).toMatchObject({
        ok: false,
        reason: "not allowed",
      });
    // Not for good, even from the owner.
    expect(await e.answer(e.peer, card, { ...ALLOW, always: true })).toMatchObject({
      ok: false,
      reason: "not allowed",
    });
    expect(await e.answer(e.operator, card, DECLINE)).toMatchObject({ ok: true });
    let shown = await e.ended(1);
    expect(changes(shown)).toEqual([]);

    // The owner's own words go at once, with the line and no card.
    await e.write(e.peer, "Start them on Work, please.");
    shown = await e.ended(2);
    expect((shown.requests as Frame[]).filter(({ status }) => status === "open")).toEqual([]);
    const [line] = changes(shown);
    expect(line).toMatchObject({ role: "system", text: SAID("Work"), change: { undone: false } });
    const changeId = (line!.change as Frame).changeId;
    expect(await send(e.operator, "command", "setting.undo", { changeId })).toMatchObject({
      ok: false,
      reason: "not allowed",
    });
    expect(await send(e.peer, "command", "setting.undo", { changeId })).toMatchObject({ ok: true });
    expect(await send(e.peer, "command", "setting.undo", { changeId })).toMatchObject({
      ok: false,
      reason: SETTING_CHANGE_NOTHING_TO_UNDO,
    });
    shown = await e.shown((frame) => (changes(frame)[0]?.change as Frame).undone === true);
    expect(changes(shown)[0]).toMatchObject({
      text: SAID("Work"),
      change: { undone: true, undoneText: BACK("Codex") },
    });
  });

  it("#3873: the run in which the person said to stop asking still asks for this", async () => {
    const plays = new Map<string, ScriptStep[]>();
    const e = await engineWith(plays, "ask");
    const call = (id: string, tool: string, input: Record<string, unknown>): ScriptStep => ({
      ...{ type: "tool", id, tool, input, tell: true },
    });
    plays.set("Stop asking me, and start new Codex bots on Work.", [
      call("off", "set_asking", { on: false }),
      call("start", "set_new_bots_start", { agent: "codex", subscription: e.work }),
    ]);
    await e.write(e.peer, "Stop asking me, and start new Codex bots on Work.");
    const off = await e.open();
    expect(await e.answer(e.peer, off, { optionId: "stop_asking" })).toMatchObject({ ok: true });
    const card = await e.open();
    expect(card).toMatchObject({ kind: "approval", prompt: ASKS("Work") });
    expect(await e.answer(e.peer, card, DECLINE)).toMatchObject({ ok: true });
    expect(changes(await e.ended(1))).toEqual([]);
  });
});

describe("#5129: who may have a bot ask first", () => {
  it("#5129: words that may not change settings are refused with no card, and the owner's own put it on the list the Rules page shows", async () => {
    const plays = new Map<string, ScriptStep[]>();
    const e = await engineWith(plays);
    const call = (id: string, name: string): ScriptStep => ({
      ...{ type: "tool", id, tool: "ask_before_each_use", input: { name }, tell: true },
    });
    plays.set("Ask me before you message Kit.", [call("first", "message_bot")]);
    plays.set("And before T3 Code and programs, please.", [
      call("message", "message_bot"),
      call("t3", "send_to_t3_thread"),
      call("shell", "shell"),
    ]);
    await e.write(e.operator, "Ask me before you message Kit.");
    let shown = await e.ended(1);
    expect(shown.requests).toEqual([]);
    expect(changes(shown)).toEqual([]);
    expect(JSON.stringify(shown)).toContain(
      "You can change this only when the person asks you to in the chat. Nothing was changed.",
    );

    await e.write(e.peer, "And before T3 Code and programs, please.");
    shown = await e.ended(2);
    expect(shown.requests).toEqual([]);
    expect(changes(shown).map(({ text }) => text)).toEqual([
      "Ada now asks each time before messaging another bot.",
    ]);
    // This engine reaches no T3 Code, and the stand-in for its program asks about nothing itself.
    expect(JSON.stringify(shown)).toContain("You don't have that tool");
    expect(JSON.stringify(shown)).toContain("Claude Code can't ask before running programs.");
    e.peer.send({ t: "follow", stream: "shell" });
    const { bots } = await until(e.peer, (frame) => frame.t === "shell");
    expect((bots as Frame[]).find(({ name }) => name === "Ada")!.askFirst).toEqual([
      "mcp__clawtrate__message_bot",
    ]);
  });
});

describe("#3617: with a team, a bot changes where new bots start only for the owner", () => {
  const ASK = "Start new Codex bots on Work.";

  /** Such an engine, with a device of a Manager's, a second Owner's and one the owner marked. */
  async function shared(permissions: "full" | "ask") {
    const tokens: Record<string, string> = {};
    const plays = new Map<string, ScriptStep[]>();
    const e = await engineWith(plays, permissions, (record, db) => {
      const device = (person: string | null, owners = false) =>
        addDevice(record, db, person, ["read", "operate", "manage"], owners);
      Object.assign(tokens, { kit: device("kit"), noor: device("noor"), own: device(null, true) });
      addPerson(db, "kit", "manager");
      addPerson(db, "noor", "owner");
    });
    const input = { agent: "codex", subscription: e.work };
    plays.set(ASK, [{ type: "tool", id: "start", tool: "set_new_bots_start", input, tell: true }]);
    const [kit, noor, own] = await Promise.all(
      [tokens.kit!, tokens.noor!, tokens.own!].map((token) => e.device(token)),
    );
    return { ...e, plays, kit: kit!, noor: noor!, own: own! };
  }

  for (const [who, whose] of [
    ["kit", "a Manager's"],
    ["noor", "another Owner's"],
  ] as const) {
    it(`#3617: a run with ${whose} words changes nothing, and is told so with no card`, async () => {
      const e = await shared("full");
      await e.inChatOf(e[who]);
      expect(await e.write(e[who], ASK)).toMatchObject({ ok: true });
      const isOpen = (request: Frame) => request.status === "open";
      const shown = await e.shown(
        (frame) =>
          (frame.requests as Frame[]).some(isOpen) ||
          (frame.turns as Frame[]).some(({ status }) => status === "finished"),
      );
      expect(shown.requests).toEqual([]);
      expect(changes(shown)).toEqual([]);
      expect(JSON.stringify(shown)).toContain(settingNotTheOwner("Settings › Providers"));
    });
  }

  it("#3617: a Manager's words rename or remove no subscription, install no agent, update no engine, set no time limit and change no bot's access, and each refusal says who can ask", async () => {
    const rename = (work: string) => ({ subscription: work, name: "Client" });
    for (const [tool, input, place] of [
      ["rename_subscription", rename, "Settings › Providers"],
      ["remove_subscription", (work: string) => ({ subscription: work }), "Settings › Providers"],
      ["install_agent", () => ({ agent: "codex" }), "Settings › Providers"],
      ["check_for_update", () => ({}), "Settings › Updates"],
      ["update_clawtrate", () => ({ when: "idle" }), "Settings › Updates"],
      ["cancel_update", () => ({}), "Settings › Updates"],
      ["set_run_time_limit", () => ({ minutes: 30 }), "Settings › General"],
      ["set_messages_from", () => ({ on: false }), "the bot's settings"],
      ["set_reads_about_you", () => ({ on: false }), "the bot's settings"],
      ["ask_before_each_use", () => ({ name: "message_bot" }), "the bot's settings"],
    ] as const) {
      const e = await shared("full");
      e.plays.set("Change it.", [
        { type: "tool", id: "change", tool, input: input(e.work), tell: true },
      ]);
      await e.inChatOf(e.kit);
      expect(await e.write(e.kit, "Change it.")).toMatchObject({ ok: true });
      const shown = await e.ended(1);
      expect(shown.requests, tool).toEqual([]);
      expect(changes(shown), tool).toEqual([]);
      expect(JSON.stringify(shown), tool).toContain(settingNotTheOwner(place));
      expect(settingNotTheOwner(place)).not.toContain(place);
      const link =
        tool === "install_agent"
          ? "place/agent"
          : place === "Settings › Providers"
            ? "place/subscriptions"
            : place === "Settings › Updates"
              ? "place/updates"
              : tool === "set_messages_from"
                ? "messages"
                : tool === "ask_before_each_use"
                  ? "rules"
                  : null;
      if (link) expect(JSON.stringify(shown), tool).toContain("clawtrate-setting:" + link + "/");
    }
  });

  it("#3617: the owner asks from any device of theirs, only the owner allows the card, and only their devices undo the line", async () => {
    const e = await shared("ask");
    expect(await e.write(e.own, ASK)).toMatchObject({ ok: true });
    const card = await e.open();
    expect(card).toMatchObject({ kind: "approval", prompt: ASKS("Work"), ownerOnly: true });
    for (const by of [e.kit, e.noor])
      expect(await e.answer(by, card, ALLOW)).toMatchObject({
        ok: false,
        reason: "Only the owner can allow this.",
      });
    expect(await e.answer(e.peer, card, ALLOW)).toMatchObject({ ok: true });
    const [line] = changes(await e.ended(1));
    expect(line).toMatchObject({ text: SAID("Work"), change: { undone: false } });
    const { changeId } = line!.change as Frame;
    const undo = (by: Peer) => send(by, "command", "setting.undo", { changeId });
    for (const by of [e.kit, e.noor])
      expect(await undo(by)).toMatchObject({ ok: false, reason: "Only the owner can do this." });
    expect(await undo(e.own)).toMatchObject({ ok: true });
  });
});

describe("#9113: a bot's limits raised or taken off", () => {
  const WEEK = { tokens: 1_000_000, pause: false, once: true };
  /** Ada with both limits, in a run the person began. */
  const limited = () => {
    const s = setting();
    s.ok("bot.update", { botId: "ada", runsADay: 10, weekLimit: WEEK });
    s.asked();
    const ada = () => s.record.view((state) => state.bot("ada"))!;
    return { ...s, ada, kept: ada().weekLimit };
  };

  it("#9113: more runs a day, or no limit, go only by the press on a card with the old and the new one, and Undo puts the old back", async () => {
    const s = limited();
    const runs = (count: number) => s.call(setRunLimit, { runs_a_day: count });
    s.answers.push(DECLINE, ALLOW, ALLOW);
    expect(await runs(50)).toEqual({ refused: DECLINED });
    expect(s.ada().runsADay).toBe(10);
    expect(await runs(50)).toBe(`Ada raised its daily run limit from 10 to 50.${TOLD}`);
    expect(s.ada().runsADay).toBe(50);
    expect(await runs(0)).toBe(`Ada took off its daily run limit of 50.${TOLD}`);
    expect(s.ada().runsADay).toBeNull();
    expect(s.cards.map(({ prompt }) => prompt)).toEqual([
      "Raise Ada's daily run limit from 10 to 50?",
      "Raise Ada's daily run limit from 10 to 50?",
      "Take off Ada's daily run limit of 50?",
    ]);
    expect(s.undo(s.changeOf(1)).receipt.error).toBeNull();
    expect(s.ada().runsADay).toBe(50);
    expect(s.lines()[1]!.change!.undoneText).toBe("Ada's daily run limit is 50 again.");
    // A lower one goes at once, and the person's own change takes the Undo.
    s.ok("bot.update", { botId: "ada", runsADay: 50 });
    expect(s.undo(s.changeOf(0)).receipt.error).toBe(SETTING_CHANGE_CHANGED_SINCE);
    await runs(5);
    expect(s.cards).toHaveLength(3);
    expect(s.ada().runsADay).toBe(5);
  });

  it("#9113: a higher weekly limit keeps what it does and when it ends, and taking it off can be undone", async () => {
    const s = limited();
    const week = (tokens: number) => s.call(setWeekLimit, { tokens });
    s.answers.push(ALLOW, ALLOW);
    expect(await week(3_000_000)).toBe(
      `Ada raised its weekly limit from 1,000,000 to 3,000,000 tokens.${TOLD}`,
    );
    expect(s.ada().weekLimit).toEqual({ ...s.kept, tokens: 3_000_000 });
    expect(await week(0)).toBe(`Ada took off its weekly limit of 3,000,000 tokens.${TOLD}`);
    expect(s.ada().weekLimit).toBeNull();
    expect(s.cards.map(({ prompt }) => prompt)).toEqual([
      "Raise Ada's weekly limit from 1,000,000 to 3,000,000 tokens?",
      "Take off Ada's weekly limit of 3,000,000 tokens?",
    ]);
    expect(s.undo(s.changeOf(1)).receipt.error).toBeNull();
    expect(s.ada().weekLimit).toEqual({ ...s.kept, tokens: 3_000_000 });
    expect(await week(10 ** 15)).toMatchObject({
      refused: expect.stringContaining("Use a whole number from"),
    });
    expect(s.cards).toHaveLength(2);
  });

  it("#9113: asked in another chat of the bot's, a raise and no limit ask just the same, as the limit is the bot's in every chat", async () => {
    const s = limited();
    s.newChat();
    s.asked();
    for (const [tool, input, prompt] of [
      [setRunLimit, { runs_a_day: 11 }, "Raise Ada's daily run limit from 10 to 11?"],
      [setRunLimit, { runs_a_day: 0 }, "Take off Ada's daily run limit of 10?"],
      [
        setWeekLimit,
        { tokens: 1_000_001 },
        "Raise Ada's weekly limit from 1,000,000 to 1,000,001 tokens?",
      ],
      [setWeekLimit, { tokens: 0 }, "Take off Ada's weekly limit of 1,000,000 tokens?"],
    ] as const) {
      s.answers.push(DECLINE);
      expect(await s.call(tool, input), prompt).toMatchObject({ refused: DECLINED });
      expect(s.cards.at(-1)!.prompt).toBe(prompt);
      expect([s.ada().runsADay, s.ada().weekLimit]).toEqual([10, s.kept]);
    }
  });

  it("#9113: a bot names no other bot whose limit it changes, and a copy of it keeps the limits", async () => {
    expect(Object.keys(setRunLimit.input)).toEqual(["runs_a_day"]);
    expect(Object.keys(setWeekLimit.input)).toEqual(["tokens"]);
    const s = setting();
    s.ok("bot.update", { botId: "ada", runsADay: 10, weekLimit: WEEK });
    const { made } = s.ok("bot.duplicate", { botId: "ada", name: "Ada two" }).receipt;
    const copy = s.record.view((state) => state.bot(made[0]!))!;
    expect([copy.runsADay, copy.weekLimit?.tokens]).toEqual([10, WEEK.tokens]);
  });

  it("#9113: a routine or another bot's message raises no limit and gets no card", async () => {
    for (const began of ["routine", "messaged"] as const) {
      const s = setting();
      s.ok("bot.update", { botId: "ada", runsADay: 10, weekLimit: WEEK });
      await s[began]();
      for (const [tool, input] of [
        [setRunLimit, { runs_a_day: 50 }],
        [setRunLimit, { runs_a_day: 0 }],
        [setWeekLimit, { tokens: 0 }],
      ] as const)
        expect(await s.call(tool, input), began).toMatchObject({ refused: expect.any(String) });
      expect(s.cards, began).toEqual([]);
      const ada = s.record.view((state) => state.bot("ada"))!;
      expect([ada.runsADay, ada.weekLimit?.tokens], began).toEqual([10, 1_000_000]);
    }
  });

  it("#9121: a limit in money changes nothing: the bot says there is none, which is nearest, and names no sum", async () => {
    const s = limited();
    expect(await s.call(setWeekLimit, {})).toBe(
      "Clawtrate has no limit in money. Say so in one sentence, and that your weekly limit in tokens is the nearest: 1,000,000 tokens this week only, and only warns. Name no sum of money and work none out. Nothing was changed.",
    );
    expect([s.cards, s.lines()]).toEqual([[], []]);
    expect(s.ada().weekLimit).toEqual(s.kept);
  });
});

describe("#9109: a model for one chat", () => {
  /** Ada on Codex with two models to choose from, and the model of the chat the tool is called in. */
  const chats = () => {
    const s = setting();
    const listed = ["gpt-a", "gpt-b"].map((id, index) => ({
      ...{ id, name: id.toUpperCase().replace("-", " "), isDefault: index === 0 },
      ...{ efforts: ["low", "medium"], defaultEffort: "medium", fast: false },
    }));
    s.write(
      `INSERT OR REPLACE INTO subscription_state (subscription_id, models_json, models_at)
       VALUES ('codex', '${JSON.stringify(listed)}', 1)`,
    );
    s.models.push(...listed);
    const own = () => s.record.view((state) => state.task(s.taskId()))!.model;
    const use = (model: string, only = true) =>
      s.call(setBotModel, { subscription: "codex", model, ...(only && { only_this_chat: true }) });
    return { ...s, own, use, bots: () => s.record.view((state) => state.bot("ada"))!.model };
  };

  it("#9109: only in this chat changes this chat alone, with a line and Undo", async () => {
    const s = chats();
    s.asked();
    expect(await s.use("gpt-b")).toBe(`Ada now uses GPT B, in this chat only.${TOLD}`);
    expect([s.own(), s.bots()]).toEqual(["gpt-b", null]);
    expect(s.cards).toEqual([]);
    expect(s.undo(s.changeOf(0)).receipt.error).toBeNull();
    expect([s.own(), s.bots()]).toEqual([null, null]);
  });

  it("#9109: a model the person picks in the chat's menu takes the line's Undo", async () => {
    const s = chats();
    s.asked();
    await s.use("gpt-b");
    s.ok("task.model.set", { taskId: s.taskId(), model: "gpt-a" });
    expect(s.undo(s.changeOf(0)).receipt.error).toBe(SETTING_CHANGE_CHANGED_SINCE);
    expect(s.own()).toBe("gpt-a");
  });

  it("#9109: the bot's own model chosen again for the chat it is asked in gives the chat that one", async () => {
    const s = chats();
    s.ok("bot.update", { botId: "ada", model: "gpt-b" });
    s.ok("task.model.set", { taskId: s.taskId(), model: "gpt-a" });
    s.asked();
    expect(await s.use("gpt-b", false)).toBe(
      `This chat now uses GPT B, as Ada does everywhere.${TOLD}`,
    );
    expect([s.own(), s.bots()]).toEqual([null, "gpt-b"]);
  });

  it("#9109: one chat takes only a model of the bot's own subscription, and only the bot's own chat", async () => {
    const s = chats();
    s.asked();
    const elsewhere = { subscription: s.work, model: "gpt-b", only_this_chat: true };
    expect(await s.call(setBotModel, elsewhere)).toMatchObject({
      refused: expect.stringContaining("only the models of the subscription"),
    });
    const kits = { bot: "Kit", subscription: "codex", model: "gpt-b", only_this_chat: true };
    expect(await s.call(setBotModel, kits)).toMatchObject({
      refused: expect.stringContaining("Only your own chat"),
    });
    expect([s.own(), s.bots()]).toEqual([null, null]);
  });

  it("#9118: asked only to be faster in a chat with an effort of its own, that one goes one level down", async () => {
    const s = chats();
    const effort = () => s.record.view((state) => state.task(s.taskId()))!.effort;
    s.ok("task.model.set", { taskId: s.taskId(), effort: "medium" });
    s.asked();
    expect(await s.call(setFastMode, {})).toContain(
      "This chat's effort went down from Medium to Low, from your next run.",
    );
    expect(effort()).toBe("low");
    expect(s.cards).toEqual([]);
    expect(s.undo(s.changeOf(0)).receipt.error).toBeNull();
    expect(effort()).toBe("medium");
  });

  it("#9118: think harder in a chat with an effort of its own changes that one, with a line and Undo", async () => {
    const s = chats();
    const effort = () => s.record.view((state) => state.task(s.taskId()))!.effort;
    s.ok("task.model.set", { taskId: s.taskId(), effort: "low" });
    s.asked();
    expect(await s.call(setEffort, { effort: "higher" })).toBe(
      `Ada now thinks at Medium, in this chat only.${TOLD}`,
    );
    expect(effort()).toBe("medium");
    expect(s.record.view((state) => state.bot("ada"))!.effort).toBeNull();
    expect(s.undo(s.changeOf(0)).receipt.error).toBeNull();
    expect(effort()).toBe("low");
    // A model that has no levels any more has no highest one either.
    s.write(
      `UPDATE subscription_state SET models_json = replace(models_json, '"low","medium"', '')`,
    );
    expect(await s.call(setEffort, { effort: "higher" })).toBe(
      "This chat's model doesn't offer a choice of effort. Nothing was changed.",
    );
    expect(await s.call(setFastMode, {})).toContain("no lower effort is offered");
    expect(effort()).toBe("low");
  });

  it("#9109: where replies can be billed by use, another model for the chat asks on a card that says so first", async () => {
    const s = chats();
    s.write(`UPDATE subscription_state SET limits_json = '{"windows":[],"none":true}'
      WHERE subscription_id = 'codex'`);
    s.asked();
    s.answers.push(DECLINE, ALLOW);
    expect(await s.use("gpt-b")).toMatchObject({ refused: DECLINED });
    expect(s.cards[0]!.prompt).toBe(`Use GPT B in this chat?\n${MODEL_COST}`);
    expect(s.own()).toBeNull();
    expect(await s.use("gpt-b")).toBe(`Ada now uses GPT B, in this chat only.${TOLD}`);
    expect(s.own()).toBe("gpt-b");
  });

  it("#9109: a run a routine or another bot began changes no chat's model", async () => {
    for (const began of ["routine", "messaged"] as const) {
      const s = chats();
      await s[began]();
      expect(await s.use("gpt-b"), began).toMatchObject({ refused: expect.any(String) });
      expect(s.own(), began).toBeNull();
      expect(s.cards, began).toEqual([]);
    }
  });
});

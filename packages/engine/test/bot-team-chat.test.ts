// A bot team's chat, talked to through its lead (`bots/team-chat.ts`): what it keeps, its Stop for
// everyone, how a helper's run that didn't finish and its late answer reach the lead, and what each
// bot is told. Against the record, each command committed as the runner and the tools commit it,
// then through a whole engine with scripted agents.
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { AT_WORK, BOT_TEAM_CHAT_GONE } from "../src/bots/team-chat.ts";
import { BOT_TEAM_CHANGED, BOT_TEAM_GONE, BOT_TEAM_LEAD_GONE } from "../src/bots/teams.ts";
import { startEngine, type EngineRecord } from "../src/index.ts";
import { MAX_TASKS_PER_MESSAGE, MESSAGE_FULL } from "../src/turns/first-message.ts";
import {
  briefIntro,
  briefTurnText,
  HISTORY_OPEN,
  replyTurnText,
  unfinishedIntro,
  unfinishedTurnText,
} from "../src/turns/handoff.ts";
import { FIGURES_TEXT, NAMED_FILE_TEXT, OPEN_CHAT_TEXT, TRASH_TEXT } from "../src/situation.ts";
import type { Message } from "../src/wire/frames.ts";
import { commandScope } from "../src/wire/scopes.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock, owner, SECRET, type Frame } from "./socket.ts";

// No app may schedule a retry yet; this test's owner may.
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    commandScope: (kind: string) =>
      kind === "turn.retry.schedule" ? "operate" : real.commandScope(kind),
  };
});

type Given = Record<string, unknown>;
/** A turn, with its task and bot. */
type At = { botId: string; taskId: string; turnId: string };

const RESET = 50_000;
const LIMIT = { failureKind: "usage-limit", failureMessage: "The limit.", resetsAt: RESET };
const BROKE = { failureKind: "other", failureMessage: "It ended." };

/** A record with the ready bots Pip, June, Otto and Kai, and the team Homes of the first three. */
function homes() {
  const path = recordPath();
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  onTestFinished(() => record.close());
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  for (const name of ["Pip", "June", "Otto", "Kai"]) {
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready', 'codex')`,
    ).run(name.toLowerCase(), name);
  }
  let at = 1000;
  const tried = (kind: string, payload: Given) =>
    record.commit({ id: randomUUID(), kind, payload, at: ++at });
  const commit = (kind: string, payload: Given) => {
    const result = tried(kind, payload);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const role = (botId: string, does: string) => ({ botId, role: does });
  const teamId = commit("botTeam.create", {
    name: "Homes",
    goal: "Find a flat.",
    leadBotId: "pip",
    members: [role("pip", ""), role("june", "Reads the listings"), role("otto", "Books visits")],
  }).receipt.made[0]!;
  const chat = () => commit("botTeam.chat", { teamId }).receipt.made[0]!;
  const turns = (taskId: string) => record.snapshot(taskId).turns;
  const messages = (taskId: string) => record.snapshot(taskId).messages;
  /** The task's newest turn, begun. */
  const begin = (botId: string, taskId: string, turnId = turns(taskId).at(-1)!.id): At => {
    commit("turn.begin", { turnId, canSteer: true, subscriptionId: "codex" });
    return { botId, taskId, turnId };
  };
  const says = (taskId: string, botId = "pip", text = "Find us one"): At => {
    commit("message.send", { taskId, text });
    return begin(botId, taskId);
  };
  const asking = ({ botId: by, taskId, turnId }: At, botId: string, more: Given = {}) => ({
    ...{ botId, text: "Look", replyBack: true },
    startedBy: { botId: by, taskId, turnId, tool: "message_bot" },
    ...more,
  });
  /** `from`'s run asks `botId`, not waiting unless `more` says so: its run there, queued. */
  const asks = (from: At, botId: string, more: Given = {}): At => {
    const taskId = String(commit("task.start", asking(from, botId, more)).events[0]?.taskId);
    return { botId, taskId, turnId: turns(taskId)[0]!.id };
  };
  const ends = ({ turnId }: At, status: string, more: Given = {}) =>
    commit("turn.end", { turnId, status, ...more });
  const answers = (run: At, text: string) => {
    const { turnId } = run;
    commit("turn.message", { turnId, messageId: randomUUID(), text, whole: true });
    return ends(run, "finished");
  };
  /** The turns at work on the whole engine, by their bots. */
  const atWork = () =>
    db
      .prepare(
        `SELECT tasks.bot_id AS bot FROM turns JOIN tasks ON tasks.id = turns.task_id
         WHERE turns.status IN ('queued', 'running') AND turns.stop_requested = 0 ORDER BY bot`,
      )
      .all()
      .map((row) => String(row.bot));
  const restart = () => {
    record.close();
    record = testRecord(path, { newId: randomUUID });
    commit("turns.recover", {});
  };
  return {
    record: () => record,
    ...{ db, teamId, tried, commit, chat, turns, messages, begin, says, asking, asks },
    ...{ ends, answers, atWork, restart },
  };
}

const said = ({ text, fromBot, fromTask, unfinished }: Message) => ({
  text,
  fromBot,
  fromTask,
  told: unfinished !== undefined,
});

const LIMIT_LINE =
  "June reached its plan's limit before it answered. If it answers later, the answer comes here.";
const LIMIT_ONLY_LINE = "June reached its plan's limit before it answered.";
const BROKE_LINE = "June's run ended before it answered.";

describe("a bot team's chat", () => {
  it("#4322: is a task of the lead named after the team, and keeps the bots it began with", () => {
    const e = homes();
    const first = e.chat();
    expect(e.record().snapshot(first).task).toMatchObject({ botId: "pip", title: "Homes" });
    e.commit("botTeam.update", {
      ...{ teamId: e.teamId, revision: 1, name: "Flats", goal: "Rent one.", leadBotId: "june" },
      members: [
        { botId: "june", role: "Leads" },
        { botId: "kai", role: "Joined later" },
        { botId: "pip", role: "Reads" },
      ],
    });
    const chatOf = (taskId: string) => e.record().view((state) => state.botTeamChat(taskId));
    // The name, the goal and a role are the team's now; who is in it and who leads are the chat's.
    expect(chatOf(first)).toEqual({
      ...{ taskId: first, leadBotId: "pip", teamId: e.teamId, name: "Flats", goal: "Rent one." },
      members: [
        { botId: "pip", role: "Reads" },
        { botId: "june", role: "Leads" },
        { botId: "otto", role: "Books visits" },
      ],
    });
    const second = e.chat();
    expect(chatOf(second)?.members.map(({ botId }) => botId)).toEqual(["june", "kai", "pip"]);
    e.commit("botTeam.remove", { teamId: e.teamId });
    expect(chatOf(first)).toBeUndefined();
    expect(e.tried("botTeam.chat", { teamId: e.teamId }).receipt.error).toBe(BOT_TEAM_GONE);
  });

  it("#6796: a renamed team takes its chats of the old name along, settled ones too, and back again", () => {
    const e = homes();
    const [first, settled, mine] = [e.chat(), e.chat(), e.chat()];
    e.answers(e.says(first), "Two flats.");
    e.commit("task.mark", { taskId: first, unread: true });
    e.commit("task.archive", { taskId: settled });
    e.commit("task.rename", { taskId: mine, title: "Friday visits" });
    // Another team's chat and an ordinary task can have the same name.
    const other = e.commit("botTeam.create", {
      ...{ name: "Visits", leadBotId: "pip" },
      members: ["pip", "june"].map((botId) => ({ botId, role: "" })),
    }).receipt.made[0]!;
    const theirs = e.commit("botTeam.chat", { teamId: other }).receipt.made[0]!;
    const alone = e.commit("task.create", { botId: "pip", title: "Homes" }).receipt.made[0]!;
    e.commit("task.rename", { taskId: theirs, title: "Homes" });
    const titles = () =>
      [first, settled, mine, theirs, alone].map((id) => e.record().snapshot(id).task!.title);
    const rename = (name: string) => {
      const { revision } = e
        .record()
        .view((state) => state.botTeams())
        .find(({ id }) => id === e.teamId)!;
      return e.commit("botTeam.update", { teamId: e.teamId, revision, name }).events;
    };
    const unread = () => e.db.prepare("SELECT unread FROM tasks WHERE id = ?").get(first)!.unread;
    const said = e.messages(first);
    expect(unread()).toBe(1);
    // One write: the team, then each chat that had its name.
    expect(rename("Flats").map(({ kind, taskId }) => [kind, taskId ?? null])).toEqual([
      ["botTeam.changed", null],
      ["task.titled", first],
      ["task.titled", settled],
    ]);
    expect(titles()).toEqual(["Flats", "Flats", "Friday visits", "Homes", "Homes"]);
    expect(unread()).toBe(1);
    expect(e.messages(first)).toEqual(said);
    e.restart();
    expect(rename("Homes")).toHaveLength(3);
    expect(titles()).toEqual(["Homes", "Homes", "Friday visits", "Homes", "Homes"]);
    // A name typed in between stays, whatever the team is called next or was before.
    rename("Flats");
    e.commit("task.rename", { taskId: first, title: "Kept" });
    expect(rename("Homes").map(({ taskId }) => taskId ?? null)).toEqual([null, settled]);
    expect(titles()).toEqual(["Kept", "Homes", "Friday visits", "Homes", "Homes"]);
    // Any other change of the team names nothing.
    expect(rename("Homes").map(({ kind }) => kind)).toEqual(["botTeam.changed"]);
  });

  it("#7390: Undo adds the team's number to matching chats and keeps a chosen title", () => {
    const e = homes();
    const { teamId } = e;
    const [first, settled, mine] = [e.chat(), e.chat(), e.chat()];
    e.commit("task.archive", { taskId: settled });
    e.commit("task.rename", { taskId: mine, title: "Friday visits" });
    e.commit("botTeam.remove", { teamId });
    const other = e.commit("botTeam.create", {
      name: "Homes",
      leadBotId: "pip",
      members: ["pip", "june"].map((botId) => ({ botId, role: "" })),
    }).receipt.made[0]!;
    const theirs = e.commit("botTeam.chat", { teamId: other }).receipt.made[0]!;
    const titles = () =>
      [first, settled, mine, theirs].map((id) => e.record().snapshot(id).task!.title);

    const restored = e.commit("botTeam.restore", { teamId });
    expect(titles()).toEqual(["Homes 2", "Homes 2", "Friday visits", "Homes"]);
    expect(restored.events.map(({ kind, taskId }) => [kind, taskId ?? null])).toEqual([
      ["botTeam.restored", null],
      ["task.titled", first],
      ["task.titled", settled],
    ]);
    e.restart();
    e.commit("botTeam.update", { teamId, revision: 2, name: "Flats" });
    expect(titles()).toEqual(["Flats", "Flats", "Friday visits", "Homes"]);
  });

  it("#6796: a refused rename leaves the team and its chats as they were", () => {
    const e = homes();
    const chat = e.chat();
    e.commit("botTeam.update", { teamId: e.teamId, revision: 1, goal: "Rent one." });
    const late = e.tried("botTeam.update", { teamId: e.teamId, revision: 1, name: "Flats" });
    expect(late.receipt.error).toBe(BOT_TEAM_CHANGED);
    expect(e.record().snapshot(chat).task!.title).toBe("Homes");
  });

  it("#4322: which chats have a run going is read from the tasks at work, never from every run there was", () => {
    const path = recordPath();
    testRecord(path);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${AT_WORK}`).all();
    const steps = plan.map((step) => String(step.detail)).join("\n");
    expect(steps).toMatch(/SEARCH turns (?:EXISTS )?USING/);
    expect(steps).not.toContain("SCAN turns");
  });

  it("#4322: the shell says which tasks are a team's chats, who is in each and whether a Stop would end a run", () => {
    const e = homes();
    const teamChat = (taskId: string) =>
      e
        .record()
        .shell()
        .tasks.find(({ id }) => id === taskId)?.teamChat;
    const chat = e.chat();
    const idle = {
      ...{ teamId: e.teamId, route: "lead" },
      ...{ botIds: ["pip", "june", "otto"], atWork: false },
    };
    expect(teamChat(chat)).toEqual(idle);
    const lead = e.says(chat);
    const june = e.asks(lead, "june");
    const kai = e.asks(e.begin("june", june.taskId), "kai");
    const own = e.says(String(e.commit("task.create", { botId: "otto" }).events[0]?.taskId));
    expect(teamChat(chat)).toEqual({ ...idle, atWork: true });
    expect([june.taskId, own.taskId].map(teamChat)).toEqual([undefined, undefined]);
    // The lead is done, and its helpers are not.
    e.ends(lead, "finished");
    expect(teamChat(chat)?.atWork).toBe(true);
    e.commit("botTeam.stop", { taskId: chat });
    expect(teamChat(chat)).toEqual(idle);
    expect(e.turns(kai.taskId)).toEqual([]);

    // Another bot leads the team now: this chat keeps its own lead and bots.
    e.commit("botTeam.update", {
      ...{ teamId: e.teamId, revision: 1, leadBotId: "june" },
      members: [{ botId: "june" }, { botId: "kai" }],
    });
    expect(teamChat(chat)).toEqual(idle);
    expect(teamChat(e.chat())?.botIds).toEqual(["june", "kai"]);
    e.commit("botTeam.remove", { teamId: e.teamId });
    expect(teamChat(chat)).toBeUndefined();
    e.commit("botTeam.restore", { teamId: e.teamId });
    expect(teamChat(chat)).toEqual(idle);
  });

  it("#4322: what the person started in a helper's own task, or has waiting, is not work a Stop ends", () => {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    const { taskId } = e.asks(lead, "otto");
    e.answers(e.begin("otto", taskId), "Booked");
    e.ends(lead, "finished");
    e.ends(e.begin("pip", chat), "finished");
    e.says(taskId, "otto", "Move it to noon");
    const atWork = () =>
      e
        .record()
        .shell()
        .tasks.find(({ id }) => id === chat)?.teamChat?.atWork;
    expect(e.atWork()).toEqual(["otto"]);
    expect(atWork()).toBe(false);
  });

  it("#4322: a Stop tells of the helpers in the order they were asked", () => {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    const asked = ["otto", "june", "kai", "otto", "june", "kai"].map((bot) => e.asks(lead, bot));
    const { events } = e.commit("botTeam.stop", { taskId: chat });
    const told = events.filter(({ kind }) => kind === "handoff.stop");
    expect(told.map(({ payload }) => payload.taskId)).toEqual(asked.map(({ taskId }) => taskId));
  });

  it("#4322: opens none while the team has no lead", () => {
    const e = homes();
    e.db.exec("UPDATE bots SET status = 'removed' WHERE id = 'pip'");
    expect(e.tried("botTeam.chat", { teamId: e.teamId }).receipt.error).toBe(BOT_TEAM_LEAD_GONE);
  });

  it("#4322: a task its work starts belongs to it, however deep, and no other task does", () => {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    const june = e.asks(lead, "june");
    const kai = e.asks(e.begin("june", june.taskId), "kai");
    const alone = String(e.commit("task.create", { botId: "june" }).events[0]?.taskId);
    const teamOf = (taskId: string) =>
      e.record().view((state) => state.botTeamChat(taskId)?.taskId);
    expect([june.taskId, kai.taskId, alone].map(teamOf)).toEqual([chat, chat, undefined]);
  });

  it("#4322: one message leads to at most 30 tasks, those asked for after a reply or an unfinished run too", () => {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    // Ten asked at once: half answer, half don't finish, and each of them starts a run of Pip's.
    const first = Array.from({ length: 10 }, () => e.asks(lead, "june"));
    e.ends(lead, "finished");
    for (const [index, run] of first.entries()) {
      e.begin("june", run.taskId);
      if (index % 2 === 0) e.answers(run, "Done");
      else e.ends(run, "failed", BROKE);
    }
    const told = e.turns(chat).slice(1);
    expect(told).toHaveLength(10);
    for (const [index, { id }] of told.entries()) {
      const run = e.begin("pip", chat, id);
      if (index < 5) for (let each = 0; each < 4; each += 1) e.asks(run, "otto");
      else {
        expect(e.tried("task.start", e.asking(run, "otto")).receipt.error).toBe(MESSAGE_FULL);
      }
      e.ends(run, "finished");
    }
    const tasks = e.record().view((state) => state.tasksUnder(chat));
    expect(tasks).toHaveLength(MAX_TASKS_PER_MESSAGE);
    // The person's next message starts afresh.
    e.asks(e.says(chat), "otto");
  });
});

/** Who waits for the bot's answer, as the question before its delete is told (`bot.teams`). */
const waitingFor = (e: ReturnType<typeof homes>, botId: string) => {
  const answer = e.record().readers()["bot.teams"]!({ botId }) as {
    value: { waiting: unknown[] };
  };
  return answer.value.waiting;
};

describe("who waits for a bot that is about to be deleted", () => {
  it("#6680: names the lead and its team while the helper's answer is still to come, once however often it asked", () => {
    const e = homes();
    const team = { id: e.teamId, name: "Homes" };
    const chat = e.chat();
    const lead = e.says(chat);
    expect(waitingFor(e, "june")).toEqual([]);
    const first = e.asks(lead, "june");
    const second = e.asks(lead, "june");
    expect(waitingFor(e, "june")).toEqual([{ botId: "pip", by: "bot", team }]);
    expect(waitingFor(e, "otto")).toEqual([]);
    expect(waitingFor(e, "pip")).toEqual([]);
    // The lead's run is over, and the answer still comes back to it.
    e.ends(lead, "finished");
    e.answers(e.begin("june", first.taskId), "Two flats");
    expect(waitingFor(e, "june")).toEqual([{ botId: "pip", by: "bot", team }]);
    e.answers(e.begin("june", second.taskId), "One more");
    expect(waitingFor(e, "june")).toEqual([]);
  });

  it("#6680: a call that holds for the answer waits, and one that answers a reply is said to only while it is known to", () => {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    const holds = { replyBack: false };
    const june = e.asks(lead, "june", holds);
    expect(waitingFor(e, "june")).toMatchObject([{ botId: "pip", by: "bot" }]);
    // Otto's answer starts a run of Pip's, whose own request may be one nobody waits for.
    const otto = e.asks(lead, "otto");
    e.answers(e.begin("june", june.taskId), "Two flats");
    e.ends(lead, "finished");
    e.answers(e.begin("otto", otto.taskId), "Booked");
    const answering = e.begin("pip", chat);
    const again = e.asks(answering, "june", holds);
    expect(waitingFor(e, "june")).toEqual([]);
    e.commit("turn.item", {
      ...{ turnId: answering.turnId, itemId: "call", kind: "tool", status: "running" },
      ...{ title: "message_bot", startedTaskId: again.taskId },
    });
    expect(waitingFor(e, "june")).toMatchObject([{ botId: "pip", by: "bot" }]);
  });

  it("#6680: a person's own message to the helper leaves the chat waiting, not its bot, and no team is named outside one", () => {
    const e = homes();
    const chat = e.chat();
    e.commit("task.handTo", { taskId: chat, botId: "june", text: "And the rent?" });
    const team = { id: e.teamId, name: "Homes" };
    expect(waitingFor(e, "june")).toEqual([{ botId: "pip", by: "chat", team }]);
    const own = String(e.commit("task.create", { botId: "kai" }).events[0]?.taskId);
    const kai = e.says(own, "kai");
    e.asks(kai, "otto");
    expect(waitingFor(e, "otto")).toEqual([{ botId: "kai", by: "bot" }]);
    e.commit("botTeam.remove", { teamId: e.teamId });
    expect(waitingFor(e, "june")).toEqual([{ botId: "pip", by: "chat" }]);
  });

  it("#6680: deleting the helper tells the lead its answer won't come, and its Undo asks nothing again", () => {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    const june = e.asks(lead, "june");
    e.begin("june", june.taskId);
    e.ends(lead, "finished");
    e.commit("bot.remove", { botId: "june", stopWork: true });
    expect(waitingFor(e, "june")).toEqual([]);
    e.ends(june, "stopped");
    e.db.exec("UPDATE bots SET status = 'removed', removed_entry = 'june-1' WHERE id = 'june'");
    e.commit("bot.restore", { botId: "june" });
    e.db.exec("UPDATE bots SET status = 'ready' WHERE id = 'june'");
    expect(e.turns(june.taskId).map(({ status }) => status)).toEqual(["stopped"]);
    expect(e.atWork()).toEqual([]);
    expect(waitingFor(e, "june")).toEqual([]);
  });
});

/** Whether the shell says someone is at work in the chat. */
const atWork = (e: ReturnType<typeof homes>, chat: string) =>
  e
    .record()
    .shell()
    .tasks.find(({ id }) => id === chat)?.teamChat?.atWork;

describe("Stop in a bot team's chat", () => {
  it("#4322: leaves nobody in the chat running: a helper that waits for an approval, one from an earlier run, one below another", () => {
    const e = homes();
    const chat = e.chat();
    const earlier = e.says(chat);
    const june = e.asks(earlier, "june");
    e.begin("june", june.taskId);
    e.commit("turn.request", {
      ...{ turnId: june.turnId, requestId: "r1", kind: "approval", prompt: "Send it?" },
      ...{ options: [{ id: "yes", label: "Yes", kind: "allow_once" }], status: "open" },
    });
    const otto = e.asks(earlier, "otto");
    const kai = e.asks(e.begin("otto", otto.taskId), "kai");
    e.ends(earlier, "finished");
    // The person's own message to June, from the chat, and the lead at work again.
    e.commit("task.handTo", { taskId: chat, botId: "june", text: "And the rent?" });
    const lead = e.says(chat);
    const queued = e.asks(lead, "june");
    expect(e.atWork()).toEqual(["june", "june", "june", "kai", "otto", "pip"]);

    const stopped = e.commit("botTeam.stop", { taskId: chat });
    expect(e.atWork()).toEqual([]);
    const interrupted = [lead, june, otto].map(({ turnId }) => turnId).sort();
    const effects = e.db.prepare("SELECT payload_json FROM effects WHERE kind = 'turn.interrupt'");
    const asked = effects.all().map((row) => JSON.parse(String(row.payload_json)).turnId as string);
    expect(asked.sort()).toEqual(interrupted);
    expect(stopped.receipt.status).toBe("accepted");

    // Each program ends its run: the card closes, and nobody is told or starts again.
    for (const run of [june, otto, lead]) e.ends(run, "stopped");
    expect(e.record().snapshot(june.taskId).requests).toMatchObject([{ status: "closed" }]);
    expect(e.atWork()).toEqual([]);
    expect(e.messages(chat).filter(({ fromTask }) => fromTask !== undefined)).toEqual([]);
    // Where each was asked for says what became of it.
    const outcomes = (taskId: string) =>
      e.turns(taskId).flatMap((turn) => (turn.handoffs ?? []).map((each) => each.stop));
    expect(outcomes(chat)).toEqual(["stopped", "stopped", "cancelled"]);
    expect(outcomes(otto.taskId)).toEqual(["cancelled"]);
    expect(e.turns(kai.taskId)).toEqual([]);
    expect(e.turns(queued.taskId)).toEqual([]);
    expect(e.messages(chat).find(({ handedTo }) => handedTo)?.handedTo?.end).toBe("stopped");
  });

  it("#4322: a reply that waits is kept for the next run, and a run that finishes all the same starts none", () => {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    const [june, otto] = [e.asks(lead, "june"), e.asks(lead, "otto")];
    e.begin("june", june.taskId);
    e.begin("otto", otto.taskId);
    e.answers(june, "Two flats");
    e.commit("botTeam.stop", { taskId: chat });
    e.ends(lead, "stopped");
    e.answers(otto, "Booked");
    expect(e.atWork()).toEqual([]);
    const kept = e.messages(chat).filter(({ fromTask }) => fromTask !== undefined);
    expect(kept.map(({ text }) => text)).toEqual(["Two flats", "Booked"]);
    const next = e.says(chat);
    const late = e.record().view((state) => state.lateReplies(next.turnId));
    expect(late.map(({ text }) => text)).toEqual(["Two flats", "Booked"]);
  });

  it("#49: news of a T3 Code thread that waits is kept for the next run", () => {
    const e = homes();
    const chat = e.chat();
    e.commit("settings.set", { t3Code: true });
    const lead = e.says(chat);
    const call = { id: "sent-1", ...lead, tool: "send", threadId: "thread-a", sent: "Hi." };
    e.commit("t3.call", { ...call, project: "project-1" });
    e.commit("t3.call", { id: "sent-1", outcome: "sent" });
    const text = "The T3 Code thread is done.";
    e.commit("t3.heard", { ids: ["sent-1"], heard: "finished", text });
    expect(e.turns(chat).map(({ status }) => status)).toEqual(["running", "queued"]);
    e.commit("botTeam.stop", { taskId: chat });
    e.ends(lead, "stopped");
    expect(e.atWork()).toEqual([]);
    expect(e.messages(chat).filter(({ t3Code }) => t3Code)).toMatchObject([{ text }]);
    const next = e.says(chat);
    const late = e.record().view((state) => state.lateReplies(next.turnId));
    expect(late.map((each) => each.text)).toEqual([text]);
  });

  it("#4322: takes back a retry, and leaves what the person started by themselves", () => {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    const [june, otto] = [e.asks(lead, "june"), e.asks(lead, "otto")];
    e.begin("june", june.taskId);
    e.ends(june, "failed", LIMIT);
    e.commit("turn.retry.schedule", { turnId: june.turnId });
    e.answers(e.begin("otto", otto.taskId), "Booked");
    // The person writes to Otto in Otto's own task, and once more to the busy lead.
    const own = e.says(otto.taskId, "otto", "Move it to noon");
    e.db.prepare("UPDATE turns SET can_steer = 0 WHERE id = ?").run(lead.turnId);
    e.commit("message.send", { taskId: chat, text: "Near the park" });
    e.commit("botTeam.stop", { taskId: chat });
    expect(e.turns(june.taskId)[0]?.retry).toMatchObject({ state: "cancelled", why: "stop" });
    expect(e.turns(otto.taskId).at(-1)).toMatchObject({ id: own.turnId, stopRequested: false });
    const waits = e.turns(chat).filter(({ status }) => status === "queued");
    expect(
      waits.map(({ messageId }) => e.messages(chat).find(({ id }) => id === messageId)?.text),
    ).toEqual(["Near the park"]);
  });

  /** Otto's task, which Pip's run in the team's chat began and Otto has answered in. */
  const helped = () => {
    const e = homes();
    const chat = e.chat();
    const { taskId } = e.asks(e.says(chat), "otto");
    e.answers(e.begin("otto", taskId), "Booked");
    const stop = () => e.commit("botTeam.stop", { taskId: chat });
    return { e, taskId, stop };
  };
  const asksWhich = (e: ReturnType<typeof homes>, run: At) => {
    e.commit("turn.request", {
      ...{ turnId: run.turnId, requestId: "q1", kind: "question", prompt: "Which day?" },
      ...{ options: [{ id: "mon", label: "Monday" }], status: "open" },
    });
    e.ends(run, "finished");
    const answer = { optionId: "mon" };
    e.commit("request.answer", { turnId: run.turnId, requestId: "q1", answer });
  };

  it("#4322: leaves a bot asked by the person's own run in a helper's task, and the run its reply starts", () => {
    const { e, taskId, stop } = helped();
    const own = e.says(taskId, "otto", "Move it to noon");
    const june = e.asks(own, "june");
    e.begin("june", june.taskId);
    stop();
    expect(e.atWork()).toEqual(["june", "otto"]);
    e.answers(june, "Noon works");
    e.ends(own, "finished");
    stop();
    expect(e.atWork()).toEqual(["otto"]);
  });

  it("#4322: leaves what the person handed on from a helper's task, and who that bot asks", () => {
    const { e, taskId, stop } = helped();
    e.commit("task.handTo", { taskId, botId: "kai", text: "Check the lease" });
    stop();
    expect(e.atWork()).toEqual(["kai"]);
    const [row] = e.db.prepare("SELECT id FROM tasks WHERE bot_id = 'kai'").all();
    e.asks(e.begin("kai", String(row?.id)), "june");
    stop();
    expect(e.atWork()).toEqual(["june", "kai"]);
  });

  it("#4322: leaves the run of the person's answer to a question their own run asked, and no other answer's", () => {
    const { e, taskId, stop } = helped();
    asksWhich(e, e.says(taskId, "otto", "Move it to noon"));
    stop();
    expect(e.atWork()).toEqual(["otto"]);
    const chats = homes();
    const chat = chats.chat();
    asksWhich(chats, chats.begin("otto", chats.asks(chats.says(chat), "otto").taskId));
    expect(chats.atWork()).toContain("otto");
    chats.commit("botTeam.stop", { taskId: chat });
    expect(chats.atWork()).toEqual([]);
  });

  it("#4322: what the person adds to a helper's run doesn't take the bots it asks next out of the chat", () => {
    const e = homes();
    const chat = e.chat();
    const otto = e.begin("otto", e.asks(e.says(chat), "otto").taskId);
    e.commit("message.send", { taskId: otto.taskId, text: "Near the park" });
    const added = e.messages(otto.taskId).at(-1)!;
    expect(added).toMatchObject({ text: "Near the park", status: "steered" });
    e.commit("message.hand", { messageId: added.id });
    e.begin("kai", e.asks(otto, "kai").taskId);
    expect(e.atWork()).toEqual(["kai", "otto", "pip"]);
    e.commit("botTeam.stop", { taskId: chat });
    expect(e.atWork()).toEqual([]);
  });

  it("#4322: an answer from a stopped helper comes to the chat only once the call that waited for it has ended", () => {
    for (const ended of [false, true]) {
      const e = homes();
      const chat = e.chat();
      const asked = e.asks(e.says(chat), "june", { replyBack: false });
      const june = e.begin("june", asked.taskId);
      if (ended) e.commit("handoff.late", { taskId: june.taskId });
      e.commit("turn.stop", { turnId: june.turnId });
      e.answers(june, "Two flats");
      const came = e.messages(chat).filter(({ fromTask }) => fromTask !== undefined);
      expect(came.map(({ text }) => text)).toEqual(ended ? ["Two flats"] : []);
    }
  });

  it("#4741: reaches a run below a task that was deleted, or one whose bot was purged", () => {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    const below = ["june", "otto"].map((botId) => {
      const helper = e.begin(botId, e.asks(lead, botId).taskId);
      const kai = e.begin("kai", e.asks(helper, "kai").taskId);
      e.ends(helper, "finished");
      return { helper, kai };
    });
    e.ends(lead, "finished");
    e.commit("task.delete", { taskId: below[0]!.helper.taskId });
    e.db.prepare("UPDATE bots SET status = 'removed' WHERE id = 'otto'").run();
    e.commit("bot.settle", { botId: "otto", work: "purge", ok: true });
    expect(e.atWork()).toEqual(["kai", "kai"]);
    expect(atWork(e, chat)).toBe(true);

    e.commit("botTeam.stop", { taskId: chat });
    expect(e.atWork()).toEqual([]);
    expect(atWork(e, chat)).toBe(false);
  });

  it('#4741: leaves a run below a deleted task that the person began there, or a "@" from the chat began', () => {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    const june = e.begin("june", e.asks(lead, "june").taskId);
    e.ends(june, "finished");
    e.ends(lead, "finished");
    // The person writes in June's task, and that run of June's asks Kai.
    e.begin("kai", e.asks(e.says(june.taskId, "june", "Move it to noon"), "kai").taskId);
    // Otto, sent a "@" from the chat, asks Kai too: once Otto's task is gone, the two read the same.
    e.commit("task.handTo", { taskId: chat, botId: "otto", text: "And the rent?" });
    const handed = e.messages(chat).find(({ handedTo }) => handedTo)!.handedTo!.taskId;
    e.begin("kai", e.asks(e.begin("otto", handed), "kai").taskId);
    for (const taskId of [june.taskId, handed]) e.commit("task.delete", { taskId });
    expect(e.atWork()).toEqual(["kai", "kai"]);
    expect(atWork(e, chat)).toBe(false);

    e.commit("botTeam.stop", { taskId: chat });
    expect(e.atWork()).toEqual(["kai", "kai"]);
  });

  it('#4741: reaches a run below a deleted task under a "@" from the chat', () => {
    const e = homes();
    const chat = e.chat();
    e.commit("task.handTo", { taskId: chat, botId: "june", text: "Find us one" });
    const handed = e.messages(chat).find(({ handedTo }) => handedTo)!.handedTo!.taskId;
    const june = e.begin("june", handed);
    const kai = e.begin("kai", e.asks(june, "kai").taskId);
    e.begin("otto", e.asks(kai, "otto").taskId);
    for (const run of [kai, june]) e.ends(run, "finished");
    e.commit("task.delete", { taskId: kai.taskId });
    expect(e.atWork()).toEqual(["otto"]);
    expect(atWork(e, chat)).toBe(true);

    e.commit("botTeam.stop", { taskId: chat });
    expect(e.atWork()).toEqual([]);
  });

  it("#4741: a routine a helper set in its task, once that task is deleted, runs outside the chat", () => {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    const june = e.begin("june", e.asks(lead, "june").taskId);
    const scheduled = e.commit("checkin.schedule", {
      ...{ botId: "june", taskId: june.taskId, text: "Check the listings", target: "new-task" },
      schedule: { kind: "once", at: 99_000_000 },
    });
    const checkInId = (scheduled.events[0]?.payload.checkIn as { id: string }).id;
    for (const run of [june, lead]) e.ends(run, "finished");
    e.commit("task.delete", { taskId: june.taskId });
    const ran = e.commit("checkin.run", { checkInId }).events;
    const taskId = String(ran.find(({ kind }) => kind === "task.created")?.taskId);
    expect(e.record().view((state) => state.botTeamChat(taskId))).toBeUndefined();
    expect(e.record().view((state) => state.tasksUnder(chat))).toEqual([]);
  });

  it("#4741: work below a deleted routine run, or below a deleted task under one, isn't the chat's", () => {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    // Two routines Pip set in the chat, each run in a task of its own, where Pip asks Kai, who
    // asks Otto.
    const below = [1, 2].map(() => {
      const scheduled = e.commit("checkin.schedule", {
        ...{ botId: "pip", taskId: chat, text: "Check the listings", target: "new-task" },
        schedule: { kind: "once", at: 99_000_000 },
      });
      const checkInId = (scheduled.events[0]?.payload.checkIn as { id: string }).id;
      const ran = e.commit("checkin.run", { checkInId }).events;
      const routine = e.begin(
        "pip",
        String(ran.find(({ kind }) => kind === "task.created")?.taskId),
      );
      const kai = e.begin("kai", e.asks(routine, "kai").taskId);
      const otto = e.begin("otto", e.asks(kai, "otto").taskId);
      for (const run of [kai, routine]) e.ends(run, "finished");
      return { routine, kai, otto };
    });
    e.ends(lead, "finished");
    e.commit("task.delete", { taskId: below[0]!.routine.taskId });
    e.commit("task.delete", { taskId: below[1]!.kai.taskId });
    const chatOf = (taskId: string) => e.record().view((state) => state.botTeamChat(taskId));
    const tasks = [below[0]!.kai, below[0]!.otto, below[1]!.otto].map(({ taskId }) => taskId);
    expect(tasks.map(chatOf)).toEqual([undefined, undefined, undefined]);
    expect(e.record().view((state) => state.tasksUnder(chat))).toEqual([]);

    // Otto's plan reaches its limit: Kai is told as outside a team's chat, and goes on there.
    e.ends(below[0]!.otto, "failed", LIMIT);
    expect(e.messages(below[0]!.kai.taskId).filter(({ fromTask }) => fromTask)).toMatchObject([
      { text: LIMIT_ONLY_LINE.replace("June", "Otto") },
    ]);
    expect(e.atWork()).toEqual(["kai", "otto"]);
  });

  it("#4322: is only for a team's chat, and does nothing when nobody works there", () => {
    const e = homes();
    const chat = e.chat();
    expect(e.commit("botTeam.stop", { taskId: chat }).events).toEqual([]);
    const june = e.asks(e.says(chat), "june");
    for (const taskId of [june.taskId, "none"]) {
      expect(e.tried("botTeam.stop", { taskId }).receipt.error).toBe(BOT_TEAM_CHAT_GONE);
    }
  });
});

describe("a helper's run that didn't finish", () => {
  /** June, asked by Pip in the team's chat, at work once Pip's own run is over. */
  const asked = (e: ReturnType<typeof homes>, more: Given = {}, chat = e.chat()) => {
    const lead = e.says(chat);
    const june = e.asks(lead, "june", more);
    e.ends(lead, "finished");
    return { chat, june: e.begin("june", june.taskId, june.turnId) };
  };
  const heard = (e: ReturnType<typeof homes>, chat: string) =>
    e
      .messages(chat)
      .filter(({ fromTask }) => fromTask !== undefined)
      .map(said);

  it("#8155: a preview names the bot that answered and leaves an engine notice in the engine’s words", () => {
    const e = homes();
    const { chat, june } = asked(e);
    const task = () =>
      e
        .record()
        .shell()
        .tasks.find(({ id }) => id === chat)!;
    e.ends(june, "failed", LIMIT);
    expect(task().preview).toBe(LIMIT_LINE);
    expect(task().teamPreviewBy).toBeUndefined();
    e.answers(e.begin("pip", chat), "One flat so far");
    expect(task().teamPreviewBy).toEqual({ botId: "pip" });
  });

  it("#4322: tells the lead, who finishes with what it has, and a late answer after a plan's limit comes back", () => {
    const e = homes();
    const { chat, june } = asked(e);
    e.ends(june, "failed", LIMIT);
    const line = { text: LIMIT_LINE, fromBot: "june", fromTask: june.taskId, told: true };
    expect(heard(e, chat)).toEqual([line]);
    e.answers(e.begin("pip", chat), "One flat so far");

    // The limit resets, and June's run is tried again.
    e.commit("turn.retry.schedule", { turnId: june.turnId });
    e.commit("turn.retry", { turnId: june.turnId });
    const retry = e.begin("june", june.taskId);
    expect(retry.turnId).not.toBe(june.turnId);
    e.answers(retry, "Two more flats");
    const answer = { ...line, text: "Two more flats", told: false };
    expect(heard(e, chat)).toEqual([line, answer]);
    // Pip goes on with it.
    expect(e.atWork()).toEqual(["pip"]);
    const exchange = e.record().readers()["task.exchange"]!({ taskId: chat, botId: "june" });
    expect(exchange).toMatchObject({
      value: { messages: [{ text: "Look" }, { text: "Two more flats" }] },
    });
  });

  it("#4322: a retry that stops again tells nothing twice", () => {
    const e = homes();
    const { chat, june } = asked(e);
    e.ends(june, "failed", LIMIT);
    e.commit("turn.retry.schedule", { turnId: june.turnId });
    e.commit("turn.retry", { turnId: june.turnId });
    e.ends(e.begin("june", june.taskId), "failed", LIMIT);
    expect(heard(e, chat)).toHaveLength(1);
  });

  it("#4322: one the person stopped tells the lead nothing, and one that ran too long does", () => {
    const e = homes();
    const one = asked(e);
    e.commit("turn.stop", { turnId: one.june.turnId });
    e.ends(one.june, "stopped");
    expect(heard(e, one.chat)).toEqual([]);
    const two = asked(e);
    e.commit("turn.limit", { turnId: two.june.turnId });
    e.ends(two.june, "stopped");
    expect(heard(e, two.chat)).toMatchObject([{ text: BROKE_LINE, told: true }]);
  });

  it("#4741: a Stop while the time limit ends a run tells the lead nothing", () => {
    const e = homes();
    for (const stop of ["botTeam.stop", "turn.stop"]) {
      const { chat, june } = asked(e);
      e.commit("turn.limit", { turnId: june.turnId });
      e.commit(stop, { taskId: chat, turnId: june.turnId });
      e.ends(june, "stopped");
      expect(heard(e, chat)).toEqual([]);
      expect(e.atWork()).toEqual([]);
      expect(e.turns(june.taskId)[0]).toMatchObject({ status: "stopped", stopReason: null });
    }
  });

  it("#4322: a call that still waits is told by itself; one whose wait ended is told with no run", () => {
    const e = homes();
    const waits = asked(e, { replyBack: false });
    e.ends(waits.june, "failed", BROKE);
    expect(heard(e, waits.chat)).toEqual([]);
    const late = asked(e, { replyBack: false });
    e.commit("handoff.late", { taskId: late.june.taskId });
    e.ends(late.june, "failed", BROKE);
    expect(heard(e, late.chat)).toMatchObject([{ text: BROKE_LINE }]);
    expect(e.atWork()).toEqual([]);
  });

  it("#4741: one that failed as the call's wait ended, before it heard, is told to the lead once", () => {
    const e = homes();
    const waited = asked(e, { replyBack: false });
    e.ends(waited.june, "failed", BROKE);
    expect(heard(e, waited.chat)).toEqual([]);
    e.commit("handoff.late", { taskId: waited.june.taskId });
    e.commit("handoff.late", { taskId: waited.june.taskId });
    const line = { text: BROKE_LINE, fromBot: "june", fromTask: waited.june.taskId, told: true };
    expect(heard(e, waited.chat)).toEqual([line]);
    expect(e.atWork()).toEqual([]);
    // Its program gave the call up while the lead's run went on: the word starts a run there.
    const gaveUp = asked(e, { replyBack: false });
    e.ends(gaveUp.june, "failed", BROKE);
    e.commit("handoff.late", { taskId: gaveUp.june.taskId, back: true });
    expect(heard(e, gaveUp.chat)).toEqual([{ ...line, fromTask: gaveUp.june.taskId }]);
    expect(e.atWork()).toEqual(["pip"]);
  });

  it("#4322: a restart that ends two helpers' runs tells the lead of each", () => {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    const runs = [e.asks(lead, "june"), e.asks(lead, "otto")];
    e.ends(lead, "finished");
    for (const { botId, taskId, turnId } of runs) {
      e.begin(botId, taskId);
      // Its program was given its input: the restart can't run it again.
      e.commit("turn.hand", { turnId, told: [] });
    }
    e.restart();
    expect(heard(e, chat).map(({ text }) => text)).toEqual([
      BROKE_LINE,
      "Otto's run ended before it answered.",
    ]);
    expect(e.atWork()).toEqual(["pip", "pip"]);
  });

  it("#4322: outside a team's chat its run isn't tried again", () => {
    const e = homes();
    const plain = String(e.commit("task.create", { botId: "pip" }).events[0]?.taskId);
    const { june } = asked(e, {}, plain);
    e.ends(june, "failed", LIMIT);
    expect(e.tried("turn.retry.schedule", { turnId: june.turnId }).receipt.error).toBe(
      "Only your own message is tried again.",
    );
  });

  it.each([
    { how: "its plan's limit", why: LIMIT, line: LIMIT_ONLY_LINE },
    { how: "a failure", why: BROKE, line: BROKE_LINE },
  ])(
    "#8785: outside a team's chat the bot that asked hears of $how too, and goes on",
    ({ why, line }) => {
      const e = homes();
      const plain = String(e.commit("task.create", { botId: "pip" }).events[0]?.taskId);
      const { june } = asked(e, {}, plain);
      e.ends(june, "failed", why);
      const told = { text: line, fromBot: "june", fromTask: june.taskId, told: true };
      expect(heard(e, plain)).toEqual([told]);
      // Asked again from there, a run that ends the same way starts Pip no more.
      const again = e.asks(e.begin("pip", plain), "june");
      e.ends(e.begin("pip", plain, e.turns(plain).at(-1)!.id), "finished");
      e.ends(e.begin("june", again.taskId), "failed", why);
      expect(heard(e, plain)).toEqual([told, { ...told, fromTask: again.taskId }]);
      expect(e.atWork()).toEqual([]);
    },
  );

  it("#8785: outside a team's chat a restart that ends the other bot's run is told, and the person's own Stop isn't", () => {
    const e = homes();
    const plain = () => String(e.commit("task.create", { botId: "pip" }).events[0]?.taskId);
    const [cut, stopped] = [plain(), plain()];
    // Its program was given its input: the restart can't run it again.
    e.commit("turn.hand", { turnId: asked(e, {}, cut).june.turnId, told: [] });
    e.commit("turn.stop", { turnId: asked(e, {}, stopped).june.turnId });
    e.restart();
    expect(heard(e, cut)).toMatchObject([{ text: BROKE_LINE, told: true }]);
    expect(heard(e, stopped)).toEqual([]);
    expect(e.atWork()).toEqual(["pip"]);
  });

  it("#8787: Stop in the run a first reply started reaches the bot still to answer, so its reply starts nothing", () => {
    const e = homes();
    const plain = String(e.commit("task.create", { botId: "pip" }).events[0]?.taskId);
    const lead = e.says(plain);
    const [june, otto] = [e.asks(lead, "june"), e.asks(lead, "otto")];
    e.ends(lead, "finished");
    e.answers(e.begin("june", june.taskId), "Three flats");
    const run = e.begin("otto", otto.taskId);
    e.commit("turn.stop", { turnId: e.begin("pip", plain).turnId });
    expect(e.atWork()).toEqual([]);
    e.ends(run, "stopped");
    expect(heard(e, plain)).toMatchObject([{ text: "Three flats" }]);
    expect(e.turns(plain)).toHaveLength(2);
  });

  it("#8787: Stop keeps a reply that waits behind the stopped run for the next one, and starts what else waits", () => {
    const e = homes();
    const plain = String(e.commit("task.create", { botId: "pip" }).events[0]?.taskId);
    const other = e.says(plain);
    const kai = e.asks(other, "kai");
    e.ends(other, "finished");
    const lead = e.says(plain);
    const [june, otto] = [e.asks(lead, "june"), e.asks(lead, "otto")];
    e.ends(lead, "finished");
    e.answers(e.begin("june", june.taskId), "Three flats");
    const run = e.begin("pip", plain);
    e.answers(e.begin("otto", otto.taskId), "Booked");
    e.answers(e.begin("kai", kai.taskId), "It rains");
    e.commit("message.send", { taskId: plain, text: "And the rent?", queue: true });
    e.commit("turn.stop", { turnId: run.turnId });
    e.ends(run, "stopped");
    const waits = e.turns(plain).filter(({ status }) => status === "queued");
    const words = waits.map(
      ({ messageId }) => e.messages(plain).find(({ id }) => id === messageId)?.text,
    );
    expect(words).toEqual(["It rains", "And the rent?"]);
    const late = e.record().view((state) => state.lateReplies(waits[0]!.id));
    expect(late.map(({ text }) => text)).toEqual(["Booked"]);
  });

  it("#8884: Stop of a run that waits again reaches the bot it had asked, so its reply starts nothing", () => {
    const e = homes();
    const plain = String(e.commit("task.create", { botId: "pip" }).events[0]?.taskId);
    for (const [chat, team] of [
      [plain, false],
      [e.chat(), true],
    ] as const) {
      const lead = e.says(chat);
      const june = e.begin("june", e.asks(lead, "june").taskId);
      const otto = e.asks(june, "otto");
      // Its program ended before it was given the message.
      e.commit("turn.requeue", { turnId: lead.turnId });
      expect(e.turns(chat)).toMatchObject([{ status: "queued" }]);
      e.commit("turn.stop", { turnId: lead.turnId });
      expect(e.atWork()).toEqual([]);
      expect(e.turns(chat)).toMatchObject([{ status: "stopped" }]);
      expect(e.turns(otto.taskId)).toEqual([]);
      // In a team's chat its answer can still come, when it was on its way.
      if (team) e.answers(june, "Three flats");
      else e.ends(june, "stopped");
      expect(e.atWork()).toEqual([]);
      expect(e.turns(chat)).toHaveLength(1);
      expect(heard(e, chat).map(({ text }) => text)).toEqual(team ? ["Three flats"] : []);
    }
  });

  it("#8787: Stop reaches a run a reply started in a helper's chat, and one that waits there", () => {
    const e = homes();
    const plain = String(e.commit("task.create", { botId: "pip" }).events[0]?.taskId);
    const lead = e.says(plain);
    const june = e.begin("june", e.asks(lead, "june").taskId);
    const [otto, kai] = [e.asks(june, "otto"), e.asks(june, "kai")];
    e.ends(june, "finished");
    e.answers(e.begin("otto", otto.taskId), "Booked");
    const goesOn = e.begin("june", june.taskId);
    e.answers(e.begin("kai", kai.taskId), "It rains");
    e.commit("turn.stop", { turnId: lead.turnId });
    expect(e.atWork()).toEqual([]);
    for (const each of [lead, goesOn]) e.ends(each, "stopped");
    expect(e.atWork()).toEqual([]);
    expect(e.messages(june.taskId).map(({ text }) => text)).toContain("It rains");
  });

  it("#8787: Stop reaches a helper's retry after its plan's limit, and what that asked", () => {
    const e = homes();
    const chat = e.chat();
    const { june } = asked(e, {}, chat);
    e.ends(june, "failed", LIMIT);
    const lead = e.begin("pip", chat);
    e.commit("turn.retry.schedule", { turnId: june.turnId });
    e.commit("turn.retry", { turnId: june.turnId });
    const retry = e.begin("june", june.taskId);
    e.begin("otto", e.asks(retry, "otto").taskId);
    e.commit("turn.stop", { turnId: lead.turnId });
    expect(e.atWork()).toEqual([]);
    e.ends(lead, "stopped");
    e.ends(retry, "stopped");
    expect(e.atWork()).toEqual([]);
    const { handoffs } = e.turns(chat)[0]!;
    expect(handoffs).toEqual([{ taskId: june.taskId, botId: "june", stop: "stopped" }]);
  });

  it.each(["before", "after"])(
    "#8787: a restart that ends both a helper's run and the run that gave its call up, asked %s it, starts none",
    (order) => {
      const e = homes();
      const plain = String(e.commit("task.create", { botId: "pip" }).events[0]?.taskId);
      const lead = e.says(plain);
      const june = e.begin("june", e.asks(lead, "june", { replyBack: false }).taskId);
      for (const { turnId } of [lead, june]) e.commit("turn.hand", { turnId, told: [] });
      e.commit("handoff.late", { taskId: june.taskId, back: true });
      if (order === "after") {
        // The turns are recovered in the order they were made.
        e.db.exec(`UPDATE turns SET rowid = rowid + 100 WHERE id = '${lead.turnId}'`);
      }
      e.restart();
      expect(heard(e, plain)).toMatchObject([{ text: BROKE_LINE, told: true }]);
      expect(e.atWork()).toEqual([]);
    },
  );

  it("#8786: a reply to a bot that can't run just then waits in its chat for the next run", () => {
    const e = homes();
    const plain = String(e.commit("task.create", { botId: "pip" }).events[0]?.taskId);
    const { june } = asked(e, {}, plain);
    // Moved to a program that needs a model chosen, and none is yet.
    e.db.exec("UPDATE bots SET agent = 'opencode', subscription = 'opencode' WHERE id = 'pip'");
    e.answers(june, "Three flats");
    expect(heard(e, plain)).toMatchObject([{ text: "Three flats", told: false }]);
    expect(e.atWork()).toEqual([]);
  });

  /** Pip asked June and Otto in an ordinary chat, or in `chat`, and all three are at work. */
  const both = (e: ReturnType<typeof homes>, more: Given = {}, chat?: string) => {
    const at = chat ?? String(e.commit("task.create", { botId: "pip" }).events[0]?.taskId);
    const lead = e.says(at);
    const [june, otto] = [e.asks(lead, "june", more), e.asks(lead, "otto", more)];
    for (const { botId, taskId } of [june, otto]) e.begin(botId, taskId);
    return { chat: at, lead, june, otto };
  };
  const words = (e: ReturnType<typeof homes>, chat: string) =>
    heard(e, chat).map(({ text }) => text);
  /** The answers that go with the person's next message in the chat. */
  const withNext = (e: ReturnType<typeof homes>, chat: string) => {
    const { turnId } = e.says(chat, "pip", "And?");
    return e.record().view((state) => state.lateReplies(turnId).map(({ text }) => text));
  };

  it.each([
    { how: "of the run that asked", stop: "lead", over: false },
    { how: "of its own run", stop: "june", over: false },
    { how: "of its own run, asked by one that is over", stop: "june", over: true },
  ] as const)(
    "#8913: a bot that finishes all the same after Stop $how starts nothing, and its answer goes with the next message",
    ({ stop, over }) => {
      const e = homes();
      const { chat, lead, june, otto } = both(e);
      e.commit("turn.stop", { turnId: otto.turnId });
      e.ends(otto, "stopped");
      if (over) e.ends(lead, "finished");
      e.commit("turn.stop", { turnId: (stop === "lead" ? lead : june).turnId });
      e.answers(june, "Two flats");
      if (!over) e.ends(lead, stop === "lead" ? "stopped" : "finished");
      expect(e.atWork()).toEqual([]);
      expect(e.turns(chat)).toHaveLength(1);
      expect(heard(e, chat)).toEqual([
        { text: "Two flats", fromBot: "june", fromTask: june.taskId, told: false },
      ]);
      expect(withNext(e, chat)).toEqual(["Two flats"]);
    },
  );

  it.each(["stopped", "failed"])(
    "#8913: a run that ends %s by itself after Stop tells the bot that asked nothing and starts nothing",
    (status) => {
      const e = homes();
      const { chat, lead, june } = both(e);
      e.ends(lead, "finished");
      e.commit("turn.stop", { turnId: june.turnId });
      e.ends(june, status, status === "failed" ? BROKE : {});
      expect(heard(e, chat)).toEqual([]);
      expect(e.turns(chat)).toHaveLength(1);
    },
  );

  it("#8913: a restart between Stop and the end of the run tells and starts nothing, and an answer from before it still goes with the next message", () => {
    const e = homes();
    const { chat, lead, june, otto } = both(e);
    e.ends(lead, "finished");
    for (const { turnId } of [june, otto]) {
      e.commit("turn.hand", { turnId, told: [] });
      e.commit("turn.stop", { turnId });
    }
    e.answers(june, "Two flats");
    e.restart();
    expect(e.turns(otto.taskId)).toMatchObject([{ status: "stopped" }]);
    expect(e.atWork()).toEqual([]);
    expect(words(e, chat)).toEqual(["Two flats"]);
    expect(withNext(e, chat)).toEqual(["Two flats"]);
  });

  it("#8913: an answer nobody stopped still starts a run, also beside a stopped bot's and after a stopped run in that chat", () => {
    const e = homes();
    const { chat, lead, june, otto } = both(e);
    e.ends(lead, "finished");
    e.commit("turn.stop", { turnId: june.turnId });
    e.answers(june, "Two flats");
    expect(e.atWork()).toEqual(["otto"]);
    e.answers(otto, "Booked");
    expect(e.atWork()).toEqual(["pip"]);
    const run = e.begin("pip", chat);
    // The stopped bot's answer goes with it.
    const late = e.record().view((state) => state.lateReplies(run.turnId));
    expect(late.map(({ text }) => text)).toEqual(["Two flats"]);
    e.commit("turn.stop", { turnId: run.turnId });
    e.ends(run, "stopped");
    const next = both(e, {}, chat);
    e.ends(next.lead, "finished");
    e.answers(next.june, "One more");
    expect(words(e, chat)).toEqual(["Two flats", "Booked", "One more"]);
    expect(e.atWork()).toEqual(["otto", "pip"]);
  });

  it("#8913: Stop on a run that just finished leaves its answer to start a run", () => {
    const e = homes();
    const { chat, lead, june, otto } = both(e);
    e.ends(lead, "finished");
    e.commit("turn.stop", { turnId: otto.turnId });
    e.ends(otto, "stopped");
    e.answers(june, "Two flats");
    e.tried("turn.stop", { turnId: june.turnId });
    expect(words(e, chat)).toEqual(["Two flats"]);
    expect(e.atWork()).toEqual(["pip"]);
  });

  it("#8913: a run the time limit ends that finishes all the same starts a run, and none once the person stops it too", () => {
    const e = homes();
    for (const person of [false, true]) {
      const { chat, june } = asked(e, {}, both(e).chat);
      e.commit("turn.limit", { turnId: june.turnId });
      if (person) e.commit("turn.stop", { turnId: june.turnId });
      const before = e.turns(chat).length;
      e.answers(june, "Two flats");
      expect(words(e, chat)).toEqual(["Two flats"]);
      expect(e.turns(chat)).toHaveLength(before + (person ? 0 : 1));
    }
  });

  it.each(["an ordinary chat", "a team's chat"])(
    "#8913: in %s a call that waits is given a stopped bot's answer itself; one its program gave up on starts nothing",
    (where) => {
      const e = homes();
      const { chat, june, otto } = both(
        e,
        { replyBack: false },
        where === "a team's chat" ? e.chat() : undefined,
      );
      for (const { turnId } of [june, otto]) e.commit("turn.stop", { turnId });
      // Given up before the answer, and after it.
      e.commit("handoff.late", { taskId: otto.taskId, back: true });
      e.answers(june, "Two flats");
      expect(words(e, chat)).toEqual([]);
      const reply = e.record().view((state) => state.messageBotReply(chat, june.taskId));
      expect(reply.map(({ text }) => text)).toEqual(["Two flats"]);
      e.answers(otto, "Booked");
      expect(words(e, chat)).toEqual(["Booked"]);
      for (let i = 0; i < 2; i++) e.commit("handoff.late", { taskId: june.taskId, back: true });
      expect(words(e, chat)).toEqual(["Booked", "Two flats"]);
      expect(e.turns(chat)).toHaveLength(1);
    },
  );

  /** June, asked while paused in the team, so Pip's call was given up; at work since Resume. */
  const resumed = (e: ReturnType<typeof homes>, answering: boolean) => {
    const chat = e.chat();
    const lead = e.says(chat);
    const june = e.asks(lead, "june", { replyBack: false });
    const pause = { teamId: e.teamId, botId: "june" };
    // Asked while answering a reply, its own answer was to start nothing until the pause.
    if (answering) e.commit("handoff.late", { taskId: june.taskId });
    e.commit("botTeam.pause", { ...pause, revision: 1, paused: true });
    e.commit("handoff.late", { taskId: june.taskId, back: true });
    e.ends(lead, "finished");
    e.commit("botTeam.pause", { ...pause, revision: 2, paused: false });
    e.begin("june", june.taskId, june.turnId);
    // Paused again as it runs, which stops nothing.
    e.commit("botTeam.pause", { ...pause, revision: 3, paused: true });
    expect(e.turns(june.taskId)).toMatchObject([
      { status: "running", stopRequested: false, stopReason: null },
    ]);
    return { chat, june };
  };

  it.each([
    { answering: false, stop: undefined },
    { answering: true, stop: undefined },
    { answering: false, stop: "turn.stop" },
    { answering: true, stop: "turn.stop" },
    { answering: false, stop: "botTeam.stop" },
    { answering: true, stop: "botTeam.stop" },
  ])(
    "#8913: a paused helper's answer after Resume starts a run, and none once the person stopped its run (stop: $stop, asked while answering a reply: $answering)",
    ({ answering, stop }) => {
      const e = homes();
      const { chat, june } = resumed(e, answering);
      if (stop === "turn.stop") e.commit(stop, { turnId: june.turnId });
      if (stop === "botTeam.stop") e.commit(stop, { taskId: chat });
      e.answers(june, "Two flats");
      expect(words(e, chat)).toEqual(["Two flats"]);
      expect(e.atWork()).toEqual(stop === undefined ? ["pip"] : []);
      expect(e.turns(chat)).toHaveLength(stop === undefined ? 2 : 1);
      if (stop !== undefined) expect(withNext(e, chat)).toEqual(["Two flats"]);
    },
  );

  it("#8913: deleting a team's chat with a paused helper stops the run it had begun, whose answer starts nothing where it was asked", () => {
    const e = homes();
    const { chat, june } = resumed(e, false);
    const otto = e.begin("otto", e.asks(june, "otto").taskId);
    e.ends(june, "finished");
    e.commit("task.delete", { taskId: chat });
    expect(e.turns(otto.taskId)).toMatchObject([{ stopRequested: true, stopReason: null }]);
    e.answers(otto, "Booked");
    expect(words(e, june.taskId)).toEqual(["Booked"]);
    expect(e.atWork()).toEqual([]);
  });
});

/** A whole engine with the team Homes: each bot's runs play its scripts, in order. */
async function engine(scripts: Record<string, ScriptStep[][]>, route = "lead", leadRole = "") {
  const clock = manualClock();
  clock.advance(RESET);
  /** What each bot's program was given: its session's text, then each turn's. */
  const opened: Record<string, string[]> = {};
  const given: Record<string, { text: string; context: string; history: string }[]> = {};
  /** The bots whose program goes on to its end after a Stop. */
  const deaf = new Set<string>();
  const pauses = {
    sleep: (ms: number) => new Promise<void>((done) => void clock.after(ms, done)),
  };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      const bot = basename(input.cwd);
      (opened[bot] ??= []).push(input.instructions);
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns, clock: pauses }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => {
          (given[bot] ??= []).push({
            text: turn.text,
            context: turn.context ?? "",
            history: turn.history ?? "",
          });
          turns.push(scripts[bot]?.shift() ?? []);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: async () => (deaf.has(bot) ? undefined : session.interruptTurn()),
        respond: (request) => session.respond(request),
        close: () => session.close(),
      };
    },
  };
  const running = await startEngine({
    ...{ home: join(tempDir("engine-team-chat-"), "home"), ownerSecret: SECRET, env: {}, clock },
    agents: new Map([["codex", adapter]]),
  });
  onTestFinished(() => running.close());
  const peer = await owner(running.port);
  const frames: Frame[] = [];
  const until = async (match: (frame: Frame) => boolean): Promise<Frame> => {
    for (;;) {
      const known = frames.find(match);
      if (known !== undefined) return known;
      frames.push(await peer.next());
    }
  };
  let ids = 0;
  const command = async (kind: string, payload: Frame): Promise<string> => {
    const id = `c-${++ids}`;
    peer.send({ t: "command", id, kind, payload });
    const answer = await until((frame) => frame.t === "result" && frame.id === id);
    expect(answer, kind).toMatchObject({ ok: true });
    return (answer.made as string[])[0]!;
  };
  /** The next event that matches in a followed task, one already seen included. */
  const happened = async (kind: string, match: (payload: Frame) => boolean = () => true) => {
    const has = (event: Frame) => event.kind === kind && match(event.payload as Frame);
    const frame = await until(
      (each) => each.t === "task.events" && (each.events as Frame[]).some(has),
    );
    return (frame.events as Frame[]).find(has)!.payload as Frame;
  };
  const follow = (taskId: string) => peer.send({ t: "follow", stream: "task", taskId });
  peer.send({ t: "follow", stream: "shell" });
  const bots: Record<string, string> = {};
  for (const name of ["Pip", "June", ...(scripts.otto ? ["Otto"] : [])]) {
    const botId = (bots[name] = await command("bot.create", {
      ...{ name, job: "", agent: "codex", permissions: "full" },
    }));
    await until(
      (frame) =>
        frame.t === "shell" &&
        (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
    );
  }
  const teamId = await command("botTeam.create", {
    ...{ name: "Homes", goal: "Find a flat.", leadBotId: "pip", route },
    members: [
      { botId: "pip", role: leadRole },
      { botId: "june", role: "Reads the listings" },
      ...(scripts.otto ? [{ botId: "otto", role: "Books visits" }] : []),
    ],
  });
  const chat = await command("botTeam.chat", { teamId });
  follow(chat);
  /** Send to Pip in a followed task and wait for that exact run to finish. */
  const run = async (taskId: string, text: string) => {
    const messageId = await command("message.send", { taskId, text });
    const sent = await happened("message.sent", (each) => each.messageId === messageId);
    await happened("turn.ended", (each) => each.turnId === sent.startsTurn);
    return given.pip!.at(-1)!;
  };
  return { clock, opened, given, deaf, bots, command, happened, follow, until, teamId, chat, run };
}

const ASK_JUNE: ScriptStep = {
  ...{ type: "tool", id: "one", tool: "message_bot" },
  input: { bot: "June", message: "Any flats?" },
};
/** The task of June's that Pip's call started. */
const juneTask = async (e: Awaited<ReturnType<typeof engine>>) => {
  const call = await e.happened("item.changed", (each) => typeof each.startedTaskId === "string");
  const taskId = String(call.startedTaskId);
  e.follow(taskId);
  return taskId;
};

describe("a bot team through the engine", () => {
  it.each(["lead", "open"])(
    "#6460: with route %s the lead gets its own role and the helper gets only its own role",
    async (route) => {
      const role = "Compare the deposits";
      const e = await engine(
        { pip: [[ASK_JUNE], []], june: [[{ type: "say", pieces: ["Two."] }]] },
        route,
        role,
      );
      await e.command("message.send", { taskId: e.chat, text: "Find a place" });
      await e.happened("message.sent", (each) => each.text === "Two.");
      const lead = e.opened.pip![0]!;
      const helper = e.opened.june![0]!;
      expect(helper).toContain(
        [
          'This task is for the bot team "Homes", led by the bot Pip.',
          "The team's goal: Find a flat.",
          "Your part in it: Reads the listings",
        ].join("\n"),
      );
      expect(helper).not.toContain("The other bots on it");
      expect(helper).not.toContain(role);
      expect(JSON.stringify(e.given.june)).not.toContain(role);
      expect(lead).toContain("The team's goal: Find a flat.\nYour part in it: " + role);
      expect(lead.split(role)).toHaveLength(2);
      expect(lead).toContain("- June: Reads the listings");
      expect(lead.includes(OPEN_CHAT_TEXT)).toBe(route === "open");
      expect(JSON.stringify(e.given.pip)).not.toContain(role);
    },
  );

  it.each(["lead", "open"])(
    "#6460: with route %s the next run tells the lead once when its role changes or clears",
    async (route) => {
      const e = await engine({}, route, "Compare the deposits");
      const change = async (revision: number, role: string) => {
        await e.command("botTeam.update", {
          teamId: e.teamId,
          revision,
          members: [
            { botId: "pip", role },
            { botId: "june", role: "Reads the listings" },
          ],
        });
      };
      const next = (text: string) => e.run(e.chat, text);
      await next("Start");
      await change(1, "Check the lease");
      const edited = await next("Again");
      expect(edited.context).toContain("Your part in it: Check the lease");
      expect(JSON.stringify(edited)).not.toContain("Compare the deposits");
      expect((await next("Continue")).context).not.toContain("Check the lease");
      await change(2, "");
      const cleared = await next("And now?");
      expect(cleared.context).toContain("You lead this chat with no additional role.");
      expect(cleared.context).toContain("- June: Reads the listings");
      expect(JSON.stringify(cleared)).not.toMatch(
        /Your part in it|Check the lease|Compare the deposits/u,
      );
      expect((await next("Finish")).context).not.toContain("additional role");
      expect(e.opened.pip).toHaveLength(1);
    },
  );

  it("#6460: the same lead keeps roles separate across teams, a new chat and a solo task", async () => {
    const e = await engine({}, "lead", "Compare the deposits");
    const members = (role: string) => [
      { botId: "pip", role },
      { botId: "june", role: "Check the dates" },
    ];
    const start = async (taskId: string) => {
      if (taskId !== e.chat) e.follow(taskId);
      const turn = await e.run(taskId, "Start");
      return [e.opened.pip!.at(-1), turn.context, turn.history, turn.text].join("\n");
    };
    const teamId = await e.command("botTeam.create", {
      name: "Travel",
      route: "open",
      leadBotId: "pip",
      members: members("Plan the route"),
    });
    const home = await start(e.chat);
    const trip = await start(await e.command("botTeam.chat", { teamId }));
    const solo = await start(await e.command("task.create", { botId: "pip" }));
    await e.command("botTeam.update", {
      teamId,
      revision: 1,
      route: "lead",
      members: members("Check the fares"),
    });
    const changed = await start(await e.command("botTeam.chat", { teamId }));
    await e.command("botTeam.update", { teamId, revision: 2, members: members("") });
    const fresh = await start(await e.command("botTeam.chat", { teamId }));
    expect(home).toContain("Your part in it: Compare the deposits");
    expect(home).not.toContain("Plan the route");
    expect(trip).toContain("Your part in it: Plan the route");
    expect(trip).not.toContain("Compare the deposits");
    expect(trip).toContain(OPEN_CHAT_TEXT);
    expect(solo).not.toMatch(
      /This task is for the bot team|Your part in it|Compare the deposits|Plan the route|Check the dates|Reads the listings/u,
    );
    expect(changed).toContain("Your part in it: Check the fares");
    expect(changed).not.toMatch(/Compare the deposits|Plan the route/u);
    expect(changed).not.toContain(OPEN_CHAT_TEXT);
    expect(fresh).toContain("- June: Check the dates");
    expect(fresh).not.toContain(OPEN_CHAT_TEXT);
    expect(fresh).not.toMatch(
      /Your part in it|Compare the deposits|Plan the route|Check the fares/u,
    );
    expect(e.opened.pip).toHaveLength(5);
  });

  it("#4322: the lead is told the goal and who does what, a helper its own part and who leads, and a change once, at the next run", async () => {
    const e = await engine({ pip: [[ASK_JUNE], []], june: [[{ type: "say", pieces: ["Two."] }]] });
    await e.command("message.send", { taskId: e.chat, text: "Go" });
    await e.happened("message.sent", (each) => each.text === "Two.");
    expect(e.opened.pip?.[0]).toContain(
      [
        'This task is for the bot team "Homes", and you lead it.',
        "The team's goal: Find a flat.",
        "The other bots on it, each with its part. Ask each for its part with message_bot, then answer the person yourself:",
        "- June: Reads the listings",
      ].join("\n"),
    );
    expect(e.opened.june?.[0]).toContain(
      [
        'This task is for the bot team "Homes", led by the bot Pip.',
        "The team's goal: Find a flat.",
        "Your part in it: Reads the listings",
      ].join("\n"),
    );
    expect(e.given.pip?.[0]?.context).not.toContain("bot team");
    const reply = await e.happened("message.sent", (each) => each.text === "Two.");
    await e.happened("turn.ended", (each) => each.turnId === reply.startsTurn);
    const next = async (text: string) => (await e.run(e.chat, text)).context;
    await e.command("botTeam.update", { teamId: e.teamId, revision: 1, goal: "Rent a flat." });
    const told = await next("Again");
    expect(told).toContain("The bot team changed.");
    expect(told).toContain("The team's goal: Rent a flat.");
    expect(await next("Once more")).not.toContain("bot team");
    await e.command("botTeam.remove", { teamId: e.teamId });
    expect(await next("And now")).toContain("This task is no longer for a bot team.");
  });

  it("#6570: a lead and its helper are each told of named files, the Trash and figures as their first session starts", async () => {
    const e = await engine({ pip: [[ASK_JUNE], []], june: [[{ type: "say", pieces: ["Two."] }]] });
    await e.command("message.send", { taskId: e.chat, text: "Go" });
    await e.happened("message.sent", (each) => each.text === "Two.");
    expect(e.opened.pip![0]).toContain("and you lead it.");
    expect(e.opened.june![0]).toContain("led by the bot Pip.");
    for (const words of [NAMED_FILE_TEXT, TRASH_TEXT, FIGURES_TEXT]) {
      expect(e.opened.pip![0]!.split(words)).toHaveLength(2);
      expect(e.opened.june![0]!.split(words)).toHaveLength(2);
    }
  });

  it("#4322: the lead's program is given a helper's unfinished run as Clawtrate's word, then its late answer as the helper's", async () => {
    const resetsAt = new Date(RESET + 60_000).toISOString();
    const e = await engine({
      pip: [[ASK_JUNE]],
      june: [
        [{ type: "end", outcome: "failed", failure: { kind: "usage_limit", resetsAt } }],
        [{ type: "say", pieces: ["Two flats."] }],
      ],
    });
    await e.command("message.send", { taskId: e.chat, text: "Go" });
    const line = await e.happened("message.sent", (each) => each.unfinished !== undefined);
    await e.happened("turn.ended", (each) => each.turnId === line.startsTurn);
    const told = e.given.pip![1]!;
    expect(told.text).toBe(unfinishedTurnText);
    expect(told.context).toContain(unfinishedIntro("June"));
    expect(told.context).toContain("Clawtrate, about the bot June");
    expect(told.context).toContain(LIMIT_LINE);
    const taskId = await juneTask(e);
    const shown = await e.until((frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
    const turnId = String((shown.turns as Frame[])[0]?.id);
    await e.command("turn.retry.schedule", { turnId });
    e.clock.advance(60_000);
    const answer = await e.happened("message.sent", (each) => each.text === "Two flats.");
    await e.happened("turn.ended", (each) => each.turnId === answer.startsTurn);
    const back = e.given.pip![2]!;
    expect(back.text).toBe(replyTurnText);
    expect(back.context).toContain("Two flats.");
  });

  it("#8913: a bot whose program goes on after its Stop gives its answer to the next run of the bot that asked, and starts none", async () => {
    const e = await engine({
      pip: [[ASK_JUNE]],
      june: [
        [
          { type: "pause", ms: 1000 },
          { type: "say", pieces: ["Two flats."] },
        ],
      ],
    });
    e.deaf.add("june");
    const chat = await e.command("task.create", { botId: e.bots.Pip! });
    e.follow(chat);
    await e.run(chat, "Go");
    const taskId = await juneTask(e);
    const shown = await e.until((frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
    await vi.waitFor(() => expect(e.given.june).toHaveLength(1));
    await e.command("turn.stop", { turnId: String((shown.turns as Frame[])[0]?.id) });
    e.clock.advance(1000);
    const answer = await e.happened("message.sent", (each) => each.text === "Two flats.");
    expect(answer.startsTurn).toBeUndefined();
    expect(e.given.pip).toHaveLength(1);
    const next = await e.run(chat, "And?");
    expect(next.text).toBe("And?");
    expect(next.context).toContain("Two flats.");
    expect(e.given.pip).toHaveLength(2);
  });

  it("#4322: Stop ends the run of a helper that waits for an approval, and closes its card", async () => {
    const e = await engine({
      pip: [[ASK_JUNE]],
      june: [
        [
          {
            ...{ type: "ask", id: "r1", kind: "approval", prompt: "Send it?" },
            options: [{ id: "yes", label: "Yes" }],
          },
          { type: "say", pieces: ["Sent."] },
        ],
      ],
    });
    await e.command("message.send", { taskId: e.chat, text: "Go" });
    const taskId = await juneTask(e);
    const waiting = (frame: Frame) =>
      frame.t === "shell" &&
      (frame.tasks as Frame[]).some((each) => each.id === taskId && each.status === "waiting");
    await e.until(waiting);
    await e.command("botTeam.stop", { taskId: e.chat });
    await e.happened("turn.ended", (each) => each.status === "stopped");
    e.follow(taskId);
    const shown = await e.until(
      (frame) =>
        frame.t === "task.snapshot" &&
        frame.taskId === taskId &&
        (frame.turns as Frame[])[0]?.status === "stopped",
    );
    expect(shown.requests).toMatchObject([{ status: "closed" }]);
    expect(e.given.pip).toHaveLength(1);
  });

  it("#4322: a helper asked through the lead is given its brief alone, and in an open chat what was said there ahead of it", async () => {
    const context = async (route: string) => {
      const scripts = {
        pip: [[ASK_JUNE], []],
        june: [[{ type: "say" as const, pieces: ["Two."] }]],
      };
      const e = await engine(scripts, route);
      await e.command("message.send", { taskId: e.chat, text: "Find us a flat" });
      await e.happened("message.sent", (each) => each.text === "Two.");
      expect(e.given.june![0]!.text).toBe(briefTurnText);
      expect(e.opened.pip![0]!.includes(OPEN_CHAT_TEXT)).toBe(route === "open");
      expect(e.opened.june![0]).not.toContain(OPEN_CHAT_TEXT);
      return e.given.june![0]!.context;
    };
    const alone = await context("lead");
    expect(alone.startsWith(`${HISTORY_OPEN}\n\n${briefIntro("Pip")}\n\n[The bot Pip, `)).toBe(
      true,
    );
    expect(alone.split(HISTORY_OPEN)).toHaveLength(2);
    expect(alone).not.toContain("Find us a flat");
    const open = await context("open");
    expect(open.split(HISTORY_OPEN)).toHaveLength(3);
    expect(open).toContain("\n> Find us a flat\n");
    expect(open.indexOf("> Find us a flat")).toBeLessThan(open.indexOf(briefIntro("Pip", true)));
    expect(open).not.toContain("You are not given its conversation.");
  });

  it('#4322: a bot a person writes to with "@" is given the open chat with it, and read_task reads that again in its own task', async () => {
    const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });
    const scripts: Record<string, ScriptStep[][]> = {
      pip: [[say("Hello.")]],
      june: [[say("Two.")]],
    };
    const e = await engine(scripts, "open");
    const send = async (kind: string, payload: Frame) => {
      const messageId = await e.command(kind, { taskId: e.chat, ...payload });
      return e.happened("message.sent", (each) => each.messageId === messageId);
    };
    const first = await send("message.send", { text: "Find us a flat" });
    await e.happened("turn.ended", (each) => each.turnId === first.startsTurn);
    const june = e.bots.June!;
    const handed = await send("task.handTo", { botId: june, text: "Any flats?" });
    await e.happened("message.sent", (each) => each.text === "Two.");
    expect(e.given.june![0]!.text).toBe("Any flats?");
    expect(e.given.june![0]!.context).toContain("\n> Find us a flat\n");
    expect(e.given.june![0]!.context).toContain("\n> Hello.\n");

    const taskId = String((handed.handedTo as Frame).taskId);
    scripts.june!.push([
      { type: "tool", id: "read", tool: "read_task", input: { task_id: taskId }, tell: true },
    ]);
    await send("task.handTo", { botId: june, text: "And now?" });
    const told = await e.happened("message.sent", (each) => String(each.text).includes("left_out"));
    const again = e.given.june![1]!.context;
    expect(again).not.toContain("Find us a flat");
    expect(again).toContain(`task_id ${taskId}: read_task reads it there.`);
    const { messages } = JSON.parse(String(told.text)) as {
      messages: { role: string; text: string }[];
    };
    expect(messages.map(({ role }) => role)).toEqual(["person", "system", "bot"]);
    expect(messages[1]!.text).toContain("> Find us a flat");
  });
});

describe("pausing a helper in one team", () => {
  it("#8111: a pause needs manage, stays on the same team across edits and cannot be lost through a promotion", () => {
    expect(commandScope("botTeam.pause")).toBe("manage");
    const e = homes();
    const teamId = e.teamId;
    const otherId = e.commit("botTeam.create", {
      name: "Visits",
      leadBotId: "pip",
      members: [{ botId: "pip" }, { botId: "june" }],
    }).receipt.made[0]!;
    e.commit("botTeam.pause", { teamId, botId: "june", revision: 1, paused: true });
    e.commit("botTeam.update", {
      teamId,
      revision: 2,
      name: "Listings",
      members: [{ botId: "pip" }, { botId: "june", role: "Read" }, { botId: "otto" }],
    });
    const helper = (id: string) =>
      e
        .record()
        .shell()
        .botTeams?.find((team) => team.id === id)?.members[1];
    expect(helper(teamId)).toMatchObject({ paused: true, role: "Read" });
    expect(helper(otherId)).not.toHaveProperty("paused");
    expect(
      e.tried("botTeam.update", { teamId, revision: 3, leadBotId: "june" }).receipt.status,
    ).toBe("refused");
    expect(e.tried("botTeam.remove", { teamId }).receipt.status).toBe("refused");
  });

  it("#8111: a pause while the agent is being prepared puts the start back until resume", async () => {
    const e = homes();
    const lead = e.says(e.chat());
    const helper = e.asks(lead, "june");
    const pause = { teamId: e.teamId, botId: "june", revision: 1, paused: true };
    const prepared = Promise.withResolvers<void>();
    let first = true;
    let starts = 0;
    const worker = e.record().startWorker({
      handlers: {
        "turn.start": async ({ taskId }, _rest, deferIfPaused) => {
          if (taskId !== helper.taskId) return undefined;
          if (first) {
            first = false;
            e.commit("botTeam.pause", pause);
            prepared.resolve();
          }
          deferIfPaused?.();
          starts++;
          return undefined;
        },
      },
    });
    try {
      await prepared.promise;
      expect(starts).toBe(0);
      e.commit("botTeam.pause", { ...pause, paused: false, revision: 2 });
      await worker.drain();
      expect(starts).toBe(1);
    } finally {
      await worker.stop();
    }
  });

  it("#8111: queued team work stays put across restart while other bots and the helper's own chat run", async () => {
    const e = homes();
    const lead = e.says(e.chat());
    const held = e.asks(lead, "june");
    const other = e.asks(lead, "otto");
    e.ends(lead, "finished");
    const pause = { teamId: e.teamId, botId: "june", revision: 1, paused: true };
    e.commit("botTeam.pause", pause);
    e.restart();
    const solo = e.commit("task.create", { botId: "june", title: "Solo" }).receipt.made[0]!;
    e.commit("message.send", { taskId: solo, text: "Hello" });
    const started: string[] = [];
    const worker = e.record().startWorker({
      handlers: {
        "turn.start": async ({ taskId }) => {
          started.push(taskId!);
          return undefined;
        },
      },
    });
    try {
      await vi.waitFor(() => expect(started).toContain(solo));
      expect(started).toContain(other.taskId);
      expect(started).not.toContain(held.taskId);
      expect(e.turns(held.taskId)[0]?.status).toBe("queued");
      e.commit("botTeam.pause", { ...pause, revision: 2, paused: false });
      await worker.drain();
      expect(started.filter((id) => id === held.taskId)).toHaveLength(1);
    } finally {
      await worker.stop();
    }
  });

  it("#8111: only a current helper can be paused and a running helper can finish", () => {
    const e = homes();
    const lead = e.says(e.chat());
    const run = e.asks(lead, "june");
    e.begin("june", run.taskId);
    const pause = { teamId: e.teamId, botId: "june", revision: 1, paused: true };
    for (const botId of ["pip", "kai"])
      expect(e.tried("botTeam.pause", { ...pause, botId }).receipt.status).toBe("refused");
    e.commit("botTeam.pause", pause);
    expect(e.tried("botTeam.pause", pause).receipt.error).toBe(BOT_TEAM_CHANGED);
    e.answers(run, "Found one.");
    expect(e.messages(lead.taskId).at(-1)?.text).toBe("Found one.");
    const next = e.asks(lead, "june");
    e.commit("botTeam.stop", { taskId: lead.taskId });
    e.commit("botTeam.pause", { ...pause, revision: 2, paused: false });
    expect(e.atWork()).not.toContain(next.botId);
  });

  it("#8111: the lead knows who is paused, carries on without waiting and gets one reply on resume", async () => {
    const e = await engine({
      pip: [
        [
          {
            type: "tool",
            id: "ask",
            tool: "message_bot",
            tell: true,
            input: { bot: "June", message: "Any flats?", wait: true },
          },
          { type: "say", pieces: ["Continuing."] },
        ],
        [],
      ],
      june: [[{ type: "say", pieces: ["Two flats."] }]],
    });
    const pause = { teamId: e.teamId, botId: "june", revision: 1, paused: true };
    await e.command("botTeam.pause", pause);
    await e.run(e.chat, "Find a flat");
    expect(e.opened.pip![0]).toContain("June (paused");
    const notice = await e.happened("bot.message", (each) => each.status === "whole");
    expect(notice.text).toContain("June is paused on this team.");
    expect(notice.text).toContain("Continue without waiting.");
    expect(e.given.june).toBeUndefined();
    await e.command("botTeam.pause", { ...pause, revision: 2, paused: false });
    const reply = await e.happened("message.sent", (each) => each.text === "Two flats.");
    await e.happened("turn.ended", (each) => each.turnId === reply.startsTurn);
    expect(e.given.june).toHaveLength(1);
    expect(e.given.pip![1]?.context).toContain("The bot team changed.");
    expect(e.given.pip![1]?.context).not.toContain("June (paused");
  });
});

describe("a paused helper's waiting work", () => {
  function waiting() {
    const e = homes();
    const chat = e.chat();
    const lead = e.says(chat);
    const held = e.asks(lead, "june");
    e.ends(lead, "finished");
    e.commit("botTeam.pause", { teamId: e.teamId, botId: "june", revision: 1, paused: true });
    return { e, chat, held };
  }

  function remove(e: ReturnType<typeof homes>, chat: string, what: string) {
    if (what === "chat") e.commit("task.delete", { taskId: chat });
    else {
      e.db.prepare("UPDATE bots SET status = 'removed' WHERE id = 'pip'").run();
      e.commit("bot.settle", { botId: "pip", work: "purge", ok: true });
    }
  }

  it.each(["chat", "lead"])(
    "#8111: deleting the %s leaves ordinary helper work alone when the team has no hold",
    (what) => {
      const e = homes();
      const chat = e.chat();
      const lead = e.says(chat);
      const queued = e.asks(lead, "june");
      const active = e.begin("otto", e.asks(lead, "otto").taskId);
      e.ends(lead, "finished");
      remove(e, chat, what);
      expect(e.turns(queued.taskId)[0]?.status).toBe("queued");
      expect(e.turns(active.taskId)[0]?.stopRequested).toBe(false);
    },
  );

  it.each(["chat", "lead"])(
    "#8111: deleting the %s stops a running helper from starting another, leaving its own chat alone",
    (what) => {
      const e = homes();
      const chat = e.chat();
      const lead = e.says(chat);
      const june = e.begin("june", e.asks(lead, "june").taskId);
      const own = e.says(e.commit("task.create", { botId: "june" }).receipt.made[0]!, "june");
      e.ends(lead, "finished");
      e.commit("botTeam.pause", { teamId: e.teamId, botId: "otto", revision: 1, paused: true });
      remove(e, chat, what);
      expect(e.tried("task.start", e.asking(june, "otto")).receipt.status).toBe("refused");
      expect(e.turns(june.taskId)[0]?.stopRequested).toBe(true);
      expect(e.turns(own.taskId)[0]?.stopRequested).toBe(false);
    },
  );

  it.each(["chat", "lead"])(
    "#8111: deleting the %s cancels a paused request before its team is forgotten",
    (what) => {
      const { e, chat, held } = waiting();
      remove(e, chat, what);
      e.restart();
      expect(e.atWork()).toEqual([]);
      expect(e.turns(held.taskId)).toEqual([]);
    },
  );

  it.each(["chat", "lead"])(
    "#8111: deleting the %s ends as stopped a helper's run that waits to go again, keeps its request, and answers nobody",
    (what) => {
      const e = homes();
      const chat = e.chat();
      const lead = e.says(chat);
      const june = e.begin("june", e.asks(lead, "june").taskId);
      const otto = e.begin("otto", e.asks(june, "otto", { text: "Book it" }).taskId);
      e.ends(lead, "finished");
      // Its program ended before it was given anything.
      e.commit("turn.requeue", { turnId: otto.turnId });
      e.commit("botTeam.pause", { teamId: e.teamId, botId: "otto", revision: 1, paused: true });
      remove(e, chat, what);
      const isStopped = () => {
        expect(e.turns(otto.taskId)).toMatchObject([
          { id: otto.turnId, status: "stopped", stopRequested: true, stopReason: null },
        ]);
        expect(e.messages(otto.taskId).map(({ text }) => text)).toEqual(["Book it"]);
        expect(e.turns(june.taskId).map(({ id }) => id)).toEqual([june.turnId]);
      };
      isStopped();
      expect(e.turns(june.taskId)[0]?.handoffs).toMatchObject([{ stop: "stopped" }]);
      e.restart();
      isStopped();
      expect(e.atWork()).toEqual([]);
    },
  );

  it("#8111: an update can restart with a paused request but waits for work on another task", () => {
    const { e, held } = waiting();
    const record = e.record();
    expect(record.turnsRunning()).toBe(false);
    expect(record.shell().tasks.find((task) => task.id === held.taskId)).toMatchObject({
      teamHeld: true,
    });
    e.commit("message.send", { taskId: held.taskId, text: "And the garden?" });
    expect(record.turnsRunning()).toBe(false);
    const solo = e.commit("task.create", { botId: "june", title: "Solo" }).receipt.made[0]!;
    e.commit("message.send", { taskId: solo, text: "Hello" });
    expect(record.turnsRunning()).toBe(true);
    expect(record.turnsRunning(e.turns(solo)[0]!.id)).toBe(false);
    e.commit("botTeam.pause", { teamId: e.teamId, botId: "june", revision: 2, paused: false });
    expect(record.turnsRunning(e.turns(solo)[0]!.id)).toBe(true);
    expect(record.shell().tasks.find((task) => task.id === held.taskId)).not.toHaveProperty(
      "teamHeld",
    );
  });

  it("#8111: a paused helper asked while answering another helper's reply sends one answer back on resume", async () => {
    const e = await engine({
      pip: [
        [
          {
            type: "tool",
            id: "first",
            tool: "message_bot",
            input: { bot: "Otto", message: "When?" },
          },
        ],
        [ASK_JUNE, { type: "say", pieces: ["I'll carry on."] }],
        [],
      ],
      otto: [[{ type: "say", pieces: ["Tuesday."] }]],
      june: [[{ type: "say", pieces: ["Two flats."] }]],
    });
    const pause = { teamId: e.teamId, botId: "june", revision: 1, paused: true };
    await e.command("botTeam.pause", pause);
    await e.run(e.chat, "Visit");
    const first = await e.happened("message.sent", (each) => each.text === "Tuesday.");
    await e.happened("turn.ended", (each) => each.turnId === first.startsTurn);
    expect(e.given.june).toBeUndefined();
    await e.command("botTeam.pause", { ...pause, revision: 2, paused: false });
    const reply = await e.happened("message.sent", (each) => each.text === "Two flats.");
    await e.happened("turn.ended", (each) => each.turnId === reply.startsTurn);
    expect(e.given.pip).toHaveLength(3);
    expect(e.given.june).toHaveLength(1);
  });
});

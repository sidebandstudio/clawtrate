// A bot team a bot proposes (`propose_bot_team`, #4322): the card's line changes no team, a person's
// save answers it once, in the write that makes or changes the team, and only a run the person's own
// message began can write one. Against the record, each command committed as the tools commit it.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  BOT_TEAM_PROPOSAL_ANSWERED,
  BOT_TEAM_PROPOSAL_EARLIER,
  BOT_TEAM_PROPOSAL_OLD,
  BOT_TEAM_PROPOSAL_REFUSED,
  botTeamProposalLost,
} from "../src/bots/team-proposal.ts";
import {
  BOT_TEAM_GONE,
  BOT_TEAM_NAME_TAKEN,
  BOT_TEAM_PROPOSE_NOT_ASKED,
  BOT_TEAM_PROPOSE_NOT_HERE,
  BOT_TEAM_PROPOSE_OLD,
  BOT_TEAM_PROPOSE_SAME,
  BOT_TEAM_TOO_FEW,
} from "../src/bots/teams.ts";
import { botEffectHandlers, ENGINE_PROTOCOL } from "../src/index.ts";
import { listBotTeams, proposeBotTeam } from "../src/tools/bot-teams.ts";
import { MAX_TOOL_RESULT_CHARS } from "../src/tools/limits.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import type { Message, TaskLine } from "../src/wire/frames.ts";
import { commandScope } from "../src/wire/scopes.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, serve, type Frame } from "./socket.ts";

type Given = Record<string, unknown>;
type Proposed = Extract<TaskLine, { kind: "bot-team-proposed" }>;
type At = { botId: string; taskId: string; turnId: string };

const role = (botId: string, does = "") => ({ botId, role: does });
/** Homes as Pip proposes it, before anything is kept. */
const HOMES = {
  name: "Homes",
  goal: "Find a flat.",
  example: "Look at Elm Street.",
  leadBotId: "pip",
  members: [role("pip", "Plans the week"), role("june", "Reads the listings")],
};

/** A record with the ready bots Pip, June, Otto and Kai. */
function setUp() {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.exec("DELETE FROM bots");
  for (const name of ["Pip", "June", "Otto", "Kai"]) {
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready', 'codex')`,
    ).run(name.toLowerCase(), name);
  }
  let at = 1_000;
  const tried = (kind: string, payload: Given, id: string = randomUUID()) =>
    record.commit({ id, kind, payload, at: ++at });
  const ok = (kind: string, payload: Given, id?: string) => {
    const result = tried(kind, payload, id);
    expect(result.receipt.error, kind).toBeNull();
    return result;
  };
  const refused = (kind: string, payload: Given) => {
    const { receipt, events } = tried(kind, payload);
    expect(receipt.status, kind).toBe("refused");
    expect(events).toEqual([]);
    return receipt.error;
  };
  const teams = () => record.view((state) => state.botTeams());
  /** The task's newest turn, begun. */
  const begin = (botId: string, taskId: string): At => {
    const turnId = record.snapshot(taskId).turns.at(-1)!.id;
    ok("turn.begin", { turnId, canSteer: true, subscriptionId: "codex" });
    return { botId, taskId, turnId };
  };
  const chatOf = (botId: string) => String(ok("task.create", { botId }).events[0]?.taskId);
  /** A chat of `botId` the person wrote in, its run at work. */
  const asked = (botId = "pip", taskId = chatOf(botId)): At => {
    ok("message.send", { taskId, text: "Set up a bot team" });
    return begin(botId, taskId);
  };
  const cards = (taskId: string) =>
    record
      .view((state) => state.messages(taskId))
      .filter(
        (each): each is Message & { line: Proposed } => each.line?.kind === "bot-team-proposed",
      );
  const card = (taskId: string, nth = -1) => cards(taskId).at(nth)!;
  /** What a save sends to say which card it was reviewed on. */
  const press = (taskId: string, nth = -1) => {
    const { id, line } = card(taskId, nth);
    return { messageId: id, proposalId: line.proposalId };
  };
  /** A card proposing Homes in a new chat of Pip's; the chat's run. */
  const proposed = (more: Given = {}) => {
    const run = asked();
    ok("botTeam.propose", { ...run, ...HOMES, ...more });
    return run;
  };
  return {
    ...{ path, record, db, tried, ok, refused, teams, begin, chatOf, asked, cards, card, press },
    proposed,
  };
}

describe("a bot team a bot proposes", () => {
  it("#4322: a proposal changes nothing: it is a line in the chat, with every field, and no team", () => {
    const s = setUp();
    const run = s.asked();
    const { events, receipt } = s.ok("botTeam.propose", { ...run, ...HOMES });
    expect(events.map(({ kind }) => kind)).toEqual(["message.sent"]);
    const line = s.card(run.taskId);
    expect(line).toMatchObject({
      role: "system",
      text: "Proposed a bot team: Homes. Pip leads June. Nothing changes until a person saves it.",
      line: {
        kind: "bot-team-proposed",
        botId: "pip",
        proposalId: receipt.made[0],
        teamId: null,
        revision: null,
        team: {
          ...HOMES,
          members: [
            { ...role("pip", "Plans the week"), name: "Pip" },
            { ...role("june", "Reads the listings"), name: "June" },
          ],
        },
        receipt: null,
      },
    });
    expect(s.teams()).toEqual([]);
  });

  it("#4322: a proposed change keeps what it leaves out, and the team stays as it was", () => {
    const s = setUp();
    const teamId = s.ok("botTeam.create", HOMES).receipt.made[0]!;
    const before = s.teams();
    const run = s.asked();
    s.ok("botTeam.propose", { ...run, teamId, revision: 1, leadBotId: "june" });
    expect(s.card(run.taskId).line).toMatchObject({
      ...{ teamId, revision: 1 },
      team: { name: "Homes", goal: "Find a flat.", leadBotId: "june" },
    });
    expect(s.teams()).toEqual(before);
    expect(s.refused("botTeam.propose", { ...run, teamId, revision: 1 })).toBe(
      BOT_TEAM_PROPOSE_SAME,
    );
  });

  it("#4322: a proposal is held to a team's own rules", () => {
    const s = setUp();
    const run = s.asked();
    const propose = (more: Given) => s.refused("botTeam.propose", { ...run, ...HOMES, ...more });
    expect(propose({ members: [role("pip", "Alone")] })).toBe(BOT_TEAM_TOO_FEW);
    expect(propose({ teamId: "none", revision: 1 })).toBe(BOT_TEAM_GONE);
    s.ok("botTeam.create", HOMES);
    expect(propose({})).toBe(BOT_TEAM_NAME_TAKEN);
    expect(s.cards(run.taskId)).toEqual([]);
  });

  it("#4322: a proposal keeps nothing a screen doesn't show in its goal and example", () => {
    const s = setUp();
    const tags = [..."buy it"].map((c) => String.fromCodePoint(0xe0000 + c.codePointAt(0)!));
    const run = s.proposed({
      goal: `Find\u200b a\u202e flat.\u3164`,
      example: `Look at 👩‍💻 ❤️ Elm Street.${tags.join("")}\u200d\ufe0f`,
    });
    const { team } = s.card(run.taskId).line;
    expect([team.goal, team.example]).toEqual(["Find a flat.", "Look at 👩‍💻 ❤️ Elm Street."]);
  });

  it("#4322: a bot in a routine's run or one another bot asked can't propose", () => {
    const s = setUp();
    // The routine's run, in a chat the person began.
    const taskId = s.chatOf("pip");
    s.ok("checkin.create", {
      ...{ botId: "pip", taskId, name: "Morning", text: "Look at the week." },
      ...{ schedule: { kind: "every", ms: 86_400_000, anchor: 1_000 }, target: "one-task" },
      // Of the routines, a brief's runs come to the person's own chat.
      ...{ purpose: "brief", reads: [{ kind: "tasks" }], deliver: { chat: true, phone: false } },
    });
    const routine = s.db.prepare("SELECT id FROM check_ins").get()!;
    s.ok("checkin.run", { checkInId: String(routine.id) });
    const ran = s.record.snapshot(taskId).turns;
    expect(ran).toHaveLength(1);
    const routines = s.begin("pip", taskId);
    expect(s.refused("botTeam.propose", { ...routines, ...HOMES })).toBe(
      BOT_TEAM_PROPOSE_NOT_ASKED,
    );
    // Another bot's request, in a task it started.
    const from = s.asked("june");
    const started = s.ok("task.start", {
      ...{ botId: "otto", text: "Set up a bot team" },
      startedBy: { ...from, tool: "message_bot" },
    });
    const theirs = s.begin("otto", String(started.events[0]?.taskId));
    expect(s.refused("botTeam.propose", { ...theirs, ...HOMES })).toBe(BOT_TEAM_PROPOSE_NOT_HERE);
    expect([taskId, theirs.taskId].flatMap(s.cards)).toEqual([]);
  });

  it("#4322: a bot in a routine's run proposes once the person's message joined it", () => {
    const s = setUp();
    const taskId = s.chatOf("pip");
    s.ok("checkin.create", {
      ...{ botId: "pip", taskId, name: "Morning", text: "Look at the week." },
      ...{ schedule: { kind: "every", ms: 86_400_000, anchor: 1_000 }, target: "one-task" },
      ...{ purpose: "brief", reads: [{ kind: "tasks" }], deliver: { chat: true, phone: false } },
    });
    const routine = s.db.prepare("SELECT id FROM check_ins").get()!;
    s.ok("checkin.run", { checkInId: String(routine.id) });
    const run = s.begin("pip", taskId);
    s.ok("message.send", { taskId, text: "Set up a bot team" });
    const { id, status } = s.record.view((state) => state.messages(taskId)).at(-1)!;
    expect(status).toBe("steered");
    // Not before the bot was given it.
    expect(s.refused("botTeam.propose", { ...run, ...HOMES })).toBe(BOT_TEAM_PROPOSE_NOT_ASKED);
    s.ok("message.hand", { messageId: id });
    s.ok("botTeam.propose", { ...run, ...HOMES });
    expect(s.cards(taskId)).toHaveLength(1);
  });

  it("#4322: a bot can't propose with no run at work, in one being stopped, in another bot's chat or an archived one", () => {
    const s = setUp();
    const run = s.asked();
    const propose = (more: Given) => s.refused("botTeam.propose", { ...run, ...HOMES, ...more });
    expect(propose({ botId: "june" })).toBe(BOT_TEAM_PROPOSE_NOT_HERE);
    expect(propose({ taskId: "none" })).toBe(BOT_TEAM_PROPOSE_NOT_HERE);
    expect(propose({ turnId: "none" })).toBe(BOT_TEAM_PROPOSE_NOT_ASKED);
    s.ok("turn.stop", { turnId: run.turnId });
    expect(propose({})).toBe(BOT_TEAM_PROPOSE_NOT_ASKED);
    s.ok("turn.end", { turnId: run.turnId, status: "stopped" });
    expect(propose({})).toBe(BOT_TEAM_PROPOSE_NOT_ASKED);
    s.db.prepare("UPDATE tasks SET archived_at = 1 WHERE id = ?").run(run.taskId);
    expect(propose({})).toBe(BOT_TEAM_PROPOSE_NOT_HERE);
  });
});

describe("a save of a proposed bot team", () => {
  it("#4322: keeps what the person left in it, and says so on the card in the same write", () => {
    const s = setUp();
    const { taskId } = s.proposed();
    const saved = s.ok("botTeam.create", {
      ...{ ...HOMES, name: "Flats", goal: "Rent one.", leadBotId: "june" },
      members: [role("june", "Reads"), role("otto", "Books visits")],
      proposal: s.press(taskId),
    });
    expect(saved.events.map(({ kind }) => kind)).toEqual([
      "botTeam.created",
      "botTeam.proposal.receipt",
    ]);
    const teamId = saved.receipt.made[0]!;
    expect(s.teams()).toMatchObject([
      { id: teamId, name: "Flats", goal: "Rent one.", leadBotId: "june" },
    ]);
    // The card keeps what was proposed, and what came of it.
    expect(s.card(taskId).line).toMatchObject({
      team: { name: "Homes", leadBotId: "pip" },
      receipt: { did: "created", teamId, name: "Flats" },
    });
  });

  it("#4322: a second press, and a press on another card, never makes two teams", () => {
    const s = setUp();
    const run = s.proposed();
    s.ok("botTeam.propose", { ...run, ...HOMES, name: "Flats" });
    const save = (nth: number, name: string) => ({
      ...{ ...HOMES, name },
      proposal: s.press(run.taskId, nth),
    });
    // The first card gave way to the second.
    expect(s.refused("botTeam.create", save(0, "Homes"))).toBe(BOT_TEAM_PROPOSAL_EARLIER);
    s.ok("botTeam.create", save(1, "Flats"), "press");
    // The same command again is answered from its first write; another press is refused.
    expect(s.tried("botTeam.create", save(1, "Flats"), "press").committed).toBe(false);
    expect(s.refused("botTeam.create", save(1, "Flats 2"))).toBe(BOT_TEAM_PROPOSAL_ANSWERED);
    expect(s.refused("botTeam.create", save(0, "Homes"))).toBe(BOT_TEAM_PROPOSAL_EARLIER);
    expect(s.teams().map(({ name }) => name)).toEqual(["Flats"]);
    expect(s.card(run.taskId, 0).line.receipt).toBeNull();
  });

  it("#4322: a proposal made from an older revision is refused, by the bot's call and by the save", () => {
    const s = setUp();
    const teamId = s.ok("botTeam.create", HOMES).receipt.made[0]!;
    const run = s.asked();
    const change = { teamId, revision: 1, goal: "Rent one." };
    s.ok("botTeam.propose", { ...run, ...change });
    s.ok("botTeam.update", { teamId, revision: 1, name: "Flats" });
    expect(s.refused("botTeam.propose", { ...run, ...change })).toBe(BOT_TEAM_PROPOSE_OLD);
    // Refused whichever revision the save names: what was reviewed was the older team.
    for (const revision of [1, 2]) {
      const save = { ...change, revision, proposal: s.press(run.taskId) };
      expect(s.refused("botTeam.update", save)).toBe(BOT_TEAM_PROPOSAL_OLD);
    }
    expect(s.teams()).toMatchObject([{ name: "Flats", goal: "Find a flat.", revision: 2 }]);
    // Read again, it is proposed and saved.
    s.ok("botTeam.propose", { ...run, ...change, revision: 2 });
    s.ok("botTeam.update", { ...change, revision: 2, proposal: s.press(run.taskId) });
    expect(s.teams()).toMatchObject([{ name: "Flats", goal: "Rent one.", revision: 3 }]);
    expect(s.card(run.taskId).line.receipt).toEqual({ did: "changed", teamId, name: "Flats" });
  });

  it("#4322: a removed bot in a proposal has the save refused, naming it", () => {
    const s = setUp();
    const { taskId } = s.proposed({ members: [role("pip"), role("june"), role("otto")] });
    s.db.exec("UPDATE bots SET status = 'removed' WHERE id = 'otto'");
    const save = { ...HOMES, proposal: s.press(taskId) };
    const all = { ...save, members: [role("pip"), role("june"), role("otto")] };
    expect(s.refused("botTeam.create", all)).toBe(botTeamProposalLost("Otto"));
    expect(s.teams()).toEqual([]);
    expect(s.card(taskId).line.receipt).toBeNull();
    // The person took it out: it no longer counts.
    s.ok("botTeam.create", save);
    expect(s.teams()).toMatchObject([{ name: "Homes" }]);
  });

  it("#4322: a proposal that isn't one for this team is refused, and nothing is written", () => {
    const s = setUp();
    const { taskId } = s.proposed();
    const teamId = s.ok("botTeam.create", { ...HOMES, name: "Other" }).receipt.made[0]!;
    const said = s.record.view((state) => state.messages(taskId))[0]!;
    const press = s.press(taskId);
    for (const proposal of [
      null,
      "card",
      { ...press, proposalId: "another" },
      { messageId: said.id, proposalId: press.proposalId },
    ]) {
      expect(s.refused("botTeam.create", { ...HOMES, proposal })).toBe(BOT_TEAM_PROPOSAL_REFUSED);
    }
    // A new team's card can't change a team there is.
    const change = { teamId, revision: 1, goal: "Rent one.", proposal: press };
    expect(s.refused("botTeam.update", change)).toBe(BOT_TEAM_PROPOSAL_REFUSED);
    expect(s.teams()).toMatchObject([{ name: "Other", revision: 1 }]);
    expect(s.card(taskId).line.receipt).toBeNull();
  });

  it("#4322: a Member can neither save a proposal nor propose over the connection", async () => {
    const s = setUp();
    const { taskId } = s.proposed();
    addPerson(s.db);
    const token = addDevice(s.record, s.db, "sam", ["read", "operate"]);
    const { port } = await serve(s.record);
    const member = await connect(port);
    member.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    expect(await member.next()).toMatchObject({ t: "welcome", botTeams: { proposals: true } });
    const answer = async (kind: string, payload: Given): Promise<Frame> => {
      member.send({ t: "command", id: kind, kind, payload });
      for (;;) {
        const frame = await member.next();
        if (frame.id === kind) return frame;
      }
    };
    const save = { ...HOMES, proposal: s.press(taskId) };
    expect(await answer("botTeam.create", save)).toMatchObject({ ok: false });
    // The tool's own command is no app's, whatever it may do.
    expect(commandScope("botTeam.propose")).toBeUndefined();
    expect(await answer("botTeam.propose", { ...HOMES })).toMatchObject({ ok: false });
    expect(s.teams()).toEqual([]);
    expect(s.card(taskId).line.receipt).toBeNull();
  });
});

describe("what a bot reads and says to propose a bot team", () => {
  /** A call of `tool` in the run, as the endpoint makes it. */
  const context = (s: ReturnType<typeof setUp>, run: At, botsRoot = tempDir("bot-team-tools-")) => {
    const started = { count: 0 };
    return {
      ...run,
      ...{ record: s.record, botsRoot },
      startedThisTurn: () => started,
      commit: (kind: string, payload: Given, id?: string) => s.tried(kind, payload, id),
    } as unknown as ToolContext;
  };

  it("#4322: list_bot_teams names every bot there is, why one can't join or be led, and the teams", async () => {
    const s = setUp();
    const teamId = s.ok("botTeam.create", {
      ...HOMES,
      members: [role("pip", "Plans the week"), role("june", "Reads"), role("kai", "Helps")],
    }).receipt.made[0]!;
    s.db.exec("UPDATE bots SET status = 'removed' WHERE id = 'kai'");
    s.db.exec("UPDATE bots SET closed_to_json = '[\"june\"]' WHERE id = 'otto'");
    const botsRoot = tempDir("bot-team-tools-");
    const worker = s.record.startWorker({ handlers: botEffectHandlers(s.record, botsRoot) });
    const job = "\nReads what is to let.\nNever writes.";
    s.ok("bot.create", { name: "Rex", job, agent: "codex" });
    await worker.drain();
    const run = s.asked();
    const said = JSON.parse(String(await listBotTeams.run({}, context(s, run, botsRoot))));
    expect(said).toEqual({
      bots: [
        { id: "june", name: "June" },
        { id: "otto", name: "Otto", refuses_messages_from: ["june"] },
        { id: "pip", name: "Pip", you: true },
        { id: "rex", name: "Rex", job: "Reads what is to let." },
      ],
      teams: [
        {
          ...{ id: teamId, name: "Homes", goal: "Find a flat.", example: "Look at Elm Street." },
          ...{ lead: "Pip", revision: 1 },
          bots: [
            { id: "pip", name: "Pip", role: "Plans the week" },
            { id: "june", name: "June", role: "Reads" },
            { id: "kai", name: "Kai", role: "Helps", removed: true },
          ],
        },
      ],
    });
  });

  it("#4322: list_bot_teams names the teams alone when they are too long, and gives one by its id", async () => {
    const s = setUp();
    const long = { goal: "g".repeat(300), example: "e".repeat(300) };
    const all = Array.from(
      { length: 100 },
      (_, n) => s.ok("botTeam.create", { ...HOMES, ...long, name: `Team ${n}` }).receipt.made[0]!,
    );
    const run = s.asked();
    const read = async (input: { team?: string }) => {
      const said = String(await listBotTeams.run(input, context(s, run)));
      expect(said.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_CHARS);
      return JSON.parse(said) as { bots: unknown[]; teams: Given[]; note?: string };
    };
    const listed = await read({});
    expect(listed.bots).toHaveLength(4);
    expect(listed.teams).toHaveLength(100);
    expect(listed.teams[7]).toEqual({ id: all[7], name: "Team 7", revision: 1 });
    expect(listed.note).toContain("Call list_bot_teams with a team's id");
    const one = await read({ team: all[99]! });
    expect(one.teams).toEqual([expect.objectContaining({ id: all[99], ...long, lead: "Pip" })]);
    expect(one.note).toBeUndefined();
    await expect(read({ team: "none" })).rejects.toThrow(BOT_TEAM_GONE);
  });

  it("#4322: propose_bot_team takes bots by name, refuses one there isn't, and saves nothing", async () => {
    const s = setUp();
    const run = s.asked();
    const input = {
      ...{ name: "Homes", goal: "Find a flat.", lead: "June" },
      bots: [
        { bot: "pip", role: "Plans the week" },
        { bot: "June", role: "Reads the listings" },
      ],
    };
    const call = async (given: Given) => proposeBotTeam.run(given, context(s, run));
    await expect(call({ ...input, lead: "Rover" })).rejects.toThrow(
      "No bot is named Rover. Call list_bot_teams for the bots.",
    );
    expect(s.cards(run.taskId)).toEqual([]);
    expect(await call(input)).toMatch(/^The card is in this chat\. Nothing is saved/u);
    expect(s.card(run.taskId).line.team).toMatchObject({ leadBotId: "june", example: null });
    expect(s.teams()).toEqual([]);
  });
});

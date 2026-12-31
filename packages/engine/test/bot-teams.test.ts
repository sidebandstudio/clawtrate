// The record of the bot teams (`bots/teams.ts`): what a team keeps and refuses, what becomes of it
// when one of its bots changes, and that a bot is given nothing by joining one.
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  BOT_TEAM_CHANGED,
  BOT_TEAM_EXAMPLE_REFUSED,
  BOT_TEAM_GOAL_REFUSED,
  BOT_TEAM_GONE,
  BOT_TEAM_KEEP_MS,
  BOT_TEAM_LEAD_GONE,
  BOT_TEAM_LEAD_REFUSED,
  BOT_TEAM_NAME_REFUSED,
  BOT_TEAM_NAME_TAKEN,
  BOT_TEAM_NOT_KEPT,
  BOT_TEAM_ROUTE_REFUSED,
  BOT_TEAM_ROLE_REFUSED,
  BOT_TEAM_TOO_FEW,
  BOT_TEAM_TOO_MANY,
  BOT_TEAM_UNNAMED,
  BOT_TEAMS_FULL,
  botTeamClosed,
} from "../src/bots/teams.ts";
import { botEffectHandlers, ENGINE_PROTOCOL, type EngineRecord } from "../src/index.ts";
import { BOT_TEAMS_MIGRATION } from "../src/schema.ts";
import {
  BOT_TEAMS_MAX,
  decodeClientFrame,
  type BotTeam,
  type BotTeamLeft,
} from "../src/wire/frames.ts";
import { commandScope, readScope } from "../src/wire/scopes.ts";
import { openTestRecord, recordAt, recordPath, testRecord } from "./helpers.ts";
import { connect, owner, SECRET, serve, type Frame, type Peer } from "./socket.ts";

type Given = Record<string, unknown>;

/** A record with the ready bots Pip, June and Otto, each made in its own folder. */
async function setUp() {
  const path = recordPath();
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.exec("DELETE FROM bots");
  const botsRoot = tempDir("bot-teams-");
  const worker = record.startWorker({ handlers: botEffectHandlers(record, botsRoot) });
  const clock = { now: 1_000 };
  const send = (kind: string, payload: Given) =>
    record.commit({ id: randomUUID(), kind, payload, at: ++clock.now }).receipt;
  const ok = (kind: string, payload: Given) => {
    const receipt = send(kind, payload);
    expect(receipt.error, kind).toBeNull();
    return receipt.made[0]!;
  };
  /** A bot's command, with its folder's work done. */
  const settled = async (kind: string, payload: Given) => {
    ok(kind, payload);
    await worker.drain();
  };
  const read = <T>(kind: string, payload: Given = {}): T => {
    const answer = record.readers()[kind]!(payload);
    if ("refused" in answer) throw new Error(answer.refused);
    return (answer.value as { teams: T }).teams;
  };
  const teams = () => read<BotTeam[]>("botTeams.list");
  const left = (botId: string) => read<BotTeamLeft[]>("bot.teams", { botId });
  for (const name of ["Pip", "June", "Otto"]) {
    await settled("bot.create", { name, job: `${name}'s job.`, agent: "codex" });
  }
  /** Homes, led by Pip, with June. */
  const homes = (more: Given = {}) =>
    ok("botTeam.create", {
      name: "Homes",
      goal: "Find a flat.",
      leadBotId: "pip",
      members: [
        { botId: "pip", role: "Plans the week" },
        { botId: "june", role: "Reads the listings" },
      ],
      ...more,
    });
  /** A chat begun with the team: a task of its lead's. */
  const chat = (teamId: string, botId: string) => {
    const taskId = String(
      record.commit({ id: randomUUID(), kind: "task.create", payload: { botId }, at: ++clock.now })
        .events[0]?.taskId,
    );
    db.prepare("INSERT INTO bot_team_chats VALUES (?, ?, 'lead', '[]')").run(taskId, teamId);
    return taskId;
  };
  const reopen = (change: () => void) => {
    record.close();
    change();
    record = openTestRecord(path, { newId: randomUUID });
  };
  return {
    record: () => record,
    ...{ db, botsRoot, clock, send, ok, settled, teams, left, homes, chat, reopen },
  };
}

const members = (...ids: string[]) => ids.map((botId) => ({ botId, role: "" }));

/** Every file under `folder` with its text. */
function filesIn(folder: string, below = ""): Record<string, string> {
  return Object.fromEntries(
    readdirSync(folder).flatMap((name) => {
      const path = join(folder, name);
      return statSync(path).isDirectory()
        ? Object.entries(filesIn(path, `${below}${name}/`))
        : [[`${below}${name}`, readFileSync(path, "utf8")]];
    }),
  );
}

describe("a bot team", () => {
  it("#4322: keeps its name, goal, lead, example and what each bot does, in the order given", async () => {
    const s = await setUp();
    const id = s.homes({ name: "  Homes ", example: "Look at Elm Street." });
    expect(s.teams()).toEqual([
      {
        id,
        name: "Homes",
        goal: "Find a flat.",
        leadBotId: "pip",
        route: "lead",
        example: "Look at Elm Street.",
        revision: 1,
        members: [
          { botId: "pip", role: "Plans the week" },
          { botId: "june", role: "Reads the listings" },
        ],
      },
    ]);
  });

  it("#4322: is refused with no name or a text too long, under two bots or over six, a bot twice, a lead not on it, or Team chat", async () => {
    const s = await setUp();
    for (const name of ["Ada", "Bo", "Cy", "Dot"]) {
      await s.settled("bot.create", { name, job: "Helps.", agent: "codex" });
    }
    const all = ["pip", "june", "otto", "ada", "bo", "cy", "dot"];
    const team = { name: "Homes", goal: "Find a flat.", leadBotId: "pip" };
    const refused = (more: Given) =>
      s.send("botTeam.create", { ...team, members: members("pip", "june"), ...more }).error;
    expect(refused({ name: " " })).toBe(BOT_TEAM_UNNAMED);
    expect(refused({ name: undefined })).toBe(BOT_TEAM_UNNAMED);
    expect(refused({ name: "a".repeat(81) })).toBe(BOT_TEAM_NAME_REFUSED);
    expect(refused({ name: "Two\nlines" })).toBe(BOT_TEAM_NAME_REFUSED);
    expect(refused({ goal: "a".repeat(301) })).toBe(BOT_TEAM_GOAL_REFUSED);
    expect(refused({ example: "a".repeat(301) })).toBe(BOT_TEAM_EXAMPLE_REFUSED);
    expect(refused({ members: members("pip") })).toBe(BOT_TEAM_TOO_FEW);
    expect(refused({ members: members(...all) })).toBe(BOT_TEAM_TOO_MANY);
    expect(refused({ members: members("pip", "june", "june") })).toBe(
      "June is already on the team.",
    );
    expect(refused({ members: members("pip", "nobody") })).toBe("That bot does not exist.");
    expect(refused({ members: [null, null] })).toBe("That bot does not exist.");
    expect(
      refused({ members: [{ botId: "pip", role: "a".repeat(129) }, ...members("june")] }),
    ).toBe(BOT_TEAM_ROLE_REFUSED);
    expect(refused({ leadBotId: "otto" })).toBe(BOT_TEAM_LEAD_REFUSED);
    expect(refused({ leadBotId: undefined })).toBe(BOT_TEAM_LEAD_REFUSED);
    expect(refused({ route: "all" })).toBe(BOT_TEAM_ROUTE_REFUSED);
    expect(s.teams()).toEqual([]);
    expect(refused({ members: members(...all.slice(0, 6)) })).toBeNull();
    expect(refused({ name: "HOMES" })).toBe(BOT_TEAM_NAME_TAKEN);
  });

  it("#4322: needs no goal, and one can be added and taken away again", async () => {
    const s = await setUp();
    const teamId = s.homes({ goal: undefined });
    expect(s.teams()[0]).toMatchObject({ name: "Homes", goal: null });
    s.ok("botTeam.update", { teamId, revision: 1, goal: "Find a flat." });
    expect(s.teams()[0]?.goal).toBe("Find a flat.");
    s.ok("botTeam.update", { teamId, revision: 2, goal: " " });
    expect(s.teams()[0]?.goal).toBeNull();
  });

  it("#4322: takes a change only on the team as it was read, and keeps what the change doesn't name", async () => {
    const s = await setUp();
    const teamId = s.homes({ example: "Look at Elm Street." });
    s.ok("botTeam.update", { teamId, revision: 1, goal: "Rent a flat." });
    // The other person's sheet, opened on the same team before that save.
    expect(s.send("botTeam.update", { teamId, revision: 1, name: "Flats" }).error).toBe(
      BOT_TEAM_CHANGED,
    );
    expect(s.send("botTeam.update", { teamId, name: "Flats" }).error).toBe(BOT_TEAM_CHANGED);
    s.ok("botTeam.update", { teamId, revision: 2, name: "homes", example: null });
    s.ok("botTeam.update", {
      teamId,
      revision: 3,
      leadBotId: "otto",
      members: members("otto", "june"),
    });
    expect(s.teams()).toEqual([
      expect.objectContaining({
        ...{ name: "homes", goal: "Rent a flat.", example: null, leadBotId: "otto", revision: 4 },
        members: members("otto", "june"),
      }),
    ]);
    expect(s.send("botTeam.update", { teamId: "none", revision: 1 }).error).toBe(BOT_TEAM_GONE);
  });

  it("#4322: a removed team comes back whole within the hour, and not after it", async () => {
    const s = await setUp();
    const teamId = s.homes();
    const before = s.teams();
    s.ok("botTeam.remove", { teamId });
    expect(s.teams()).toEqual([]);
    expect(s.left("pip")).toEqual([]);
    expect(s.send("botTeam.remove", { teamId }).error).toBe(BOT_TEAM_GONE);
    expect(s.send("botTeam.update", { teamId, revision: 1 }).error).toBe(BOT_TEAM_GONE);
    s.ok("botTeam.restore", { teamId });
    expect(s.teams()).toEqual(before);

    s.ok("botTeam.remove", { teamId });
    const other = s.homes({ name: "Flats" });
    s.clock.now += BOT_TEAM_KEEP_MS;
    s.ok("botTeam.remove", { teamId: other });
    expect(s.send("botTeam.restore", { teamId }).error).toBe(BOT_TEAM_NOT_KEPT);
    // Its rows went with the next removal; the other's are still kept.
    const kept = s.db.prepare("SELECT DISTINCT team_id FROM bot_team_members").all();
    expect(kept).toEqual([{ team_id: other }]);
    s.clock.now += BOT_TEAM_KEEP_MS;
    expect(s.send("botTeam.restore", { teamId: other }).error).toBe(BOT_TEAM_NOT_KEPT);
  });
});

describe("a bot team put back after another took its name", () => {
  it("#7390: comes back whole with a number after its name, and a sheet open on the old one saves nothing", async () => {
    const s = await setUp();
    const teamId = s.homes();
    const [before] = s.teams();
    s.ok("botTeam.remove", { teamId });
    s.homes({ name: "HOMES" });
    s.homes({ name: "homes 2" });
    s.ok("botTeam.restore", { teamId });
    expect(s.teams().find(({ id }) => id === teamId)).toEqual({
      ...before,
      name: "Homes 3",
      revision: before!.revision + 1,
    });
    const late = { teamId, revision: before!.revision, goal: "Rent." };
    expect(s.send("botTeam.update", late).error).toBe(BOT_TEAM_CHANGED);
    // Removed and put back again with nobody in the way, it keeps the name it has.
    s.ok("botTeam.remove", { teamId });
    s.ok("botTeam.restore", { teamId });
    expect(s.teams().find(({ id }) => id === teamId)?.name).toBe("Homes 3");
  });

  it("#7390: a number fits a name as long as a team's may be", async () => {
    const s = await setUp();
    const name = "a".repeat(80);
    const teamId = s.homes({ name });
    s.ok("botTeam.remove", { teamId });
    s.homes({ name });
    s.ok("botTeam.restore", { teamId });
    expect(s.teams().find(({ id }) => id === teamId)?.name).toBe(`${"a".repeat(78)} 2`);
  });
});

describe("as many bot teams as an app shows", () => {
  it("#4746: the engine makes and puts back none past them, whichever app counted", async () => {
    const s = await setUp();
    const gone = s.homes({ name: "Gone" });
    s.ok("botTeam.remove", { teamId: gone });
    for (let at = 1; at <= BOT_TEAMS_MAX; at += 1) s.homes({ name: `Homes ${at}` });
    const more = { name: "One more", leadBotId: "pip", members: members("pip", "june") };
    expect(s.send("botTeam.create", more).error).toBe(BOT_TEAMS_FULL);
    expect(s.send("botTeam.restore", { teamId: gone }).error).toBe(BOT_TEAMS_FULL);
    expect(s.teams()).toHaveLength(BOT_TEAMS_MAX);
    s.ok("botTeam.remove", { teamId: s.teams()[0]!.id });
    s.ok("botTeam.restore", { teamId: gone });
    expect(s.send("botTeam.create", more).error).toBe(BOT_TEAMS_FULL);
  });
});

describe("a bot of a bot team", () => {
  it("#4322: joining gives a bot nothing: no rule, access, memory, file, account or run changes, for it or any other", async () => {
    const s = await setUp();
    s.ok("bot.update", { botId: "june", rules: { deny: ["shell"] } });
    /** Every row of the record but the teams' own and the log of what was asked, and every file. */
    const everything = () => {
      const tables = s.db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'bot_team%'
             AND name NOT IN ('events', 'receipts', 'sqlite_sequence')`,
        )
        .all()
        .map(({ name }) => String(name));
      expect(tables).toEqual(expect.arrayContaining(["bots", "connection_grants", "effects"]));
      const rows = tables.map((table) => [
        table,
        s.db
          .prepare(`SELECT * FROM "${table}"`)
          .all()
          // Undo records the last team restoration it checked, which grants no bot access.
          .filter((row) => table !== "meta" || row.key !== "team-lead-only-through"),
      ]);
      return { rows, files: filesIn(s.botsRoot) };
    };
    const before = everything();
    expect(Object.keys(before.files)).toContain("june/bot.json");
    const teamId = s.homes();
    expect(everything()).toEqual(before);
    s.ok("botTeam.update", {
      teamId,
      revision: 1,
      leadBotId: "june",
      members: [{ botId: "june", role: "May read every file" }, ...members("pip", "otto")],
    });
    expect(everything()).toEqual(before);
    s.ok("botTeam.remove", { teamId });
    s.ok("botTeam.restore", { teamId });
    expect(everything()).toEqual(before);
  });

  it("#4322: stays through a new name and a removal, and is back when it is restored", async () => {
    const s = await setUp();
    const teamId = s.homes();
    const [before] = s.teams();
    await s.settled("bot.rename", { botId: "june", name: "Juno" });
    expect(s.teams()).toEqual([before]);
    await s.settled("bot.remove", { botId: "june" });
    const [pip, june] = before!.members;
    expect(s.teams()[0]?.members).toEqual([pip, { ...june, removed: true }]);
    // It doesn't stand in the way of another change, but no removed bot joins.
    s.ok("botTeam.update", { teamId, revision: 1, goal: "Rent a flat." });
    expect(
      s.send("botTeam.create", {
        name: "Flats",
        goal: "Rent.",
        leadBotId: "otto",
        members: members("otto", "june"),
      }).error,
    ).toBe("Juno was removed.");
    await s.settled("bot.restore", { botId: "june" });
    expect(s.teams()[0]?.members).toEqual(before!.members);
    // A lead that is removed still leads, and is back the same way.
    await s.settled("bot.remove", { botId: "pip" });
    expect(s.teams()[0]).toMatchObject({
      leadBotId: "pip",
      members: [{ botId: "pip", removed: true }, june],
    });
    // Taken off the team while it is removed, it leaves the team with a lead to choose.
    const without = { teamId, revision: 2, members: members("june", "otto") };
    expect(s.send("botTeam.update", without).error).toBe(BOT_TEAM_LEAD_GONE);
    s.ok("botTeam.update", { ...without, leadBotId: "otto" });
  });

  it("#4322: leaves for good when it is deleted for good, and a team it led needs another lead", async () => {
    const s = await setUp();
    const teamId = s.homes({ members: members("pip", "june", "otto") });
    await s.settled("bot.remove", { botId: "pip" });
    await s.settled("bot.purge", { botId: "pip" });
    expect(s.teams()[0]).toMatchObject({
      ...{ id: teamId, leadBotId: null, revision: 2 },
      members: members("june", "otto"),
    });
    // The sheet someone had open still shows Pip.
    expect(s.send("botTeam.update", { teamId, revision: 1, goal: "Rent." }).error).toBe(
      BOT_TEAM_CHANGED,
    );
    expect(s.send("botTeam.update", { teamId, revision: 2, goal: "Rent." }).error).toBe(
      BOT_TEAM_LEAD_GONE,
    );
    expect(s.send("botTeam.update", { teamId, revision: 2, leadBotId: "pip" }).error).toBe(
      BOT_TEAM_LEAD_REFUSED,
    );
    // A bot made later under its id is not on the team.
    await s.settled("bot.create", { name: "Pip", job: "New here.", agent: "codex" });
    expect(s.teams()[0]?.members).toEqual(members("june", "otto"));
    s.ok("botTeam.update", { teamId, revision: 2, leadBotId: "june" });
    expect(s.teams()[0]).toMatchObject({ leadBotId: "june", revision: 3 });
  });

  it("#4322: what deleting it for good would take is told before, and only that goes", async () => {
    const s = await setUp();
    const teamId = s.homes();
    const chats = [s.chat(teamId, "pip"), s.chat(teamId, "pip"), s.chat(teamId, "pip")];
    s.ok("task.delete", { taskId: chats[0] });
    expect(s.left("pip")).toEqual([{ id: teamId, name: "Homes", leads: true, chats: 2 }]);
    expect(s.left("june")).toEqual([{ id: teamId, name: "Homes", leads: false, chats: 0 }]);
    expect(s.left("otto")).toEqual([]);
    // With June leading, and Pip off the team, the chats begun with Pip are still Pip's tasks.
    s.ok("botTeam.update", {
      teamId,
      revision: 1,
      leadBotId: "june",
      members: members("june", "otto"),
    });
    const junes = s.chat(teamId, "june");
    expect(s.left("pip")).toEqual([{ id: teamId, name: "Homes", leads: false, chats: 2 }]);
    await s.settled("bot.remove", { botId: "pip" });
    await s.settled("bot.purge", { botId: "pip" });
    expect(s.db.prepare("SELECT task_id FROM bot_team_chats").all()).toEqual([{ task_id: junes }]);
    expect(s.teams()[0]).toMatchObject({ leadBotId: "june", members: members("june", "otto") });
  });

  it("#4322: one closed to the lead can't join until it is opened, and one closed later is told", async () => {
    const s = await setUp();
    const teamId = s.homes();
    s.ok("bot.update", { botId: "otto", closedTo: ["pip"] });
    const all = members("pip", "june", "otto");
    const join = (more: Given = {}) =>
      s.send("botTeam.update", { teamId, revision: 1, members: all, ...more }).error;
    expect(join()).toBe(botTeamClosed("Otto", "Pip"));
    // Nothing was opened by asking.
    expect(s.record().view((state) => state.bot("otto")?.closedTo)).toEqual(["pip"]);
    expect(join({ leadBotId: "june" })).toBeNull();
    // A new lead meets the same rule.
    expect(s.send("botTeam.update", { teamId, revision: 2, leadBotId: "pip" }).error).toBe(
      botTeamClosed("Otto", "Pip"),
    );
    s.ok("bot.update", { botId: "otto", closedTo: "all" });
    expect(s.teams()[0]?.members).toEqual([
      ...members("pip", "june"),
      { botId: "otto", role: "", unreachable: "closed" },
    ]);
    s.ok("botTeam.update", { teamId, revision: 2, goal: "Rent a flat." });
  });

  it("#4322: a bot closed to every other bot can lead a team, from the start or as its new lead", async () => {
    const s = await setUp();
    s.ok("bot.update", { botId: "pip", closedTo: "all" });
    s.homes();
    const teamId = s.homes({
      ...{ name: "Flats", leadBotId: "june" },
      members: members("june", "otto"),
    });
    s.ok("bot.update", { botId: "otto", closedTo: "all" });
    s.ok("botTeam.update", { teamId, revision: 1, leadBotId: "otto" });
    expect(s.teams()).toMatchObject([
      { name: "Homes", leadBotId: "pip" },
      { name: "Flats", leadBotId: "otto", members: members("june", "otto") },
    ]);
  });

  it("#4322: a lead on another computer reaches only bots there, and one at home reaches each", async () => {
    const s = await setUp();
    s.homes({ members: members("pip", "june", "otto") });
    const works = (botId: string, on: string | null) =>
      s.db.prepare("UPDATE bots SET works_on = ? WHERE id = ?").run(on, botId);
    works("june", "studio");
    expect(s.teams()[0]?.members).toEqual(members("pip", "june", "otto"));
    works("pip", "studio");
    expect(s.teams()[0]?.members).toEqual([
      ...members("pip", "june"),
      { botId: "otto", role: "", unreachable: "computer" },
    ]);
  });

  it("#4322: a copy of a bot is on no team, and a bot moved to another engine leaves as a removed one does", async () => {
    const s = await setUp();
    s.homes();
    const [before] = s.teams();
    await s.settled("bot.duplicate", { botId: "june", name: "June two" });
    expect(s.teams()).toEqual([before]);
    expect(s.left("june-two")).toEqual([]);
    s.ok("move.dropped", { botId: "june" });
    expect(s.teams()[0]?.members[1]).toMatchObject({ botId: "june", removed: true });
  });
});

describe("the chat a person goes on with", () => {
  it("#4322: it is the team's newest, not archived, with the lead and bots the team has now", async () => {
    const s = await setUp();
    const teamId = s.homes();
    const chatId = () => s.record().shell().botTeams?.[0]?.chatId;
    expect(chatId()).toBeNull();
    const older = s.ok("botTeam.chat", { teamId });
    const newer = s.ok("botTeam.chat", { teamId });
    expect(chatId()).toBe(newer);
    s.ok("task.archive", { taskId: newer });
    expect(chatId()).toBe(older);

    // A new name, goal or role leaves the chat; another bot or lead asks for a new one.
    const change = (more: Given) =>
      s.ok("botTeam.update", { teamId, revision: s.teams()[0]!.revision, ...more });
    change({ name: "Flats", goal: "Rent one." });
    expect(chatId()).toBe(older);
    change({ members: members("pip", "june", "otto") });
    expect(chatId()).toBeNull();
    change({ members: members("june", "pip") });
    expect(chatId()).toBe(older);
    change({ leadBotId: "june" });
    expect(chatId()).toBeNull();
  });
});

describe("the bot teams on the wire", () => {
  /** What the peer is sent up to its answer to `frame`, which comes last. */
  async function until(peer: Peer, frame: Frame, answers: string): Promise<Frame[]> {
    peer.send(frame);
    const seen: Frame[] = [];
    do seen.push(await peer.next());
    while (seen.at(-1)!.t !== answers);
    return seen;
  }

  it("#4322: reading the teams needs `read`, and changing one `manage`", () => {
    for (const kind of ["create", "update", "remove", "restore"]) {
      expect(commandScope(`botTeam.${kind}`), kind).toBe("manage");
    }
    expect(readScope("botTeams.list")).toBe("read");
    expect(readScope("bot.teams")).toBe("read");
  });

  it("#4322: an app that never asks is sent nothing of a team, in its shell or a bot's task", async () => {
    const s = await setUp();
    const taskId = s.record().view((state) => state.mainTask("pip"))!.id;
    const { port } = await serve(s.record());
    // As an app from before names nothing it reads, and follows its bots and a task.
    const older = await owner(port, null);
    older.send({ t: "follow", stream: "shell" });
    older.send({ t: "follow", stream: "task", taskId });
    const [first, snapshot] = await until(older, { t: "ping" }, "pong");
    expect([first?.t, snapshot?.t]).toEqual(["shell", "task.snapshot"]);

    const teamId = s.homes();
    s.ok("botTeam.update", { teamId, revision: 1, goal: "Rent a flat." });
    s.ok("botTeam.remove", { teamId });
    await new Promise((done) => setImmediate(done));
    const later = (await until(older, { t: "ping" }, "pong")).slice(0, -1);
    // Every change of the record sends the shell again: the same one, further on.
    expect(later.length).toBeGreaterThan(0);
    for (const frame of later) expect(frame).toEqual({ ...first, sequence: frame.sequence });
    // The welcome alone says that this engine keeps teams.
    expect(older.texts.slice(1).join()).not.toMatch(/botTeam|Homes/);
  });

  it("#7082: a person alone goes back to the newest chat without a recorded writer, even with an older one pinned", async () => {
    const s = await setUp();
    const teamId = s.homes();
    const older = s.ok("botTeam.chat", { teamId });
    const newer = s.ok("botTeam.chat", { teamId });
    expect(s.record().view((state) => state.chatFrom(newer))).toBeNull();
    s.ok("task.pin", { taskId: older, pinned: true });
    const { port } = await serve(s.record());
    const peer = await owner(port);
    peer.send({ t: "follow", stream: "shell", botTeams: true });
    const [shell] = await until(peer, { t: "ping" }, "pong");
    expect((shell!.tasks as Frame[])[0]?.id).toBe(older);
    expect(shell!.botTeams).toEqual([{ ...s.teams()[0], chatId: newer }]);
  });

  it("#7082: a connection that cannot see the lead's tasks gets no team chat id", async () => {
    const s = await setUp();
    const teamId = s.homes();
    const chat = s.ok("botTeam.chat", { teamId });
    const { port } = await serve(s.record());
    const peer = await owner(port, ["claude"]);
    peer.send({ t: "follow", stream: "shell", botTeams: true });
    const [shell] = await until(peer, { t: "ping" }, "pong");
    expect(shell).toMatchObject({ t: "shell", tasks: [] });
    expect(JSON.stringify(shell)).not.toContain(chat);
  });

  it("#4322: an app that asks is sent the teams with its shell, each with its chat, and again after a change", async () => {
    const s = await setUp();
    const { port } = await serve(s.record());
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    // The welcome says this engine keeps teams, so an app knows it may ask.
    expect(await peer.next()).toMatchObject({ t: "welcome", botTeams: {} });
    peer.send({ t: "follow", stream: "shell", botTeams: true });
    const first = (await until(peer, { t: "ping" }, "pong"))[0]!;
    expect(first).toMatchObject({ t: "shell", botTeams: [] });

    const teamId = s.homes();
    const chat = s.ok("botTeam.chat", { teamId });
    await new Promise((done) => setImmediate(done));
    const shell = (await until(peer, { t: "ping" }, "pong")).findLast(
      (frame) => frame.t === "shell",
    )!;
    expect(shell.botTeams).toEqual([{ ...s.teams()[0], chatId: chat }]);
    const chatIn = (frame: Frame) => (frame.tasks as Frame[]).find(({ id }) => id === chat)!;
    const { teamChat, ...task } = chatIn(shell);
    expect(teamChat).toEqual({ teamId, route: "lead", botIds: ["pip", "june"], atWork: false });
    // To an app that didn't ask, the chat is a task like any other.
    const older = await owner(port, null);
    older.send({ t: "follow", stream: "shell" });
    const seen = (await until(older, { t: "ping" }, "pong")).find(({ t }) => t === "shell")!;
    expect(chatIn(seen)).toEqual(task);

    // The shell lists no removed bot, so the team says who it was.
    await s.settled("bot.remove", { botId: "june" });
    expect(s.record().shell().botTeams?.[0]?.members[1]).toEqual({
      ...{ botId: "june", role: "Reads the listings" },
      ...{ removed: true, removedName: "June" },
    });
  });

  it("#4322: a follow names the teams with `true` or not at all", () => {
    const follow = { t: "follow", stream: "shell" };
    const decoded = (frame: Frame) => decodeClientFrame(JSON.stringify(frame));
    expect(decoded({ ...follow, botTeams: true })).toEqual({ ...follow, botTeams: true });
    expect(decoded(follow)).toEqual(follow);
    expect(() => decoded({ ...follow, botTeams: false })).toThrow();
  });

  it("#4322: a team made over the socket is in the next list", async () => {
    const s = await setUp();
    const { port } = await serve(s.record());
    const peer = await owner(port);
    const payload = {
      ...{ name: "Homes", goal: "Find a flat.", leadBotId: "pip" },
      members: members("pip", "june"),
    };
    const make = { t: "command", id: "make", kind: "botTeam.create", payload };
    const made = (await until(peer, make, "result")).at(-1)!;
    expect(made).toMatchObject({ id: "make", ok: true });
    const list = { t: "read", id: "list", kind: "botTeams.list", payload: {} };
    expect((await until(peer, list, "answer")).at(-1)).toMatchObject({
      ...{ id: "list", ok: true },
      value: { teams: [{ id: (made.made as string[])[0], name: "Homes", revision: 1 }] },
    });
  });
});

it("#4322: a record from before the bot teams opens with its bots and no team", async () => {
  const s = await setUp();
  const bots = s
    .record()
    .shell()
    .bots.map(({ id }) => id);
  s.reopen(() => recordAt(s.db, BOT_TEAMS_MIGRATION - 1));
  expect(s.teams()).toEqual([]);
  expect(
    s
      .record()
      .shell()
      .bots.map(({ id }) => id),
  ).toEqual(bots);
  s.homes();
  expect(s.teams()).toHaveLength(1);
});

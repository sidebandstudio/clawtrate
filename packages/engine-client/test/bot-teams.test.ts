// The bot teams as the client keeps them and the page's commands on them, against a real engine in
// this process; and what an engine from before the teams looks like to the app.
import {
  BOT_TEAMS_FULL,
  BOT_TEAM_GOAL_MAX_CHARS,
  BOT_TEAM_MAX_BOTS,
  BOT_TEAM_MIN_BOTS,
  BOT_TEAM_NAME_MAX_CHARS,
  BOT_TEAM_ROLE_MAX_CHARS,
  BOT_TEAM_WORDS,
  MAX_BOT_TEAMS,
  reviewOf,
  type BotTeamSettings,
} from "@clawtrate/core";
import { BOT_TEAM_PROPOSAL_ANSWERED } from "../../engine/src/bots/team-proposal.ts";
import * as kept from "../../engine/src/bots/teams.ts";
import * as wire from "@clawtrate/engine/wire";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it } from "vitest";
import { NotAvailable } from "../src/index.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const settings = (more: Partial<BotTeamSettings> & Pick<BotTeamSettings, "members">) => ({
  name: "Homes",
  goal: "Find a flat.",
  example: "",
  leadBotId: more.members[0]!.botId,
  route: "lead" as const,
  ...more,
});

async function setUp(options: Parameters<typeof peer>[1] = {}) {
  const { address } = await engine([]);
  const me = await peer(address, options);
  const pip = await bot(me, "Pip");
  const june = await bot(me, "June");
  return { me, pip, june, members: [pip, june].map((botId) => ({ botId, role: "Reads" })) };
}
const teams = (me: Peer) => me.client.state.botTeams;

/** The card in the task, as the app holds it. */
const cardIn = (me: Peer, key: string) => {
  const item = me.client.state.transcripts[key]?.items.find(
    (each) => each.engineLine?.kind === "bot-team-proposed",
  );
  return item?.engineLine?.kind === "bot-team-proposed"
    ? { messageId: item.messageId!, line: item.engineLine }
    : undefined;
};

describe("a bot team a bot proposed, in the app", () => {
  const input = {
    ...{ name: "Homes", goal: "Find a flat.", lead: "June" },
    bots: [
      { bot: "Pip", role: "Plans the week" },
      { bot: "June", role: "Reads the listings" },
    ],
  };
  async function proposed(options: Parameters<typeof peer>[1] = {}) {
    const { address } = await engine([
      [{ type: "tool", id: "propose", tool: "propose_bot_team", input }],
    ]);
    const me = await peer(address, options);
    const pip = await bot(me, "Pip");
    const june = await bot(me, "June");
    const { key } = await me.apply({
      ...{ type: "createTask", botId: pip, text: "Set up a bot team", label: null },
    });
    await me.apply({ type: "openSession", key });
    const card = await until(me.client, () => cardIn(me, key));
    return { me, address, pip, june, key, card };
  }

  it("#4322: a proposal is a card with every field, and a save from it is refused a second time", async () => {
    const { me, address, pip, june, key, card } = await proposed();
    expect(card.line).toMatchObject({
      ...{ botId: pip, teamId: null, revision: null, receipt: null },
      team: {
        ...{ name: "Homes", goal: "Find a flat.", example: null, leadBotId: june },
        members: [
          { botId: pip, name: "Pip", role: "Plans the week" },
          { botId: june, name: "June", role: "Reads the listings" },
        ],
      },
    });
    expect(teams(me)).toEqual([]);
    const save = (name: string) =>
      me.apply({
        type: "createBotTeam",
        team: settings({ name, members: card.line.team.members }),
        proposal: { messageId: card.messageId, proposalId: card.line.proposalId },
        stamp: stamp(me.client),
      });
    const { teamId } = await save("Flats");
    const receipt = { did: "created", teamId, name: "Flats" };
    await until(me.client, () => cardIn(me, key)?.line.receipt);
    expect(cardIn(me, key)?.line.receipt).toEqual(receipt);
    await expect(save("Flats again")).rejects.toThrow(BOT_TEAM_PROPOSAL_ANSWERED);
    expect(teams(me)?.map(({ name }) => name)).toEqual(["Flats"]);
    // Opened anew, the card has it from the engine's record.
    const again = await peer(address);
    await again.apply({ type: "openSession", key });
    await until(again.client, () => cardIn(again, key));
    expect(cardIn(again, key)?.line.receipt).toEqual(receipt);
  });

  it("#4322: an engine that doesn't take proposals is sent no save from a card", async () => {
    const { me, card } = await proposed({
      reshape: (frame) => {
        if (frame.t === "welcome") frame.botTeams = {};
      },
    });
    expect(me.client.state.connection).toMatchObject({ botTeams: true, botTeamProposals: false });
    await expect(
      me.apply({
        type: "createBotTeam",
        team: settings({ members: card.line.team.members }),
        proposal: { messageId: card.messageId, proposalId: card.line.proposalId },
        stamp: stamp(me.client),
      }),
    ).rejects.toThrow(NotAvailable);
    expect(teams(me)).toEqual([]);
  });
});

describe("a person's bot teams in the app", () => {
  it("#4322: a team is made, changed, removed and put back, and the state has it each time", async () => {
    const { me, pip, june, members } = await setUp();
    expect(teams(me)).toEqual([]);
    const { teamId } = await me.apply({
      type: "createBotTeam",
      team: settings({ members }),
      stamp: stamp(me.client),
    });
    const made = {
      ...{ id: teamId, name: "Homes", goal: "Find a flat.", example: null },
      ...{ leadBotId: pip, revision: 1, route: "lead", chatKey: null, members },
    };
    expect(teams(me)).toEqual([made]);

    const change = (revision: number) =>
      me.apply({
        type: "updateBotTeam",
        ...{ teamId, revision, stamp: stamp(me.client) },
        team: settings({ members, leadBotId: june, goal: "", example: "Compare two." }),
      });
    await change(1);
    const changed = {
      ...made,
      ...{ goal: null, example: "Compare two.", leadBotId: june, revision: 2 },
    };
    expect(teams(me)).toEqual([changed]);
    await expect(change(1)).rejects.toThrow(kept.BOT_TEAM_CHANGED);

    await me.apply({ type: "removeBotTeam", teamId, stamp: stamp(me.client) });
    expect(teams(me)).toEqual([]);
    await me.apply({ type: "restoreBotTeam", teamId, stamp: stamp(me.client) });
    expect(teams(me)).toEqual([changed]);
  });

  it("#7082: an Owner, Member and Manager each return to their own writable chat with the same bot team", async () => {
    const { address } = await engine([], { people: true });
    const owner = await peer(address, { people: true });
    const lead = await bot(owner, "Pip");
    const helper = await bot(owner, "June");
    const members = [lead, helper].map((botId) => ({ botId, role: "Reads" }));
    const { teamId } = await owner.apply({
      type: "createBotTeam",
      team: settings({ members, example: "Compare two." }),
      stamp: stamp(owner.client),
    });
    const join = async (name: string, role: "member" | "manager") => {
      const { code } = (await owner.client.call("person.invite", { name, role })) as {
        code: string;
      };
      const who = await peer(address, { pair: { code, name }, people: true });
      await until(who.client, () => teams(who)?.[0]);
      return who;
    };
    const member = await join("Sam", "member");
    const manager = await join("Kit", "manager");
    const open = (who: Peer) =>
      who.apply({ type: "openBotTeamChat", teamId, stamp: stamp(who.client) });
    const chats = (who: Peer) =>
      who.client.state.tasksByBot[lead]?.filter((task) => task.teamChat?.teamId === teamId) ?? [];
    const listed = (who: Peer, key: string) =>
      until(who.client, () => chats(who).find((task) => task.key === key));

    const first = await open(owner);
    expect(await listed(member, first.key)).toMatchObject({ cantWrite: true });
    const second = await open(member);
    expect(second.key).not.toBe(first.key);
    expect(await open(member)).toEqual(second);
    await listed(manager, second.key);
    const third = await open(manager);
    expect(new Set([first.key, second.key, third.key]).size).toBe(3);
    for (const [who, own] of [
      [owner, first],
      [member, second],
      [manager, third],
    ] as const) {
      await listed(who, third.key);
      expect(chats(who)).toHaveLength(3);
      expect(teams(who)?.[0]?.chatKey).toBe(own.key);
      expect(await open(who)).toEqual(own);
      for (const task of chats(who)) {
        if (task.key === own.key) expect(task.cantWrite).not.toBe(true);
        else {
          expect(task.cantWrite).toBe(true);
          await expect(
            who.client.command("message.send", { taskId: task.key, text: "Compare two." }),
          ).rejects.toThrow(/can write here/);
        }
      }
    }
  });

  it("#7390: a team put back after another window took its name is in the state with its new name", async () => {
    const { me, members } = await setUp();
    const make = () =>
      me.apply({ type: "createBotTeam", team: settings({ members }), stamp: stamp(me.client) });
    const { teamId } = await make();
    await me.apply({ type: "removeBotTeam", teamId, stamp: stamp(me.client) });
    await make();
    await me.apply({ type: "restoreBotTeam", teamId, stamp: stamp(me.client) });
    expect(teams(me)?.find(({ id }) => id === teamId)?.name).toBe("Homes 2");
  });

  it("#4322: Open chat makes the team's chat once, a task of its lead, and goes back to it after", async () => {
    const { me, pip, members } = await setUp();
    const { teamId } = await me.apply({
      type: "createBotTeam",
      team: settings({ members }),
      stamp: stamp(me.client),
    });
    const open = () => me.apply({ type: "openBotTeamChat", teamId, stamp: stamp(me.client) });
    const { key } = await open();
    expect(me.client.state.tasksByBot[pip]?.map((task) => task.key)).toContain(key);
    expect(await open()).toEqual({ key, botId: pip });
    expect(teams(me)?.[0]?.chatKey).toBe(key);
  });

  it("#4322: Open chat says whose chat it is, also once another device changed who leads", async () => {
    const { address } = await engine([]);
    const [me, other] = [await peer(address), await peer(address)];
    const [pip, june] = [await bot(me, "Pip"), await bot(me, "June")];
    const members = [pip, june].map((botId) => ({ botId, role: "Reads" }));
    const { teamId } = await me.apply({
      type: "createBotTeam",
      team: settings({ members }),
      stamp: stamp(me.client),
    });
    const open = () => me.apply({ type: "openBotTeamChat", teamId, stamp: stamp(me.client) });
    const first = await open();
    expect(first.botId).toBe(pip);
    await until(other.client, () => teams(other)?.length === 1);
    await other.apply({
      type: "updateBotTeam",
      teamId,
      revision: teams(other)![0]!.revision,
      team: settings({ members, leadBotId: june }),
      stamp: stamp(other.client),
    });
    await until(me.client, () => teams(me)?.[0]?.leadBotId === june);
    const next = await open();
    expect(next.botId).toBe(june);
    expect(next.key).not.toBe(first.key);
    expect(me.client.state.tasksByBot[june]?.map((task) => task.key)).toContain(next.key);
  });

  it("#4322: a team past the most an app shows is made by nobody and put back by nobody, in plain words", async () => {
    const { me, members } = await setUp();
    const make = (name: string) =>
      me.apply({
        type: "createBotTeam",
        team: settings({ name, members }),
        stamp: stamp(me.client),
      });
    const { teamId } = await make("Gone");
    await me.apply({ type: "removeBotTeam", teamId, stamp: stamp(me.client) });
    for (let at = 1; at <= MAX_BOT_TEAMS; at += 1) await make(`Homes ${at}`);
    await expect(make("One more")).rejects.toThrow(BOT_TEAMS_FULL);
    await expect(
      me.apply({ type: "restoreBotTeam", teamId, stamp: stamp(me.client) }),
    ).rejects.toThrow(BOT_TEAMS_FULL);
    expect(teams(me)).toHaveLength(MAX_BOT_TEAMS);
    // One fewer, and there is room again.
    await me.apply({
      type: "removeBotTeam",
      teamId: teams(me)![0]!.id,
      stamp: stamp(me.client),
    });
    await make("One more");
    expect(teams(me)?.at(-1)?.name).toBe("One more");
  });

  it("#4322: a team's chat says which team it is and who is in it, until the team is removed, and has its own Stop", async () => {
    const { me, pip, june, members } = await setUp();
    const { teamId } = await me.apply({
      type: "createBotTeam",
      team: settings({ members }),
      stamp: stamp(me.client),
    });
    const { key } = await me.apply({ type: "openBotTeamChat", teamId, stamp: stamp(me.client) });
    const { key: plain } = await me.apply({ type: "newTask", botId: pip, label: null });
    for (const each of [key, plain]) await me.apply({ type: "openSession", key: each });
    const task = (each: string) =>
      me.client.state.tasksByBot[pip]?.find((listed) => listed.key === each);
    const chat = { teamId, route: "lead", botIds: [pip, june], atWork: false };
    expect(task(key)?.teamChat).toEqual(chat);
    expect(task(plain)).not.toHaveProperty("teamChat");
    // With nobody at work it is accepted, and in any other task it is refused.
    await me.apply({ type: "stopBotTeam", key });
    await expect(me.apply({ type: "stopBotTeam", key: plain })).rejects.toThrow(
      "That isn't a bot team's chat.",
    );

    await me.apply({ type: "removeBotTeam", teamId, stamp: stamp(me.client) });
    expect(task(key)).not.toHaveProperty("teamChat");
    await me.apply({ type: "restoreBotTeam", teamId, stamp: stamp(me.client) });
    expect(task(key)?.teamChat).toEqual(chat);
  });

  it("#4322: a removed bot keeps its place in the team under the name it had", async () => {
    const { me, pip, june, members } = await setUp();
    await me.apply({
      type: "createBotTeam",
      team: settings({ members }),
      stamp: stamp(me.client),
    });
    await me.client.command("bot.remove", { botId: june });
    // It is removed once its folder has moved.
    await until(me.client, (state) => state.botTeams?.[0]?.members[1]?.removed);
    expect(teams(me)?.[0]).toMatchObject({
      leadBotId: pip,
      members: [{ botId: pip }, { botId: june, removed: "June" }],
    });
  });

  it("#6682: a helper renamed before it is deleted is recorded by its last name in its team, until Undo", async () => {
    const { me, june, members } = await setUp();
    await me.apply({
      ...{ type: "createBotTeam", team: settings({ members }), stamp: stamp(me.client) },
    });
    const recorded = () => teams(me)?.[0]?.members.find((each) => each.botId === june);
    await me.client.command("bot.rename", { botId: june, name: "Reed", was: "June" });
    await until(me.client, (state) => state.bots.some((each) => each.name === "Reed"));
    expect(recorded()?.removed).toBeUndefined();
    await me.client.command("bot.remove", { botId: june });
    await until(me.client, () => recorded()?.removed !== undefined);
    expect(recorded()?.removed).toBe("Reed");
    expect(me.client.state.bots.some((each) => each.id === june)).toBe(false);
    await me.client.command("bot.restore", { botId: june });
    await until(me.client, () => recorded()?.removed === undefined);
    expect(me.client.state.bots.find((each) => each.id === june)?.name).toBe("Reed");
  });

  it("#4322: deleting a lead says what its teams lose, and they lose just that, its folder removed or not", async () => {
    for (const deleteFiles of [false, true]) {
      const { me, pip, june, members } = await setUp();
      const { teamId } = await me.apply({
        type: "createBotTeam",
        team: settings({ members }),
        stamp: stamp(me.client),
      });
      const asked = (botId: string) => me.apply({ type: "readBotDelete", botId });
      expect((await asked(pip)).leads).toEqual([{ team: "Homes", chats: 0 }]);
      const { key } = await me.apply({
        type: "openBotTeamChat",
        teamId,
        stamp: stamp(me.client),
      });
      expect((await asked(june)).leads).toEqual([]);
      const read = await asked(pip);
      expect(read.leads).toEqual([{ team: "Homes", chats: 1 }]);

      const remove = {
        type: "deleteBot",
        ...{ botId: pip, deleteFiles, stamp: read.stamp, typed: "Pip" },
      } as const;
      // Refused because the bot changed, it is shown again with its teams.
      expect(
        await me.apply({ ...remove, reviewed: { ...reviewOf(read), createdAt: 1 } }),
      ).toMatchObject({ kind: "changed", read: { leads: read.leads } });
      expect(await me.apply({ ...remove, reviewed: reviewOf(read) })).toMatchObject({
        kind: "answered",
        listed: false,
      });
      // The team stays with no bot to lead it, and its chat is nowhere in the app.
      const team = await until(me.client, (state) =>
        state.botTeams?.find(
          (each) =>
            each.leadBotId === null ||
            each.members.some((member) => member.botId === pip && member.removed),
        ),
      );
      expect(team).toMatchObject({ id: teamId, name: "Homes" });
      const tasks = Object.values(me.client.state.tasksByBot).flat();
      expect(tasks.map((task) => task?.key)).not.toContain(key);
    }
  });

  /** Pip leads June in the team Homes; `ask` has Pip ask her in its chat, where she waits on a question. */
  async function leadAndHelper() {
    const input = { bot: "June", message: "How many?", wait: true };
    const lead = new ScriptedAgent({
      turns: [[{ type: "tool", id: "ask", tool: "message_bot", input }]],
    });
    const turns: ScriptStep[][] = [
      [{ type: "ask", id: "which", kind: "question", prompt: "Which shelf?" }],
    ];
    const helper = new ScriptedAgent({ turns });
    const { address, clock } = await engine([], {
      agents: new Map([
        ["codex", lead],
        ["claude", helper],
      ]),
    });
    const me = await peer(address);
    const pip = await bot(me, "Pip", undefined, "full");
    const { botId: june } = await me.apply({
      ...{ type: "createBot", name: "June", avatar: null, account: null, provider: "claude" },
      ...{ model: "", effort: null, job: "Counts.", stamp: stamp(me.client) },
    });
    await until(me.client, (state) => state.bots.some((each) => each.id === june));
    const { teamId } = await me.apply({
      type: "createBotTeam",
      team: settings({ members: [pip, june].map((botId) => ({ botId, role: "" })) }),
      stamp: stamp(me.client),
    });
    const facts = (botId: string) => me.apply({ type: "readBotDelete", botId });
    const ask = async () => {
      const { key } = await me.apply({ type: "openBotTeamChat", teamId, stamp: stamp(me.client) });
      await me.apply({ type: "openSession", key });
      await me.apply({
        ...{ type: "sendMessage", key, text: "Count the shelf", mode: "auto", attachmentIds: [] },
      });
      await until(me.client, (state) =>
        state.tasksByBot[june]?.some((task) => task.status === "waiting"),
      );
      return key;
    };
    return { me, clock, pip, june, facts, ask, lead, helper, turns };
  }

  it("#6680: deleting a helper names the lead that waits for it and the team, by the bot's own id", async () => {
    const { me, pip, june, facts, ask } = await leadAndHelper();
    expect((await facts(june)).waiting).toEqual([]);
    await ask();
    expect((await facts(june)).waiting).toEqual([{ bot: "Pip", by: "bot", team: "Homes" }]);
    expect((await facts(pip)).waiting).toEqual([]);
    // Renamed, it is still the same bot.
    await me.client.command("bot.rename", { botId: pip, name: "Quill", was: "Pip" });
    await until(me.client, (state) => state.bots.some((each) => each.name === "Quill"));
    expect((await facts(june)).waiting).toEqual([{ bot: "Quill", by: "bot", team: "Homes" }]);
  });

  it("#6680: answering the helper's question after Undo runs only in its own chat and leaves the lead finished", async () => {
    const { me, june, facts, ask, lead, helper, turns } = await leadAndHelper();
    const chat = await ask();
    const task = me.client.state.tasksByBot[june]!.find((each) => each.asking)!;
    const { key } = task;
    const questionId = task.asking!.requestId;
    const shown = await facts(june);
    await me.apply({
      type: "deleteBot",
      ...{ botId: june, stamp: shown.stamp, deleteFiles: false, typed: "June" },
      reviewed: reviewOf(shown),
    });
    const runs = (id: string) => me.client.record(id)?.turns.map((turn) => turn.status);
    await until(me.client, () => runs(chat)?.[0] === "finished");
    await me.apply({ type: "restoreBot", botId: june, stamp: shown.stamp });
    const restored = await until(
      me.client,
      (state) => state.tasksByBot[june]?.find((each) => each.key === key)?.asking,
    );
    expect(restored.requestId).toBe(questionId);
    expect(restored.live).toBeUndefined();
    await me.apply({ type: "openSession", key });
    await until(me.client, () => me.client.record(key));
    expect(runs(key)).toEqual(["stopped"]);
    expect([helper.started.length, lead.started.length]).toEqual([1, 1]);

    // Answering the old question starts a fresh session with June.
    turns[0] = [{ type: "say", pieces: ["Seven."] }];
    await me.apply({
      ...{ type: "answerQuestion", key, questionId },
      answers: { answer: ["The top one"] },
    });
    await until(me.client, () => runs(key)?.[1] === "finished");
    expect(runs(key)).toEqual(["stopped", "finished"]);
    expect(me.client.record(key)!.requests.map((request) => request.status)).toEqual(["answered"]);
    expect(runs(chat)).toEqual(["finished"]);
    expect([helper.started.length, lead.started.length]).toEqual([2, 1]);
  });

  it("#6680: a helper with a report is told with both, and Undo brings back the report and its name, not the request", async () => {
    const { me, clock, pip, june, facts, ask } = await leadAndHelper();
    await until(me.client, (state) => state.routines.status === "loaded");
    const made = await me.apply({
      ...{ type: "createRoutine", key: "report", stamp: stamp(me.client) },
      input: {
        ...{ botId: june, name: "Stock report", text: "Count.", target: "isolated" },
        delivery: "none",
        schedule: {
          ...{ kind: "cron", expr: "15 8 * * *", tz: "UTC", everyMs: null, at: null, name: null },
        },
      },
    });
    if (made.status !== "saved") throw new Error("not saved");
    const { id, name, schedule, nextRunAt } = made.routine;
    const report = { id, name, schedule, nextRunAt };
    const lead = await ask();
    const shown = await facts(june);
    expect(shown).toMatchObject({
      waiting: [{ bot: "Pip", by: "bot", team: "Homes" }],
      routines: { on: [report], paused: 0 },
    });

    const chats = () => me.client.state.tasksByBot[june]!.map((task) => task.key).sort();
    const before = chats();
    const asked = me.client.state.tasksByBot[june]!.find((task) => task.status === "waiting")!.key;
    const member = () => teams(me)![0]!.members.find((each) => each.botId === june)!;
    await me.apply({
      type: "deleteBot",
      ...{ botId: june, stamp: shown.stamp, deleteFiles: false, typed: "June" },
      reviewed: reviewOf(shown),
    });
    // Its team still has its name, and the lead's run doesn't wait for it any more.
    await until(me.client, () => member().removed === "June");
    const leads = () => me.client.state.tasksByBot[pip]!.find((task) => task.key === lead)!;
    await until(me.client, () => !["running", "waiting"].includes(leads().status));
    clock.advance(nextRunAt! - clock.now() + 60_000);
    expect(await me.apply({ type: "restoreBot", botId: june, stamp: shown.stamp })).toEqual({
      kind: "restored",
    });

    await until(me.client, () => member().removed === undefined);
    expect(await facts(june)).toMatchObject({
      waiting: [],
      routines: { on: [{ ...report, nextRunAt: nextRunAt! + 86_400_000 }], paused: 0 },
    });
    // Nobody asked it again: the same chats, and in the one asked the one run, still stopped.
    expect(chats()).toEqual(before);
    await me.apply({ type: "openSession", key: asked });
    await until(me.client, () => me.client.record(asked) !== undefined);
    expect(me.client.record(asked)!.turns.map((turn) => turn.status)).toEqual(["stopped"]);
  });

  it("#4322: an engine from before the teams is asked for none, and its app has none", async () => {
    const { me, members } = await setUp({
      reshape: (frame) => {
        if (frame.t === "welcome") delete frame.botTeams;
      },
    });
    const follows = me.sockets.flatMap(({ sent }) => sent.filter((frame) => frame.t === "follow"));
    expect(follows.length).toBeGreaterThan(0);
    for (const frame of follows) expect(frame).not.toHaveProperty("botTeams");
    expect(me.client.state.connection.botTeams).toBe(false);
    expect(teams(me)).toBeUndefined();
    await expect(
      me.apply({ type: "createBotTeam", team: settings({ members }), stamp: stamp(me.client) }),
    ).rejects.toThrow(NotAvailable);
  });

  it("#4322: the app's limits and words for a team are the engine's", () => {
    expect([
      BOT_TEAM_MIN_BOTS,
      BOT_TEAM_MAX_BOTS,
      BOT_TEAM_NAME_MAX_CHARS,
      BOT_TEAM_GOAL_MAX_CHARS,
      BOT_TEAM_ROLE_MAX_CHARS,
    ]).toEqual([
      wire.BOT_TEAM_MIN_BOTS,
      wire.BOT_TEAM_MAX_BOTS,
      wire.BOT_TEAM_NAME_MAX_CHARS,
      wire.BOT_TEAM_GOAL_MAX_CHARS,
      wire.BOT_TEAM_ROLE_MAX_CHARS,
    ]);
    expect(BOT_TEAM_WORDS).toEqual({
      unnamed: kept.BOT_TEAM_UNNAMED,
      nameTaken: kept.BOT_TEAM_NAME_TAKEN,
      tooFew: kept.BOT_TEAM_TOO_FEW,
      tooMany: kept.BOT_TEAM_TOO_MANY,
      chooseLead: kept.BOT_TEAM_LEAD_REFUSED,
      leadGone: kept.BOT_TEAM_LEAD_GONE,
    });
  });
});

it("#8116: two devices choose different helpers and both see the one winning receipt", async () => {
  const { address } = await engine([
    [
      {
        type: "tool",
        id: "plan",
        tool: "show_team_plan",
        input: { steps: [{ bot: "June", brief: "Check the price." }] },
      },
    ],
  ]);
  const me = await peer(address);
  const pip = await bot(me, "Pip", undefined, "full");
  const june = await bot(me, "June");
  const otto = await bot(me, "Otto");
  const { teamId } = await me.apply({
    type: "createBotTeam",
    team: settings({
      planFirst: true,
      members: [pip, june, otto].map((botId) => ({ botId, role: "" })),
    }),
    stamp: stamp(me.client),
  });
  const { key } = await me.apply({ type: "openBotTeamChat", teamId, stamp: stamp(me.client) });
  const other = await peer(address);
  for (const device of [me, other]) await device.apply({ type: "openSession", key });
  const plan = (device: Peer) => {
    const item = device.client.state.transcripts[key]?.items.find(
      (each) => each.engineLine?.kind === "team-plan",
    );
    if (item?.engineLine?.kind === "team-plan")
      return { messageId: item.messageId!, line: item.engineLine };
    return undefined;
  };
  await me.apply({
    type: "sendMessage",
    key,
    text: "Compare homes",
    mode: "auto",
    attachmentIds: [],
  });
  const press = async (device: Peer, botId: string) => {
    const { messageId, line } = await until(device.client, () => plan(device));
    return device.apply({
      type: "startBotTeamPlan",
      messageId,
      planId: line.planId,
      steps: [{ id: line.steps[0]!.id, botId }],
      stamp: stamp(device.client),
    });
  };
  const results = await Promise.allSettled([press(me, june), press(other, otto)]);
  expect(results.map((each) => each.status).sort()).toEqual(["fulfilled", "rejected"]);
  const winner = results[0]!.status === "fulfilled" ? june : otto;
  const first = await until(me.client, () => plan(me)?.line.receipt);
  const second = await until(other.client, () => plan(other)?.line.receipt);
  expect(first).toEqual(second);
  expect(first).toMatchObject({ steps: [{ botId: winner }], leftOut: [] });
});

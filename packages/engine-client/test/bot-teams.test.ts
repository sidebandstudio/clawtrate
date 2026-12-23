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
import * as kept from "../../engine/src/bots/teams.ts";
import * as wire from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { NotAvailable } from "../src/index.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const settings = (more: Partial<BotTeamSettings> & Pick<BotTeamSettings, "members">) => ({
  name: "Homes",
  goal: "Find a flat.",
  example: "",
  leadBotId: more.members[0]!.botId,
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
      ...{ leadBotId: pip, revision: 1, chatKey: null, members },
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

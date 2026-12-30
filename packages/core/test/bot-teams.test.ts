// A bot team in the app: who is shown and in which order, what New team refuses before it asks the
// engine, and which commands the bridge lets through.
import { describe, expect, it } from "vitest";
import {
  BOT_TEAM_GOAL_MAX_CHARS,
  BOT_TEAM_NAME_MAX_CHARS,
  BOT_TEAM_ROLE_MAX_CHARS,
  BOT_TEAM_WORDS,
  boundHistoryBriefs,
  type TranscriptItem,
  botTeamCountProblem,
  botTeamNameProblem,
  botTeamRows,
  enforceState,
  initialState,
  parseBridgeCommand,
  type Bot,
  type BotTeam,
} from "../src/index.ts";

const bots = [
  { id: "pip", name: "Pip" },
  { id: "june", name: "June" },
] as Bot[];
const homes: BotTeam = {
  id: "homes",
  name: "Homes",
  goal: null,
  leadBotId: "june",
  example: null,
  revision: 1,
  route: "lead",
  chatKey: null,
  members: [
    { botId: "pip", role: "Reads" },
    { botId: "otto", role: "", removed: "Otto" },
    { botId: "june", role: "Decides" },
  ],
};

describe("a bot team in the app", () => {
  it("#4322: its lead comes first, and a removed bot keeps its name without a bot", () => {
    expect(
      botTeamRows(homes, bots).map(({ name, lead, bot }) => [name, lead, bot?.id ?? null]),
    ).toEqual([
      ["June", true, "june"],
      ["Pip", false, "pip"],
      ["Otto", false, null],
    ]);
  });

  it("#4322: a name is needed and is no other team's in any case, but may stay its own", () => {
    expect(botTeamNameProblem("  ", [homes], null)).toBe(BOT_TEAM_WORDS.unnamed);
    expect(botTeamNameProblem(" hoMES ", [homes], null)).toBe(BOT_TEAM_WORDS.nameTaken);
    expect(botTeamNameProblem("homes", [homes], "homes")).toBeNull();
    expect(botTeamNameProblem("Flats", [homes], null)).toBeNull();
  });

  it("#4322: a team has two to six bots", () => {
    expect([1, 2, 6, 7].map(botTeamCountProblem)).toEqual([
      BOT_TEAM_WORDS.tooFew,
      null,
      null,
      BOT_TEAM_WORDS.tooMany,
    ]);
  });

  it("#4322: the bridge takes a whole team, and refuses one that is not", () => {
    const team = {
      ...{ name: "Homes", goal: "", example: "", leadBotId: "pip", route: "open" },
      members: [
        { botId: "pip", role: "" },
        { botId: "june", role: "Decides" },
      ],
    };
    const stamp = { gatewayId: "g", target: 1 };
    const create = { type: "createBotTeam", team, stamp };
    expect(parseBridgeCommand(create)).toEqual(create);
    const refused = [
      { ...team, name: 7 },
      { ...team, route: "whispered" },
      { ...team, name: "n".repeat(161) },
      { ...team, goal: "g".repeat(601) },
      { ...team, members: "pip" },
      { ...team, members: [{ botId: "pip", role: "r".repeat(257) }] },
      { ...team, members: Array.from({ length: 7 }, (_, n) => ({ botId: `b${n}`, role: "" })) },
    ];
    for (const each of refused)
      expect(() => parseBridgeCommand({ ...create, team: each })).toThrow();
  });

  it("#4322: what the engine takes at its longest is kept whole in the state, quotes and all", () => {
    const words = (length: number) => '"\\\n\u0001'.repeat(length).slice(0, length);
    const team: BotTeam = {
      id: "team-1",
      name: words(BOT_TEAM_NAME_MAX_CHARS),
      goal: words(BOT_TEAM_GOAL_MAX_CHARS),
      example: words(BOT_TEAM_GOAL_MAX_CHARS),
      leadBotId: "pip",
      revision: 1,
      route: "open",
      chatKey: null,
      members: ["pip", "june"].map((botId) => ({ botId, role: words(BOT_TEAM_ROLE_MAX_CHARS) })),
    };
    expect(enforceState({ ...initialState, botTeams: [team] }).botTeams).toEqual([team]);
  });
});

it("#8116: Start carries only the chosen step and helper ids, never replacement text", () => {
  const press = {
    type: "startBotTeamPlan",
    messageId: "message",
    planId: "plan",
    stamp: { gatewayId: "g", target: 1 },
    steps: [{ id: "first", botId: "june" }],
  };
  expect(parseBridgeCommand(press)).toEqual(press);
  for (const steps of [
    [],
    [{ ...press.steps[0], brief: "New words" }],
    Array(6).fill(press.steps[0]),
  ])
    expect(() => parseBridgeCommand({ ...press, steps })).toThrow();
});

it("#8116: a full history keeps the latest plan whole and leaves the engine's cached steps intact", () => {
  const items = Array.from({ length: 200 }, (_, i): TranscriptItem => ({
    role: "system",
    id: String(i),
    timestamp: i,
    model: null,
    blocks: [],
    engineLine: {
      kind: "team-plan",
      botId: "pip",
      teamId: "homes",
      planId: String(i),
      turnId: String(i),
      open: false,
      receipt: {
        steps: Array.from({ length: 5 }, (_, j) => ({
          id: String(j),
          botId: "june",
          name: "June",
          taskId: "listings",
        })),
        leftOut: [],
      },
      steps: Array.from({ length: 5 }, (_, j) => ({
        id: String(j),
        botId: "june",
        name: "June",
        brief: '"'.repeat(3998),
      })),
    },
  }));
  const kept = boundHistoryBriefs(items);
  expect(kept.at(-1)).toEqual(items.at(-1));
  expect(kept[0]?.engineLine).toMatchObject({
    steps: [],
    receipt: { steps: Array(5).fill(expect.anything()) },
  });
  expect(items[0]?.engineLine).toMatchObject({ steps: Array(5).fill(expect.anything()) });
});

// The chosen name, and who was in each chat when it began.
import type { Bot, BotTeam, Task, TeamChat } from "@clawtrate/core";
import { expect, it } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "../../engine-client/test/engine.ts";
import { railTaskTitles } from "../src/rail-task-title.ts";
import {
  act,
  drawRail,
  pressBot,
  setUpRailWorld,
  taskBlock,
  textOf,
  waitUntil,
} from "./rail-harness.ts";

setUpRailWorld();

const bots = ["Lark", "Moss", "Reed", "Wren"].map(
  (name) => ({ id: name.toLowerCase(), name }) as Bot,
);
const team = { id: "parcel", name: "Parcel", members: [] as BotTeam["members"] } as BotTeam;
const chat = (
  key: string,
  botIds: string[],
  { title = "Parcel", teamId = "parcel", route = "open" as TeamChat["route"] } = {},
) => ({ key, title, teamChat: { teamId, route, botIds, atWork: false } }) as Task;
const names = (tasks: Task[], teams: BotTeam[] | undefined = [team], known = bots) =>
  tasks.map(railTaskTitles(tasks, known, teams));

it("#6796: a single chat keeps its team name, including on another computer", () => {
  expect(names([chat("a", ["lark", "moss"])])).toEqual(["Parcel"]);
  expect(names([chat("a", ["lark", "moss"])], [])).toEqual(["Parcel"]);
});

it("#6675: a chat without a name lists its bots, lead first", () => {
  const unnamed = (ids: string[]) => names([chat("a", ids, { title: "" })], []);
  expect(unnamed(["lark", "moss"])).toEqual(["Lark and Moss"]);
  expect(unnamed(["lark", "moss", "reed"])).toEqual(["Lark, Moss and Reed"]);
  // Main and any other task keep their names.
  expect(names([{ title: "", isMain: true } as Task, { title: "Boxes" } as Task])).toEqual([
    "Main",
    "Boxes",
  ]);
});

it("#6675: where chats of a team differ comes before a full row cuts the name", () => {
  const swapped = [chat("a", ["lark", "moss", "reed"]), chat("b", ["lark", "moss", "wren"])];
  expect(names(swapped)).toEqual(["Parcel · Lark, Reed and Moss", "Parcel · Lark, Wren and Moss"]);
});

it("#6675: chats with the same bots say what else tells them apart", () => {
  const pair = ["lark", "moss"];
  expect(names([chat("a", pair, { route: "lead" }), chat("b", pair)])).toEqual([
    "Parcel · Through the lead · Lark and Moss",
    "Parcel · Team chat · Lark and Moss",
  ]);
  const other = chat("b", pair, { title: "Returns", teamId: "returns" });
  const teams = [team, { ...team, id: "returns", name: "Returns" }];
  expect(names([chat("a", pair), other], teams)).toEqual(["Parcel", "Returns"]);
});

it("#6675: a name the person gave a team chat stays, and a renamed team's chats still differ", () => {
  const mine = chat("a", ["lark", "moss"], { title: "Friday count" });
  expect(names([mine, chat("b", ["lark", "reed"])])).toEqual(["Friday count", "Parcel"]);
  // Both began under the team's earlier name.
  const both = [chat("a", ["lark", "moss"]), chat("b", ["lark", "reed"])];
  expect(names(both, [{ ...team, name: "Orders" }])).toEqual([
    "Orders · Lark and Moss",
    "Orders · Lark and Reed",
  ]);
});

it("#6675: a bot the app has no name for is counted, never called by its id", () => {
  const known = bots.slice(0, 1);
  const unnamed = { ...team, name: "" };
  const pair = chat("a", ["lark", "moss"], { title: "" });
  const three = chat("a", ["lark", "moss", "reed"], { title: "" });
  expect(names([pair], [unnamed], known)).toEqual(["Lark and another bot"]);
  expect(names([three], [unnamed], known)).toEqual(["Lark and 2 other bots"]);
  const kept = { ...unnamed, members: [{ botId: "moss", role: "", removed: "Moss" }] } as BotTeam;
  expect(names([pair], [kept], known)).toEqual(["Lark and Moss"]);
});

/** Lark's team with Moss, its chat, then the chat it has once Reed took Moss's place. */
async function swapped(me: Peer) {
  const [lark, moss, reed] = await Promise.all(["Lark", "Moss", "Reed"].map((n) => bot(me, n)));
  const at = stamp(me.client);
  const settings = (helper: string) => ({
    ...{ name: "Parcel", goal: "", example: "", leadBotId: lark!, route: "open" as const },
    members: [lark!, helper].map((botId) => ({ botId, role: "" })),
  });
  const { teamId } = await me.apply({
    ...{ type: "createBotTeam", team: settings(moss!), stamp: at },
  });
  const earlier = await me.apply({ type: "openBotTeamChat", teamId, stamp: at });
  const { revision } = await until(me.client, (state) => state.botTeams?.[0]);
  await me.apply({
    ...{ type: "updateBotTeam", teamId, revision, team: settings(reed!), stamp: at },
  });
  await until(me.client, (state) => state.botTeams?.[0]?.chatKey === null);
  const now = await me.apply({ type: "openBotTeamChat", teamId, stamp: at });
  return { lark: lark!, earlier: earlier.key, now: now.key };
}

it("#6796: after a swap each row says who it reaches, by sight and to a screen reader, also once a reply moves it", async () => {
  const { address, clock } = await engine([[{ type: "say", pieces: ["Counted."] }]]);
  const me = await peer(address);
  const { lark, earlier, now } = await swapped(me);
  const tree = await drawRail(me);
  await pressBot(tree, lark);
  const rows = () =>
    taskBlock(tree)!
      .findAll((node) => node.type === "button" && node.props["data-testid"] === "task")
      .map((row) => [
        row.props["data-key"],
        row.props["aria-label"],
        textOf(row.findAllByProps({ className: "task-title" })[0]!),
      ]);
  const said = () => new Map(rows().map(([key, label, title]) => [key, [label, title]]));
  expect(rows().map(([key]) => key)).toEqual([now, earlier]);
  const expected = new Map([
    [now, ["Parcel · Lark and Reed", "Parcel · Lark and Reed"]],
    [earlier, ["Parcel · Lark and Moss", "Parcel · Lark and Moss"]],
  ]);
  expect(said()).toEqual(expected);
  clock.advance(1_000);
  await me.apply({ type: "openSession", key: earlier });
  await until(me.client, (state) => state.transcripts[earlier]?.status === "ready");
  await me.apply({
    ...{ type: "sendMessage", key: earlier, text: "Count the boxes" },
    ...{ mode: "auto", attachmentIds: [] },
  });
  await waitUntil(() => rows()[0]![0] === earlier, "the reply to move its row");
  expect(said()).toEqual(expected);
  await act(async () => tree.unmount());
});

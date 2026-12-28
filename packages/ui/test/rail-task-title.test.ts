// What the sidebar calls a bot team's chats: by who is in each, as it began.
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

it("#6675: a team chat is named after the bots in it, its lead first, also with only one", () => {
  expect(names([chat("a", ["lark", "moss"])])).toEqual(["Lark and Moss"]);
  expect(names([chat("a", ["lark", "moss", "reed"])])).toEqual(["Lark, Moss and Reed"]);
  // Main and any other task keep their names.
  expect(names([{ title: "", isMain: true } as Task, { title: "Boxes" } as Task])).toEqual([
    "Main",
    "Boxes",
  ]);
});

it("#6675: where chats of a team differ comes before a full row cuts the name", () => {
  const swapped = [chat("a", ["lark", "moss", "reed"]), chat("b", ["lark", "moss", "wren"])];
  expect(names(swapped)).toEqual(["Lark, Reed and Moss", "Lark, Wren and Moss"]);
});

it("#6675: chats with the same bots say what else tells them apart", () => {
  const pair = ["lark", "moss"];
  expect(names([chat("a", pair, { route: "lead" }), chat("b", pair)])).toEqual([
    "Through the lead · Lark and Moss",
    "Team chat · Lark and Moss",
  ]);
  const other = chat("b", pair, { title: "Returns", teamId: "returns" });
  const teams = [team, { ...team, id: "returns", name: "Returns" }];
  expect(names([chat("a", pair), other], teams)).toEqual([
    "Parcel · Lark and Moss",
    "Returns · Lark and Moss",
  ]);
});

it("#6675: a name the person gave a team chat stays, and a renamed team's chats still differ", () => {
  const mine = chat("a", ["lark", "moss"], { title: "Friday count" });
  expect(names([mine, chat("b", ["lark", "reed"])])).toEqual(["Friday count", "Lark and Reed"]);
  // Both began under the team's earlier name.
  const both = [chat("a", ["lark", "moss"]), chat("b", ["lark", "reed"])];
  expect(names(both, [{ ...team, name: "Orders" }])).toEqual(["Lark and Moss", "Lark and Reed"]);
});

it("#6675: a bot the app has no name for is counted, never called by its id", () => {
  const known = bots.slice(0, 1);
  expect(names([chat("a", ["lark", "moss"])], [team], known)).toEqual(["Lark and another bot"]);
  expect(names([chat("a", ["lark", "moss", "reed"])], [team], known)).toEqual([
    "Lark and 2 other bots",
  ]);
  const kept = { ...team, members: [{ botId: "moss", role: "", removed: "Moss" }] } as BotTeam;
  expect(names([chat("a", ["lark", "moss"])], [kept], known)).toEqual(["Lark and Moss"]);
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

it("#6675: after a swap each row says who it reaches, by sight and to a screen reader, also once a reply moves it", async () => {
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
  expect(said()).toEqual(
    new Map([
      [now, ["Lark and Reed", "Lark and Reed"]],
      [earlier, ["Lark and Moss", "Lark and Moss"]],
    ]),
  );
  clock.advance(1_000);
  await me.apply({ type: "openSession", key: earlier });
  await until(me.client, (state) => state.transcripts[earlier]?.status === "ready");
  await me.apply({
    ...{ type: "sendMessage", key: earlier, text: "Count the boxes" },
    ...{ mode: "auto", attachmentIds: [] },
  });
  await waitUntil(() => rows()[0]![0] === earlier, "the reply to move its row");
  expect(said().get(earlier)![1]).toBe("Lark and Moss");
  expect(said().get(now)![1]).toBe("Lark and Reed");
  await act(async () => tree.unmount());
});

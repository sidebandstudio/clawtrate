// A chat's recorded title everywhere it is named, and what tells chats of one title apart.
import type { Bot, BotTeam, Task, TeamChat } from "@clawtrate/core";
import { expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "../../engine-client/test/engine.ts";
import { needsYouRows } from "../src/needs-you/fold.ts";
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

// A question is drawn over the whole app: here in its place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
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
  const tasks = [mine, chat("b", ["lark", "reed"])];
  for (const teams of [[team], [], [{ ...team, name: "Orders" }]])
    expect(names(tasks, teams)).toEqual(["Friday count", "Parcel"]);
  // The engine gave both the team's new name.
  const title = "Orders";
  const both = [chat("a", ["lark", "moss"], { title }), chat("b", ["lark", "reed"], { title })];
  expect(names(both, [{ ...team, name: title }])).toEqual([
    "Orders · Lark and Moss",
    "Orders · Lark and Reed",
  ]);
});

it("#6796: chats of two teams with one title and the same bots say which team", () => {
  const pair = ["lark", "moss"];
  const tasks = [chat("a", pair), chat("b", pair, { teamId: "returns" })];
  expect(names(tasks, [team, { ...team, id: "returns", name: "Returns" }])).toEqual([
    "Parcel · Lark and Moss",
    "Parcel · Returns · Lark and Moss",
  ]);
});

it("#6796: Needs you calls a team chat as its row does", () => {
  const waits = (key: string, botIds: string[], title?: string) => ({
    ...chat(key, botIds, { ...(title !== undefined && { title }) }),
    status: "waiting" as const,
    asking: { requestId: key, kind: "question" as const, prompt: "Which?", createdAt: 1 },
  });
  const tasks = [
    waits("a", ["lark", "moss"]),
    waits("b", ["lark", "reed"]),
    waits("c", ["lark", "wren"], "Friday count"),
  ];
  const rows = needsYouRows(bots, { lark: tasks }, [team]);
  expect(rows.map((row) => row.taskTitle)).toEqual(names(tasks));
  expect(rows.map((row) => row.taskTitle)).toEqual([
    "Parcel · Lark and Moss",
    "Parcel · Lark and Reed",
    "Friday count",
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

it("#6796: after a rename the menu, the questions before deleting and settling, and what they say name the row pressed", async () => {
  const waits = { type: "ask", id: "q", kind: "question", prompt: "Which box?" } as const;
  const { address } = await engine([[waits]]);
  const me = await peer(address);
  const { lark, earlier, now } = await swapped(me);
  const { id, revision, goal, example, route, members } = me.client.state.botTeams![0]!;
  const settings = { name: "Orders", goal: goal ?? "", example: example ?? "", leadBotId: lark };
  await me.apply({
    ...{ type: "updateBotTeam", teamId: id, revision, stamp: stamp(me.client) },
    team: { ...settings, route, members },
  });
  await until(me.client, (s) => s.tasksByBot[lark]?.every((t) => t.isMain || t.title === "Orders"));
  await me.apply({ type: "openSession", key: now });
  await until(me.client, (s) => s.transcripts[now]?.status === "ready");
  await me.apply({ type: "sendMessage", key: now, text: "Go", mode: "auto", attachmentIds: [] });
  await until(me.client, (s) => s.tasksByBot[lark]?.some((t) => t.key === now && t.asking));
  const tree = await drawRail(me);
  await pressBot(tree, lark);
  const rect = { left: 0, right: 200, top: 0, bottom: 30, width: 200, height: 30 };
  const currentTarget = { getBoundingClientRect: () => rect, closest: () => null };
  const at = { currentTarget, clientX: 1, clientY: 1, preventDefault() {}, stopPropagation() {} };
  const row = (key: string) =>
    taskBlock(tree)!.findAllByProps({ "data-testid": "task", "data-key": key })[0];
  const menu = (key: string) =>
    act(async () => (row(key)!.props.onContextMenu as (event: unknown) => void)(at));
  const press = async (label: string) => {
    const [button] = tree.root.findAll(
      (node) => node.type === "button" && textOf(node).startsWith(label),
    );
    await act(async () => (button!.props.onClick as (event: unknown) => void)(at));
  };
  const asked = () =>
    tree.root.findAllByProps({ id: "rail-dialog-title" }).map((title) => textOf(title))[0] ?? "";

  // The chat that waits stands in Needs you under the same name.
  const [needs] = tree.root.findAllByProps({ "data-testid": "rail-need" });
  expect(needs!.props["aria-label"]).toContain(" From Lark · Orders · Lark and Reed. ");
  await menu(now);
  expect(tree.root.findAllByProps({ label: "Orders · Lark and Reed" })).not.toHaveLength(0);
  await press("Stop and settle…");
  await waitUntil(() => asked() !== "", "the question before settling");
  expect(asked()).toBe("Stop and settle “Orders · Lark and Reed”?");
  await press("Cancel");
  await menu(earlier);
  await press("Delete…");
  await waitUntil(() => asked() !== "", "the question before deleting");
  expect(asked()).toBe("Delete “Orders · Lark and Moss”?");
  await press("Cancel");

  // A name the person gives is said as it is, and the other needs its bots no longer.
  const label = "Friday count";
  await me.apply({ type: "renameTask", key: earlier, label, stamp: stamp(me.client) });
  await waitUntil(() => row(earlier)!.props["aria-label"] === "Friday count", "the typed name");
  expect(row(now)!.props["aria-label"]).toMatch(/^Orders,/);
  await menu(earlier);
  await press("SettleFind it again");
  await waitUntil(() => row(earlier) === undefined, "the chat to settle");
  const [notice] = tree.root.findAllByProps({ "data-testid": "rail-notice" });
  expect(textOf(notice!)).toContain("Settled “Friday count”");
  await act(async () => tree.unmount());
});

it("#6796: renaming a one-chat team frees its old name for another team with the same bots", async () => {
  const { address } = await engine([[{ type: "say", pieces: ["Done."] }]]);
  const me = await peer(address);
  const lead = await bot(me, "Lark");
  const helper = await bot(me, "Moss");
  const at = stamp(me.client);
  const settings = (name: string) => ({
    ...{ name, goal: "", example: "", leadBotId: lead, route: "lead" as const },
    members: [lead, helper].map((botId) => ({ botId, role: "" })),
  });
  const open = async () => {
    const { teamId } = await me.apply({
      ...{ type: "createBotTeam", team: settings("Parcel"), stamp: at },
    });
    const { key } = await me.apply({ type: "openBotTeamChat", teamId, stamp: at });
    const team = await until(me.client, (s) => s.botTeams?.find((t) => t.chatKey === key));
    return { teamId, key, revision: team.revision };
  };
  const first = await open();
  const tree = await drawRail(me);
  await pressBot(tree, lead);
  const rows = () => taskBlock(tree)!.findAllByProps({ "data-testid": "task" });
  const labels = () =>
    rows().map((row) => [
      row.props["data-key"],
      row.props["aria-label"],
      textOf(row.findAllByProps({ className: "task-title" })[0]!),
    ]);
  expect(labels()).toEqual([[first.key, "Parcel", "Parcel"]]);
  await act(async () => {
    await me.apply({
      type: "updateBotTeam",
      ...{ teamId: first.teamId, revision: first.revision, team: settings("Orders"), stamp: at },
    });
    await until(me.client, (s) => s.tasksByBot[lead]?.some((t) => t.title === "Orders"));
  });
  expect(labels()).toEqual([[first.key, "Orders", "Orders"]]);
  const second = await open();
  await waitUntil(() => rows().length === 2, "both team chats");
  expect(labels()).toEqual(
    expect.arrayContaining([
      [first.key, "Orders", "Orders"],
      [second.key, "Parcel", "Parcel"],
    ]),
  );
  for (const [name, chat] of [
    ["Orders", first],
    ["Parcel", second],
  ] as const) {
    const row = rows().find((row) => row.props["aria-label"] === name)!;
    await act(async () => (row.props.onClick as () => void)());
    const key = rows().find((row) => row.props["aria-current"])!.props["data-key"] as string;
    expect(key).toBe(chat.key);
    await me.apply({ type: "openSession", key });
    await until(me.client, (s) => s.transcripts[key]?.status === "ready");
    await me.apply({
      ...{ type: "sendMessage", key, text: `Count for ${name}`, mode: "auto", attachmentIds: [] },
    });
    await until(me.client, (s) =>
      s.tasksByBot[lead]?.some((t) => t.key === key && t.status === "done"),
    );
    const state = me.client.state;
    expect(state.tasksByBot[lead]?.find((t) => t.key === key)?.teamChat?.teamId).toBe(chat.teamId);
    const sent = state.transcripts[key]!.items.filter((item) => item.role === "user");
    expect(sent).toMatchObject([{ blocks: [{ kind: "text", text: `Count for ${name}` }] }]);
  }
  await act(async () => tree.unmount());
});

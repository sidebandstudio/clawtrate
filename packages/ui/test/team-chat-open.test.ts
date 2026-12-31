// Who can see this? and the page it opens, with a bridge whose replies can arrive in either order.
import {
  initialState,
  type Bot,
  type BotTeam,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { OpenSettings } from "../src/settings-close.ts";
import { BotTeamsSection } from "../src/settings/BotTeams.tsx";
import { TeamHeading } from "../src/TeamChat.tsx";
import {
  act,
  create,
  setUpRailWorld,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

const bots = ["one", "two", "three"].map((id) => ({ id, name: id }) as Bot);
const a: BotTeam = {
  id: "a",
  name: "First",
  leadBotId: "one",
  goal: null,
  route: "lead",
  example: "First example",
  revision: 1,
  chatKey: "a1",
  members: [
    { botId: "one", role: "" },
    { botId: "two", role: "" },
  ],
};
const b: BotTeam = {
  ...a,
  id: "b",
  name: "Second",
  leadBotId: "two",
  route: "open",
  example: "Second example",
  chatKey: "b1",
};

function listed(teams: BotTeam[] = [a, b]): ClawtrateState {
  const task = (team: BotTeam, botIds: string[]) =>
    ({
      key: team.chatKey,
      botId: team.leadBotId,
      teamChat: { teamId: team.id, route: team.route, botIds, atWork: false },
    }) as Task;
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      connectedAt: 1,
      gatewayId: "engine",
      engine: true,
      botTeams: true,
      canManage: true,
      canOperate: true,
    },
    botTeams: teams,
    bots,
    tasksByBot: { one: [task(a, ["one", "two"])], two: [task(b, ["two", "one"])] },
  };
}

async function page(first = listed(), fromChat = true) {
  let state = first;
  const opened: string[] = [];
  const calls: string[] = [];
  const waiting = [a, b].map(() => Promise.withResolvers<{ key: string; botId: string }>());
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: (command: BridgeCommand) => {
      calls.push(command.type === "openBotTeamChat" ? command.teamId : command.type);
      return waiting[calls.length - 1]!.promise;
    },
  } as unknown as ClawtrateBridge;
  const openedAtRef = { current: null as string | null };
  let tree!: Renderer;
  const button = (id: string) =>
    tree.root.findAll((n) => n.type === "button" && n.props["data-testid"] === id)[0];
  const click = (node: Instance) =>
    act(async () => {
      expect(node.props.disabled).not.toBe(true);
      (node.props.onClick as () => void)();
    });
  if (fromChat) {
    const heading = createElement(TeamHeading, {
      team: b,
      chat: listed().tasksByBot.two![0]!.teamChat!,
      lead: bots[1]!,
      machine: undefined,
      savedAt: null,
    });
    const children = createElement(OpenSettings.Provider, {
      children: heading,
      value: (section, _, row) => {
        expect(section).toBe("teams");
        openedAtRef.current = row ?? null;
      },
    });
    await act(async () => {
      tree = create(createElement(BridgeProvider, { bridge, children }));
    });
    await click(button("team-heading")!);
    await click(tree.root.findAll((n) => n.type === "button" && textOf(n) === "Bot teams")[0]!);
  }
  const draw = () =>
    act(async () => {
      const children = createElement(BotTeamsSection, {
        announce: () => {},
        openedAtRef,
        onOpenTask: (botId, key, words) => opened.push([botId, key, words].join("/")),
      });
      const element = createElement(BridgeProvider, { bridge, children });
      if (tree) tree.update(element);
      else tree = create(element);
    });
  await draw();
  return {
    calls,
    opened,
    button,
    draw,
    title: () => tree.root.findAllByProps({ id: "sp-team-name" }).map(textOf),
    change: (next: ClawtrateState) => void (state = next),
    press: (id: string) => click(button(id)!),
    leave: () => act(async () => tree.unmount()),
    choose: (id: string) =>
      act(async () => {
        const picker = tree.root.findAllByProps({ testId: "choose-team" })[0]!;
        (picker.props.onChoose as (value: string) => void)(id);
      }),
    reply: (index: number, team: BotTeam) =>
      act(async () => waiting[index]!.resolve({ key: team.chatKey!, botId: team.leadBotId! })),
  };
}

it("#6517: Who can see this opens its exact team in either order and ordinary Settings starts at the first", async () => {
  for (const order of [
    [a, b],
    [b, a],
  ]) {
    const view = await page(listed(order));
    expect(view.title()).toEqual([b.name]);
    expect(view.calls).toEqual([]);
    await view.press("open-team-chat");
    await view.reply(0, b);
    expect(view.calls).toEqual([b.id]);
    expect(view.opened).toEqual(["two/b1/"]);
    expect((await page(listed(order), false)).title()).toEqual([order[0]!.name]);
  }
});

it("#6517: an unconfirmed team waits for its id and never selects a replacement with its name", async () => {
  const waiting = listed();
  delete waiting.botTeams;
  const view = await page(waiting);
  expect(view.title()).toEqual([]);
  view.change(listed([{ ...a, name: b.name }]));
  await view.draw();
  expect(view.title()).toEqual([]);
  expect(view.button("open-team-chat")).toBeUndefined();
  expect(view.button("try-in-chat")).toBeUndefined();
  view.change(listed([a, { ...b, name: "Renamed" }]));
  await view.draw();
  expect(view.title()).toEqual(["Renamed"]);
  expect(view.calls).toEqual([]);
});

it("#6517: the newer choice wins in either reply order and leaving cancels an open", async () => {
  for (const first of [0, 1]) {
    const view = await page();
    await view.press("try-in-chat");
    await view.choose(a.id);
    await view.press("open-team-chat");
    expect(view.calls).toEqual([b.id, a.id]);
    await view.reply(first, first === 0 ? b : a);
    if (first === 0) expect(view.button("open-team-chat")!.props.disabled).toBe(true);
    await view.reply(1 - first, first === 0 ? a : b);
    expect(view.opened).toEqual(["one/a1/"]);
  }
  const switched = await page();
  await switched.press("try-in-chat");
  await switched.choose(a.id);
  await switched.choose(b.id);
  await switched.reply(0, b);
  expect(switched.opened).toEqual([]);
  const view = await page();
  await view.press("try-in-chat");
  await view.leave();
  await view.reply(0, b);
  expect(view.opened).toEqual([]);
});

it("#6517: a changed audience or lost rights leave the draft alone before and after the request", async () => {
  const state = listed();
  const task = state.tasksByBot.two![0]!;
  const chat = task.teamChat!;
  for (const changed of [
    listed([a, { ...b, revision: 2 }]),
    listed([a, { ...b, route: "lead" }]),
    listed([a, { ...b, leadBotId: "one" }]),
    listed([a, { ...b, members: [b.members[1]!, { botId: "three", role: "" }] }]),
    listed([a, { ...b, chatKey: "other" }]),
    listed([a]),
    { ...state, connection: { ...state.connection, canOperate: false } },
    { ...state, connection: { ...state.connection, canManage: false } },
    { ...state, connection: { ...state.connection, connectedAt: 2 } },
    { ...state, connection: { ...state.connection, onlyReads: true as const } },
    { ...state, tasksByBot: { two: [{ ...task, cantWrite: true as const }] } },
    { ...state, tasksByBot: {} },
    ...[{ teamId: a.id }, { botIds: ["two", "three"] }, { botIds: ["one", "two"] }].map(
      (change) => ({
        ...state,
        tasksByBot: { two: [{ ...task, teamChat: { ...chat, ...change } }] },
      }),
    ),
  ]) {
    for (const before of [true, false]) {
      const view = await page();
      if (before) view.change(changed);
      await view.press("try-in-chat");
      if (!before) {
        view.change(changed);
        await view.reply(0, b);
      }
      expect(view.calls).toEqual(before ? [] : [b.id]);
      expect(view.opened).toEqual([]);
      await view.leave();
    }
  }
});

it("#6517: a first chat takes the example only after the team and task confirm the same audience", async () => {
  for (const confirmed of [true, false]) {
    const view = await page(listed([a, { ...b, chatKey: null }]));
    await view.press("try-in-chat");
    if (confirmed) view.change(listed());
    await view.reply(0, b);
    expect(view.calls).toEqual([b.id]);
    expect(view.opened).toEqual(confirmed ? ["two/b1/Second example"] : []);
  }
});

it("#6517: a read-only chat still opens without asking for a new chat or inserting an example", async () => {
  const state = listed();
  state.connection.onlyReads = true;
  const view = await page(state, false);
  expect(view.button("try-in-chat")).toBeUndefined();
  await view.press("open-team-chat");
  expect(view.calls).toEqual([]);
  expect(view.opened).toEqual(["one/a1/"]);
});

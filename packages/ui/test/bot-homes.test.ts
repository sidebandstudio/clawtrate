import {
  CONNECTION_CHANGED,
  initialState,
  type BotHome,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { remember } from "../src/bots/memory.ts";
import { NewBot } from "../src/bots/NewBot.tsx";
import { Select } from "../src/bots/parts.tsx";
import { BridgeProvider, useBridge } from "../src/bridge.tsx";
import { homeName, namesHomes } from "../src/computer-title.ts";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

it("#3721: a late submit or approval from the previous machine cannot reach a matching task", async () => {
  let state: ClawtrateState = { ...initialState, botHomeId: "here" };
  const send = vi.fn(async () => {});
  const invoke = vi.fn(async () => {});
  const host = {
    getState: () => state,
    subscribe: () => () => {},
    send,
    invoke,
  } as unknown as ClawtrateBridge;
  let drawn!: ClawtrateBridge;
  function Controls() {
    drawn = useBridge();
    return null;
  }
  let tree!: Renderer;
  await act(() => {
    tree = create(
      createElement(BridgeProvider, { bridge: host, children: createElement(Controls) }),
    );
  });
  const key = "agent:otto:main";
  state = { ...state, botHomeId: "studio" };
  await expect(
    drawn.send({ type: "sendMessage", key, text: "Local draft", mode: "auto", attachmentIds: [] }),
  ).rejects.toThrow(CONNECTION_CHANGED);
  await expect(
    drawn.invoke({
      type: "resolveApproval",
      key,
      approvalId: "same",
      decision: "allow-once",
      expiresInDays: null,
    }),
  ).rejects.toThrow(CONNECTION_CHANGED);
  state = {
    ...state,
    botHomeId: "here",
    connection: { ...state.connection, status: "connected", gatewayId: "one" },
    botHomes: [
      { id: "here", name: "This Mac", current: true, connected: false, bots: [], tasksByBot: {} },
    ],
  };
  await expect(drawn.invoke({ type: "newTask", botId: "otto", label: null })).rejects.toThrow(
    CONNECTION_CHANGED,
  );
  state = { ...state, botHomes: [{ ...state.botHomes![0]!, connected: true, gatewayId: "two" }] };
  await expect(drawn.invoke({ type: "newTask", botId: "otto", label: null })).rejects.toThrow(
    CONNECTION_CHANGED,
  );
  expect(send).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
  await act(() => tree.unmount());
});

it("#4124: until when the app's own bots work stands apart from the computer's name", () => {
  expect(homeName("This Mac, while Clawtrate is open")).toEqual({
    name: "This Mac",
    until: "while Clawtrate is open",
  });
  // A person's own name, or a computer's, stays as it is written.
  expect(homeName("studio, upstairs")).toEqual({ name: "studio, upstairs" });
  expect(homeName("this old Mac")).toEqual({ name: "this old Mac" });
});

it("#4124: the bots say which computer they are on unless the app's own engine beside this Mac's is empty", () => {
  const bots = [{ id: "otto", name: "Otto" }] as unknown as BotHome["bots"];
  const home = (id: string, more: Partial<BotHome>): BotHome => ({
    ...{ id, name: id, kind: "code", current: false, connected: true, bots, tasksByBot: {} },
    ...more,
  });
  const own = home("own", { kind: "here" });
  const empty = home("own", { kind: "here", bots: [] });
  const thisMac = home("background", { thisMac: true });
  const studio = home("studio", {});
  expect(namesHomes(undefined)).toBe(false);
  expect(namesHomes([own, thisMac])).toBe(true);
  expect(namesHomes([empty, thisMac])).toBe(false);
  // With a third computer there is one to tell apart.
  expect(namesHomes([empty, thisMac, studio])).toBe(true);
  // Beside any other computer it is as it was.
  expect(namesHomes([empty, studio])).toBe(true);
});

describe("New bot, with a draft for a computer that isn't the one in use", () => {
  beforeEach(() => void vi.stubGlobal("innerHeight", 900));
  afterEach(() => void vi.unstubAllGlobals());

  const read = { gatewayId: "gw", target: 1, connectedAt: 1 };
  /** New bot on its last step, its draft kept for the computer `homeId`. */
  async function opened(homeId: string, computer: string, botHomes?: BotHome[]) {
    const draft = { homeId, name: "Ada", job: "Keeps my list.", picture: null, account: null };
    remember("new-bot", { draft: { ...draft, model: null, effort: null }, step: "account" });
    const connection = {
      ...{ ...initialState.connection, ...read, status: "connected" as const },
      ...{ engine: true as const, computer, canOperate: true, canManage: true },
    };
    const state = { ...initialState, connection, botHomeId: "here", ...(botHomes && { botHomes }) };
    const bridge = {
      getState: () => state,
      subscribe: () => () => {},
      send: async () => {},
      invoke: () => new Promise(() => {}),
    } as unknown as ClawtrateBridge;
    let tree!: Renderer;
    await act(async () => {
      tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(NewBot, {
            state,
            info: { readOnly: false } as never,
            first: false,
            onClose: () => {},
            onCreated: () => {},
          }),
        }),
      );
    });
    return tree;
  }

  it.each([
    ["this Mac", "This Mac"],
    ["this old Mac", "this old Mac"],
  ])("#5163: with no list of computers, %s in use is offered as %s", async (computer, shown) => {
    const tree = await opened("gone", computer);
    const [machine] = tree.root.findAll(
      (node) => (node.type as unknown) === Select && node.props.label === "Machine",
    );
    expect(machine!.props.choices).toEqual([{ value: "here", label: shown }]);
    await act(() => tree.unmount());
  });

  it.each([
    [{ name: "This Mac", thisMac: true as const }, "this Mac"],
    [{ name: "This Mac", thisMac: true as const, called: "This Mac" }, "This Mac"],
    // Another computer of that name.
    [{ name: "This Mac" }, "This Mac"],
  ])("#5163: %o is %s on the button that goes there and while it connects", async (names, said) => {
    const home = { connected: true, bots: [], tasksByBot: {}, gatewayId: "gw" };
    const tree = await opened("other", "this Mac", [
      { ...home, id: "here", name: "this Mac", kind: "here", current: true },
      { ...home, id: "other", kind: "code", current: false, ...names },
    ]);
    const [use] = tree.root.findAll(
      (node) => node.type === "button" && textOf(node) === `Use ${said}`,
    );
    await act(async () => (use!.props.onClick as () => void)());
    const waits = tree.root.findAll(
      (node) => node.type === "p" && textOf(node) === `Connecting to ${said}…`,
    );
    expect(waits).toHaveLength(1);
    await act(() => tree.unmount());
  });
});

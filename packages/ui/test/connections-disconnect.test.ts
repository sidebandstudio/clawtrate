import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type GoogleRemovalQuestion,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { useConnectionsSection } from "../src/connections/Connections.tsx";
import { ACCESS_WORDS } from "../src/connections/words.ts";
import { act, create, setUpRailWorld, textOf, type Instance } from "./rail-harness.ts";

setUpRailWorld();

async function disconnect() {
  const state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      google: { groups: ["mail"], disconnect: true },
    },
    connections: {
      reviewed: 1,
      accounts: ["desk", "work"].map((id) => ({
        id,
        address: id + " account",
        state: "connected",
        confirmed: true,
        offered: ["read"],
        grantsKnown: true,
        bots: [],
      })),
    },
  };
  const asked = Promise.withResolvers<GoogleRemovalQuestion>();
  const sent: BridgeCommand[] = [];
  const bridge = {
    info: { kind: "desktop", version: "0.0.0-test" },
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      if (command.type === "listDeletedBots") return { bots: [], wait: false };
      if (command.type === "googleRemovalAsk") {
        sent.push(command);
        return asked.promise;
      }
      if (command.type === "googleRemovalAnswer") sent.push(command);
      return [];
    },
  } as unknown as ClawtrateBridge;
  function Section({ shown }: { shown: boolean }) {
    const { actions, back, body } = useConnectionsSection({
      bots: state.bots,
      back: null,
      announce: () => {},
      shown,
      asked: null,
      engine: undefined,
      openUpdates: () => {},
      notYet: false,
      t3Code: { row: null, missingOn: null },
      openBot: null,
    });
    return createElement("main", null, back, actions, body);
  }
  const view = (shown: boolean) =>
    createElement(BridgeProvider, { bridge, children: createElement(Section, { shown }) });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(view(true));
  });
  const find = (props: Record<string, unknown>) => tree.root.findAllByProps(props);
  const press = (node: Instance) => act(() => (node.props.onClick as () => void)());
  const choose = (name: string) =>
    press(tree.root.findAll((node) => node.type === "button" && textOf(node).startsWith(name))[0]!);
  const more = () => press(find({ "aria-label": ACCESS_WORDS.more })[0]!);
  await press(find({ "data-page": "connection:desk" })[0]!);
  await more();
  await choose("Disconnect Google");
  expect(sent).toMatchObject([{ type: "googleRemovalAsk", connectionId: "desk" }]);
  return {
    more,
    choose,
    sent,
    showing: (id: string) => find({ "data-testid": "connections-" + id }).length > 0,
    close: () => act(() => tree.unmount()),
    show: (shown: boolean) => act(async () => tree.update(view(shown))),
    arrive: () => act(async () => asked.resolve({ kind: "ask", id: "desk-question", waiting: 0 })),
    fail: () => act(async () => asked.reject(new Error("Offline"))),
  };
}

it.each(["question", "failure"])(
  "#7180: a late Disconnect %s leaves the next account's menu open",
  async (answer) => {
    const page = await disconnect();
    await page.more();
    await page.choose("work account");
    await page.more();
    expect(page.showing("more")).toBe(true);
    if (answer === "failure") await page.fail();
    else await page.arrive();
    expect(page.showing("more")).toBe(true);
    expect(page.showing("disconnect")).toBe(false);
    expect(page.sent.slice(1)).toEqual(
      answer === "failure"
        ? []
        : [{ type: "googleRemovalAnswer", id: "desk-question", yes: false }],
    );
  },
);

it("#7180: leaving Connections and coming back drops the pending Disconnect question", async () => {
  const page = await disconnect();
  await page.show(false);
  await page.show(true);
  await page.arrive();
  expect(page.showing("disconnect")).toBe(false);
  expect(page.sent.slice(1)).toEqual([
    { type: "googleRemovalAnswer", id: "desk-question", yes: false },
  ]);
});

it("#7180: staying on the account shows Disconnect and waits for an answer", async () => {
  const page = await disconnect();
  await page.arrive();
  expect(page.showing("disconnect")).toBe(true);
  expect(page.sent).toHaveLength(1);
});

it("#7180: closing Settings declines a late Disconnect question by id", async () => {
  const page = await disconnect();
  await page.close();
  await page.arrive();
  expect(page.sent.slice(1)).toEqual([
    { type: "googleRemovalAnswer", id: "desk-question", yes: false },
  ]);
});

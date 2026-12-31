// Two Settings windows, with a stand-in for the second owner's change and the engine's refusal.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { useConnectionsSection } from "../src/connections/Connections.tsx";
import { ACCESS_WORDS } from "../src/connections/words.ts";
import { act, create, setUpRailWorld, textOf, type Instance } from "./rail-harness.ts";

setUpRailWorld();

const shown = (reviewed: number): ClawtrateState => ({
  ...initialState,
  bots: [{ id: "pip", name: "Pip", permissions: "ask" } as Bot],
  connection: {
    ...initialState.connection,
    status: "connected",
    engine: true,
    google: { groups: ["mail"], disconnect: true },
  },
  connections: {
    reviewed,
    accounts: [
      {
        id: "desk",
        address: "Desk account",
        state: "connected",
        confirmed: true,
        offered: ["read", "draft"],
        grantsKnown: true,
        bots: [
          {
            botId: "pip",
            allowed: reviewed === 1 ? ["read"] : ["read", "draft"],
            renew: [],
            stored: true,
          },
        ],
      },
    ],
  },
});

it.each(["account", "more", "bot"])(
  "#7356: Remove from the %s keeps the choices made in another window while the question stood",
  async (from) => {
    let state = shown(1);
    const sent: BridgeCommand[] = [];
    const changed = "The bot or account has changed.";
    const bridge = {
      info: { kind: "desktop", version: "0.0.0-test" },
      getState: () => state,
      subscribe: () => () => {},
      invoke: async (command: BridgeCommand) => {
        if (command.type === "listDeletedBots") return { bots: [], wait: false };
        if (command.type === "removeGoogleAccess") {
          sent.push(command);
          if (command.reviewed !== state.connections?.reviewed) throw new Error(changed);
        }
        return [];
      },
    } as unknown as ClawtrateBridge;
    function Section() {
      const { actions, body } = useConnectionsSection({
        bots: state.bots,
        back: null,
        announce: () => {},
        shown: true,
        asked: null,
        engine: undefined,
        openUpdates: () => {},
        notYet: false,
        t3Code: { row: null, missingOn: null },
        openBot: null,
      });
      return createElement("main", null, actions, body);
    }
    const view = () => createElement(BridgeProvider, { bridge, children: createElement(Section) });
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(view());
    });
    const find = (props: Record<string, unknown>) => tree.root.findAllByProps(props)[0]!;
    const press = (node: Instance) =>
      act(async () => {
        (node.props.onClick as () => void)();
      });
    const button = (name: string, root = tree.root) =>
      root.findAll((node) => node.type === "button" && textOf(node).startsWith(name))[0]!;
    if (from === "bot") await press(find({ "aria-label": "By bot" }));
    await press(find({ "data-page": from === "bot" ? "connection-bot:pip" : "connection:desk" }));
    const open = async () => {
      if (from === "more") await press(find({ "aria-label": ACCESS_WORDS.more }));
      await press(
        button(
          ACCESS_WORDS.remove("Pip"),
          from === "more" ? find({ "data-testid": "connections-more" }) : tree.root,
        ),
      );
    };
    await open();
    await act(async () => {
      state = shown(2);
      tree.update(view());
    });
    await press(button(ACCESS_WORDS.removeAction));
    expect(sent).toMatchObject([{ connectionId: "desk", botId: "pip", reviewed: 1 }]);
    expect(textOf(find({ "data-testid": "access-answer" }))).toBe(changed);
    expect(find({ "data-testid": "access-draft" }).props["aria-checked"]).toBe(true);
    await open();
    await press(button(ACCESS_WORDS.removeAction));
    expect(sent.map((each) => each.type === "removeGoogleAccess" && each.reviewed)).toEqual([1, 2]);
  },
);

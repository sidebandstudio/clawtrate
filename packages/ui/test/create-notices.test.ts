// #6798: what a bot may do without asking, and what a free model's maker may do with the chats,
// stand right over Create in first setup and on New bot's last step, in the part of the sheet that
// never scrolls, each only while its choice is on. Every name is made up.
import { initialState, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import { createElement, StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import * as forms from "../src/bots/bot-forms.ts";
import { firstDraft } from "../src/bots/first-request.ts";
import { remember } from "../src/bots/memory.ts";
import { ModelPair } from "../src/bots/ModelPair.tsx";
import { NewBot } from "../src/bots/NewBot.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld, textOf, type Instance } from "./rail-harness.ts";

setUpRailWorld();
const trees: ReturnType<typeof create>[] = [];
beforeEach(() => {
  vi.stubGlobal("innerHeight", 700);
  vi.stubGlobal("innerWidth", 1024);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(async () => {
  await act(() => {
    for (const tree of trees.splice(0)) tree.unmount();
  });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const [FREE, PAID] = ["opencode/demo-free", "studio/standard"] as const;
const MAKER = "Free. Its maker may use your chats.";
const WORKS = (computer: string) =>
  `It can change or delete files and run commands on ${computer} without checking with you.`;
const FIRST_WORKS = "This bot can change or delete files and run commands without asking.";

const FIRST_ASKS = "This bot asks before it changes files or runs commands.";

/** First setup, or New bot on Runs on, with OpenCode's paid model chosen. */
async function form(first: boolean, computer: string) {
  const gatewayId = `gw-${first}-${computer}`;
  const read = { gatewayId, target: 1, connectedAt: 9 };
  const connection = {
    ...{ ...initialState.connection, ...read, status: "connected" as const },
    ...{ engine: true as const, computer, canOperate: true, canManage: true },
  };
  const shell = {
    ...{ sequence: 1, tasks: [], bots: [] },
    subscriptions: [
      {
        ...{ id: "opencode", agent: "opencode", name: "Default", isDefault: true, limits: null },
        ...{ out: null, models: [], modelsListed: false, modelsAt: null },
      },
    ],
    agents: [
      {
        ...{ agent: "opencode", state: "ready", modelsListed: true },
        models: [PAID, FREE].map((id) => ({
          ...{
            id,
            name: id,
            isDefault: id === PAID,
            efforts: [],
            defaultEffort: null,
            fast: false,
          },
          ...(id === FREE && { note: MAKER, pickNote: MAKER }),
        })),
      },
    ],
  } as unknown as Parameters<typeof foldAccounts>[1];
  const { accounts } = foldAccounts({ ...initialState, connection }, shell, read, 9);
  const state = {
    ...{ ...initialState, connection, accounts, freeModelChoice: "chosen" },
    engineAgents: [{ agent: "opencode", state: "ready", canAskFirst: true }],
  } as unknown as ClawtrateState;
  remember(firstDraft(gatewayId), null);
  remember("new-bot", {
    draft: {
      ...{ name: "Juniper", job: "Keeps my notes.", picture: null, effort: null },
      ...{ account: "opencode:opencode", model: PAID },
    },
    step: "account",
  });
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false },
    ...{ getState: () => state, subscribe: () => () => {}, send: () => Promise.resolve() },
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  const props = { state, first, onClose: () => {}, onCreated: () => {} };
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      createElement(
        StrictMode,
        null,
        createElement(BridgeProvider, {
          bridge,
          children: createElement(NewBot, props as unknown as Parameters<typeof NewBot>[0]),
        }),
      ),
    );
  });
  trees.push(tree);
  const all = (test: (node: Instance) => boolean) => tree.root.findAll(test);
  const host = (node: Instance) => typeof node.type === "string";
  return {
    /** What stands over Create in the footer, from the top, up to the buttons. */
    over: () => {
      const [foot] = all((node) => node.type === "footer");
      const parts = foot!.findAll(
        (node) => host(node) && (node.type === "p" || node.props.className === "b-create-pair"),
      );
      const at = parts.findIndex((node) => node.props.className === "b-create-pair");
      return parts.slice(0, at).map(textOf);
    },
    /** How often the whole form says `line`. */
    said: (line: string) => all((node) => node.type === "p" && textOf(node) === line).length,
    off: () =>
      all((node) => host(node) && node.props["data-testid"] === "create")[0]!.props.disabled,
    model: (id: string) =>
      act(async () => {
        const [pair] = all((node) => (node.type as unknown) === ModelPair);
        const row = accounts.models.find((each) => each.id === id);
        (pair!.props.onModel as (id: string, row: unknown) => void)(id, row);
      }),
    shortcut: () =>
      all((node) => node.type === "button" && !node.props.role && textOf(node) === "Ask me first"),
    selected: () =>
      all((node) => node.props.role === "radio" && node.props["aria-checked"] === true).map(textOf),
    asks: (name: "Ask me first" | "Let it work without asking") =>
      act(async () => {
        const [choice] = all((node) => node.props.role === "radio" && textOf(node) === name);
        (choice!.props.onClick as () => void)();
      }),
    /** What describes the model's select, and the ids of what the form says under them. */
    described: () => {
      const [select] = all((node) => host(node) && node.props["data-testid"] === "model-select");
      const id = select!.props["aria-describedby"] as string | undefined;
      return id && all((node) => host(node) && node.props.id === id).map(textOf);
    },
  };
}

for (const first of [true, false])
  it(`#6798: ${first ? "first setup" : "New bot's last step"} says right over Create what a bot does without asking and that a free model's maker may use the chats, once each, only while each is chosen`, async () => {
    for (const computer of ["this Mac", "Studio"]) {
      const at = await form(first, computer);
      const works = first ? FIRST_WORKS : WORKS(computer);
      const shows = async (lines: string[]) => {
        expect(at.over()).toEqual(lines);
        expect([at.said(MAKER), at.said(works)]).toEqual([
          Number(lines.includes(MAKER)),
          Number(lines.includes(works)),
        ]);
        expect(at.off()).toBe(false);
      };
      // As it opens: it works without asking, on a model that is paid for.
      await shows([works]);
      await at.model(FREE);
      await shows([MAKER, works]);
      expect(at.described()).toEqual([MAKER]);
      await at.asks("Ask me first");
      await shows(first ? [MAKER, FIRST_ASKS] : [MAKER]);
      await at.model(PAID);
      await shows(first ? [FIRST_ASKS] : []);
      await at.asks("Let it work without asking");
      await shows([works]);
    }
  });

it("#7459: Ask me first over Create saves one choice, selects it and follows the switch back", async () => {
  const at = await form(true, "Studio");
  expect(at.shortcut()).toHaveLength(1);
  const writes = vi.spyOn(forms, "saveForm");
  await act(async () => {
    (at.shortcut()[0]!.props.onClick as () => void)();
  });
  expect(writes).toHaveBeenCalledTimes(1);
  expect(writes.mock.calls[0]![1]).toMatchObject({ permissions: "ask" });
  expect(at.selected()).toContain("Ask me first");
  expect(at.over()).toEqual([FIRST_ASKS]);
  expect(at.shortcut()).toHaveLength(0);
  await at.asks("Let it work without asking");
  expect(writes).toHaveBeenCalledTimes(2);
  expect(writes.mock.calls[1]![1]).toMatchObject({ permissions: "full" });
  expect(at.over()).toEqual([FIRST_WORKS]);
  expect(at.shortcut()).toHaveLength(1);
  expect((await form(false, "Studio")).shortcut()).toHaveLength(0);
});

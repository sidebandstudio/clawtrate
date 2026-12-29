// A bot brought over while another bot here has its name, in the mounted sheet: said at its row
// before the press, told apart by its label in the result, and named as the right one after.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bot, ClawtrateBridge, EngineAgent, ImportBotPreview } from "@clawtrate/core";
import { bot as makeBot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { makeHome } from "../../import/test/make-home.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { BringBotsOver } from "../src/import/BringBotsOver.tsx";
import type { BringOver, BringRun } from "../src/import/run.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(match: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ children }: { children: React.ReactNode }) =>
      react.createElement("dialog", null, children),
  };
});

beforeEach(() => void vi.stubGlobal("document", { getElementById: () => ({}) }));
let tree: Renderer | undefined;
afterEach(async () => {
  await act(() => tree?.unmount());
  tree = undefined;
  vi.unstubAllGlobals();
});

const text = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");
const HOME = "openclaw-0123456789abcdef";
const listed = (name: string, more: Partial<ImportBotPreview> = {}): ImportBotPreview => ({
  source: `openclaw-aaaa:${name.toLowerCase()}`,
  ...{ name, skills: 0, schedules: 0, chats: 2, left: {}, before: false },
  ...more,
});
const before = (name: string, botId: string) =>
  listed(name, {
    ...{ before: true, botId },
    new: { files: 0, skills: 0, schedules: 0, chats: 1 },
  });
const bot = (id: string, name: string, theme: string | null = null) =>
  ({ id, name, theme, emoji: null, avatarUrl: null, model: null, isDefault: false }) as Bot;
const CLAUDE: EngineAgent = {
  ...{ agent: "claude", state: "ready", canInstall: true, canSignIn: false, installCommand: null },
  ...{ installing: false, installUnfinished: false, signingIn: false, lastSignIn: null },
};
const SCOUT = listed("Scout", { namesakeLabel: "From OpenClaw" });
const PEBBLE = listed("Pebble");

/** The sheet's rows of `kind`, on what a look found, or on a run that ended. */
async function rows(kind: string, bots: Bot[], found: ImportBotPreview[], run?: BringRun) {
  await act(() => tree?.unmount());
  const state = {
    connection: { engine: true, status: "connected", gatewayId: "e-1", hello: 1, scopes: [] },
    engineAgents: [CLAUDE],
    accounts: { accounts: [], models: [], bindings: [] },
  };
  const bridge = { getState: () => state, subscribe: () => () => {} };
  const homes = [{ id: HOME, product: "openclaw" as const, name: ".openclaw", bots: found }];
  await act(
    () =>
      void (tree = create(
        createElement(BridgeProvider, {
          bridge: bridge as unknown as ClawtrateBridge,
          children: createElement(BringBotsOver, {
            found: { status: "ready", homes },
            over: { run: run ?? null, starts: [] } as unknown as BringOver,
            ...{ agents: [CLAUDE], running: undefined, bots, where: "this Mac" },
            initial: { at: "choose", home: HOME },
            ...{ onAgain: () => {}, onOpen: () => {}, onClose: () => {} },
          }),
        }),
      )),
  );
  return tree!.root.findAll((node) => node.type === "li" && node.props["data-testid"] === kind);
}

it("#6690: before the press, a bot whose name is taken says it stays separate and how it is labeled", async () => {
  const [pebble, scout] = await rows("bring-bot", [bot("scout", "Scout")], [PEBBLE, SCOUT]);
  const said =
    "You already have a bot named Scout. This one stays separate, labeled From OpenClaw.";
  expect(text(scout!)).toContain(said);
  expect(text(pebble!)).not.toContain("separate");
  // Heard with its checkbox, whose name stays the bot's.
  const [box] = scout!.findAll((node) => node.type === "input");
  expect(box!.props["aria-label"]).toBe("Scout");
  const about = scout!.findAll((node) => node.props.id === box!.props["aria-describedby"]);
  expect(about.map(text)).toEqual([said]);
  expect(
    pebble!.findAll((node) => node.type === "input")[0]!.props["aria-describedby"],
  ).toBeUndefined();
});

it("#6690: the result says which of the two came, by the label it has now", async () => {
  const run = {
    ...{ home: HOME, product: "openclaw", current: null, stopped: false, undoing: false },
    bots: [PEBBLE, SCOUT].map((each) => ({ ...each, agent: "claude" })),
    result: {
      ...{ id: "import-1", status: "done" },
      bots: [
        { source: PEBBLE.source, botId: "pebble", came: { chats: 2 }, left: {} },
        { source: SCOUT.source, botId: "scout-2", came: { chats: 2 }, left: {} },
      ],
    },
  } as BringRun;
  const mine = [bot("scout", "scout"), bot("pebble", "Pebble")];
  const at = async (label: string | null) =>
    (await rows("bring-here", [...mine, bot("scout-2", "Scout", label)], [], run)).map(text);
  const [pebble, scout] = await at("From OpenClaw");
  expect(scout).toContain("Separate from your other Scout, labeled From OpenClaw.");
  expect(pebble).not.toContain("Separate");
  expect((await at(null))[1]).toContain("Separate from your other Scout.");
});

it("#6690: brought over again, a row names the bot it goes to where its own name doesn't tell", async () => {
  const own = bot("scout-2", "Scout", "From OpenClaw");
  const line = async (bots: Bot[]) =>
    text((await rows("bring-bot", bots, [before("Scout", "scout-2")]))[0]!);
  expect(await line([bot("scout", "Scout"), own])).toContain(
    "Already here as Scout · From OpenClaw · 1 new chat",
  );
  // Renamed here since: the other bot still has the name the list shows.
  expect(await line([bot("scout", "Scout"), { ...own, name: "Harbour" }])).toContain(
    "Already here as Harbour · From OpenClaw · 1 new chat",
  );
  // With nothing to tell it by, or no other bot of its name, it says no more than before.
  expect(await line([bot("scout", "Scout"), { ...own, theme: null }])).toContain(
    "Already here · 1 new chat",
  );
  expect(await line([own])).toContain("Already here · 1 new chat");
});

it("#6690: cut short or not reached, it keeps the label that tells it apart, and when checked again", async () => {
  const both = [bot("scout", "Scout"), bot("scout-2", "Scout", "From OpenClaw")];
  const here = before("Scout", "scout-2");
  const stopped = (listed: ImportBotPreview, botId: string | null) =>
    ({
      ...{ home: HOME, product: "openclaw", current: null, stopped: false, undoing: false },
      bots: [{ ...listed, agent: "claude" }],
      result: {
        ...{ id: "import-1", status: "stopped" },
        bots: [{ source: listed.source, botId, came: {}, left: {}, unfinished: true }],
      },
    }) as BringRun;
  const said = "Separate from your other Scout, labeled From OpenClaw.";
  const [begun] = await rows("bring-here", both, [], stopped(SCOUT, "scout-2"));
  expect(text(begun!)).toContain(`May be incomplete${said}`);
  // Here from before, and its turn never came: only its label says which of the two waits.
  const [waiting] = await rows("bring-missing", both, [], stopped(here, null));
  expect(text(waiting!)).toContain(`Not updated yet${said}`);
  const [alone] = await rows("bring-missing", both.slice(1), [], stopped(here, null));
  expect(text(alone!)).not.toContain("Separate");
  // With no label there is nothing to tell the two by, so it says no more than before.
  const plain = [both[0]!, { ...both[1]!, theme: null }];
  const [unlabeled] = await rows("bring-missing", plain, [], stopped(here, null));
  expect(text(unlabeled!)).not.toContain("Separate");
  const [again] = await rows("bring-bot", both, [{ ...here, unfinished: true }]);
  expect(text(again!)).toContain(
    "Already here as Scout · From OpenClaw · 1 new chat · may be incomplete",
  );
});

it("#6690: from an engine to the sheet, a taken name is said before the press, and the two bots stay apart after", async () => {
  const made = makeHome();
  const { address } = await engine([], {
    importFrom: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } },
  });
  const me = await peer(address);
  const mine = await makeBot(me, "Pebble");
  const [found] = await me.apply({ type: "importHomes" });
  const look = () => me.apply({ type: "importPreview", home: found!.id });
  const row = async () =>
    text((await rows("bring-bot", me.client.state.bots, (await look()).bots))[0]!);
  expect(await row()).toContain(
    "You already have a bot named Pebble. This one stays separate, labeled From OpenClaw.",
  );
  // Said before anything is made.
  expect(me.client.state.bots.map((each) => each.id)).toEqual([mine]);

  const { importId } = await me.apply({
    ...{ type: "importStart", home: found!.id, agent: "codex" },
    bots: (await look()).bots.map((each) => each.source),
  });
  await until(me.client, (state) => state.engineImport === undefined && state.bots.length === 3);
  const result = await me.apply({ type: "importResult", importId: importId! });
  const theirs = result.bots[0]!.botId!;
  expect(theirs).not.toBe(mine);
  const named = me.client.state.bots.filter((each) => each.name === "Pebble");
  expect(new Map(named.map((each) => [each.id, each.theme]))).toEqual(
    new Map([
      [mine, null],
      [theirs, "From OpenClaw"],
    ]),
  );
  // Each has its own chats, and only the one brought over has those from there.
  const chats = (id: string) => me.client.state.tasksByBot[id]!.map((task) => task.title);
  expect(chats(theirs)).toContain("Telegram");
  expect(chats(mine)).not.toContain("Telegram");
  expect(await row()).toContain("Already here as Pebble · From OpenClaw");
});

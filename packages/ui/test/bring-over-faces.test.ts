// Each bot's face in Bring your bots over, mounted, beside the face the bots list draws for the same
// bot, every row paired to its bot by id. A bot already here is drawn as the bots list draws it, in
// the list to choose from and once it is here: its creature, its photo or the creature chosen for
// it, under its own id, renamed or sharing a name. A bot the bringing over makes is the creature it
// is listed as, before its picture is read and after, which is the one that picture holds.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot, ImportBotPreview } from "@clawtrate/core";
import { Avatar, Creature } from "../src/Avatar.tsx";
import { BringBotsOver } from "../src/import/BringBotsOver.tsx";
import { creatureOf, listedCreature, type BringOver, type BringRun } from "../src/import/run.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  findAll(match: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// No page here: the creatures' keyframes are taken as already on it.
vi.stubGlobal("document", { getElementById: () => ({}) });

// A plain stand-in for the modal: what it holds, under its test id.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});

const HOME = "openclaw-0123456789abcdef";
const listed = (id: string, name: string, botId?: string): ImportBotPreview => ({
  source: `openclaw:${HOME}:${id}`,
  name,
  skills: 0,
  schedules: 0,
  chats: 1,
  left: {},
  before: botId !== undefined,
  ...(botId === undefined ? {} : { botId }),
});
const bot = (id: string, name: string, avatarUrl: string | null = null): Bot => ({
  id,
  name,
  emoji: null,
  avatarUrl,
  theme: null,
  model: null,
  isDefault: false,
});

// A photo, and a creature chosen for the bot that is neither its id's nor its source's.
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";
const CHOSEN = creatureOf(`openclaw:${HOME}:someone-else`) as string;

// Brought over before: renamed there ("Research helper" is the bot Scout here), two sharing a name.
const PEBBLE = listed("main", "Pebble", "pebble");
const SCOUT = listed("research", "Research helper", "scout");
const HELPER_A = listed("helper-a", "Helper", "helper-1");
const HELPER_B = listed("helper-b", "Helper", "helper-2");
// New: made by this bringing over.
const WREN = listed("wren", "Wren");
const LISTED = [PEBBLE, SCOUT, HELPER_A, HELPER_B, WREN];

const HERE = [
  bot("pebble", "Pebble"),
  bot("scout", "Scout"),
  bot("helper-1", "Helper", PHOTO),
  bot("helper-2", "Helper", CHOSEN),
];
const MADE = bot("wren-1", "Wren");
const IDS: Record<string, string> = {
  [PEBBLE.source]: "pebble",
  [SCOUT.source]: "scout",
  [HELPER_A.source]: "helper-1",
  [HELPER_B.source]: "helper-2",
  [WREN.source]: MADE.id,
};

const idle: BringOver = {
  run: null,
  start: () => {},
  stop: () => {},
  undo: async () => ({ kept: 0, changed: 0 }),
  clear: () => {},
  retry: () => {},
  startUnsure: false,
  dismissStartUnsure: () => {},
  checkAgain: () => {},
  dismissNotice: () => {},
};

const run: BringRun = {
  home: HOME,
  product: "openclaw",
  bots: LISTED.map((each) => ({ ...each, agent: "codex" })),
  queue: [],
  imports: ["i1"],
  current: null,
  stopped: false,
  undoing: false,
  results: [
    {
      id: "i1",
      status: "done",
      bots: LISTED.map((each) => ({
        source: each.source,
        botId: IDS[each.source] as string,
        came: { chats: 1 },
        left: {},
        paused: 0,
      })),
    },
  ],
};

const sheet = (bots: Bot[], at: "choose" | "landed") =>
  createElement(BringBotsOver, {
    found: {
      status: "ready",
      homes: [{ id: HOME, product: "openclaw", name: ".openclaw", bots: LISTED }],
    },
    over: { ...idle, run: at === "landed" ? run : null },
    agents: [
      {
        agent: "codex",
        state: "ready",
        canInstall: true,
        canSignIn: true,
        installCommand: null,
        installing: false,
        installUnfinished: false,
        signingIn: false,
        lastSignIn: null,
      },
    ],
    running: undefined,
    bots,
    where: "this Mac",
    initial: at === "choose" ? { at: "choose", home: HOME } : { at: "sources" },
    onAgain: () => {},
    onOpen: () => {},
    onClose: () => {},
  });

let trees: Renderer[] = [];
afterEach(async () => {
  for (const tree of trees) await act(() => tree.unmount());
  trees = [];
});
async function mount(element: unknown): Promise<Renderer> {
  let tree: Renderer | undefined;
  await act(() => {
    tree = create(element);
  });
  trees.push(tree!);
  return tree!;
}

/** What a face shows: a picture by its address, or a creature by its family and its colours. */
function faceOf(node: Instance): string {
  const hosts = node.findAll((each) => typeof each.type === "string");
  const img = hosts.find((each) => each.type === "img");
  if (img !== undefined) return `picture ${String(img.props.src)}`;
  const svg = hosts.find((each) => each.type === "svg");
  const colours = new Set<string>();
  for (const each of hosts)
    for (const value of Object.values(each.props))
      if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value))
        colours.add(value.toLowerCase());
  return `${String(svg?.props["data-family"])} ${[...colours].sort().join(" ")}`;
}

/** The face the bots list draws for `each`. */
const railFace = async (each: Bot) =>
  faceOf((await mount(createElement(Avatar, { bot: each }))).root);
/** The creature `each` is listed as. */
const listedFace = async (each: ImportBotPreview) =>
  faceOf((await mount(createElement(Creature, { choice: listedCreature(each.source) }))).root);

/** Each row as its name and its face, in order, under `testId`. */
function rows(tree: Renderer, testId: string): { name: string; face: string }[] {
  return tree.root
    .findAll((each) => each.type === "li" && each.props["data-testid"] === testId)
    .map((row) => {
      const name = row.findAll((each) => each.props.className === "fr-name")[0];
      const face = row.findAll((each) => each.props.className === "bring-face")[0];
      return { name: String(name?.props.children), face: faceOf(face as Instance) };
    });
}

describe("a bot's face in Bring your bots over, beside the bots list's, by id", () => {
  it("draws differently for the id here and the id there, so a row can be told apart", async () => {
    for (const each of [PEBBLE, SCOUT]) {
      const here = HERE.find((one) => one.id === each.botId) as Bot;
      expect(await railFace(here)).not.toBe(await listedFace(each));
    }
  });

  it("lists a bot brought over before as the bots list draws it, and a new one as listed", async () => {
    const tree = await mount(sheet(HERE, "choose"));
    const shown = rows(tree, "bring-bot");
    expect(shown.map((row) => row.name)).toEqual(LISTED.map((each) => each.name));
    for (const [at, each] of LISTED.entries()) {
      const here = HERE.find((one) => one.id === each.botId);
      const want = here === undefined ? await listedFace(each) : await railFace(here);
      expect([each.name, each.botId, shown[at]?.face]).toEqual([each.name, each.botId, want]);
    }
    // Its own photo and its chosen creature are kept.
    expect(shown[2]?.face).toBe(`picture ${PHOTO}`);
    expect(shown[3]?.face).toBe(await railFace(HERE[3] as Bot));
  });

  it("draws each bot that is here as the bots list does, its picture read or not", async () => {
    const tree = await mount(sheet([...HERE, MADE], "landed"));
    const before = rows(tree, "bring-here");
    expect(before.map((row) => row.name)).toEqual(LISTED.map((each) => each.name));
    for (const [at, each] of LISTED.entries()) {
      const here = [...HERE, MADE].find((one) => one.id === IDS[each.source]) as Bot;
      // A bot made here stays the creature it is listed as until its picture is read.
      const want = each.before ? await railFace(here) : await listedFace(each);
      expect([each.name, here.id, before[at]?.face]).toEqual([each.name, here.id, want]);
    }

    // The pictures are read: the made bot's holds the creature it was listed as; Pebble's a photo.
    const made = { ...MADE, avatarUrl: creatureOf(WREN.source) };
    const pebble = { ...(HERE[0] as Bot), avatarUrl: PHOTO };
    const read = [pebble, ...HERE.slice(1), made];
    await act(() => tree.update(sheet(read, "landed")));
    const after = rows(tree, "bring-here");
    for (const [at, each] of LISTED.entries()) {
      const here = read.find((one) => one.id === IDS[each.source]) as Bot;
      expect([each.name, here.id, after[at]?.face]).toEqual([
        each.name,
        here.id,
        await railFace(here),
      ]);
    }
    expect(after[0]?.face).toBe(`picture ${PHOTO}`);
    expect(after[4]?.face).toBe(before[4]?.face);
  });
});

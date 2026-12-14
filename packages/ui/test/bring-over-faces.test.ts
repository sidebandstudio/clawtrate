// Each bot's face in Bring your bots over, mounted, beside the face the bots list draws for the same
// bot, every row paired to its bot by id. A bot already here is drawn as the bots list draws it, in
// the list to choose from and once it is here: its creature, its photo or the creature chosen for
// it, under its own id, renamed or sharing a name. A bot the bringing over makes is the creature it
// is listed as, before its picture is read and after, which is the one that picture holds.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot, EngineImport, ImportBotPreview } from "@clawtrate/core";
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

/** The sheet at the list to choose from, landed, or at a run as it goes, with what it lists. */
type At = "choose" | "landed" | { run: BringRun; running?: EngineImport };
const sheet = (bots: Bot[], at: At, previews: ImportBotPreview[] = LISTED) =>
  createElement(BringBotsOver, {
    found: {
      status: "ready",
      homes: [{ id: HOME, product: "openclaw", name: ".openclaw", bots: previews }],
    },
    over: { ...idle, run: at === "choose" ? null : at === "landed" ? run : at.run },
    agents: (["claude", "codex"] as const).map((agent) => ({
      agent,
      state: "ready" as const,
      canInstall: true,
      canSignIn: true,
      installCommand: null,
      installing: false,
      installUnfinished: false,
      signingIn: false,
      lastSignIn: null,
    })),
    running: typeof at === "object" ? at.running : undefined,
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

/**
 * A bringing over of `previews` in two groups, from the press to the end: Pebble and Scout run on
 * one agent first, the rest on the other. Each step is a render of the sheet, the list to choose
 * from first; `ids` gives the id each result names.
 */
function steps(previews: ImportBotPreview[], ids: Record<string, string>): At[] {
  const first = new Set([PEBBLE.source, SCOUT.source]);
  const bots = previews.map((each) => ({
    ...each,
    agent: first.has(each.source) ? ("claude" as const) : ("codex" as const),
  }));
  const result = (id: string, group: boolean) => ({
    id,
    status: "done" as const,
    bots: bots
      .filter((each) => first.has(each.source) === group)
      .map((each) => ({
        source: each.source,
        botId: ids[each.source] as string,
        came: { chats: 1 },
        left: {},
        paused: 0,
      })),
  });
  const base = { home: HOME, product: "openclaw" as const, bots, stopped: false, undoing: false };
  const going = (id: string, done: number, total: number): EngineImport => ({
    id,
    product: "openclaw",
    bots: { done, total },
    chats: { done, total },
    messages: { done: 0 },
  });
  const one = [result("i1", true)];
  return [
    "choose",
    {
      run: {
        ...base,
        queue: ["claude", "codex"],
        imports: [],
        current: null,
        results: [],
        starting: true,
      },
    },
    {
      run: { ...base, queue: ["codex"], imports: ["i1"], current: "i1", results: [] },
      running: going("i1", 0, 2),
    },
    {
      run: { ...base, queue: ["codex"], imports: ["i1"], current: "i1", results: [] },
      running: going("i1", 1, 2),
    },
    {
      run: {
        ...base,
        queue: ["codex"],
        imports: ["i1"],
        current: null,
        results: one,
        starting: true,
      },
    },
    {
      run: { ...base, queue: [], imports: ["i1", "i2"], current: "i2", results: one },
      running: going("i2", 1, 3),
    },
    {
      run: {
        ...base,
        queue: [],
        imports: ["i1", "i2"],
        current: null,
        results: [...one, result("i2", false)],
      },
    },
  ];
}

/**
 * Two ends a run can have short of every result: stopped after its first group, the second never
 * run; and a start the engine never confirmed, with no result at all.
 */
function shortEnds(previews: ImportBotPreview[], ids: Record<string, string>): At[] {
  const all = steps(previews, ids);
  const first = all[4] as { run: BringRun };
  return [
    { run: { ...first.run, queue: [], starting: false, stopped: true } },
    { run: { ...first.run, queue: [], starting: false, results: [], unconfirmed: true } },
  ];
}

/** The words `node` holds, in order. */
const words = (node: Instance): string =>
  node
    .findAll((each) => typeof each.type === "string")
    .flatMap((each) => {
      const { children } = each.props as { children?: unknown };
      return (Array.isArray(children) ? children : [children]).filter(
        (child): child is string | number => typeof child === "string" || typeof child === "number",
      );
    })
    .join(" ");

/**
 * Every row's name and face at each step, under whichever view the sheet shows; and, apart, what
 * the sheet says and offers at that step: its words, and how many Open buttons it has.
 */
async function walk(
  bots: Bot[],
  previews: ImportBotPreview[],
  ids: Record<string, string>,
  through: At[] = steps(previews, ids),
) {
  const seen: { name: string; face: string }[][] = [];
  const said: { words: string; opens: number }[] = [];
  let tree: Renderer | undefined;
  for (const at of through) {
    if (tree === undefined) tree = await mount(sheet(bots, at, previews));
    else await act(() => tree!.update(sheet(bots, at, previews)));
    seen.push(
      ["bring-bot", "bring-landing", "bring-here"].flatMap((testId) => rows(tree!, testId)),
    );
    const buttons = tree.root.findAll((each) => each.type === "button");
    said.push({
      words: words(tree.root),
      opens: buttons.filter((each) => words(each) === "Open").length,
    });
  }
  return Object.assign(seen, { said });
}

describe("a bot's face from the press to the end of the run", () => {
  // The bots list in reverse, so nothing lines up by place.
  const ALL = [...HERE, MADE].reverse();

  it("draws a bot brought over before as the bots list does at every step, never another", async () => {
    const seen = await walk(ALL, LISTED, IDS);
    const want = await Promise.all(
      LISTED.map(async (each) => {
        const here = ALL.find((one) => one.id === each.botId);
        return here === undefined ? await listedFace(each) : await railFace(here);
      }),
    );
    expect(seen).toHaveLength(7);
    for (const [step, shown] of seen.entries()) {
      expect([step, shown.map((row) => row.name)]).toEqual([step, LISTED.map((each) => each.name)]);
      // Pebble and Scout by their own ids; the photo; the chosen creature; Wren as listed.
      expect([step, shown.map((row) => row.face)]).toEqual([step, want]);
    }
    expect(want[2]).toBe(`picture ${PHOTO}`);
  });

  it("from an engine that doesn't name the bot, draws it as listed until its result, as before", async () => {
    const older = LISTED.map(({ botId: _, ...each }) => each);
    const seen = await walk(ALL, older, IDS);
    const listed = await Promise.all(older.map((each) => listedFace(each)));
    const rail = await Promise.all(
      older.map(async (each) =>
        each.before
          ? await railFace(ALL.find((one) => one.id === IDS[each.source]) as Bot)
          : await listedFace(each),
      ),
    );
    // Before any result, and for the second group until its own.
    for (const step of [0, 1, 2, 3])
      expect([step, seen[step]!.map((row) => row.face)]).toEqual([step, listed]);
    for (const step of [4, 5])
      expect([step, seen[step]!.map((row) => row.face)]).toEqual([
        step,
        [...rail.slice(0, 2), ...listed.slice(2)],
      ]);
    expect([6, seen[6]!.map((row) => row.face)]).toEqual([6, rail]);
  });

  it("draws the bot a result names, once it names one, over the one the list named", async () => {
    // Pebble's result names another bot than the list did: a bot made again since.
    const again = bot("pebble-2", "Pebble", CHOSEN);
    const seen = await walk([...ALL, again], LISTED, { ...IDS, [PEBBLE.source]: again.id });
    const before = await railFace(HERE[0] as Bot);
    const after = await railFace(again);
    expect(before).not.toBe(after);
    expect(seen.map((shown) => shown[0]?.face)).toEqual([
      before,
      before,
      before,
      before,
      after,
      after,
      after,
    ]);
  });

  it("names the bot for its face alone: nothing says it is here or offers to open it sooner", async () => {
    const older = LISTED.map(({ botId: _, ...each }) => each);
    const { said } = await walk(ALL, LISTED, IDS);
    // What the sheet says and offers is the same at every step whether the list named the bots or
    // not: the result alone decides it.
    expect(said).toEqual((await walk(ALL, older, IDS)).said);
    // No Open while the run is under way, and Open for each bot once it is here.
    expect(said.map((step) => step.opens)).toEqual([0, 0, 0, 0, 0, 0, 5]);

    // Stopped after the first group: only its two bots are here to open. Never confirmed: none.
    const ends = await walk(ALL, LISTED, IDS, shortEnds(LISTED, IDS));
    expect(ends.said).toEqual((await walk(ALL, older, IDS, shortEnds(older, IDS))).said);
    expect(ends.map((shown) => shown.map((row) => row.name))).toEqual([
      ["Pebble", "Research helper"],
      [],
    ]);
    expect(ends.said.map((step) => step.opens)).toEqual([2, 0]);
  });
});

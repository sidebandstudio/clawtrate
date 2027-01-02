// A bot whose note or file couldn't be read, in Bring your bots over, mounted: its own row says so in
// the result and each time the list is shown, with Try again for it alone, and a bot that came whole
// says nothing of it.
import { createRequire } from "node:module";
import { join } from "node:path";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ClawtrateBridge, EngineAgent, ImportBotPreview } from "@clawtrate/core";
import { tempDir } from "../../../test/temp-dir.ts";
import { engine, peer, until } from "../../engine-client/test/engine.ts";
import { message, write } from "../../import/test/make-home.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { BringBotsOver, chooseLine } from "../src/import/BringBotsOver.tsx";
import { useFound, type BringOver, type BringRun, type Found } from "../src/import/run.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(match: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options: { createNodeMock: () => unknown }): Renderer;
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
const bot = (name: string, more: Partial<ImportBotPreview> = {}): ImportBotPreview => ({
  source: `openclaw-aaaa:${name.toLowerCase()}`,
  ...{ name, skills: 0, schedules: 0, chats: 2, left: {}, before: false },
  ...more,
});
/** The bot once it came over, with `files` new since and `unread` that can't be read. */
const here = (name: string, { files = 0, unread = 0, chats = 0 } = {}) =>
  bot(name, {
    ...{ before: true, botId: name.toLowerCase(), left: { filesUnreadable: unread } },
    new: { files, skills: 0, schedules: 0, chats },
  });
const CLAUDE: EngineAgent = {
  ...{ agent: "claude", state: "ready", canInstall: true, canSignIn: false, installCommand: null },
  ...{ installing: false, installUnfinished: false, signingIn: false, lastSignIn: null },
};
const HOME = "openclaw-0123456789abcdef";
const PEBBLE = bot("Pebble");
const SCOUT = bot("Scout", { left: { filesUnreadable: 1 } });

/** The run once it ended, each bot with what `left` says stayed of it. */
const ended = (left: Record<string, number>, more: Partial<BringRun> = {}): BringRun => ({
  ...{ home: HOME, product: "openclaw", current: null, stopped: false, undoing: false },
  bots: [PEBBLE, SCOUT].map((each) => ({ ...each, agent: "claude" })),
  result: {
    ...{ id: "import-1", product: "openclaw", status: "done" },
    bots: [PEBBLE, SCOUT].map(({ source, name }) => ({
      ...{ source, botId: name.toLowerCase(), came: { chats: 2, files: 3 } },
      left: name === "Scout" ? left : {},
    })),
  } as unknown as NonNullable<BringRun["result"]>,
  ...more,
});

/** A source's row measures itself (`SourceRow`), which this renderer draws no element for. */
const createNodeMock = () => ({ removeAttribute: () => {} });

/** The sheet with `run`, on the bots a look found. */
async function open(run: BringRun | null, bots: ImportBotPreview[]) {
  await act(() => tree?.unmount());
  const start = vi.fn<BringOver["start"]>();
  const onAgain = vi.fn<() => void>();
  const state = {
    connection: { engine: true, status: "connected", gatewayId: "e-1", hello: 1, scopes: [] },
    engineAgents: [CLAUDE],
    accounts: { models: [], bindings: [{ botId: "scout", provider: "claude" }] },
  };
  const bridge = { getState: () => state, subscribe: () => () => {} };
  let now = run;
  const sheet = (status: Found["status"], bots: ImportBotPreview[]) =>
    createElement(BridgeProvider, {
      bridge: bridge as unknown as ClawtrateBridge,
      children: createElement(BringBotsOver, {
        found: { status, homes: [{ id: HOME, product: "openclaw", name: ".openclaw", bots }] },
        over: { run: now, starts: [], start, clear: () => (now = null) } as unknown as BringOver,
        ...{ agents: [CLAUDE], running: undefined, bots: [], where: "this Mac" },
        ...(run === null ? { initial: { at: "choose" as const, home: HOME } } : {}),
        ...{ onAgain, onOpen: () => {}, onClose: () => {} },
      }),
    });
  await act(() => void (tree = create(sheet("ready", bots), { createNodeMock })));
  const all = (match: (node: Instance) => boolean) => tree!.root.findAll(match);
  return {
    start,
    onAgain,
    /** The next look: under way, or what it found. */
    look: (status: Found["status"], bots: ImportBotPreview[]) =>
      act(() => tree!.update(sheet(status, bots))),
    rows: (kind: string) =>
      all((node) => node.type === "li" && node.props["data-testid"] === kind).map(text),
    ticked: () =>
      all((node) => node.type === "input" && node.props.checked === true).map(
        (node) => node.props["aria-label"],
      ),
    again: () =>
      all(
        (node) =>
          node.type === "button" && /^Try again/.test(String(node.props["aria-label"] ?? "")),
      ),
    press: (words: RegExp) =>
      act(() =>
        (
          all((node) => node.type === "button" && words.test(text(node)))[0]!.props
            .onClick as () => void
        )(),
      ),
  };
}

it("#7359: an existing file chat offers a check, stays unticked and reports the new reply after import", async () => {
  const root = tempDir("chat-");
  const dir = join(root, "source");
  write(join(dir, "openclaw.json"), "{}");
  write(join(dir, "workspace/SOUL.md"), "Garden");
  const sessions = join(dir, "agents/main/sessions");
  write(
    join(sessions, "sessions.json"),
    JSON.stringify({ "agent:main:garden": { sessionId: "garden" } }),
  );
  const events: object[] = [
    { type: "session", version: 3, id: "garden" },
    { ...message("m1", "user", "When?"), parentId: null },
  ];
  const save = () =>
    write(
      join(sessions, "garden.jsonl"),
      events.map((row) => JSON.stringify(row)).join("\n") + "\n",
    );
  save();
  const { address } = await engine([], {
    importFrom: { home: root, env: { OPENCLAW_STATE_DIR: dir } },
  });
  const me = await peer(address);
  const [found] = await me.apply({ type: "importHomes" });
  const home = found!.id;
  const look = async () => (await me.apply({ type: "importPreview", home })).bots[0]!;
  const bring = async (source: string) => {
    const { importId } = await me.apply({
      type: "importStart",
      home,
      bots: [source],
      agent: "codex",
    });
    if (importId === null) throw new Error("the start was not confirmed");
    await until(me.client, (state) => state.engineImport === undefined);
    return me.apply({ type: "importResult", importId });
  };
  await bring((await look()).source);
  events.push({ ...message("m2", "assistant", "Tomorrow."), parentId: "m1" });
  save();
  const again = await look();
  expect(again.new?.chats).toBe(0);
  const sheet = await open(null, [again]);
  expect(sheet.ticked()).toEqual([]);
  expect(sheet.rows("bring-bot")[0]).toContain("Already here · Check for new messages");
  expect(chooseLine({ ...again, chats: 0 }, true)).toBe("Already here · nothing new");
  const result = await bring(again.source);
  expect(result.bots[0]?.came.messages).toBe(1);
  const done = await open(ended({}, { result, bots: [{ ...again, agent: "codex" }] }), [again]);
  expect(done.rows("bring-here")[0]).toContain("1 new message");
  const repeat = await bring(again.source);
  const unchanged = await open(
    ended({}, { result: repeat, bots: [{ ...again, agent: "codex" }] }),
    [again],
  );
  expect(unchanged.rows("bring-here")[0]).toContain("No new messages came over");
});

const HOW = "Check that your user can open it, then press Try again.";

it("#6691: the result names the bot with a missing note, how to try again, and a clean bot without either", async () => {
  const at = await open(ended({ filesUnreadable: 1 }), [PEBBLE, SCOUT]);
  const [pebble, scout] = at.rows("bring-here");
  expect(pebble).not.toMatch(/read|Try again/);
  expect(scout).toContain(`1 file couldn't be read. ${HOW}`);
  expect(at.again().map((node) => node.props["aria-label"])).toEqual(["Try again, Scout"]);
  const more = await open(ended({ filesVanished: 1, filesChanged: 1 }), [PEBBLE, SCOUT]);
  expect(more.rows("bring-here")[1]).toContain("2 files couldn't be read.");
  // Only other things stayed: they have their own page, and nothing to try again.
  const other = await open(ended({ messagePictures: 3 }), [PEBBLE, SCOUT]);
  expect(other.rows("bring-here")[1]).not.toMatch(/read|Try again/);
  // An Undo that stopped part way is settled first.
  const undone = { undone: { removed: 0, total: 2 } } as Partial<BringRun>;
  const list = await open(ended({ filesUnreadable: 1 }, undone), [PEBBLE, SCOUT]);
  expect(list.again()).toEqual([]);
});

it("#6691: Try again waits for a new look, ticks that bot alone and keeps its warning", async () => {
  const at = await open(ended({ filesUnreadable: 1 }), [PEBBLE, SCOUT]);
  await at.press(/^Try again$/);
  expect(at.onAgain).toHaveBeenCalledOnce();
  // The list from before the import would call Scout new.
  await at.look("looking", [PEBBLE, SCOUT]);
  expect(at.rows("bring-bot")).toEqual([]);
  await at.look("ready", [here("Pebble"), here("Scout", { unread: 1 })]);
  expect(at.ticked()).toEqual(["Scout"]);
  expect(at.rows("bring-bot").map((row) => row.replace("Claude Code", ""))).toEqual([
    "PebbleAlready here · Check for new messages",
    "ScoutAlready here · Check for new messages · 1 file can't be read",
  ]);
  await at.press(/^Bring over/);
  const [, , chosen] = at.start.mock.calls[0]!;
  expect(chosen.map((each) => [each.name, each.agent])).toEqual([["Scout", "claude"]]);
});

it.each([
  { where: "choosing", held: 1 },
  { where: "back at Sources", held: 1 },
  { where: "back at Sources", held: 2 },
  { where: "closed", held: 1 },
])(
  "#7141: ignoring folder preview $held after leaving Sources ($where)",
  async ({ where, held }) => {
    const reply = Promise.withResolvers<{ bots: ImportBotPreview[] }>();
    const folder = "openclaw-2222222222222222";
    const state = {
      connection: { engine: true, status: "connected", gatewayId: "e-1", target: "t", hello: 1 },
      engineAgents: [CLAUDE],
      accounts: { models: [], bindings: [] },
    };
    const preview = vi.fn(() => reply.promise);
    // A chosen folder is checked once, then again alongside the other sources.
    if (held === 2) preview.mockResolvedValueOnce({ bots: [bot("Willow")] });
    const bridge = {
      getState: () => state,
      subscribe: () => () => {},
      invoke: async ({ type, path }: { type: string; path?: string }) => {
        if (type === "importPreview") return path ? preview() : { bots: [PEBBLE, SCOUT] };
        return [
          {
            id: path ? folder : HOME,
            product: "openclaw",
            name: path ?? ".openclaw",
            readable: true,
          },
        ];
      },
    } as unknown as ClawtrateBridge;
    const start = vi.fn<BringOver["start"]>();
    const Sheet = () => {
      const { found, again, choose } = useFound(bridge, true, "e-1#t");
      return createElement(BringBotsOver, {
        ...{ found, onAgain: again, onOpen: () => {}, onClose: () => {} },
        onTypeFolder: async (path: string, signal?: AbortSignal) => {
          const answer = await choose(path, signal);
          return answer && typeof answer === "object" ? answer.home : null;
        },
        over: { run: null, starts: [], start } as unknown as BringOver,
        ...{ agents: [CLAUDE], running: undefined, bots: [], where: "studio" },
      });
    };
    await act(async () => {
      tree = create(createElement(BridgeProvider, { bridge, children: createElement(Sheet) }), {
        createNodeMock,
      });
    });
    const all = (kind: string) => tree!.root.findAll((node) => node.type === kind);
    const press = (node: Instance) => act(async () => (node.props.onClick as () => void)());
    await act(() => {
      (all("input")[0]!.props.onChange as (event: unknown) => void)({
        target: { value: "/srv/other" },
      });
    });
    await act(async () => {
      (all("form")[0]!.props.onSubmit as (event: unknown) => void)({ preventDefault() {} });
    });
    expect(preview).toHaveBeenCalledTimes(held);
    if (where === "closed") {
      await act(() => tree!.unmount());
      tree = undefined;
      await act(async () => {
        reply.resolve({ bots: [bot("Willow")] });
      });
      expect(preview).toHaveBeenCalledOnce();
      return;
    }
    await press(all("button").find((node) => text(node) === "Bring over")!);
    await act(() => {
      (
        all("input").find((node) => node.props["aria-label"] === "Scout")!.props
          .onChange as () => void
      )();
    });
    if (where === "back at Sources")
      await press(all("button").find((node) => node.props["aria-label"] === "Back")!);
    await act(async () => {
      reply.resolve({ bots: [bot("Willow")] });
    });
    if (where === "back at Sources") {
      expect(all("button").filter((node) => text(node) === "Bring over")).toHaveLength(1);
    } else {
      expect(all("input").map((node) => [node.props["aria-label"], node.props.checked])).toEqual([
        ["Pebble", true],
        ["Scout", false],
      ]);
      await press(all("button").find((node) => text(node) === "Bring 1 bot over")!);
      expect(start.mock.calls[0]?.[0]).toBe(HOME);
      expect(start.mock.calls[0]?.[2].map((each) => each.source)).toEqual([PEBBLE.source]);
    }
    expect(preview).toHaveBeenCalledTimes(held);
  },
);

it("#6691: Try again never shows the list from before the import when the new look fails", async () => {
  let bots = [PEBBLE, SCOUT];
  let answers = true;
  const looked = vi.fn<() => void>();
  const start = vi.fn<BringOver["start"]>();
  let run: BringRun | null = ended({ filesUnreadable: 1 });
  const state = {
    connection: { engine: true, status: "connected", gatewayId: "e-1", target: "t", hello: 1 },
    engineAgents: [CLAUDE],
    accounts: { models: [], bindings: [{ botId: "scout", provider: "claude" }] },
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async ({ type }: { type: string }) => {
      if (type === "importPreview") return { product: "openclaw", bots };
      looked();
      if (!answers) throw new Error("no answer");
      return [{ id: HOME, product: "openclaw", name: ".openclaw", readable: true }];
    },
  } as unknown as ClawtrateBridge;
  const Sheet = () => {
    const { found, again } = useFound(bridge, true, "e-1#t");
    return createElement(BringBotsOver, {
      ...{ found, onAgain: again, onOpen: () => {}, onClose: () => {} },
      over: { run, starts: [], start, clear: () => (run = null) } as unknown as BringOver,
      ...{ agents: [CLAUDE], running: undefined, bots: [], where: "this Mac" },
    });
  };
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Sheet) }), {
      createNodeMock,
    });
  });
  const all = (match: (node: Instance) => boolean) => tree!.root.findAll(match);
  const rows = () =>
    all((node) => node.type === "li" && node.props["data-testid"] === "bring-bot").map(text);
  const press = (words: RegExp) =>
    act(async () =>
      (
        all((node) => node.type === "button" && words.test(text(node)))[0]!.props
          .onClick as () => void
      )(),
    );
  expect(looked).toHaveBeenCalledTimes(1);

  // The list still says that neither bot is here: it isn't shown, and nothing can start from it.
  answers = false;
  await press(/^Try again$/);
  expect(looked).toHaveBeenCalledTimes(2);
  expect(rows()).toEqual([]);
  // Its source looks again instead of opening that list.
  await press(/^Bring over$/);
  expect(looked).toHaveBeenCalledTimes(3);
  expect(rows()).toEqual([]);
  expect(start).not.toHaveBeenCalled();

  answers = true;
  bots = [here("Pebble"), here("Scout", { files: 1 })];
  await press(/^Bring over$/);
  expect(rows().map((row) => row.replace("Claude Code", ""))).toEqual([
    "PebbleAlready here · Check for new messages",
    "ScoutAlready here",
  ]);
  await press(/^Bring over/);
  const [, , chosen] = start.mock.calls[0]!;
  expect(chosen.map(({ name, before }) => [name, before])).toEqual([["Scout", true]]);
});

it("#6691: the list says it at the bot, new or here, and clears it once the note can be read", async () => {
  expect(chooseLine(SCOUT, false)).toBe("2 chats · 1 file can't be read");
  expect(chooseLine(SCOUT, true)).toBe("New · 2 chats · 1 file can't be read");
  expect(chooseLine(here("Scout", { unread: 2, chats: 1 }), true)).toBe(
    "Already here · 1 new chat · 2 files can't be read",
  );
  // An unreadable file alone leaves the bot unticked.
  const still = await open(null, [here("Pebble"), here("Scout", { unread: 1 })]);
  expect(still.ticked()).toEqual([]);
  const readable = await open(null, [here("Pebble"), here("Scout", { files: 1 })]);
  expect(readable.ticked()).toEqual(["Scout"]);
  expect(readable.rows("bring-bot")[1]).not.toContain("can't be read");
});

it("#6481: after a stop, Try again stays with the bot that misses a note, and what is left stays listed", async () => {
  const fern = bot("Fern");
  const run = ended({ filesUnreadable: 1 });
  const [pebble, scout] = run.result!.bots;
  const stopped: BringRun = {
    ...run,
    bots: [...run.bots, { ...fern, agent: "claude" }],
    result: {
      ...run.result!,
      status: "stopped",
      bots: [
        pebble!,
        { ...scout!, unfinished: true },
        { source: fern.source, botId: null, came: {}, left: {}, unfinished: true },
      ],
    },
  };
  const at = await open(stopped, [PEBBLE, SCOUT, fern]);
  // Each bot once: two here, one of them cut short, and one that isn't.
  expect(at.rows("bring-here")).toHaveLength(2);
  expect(at.rows("bring-missing")).toEqual(["FernNot brought over yet"]);
  expect(at.rows("bring-here")[1]).toContain(
    `2 chats · not complete yet1 file couldn't be read. ${HOW}`,
  );
  expect(at.again().map((node) => node.props["aria-label"])).toEqual(["Try again, Scout"]);
  await at.press(/^Try again$/);
  await at.look("ready", [
    here("Pebble"),
    { ...here("Scout", { unread: 1 }), unfinished: true },
    fern,
  ]);
  expect(at.ticked()).toEqual(["Scout"]);
  expect(at.rows("bring-bot").map((row) => row.replace("Claude Code", ""))).toEqual([
    "PebbleAlready here · Check for new messages",
    "ScoutAlready here · not complete yet · 1 file can't be read",
    "FernNew · 2 chats",
  ]);
});

// Bring your bots over when a run ended before it finished every bot: each bot said as the engine's
// record has it, and Check again, which reads the same source again before anything is chosen.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot, EngineAgent, ImportBotPreview, ImportResult } from "@clawtrate/core";
import { BringBotsOver, chooseLine } from "../src/import/BringBotsOver.tsx";
import {
  endedPartway,
  noticeOf,
  tickedAtFirst,
  type BringOver,
  type BringRun,
  type Found,
} from "../src/import/run.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  findAll(match: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options: object): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.stubGlobal("document", { getElementById: () => ({}) });
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);
vi.stubGlobal("getComputedStyle", () => ({ lineHeight: "20px" }));
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});

const HOME = "hermes-0123456789abcdef";
const listed = (name: string, more: Partial<ImportBotPreview> = {}): ImportBotPreview => ({
  source: `${HOME}:${name.toLowerCase()}`,
  name,
  skills: 1,
  schedules: 1,
  chats: 1,
  left: {},
  before: false,
  ...more,
});
const CORAL = listed("Coral");
const DAHLIA = listed("Dahlia");
const FERN = listed("Fern");
type Result = ImportResult["bots"][number];
const landed = (bot: ImportBotPreview, more: Partial<Result> = {}): Result => ({
  source: bot.source,
  botId: `${bot.name.toLowerCase()}-1`,
  came: { chats: 1, schedules: 1, skills: 1 },
  left: {},
  paused: 1,
  ...more,
});
const under = (bot: ImportBotPreview) => landed(bot, { came: { schedules: 1 }, unfinished: true });
const never = (bot: ImportBotPreview) =>
  landed(bot, { botId: null, came: {}, paused: 0, unfinished: true });

const ended = (
  results: Result[],
  {
    bots = [CORAL, DAHLIA],
    ...more
  }: Partial<Omit<BringRun, "bots">> & {
    bots?: ImportBotPreview[];
  } = {},
): BringRun => ({
  home: HOME,
  product: "hermes",
  bots: bots.map((bot) => ({ ...bot, agent: "codex" })),
  current: null,
  stopped: false,
  undoing: false,
  result: { id: "i1", status: "stopped", leavesRemoved: true, bots: results },
  ...more,
});

const found = (bots: ImportBotPreview[]): Found => ({
  status: "ready",
  homes: [{ id: HOME, product: "hermes", name: ".hermes", bots }],
});
const CODEX: EngineAgent = {
  agent: "codex",
  state: "ready",
  canInstall: true,
  canSignIn: true,
  installCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
};
const HERE: Bot[] = ["Coral", "Dahlia"].map((name) => ({
  id: `${name.toLowerCase()}-1`,
  name,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
}));

let tree: Renderer | undefined;
afterEach(() => act(() => tree?.unmount()));

/** The sheet over `run`, mounted: what it says, its presses, and drawing it again. */
async function open(run: BringRun | null, first = found([CORAL, DAHLIA])) {
  const calls: string[] = [];
  let shown = run;
  const element = (now: Found) =>
    createElement(BringBotsOver, {
      found: now,
      over: {
        run: shown,
        start: (home: string, _: string, bots: { name: string }[]) =>
          void calls.push(`start ${home} ${bots.map((bot) => bot.name).join()}`),
        clear: () => {
          shown = null;
          calls.push("clear");
        },
        retry: () => void calls.push("retry"),
        // The result can't say every bot in the checks that press it (`bring-mixed-free` runs the rest).
        finish: () => false,
      } as unknown as BringOver,
      agents: [CODEX],
      running: undefined,
      bots: HERE,
      where: "this Mac",
      onAgain: () => void calls.push("look again"),
      onOpen: (id: string) => void calls.push(`open ${id}`),
      onClose: () => void calls.push("close"),
    });
  await act(() => {
    tree = create(element(first), {
      createNodeMock: () => ({
        removeAttribute() {},
        toggleAttribute() {},
        offsetHeight: 20,
        offsetWidth: 400,
      }),
    });
  });
  const root = () => tree!.root;
  const words = (node: Instance): string[] =>
    node
      .findAll((each) => typeof each.type === "string")
      .flatMap((each) => [each.props.children].flat())
      .filter((child): child is string => typeof child === "string");
  const by = (id: string) =>
    root().findAll((each) => typeof each.type === "string" && each.props["data-testid"] === id);
  const buttons = () => root().findAll((each) => each.type === "button");
  return {
    calls,
    title: () => words(root().findAll((each) => each.type === "h2")[0]!)[0],
    rows: () => ["bring-here", "bring-missing"].flatMap((id) => by(id).map(words)),
    says: () => words(root()),
    ticked: () =>
      root()
        .findAll((each) => each.type === "input")
        .map((each) => each.props.checked),
    buttons: () => buttons().flatMap(words),
    primary: () =>
      buttons()
        .filter((each) => each.props["data-variant"] === "primary")
        .flatMap(words),
    press: (name: string) =>
      act(() => {
        const button = buttons().find((each) => words(each).includes(name));
        (button!.props.onClick as () => void)();
      }),
    draw: (now: Found) => act(() => tree!.update(element(now))),
  };
}

describe("a run that ended before it finished every bot", () => {
  it("#6481: names the bot that is not complete and the one not brought over, never 2 bots are here", async () => {
    const sheet = await open(
      ended([landed(CORAL), under(DAHLIA), never(FERN)], { bots: [CORAL, DAHLIA, FERN] }),
    );
    expect(sheet.title()).toBe("Stopped partway");
    expect(sheet.rows()).toEqual([
      ["Coral", "1 chat · 1 routine, paused · 1 skill", "Open"],
      ["Dahlia", "1 routine, paused · not complete yet", "Open"],
      ["Fern", "Not brought over yet"],
    ]);
    expect(sheet.says()).toContain("Finish brings the rest. Nothing already here is copied twice.");
    // One filled button, and Undo stays.
    expect(sheet.primary()).toEqual(["Finish"]);
    expect(sheet.buttons()).toEqual(["Open", "Open", "Undo", "Done", "Finish"]);
  });

  it("#6481: says no bots came over only when the engine says so of each", async () => {
    const none = await open(ended([never(CORAL), never(DAHLIA)]));
    expect(none.title()).toBe("No bots came over");
    expect(none.primary()).toEqual(["Finish"]);
    expect(none.buttons()).not.toContain("Undo");
    await act(() => tree!.unmount());

    // An older engine lists no bot after a restart: nothing is said to be missing.
    const lost = await open(ended([]));
    expect(lost.title()).toBe("Stopped partway");
    expect(lost.rows()).toEqual([
      ["Coral", "Couldn't confirm it came over"],
      ["Dahlia", "Couldn't confirm it came over"],
    ]);
    expect(lost.says().join()).not.toContain("No bots");
    expect(lost.primary()).toEqual(["Check again"]);
    expect(lost.says()).toContain(
      "Check Hermes again to see what's left and bring it over. Nothing already here is copied twice.",
    );
  });

  it("#6481: shows a run whose end alone was lost, or stopped after its last bot, as done", async () => {
    const run = ended([landed(CORAL), landed(DAHLIA)]);
    expect(endedPartway(run)).toBe(false);
    const sheet = await open(run);
    expect(sheet.title()).toBe("2 bots are here");
    expect(sheet.primary()).toEqual(["Done"]);
    expect(sheet.says().join()).not.toMatch(/not complete yet/i);
    expect(noticeOf(run)).toEqual({ text: "2 bots are here from Hermes.", partway: false });
  });

  it("#6481: a bot already here that the run never reached is said to wait for its update", async () => {
    const before = listed("Dahlia", { before: true, botId: "dahlia-1" });
    const sheet = await open(ended([landed(CORAL), never(before)], { bots: [CORAL, before] }));
    expect(sheet.rows()).toEqual([
      ["Coral", "1 chat · 1 routine, paused · 1 skill", "Open"],
      ["Dahlia", "Not updated yet"],
    ]);
  });

  it("#6481: an Undo that stopped shows its own words, with nothing to check again", async () => {
    const sheet = await open(
      ended([landed(CORAL), under(DAHLIA)], {
        went: [CORAL.source],
        undone: { removed: 1, total: 2 },
      }),
    );
    expect(sheet.title()).toBe("Undo stopped");
    expect(sheet.primary()).toEqual(["Done"]);
    expect(sheet.says().join()).not.toMatch(/not complete yet/i);
  });

  it("#6481: Check again reads the source again, then offers what is left of it and starts nothing itself", async () => {
    const old = found([CORAL, DAHLIA]);
    const sheet = await open(ended([landed(CORAL)]), old);
    await sheet.press("Check again");
    expect(sheet.calls).toEqual(["clear", "look again"]);
    // The list read before the run is never chosen from: it waits for the new one.
    await sheet.draw(old);
    expect(sheet.ticked()).toEqual([]);
    await sheet.draw({ ...old, status: "looking" });
    expect(sheet.ticked()).toEqual([]);
    expect(sheet.says()).toContain("Looking…");
    const none = { files: 0, skills: 0, chats: 0, schedules: 0 };
    await sheet.draw(
      found([
        { ...CORAL, before: true, botId: "coral-1", new: none },
        { ...DAHLIA, before: true, botId: "dahlia-1", new: none, unfinished: true },
      ]),
    );
    expect(sheet.title()).toBe("From Hermes");
    expect(sheet.ticked()).toEqual([false, true]);
    expect(sheet.says()).toContain("Already here · Check for new messages");
    expect(sheet.says()).toContain("Already here · not complete yet");
    expect(sheet.calls).toEqual(["clear", "look again"]);
    await sheet.press("Bring over what's new");
    expect(sheet.calls.at(-1)).toBe(`start ${HOME} Dahlia`);
  });

  it("#6481: after a failed recheck the old source row asks again without resetting choices", async () => {
    const old = found([CORAL, DAHLIA]);
    const sheet = await open(ended([], { bots: [CORAL] }), old);
    await sheet.press("Check again");
    await sheet.draw(old);
    await sheet.press("Bring over");
    expect(sheet.ticked()).toEqual([]);
    expect(sheet.calls).toEqual(["clear", "look again", "look again"]);
    await sheet.draw(found([DAHLIA, CORAL]));
    expect(sheet.ticked()).toEqual([false, true]);
  });

  it("#6481: a bot left unfinished is ticked and never said to have nothing new", () => {
    const bot = listed("Dahlia", {
      before: true,
      unfinished: true,
      new: { files: 0, skills: 0, chats: 0, schedules: 0 },
    });
    expect(tickedAtFirst(bot)).toBe(true);
    expect(chooseLine(bot, true)).toBe("Already here · not complete yet");
    const more = { ...bot, new: { ...bot.new!, chats: 2 } };
    expect(chooseLine(more, true)).toBe("Already here · 2 new chats · not complete yet");
  });

  it("#6481: the notice says how many are not complete, or that it couldn't be confirmed", () => {
    expect(noticeOf(ended([landed(CORAL), under(DAHLIA)]))).toEqual({
      text: "Bringing bots over stopped partway. 2 of 2 are here. 1 isn't complete yet.",
      partway: true,
    });
    expect(noticeOf(ended([]))).toEqual({
      text: "Bringing bots over stopped partway. We couldn't confirm which bots came over.",
      partway: true,
    });
    expect(noticeOf(ended([landed(CORAL), under(DAHLIA)], { stopped: true }))).toBeNull();
  });
});

describe("Finish that can't bring the rest", () => {
  it("#6444: an older engine that would make a deleted bot again is offered Finish only for bots not here yet", async () => {
    const older = (results: Result[], bots = [CORAL, DAHLIA]) =>
      ended(results, { bots, result: { id: "i1", status: "stopped", bots: results } });
    // Dahlia was begun, and may have been deleted since: only a new look at the source tells.
    const begun = await open(older([landed(CORAL), under(DAHLIA)]));
    expect(begun.primary()).toEqual(["Check again"]);
    await begun.press("Check again");
    expect(begun.calls).toEqual(["clear", "look again"]);
    // So may one here from before that the run never reached.
    const before = { ...DAHLIA, before: true, botId: "dahlia-1" };
    const waiting = await open(older([landed(CORAL), never(before)], [CORAL, before]));
    expect(waiting.primary()).toEqual(["Check again"]);
    const fresh = await open(older([landed(CORAL), never(DAHLIA)]));
    expect(fresh.primary()).toEqual(["Finish"]);
  });

  it("#6444: after a run that failed, the source is checked again for the reason, and Finish isn't offered", async () => {
    const sheet = await open(
      ended([landed(CORAL), under(DAHLIA)], {
        result: { id: "i2", status: "failed", bots: [landed(CORAL), under(DAHLIA)] },
      }),
    );
    expect(sheet.buttons()).not.toContain("Finish");
    expect(sheet.primary()).toEqual(["Check again"]);
    await sheet.press("Check again");
    // Nothing starts: the source is looked at, which says why it can't be read.
    expect(sheet.calls).toEqual(["clear", "look again"]);
  });

  it("#6391: after a run that failed, Check again ticks a bot with a chat that couldn't be saved too", async () => {
    const bots = [landed(CORAL, { left: { chatsFailed: 1 } }), landed(DAHLIA), under(FERN)];
    const sheet = await open(
      ended(bots, { bots: [CORAL, DAHLIA, FERN], result: { id: "i2", status: "failed", bots } }),
      found([CORAL, DAHLIA, FERN]),
    );
    await sheet.press("Check again");
    const none = { files: 0, skills: 0, chats: 0, schedules: 0 };
    const here = { before: true, new: none };
    await sheet.draw(
      found([
        { ...CORAL, ...here, botId: "coral-1", unfinished: true },
        { ...DAHLIA, ...here, botId: "dahlia-1" },
        { ...FERN, ...here, botId: "fern-1", unfinished: true },
      ]),
    );
    expect(sheet.ticked()).toEqual([true, false, true]);
  });

  it("#6444: a bot its source no longer has keeps its row, whether it was here already or not", async () => {
    const begun = { ...DAHLIA, before: true, botId: "dahlia-1" };
    const results = [landed(CORAL)];
    const sheet = await open(
      ended(results, {
        bots: [CORAL, begun, FERN],
        result: { id: "i2", status: "done", bots: results },
      }),
    );
    expect(sheet.title()).toBe("1 bot is here");
    expect(sheet.rows().map(([name, line]) => [name, line])).toEqual([
      ["Coral", "1 chat · 1 routine, paused · 1 skill"],
      ["Dahlia", "Not updated yet"],
      ["Fern", "Not brought over yet"],
    ]);
    expect(sheet.buttons()).not.toContain("Finish");
  });
});

describe("what came of a bot already here", () => {
  const before = (name: string) =>
    listed(name, {
      before: true,
      botId: `${name.toLowerCase()}-1`,
      chats: 9,
      new: { chats: 1, skills: 0, schedules: 0, files: 0 },
    });
  const lines = async (came: Result["came"][]) => {
    const bots = came.map((_, at) => before(["Coral", "Dahlia", "Fern", "Moss"][at]!));
    const results = bots.map((bot, at) => landed(bot, { came: came[at]!, paused: 0 }));
    const sheet = await open(
      ended(results, { bots, result: { id: "i1", status: "done", bots: results } }),
    );
    return sheet.rows().map(([, line]) => line);
  };

  it("#6444: says how many new messages came for each bot brought before, or Nothing new", async () => {
    expect(
      await lines([
        { messages: 12, workItems: 3 },
        { chats: 1, messages: 1, skills: 2 },
        {},
        { messages: 0 },
      ]),
    ).toEqual([
      "12 new messages",
      "1 chat · 1 new message · 2 skills",
      "Nothing new",
      "Nothing new",
    ]);
  });

  it.each<[string, Record<string, number>]>([
    ["a note that couldn't be read", { filesUnreadable: 1 }],
    ["an old chat cut short", { chatsCutShort: 1 }],
    ["messages not read this time", { messagesNotReadYet: 4 }],
  ])("#6444: with %s it says that nothing new came, never that nothing is new", async (_, left) => {
    const bot = before("Coral");
    const of = async (stayed: Record<string, number>) => {
      const results = [landed(bot, { came: {}, left: stayed, paused: 0 })];
      const sheet = await open(
        ended(results, { bots: [bot], result: { id: "i1", status: "done", bots: results } }),
      );
      return sheet.rows()[0]![1];
    };
    expect(await of(left)).toMatch(/^Nothing new came over/);
    // What the person changed here is kept, which isn't something left behind.
    expect(await of({ filesKept: 2 })).toBe("Nothing new");
  });

  it("#6444: never says Nothing new when only its notes changed", async () => {
    expect(await lines([{ filesUpdated: 1 }, { files: 2 }])).toEqual(["Updated", "Updated"]);
  });

  it("#6444: a new bot's line counts no messages, and one cut short never says Nothing new", async () => {
    const run = ended([
      landed(CORAL, { came: { chats: 1, messages: 40 }, paused: 0 }),
      landed(before("Dahlia"), { came: {}, paused: 0, unfinished: true }),
    ]);
    const sheet = await open({ ...run, bots: [run.bots[0]!, { ...run.bots[1]!, before: true }] });
    expect(sheet.rows().map(([, line]) => line)).toEqual(["1 chat", "Not complete yet"]);
  });
});

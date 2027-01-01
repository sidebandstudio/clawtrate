// Settings › Skills: what the list says of each skill, and what each press on the page sends, with a
// stand-in for the engine's answers. Every name is made up.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type OwnSkill,
  type SharedSkill,
  type SkillFiles,
  type SkillLibrary as Library,
  type SkillPlace,
  type SkillStanding,
  type WaitingSkill,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { SkillsSection, type RemovedSkill } from "../src/bots/BotSkills.tsx";
import { setBotSettingsOpener, settlement } from "../src/bots/settings-request.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { readDraft, writeDraft } from "../src/kept-drafts.ts";
import { botsNamed, followerIds, foundBy, skillRows } from "../src/settings/skills-list.ts";
import { SKILLS_WORDS as W } from "../src/settings/skills-words.ts";
import { skillsGone, skillsShown, useSkillsSection } from "../src/settings/SkillsPage.tsx";

/** What a test lists: nothing deleted, unless it says so. */
type SkillLibrary = Pick<Library, "shared" | "own"> & Partial<Library>;
type Node = { type: unknown; props: Record<string, unknown>; children: (Node | string)[] };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): {
    root: { findAll(test: (node: Node) => boolean): Node[] };
    unmount(): void;
  };
  act(work: () => void | Promise<void>): Promise<void>;
};

const bot = (id: string, more: Partial<Bot> = {}): Bot =>
  ({ id, name: id[0]!.toUpperCase() + id.slice(1), permissions: "ask", ...more }) as Bot;
const BOTS = [bot("wren"), bot("otto"), bot("pip"), bot("june")];

const own = (botId: string, name: string, hash: string | null = `${botId}-${name}`): OwnSkill => ({
  ...{ botId, name, editable: true, description: `Does ${name}.`, hash },
});
const stands = (botId: string, more: Partial<SkillStanding> = {}): SkillStanding => ({
  ...{ botId, on: true, current: true, changed: false, ...more },
});
const shared = (name: string, ...bots: SkillStanding[]): SharedSkill => ({
  ...{ id: `s-${name}`, name, description: `Does ${name}.`, versionId: `v-${name}` },
  ...{ hash: `v-${name}`, files: [{ path: "SKILL.md", executable: false }], bots },
});

function stateOf(bots: Bot[], more: Partial<ClawtrateState["connection"]> = {}): ClawtrateState {
  return {
    ...initialState,
    bots,
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      library: true,
      gatewayId: "engine-1",
      canOperate: true,
      canManage: true,
      ...more,
    },
  } as ClawtrateState;
}

let opened: { unmount(): void } | undefined;
afterEach(async () => {
  await act(() => opened?.unmount());
  opened = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** The skills on Wren's own page. */
async function botPage(
  state: ClawtrateState,
  bridge: ClawtrateBridge,
  removed: RemovedSkill | null = null,
) {
  const children = createElement(SkillsSection, {
    botId: "wren",
    name: "Wren",
    agent: "Codex",
    unused: [],
    commandsRev: 0,
    runs: "",
    admin: true,
    connection: state.connection,
    removed,
    changes: { by: () => null, gone: () => [] },
    onOpen: vi.fn(),
    onAdd: vi.fn(),
    onUndo: vi.fn(),
    onUndone: vi.fn(),
    onReread: vi.fn(),
    announce: vi.fn(),
  });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children }));
  });
  opened = tree;
  return tree;
}

it.each(["restoreBotSkill", "listBotSkills"] as const)(
  "#7494: Try again in a bot's skills repeats the failed %s request",
  async (failed) => {
    const state = stateOf(BOTS);
    const sent: BridgeCommand[] = [];
    const bridge = {
      getState: () => state,
      subscribe: () => () => {},
      invoke: async (command: BridgeCommand) => {
        sent.push(command);
        if (command.type !== failed) return { own: [], agent: [] };
        if (sent.filter(({ type }) => type === failed).length === 1)
          throw new Error("Not connected.");
        return failed === "listBotSkills" ? { own: [], agent: [] } : undefined;
      },
    } as unknown as ClawtrateBridge;
    const tree = await botPage(state, bridge, {
      name: "tide",
      botId: "wren",
      archived: "tide-1",
      on: "engine-1",
    });
    const press = (label: string) =>
      act(async () => {
        const [button] = tree.root.findAll(
          (node) => node.type === "button" && node.children[0] === label,
        );
        await (button!.props.onClick as () => void)();
      });
    if (failed === "restoreBotSkill") await press("Undo");
    await press("Try again");
    const attempts = sent.filter(({ type }) => type === failed);
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);
    if (failed === "restoreBotSkill")
      expect(attempts[1]).toMatchObject({ botId: "wren", archived: "tide-1" });
    expect(tree.root.findAll((node) => node.props.role === "alert")).toHaveLength(0);
  },
);

it.each([true, false])(
  "#2112: the bot shows both reasons once under the old skill name, with a local copy %s",
  async (local) => {
    const name = "notes";
    const renamed = "The old copy couldn't be renamed.";
    const taken = "A folder already has this name.";
    const state = stateOf(BOTS);
    const bridge = {
      getState: () => state,
      subscribe: () => () => {},
      invoke: async () => ({
        own: local ? [{ name, editable: true, shared: true }] : [],
        agent: [],
        left: [renamed, taken, renamed].map((why) => ({ name, why })),
      }),
    } as unknown as ClawtrateBridge;
    const tree = await botPage(state, bridge);
    const rows = tree.root.findAll((node) => node.props.className === "b-row-main");
    expect(rows).toHaveLength(1);
    const reasons = tree.root.findAll((node) => node.type === "small");
    expect(reasons.map((node) => node.children.join(""))).toEqual([renamed, taken]);
  },
);

it("#2112: the bot's page lists each of its own skills that waits, also one whose name isn't said to this person", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => errors.mockRestore());
  const why = "The bot's own skill is still in its archive.";
  const waiting: WaitingSkill[] = [
    { botId: "wren", skillId: "s-tide", name: "tide", why, unseenBy: "claude" },
    { botId: "wren", why },
    { botId: "wren", why },
  ];
  const state = stateOf(BOTS);
  const tree = await botPage(state, {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async () => ({ own: [], agent: [], waiting }),
  } as unknown as ClawtrateBridge);
  const rows = tree.root.findAll((node) => node.props.className === "b-row-main");
  const said = rows.map((row) =>
    row.children.map((node) => (typeof node === "string" ? node : node.children.join(""))),
  );
  const unnamed = [W.ownUnnamed, why];
  expect(said).toEqual([
    ["tide", `${why} Claude Code doesn't see the newer skill now.`],
    unnamed,
    unnamed,
  ]);
  expect(errors.mock.calls.filter(([each]) => String(each).includes("same key"))).toEqual([]);
});

/** The page as in a window; `answer` is the stand-in's to each command that isn't a plain read. */
async function mount(
  library: SkillLibrary,
  options: {
    state?: ClawtrateState;
    answer?: (command: BridgeCommand, library: SkillLibrary) => unknown;
    /** What each skill says; a test changes it as another device would. */
    says?: { versionId: string; text: string; made?: string };
    /** Refuses the next read of a skill's text. */
    unread?: { next: boolean };
    /** What a skill's files are, for What's different. */
    files?: (of: SkillPlace) => SkillFiles | Promise<SkillFiles>;
  } = {},
) {
  const says = options.says ?? { versionId: "v-1", text: "How." };
  const listeners = new Set<() => void>();
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  vi.stubGlobal("document", {
    ...{ getElementById: () => ({}), querySelector: () => null, addEventListener: () => {} },
  });
  vi.stubGlobal("window", {
    addEventListener: (kind: string, listener: () => void) =>
      kind === "focus" && listeners.add(listener),
    removeEventListener: (_kind: string, listener: () => void) => listeners.delete(listener),
  });
  let state = options.state ?? stateOf(BOTS);
  const watching = new Set<() => void>();
  const sent: BridgeCommand[] = [];
  const said: string[] = [];
  let reads = 0;
  let closed = 0;
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: (watch: () => void) => {
      watching.add(watch);
      return () => watching.delete(watch);
    },
    invoke: async (command: BridgeCommand) => {
      if (command.type === "listSharedSkills") {
        reads += 1;
        return structuredClone({ deleted: [], ...library });
      }
      if (command.type === "readSharedSkill" || command.type === "readBotSkill") {
        if (options.unread?.next) {
          options.unread.next = false;
          throw new Error("Can't read it.");
        }
        return { ...says, hash: says.versionId, description: "What for." };
      }
      if (command.type === "readSkillFiles") {
        if (!options.files) throw new Error("Can't read its files.");
        return options.files(command.of);
      }
      sent.push(command);
      return options.answer?.(command, library);
    },
  } as unknown as ClawtrateBridge;
  function Page() {
    const view = useSkillsSection({
      ...{ bots: state.bots, toNav: null, shown: true, announce: (text) => said.push(text) },
      onClose: () => (closed += 1),
    });
    return createElement("main", null, view.title, view.back, view.body, view.foot) as ReactNode;
  }
  let tree!: ReturnType<typeof create>;
  const settle = async (work: () => void) =>
    act(async () => {
      work();
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    });
  await settle(() => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Page) }));
  });
  opened = tree;
  const text = (node: Node | string): string =>
    typeof node === "string" ? node : node.children.map(text).join("");
  const all = (test: (node: Node) => boolean) =>
    tree.root.findAll((node) => typeof node.type === "string" && test(node));
  const button = (name: string) => {
    const found = all(
      (node) =>
        node.type === "button" &&
        [node.props["aria-label"], text(node)].some((each) => each === name),
    );
    if (found.length !== 1) throw new Error(`${found.length} buttons named ${name}`);
    return found[0]!;
  };
  return {
    ...{ sent, said, all, text, button, settle, reads: () => reads, closed: () => closed },
    shown: () => text(all((node) => node.type === "main")[0]!),
    press: (name: string) => settle(() => (button(name).props.onClick as () => void)()),
    open: (row: string) =>
      settle(() =>
        (all((node) => node.props["data-page"] === row)[0]!.props.onClick as () => void)(),
      ),
    row: (id: string) => {
      const { name } = state.bots.find((each) => each.id === id)!;
      const rows = all((node) => /(^| )sp-row( |$)/.test(String(node.props.className)));
      const its = rows.map(text).filter((row) => row.startsWith(name));
      return its.find((row) => row !== `${W.changedItself(name)}${W.see}`)!;
    },
    toggle: (id: string) =>
      settle(() =>
        (
          all((node) => node.props["data-testid"] === `skill-bot-${id}`)[0]!.props
            .onClick as () => void
        )(),
      ),
    focus: () => settle(() => listeners.forEach((listener) => listener())),
    /** The bot's switch: whether it is on, and whether a press on it is still on its way. */
    switched: (id: string) => {
      const [toggle] = all((node) => node.props["data-testid"] === `skill-bot-${id}`);
      return [toggle!.props["aria-checked"], toggle!.props["aria-busy"] === true];
    },
    type: (value: string) =>
      settle(() =>
        (all((node) => node.type === "textarea")[0]!.props.onChange as (event: unknown) => void)({
          target: { value },
        }),
      ),
    /** What the open edit has, or undefined with none open. */
    typed: () => all((node) => node.type === "textarea")[0]?.props.value,
    rows: () =>
      all((node) => typeof node.props["data-page"] === "string").map(
        (node) => node.props["data-page"],
      ),
    become: (next: ClawtrateState) =>
      settle(() => {
        state = next;
        watching.forEach((watch) => watch());
      }),
  };
}

describe("Settings › Skills", () => {
  it("#4321: is listed only on an engine that keeps shared skills, and left once another one hasn't", () => {
    const { connection } = stateOf(BOTS);
    expect(skillsShown(connection)).toBe(true);
    expect(skillsShown({ ...connection, library: false })).toBe(false);
    expect(skillsGone({ ...connection, library: false })).toBe(true);
    // One that doesn't answer yet has said nothing.
    expect(skillsGone({ ...connection, library: false, status: "connecting" })).toBe(false);
  });

  it("#4321: shared skills come first, a changed one on top; a bot's own are joined only where every file is alike", () => {
    const rows = skillRows(
      {
        shared: [
          shared("alpha", stands("wren")),
          shared("beta", stands("wren"), stands("otto", { changed: true })),
        ],
        own: [
          own("pip", "zeta"),
          ...[own("wren", "note", "a"), own("otto", "Note", "b")],
          ...[own("wren", "pack", "same"), own("pip", "pack", "same")],
          ...[own("otto", "unread", null), own("june", "unread", null)],
          own("june", "alpha"),
        ],
      },
      BOTS,
    );
    expect(rows.shared.map(({ skill }) => skill.name)).toEqual(["beta", "alpha"]);
    expect(rows.own.map(({ key, alike }) => [key, alike])).toEqual([
      ["own:wren:pack", true],
      ["own:pip:pack", true],
      ["own:wren:note", false],
      ["own:otto:Note", false],
      // Not known to be alike, so not said.
      ["own:otto:unread", false],
      ["own:june:unread", false],
      ["own:pip:zeta", false],
      ["own:june:alpha", false],
    ]);
    expect(rows.own.at(-1)!.shared?.name).toBe("alpha");
    const [beta] = rows.shared;
    expect(["bet", "OTTO", "does beta", "pip"].map((each) => foundBy(beta!, BOTS, each))).toEqual([
      ...[true, true, true, false],
    ]);
    const zoe = BOTS.map((each) => ({ ...each, name: "Zoë".normalize("NFD") }));
    expect(foundBy(beta!, zoe, "zoë".normalize("NFC")), "#9390").toBe(true);
    expect(botsNamed(BOTS, ["otto", "wren"])).toBe("Wren and Otto");
    expect(botsNamed(BOTS, ["june", "otto", "wren", "pip"])).toBe("all 4 bots");
  });

  it("#4321: a skill's page says how each bot stands with it, and nothing where the engine doesn't know", async () => {
    const page = await mount({
      shared: [
        shared(
          "tide",
          ...[stands("wren"), stands("otto", { changed: true })],
          stands("pip", { current: false }),
        ),
      ],
      own: [own("june", "Tide")],
    });
    expect(page.shown()).toContain(`${W.on("Wren, Otto and Pip")} · ${W.changed("Otto", 1)}`);
    await page.open("shared:s-tide");
    expect(page.row("wren")).toBe("Wren");
    expect(page.row("otto")).toContain(W.follows);
    expect(page.row("pip")).toContain(W.nextRun);
    expect(page.row("june")).toContain(W.hasOwn("Tide"));
    expect(page.shown()).toContain(W.reaches("Wren and Pip"));
    expect(page.shown()).toContain("What for.");
  });

  it("#2112: Off and Delete identify the bot that still has the skill, and clear the warning after a successful run", async () => {
    const left =
      "Clawtrate couldn't remove this skill from the bot's folder, so the bot can still use it. The next run tries again.";
    const failed = stands("otto", { on: false, left });
    const skill = shared("tide", stands("wren"), failed);
    const library = {
      shared: [skill],
      own: [],
      deleted: [
        { id: "old", name: "wind", wasOn: ["pip"], bots: [stands("pip", { on: false, left })] },
      ],
    };
    const page = await mount(library);
    expect(page.shown()).toContain("On Wren");
    expect(page.shown()).toContain(`Otto ${left}`);
    expect(page.shown()).toContain(`Pip ${left}`);
    await page.open("shared:s-tide");
    expect(page.row("otto")).toContain(left);
    expect(page.row("otto")).not.toContain(W.offNextRun);
    expect(page.row("wren")).not.toContain(left);
    skill.bots.pop();
    await page.focus();
    expect(page.row("otto")).not.toContain(left);
  });

  it("#2112: a reader sees a failed removal instead of Off and gets no deleted skill details", async () => {
    const left =
      "Clawtrate couldn't remove this skill from the bot's folder, so the bot may still be able to use it. The next run tries again.";
    const page = await mount(
      {
        shared: [shared("tide", stands("otto", { on: false, left }))],
        own: [],
        deleted: [
          { id: "old", name: "wind", wasOn: ["pip"], bots: [stands("pip", { on: false, left })] },
        ],
      },
      { state: stateOf(BOTS, { canManage: false }) },
    );
    expect(page.shown()).not.toContain("wind");
    expect(page.shown()).not.toContain("Not on any bot");
    await page.open("shared:s-tide");
    expect(page.row("otto")).toBe(`Otto${left}`);
  });

  it("#4860: a bot a skill didn't reach says the engine's sentence for why, and the usual again once a run brought it, with the page open", async () => {
    const why = "This computer's disk is full.";
    const library = {
      shared: [
        shared(
          "tide",
          ...[stands("wren"), stands("otto", { current: false, left: why })],
          ...[stands("pip", { current: false }), stands("june", { changed: true, left: why })],
        ),
      ],
      own: [],
    };
    const page = await mount(library);
    await page.open("shared:s-tide");
    expect(page.row("otto")).toContain(why);
    expect(page.row("otto")).not.toContain(W.nextRun);
    expect(page.row("pip")).toContain(W.nextRun);
    // One that follows its own changes waits for nothing.
    expect(page.row("june")).toContain(W.follows);
    const bots = (more: Partial<SkillStanding>) =>
      (library.shared[0]!.bots[1] = stands("otto", more));
    // Edited since: the next run brings that one.
    bots({ current: false });
    await page.focus();
    expect(page.row("otto")).toContain(W.nextRun);
    bots({ current: false, left: why });
    await page.focus();
    expect(page.row("otto")).toContain(why);
    // Its run starts, and brings it.
    bots({});
    const tasksByBot = { otto: [{ key: "t-1", status: "running" }] };
    await page.become({ ...stateOf(BOTS), tasksByBot } as unknown as ClawtrateState);
    expect(page.row("otto")).toBe("Otto");
  });

  it.each([true, false])(
    "#5506: a shared skill shows the bot's description only when it has no status, can manage %s",
    async (canManage) => {
      const bots = [bot("wren", { theme: "weather" }), bot("otto", { theme: "editing" })];
      const page = await mount(
        { shared: [shared("tide", stands("wren"), stands("otto", { changed: true }))], own: [] },
        { state: stateOf(bots, { canManage }) },
      );
      await page.open("shared:s-tide");
      const value = canManage ? "" : W.isOn;
      expect(page.row("wren")).toBe(`Wrenweather${value}`);
      expect(page.row("otto")).toBe(`Otto${W.follows}${value}`);
    },
  );

  it("#2112: a bot's own skill that waits is said in place of the bot's description, beside a status the shared one has", async () => {
    const why =
      "The bot's own skill is still in its archive. The bot's next run tries to put it back.";
    const bots = ["wren", "otto", "pip"].map((id) => bot(id, { theme: "weather" }));
    const library: SkillLibrary = {
      shared: [shared("tide", stands("wren"), stands("otto", { changed: true }))],
      own: [],
      waiting: ["wren", "otto"].map((botId) => ({
        ...{ botId, skillId: "s-tide", name: "tides", why },
      })),
    };
    const page = await mount(library, { state: stateOf(bots) });
    await page.open("shared:s-tide");
    expect(page.row("wren")).toBe(`Wrentides: ${why}`);
    expect(page.row("otto")).toBe(`Otto${W.follows}tides: ${why}`);
    expect(page.row("pip")).toBe("Pipweather");
    delete library.waiting;
    await page.focus();
    expect(page.row("wren")).toBe("Wrenweather");
    expect(page.row("otto")).toBe(`Otto${W.follows}`);
  });

  it("#5506: a bot's own skill shows its short description under the bot's name", async () => {
    const page = await mount(
      { shared: [], own: [own("wren", "tide")] },
      { state: stateOf([bot("wren", { theme: "weather" }), bot("otto")]) },
    );
    await page.open("own:wren:tide");
    expect(page.row("wren")).toBe(`Wrenweather${W.itsOwn}`);
  });

  it("#2112: a bot's own skill that waits in its archive is said in the bot's row, after Off, a rename and Delete, and no longer once it is back", async () => {
    const why =
      "The bot's own skill is still in its archive. The bot's next run tries to put it back.";
    const newer = "Codex doesn't see the newer skill now.";
    const waits = (botId: string, more: Partial<WaitingSkill> = {}): WaitingSkill => ({
      ...{ botId, skillId: "s-tide", name: "tide", why, ...more },
    });
    const library: SkillLibrary = {
      shared: [shared("tide", stands("wren")), shared("wind", stands("otto"))],
      own: [own("otto", "tide")],
      // Off for Otto, who has a newer one; on for Wren under the skill's new name.
      waiting: [
        waits("otto", { unseenBy: "codex" }),
        waits("wren", { name: "tides" }),
        // Of another skill, so not said here.
        waits("pip", { skillId: "s-wind", name: "wind" }),
      ],
      deleted: [{ id: "s-gone", name: "gone", wasOn: ["pip"] }],
    };
    const page = await mount(library);
    await page.open("shared:s-tide");
    expect(page.row("otto")).toBe(`Otto${W.hasOwn("tide")}${why} ${newer}`);
    expect(page.row("wren")).toBe(`Wrentides: ${why}`);
    expect(page.row("pip")).toBe("Pip");
    // The words of a program this app doesn't know by name are left out.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => errors.mockRestore());
    library.waiting = [waits("otto", { unseenBy: "later" }), waits("otto", { name: "tides" })];
    library.own = [];
    await page.focus();
    expect(page.row("otto")).toBe(`Otto${why}tides: ${why}`);
    expect(errors.mock.calls.filter(([said]) => String(said).includes("same key"))).toEqual([]);
    expect(page.row("wren")).toBe("Wren");
    delete library.waiting;
    await page.focus();
    expect(page.row("otto")).toBe("Otto");

    // Of one deleted, by its name where that is another; a person it isn't said to sees none.
    for (const [name, said] of [
      ["gone", why],
      ["tides", `tides: ${why}`],
      [undefined, why],
    ]) {
      library.waiting = [{ botId: "pip", skillId: "s-gone", why, ...(name && { name }) }];
      const list = await mount(library);
      expect(list.shown()).toContain(`${W.wasOn("Pip")}Pip ${said}`);
    }
  });

  it("#2112: where Settings has no row for a bot's own skill that waits, with one bot or once the share is undone, the bot's own list says why", async () => {
    const why =
      "The bot's own skill is still in its archive. The bot's next run tries to put it back.";
    const waiting = [{ botId: "wren", skillId: "s-tide", name: "tide", why }];
    const on = { shared: [shared("tide", stands("wren"))], own: [], waiting };
    const undone = { shared: [], own: [own("wren", "wind")], waiting, deleted: [] };
    for (const [library, bots] of [
      [on, 1],
      [undone, BOTS.length],
    ] as const) {
      const state = stateOf(BOTS.slice(0, bots));
      const page = await mount(library, { state });
      if (library === on) await page.open("shared:s-tide");
      expect(page.shown()).not.toContain(why);
      const tree = await botPage(state, {
        getState: () => state,
        subscribe: () => () => {},
        invoke: async () => ({ own: library.own, agent: [], waiting }),
      } as unknown as ClawtrateBridge);
      const lines = tree.root.findAll((node) => node.type === "small");
      expect(lines.map((node) => node.children.join(""))).toContain(why);
    }
  });

  it("#4321: turning a bot's own skill on for another bot shares it, and the page goes on as the shared one's", async () => {
    const page = await mount(
      { shared: [], own: [own("wren", "tide")] },
      {
        answer: (_command, library) => {
          library.own = [];
          library.shared = [shared("tide", stands("wren"), stands("otto", { current: false }))];
          return { skillId: "s-tide", versionId: "v-tide" };
        },
      },
    );
    expect(page.shown()).toContain(W.lead);
    await page.open("own:wren:tide");
    expect(page.row("wren")).toContain(W.itsOwn);
    await page.toggle("otto");
    expect(page.sent).toMatchObject([
      { type: "shareSkill", name: "tide", from: { botId: "wren" }, botIds: ["otto"] },
    ]);
    expect(page.said).toEqual([W.turnedOn("Otto")]);
    expect(page.row("otto")).toContain(W.nextRun);
    expect(page.shown()).toContain(W.followOne);
  });

  it("#4321: for a bot with its own one the engine's sentence says so, and its button leaves Settings for that bot's skills", async () => {
    const sentence = "Otto already has its own skill named tide.";
    const page = await mount(
      { shared: [shared("tide", stands("wren"))], own: [own("otto", "tide")] },
      {
        answer: () => Promise.reject(Object.assign(new Error(sentence), { kind: "own-skill" })),
      },
    );
    await page.open("shared:s-tide");
    await page.toggle("otto");
    expect(page.shown()).toContain(sentence);
    expect(page.row("otto")).toContain(W.hasOwn("tide"));
    const asked: string[] = [];
    onTestFinished(setBotSettingsOpener((botId) => asked.push(botId)));
    await page.press(W.openSkills("Otto"));
    expect([page.closed(), asked]).toEqual([1, ["otto"]]);
    // Where a request lands: the bot's settings, at its Skills group, never pressed.
    const request = { botId: "otto", part: "skills" as const, seq: 1 };
    expect(settlement(request, "otto", () => "usable")).toEqual({
      ...{ focus: "[data-bs-skills]", press: false },
    });
    expect(settlement(request, "otto", () => null)).toBeNull();
  });

  it("#7311: turning a shared skill off says which run will stop using it", async () => {
    const page = await mount(
      { shared: [shared("tide", stands("wren"))], own: [] },
      {
        answer: (_command, library) => {
          library.shared = [shared("tide", stands("wren", { on: false }))];
        },
      },
    );
    await page.open("shared:s-tide");
    await page.toggle("wren");
    expect(page.said).toEqual(["Off for Wren from the next run that starts on its own"]);
    expect(page.row("wren")).toContain("Off from the next run that starts on its own.");
  });

  it("#4321: a refused press says why where it was made, and changes nothing shown", async () => {
    const page = await mount(
      { shared: [shared("tide", stands("wren"))], own: [] },
      { answer: () => Promise.reject(new Error("That bot is gone.")) },
    );
    await page.open("shared:s-tide");
    await page.toggle("wren");
    expect(page.sent).toMatchObject([{ type: "switchSharedSkill", botId: "wren", on: false }]);
    expect(page.shown()).toContain("That bot is gone.");
    expect(page.said).toEqual(["That bot is gone."]);
    expect(page.row("wren")).toBe("Wren");
    expect(page.switched("wren")).toEqual([true, false]);
    expect(page.switched("otto")).toEqual([false, false]);
  });

  /** An engine that keeps `says`, and refuses a save over any other version. */
  const keeping = (says: { versionId: string; text: string }) => (command: BridgeCommand) => {
    if (command.type !== "saveSharedSkill") return undefined;
    if (command.versionId !== says.versionId) throw new Error("This skill changed since.");
    says.text = command.text;
    says.versionId += "+";
    return { versionId: says.versionId };
  };

  it.each([
    ["shared", "Undo"],
    ["bot’s own", "Undo"],
    ["shared", "continued typing"],
    ["bot’s own", "continued typing"],
    ["shared", "reopened draft"],
    ["shared", "matching text"],
  ])(
    "#7071: for a %s skill, %s uses the saved version even when the next read is newer",
    async (kind, action) => {
      const sharedSkill = kind === "shared";
      const name = (sharedSkill ? "shared-" : "own-") + action.split(" ")[0]!.toLowerCase();
      const says = { versionId: "v1", text: "Before." };
      const reply = Promise.withResolvers<void>();
      const page = await mount(
        sharedSkill
          ? { shared: [shared(name)], own: [] }
          : { shared: [], own: [own("wren", name)] },
        {
          says,
          answer: async (command) => {
            if (command.type !== "saveSharedSkill" && command.type !== "saveBotSkill") return;
            const expected = command.type === "saveSharedSkill" ? command.versionId : command.hash;
            if (expected !== says.versionId) throw new Error("This skill changed since.");
            const revision = expected === "v1" ? "v2" : "v4";
            Object.assign(says, { versionId: revision, text: command.text });
            await reply.promise;
            return sharedSkill ? { versionId: revision } : { hash: revision };
          },
        },
      );
      await page.open(sharedSkill ? `shared:s-${name}` : `own:wren:${name}`);
      await page.press(`${W.edit} ${name}`);
      await page.type("Mine.");
      await page.press(W.save);
      expect(says.versionId).toBe("v2");
      if (action !== "Undo") await page.type("More.");
      const theirs = action === "matching text" ? "Mine." : "Theirs.";
      Object.assign(says, { versionId: "v3", text: theirs });
      await page.settle(reply.resolve);
      if (action !== "matching text") expect(page.shown()).toContain(theirs);
      if (action === "reopened draft") {
        await page.press("Back to Skills");
        await page.open(`shared:s-${name}`);
      }
      await page.press(action === "Undo" ? W.undo : W.save);
      expect(page.sent.at(-1)).toMatchObject(sharedSkill ? { versionId: "v2" } : { hash: "v2" });
      expect(says.text).toBe(theirs);
      expect(page.said).not.toContain(W.undone);
      expect(page.shown()).toContain(W.overIt);
      expect(page.shown()).toContain(W.changedSince);
      expect(page.shown()).toContain(theirs);
      expect(page.typed()).toBe(action === "Undo" ? "Before." : "More.");
      // Only a deliberate Save over the conflict can replace the newer words.
      await page.press(W.save);
      expect(says.text).toBe(action === "Undo" ? "Before." : "More.");
    },
  );

  it.each(["refused", "lost", "unversioned"])(
    "#7071: after a save is %s, matching text alone never offers Undo",
    async (result) => {
      const name = "match-" + result;
      const says = { versionId: "v1", text: "Before." };
      const page = await mount(
        { shared: [shared(name)], own: [] },
        {
          says,
          answer: () => {
            Object.assign(says, { versionId: "v4", text: "Mine." });
            if (result !== "unversioned") throw new Error(result);
          },
        },
      );
      await page.open(`shared:s-${name}`);
      await page.press(`${W.edit} ${name}`);
      await page.type("Mine.");
      await page.press(W.save);
      expect(page.shown()).not.toContain(W.undo);
      expect(page.sent).toHaveLength(1);
    },
  );

  it("#7071: without a save receipt, continued typing is compared with the version now there", async () => {
    const says = { versionId: "v1", text: "Before." };
    const reply = Promise.withResolvers<void>();
    const page = await mount(
      { shared: [shared("compare")], own: [] },
      {
        says,
        answer: async () => {
          await reply.promise;
          Object.assign(says, { versionId: "v4", text: "Mine." });
        },
      },
    );
    await page.open("shared:s-compare");
    await page.press(`${W.edit} compare`);
    await page.type("Mine.");
    await page.press(W.save);
    await page.type("More.");
    await page.settle(reply.resolve);
    expect(page.shown()).not.toContain(W.undo);
    expect(page.shown()).toContain(W.changedSince);
    expect(page.shown()).toContain(W.overIt);
    expect(page.shown()).toContain("Mine.");
    expect(page.typed()).toBe("More.");
  });

  it("#7071: leaving during Save keeps typing that returns to the original text", async () => {
    const says = { versionId: "v1", text: "Before.\n" };
    const reply = Promise.withResolvers<void>();
    const page = await mount(
      { shared: [shared("return")], own: [] },
      {
        says,
        answer: async (command) => {
          await reply.promise;
          return keeping(says)(command);
        },
      },
    );
    await page.open("shared:s-return");
    await page.press(`${W.edit} return`);
    await page.type("Mine.");
    await page.press(W.save);
    await page.type("Before.\n");
    await page.press("Back to Skills");
    await page.settle(reply.resolve);
    await page.open("shared:s-return");
    expect(says.text).toBe("Mine.");
    expect(page.typed()).toBe("Before.\n");
    await page.press(W.save);
    expect(says.text).toBe("Before.\n");
  });

  it("#7071: a refused Undo shows the proposed restoration even when someone saved the continued typing", async () => {
    const says = { versionId: "v1", text: "Before." };
    const reply = Promise.withResolvers<void>();
    const page = await mount(
      { shared: [shared("restore")], own: [] },
      {
        says,
        answer: async (command) => {
          await reply.promise;
          return keeping(says)(command);
        },
      },
    );
    await page.open("shared:s-restore");
    await page.press(`${W.edit} restore`);
    await page.type("Mine.");
    await page.press(W.save);
    await page.type("More.");
    await page.settle(reply.resolve);
    Object.assign(says, { versionId: "v3", text: "More." });
    const beforeUndo = page.said.length;
    await page.press(W.undo);
    expect(page.typed()).toBe("Before.");
    expect(page.shown()).toContain("More.");
    expect(page.shown()).toContain(W.changedSince);
    expect(page.shown()).not.toContain(W.saved("", 0));
    expect(page.said.slice(beforeUndo)).not.toContain(W.saved("", 0));
    expect(says.text).toBe("More.");
  });

  it.each(["Undo", "Save"])(
    "#7071: %s cannot silently write into another skill with identical text",
    async (action) => {
      const name = "replace-" + action.toLowerCase();
      const says = { versionId: "v1", text: "Before.", made: "100" };
      const reply = Promise.withResolvers<void>();
      const page = await mount(
        { shared: [], own: [own("wren", name)] },
        {
          says,
          answer: async (command) => {
            if (command.type !== "saveBotSkill") return;
            await reply.promise;
            Object.assign(says, { versionId: "v2", text: command.text });
            return { hash: "v2" };
          },
        },
      );
      await page.open(`own:wren:${name}`);
      await page.press(`${W.edit} ${name}`);
      await page.type("Mine.");
      await page.press(W.save);
      if (action === "Save") await page.type("More.");
      await page.settle(reply.resolve);
      says.made = "200";
      if (action === "Save") {
        await page.press("Back to Skills");
        await page.open(`own:wren:${name}`);
      }
      await page.press(action === "Save" ? W.save : W.undo);
      expect(page.sent).toHaveLength(1);
      expect(page.sent[0]).toMatchObject({ made: "100" });
      expect(says.text).toBe("Mine.");
      expect(page.typed()).toBe(action === "Save" ? "More." : "Before.");
      expect(page.shown()).toContain(W.changedSince);
    },
  );

  it("#7071: an older engine preserves indentation differences and never offers Undo from text alone", async () => {
    const says = { versionId: "v1", text: "Before." };
    const page = await mount(
      { shared: [shared("indent")], own: [] },
      {
        says,
        answer: (command) => {
          if (command.type !== "saveSharedSkill") return;
          Object.assign(
            says,
            says.versionId === "v1"
              ? { versionId: "v2", text: "  Mine.\n" }
              : { versionId: "v3", text: command.text + "\n" },
          );
        },
      },
    );
    await page.open("shared:s-indent");
    await page.press(`${W.edit} indent`);
    await page.type("Mine.");
    await page.press(W.save);
    expect(page.shown()).toContain(W.changedSince);
    expect(page.typed()).toBe("Mine.");
    expect(page.shown()).not.toContain(W.undo);
    await page.type("  Mine again.");
    await page.press(W.save);
    expect(page.typed()).toBeUndefined();
    expect(page.shown()).not.toContain(W.undo);
  });

  it("#7071: without a receipt a different skill read back stays beside the draft, with no Undo", async () => {
    const says = { versionId: "v1", text: "Before." };
    const page = await mount(
      { shared: [], own: [own("wren", "older")] },
      {
        says,
        answer: () => {
          Object.assign(says, { versionId: "v3", text: "Theirs." });
        },
      },
    );
    await page.open("own:wren:older");
    await page.press(`${W.edit} older`);
    await page.type("Mine.");
    await page.press(W.save);
    expect(page.typed()).toBe("Mine.");
    expect(page.shown()).toContain(W.changedSince);
    expect(page.shown()).toContain("Theirs.");
    expect(page.shown()).not.toContain(W.undo);
  });

  it("#4321: a refused save keeps what was typed; where the skill changed since, its text now stands beside it, and Save puts the typed one over that, with Undo", async () => {
    const says = { versionId: "v-1", text: "How." };
    let full = true;
    const page = await mount(
      { shared: [shared("changed", stands("wren"))], own: [] },
      {
        says,
        answer: (command) => {
          if (full) throw new Error("No room.");
          return keeping(says)(command);
        },
      },
    );
    await page.open("shared:s-changed");
    await page.press(`${W.edit} changed`);
    await page.type("Mine.");
    await page.press(W.save);
    expect([page.shown().includes("No room."), page.typed()]).toEqual([true, "Mine."]);
    expect(page.shown()).not.toContain(W.changedSince);

    full = false;
    Object.assign(says, { versionId: "v-2", text: "Theirs." });
    await page.press(W.save);
    expect(page.typed()).toBe("Mine.");
    expect(page.shown()).toContain(W.changedSince);
    expect(page.shown()).toContain("Theirs.");
    expect(page.shown()).toContain(W.overIt);
    expect(says.text).toBe("Theirs.");
    await page.press(W.save);
    expect(page.sent.at(-1)).toMatchObject({ versionId: "v-2", text: "Mine." });
    expect([says.text, page.typed()]).toEqual(["Mine.", undefined]);
    expect(page.shown()).toContain(W.saved("Wren", 1));
    await page.press(W.undo);
    expect(says.text).toBe("Theirs.");
  });

  it("#7311: a shared edit takes effect separately for each bot once idle", async () => {
    const says = { versionId: "v-1", text: "How." };
    const page = await mount(
      { shared: [shared("tide", stands("wren"), stands("otto"))], own: [own("wren", "wind")] },
      { says, answer: keeping(says) },
    );
    await page.open("shared:s-tide");
    await page.press(`${W.edit} tide`);
    expect(page.shown()).toContain(
      "Wren and Otto each follow this from the next run that starts on its own.",
    );
    await page.type("New steps.");
    await page.press(W.save);
    expect(page.shown()).toContain(
      "Saved. Wren and Otto each follow it from the next run that starts on its own.",
    );
    await page.press("Back to Skills");
    await page.open("own:wren:wind");
    await page.press(`${W.edit} wind`);
    expect(page.shown()).toContain("Wren follows this from its next run.");
  });

  it("#4321: an edit with nothing typed has the text as it is now, and a change made elsewhere shows as soon as the page reads it", async () => {
    const says = { versionId: "v-1", text: "How." };
    const page = await mount(
      { shared: [shared("elsewhere", stands("wren"))], own: [] },
      { says, answer: keeping(says) },
    );
    await page.open("shared:s-elsewhere");
    await page.press(`${W.edit} elsewhere`);
    Object.assign(says, { versionId: "v-2", text: "Theirs." });
    await page.focus();
    expect(page.typed()).toBe("Theirs.");
    await page.type("Theirs. And mine.");
    expect(page.shown()).not.toContain(W.changedSince);
    Object.assign(says, { versionId: "v-3", text: "Theirs again." });
    await page.focus();
    expect(page.shown()).toContain(W.changedSince);
    await page.press(W.cancel);
    expect(page.shown()).toContain("Theirs again.");
  });

  it("#4321: a save whose answer was lost was saved, once the skill says what was typed", async () => {
    const says = { versionId: "v-1", text: "How." };
    const unread = { next: false };
    const page = await mount(
      { shared: [shared("lost", stands("wren"))], own: [] },
      {
        ...{ says, unread },
        answer: (command) => {
          keeping(says)(command);
          throw new Error("The connection was lost.");
        },
      },
    );
    await page.open("shared:s-lost");
    await page.press(`${W.edit} lost`);
    await page.type("Mine.");
    await page.press(W.save);
    expect([page.typed(), page.sent.length]).toEqual([undefined, 1]);
    expect(page.shown()).toContain(W.saved("Wren", 1));
    expect(page.shown()).not.toContain("The connection was lost.");

    // Nor could it be read then: said, and known at the next read.
    await page.press(`${W.edit} lost`);
    await page.type("Mine again.");
    unread.next = true;
    await page.press(W.save);
    expect([page.shown().includes("The connection was lost."), page.typed()]).toEqual([
      ...[true, "Mine again."],
    ]);
    await page.focus();
    expect(page.typed()).toBeUndefined();
    expect(page.shown()).not.toContain("The connection was lost.");
  });

  it("#5912: the first list of a start drops no change, neither over a bot's copy of a shared skill nor over a skill that is gone", async () => {
    const engine = "engine-first-list";
    const keys = ["wren/tide", "wren/old-name", "wren/gone", "/s-gone"].map(
      (of) => `engine:${engine}|skill-edit:${of}`,
    );
    for (const key of keys) writeDraft(key, key);
    const [on, off] = [stands("wren"), stands("otto")];
    await mount(
      { shared: [shared("tide", on, off)], own: [own("otto", "wind")] },
      { state: stateOf(BOTS, { gatewayId: engine }) },
    );
    expect(keys.map(readDraft)).toEqual(keys);
  });

  it("#5912: a change typed over a skill stays when another has its name now, and the page says so", async () => {
    const says = { versionId: "a", text: "How.", made: "1" };
    const page = await mount(
      { shared: [], own: [own("otto", "again")] },
      { says, answer: keeping(says) },
    );
    await page.open("own:otto:again");
    await page.press(`${W.edit} again`);
    await page.type("Mine.");
    await page.press("Back to Skills");
    // The bot's skill was removed, and another was made under its name.
    Object.assign(says, { versionId: "b", text: "Another way.", made: "2" });
    await page.open("own:otto:again");
    expect(page.typed()).toBe("Mine.");
    expect(page.shown()).toContain(W.anotherSince);
    expect(page.shown()).toContain("Another way.");
    expect(page.shown()).not.toContain(W.changedSince);
    await page.press(W.cancel);
    expect([page.typed(), page.sent]).toEqual([undefined, []]);
    expect(page.shown()).toContain("Another way.");
    expect(page.shown()).not.toContain(W.anotherSince);
  });

  it("#4321: what is typed while a save is on its way stays, and the next save goes over what was just saved", async () => {
    const says = { versionId: "v-1", text: "How." };
    let go = () => {};
    const page = await mount(
      { shared: [shared("during", stands("wren"))], own: [] },
      {
        says,
        answer: (command) =>
          new Promise((done) => (go = () => done(undefined))).then(() => keeping(says)(command)),
      },
    );
    await page.open("shared:s-during");
    await page.press(`${W.edit} during`);
    await page.type("Mine.");
    await page.press(W.save);
    await page.type("Mine, and more.");
    await page.press(W.save); // The first is still on its way.
    await page.settle(() => go());
    expect([says.text, page.typed(), page.sent.length]).toEqual(["Mine.", "Mine, and more.", 1]);
    expect(page.shown()).not.toContain(W.changedSince);
    await page.press(W.save);
    await page.settle(() => go());
    expect([says.text, page.typed(), page.sent.length]).toEqual(["Mine, and more.", undefined, 2]);
  });

  it("#4321: closing Settings, or another computer and back, keeps an edit as it was typed", async () => {
    const library = {
      shared: [shared("closed", stands("wren"))],
      own: [own("otto", "closed-own")],
    };
    const first = await mount(library);
    for (const [row, name] of [
      ["shared:s-closed", "closed"],
      ["own:otto:closed-own", "closed-own"],
    ] as const) {
      await first.open(row);
      await first.press(`${W.edit} ${name}`);
      await first.type(`Mine for ${name}.`);
      await first.press("Back to Skills");
    }
    await act(() => opened?.unmount());
    const page = await mount(library);
    await page.open("shared:s-closed");
    expect(page.typed()).toBe("Mine for closed.");
    await page.become(stateOf(BOTS, { gatewayId: "engine-2" }));
    expect(page.rows()).toEqual(["shared:s-closed", "own:otto:closed-own"]);
    await page.open("shared:s-closed");
    expect(page.typed()).toBeUndefined();
    await page.become(stateOf(BOTS));
    await page.open("own:otto:closed-own");
    expect(page.typed()).toBe("Mine for closed-own.");
    await page.press(W.cancel);
    await page.press("Back to Skills");
    await page.open("own:otto:closed-own");
    expect(page.typed()).toBeUndefined();
  });

  it("#4321: a second bot turned on during the first waits where it can be seen, and both go on, with one write each", async () => {
    const go: (() => void)[] = [];
    const page = await mount(
      { shared: [], own: [own("wren", "quick")] },
      {
        answer: (command, library) =>
          new Promise((done) => go.push(() => done(undefined))).then(() => {
            if (command.type === "shareSkill") {
              library.own = [];
              library.shared = [shared("quick", stands("wren"), stands("otto"))];
              return { skillId: "s-quick", versionId: "v-1" };
            }
            if (command.type === "switchSharedSkill")
              library.shared[0]!.bots.push(stands(command.botId));
            return undefined;
          }),
      },
    );
    await page.open("own:wren:quick");
    await page.toggle("otto");
    await page.toggle("pip");
    await page.toggle("pip");
    expect([page.switched("otto"), page.switched("pip")]).toEqual([
      ...[
        [false, true],
        [false, true],
      ],
    ]);
    expect(page.sent).toHaveLength(1);
    await page.settle(() => go.shift()!());
    expect([page.switched("otto"), page.switched("pip")]).toEqual([
      ...[
        [true, false],
        [false, true],
      ],
    ]);
    await page.settle(() => go.shift()!());
    expect(page.switched("pip")).toEqual([true, false]);
    expect(page.sent).toMatchObject([
      { type: "shareSkill", name: "quick", botIds: ["otto"] },
      { type: "switchSharedSkill", skillId: "s-quick", botId: "pip", on: true },
    ]);
  });

  it("#4321: an answer that comes on another page leaves that page, and is said on its own", async () => {
    const says = { versionId: "v-1", text: "How." };
    let go = () => {};
    const page = await mount(
      { shared: [shared("late", stands("wren")), shared("other", stands("wren"))], own: [] },
      {
        says,
        answer: (command) =>
          new Promise((done) => (go = () => done(undefined))).then(() => keeping(says)(command)),
      },
    );
    await page.open("shared:s-late");
    await page.press(`${W.edit} late`);
    await page.type("Mine.");
    await page.press(W.save);
    await page.press("Back to Skills");
    await page.open("shared:s-other");
    await page.settle(() => go());
    expect(page.shown()).toMatch(/^other/);
    expect(page.shown()).not.toContain(W.undo);
    await page.press("Back to Skills");
    await page.open("shared:s-late");
    expect(page.shown()).toContain(W.saved("Wren", 1));
    expect(page.shown()).toContain(W.undo);
  });

  it("#4321: a bot's own skill that was shared meanwhile goes on as the shared one, with what was typed", async () => {
    const library: SkillLibrary = { shared: [], own: [own("wren", "moved")] };
    const page = await mount(library);
    await page.open("own:wren:moved");
    await page.press(`${W.edit} moved`);
    await page.type("Mine.");
    Object.assign(library, { own: [], shared: [shared("moved", stands("wren"), stands("otto"))] });
    await page.focus();
    expect(page.typed()).toBe("Mine.");
    expect(page.switched("otto")).toEqual([true, false]);
    expect(page.shown()).not.toContain(W.gone("moved"));
    await page.press(W.cancel);
    Object.assign(library, { shared: [] });
    await page.focus();
    expect(page.shown()).toContain(W.gone("moved"));
  });

  it("#4321: a text that can't be read says so with Try again, and no more once it was read", async () => {
    const unread = { next: true };
    const page = await mount({ shared: [shared("unread", stands("wren"))], own: [] }, { unread });
    await page.open("shared:s-unread");
    expect(page.shown()).toContain("Can't read it.");
    await page.press(W.again);
    expect(page.shown()).not.toContain("Can't read it.");
    expect(page.shown()).toContain("How.");
  });

  it("#4321: a bot is said to follow a skill only where that is known", async () => {
    const skill = shared(
      "known",
      ...[stands("wren"), stands("otto", { changed: null }), stands("pip", { current: false })],
    );
    expect(followerIds(skill, [own("pip", "Known")])).toEqual(["wren"]);
    const page = await mount({ shared: [skill], own: [own("pip", "Known")] });
    await page.open("shared:s-known");
    expect(page.shown()).toContain(W.reaches("Wren"));
    expect(page.shown()).not.toContain(W.followOne);
    const none = await mount({
      ...{ shared: [shared("unsure", stands("otto", { changed: null }))], own: [] },
    });
    await none.open("shared:s-unsure");
    expect(none.shown()).not.toContain(W.noneFollows);
    await none.press(`${W.edit} unsure`);
    expect(none.shown()).not.toContain(W.followsNone);
  });

  it("#4321: rows keep their places as the list is read again, until it is opened again", async () => {
    vi.useFakeTimers();
    const library: SkillLibrary = {
      shared: [shared("alpha", stands("wren")), shared("beta", stands("otto", { changed: null }))],
      own: [own("wren", "note"), own("wren", "pack", null), own("pip", "pack", null)],
    };
    const page = await mount(library);
    const before = page.rows();
    library.shared[1]!.bots[0]!.changed = true;
    for (const each of library.own) each.hash = "same";
    await page.settle(() => vi.advanceTimersByTime(2_000));
    expect(page.reads()).toBe(2);
    expect(page.shown()).toContain(W.changed("Otto", 1));
    expect(page.rows()).toEqual(before);
    await page.open("shared:s-alpha");
    await page.press("Back to Skills");
    expect(page.rows()).toEqual([
      ...["shared:s-beta", "shared:s-alpha", "own:wren:pack", "own:wren:note"],
    ]);
  });

  it("#4321: what was searched for on one computer hides nothing on the next", async () => {
    const many = Array.from({ length: 10 }, (_, n) => own("wren", `skill-${n}`));
    const library: SkillLibrary = { shared: [], own: many };
    const page = await mount(library);
    await page.settle(() =>
      (
        page.all((node) => node.props.type === "search")[0]!.props.onChange as (
          event: unknown,
        ) => void
      )({ target: { value: "nothing" } }),
    );
    expect(page.shown()).toContain(W.notFound);
    library.own = [own("wren", "skill-1")];
    await page.become(stateOf(BOTS, { gatewayId: "engine-3" }));
    expect(page.rows()).toEqual(["own:wren:skill-1"]);
  });

  it("#4321: a device that may only read sees each bot On or Off, and no way to change anything", async () => {
    const page = await mount(
      { shared: [shared("tide", stands("wren"))], own: [] },
      { state: stateOf(BOTS, { canManage: false }) },
    );
    expect(page.shown()).not.toContain(W.fresh);
    await page.open("shared:s-tide");
    expect([page.row("wren"), page.row("otto")]).toEqual([`Wren${W.isOn}`, `Otto${W.isOff}`]);
    expect(page.all((node) => node.props.role === "switch")).toEqual([]);
    expect(page.shown()).not.toContain(W.edit);
  });

  it("#4321: a bot on another computer has a switch that says why it can't be turned", async () => {
    const page = await mount(
      { shared: [shared("tide", stands("wren"))], own: [] },
      { state: stateOf([bot("wren"), bot("otto", { worksOn: "studio" } as Partial<Bot>)]) },
    );
    await page.open("shared:s-tide");
    expect(page.row("otto")).toContain(W.away);
    const [toggle] = page.all((node) => node.props["data-testid"] === "skill-bot-otto");
    expect(toggle!.props.disabled ?? toggle!.props["aria-disabled"]).toBe(true);
  });

  it("#4321: what the engine didn't know on its first look is read once more by itself, and only once", async () => {
    vi.useFakeTimers();
    const page = await mount({
      ...{ shared: [shared("tide", stands("wren", { changed: null }))], own: [] },
    });
    expect(page.reads()).toBe(1);
    expect(page.shown()).toContain(W.on("Wren"));
    await page.settle(() => vi.advanceTimersByTime(60_000));
    await page.settle(() => vi.advanceTimersByTime(60_000));
    expect(page.reads()).toBe(2);
    await page.focus();
    expect(page.reads()).toBe(3);
  });

  it("#4321: with one bot there is nobody to share with: one list, and a new skill is that bot's own", async () => {
    const page = await mount(
      { shared: [], own: [own("wren", "tide")] },
      {
        state: stateOf([bot("wren")]),
        answer: (command, library) => {
          if (command.type === "addBotSkill") library.own.push(own("wren", command.name));
        },
      },
    );
    expect(page.shown()).not.toContain(W.own);
    expect(page.shown()).toContain("Does tide.");
    await page.press(W.fresh);
    const type = (match: (node: Node) => boolean, value: string) =>
      page.settle(() =>
        (page.all(match)[0]!.props.onChange as (event: unknown) => void)({ target: { value } }),
      );
    await type((node) => node.props["data-new-name"] === "", "../moon");
    expect(page.shown()).toContain(W.badName);
    await type((node) => node.props["data-new-name"] === "", "moon");
    await type((node) => node.props.placeholder === W.whenHint, "Reads the moon.");
    await type((node) => node.type === "textarea", "Look up.");
    await page.press(W.add);
    expect(page.sent).toMatchObject([
      {
        ...{ type: "addBotSkill", botId: "wren", name: "moon" },
        ...{ description: "Reads the moon.", text: "Look up." },
      },
    ]);
    expect(page.said).toEqual([W.added("moon")]);
    expect(page.shown()).not.toContain(W.onBots);
  });

  /** An engine where a bot's own skill can give way. */
  const giving = stateOf(BOTS, { libraryOwn: true });
  const filesOf = (text: string, hash: string): SkillFiles => ({
    ...{ hash, files: [] },
    main: { description: "What for.", text, rest: "", head: "", executable: false },
  });
  /** Otto keeps a tide of its own until a switch or a share says it gives way; Undo brings it back. */
  const clashing = () => {
    let before: SkillLibrary | undefined;
    return (command: BridgeCommand, library: SkillLibrary) => {
      if (command.type === "undoSharedSkill") return void Object.assign(library, before);
      if (command.type !== "switchSharedSkill" && command.type !== "shareSkill") return undefined;
      if (!command.archiveOwn)
        throw Object.assign(new Error("Otto has its own."), { kind: "own-skill" });
      before = structuredClone(library);
      library.shared = [
        shared("tide", stands("wren"), stands("otto", { current: false, changed: false })),
      ];
      library.own = [];
      return { skillId: "s-tide", versionId: "v-tide" };
    };
  };

  it("#4321: a bot with its own skill of the name is asked about: Keep sends nothing more, Use the shared one says its own gives way, with Undo", async () => {
    const page = await mount(
      { shared: [shared("tide", stands("wren"))], own: [own("otto", "tide")] },
      { state: giving, answer: clashing() },
    );
    await page.open("shared:s-tide");
    await page.toggle("otto");
    expect(page.shown()).toContain(W.which("tide", "Otto"));
    expect(page.shown()).not.toContain("Otto has its own.Open");
    await page.press(W.keep("Otto"));
    expect(page.shown()).not.toContain(W.which("tide", "Otto"));
    expect(page.said).toEqual([W.kept("Otto", "tide")]);
    expect(page.sent).toHaveLength(1);

    await page.toggle("otto");
    await page.press(W.takeOf(W.theShared));
    expect(page.sent.at(-1)).toMatchObject({
      ...{ type: "switchSharedSkill", skillId: "s-tide", botId: "otto", on: true },
      archiveOwn: true,
    });
    expect(page.shown()).toContain(W.uses("Otto", W.theShared));
    expect(page.shown()).not.toContain(W.which("tide", "Otto"));
    expect(page.switched("otto")).toEqual([true, false]);
    await page.press(W.undo);
    expect(page.sent.at(-1)).toMatchObject({ type: "undoSharedSkill", what: { botId: "otto" } });
    expect(page.switched("otto")).toEqual([false, false]);
    expect(page.row("otto")).toContain(W.hasOwn("tide"));
  });

  it("#4321: a refused answer to that question is said inside it, and it stays open", async () => {
    let refusal = Object.assign(new Error("Otto has its own."), { kind: "own-skill" });
    const page = await mount(
      { shared: [shared("tide", stands("wren"))], own: [own("otto", "tide")] },
      { state: giving, answer: () => Promise.reject(refusal) },
    );
    await page.open("shared:s-tide");
    await page.toggle("otto");
    refusal = Object.assign(new Error("Otto is gone."), { kind: "" });
    await page.press(W.takeOf(W.theShared));
    const [dialog] = page.all((node) => node.props["data-testid"] === "skill-ask");
    expect(page.text(dialog!)).toContain("Otto is gone.");
  });

  it("#4321: one bot's own used in place of another's shares it, and Undo gives each its own again", async () => {
    const library: SkillLibrary = { shared: [], own: [own("wren", "tide"), own("otto", "tide")] };
    const page = await mount(library, { state: giving, answer: clashing() });
    await page.open("own:wren:tide");
    await page.toggle("otto");
    expect(page.shown()).toContain(W.whichText("Otto", "Wren's"));
    await page.press(W.takeOf("Wren's"));
    expect(page.sent.at(-1)).toMatchObject({
      ...{ type: "shareSkill", name: "tide", from: { botId: "wren" }, botIds: ["otto"] },
      archiveOwn: true,
    });
    expect(page.switched("wren")).toEqual([true, false]);
    expect(page.shown()).toContain(W.uses("Otto", "Wren's"));
    // Undo is there only while the skill is as it was shared.
    library.shared[0]!.versionId = "v-later";
    await page.focus();
    expect(page.shown()).toContain(W.uses("Otto", "Wren's"));
    expect(page.all((node) => node.props.children === W.undo)).toEqual([]);
    library.shared[0]!.versionId = "v-tide";
    await page.focus();
    await page.press(W.undo);
    expect(page.sent.at(-1)).toMatchObject({ type: "undoSharedSkill", what: "share" });
    expect(page.row("wren")).toBe(`Wren${W.itsOwn}`);
  });

  it("#4321: What's different shows a bot's own beside the skill, and its answer leaves it for the skill's page", async () => {
    const page = await mount(
      { shared: [shared("tide", stands("wren"))], own: [own("otto", "tide")] },
      {
        state: giving,
        answer: clashing(),
        files: (of) => ("name" in of ? filesOf("Ask when.", "b") : filesOf("Ask where.", "a")),
      },
    );
    await page.open("shared:s-tide");
    await page.toggle("otto");
    await page.press(W.see);
    expect(page.shown()).toContain(W.different);
    expect(page.shown()).toContain("The shared one: Ask where.");
    expect(page.shown()).toContain("Otto's own: Ask when.");
    await page.press("Back to tide");
    expect(page.shown()).toContain(W.onBots);
    await page.toggle("otto");
    await page.press(W.see);
    await page.press(W.takeOf(W.theShared));
    expect(page.sent.at(-1)).toMatchObject({ botId: "otto", on: true, archiveOwn: true });
    expect(page.shown()).toContain(W.onBots);
    expect(page.shown()).toContain(W.uses("Otto", W.theShared));
  });

  /** The skill is at another version once a bot's change is used for every bot. */
  const takes = (command: BridgeCommand, { shared: [skill] }: SkillLibrary) => {
    if (command.type !== "shareBotsChange") return undefined;
    skill!.versionId = "v-new";
    return { versionId: "v-new" };
  };

  it("#4321: what a bot changed for itself is followed again or used for every bot as it was read, each with Undo", async () => {
    const copy = filesOf("Ask when.", "b".repeat(64));
    const page = await mount(
      { shared: [shared("tide", stands("wren", { changed: true }), stands("otto"))], own: [] },
      {
        state: giving,
        files: (of) => ("botId" in of ? copy : filesOf("Ask where.", "a")),
        answer: takes,
      },
    );
    await page.open("shared:s-tide");
    const see = `${W.see}: Wren`;
    await page.press(see);
    expect(page.shown()).toContain(W.everyFoot("Otto", 1, "Wren", false));
    await page.press(W.useEvery);
    expect(page.sent.at(-1)).toMatchObject({
      ...{ type: "shareBotsChange", skillId: "s-tide", versionId: "v-tide", botId: "wren" },
      hash: copy.hash,
    });
    expect(page.shown()).toContain(W.usesNow("Otto", 1, "Wren"));
    await page.press(W.undo);
    expect(page.sent.at(-1)).toMatchObject({ what: { versionId: "v-new" } });

    await page.press(see);
    await page.press(W.takeOf(W.theShared));
    expect(page.sent.at(-1)).toMatchObject({
      ...{ type: "switchSharedSkill", botId: "wren", on: true, archiveOwn: true },
    });
    expect(page.shown()).toContain(W.followsAgain("Wren"));
    await page.press(W.undo);
    expect(page.sent.at(-1)).toMatchObject({ what: { botId: "wren" } });
  });

  it("#4321: Undo of a bot's change goes away once the skill changed since, and of any switch once that bot is deleted", async () => {
    const copy = filesOf("Ask when.", "b".repeat(64));
    const library = {
      ...{ shared: [shared("tide", stands("wren", { changed: true }), stands("otto"))], own: [] },
    };
    const page = await mount(library, {
      ...{ state: giving, answer: takes },
      files: (of) => ("botId" in of ? copy : filesOf("Ask where.", "a")),
    });
    const undos = () => page.all((node) => node.props.children === W.undo).length;
    await page.open("shared:s-tide");
    await page.press(`${W.see}: Wren`);
    await page.press(W.useEvery);
    expect(undos()).toBe(1);
    // Edited on another device.
    library.shared[0]!.versionId = "v-later";
    await page.focus();
    expect(page.shown()).toContain(W.usesNow("Otto", 1, "Wren"));
    expect(undos()).toBe(0);

    await page.press(`${W.see}: Wren`);
    await page.press(W.takeOf(W.theShared));
    expect(undos()).toBe(1);
    await page.become({ ...giving, bots: BOTS.filter(({ id }) => id !== "wren") });
    expect(page.shown()).toContain(W.followsAgain("Wren"));
    expect(undos()).toBe(0);
  });

  it("#4321: nothing can be taken while a skill that changed is compared anew; keeping its own can", async () => {
    const library = { shared: [shared("tide", stands("wren"))], own: [own("otto", "tide")] };
    let answer: (() => void) | undefined;
    let held = false;
    const page = await mount(library, {
      ...{ state: giving, answer: clashing() },
      files: (of) => {
        const files = filesOf("name" in of ? "Ask when." : "Ask where.", "a");
        if (!held) return files;
        return new Promise((done) => {
          const before = answer;
          answer = () => (before?.(), done(files));
        });
      },
    });
    const isOff = (name: string) => page.button(name).props["aria-disabled"] === true;
    await page.open("shared:s-tide");
    await page.toggle("otto");
    await page.press(W.see);
    const take = W.takeOf(W.theShared);
    expect(isOff(take)).toBe(false);
    expect(page.shown()).not.toContain(W.comparing);
    held = true;
    library.shared[0]!.versionId = "v-later";
    await page.focus();
    expect(page.shown()).toContain(W.comparing);
    expect([isOff(take), isOff(W.keep("Otto"))]).toEqual([true, false]);
    const sent = page.sent.length;
    await page.press(take);
    expect(page.sent).toHaveLength(sent);
    await page.settle(() => answer!());
    expect(page.shown()).not.toContain(W.comparing);
    await page.press(take);
    expect(page.sent.at(-1)).toMatchObject({ type: "switchSharedSkill", archiveOwn: true });
  });

  it("#4321: a change that couldn't be used says why beside it; one that can't be read says so, with Try again", async () => {
    let readable = false;
    const page = await mount(
      { shared: [shared("tide", stands("wren", { changed: true }))], own: [] },
      {
        state: giving,
        files: () => {
          if (!readable) throw new Error("Can't read its files.");
          return filesOf("Ask.", "a".repeat(64));
        },
        answer: () => Promise.reject(new Error("It changed again.")),
      },
    );
    await page.open("shared:s-tide");
    await page.press(`${W.see}: Wren`);
    expect(page.shown()).toContain("Can't read its files.");
    readable = true;
    await page.press(W.again);
    expect(page.shown()).toContain(W.nothing);
    expect(page.shown()).toContain(W.noOther);
    await page.press(W.useEvery);
    expect(page.shown()).toContain(W.different);
    const foot = page.all((node) => node.props["data-testid"] === "skill-diff-foot")[0]!;
    expect(page.text(foot)).toContain("It changed again.");
  });

  it("#4321: a Member sees what's different and nothing to press; an engine from before offers none of it", async () => {
    const library = { shared: [shared("tide", stands("wren", { changed: true }))], own: [] };
    const reading = await mount(library, {
      state: stateOf(BOTS, { libraryOwn: true, canManage: false }),
      files: () => filesOf("Ask.", "a"),
    });
    await reading.open("shared:s-tide");
    await reading.press(`${W.see}: Wren`);
    expect(reading.shown()).toContain(W.different);
    expect(reading.shown()).not.toContain(W.useEvery);
    const before = await mount(library);
    await before.open("shared:s-tide");
    expect(before.shown()).not.toContain(W.see);
  });

  it("#2112: a device that may only read is told in a sentence that it can't open a bot's files; nothing is asked of the engine and nothing failed", async () => {
    const library = { shared: [shared("tide", stands("wren", { changed: true }))], own: [] };
    const only = { libraryOwn: true, canOperate: false, canManage: false };
    const files = vi.fn(() => filesOf("Ask.", "a"));
    const page = await mount(library, { state: stateOf(BOTS, only), files });
    await page.open("shared:s-tide");
    await page.press(`${W.see}: Wren`);
    expect(page.shown()).toContain(W.different);
    expect(page.shown()).toContain(
      "This device can't open a bot's files, so it can't show what's different.",
    );
    expect(files).not.toHaveBeenCalled();
    expect(page.shown()).not.toContain(W.comparing);
    expect(page.shown()).not.toContain(W.again);
    expect(page.all((node) => node.props.role === "alert")).toEqual([]);
    // Once it may, the page it is on compares them.
    await page.become(stateOf(BOTS, { ...only, canOperate: true }));
    expect(files).toHaveBeenCalledTimes(2);
    expect(page.shown()).not.toContain(W.cantOpen);
    expect(page.shown()).toContain(W.nothing);
  });

  it("#4321: the same skill on several bots is joined from its row, with Undo; not where one of them can't be shared", async () => {
    const library: SkillLibrary = {
      shared: [],
      own: [own("wren", "tide", "h"), own("otto", "tide", "h")],
    };
    const before = structuredClone(library);
    const page = await mount(library, {
      state: giving,
      answer: (command) => {
        if (command.type === "undoSharedSkill") return void Object.assign(library, before);
        Object.assign(library, {
          shared: [shared("tide", stands("wren"), stands("otto"))],
          own: [],
        });
        return { skillId: "s-tide", versionId: "v-tide" };
      },
    });
    const press = W.joinOf("tide", "Wren and Otto");
    await page.press(press);
    expect(page.sent).toMatchObject([
      { type: "shareSkill", name: "tide", from: { botId: "wren" }, botIds: ["otto"] },
    ]);
    expect(page.shown()).toContain(W.joined("tide", "Wren and Otto"));
    expect(page.rows()).toEqual(["shared:s-tide"]);
    await page.press(W.undo);
    expect(page.sent.at(-1)).toMatchObject({ type: "undoSharedSkill", what: "share" });
    expect(() => page.button(press)).not.toThrow();

    const its = { ...own("otto", "tide", "h"), editable: false };
    const other = await mount(
      { shared: [], own: [own("wren", "tide", "h"), its] },
      { state: giving },
    );
    expect(other.shown()).not.toContain(W.join);
  });

  it("#4321: a bot turned on from a skill's page while it is joined is turned on for the joined one", async () => {
    const go: (() => void)[] = [];
    const library: SkillLibrary = {
      shared: [],
      own: [own("wren", "tide", "h"), own("otto", "tide", "h")],
    };
    const page = await mount(library, {
      state: giving,
      answer: (command) =>
        new Promise((done) => go.push(() => done(undefined))).then(() => {
          if (command.type === "switchSharedSkill")
            return void library.shared[0]!.bots.push(stands(command.botId));
          Object.assign(library, {
            shared: [shared("tide", stands("wren"), stands("otto"))],
            own: [],
          });
          return { skillId: "s-tide", versionId: "v-tide" };
        }),
    });
    await page.press(W.joinOf("tide", "Wren and Otto"));
    await page.open("own:wren:tide");
    await page.toggle("pip");
    expect(page.sent).toHaveLength(1);
    await page.settle(() => go.shift()!());
    await page.settle(() => go.shift()!());
    expect(page.sent).toMatchObject([
      { type: "shareSkill", name: "tide", botIds: ["otto"] },
      { type: "switchSharedSkill", skillId: "s-tide", botId: "pip", on: true },
    ]);
    expect(page.switched("pip")).toEqual([true, false]);
  });

  it("#7149: a refused Delete reads the skill again before a new question", async () => {
    for (const ownOnly of [true, false]) {
      const says = { versionId: "v-1", text: "How." };
      const library = ownOnly
        ? { shared: [], own: [own("wren", "tide")] }
        : { shared: [shared("tide", stands("wren"))], own: [] };
      const page = await mount(library, {
        state: giving,
        says,
        answer: () => {
          throw new Error("This skill changed.");
        },
      });
      await page.open(ownOnly ? "own:wren:tide" : "shared:s-tide");
      await page.press(W.delete);
      Object.assign(says, { versionId: "v-2", text: "The new instructions." });
      await page.press(W.deleteIt);
      expect(page.sent[0]).toMatchObject(ownOnly ? { hash: "v-1" } : { versionId: "v-1" });
      expect(page.shown()).toContain(says.text);
      expect(page.shown()).toContain("This skill changed.");
      expect(page.all((node) => node.props["data-testid"] === "confirm")).toHaveLength(0);
      await page.press(W.delete);
      await page.press(W.deleteIt);
      expect(page.sent[1]).toMatchObject(ownOnly ? { hash: "v-2" } : { versionId: "v-2" });
    }
  });

  const deletes = (library: SkillLibrary, skill: SharedSkill) => (command: BridgeCommand) => {
    const gone = command.type === "deleteSharedSkill";
    library.shared = gone ? [] : [skill];
    const wasOn = skill.bots.map((each) => each.botId);
    library.deleted = gone ? [{ id: skill.id, name: skill.name, wasOn }] : [];
  };

  it("#4321: Delete says first which bots stop using a skill and where a bot's own changes go, and Undo brings it back", async () => {
    const tide = shared("tide", stands("wren"), stands("otto", { changed: true }));
    const library: SkillLibrary = { shared: [tide], own: [] };
    const page = await mount(library, { state: giving, answer: deletes(library, tide) });
    await page.open("shared:s-tide");
    await page.press(W.delete);
    expect(page.shown()).toContain(`${W.stops("Wren and Otto", 2)} You can undo this. `);
    expect(page.shown()).toContain(W.changesGo("Otto", 1));
    await page.press("Cancel");
    expect(page.sent).toEqual([]);
    await page.press(W.delete);
    await page.press(W.deleteIt);
    expect(page.sent).toMatchObject([{ type: "deleteSharedSkill", skillId: "s-tide" }]);
    expect(page.shown()).toContain(W.deletedNow("tide"));
    expect(page.rows()).toEqual([]);
    await page.press(W.undo);
    expect(page.sent.at(-1)).toMatchObject({ type: "restoreSharedSkill", skillId: "s-tide" });
    expect(page.rows()).toEqual(["shared:s-tide"]);
  });

  it("#4321, #7369: a bot's own skill is deleted into its archive, which the question says, and a refused delete says why where it was asked", async () => {
    let refuses = true;
    const page = await mount(
      { shared: [], own: [own("wren", "tide")] },
      {
        state: giving,
        answer: () => {
          if (refuses) throw new Error("Wren is gone.");
          return { archived: "tide-1" };
        },
      },
    );
    await page.open("own:wren:tide");
    await page.press(W.delete);
    // #7369: it isn't under Deleted later, as a shared one is.
    expect(page.shown()).toContain("It goes to Wren's archive. You can undo this right after.");
    expect(page.shown()).not.toContain(W.canUndo);
    await page.press(W.deleteIt);
    const [dialog] = page.all((node) => node.props["data-testid"] === "confirm");
    expect(page.text(dialog!)).toContain("Wren is gone.");
    refuses = false;
    await page.press(W.deleteIt);
    expect(page.sent.at(-1)).toMatchObject({ type: "removeBotSkill", botId: "wren", name: "tide" });
    await page.press(W.undo);
    expect(page.sent.at(-1)).toMatchObject({
      ...{ type: "restoreBotSkill", botId: "wren", archived: "tide-1" },
    });
  });

  it("#4321: a deleted skill is brought back from Deleted; a bot with its own of the name by then is asked about, and keeping its own turns the skill off for it", async () => {
    const library: SkillLibrary = {
      shared: [],
      own: [own("otto", "tide")],
      deleted: [{ id: "s-tide", name: "tide", wasOn: ["wren", "otto"] }],
    };
    const page = await mount(library, {
      state: giving,
      answer: (command) => {
        const off = command.type === "switchSharedSkill";
        library.shared = [shared("tide", stands("wren"), ...(off ? [] : [stands("otto")]))];
        library.deleted = [];
      },
    });
    expect(page.shown()).toContain(W.wasOn("Wren and Otto"));
    await page.press(W.bringBackOf("tide"));
    expect(page.sent).toMatchObject([{ type: "restoreSharedSkill", skillId: "s-tide" }]);
    expect(page.shown()).toContain(W.isBack("tide", "Wren and Otto"));
    expect(page.shown()).not.toContain(W.deleted);
    expect(page.shown()).toContain(W.which("tide", "Otto"));
    await page.press(W.keep("Otto"));
    expect(page.sent.at(-1)).toMatchObject({
      ...{ type: "switchSharedSkill", skillId: "s-tide", botId: "otto", on: false },
    });
    expect(page.shown()).not.toContain(W.which("tide", "Otto"));
  });

  it("#4321: closing the question after a skill came back writes nothing, from Bring back as from Undo", async () => {
    for (const how of ["bring back", "undo"]) {
      const tide = shared("tide", stands("wren"), stands("otto"));
      const library: SkillLibrary = { shared: [tide], own: [] };
      const page = await mount(library, { state: giving, answer: deletes(library, tide) });
      await page.open("shared:s-tide");
      await page.press(W.delete);
      await page.press(W.deleteIt);
      // Otto makes its own meanwhile.
      library.own.push(own("otto", "tide"));
      await page.focus();
      await page.press(how === "undo" ? W.undo : W.bringBackOf("tide"));
      expect(page.shown(), how).toContain(W.which("tide", "Otto"));
      const sent = page.sent.length;
      const [dialog] = page.all((node) => node.props["data-testid"] === "skill-ask");
      await page.settle(() =>
        (dialog!.props.onCancel as (event: unknown) => void)({
          preventDefault() {},
          stopPropagation() {},
        }),
      );
      expect(page.shown(), how).not.toContain(W.which("tide", "Otto"));
      expect(page.sent, how).toHaveLength(sent);
    }
  });

  it("#2112: a failed removal stays visible without Bring back or Undo once the deleted files expire", async () => {
    const tide = shared("tide", stands("wren"));
    const library: SkillLibrary = { shared: [tide], own: [] };
    const page = await mount(library, { state: giving, answer: deletes(library, tide) });
    await page.open("shared:s-tide");
    await page.press(W.delete);
    await page.press(W.deleteIt);
    expect(page.button(W.bringBackOf("tide"))).toBeDefined();
    expect(page.button(W.undo)).toBeDefined();
    const left = "The bot can still use this skill.";
    library.deleted = [
      {
        ...library.deleted![0]!,
        canRestore: false,
        bots: [stands("wren", { on: false, left })],
      },
    ];
    await page.focus();
    expect(page.shown()).toContain(`Wren ${left}`);
    expect(
      page.all((node) => [W.undo, W.bringBack].includes(String(node.props.children))),
    ).toHaveLength(0);
    expect(page.shown()).not.toContain(W.keptFor);
  });

  it("#4321: a deleted skill whose name another shared one has now says so in place of Bring back and Undo; one on no bot here says that", async () => {
    const tide = shared("tide", stands("wren"));
    const library: SkillLibrary = { shared: [tide], own: [] };
    const page = await mount(library, { state: giving, answer: deletes(library, tide) });
    await page.open("shared:s-tide");
    await page.press(W.delete);
    await page.press(W.deleteIt);
    expect(page.shown()).toContain(W.keptFor);
    const offers = () =>
      page.all((node) => [W.undo, W.bringBack].includes(String(node.props.children))).length;
    expect(offers()).toBe(2);
    library.shared = [{ ...shared("Tide", stands("otto")), id: "s-other" }];
    library.deleted!.push({ id: "s-old", name: "old", wasOn: [] });
    await page.focus();
    expect(page.shown()).toContain(`${W.deletedNow("tide")} ${W.nameTaken("tide")}`);
    expect(page.shown().split(W.nameTaken("tide"))).toHaveLength(3);
    expect(page.shown()).toContain(W.wasOn(""));
    expect(offers()).toBe(1);
    expect(page.button(W.bringBackOf("old"))).toBeDefined();
  });

  it("#8064: Settings says another copy remains and offers Undo for the one removed", async () => {
    const page = await mount(
      { shared: [], own: [{ ...own("wren", "tide"), editable: false }] },
      { state: giving, answer: () => ({ archived: "tide-1-claude", keptOther: true }) },
    );
    await page.open("own:wren:tide");
    await page.press(W.delete);
    await page.press(W.deleteIt);
    expect(page.shown()).toContain("Removed this copy of tide. The other copy is still in place.");
    await page.press(W.undo);
    expect(page.sent.at(-1)).toMatchObject({
      type: "restoreBotSkill",
      botId: "wren",
      archived: "tide-1-claude",
    });
  });

  it("#7432: a skill the bot keeps where only it changes it can be deleted, and not edited", async () => {
    const its = { ...own("wren", "tide"), editable: false };
    const page = await mount(
      { shared: [], own: [its] },
      { state: giving, answer: () => ({ archived: "tide-1" }) },
    );
    await page.open("own:wren:tide");
    expect(page.shown()).toContain(W.onlyIts("Wren"));
    expect(page.all((node) => node.props["data-edit-skill"] === "")).toEqual([]);
    await page.press(W.delete);
    await page.press(W.deleteIt);
    expect(page.sent.at(-1)).toMatchObject({ type: "removeBotSkill", botId: "wren", name: "tide" });
    await page.press(W.undo);
    expect(page.sent.at(-1)).toMatchObject({ type: "restoreBotSkill", archived: "tide-1" });
  });

  it("#4321: a device that only reads has no Join, no Delete and nothing to bring back", async () => {
    const page = await mount(
      {
        shared: [shared("boat", stands("wren"))],
        own: [own("wren", "tide", "h"), own("otto", "tide", "h")],
        deleted: [{ id: "s-old", name: "old", wasOn: [] }],
      },
      { state: stateOf(BOTS, { libraryOwn: true, canManage: false }) },
    );
    expect(page.shown()).not.toContain(W.join);
    expect(page.shown()).not.toContain(W.bringBack);
    await page.open("shared:s-boat");
    expect(page.shown()).not.toContain(W.delete);
  });
});

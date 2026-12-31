import { describe, expect, it } from "vitest";
import {
  applySidebarChange,
  MAX_SIDEBAR_BOTS,
  MAX_SIDEBAR_SECTIONS,
  parseSidebar,
  type SidebarOrderGroup,
} from "../src/sidebar.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import { MAX_BOTS } from "../src/state-bounds.ts";

describe("the rail's arrangement on the gateway", () => {
  it("bounds every list to the state's own bot count", () => {
    expect(MAX_SIDEBAR_BOTS).toBe(MAX_BOTS);
  });

  it("F-014 F-016: reads what the gateway holds as an arrangement, dropping what is not one", () => {
    expect(
      parseSidebar({
        pins: ["atlas", "atlas", 3, "bad id!"],
        sections: [
          { name: "  Work  ", bots: ["pixel", "atlas"] },
          { name: "Work", bots: ["other"] },
          { name: "Home", bots: ["pixel"] },
          { name: "", bots: ["x"] },
          "nope",
        ],
        hidden: ["h"],
        order: ["atlas", "pixel"],
        extra: true,
      }),
    ).toEqual({
      pins: ["atlas"],
      sections: [{ name: "Work", bots: ["pixel", "atlas"] }],
      hidden: ["h"],
      order: ["atlas", "pixel"],
    });
    expect(parseSidebar("nonsense")).toEqual({ pins: [], sections: [], hidden: [], order: [] });
    const many = Array.from({ length: 40 }, (_, index) => `bot${index}`);
    expect(parseSidebar({ pins: many }).pins).toHaveLength(MAX_SIDEBAR_BOTS);
  });

  it("F-014: Pin adds a bot at the end of the pins and Unpin removes it; hiding a bot unpins it", () => {
    const empty = parseSidebar({});
    const pinned = applySidebarChange(
      applySidebarChange(empty, { op: "pin", botId: "a", pinned: true }),
      {
        op: "pin",
        botId: "b",
        pinned: true,
      },
    );
    expect(pinned.pins).toEqual(["a", "b"]);
    expect(applySidebarChange(pinned, { op: "pin", botId: "a", pinned: false }).pins).toEqual([
      "b",
    ]);
    const hidden = applySidebarChange(pinned, { op: "hide", botId: "b", hidden: true });
    expect(hidden).toMatchObject({ pins: ["a"], hidden: ["b"] });
  });

  it("F-016: Move to new section makes it; Move to moves a bot between sections; an emptied section goes", () => {
    let prefs = parseSidebar({});
    prefs = applySidebarChange(prefs, { op: "section", botId: "a", section: "Work" });
    prefs = applySidebarChange(prefs, { op: "section", botId: "b", section: "Work" });
    expect(prefs.sections).toEqual([{ name: "Work", bots: ["a", "b"] }]);
    prefs = applySidebarChange(prefs, { op: "section", botId: "a", section: "Home" });
    expect(prefs.sections).toEqual([
      { name: "Work", bots: ["b"] },
      { name: "Home", bots: ["a"] },
    ]);
    prefs = applySidebarChange(prefs, { op: "section", botId: "b", section: null });
    expect(prefs.sections).toEqual([{ name: "Home", bots: ["a"] }]);
    expect(() => applySidebarChange(prefs, { op: "section", botId: "c", section: "   " })).toThrow(
      "A section needs a name.",
    );
  });

  it(`F-016: refuses a section past ${MAX_SIDEBAR_SECTIONS}`, () => {
    let prefs = parseSidebar({});
    for (let index = 0; index < MAX_SIDEBAR_SECTIONS; index += 1)
      prefs = applySidebarChange(prefs, {
        op: "section",
        botId: `b${index}`,
        section: `S${index}`,
      });
    expect(() =>
      applySidebarChange(prefs, { op: "section", botId: "x", section: "One more" }),
    ).toThrow(`at most ${MAX_SIDEBAR_SECTIONS}`);
  });

  it("#1642: moving into a full section is refused and the bot stays in its old section", () => {
    const bots = Array.from({ length: MAX_SIDEBAR_BOTS }, (_, index) => `b${index}`);
    const sections = [
      { name: "Research", bots: ["otto"] },
      { name: "Planning", bots },
    ];
    let prefs = parseSidebar({ sections });
    expect
      .soft(() => {
        prefs = applySidebarChange(prefs, { op: "section", botId: "otto", section: "Planning" });
      })
      .toThrow(`A section can hold at most ${MAX_SIDEBAR_BOTS} bots.`);
    expect(prefs.sections).toEqual(sections);

    const moved = applySidebarChange(prefs, { op: "section", botId: "b0", section: "Planning" });
    expect(moved.sections[1]?.bots).toEqual([...bots.slice(1), "b0"]);
  });

  it("F-014: pinning past the cap is refused in plain words rather than dropped", () => {
    const pins = Array.from({ length: MAX_SIDEBAR_BOTS }, (_, index) => `b${index}`);
    expect(() =>
      applySidebarChange(parseSidebar({ pins }), { op: "pin", botId: "one-more", pinned: true }),
    ).toThrow(`At most ${MAX_SIDEBAR_BOTS} bots can be pinned.`);
  });

  it("F-014: hiding past the cap is refused before the pin is touched; Unhide and a Hide below the cap still work", () => {
    const hidden = Array.from({ length: MAX_SIDEBAR_BOTS }, (_, index) => `b${index}`);
    const full = parseSidebar({ pins: ["otto"], hidden });
    expect(() => applySidebarChange(full, { op: "hide", botId: "otto", hidden: true })).toThrow(
      `At most ${MAX_SIDEBAR_BOTS} bots can be hidden.`,
    );
    const fewer = applySidebarChange(full, { op: "hide", botId: "b0", hidden: false });
    expect(applySidebarChange(fewer, { op: "hide", botId: "otto", hidden: true })).toMatchObject({
      pins: [],
      hidden: [...hidden.slice(1), "otto"],
    });
  });

  it("F-014: a hidden bot can't be pinned; a pin it kept can still be taken away", () => {
    const prefs = parseSidebar({ pins: ["otto"], hidden: ["otto", "pip"] });
    expect(() => applySidebarChange(prefs, { op: "pin", botId: "pip", pinned: true })).toThrow(
      "A hidden bot can't be pinned.",
    );
    expect(applySidebarChange(prefs, { op: "pin", botId: "otto", pinned: false }).pins).toEqual([]);
  });

  it("F-014: a move places the bots the stored order does not name yet in the order shown", () => {
    const moved = applySidebarChange(parseSidebar({ order: ["bree"] }), {
      op: "move",
      botId: "atlas",
      before: null,
      shown: ["bree", "cato", "atlas"],
    });
    expect(moved.order).toEqual(["bree", "cato", "atlas"]);
  });

  it("F-417: a full order keeps saved slots and refuses a move that cannot fit", () => {
    const shown = Array.from({ length: MAX_SIDEBAR_BOTS }, (_, i) => `bot-${i}`);
    const prefs = parseSidebar({ order: ["bot-0", "offscreen", "bot-1"] });
    const reorder = (from: string[], to: string[]) =>
      applySidebarChange(prefs, { op: "edit-order", shown, groups: [{ section: null, from, to }] });
    const next = reorder(["bot-0", "bot-1"], ["bot-1", "bot-0"]);
    expect(next.order).toEqual(["bot-1", "offscreen", "bot-0", ...shown.slice(2, -1)]);
    expect(() => reorder(["bot-0", shown.at(-1)!], [shown.at(-1)!, "bot-0"])).toThrow(
      "at most 32 bots",
    );
  });

  it("F-417: the bridge requires a permutation of each group's bots", () => {
    const command = (groups: unknown) => ({
      type: "changeSidebar",
      base: null,
      change: { op: "edit-order", shown: ["a", "b"], groups },
    });
    const group = { section: null, from: ["a", "b"], to: ["b", "a"] };
    expect(parseBridgeCommand(command([group]))).toEqual(command([group]));
    for (const groups of [
      [null],
      [group, group],
      [{ ...group, to: ["b", "c"] }],
      [{ ...group, from: ["b", "b"] }],
      [{ ...group, to: ["a", "a"] }],
    ])
      expect(() => parseBridgeCommand(command(groups))).toThrow();
  });

  it(`#1753: the bridge refuses an order edit that shows more than ${MAX_SIDEBAR_BOTS} bots`, () => {
    const command = (shown: string[]) => ({
      type: "changeSidebar",
      base: null,
      change: {
        op: "edit-order",
        shown,
        groups: [{ section: null, from: ["a", "b"], to: ["b", "a"] }],
      },
    });
    const full = Array.from({ length: MAX_SIDEBAR_BOTS }, (_, i) => `bot-${i}`);
    expect(parseBridgeCommand(command(full))).toEqual(command(full));
    expect(() => parseBridgeCommand(command([...full, "one-more"]))).toThrow("invalid order");
  });

  it("#1753: an order edit is refused once a bot in it was pinned, hidden, moved, reordered or removed meanwhile", () => {
    const held = {
      pins: ["pip", "quill"],
      sections: [{ name: "Work", bots: ["wren"] }],
      order: ["atlas", "bree", "cato"],
    };
    const shown = ["atlas", "bree", "cato", "wren"];
    const listed = new Set([...shown, "pip", "quill"]);
    const list = { section: null, from: ["atlas", "bree"], to: ["bree", "atlas"] };
    const pinned = { from: ["pip", "quill"], to: ["quill", "pip"] };
    const edit = (now: object, group: SidebarOrderGroup, roster = listed) =>
      applySidebarChange(parseSidebar(now), { op: "edit-order", shown, groups: [group] }, roster);
    expect(edit(held, list).order).toEqual(["bree", "atlas", "cato", "wren"]);
    expect(edit(held, pinned).pins).toEqual(["quill", "pip"]);
    for (const [now, group, roster] of [
      [{ ...held, pins: ["pip", "quill", "atlas"] }, list],
      [{ ...held, hidden: ["bree"] }, list],
      [{ ...held, sections: [{ name: "Work", bots: ["wren", "atlas"] }] }, list],
      [{ ...held, order: ["bree", "atlas", "cato"] }, list],
      [held, list, new Set([...listed].filter((id) => id !== "bree"))],
      [{ ...held, pins: ["pip"] }, pinned],
    ] as const)
      expect(() => edit(now, group, roster)).toThrow("The bots changed while you were editing.");
  });

  it("F-624: a pinned bot moves among the pinned bots, in their own order, and leaves the list's order alone", () => {
    const from = parseSidebar({ pins: ["atlas", "bree", "cato"], order: ["dax", "eve"] });
    const moved = applySidebarChange(from, {
      op: "move",
      botId: "cato",
      before: "atlas",
      shown: ["atlas", "bree", "cato"],
      pinned: true,
    });
    expect(moved.pins).toEqual(["cato", "atlas", "bree"]);
    expect(moved.order).toEqual(["dax", "eve"]);
    // A bot that is not pinned is not moved among the pins.
    expect(
      applySidebarChange(from, { op: "move", botId: "dax", before: null, shown: [], pinned: true }),
    ).toEqual(from);
  });

  it("F-624: a move from another sort starts the order again from the order shown", () => {
    const from = parseSidebar({ order: ["atlas", "bree", "cato"] });
    // Shown by recent activity as Cato, Atlas, Bree; Bree is dragged to the top.
    const moved = applySidebarChange(from, {
      op: "move",
      botId: "bree",
      before: "cato",
      shown: ["cato", "atlas", "bree"],
      restart: true,
    });
    expect(moved.order).toEqual(["bree", "cato", "atlas"]);
    // Without restart, the stored order is where it moves.
    expect(
      applySidebarChange(from, {
        op: "move",
        botId: "bree",
        before: "cato",
        shown: ["cato", "atlas", "bree"],
      }).order,
    ).toEqual(["atlas", "bree", "cato"]);
  });

  it("F-624: a bot that is gone leaves the order on the next move; a bot made later is not in it, so it goes last", () => {
    const from = parseSidebar({ order: ["atlas", "gone", "bree"], pins: ["cato", "lost"] });
    const moved = applySidebarChange(from, {
      op: "move",
      botId: "bree",
      before: "atlas",
      shown: ["atlas", "bree"],
      known: ["atlas", "bree", "cato", "dax"],
    });
    expect(moved.order).toEqual(["bree", "atlas"]);
    expect(moved.pins).toEqual(["cato", "lost"]);
    const pins = applySidebarChange(from, {
      op: "move",
      botId: "cato",
      before: null,
      shown: ["cato"],
      pinned: true,
      known: ["atlas", "bree", "cato"],
    });
    expect(pins.pins).toEqual(["cato"]);
  });
});

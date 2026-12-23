// `/theme` in a chat: what the box takes as the command (only at the very start, as a whole word),
// how the "/" menu lists it ahead of an agent command of the same name, and what the designer's
// conversation tells the box when it ends.
import {
  initialAccountsState,
  type AgentAskEnd,
  type BridgeCommand,
  type ClawtrateBridge,
  type MenuRow,
} from "@clawtrate/core";
import { createElement, Fragment, useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThemeDesignerHost } from "../src/appearance/designer/host.ts";
import { createDesignerSession, designerSession } from "../src/appearance/designer/session.ts";
import {
  THEME_COMMAND_DESCRIPTION,
  THEME_ROW,
  themeCommandOf,
  useThemeCommand,
  withThemeRow,
  type ThemeCommandEnd,
} from "../src/appearance/designer/theme-command.ts";
import { ThemeDesigner, unavailableLine } from "../src/appearance/designer/ThemeDesigner.tsx";
import { keepWords } from "../src/kept-drafts.ts";
import { OpenSettings } from "../src/settings-close.ts";
import { act, mountTheme, shownFor, subscriptionReplies } from "./theme-bridge.ts";

// A description left in the box is kept for the next start.
afterEach(() => keepWords("theme-question", ""));

function Command() {
  const { check, on } = useThemeCommand();
  useEffect(() => {
    void check();
  }, [check]);
  return on ? "/theme" : null;
}

it.each(subscriptionReplies)(
  "F-776: offers /theme only for a usable subscription reply ($name)",
  async ({ reply, enabled }) => {
    expect(await shownFor(createElement(Command), reply)).toBe(enabled);
  },
);

it("F-776: checks the remembered model against the current list and never silently switches accounts", async () => {
  let command!: ReturnType<typeof useThemeCommand>;
  function Box() {
    const current = useThemeCommand();
    useEffect(() => {
      command = current;
    }, [current]);
    return null;
  }
  const accounts = {
    ...initialAccountsState,
    accounts: ["claude", "work"].map((subscription) => ({
      id: subscription,
      provider: "claude",
      subscription,
      label: null,
      status: "ok" as const,
      kind: "subscription" as const,
      type: null,
      expiresAt: null,
      made: null,
      keptBy: null,
      logoutSupported: false,
    })),
  };
  const open = vi.fn();
  const box = createElement(OpenSettings.Provider, { value: open }, createElement(Box));
  const view = await mountTheme(box, accounts, ["old"]);
  const send = () =>
    act(async () => {
      const listed = await command.check();
      if (!listed) throw new Error("Missing /theme");
      await command.run("Amber", listed);
    });
  try {
    await send();
    expect(view.asked).toMatchObject([{ subscription: "work", model: "old" }]);
    await view.refresh(["new", "old"]);
    await send();
    expect(view.asked.at(-1)).toMatchObject({ subscription: "work", model: "old" });
    await view.refresh(["new"]);
    await send();
    expect(view.asked).toHaveLength(2);
    expect(open).toHaveBeenCalledWith("appearance");
    view.remember("new");
    await send();
    expect(view.asked.at(-1)).toMatchObject({ subscription: "work", model: "new" });
    await view.refresh([]);
    await send();
    expect(view.asked).toHaveLength(3);
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    await view.close();
  }
});

/** One subscription of the accounts list, with what it says of itself. */
const account = (
  subscription: string,
  extra: { label?: string | null; nameMax?: number } = {},
) => ({
  id: `claude:${subscription}`,
  provider: "claude",
  subscription,
  label: null,
  status: "ok" as const,
  kind: "subscription" as const,
  type: null,
  expiresAt: null,
  made: null,
  keptBy: null,
  logoutSupported: false,
  ...extra,
});

/**
 * The chat's box and Settings › Appearance's designer in one window: what `/theme` came to, what
 * was opened, and what the card shows. The remembered choice is the added subscription Work's
 * model "old"; `models` are what Work offers now.
 */
async function chatAndCard(
  models: string[],
  list = [account("claude"), account("work", { label: "Work", nameMax: 64 })],
) {
  let command!: ReturnType<typeof useThemeCommand>;
  function Box() {
    const current = useThemeCommand();
    useEffect(() => {
      command = current;
    }, [current]);
    return null;
  }
  const open = vi.fn();
  const window = createElement(
    Fragment,
    null,
    createElement(OpenSettings.Provider, { value: open }, createElement(Box)),
    createElement(ThemeDesigner, {
      host: {
        current: () => MIDNIGHT,
        mark: () => "",
        keep: () => ({ refused: "no" }),
        refine: () => ({ refused: "no" }),
      },
    }),
  );
  // The models the accounts list for each agent; the engine's own lists for each subscription win.
  const listed = [
    { provider: "claude", id: "old", name: "Old", levels: [], defaultLevel: null, available: true },
  ];
  const view = await mountTheme(
    window,
    { ...initialAccountsState, accounts: list, models: listed },
    models,
  );
  const session = () => designerSession(view.bridge);
  return {
    view,
    open,
    session,
    async send(text: string): Promise<ThemeCommandEnd> {
      let end!: ThemeCommandEnd;
      await act(async () => {
        const listed = await command.check();
        if (!listed) throw new Error("Missing /theme");
        end = await command.run(themeCommandOf(text)!.words, listed);
      });
      return end;
    },
    /** The card's lines that announce themselves, by role. */
    lines: (role: string) =>
      view.tree.root
        .findAll((node) => node.type === "p" && node.props.role === role)
        .map((node) => node.children.join("")),
  };
}

describe("F-776: /theme when the remembered subscription can't be asked now", () => {
  it("moves the words to the designer's box on New, unsent, and the card names the one remembered", async () => {
    const { view, open, session, send, lines } = await chatAndCard(["new"]);
    try {
      await act(async () => session().type("a draft of New's own"));
      const end = await send("/theme midnight blue with soft gold accents");
      // The box clears itself on this end, as it does when /theme alone opens Appearance.
      expect(end).toEqual({ opened: true });
      expect(open).toHaveBeenCalledWith("appearance");
      expect(session().get()).toMatchObject({
        question: "midnight blue with soft gold accents",
        fresh: true,
        unavailable: { name: "Claude Code · Work" },
      });
      expect(view.asked).toEqual([]);
      expect(lines("status")).toEqual([
        "Claude Code · Work isn't available now, so choose where to design this.",
      ]);
      expect(lines("alert")).toEqual([]);
      // The picker shows what it fell back to.
      expect(view.picker()).toBe("Choose theme model: Claude Code, Sonnet");
    } finally {
      await view.close();
    }
  });

  it("names it by the name it had when chosen once the accounts no longer list it, else by its agent", async () => {
    const gone = await chatAndCard(["old"], [account("claude")]);
    try {
      gone.view.rememberNamed("Claude Code · Work");
      await gone.send("/theme amber");
      expect(gone.session().get().unavailable).toEqual({ name: "Claude Code · Work" });
      gone.view.remember("old");
      await gone.send("/theme amber");
      // Work's id says nothing of its agent; its model, listed under Claude Code, does.
      expect(gone.session().get().unavailable).toEqual({ name: "Claude Code" });
      expect(gone.lines("status")).toEqual([unavailableLine("Claude Code")]);
      expect(gone.view.asked).toEqual([]);
    } finally {
      await gone.view.close();
    }
  });

  it("still says to choose, with no name, when nothing names the one remembered", async () => {
    // An old saved choice, from before names were kept, of a removed subscription whose model the
    // accounts don't list: no name to give, and never an id.
    const gone = await chatAndCard(["old"], [account("claude")]);
    try {
      gone.view.remember("retired");
      expect(await gone.send("/theme amber")).toEqual({ opened: true });
      expect(gone.session().get()).toMatchObject({ unavailable: {}, question: "amber" });
      expect(gone.lines("status")).toEqual(["Choose where to design this."]);
      expect(gone.view.asked).toEqual([]);
    } finally {
      await gone.view.close();
    }
  });

  it("asks as before with no line while the remembered subscription can be asked", async () => {
    const { view, open, session, send, lines } = await chatAndCard(["old"]);
    try {
      expect(await send("/theme amber")).toEqual({ stopped: true });
      expect(view.asked).toMatchObject([{ type: "askAgent", subscription: "work", model: "old" }]);
      expect(open).not.toHaveBeenCalled();
      expect(session().get().unavailable).toBeNull();
      expect(lines("status")).toEqual([]);
    } finally {
      await view.close();
    }
  });

  it("opens Appearance with no line for /theme alone, whatever is remembered", async () => {
    const { view, open, session, send, lines } = await chatAndCard(["new"]);
    try {
      expect(await send("/theme")).toEqual({ opened: true });
      expect(open).toHaveBeenCalledWith("appearance");
      expect(session().get()).toMatchObject({ unavailable: null, question: "" });
      expect(lines("status")).toEqual([]);
      expect(view.asked).toEqual([]);
    } finally {
      await view.close();
    }
  });
});

it("F-776 F-787: uses the limits of the remembered subscription's agent for /theme and keeps its words on failure", async () => {
  const { view, send } = await chatAndCard(["old"]);
  const offer = { effort: true, long: { firstReplyMs: 120_000, totalMs: 7_200_000 } };
  try {
    view.question.end = { kind: "timed-out", refused: "The engine stopped." };
    view.question.asks = { codex: offer };
    await view.refresh(["old"]);
    expect(await send("/theme amber")).toEqual({ failure: "The engine stopped." });
    expect(view.asked.at(-1)).not.toHaveProperty("wait");
    view.question.asks = { claude: offer };
    await view.refresh(["old"]);
    expect(await send("/theme amber")).toEqual({
      failure: "Studio stopped after 2 hours. Your prompt and theme are unchanged.",
    });
    expect(view.asked.at(-1)).toMatchObject({ subscription: "work", wait: "long" });
    expect(view.asked.at(-1)).not.toHaveProperty("effort");
    view.question.end = { kind: "connection-lost", refused: "Disconnected." };
    expect(await send("/theme amber")).toEqual({
      failure: "The connection timed out. Your theme is unchanged.",
    });
    view.question.asks = {
      claude: { effort: true, long: { firstReplyMs: 120_000, totalMs: 60_000 } },
    };
    await view.refresh(["old"]);
    await send("/theme amber");
    expect(view.asked.at(-1)).not.toHaveProperty("wait");
  } finally {
    await view.close();
  }
});

describe("/theme and the designer's Quality scale", () => {
  const FIVE = ["low", "medium", "high", "xhigh", "max"];
  /** Storage of the test's own, holding `kept` as the designer's remembered choice. */
  const storage = (kept: object) => {
    const items = new Map([["clawtrate.themeDesigner", JSON.stringify(kept)]]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    });
    return () => JSON.parse(items.get("clawtrate.themeDesigner")!) as unknown;
  };
  async function chat(
    kept: object,
    levels: string[],
    asks: unknown = { claude: { effort: true } },
  ) {
    const at = await chatAndCard(["old"]);
    const stored = storage(kept);
    at.view.question.levels = { old: { levels, defaultLevel: "medium" } };
    at.view.question.asks = asks;
    await at.view.refresh(["old"]);
    return { ...at, stored };
  }

  it("uses the level last chosen in the designer for that model", async () => {
    const { view, send } = await chat(
      { subscription: "work", model: "old", effort: "xhigh" },
      FIVE,
    );
    try {
      await send("/theme amber");
      expect(view.asked.at(-1)).toMatchObject({
        type: "askAgent",
        subscription: "work",
        model: "old",
        effort: "xhigh",
      });
    } finally {
      await view.close();
    }
  });

  it("sends no level when none was chosen, even where the model lists some, and the one chosen after", async () => {
    const { view, send } = await chat({ subscription: "work", model: "old" }, FIVE);
    try {
      await send("/theme amber");
      expect(view.asked.at(-1)).toMatchObject({ subscription: "work", model: "old" });
      expect(view.asked.at(-1)).not.toHaveProperty("effort");
      // Chosen on the designer's scale, as a person drags it there.
      const [slider] = view.tree.root.findAll(
        (node) => node.type === "input" && node.props.type === "range",
      );
      await act(() =>
        (slider!.props.onChange as (event: unknown) => void)({ target: { value: "0" } }),
      );
      await send("/theme amber");
      expect(view.asked.at(-1)).toMatchObject({ model: "old", effort: "low" });
    } finally {
      await view.close();
    }
  });

  it("sends no level where the engine doesn't state effort for the agent", async () => {
    const kept = { subscription: "work", model: "old", effort: "xhigh" };
    const { view, send, stored } = await chat(kept, FIVE);
    try {
      await send("/theme amber");
      expect(view.asked.at(-1)).toMatchObject({ effort: "xhigh" });
      view.question.asks = { codex: { effort: true } };
      await view.refresh(["old"]);
      await send("/theme amber");
      expect(view.asked.at(-1)).not.toHaveProperty("effort");
      // The model still lists it: it is kept for an engine that takes one.
      expect(stored()).toMatchObject({ effort: "xhigh" });
    } finally {
      await view.close();
    }
  });

  it("sends no level for a model that lists only one", async () => {
    const kept = { subscription: "work", model: "old", effort: "high" };
    const { view, send } = await chat(kept, ["high"]);
    try {
      await send("/theme amber");
      expect(view.asked.at(-1)).toMatchObject({ subscription: "work", model: "old" });
      expect(view.asked.at(-1)).not.toHaveProperty("effort");
      // One level is no choice, so none is kept for it. Chosen again once it lists a second:
      view.question.levels = { old: { levels: ["high", "max"] } };
      storage(kept);
      await view.refresh(["old"]);
      await send("/theme amber");
      expect(view.asked.at(-1)).toMatchObject({ effort: "high" });
    } finally {
      await view.close();
    }
  });

  it("forgets, without a word, a kept level the model no longer lists, and sends none", async () => {
    const kept = { subscription: "work", model: "old", name: "Claude Code · Work", effort: "max" };
    const { view, send, stored, lines } = await chat(kept, ["low", "medium", "high"]);
    try {
      await send("/theme amber");
      expect(view.asked.at(-1)).toMatchObject({ subscription: "work", model: "old" });
      expect(view.asked.at(-1)).not.toHaveProperty("effort");
      expect(stored()).toEqual({ subscription: "work", model: "old", name: "Claude Code · Work" });
      expect(lines("alert")).toEqual([]);
      expect(lines("status")).toEqual([]);
    } finally {
      await view.close();
    }
  });
});

describe("F-776: what the box takes as /theme", () => {
  it("is /theme alone, or /theme and white space and words, at the very start", () => {
    expect(themeCommandOf("/theme")).toEqual({ words: "" });
    expect(themeCommandOf("/theme   ")).toEqual({ words: "" });
    expect(themeCommandOf("/theme midnight blue")).toEqual({ words: "midnight blue" });
    expect(themeCommandOf("/theme\tmidnight\nblue  ")).toEqual({ words: "midnight\nblue" });
  });

  it("is never a longer word, a /theme later in the text, or one after a space or a pasted line", () => {
    for (const text of [
      "/themes",
      "/themed blue",
      "/theme-blue",
      "/Theme blue",
      "make a /theme blue",
      " /theme blue",
      "\n/theme blue",
      "```\n/theme blue\n```",
      "> /theme blue",
      "theme blue",
    ])
      expect(themeCommandOf(text)).toBeUndefined();
  });
});

describe("F-776: the / menu", () => {
  const agent = (name: string, insert = `/${name}`): MenuRow => ({
    kind: "command",
    name,
    description: null,
    insert,
    source: "agent",
  });

  it("lists the app's /theme first, as Design a theme from a description", () => {
    const rows = withThemeRow([agent("compact"), agent("review")]);
    expect(rows[0]).toBe(THEME_ROW);
    expect(THEME_ROW).toMatchObject({ name: "theme", description: THEME_COMMAND_DESCRIPTION });
    expect(THEME_COMMAND_DESCRIPTION).toBe("Design a theme from a description");
    expect(rows.slice(1).map((row) => row.name)).toEqual(["compact", "review"]);
  });

  it("leaves out an agent's own command of the same name: the app's wins", () => {
    const rows = withThemeRow([agent("theme"), agent("Theme", "/Theme"), agent("review")]);
    expect(rows.map((row) => row.name)).toEqual(["theme", "review"]);
    expect(rows[0]).toBe(THEME_ROW);
  });
});

const SIX = {
  background: "#101828",
  sidebar: "#0b1220",
  accent: "#d4a84b",
  messages: "#26334d",
  text: "#f2ede1",
  secondary: "#7d93c7",
};
const MIDNIGHT = { name: "Midnight Gold", light: SIX, dark: SIX };
const CHOICE = { subscription: "claude", model: "sonnet" };

function heldBridge() {
  const sent: BridgeCommand[] = [];
  const waiting: ((end: AgentAskEnd) => void)[] = [];
  const invoke = vi.fn((command: BridgeCommand) => {
    sent.push(command);
    if (command.type === "askAgent") return new Promise((resolve) => waiting.push(resolve));
    return Promise.resolve(undefined);
  });
  return {
    bridge: { invoke } as unknown as ClawtrateBridge,
    sent,
    answer: (end: AgentAskEnd) => waiting.shift()!(end),
  };
}

function host() {
  const did: string[] = [];
  const shown: ThemeDesignerHost = {
    current: () => MIDNIGHT,
    mark: () => MIDNIGHT.name,
    keep(theme) {
      did.push(`keep ${theme.name}`);
      return { name: theme.name, undo: () => void did.push(`undo ${theme.name}`) };
    },
    refine(theme) {
      did.push(`refine ${theme.name}`);
      return { name: theme.name, copied: false, undo: () => {} };
    },
  };
  return { host: shown, did };
}

describe("F-776: what a /theme question tells the box", () => {
  it("a theme saved, always new even after the designer made one, undone by its own turn", async () => {
    const { bridge, sent, answer } = heldBridge();
    const { host: shown, did } = host();
    const session = createDesignerSession(bridge);
    // The designer made one; /theme still makes a new one, never refining.
    session.type("ocean");
    const first = session.ask(shown, CHOICE);
    answer({ answer: { ...MIDNIGHT, name: "Ocean Deep" } });
    await first;
    const asked = session.ask(shown, CHOICE, { words: "midnight blue", fresh: true });
    expect(sent.at(-1)).toMatchObject({ type: "askAgent", prompt: "midnight blue" });
    answer({ answer: MIDNIGHT });
    const end = await asked;
    expect(end).toMatchObject({ kept: { name: "Midnight Gold" } });
    expect(did).toEqual(["keep Ocean Deep", "keep Midnight Gold"]);
    // The box's Undo is for its own theme, whatever the designer did since.
    session.undoTurn((end as { turn: number }).turn);
    expect(did.at(-1)).toBe("undo Midnight Gold");
    expect(session.get().kept.map((kept) => kept.name)).toEqual(["Ocean Deep"]);
  });

  it("busy while a question is out; a failure's words; stopped", async () => {
    const { bridge, answer } = heldBridge();
    const { host: shown } = host();
    const session = createDesignerSession(bridge);
    const out = session.ask(shown, CHOICE, { words: "one", fresh: true });
    expect(await session.ask(shown, CHOICE, { words: "two", fresh: true })).toEqual({
      busy: true,
    });
    answer({ answer: "not a theme" });
    expect(await out).toEqual({ failure: "No theme came back. Try again." });
    const stopped = session.ask(shown, CHOICE, { words: "three", fresh: true });
    session.stop();
    // The engine answers a stopped question so.
    answer({ refused: "The question was stopped." });
    expect(await stopped).toEqual({ stopped: true });
    expect(await session.ask(shown, CHOICE, { words: "  ", fresh: true })).toEqual({
      empty: true,
    });
  });
});

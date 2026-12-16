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
import { createElement, useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ThemeDesignerHost } from "../src/appearance/designer/host.ts";
import { createDesignerSession } from "../src/appearance/designer/session.ts";
import {
  THEME_COMMAND_DESCRIPTION,
  THEME_ROW,
  themeCommandOf,
  useThemeCommand,
  withThemeRow,
} from "../src/appearance/designer/theme-command.ts";
import { OpenSettings } from "../src/settings-close.ts";
import { act, mountTheme, shownFor, subscriptionReplies } from "./theme-bridge.ts";

function Command() {
  const { check, on } = useThemeCommand();
  useEffect(() => {
    void check();
  }, [check]);
  return on ? "/theme" : null;
}

it.each(subscriptionReplies)(
  "offers /theme only for a usable subscription reply ($name)",
  async ({ reply, enabled }) => {
    expect(await shownFor(createElement(Command), reply)).toBe(enabled);
  },
);

it("checks the remembered model against the current list and never silently switches accounts", async () => {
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

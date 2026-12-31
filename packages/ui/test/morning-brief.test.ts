// The Morning brief template (#6762): what it asks a bot for, the calendar it has only where the bot
// can read it, and the way from its form to giving the bot the calendar and back.
import {
  initialRoutinesState,
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type GoogleAccount,
  type GoogleOffer,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setBotSettingsOpener } from "../src/bots/settings-request.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { useConnectionsSection } from "../src/connections/Connections.tsx";
import { calendarRow, calendarRowBot } from "../src/connections/task-words.ts";
import { forgetSheets } from "../src/kept-sheets.ts";
import { calendarFor } from "../src/routines/calendar.ts";
import { Editor, type EditorTarget } from "../src/routines/Editor.tsx";
import { ROUTINE_TEMPLATES, templateDraft } from "../src/routines/templates.ts";
import { OpenSettings } from "../src/settings-close.ts";
import {
  act,
  create,
  setUpRailWorld,
  storage,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

const BRIEF = ROUTINE_TEMPLATES.find(({ title }) => title === "Morning brief")!;
const bot = (id: string, name: string, more: Partial<Bot> = {}) =>
  ({ id, name, theme: null, permissions: "ask", ...more }) as Bot;
const PIP = bot("pip", "Pip");
const OTTO = bot("otto", "Otto");
const OFFER: GoogleOffer = { groups: ["mail", "calendar"], disconnect: true };
const addressOf = (id: string) => `${id}@example.com`;
const account = (more: Partial<GoogleAccount> = {}): GoogleAccount => ({
  ...{ id: "desk", address: addressOf("desk"), state: "connected", confirmed: true },
  ...{ offered: ["read", "draft", "calendar-read"], grantsKnown: true, bots: [] },
  ...more,
});
const reading = (botId: string): Partial<GoogleAccount> => ({
  bots: [{ botId, allowed: ["calendar-read"], renew: [], stored: true }],
});
const stateOf = (
  accounts: GoogleAccount[] | undefined,
  google: GoogleOffer | null = OFFER,
): ClawtrateState => ({
  ...initialState,
  bots: [PIP, OTTO],
  routines: { ...initialRoutinesState, status: "loaded" },
  connection: {
    ...{ ...initialState.connection, gatewayId: "e1", target: 1, connectedAt: 1, hello: 1 },
    ...{ status: "connected", engine: true, computer: "studio" },
    ...{ scopes: ["owner"], canOperate: true, canManage: true, ...(google && { google }) },
  },
  ...(accounts && { connections: { reviewed: 7, accounts } }),
});

const drawn: Renderer[] = [];
const leaveAll = () => act(async () => drawn.splice(0).forEach((tree) => tree.unmount()));
beforeEach(() => {
  vi.stubGlobal("innerHeight", 900);
  storage.clear();
});
afterEach(async () => {
  await leaveAll();
  forgetSheets("e1");
  vi.unstubAllGlobals();
});

/** `element` on a bridge whose state a check can change. */
async function show(element: (state: ClawtrateState) => unknown, start: ClawtrateState) {
  let state = start;
  const sent: BridgeCommand[] = [];
  const watchers = new Set<() => void>();
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: (watcher: () => void) => (watchers.add(watcher), () => watchers.delete(watcher)),
    invoke: async (command: BridgeCommand) => {
      if (command.type === "listBotChangers") return [];
      if (command.type === "listDeletedBots") return { bots: [], wait: false };
      sent.push(command);
      return command.type === "setGoogleAccess" ? undefined : new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  const page = () => createElement(BridgeProvider, { bridge, children: element(state) as never });
  let tree!: Renderer;
  await act(async () => void (tree = create(page())));
  drawn.push(tree);
  const all = (test: (node: Instance) => boolean) =>
    tree.root.findAll((node) => typeof node.type === "string" && test(node));
  const button = (name: string) =>
    all(
      (node) =>
        node.type === "button" && (node.props["aria-label"] === name || textOf(node) === name),
    ).at(-1);
  return {
    ...{ sent, button },
    press: (name: string) =>
      act(async () => {
        expect(button(name), name).toBeDefined();
        (button(name)!.props.onClick as (event: object) => void)({ detail: 1 });
        await new Promise((resolve) => setTimeout(resolve, 0));
      }),
    byId: (id: string) => all((node) => node.props["data-testid"] === id),
    value: (id: string) => all((node) => node.props.id === id)[0]?.props.value,
    type: (id: string, value: string) =>
      act(async () => {
        const [field] = all((node) => node.props.id === id);
        (field!.props.onChange as (event: object) => void)({ target: { value } });
      }),
    text: () => all(({ type }) => type === "p").map(textOf),
    now: (next: ClawtrateState) =>
      act(async () => {
        state = next;
        tree.update(page());
        for (const watcher of watchers) watcher();
      }),
  };
}

const form = async (state: ClawtrateState) => {
  const openSettings = vi.fn();
  const onClose = vi.fn();
  const from = templateDraft(BRIEF, "pip", [], Date.now());
  const target: EditorTarget = { mode: "new", botId: "pip", from, template: BRIEF };
  const page = await show(
    (now) =>
      createElement(OpenSettings.Provider, {
        value: openSettings,
        children: createElement(Editor, { state: now, target, onClose, onSaved: vi.fn() }),
      }),
    state,
  );
  const row = () => page.byId("routine-calendar").map(textOf)[0];
  return { ...page, openSettings, onClose, row };
};
const ROW = "Your calendar isn't included. Add calendar";

it("#6762: a missing subscription replaces the next run and leads to the selected bot’s settings", async () => {
  const ready = stateOf([]);
  const stopped = { ...ready, bots: [{ ...PIP, needsSubscription: true as const }, OTTO] };
  const page = await form(stopped);
  const preview = () => page.byId("preview").map(textOf);
  expect(preview()).toEqual(["Can't run yet. Choose a subscription"]);
  expect(page.byId("routine-summary")).toHaveLength(0);
  await page.now(ready);
  expect(preview()[0]).toMatch(/^Next run · /);
  expect(page.byId("routine-summary").map(textOf)[0]).toMatch(/^Pip asks before changes/);
  await page.now(stopped);
  const open = vi.fn();
  const forget = setBotSettingsOpener(open);
  try {
    await page.press("Choose a subscription");
    expect(open).toHaveBeenCalledWith("pip");
    expect(page.onClose).toHaveBeenCalledOnce();
  } finally {
    forget();
  }
});

describe("what it asks for", () => {
  it("#6762: Morning brief runs on weekdays at eight, and by itself asks only for the bot's own chats and memory", () => {
    const filled = templateDraft(BRIEF, "pip", [], Date.now());
    expect(filled).toMatchObject({ name: "Morning brief", when: "weekdays", time: "08:00" });
    expect(filled.text).toMatch(/recent chats and what you remember/);
    // #3541: nothing a run can't read is named.
    expect(filled.text).not.toMatch(/calendar|email|inbox/i);
  });

  it("#6762: neither of its texts asks for a brief, whose card has no calendar", () => {
    for (const text of [BRIEF.text, BRIEF.calendarText!]) expect(text).not.toMatch(/\bbrief/i);
  });

  it.each<[string, ClawtrateState, Bot, "read" | "add" | null]>([
    ["allowed for the bot", stateOf([account(reading("pip"))]), PIP, "read"],
    ["allowed for another bot only", stateOf([account(reading("otto"))]), PIP, "add"],
    ["no account yet", stateOf([]), PIP, "add"],
    [
      "no account yet on a shared engine",
      { ...stateOf([]), connections: { reviewed: 7, accounts: [], readsAsk: true } },
      PIP,
      null,
    ],
    ["no account, and none can have a calendar", stateOf([], { ...OFFER, groups: [] }), PIP, null],
    ["someone who isn't told of accounts", stateOf(undefined), PIP, null],
    ["the owner on another computer", stateOf([account()], null), PIP, null],
    ["each read asks first", stateOf([account({ ...reading("pip"), readsAsk: true })]), PIP, null],
    ["each read would ask first", stateOf([account({ readsAsk: true })]), PIP, null],
    [
      "one of two calendars asks first",
      stateOf([account(reading("pip")), account({ ...reading("pip"), id: "b", readsAsk: true })]),
      PIP,
      null,
    ],
    ["the account signed out", stateOf([account({ state: "needs-reconnect" })]), PIP, null],
    [
      "a model that can't use an account",
      stateOf([account(reading("pip"))]),
      bot("pip", "Pip", { google: { access: "Not on this model." } }),
      null,
    ],
    [
      "the bot asks before it reads the calendar",
      stateOf([account(reading("pip"))]),
      bot("pip", "Pip", { askFirst: ["read_calendar"] }),
      null,
    ],
  ])("#6762: a run and the calendar, %s", (_when, state, who, expected) => {
    expect(calendarFor(state, who)).toBe(expected);
  });
});

describe("its form", () => {
  it("#6762: says the calendar isn't included, opens Settings on giving it to this bot, and has it once it is allowed, with what was typed", async () => {
    const page = await form(stateOf([account()]));
    expect(page.value("e-text")).toBe(BRIEF.text);
    expect(page.row()).toBe(ROW);
    await page.type("e-name", "Pip's mornings");
    await page.press("Add calendar");
    expect(page.openSettings).toHaveBeenCalledWith("access", false, calendarRow("pip"));
    expect(page.onClose).not.toHaveBeenCalled();
    await page.now(stateOf([account(reading("pip"))]));
    expect(page.value("e-text")).toBe(BRIEF.calendarText);
    expect(page.value("e-name")).toBe("Pip's mornings");
    expect(page.row()).toBe("Your calendar is included now.");
  });

  it("#6762: a mail-only engine leaves the calendar out even with a saved grant", async () => {
    const accounts = [account(reading("pip"))];
    const page = await form(stateOf(accounts, null));
    expect(page.value("e-text")).toBe(BRIEF.calendarText);
    await page.now(stateOf(accounts, { ...OFFER, groups: ["mail"] }));
    expect(page.value("e-text")).toBe(BRIEF.text);
    expect(page.row()).toBeUndefined();
  });

  it("#6762: a rule on the calendar or its whole server removes it from the brief and stops setup", async () => {
    const allowed = stateOf([account(reading("pip"))]);
    const page = await form(allowed);
    expect(page.value("e-text")).toBe(BRIEF.calendarText);
    for (const pattern of ["mcp__clawtrate__read_calendar", "mcp__Clawtrate"]) {
      const rules = { deny: [pattern], status: { deny: {} } };
      for (const blocked of [
        bot("pip", "Pip", { rules }),
        bot("pip", "Pip", { askFirst: [pattern] }),
      ]) {
        await page.now({ ...allowed, bots: [blocked] });
        expect(page.value("e-text")).toBe(BRIEF.text);
        expect(calendarFor(stateOf([]), blocked)).toBeNull();
        expect(calendarFor(stateOf([account()]), blocked)).toBeNull();
      }
    }
    await page.now(allowed);
    expect(page.value("e-text")).toBe(BRIEF.calendarText);
  });

  it("#6762: with the calendar there it opens with it, says nothing of it, and closes unasked", async () => {
    const page = await form(stateOf([account(reading("pip"))]));
    expect(page.value("e-text")).toBe(BRIEF.calendarText);
    expect(page.row()).toBeUndefined();
    await page.press("Cancel");
    expect(page.onClose).toHaveBeenCalledTimes(1);
  });

  it("#6762: words the person changed stay as they are, and nothing is said of a calendar under them", async () => {
    const page = await form(stateOf([account()]));
    await page.type("e-text", "Tell me about the beds.");
    expect(page.row()).toBeUndefined();
    await page.now(stateOf([account(reading("pip"))]));
    expect(page.value("e-text")).toBe("Tell me about the beds.");
  });

  it("#6762: once dismissed the calendar isn't offered again, also in the next form", async () => {
    const focus = vi.fn();
    const original = document;
    vi.stubGlobal("document", {
      ...original,
      getElementById: (id: string) => (id === "e-text" ? { focus } : original.getElementById(id)),
    });
    const page = await form(stateOf([account()]));
    await page.press("Don't offer the calendar again");
    expect(focus).toHaveBeenCalledOnce();
    expect(page.row()).toBeUndefined();
    await leaveAll();
    expect((await form(stateOf([account()]))).row()).toBeUndefined();
  });

  it("#6762: someone who isn't told of accounts sees no word of a calendar", async () => {
    const page = await form(stateOf(undefined));
    expect(page.row()).toBeUndefined();
    expect(page.value("e-text")).toBe(BRIEF.text);
  });

  it("#6762: while the connection is away its words stay as they were", async () => {
    const page = await form(stateOf([account(reading("pip"))]));
    const { connections: _gone, ...away } = stateOf([account()]);
    await page.now({ ...away, connection: { ...away.connection, status: "reconnecting" } });
    expect(page.value("e-text")).toBe(BRIEF.calendarText);
  });
});

describe("giving the calendar from the form", () => {
  const section = async (state: ClawtrateState, calendarBot: string | null) => {
    const done = vi.fn();
    const Section = ({ state: { bots } }: { state: ClawtrateState }) => {
      const { actions, back, body } = useConnectionsSection({
        ...{ bots, back: null, announce: () => {}, shown: true, asked: null, engine: undefined },
        ...{ openUpdates: () => {}, notYet: false, t3Code: { row: null, missingOn: null } },
        ...{ openBot: null, calendarFor: calendarBot, onCalendarDone: done },
      } as Parameters<typeof useConnectionsSection>[0]);
      return createElement("main", null, back, actions, body);
    };
    const page = await show((now) => createElement(Section, { state: now }), state);
    return { ...page, done };
  };

  it("#6762: Settings opens on the review for that bot, and Allow access leads back to the form", async () => {
    const page = await section(stateOf([account()]), "otto");
    expect(page.text()).toContain(`Otto · ${addressOf("desk")}`);
    expect(page.sent).toEqual([]);
    await page.press("Allow access");
    expect(page.sent).toEqual([
      {
        ...{ type: "setGoogleAccess", connectionId: "desk", botId: "otto", mode: "allow" },
        ...{ abilities: ["calendar-read"], reviewed: 7 },
        stamp: { gatewayId: "e1", target: 1, hello: 1 },
      },
    ]);
    expect(page.done).toHaveBeenCalledTimes(1);
  });

  it("#6762: closing the review changes nothing and leads back to the form", async () => {
    const page = await section(stateOf([account()]), "otto");
    await page.press("Close");
    expect(page.sent).toEqual([]);
    expect(page.done).toHaveBeenCalledTimes(1);
  });

  it("#6762: with two accounts the owner chooses which, with the bot already chosen", async () => {
    const two = [account(), account({ id: "club", address: addressOf("club") })];
    const page = await section(stateOf(two), "otto");
    expect(page.button("Bot: Otto")).toBeDefined();
    expect(page.button("Review access")).toBeDefined();
  });

  it("#6762: with no account it opens on connecting one", async () => {
    const page = await section(stateOf([]), "otto");
    expect(page.byId("connections-task")).toEqual([]);
    expect(page.byId("connections-sign-in")).toHaveLength(1);
  });

  it("#6762: Settings opened for anything else opens no review", async () => {
    const page = await section(stateOf([account()]), null);
    expect(page.byId("connections-task")).toEqual([]);
    expect(calendarRowBot("connections-start")).toBeNull();
    expect(calendarRowBot(null)).toBeNull();
  });
});

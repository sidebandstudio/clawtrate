// Settings › Computer use: the bots that may use the engine's Mac, each with the switch its own
// settings have and the same write; who may change them; and nothing read from macOS. Every name
// is made up.
import {
  botMainConversationKey,
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type MacPermission,
  type MacPermissions,
  type Task,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { addLinkWords } from "../src/link-words.ts";
import { SearchPalette } from "../src/search/SearchPalette.tsx";
import { CoveredBot } from "../src/settings-close.ts";
import {
  ComputerUsePage,
  computerUseGone,
  computerUseShown,
  computerUseWords as W,
} from "../src/settings/ComputerUsePage.tsx";

// What Try it hands a chat's message field is kept here in place of a drawn one.
vi.mock("../src/link-words.ts", () => ({ addLinkWords: vi.fn() }));

// A render that subscribes, as a window does, so a press can be made.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): {
    root: { findAll(test: (node: { props: Record<string, unknown> }) => boolean): unknown[] };
  };
  act(work: () => void | Promise<void>): Promise<void>;
};

const bot = (id: string, name: string, more: Partial<Bot> = {}): Bot =>
  ({ id, name, permissions: "ask", ...more }) as Bot;

const OWNER = ["read", "operate", "manage", "owner"];
const MANAGER = ["read", "operate", "manage"];
/** An added computer's engine that offers its Mac. */
const ADDED: Partial<ClawtrateState["connection"]> = {
  computer: "studio",
  macComputer: true,
  otherComputer: { name: "studio", host: "studio", current: true, here: "this Mac" },
};

function stateOf(bots: Bot[], scopes = OWNER, more: Partial<ClawtrateState["connection"]> = {}) {
  return {
    ...initialState,
    bots,
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      gatewayId: "engine-1",
      computer: "this Mac",
      scopes,
      canManage: scopes.includes("manage"),
      // The engine says which tasks have a yes of their own, to who may change it.
      macTaskAccess: scopes.includes("manage"),
      ...more,
    },
  } as ClawtrateState;
}

function bridgeOf(state: ClawtrateState, calls: BridgeCommand[] = []) {
  return {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: () => () => {},
    send: (command: BridgeCommand) => {
      calls.push(command);
      return Promise.resolve();
    },
    invoke: (command: BridgeCommand) => {
      calls.push(command);
      return Promise.resolve(undefined);
    },
  } as unknown as ClawtrateBridge;
}

function draw(state: ClawtrateState, calls: BridgeCommand[] = []) {
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: bridgeOf(state, calls),
      children: createElement(ComputerUsePage, { announce: () => {} }),
    }),
  )
    .replaceAll("&#x27;", "'")
    .replaceAll("&#x2019;", "’");
}

/** A host that is no Mac app, and the Mac app. */
const BROWSER = {};
const MAC_APP = { macPermissions: { read: async () => ({}), open: () => {} } };
/** This Mac's own engine, which says that it has a Mac to offer. */
const OFFERS = { macComputer: true };

const PIP = bot("pip", "Pip", { canUseMac: true });
const JUNE = bot("june", "June", { canUseMac: false });
// A bot that works on another computer: the engine gives it no switch.
const OTTO = bot("otto", "Otto");

describe("#4657: Settings › Computer use", () => {
  it("#4657: lists each bot the engine lets use its Mac, with its own switch on or off", () => {
    const html = draw(stateOf([PIP, JUNE, OTTO]));
    expect(html).toContain(W.bots("this Mac"));
    // A bot that is off asks first; one that is on doesn't.
    expect(html).toContain(W.lead("this Mac", true));
    // Each bot's line says what its own switch means now.
    const row = (name: string) => new RegExp(`>${name}</span></span><span[^>]*>([^<]*)</span>`);
    expect(row("Pip").exec(html)?.[1]).toBe(W.allowed);
    expect(row("June").exec(html)?.[1]).toBe(W.asks);
    expect(html).toMatch(/aria-checked="true"[^>]*data-testid="computer-use-pip-switch"/);
    expect(html).toMatch(/aria-checked="false"[^>]*data-testid="computer-use-june-switch"/);
    expect(html).not.toContain("Otto");
  });

  it("#4657: a switch sends the same write as the bot's own settings, for that bot only", async () => {
    const calls: BridgeCommand[] = [];
    const announced: string[] = [];
    const state = stateOf([PIP, JUNE]);
    // The avatars' keyframes are in the page already: a test renderer has no document of its own.
    vi.stubGlobal("document", { getElementById: () => ({}) });
    let tree!: ReturnType<typeof create>;
    await act(() => {
      tree = create(
        createElement(BridgeProvider, {
          bridge: bridgeOf(state, calls),
          children: createElement(ComputerUsePage, {
            announce: (text: string) => announced.push(text),
          }),
        }),
      );
    });
    const [june] = tree.root.findAll(
      (node) => node.props["data-testid"] === "computer-use-june-switch",
    ) as { props: { onClick: () => void } }[];
    await act(async () => {
      june!.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(calls).toEqual([
      {
        type: "setBotComputer",
        botId: "june",
        on: true,
        stamp: { gatewayId: "engine-1", target: state.connection.target },
      },
    ]);
    expect(announced).toEqual(["Mac access on"]);
    vi.unstubAllGlobals();
  });

  it("#4657: a refused switch says so aloud, and never gives up the keyboard while it saves", async () => {
    const announced: string[] = [];
    vi.stubGlobal("document", { getElementById: () => ({}) });
    const answer = Promise.withResolvers<never>();
    const invoke = vi.fn(() => answer.promise);
    const bridge = { ...bridgeOf(stateOf([JUNE])), invoke } as unknown as ClawtrateBridge;
    let tree!: ReturnType<typeof create>;
    await act(() => {
      tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(ComputerUsePage, {
            announce: (text: string) => announced.push(text),
          }),
        }),
      );
    });
    const june = () =>
      tree.root.findAll((node) => node.props["data-testid"] === "computer-use-june-switch")[0] as {
        props: { onClick: () => void; disabled: boolean; "aria-busy": boolean | undefined };
      };
    await act(async () => {
      june().props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(june().props).toMatchObject({ disabled: false, "aria-busy": true });
    // A second press while it saves sends nothing more.
    await act(async () => {
      june().props.onClick();
      answer.reject(new Error("refused"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(announced).toEqual([W.failed]);
    expect(june().props["aria-busy"]).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it("#4657: on a device that may not change it, shows each bot's state and says who can", () => {
    const html = draw(stateOf([PIP, JUNE], ["read", "operate"], { computer: "studio" }));
    expect(html).not.toContain('role="switch"');
    expect(html).toMatch(/data-testid="computer-use-pip".*?<span class="sp-value"><span>On</);
    expect(html).toMatch(/data-testid="computer-use-june".*?<span class="sp-value"><span>Off</);
    expect(html).toContain(W.ownerOnly("studio"));
    // It isn't told to turn on what it can't, nor to watch what it can't see.
    expect(html).toContain(W.lead("studio", false));
    expect(html).toContain(W.stopLine("studio"));
  });

  it("#4657: on this Mac, a session is watched, taken over or stopped", () => {
    const html = draw(stateOf([PIP]));
    expect(html).toContain(W.watch);
    expect(html).toContain(W.watchLine("this Mac"));
  });

  it("#4657: where another computer can be watched from here, it says so and whose menu bar stops it", () => {
    const html = draw(stateOf([PIP], MANAGER, ADDED));
    expect(html).toContain(W.watchLine("studio"));
    expect(W.watchLine("studio")).toContain("in the menu bar on studio");
  });

  it("#4657: on an added computer, names it, and says only how a session there is stopped", () => {
    // As over SSH: a manager of an engine that lets its bots use its Mac, and offers no view of it.
    const html = draw(stateOf([PIP], MANAGER, { ...ADDED, macAccessOnly: true }));
    expect(html).toContain('role="switch"');
    expect(html).toContain(W.head("studio"));
    expect(html).toContain(W.stop);
    expect(html).toContain(W.stopLine("studio"));
    expect(html).not.toContain(W.watch);
  });

  it("#4657: where the app has no permission to tell, it claims none and asks the engine nothing", () => {
    const calls: BridgeCommand[] = [];
    const html = draw(stateOf([PIP, JUNE]), calls);
    expect(calls).toEqual([]);
    expect(html).not.toMatch(/Screen Recording<\/span>|Accessibility<\/span>/);
    expect(html).toContain(W.permissions("this Mac"));
  });

  it("#4657: Settings leaves the page only once another engine has said its bots can't use a Mac", () => {
    expect(computerUseGone(stateOf([PIP, OTTO]), BROWSER)).toBe(false);
    expect(computerUseGone(stateOf([OTTO]), BROWSER)).toBe(true);
    // Its bots aren't here yet, or it doesn't answer: nothing is known.
    expect(computerUseGone(stateOf([]), BROWSER)).toBe(false);
    expect(computerUseGone(stateOf([OTTO], OWNER, { status: "connecting" }), BROWSER)).toBe(false);
  });

  it("#4657: is listed only where the engine lets its bots use its Mac", () => {
    expect(computerUseShown(stateOf([PIP, OTTO]), BROWSER)).toBe(true);
    expect(computerUseShown(stateOf([OTTO]), BROWSER)).toBe(false);
    expect(
      computerUseShown({ ...stateOf([PIP]), connection: initialState.connection }, BROWSER),
    ).toBe(false);
  });
});

/** The Mac app's permissions: each read answers the next of `answers`; each press is kept. */
function macOf(answers: (MacPermissions | Error)[]) {
  const opened: MacPermission[] = [];
  let reads = 0;
  return {
    opened,
    reads: () => reads,
    macPermissions: {
      read: () => {
        const answer = answers[Math.min(reads++, answers.length - 1)]!;
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
      open: (permission: MacPermission) => void opened.push(permission),
    },
  };
}

type Node = { props: Record<string, unknown>; children: unknown[] };

/**
 * The page drawn as in a window, its reads answered. `focus` brings the window back, `press` presses
 * the control with that test id, and `set` is what the engine says next.
 */
async function mount(
  state: ClawtrateState,
  mac: ReturnType<typeof macOf>,
  more: {
    openBot?: (botId: string) => void;
    openTask?: (botId: string, key: string) => void;
    invoke?: ClawtrateBridge["invoke"];
    /** The bot whose chat is open under Settings. */
    covered?: string;
  } = {},
) {
  const listeners = new Set<() => void>();
  const watchers = new Set<() => void>();
  let now = state;
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("document", { getElementById: () => ({}) });
  vi.stubGlobal("window", {
    addEventListener: (kind: string, listener: () => void) =>
      kind === "focus" && listeners.add(listener),
    removeEventListener: (_kind: string, listener: () => void) => listeners.delete(listener),
  });
  const calls: BridgeCommand[] = [];
  const bridge = {
    ...bridgeOf(state, calls),
    ...(more.invoke && { invoke: more.invoke }),
    getState: () => now,
    subscribe: (watcher: () => void) => {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    macPermissions: mac.macPermissions,
  } as unknown as ClawtrateBridge;
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(CoveredBot.Provider, {
          value: more.covered ?? null,
          children: createElement(ComputerUsePage, {
            announce: () => {},
            openBot: more.openBot ?? null,
            openTask: more.openTask ?? null,
          }),
        }),
      }),
    );
    await Promise.resolve();
  });
  const find = (testId: string) =>
    tree.root.findAll((node) => node.props["data-testid"] === testId) as Node[];
  const text = (node: Node): string =>
    node.children.map((each) => (typeof each === "string" ? each : text(each as Node))).join("");
  return {
    find,
    text,
    calls,
    press: (testId: string) =>
      act(async () => {
        (find(testId)[0]!.props.onClick as () => void)();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }),
    set: (next: ClawtrateState) =>
      act(() => {
        now = next;
        for (const watcher of watchers) watcher();
      }),
    focus: () =>
      act(async () => {
        for (const listener of listeners) listener();
        await Promise.resolve();
      }),
  };
}

describe("#4657: Settings › Computer use's Mac permissions", () => {
  it("#8694: Check again reads the Mac without opening a pane, and a late denial cannot replace a newer answer", async () => {
    const mac = macOf([]);
    const answers: ((read: MacPermissions) => void)[] = [];
    mac.macPermissions.read = () => new Promise<MacPermissions>((resolve) => answers.push(resolve));
    const page = await mount(stateOf([PIP]), mac);
    const recording = () => page.find("computer-use-recording")[0]!;
    const answer = (n: number, value: MacPermissions) =>
      act(async () => {
        answers[n]!(value);
      });
    expect(page.text(recording())).toContain("Checking…");
    expect(recording().props.onClick).toBeUndefined();
    await answer(0, { recording: null, accessibility: true });
    expect(page.text(recording())).toContain("Couldn't check");
    expect(page.text(page.find("computer-use-accessibility")[0]!)).toContain(W.on);
    expect(page.find("computer-use-set-up")).toEqual([]);
    expect(recording().props.onClick).toBeUndefined();
    await act(() => (page.find("computer-use-check-again")[0]!.props.onClick as () => void)());
    expect(page.text(recording())).toContain("Checking…");
    expect(page.text(page.find("computer-use-accessibility")[0]!)).toContain(W.checking);
    expect(page.find("computer-use-check-again")).toEqual([]);
    await page.focus();
    await answer(2, { recording: true, accessibility: true });
    await answer(1, { recording: false, accessibility: true });
    expect(page.text(recording())).toContain(W.on);
    expect(page.find("computer-use-set-up")).toEqual([]);
    expect(mac.opened).toEqual([]);
    expect(page.calls).toEqual([]);
    vi.unstubAllGlobals();
  });

  it("#8694: focus keeps On and Off on the page and in setup until the Mac gives a new answer", async () => {
    const mac = macOf([{ recording: true, accessibility: false }]);
    const page = await mount(stateOf([PIP]), mac, { openBot: () => {} });
    await page.press("computer-use-set-up");
    const next = Promise.withResolvers<MacPermissions>();
    mac.macPermissions.read = () => next.promise;
    await page.focus();
    const row = (id: string) => page.text(page.find("computer-use-" + id)[0]!);
    expect(row("recording")).toContain(W.on);
    expect(row("accessibility")).toContain(W.off);
    expect(row("setup-recording")).toContain(W.on);
    expect(page.find("computer-use-setup-accessibility-open")).toHaveLength(1);
    await act(async () => {
      next.resolve({ recording: false, accessibility: true });
    });
    expect(row("recording")).toContain(W.off);
    expect(row("accessibility")).toContain(W.on);
    expect(page.find("computer-use-setup-recording-open")).toHaveLength(1);
    expect(row("setup-accessibility")).toContain(W.on);
    vi.unstubAllGlobals();
  });

  it("#8694: focus shows Checking… for missing or failed answers and keeps any known answer", async () => {
    for (const before of [
      { recording: null, accessibility: true },
      { accessibility: true },
      new Error("failed"),
    ]) {
      const mac = macOf([before]);
      const page = await mount(stateOf([PIP]), mac);
      const next = Promise.withResolvers<MacPermissions>();
      mac.macPermissions.read = () => next.promise;
      const row = (id: string) => page.text(page.find("computer-use-" + id)[0]!);
      expect(row("recording")).toContain(W.couldntCheck);
      await page.focus();
      expect(row("recording")).toContain(W.checking);
      expect(row("accessibility")).toContain(before instanceof Error ? W.checking : W.on);
      expect(page.find("computer-use-check-again")).toHaveLength(0);
      await act(async () => {
        next.resolve({ recording: false, accessibility: true });
      });
      expect(row("recording")).toContain(W.off);
      vi.unstubAllGlobals();
    }
  });

  it("#8694: a timed-out screen check never suggests setting up both permissions even when Accessibility is off", async () => {
    const page = await mount(stateOf([PIP]), macOf([{ recording: null, accessibility: false }]));
    expect(page.text(page.find("computer-use-accessibility")[0]!)).toContain(W.off);
    expect(page.text(page.find("computer-use-recording")[0]!)).toContain(W.couldntCheck);
    expect(page.find("computer-use-set-up")).toEqual([]);
    expect(page.find("computer-use-check-again")).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it("#4657: drawing the page reads them, and opens nothing in System Settings", async () => {
    const mac = macOf([{ recording: true, accessibility: false }]);
    const page = await mount(stateOf([PIP]), mac);
    expect(mac.reads()).toBe(1);
    expect(mac.opened).toEqual([]);
    const [recording] = page.find("computer-use-recording");
    const [accessibility] = page.find("computer-use-accessibility");
    expect(page.text(recording!)).toBe(`${W.recording}${W.recordingLine}${W.on}`);
    expect(page.text(accessibility!)).toBe(`${W.accessibility}${W.accessibilityLine}${W.off}`);
    vi.unstubAllGlobals();
  });

  it("#4657: a press opens that permission's page in System Settings, and only that one", async () => {
    const mac = macOf([{ recording: false, accessibility: false }]);
    const page = await mount(stateOf([PIP]), mac);
    (page.find("computer-use-accessibility")[0]!.props.onClick as () => void)();
    expect(mac.opened).toEqual(["accessibility"]);
    (page.find("computer-use-recording")[0]!.props.onClick as () => void)();
    expect(mac.opened).toEqual(["accessibility", "recording"]);
    vi.unstubAllGlobals();
  });

  it("#4657: only this Mac's owner, on its own engine, sees the group: nobody else's page reads macOS", async () => {
    const mac = macOf([{ recording: true, accessibility: true }]);
    // Neither for a manager there, nor for its owner, nor for a manager of this Mac's own engine.
    for (const state of [
      stateOf([PIP], MANAGER, ADDED),
      stateOf([PIP], OWNER, ADDED),
      stateOf([PIP], MANAGER),
    ]) {
      const page = await mount(state, mac);
      expect(page.find("computer-use-permissions")).toEqual([]);
      vi.unstubAllGlobals();
    }
    expect(mac.reads()).toBe(0);
  });

  it("#4657: an unknown permission says so on screen, never Off, and an unavailable host shows no group", async () => {
    const one = await mount(stateOf([PIP]), macOf([{ recording: true }]));
    expect(one.text(one.find("computer-use-accessibility")[0]!)).toBe(
      `${W.accessibility}${W.accessibilityLine}${W.couldntCheck}`,
    );
    vi.unstubAllGlobals();
    const none = await mount(stateOf([PIP]), macOf([{}]));
    expect(none.find("computer-use-permissions")).toEqual([]);
    vi.unstubAllGlobals();
  });

  it("#4657: coming back to the window reads them again, and a read that fails keeps no old answer", async () => {
    const mac = macOf([
      { recording: false, accessibility: false },
      { recording: true, accessibility: false },
      new Error("failed"),
    ]);
    const page = await mount(stateOf([PIP]), mac);
    expect(page.text(page.find("computer-use-recording")[0]!)).toContain(W.off);
    await page.focus();
    expect(mac.reads()).toBe(2);
    expect(page.text(page.find("computer-use-recording")[0]!)).toContain(W.on);
    await page.focus();
    expect(page.text(page.find("computer-use-recording")[0]!)).not.toContain(W.on);
    vi.unstubAllGlobals();
  });

  it("#5649: a read that fails, the first or a later one, keeps the two rows without On or Off, and the next good one says it again", async () => {
    const row = (name: string, line: string) => `${name}${line}${W.couldntCheck}`;
    for (const before of [[], [{ recording: true, accessibility: false }]]) {
      const mac = macOf([...before, new Error("failed"), { recording: true, accessibility: true }]);
      const page = await mount(stateOf([PIP]), mac);
      if (before.length > 0) await page.focus();
      expect(page.text(page.find("computer-use-recording")[0]!)).toBe(
        row(W.recording, W.recordingLine),
      );
      expect(page.text(page.find("computer-use-accessibility")[0]!)).toBe(
        row(W.accessibility, W.accessibilityLine),
      );
      expect(page.text(page.find("computer-use")[0]!)).not.toContain(W.permissions("this Mac"));
      await page.focus();
      expect(page.text(page.find("computer-use-accessibility")[0]!)).toContain(W.on);
      vi.unstubAllGlobals();
    }
  });
});

describe("#4657: Settings › Computer use's Set up this Mac", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(addLinkWords).mockClear();
  });

  const PIP_OFF = bot("pip", "Pip", { canUseMac: false });
  const JUNE_ON = bot("june", "June", { canUseMac: true });
  const NONE: MacPermissions = { recording: false, accessibility: false };
  const BOTH: MacPermissions = { recording: true, accessibility: true };
  type Page = Awaited<ReturnType<typeof mount>>;
  const said = (page: Page, testId: string) => page.text(page.find(testId)[0]!);
  const done = (page: Page, step: string) =>
    page.find(`computer-use-setup-${step}`)[0]!.props["data-done"] === true;
  const canTry = (page: Page) => page.find("computer-use-try")[0]!.props.disabled === false;

  const ONE: MacPermissions = { recording: true, accessibility: false };
  const order = (page: Page) =>
    page.find("computer-use-setup")[0]!.children.flatMap(function steps(each): string[] {
      if (typeof each === "string") return [];
      const node = each as Node & { type: unknown };
      return node.type === "li"
        ? [node.props["data-testid"] as string]
        : node.children.flatMap(steps);
    });

  it.each([
    ["none given", NONE, W.setUp, W.getStarted],
    ["one given", ONE, W.finish, W.continueSetup],
    ["one missing and one it can't tell", { recording: false }, W.setUp, W.getStarted],
  ])(
    "#4657: the first card with %s, whether or not a bot is on",
    async (_state, read, ...words) => {
      const [title, button] = words;
      for (const bots of [
        [PIP_OFF, JUNE],
        [PIP, JUNE],
      ]) {
        const page = await mount(stateOf(bots), macOf([read]));
        const shown = said(page, "computer-use");
        expect(shown).toContain(title);
        expect(shown).toContain(W.setUpLine);
        expect(shown).toContain(W.guide);
        expect(shown).not.toContain(W.head("this Mac"));
        expect(said(page, "computer-use-set-up")).toBe(button);
        expect(page.find("computer-use-setup")).toEqual([]);
      }
    },
  );

  it("#4657: with no permission missing the page offers no setup, though every bot asks", async () => {
    for (const bots of [[PIP_OFF, JUNE], [PIP]])
      for (const read of [BOTH, { recording: true }, { accessibility: true }]) {
        const page = await mount(stateOf(bots), macOf([read]));
        expect(page.find("computer-use-set-up")).toEqual([]);
        expect(said(page, "computer-use")).toContain(W.head("this Mac"));
        expect(said(page, "computer-use")).toContain(W.lead("this Mac", true));
      }
  });

  it("#6668: with a bot on View only, setup and the page say that Accessibility is needed for it too, and Try it waits for both", async () => {
    const VIEW = bot("june", "June", { canUseMac: false, macLevel: "view" });
    const why = "Clawtrate needs it for View only bots too. They still can’t click or type.";
    const mac = macOf([ONE, BOTH]);
    const page = await mount(stateOf([PIP_OFF, VIEW]), mac, { openBot: () => {}, covered: "june" });
    expect(said(page, "computer-use-accessibility")).toContain(`${W.accessibilityLine} ${why}`);
    expect(said(page, "computer-use-recording")).not.toContain(why);
    await page.press("computer-use-set-up");
    expect(said(page, "computer-use-setup-accessibility")).toContain(
      `${W.accessibilityLine} ${why}`,
    );
    expect(said(page, "computer-use-setup-recording")).not.toContain(why);
    expect(canTry(page)).toBe(false);
    await page.focus();
    expect(canTry(page)).toBe(true);
    // The sentence on commands stays, and no bot was changed.
    expect(said(page, "computer-use")).toContain("A bot that may run commands without asking");
    expect(page.calls).toEqual([]);
    // It goes with the last bot on View only.
    await page.set(stateOf([PIP_OFF, { ...VIEW, macLevel: "control" }]));
    expect(said(page, "computer-use")).not.toContain(why);
  });

  it("#4657: setup is offered only where the Mac permissions show", async () => {
    for (const [state, read] of [
      [stateOf([PIP_OFF]), {}],
      [stateOf([PIP_OFF], MANAGER), NONE],
      [stateOf([PIP_OFF], OWNER, ADDED), NONE],
    ] as const) {
      const page = await mount(state, macOf([read]));
      expect(page.find("computer-use-permissions")).toEqual([]);
      expect(page.find("computer-use-set-up")).toEqual([]);
      expect(said(page, "computer-use")).not.toContain(W.setUp);
    }
  });

  it("#4657: setup explains the Mac app and display requirements before opening System Settings", async () => {
    const mac = macOf([NONE]);
    const page = await mount(stateOf([JUNE]), mac, { openBot: () => {} });
    await page.press("computer-use-set-up");
    const step = said(page, "computer-use-setup-permissions");
    expect(step).toMatch(
      /Mac app.*Apple silicon and Intel Macs with macOS 13 or later.*Screen Recording/u,
    );
    expect(said(page, "computer-use-setup-recording")).toContain(
      "See the main display while it’s awake and the Mac is unlocked.",
    );
    expect(said(page, "computer-use-setup-accessibility")).toContain(
      "Move the pointer, click and type.",
    );
    expect(mac.opened).toEqual([]);
    expect(page.calls).toEqual([]);
    expect(canTry(page)).toBe(false);
  });

  it("#4657: the permissions come first, then Try it, and letting a bot go ahead is optional and last", async () => {
    const mac = macOf([ONE]);
    const page = await mount(stateOf([PIP, JUNE]), mac, { openBot: () => {} });
    await page.press("computer-use-set-up");
    expect(order(page)).toEqual([
      "computer-use-setup-permissions",
      "computer-use-setup-try",
      "computer-use-setup-bots",
    ]);
    expect(done(page, "permissions")).toBe(false);
    expect(canTry(page)).toBe(false);
    expect(said(page, "computer-use-setup-permissions")).toContain(W.turnOn);
    expect(said(page, "computer-use-setup-permissions")).not.toContain("can’t tell");
    expect(said(page, "computer-use-setup-recording")).toBe(
      `${W.recording}${W.recordingLine}${W.on}`,
    );
    expect(page.find("computer-use-setup-recording-open")).toEqual([]);
    // A bot is on already: the step says Optional still, never a tick.
    expect(said(page, "computer-use-setup-bots")).toMatch(new RegExp(`^${W.optional}${W.goAhead}`));
    expect(done(page, "bots")).toBe(false);
    expect(page.find("computer-use-setup-pip-switch")[0]!.props["aria-checked"]).toBe(true);
    expect(mac.opened).toEqual([]);
    await page.press("computer-use-setup-accessibility-open");
    expect(mac.opened).toEqual(["accessibility"]);
    expect(page.calls).toEqual([]);
  });

  it("#4657: coming back to the window ticks the permissions, and Try it is ready with every bot asking", async () => {
    const mac = macOf([NONE, BOTH, new Error("failed")]);
    const page = await mount(stateOf([PIP_OFF, JUNE]), mac, { openBot: () => {} });
    await page.press("computer-use-set-up");
    expect(canTry(page)).toBe(false);
    await page.focus();
    expect(done(page, "permissions")).toBe(true);
    expect(said(page, "computer-use-setup-permissions")).not.toContain(W.turnOn);
    expect(canTry(page)).toBe(true);
    expect(page.find("computer-use-set-up")).toEqual([]);
    // A read that fails claims nothing: no tick is kept, it says so, and the card is still there.
    await page.focus();
    expect(done(page, "permissions")).toBe(false);
    for (const key of ["recording", "accessibility"])
      expect(said(page, `computer-use-setup-${key}`)).toContain(W.couldntCheck);
    expect(said(page, "computer-use-setup-permissions")).not.toContain(W.turnOn);
    expect(canTry(page)).toBe(false);
  });

  it("#8694: an unanswered screen check in setup offers only a new check until the Mac answers", async () => {
    const mac = macOf([NONE, { recording: null, accessibility: true }, BOTH]);
    const page = await mount(stateOf([PIP]), mac, { openBot: () => {} });
    await page.press("computer-use-set-up");
    await page.focus();
    expect(said(page, "computer-use-setup-recording")).toContain(W.couldntCheck);
    expect(page.find("computer-use-setup-recording-open")).toEqual([]);
    expect(canTry(page)).toBe(false);
    await page.press("computer-use-setup-check-again");
    expect(mac.opened).toEqual([]);
    expect(canTry(page)).toBe(true);
  });

  it("#4657: a permission the app can't tell is said to be so, never ticked, and Try it stays off", async () => {
    const page = await mount(stateOf([PIP]), macOf([{ recording: false }, { recording: true }]), {
      openBot: () => {},
    });
    await page.press("computer-use-set-up");
    await page.focus();
    // By its name: only the one that can't be told.
    expect(said(page, "computer-use-setup-accessibility")).toContain(W.couldntCheck);
    expect(said(page, "computer-use-setup-recording")).not.toContain(W.couldntCheck);
    expect(done(page, "permissions")).toBe(false);
    expect(page.find("computer-use-setup-accessibility-open")).toHaveLength(0);
    expect(said(page, "computer-use-setup-check-again")).toBe(W.checkAgain);
    expect(canTry(page)).toBe(false);
  });

  it("#4657: Try it is for a bot allowed already, else the one used last, else the first", async () => {
    const line = async (bots: Bot[], covered?: string) => {
      const page = await mount(stateOf(bots), macOf([NONE]), covered ? { covered } : {});
      await page.press("computer-use-set-up");
      return said(page, "computer-use-setup-try");
    };
    // Every bot asks: the one whose chat is under Settings, and the line says that it asks.
    expect(await line([PIP_OFF, JUNE], "june")).toContain(W.tryLine("June", true));
    expect(await line([PIP_OFF, JUNE])).toContain(W.tryLine("Pip", true));
    // One that works on another computer can't use this Mac: the first that can.
    expect(await line([PIP_OFF, JUNE, OTTO], "otto")).toContain(W.tryLine("Pip", true));
    // One allowed goes before the one used last, and doesn't ask.
    expect(await line([PIP_OFF, JUNE_ON], "pip")).toContain(W.tryLine("June", false));
    // Several allowed: the one used last, else the first.
    expect(await line([PIP, JUNE_ON], "june")).toContain(W.tryLine("June", false));
    expect(await line([PIP, JUNE_ON])).toContain(W.tryLine("Pip", false));
  });

  it("#4657: of several allowed, the bot turned on last in the card is the one to try", async () => {
    const opened: string[] = [];
    const page = await mount(stateOf([PIP, JUNE]), macOf([NONE, BOTH]), {
      openBot: (botId) => void opened.push(botId),
      covered: "pip",
    });
    await page.press("computer-use-set-up");
    await page.focus();
    await page.press("computer-use-setup-june-switch");
    await page.set(stateOf([PIP, JUNE_ON]));
    expect(said(page, "computer-use-setup-try")).toContain(W.tryLine("June", false));
    // Off again, and Pip too: every bot asks, and it is the one used last.
    await page.set(stateOf([PIP_OFF, JUNE]));
    expect(said(page, "computer-use-setup-try")).toContain(W.tryLine("Pip", true));
    await page.press("computer-use-try");
    expect(opened).toEqual(["pip"]);
  });

  /** The card open with both permissions on, and Pip asking first. */
  const ready = async (opened: string[]) => {
    const page = await mount(stateOf([PIP_OFF]), macOf([NONE, BOTH]), {
      openBot: (botId) => void opened.push(botId),
    });
    await page.press("computer-use-set-up");
    await page.focus();
    return page;
  };

  it("#4657: Try it hands that chat the words for an empty message field only, and sends nothing", async () => {
    const opened: string[] = [];
    const page = await ready(opened);
    await page.press("computer-use-try");
    expect(vi.mocked(addLinkWords).mock.calls).toEqual([
      [
        {
          gatewayId: "engine-1",
          taskKey: botMainConversationKey("pip", undefined),
          text: "Take a screenshot and tell me what you see.",
          onlyEmpty: true,
        },
      ],
    ]);
    expect(opened).toEqual(["pip"]);
    expect(page.calls).toEqual([]);
  });

  it("#4657: a switch in the card keeps the keyboard while it saves, and a refusal says so", async () => {
    const answer = Promise.withResolvers<never>();
    const page = await mount(stateOf([PIP_OFF]), macOf([NONE]), {
      invoke: () => answer.promise,
    });
    const pip = () => page.find("computer-use-setup-pip-switch")[0]!.props;
    await page.press("computer-use-set-up");
    await page.press("computer-use-setup-pip-switch");
    // Never disabled, which would drop the keyboard.
    expect(pip()).toMatchObject({ disabled: false, "aria-busy": true });
    await act(async () => {
      answer.reject(new Error("refused"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(said(page, "computer-use-setup-bots")).toContain(W.failed);
    expect(pip()).toMatchObject({ disabled: false, "aria-checked": false });
    expect(pip()["aria-busy"]).toBeUndefined();
  });

  it("#4657: the card stays open and right as a bot is removed, and closes on another computer", async () => {
    const page = await mount(stateOf([PIP, JUNE]), macOf([NONE]));
    await page.press("computer-use-set-up");
    await page.set(stateOf([JUNE]));
    expect(page.find("computer-use-setup-pip-switch")).toEqual([]);
    expect(page.find("computer-use-setup-june-switch")).toHaveLength(1);
    expect(said(page, "computer-use-setup-try")).toContain(W.tryLine("June", true));
    await page.set(stateOf([JUNE], OWNER, { gatewayId: "engine-2" }));
    expect(page.find("computer-use-setup")).toEqual([]);
    // Back on the first, it doesn't open by itself.
    await page.set(stateOf([JUNE]));
    expect(page.find("computer-use-setup")).toEqual([]);
  });
});

describe("#4657: Settings › Computer use with no bot yet", () => {
  afterEach(() => vi.unstubAllGlobals());

  const read = { gatewayId: "engine-1", target: 0, connectedAt: null };
  /** This Mac's own engine has answered with these bots. */
  const answered = (bots: Bot[], more: Partial<ClawtrateState["connection"]> = {}) => {
    const state = stateOf(bots, OWNER, { ...OFFERS, ...more });
    const { target, connectedAt } = state.connection;
    return {
      ...state,
      discovery: { ...state.discovery, botsRead: { ...read, target, connectedAt } },
    } as ClawtrateState;
  };
  type Page = Awaited<ReturnType<typeof mount>>;
  const said = (page: Page, testId: string) => page.text(page.find(testId)[0]!);

  it.each<[string, ClawtrateState, Parameters<typeof computerUseShown>[1], boolean]>([
    ["this Mac's own engine, in the Mac app", answered([]), MAC_APP, true],
    ["it with every bot on another computer", answered([OTTO]), MAC_APP, true],
    ["it before it has given its bots", stateOf([], OWNER, OFFERS), MAC_APP, true],
    ["Linux, whose app and engine have no Mac", stateOf([]), BROWSER, false],
    ["an engine with no Mac to offer, in the Mac app", stateOf([]), MAC_APP, false],
    ["a browser", answered([]), BROWSER, false],
    ["another computer, as its manager", stateOf([], MANAGER, ADDED), MAC_APP, false],
    ["another computer, as its owner", stateOf([], OWNER, ADDED), MAC_APP, false],
    ["a device that isn't the owner's", stateOf([], MANAGER, OFFERS), MAC_APP, false],
  ])("#4657: with no bot of that Mac, on %s: listed and found %s", (_where, state, host, shown) => {
    expect(computerUseShown(state, host)).toBe(shown);
    // With a bot elsewhere, Settings leaves the page only where it isn't listed.
    expect(computerUseGone({ ...state, bots: [OTTO] }, host)).toBe(!shown);
    vi.stubGlobal("document", { getElementById: () => null });
    for (const term of ["computer use", "mac access", "screen recording", "take control"]) {
      const html = renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge: { ...bridgeOf(state), ...host } as ClawtrateBridge,
          children: createElement(SearchPalette, {
            state,
            term,
            mac: true,
            onOpen: () => {},
            onClose: () => {},
          }),
        }),
      );
      expect(html.includes('aria-label="Setting Computer use"'), term).toBe(shown);
    }
  });

  it("#4657: says No bots yet in place of the switches, with the first card and the permissions as with bots", async () => {
    const mac = macOf([{ recording: true, accessibility: false }]);
    const page = await mount(answered([]), mac);
    const text = said(page, "computer-use");
    expect(text).toContain(`${W.bots("this Mac")}${W.noBots}`);
    expect(text).toContain(W.finish);
    expect(text).toContain(W.watch);
    expect(said(page, "computer-use-recording")).toContain(W.on);
    await page.press("computer-use-accessibility");
    expect(mac.opened).toEqual(["accessibility"]);
    const done = await mount(answered([]), macOf([{ recording: true, accessibility: true }]));
    expect(said(done, "computer-use")).toContain(W.head("this Mac"));
    expect(said(done, "computer-use")).toContain(W.lead("this Mac", true));
  });

  it("#4657: with every bot on another computer, it says that and never that there is no bot", async () => {
    const page = await mount(answered([OTTO]), macOf([{ recording: false }]), {
      openBot: () => {},
    });
    expect(said(page, "computer-use")).toContain(`${W.bots("this Mac")}${W.noneHere}`);
    expect(said(page, "computer-use")).not.toContain(W.noBots);
    await page.press("computer-use-set-up");
    expect(said(page, "computer-use-setup-try")).toBe(`2${W.tryIt}${W.makeBotHere}${W.tryIt}`);
    expect(page.find("computer-use-try")[0]!.props.disabled).toBe(true);
    // The last of those deleted too: now there is none anywhere.
    await page.set(answered([]));
    expect(said(page, "computer-use")).toContain(W.noBots);
    expect(said(page, "computer-use-setup-try")).toContain(W.makeBotFirst);
  });

  it("#4657: Settings leaves the page once a computer that isn't a Mac of its own has said it has no bots", () => {
    expect(computerUseGone(answered([], ADDED), MAC_APP)).toBe(true);
    expect(computerUseGone(answered([]), BROWSER)).toBe(true);
    expect(computerUseGone(answered([]), MAC_APP)).toBe(false);
    // Not said yet: nothing is known.
    expect(computerUseGone(stateOf([], OWNER, ADDED), MAC_APP)).toBe(false);
  });

  it("#4657: says it only once this Mac's engine has given its bots, and never of another computer", async () => {
    for (const state of [
      stateOf([], OWNER, OFFERS),
      answered([], { status: "reconnecting" }),
      answered([], ADDED),
    ])
      expect(said(await mount(state, macOf([{}])), "computer-use")).not.toContain(W.noBots);
  });

  it("#4657: in the setup card the permissions work, Try it is off and says why, and no switches are offered", async () => {
    const mac = macOf([
      { recording: false, accessibility: false },
      { recording: true, accessibility: true },
    ]);
    const page = await mount(answered([]), mac, { openBot: () => {} });
    await page.press("computer-use-set-up");
    const step = () => said(page, "computer-use-setup-try");
    expect(step()).toBe(`2${W.tryIt}${W.makeBotFirst}${W.tryIt}`);
    expect(page.find("computer-use-setup-bots")).toEqual([]);
    await page.press("computer-use-setup-recording-open");
    expect(mac.opened).toEqual(["recording"]);
    await page.focus();
    expect(page.find("computer-use-setup-permissions")[0]!.props["data-done"]).toBe(true);
    expect(page.find("computer-use-try")[0]!.props.disabled).toBe(true);
    // The first bot made: the card goes on with it.
    await page.set(answered([JUNE]));
    expect(step()).toContain(W.tryLine("June", true));
    expect(page.find("computer-use-try")[0]!.props.disabled).toBe(false);
    expect(page.find("computer-use-setup-june-switch")).toHaveLength(1);
  });

  it("#4657: as the last bot is deleted, the page and its open setup card stay and say so", async () => {
    const page = await mount(answered([JUNE]), macOf([{ recording: false }]));
    await page.press("computer-use-set-up");
    expect(said(page, "computer-use")).not.toContain(W.noBots);
    const state = answered([]);
    await page.set(state);
    expect(computerUseGone(state, MAC_APP)).toBe(false);
    expect(said(page, "computer-use")).toContain(`${W.bots("this Mac")}${W.noBots}`);
    expect(said(page, "computer-use-setup-try")).toContain(W.makeBotFirst);
    expect(page.find("computer-use-setup-bots")).toEqual([]);
  });
});

describe("#4657: Try it and what that chat already allows", () => {
  afterEach(() => vi.unstubAllGlobals());

  const chat = (id: string, more: Partial<Task> = {}) =>
    ({ key: id, botId: "june", title: id, ...more }) as Task;
  /** The line of Try it for June, whose chats are these. */
  const line = async (june: Partial<Bot>, tasks: Task[]) => {
    const state = {
      ...stateOf([bot("june", "June", { canUseMac: false, macLevel: "control", ...june })]),
      tasksByBot: { june: tasks },
    };
    const page = await mount(state, macOf([{ recording: false }]));
    await page.press("computer-use-set-up");
    return page.text(page.find("computer-use-setup-try")[0]!);
  };
  const main = chat("main", { isMain: true });
  const allowed = chat("main", { isMain: true, mayUseMac: true });
  const ASKS =
    "Opens June’s main chat with an example. June asks before it uses this Mac. Nothing is sent until you press Send.";

  it("#4657: a chat with its own yes says the bot may already use this Mac there", async () => {
    expect(await line({}, [allowed])).toContain(
      "Opens June’s main chat with an example. June may already use this Mac in that chat. Nothing is sent until you press Send.",
    );
  });

  it("#4657: a View only bot may already see it there", async () => {
    expect(await line({ macLevel: "view" }, [allowed])).toContain(
      "Opens June’s main chat with an example. June may already see this Mac in that chat. Nothing is sent until you press Send.",
    );
  });

  it("#4657: a chat with none, another chat's yes, or an engine that says nothing of it: the bot asks", async () => {
    expect(await line({}, [main])).toContain(ASKS);
    expect(await line({ macLevel: "view" }, [main])).toContain(ASKS);
    expect(await line({}, [chat("other", { mayUseMac: true }), main])).toContain(ASKS);
    expect(await line({}, [])).toContain(ASKS);
  });

  it("#4657: a bot that goes ahead everywhere has no such sentence, whatever its chat has", async () => {
    for (const tasks of [[main], [allowed]])
      for (const macLevel of ["control", "view"] as const)
        expect(await line({ canUseMac: true, macLevel }, tasks)).toContain(
          "Opens June’s main chat with an example. Nothing is sent until you press Send.",
        );
  });
});

describe("#6671: the setup card's last step says where a bot already goes ahead", () => {
  afterEach(() => vi.unstubAllGlobals());
  const FINCH = bot("finch", "Finch", { canUseMac: false });
  const LARK = bot("lark", "Lark", { canUseMac: false });
  const task = (key: string, botId: string, more: Partial<Task> = { mayUseMac: true }) =>
    ({ key, botId, title: key, ...more }) as Task;
  /** What the step says above its bots. */
  async function step(
    tasks: Task[],
    { bots = [FINCH, LARK], ...more }: { bots?: Bot[]; macTaskAccess?: boolean } = {},
  ) {
    const state = (next: Task[], now = bots): ClawtrateState => ({
      ...stateOf(now, OWNER, more),
      tasksByBot: Object.fromEntries(
        now.map(({ id }) => [id, next.filter((each) => each.botId === id)]),
      ),
    });
    const page = await mount(state(tasks), macOf([{ recording: false, accessibility: true }]));
    await page.press("computer-use-set-up");
    return {
      says: () => page.text(page.find("computer-use-setup-bots")[0]!),
      now: (next: Task[], bots?: Bot[]) => page.set(state(next, bots)),
    };
  }
  const EVERY = "Bots ask before they use this Mac, unless you turn one on here.";

  it("#6671: names how many tasks go ahead, over every bot, and where to review or remove them", async () => {
    const plain = task("Plan", "lark", {});
    const card = await step([task("Invoice", "finch"), plain]);
    expect(card.says()).toContain(
      "Bots with their switch off ask in each run, except in 1 task you allowed. Turn a bot on for all its tasks, or close this to review or remove the exceptions under “Tasks allowed without asking”.",
    );
    expect(card.says()).toContain("FinchAsks, except in 1 task");
    expect(card.says()).toContain(`Lark${W.asks}`);
    expect(card.says()).not.toContain(EVERY);
    await card.now([task("Invoice", "finch"), task("Plan", "lark")]);
    expect(card.says()).toContain("except in 2 tasks you allowed.");
    // On everywhere, a bot has no exception. The last one gone, every bot asks.
    await card.now([task("Invoice", "finch"), plain], [{ ...FINCH, canUseMac: true }, LARK]);
    expect(card.says()).toContain(EVERY);
    await card.now([plain]);
    expect(card.says()).toContain(EVERY);
  });

  it("#6671: with one bot's task allowed and another bot on, the step speaks only of bots with their switch off", async () => {
    const on = { ...LARK, canUseMac: true };
    const card = await step([task("Invoice", "finch")], { bots: [FINCH, on] });
    const says = "Bots with their switch off ask in each run, except in 1 task you allowed.";
    expect(card.says()).toContain(says);
    expect(card.says()).toContain("FinchAsks, except in 1 task");
    expect(card.says()).toContain(`Lark${W.allowed}`);
    // A task of the bot that is on is no exception: it goes ahead everywhere.
    await card.now([task("Invoice", "finch"), task("Plan", "lark")]);
    expect(card.says()).toContain(says);
  });

  it("#6671: an engine that can't end one task's access isn't said to, and one that says nothing of tasks isn't said to ask everywhere", async () => {
    const card = await step([task("Invoice", "finch")], { macTaskAccess: false });
    expect(card.says()).toContain("or close this to review the exceptions under");
    await card.now([]);
    expect(card.says()).toContain(
      "Bots ask before they use this Mac, unless you allowed the task or turn one on here.",
    );
  });
});

describe("#6463: Settings › Computer use says where a task still has access", () => {
  const task = (id: string, more: Partial<Task> = {}) =>
    ({ key: id, botId: "june", title: id, ...more }) as Task;
  const NOTE = task("Note", { mayUseMac: true });
  const TRIP = task("Trip", { mayUseMac: true });
  const PLAN = task("Plan");
  /** June asks, and Pip doesn't. */
  const withTasks = (
    tasks: Task[],
    more: Partial<ClawtrateState["connection"]> = {},
    june: Partial<Bot> = {},
  ): ClawtrateState => ({
    ...stateOf([PIP, { ...JUNE, ...june }], more === ADDED ? MANAGER : OWNER, more),
    tasksByBot: { june: tasks, pip: [task("Mail", { botId: "pip", mayUseMac: true })] },
  });
  const page = (state: ClawtrateState, invoke?: ClawtrateBridge["invoke"]) =>
    mount(state, macOf([{ recording: true, accessibility: true }]), invoke && { invoke });
  type Page = Awaited<ReturnType<typeof page>>;
  const line = (shown: Page) => shown.text(shown.find("computer-use")[0]!);
  const remove = (shown: Page, key: string) =>
    (
      shown.find(`computer-use-task-${key}`)[0] as unknown as {
        findAll(test: (node: Node & { type: unknown }) => boolean): Node[];
      }
    ).findAll((node) => node.type === "button");

  it.each([
    ["this Mac", {}],
    ["studio", ADDED],
  ])(
    "#6463: on %s each task allowed without asking is listed, and its bot no longer says it asks every time",
    async (mac, more) => {
      const shown = await page(withTasks([NOTE, PLAN, TRIP], more));
      const text = line(shown);
      expect(text).toContain("Asks, except in 2 tasks");
      expect(text).not.toContain(W.asks);
      expect(text).toContain(W.tasks);
      expect(shown.text(shown.find("computer-use-tasks")[0]!)).toBe(
        [NOTE, TRIP].map(({ title }) => `${title}June may use ${mac} in this task.Remove`).join(""),
      );
      expect(line(await page(withTasks([NOTE], more)))).toContain("Asks, except in 1 task");
    },
  );

  it("#6463: Remove ends that one task's access and writes nothing else", async () => {
    const shown = await page(withTasks([NOTE, TRIP]));
    await act(async () => {
      (remove(shown, "Trip")[0]!.props.onClick as () => void)();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(shown.calls).toEqual([
      {
        type: "endTaskMac",
        key: "Trip",
        stamp: { gatewayId: "engine-1", target: initialState.connection.target },
      },
    ]);
    // The engine's answer is what the page goes by.
    await shown.set(withTasks([NOTE]));
    expect(shown.find("computer-use-task-Trip")).toEqual([]);
    expect(line(shown)).toContain("Asks, except in 1 task");
    await shown.set(withTasks([PLAN]));
    expect(shown.find("computer-use-tasks")).toEqual([]);
    expect(line(shown)).toContain(W.asks);
  });

  it("#6463: access that couldn't be removed stays listed and says so", async () => {
    const shown = await page(withTasks([NOTE]), (() =>
      Promise.reject(new Error("refused"))) as ClawtrateBridge["invoke"]);
    await act(async () => {
      (remove(shown, "Note")[0]!.props.onClick as () => void)();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(shown.text(shown.find("computer-use-task-Note")[0]!)).toBe(`Note${W.failed}Remove`);
  });

  it("#6463: a View only bot's task may see the Mac, and one allowed everywhere has no exception", async () => {
    expect(line(await page(withTasks([NOTE], {}, { macLevel: "view" })))).toContain(
      "June may see this Mac in this task.",
    );
    const everywhere = await page(withTasks([NOTE], {}, { canUseMac: true }));
    expect(everywhere.find("computer-use-tasks")).toEqual([]);
  });

  it("#6608: a settled task with access is listed after the open ones and counted, with Remove alone", async () => {
    const settledMac = [{ key: "Old", title: "Note", createdAt: 1_000 }];
    const shown = await page(withTasks([NOTE], {}, { settledMac }));
    expect(line(shown)).toContain("Asks, except in 2 tasks");
    expect(shown.text(shown.find("computer-use-task-Old")[0]!)).toContain(
      "June may use this Mac in this settled task, started ",
    );
    expect(remove(shown, "Old").map((each) => shown.text(each))).toEqual([W.remove]);
    await act(async () => {
      (remove(shown, "Old")[0]!.props.onClick as () => void)();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(shown.calls).toMatchObject([{ type: "endTaskMac", key: "Old" }]);
    // Alone it is still found, and gone once its bot is allowed everywhere.
    const only = await page(withTasks([PLAN], {}, { settledMac }));
    expect(shown.text(only.find("computer-use-tasks")[0]!)).toBe(
      "NoteJune may use this Mac in this settled task.Remove",
    );
    const everywhere = await page(withTasks([], {}, { settledMac, canUseMac: true }));
    expect(everywhere.find("computer-use-tasks")).toEqual([]);
  });

  it("#6463: an engine that can't end one task's access is shown with what it says and no Remove", async () => {
    const shown = await page(withTasks([NOTE], { macTaskAccess: false }));
    expect(shown.text(shown.find("computer-use-tasks")[0]!)).toBe(
      "NoteJune may use this Mac in this task.",
    );
    expect(line(shown)).toContain(W.tasksOlder("this Mac"));
    // One that says nothing of any task is never said to ask every time.
    const silent = line(await page(withTasks([PLAN], { macTaskAccess: false })));
    expect(silent).toContain(W.asksUntold);
    expect(silent).not.toContain(W.asks);
  });

  it("#6463: a device that may not change Mac access isn't told that a bot asks every time", () => {
    const html = draw(stateOf([JUNE], ["read", "operate"], { computer: "studio" }));
    expect(html).toContain(W.asksUntold);
    expect(html).not.toContain(W.asks);
  });
});

describe("#6661: Settings › Computer use tells tasks of one title apart", () => {
  // The days it says are read against today.
  beforeEach(() => void vi.useFakeTimers({ now: AT + 3_600_000, toFake: ["Date"] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const FINCH = bot("finch", "Finch", { canUseMac: false });
  const LARK = bot("lark", "Lark", { canUseMac: false });
  const AT = new Date(2026, 11, 28, 2, 10, 4).getTime();
  const task = (key: string, botId: string, more: Partial<Task> = {}) =>
    ({ key, botId, title: "Check my screen", mayUseMac: true, createdAt: AT, ...more }) as Task;
  type Row = { type: unknown; findAll(test: (node: Row) => boolean): Row[] } & Node;
  async function rows(tasks: Task[], bots = [FINCH, LARK], more: Parameters<typeof mount>[2] = {}) {
    const state = (next: Task[]): ClawtrateState => ({
      ...stateOf(bots),
      tasksByBot: Object.fromEntries(
        bots.map(({ id }) => [id, next.filter((each) => each.botId === id)]),
      ),
    });
    const page = await mount(state(tasks), macOf([{ recording: true, accessibility: true }]), {
      openTask: () => {},
      ...more,
    });
    const row = (key: string) => page.find(`computer-use-task-${key}`)[0] as unknown as Row;
    const buttons = (key: string) => row(key).findAll((node) => node.type === "button");
    return {
      ...page,
      buttons,
      says: (key: string) => page.text(row(key)).replaceAll("\u202f", " "),
      names: (key: string) =>
        buttons(key).map((each) => String(each.props["aria-label"]).replaceAll("\u202f", " ")),
      now: (next: Task[]) => page.set(state(next)),
    };
  }

  it("#6661: the Main chats of two bots have Remove buttons that each name the bot, and nothing more", async () => {
    const main = { isMain: true, title: "Hello" };
    const page = await rows([task("f", "finch", main), task("l", "lark", main)]);
    expect(page.names("f")).toEqual(["Remove access from Main, Finch"]);
    expect(page.names("l")).toEqual(["Remove access from Main, Lark"]);
    expect(page.says("f")).toBe("MainFinch may use this Mac in this task.Remove");
  });

  it("#6661: two tasks of one bot say when each started, in the row and in its buttons, whatever their order", async () => {
    const early = task("a", "finch");
    const late = task("b", "finch", { createdAt: AT + 3_600_000 });
    const page = await rows([early, late, task("c", "finch", { title: "Water the plants" })]);
    const check = () => {
      expect(page.says("a")).toBe(
        "Check my screenFinch may use this Mac in this task, started Dec 28, 2:10 AM.Open taskRemove",
      );
      expect(page.names("b")).toEqual([
        "Open task Check my screen, Finch, started Dec 28, 3:10 AM",
        "Remove access from Check my screen, Finch, started Dec 28, 3:10 AM",
      ]);
    };
    check();
    // One whose title is its own is as it was.
    expect(page.says("c")).toBe("Water the plantsFinch may use this Mac in this task.Remove");
    await page.now([late, early]);
    check();
    // Once one is gone the other's title says enough.
    await page.now([late]);
    expect(page.says("b")).toBe("Check my screenFinch may use this Mac in this task.Remove");
  });

  it("#6661: started in one minute they say the second, and in one second, or with no time, a number that their order doesn't change", async () => {
    const page = await rows([
      task("a", "finch"),
      task("b", "finch", { createdAt: AT + 5_000 }),
      task("c", "finch", { createdAt: AT + 5_001 }),
    ]);
    const apart = (key: string) => page.names(key)[1]!.split("Finch, ")[1];
    const said = () => ["a", "b", "c"].map(apart);
    const told = [
      "started Dec 28, 2:10:04 AM",
      "started Dec 28, 2:10:09 AM, 1 of 2",
      "started Dec 28, 2:10:09 AM, 2 of 2",
    ];
    expect(said()).toEqual(told);
    await page.now([
      task("c", "finch", { createdAt: AT + 5_001 }),
      task("b", "finch", { createdAt: AT + 5_000 }),
      task("a", "finch"),
    ]);
    expect(said()).toEqual(told);
    const untold = ["b", "a"].map((key) => {
      const { createdAt: _, ...rest } = task(key, "finch");
      return rest as Task;
    });
    await page.now(untold);
    expect(["a", "b"].map(apart)).toEqual(["1 of 2", "2 of 2"]);
  });

  it("#6661: two bots of one name are told apart the same way", async () => {
    const main = { isMain: true };
    const page = await rows(
      [task("f", "finch", main), task("l", "lark", { ...main, createdAt: AT + 60_000 })],
      [FINCH, { ...LARK, name: "Finch" }],
    );
    expect(page.names("f")[1]).toBe("Remove access from Main, Finch, started Dec 28, 2:10 AM");
    expect(page.names("l")[1]).toBe("Remove access from Main, Finch, started Dec 28, 2:11 AM");
  });

  it("#6661: Open task opens that chat and changes nothing, and a Remove that failed still says which", async () => {
    const opened: string[][] = [];
    const tasks = [task("a", "finch"), task("b", "finch", { createdAt: AT + 60_000 })];
    const page = await rows(tasks, undefined, {
      openTask: (botId, key) => opened.push([botId, key]),
      invoke: (() => Promise.reject(new Error("refused"))) as ClawtrateBridge["invoke"],
    });
    const press = (at: number) =>
      act(async () => {
        (page.buttons("b")[at]!.props.onClick as () => void)();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    await press(0);
    expect(opened).toEqual([["finch", "b"]]);
    expect(page.calls).toEqual([]);
    await press(1);
    expect(page.says("b")).toBe(
      `Check my screen${W.failed} Started Dec 28, 2:11 AM.Open taskRemove`,
    );
    expect(page.says("a")).not.toContain(W.failed);
  });
});

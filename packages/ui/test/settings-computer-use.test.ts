// Settings › Computer use: the bots that may use the engine's Mac, each with the switch its own
// settings have and the same write; who may change them; and nothing read from macOS. Every name
// is made up.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type MacPermission,
  type MacPermissions,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  ComputerUsePage,
  computerUseGone,
  computerUseShown,
  computerUseWords as W,
} from "../src/settings/ComputerUsePage.tsx";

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
    expect(computerUseGone(stateOf([PIP, OTTO]))).toBe(false);
    expect(computerUseGone(stateOf([OTTO]))).toBe(true);
    // Its bots aren't here yet, or it doesn't answer: nothing is known.
    expect(computerUseGone(stateOf([]))).toBe(false);
    expect(computerUseGone(stateOf([OTTO], OWNER, { status: "connecting" }))).toBe(false);
  });

  it("#4657: is listed only where the engine lets its bots use its Mac", () => {
    expect(computerUseShown(stateOf([PIP, OTTO]))).toBe(true);
    expect(computerUseShown(stateOf([OTTO]))).toBe(false);
    expect(computerUseShown({ ...stateOf([PIP]), connection: initialState.connection })).toBe(
      false,
    );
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

/** The page drawn as in a window, its reads answered; `focus` brings the window back. */
async function mount(state: ClawtrateState, mac: ReturnType<typeof macOf>) {
  const listeners = new Set<() => void>();
  vi.stubGlobal("document", { getElementById: () => ({}) });
  vi.stubGlobal("window", {
    addEventListener: (kind: string, listener: () => void) =>
      kind === "focus" && listeners.add(listener),
    removeEventListener: (_kind: string, listener: () => void) => listeners.delete(listener),
  });
  const bridge = { ...bridgeOf(state), macPermissions: mac.macPermissions } as ClawtrateBridge;
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(ComputerUsePage, { announce: () => {} }),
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
    focus: () =>
      act(async () => {
        for (const listener of listeners) listener();
        await Promise.resolve();
      }),
  };
}

describe("#4657: Settings › Computer use's Mac permissions", () => {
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

  it("#4657: one the app can't tell shows no state, never Off, and an empty answer shows no group", async () => {
    const one = await mount(stateOf([PIP]), macOf([{ recording: true }]));
    expect(one.text(one.find("computer-use-accessibility")[0]!)).toBe(
      `${W.accessibility}${W.accessibilityLine}`,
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
    expect(page.find("computer-use-permissions")).toEqual([]);
    vi.unstubAllGlobals();
  });
});

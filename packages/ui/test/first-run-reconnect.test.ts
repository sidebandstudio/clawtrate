// The first-run page's sign-in by code on another computer, mounted, when the connection to the
// engine ends after a start went and before its answer came: the engine's client then refuses the
// call as unconfirmed (its `OutcomeUnknownError`), and the start may still run there. Synthetic rows
// and answers stand in for the engine; they claim nothing about how often a connection drops.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSignInStart, ClawtrateBridge, EngineAgent, GatewayStamp } from "@clawtrate/core";
import { OutcomeUnknownError } from "../../engine-client/src/errors.ts";
import { NOT_CONNECTED } from "../../engine-client/src/requests.ts";
import { FIRST_RUN_WORDS as W } from "../src/setup/first-run-words.ts";

type Instance = {
  props: Record<string, unknown>;
  children: unknown[];
  findAll(test: (node: Instance) => boolean): Instance[];
  findAllByType(type: string): Instance[];
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ children }: { children: React.ReactNode }) =>
      react.createElement("dialog", null, children),
  };
});
vi.mock("../src/setup/Welcome.tsx", () => ({ Welcome: () => null }));
vi.mock("../src/AgentLogo.tsx", () => ({ AgentLogo: () => null }));
vi.mock("../src/Avatar.tsx", () => ({ Creature: () => null }));
vi.mock("../src/copied.tsx", () => ({ useCopied: () => ({}), CopyFace: () => null }));
vi.mock("../src/CommandText.tsx", async () => {
  const react = await import("react");
  return { CommandText: () => react.createElement("span") };
});
/** Pages the sign-in opened. */
let opened: string[] = [];
vi.stubGlobal("window", { open: (url: string) => void opened.push(url) });
vi.stubGlobal("document", { activeElement: null });
const { FirstRun } = await import("../src/setup/FirstRun.tsx");

const ENGINE_A = {
  engine: "made-up-engine-a#1",
  stamp: { gatewayId: "made-up-engine-a", target: 1 },
};
const ENGINE_B = {
  engine: "made-up-engine-b#2",
  stamp: { gatewayId: "made-up-engine-b", target: 2 },
};
type Engine = { engine: string; stamp: GatewayStamp };

/** How the engine's client refuses a call that went before a drop, as each host hands it over. */
const UNCONFIRMED = {
  // In the same process, the error itself.
  whole: () => new OutcomeUnknownError(),
  // Over the desktop's IPC: Electron's words, then the error's name and its words.
  ipc: () =>
    new Error(
      `Error invoking remote method 'clawtrate:command': ${String(new OutcomeUnknownError())}`,
    ),
  // Over the web host's socket: its words alone.
  web: () => new Error(new OutcomeUnknownError().message),
};

const row = (change: Partial<EngineAgent> = {}): EngineAgent => ({
  agent: "codex",
  state: "not-signed-in",
  canInstall: false,
  canSignIn: true,
  installCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
  lastSignInId: null,
  ...change,
});

type Sent = { type: string; agent?: string; away?: boolean; stamp?: GatewayStamp };

/**
 * The page, one row, on another computer (`away`) or here, on `on`. Each start waits until the test
 * answers or refuses it; every call is kept as it was sent.
 */
function mount(away: boolean, first: EngineAgent, on: Engine = ENGINE_A) {
  let hello = 1;
  let engine = on;
  let offline = false;
  let deviceId = "fixture-device";
  const listeners = new Set<() => void>();
  const state = () => ({
    engineAgents: [first],
    connection: {
      ...engine.stamp,
      deviceId,
      hello,
      engine: true,
      scopes: ["read", "operate", "manage"],
      status: offline ? "reconnecting" : "connected",
    },
  });
  let hold = false;
  const stops: { resolve(): void; reject(error: Error): void }[] = [];
  const starts: { resolve(answer: AgentSignInStart): void; reject(error: Error): void }[] = [];
  const sent: Sent[] = [];
  bridge = {
    getState: state,
    subscribe: (listener: (next: ReturnType<typeof state>) => void) => {
      const update = () => listener(state());
      listeners.add(update);
      return () => listeners.delete(update);
    },
    invoke: (command: Sent) => {
      sent.push(command);
      if (offline) return Promise.reject(new Error(NOT_CONNECTED));
      if (command.type === "stopAgentSignIn" && hold)
        return new Promise<void>((resolve, reject) => stops.push({ resolve, reject }));
      if (command.type === "signInAgent")
        return new Promise<AgentSignInStart>((resolve, reject) => starts.push({ resolve, reject }));
      return Promise.resolve(undefined);
    },
  } as unknown as ClawtrateBridge;
  const view = () =>
    createElement(FirstRun, {
      agents: [first],
      accounts: [],
      computer: "Fixture",
      away,
      hello,
      offline,
      engine: engine.engine,
      stamp: engine.stamp,
      onClose: () => {},
      onStart: () => {},
    } as never);
  let tree: Renderer | undefined;
  const buttonOf = (words: string) =>
    tree!.root.findAllByType("button").find((each) => each.children.includes(words));
  const update = async () => {
    await act(async () => {
      for (const notify of [...listeners]) notify();
      tree?.update(view());
    });
  };
  return {
    sent,
    listeners,
    holdStops() {
      hold = true;
    },
    async settleStop(index: number, error?: Error) {
      await act(async () => (error ? stops[index]!.reject(error) : stops[index]!.resolve()));
    },
    async drop() {
      offline = true;
      await update();
    },
    async open() {
      await act(() => {
        tree = create(view());
      });
    },
    async press(words: string) {
      const button = buttonOf(words);
      expect(button, words).toBeDefined();
      await act(() => (button!.props.onClick as () => void)());
    },
    disabled: (words: string) => buttonOf(words)?.props.disabled === true,
    async answer(index: number, answer: AgentSignInStart) {
      await act(async () => starts[index]!.resolve(answer));
    },
    async refuse(index: number, error: Error) {
      await act(async () => starts[index]!.reject(error));
    },
    /** A new hello: on the same engine, or on `to`. Waits for a stop's answer and what follows. */
    async reconnect(to?: Engine, device?: string) {
      hello += 1;
      offline = false;
      if (to !== undefined) engine = to;
      if (device !== undefined) deviceId = device;
      await update();
    },
    /** The code shown, if any (`CommandText` stands in empty here). */
    codeShown() {
      const [code] = tree!.root.findAll((node) => typeof node.props.command === "string");
      return code === undefined ? null : String(code.props.command);
    },
    seen() {
      const buttons = tree!.root.findAllByType("button").map((each) => each.children.join(""));
      const titles = tree!.root
        .findAllByProps({ className: "fr-title" })
        .map((each) => each.children.join(""));
      return {
        failed: titles.includes(W.signInDidnt),
        retry: buttons.includes(away ? W.tryAgain : W.signIn),
      };
    },
    async leave() {
      await act(() => tree!.unmount());
      tree = undefined;
      await act(async () => {});
    },
  };
}
type Page = ReturnType<typeof mount>;
const pages: Page[] = [];
afterEach(async () => {
  for (const page of pages.splice(0)) await page.leave().catch(() => {});
  opened = [];
});
async function mounted(away: boolean, first: EngineAgent, on?: Engine) {
  const page = mount(away, first, on);
  pages.push(page);
  await page.open();
  return page;
}

const device = (code: string, id: string): AgentSignInStart => ({
  result: "started",
  id,
  way: "device",
  url: "https://example.invalid/device",
  code,
  expiresAt: Date.now() + 120_000,
});
const start = (stamp: GatewayStamp): Sent => ({
  type: "signInAgent",
  agent: "codex",
  away: true,
  stamp,
});
const stop = (stamp: GatewayStamp): Sent => ({
  type: "stopAgentSignIn",
  agent: "codex",
  away: true,
  stamp,
});

describe("a sign-in by code whose start a drop left unanswered", () => {
  const begin = start(ENGINE_A.stamp);
  const cancel = stop(ENGINE_A.stamp);
  async function lost() {
    const page = await mounted(true, row());
    await page.press(W.signIn);
    await page.drop();
    await page.refuse(0, UNCONFIRMED.ipc());
    return page;
  }

  for (const error of [new Error(NOT_CONNECTED), UNCONFIRMED.web()]) {
    it(`F-474: a second drop keeps the replacement waiting for a confirmed stop, ${error.message}`, async () => {
      const page = await lost();
      page.holdStops();
      await page.reconnect();
      await page.drop();
      await page.settleStop(0, error);
      expect(page.sent).toEqual([begin, cancel]);
      expect(page.disabled(W.signIn)).toBe(true);
      expect(page.codeShown()).toBeNull();
      await page.reconnect();
      expect(page.sent).toEqual([begin, cancel, cancel]);
      await page.settleStop(1);
      expect(page.sent).toEqual([begin, cancel, cancel, begin]);
      await page.answer(1, device("NEW", "replacement"));
      expect(page.codeShown()).toBe("NEW");
    });
  }

  it("F-474: a refused stop never authorizes a replacement, even on the next welcome", async () => {
    const page = await lost();
    page.holdStops();
    await page.reconnect();
    await page.settleStop(0, new Error("No sign-in of yours is running."));
    await page.reconnect();
    expect(page.sent).toEqual([begin, cancel]);
    expect(page.seen()).toEqual({ failed: true, retry: true });
  });

  it("F-474: a stop confirmed after the next drop waits until connected to replace the code", async () => {
    const page = await lost();
    page.holdStops();
    await page.reconnect();
    await page.drop();
    await page.settleStop(0);
    expect(page.sent).toEqual([begin, cancel]);
    await page.reconnect();
    expect(page.sent).toEqual([begin, cancel, begin]);
  });

  it("F-474: a different device on the same engine cannot stop or replace the lost start", async () => {
    const page = await lost();
    await page.reconnect(ENGINE_A, "other");
    expect(page.sent).toEqual([begin]);
  });

  it("F-474: switching engines while a stop waits leaves both rows alone", async () => {
    const page = await lost();
    page.holdStops();
    await page.reconnect();
    await page.reconnect(ENGINE_B);
    await page.settleStop(0);
    expect(page.sent).toEqual([begin, cancel]);
    expect(page.codeShown()).toBeNull();
  });

  it("F-474: leaving offline retries the rejected stop after the page is gone, without starting again", async () => {
    const page = await lost();
    await page.leave();
    expect(page.sent).toEqual([begin, cancel]);
    await page.reconnect();
    await page.reconnect();
    expect(page.sent).toEqual([begin, cancel, cancel]);
    expect(page.listeners.size).toBe(0);
  });

  it("F-474: reopening waits for cleanup before a fresh press starts one sign-in", async () => {
    const page = await lost();
    await page.leave();
    await page.open();
    page.holdStops();
    await page.reconnect();
    await page.press(W.signIn);
    expect(page.sent).toEqual([begin, cancel, cancel]);
    await page.settleStop(0);
    expect(page.sent).toEqual([begin, cancel, cancel, begin]);
    await page.answer(1, device("REOPENED", "new"));
    expect(page.codeShown()).toBe("REOPENED");
  });

  it("F-474: leaving during a stop that loses its reply still cleans up on the next welcome", async () => {
    const page = await lost();
    page.holdStops();
    await page.reconnect();
    await page.drop();
    await page.leave();
    await page.settleStop(0, UNCONFIRMED.whole());
    await page.reconnect();
    expect(page.sent).toEqual([begin, cancel, cancel]);
    await page.settleStop(1);
    expect(page.sent).toEqual([begin, cancel, cancel]);
  });

  for (const to of ["engine", "device"]) {
    it(`F-474: another ${to} never inherits the closed page's offline stop`, async () => {
      const page = await lost();
      await page.leave();
      if (to === "engine") await page.reconnect(ENGINE_B);
      else await page.reconnect(ENGINE_A, "other");
      expect(page.sent).toEqual([begin, cancel]);
      expect(page.listeners.size).toBe(0);
    });
  }

  for (const [how, error] of Object.entries(UNCONFIRMED)) {
    it(`waits, then the next welcome on that engine stops it there and starts one, whose code alone shows (${how})`, async () => {
      const page = await mounted(true, row());
      await page.press(W.signIn);
      await page.refuse(0, error());
      // Not an end: no failure, no Try again, and Sign in waits for the connection.
      expect(page.seen()).toEqual({ failed: false, retry: false });
      expect(page.disabled(W.signIn)).toBe(true);
      expect(page.codeShown()).toBe(null);
      expect(page.sent).toEqual([start(ENGINE_A.stamp)]);
      await page.reconnect();
      // Stopped on the engine it was asked of before another starts, which the engine would refuse
      // while the first still ran.
      expect(page.sent).toEqual([
        start(ENGINE_A.stamp),
        stop(ENGINE_A.stamp),
        start(ENGINE_A.stamp),
      ]);
      await page.answer(1, device("MADE-UP-NEW", "attempt-2"));
      expect(page.codeShown()).toBe("MADE-UP-NEW");
      expect(page.seen()).toEqual({ failed: false, retry: false });
    });
  }

  it("Claude Code's: the new start opens no page until it is pressed", async () => {
    const page = await mounted(true, row({ agent: "claude" }));
    await page.press(W.signIn);
    await page.refuse(0, UNCONFIRMED.ipc());
    expect(page.disabled(W.openSignInPage)).toBe(true);
    await page.reconnect();
    const claude = (sent: Sent) => ({ ...sent, agent: "claude" });
    expect(page.sent).toEqual(
      [start(ENGINE_A.stamp), stop(ENGINE_A.stamp), start(ENGINE_A.stamp)].map(claude),
    );
    await page.answer(1, {
      result: "started",
      id: "attempt-2",
      way: "paste",
      url: "https://example.invalid/paste",
      expiresAt: Date.now() + 120_000,
    });
    expect(opened).toEqual([]);
    await page.press(W.openSignInPage);
    expect(opened).toEqual(["https://example.invalid/paste"]);
  });

  it("a new start refused for good after the welcome offers Try again, which starts one on that engine", async () => {
    const page = await mounted(true, row());
    await page.press(W.signIn);
    await page.refuse(0, UNCONFIRMED.whole());
    await page.reconnect();
    await page.refuse(1, new Error("Error invoking remote method 'clawtrate:command': Error: no"));
    expect(page.seen()).toEqual({ failed: true, retry: true });
    await page.press(W.tryAgain);
    await page.answer(2, device("MADE-UP-RETRY", "attempt-3"));
    expect(page.codeShown()).toBe("MADE-UP-RETRY");
    expect(page.sent).toEqual([
      start(ENGINE_A.stamp),
      stop(ENGINE_A.stamp),
      start(ENGINE_A.stamp),
      start(ENGINE_A.stamp),
    ]);
  });

  it("another engine taking its place stops nothing there and starts nothing until pressed", async () => {
    const page = await mounted(true, row());
    await page.press(W.signIn);
    await page.refuse(0, UNCONFIRMED.whole());
    await page.reconnect(ENGINE_B);
    expect(page.sent).toEqual([start(ENGINE_A.stamp)]);
    expect(page.disabled(W.signIn)).toBe(false);
    await page.press(W.signIn);
    expect(page.sent).toEqual([start(ENGINE_A.stamp), start(ENGINE_B.stamp)]);
    await page.answer(1, device("MADE-UP-B", "attempt-b"));
    expect(page.codeShown()).toBe("MADE-UP-B");
  });

  it("leaving the step stops it on its engine once, and nothing starts after", async () => {
    const page = mount(true, row());
    await page.open();
    await page.press(W.signIn);
    await page.refuse(0, UNCONFIRMED.web());
    await page.leave();
    expect(page.sent).toEqual([start(ENGINE_A.stamp), stop(ENGINE_A.stamp)]);
  });
});

describe("a start the engine's client settled", () => {
  const settled = {
    // The engine answered: a refusal in its own words.
    refused: new Error(
      "Error invoking remote method 'clawtrate:command': EngineRefusal: That sign-in isn't yours.",
    ),
    // Never sent: the press came while the connection was down.
    "not sent": new Error(NOT_CONNECTED),
  };
  for (const [how, error] of Object.entries(settled)) {
    it(`ends there with Try again, and the next welcome starts nothing (${how})`, async () => {
      const page = await mounted(true, row());
      await page.press(W.signIn);
      await page.refuse(0, error);
      expect(page.seen()).toEqual({ failed: true, retry: true });
      await page.reconnect();
      expect(page.sent).toEqual([start(ENGINE_A.stamp)]);
      expect(page.seen()).toEqual({ failed: true, retry: true });
    });
  }
});

describe("a sign-in here whose start a drop left unanswered", () => {
  it("ends as before, with Sign in, and the next welcome starts nothing", async () => {
    const page = await mounted(false, row());
    await page.press(W.signIn);
    await page.refuse(0, UNCONFIRMED.ipc());
    expect(page.seen()).toEqual({ failed: true, retry: true });
    await page.reconnect();
    expect(page.sent).toEqual([{ type: "signInAgent", agent: "codex", stamp: ENGINE_A.stamp }]);
  });
});

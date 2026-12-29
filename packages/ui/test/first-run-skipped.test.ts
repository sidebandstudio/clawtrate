// Skip for now while a sign-in on this computer waits (#6650): the real window, over a stand-in
// engine that holds each sign-in open until the test ends it. Home keeps which program it is for,
// Resume and Cancel, and only the presses made here reach the engine. Rows and marks are invented.
import {
  initialState,
  type AgentSignInStart,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineAgent,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { FIRST_RUN_WORDS as W } from "../src/setup/first-run-words.ts";
import { Shell } from "../src/Shell.tsx";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();
// The composer is drawn into an element of its own.
beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  Object.assign(globalThis.document, { createElement: element });
});

const CLAUDE = "Claude Code";
const row = (change: Partial<EngineAgent> = {}): EngineAgent => ({
  ...{ agent: "claude", state: "not-signed-in", canInstall: true, canSignIn: true },
  ...{ installCommand: null, installing: false, installUnfinished: false, signingIn: false },
  ...{ lastSignIn: null, lastSignInId: null },
  ...change,
});

type Tree = ReturnType<typeof create>;
let open: Tree | undefined;
afterEach(async () => {
  await act(async () => open?.unmount());
  open = undefined;
});

/** The window on a first run. `holdStart`: a start is answered only when the test says. */
async function firstRun({
  given = row(),
  holdStart = false,
  scopes = ["read", "operate", "manage", "owner"],
  kind = "web",
}: { given?: EngineAgent; holdStart?: boolean; scopes?: string[]; kind?: string } = {}) {
  let state: ClawtrateState = {
    ...initialState,
    engineAgents: [given],
    connection: {
      ...initialState.connection,
      ...{ status: "connected", gatewayUrl: "ws://localhost/ws", gatewayId: "e1", target: 1 },
      ...{ connectedAt: 9, canOperate: true, canManage: true, engine: true, computer: "this Mac" },
      scopes,
    },
    discovery: { ...initialState.discovery, status: "ready", partial: false },
  } as ClawtrateState;
  const listeners = new Set<(state: ClawtrateState) => void>();
  const calls: BridgeCommand[] = [];
  const answers: (() => void)[] = [];
  let others = 0;
  let running: string | undefined;
  let stops: "ends" | "lost" | "held" = "ends";
  const heldStops: (() => void)[] = [];
  const now = () => state.engineAgents![0]!;
  const set = (next: Partial<ClawtrateState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener(state);
    open?.update(draw());
  };
  const give = (change: Partial<EngineAgent>) => set({ engineAgents: [{ ...now(), ...change }] });
  /** What the window isn't told yet, while it hears nothing. */
  let unheard: Partial<EngineAgent> | undefined;
  const tell = (change: Partial<EngineAgent>) => {
    if (unheard) unheard = { ...unheard, ...change };
    else give(change);
  };
  /** The engine says which one runs, and so takes a mark. */
  const names = given.signingInId !== undefined;
  const begin = (attempt = `engine-${++others}`): AgentSignInStart => {
    running = attempt;
    tell({ signingIn: true, ...(names && { signingInId: running }) });
    return { result: "started", id: running };
  };
  const end = () => {
    tell({
      ...{ signingIn: false, ...(names && { signingInId: null }) },
      ...{ lastSignIn: "not-finished", lastSignInId: running! },
    });
    running = undefined;
  };
  const invoke = async (command: BridgeCommand): Promise<unknown> => {
    if (command.type === "signInAgent") {
      calls.push(command);
      if (holdStart)
        return new Promise((resolve) => answers.push(() => resolve(begin(command.attempt))));
      return begin(command.attempt);
    }
    if (command.type === "stopAgentSignIn") {
      calls.push(command);
      if (stops === "lost") throw new Error("The engine didn't answer.");
      if (stops === "held") await new Promise<void>((resolve) => heldStops.push(resolve));
      if (running !== undefined && (command.attempt ?? running) === running) end();
      return undefined;
    }
    return new Promise(() => {});
  };
  const bridge = {
    ...{ send: async () => {}, invoke, getState: () => state },
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    info: { kind, readOnly: false },
  } as unknown as ClawtrateBridge;
  const draw = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Shell, {
        ...{ state, info: { kind, readOnly: false }, theme: "dark", bubbles: "on" },
        ...{ onTheme: () => {}, onBubbles: () => {}, onOpenSettings: () => {} },
      } as never),
    });
  await act(async () => {
    // Only home's place for sign-ins needs an element: what goes there waits for it.
    open = create(draw(), {
      createNodeMock: ({ props }: { props: { className?: string } }) =>
        props.className === "fr-home" ? {} : null,
    });
  });
  const buttons = (words: string) =>
    open!.root.findAll((node) => node.type === "button" && textOf(node) === words);
  return {
    calls: () => calls.map((call) => call.type),
    /** The sign-in each start and stop named. */
    named: () => calls.map((call) => ("attempt" in call ? call.attempt : undefined)),
    /** The button itself: another one once it was put in anew. */
    button: (words: string) => buttons(words)[0],
    buttons: (words: string) => buttons(words).length,
    press: async (words: string) => {
      expect(buttons(words), words).toHaveLength(1);
      await act(async () => (buttons(words)[0]!.props.onClick as () => void)());
    },
    page: () => open!.root.findAll((node) => node.props["data-testid"] === "first-run").length > 0,
    /** What home says of sign-ins, line by line. */
    home: () =>
      open!.root
        .findAll((node) => node.props["data-testid"] === "home-sign-in" && node.type === "div")
        .map((node) => textOf(node.findAll((each) => each.props.role === "status")[0]!)),
    /** Every element's words, one per line. */
    text: () =>
      open!.root
        .findAll((node) => typeof node.type === "string")
        .map(textOf)
        .join("\n"),
    give: (change: Partial<EngineAgent>) => act(async () => give(change)),
    set: (next: Partial<ClawtrateState>) => act(async () => set(next)),
    connection: () => state.connection,
    answerStart: () => act(async () => answers.shift()!()),
    /** The one that runs ends by itself. */
    end: () => act(async () => end()),
    /** From now the window hears nothing of the engine's rows, or hears it all again. */
    hears: (yes: boolean) =>
      act(async () => {
        const missed = unheard ?? {};
        unheard = yes ? undefined : {};
        if (yes) give(missed);
      }),
    /** Another window starts one. */
    begin: () => act(async () => void begin()),
    running: () => running,
    /** Another window stops the one that runs and starts its own. */
    replace: () =>
      act(async () => {
        end();
        begin();
      }),
    disabled: (words: string) => buttons(words)[0]!.props.disabled === true,
    /** From now, a stop is held until `answerStop`, gets no answer, or is done at once. */
    stops: (how: typeof stops) => void (stops = how),
    answerStop: () => act(async () => heldStops.shift()!()),
  };
}

describe("Skip for now while a sign-in here waits", () => {
  it("#6650: home names the program, and Resume goes back to the same attempt", async () => {
    const window = await firstRun();
    await window.press(W.signIn);
    await window.press(W.skip);
    expect(window.page()).toBe(false);
    expect(window.text()).toContain("Set up your first bot");
    expect(window.home()).toEqual([W.waitingFor(CLAUDE)]);
    expect(window.buttons(W.cancel)).toBe(1);
    expect(window.buttons("Get started")).toBe(0);
    await window.press(W.resume);
    expect(window.page()).toBe(true);
    expect(window.home()).toEqual([]);
    expect(window.text()).toContain(W.waitingFor(CLAUDE));
    expect(window.buttons(W.signIn)).toBe(0);
    expect(window.calls()).toEqual(["signInAgent"]);
  });

  it("#6650: Cancel on home ends that attempt and says so, there and on the page; a retry starts one more", async () => {
    const window = await firstRun();
    await window.press(W.signIn);
    await window.press(W.skip);
    await window.press(W.resume);
    await window.press(W.skip);
    await window.press(W.cancel);
    expect(window.home()).toEqual(["You cancelled Claude Code's sign-in."]);
    expect(window.buttons(W.cancel)).toBe(0);
    expect(window.running()).toBeUndefined();
    expect(window.calls()).toEqual(["signInAgent", "stopAgentSignIn"]);
    await window.press("Get started");
    expect(window.text()).toContain("You cancelled it.");
    await window.press(W.signIn);
    expect(window.text()).toContain(W.waitingFor(CLAUDE));
    expect(window.text()).not.toContain(W.youCancelledIt);
    expect(window.calls()).toEqual(["signInAgent", "stopAgentSignIn", "signInAgent"]);
    // One that ends by itself is not the person's Cancel.
    await window.give({
      ...{ signingIn: false },
      ...{ lastSignIn: "not-finished", lastSignInId: window.running()! },
    });
    expect(window.text()).toContain(W.signInDidnt);
    expect(window.text()).not.toContain(W.youCancelledIt);
    await window.press(W.skip);
    expect(window.home()).toEqual([]);
  });

  it("#6650: a sign-in finished while away clears the wait", async () => {
    const window = await firstRun();
    await window.press(W.signIn);
    await window.press(W.skip);
    await window.give({
      ...{ signingIn: false, state: "ready" },
      ...{ lastSignIn: "finished", lastSignInId: window.running()! },
    });
    expect(window.home()).toEqual([]);
    expect(window.buttons(W.cancel)).toBe(0);
    expect(window.buttons(W.resume)).toBe(0);
    expect(window.buttons("Get started")).toBe(1);
  });

  it("#6650: a start not answered yet waits on home too, and Resume starts no other", async () => {
    const window = await firstRun({ holdStart: true });
    await window.press(W.signIn);
    await window.press(W.skip);
    expect(window.home()).toEqual([W.waitingFor(CLAUDE)]);
    await window.press(W.resume);
    expect(window.buttons(W.signIn)).toBe(0);
    await window.press(W.skip);
    await window.answerStart();
    expect(window.home()).toEqual([W.waitingFor(CLAUDE)]);
    expect(window.calls()).toEqual(["signInAgent"]);
  });

  it("#6650: a Cancel the engine didn't confirm says so on home, where it can be pressed again, and never says cancelled", async () => {
    const window = await firstRun();
    await window.press(W.signIn);
    await window.press(W.skip);
    window.stops("held");
    await window.press(W.cancel);
    expect(window.home()).toEqual(["Stopping Claude Code's sign-in…"]);
    expect(window.disabled(W.cancel)).toBe(true);
    await window.answerStop();
    expect(window.home()).toEqual([W.youCancelled(CLAUDE)]);

    const other = await firstRun();
    await other.press(W.signIn);
    await other.press(W.skip);
    other.stops("lost");
    await other.press(W.cancel);
    expect(other.home()).toEqual(["Claude Code's sign-in may still be running."]);
    expect(other.disabled(W.cancel)).toBe(false);
    // Resume opens the page on it, with the same warning and no Sign in.
    await other.press(W.resume);
    expect(other.text()).toContain(W.stopUnconfirmed);
    expect(other.buttons(W.checkAgain)).toBe(1);
    expect(other.buttons(W.signIn)).toBe(0);
    await other.press(W.skip);
    other.stops("ends");
    await other.press(W.cancel);
    expect(other.home()).toEqual([W.youCancelled(CLAUDE)]);
    expect(other.calls()).toEqual(["signInAgent", "stopAgentSignIn", "stopAgentSignIn"]);
  });

  it("#6650: a sign-in another window started since is not said to be cancelled once it ends", async () => {
    const window = await firstRun();
    await window.press(W.signIn);
    await window.press(W.skip);
    await window.press(W.cancel);
    expect(window.home()).toEqual([W.youCancelled(CLAUDE)]);
    await window.give({ signingIn: true });
    expect(window.home()).toEqual([W.waitingFor(CLAUDE)]);
    await window.give({ signingIn: false, lastSignIn: "not-finished", lastSignInId: "theirs" });
    expect(window.home()).toEqual([]);
    await window.press("Get started");
    expect(window.text()).toContain(W.signInDidnt);
    expect(window.text()).not.toContain(W.youCancelledIt);
  });

  it("#6650: replaced by another window's, home shows the one that runs and Resume starts no other", async () => {
    const window = await firstRun();
    await window.press(W.signIn);
    await window.press(W.skip);
    await window.replace();
    expect(window.home()).toEqual([W.waitingFor(CLAUDE)]);
    await window.press(W.resume);
    expect(window.text()).toContain(W.waitingFor(CLAUDE));
    expect(window.buttons(W.signIn)).toBe(0);
    expect(window.calls()).toEqual(["signInAgent"]);
  });

  it("#6650: cancelled before its start is answered, home says so, also once that answer comes", async () => {
    const window = await firstRun({ holdStart: true });
    await window.press(W.signIn);
    await window.press(W.skip);
    await window.press(W.cancel);
    expect(window.home()).toEqual([W.youCancelled(CLAUDE)]);
    // The engine had started it after all: it ends under the mark its late answer gives.
    await window.answerStart();
    expect(window.home()).toEqual([W.waitingFor(CLAUDE)]);
    const id = window.running()!;
    await window.give({ signingIn: false, lastSignIn: "not-finished", lastSignInId: id });
    expect(window.home()).toEqual([W.youCancelled(CLAUDE)]);
    expect(window.calls()).toEqual(["signInAgent", "stopAgentSignIn"]);
  });

  it("#6650: an engine that started again meanwhile leaves nothing waiting on home", async () => {
    const window = await firstRun();
    await window.press(W.signIn);
    await window.press(W.skip);
    await window.set({
      connection: { ...window.connection(), hello: window.connection().hello + 1 },
      engineAgents: [row()],
    });
    expect(window.home()).toEqual([]);
    expect(window.buttons("Get started")).toBe(1);
  });

  it("#6650: another computer's home never shows this one's wait", async () => {
    const window = await firstRun();
    await window.press(W.signIn);
    await window.press(W.skip);
    await window.set({
      connection: { ...window.connection(), gatewayId: "e2", target: 2 },
      engineAgents: [row()],
    });
    expect(window.home()).toEqual([]);
    expect(window.calls()).toEqual(["signInAgent"]);
  });

  it("#6650: the window opened again during a sign-in shows it after Skip, and Resume opens on it", async () => {
    const window = await firstRun({
      given: row({ signingIn: true }),
      kind: "desktop",
    });
    // Where your bots live comes first here.
    await window.press(W.skip);
    expect(window.home()).toEqual([W.waitingFor(CLAUDE)]);
    await window.press(W.resume);
    expect(window.page()).toBe(true);
    expect(window.text()).toContain(W.waitingFor(CLAUDE));
    expect(window.calls()).toEqual([]);
  });

  it("#6650: with nothing waiting, home is as it was", async () => {
    const window = await firstRun();
    await window.press(W.skip);
    expect(window.home()).toEqual([]);
    expect(window.buttons("Get started")).toBe(1);
  });

  it("#6650: a sign-in from another computer goes by code and leaves no wait on home", async () => {
    const window = await firstRun({
      given: row({ signingIn: true }),
      scopes: ["read", "operate", "manage"],
    });
    await window.press(W.skip);
    expect(window.home()).toEqual([]);
    expect(window.buttons("Get started")).toBe(1);
  });
});

describe("Cancel on home, where the engine says which sign-in runs", () => {
  const named = () => firstRun({ given: row({ signingInId: null }) });

  it("#6650: ends the sign-in it shows, also another window's, says so, and is another button for each", async () => {
    const window = await named();
    await window.press(W.signIn);
    await window.press(W.skip);
    const first = window.button(W.cancel);
    await window.replace();
    const theirs = window.running();
    expect(window.home()).toEqual([W.waitingFor(CLAUDE)]);
    // A press begun on the first can't end this one.
    expect(window.button(W.cancel)).not.toBe(first);
    await window.press(W.cancel);
    expect(window.named()[1]).toBe(theirs);
    expect(window.running()).toBeUndefined();
    expect(window.home()).toEqual([W.youCancelled(CLAUDE)]);
  });

  it("#6650: leaves one another window started since alone, and never says that one was cancelled", async () => {
    const window = await named();
    await window.press(W.signIn);
    await window.press(W.skip);
    window.stops("held");
    await window.press(W.cancel);
    await window.replace();
    const theirs = window.running();
    // The engine has the Cancel only now.
    await window.answerStop();
    expect(window.running()).toBe(theirs);
    expect(window.home()).toEqual([W.waitingFor(CLAUDE)]);
    await window.end();
    expect(window.home()).toEqual([]);
    expect(window.buttons("Get started")).toBe(1);
    expect(window.calls()).toEqual(["signInAgent", "stopAgentSignIn"]);
  });

  it("#6650: pressed again after a lost answer, names the same sign-in, not one started since", async () => {
    const window = await named();
    await window.press(W.signIn);
    await window.press(W.skip);
    window.stops("lost");
    await window.press(W.cancel);
    expect(window.home()).toEqual([W.mayStillRunFor(CLAUDE)]);
    await window.hears(false);
    await window.replace();
    const theirs = window.running();
    window.stops("ends");
    const [mine] = window.named();
    await window.press(W.cancel);
    expect(mine).toBeDefined();
    expect(window.named()).toEqual([mine, mine, mine]);
    expect(window.running()).toBe(theirs);
    await window.hears(true);
    expect(window.home()).toEqual([W.waitingFor(CLAUDE)]);
    await window.end();
    expect(window.home()).toEqual([]);
  });

  it("#6650: before the start is answered, is of that same sign-in, and of no later one", async () => {
    const window = await firstRun({ given: row({ signingInId: null }), holdStart: true });
    await window.press(W.signIn);
    await window.press(W.skip);
    await window.press(W.cancel);
    const [mine, stopped] = window.named();
    expect(mine).toBeDefined();
    expect(stopped).toBe(mine);
    // Its end is told under its own mark, with no answer to the start yet.
    await window.give({ lastSignIn: "not-finished", lastSignInId: mine! });
    expect(window.home()).toEqual([W.youCancelled(CLAUDE)]);
    await window.begin();
    expect(window.home()).toEqual([W.waitingFor(CLAUDE)]);
    await window.end();
    expect(window.home()).toEqual([]);
  });
});

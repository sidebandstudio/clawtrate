// The card of a run that ended signed out, mounted on the state the engine's client folds: when its
// Sign in, its steps and Try again show, and what each press sends. A bot can move to another
// computer at any moment of it, and an owner can sign its plan in from elsewhere. Names are made up.
import {
  emptyActivity,
  initialAccountsState,
  initialState,
  newRun,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { foldShell } from "../../engine-client/src/fold/shell.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import { act, create, setUpRailWorld, type Instance, type Renderer } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
vi.mock("../src/bots/Dialog.tsx", async (actual) => {
  const react = await import("react");
  return {
    ...(await actual<object>()),
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});
setUpRailWorld();

const ENDED = 100;
const OWNER = ["read", "operate", "manage", "owner"];
type Facts = {
  plan: "codex" | "work" | "claude";
  scopes: string[];
  /** The computer the bot works on now; none: the engine's own. */
  worksOn?: string | undefined;
  agent?: object;
  work?: object;
  told?: object;
  connection?: object;
  /** Of the run: what the record says of it beside its plan. */
  run?: object;
  app?: string;
};

function stateOf({
  plan,
  scopes,
  worksOn,
  agent,
  work,
  told,
  connection: on,
}: Facts): ClawtrateState {
  const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
  const connection = {
    ...initialState.connection,
    ...{ status: "connected", gatewayUrl: "ws://127.0.0.1:1/ws", ...read, hello: 1 },
    ...{ engine: true, computer: "studio", canOperate: true, scopes },
    ...{
      canManage: scopes.includes("manage"),
      clientId: "viewer",
      signInAttempts: true,
      ...{ sendsAsRun: true, ...on },
    },
  };
  const sub = (id: string, name: string, more: object = {}) => ({
    ...{ id, agent: "codex", name, isDefault: id === "codex", limits: null, out: null },
    ...{ models: [], modelsListed: false, modelsAt: null, homeChanged: false },
    ...more,
  });
  const program = plan === "claude" ? "claude" : "codex";
  const shell = {
    ...{ t: "shell", sequence: 1, tasks: [], botsElsewhere: true },
    bots: [
      {
        ...{ id: "pip", name: "Pip", label: null, createdAt: 1, checkIns: 0, nextCheckInAt: null },
        ...{ picture: null, agent: program, model: null, effort: null, fast: false },
        ...{ permissions: "ask", subscription: plan, status: "ready", failure: null, nameBy: null },
        ...{ previousName: null, renameId: null, commandsRev: 0, pictureRev: 0 },
        ...(worksOn && { worksOn }),
      },
    ],
    machines: [{ id: "air", name: "MacBook Air", createdAt: 1, lastSeenAt: 1, connected: true }],
    subscriptions: [
      sub("codex", "Codex", { startsHere: true }),
      ...(plan === "claude"
        ? [sub("claude", "Claude Code", { agent: "claude", isDefault: true })]
        : []),
      sub("work", "Work", { state: "ready", signingIn: false, lastSignIn: null, ...work }),
    ],
    agents: [
      {
        ...{ agent: program, state: "ready", canInstall: true, canSignIn: true, lookedAt: 90 },
        ...{ installCommand: null, installing: false, installUnfinished: false, signingIn: false },
        ...{ lastSignIn: null, modelsListed: true, models: [] },
        ...agent,
      },
    ],
    ...told,
  } as unknown as Parameters<typeof foldShell>[1];
  const state = foldShell({ ...initialState, connection } as never, shell, read as never);
  const { accounts } = foldAccounts(state, shell, read, 9);
  return { ...state, accounts: { ...initialAccountsState, ...accounts, status: "ready" } };
}

let shown: Renderer | null = null;
afterEach(async () => {
  await act(() => shown?.unmount());
  shown = null;
});

async function mount(first: Facts, answers: Record<string, unknown> = {}) {
  let facts = first;
  let now = stateOf(facts);
  const listeners = new Set<() => void>();
  const asked: BridgeCommand[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo,
    getState: () => now,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: () => new Promise(() => {}),
    invoke: (command: BridgeCommand) => {
      asked.push(command);
      const answer = answers[command.type];
      if (answer instanceof Error) return Promise.reject(answer);
      return command.type in answers ? Promise.resolve(answer) : new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  const run = {
    ...newRun("run-1", { state: "running", origin: "local", bound: true }, ENDED - 1),
    ...{ state: "failed", outcomeKnown: true, endedAt: ENDED, anchorItemId: "m1" },
    error: { kind: "not-signed-in", message: "", subscription: first.plan },
    ...first.run,
  } as Run;
  const transcript = {
    ...{ ...emptyActivity, sessionKey: "t1", status: "ready", outbox: [], error: null },
    ...{
      items: [{ id: "m1", role: "user", blocks: [], app: first.app }],
      runs: [run],
      hasMore: false,
    },
    ...{ live: null, loadedAt: 9 },
  } as unknown as Transcript;
  function Card() {
    const { bots, connection } = useClawtrateState();
    return createElement(RunEnding, {
      ...{ run, bot: bots[0]!, transcript, taskKey: "t1", connection },
    } as never);
  }
  await act(async () => {
    shown = create(createElement(BridgeProvider, { bridge, children: createElement(Card) }));
  });
  /** The engine's record as the app has it next; `drawn` false: the screen hasn't caught up. */
  const becomes = (change: Partial<Facts>, drawn = true) =>
    act(async () => {
      facts = { ...facts, ...change };
      now = stateOf(facts);
      if (drawn) for (const listener of listeners) listener();
    });
  return { asked, types: () => asked.map(({ type }) => type), becomes };
}

type Drawn = Instance & { children: (Drawn | string)[] };
const textOf = (node: Drawn | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const text = () => textOf(shown!.root as Drawn);
const buttons = () =>
  shown!.root.findAll((node) => node.type === "button").map((node) => textOf(node as Drawn));
const dialogs = () => shown!.root.findAll((node) => node.type === "dialog").length;
const press = (name: string, nth = 0) =>
  act(async () => {
    const found = shown!.root.findAll(
      (node) => node.type === "button" && textOf(node as Drawn) === name,
    )[nth];
    (found!.props.onClick as (event: object) => void)({});
  });

it("#7352: a missing app is named before a press sends the message without it", async () => {
  const over = Object.assign(new Error("Pip has used its 1,000 tokens."), {
    weekLimit: {
      botId: "pip",
      botName: "Pip",
      tokens: 1000,
      resetsAt: Date.now() + 3600000,
      mayChange: true,
    },
  });
  const at = await mount(
    {
      plan: "codex",
      scopes: OWNER,
      app: "lifts",
      told: { apps: [] },
      connection: { apps: true, retryTargets: true },
      run: { error: { kind: "other", message: "That app is no longer available." } },
    },
    { retryNotRun: over, sendAgain: over },
  );
  expect(text()).toContain("That app is no longer available.");
  expect(at.asked).toEqual([]);
  await press("Send without app");
  await press("Send once anyway");
  // Without the app, still only on the plan and computer shown.
  const retryOn = { subscription: "codex", worksOn: null };
  expect(at.asked).toMatchObject([
    { withoutApp: "lifts", retryOn },
    { withoutApp: "lifts", retryOn, pastWeekLimit: true },
  ]);
});

const signedOut = { state: "not-signed-in", lookedAt: ENDED + 1 };
const signedIn = { state: "ready", lookedAt: ENDED + 2 };

/** The card's own sign-in by code, from another computer, with its code on screen. */
async function withCode() {
  const code = {
    ...{ result: "started", way: "device", url: "https://example.com/code", code: "AAAA" },
    ...{ expiresAt: Date.now() + 60_000, id: "s1" },
  };
  const at = await mount(
    { plan: "codex", scopes: ["read", "operate", "manage"] },
    { refreshAccounts: undefined, signInAgent: code, stopAgentSignIn: undefined },
  );
  await press("Sign in");
  await at.becomes({ agent: signedOut });
  expect(dialogs()).toBe(1);
  await press("Sign in", 1);
  expect(at.types()).toEqual(["refreshAccounts", "signInAgent"]);
  expect(text()).toContain("AAAA");
  return at;
}

it("#6507: a code left as the connection drops is stopped by its own reference, Sign in starts anew once back, and another computer gets no stop", async () => {
  const at = await withCode();
  await at.becomes({ connection: { status: "disconnected" } });
  expect(dialogs()).toBe(0);
  // The client keeps this stop, of this one start, for its next connection to the same computer.
  const [, start, stop] = at.asked as { type: string; ref?: string }[];
  expect(stop).toMatchObject({ type: "stopAgentSignIn", agent: "codex", away: true });
  expect(stop!.ref).toBeTruthy();
  expect(stop!.ref).toBe(start!.ref);
  // Back on it, the failed chat offers Sign in again: a new check, then a start of its own.
  await at.becomes({ connection: { hello: 2 } });
  expect(buttons()).toEqual(["Sign in"]);
  expect(at.asked).toHaveLength(3);
  await press("Sign in");
  await press("Sign in", 1);
  expect(at.types().slice(3)).toEqual(["refreshAccounts", "signInAgent"]);
  expect((at.asked[4] as { ref?: string }).ref).not.toBe(start!.ref);
  expect(text()).toContain("AAAA");
  await act(() => shown!.unmount());

  const other = await withCode();
  await other.becomes({ connection: { gatewayId: "other", target: 2, hello: 2 } });
  expect(dialogs()).toBe(0);
  expect(other.types()).toEqual(["refreshAccounts", "signInAgent"]);
});

it("#6507: Back stops the code it leaves, once", async () => {
  const at = await withCode();
  await press("Back");
  expect(dialogs()).toBe(0);
  expect(at.types()).toEqual(["refreshAccounts", "signInAgent", "stopAgentSignIn"]);
});

it("#6507: a bot moved to another computer during sign-in closes its steps, stops the code and offers no retry", async () => {
  const at = await withCode();
  await at.becomes({ worksOn: "air" });
  expect(dialogs()).toBe(0);
  expect(buttons()).toEqual([]);
  // Nobody can enter the code of a step that has gone: this computer's own is stopped.
  expect(at.types()).toEqual(["refreshAccounts", "signInAgent", "stopAgentSignIn"]);
  await at.becomes({ agent: signedIn });
  expect(buttons()).toEqual([]);
});

it("#6507: a bot moved after the check, or between Try again showing and its press, sends nothing there", async () => {
  const at = await mount({ plan: "codex", scopes: OWNER }, { refreshAccounts: undefined });
  await at.becomes({ agent: signedIn });
  expect(buttons()).toEqual(["Try again"]);
  await at.becomes({ worksOn: "air" });
  expect(buttons()).toEqual([]);
  await at.becomes({ worksOn: undefined });
  expect(buttons()).toEqual(["Try again"]);
  // The move is in the record; the screen still shows the button.
  await at.becomes({ worksOn: "air" }, false);
  await press("Try again");
  expect(at.asked).toEqual([]);
  await at.becomes({ worksOn: undefined });
  await press("Try again");
  // The engine holds it to the run's own plan and computer: this app may hear of a move late.
  expect(at.asked).toMatchObject([
    { type: "retryNotRun", key: "t1", runId: "run-1", asRun: "run-1" },
  ]);
});

it.each(["work", "codex"] as const)(
  "#6697: on an engine from before, Try again on %s still asks for the run's own plan, which is refused there",
  async (plan) => {
    const facts = { agent: signedIn, work: signedIn, connection: { sendsAsRun: false } };
    const at = await mount({ plan, scopes: OWNER, ...facts });
    await press("Try again");
    expect(at.asked).toMatchObject([{ type: "retryNotRun", asRun: "run-1" }]);
  },
);

it("#7395: moving the bot keeps the missing program on the old card and leaves the new one for the next message", async () => {
  const at = await mount({
    plan: "codex",
    scopes: OWNER,
    agent: { state: "not-found" },
    run: { error: { kind: "not-found", subscription: "codex", message: "" } },
  });
  expect(buttons()).toEqual(["Set up"]);
  await at.becomes({ plan: "claude" });
  expect(text()).toContain("Codex was missing on studio");
  expect(text()).toContain("Your next message uses Claude Code.");
  expect(buttons()).toEqual([]);
  await at.becomes({ agent: signedIn });
  expect(buttons()).toEqual([]);
  await at.becomes({ plan: "codex" });
  expect(buttons()).toEqual(["Try again"]);
});

const kinds = ["not-signed-in", "not-found", "auth-required"].flatMap((kind) =>
  (["retryNotRun", "sendAgain"] as const).map((type) => [kind, type] as const),
);
it.each(kinds)(
  "#6697: sent past the weekly limit, a run that ended %s goes with %s only as it ran, also on an engine from before",
  async (kind, type) => {
    const weekLimit = {
      botId: "pip",
      botName: "Pip",
      tokens: 1_000,
      resetsAt: Date.now() + 3_600_000,
    };
    const over = Object.assign(new Error("Pip has used its 1,000 tokens."), {
      weekLimit: { ...weekLimit, mayChange: true },
    });
    const run = {
      error: { kind, message: "", subscription: "codex" },
      ...(type === "sendAgain" && { startSaid: true, reportedStartAt: ENDED - 1 }),
    };
    for (const sendsAsRun of [true, false]) {
      const facts = { agent: signedIn, connection: { sendsAsRun }, run };
      const at = await mount({ plan: "codex", scopes: OWNER, ...facts }, { [type]: over });
      await press("Try again");
      await press("Send once anyway");
      expect(at.asked).toMatchObject([
        { type, asRun: "run-1" },
        { type, asRun: "run-1", pastWeekLimit: true },
      ]);
      await act(() => shown!.unmount());
    }
  },
);

it("#6507: an owner's sign-in of a named plan gives a Member Try again, and no check or sign-in of their own", async () => {
  const told = { cantRunComputer: true, ownersAlone: true };
  const at = await mount({ plan: "work", scopes: ["read", "operate"], told });
  expect(buttons()).toEqual([]);
  // The agent's own plan, or a look of this one from before the run failed, says nothing of it.
  await at.becomes({ agent: signedIn });
  await at.becomes({ work: { state: "ready", lookedAt: ENDED - 1 } });
  expect(buttons()).toEqual([]);
  await at.becomes({ work: signedOut });
  expect(buttons()).toEqual([]);
  await at.becomes({
    work: { ...signedIn, lastSignIn: "finished", lastSignInId: "theirs" },
  });
  expect(buttons()).toEqual(["Try again"]);
  expect(at.asked).toEqual([]);
  await press("Try again");
  expect(at.types()).toEqual(["retryNotRun"]);
});

it.each(["codex", "work"] as const)(
  "#9105: Sign in on %s keeps the refusals until the person presses Check again",
  async (plan) => {
    const named = plan === "work";
    const at = await mount(
      { plan, scopes: OWNER, agent: { canSignIn: false }, work: signedOut },
      { refreshAccounts: named ? { subscription: plan, agent: "codex", ...signedOut } : undefined },
    );
    await press("Sign in");
    if (!named) await at.becomes({ agent: { ...signedOut, canSignIn: false } });
    await press("Check again");
    const check = {
      type: "refreshAccounts",
      fresh: true,
      ...(named && { subscription: plan, stamp: { gatewayId: "gw", target: 1 } }),
    };
    expect(at.asked).toEqual([{ ...check, keepRefusals: true }, check]);
  },
);

it("#6507: a plan found signed out where the engine can't start its sign-in says how, or that it is signed out", async () => {
  const own = await mount({ plan: "codex", scopes: OWNER }, { refreshAccounts: undefined });
  await press("Sign in");
  await own.becomes({ agent: { ...signedOut, canSignIn: false } });
  expect(text()).toContain("Clawtrate can't start Codex's sign-in here.");
  expect(text()).not.toContain("Couldn't check");
  await press("Check again");
  expect(own.types()).toEqual(["refreshAccounts", "refreshAccounts"]);
  await act(() => shown!.unmount());
  // Signing in inside Codex itself signs in its own plan, never a named one: that isn't said.
  await mount(
    { plan: "work", scopes: OWNER, agent: { canSignIn: false }, work: signedOut },
    { refreshAccounts: { subscription: "work", agent: "codex", state: "not-signed-in" } },
  );
  await press("Sign in");
  expect(text()).toContain("Not signed in");
  expect(text()).not.toMatch(/Couldn't check|inside Codex itself/);
  expect(buttons()).toContain("Check again");
});

it("#6731: a plan signed in from Settings after Back is ready in its chat, by its name, and nothing is sent until Try again", async () => {
  const at = await mount(
    { plan: "work", scopes: OWNER, work: { state: "ready", lookedAt: ENDED - 1 } },
    { refreshAccounts: { subscription: "work", agent: "codex", state: "not-signed-in" } },
  );
  await press("Sign in");
  await at.becomes({ work: signedOut });
  expect(dialogs()).toBe(1);
  await press("Back");
  const asksToSignIn = () => {
    expect(text()).toContain("Pip can't answer yet");
    expect(text()).toContain("Codex\u00a0·\u00a0Work isn't signed in on studio.");
    expect(buttons()).toEqual(["Sign in"]);
  };
  asksToSignIn();
  // Only the other account is repaired, then this one's own sign-in fails: neither makes it ready.
  await at.becomes({ agent: signedIn });
  asksToSignIn();
  await at.becomes({ work: { ...signedOut, lastSignIn: "failed", lastSignInId: "settings-1" } });
  asksToSignIn();
  // Settings signs this one in: the same card says so, with no visit to another chat.
  const done = { ...signedIn, lastSignIn: "finished", lastSignInId: "settings-2" };
  await at.becomes({ work: done });
  expect(text()).toContain("Codex\u00a0·\u00a0Work is ready on studio.");
  expect(text()).not.toContain("can't answer yet");
  expect(buttons()).toEqual(["Try again"]);
  expect(at.types()).toEqual(["refreshAccounts"]);
  // It is of the plan and computer that failed: a bot that moved since gets no retry from it.
  await at.becomes({ worksOn: "air" }, false);
  await press("Try again");
  expect(at.types()).toEqual(["refreshAccounts"]);
  await at.becomes({ worksOn: undefined });
  await press("Try again");
  expect(at.asked.slice(1)).toMatchObject([
    { type: "retryNotRun", key: "t1", runId: "run-1", asRun: "run-1" },
  ]);
  // Signed out once more, it asks again.
  await at.becomes({ work: { ...signedOut, lookedAt: ENDED + 3 } });
  asksToSignIn();
});

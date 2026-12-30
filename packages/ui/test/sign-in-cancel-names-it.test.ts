// A sign-in on this computer shown in one window while another window stops it and starts its own
// (#6713): which one each press of Cancel names, and what the window then shows, on a named
// subscription's card and on setup's row. A small stand-in keeps the one sign-in that runs; the
// window hears of a change only when the test lets it.
import { createRequire } from "node:module";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentSignInStart,
  BridgeCommand,
  ClawtrateBridge,
  EngineAgent,
  GatewayAccount,
} from "@clawtrate/core";
import { FIRST_RUN_WORDS as W } from "../src/setup/first-run-words.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
vi.mock("../src/bots/Dialog.tsx", () => ({
  Dialog: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../src/setup/Welcome.tsx", () => ({ Welcome: () => null }));
vi.stubGlobal("document", { activeElement: null, getElementById: () => ({}) });
const { FirstRun, SubscriptionSignIn } = await import("../src/setup/FirstRun.tsx");

const ROW: EngineAgent = {
  ...{ agent: "codex", state: "not-signed-in", canInstall: true, canSignIn: true },
  ...{ installCommand: null, installing: false, installUnfinished: false, lookedAt: 1 },
  ...{ signingIn: false, lastSignIn: null, lastSignInId: null },
};
const HERE = { gatewayId: "one", target: 1 };

let tree: Renderer | undefined;
afterEach(async () => {
  await act(() => tree?.unmount());
  tree = undefined;
});

type At = "settings" | "setup";
/** One window; `older`: on an engine that doesn't name the sign-in that runs. */
async function open(at: At, { older = false, holdStart = false } = {}) {
  let running: string | undefined;
  let last: string | undefined;
  let others = 0;
  let lose = false;
  const asked: BridgeCommand[] = [];
  const held: (() => void)[] = [];
  /** The agent's own row: in Settings with a sign-in of its own, which is never the named one's. */
  const row = (): EngineAgent =>
    at === "settings"
      ? { ...ROW, ...(!older && { signingInId: "the-agents-own" }) }
      : {
          ...ROW,
          ...(running !== undefined && { signingIn: true }),
          ...(last !== undefined && { lastSignIn: "not-finished", lastSignInId: last }),
          ...(!older && { signingInId: running ?? null }),
        };
  const account = () =>
    ({
      ...{ id: "codex:w", provider: "codex", label: "Work", subscription: "w" },
      ...{ ownSignIn: "not-signed-in", ownLookedAt: 1 },
      ...(running !== undefined && { ownSigningIn: true }),
      ...(last !== undefined && { ownLastSignIn: "not-finished", ownLastSignInId: last }),
      ...(!older && { ownSigningInId: running ?? null }),
    }) as unknown as GatewayAccount;
  let shown = { row: row(), account: account() };
  const begin = (attempt = `other-${++others}`): AgentSignInStart => {
    running = attempt;
    return { result: "started", id: attempt };
  };
  const end = () => {
    last = running;
    running = undefined;
  };
  bridge = {
    getState: () => ({
      ...{ engineAgents: [shown.row], accounts: { accounts: [shown.account] }, connection: HERE },
    }),
    invoke: async (command: BridgeCommand) => {
      asked.push(command);
      if (command.type === "signInAgent") {
        if (holdStart)
          return new Promise((resolve) => held.push(() => resolve(begin(command.attempt))));
        return begin(command.attempt);
      }
      if (command.type !== "stopAgentSignIn") return undefined;
      if (lose) throw new Error("Not connected");
      // As the engine: by its mark that one or none, else whichever runs.
      if (running !== undefined && (command.attempt ?? running) === running) end();
      return undefined;
    },
  } as unknown as ClawtrateBridge;
  const view = () =>
    at === "settings"
      ? createElement(SubscriptionSignIn, {
          ...{ ...shown, computer: "this Mac", away: false, hello: 1 },
        })
      : createElement(FirstRun, {
          ...{ agents: [shown.row], accounts: [], computer: "this Mac", hello: 1, stamp: HERE },
          ...{ opened: "codex" as const, onStart: () => {}, onClose: () => {} },
        });
  await act(() => void (tree = create(view())));
  const text = (node: Instance | string): string =>
    typeof node === "string" ? node : node.children.map(text).join("");
  const button = (words: string) =>
    tree!.root.findAll((node) => node.type === "button" && text(node) === words)[0];
  return {
    asked,
    running: () => running,
    text: () => text(tree!.root),
    button,
    /** The window is told how the engine stands now. */
    hears: () => {
      shown = { row: row(), account: account() };
      return act(() => tree!.update(view()));
    },
    press: (words: string) => act(async () => (button(words)!.props.onClick as () => void)()),
    /** Another window stops the one that runs and starts its own. */
    replace: () => {
      end();
      begin();
    },
    end,
    begin: () => void begin(),
    /** The card of the subscription `id`: another than Work has no sign-in under way. */
    shows: (id: string) => {
      const { ownSigningIn: _, ...rest } = account();
      shown = {
        row: row(),
        account:
          id === "codex:w"
            ? account()
            : { ...rest, id, subscription: id.slice("codex:".length), ownSigningInId: null },
      };
      return act(() => {
        tree!.unmount();
        tree = create(view());
      });
    },
    /** The engine started again: nothing runs, and it has no end and no look to tell of. */
    forgets: () => {
      last = undefined;
      const { ownLookedAt: _, ...rest } = account();
      shown = { row: { ...row(), lookedAt: null }, account: rest };
      return act(() => tree!.update(view()));
    },
    /** From now, a stop gets no answer, or gets one again. */
    loseStops: (lost: boolean) => void (lose = lost),
    answerStart: () => act(async () => held.shift()!()),
  };
}
const attemptOf = (command: BridgeCommand | undefined) => (command as { attempt?: string }).attempt;
const waits = W.waitingFor("Codex");

for (const at of ["settings", "setup"] as const) {
  const target = { agent: "codex", ...(at === "settings" && { profileId: "codex:w" }) };
  describe(`Cancel on a sign-in here, in ${at}`, () => {
    it(`#6713: names the sign-in this window started, so one started since goes on and is then shown (${at})`, async () => {
      const window = await open(at);
      await window.press(W.signIn);
      await window.hears();
      window.replace();
      const next = window.running();
      // Not told of it yet: the button is still the first one's.
      await window.press(W.cancel);
      expect(attemptOf(window.asked[0])).toMatch(/^[0-9a-f-]{36}$/);
      expect(window.asked[1]).toEqual({
        ...{ type: "stopAgentSignIn", ...target, attempt: attemptOf(window.asked[0]) },
      });
      expect(window.running()).toBe(next);
      await window.hears();
      expect(window.text()).toContain(waits);
      expect(window.button(W.signIn)).toBeUndefined();
      await window.press(W.cancel);
      expect(attemptOf(window.asked[2])).toBe(next);
      expect(window.running()).toBeUndefined();
      await window.hears();
      expect(window.text()).toContain(W.signInDidnt);
    });

    it(`#6713: is another button once another sign-in shows, so a press begun on the first never ends it (${at})`, async () => {
      const window = await open(at);
      await window.press(W.signIn);
      await window.hears();
      const first = window.button(W.cancel)!;
      window.replace();
      const next = window.running();
      await window.hears();
      expect(window.text()).toContain(waits);
      expect(window.button(W.cancel)).not.toBe(first);
      await window.press(W.cancel);
      expect(attemptOf(window.asked[1])).toBe(next);
      expect(window.running()).toBeUndefined();
    });

    it(`#6713: names a start that isn't answered yet, and its late answer brings nothing back (${at})`, async () => {
      const window = await open(at, { holdStart: true });
      await window.press(W.signIn);
      await window.press(W.cancel);
      expect(attemptOf(window.asked[1])).toBe(attemptOf(window.asked[0]));
      expect(attemptOf(window.asked[1])).toBeDefined();
      await window.answerStart();
      expect(window.text()).not.toContain(waits);
    });

    it(`#6713: on an engine that doesn't name what runs, ends whichever runs, as before (${at})`, async () => {
      const window = await open(at, { older: true });
      await window.press(W.signIn);
      await window.hears();
      expect(window.text()).toContain(waits);
      await window.press(W.cancel);
      expect(window.asked).toEqual([
        { type: "signInAgent", ...target },
        { type: "stopAgentSignIn", ...target },
      ]);
      expect(window.running()).toBeUndefined();
    });
  });
}

for (const at of ["settings", "setup"] as const)
  describe(`Cancel again in ${at}, after a stop with no answer`, () => {
    /** This window's sign-in, cancelled with no answer to it. */
    const unanswered = async (older = false) => {
      const window = await open(at, { older });
      await window.press(W.signIn);
      await window.hears();
      window.loseStops(true);
      await window.press(W.cancel);
      expect(window.text()).toContain(W.stopUnconfirmed);
      return window;
    };

    it(`#6713: Cancel pressed again names the same sign-in, never one started since (${at})`, async () => {
      const window = await unanswered();
      window.replace();
      const next = window.running();
      window.loseStops(false);
      await window.press(W.cancel);
      const [start, ...stops] = window.asked.map(attemptOf);
      expect(start).toBeDefined();
      expect(stops).toEqual([start, start]);
      expect(window.running()).toBe(next);
      await window.hears();
      expect(window.text()).toContain(waits);
      await window.press(W.cancel);
      expect(attemptOf(window.asked.at(-1))).toBe(next);
    });

    for (const older of [false, true])
      it(`#6713: once that sign-in's end is told, the one that runs now shows, with its own Cancel (${at}, ${older ? "older engine" : "names it"})`, async () => {
        const window = await unanswered(older);
        window.replace();
        await window.hears();
        expect(window.text()).toContain(waits);
        expect(window.text()).not.toContain(W.stopUnconfirmed);
        expect(window.button(W.signIn)).toBeUndefined();
      });

    it(`#6713: with that one's end unheard, the one that runs shows meanwhile, and the warning is back after it (${at})`, async () => {
      const window = await unanswered();
      // Replaced twice before the window hears: the end told is another's.
      window.replace();
      window.replace();
      await window.hears();
      expect(window.text()).toContain(waits);
      window.end();
      await window.hears();
      expect(window.text()).toContain(W.stopUnconfirmed);
      expect(window.button(W.signIn)).toBeUndefined();
    });

    it(`#6713: a sign-in shown running that vanishes with no end told stays unconfirmed (${at})`, async () => {
      const window = await unanswered();
      window.end();
      await window.forgets();
      expect(window.text()).toContain(W.stopUnconfirmed);
    });
  });

describe("Cancel in Settings on a sign-in another window started", () => {
  it("#6713: names that subscription and that sign-in, again after a lost reply, and never its replacement", async () => {
    const window = await open("settings");
    // Started in another window: this one has no mark of its own for it.
    window.begin();
    const theirs = window.running();
    await window.hears();
    expect(window.text()).toContain(waits);
    window.loseStops(true);
    await window.press(W.cancel);
    expect(window.text()).toContain(W.stopUnconfirmed);
    expect(window.button(W.signIn)).toBeUndefined();
    window.replace();
    const next = window.running();
    window.loseStops(false);
    await window.press(W.cancel);
    const named = { type: "stopAgentSignIn", agent: "codex", profileId: "codex:w" };
    expect(window.asked).toEqual([
      { ...named, attempt: theirs },
      { ...named, attempt: theirs },
    ]);
    expect(window.running()).toBe(next);
    await window.hears();
    expect(window.text()).toContain(waits);
    expect(window.text()).not.toContain(W.stopUnconfirmed);
    await window.press(W.cancel);
    expect(window.asked.at(-1)).toEqual({ ...named, attempt: next });
    expect(window.running()).toBeUndefined();
  });

  it("#6713: an unconfirmed Cancel of one subscription says nothing on another's card", async () => {
    const window = await open("settings");
    window.begin();
    await window.hears();
    window.loseStops(true);
    await window.press(W.cancel);
    expect(window.text()).toContain(W.stopUnconfirmed);
    await window.shows("codex:side");
    expect(window.text()).not.toContain(W.stopUnconfirmed);
    expect(window.button(W.signIn)).toBeDefined();
    await window.shows("codex:w");
    expect(window.text()).toContain(W.stopUnconfirmed);
    expect(window.button(W.signIn)).toBeUndefined();
  });
});

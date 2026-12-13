// The first-run page's sign-in, mounted: how it ended is the engine's record, told apart from an
// earlier sign-in's by the mark its start gave (`id`, the row's `lastSignInId`), whatever order the
// page gets the row's states and the start's answer in. Synthetic rows and answers stand in for the
// engine; they claim nothing about how often an agent does this. On another computer (paired) the
// code goes and the failure and Try again show; here (local) the wait ends and Sign in is offered.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSignInStart, ClawtrateBridge, EngineAgent } from "@clawtrate/core";
import { FIRST_RUN_WORDS as W } from "../src/setup/first-run-words.ts";

type Instance = {
  props: Record<string, unknown>;
  children: unknown[];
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

/**
 * The page, one Codex row, on another computer (`away`) or here. Each start is answered when the
 * test says; each stop is counted; the bridge's state is the row last given to the page, or the
 * one the host has before the page does.
 */
function mount(away: boolean, first: EngineAgent) {
  let latest = first;
  let hello = 1;
  const answers: ((answer: AgentSignInStart) => void)[] = [];
  const calls: string[] = [];
  bridge = {
    getState: () => ({ engineAgents: [latest] }),
    invoke: (command: { type: string }) => {
      calls.push(command.type);
      if (command.type === "signInAgent")
        return new Promise<AgentSignInStart>((resolve) => answers.push(resolve));
      return Promise.resolve(undefined);
    },
  } as unknown as ClawtrateBridge;
  const view = () =>
    createElement(FirstRun, {
      agents: [latest],
      accounts: [],
      computer: "Fixture",
      away,
      hello,
      onClose: () => {},
      onStart: () => {},
    } as never);
  let tree: Renderer | undefined;
  const page = {
    calls,
    async open() {
      await act(() => {
        tree = create(view());
      });
    },
    /** A row the page is given now. */
    async give(next: EngineAgent) {
      latest = next;
      await act(() => tree!.update(view()));
    },
    /** A row the host has, before the page is given it (snapshots coalesced). */
    hold(next: EngineAgent) {
      latest = next;
    },
    async reconnect() {
      hello += 1;
      await act(() => tree!.update(view()));
    },
    async answer(index: number, answer: AgentSignInStart) {
      await act(async () => answers[index]!(answer));
    },
    async press(words: string) {
      const button = tree!.root
        .findAllByType("button")
        .find((each) => each.children.includes(words));
      expect(button, words).toBeDefined();
      await act(() => (button!.props.onClick as () => void)());
    },
    seen() {
      const buttons = tree!.root.findAllByType("button").map((each) => each.children.join(""));
      const texts = tree!.root
        .findAllByProps({ className: "fr-title" })
        .map((each) => each.children.join(""));
      return {
        code: tree!.root.findAllByType("code").length > 0,
        waiting: tree!.root.findAllByProps({ role: "status" }).length > 0,
        failed: texts.includes(W.signInDidnt),
        retry: buttons.includes(away ? W.tryAgain : W.signIn),
      };
    },
    async leave() {
      await act(() => tree!.unmount());
      tree = undefined;
    },
  };
  return page;
}
const pages: { leave(): Promise<void> }[] = [];
afterEach(async () => {
  for (const page of pages.splice(0)) await page.leave().catch(() => {});
  opened = [];
});

/** A start's answer: on another computer, a device code; here, started. */
const started = (away: boolean, id?: string): AgentSignInStart =>
  away
    ? {
        result: "started",
        ...(id === undefined ? {} : { id }),
        way: "device",
        url: "https://example.invalid/device",
        code: "SYNTHETIC-CODE",
        expiresAt: Date.now() + 120_000,
      }
    : { result: "started", ...(id === undefined ? {} : { id }) };

const FAILED = { away: "failed", here: "not-finished" } as const;

// How the page gets the row's states against the start's answer.
const ORDERS = {
  /** Running, then the end, each given after the answer: as today. */
  observed: "observed",
  /** Only the end reaches the page: running was coalesced with it. */
  coalesced: "coalesced",
  /** Running and the end both come before the answer, in order. */
  bothBefore: "bothBefore",
  /** Running before the answer, the end after it. */
  runningBefore: "runningBefore",
  /** Running and the end both before the answer, the end held by the host, unseen by the page. */
  endHeld: "endHeld",
} as const;

for (const away of [true, false]) {
  const way = away ? "on another computer" : "here";
  const end = away ? FAILED.away : FAILED.here;
  describe(`a failed sign-in ${way}`, () => {
    for (const order of Object.values(ORDERS)) {
      for (const before of [null, end] as const) {
        it(`ends shown as this attempt's (${order}, earlier end ${before ?? "none"})`, async () => {
          const prior = row({
            lastSignIn: before,
            lastSignInId: before === null ? null : "attempt-1",
          });
          const page = mount(away, prior);
          pages.push(page);
          await page.open();
          await page.press(W.signIn);
          const running = row({ ...prior, signingIn: true });
          const ended = row({ lastSignIn: end, lastSignInId: "attempt-2" });
          if (order === "bothBefore") {
            await page.give(running);
            await page.give(ended);
          } else if (order === "runningBefore") await page.give(running);
          else if (order === "endHeld") page.hold(ended);
          await page.answer(0, started(away, "attempt-2"));
          if (order === "observed") {
            await page.give(running);
            await page.give(ended);
          } else if (order === "coalesced" || order === "runningBefore" || order === "endHeld")
            await page.give(ended);
          expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
          expect(page.calls.filter((call) => call === "signInAgent")).toHaveLength(1);
        });
      }
    }

    it("an earlier failure is not this attempt's: a new sign-in that finishes shows no failure", async () => {
      const prior = row({ lastSignIn: end, lastSignInId: "attempt-1" });
      const page = mount(away, prior);
      pages.push(page);
      await page.open();
      await page.press(W.signIn);
      await page.answer(0, started(away, "attempt-2"));
      // Still the earlier failure in the row: this one runs on.
      expect(page.seen().failed).toBe(false);
      expect(page.seen().waiting).toBe(true);
      // Finished: the engine looks again and finds it signed in.
      await page.give(row({ lastSignIn: "finished", lastSignInId: "attempt-2", state: "ready" }));
      expect(page.seen().code).toBe(false);
      expect(page.seen().failed).toBe(false);
    });

    it("two failures alike, the second's running coalesced: the second is shown as its own", async () => {
      const page = mount(away, row());
      pages.push(page);
      await page.open();
      await page.press(W.signIn);
      await page.answer(0, started(away, "attempt-1"));
      await page.give(row({ lastSignIn: end, lastSignInId: "attempt-1" }));
      expect(page.seen().failed).toBe(true);
      await page.press(away ? W.tryAgain : W.signIn);
      await page.answer(1, started(away, "attempt-2"));
      expect(page.seen().failed).toBe(false);
      // The same end, again: only its mark differs.
      await page.give(row({ lastSignIn: end, lastSignInId: "attempt-2" }));
      expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
      expect(page.calls.filter((call) => call === "signInAgent")).toHaveLength(2);
    });
  });
}

describe("a sign-in on another computer, around its answer", () => {
  it("finishes with nothing seen running: the code goes, no failure", async () => {
    const page = mount(true, row());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(true, "attempt-1"));
    expect(page.seen().code).toBe(true);
    await page.give(row({ lastSignIn: "finished", lastSignInId: "attempt-1", state: "ready" }));
    expect(page.seen().code).toBe(false);
    expect(page.seen().failed).toBe(false);
  });

  it("ended before its answer came: its page is never opened and its code never shown", async () => {
    const page = mount(true, row());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    page.hold(row({ lastSignIn: "failed", lastSignInId: "attempt-1" }));
    await page.answer(0, started(true, "attempt-1"));
    expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
    expect(opened).toEqual([]);
  });

  it("a reconnect mid-way: the earlier start's late answer and its end are not the new attempt's", async () => {
    const page = mount(true, row());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(true, "attempt-1"));
    await page.reconnect();
    // The new start is asked once the stop is done; its answer, then the first's end.
    await act(async () => {});
    expect(page.calls.filter((call) => call === "signInAgent")).toHaveLength(2);
    await page.answer(1, started(true, "attempt-2"));
    const stops = page.calls.filter((call) => call === "stopAgentSignIn").length;
    await page.give(row({ lastSignIn: "not-finished", lastSignInId: "attempt-1" }));
    expect(page.seen()).toEqual({ code: true, waiting: true, failed: false, retry: false });
    expect(page.calls.filter((call) => call === "stopAgentSignIn")).toHaveLength(stops);
  });

  it("leaving mid-way stops the sign-in once", async () => {
    const page = mount(true, row());
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(true, "attempt-1"));
    await page.leave();
    await act(async () => {});
    expect(page.calls.filter((call) => call === "stopAgentSignIn")).toHaveLength(1);
  });
});

describe("a sign-in here, pressed again", () => {
  it("a late answer to a cancelled start, and that start's end, are not the new attempt's", async () => {
    const page = mount(false, row());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.press(W.cancel);
    const stops = page.calls.filter((call) => call === "stopAgentSignIn").length;
    await page.press(W.signIn);
    await page.answer(1, started(false, "attempt-2"));
    // The cancelled start's answer comes after, then its end.
    await page.answer(0, started(false, "attempt-1"));
    await page.give(row({ lastSignIn: "not-finished", lastSignInId: "attempt-1" }));
    expect(page.seen()).toEqual({ code: false, waiting: true, failed: false, retry: false });
    await page.give(row({ lastSignIn: "not-finished", lastSignInId: "attempt-2" }));
    expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
    expect(page.calls.filter((call) => call === "stopAgentSignIn")).toHaveLength(stops);
    expect(page.calls.filter((call) => call === "signInAgent")).toHaveLength(2);
  });
});

describe("an engine that gives no mark", () => {
  it("still ends a sign-in it saw running, as before", async () => {
    const page = mount(true, row());
    pages.push(page);
    await page.open();
    await page.press(W.signIn);
    await page.answer(0, started(true));
    await page.give(row({ signingIn: true }));
    await page.give(row({ lastSignIn: "failed" }));
    expect(page.seen()).toEqual({ code: false, waiting: false, failed: true, retry: true });
  });
});

// The person's message that stopped on a used-up plan, sent again at its reset: the button on the
// used-up card, the waiting line with Cancel, and what the chat says after.
import {
  emptyActivity,
  initialState,
  newRun,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const NOW = new Date(2026, 11, 14, 18, 0).getTime();
const RESET = new Date(2026, 11, 14, 19, 20).getTime();
const bot = { id: "ada", name: "Ada" } as Bot;
const connection = {
  ...initialState.connection,
  ...{ status: "connected" as const, engine: true as const, computer: "this Mac" },
  ...{ canOperate: true, canManage: true, sendsAtReset: true, gatewayId: "engine-a" },
};
const error = {
  message: "Used up.",
  ...{ kind: "usage-limit" as const, resetsAt: RESET, subscription: "claude" },
};
const failed: Run = {
  ...newRun("run-1", { state: "running", origin: "local", bound: true }, 11),
  ...{ state: "failed", outcomeKnown: true, anchorItemId: "m1" },
  ...{ startedAt: NOW - 2_000, endedAt: NOW - 1_000, error },
} as Run;

type Given = {
  run?: Partial<Run>;
  on?: Partial<ConnectionState>;
  item?: object;
  later?: Run[];
  now?: number;
  refuse?: string;
  /** Another plan the bot can move to, and whether it has. */
  other?: "there" | "moved";
};

/** How the run ended, as the chat draws it, at `now`. */
async function drawn({ run: more, on, item, later = [], now = NOW, refuse, other }: Given = {}) {
  vi.useFakeTimers({ now });
  onTestFinished(() => void vi.useRealTimers());
  const run = { ...failed, ...more };
  const here = { ...connection, ...on };
  const transcript = {
    ...emptyActivity,
    sessionKey: "chat-1",
    items: [{ id: "m1", role: "user", timestamp: 9, blocks: [], model: null, ...item }],
    ...{ runs: [run, ...later], outbox: [] },
  } as unknown as Transcript;
  const account = { id: "claude:claude", subscription: "claude", provider: "claude", label: null };
  const work = {
    ...{ ...account, id: "claude:work", subscription: "work", label: "Work" },
    status: "ok" as const,
  };
  const state = {
    ...initialState,
    connection: here,
    bots: [bot],
    accounts: {
      ...initialState.accounts,
      accounts: [{ ...account, out: { until: RESET } }, ...(other ? [work] : [])],
      bindings: [
        {
          ...{ botId: "ada", provider: "claude", model: "default" },
          account: other === "moved" ? work.id : account.id,
        },
      ],
    },
    transcripts: { "chat-1": transcript },
  } as unknown as ClawtrateState;
  const sent: BridgeCommand[] = [];
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: () => () => {},
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      return refuse ? Promise.reject(new Error(refuse)) : Promise.resolve();
    },
    send: () => {},
  } as unknown as ClawtrateBridge;
  const env = { connection: here, connected: true, transcript, taskKey: "chat-1" };
  const ending = (run: Run) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(CardEnvContext.Provider, {
        value: env as unknown as CardEnv,
        children: createElement(RunEnding, {
          ...{ run, bot, taskKey: "chat-1" },
          transcript: { ...transcript, runs: [run, ...later] },
        }),
      }),
    });
  /** The buttons focus went to, by their test ids. */
  const focused: unknown[] = [];
  const createNodeMock = ({ props }: { props: Record<string, unknown> }) => ({
    focus: () => void focused.push(props["data-testid"]),
  });
  let tree!: Renderer;
  await act(async () => {
    tree = create(ending(run), { createNodeMock });
  });
  const buttons = () => tree.root.findAll((node) => node.type === "button");
  const spaced = (text: string) => text.replace(/\s/gu, " ");
  return {
    ...{ sent, focused },
    /** The engine's record of the run changes. */
    becomes: (more: Partial<Run>) => act(async () => tree.update(ending({ ...run, ...more }))),
    names: () => buttons().map((node) => spaced(textOf(node))),
    words: () => tree.root.findAll((node) => node.type === "p").map((node) => spaced(textOf(node))),
    status: () =>
      tree.root
        .findAll((node) => node.type === "span" && node.props.role === "status")
        .map((node) => spaced(textOf(node))),
    press: (name: string) =>
      act(async () => {
        const button = buttons().find(
          (node) => spaced(textOf(node)) === name || node.props["aria-label"] === name,
        )!;
        (button.props.onClick as () => void)();
      }),
  };
}

const TRY = "Try again at 7:20 PM";
const CLOSE = "Dismiss this error";

describe("a message sent again at its plan's reset", () => {
  it("#5276: the used-up card offers it, and a press sends no message now", async () => {
    const card = await drawn();
    expect(card.names()).toEqual([TRY, "View in Providers"]);
    await card.press(TRY);
    expect(card.sent).toEqual([{ type: "sendAtReset", key: "chat-1", runId: "run-1" }]);
  });

  it("#5276: while it waits, it says until when, with Cancel in place of the button", async () => {
    const card = await drawn({ run: { atReset: { at: RESET, state: "waiting" } } });
    expect(card.status()).toEqual(["Trying again at 7:20 PM"]);
    expect(card.names()).toEqual(["Cancel", "View in Providers"]);
    await card.press("Cancel");
    expect(card.sent).toEqual([
      { type: "sendAtReset", key: "chat-1", runId: "run-1", cancel: true },
    ]);
  });

  it("#5899: with its card closed, the line in its place still says when it goes", async () => {
    // Recorded before turns named their subscription: the ordinary card, which can be closed.
    const { subscription: _, ...unnamed } = error;
    const waiting = { error: unnamed, atReset: { at: RESET, state: "waiting" as const } };
    const card = await drawn({ run: waiting });
    expect(card.names()).toContain("Cancel");
    await card.press(CLOSE);
    expect(card.sent).toEqual([]);
    expect(card.names()).toEqual([expect.stringMatching(/. · Trying again at 7:20 PM$/)]);
  });

  it("#5276: a move to another plan can be made while it waits; then nothing waits and Try again stands", async () => {
    const atReset = { at: RESET, state: "waiting" as const };
    const waits = await drawn({ run: { atReset }, other: "there" });
    const move = waits.names().find((name) => name.startsWith("Move to"))!;
    expect(waits.names()).toEqual(["Cancel", move, "View in Providers"]);
    await waits.press(move);
    expect(waits.sent).toMatchObject([{ type: "changeBotAccount", account: "claude:work" }]);
    // The engine's record says then that nothing waits (`retry.test.ts`).
    const moved = await drawn({ other: "moved" });
    expect(moved.status()).toEqual([]);
    expect(moved.names()).toEqual(["Try again"]);
  });

  it("#5276: a refused press says the engine's words, and stays", async () => {
    const card = await drawn({ refuse: "That limit has no reset still to come." });
    await card.press(TRY);
    expect(card.words()).toContain("That limit has no reset still to come.");
    expect(card.names()).toContain(TRY);
  });

  it.each<[string, Given]>([
    ["no reset time is known", { run: { error: { message: "Used up.", kind: "usage-limit" } } }],
    ["the reset has passed", { now: RESET + 1 }],
    ["the engine can't", { on: { sendsAtReset: false } }],
    ["this device may only read", { on: { canOperate: false } }],
    ["something was said since", { later: [{ ...failed, id: "run-2", state: "completed" }] }],
    ["another bot's message started it", { item: { sender: "bot" } }],
    ["it is a routine's", { item: { sender: "check-in", routineId: "backup" } }],
  ])("#5276: isn't offered where %s", async (_, given) => {
    expect((await drawn(given)).names().join()).not.toMatch(/Try again at/u);
  });

  it("#5276: past its time it still waits, with no Try again, until the engine says what became of it", async () => {
    const atReset = { at: RESET, state: "waiting" as const };
    // Also on the day after, with an engine that can't be reached.
    const away = { status: "disconnected" as const };
    for (const given of [{ now: RESET + 1 }, { now: RESET + 26 * 3_600_000, on: away }]) {
      const card = await drawn({ run: { atReset }, ...given });
      expect(card.status()).toEqual(["Trying again at 7:20 PM"]);
      expect(card.names()).toContain("Cancel");
      expect(card.names()).not.toContain("Try again");
    }
    const card = await drawn({ run: { atReset }, now: RESET + 1 });
    await card.becomes({ atReset: { at: RESET, state: "sent" } });
    expect(card.words()).toEqual(["Tried again at 7:20 PM"]);
  });

  it("#5276: focus goes to Cancel once it waits, and back; the status is there before it speaks", async () => {
    const card = await drawn();
    expect(card.status()).toEqual([""]);
    await card.press(TRY);
    expect(card.focused).toEqual([]);
    await card.becomes({ atReset: { at: RESET, state: "waiting" } });
    expect(card.status()).toEqual(["Trying again at 7:20 PM"]);
    expect(card.focused).toEqual(["cancel-at-reset"]);
    await card.press("Cancel");
    await card.becomes({});
    expect(card.focused).toEqual(["cancel-at-reset", "try-at-reset"]);
    // Asked for from another device, it takes no focus here.
    await card.becomes({ atReset: { at: RESET, state: "waiting" } });
    expect(card.focused).toHaveLength(2);
    const refused = await drawn({ refuse: "Not now." });
    await refused.press(TRY);
    expect(refused.focused).toEqual(["try-at-reset"]);
  });

  it("#5276: once it went, the first message says when, also on a later day, and no card stays", async () => {
    for (const now of [RESET + 60_000, RESET + 26 * 3_600_000]) {
      const note = await drawn({ run: { atReset: { at: RESET, state: "sent" } }, now });
      expect(note.words()).toEqual(["Tried again at 7:20 PM"]);
      expect(note.names()).toEqual([]);
    }
  });

  it("#5276: one the engine missed, or its bot couldn't run, says so with Try again", async () => {
    const now = RESET + 3_600_000;
    // Its bots run in the app, on the background engine, or on another computer.
    const inApp = { scopes: ["owner"] };
    const background = { ...inApp, backgroundEngine: { app: "on" } };
    for (const [on, why] of [
      [inApp, "this Mac was asleep or Clawtrate was closed"],
      [background, "this Mac was away"],
      [{ computer: "studio" }, "studio was away"],
    ] as const) {
      const run = { atReset: { at: RESET, state: "missed" as const } };
      const missed = await drawn({ run, now, on: on as unknown as Partial<ConnectionState> });
      expect(missed.words()).toContain(`Not tried again: ${why} at 7:20 PM.`);
      expect(missed.names()).toContain("Try again");
    }
    const not = await drawn({ run: { atReset: { at: RESET, state: "not-sent" } }, now });
    expect(not.words()).toContain("Not tried again: Ada couldn't run at 7:20 PM.");
    expect(not.names()).toContain("Try again");
  });
});

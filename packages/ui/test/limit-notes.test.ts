// The notes above the composer for a subscription's limit near or at its end, drawn from what a
// scripted engine recorded, and what closing one, moving the bot or a new reading does to them.
import { initialState, type Bot, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import type { ShellSubscription } from "@clawtrate/engine/wire";
import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { foldUsage } from "../../engine-client/src/fold/usage.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { UsageNotes } from "../src/usage/ConversationUsage.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const NOW = new Date(2026, 11, 28, 4, 14).getTime();
const RESET = new Date(2026, 11, 28, 9, 0).toISOString();
const NAMES = { home: "Home", work: "Work", spare: "Spare" };
type Id = keyof typeof NAMES;

/** A named Codex subscription's five-hour limit, read at `readAt`, as the engine's shell has it. */
const plan = (id: Id, usedPercent: number, readAt = NOW): ShellSubscription => ({
  id,
  agent: "codex",
  name: NAMES[id],
  isDefault: false,
  homeChanged: false,
  limits: {
    windows: [
      { id: "primary", usedPercent, resetsAt: RESET, windowMinutes: 300, recordedAt: readAt },
    ],
    seenAt: readAt,
  },
  out: null,
  models: [],
  modelsListed: false,
  modelsAt: null,
});

/** The notes in Ada's chat, while the engine has `plans` and Ada runs on `on`. */
async function chat(plans: ShellSubscription[], on: Id, more: Partial<Bot> = {}) {
  vi.useFakeTimers({ now: NOW });
  onTestFinished(() => void vi.useRealTimers());
  const stateOf = (plans: ShellSubscription[], on: Id): ClawtrateState =>
    foldUsage(
      {
        ...initialState,
        accounts: {
          ...initialState.accounts,
          accounts: plans.map(({ id, name }) => ({
            id: `codex:${id}`,
            provider: "codex",
            label: name,
            status: "ok",
          })),
          bindings: [{ botId: "ada", provider: "codex", account: `codex:${on}` }],
        },
      } as unknown as ClawtrateState,
      plans,
    );
  let state = stateOf(plans, on);
  const listeners = new Set<() => void>();
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invoke: () => Promise.resolve(),
    send: () => {},
  } as unknown as ClawtrateBridge;
  const bot = { id: "ada", name: "Ada", ...more } as Bot;
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, { bridge, children: createElement(UsageNotes, { bot }) }),
    );
  });
  const notes = () => tree.root.findAll((node) => node.props["data-testid"] === "limit-note");
  const wordsOf = (note: Parameters<typeof textOf>[0]) => textOf(note).replace(/\s/gu, " ");
  return {
    words: () => notes().map(wordsOf),
    /** The engine's record changes, or the bot moves. */
    becomes: (plans: ShellSubscription[], on: Id) =>
      act(async () => {
        state = stateOf(plans, on);
        for (const listener of listeners) listener();
      }),
    close: (name: string) =>
      act(async () => {
        const note = notes().find((each) => wordsOf(each).includes(name))!;
        const [button] = note.findAll((node) => node.props["aria-label"] === "Close");
        (button!.props.onClick as () => void)();
      }),
  };
}

const of = (name: string) => expect.stringContaining(`Codex · ${name} reports`);

describe("closing a subscription's limit note", () => {
  it("#6733: another subscription's shows, at the same percentage and reset", async () => {
    const ada = await chat([plan("home", 100), plan("work", 40)], "home");
    expect(ada.words()).toEqual([of("Home")]);
    await ada.close("Home");
    expect(ada.words()).toEqual([]);
    await ada.becomes([plan("home", 100), plan("work", 100)], "work");
    expect(ada.words()).toEqual([of("Work")]);
  });

  it("#6733: it stays closed after the bot moves away and back, until its figure changes", async () => {
    const ada = await chat([plan("home", 95), plan("work", 40)], "home");
    await ada.close("Home");
    await ada.becomes([plan("home", 95), plan("work", 40)], "work");
    await ada.becomes([plan("home", 95), plan("work", 40)], "home");
    expect(ada.words()).toEqual([]);
    await ada.becomes([plan("home", 96), plan("work", 40)], "home");
    expect(ada.words()).toEqual([of("Home")]);
  });
});

describe("whose limits a chat warns about", () => {
  const plans = [plan("home", 100), plan("work", 95), plan("spare", 14)];

  it("#6732: only the subscription the bot runs on, and the note follows a move", async () => {
    const ada = await chat(plans, "spare");
    expect(ada.words()).toEqual([]);
    await ada.becomes(plans, "home");
    expect(ada.words()).toEqual([of("Home")]);
    await ada.becomes(plans, "work");
    expect(ada.words()).toEqual([of("Work")]);
    await ada.becomes(plans, "spare");
    expect(ada.words()).toEqual([]);
  });

  it("#6732: none of this computer's for a bot on another machine or with none chosen", async () => {
    expect((await chat(plans, "home")).words()).toEqual([of("Home")]);
    expect((await chat(plans, "home", { worksOn: "studio" })).words()).toEqual([]);
    expect((await chat(plans, "home", { needsSubscription: true })).words()).toEqual([]);
  });
});

describe("the time in a limit note", () => {
  it("#7185: the chat drops only the limit that resets without a new reading", async () => {
    const home = plan("home", 100);
    const first = { ...home.limits!.windows[0]!, resetsAt: new Date(NOW + 10_000).toISOString() };
    const weekly = { id: "secondary", usedPercent: 95, windowMinutes: 10_080, recordedAt: NOW };
    const ada = await chat(
      [{ ...home, limits: { seenAt: NOW, windows: [first, weekly] } }],
      "home",
    );
    expect(ada.words()).toHaveLength(2);
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(ada.words()).toEqual([expect.stringContaining("95% of its weekly limit used")]);
  });

  const at = (day: number, hour: number, minute: number) =>
    new Date(2026, 11, day, hour, minute).getTime();
  const reached = (when: string) => [
    `Codex · Home reports its 5-hour limit reached, as of ${when}. It resets Dec 28.`,
  ];

  it("#6734: is its own reading's, whatever another subscription's is", async () => {
    const work = plan("work", 40, at(28, 4, 12));
    const ada = await chat([plan("home", 42, at(28, 4, 13)), work], "home");
    expect(ada.words()).toEqual([]);
    const used = plan("home", 100, at(28, 4, 14));
    await ada.becomes([used, work], "home");
    expect(ada.words()).toEqual(reached("4:14 AM"));
    // Only the other one is read again.
    await ada.becomes([used, plan("work", 41, at(28, 4, 20))], "home");
    expect(ada.words()).toEqual(reached("4:14 AM"));
    // Its own is read again.
    await ada.becomes([plan("home", 100, at(28, 4, 21)), work], "home");
    expect(ada.words()).toEqual(reached("4:21 AM"));
  });

  it("#6734: is left out on an older record, whatever its subscription's other limit says", async () => {
    // The five-hour limit kept no time of its own; the weekly one was read just now.
    const old = plan("home", 100);
    const { seenAt, windows } = old.limits!;
    const { recordedAt: _, ...untimed } = windows[0]!;
    const weekly = { id: "secondary", usedPercent: 95, windowMinutes: 10_080, recordedAt: seenAt };
    const ada = await chat([{ ...old, limits: { seenAt, windows: [untimed, weekly] } }], "home");
    expect(ada.words()).toEqual([
      "Codex · Home reports its 5-hour limit reached. It resets Dec 28.",
      "Codex · Home reports 95% of its weekly limit used, as of 4:14 AM.",
    ]);
    // Read again, it has a time of its own.
    await ada.becomes([plan("home", 100, at(28, 4, 16))], "home");
    expect(ada.words()).toEqual(reached("4:16 AM"));
  });

  it("#6734: has its day when it was read before today", async () => {
    const ada = await chat([plan("home", 100, at(27, 23, 50)), plan("work", 40)], "home");
    expect(ada.words()).toEqual(reached("Dec 27, 11:50 PM"));
  });
});

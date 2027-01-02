// What the row of a waiting message says it waits for, drawn in the three places that have one.
// Every bot and chat is made up.
import {
  emptyActivity,
  initialState,
  newRun,
  type ApprovalCard,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type Run,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { MAX_LANES } from "../../engine/src/index.ts";
import { queuedWords } from "../src/live.ts";
import { PLACES, useWaitsFor } from "../src/queued-on.ts";

// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { update(element: unknown): void; unmount(): void; toJSON(): unknown };
  act(work: () => void): void;
};

const NOW = Date.parse("2026-12-10T12:00:00Z");
beforeEach(() => void vi.useFakeTimers({ now: NOW }));
afterEach(() => void vi.useRealTimers());

const DONE = "Sends when it's done";
const engine: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  engine: true,
  canOperate: true,
  canAnswer: true,
};
const run = (more: Partial<Run>): Run => ({
  ...newRun("r1", { state: "running", origin: "local", bound: true }, NOW - 9000),
  ...more,
});
const chat = (runs: Run[], approvals: Partial<ApprovalCard>[] = []): Transcript =>
  ({
    ...emptyActivity,
    ...{ sessionKey: "t1", status: "ready", items: [], outbox: [], loadedAt: 1, runs, approvals },
  }) as unknown as Transcript;
const asks = run({
  state: "waiting",
  pendingCards: [{ id: "a1", kind: "approval", since: NOW }],
});
const finished = run({ state: "completed", endedAt: NOW });
const stoppedByItself = run({
  state: "failed",
  endedAt: NOW,
  error: { kind: "process-ended", message: "Codex stopped unexpectedly" } as never,
});

function row(
  transcript: Transcript | undefined,
  { away = false, ...more }: Partial<ClawtrateState> & { away?: boolean } = {},
) {
  let state: ClawtrateState = { ...initialState, connection: engine, ...more };
  const listeners = new Set<() => void>();
  const bridge = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as ClawtrateBridge;
  const Words = ({ of }: { of: Transcript | undefined }) => {
    const held = useClawtrateState().runsHeld === true;
    return useWaitsFor(of, away) ?? queuedWords(held);
  };
  const drawn = (of: Transcript | undefined) =>
    createElement(BridgeProvider, { bridge, children: createElement(Words, { of }) });
  let view!: ReturnType<typeof create>;
  act(() => void (view = create(drawn(transcript))));
  onTestFinished(() => act(() => view.unmount()));
  return {
    says: () => view.toJSON(),
    later: (ms: number) => act(() => void vi.advanceTimersByTime(ms)),
    shows: (next: Transcript) => act(() => view.update(drawn(next))),
    set: (next: Partial<ClawtrateState>) =>
      act(() => {
        state = { ...state, ...next };
        for (const listener of [...listeners]) listener();
      }),
  };
}

it("#9545: a message behind a run at work still sends when it's done", () => {
  const waiting = row(chat([run({ state: "running" })]));
  waiting.later(60_000);
  expect(waiting.says()).toBe(DONE);
});

it("#9545: a message behind a run that waits for a yes says so, until the yes is given", () => {
  const waiting = row(chat([asks], [{ id: "a1" }]));
  expect(waiting.says()).toBe("Waiting for your approval");
  waiting.shows(chat([run({ state: "running" })]));
  expect(waiting.says()).toBe(DONE);
});

it("#9545: nobody is told of an approval they can't give", () => {
  const card = (you: ApprovalCard["you"]) => chat([asks], [{ id: "a1", ...(you && { you }) }]);
  const team = (answer: boolean) => ({ team: true, answer }) as NonNullable<ApprovalCard["you"]>;
  expect(row(card(team(true))).says()).toBe("Waiting for your approval");
  expect(row(card(team(false))).says()).toBe(DONE);
  // A device that only reads; and a card this app doesn't have.
  const reads = { connection: { ...engine, canAnswer: false } };
  expect(row(card(undefined), reads).says()).toBe(DONE);
  expect(row(chat([asks])).says()).toBe(DONE);
});

it("#9545: a question isn't called an approval", () => {
  const question = run({
    state: "waiting",
    pendingCards: [{ id: "q1", kind: "question", since: NOW }],
  });
  expect(row(chat([question])).says()).toBe(DONE);
});

const others = (running: number, more: Partial<Task> = {}) => ({
  tasksByBot: {
    ada: Array.from(
      { length: running },
      (_, n) => ({ key: `other-${n}`, status: "running", ...more }) as Task,
    ),
  },
});

it("#9545: a message waits for its turn only while other chats take every place", () => {
  // The engine's own number.
  expect(PLACES).toBe(MAX_LANES);
  const waiting = row(chat([finished]), others(PLACES));
  expect(waiting.says()).toBe("Waiting for its turn");
  waiting.set(others(PLACES - 1));
  expect(waiting.says()).toBe(DONE);
  // A new chat's first message too. A chat that waits for a person takes no place.
  expect(row(chat([]), others(PLACES)).says()).toBe("Waiting for its turn");
  expect(row(chat([]), others(PLACES, { status: "waiting" })).says()).toBe(DONE);
  // Nor does one that waits for somebody else, which the engine tells this person as running.
  const theirs = row(chat([]), others(PLACES, { waitsForOthers: true }));
  expect(theirs.says()).toBe(DONE);
  // Behind this chat's own run it isn't the places that hold it; nor does it count itself.
  expect(row(chat([run({ state: "running" })]), others(PLACES)).says()).toBe(DONE);
  const own = others(PLACES);
  own.tasksByBot.ada[0]!.key = "t1";
  expect(row(chat([finished]), own).says()).toBe(DONE);
});

it("#9545: with nothing ahead of it, a message whose run is slow to start never says that it waits for its turn", () => {
  const waiting = row(chat([finished]), others(1));
  waiting.later(5 * 60_000);
  expect(waiting.says()).toBe(DONE);
});

it("#9545: after its agent program stopped by itself, a message says that it starts again, for the minute that is true", () => {
  const waiting = row(chat([stoppedByItself]));
  expect(waiting.says()).toBe("Starts again in a moment");
  waiting.later(59_000);
  expect(waiting.says()).toBe("Starts again in a moment");
  waiting.later(1000);
  expect(waiting.says()).toBe(DONE);
  // Opened long after.
  const late = row(chat([{ ...stoppedByItself, endedAt: NOW - 60_000 }]));
  expect(late.says()).toBe(DONE);
});

it("#9545: an update comes first, and what may be old or another bot's says nothing new", () => {
  const held = row(chat([asks], [{ id: "a1" }]), { runsHeld: true });
  expect(held.says()).toBe("Sends after the update");
  held.set({ runsHeld: undefined as never });
  expect(held.says()).toBe("Waiting for your approval");
  const away = row(chat([finished]), { away: true, ...others(PLACES) });
  expect(away.says()).toBe(DONE);
  expect(row(chat([asks], [{ id: "a1" }]), { away: true }).says()).toBe(DONE);
  const { engine: _engine, ...openClaw } = engine;
  const gateway = row(chat([finished]), { connection: openClaw, ...others(PLACES) });
  expect(gateway.says()).toBe(DONE);
});

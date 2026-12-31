// The end of a bot team's chat whose routine the engine holds (#6496), in the real conversation: the
// line that said it was scheduled stays, and one after it says it is paused. Made-up chats.
import {
  emptyActivity,
  initialRoutinesState,
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Routine,
  type RoutinesState,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { BriefShellContext } from "../src/brief/BriefReply.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { Conversation } from "../src/Conversation.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();
beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  const getElementById = () => ({ scrollIntoView: () => {} });
  Object.assign(globalThis.document, { createElement: element, getElementById });
  Object.assign(globalThis, { innerHeight: 900, cancelAnimationFrame: () => {} });
});

/** Sat Dec 26, noon in New York. */
const NOW = Date.UTC(2026, 11, 26, 17);
const DUE = Date.UTC(2026, 11, 26, 13);
beforeEach(() => void vi.spyOn(Date, "now").mockReturnValue(NOW));

const OTTO = { id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot;
const SCHEDULED = "Otto scheduled “Morning check”.";
const held = {
  ...{ id: "r1", botId: "otto", name: "Morning check", enabled: false, pausedReason: "team" },
  ...{ target: "other", sharedSessionKey: "garden", nextRunAt: null, lastRunAt: DUE + 900 },
  ...{ lastStatus: "error", lastFailure: "not-started", lastDueAt: DUE, runningAt: null },
  schedule: { kind: "cron", expr: "0 8 * * *", tz: "America/New_York", everyMs: null, at: null },
} as unknown as Routine;

let shown: Renderer | null = null;
afterEach(async () => {
  await act(() => shown?.unmount());
  shown = null;
});

/** The chat `key`, both of whose names are Garden, while the engine lists `routine`. */
async function chat(routine: Routine, key = "garden", status: RoutinesState["status"] = "loaded") {
  const task = { key, botId: "otto", title: "Garden", status: "idle", updatedAt: DUE } as Task;
  const state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      briefRoutines: true,
      routineGuards: true,
      ...{ status: "connected", engine: true, canOperate: true, canManage: true, connectedAt: 1 },
    },
    bots: [OTTO],
    tasksByBot: { otto: [task] },
    routines: { ...initialRoutinesState, status, routines: [routine] },
  };
  const said = { id: "said", messageId: "said", role: "system", timestamp: DUE, model: null };
  const items = [{ ...said, blocks: [{ kind: "text", text: SCHEDULED }] }] as TranscriptItem[];
  if (routine.purpose === "brief") {
    items.push({
      ...said,
      id: "brief",
      messageId: "brief",
      role: "assistant",
      blocks: [{ kind: "text", text: "Garden brief" }],
      routineBrief: {
        routineId: routine.id,
        title: "Garden brief",
        needsYou: [],
        today: [],
        overnight: [],
        read: { since: DUE, bots: 1 },
      },
    });
  }
  const transcript = {
    ...emptyActivity,
    ...{ linkedRuns: {}, interSession: [], mcpTools: {}, sessionKey: key, status: "ready" },
    ...{ items, runs: [], outbox: [], error: null, hasMore: false, live: null, loadedAt: NOW },
  } as unknown as Transcript;
  const opened: object[] = [];
  const shell = { openRoutine: (each: object) => void opened.push(each), closeTask: () => {} };
  const writes: BridgeCommand[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: BridgeCommand) => {
      if (command.type === "readRoutine") return routine;
      if (command.type === "setRoutineEnabled") {
        writes.push(command);
        return { status: "refused", error: "Please check the routine." };
      }
      return new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  const props = {
    ...{ task, bot: OTTO, taskCount: 1, discovery: state.discovery, transcript },
    ...{ openError: null, panelOpen: false, strip: null, refreshNote: false },
    ...{ interactive: true, connection: state.connection, online: true, current: true },
    ...{ onTogglePanel() {}, onOpenPanel() {}, onBack() {}, onReload() {} },
  };
  await act(async () => {
    shown = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(
          BriefShellContext.Provider,
          { value: shell },
          createElement(Conversation, props as never),
        ),
      }),
    );
  });
  const drawn = shown!.root.findAll(({ type }) => typeof type === "string");
  const lines = drawn.filter(({ props }) => props["data-testid"] === "held-line");
  return {
    opened,
    writes,
    card: drawn.find(({ props }) => props["data-testid"] === "repeat-paused"),
    lines,
    scheduled: drawn.some(({ props }) => props.children === SCHEDULED),
    words: lines.map((line) => textOf(line.findAll(({ type }) => type === "p")[0]!)),
  };
}

it("#6496: the chat keeps the line that a routine was scheduled and says after it that it is paused, with the way to its page", async () => {
  const { scheduled, words, lines, opened } = await chat(held);
  expect(scheduled).toBe(true);
  expect(words).toEqual([
    "“Morning check” is paused. Its run due Sat Dec 26, 8:00 AM New York time didn't start.",
  ]);
  const [button] = lines[0]!.findAll(({ type }) => type === "button");
  await act(async () => (button!.props.onClick as () => void)());
  expect(opened).toEqual([{ id: "r1", botId: "otto" }]);
});

it("#6496: the chat names no run its record doesn't have", async () => {
  const { lastDueAt: _, ...undated } = held;
  expect((await chat(undated as Routine)).words).toEqual(["“Morning check” is paused."]);
});

it("#6496: another chat of the same name, another pause and a list not read yet say nothing of it", async () => {
  const { pausedReason: _, ...paused } = held;
  for (const [routine, key, status] of [
    [held, "garden-2", "loaded"],
    [paused as Routine, "garden", "loaded"],
    [{ ...held, enabled: true }, "garden", "loaded"],
    [held, "garden", "loading"],
  ] as const) {
    const { scheduled, words } = await chat(routine, key, status);
    expect([scheduled, words]).toEqual([true, []]);
  }
});

const { pausedReason: _, ...paused } = held;
const brief: Routine = { ...paused, purpose: "brief", change: "first" };

for (const reason of [
  { pausedReason: "team" },
  { pausedReason: "team-lost" },
  { unconfirmedTeam: true },
] as const) {
  const pause = "pausedReason" in reason ? reason.pausedReason : "personal pause";
  it(`#6775: See why on a paused brief (${pause}) opens its routine without turning it on`, async () => {
    const { card, opened, writes } = await chat({ ...brief, ...reason });
    const buttons = card!.findAll(({ type }) => type === "button");
    expect(buttons.map(textOf)).toEqual(["See why"]);
    await act(async () => (buttons[0]!.props.onClick as () => void)());
    expect(opened).toEqual([{ id: brief.id, botId: brief.botId }]);
    expect(writes).toEqual([]);
  });
}

it("#6775: an ordinary paused brief offers Turn on in chat and explains a refusal", async () => {
  const { card, opened, writes } = await chat(brief);
  const buttons = card!.findAll(({ type }) => type === "button");
  expect(buttons.map(textOf)).toEqual(["Turn on"]);
  await act(async () => (buttons[0]!.props.onClick as () => void)());
  expect(writes).toMatchObject([{ type: "setRoutineEnabled", id: brief.id, enabled: true }]);
  expect(opened).toEqual([]);
  const [notice] = shown!.root.findAll(({ props }) => props["data-testid"] === "rail-notice");
  expect(textOf(notice!)).toContain("Couldn't turn it on. Please check the routine.");
});

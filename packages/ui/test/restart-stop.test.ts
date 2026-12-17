// A run an earlier engine stopped when it restarted, with no summary of what the restart did, as the
// desktop draws it: one line in plain words with Try again, which sends the run's own message
// again; an approval it was waiting on is closed, and the bot asks again if it still needs to.
// Mounted with a stand-in bridge. A run with the summary: restart-recovery.test.ts.
import {
  emptyActivity,
  initialState,
  newRun,
  type ApprovalCard,
  type BridgeCommand,
  type ClawtrateBridge,
  type QuestionCard,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { questionNote, resolvedView } from "../src/cards/model.ts";
import { RunEnding } from "../src/LiveTurn.tsx";

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAllByProps(props: Record<string, unknown>): Instance[];
  findAllByType(type: string): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = 1_795_000_000_000;
const KEY = "task-1";
const OTTO = { id: "otto", name: "Otto" };

/** A run of the person's message `m1` that worked 2m 12s, then the engine stopped it. */
const stopped = (restarted: boolean): Run => ({
  ...newRun("run-1", { state: "running", origin: "gateway", bound: true }, NOW),
  state: "stopped",
  outcomeKnown: true,
  anchorItemId: "m1",
  startedAt: NOW,
  endedAt: NOW + 132_000,
  ...(restarted ? { restarted: true as const } : {}),
});

const transcript = (run: Run) =>
  ({
    ...emptyActivity,
    sessionKey: KEY,
    status: "ready",
    loadedAt: NOW,
    items: [{ id: "m1", role: "user", text: "Tidy the notes" }],
    runs: [run],
    outbox: [],
    error: null,
    hasMore: false,
  }) as unknown as Transcript;

function mount(run: Run) {
  const invoked: BridgeCommand[] = [];
  const connection = {
    ...initialState.connection,
    status: "connected" as const,
    engine: true as const,
    computer: "this Mac",
    connectedAt: NOW,
  };
  const state = { ...initialState, connection, bots: [OTTO] };
  const bridge = {
    info: { kind: "desktop", version: "test", engine: true },
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: BridgeCommand) => {
      invoked.push(command);
      return { messageId: "m2" };
    },
  } as unknown as ClawtrateBridge;
  let renderer!: Renderer;
  void act(() => {
    renderer = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(RunEnding, {
          run,
          bot: OTTO as never,
          transcript: transcript(run),
          taskKey: KEY,
        }),
      }),
    );
  });
  return { renderer, invoked };
}

const words = (node: unknown): string =>
  node === null || node === undefined || typeof node === "boolean"
    ? ""
    : typeof node === "string" || typeof node === "number"
      ? String(node)
      : Array.isArray(node)
        ? node.map(words).join("")
        : words((node as Instance).props.children);

describe("a run the engine stopped when it restarted", () => {
  it("F-755: says once, in plain words, that the bot stopped when Clawtrate restarted", () => {
    const { renderer } = mount(stopped(true));
    const notes = renderer.root.findAllByProps({ "data-testid": "stop-note" });
    expect(notes).toHaveLength(1);
    // One row: the line, then its Try again.
    const lines = notes[0]!.findAllByType("p");
    expect(lines).toHaveLength(1);
    expect(lines[0]!.findAllByType("b").map(words)).toEqual([
      "Otto stopped when Clawtrate restarted.",
    ]);
    expect(lines[0]!.findAllByType("button").map(words)).toEqual(["Try again"]);
    renderer.unmount();
  });

  it("F-755: Try again sends the run's own message again, through the engine's send again", async () => {
    const { renderer, invoked } = mount(stopped(true));
    const buttons = renderer.root.findAllByType("button");
    expect(buttons.map(words)).toEqual(["Try again"]);
    await act(() => (buttons[0]!.props.onClick as () => void)());
    expect(invoked).toEqual([{ type: "sendAgain", key: KEY, messageId: "m1" }]);
    renderer.unmount();
  });

  it("F-755: one with no message of its own here says the same line, with nothing to send again", () => {
    const { renderer } = mount({ ...stopped(true), anchorItemId: null });
    const note = renderer.root.findAllByProps({ "data-testid": "stop-note" })[0]!;
    expect(words(note)).toBe("Otto stopped when Clawtrate restarted.");
    expect(renderer.root.findAllByType("button")).toHaveLength(0);
    renderer.unmount();
  });

  it("F-755: a run stopped any other way keeps its own note, with no Try again", () => {
    const { renderer } = mount(stopped(false));
    const note = renderer.root.findAllByProps({ "data-testid": "stop-note" })[0]!;
    expect(words(note)).toContain("Stopped after 2m 12s");
    expect(renderer.root.findAllByType("button")).toHaveLength(0);
    renderer.unmount();
  });

  it("F-755: an approval it was waiting on is closed by the restart, and the bot asks again if it still needs to", () => {
    const approval = { status: "closed", kind: "plugin", agentId: "otto" } as ApprovalCard;
    const view = resolvedView(approval, [OTTO as never], OTTO as never, stopped(true));
    expect(view.tag).toBe("Closed");
    expect(view.sentence).toBe(
      "Closed when the engine restarted. Otto will ask again if it still needs to.",
    );
    // Never that nothing was done: what happened is not known.
    expect(view.sentence).not.toContain("Nothing was done");
    // A question stays open for its answer; one closed any other way keeps its words.
    const question = { status: "closed" } as QuestionCard;
    expect(questionNote(question, stopped(true))).toBe("Closed: the run ended");
    // Any other ended run keeps its words.
    expect(resolvedView(approval, [OTTO as never], OTTO as never, stopped(false)).tag).toBe(
      "Closed: the run ended",
    );
  });
});

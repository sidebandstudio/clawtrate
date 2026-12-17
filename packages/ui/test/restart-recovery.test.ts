// What a restart did to a run, as the desktop draws it from the record's summary (`Run.recovery`):
// a run whose message never reached its agent that a limit kept back keeps its note and Try again,
// with why under it; work whose outcome is unknown says it couldn't continue, offers Review work
// and, for an action with no result, to check it; a question waits for its answer; a run its agent
// took again says it picked up where it left off. Mounted with a stand-in bridge.
import {
  emptyActivity,
  type ApprovalCard,
  initialState,
  newRun,
  type BridgeCommand,
  type ClawtrateBridge,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { resolvedView } from "../src/cards/model.ts";
import { recoveryReasonLine, restartNoteOf } from "../src/live.ts";
import { ResumedNote, RunEnding } from "../src/LiveTurn.tsx";

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAllByProps(props: Record<string, unknown>): Instance[];
  findAllByType(type: string): Instance[];
};
type Renderer = { root: Instance; unmount(): void; toJSON(): unknown };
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

const recovered = (
  recovery: NonNullable<Run["recovery"]>,
  state: Run["state"] = "stopped",
): Run => ({
  ...stopped(state === "stopped"),
  state,
  recovery,
});

describe("a run a restart found at work", () => {
  it("whose message never reached its agent, kept back by a limit: today's note and Try again, and why under it", () => {
    const { renderer } = mount(recovered({ outcome: "not-resumed", reasons: ["model", "folder"] }));
    const note = renderer.root.findAllByProps({ "data-testid": "stop-note" })[0]!;
    const lines = note.findAllByType("p");
    expect(lines[0]!.findAllByType("b").map(words)).toEqual([
      "Otto stopped when Clawtrate restarted.",
    ]);
    expect(lines[0]!.findAllByType("button").map(words)).toEqual(["Try again"]);
    expect(renderer.root.findAllByProps({ "data-testid": "restart-line" }).map(words)).toEqual([
      "Not resumed: its model and folder changed while the engine was off.",
    ]);
    // The reason is in view: nothing points to Details for it.
    expect(words(note)).not.toContain("The reason is under Details.");
    renderer.unmount();
  });

  it("whose outcome is unknown: it couldn't continue, to check the last action, with Review work and no Try again", () => {
    const { renderer } = mount(
      recovered({ outcome: "unknown", action: true, review: { step: "c1" } }),
    );
    const note = renderer.root.findAllByProps({ "data-testid": "stop-note" })[0]!;
    expect(note.findAllByType("b").map(words)).toEqual([
      "Otto couldn't continue after the engine restarted.",
    ]);
    expect(renderer.root.findAllByProps({ "data-testid": "restart-line" }).map(words)).toEqual([
      "Check whether the last action finished.",
    ]);
    expect(renderer.root.findAllByType("button").map(words)).toEqual(["Review work"]);
    renderer.unmount();
  });

  it("whose outcome is unknown with no action left open: no line about one; a reason reads as its own sentence", () => {
    const { renderer } = mount(
      recovered({ outcome: "unknown", reasons: ["model"], review: { message: "u1/r1" } }),
    );
    expect(renderer.root.findAllByProps({ "data-testid": "restart-line" }).map(words)).toEqual([
      "Its model changed while the engine was off.",
    ]);
    expect(renderer.root.findAllByType("button").map(words)).toEqual(["Review work"]);
    renderer.unmount();
  });

  it("asking a question: no line of its own, as its card and the bar that says it asked show it", () => {
    const { renderer } = mount(recovered({ outcome: "waiting" }));
    expect(renderer.root.findAllByProps({ "data-testid": "stop-note" })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ "data-testid": "restart-line" })).toHaveLength(0);
    expect(renderer.root.findAllByType("button")).toHaveLength(0);
    renderer.unmount();
  });

  it("an approval it was waiting on: closed by the restart; only a run put back says its bot will ask again", () => {
    const approval = { status: "closed", kind: "plugin", agentId: "otto" } as ApprovalCard;
    const view = (recovery: NonNullable<Run["recovery"]>) =>
      resolvedView(approval, [OTTO as never], OTTO as never, recovered(recovery));
    expect(view({ outcome: "unknown" })).toMatchObject({
      tag: "Closed",
      sentence: "Closed when the engine restarted.",
    });
    for (const outcome of ["resumed", "not-resumed"] as const) {
      expect(view({ outcome }).sentence).toBe(
        "Closed when the engine restarted. Otto will ask again if it still needs to.",
      );
    }
    expect(view({ outcome: "unknown" }).sentence).not.toContain("Nothing was done");
  });

  it("its agent took again: one quiet line, once it did, and none while it only waited; never a stop note", async () => {
    const drawn = async (run: Run) => {
      let renderer!: Renderer;
      await act(() => {
        renderer = create(createElement(ResumedNote, { run, bot: OTTO }));
      });
      const json = JSON.stringify(renderer.toJSON());
      renderer.unmount();
      return json;
    };
    const took = await drawn(recovered({ outcome: "resumed" }, "completed"));
    expect(took).toContain("Otto picked up where it left off after the engine restarted.");
    expect(took).toContain('"data-testid":"restart-note"');
    expect(await drawn({ ...stopped(false), state: "running" })).toBe("null");
    const { renderer } = mount(recovered({ outcome: "resumed" }, "completed"));
    expect(renderer.root.findAllByProps({ "data-testid": "stop-note" })).toHaveLength(0);
    renderer.unmount();
  });
});

describe("why a restart didn't carry a run on", () => {
  it("is each reason in Product's words, joined with and, with or without its prefix", () => {
    expect(recoveryReasonLine(["account"], true)).toBe(
      "Not resumed: its account changed while the engine was off.",
    );
    expect(recoveryReasonLine(["model", "account", "folder"], true)).toBe(
      "Not resumed: its model, account and folder changed while the engine was off.",
    );
    expect(recoveryReasonLine(["time-limit"], true)).toBe(
      "Not resumed: its time limit passed while the engine was off.",
    );
    expect(recoveryReasonLine(["restarts"], true)).toBe(
      "Not resumed: the engine restarted three times in five minutes.",
    );
    expect(recoveryReasonLine(["time-limit"], false)).toBe(
      "Its time limit passed while the engine was off.",
    );
    expect(recoveryReasonLine(["restarts"], false)).toBe(
      "The engine restarted three times in five minutes.",
    );
    expect(recoveryReasonLine([], true)).toBeUndefined();
  });

  it("is nothing for a run with no summary: an earlier engine's restart stop is drawn as it was", () => {
    expect(restartNoteOf(stopped(true), "Otto")).toBeUndefined();
  });
});

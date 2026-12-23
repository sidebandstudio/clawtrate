// The receipt of a memory a bot replaced, on iPhone (#3736): the row after the run line, its
// words as the Mac's, and Undo, which the engine may refuse. Bots and memories are made up.
import {
  emptyActivity,
  initialState,
  newRun,
  type Bot,
  type BridgeCommand,
  type ClawtrateState,
  type MemoryChange,
  type Run,
  type Step,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryReceipt } from "../src/components/MemoryReceipt.tsx";
import { endingRows, type MemoryReceiptRow } from "../src/presentation/endings.ts";
import { receiptView } from "../src/presentation/memory.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

const announced = vi.hoisted(() => [] as string[]);
vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    announceForAccessibility: (words: string) => announced.push(words),
    announceForAccessibilityWithOptions: () => {},
    isReduceMotionEnabled: async () => true,
  },
  useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/runtime.ts", () => ({
  useRuntime: () => ({ send, client: { store: { get: () => state } }, redact: (t: string) => t }),
}));

const KEY = "agent:pip:task-1";
const pip = { id: "pip", name: "Pip" } as Bot;
const june = { id: "june", name: "June" } as Bot;
const otto = { id: "otto", name: "Otto", usesProfile: false } as Bot;
const send = vi.fn<(command: BridgeCommand) => Promise<unknown>>();
let state: ClawtrateState = {
  ...initialState,
  bots: [pip, june, otto],
  tasksByBot: { pip: [{ key: KEY, botId: "pip" } as Task] },
  connection: { ...initialState.connection, status: "connected", canManage: true },
};

const replaced = (extra: Partial<Step> = {}) =>
  ({
    id: "tool:call-1",
    kind: "tool",
    toolCallId: "call-1",
    name: "replace_memory",
    status: "done",
    engineTool: "replace_memory",
    engineTitle: "Meets on Mondays at five",
    ...extra,
  }) as Step;
const run = (steps: Step[], runState: Run["state"] = "completed"): Run => ({
  ...newRun("turn-1", { state: runState, origin: "local", bound: true }, 1),
  outcomeKnown: true,
  steps,
});
const transcript = (runs: Run[]): Transcript => ({
  ...emptyActivity,
  linkedRuns: {},
  interSession: [],
  mcpTools: {},
  sessionKey: KEY,
  status: "ready",
  items: [],
  error: null,
  hasMore: false,
  live: null,
  loadedAt: 1,
  runs,
});
const NOW = Date.UTC(2026, 11, 20, 12);
const change = (extra: Partial<MemoryChange> = {}): MemoryChange => ({
  scope: "bot",
  file: "MEMORY.md",
  was: { text: "Meets on Mondays at noon", source: { by: "person" }, updatedAt: NOW },
  text: "Meets on Mondays at five",
  source: { by: "bot", botId: "pip", taskId: "task-1", turnId: "turn-1" },
  at: NOW,
  state: "done",
  current: "Meets on Mondays at five",
  reaches: true,
  ...extra,
});

describe("#3736: a memory a bot replaced, on iPhone", () => {
  it("a finished run that replaced a memory has its receipt after the run line; one that found it already, failed, or goes on has none", () => {
    const done = run([replaced()]);
    const rows = endingRows(done, transcript([done]), "Pip", true);
    expect(rows.map((row) => row.kind)).toEqual(["run-line", "memory-receipt"]);
    expect(rows[1]).toMatchObject({ runId: "turn-1", writes: true });
    for (const step of [replaced({ existed: true }), replaced({ status: "failed" })]) {
      const other = run([step]);
      expect(endingRows(other, transcript([other]), "Pip", true).map((row) => row.kind)).toEqual([
        "run-line",
      ]);
    }
    const going = run([replaced()], "running");
    expect(endingRows(going, transcript([going]), "Pip", true)).toEqual([]);
  });

  it("says what it was and who saved it, what it is, where it applies and who gets it, as the Mac does", () => {
    const view = receiptView(change(), "pip", state.bots, true, NOW);
    expect(view).toEqual({
      title: "Pip updated what it remembers.",
      values: [
        {
          label: "Before",
          text: "Meets on Mondays at noon",
          old: true,
          saved: "You saved this today.",
        },
        { label: "Now", text: "Meets on Mondays at five", old: false, saved: null },
      ],
      differs: null,
      line: "Only Pip gets this, from its next run.",
      undo: "Undo: Pip updated Meets on Mondays at five",
    });
    // The profile names the bots that use it; Otto has it off.
    expect(receiptView(change({ scope: "personal" }), "pip", state.bots, true, NOW).line).toBe(
      "Pip and June use your profile, and get this from their next runs.",
    );
    expect(receiptView(change({ scope: "task" }), "pip", state.bots, true, NOW).title).toBe(
      "Pip updated its notes for this conversation.",
    );
    // No Undo where this device can't write.
    expect(receiptView(change(), "pip", state.bots, false, NOW).undo).toBeNull();
  });

  it("once undone the old text stands again, and after a newer edit the line names it with no Undo", () => {
    const undone = receiptView(change({ state: "undone" }), "pip", state.bots, true, NOW);
    expect(undone.values.map(({ label, old }) => [label, old])).toEqual([
      ["Now", false],
      ["Undone", true],
    ]);
    expect(undone.line).toBe("Undone. It's back to what it was.");
    expect(undone.undo).toBeNull();
    const changed = receiptView(
      change({ state: "changed", current: "Meets on Tuesdays" }),
      "pip",
      state.bots,
      true,
      NOW,
    );
    expect(changed.values[1]!.label).toBe("Pip's update");
    expect(changed.line).toBe("It's been changed since. It now says “Meets on Tuesdays”.");
    expect(changed.undo).toBeNull();
  });

  describe("Undo", () => {
    let view: ReactTestRenderer | undefined;
    afterEach(async () => {
      await act(async () => view?.unmount());
      view = undefined;
      send.mockReset();
      announced.length = 0;
    });
    const row: MemoryReceiptRow = {
      kind: "memory-receipt",
      id: "memory-receipt:tool:call-1",
      runId: "turn-1",
      step: replaced(),
      writes: true,
    };
    const open = async () => {
      await act(async () => {
        view = create(
          createElement(
            ThemeContext.Provider,
            { value: themeFor("light") },
            createElement(MemoryReceipt, { row, taskKey: KEY }),
          ),
        );
      });
      return view!.root;
    };
    const byId = (root: ReactTestInstance, id: string) =>
      root.findAll((node) => node.props.testID === id && typeof node.type === "string");
    const text = (root: ReactTestInstance, id: string) =>
      byId(root, id)
        .flatMap((node) => node.findAll((each) => each.type === ("Text" as never)))
        .map((node) => [node.props.children].flat().join(""))
        .join("");
    const press = async (root: ReactTestInstance) => {
      const [button] = root.findAll(
        (node) => node.props.testID === "memory-receipt-undo" && !!node.props.onPress,
      );
      await act(async () => button!.props.onPress({ nativeEvent: {} }));
    };

    it("puts back what the item was, reads the change again and says so", async () => {
      let now = change();
      send.mockImplementation(async (command) => {
        if (command.type === "undoMemoryChange") now = change({ state: "undone" });
        return now;
      });
      const root = await open();
      expect(send.mock.calls[0]![0]).toEqual({
        type: "readMemoryChange",
        botId: "pip",
        turnId: "turn-1",
        itemId: "call-1",
        text: "Meets on Mondays at five",
      });
      expect(text(root, "memory-receipt-line")).toBe("Only Pip gets this, from its next run.");
      await press(root);
      expect(send.mock.calls[1]![0]).toMatchObject({
        type: "undoMemoryChange",
        botId: "pip",
        turnId: "turn-1",
        itemId: "call-1",
        text: "Meets on Mondays at five",
      });
      expect(text(root, "memory-receipt-line")).toBe("Undone. It's back to what it was.");
      expect(byId(root, "memory-receipt-undo")).toEqual([]);
      expect(announced).toEqual(["Undone. It's back to what it was."]);
    });

    it("says the engine's refusal in the line's place, and no longer offers Undo over the newer edit", async () => {
      const refusal = "It's been changed since. It now says “Meets on Tuesdays”.";
      let now = change();
      send.mockImplementation(async (command) => {
        if (command.type !== "undoMemoryChange") return now;
        now = change({ state: "changed", current: "Meets on Tuesdays" });
        throw new Error(refusal);
      });
      const root = await open();
      await press(root);
      expect(text(root, "memory-receipt-line")).toBe(refusal);
      expect(byId(root, "memory-receipt-undo")).toEqual([]);
      expect(announced).toEqual([refusal]);
    });

    it("once the engine put it back, says so even when the read after it fails", async () => {
      let reads = 0;
      send.mockImplementation(async (command) => {
        if (command.type === "undoMemoryChange") return undefined;
        if (reads++ > 0) throw new Error("The engine isn't reachable.");
        return change();
      });
      const root = await open();
      await press(root);
      expect(text(root, "memory-receipt-line")).toBe("Undone. It's back to what it was.");
      expect(byId(root, "memory-receipt-undo")).toEqual([]);
    });

    it("leaves no Undo after a refusal, even when the read after it fails", async () => {
      const refusal = "That memory is already back.";
      let reads = 0;
      send.mockImplementation(async (command) => {
        if (command.type === "undoMemoryChange") throw new Error(refusal);
        if (reads++ > 0) throw new Error("The engine isn't reachable.");
        return change();
      });
      const root = await open();
      await press(root);
      expect(text(root, "memory-receipt-line")).toBe(refusal);
      expect(byId(root, "memory-receipt-undo")).toEqual([]);
    });

    it("sends one Undo for two quick taps, and holds the button while it is sent", async () => {
      let settle!: () => void;
      send.mockImplementation((command) =>
        command.type === "undoMemoryChange"
          ? new Promise<undefined>((resolve) => (settle = () => resolve(undefined)))
          : Promise.resolve(change()),
      );
      const root = await open();
      const [button] = root.findAll(
        (node) => node.props.testID === "memory-receipt-undo" && !!node.props.onPress,
      );
      await act(async () => {
        button!.props.onPress({ nativeEvent: {} });
        button!.props.onPress({ nativeEvent: {} });
      });
      const held = byId(root, "memory-receipt-undo");
      expect(held.length).toBeGreaterThan(0);
      expect(held.every((node) => node.props.disabled === true)).toBe(true);
      await act(async () => settle());
      const undos = send.mock.calls.filter(([command]) => command.type === "undoMemoryChange");
      expect(undos).toHaveLength(1);
    });
  });
});

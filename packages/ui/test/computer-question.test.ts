// The question a bot on another computer brings up, mounted on a stand-in page and bridge
// (`ComputerQuestion.tsx`): how it goes, and what the line after it says. Every name is made up.
import type { ClawtrateState, ComputerAsk, ComputerAskAnswer, ComputerAsks } from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement, type ComponentType } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The renderer the phone app's tests use, taken from where it is installed.
type Instance = {
  props: Record<string, unknown>;
  children: (Instance | string)[];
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

let state: Pick<ClawtrateState, "computerAsks">;
let reply: () => Promise<ComputerAskAnswer>;
let sent: unknown[];
vi.mock("../src/bridge.tsx", () => ({
  useBridge: () => ({
    invoke: (command: unknown) => {
      sent.push(command);
      return reply();
    },
  }),
  useClawtrateState: () => state,
}));
/** When the question's dialog came to the top. */
let onTop: number;
// A plain stand-in for the modal: what it holds.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  const { OnTopSince } = await import("../src/bots/on-top.ts");
  return {
    Dialog: ({ onClose, children }: { onClose: () => void; children: React.ReactNode }) =>
      react.createElement(
        "dialog",
        { onClose },
        react.createElement(OnTopSince.Provider, { value: () => onTop }, children),
      ),
  };
});
const { ComputerNotice, ComputerQuestionProvider } =
  await import("../src/joining/ComputerQuestion.tsx");

const GONE = "The bot isn't waiting for that any more.";
const ask = (id: string, more: Partial<ComputerAsk> = {}): ComputerAsk =>
  ({
    ...{ id, from: "mini-2", what: "add", name: "pi", address: "pi.example" },
    ...{ askedAt: 0, expiresAt: 600_000, ...more },
  }) as ComputerAsk;

let tree: Renderer | undefined;
let clock: number;
let focused: boolean;
beforeEach(() => {
  tree = undefined;
  clock = 1_000_000;
  onTop = -Infinity;
  focused = true;
  sent = [];
  reply = async () => ({ kind: "answered" });
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.stubGlobal("window", { addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("document", {
    hasFocus: () => focused,
    activeElement: null,
    querySelectorAll: () => [],
  });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 0));
});
afterEach(async () => {
  await act(() => tree?.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const Provider = ComputerQuestionProvider as ComponentType<{ fallbackFocus: () => undefined }>;
const nothing = () => undefined;
/** What the app says now; `undefined` for nothing of it. */
async function says(computerAsks?: ComputerAsks) {
  state = computerAsks === undefined ? {} : { computerAsks };
  const element = createElement(
    Provider,
    { fallbackFocus: nothing },
    createElement(ComputerNotice),
  );
  await act(() => {
    if (tree) tree.update(element);
    else tree = create(element);
  });
}
const text = (each: Instance | string): string =>
  typeof each === "string" ? each : each.children.map(text).join("");
const title = () => tree!.root.findAllByType("h2").map(text)[0] ?? null;
const line = () => {
  const [notice] = tree!.root.findAllByProps({ "data-testid": "computer-notice" });
  return notice === undefined ? null : text(notice.findAllByType("span")[0]!);
};
const press = async (label: string, after = 1_000) => {
  clock += after;
  const button = tree!.root.findAllByType("button").find((each) => text(each) === label)!;
  await act(() => (button.props.onClick as () => void)());
};

it("#3873: answered here, it closes with no line, whichever comes first: the app's word or the answer", async () => {
  await says({ ask: ask("a") });
  expect(title()).toBe("Add pi to your computers?");
  await press("Allow", 100);
  expect(sent).toEqual([]);
  const { promise, resolve } = Promise.withResolvers<ComputerAskAnswer>();
  reply = () => promise;
  await press("Allow");
  expect(sent).toEqual([{ type: "answerComputerAsk", askId: "a", yes: true }]);
  await says();
  expect(title()).not.toBeNull();
  await act(() => resolve({ kind: "answered" }));
  expect([title(), line()]).toEqual([null, null]);
});

it("#3873: under another dialog and in its first half second on top, a press answers nothing", async () => {
  await says({ ask: ask("a") });
  onTop = Infinity;
  await press("Allow");
  onTop = clock + 1_000;
  await press("Allow", 1_499);
  expect(sent).toEqual([]);
  await press("Allow", 1);
  expect(sent).toEqual([{ type: "answerComputerAsk", askId: "a", yes: true }]);
});

it("#3873: taken away while it was open, or by the time of an answer, it closes and says so", async () => {
  await says({ ask: ask("a") });
  await says();
  expect([title(), line()]).toEqual([null, GONE]);
  await says({ ask: ask("b") });
  expect(line()).toBeNull();
  reply = async () => ({ kind: "gone" });
  await press("Don't allow");
  expect([title(), line()]).toEqual([null, GONE]);
});

it("#3873: an answer that isn't taken asks for another try", async () => {
  await says({ ask: ask("a") });
  reply = async () => ({ kind: "failed" });
  await press("Don't allow");
  const [alert] = tree!.root.findAllByProps({ role: "alert" });
  expect(text(alert!)).toBe("Couldn't send your answer. Try again.");
  reply = async () => ({ kind: "answered" });
  await press("Don't allow");
  expect(title()).toBeNull();
});

it("#3873: out of use, or soon after a no, it doesn't open by itself; its notification opens it", async () => {
  focused = false;
  await says({ ask: ask("a") });
  expect(title()).toBeNull();
  focused = true;
  await says({ ask: ask("b", { quiet: true }) });
  expect(title()).toBeNull();
  await says({ ask: ask("b", { quiet: true, chosen: true }) });
  expect(title()).toBe("Add pi to your computers?");
  // Closed, it stays closed.
  await act(() => (tree!.root.findAllByType("dialog")[0]!.props.onClose as () => void)());
  await says({ ask: ask("b", { quiet: true, chosen: true }) });
  expect(title()).toBeNull();
});

it("#3873: a change that didn't work is said until it is put away, and again for the next one", async () => {
  const said =
    "It isn't known whether Clawtrate was removed from pi. Look in Settings › Computers.";
  const stopped = { what: "remove", name: "pi", kind: "ssh", why: "unknown" } as const;
  const notDone = (id: string) => ({ notDone: { id, ...stopped } });
  await says(notDone("a"));
  expect(line()).toBe(said);
  const dismiss = tree!.root.findAllByProps({ "aria-label": "Dismiss" }).at(-1)!;
  await act(() => (dismiss.props.onClick as () => void)());
  expect(line()).toBeNull();
  await says(notDone("b"));
  expect(line()).toBe(said);
});

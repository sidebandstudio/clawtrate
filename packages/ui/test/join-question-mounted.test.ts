// The question about a device that waits, mounted on a stand-in page and bridge (`JoinQuestion.tsx`):
// how it goes, what the line after it says, and what keeps it from opening. Every name is made up.
import type { ClawtrateState, Joining, JoinRequest } from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDictatingNow } from "../src/Dictation.tsx";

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

type Said = { kind: "answered" } | { kind: "failed" } | { kind: "refused"; reason: string };
let state: Pick<ClawtrateState, "joining" | "connection">;
let reply: () => Promise<Said>;
vi.mock("../src/bridge.tsx", () => ({
  useBridge: () => ({ invoke: () => reply() }),
  useClawtrateState: () => state,
}));
// A plain stand-in for the modal: what it holds.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ onClose, children }: { onClose: () => void; children: React.ReactNode }) =>
      react.createElement("dialog", { onClose }, children),
  };
});
const { JoinNotice, JoinQuestionProvider, useJoinQuestion } =
  await import("../src/joining/JoinQuestion.tsx");

const ANSWERED = "Answered on another device.";
const GONE = "That device isn't waiting any more.";
const STUDIO = { status: "connected", gatewayId: "engine-1", computer: "studio", engine: true };
const request = (id: string, name = "MacBook"): JoinRequest => ({
  id,
  codeId: `code-${id}`,
  name,
  askedAt: 0,
  expiresAt: 600_000,
});
const A = request("a");
const B = request("b", "Desk");

let tree: Renderer | undefined;
let clock: number;
let focused: boolean;
let active: { tagName: string; closest: () => null } | null;
let listeners: Map<string, Set<(event: unknown) => void>>;
let ask: (request: JoinRequest) => void;

beforeEach(() => {
  tree = undefined;
  clock = 1_000_000;
  focused = true;
  active = null;
  listeners = new Map();
  reply = async () => ({ kind: "answered" });
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.stubGlobal("window", {
    addEventListener: (type: string, heard: (event: unknown) => void) =>
      listeners.set(type, (listeners.get(type) ?? new Set()).add(heard)),
    removeEventListener: (type: string, heard: (event: unknown) => void) =>
      listeners.get(type)?.delete(heard),
  });
  vi.stubGlobal("document", {
    hasFocus: () => focused,
    get activeElement() {
      return active;
    },
    querySelectorAll: () => [],
  });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 0));
});
afterEach(async () => {
  await act(() => tree?.unmount());
  setDictatingNow(false);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const Asks = () => {
  ask = useJoinQuestion().ask;
  return null;
};
const Provider = JoinQuestionProvider as ComponentType<{ fallbackFocus: () => undefined }>;
const nothing = () => undefined;
/** What the engine in use says now of the devices that wait; `undefined` for nothing of them. */
async function says(joining: Partial<Joining> | undefined, connection: object = STUDIO) {
  state = {
    ...(joining && { joining: { letIn: true, requests: [], ...joining } }),
    connection: connection as ClawtrateState["connection"],
  };
  const element = createElement(
    Provider,
    { fallbackFocus: nothing },
    createElement(Asks),
    createElement(JoinNotice),
  );
  await act(() => {
    if (tree) tree.update(element);
    else tree = create(element);
  });
}
const text = (each: Instance | string): string =>
  typeof each === "string" ? each : each.children.map(text).join("");
/** The question's name, or null while none is open. */
const asked = () => {
  const [name] = tree!.root.findAllByType("bdi");
  return name === undefined ? null : text(name);
};
/** The line in the rail, or null. */
const line = () => {
  const [notice] = tree!.root.findAllByProps({ "data-testid": "join-notice" });
  return notice === undefined ? null : text(notice.findAllByType("span")[0]!);
};
const press = async (label: string) => {
  clock += 1_000;
  const button = tree!.root.findAllByType("button").find((each) => text(each) === label)!;
  await act(() => (button.props.onClick as () => void)());
};
const close = () =>
  act(() => (tree!.root.findAllByType("dialog")[0]!.props.onClose as () => void)());
/** The person comes back to this window. */
const comeBack = async () => {
  focused = true;
  await act(() => listeners.get("focus")?.forEach((heard) => heard({ type: "focus" })));
};
/** An answer whose reply comes when the test says. */
const held = () => {
  const { promise, resolve } = Promise.withResolvers<Said>();
  reply = () => promise;
  return (said: Said) => act(() => resolve(said));
};

describe("what is said once the request of an open question goes", () => {
  it("#4124: answered here with the reply lost, it closes and names no other device", async () => {
    for (const [id, yes, label] of [
      ["a", true, "Let it in"],
      ["b", false, "No"],
    ] as const) {
      await says({ requests: [request(id)] });
      if (asked() === null) await act(() => ask(request(id)));
      reply = async () => ({ kind: "failed" });
      await press(label);
      expect(asked()).toBe("MacBook");
      await says({ answered: { id, yes } });
      expect([asked(), line()]).toEqual([null, null]);
    }
  });

  it("#4124: the reply lost and the second try refused, it still names no other device", async () => {
    await says({ requests: [A] });
    reply = async () => ({ kind: "failed" });
    await press("Let it in");
    reply = async () => ({ kind: "refused", reason: GONE });
    await press("Let it in");
    await says({ answered: { id: "a", yes: true } });
    expect([asked(), line()]).toEqual([null, null]);
  });

  it("#4124: another device's answer is said to be one, also after a refusal or another answer here", async () => {
    await says({ requests: [A] });
    await says({ answered: { id: "a", yes: true } });
    expect([asked(), line()]).toEqual([null, ANSWERED]);

    await says({ requests: [B] });
    reply = async () => ({ kind: "refused", reason: "To let it in, answer on another device." });
    await press("Let it in");
    await says({ answered: { id: "b", yes: true } });
    expect([asked(), line()]).toEqual([null, ANSWERED]);

    await says({ requests: [request("c")] });
    reply = async () => ({ kind: "failed" });
    await press("No");
    await says({ answered: { id: "c", yes: true } });
    expect([asked(), line()]).toEqual([null, ANSWERED]);
  });

  it("#4124: no longer shown the devices that wait, while connected, it closes and says that one isn't waiting", async () => {
    await says({ requests: [A] });
    await says(undefined, { ...STUDIO, status: "reconnecting" });
    expect([asked(), line()]).toEqual(["MacBook", null]);
    await says(undefined);
    expect([asked(), line()]).toEqual([null, GONE]);
    const spoken = tree!.root.findAllByProps({ role: "status" }).map(text);
    expect(spoken.join("")).toContain(GONE);
  });

  it("#4124: a reply that comes late closes only its own question", async () => {
    await says({ requests: [A, B] });
    const answered = held();
    await press("Let it in");
    await close();
    await act(() => ask(B));
    await answered({ kind: "answered" });
    expect(asked()).toBe("Desk");
  });

  it("#4124: the line goes with a switch to another computer, and doesn't come back with the first", async () => {
    await says({ requests: [A] });
    await says({ answered: { id: "a", yes: true } });
    expect(line()).toBe(ANSWERED);
    await says(undefined, { ...STUDIO, gatewayId: "engine-2", computer: "attic" });
    expect(line()).toBeNull();
    await says({ answered: { id: "a", yes: true } });
    expect(line()).toBeNull();
  });
});

describe("what keeps the question from opening", () => {
  it("#4124: a no on another device, given while this window was behind, leaves the next one its row", async () => {
    focused = false;
    await says({ requests: [A] });
    await says({ answered: { id: "a", yes: false } });
    await says({ requests: [B], answered: { id: "a", yes: false } });
    await comeBack();
    expect(asked()).toBeNull();
  });

  it("#4124: the ten minutes after a no count from it once, also after another computer was in use", async () => {
    const said = 1_800_000_000_000;
    const now = vi.spyOn(Date, "now").mockReturnValue(said);
    await says({ requests: [A] });
    await says({ answered: { id: "a", yes: false } });
    now.mockReturnValue(said + 9 * 60_000);
    await says({ requests: [B], answered: { id: "a", yes: false } });
    expect(asked()).toBeNull();
    now.mockReturnValue(said + 3 * 60 * 60_000);
    await says(undefined, { ...STUDIO, gatewayId: "engine-2", computer: "attic" });
    await says({ answered: { id: "a", yes: false } });
    await says({ requests: [request("c", "Attic")], answered: { id: "a", yes: false } });
    expect(asked()).toBe("Attic");
  });

  it("#4124: a no to a device this window never saw waiting quiets nothing", async () => {
    await says({ answered: { id: "a", yes: false } });
    await says({ requests: [B], answered: { id: "a", yes: false } });
    expect(asked()).toBe("Desk");
  });

  it("#4124: while a bot's page has the keyboard, only the row comes", async () => {
    active = { tagName: "IFRAME", closest: () => null };
    await says({ requests: [A] });
    expect(asked()).toBeNull();
    // Nor by itself later.
    active = null;
    await comeBack();
    expect(asked()).toBeNull();
  });

  it("#4124: while the person dictates, only the row comes", async () => {
    setDictatingNow(true);
    await says({ requests: [A] });
    expect(asked()).toBeNull();
    setDictatingNow(false);
    await comeBack();
    expect(asked()).toBeNull();
  });
});

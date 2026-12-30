// The window's keys while a dialog opened with `showModal()` stands over the chat (#7075): the message
// box behind it sends, stops and discards nothing, and does again once the dialog has closed. The real
// message box with scripted speech, over a page whose open dialogs the test says.
import {
  emptyActivity,
  initialState,
  newRun,
  scriptedSpeech,
  type ClawtrateBridge,
  type Transcript,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogsWait } from "../src/bots/Dialog.tsx";
import { opened } from "../src/bots/on-top.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { ClosedChat } from "../src/ClosedChat.tsx";
import { Composer, reachable } from "../src/Composer.tsx";
import { setDraftAnswers } from "../src/draft-answers.ts";
import { readDraft, writeDraft } from "../src/kept-drafts.ts";
import { act, create, setUpRailWorld, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

/** An open dialog; `inside` is what it holds. */
const dialog = (...inside: unknown[]) => {
  const self = { contains: (node: unknown) => node === self || inside.includes(node) };
  return self as unknown as HTMLDialogElement;
};
/** A control with the keyboard, in `within` where it is in a dialog. */
const control = (within: unknown = null) =>
  ({ closest: (what: string) => (what === "dialog:modal" ? within : null) }) as unknown as Element;
/** The page with these dialogs open by `showModal()`, the last opened last. */
const page = { modals: [] as HTMLDialogElement[] };
const pressed = new Set<(event: unknown) => void>();
beforeEach(() => {
  vi.useFakeTimers();
  page.modals = [];
  vi.stubGlobal("window", {
    ...window,
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      type === "keydown" && pressed.add(listener),
    removeEventListener: (_: string, listener: (event: unknown) => void) =>
      pressed.delete(listener),
  });
  Object.assign(document, {
    activeElement: null,
    querySelector: (what: string) => (what === "dialog:modal" ? (page.modals[0] ?? null) : null),
    querySelectorAll: (what: string) => (what === "dialog:modal" ? page.modals : []),
  });
});
let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  pressed.clear();
  opened.length = 0;
  Object.assign(document, {
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: undefined,
  });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const COMMAND = { metaKey: true, ctrlKey: true };
/** A press anywhere in the window, on `target`; whether something took it. */
const press = async (key: string, more: object = {}, target: unknown = control()) => {
  const event = {
    ...{ key, target, repeat: false, isComposing: false, keyCode: 0, defaultPrevented: false },
    ...{ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...more },
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  await act(async () => {
    for (const listener of pressed) listener(event);
    await vi.advanceTimersByTimeAsync(5);
  });
  return event.defaultPrevented;
};

const DRAFT = "Clear the old logs";
let worlds = 0;
/** Ada's chat with a draft in the box and a run going, and what it was asked to do. */
async function chat() {
  const gateway = `engine:keys-${++worlds}`;
  const home = `${gateway}|t1`;
  writeDraft(home, DRAFT);
  const asked: string[] = [];
  const speech = scriptedSpeech(
    [
      { after: 0, event: { kind: "ready" } },
      { after: 0, event: { kind: "words", text: "today", final: false } },
    ],
    { onFinish: () => [{ after: 0, event: { kind: "words", text: "today", final: true } }] },
  );
  const take = async ({ type }: { type: string }) => {
    if (type === "sendMessage" || type === "stopRun") asked.push(type);
    return null;
  };
  const bridge = {
    ...{ getState: () => initialState, subscribe: () => () => {}, send: take, invoke: take },
    ...{ info: { kind: "desktop", version: "0.0.0-test" }, speech },
  } as unknown as ClawtrateBridge;
  const transcript = {
    ...{ ...emptyActivity, sessionKey: "t1", items: [], outbox: [] },
    runs: [newRun("r1", { state: "running", origin: "local" }, 1)],
  } as unknown as Transcript;
  const shown = {
    ...{ value: DRAFT, selectionStart: DRAFT.length, selectionEnd: DRAFT.length },
    ...{ isConnected: true, parentElement: null, closest: () => null, focus() {} },
    ...{ checkVisibility: () => true, setSelectionRange() {}, getBoundingClientRect: () => ({}) },
  };
  await act(() => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(Composer, {
          ...{ bot: { id: "ada", name: "Ada" }, gateway, gatewayId: "here", taskKey: "t1" },
          ...{ connected: true, canAnswer: true, limits: null, needsYou: null, notices: [] },
          ...{ notesHost: {}, focusRef: { current: null }, onReview() {}, onNotice() {} },
          ...{ onDismissNotice() {}, onClearNotices() {}, onAnnounce() {}, transcript },
        } as unknown as ComponentProps<typeof Composer>),
      }),
      {
        createNodeMock: ({ type }: { type: string }) =>
          type === "textarea" || type === "button" ? shown : null,
      },
    );
  });
  const found = (testId: string) =>
    tree!.root.findAll(
      ({ type, props }) => typeof type === "string" && props["data-testid"] === testId,
    )[0];
  return {
    asked,
    home,
    draft: () => readDraft(home),
    /** Dictate listens, and has heard a word. */
    listen: () =>
      act(async () => {
        (found("dictate")!.props.onClick as (event: object) => void)({ detail: 1 });
        await vi.advanceTimersByTimeAsync(5);
      }),
    listening: () => found("dictation-done") !== undefined,
  };
}

it("#7463: a focused menu, listbox or select keeps the draft, run and Dictate untouched", async () => {
  const at = await chat();
  vi.stubGlobal("getSelection", () => "A passage");
  const hold = (selector: string) => {
    const item = { closest: (what: string) => (what.split(", ").includes(selector) ? {} : null) };
    Object.assign(document, { activeElement: item });
    return item;
  };
  for (const selector of ['[role="menu"]', '[role="listbox"]', "select"]) {
    const item = hold(selector);
    for (const key of ["Enter", ".", "i", "l"])
      expect(await press(key, COMMAND, item), key).toBe(false);
    expect(at.draft()).toBe(DRAFT);
  }
  Object.assign(document, { activeElement: null });
  await at.listen();
  const item = hold('[role="menu"]');
  expect(await press("Enter", COMMAND, item)).toBe(false);
  expect(await press(".", COMMAND, item)).toBe(false);
  expect(await press("Escape", {}, item)).toBe(false);
  expect(at.listening()).toBe(true);
  expect(at.asked).toEqual([]);
  Object.assign(document, { activeElement: null });
  expect(await press(".", COMMAND)).toBe(true);
  expect(at.asked).toEqual(["stopRun"]);
});

it("#7010: ⌘L adds nothing to an answer on its way", async () => {
  const at = await chat();
  vi.stubGlobal("getSelection", () => "A passage");
  const sent = { gatewayId: "here", target: 1, connectedAt: 1 };
  await act(() => setDraftAnswers(at.home, "q1", sent));
  expect(await press("l", COMMAND)).toBe(false);
  expect(at.draft()).toBe(DRAFT);
  await act(() => setDraftAnswers(at.home, "q1"));
  expect(await press("l", COMMAND)).toBe(true);
  expect(at.draft()).toBe(`${DRAFT}\nA passage`);
});

describe("#7075: a dialog over the chat keeps the window's keys from it", () => {
  it("#7075: with a draft, ⌘Return sends nothing and ⌘. stops nothing until the dialog has closed", async () => {
    const at = await chat();
    const close = control();
    page.modals = [dialog(close)];
    expect(await press("Enter", COMMAND, close)).toBe(false);
    expect(await press(".", COMMAND, close)).toBe(false);
    expect(await press("Escape", {}, close)).toBe(false);
    expect(at.asked).toEqual([]);
    expect(at.draft()).toBe(DRAFT);
    page.modals = [];
    expect(await press(".", COMMAND)).toBe(true);
    expect(await press("Enter", COMMAND)).toBe(true);
    expect(at.asked).toEqual(["stopRun", "sendMessage"]);
  });

  it("#7075: while Dictate listens, Escape discards nothing it heard, and ⌘. and ⌘Return leave it and the run", async () => {
    const at = await chat();
    await at.listen();
    expect(at.listening()).toBe(true);
    const close = control();
    page.modals = [dialog(close)];
    for (const [key, more] of [
      ["Escape", {}],
      [".", COMMAND],
      ["Enter", COMMAND],
    ] as const)
      expect(await press(key, more, close), key).toBe(false);
    expect(at.listening()).toBe(true);
    expect(at.asked).toEqual([]);
    page.modals = [];
    expect(await press(".", COMMAND)).toBe(true);
    expect(at.asked).toEqual(["stopRun"]);
    expect(await press("Escape")).toBe(true);
    expect(at.listening()).toBe(false);
    expect(at.draft()).toBe(DRAFT);
  });

  it("#7075: in a chat that takes no message, ⌘. behind the dialog stops nothing", async () => {
    const sent: unknown[] = [];
    const bridge = {
      ...{ getState: () => ({}), subscribe: () => () => {} },
      invoke: async (command: unknown) => void sent.push(command),
    } as unknown as ClawtrateBridge;
    const bar = {
      ...{ isConnected: true, closest: () => null, checkVisibility: () => true, focus() {} },
      contains: () => false,
    };
    await act(() => {
      tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(ClosedChat, {
            ...{ bot: "Ada", onAnnounce: () => {} },
            stop: { name: "Stop Ada", command: { type: "stopRun", key: "t1", runId: "r1" } },
            waiting: {
              ...{ messages: [], scope: null, offline: false, takesBack: true },
              place: { gatewayId: null, taskKey: "t1", sessionId: undefined },
            },
          }),
        }),
        { createNodeMock: () => bar },
      );
    });
    page.modals = [dialog()];
    await press(".", COMMAND);
    expect(sent).toEqual([]);
    page.modals = [];
    await press(".", COMMAND);
    expect(sent).toHaveLength(1);
  });
});

it("#7075: words Dictate finishes while the keyboard stays in another field go into the draft alone", async () => {
  const at = await chat();
  await at.listen();
  const typed = vi.fn(() => true);
  // A field that keeps the keyboard: the message box doesn't get it.
  Object.assign(document, { activeElement: control(), execCommand: typed });
  expect(await press("Enter", COMMAND)).toBe(true);
  expect(at.listening()).toBe(false);
  expect(typed).not.toHaveBeenCalled();
  expect(at.draft()).toContain("today");
  expect(at.asked).toEqual([]);
  Object.assign(document, { execCommand: undefined });
});

it("#7075: of several dialogs the one on top counts, and what it holds is reached", () => {
  const there = { isConnected: true, closest: () => null, checkVisibility: () => true };
  const element = there as unknown as Element;
  const [under, over] = [dialog(element), dialog()];
  page.modals = [under];
  expect(reachable(element)).toBe(true);
  page.modals = [under, over];
  // The keyboard is in the one on top.
  Object.assign(document, { activeElement: control(over) });
  expect(reachable(element)).toBe(false);
  Object.assign(document, { activeElement: control(under) });
  expect(reachable(element)).toBe(true);
  // Nowhere: the last opened, whatever their order in the page.
  Object.assign(document, { activeElement: control() });
  opened.push(over, under);
  expect(reachable(element)).toBe(true);
  opened.reverse();
  expect(reachable(element)).toBe(false);
});

it("#7075: a sheet that waited behind Settings holds the message box while it shows, and no longer once closed", async () => {
  /** The browser's own dialog: modal from `showModal()` until `close()`. */
  const sheet = {
    ...{ open: false, dataset: {}, tabIndex: 0, hasAttribute: () => false },
    ...{ getClientRects: () => [{}], querySelectorAll: () => [], contains: () => false },
    showModal() {
      sheet.open = true;
      page.modals.push(sheet as unknown as HTMLDialogElement);
    },
    close() {
      sheet.open = false;
      page.modals = [];
    },
  };
  vi.stubGlobal("requestAnimationFrame", (work: () => void) => work());
  const there = { isConnected: true, closest: () => null, checkVisibility: () => true };
  const box = there as unknown as Element;
  const draw = (waits: boolean, shown = true) =>
    createElement(
      DialogsWait.Provider,
      { value: waits },
      shown &&
        createElement(Dialog, {
          ...{ kind: "create" as const, labelledBy: "title", onClose() {}, children: null },
        }),
    );
  await act(() => {
    tree = create(draw(false), { createNodeMock: () => sheet });
  });
  expect(reachable(box)).toBe(false);
  // Settings opens over it, and closes.
  await act(() => tree!.update(draw(true)));
  expect(sheet.open).toBe(false);
  expect(reachable(box)).toBe(true);
  await act(() => tree!.update(draw(false)));
  expect(sheet.open).toBe(true);
  expect(reachable(box)).toBe(false);
  await act(() => tree!.update(draw(false, false)));
  expect(opened).toEqual([]);
  expect(reachable(box)).toBe(true);
  // Closed while it still waited.
  await act(() => tree!.update(draw(false)));
  await act(() => tree!.update(draw(true)));
  await act(() => tree!.update(draw(true, false)));
  expect(opened).toEqual([]);
  expect(reachable(box)).toBe(true);
});

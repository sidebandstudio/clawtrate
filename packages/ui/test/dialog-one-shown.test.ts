// One sheet shows at a time: a dialog opened over another keeps that one open and marks it out of
// sight (bots.css hides it), and as it closes the one under it is back at once, with the keyboard
// where it was. Mounted through the real component with stand-ins for the dialogs: the page here has
// no layout, so what the marks draw is `visual/other-computer.visual.spec.ts`'s to check.
import { createRequire } from "node:module";
import { createElement, Fragment } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Dialog, DialogsWait } from "../src/bots/Dialog.tsx";

type Element = { type: string; props: Record<string, unknown> };
type Renderer = { update(element: unknown): void; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options: { createNodeMock(element: Element): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

/** What each dialog is: open or not, out of sight or not, and how often it was opened. */
type Stand = { open: boolean; dataset: Record<string, string>; opens: number };
let dialogs: Record<string, Stand>;
/** Whether the pane the dialogs are in is drawn, and what in them took the keyboard. */
let drawn = true;
const asks = { getClientRects: () => (drawn ? [{}] : []), focus: vi.fn() };
let tree: Renderer;

const stand = (element: Element) => {
  const dialog = {
    open: false,
    opens: 0,
    dataset: {} as Record<string, string>,
    showModal() {
      dialog.open = true;
      dialog.opens += 1;
    },
    // What held the keyboard goes with it, so focus falls to the page, as in Chromium.
    close() {
      dialog.open = false;
      Object.assign(document, { activeElement: document.body });
    },
    getClientRects: () => (drawn ? [{}] : []),
    querySelectorAll: () => [{ ...asks, closest: (): unknown => dialog }],
  };
  dialogs[String(element.props["data-testid"])] = dialog;
  return dialog;
};

/** The sheets named, each beside the last; `waits` holds them out of sight, as Settings does. */
const sheets = (names: string[], waits = false) =>
  createElement(
    DialogsWait.Provider,
    { value: waits },
    createElement(
      Fragment,
      null,
      names.map((name) =>
        createElement(Dialog, {
          key: name,
          kind: "confirm",
          labelledBy: name,
          testId: name,
          onClose: () => {},
          children: null,
        }),
      ),
    ),
  );
const draw = (names: string[], waits?: boolean) => act(() => tree.update(sheets(names, waits)));

/** The dialogs in sight: open, and not marked. */
const inSight = () =>
  Object.keys(dialogs).filter(
    (name) => dialogs[name]!.open && !("under" in dialogs[name]!.dataset),
  );

/** The control that had the keyboard before each dialog opened, and whether it got it back. */
const takes = (element: object) => void Object.assign(document, { activeElement: element });
const opener = { isConnected: true, closest: () => null, focus: vi.fn(() => takes(opener)) };

beforeEach(async () => {
  dialogs = {};
  drawn = true;
  opener.isConnected = true;
  opener.focus.mockClear();
  vi.stubGlobal("document", { activeElement: opener, body: {} });
  vi.stubGlobal("requestAnimationFrame", (work: () => void) => work());
  await act(() => {
    tree = create(sheets(["first"]), { createNodeMock: stand });
  });
});
afterEach(async () => {
  await act(() => tree.unmount());
  vi.unstubAllGlobals();
});

it("#4446: a sheet opened over another is the only one in sight; closing it brings the first back, never closed, with the keyboard where it was", async () => {
  expect(inSight()).toEqual(["first"]);
  await draw(["first", "second"]);
  expect(inSight()).toEqual(["second"]);
  expect(dialogs.first).toMatchObject({ open: true, opens: 1 });
  // The first is in sight by the time the keyboard goes back to it.
  opener.focus.mockImplementationOnce(() => {
    expect(inSight()).toEqual(["first"]);
    takes(opener);
  });
  await draw(["first"]);
  expect(inSight()).toEqual(["first"]);
  expect(dialogs.first).toMatchObject({ open: true, opens: 1 });
  expect(opener.focus).toHaveBeenCalledOnce();
});

it("#4446: three deep, each closing brings back only the one under it", async () => {
  await draw(["first", "second", "third"]);
  expect(inSight()).toEqual(["third"]);
  await draw(["first", "second"]);
  expect(inSight()).toEqual(["second"]);
  await draw(["first"]);
  expect(inSight()).toEqual(["first"]);
});

it("#4446: the first sheet going from under the second leaves the second in sight", async () => {
  await draw(["first", "second"]);
  await draw(["second"]);
  expect(inSight()).toEqual(["second"]);
});

it("#4446: sheets that waited while Settings was shown are back with only the last in sight", async () => {
  await draw(["first", "second"]);
  await draw(["first", "second"], true);
  expect(inSight()).toEqual([]);
  await draw(["first", "second"]);
  expect(inSight()).toEqual(["second"]);
  await draw(["first"]);
  expect(inSight()).toEqual(["first"]);
});

it("#4187: a sheet opened in a pane that shows just after it takes the keyboard once it is drawn, and only while it is the one in use", async () => {
  const frames: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (work: () => void) => frames.push(work));
  const nextFrame = () => frames.splice(0).forEach((work) => work());
  asks.focus.mockClear();
  drawn = false;
  await draw(["first", "second"]);
  expect(asks.focus).not.toHaveBeenCalled();
  drawn = true;
  nextFrame();
  expect(asks.focus).toHaveBeenCalledOnce();
  expect(dialogs.second!.dataset).toEqual({});

  // Closed before it was drawn: it takes nothing.
  drawn = false;
  await draw(["first", "second", "third"]);
  await draw(["first", "second"]);
  drawn = true;
  nextFrame();
  expect(asks.focus).toHaveBeenCalledOnce();
});

it("#531: a closed sheet gives the keyboard back at once, and a frame later only if it is still on the page, over another sheet or alone", async () => {
  const frames: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (work: () => void) => frames.push(work));
  const nextFrame = () => frames.splice(0).forEach((work) => work());
  // Something put the keyboard elsewhere before the frame, as a link that opens a request does.
  const row = {};
  await draw(["first", "second"]);
  for (const left of [["first"], []]) {
    opener.focus.mockClear();
    await draw(left);
    expect(opener.focus).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(opener);
    takes(row);
    nextFrame();
    expect(opener.focus).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(row);
  }

  // The opener can't take it yet: it does on the next frame.
  takes(opener);
  await draw(["first"]);
  opener.focus.mockImplementationOnce(() => {});
  await draw([]);
  expect(document.activeElement).toBe(document.body);
  nextFrame();
  expect(document.activeElement).toBe(opener);
});

it("#531: with its opener gone or inert, a closed sheet gives the keyboard to its fallback at once, and leaves it where it moved after", async () => {
  const frames: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (work: () => void) => frames.push(work));
  const nextFrame = () => frames.splice(0).forEach((work) => work());
  const fallback = { isConnected: true, focus: vi.fn(() => takes(fallback)) };
  const one = (on: boolean) =>
    act(() =>
      tree.update(
        on &&
          createElement(Dialog, {
            kind: "confirm",
            labelledBy: "one",
            testId: "one",
            fallbackFocus: { current: fallback as unknown as HTMLElement },
            onClose: () => {},
            children: null,
          }),
      ),
    );
  const gone = { isConnected: false, closest: () => null, focus: vi.fn() };
  const inert = { isConnected: true, closest: () => ({}), focus: vi.fn() };
  for (const away of [gone, inert]) {
    fallback.focus.mockClear();
    takes(away);
    await one(true);
    await one(false);
    expect(document.activeElement).toBe(fallback);
    const row = {};
    takes(row);
    nextFrame();
    expect(document.activeElement).toBe(row);
    expect(fallback.focus).toHaveBeenCalledOnce();
    expect(away.focus).not.toHaveBeenCalled();
  }
});

it("#4996: with what opened it gone, closing a sheet gives the keyboard to the chat's message field", async () => {
  const field = {
    isConnected: true,
    closest: () => null,
    getClientRects: () => [{}],
    focus: vi.fn(() => takes(field)),
  };
  const body = {};
  opener.isConnected = false;
  vi.stubGlobal("document", {
    activeElement: body,
    body,
    querySelector: (selector: string) => (selector === ".composer-input" ? field : null),
  });
  await draw([]);
  expect(opener.focus).not.toHaveBeenCalled();
  expect(field.focus).toHaveBeenCalledOnce();
});

it("#531: with what opened it gone, a closed sheet gives the chat the keyboard at once, and leaves it where it moved after", async () => {
  const frames: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (work: () => void) => frames.push(work));
  const nextFrame = () => frames.splice(0).forEach((work) => work());
  const field = {
    isConnected: true,
    closest: () => null,
    getClientRects: () => [{}],
    focus: vi.fn(() => takes(field)),
  };
  const body = {};
  vi.stubGlobal("document", {
    activeElement: opener,
    body,
    querySelector: (selector: string) => (selector === ".composer-input" ? field : null),
  });
  await draw(["first", "second"]);
  opener.isConnected = false;
  await draw(["first"]);
  expect(document.activeElement).toBe(field);
  const row = {};
  takes(row);
  nextFrame();
  expect(document.activeElement).toBe(row);
  expect(field.focus).toHaveBeenCalledOnce();
  expect(opener.focus).not.toHaveBeenCalled();
});

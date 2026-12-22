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
    close() {
      dialog.open = false;
    },
    querySelectorAll: () => [],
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
const opener = { isConnected: true, closest: () => null, focus: vi.fn() };

beforeEach(async () => {
  dialogs = {};
  opener.focus.mockClear();
  vi.stubGlobal("document", { activeElement: opener });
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
  opener.focus.mockImplementationOnce(() => expect(inSight()).toEqual(["first"]));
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

// Cmd/Ctrl+Z runs the Undo on offer (#3355): the one offered last wins, an offer taken back is
// gone, a new render keeps an offer's place, and a text field, an editor or a dialog keeps the key.
import { createRequire } from "node:module";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { isUndoKey, keyKept, offerUndo, undoOnOffer, useUndoOffer } from "../src/undo-shortcut.ts";

const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { update(element: unknown): void; unmount(): void };
  act(work: () => void): void;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A stand-in for the element the key was pressed on: inside what it names, or nothing. */
const on = (inside: string | null) =>
  ({
    closest: (selector: string) =>
      inside !== null && selector.split(", ").some((each) => each.startsWith(inside)) ? {} : null,
  }) as unknown as EventTarget;

const key = (change: Partial<KeyboardEvent> = {}) =>
  ({
    key: "z",
    metaKey: true,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...change,
  }) as KeyboardEvent;

describe("the Undo Cmd/Ctrl+Z runs", () => {
  it("#3355: runs the one offered last, and the earlier one once that is taken back", () => {
    const first = vi.fn();
    const second = vi.fn();
    const takeFirst = offerUndo(first);
    const takeSecond = offerUndo(second);
    undoOnOffer()?.();
    expect(second).toHaveBeenCalledTimes(1);
    takeSecond();
    undoOnOffer()?.();
    expect(first).toHaveBeenCalledTimes(1);
    takeFirst();
    expect(undoOnOffer()).toBeUndefined();
  });

  it("#3355: an offer keeps its place through a new render, and runs its latest function", () => {
    const older = vi.fn();
    const before = vi.fn();
    const after = vi.fn();
    function Offers({ run }: { run: () => void }) {
      useUndoOffer(run);
      return null;
    }
    let tree!: { update(element: unknown): void; unmount(): void };
    act(() => {
      tree = create(createElement(Offers, { run: before }));
    });
    const takeOlder = offerUndo(older);
    // Drawn again with a new function: the place it was offered in stays, behind the newer offer.
    act(() => tree.update(createElement(Offers, { run: after })));
    undoOnOffer()?.();
    expect(older).toHaveBeenCalledTimes(1);
    takeOlder();
    undoOnOffer()?.();
    expect(after).toHaveBeenCalledTimes(1);
    expect(before).not.toHaveBeenCalled();
    act(() => tree.unmount());
    expect(undoOnOffer()).toBeUndefined();
  });

  it("#3355: a null offer offers nothing", () => {
    function Offers() {
      useUndoOffer(null);
      return null;
    }
    let tree!: { unmount(): void };
    act(() => {
      tree = create(createElement(Offers));
    });
    expect(undoOnOffer()).toBeUndefined();
    act(() => tree.unmount());
  });
});

describe("where Cmd/Ctrl+Z is left as it was", () => {
  it("#3355: a text field, a text area, an editor and a dialog keep the key", () => {
    for (const inside of ["input", "textarea", "[contenteditable]", "dialog", "[role='dialog']"])
      expect(keyKept(on(inside), false)).toBe(true);
  });

  it("#3355: anywhere else it runs the Undo, unless a dialog is open", () => {
    expect(keyKept(on(null), false)).toBe(false);
    expect(keyKept(null, false)).toBe(false);
    expect(keyKept(on(null), true)).toBe(true);
  });

  it("#3355: Cmd+Z or Ctrl+Z, never with Shift (redo) or Option", () => {
    expect(isUndoKey(key())).toBe(true);
    expect(isUndoKey(key({ metaKey: false, ctrlKey: true }))).toBe(true);
    expect(isUndoKey(key({ key: "Z" }))).toBe(true);
    expect(isUndoKey(key({ shiftKey: true }))).toBe(false);
    expect(isUndoKey(key({ altKey: true }))).toBe(false);
    expect(isUndoKey(key({ metaKey: false }))).toBe(false);
  });
});

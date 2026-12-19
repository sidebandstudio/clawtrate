// Cmd/Ctrl+Z runs the Undo on offer (#3355): the one offered last wins, an offer taken back is
// gone, a new render keeps an offer's place, and a text field, an editor or a dialog keeps the key.
import { createRequire } from "node:module";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  isUndoKey,
  keyKept,
  leaveUndoKeyToMenu,
  offerUndo,
  onUndoKey,
  runUndoOnOffer,
  undoOnOffer,
  useUndoOffer,
} from "../src/undo-shortcut.ts";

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

/** A page with the keyboard inside what `inside` names (or nothing), and a dialog open or not. */
const page = (inside: string | null, dialog = false) =>
  ({
    activeElement: on(inside),
    querySelector: () => (dialog ? {} : null),
  }) as unknown as Pick<Document, "activeElement" | "querySelector">;

/** A key event that records whether its default was prevented. */
const pressed = (change: Partial<KeyboardEvent> = {}) => {
  const event = { ...key(change), defaultPrevented: false, isComposing: false, repeat: false };
  return Object.assign(event, {
    preventDefault: vi.fn(() => (event.defaultPrevented = true)),
  }) as unknown as KeyboardEvent & { preventDefault: ReturnType<typeof vi.fn> };
};

describe("the key, and its default", () => {
  it("#3355: Cmd/Ctrl+Z with an Undo on offer runs it once and prevents the key's default", () => {
    const run = vi.fn();
    const take = offerUndo(run);
    const event = pressed();
    onUndoKey(event, page(null));
    expect(run).toHaveBeenCalledTimes(1);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    take();
  });

  it("#3355: with nothing on offer, in a field or with a dialog open, the default is left alone", () => {
    const quiet = pressed();
    onUndoKey(quiet, page(null));
    expect(quiet.preventDefault).not.toHaveBeenCalled();
    const run = vi.fn();
    const take = offerUndo(run);
    for (const where of [page("textarea"), page(null, true)]) {
      const event = pressed();
      onUndoKey(event, where);
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
    const redo = pressed({ shiftKey: true });
    onUndoKey(redo, page(null));
    expect(redo.preventDefault).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    take();
  });

  it("#3355: Edit › Undo's question to the page: ran or not, by where the keyboard is", () => {
    const run = vi.fn();
    const take = offerUndo(run);
    expect(runUndoOnOffer(page("input"))).toBe(false);
    expect(runUndoOnOffer(page(null, true))).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(runUndoOnOffer(page(null))).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    take();
    expect(runUndoOnOffer(page(null))).toBe(false);
  });

  it("#3355: Edit › Undo leaves a focused interactive page iframe to its own undo", () => {
    const run = vi.fn();
    const take = offerUndo(run);
    try {
      expect(runUndoOnOffer(page("iframe"))).toBe(false);
      expect(run).not.toHaveBeenCalled();
    } finally {
      take();
    }
  });

  it("#3481: Edit › Undo leaves the app's offer alone while Inspect holds the keyboard", () => {
    const run = vi.fn();
    const take = offerUndo(run);
    try {
      const where = {
        activeElement: null,
        querySelector: (selector: string) => (selector.includes("[data-inspect]") ? {} : null),
      } as unknown as Pick<Document, "activeElement" | "querySelector">;
      expect(runUndoOnOffer(where)).toBe(false);
      expect(run).not.toHaveBeenCalled();
    } finally {
      take();
    }
  });

  // Last: it holds for the rest of the module, as in the desktop app.
  it("#3355: in the desktop app the page leaves the key to Edit › Undo: it runs nothing itself", () => {
    const run = vi.fn();
    const take = offerUndo(run);
    leaveUndoKeyToMenu();
    const event = pressed();
    onUndoKey(event, page(null));
    expect(run).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
    take();
  });
});

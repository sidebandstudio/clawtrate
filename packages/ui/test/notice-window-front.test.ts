// A notice waits while its window isn't in front, and starts its whole time again on return
// (#3405): the sidebar's (and Routines') and Appearance's, the same rule. Appearance's also holds
// on the pointer and on the keyboard each on its own, its time starting once the last hold ends. The window is a stand-in
// whose focus and visibility the test sets, and the clock is the test's own.
import { createRequire } from "node:module";
import { createElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoticeLine } from "../src/appearance/AppearanceSection.tsx";
import { NOTICE_MS, REFUSED_NOTICE_MS } from "../src/appearance/notice-time.ts";
import { ThemePanelNotice } from "../src/appearance/ThemePanel.tsx";
import { themePanel } from "../src/appearance/theme-panel.ts";
import { runUndoOnOffer, undoOnOffer } from "../src/undo-shortcut.ts";
import { useActionRunner, type RailNotice } from "../src/RailActions.tsx";
import { RAIL_NOTICE_MS } from "../src/task-menu.ts";
import { windowInFront } from "../src/window-front.ts";

const renderer = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as { create(element: unknown): { unmount(): void; root: Node }; act(work: () => void): void };
const { act } = renderer;
/** Each tree a test mounts, taken down after it: none listens to the window or offers Undo later. */
const trees: { unmount(): void }[] = [];
const create = (element: unknown) => {
  const tree = renderer.create(element);
  trees.push(tree);
  return tree;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Node = {
  props: Record<string, unknown>;
  findAll(test: (node: Node) => boolean): Node[];
};

/** The window: whether it has the keyboard, whether it is shown, and its events. */
const state = { focus: true, hidden: false };
const page = Object.defineProperties(new EventTarget(), {
  hasFocus: { value: () => state.focus },
  visibilityState: { get: () => (state.hidden ? "hidden" : "visible") },
}) as EventTarget & Pick<Document, "hasFocus" | "visibilityState">;
const win = new EventTarget();
const shared = globalThis as { document?: unknown; window?: unknown };
const was = { document: shared.document, window: shared.window };

beforeEach(() => {
  vi.useFakeTimers();
  state.focus = true;
  state.hidden = false;
  shared.document = page;
  shared.window = win;
});
afterEach(() => {
  act(() => {
    for (const tree of trees.splice(0)) tree.unmount();
  });
  vi.useRealTimers();
  shared.document = was.document;
  shared.window = was.window;
});

const run = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const away = () =>
  act(() => {
    state.focus = false;
    win.dispatchEvent(new Event("blur"));
  });
const back = () =>
  act(() => {
    state.focus = true;
    win.dispatchEvent(new Event("focus"));
  });
const hide = (hidden: boolean) =>
  act(() => {
    state.hidden = hidden;
    page.dispatchEvent(new Event("visibilitychange"));
  });

/** Each timer, mounted with one notice up: whether it is still shown. */
type Timer = { name: string; ms: number; mount(): () => boolean };

const UNDO: RailNotice = {
  text: "Settled “Router firmware”",
  tone: "info",
  action: { label: "Undo", onSelect: () => {} },
};

/** The theme panel's notice in the sidebar, put up after mounting; none left from an earlier check. */
function panelNotice(put: () => void): () => boolean {
  const left = themePanel.get().notice;
  if (left) themePanel.dismiss(left.at);
  act(() => void create(createElement(ThemePanelNotice)));
  act(put);
  return () => themePanel.get().notice !== null;
}

const timers: Timer[] = [
  {
    name: "the theme panel's notice with Undo",
    ms: RAIL_NOTICE_MS.action,
    mount: () =>
      panelNotice(() =>
        themePanel.discard({ kind: "add" }, {
          name: "Harbour",
          changed: true,
        } as Parameters<typeof themePanel.discard>[1]),
      ),
  },
  {
    name: "the theme panel's notice alone",
    ms: RAIL_NOTICE_MS.alone,
    mount: () => panelNotice(() => themePanel.tell("Saved Harbour.")),
  },
  {
    name: "the sidebar's notice with Undo",
    ms: RAIL_NOTICE_MS.action,
    mount() {
      let shown = false;
      function Harness() {
        const runner = useActionRunner(() => {});
        shown = runner.notice !== null;
        // Put up once, as an action does.
        if (!started) {
          started = true;
          queueMicrotask(() => act(() => runner.show(UNDO)));
        }
        return null;
      }
      let started = false;
      act(() => void create(createElement(Harness)));
      return () => shown;
    },
  },
  {
    name: "Appearance's notice",
    ms: NOTICE_MS,
    mount() {
      let shown = true;
      act(
        () =>
          void create(
            createElement(NoticeLine, {
              notice: { text: "Removed Harbour", undo: () => {}, at: 1 },
              onDone: () => (shown = false),
            }),
          ),
      );
      return () => shown;
    },
  },
  {
    name: "Appearance's refused Undo",
    ms: REFUSED_NOTICE_MS,
    mount() {
      let shown = true;
      act(
        () =>
          void create(
            createElement(NoticeLine, {
              notice: { text: "Couldn't bring back Harbour", refused: true, undo: () => {}, at: 1 },
              onDone: () => (shown = false),
            }),
          ),
      );
      return () => shown;
    },
  },
];

/** Mounted, with the rail's notice up (it is shown a microtask after mounting). */
async function mounted(timer: Timer) {
  const shown = timer.mount();
  await act(async () => {});
  expect(shown()).toBe(true);
  return shown;
}

describe("a notice and its window", () => {
  it("#3405: the window is in front only when it is shown and holds the keyboard", () => {
    expect(windowInFront(page)).toBe(true);
    state.focus = false;
    expect(windowInFront(page)).toBe(false);
    state.focus = true;
    state.hidden = true;
    expect(windowInFront(page)).toBe(false);
  });

  for (const timer of timers) {
    it(`#3405: ${timer.name} goes at its time when the window stays in front`, async () => {
      const shown = await mounted(timer);
      run(timer.ms - 1);
      expect(shown()).toBe(true);
      run(1);
      expect(shown()).toBe(false);
    });

    it(`#3405: ${timer.name} waits while another window is in front, and starts again on return`, async () => {
      const shown = await mounted(timer);
      run(timer.ms - 1);
      away();
      run(timer.ms * 10);
      expect(shown()).toBe(true);
      back();
      run(timer.ms - 1);
      expect(shown()).toBe(true);
      run(1);
      expect(shown()).toBe(false);
    });

    it(`#3405: ${timer.name} waits while the window is hidden, and starts again when shown`, async () => {
      const shown = await mounted(timer);
      hide(true);
      run(timer.ms * 10);
      expect(shown()).toBe(true);
      hide(false);
      run(timer.ms - 1);
      expect(shown()).toBe(true);
      run(1);
      expect(shown()).toBe(false);
    });

    it(`#3405: ${timer.name} put up while the window is behind waits until it is back`, async () => {
      away();
      const shown = await mounted(timer);
      run(timer.ms * 10);
      expect(shown()).toBe(true);
      back();
      run(timer.ms);
      expect(shown()).toBe(false);
    });

    it(`#3405: ${timer.name} keeps counting when focus moves into a frame of the same window`, async () => {
      const shown = await mounted(timer);
      // The window's blur, with the document still holding the keyboard.
      act(() => void win.dispatchEvent(new Event("blur")));
      run(timer.ms);
      expect(shown()).toBe(false);
    });
  }
});

describe("Appearance's notice and its two holds", () => {
  for (const [name, ms, refused] of [
    ["an ordinary notice", NOTICE_MS, false],
    ["a refused Undo", REFUSED_NOTICE_MS, true],
  ] as const) {
    /** The notice drawn, and its element's handlers to fire as the pointer and keyboard move. */
    const drawn = () => {
      let shown = true;
      let tree!: { root: Node };
      act(() => {
        tree = create(
          createElement(NoticeLine, {
            notice: { text: "Removed Harbour", undo: () => {}, at: 1, ...(refused && { refused }) },
            onDone: () => (shown = false),
          }),
        );
      });
      const line = () => tree.root.findAll((node) => node.props.className === "ap-notice")[0]!;
      const fire = (handler: string, event: object = {}) =>
        act(() => (line().props[handler] as (event: object) => void)(event));
      const outside = { currentTarget: { contains: () => false }, relatedTarget: null };
      return {
        shown: () => shown,
        focusIn: () => fire("onFocus"),
        focusOut: () => fire("onBlur", outside),
        pointerIn: () => fire("onPointerEnter"),
        pointerOut: () => fire("onPointerLeave"),
      };
    };

    it(`#3405: ${name} focused, then hovered, then the pointer gone: it stays while focused`, () => {
      const notice = drawn();
      notice.focusIn();
      notice.pointerIn();
      notice.pointerOut();
      run(ms * 10);
      expect(notice.shown()).toBe(true);
      notice.focusOut();
      run(ms - 1);
      expect(notice.shown()).toBe(true);
      run(1);
      expect(notice.shown()).toBe(false);
    });

    it(`#3405: ${name} hovered, then focused, then the keyboard gone: it stays while hovered`, () => {
      const notice = drawn();
      notice.pointerIn();
      notice.focusIn();
      notice.focusOut();
      run(ms * 10);
      expect(notice.shown()).toBe(true);
      notice.pointerOut();
      run(ms - 1);
      expect(notice.shown()).toBe(true);
      run(1);
      expect(notice.shown()).toBe(false);
    });

    it(`#3405: ${name} with both holds gone starts its whole time from the last, and goes at it`, () => {
      const notice = drawn();
      notice.pointerIn();
      notice.focusIn();
      run(ms * 10);
      notice.pointerOut();
      // Part of its time with the keyboard still in it counts for nothing.
      run(Math.floor(ms / 2));
      expect(notice.shown()).toBe(true);
      notice.focusOut();
      run(ms - 1);
      expect(notice.shown()).toBe(true);
      run(1);
      expect(notice.shown()).toBe(false);
    });
  }
});

describe("Cmd/Ctrl+Z on Appearance's notice while it waits or is held", () => {
  /** The page as the shortcut reads it: nothing in a field or a dialog has the keyboard. */
  const plain = { activeElement: null, querySelector: () => null };

  for (const [name, hold] of [
    ["its window behind another", "window"],
    ["the pointer on it", "pointer"],
    ["the keyboard in it", "keyboard"],
  ] as const)
    it(`#3405: with ${name}, Cmd/Ctrl+Z runs its Undo once, takes it down and leaves no time running`, () => {
      let undone = 0;
      let done = 0;
      let line!: () => Node | undefined;
      // As the section does: the notice is taken down when it is done with.
      function Section() {
        const [shown, setShown] = useState(true);
        if (!shown) return null;
        return createElement(NoticeLine, {
          notice: { text: "Removed Harbour", undo: () => void (undone += 1), at: 1 },
          onDone: () => {
            done += 1;
            setShown(false);
          },
        });
      }
      let tree!: { root: Node };
      act(() => void (tree = create(createElement(Section))));
      line = () => tree.root.findAll((node) => node.props.className === "ap-notice")[0];
      const fire = (handler: string) => act(() => (line()!.props[handler] as () => void)());
      if (hold === "window") away();
      else fire(hold === "pointer" ? "onPointerEnter" : "onFocus");
      run(NOTICE_MS * 10);
      expect(line()).toBeDefined();
      act(() => void expect(runUndoOnOffer(plain)).toBe(true));
      expect(undone).toBe(1);
      expect(done).toBe(1);
      expect(line()).toBeUndefined();
      // Its Undo is off offer, and nothing of it is left to fire.
      expect(undoOnOffer()).toBeUndefined();
      run(0);
      expect(vi.getTimerCount()).toBe(0);
      run(NOTICE_MS * 10);
      expect(done).toBe(1);
    });
});

// A notice waits while its window isn't in front, and starts its whole time again on return
// (#3405): the sidebar's (and Routines') and Appearance's, the same rule. The window is a stand-in
// whose focus and visibility the test sets, and the clock is the test's own.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoticeLine } from "../src/appearance/AppearanceSection.tsx";
import { NOTICE_MS, REFUSED_NOTICE_MS } from "../src/appearance/notice-time.ts";
import { useActionRunner, type RailNotice } from "../src/RailActions.tsx";
import { RAIL_NOTICE_MS } from "../src/task-menu.ts";
import { windowInFront } from "../src/window-front.ts";

const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as { create(element: unknown): { unmount(): void }; act(work: () => void): void };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const timers: Timer[] = [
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

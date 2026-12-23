// The rail's notice (#3345): one with a way on (Undo, Open) outlasts one that is a line alone;
// hovered or focused it stays, and let go its time starts again; its close button says what it
// closes. Timers are the test's own, run forward by hand.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RailNoticeLine, useActionRunner, type RailNotice } from "../src/RailActions.tsx";
import { RAIL_NOTICE_MS } from "../src/task-menu.ts";

type Node = {
  props: Record<string, unknown>;
  findAll(test: (node: Node) => boolean): Node[];
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { root: Node; unmount(): void };
  act(work: () => void): void;
};
const UNDO: RailNotice = {
  text: "Settled Rotate the logs",
  tone: "info",
  action: { label: "Undo", onSelect: () => {} },
};
const LINE: RailNotice = { text: "This task is still working. Stop it first.", tone: "info" };

/** The rail's runner with its notice drawn, as the rail draws it; `show` puts a notice up. */
function mount() {
  let show: (notice: RailNotice) => void = () => {};
  function Harness() {
    const runner = useActionRunner(() => {});
    show = runner.show;
    return runner.notice
      ? createElement(RailNoticeLine, {
          notice: runner.notice,
          dismiss: runner.dismiss,
          onHold: runner.hold,
        })
      : null;
  }
  let renderer!: { root: Node; unmount(): void };
  act(() => {
    renderer = create(createElement(Harness));
  });
  const line = () =>
    renderer.root.findAll((node) => node.props["data-testid"] === "rail-notice")[0];
  const fire = (name: string, event: object = {}) =>
    act(() => (line()!.props[name] as (event: object) => void)(event));
  return {
    put: (notice: RailNotice) => act(() => show(notice)),
    shown: () => line() !== undefined,
    run: (ms: number) => act(() => void vi.advanceTimersByTime(ms)),
    fire,
    renderer,
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the rail's notice", () => {
  it("#3345: one with Undo outlasts one that is a line alone", () => {
    expect(RAIL_NOTICE_MS.action).toBeGreaterThan(RAIL_NOTICE_MS.alone);
    const notice = mount();
    notice.put(LINE);
    notice.run(RAIL_NOTICE_MS.alone - 1);
    expect(notice.shown()).toBe(true);
    notice.run(1);
    expect(notice.shown()).toBe(false);
    notice.put(UNDO);
    notice.run(RAIL_NOTICE_MS.alone);
    expect(notice.shown()).toBe(true);
    notice.run(RAIL_NOTICE_MS.action - RAIL_NOTICE_MS.alone);
    expect(notice.shown()).toBe(false);
  });

  it("#3345: hovered it stays, and let go its whole time starts again", () => {
    const notice = mount();
    notice.put(UNDO);
    notice.run(RAIL_NOTICE_MS.action - 1);
    notice.fire("onPointerEnter");
    notice.run(RAIL_NOTICE_MS.action * 10);
    expect(notice.shown()).toBe(true);
    notice.fire("onPointerLeave");
    notice.run(RAIL_NOTICE_MS.action - 1);
    expect(notice.shown()).toBe(true);
    notice.run(1);
    expect(notice.shown()).toBe(false);
  });

  it("#3345: with the keyboard in it it stays; moving between its buttons keeps it held", () => {
    const notice = mount();
    notice.put(UNDO);
    notice.fire("onFocus");
    notice.run(RAIL_NOTICE_MS.action * 10);
    expect(notice.shown()).toBe(true);
    // From Undo to Dismiss: still inside.
    const inside = { contains: () => true };
    notice.fire("onBlur", { currentTarget: inside, relatedTarget: {} });
    notice.run(RAIL_NOTICE_MS.action * 10);
    expect(notice.shown()).toBe(true);
    // Out of it.
    const outside = { contains: () => false };
    notice.fire("onBlur", { currentTarget: outside, relatedTarget: null });
    notice.run(RAIL_NOTICE_MS.action);
    expect(notice.shown()).toBe(false);
  });

  it("#3345: a notice dismissed under the pointer holds nothing after it", () => {
    const notice = mount();
    notice.put(UNDO);
    notice.fire("onPointerEnter");
    const close = notice.renderer.root.findAll(
      (node) => node.props["aria-label"] === "Dismiss notice",
    )[0]!;
    act(() => (close.props.onClick as () => void)());
    expect(notice.shown()).toBe(false);
    notice.put(LINE);
    notice.run(RAIL_NOTICE_MS.alone);
    expect(notice.shown()).toBe(false);
  });

  it("#4146: a notice that stays is there until it is dismissed", () => {
    const notice = mount();
    notice.put({ ...LINE, stays: true });
    notice.run(RAIL_NOTICE_MS.action * 10);
    expect(notice.shown()).toBe(true);
    const close = notice.renderer.root.findAll(
      (node) => node.props["aria-label"] === "Dismiss notice",
    )[0]!;
    act(() => (close.props.onClick as () => void)());
    expect(notice.shown()).toBe(false);
  });

  it("#3345: its close button is named Dismiss notice", () => {
    const notice = mount();
    notice.put(LINE);
    const names = notice.renderer.root
      .findAll((node) => typeof node.props["aria-label"] === "string")
      .map((node) => node.props["aria-label"]);
    expect(names).toContain("Dismiss notice");
    expect(names).not.toContain("Dismiss");
  });
});

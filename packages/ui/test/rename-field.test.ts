import type { Task } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { RenameField } from "../src/RailActions.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

it.each([
  ["", "blur"],
  ["Beds", "blur"],
  ["Beds", "Return"],
])(
  "#7520: an open Rename field (%s) cannot undo another Mac's name on %s",
  async (typed, action) => {
    const onCommit = vi.fn(async () => {});
    const onDone = vi.fn();
    const draw = (title: string) =>
      createElement(RenameField, { task: { key: "t1", title } as Task, onCommit, onDone });
    let tree!: Renderer;
    await act(() => {
      tree = create(draw("Garden"));
    });
    const field = () => tree.root.findAll((node) => node.type === "input")[0]!.props;
    if (typed)
      await act(() => (field().onChange as (event: object) => void)({ target: { value: typed } }));
    await act(() => tree.update(draw("Plants")));
    const enter = async (repeat = false) => {
      const preventDefault = vi.fn();
      await act(() =>
        (field().onKeyDown as (event: object) => void)({
          key: "Enter",
          nativeEvent: {},
          repeat,
          preventDefault,
          stopPropagation() {},
        }),
      );
      expect(preventDefault).toHaveBeenCalled();
    };
    if (action === "Return") await enter();
    else await act(() => (field().onBlur as () => void)());
    expect(onCommit).not.toHaveBeenCalled();
    if (typed) {
      expect(field().value).toBe(typed);
      expect(textOf(tree.root.findAllByProps({ role: "alert" })[0]!)).toContain("Plants");
      expect(onDone).not.toHaveBeenCalled();
      await enter(true);
      expect(onCommit).not.toHaveBeenCalled();
      await enter();
      expect(onCommit).toHaveBeenCalledWith(typed, "Plants");
    } else expect(onDone).toHaveBeenCalledWith(false);
    await act(() => tree.unmount());
  },
);

it.each([
  ["the message box", { closest: () => null }, 0],
  ["nothing", null, 1],
])(
  "#7520: left for %s, the field says the other name and takes the keyboard only from nothing",
  async (_, clicked, times) => {
    const page = document as unknown as { activeElement: unknown };
    let frame = () => {};
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => ((frame = run), 0));
    onTestFinished(() => {
      page.activeElement = null;
      vi.unstubAllGlobals();
    });
    const focus = vi.fn();
    const draw = (title: string) =>
      createElement(RenameField, {
        task: { key: "t1", title } as Task,
        onCommit: async () => {},
        onDone: () => {},
      });
    let tree!: Renderer;
    await act(() => {
      tree = create(draw("Garden"), { createNodeMock: () => ({ focus, select() {} }) });
    });
    const field = () => tree.root.findAll((node) => node.type === "input")[0]!.props;
    await act(() => (field().onChange as (event: object) => void)({ target: { value: "Beds" } }));
    await act(() => tree.update(draw("Plants")));
    focus.mockClear();
    // The field loses the keyboard first, then what was pressed has it.
    await act(() => (field().onBlur as () => void)());
    page.activeElement = clicked;
    frame();
    expect(textOf(tree.root.findAllByProps({ role: "alert" })[0]!)).toContain("Plants");
    expect(focus).toHaveBeenCalledTimes(times);
    await act(() => tree.unmount());
  },
);

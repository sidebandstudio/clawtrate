import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import {
  useVerticalBar,
  VerticalBar,
  VerticalBarHost,
  VerticalBarScope,
} from "../src/components/VerticalBar.tsx";
import type { WindowShape } from "../src/presentation/panes.ts";

vi.mock("react-native", () => ({}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const duo: WindowShape = {
  width: 466,
  height: 678,
  hasHinge: true,
  sizeClass: "compact",
  verticalBarEdge: "right",
  nativeBar: true,
  safeArea: { left: 8, right: 84, top: 0, bottom: 8 },
  regions: [],
};

function Screen({ id }: { id: string }) {
  const rail = useVerticalBar();
  return createElement("Screen", { id, rail }, rail && createElement(VerticalBar, { actions: [] }));
}

it("#3272: a screen out of focus keeps its rail layout and leaves the bar to the one in front", async () => {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      createElement(
        VerticalBarHost.Provider,
        { value: { shape: duo, BarView: "BarView" as never } },
        createElement(VerticalBarScope, {
          active: true,
          owns: false,
          children: createElement(Screen, { id: "home" }),
        }),
        createElement(VerticalBarScope, {
          active: true,
          owns: true,
          children: createElement(Screen, { id: "chat" }),
        }),
      ),
    );
  });
  const screens = root.root.findAll((node) => (node.type as unknown) === "Screen");
  expect(screens.map((screen) => [screen.props.id, screen.props.rail])).toEqual([
    ["home", true],
    ["chat", true],
  ]);
  expect(
    screens.map((screen) => screen.findAll((node) => (node.type as unknown) === "BarView").length),
  ).toEqual([0, 1]);
});

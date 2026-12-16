import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { ClockRow, ScreenContent, ScreenFrame } from "../src/components/ScreenFrame.tsx";
import { VerticalBarHost } from "../src/components/VerticalBar.tsx";
import type { WindowShape } from "../src/presentation/panes.ts";

vi.mock("react-native", () => ({ StyleSheet: { absoluteFill: {} }, View: "View" }));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaListener: "SafeAreaListener",
  SafeAreaView: "SafeAreaView",
}));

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

it.each(["left", "right"] as const)(
  "F-678: a %s system rail without controls narrows only the clock row",
  async (edge) => {
    const shape: WindowShape = {
      ...duo,
      verticalBarEdge: edge,
      safeArea: {
        ...duo.safeArea,
        left: edge === "left" ? 84 : 8,
        right: edge === "right" ? 84 : 8,
      },
    };
    let screen!: ReactTestRenderer;
    const frame = (rail: boolean, edgeToEdge = false) =>
      createElement(
        VerticalBarHost.Provider,
        {
          value: {
            shape,
            // The outer provider can lose its side insets when iOS presents a sheet.
            insets: { ...shape.safeArea, left: 0, right: 0 },
            BarView: () => null,
          },
        },
        createElement(
          ScreenFrame,
          { rail, edgeToEdge },
          createElement(
            ScreenContent,
            { testID: "body" },
            createElement(ClockRow, { testID: "heading" }),
            createElement(ClockRow, { testID: "centred", centred: true }),
            createElement(ClockRow, { testID: "unclear", clear: false }),
          ),
        ),
      );
    const native = (type: string, id?: string) =>
      screen.root.find((node) => String(node.type) === type && node.props.testID === id);
    await act(async () => {
      screen = create(frame(false));
    });
    expect(native("SafeAreaView").props).toMatchObject({
      edges: ["top", "bottom"],
      style: [{ flex: 1 }, { paddingHorizontal: 8 }],
    });
    expect(native("View", "heading").props.style).toContainEqual(
      edge === "left"
        ? { alignSelf: "stretch", marginLeft: 76 }
        : { alignSelf: "stretch", marginRight: 76 },
    );
    expect(native("View", "centred").props.style).toContainEqual({
      width: "100%",
      maxWidth: 298,
      alignSelf: "center",
    });
    expect(native("View", "unclear").props.style).toBeUndefined();
    await act(async () => screen.update(frame(false, true)));
    expect(native("SafeAreaView").props.style).toEqual({ flex: 1 });
    expect(native("View", "body").props.style).toContainEqual({ marginHorizontal: 8 });
    await act(async () => screen.update(frame(true)));
    expect(native("SafeAreaView").props.edges).toEqual(["top", "bottom", "left", "right"]);
    expect(native("View", "heading").props.style).toBeUndefined();
    expect(native("View", "centred").props.style).toBeUndefined();
    await act(async () => screen.unmount());
  },
);

it("F-678: a native sheet uses the rail insets reported inside its own window", async () => {
  const shape: WindowShape = {
    ...duo,
    verticalBarEdge: "none",
    safeArea: { ...duo.safeArea, left: 0, right: 0 },
  };
  let screen!: ReactTestRenderer;
  await act(async () => {
    screen = create(
      createElement(
        VerticalBarHost.Provider,
        { value: { shape, BarView: () => null } },
        createElement(
          ScreenFrame,
          null,
          createElement(ClockRow, { testID: "heading" }),
          createElement(ClockRow, { testID: "centred", centred: true }),
        ),
      ),
    );
  });
  const listener = screen.root.find((node) => String(node.type) === "SafeAreaListener");
  await act(async () =>
    listener.props.onChange({ insets: { left: 4, right: 80 }, frame: { x: 8, width: 450 } }),
  );
  const frame = screen.root.find((node) => String(node.type) === "SafeAreaView");
  const heading = screen.root.find(
    (node) => String(node.type) === "View" && node.props.testID === "heading",
  );
  const centred = screen.root.find(
    (node) => String(node.type) === "View" && node.props.testID === "centred",
  );
  expect(frame.props.edges).toEqual(["top", "bottom"]);
  expect(frame.props.style).toContainEqual({ paddingHorizontal: 4 });
  expect(heading.props.style).toContainEqual({ alignSelf: "stretch", marginRight: 76 });
  expect(centred.props.style).toContainEqual({ width: "100%", maxWidth: 290, alignSelf: "center" });
  await act(async () => screen.unmount());
});

it("#3217: on the open Duo, a reading taken while a page slides or a swipe moves it leaves the frame's sides as they are", async () => {
  const open: WindowShape = {
    ...duo,
    width: 951,
    height: 669,
    sizeClass: "regular",
    verticalBarEdge: "none",
    safeArea: { left: 0, right: 0, top: 24, bottom: 20 },
  };
  let screen!: ReactTestRenderer;
  await act(async () => {
    screen = create(
      createElement(
        VerticalBarHost.Provider,
        { value: { shape: open, BarView: () => null } },
        createElement(ScreenFrame, null, createElement(ClockRow, { testID: "heading" })),
      ),
    );
  });
  const listener = screen.root.find((node) => String(node.type) === "SafeAreaListener");
  const sides = () => ({
    frame: screen.root.find((node) => String(node.type) === "SafeAreaView").props.style as unknown,
    heading: screen.root.find(
      (node) => String(node.type) === "View" && node.props.testID === "heading",
    ).props.style as unknown,
  });
  const atRest = { frame: { flex: 1 }, heading: undefined };
  const read = (left: number, right: number, x: number) =>
    act(async () => listener.props.onChange({ insets: { left, right }, frame: { x, width: 951 } }));
  await read(0, 0, 0);
  expect(sides()).toEqual(atRest);
  // A swipe back's preview moves the page under it 22% to the left, past the display's edge.
  await read(209, 0, -209);
  expect(sides()).toEqual(atRest);
  // Back slides the page 8 points.
  await read(0, 8, 8);
  expect(sides()).toEqual(atRest);
  await read(0, 0, 0);
  expect(sides()).toEqual(atRest);
  await act(async () => screen.unmount());
});

it.each([
  [
    "regular iPhone portrait",
    {
      width: 393,
      height: 852,
      hasHinge: false,
      sizeClass: "compact" as const,
      verticalBarEdge: "none" as const,
      safeArea: { left: 0, right: 0, top: 59, bottom: 34 },
      regions: [],
    },
  ],
  [
    "regular iPhone landscape",
    {
      width: 852,
      height: 393,
      hasHinge: false,
      sizeClass: "compact" as const,
      verticalBarEdge: "none" as const,
      safeArea: { left: 59, right: 59, top: 0, bottom: 21 },
      regions: [],
    },
  ],
  [
    "open Duo upright",
    {
      width: 669,
      height: 951,
      hasHinge: true,
      sizeClass: "regular" as const,
      verticalBarEdge: "none" as const,
      safeArea: { left: 0, right: 0, top: 24, bottom: 20 },
      regions: [],
    },
  ],
  [
    "open Duo wide",
    {
      width: 951,
      height: 669,
      hasHinge: true,
      sizeClass: "regular" as const,
      verticalBarEdge: "none" as const,
      safeArea: { left: 0, right: 0, top: 24, bottom: 20 },
      regions: [],
    },
  ],
])("F-678: %s leaves both left-aligned and centred clock rows unchanged", async (_name, shape) => {
  let screen!: ReactTestRenderer;
  await act(async () => {
    screen = create(
      createElement(
        VerticalBarHost.Provider,
        { value: { shape, insets: shape.safeArea, BarView: () => null } },
        createElement(
          ScreenFrame,
          null,
          createElement(ClockRow, { testID: "heading" }),
          createElement(ClockRow, { testID: "centred", centred: true }),
        ),
      ),
    );
  });
  const heading = screen.root.find(
    (node) => String(node.type) === "View" && node.props.testID === "heading",
  );
  const centred = screen.root.find(
    (node) => String(node.type) === "View" && node.props.testID === "centred",
  );
  expect(heading.props.style).toBeUndefined();
  expect(centred.props.style).toBeUndefined();
  await act(async () => screen.unmount());
});

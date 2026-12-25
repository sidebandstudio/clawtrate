import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { ScreenFrame } from "../src/components/ScreenFrame.tsx";
import { SheetHeader } from "../src/components/SheetHeader.tsx";
import { VerticalBarHost } from "../src/components/VerticalBar.tsx";
import type { WindowShape } from "../src/presentation/panes.ts";

const dimensions = vi.hoisted(() => ({ width: 466, height: 678, fontScale: 1, scale: 3 }));
vi.mock("react-native", () => ({
  StyleSheet: { absoluteFill: {} },
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  useWindowDimensions: () => dimensions,
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaListener: "SafeAreaListener",
  SafeAreaView: "SafeAreaView",
}));

const folded = (edge: "left" | "right"): WindowShape => ({
  width: 466,
  height: 678,
  hasHinge: true,
  sizeClass: "compact",
  verticalBarEdge: edge,
  nativeBar: true,
  safeArea: { left: edge === "left" ? 84 : 8, right: edge === "right" ? 84 : 8, top: 0, bottom: 8 },
  regions: [],
});

const Guide = () => null;

async function draw(shape: WindowShape | null) {
  const cancel = vi.fn();
  const save = vi.fn();
  let screen!: ReactTestRenderer;
  await act(async () => {
    screen = create(
      createElement(
        VerticalBarHost.Provider,
        {
          value: {
            shape,
            ...(shape && { insets: shape.safeArea }),
            BarView: () => null,
            ScrollHeaderGuide: Guide,
          },
        },
        createElement(
          ScreenFrame,
          { top: false },
          createElement(SheetHeader, {
            id: "rename",
            bodyID: "rename-sheet",
            title: "Rename task",
            cancel: { testID: "rename-cancel", label: "Cancel", disabled: true, onPress: cancel },
            action: { testID: "rename-save", label: "Saving…", busy: true, onPress: save },
          }),
        ),
      ),
    );
  });
  const host = (id: string) =>
    screen.root.find((node) => typeof node.type === "string" && node.props.testID === id);
  return { screen, host, cancel, save };
}

const style = (node: ReactTestInstance) => Object.assign({}, ...[node.props.style].flat(9));
function viewOf(node: ReactTestInstance): ReactTestInstance {
  let at = node.parent;
  while (at && String(at.type) !== "View") at = at.parent;
  if (!at) throw new Error("not in a view");
  return at;
}

it("F-678: on the folded Duo, Cancel and the filled button take the top row's edges, clear of the clock, and the title its own row under them", async () => {
  for (const edge of ["left", "right"] as const) {
    const { screen, host, cancel, save } = await draw(folded(edge));
    const row = host("rename-header");
    const title = host("rename-title");
    // Two buttons, nothing between them, pushed to the row's two ends.
    expect(row.findAll((node) => String(node.type) === "Pressable")).toHaveLength(2);
    expect(row.findAll((node) => node === title)).toEqual([]);
    expect(style(row)).toMatchObject({ flexDirection: "row", justifyContent: "space-between" });
    // The button row stops short on the clock's side.
    const clear = edge === "left" ? { marginLeft: 76 } : { marginRight: 76 };
    expect(style(row)).toMatchObject(clear);
    // The header holds the clock's height.
    const guide = screen.root.find((node) => node.type === Guide);
    await act(async () => guide.props.onClearanceChange({ nativeEvent: { height: 72 } }));
    const header = guide.parent!;
    expect(header.props.style).toEqual({ minHeight: 72 });
    const titleRow = viewOf(title);
    expect(style(titleRow)).toMatchObject({ paddingHorizontal: 16 });
    if (edge === "right") {
      // Beside the clock, stopping short of it so a long title never runs under it.
      expect(style(titleRow)).toMatchObject(clear);
      expect(header.findAll((node) => node === title)).toHaveLength(1);
    } else {
      // At its start, the clock would push it in: it starts below the clock, in line with the body.
      expect(style(titleRow)).not.toHaveProperty("marginLeft");
      expect(header.findAll((node) => node === title)).toEqual([]);
    }
    // Whole: not squeezed between the buttons, and never cut to a line.
    expect(style(title)).not.toHaveProperty("flex");
    expect(title.props.numberOfLines).toBeUndefined();
    expect(title.props.accessibilityRole).toBe("header");
    // The buttons keep their ids, states and presses.
    expect(host("rename-cancel").props.accessibilityState).toMatchObject({ disabled: true });
    expect(host("rename-save").props.accessibilityState).toMatchObject({ busy: true });
    await act(async () => host("rename-save").props.onPress({ nativeEvent: {} }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    await act(async () => screen.unmount());
  }
});

it.each<[string, WindowShape | null]>([
  ["the regular iPhone", null],
  [
    "the open Duo with the rail at its side",
    { ...folded("right"), width: 951, sizeClass: "regular" },
  ],
])(
  "F-678: on %s, the title stays centred between Cancel and the filled button",
  async (_, shape) => {
    const { screen, host } = await draw(shape);
    const row = host("rename-header");
    expect(row.children.map((node) => (node as ReactTestInstance).props.testID)).toEqual([
      "rename-cancel",
      "rename-title",
      "rename-save",
    ]);
    expect(style(row)).toMatchObject({ justifyContent: "space-between", flexWrap: "wrap" });
    expect(style(host("rename-title"))).toMatchObject({ flex: 1, textAlign: "center" });
    await act(async () => screen.unmount());
  },
);

it("#5747: at the largest text size on the regular iPhone, the title is whole on its own row under Cancel and the filled button", async () => {
  dimensions.fontScale = 3.12;
  try {
    const { screen, host } = await draw(null);
    const row = host("rename-header");
    const title = host("rename-title");
    expect(row.findAll((node) => String(node.type) === "Pressable")).toHaveLength(2);
    expect(row.findAll((node) => node === title)).toEqual([]);
    // In tree order, which is top to bottom here: the button row, then the title's row.
    const titleRow = viewOf(title);
    expect(screen.root.findAll((node) => node === row || node === titleRow)).toEqual([
      row,
      titleRow,
    ]);
    expect(style(title)).not.toHaveProperty("flex");
    expect(title.props.numberOfLines).toBeUndefined();
    expect(title.props.accessibilityRole).toBe("header");
    await act(async () => screen.unmount());
  } finally {
    dimensions.fontScale = 1;
  }
});

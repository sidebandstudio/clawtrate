// Where the streaming marker sits in a reply, and what VoiceOver hears of it (#1703).
// React Native's components are host elements that keep their props, as in sideways-scroll.test.ts.
import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { Markdown } from "../src/components/Markdown.tsx";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

vi.mock("react-native", async () => {
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Text: "Text",
    Image: "Image",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Modal: "Modal",
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
    ActionSheetIOS: { showActionSheetWithOptions: () => {} },
  };
});
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/host/index.ts", () => ({}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = undefined;
});

const runtime = { redact: (text: string) => text } as unknown as Runtime;

const drawn = (text: string, streaming: boolean) =>
  createElement(
    RuntimeContext.Provider,
    { value: runtime },
    createElement(
      ThemeContext.Provider,
      { value: themeFor("dark") },
      createElement(Markdown, { text, streaming }),
    ),
  );

async function reply(text: string) {
  await act(async () => {
    tree = create(drawn(text, true));
  });
  return tree!;
}

/** The one native element with these props. */
const host = (tree: ReactTestRenderer, props: Record<string, unknown>) => {
  const found = tree.root.findAll(
    (node) =>
      typeof node.type === "string" &&
      Object.entries(props).every(([key, value]) => node.props[key] === value),
  );
  expect(found).toHaveLength(1);
  return found[0]!;
};
const within = (node: ReactTestInstance, outer: ReactTestInstance) => {
  for (let at: ReactTestInstance | null = node; at; at = at.parent) if (at === outer) return true;
  return false;
};
const words = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : words(child))).join("");
/** The reply's blocks, one under another. */
const blocks = (tree: ReactTestRenderer) => {
  const column = tree.toJSON();
  if (!column || Array.isArray(column)) throw new Error("one column");
  return column.children ?? [];
};

it("#1703: a reply ending in a table marks it in its last cell, so the reply is as tall streaming as complete", async () => {
  const table = "|Step|Done|\n|---|---|\n|Build|yes|\n|Ship|not yet|";
  const streaming = await reply(table);
  const shown = blocks(streaming).length;
  const caret = host(streaming, { testID: "streaming-caret" });
  expect(within(caret, host(streaming, { testID: "md-table" }))).toBe(true);
  const cell = host(streaming, { testID: "streaming-reply" });
  expect(cell.type).toBe("Text");
  expect(within(caret, cell)).toBe(true);
  expect(words(cell)).toBe("not yet");
  await act(async () => streaming.update(drawn(table, false)));
  expect(blocks(streaming)).toHaveLength(shown);
});

it("#1703: a streaming reply with no words yet tells VoiceOver it streams once, not again as a hint", async () => {
  const marker = host(await reply(""), { testID: "streaming-reply" });
  expect(marker.props).toMatchObject({
    accessible: true,
    accessibilityLabel: "Reply is streaming",
    accessibilityState: { busy: true },
  });
  expect(marker.props.accessibilityHint).toBeUndefined();
});

it("#1703: a streaming code block keeps its marker out of the text Copy takes", async () => {
  const streaming = await reply("```sh\npnpm run build\n```");
  const code = host(streaming, { selectable: true });
  expect(words(code)).toBe("pnpm run build");
  expect(within(host(streaming, { testID: "streaming-caret" }), code)).toBe(false);
});

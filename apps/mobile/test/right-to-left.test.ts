// Text read from right to left on the iPhone (#9010). iOS lines text up by the app's language, which
// is English, so each block says its own direction. React Native's components are host elements that
// keep their props, as in sideways-scroll.test.ts. Every text is invented.
import { createElement, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { Markdown } from "../src/components/Markdown.tsx";
import { SelectableTextHost, type NativeTextRun } from "../src/components/SelectableText.tsx";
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
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibility: () => {},
      sendAccessibilityEvent: () => {},
    },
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

async function draw(element: ReactElement) {
  await act(async () => {
    tree = create(
      createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(ThemeContext.Provider, { value: themeFor("dark") }, element),
      ),
    );
  });
  return tree!.root;
}

const hosts = (root: ReactTestInstance, type: string) =>
  root.findAll((node) => (node.type as unknown) === type);
const styleOf = (node: ReactTestInstance): Record<string, unknown> =>
  Object.assign({}, ...[node.props.style as unknown].flat(3).filter(Boolean));
const wordsOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : wordsOf(child))).join("");

const REPLY = [
  "Claude هو المساعد، وليس العكس.",
  "In English.",
  "- واحد\n- two",
  "> اقتباس",
  "| المدينة | السعر |\n|---|---|\n| Berlin | 95 |",
  "```\nnpm install\n```",
].join("\n\n");

it("#9010: each block of a reply is drawn in its own direction, and code from left to right", async () => {
  const root = await draw(createElement(Markdown, { text: REPLY }));
  const text = (words: string) =>
    styleOf(hosts(root, "Text").find((node) => wordsOf(node) === words)!);
  const turned = { direction: "rtl", writingDirection: "rtl" };
  for (const words of ["Claude هو المساعد، وليس العكس.", "واحد", "two", "اقتباس", "Berlin"])
    expect(text(words), words).toMatchObject(turned);
  expect(text("In English.")).not.toHaveProperty("direction");
  // A list's markers, a quote's line and a table's columns start on the right.
  const rows = hosts(root, "View").filter((node) => styleOf(node).direction === "rtl");
  expect(rows).toHaveLength(2);
  expect(rows.map(styleOf)).toContainEqual(
    expect.objectContaining({ borderStartWidth: 2, paddingStart: expect.any(Number) }),
  );
  const [table, code] = hosts(root, "ScrollView").map((node) => styleOf(node).direction);
  expect([table, code]).toEqual(["rtl", "ltr"]);
});

it("#9010: a finished reply gives the system's text view each paragraph's direction", async () => {
  const given: NativeTextRun[][] = [];
  const SelectableText = ({ runs }: { runs: NativeTextRun[] }) => {
    given.push(runs);
    return null;
  };
  await draw(
    createElement(
      SelectableTextHost.Provider,
      { value: { SelectableText } },
      createElement(Markdown, {
        text: "مرحبًا **Ada**.\n\nIn English.\n\n- واحد\n- two\n\nشكرًا\nThanks",
        selectable: true,
      }),
    ),
  );
  expect(given.at(-1)!.map((run) => [run.text, run.rightToLeft ?? false])).toEqual([
    ["مرحبًا ", true],
    ["Ada", true],
    [".", true],
    ["\n", true],
    ["In English.", false],
    ["\n", false],
    ["• ", true],
    ["واحد", true],
    ["\n", true],
    ["• ", true],
    ["two", true],
    ["\n", true],
    ["شكرًا\n", true],
    ["Thanks", false],
  ]);
});

// A table or code block in a bot's reply wider than its bubble flashes the scroll indicator once,
// since iOS hides it at rest (#3091). React Native's components are host elements that keep their
// props, as in file-links.test.ts; the scroller's native side is a mock that counts flashes.
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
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

async function reply(text: string) {
  const flashed: string[] = [];
  await act(async () => {
    tree = create(
      createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(
          ThemeContext.Provider,
          { value: themeFor("dark") },
          createElement(Markdown, { text }),
        ),
      ),
      {
        createNodeMock: (element) => ({
          flashScrollIndicators: () =>
            flashed.push((element.props as { testID?: string }).testID ?? "code"),
        }),
      },
    );
  });
  const scrollers = tree!.root.findAll((node) => (node.type as unknown) === "ScrollView");
  /** Lays a scroller out as `box` wide around content `content` wide, as the system reports it. */
  const lay = (index: number, box: number, content: number) =>
    act(async () => {
      scrollers[index]!.props.onLayout({ nativeEvent: { layout: { width: box, height: 40 } } });
      scrollers[index]!.props.onContentSizeChange(content, 40);
    });
  return { flashed, scrollers, lay };
}

it("#3091: a table or code line wider than its bubble flashes the scroll indicator once, and one that fits never does", async () => {
  const { flashed, scrollers, lay } = await reply(
    [
      "|Package|Version|\n|---|---|\n|desktop|v0.2.0|",
      "```ts\nconst release = await publish({ channel: 'beta' });\n```",
      "|Step|Done|\n|---|---|\n|Build|yes|",
    ].join("\n\n"),
  );
  expect(scrollers).toHaveLength(3);
  await lay(0, 300, 720);
  await lay(1, 300, 520);
  await lay(2, 300, 300);
  expect(flashed).toEqual(["md-table", "code"]);
  // A table that streams wider, or a bubble laid out again, flashes no more.
  await lay(0, 280, 900);
  expect(flashed).toEqual(["md-table", "code"]);
  // One that fits at first and grows past its bubble flashes when it does.
  await lay(2, 300, 360);
  expect(flashed).toEqual(["md-table", "code", "md-table"]);
});

it("#8940: a checklist with a command in it shows a box for each item in place of its bullet", async () => {
  await reply("- [x] Build\n\n  ```sh\n  pnpm build\n  ```\n- [ ] Ship\n- Tell Ada");
  const words = tree!.root
    .findAll((node) => (node.type as unknown) === "Text")
    .map((node) =>
      [node.props.children]
        .flat(3)
        .filter((each) => typeof each === "string")
        .join(""),
    );
  expect(words.filter((each) => /^[\u2610\u2611•]/.test(each))).toEqual([
    "\u2611\ufe0e",
    "\u2610\ufe0e",
    "•",
  ]);
});

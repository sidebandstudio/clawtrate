// A link in a bot's reply to a file it handed this task opens that file as its card does, and any
// other `clawtrate://file/` link is its words alone, never handed to the system (F-115, #2866).
import type { BridgeCommand, ChatFile } from "@clawtrate/core";
import { createElement, Fragment, useState, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { BotFiles } from "../src/components/BotFiles.tsx";
import { Markdown } from "../src/components/Markdown.tsx";
import { SelectableTextHost } from "../src/components/SelectableText.tsx";
import { createFileLinks, FileLinksContext } from "../src/file-links.ts";
import { parseMarkdown } from "../src/markdown.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

const { opened } = vi.hoisted(() => ({ opened: [] as string[] }));
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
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
    Linking: {
      openURL: async (url: string) => {
        opened.push(url);
      },
    },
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
const ENGINE = "engine-1";
const TASK = "task-1";
const drawnOn = { gatewayId: ENGINE, target: 1, connectedAt: 20 };
const report: ChatFile = {
  artifactId: "file-1",
  name: "Report.docx",
  mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  sizeBytes: 4,
  sentAt: 42,
};
const link = (words: string, reference: string) => `See [${words}](clawtrate://file/${reference}).`;

let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = undefined;
  opened.length = 0;
});

/** A reply and, unless `card` is false, the card of the file it handed, as the chat draws them. */
async function chat(
  text: string,
  { card = true, onOpen = undefined as undefined | (() => void), selectable = false },
) {
  const send = vi.fn(async (_: BridgeCommand) => ({
    status: "failed",
    message: "Gone.",
    retryable: false,
  }));
  const runtime = {
    send,
    engine: true,
    redact: (s: string) => s,
    client: { store: { get: () => ({ connection: drawnOn }), subscribe: () => () => {} } },
    previews: { thumbnail: async () => null, open: async () => "closed" },
    shareFile: async () => {},
  } as unknown as Runtime;
  let showCard!: () => void;
  function Chat() {
    const [links] = useState(createFileLinks);
    const [shown, setShown] = useState(card);
    showCard = () => setShown(true);
    return createElement(
      FileLinksContext.Provider,
      { value: links },
      createElement(Markdown, { text, selectable }),
      shown &&
        createElement(BotFiles, {
          taskKey: TASK,
          files: [report],
          drawnOn,
          canLoad: true,
          onScreen: false,
          onOpen,
        }),
    );
  }
  // A selectable reply is the system's text view, which takes its links as runs.
  const wrap = (el: ReactElement) =>
    createElement(
      SelectableTextHost.Provider,
      { value: selectable ? { SelectableText: "NativeSelectable" as never } : null },
      createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(ThemeContext.Provider, { value: themeFor("dark") }, el),
      ),
    );
  await act(async () => {
    tree = create(wrap(createElement(Fragment, null, createElement(Chat))));
  });
  return { send, showCard: () => act(async () => showCard()) };
}

const links = () =>
  tree!.root.findAll((n) => (n.type as unknown) === "Text" && n.props.accessibilityRole === "link");
const words = () =>
  tree!.root
    .findAll((n) => (n.type as unknown) === "Text" && typeof n.props.children !== "undefined")
    .map((n) => textOf(n))
    .join("");
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));

it("F-115: a reply's file link is read as a link to a file, not a web link", () => {
  expect(parseMarkdown(link("the report", `${ENGINE}/${TASK}/file-1`))).toEqual([
    {
      t: "p",
      children: [
        { t: "text", text: "See " },
        {
          t: "file",
          url: `clawtrate://file/${ENGINE}/${TASK}/file-1`,
          children: [{ t: "text", text: "the report" }],
        },
        { t: "text", text: "." },
      ],
    },
  ]);
});

it("F-115: on iPhone, a reply's link to a file the bot handed opens it as its card does", async () => {
  const { send } = await chat(link("the report", `${ENGINE}/${TASK}/file-1`), {});
  const [file] = links();
  expect(textOf(file!)).toBe("the report");
  await press(file!);
  expect(send).toHaveBeenCalledWith({
    type: "readChatFile",
    key: TASK,
    artifactId: "file-1",
    stamp: { gatewayId: ENGINE, target: 1 },
  });
  expect(opened).toEqual([]);
});

it("F-115: beside the chat on an open Duo, the link opens the file beside it, as its card does", async () => {
  const onOpen = vi.fn();
  const { send } = await chat(link("the report", `${ENGINE}/${TASK}/file-1`), { onOpen });
  await press(links()[0]!);
  expect(onOpen).toHaveBeenCalledWith(
    expect.objectContaining({ source: "attachment", artifactId: "file-1", sentAt: 42 }),
  );
  expect(send).not.toHaveBeenCalled();
});

it("F-115: a link written before its file's card arrives opens once the card is there", async () => {
  const app = await chat(link("the report", `${ENGINE}/${TASK}/file-1`), { card: false });
  expect(links()).toEqual([]);
  await app.showCard();
  await press(links()[0]!);
  expect(app.send).toHaveBeenCalledOnce();
});

it("#5922: in a reply that can be selected, a link written before its file's card arrives becomes a link once the card is there", async () => {
  const app = await chat(link("the report", `${ENGINE}/${TASK}/file-1`), {
    card: false,
    selectable: true,
  });
  const linked = () =>
    tree!.root
      .findByType("NativeSelectable" as never)
      .props.runs.filter((run: { linkIndex: number }) => run.linkIndex >= 0)
      .map((run: { text: string }) => run.text);
  expect(linked()).toEqual([]);
  await app.showCard();
  expect(linked()).toEqual(["the report"]);
});

it.each([
  ["another engine", `engine-2/${TASK}/file-1`],
  ["another task", `${ENGINE}/task-2/file-1`],
  ["a file not in the task", `${ENGINE}/${TASK}/file-9`],
])(
  "F-115: a reply's link to %s is its words alone, never handed to the system",
  async (_, reference) => {
    const { send } = await chat(link("the report", reference), {});
    expect(links()).toEqual([]);
    expect(words()).toContain("See the report.");
    for (const node of tree!.root.findAll((n) => typeof n.props.onPress === "function"))
      if (node.props.testID === undefined) await press(node);
    expect(opened).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  },
);

// A document a bot sent in several formats, in the iPhone Library (the task's files, "Handed
// over"), by the desktop Library's rules (#3324): its files are one row by the document's id,
// never by a name, at the place of its newest format; the row is the document's name and one chip
// per format, each opening its own file.

import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ChatFile,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { said, transcript } from "./fixtures/run-model.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { TaskInfo } from "../src/screens/TaskInfo.tsx";
import { themeFor, ThemeContext } from "../src/theme/index.ts";

const focus = vi.hoisted(() => vi.fn());

vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  Text: "Text",
  Image: "Image",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  TextInput: "TextInput",
  Modal: "Modal",
  ActivityIndicator: "ActivityIndicator",
  ActionSheetIOS: { showActionSheetWithOptions: () => {}, dismissActionSheet: () => {} },
  Keyboard: {
    dismiss: () => {},
    addListener: () => ({ remove: () => {} }),
    metrics: () => undefined,
  },
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => true,
    sendAccessibilityEvent: focus,
    announceForAccessibility: () => {},
    announceForAccessibilityWithOptions: () => {},
  },
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  SafeAreaListener: "SafeAreaListener",
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/host/index.ts", () => ({}));

const stamp = { gatewayId: "computer", target: 1 };
const BOT = { id: "ada", name: "Ada" } as Bot;
const TASK = { key: "task-1", botId: "ada", sessionId: "task-1", title: "Water the beds" };
const state: ClawtrateState = {
  ...initialState,
  connection: { ...initialState.connection, status: "connected", ...stamp, connectedAt: 5 },
};
const REPORT = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OTHER = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const file = (artifactId: string, name: string, mimeType: string, over: Partial<ChatFile> = {}) =>
  ({ artifactId, name, mimeType, sizeBytes: 3, ...over }) satisfies ChatFile;
/** A message of the bot's at `timestamp` that handed over `files`, one message each. */
const handed = (id: string, timestamp: number, ...files: ChatFile[]) =>
  said("assistant", id, "", {
    timestamp,
    files: files.map((each) => ({ ...each, messageId: id })),
  });

const drawn: ReactTestRenderer[] = [];
afterEach(() => {
  for (const renderer of drawn.splice(0)) act(() => renderer.unmount());
});

async function draw(...items: ReturnType<typeof handed>[]) {
  const send = vi.fn(async (command: BridgeCommand) => {
    if (command.type === "listTaskFiles") return new Promise(() => {});
    if (command.type === "readChatFile")
      return { status: "content", bytes: 3, transfer: { id: null, chunks: 1, data: "AQID" } };
    throw new Error(`unexpected ${command.type}`);
  });
  const open = vi.fn(async () => "closed");
  const runtime = {
    send,
    previews: { open, thumbnail: async () => null },
    client: { store: { get: () => state, subscribe: () => () => {} } },
    redact: (text: string) => text,
    readOn: () => ({ ...stamp, connectedAt: 5 }),
    shareFile: async () => "dismissed",
    engine: true,
  } as unknown as Runtime;
  const tree = (shown: typeof items) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(TaskInfo, {
          state,
          opened: stamp,
          task: { ...TASK, status: "idle", updatedAt: 1, preview: null, unread: false },
          bot: BOT,
          transcript: transcript(TASK.key, shown),
          onClose: () => {},
          left: 0,
          onPreviewChat: undefined,
        } as Parameters<typeof TaskInfo>[0]),
      ),
    );
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(items), {
      createNodeMock: ({ props }) =>
        (props as { accessibilityLabel?: string }).accessibilityLabel ?? null,
    });
  });
  drawn.push(renderer);
  return Object.assign(renderer, {
    open,
    show: (...next: typeof items) => act(async () => renderer.update(tree(next))),
  });
}

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
/** The Library's rows, top to bottom: a document by its name, a file by its own. */
const rows = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAll(
      (node) =>
        typeof node.type === "string" &&
        (node.props.testID === "bot-document-name" || node.props.testID === "bot-file-info"),
    )
    .map((node) =>
      node.props.testID === "bot-document-name"
        ? `document: ${node.props.accessibilityLabel}`
        : `file: ${String(node.props.accessibilityLabel).split(",")[0]}`,
    );
const chips = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAll((node) => typeof node.type === "string" && node.props.testID === "bot-document-format")
    .map((node) => ({ label: node.props.accessibilityLabel as string, word: textOf(node) }));
const press = (renderer: ReactTestRenderer, label: string) =>
  act(async () =>
    renderer.root
      .find(
        (node) =>
          (node.type as unknown) === "Pressable" &&
          node.props.accessibilityLabel === label &&
          node.props.onPress,
      )
      .props.onPress({ nativeEvent: {} }),
  );

const document = { id: REPORT, name: "Quarterly report" };

it("#3372: a document the bot sent in several formats is one row in the iPhone Library: its name, then one chip per format in the order sent", async () => {
  const renderer = await draw(
    handed("m1", 10, file("pdf-1", "report.pdf", "application/pdf", { document })),
    handed("m2", 20, file("docx-1", "report.docx", WORD, { document })),
  );
  expect(rows(renderer)).toEqual(["document: Quarterly report"]);
  expect(chips(renderer)).toEqual([
    { label: "Open report.pdf", word: "PDF" },
    { label: "Open report.docx", word: "Word" },
  ]);
});

it("#3372: the iPhone Library groups by the document's id, never by name: a same-named document of one file and a file with none stay rows of their own", async () => {
  const renderer = await draw(
    handed("m1", 10, file("pdf-1", "report.pdf", "application/pdf", { document })),
    handed("m2", 20, file("docx-1", "report.docx", WORD, { document })),
    handed(
      "m3",
      30,
      file("pdf-2", "report.pdf", "application/pdf", {
        document: { id: OTHER, name: "Quarterly report" },
      }),
    ),
    handed("m4", 40, file("md-1", "report.md", "text/markdown")),
  );
  expect(rows(renderer)).toEqual([
    "file: report.md",
    "file: report.pdf",
    "document: Quarterly report",
  ]);
  expect(chips(renderer).map((chip) => chip.word)).toEqual(["PDF", "Word"]);
});

it("#3372: in the iPhone Library a document sits where its newest format was sent, and counts once", async () => {
  const renderer = await draw(
    handed("m1", 10, file("pdf-1", "report.pdf", "application/pdf", { document })),
    handed("m2", 20, file("notes-1", "notes.txt", "text/plain")),
    handed("m3", 30, file("docx-1", "report.docx", WORD, { document })),
  );
  expect(rows(renderer)).toEqual(["document: Quarterly report", "file: notes.txt"]);
});

it("#3372: each chip of a document's row in the iPhone Library opens its own file, and its name opens the first format", async () => {
  const renderer = await draw(
    handed("m1", 10, file("pdf-1", "report.pdf", "application/pdf", { document })),
    handed("m2", 20, file("docx-1", "report.docx", WORD, { document })),
  );
  await press(renderer, "Open report.docx");
  expect(renderer.open).toHaveBeenLastCalledWith(
    "report.docx",
    Uint8Array.of(1, 2, 3),
    expect.anything(),
    null,
  );
  await press(renderer, "Open report.pdf");
  expect(renderer.open).toHaveBeenLastCalledWith(
    "report.pdf",
    Uint8Array.of(1, 2, 3),
    expect.anything(),
    null,
  );
  await press(renderer, "Quarterly report");
  expect(renderer.open).toHaveBeenCalledTimes(3);
  expect(renderer.open).toHaveBeenLastCalledWith(
    "report.pdf",
    Uint8Array.of(1, 2, 3),
    expect.anything(),
    null,
  );
});

it("#1488: closing a document asks for focus on the format or name that opened it", async () => {
  const renderer = await draw(
    handed("m1", 10, file("pdf-1", "report.pdf", "application/pdf", { document })),
    handed("m2", 20, file("docx-1", "report.docx", WORD, { document })),
  );
  for (const label of ["Open report.docx", "Quarterly report", "Open report.pdf"]) {
    focus.mockClear();
    await press(renderer, label);
    expect(focus).toHaveBeenCalledExactlyOnceWith(label, "focus");
  }
});

it("#1488: closing a format that left the list asks for focus on the document name", async () => {
  const pdf = handed("m1", 10, file("pdf-1", "report.pdf", "application/pdf", { document }));
  const word = handed("m2", 20, file("docx-1", "report.docx", WORD, { document }));
  const text = handed("m3", 30, file("txt-1", "report.txt", "text/plain", { document }));
  const renderer = await draw(pdf, word, text);
  const preview = Promise.withResolvers<string>();
  renderer.open.mockReturnValueOnce(preview.promise);
  focus.mockClear();
  await press(renderer, "Open report.docx");
  await renderer.show(pdf, text);
  expect(focus).not.toHaveBeenCalled();
  await act(async () => preview.resolve("closed"));
  expect(focus).toHaveBeenCalledExactlyOnceWith("Quarterly report", "focus");
});

it("#1488: retrying a document format returns focus to the same button on close", async () => {
  const renderer = await draw(
    handed("m1", 10, file("pdf-1", "report.pdf", "application/pdf", { document })),
    handed("m2", 20, file("docx-1", "report.docx", WORD, { document })),
  );
  renderer.open.mockResolvedValueOnce("failed");
  focus.mockClear();
  await press(renderer, "Open report.docx");
  expect(focus).not.toHaveBeenCalled();
  await press(renderer, "Try again to open the file");
  expect(focus).toHaveBeenCalledExactlyOnceWith("Open report.docx", "focus");
});

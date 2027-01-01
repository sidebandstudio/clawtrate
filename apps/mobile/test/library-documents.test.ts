// A document a bot sent in several formats, in the iPhone Library (the task's files, "Sent
// in chat"), by the desktop Library's rules (#3324): its files are one row by the document's id,
// never by a name, at the place of its newest format; the row is the document's name and one chip
// per format, each opening its own file.

import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ChatFile,
  type ClawtrateState,
  type HandedFileList,
} from "@clawtrate/core";
import { NotAvailable } from "@clawtrate/engine-client";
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
  discovery: {
    ...initialState.discovery,
    status: "ready",
    tasksRead: { ...stamp, connectedAt: 5 },
  },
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
  let shown = state;
  const list = vi.fn<(after: number | null | undefined) => Promise<HandedFileList>>();
  const shareFile = vi.fn(async () => "dismissed");
  const send = vi.fn(async (command: BridgeCommand): Promise<unknown> => {
    if (command.type === "listHandedFiles") return list(command.after);
    if (command.type === "listTaskFiles") return { files: [], omitted: 0, checkedAt: 1 };
    if (command.type === "readChatFile")
      return { status: "content", bytes: 3, transfer: { id: null, chunks: 1, data: "AQID" } };
    throw new Error(`unexpected ${command.type}`);
  });
  const open = vi.fn(async () => "closed");
  const runtime = {
    send,
    previews: { open, thumbnail: async () => null },
    client: { store: { get: () => shown, subscribe: () => () => {} } },
    redact: (text: string) => text,
    readOn: () => ({ ...stamp, connectedAt: 5 }),
    shareFile,
    handedFile: () => ({
      name: "report.pdf",
      size: 3,
      async *pieces() {
        yield Uint8Array.of(1, 2, 3);
      },
    }),
    engine: true,
  } as unknown as Runtime;
  const tree = (messages: typeof items, hasMore = false, key = TASK.key, besideChat = false) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(TaskInfo, {
          state: shown,
          opened: stamp,
          besideChat,
          task: { ...TASK, key, status: "idle", updatedAt: 1, preview: null, unread: false },
          bot: BOT,
          transcript: transcript(key, messages, { hasMore }),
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
    list,
    send,
    shareFile,
    partial: (messages = items, connection = state.connection, key = TASK.key, beside = false) => {
      shown = { ...state, connection };
      return act(async () => renderer.update(tree(messages, true, key, beside)));
    },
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

const listed = (seq: number) => ({
  artifactId: `f${seq}`,
  name: `report-${seq}.pdf`,
  mimeType: "application/pdf",
  sizeBytes: 3,
  seq,
  at: seq,
});
const more = "Show more files sent in chat";

const delivery = (seq: number) => ({ ...handed(`m${seq}`, seq, listed(seq)), handedOrdinal: seq });

it("#8192: a smaller snapshot after reconnect keeps the files between it and the old history", async () => {
  const prior = [delivery(2), delivery(3)];
  const renderer = await draw(...prior);
  const back = { ...state.connection, hello: state.connection.hello + 1, connectedAt: 6 };
  const files = [4, 3, 2, 1].map(listed);
  renderer.list.mockImplementation(async (after) => ({
    files: files.filter((file) => after == null || file.seq < after),
    total: files.length,
    next: null,
  }));
  await renderer.partial(prior, { ...state.connection, status: "disconnected" });
  await renderer.partial(prior, back);
  await renderer.partial([delivery(4)], back);
  expect(rows(renderer)).toEqual(files.map((file) => `file: ${file.name}`));
  expect(renderer.list.mock.calls).toEqual([[null]]);
});

it("#8192: one Show more gets past a full page loaded behind the sheet", async () => {
  const renderer = await draw();
  const all = Array.from({ length: 60 }, (_, i) => listed(60 - i));
  renderer.list.mockImplementation(async (after) => {
    const left = all.filter((file) => after == null || file.seq < after);
    const files = left.slice(0, 25);
    return { files, total: 60, next: left.length > 25 ? files.at(-1)!.seq : null };
  });
  await renderer.partial();
  expect(rows(renderer)).toHaveLength(25);
  await renderer.partial(Array.from({ length: 51 }, (_, i) => delivery(i + 10)));
  expect(rows(renderer)).toHaveLength(51);
  await press(renderer, more);
  expect(renderer.list.mock.calls).toEqual([[null], [36], [11]]);
  expect(rows(renderer)).toEqual(all.map((file) => `file: ${file.name}`));
  expect(textOf(renderer.root)).not.toContain("Show more");
});

it("#8192: the first read continues past files that appeared while it was waiting", async () => {
  const renderer = await draw();
  const first = Promise.withResolvers<HandedFileList>();
  renderer.list
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ files: [listed(2)], total: 3, next: 2 });
  await renderer.partial();
  await renderer.partial([delivery(3)]);
  await act(async () => first.resolve({ files: [listed(3)], total: 3, next: 3 }));
  expect(rows(renderer)).toEqual(["file: report-3.pdf", "file: report-2.pdf"]);
  expect(textOf(renderer.root)).toContain("Show more");
});

it("#8192: a large picture the bot only looked at stays out of Sent in chat", async () => {
  const picture = {
    alt: "sent.png",
    artifactId: "sent",
    sizeBytes: 6 * 1024 * 1024,
    mimeType: "image/png",
    width: null,
    height: null,
    prompt: null,
  };
  const renderer = await draw(
    said("assistant", "reply", "", {
      pictures: [picture, { ...picture, alt: "seen.png", artifactId: "seen", lookedAt: true }],
    }),
  );
  expect(rows(renderer)).toEqual(["file: sent.png"]);
});

it("#8192: Sent in chat keeps live files while older pages load, retries the same page and opens and saves an older file", async () => {
  const recent = delivery(3);
  const renderer = await draw(recent);
  const first = Promise.withResolvers<HandedFileList>();
  renderer.list
    .mockReturnValueOnce(first.promise)
    .mockRejectedValueOnce(new Error("Read refused."))
    .mockResolvedValueOnce({ files: [listed(2), listed(1)], total: 4, next: null });
  await renderer.partial();
  expect(textOf(renderer.root)).toContain("Sent in chat");
  expect(textOf(renderer.root)).toContain("Loading files…");
  expect(rows(renderer)).toEqual(["file: report-3.pdf"]);
  await renderer.partial([delivery(4), recent]);
  await act(async () => first.resolve({ files: [listed(3), listed(2)], total: 3, next: 2 }));
  expect(rows(renderer)).toEqual([
    "file: report-4.pdf",
    "file: report-3.pdf",
    "file: report-2.pdf",
  ]);
  await press(renderer, more);
  expect(textOf(renderer.root)).toContain("Read refused.");
  expect(rows(renderer)).toHaveLength(3);
  await press(renderer, "Try again");
  expect(renderer.list.mock.calls).toEqual([[null], [2], [2]]);
  expect(rows(renderer)).toEqual([4, 3, 2, 1].map((n) => `file: report-${n}.pdf`));
  expect(textOf(renderer.root)).not.toContain("Show more");
  await press(renderer, "report-1.pdf, 3 B");
  expect(renderer.open).toHaveBeenCalledWith(
    "report-1.pdf",
    Uint8Array.of(1, 2, 3),
    expect.anything(),
    expect.stringMatching(/^Sent /),
  );
  await press(renderer, "Save report-1.pdf");
  expect(renderer.shareFile).toHaveBeenCalledWith(
    "report-1.pdf",
    Uint8Array.of(1, 2, 3),
    expect.anything(),
  );
  expect(renderer.send).toHaveBeenLastCalledWith({
    type: "readChatFile",
    key: TASK.key,
    artifactId: "f1",
    stamp,
  });
});

it("#8192: an older engine shows just the loaded files, and an unanswered list never says No files yet", async () => {
  const renderer = await draw();
  const first = Promise.withResolvers<HandedFileList>();
  renderer.list.mockReturnValueOnce(first.promise);
  await renderer.partial();
  expect(textOf(renderer.root)).not.toContain("No files yet");
  await act(async () => first.reject(new NotAvailable()));
  expect(textOf(renderer.root)).toContain("Only files from loaded messages are shown.");
  expect(textOf(renderer.root)).not.toMatch(/Try again|No files yet/);
  await renderer.partial([handed("m1", 1, listed(1))]);
  expect(rows(renderer)).toEqual(["file: report-1.pdf"]);
  renderer.list.mockResolvedValueOnce({ files: [], total: 0, next: null });
  await renderer.partial([], state.connection, "other");
  expect(textOf(renderer.root)).toContain("No files yet");
});

it("#8192: a late file list cannot cross chats, computers or connections, and going offline keeps the files already shown", async () => {
  const renderer = await draw();
  const first = Promise.withResolvers<HandedFileList>();
  const second = Promise.withResolvers<HandedFileList>();
  renderer.list
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockResolvedValueOnce({ files: [listed(3)], total: 2, next: 3 });
  await renderer.partial();
  await renderer.partial([], state.connection, "other");
  await act(async () => first.resolve({ files: [listed(1)], total: 1, next: null }));
  expect(rows(renderer)).toEqual([]);
  const back = { ...state.connection, hello: state.connection.hello + 1 };
  await renderer.partial([], back, "other");
  await act(async () => second.resolve({ files: [listed(2)], total: 1, next: null }));
  expect(rows(renderer)).toEqual(["file: report-3.pdf"]);
  await renderer.partial([], { ...back, connectedAt: null, status: "disconnected" }, "other");
  expect(rows(renderer)).toEqual(["file: report-3.pdf"]);
  expect(textOf(renderer.root)).not.toContain("Show more");
  await renderer.partial([], { ...back, gatewayId: "elsewhere" }, "other");
  expect(rows(renderer)).toEqual([]);
});

it("#8192: the split view opens an older file beside the chat and reports when it is gone", async () => {
  const renderer = await draw();
  renderer.list.mockResolvedValueOnce({ files: [listed(1)], total: 1, next: null });
  await renderer.partial([], state.connection, TASK.key, true);
  renderer.send.mockResolvedValueOnce({
    status: "failed",
    gone: true,
    message: "This file is gone.",
  });
  await press(renderer, "report-1.pdf, 3 B");
  expect(textOf(renderer.root)).toContain("This file is gone.");
  expect(textOf(renderer.root)).not.toContain("Try again");
  expect(renderer.open).not.toHaveBeenCalled();
});

it("#9087: a large format offers Save with a reason while the other format still opens", async () => {
  const renderer = await draw(
    handed(
      "m1",
      10,
      file("pdf-1", "report.pdf", "application/pdf", { document, sizeBytes: 7 * 1024 * 1024 }),
    ),
    handed("m2", 20, file("docx-1", "report.docx", WORD, { document })),
  );
  expect(textOf(renderer.root)).toContain("Too large to open here.");
  await press(renderer, "Save report.pdf");
  expect(renderer.shareFile).toHaveBeenCalledWith(
    "report.pdf",
    Uint8Array.of(1, 2, 3),
    expect.anything(),
  );
  await press(renderer, "Open report.docx");
  expect(renderer.open).toHaveBeenCalledOnce();
});

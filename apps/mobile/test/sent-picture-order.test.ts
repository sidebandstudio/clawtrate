// The order of your message on the iPhone, as the desktop draws it: every file in the order sent,
// pictures, videos, PDFs and the rest alike, then its words. VoiceOver reads it in the same order.

import type { SentAttachment } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { SentFiles } from "../src/components/SentFiles.tsx";
import type { SentPictureShown } from "../src/presentation/sent-files.ts";
import { DARK } from "../src/theme/tokens.ts";

const { load, runtime } = vi.hoisted(() => ({
  load: vi.fn(),
  runtime: {
    send: () => {},
    client: { store: { get: () => ({ connection: {} }), subscribe: () => () => {} } },
  },
}));
vi.mock("../src/sent-pictures.ts", () => ({ loadSentPicture: load }));
vi.mock("../src/runtime.ts", () => ({ useRuntime: () => runtime }));
vi.mock("../src/machine.ts", () => ({ useMachine: () => undefined }));
vi.mock("react-native", () => ({
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => false,
  },
  Image: "Image",
  Text: "Text",
  View: "View",
  Modal: "Modal",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { absoluteFill: {} },
  useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("../src/components/MessageActions.tsx", () => ({
  useHeldText: () => ({}),
  useHeldPress: () => ({}),
}));
vi.mock("../src/components/icons.tsx", () => ({ CloseIcon: "CloseIcon", FileIcon: "FileIcon" }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const png = (fileName: string): SentAttachment => ({
  fileName,
  mimeType: "image/png",
  sizeBytes: 9,
});
const files: SentAttachment[] = [
  png("first.png"),
  { fileName: "clip.mp4", mimeType: "video/mp4", sizeBytes: 4_096 },
  png("second.png"),
  { fileName: "report.pdf", mimeType: "application/pdf", sizeBytes: 3_072 },
  // Named as a picture, but its bytes aren't one: it is a named file.
  png("fake.png"),
  { fileName: "notes.md", mimeType: "text/markdown", sizeBytes: 2_048 },
];

let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = undefined;
  load.mockReset();
});

const show = (words: boolean) =>
  act(async () => {
    tree = create(
      createElement(
        SentFiles,
        { taskKey: "agent:otto:main", messageKey: "m-1", files, onScreen: true },
        words
          ? createElement("View", { testID: "words", accessibilityLabel: "Look at these" })
          : null,
      ),
    );
  });

/** What is drawn, and read, top to bottom. */
const drawn = () =>
  tree!.root
    .findAll(
      (n) =>
        typeof n.type === "string" &&
        ["sent-picture", "sent-file", "words"].includes(n.props.testID as string),
    )
    .map((n) => (n.props.accessibilityLabel as string).replace(/, \d+ KB$/, ""));

it("#4640: every file comes above your words in the order sent, pictures, videos, PDFs and the rest alike, while its pictures load and once they are shown", async () => {
  let finish!: () => void;
  const loaded = new Promise<void>((resolve) => (finish = resolve));
  load.mockImplementation(
    async (_send, _source, _stamp, { index }: { index: number }): Promise<SentPictureShown> => {
      await loaded;
      return index === 4 ? { status: "not-a-picture" } : { status: "shown", uri: `data:${index}` };
    },
  );
  await show(true);
  expect(drawn()).toEqual([
    "Loading Your picture: first.png",
    "clip.mp4",
    "Loading Your picture: second.png",
    "report.pdf",
    "Loading Your picture: fake.png",
    "notes.md",
    "Look at these",
  ]);
  await act(async () => finish());
  expect(drawn()).toEqual([
    "Your picture: first.png",
    "clip.mp4",
    "Your picture: second.png",
    "report.pdf",
    "fake.png",
    "notes.md",
    "Look at these",
  ]);
  // Each picture is read once, by its place among all the files, not among the pictures.
  expect(load.mock.calls.map((call) => call[3].index).sort()).toEqual([0, 2, 4]);
  // A picture above the words still opens larger.
  const second = tree!.root.find((n) => n.props.accessibilityLabel === "Your picture: second.png");
  await act(async () => second.props.onPress({ nativeEvent: {} }));
  expect(tree!.root.find((n) => n.props.testID === "picture-viewer")).toBeDefined();
});

it("#4640: a picture whose read failed is read again by Try again and shows in its own place", async () => {
  let reads = 0;
  load.mockImplementation(
    async (_send, _source, _stamp, { index }: { index: number }): Promise<SentPictureShown> =>
      index === 2 && (reads += 1) === 1
        ? { status: "failed", reason: "not-drawn" }
        : { status: "shown", uri: `data:${index}` },
  );
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await show(true);
  expect(drawn()[2]).toBe("second.png, 1 KB. The picture didn't load.");
  const [retry] = tree!.root.findAll((n) => n.props.testID === "sent-picture-retry");
  await act(async () => retry!.props.onPress({ nativeEvent: {} }));
  expect(drawn()).toEqual([
    "Your picture: first.png",
    "clip.mp4",
    "Your picture: second.png",
    "report.pdf",
    "Your picture: fake.png",
    "notes.md",
    "Look at these",
  ]);
  expect(load.mock.calls.map((call) => call[3].index).sort()).toEqual([0, 2, 2, 4]);
  error.mockRestore();
});

it("#1905: Try again on a picture that didn't load keeps the page's fill at rest and shows a pill's press", async () => {
  load.mockResolvedValue({ status: "failed", reason: "not-drawn" });
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await show(false);
  const [retry] = tree!.root.findAll(
    (n) => typeof n.type === "string" && n.props.testID === "sent-picture-retry",
  );
  const face = (pressed: boolean) =>
    Object.assign({}, ...[retry!.props.style({ pressed })].flat(9).filter(Boolean));
  expect(face(false).backgroundColor).toBe(DARK.bg);
  expect(face(true).backgroundColor).toBe(DARK["bg-inset"]);
  error.mockRestore();
});

it("#4640: files with no words keep the order they were sent in", async () => {
  load.mockResolvedValue({ status: "shown", uri: "data:x" });
  await show(false);
  expect(drawn()).toEqual([
    "Your picture: first.png",
    "clip.mp4",
    "Your picture: second.png",
    "report.pdf",
    "Your picture: fake.png",
    "notes.md",
  ]);
});

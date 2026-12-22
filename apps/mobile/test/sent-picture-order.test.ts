// The order of your message on the iPhone, as the desktop draws it: its pictures, then its
// words, then its other files, each in the order sent. VoiceOver reads it in the same order.

import type { SentAttachment } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { SentFiles } from "../src/components/SentFiles.tsx";
import type { SentPictureShown } from "../src/presentation/sent-files.ts";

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
  Image: "Image",
  Text: "Text",
  View: "View",
  Modal: "Modal",
  Pressable: "Pressable",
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
  { fileName: "notes.md", mimeType: "text/markdown", sizeBytes: 2048 },
  png("second.png"),
  // Named as a picture, but its bytes aren't one: it is a named file.
  png("fake.png"),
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

it("#3822: your pictures come first in their order, your words beneath them and your other files under the words, while they load and once shown", async () => {
  let finish!: () => void;
  const loaded = new Promise<void>((resolve) => (finish = resolve));
  load.mockImplementation(
    async (_send, _source, _stamp, { index }: { index: number }): Promise<SentPictureShown> => {
      await loaded;
      return index === 3 ? { status: "not-a-picture" } : { status: "shown", uri: `data:${index}` };
    },
  );
  await show(true);
  expect(drawn()).toEqual([
    "Loading Your picture: first.png",
    "Loading Your picture: second.png",
    "Loading Your picture: fake.png",
    "Look at these",
    "notes.md",
  ]);
  await act(async () => finish());
  expect(drawn()).toEqual([
    "Your picture: first.png",
    "Your picture: second.png",
    "Look at these",
    "notes.md",
    "fake.png",
  ]);
  // Each picture is read once, by its place among all the files, not among the pictures. The
  // one that moved under the words isn't read again.
  expect(load.mock.calls.map((call) => call[3].index).sort()).toEqual([0, 2, 3]);
  // A picture above the words still opens larger.
  const second = tree!.root.find((n) => n.props.accessibilityLabel === "Your picture: second.png");
  await act(async () => second.props.onPress({ nativeEvent: {} }));
  expect(tree!.root.find((n) => n.props.testID === "picture-viewer")).toBeDefined();
});

it("#3822: files with no words keep the order they were sent in", async () => {
  load.mockResolvedValue({ status: "shown", uri: "data:x" });
  await show(false);
  expect(drawn()).toEqual([
    "Your picture: first.png",
    "notes.md",
    "Your picture: second.png",
    "Your picture: fake.png",
  ]);
});

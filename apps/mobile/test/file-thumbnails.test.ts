// A handed-over file's thumbnail on iPhone (#1384): a row that leaves the screen stops the system
// making the thumbnail it asked for, and leaves one already made alone.
import type { BridgeCommand, ChatFile } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { deferred, until } from "./fixtures/waits.ts";
import { BotFiles } from "../src/components/BotFiles.tsx";
import { createDocumentPreviews, type NativePreview } from "../src/host/preview.ts";
import { documentThumbnails } from "../src/presentation/document-previews.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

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

const drawnOn = { gatewayId: "engine-1", target: 1, connectedAt: 20 };
const report: ChatFile = {
  artifactId: "file-1",
  name: "report.pdf",
  mimeType: "application/pdf",
  sizeBytes: 3,
};

let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = undefined;
  documentThumbnails.clear();
});

/** The file's row, on screen, once it has asked the system for its thumbnail. */
async function row() {
  const made = deferred<string | null>();
  const native = {
    sweep: vi.fn(async () => {}),
    open: vi.fn(async () => "closed" as const),
    cancel: vi.fn(async () => {}),
    picturePixels: vi.fn(async () => 16),
    thumbnail: vi.fn(() => made.promise),
    cancelThumbnail: vi.fn(async () => {}),
  } satisfies NativePreview;
  const runtime = {
    send: async (command: BridgeCommand) => {
      if (command.type === "readChatFile")
        return { status: "content", bytes: 3, transfer: { id: null, chunks: 1, data: "AQID" } };
      throw new Error(`unexpected ${command.type}`);
    },
    engine: true,
    redact: (s: string) => s,
    client: { store: { get: () => ({ connection: drawnOn }), subscribe: () => () => {} } },
    previews: createDocumentPreviews(native, () => "thumbnail-1"),
    shareFile: async () => {},
  } as unknown as Runtime;
  const draw = (onScreen: boolean) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(BotFiles, {
          taskKey: "task-1",
          files: [report],
          drawnOn,
          canLoad: true,
          onScreen,
        }),
      ),
    );
  await act(async () => {
    tree = create(draw(true));
  });
  await until(() => native.thumbnail.mock.calls.length > 0);
  expect(native.thumbnail).toHaveBeenCalledExactlyOnceWith("thumbnail-1", "report.pdf", "AQID");
  return { native, made, scrollAway: () => act(async () => tree!.update(draw(false))) };
}

it("#1384: a file row scrolled off screen stops the thumbnail it asked for", async () => {
  const { native, scrollAway } = await row();
  await scrollAway();
  expect(native.cancelThumbnail).toHaveBeenCalledExactlyOnceWith("thumbnail-1");
});

it("#1384: a thumbnail already made isn't stopped when its row leaves", async () => {
  const { native, made, scrollAway } = await row();
  await act(async () => made.resolve("png"));
  expect(tree!.root.findByProps({ testID: "bot-file-thumbnail" }).props.source).toEqual({
    uri: "data:image/png;base64,png",
  });
  await scrollAway();
  expect(native.cancelThumbnail).not.toHaveBeenCalled();
});

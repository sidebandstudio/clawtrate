// A looked-at picture that failed to load keeps its 96-point tile, and the whole tile is Try again.
import { fromBase64, type ChatPicture } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { BotPicture } from "../src/components/BotPicture.tsx";
import { createInlinePictures } from "../src/inline-pictures.ts";
import { creaturePng } from "./fixtures/creature-png.ts";

const { runtime, WINDOW } = vi.hoisted(() => ({ runtime: vi.fn(), WINDOW: { fontScale: 1 } }));
vi.mock("../src/runtime.ts", () => ({ useRuntime: runtime }));
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: () => {} },
  Image: "Image",
  Text: "Text",
  View: "View",
  Modal: "Modal",
  Pressable: "Pressable",
  StyleSheet: { absoluteFill: {} },
  useWindowDimensions: () => WINDOW,
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("../src/components/MessageActions.tsx", () => ({}));
vi.mock("../src/components/icons.tsx", () => ({
  CloseIcon: "CloseIcon",
  EyeIcon: "EyeIcon",
  FileIcon: "FileIcon",
  PictureMissingIcon: "PictureMissingIcon",
  ShareIcon: "ShareIcon",
}));

const stamp = { gatewayId: "gateway", target: 1, connectedAt: 20 };
const picture: ChatPicture = {
  artifactId: "looked-1",
  alt: "looked.png",
  prompt: null,
  mimeType: "image/png",
  width: null,
  height: null,
  sizeBytes: null,
  lookedAt: true,
};
const content = {
  status: "content",
  bytes: fromBase64(creaturePng)!.length,
  mimeType: "image/png",
  transfer: { chunks: 1, id: null, data: creaturePng },
};
const refused = { status: "failed", message: "Refused private words." };

let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = undefined;
  WINDOW.fontScale = 1;
});
async function tile(send: (command: unknown) => Promise<unknown>) {
  const connection = { ...stamp, status: "connected" };
  runtime.mockReturnValue({
    previews: { picturePixels: async () => 16 },
    inlinePictures: createInlinePictures(),
    client: { store: { get: () => ({ connection }), subscribe: () => () => {} } },
    send,
    redact: (s: string) => s.replaceAll("private words", "•••"),
  });
  await act(async () => {
    tree = create(
      createElement(BotPicture, {
        taskKey: "agent:pip:main",
        picture,
        drawnOn: stamp,
        canLoad: true,
        onScreen: true,
        thumbnailLabel: "Looked at picture 1",
      }),
    );
  });
}
const retry = () =>
  tree!.root.find((n) => typeof n.type === "string" && n.props.testID === "bot-picture-retry");
const flat = (style: unknown): Record<string, unknown> => Object.assign({}, ...[style].flat());
const words = () =>
  tree!.root.findAll((n) => (n.type as unknown) === "Text").map((n) => n.props.children);

it("#1936: a failed looked-at picture keeps its tile, with the picture-missing icon and Try again in one button", async () => {
  await tile(vi.fn().mockResolvedValue(refused));
  expect(retry().props.accessibilityRole).toBe("button");
  expect(flat(retry().props.style)).toMatchObject({ width: 96, height: 96, aspectRatio: 1 });
  expect(retry().findAll((n) => (n.type as unknown) === "PictureMissingIcon")).toHaveLength(1);
  expect(words()).toEqual(["Try again"]);
  // Nothing inside the tile is a control or a line of its own.
  expect(retry().findAll((n) => n.props.accessibilityRole !== undefined)).toEqual([retry()]);
  expect(tree!.root.findAll((n) => n.props.testID === "bot-picture-error")).toHaveLength(0);
});

it("#1936: pressing the failed tile tries again and shows the loading tile", async () => {
  let answer!: (read: unknown) => void;
  const send = vi
    .fn()
    .mockResolvedValueOnce(refused)
    .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  await tile(send);
  await act(async () => retry().props.onPress({ nativeEvent: {} }));
  expect(send).toHaveBeenCalledTimes(2);
  expect(() => retry()).toThrow();
  const loading = tree!.root.find(
    (n) => typeof n.type === "string" && n.props.accessibilityLabel === "Loading the picture",
  );
  expect(loading.props.accessibilityState).toEqual({ busy: true });
  expect(flat(loading.props.style)).toMatchObject({ width: 96, height: 96 });
  await act(async () => answer(content));
  expect(tree!.root.findAll((n) => (n.type as unknown) === "Image")).toHaveLength(1);
});

it("#1936: VoiceOver reads the failed tile's sentence with its reason, then Try again", async () => {
  await tile(vi.fn().mockResolvedValue(refused));
  expect(retry().props.accessibilityLabel).toBe(
    "Couldn't show the picture. Refused •••. Try again",
  );
});

it("#1936: at the largest text size the failed tile shows only its icon", async () => {
  WINDOW.fontScale = 3.12;
  await tile(vi.fn().mockResolvedValue(refused));
  expect(retry().findAll((n) => (n.type as unknown) === "PictureMissingIcon")).toHaveLength(1);
  expect(words()).toEqual([]);
  expect(retry().props.accessibilityLabel).toBe(
    "Couldn't show the picture. Refused •••. Try again",
  );
});

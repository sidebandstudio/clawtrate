// Mount the same attachment group as the transcript. Its image source must be the
// bounded transfer, and a late transfer must be released when its row has left.
import {
  fromBase64,
  MAX_CHAT_FILE_BYTES,
  type BridgeCommand,
  type ChatPicture,
} from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { EngineRefusal } from "@clawtrate/engine-client";
import { ChatInFrontContext } from "../src/file-links.ts";
import { SentFiles } from "../src/components/SentFiles.tsx";
import { BotFile, BotFiles } from "../src/components/BotFiles.tsx";
import { SHARE_WORDS, type ShareFile } from "../src/host/share.ts";
import { createInlinePictures, DISPLAY_PIXELS } from "../src/inline-pictures.ts";
import { DARK } from "../src/theme/tokens.ts";
import { chatRows, handedOverFiles } from "../src/transcript.ts";
import { creaturePng } from "./fixtures/creature-png.ts";
import { said, task, transcript } from "./fixtures/run-model.ts";

const { runtime } = vi.hoisted(() => ({ runtime: vi.fn() }));
vi.mock("../src/runtime.ts", () => ({ useRuntime: runtime }));
const openURL = vi.hoisted(() => vi.fn(async (_url: string) => {}));
const announced = vi.hoisted(() => [] as string[]);
const screen = vi.hoisted(() => ({ fontScale: 1 }));
const appChanges = vi.hoisted(() => new Set<(state: string) => void>());
vi.mock("react-native", () => ({
  AccessibilityInfo: {
    announceForAccessibility: (words: string) => announced.push(words),
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => false,
  },
  AppState: {
    addEventListener: (_event: string, changed: (state: string) => void) => {
      appChanges.add(changed);
      return { remove: () => appChanges.delete(changed) };
    },
  },
  Linking: { openURL },
  Image: "Image",
  Text: "Text",
  View: "View",
  Modal: "Modal",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { absoluteFill: {} },
  useWindowDimensions: () => screen,
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
}));
vi.mock("../src/components/MessageActions.tsx", () => ({}));
vi.mock("../src/components/icons.tsx", () => ({
  CloseIcon: "CloseIcon",
  FileIcon: "FileIcon",
  ShareIcon: "ShareIcon",
}));
const key = "agent:pip:picture";
const stamp = { gatewayId: "gateway", target: 1, connectedAt: 20 };
const expectedStamp = { gatewayId: stamp.gatewayId, target: stamp.target };
const artifactId = "artifact_managed_image_2de197ca-510c-4299-bd7a-ded7fe92de0c";
const data = creaturePng;
const uri = `data:image/png;base64,${data}`;
const bytes = fromBase64(data)!.length;
const content = {
  status: "content",
  bytes,
  mimeType: "image/png",
  transfer: { chunks: 1, id: null, data },
};
const image: ChatPicture = {
  artifactId,
  alt: "trail.png",
  prompt: null,
  mimeType: "image/png",
  width: null,
  height: null,
  sizeBytes: null,
};
// A bot's message with nothing but its picture.
const turn = said("assistant", "carrier:0", [], {
  pictures: [{ ...image, messageId: "carrier" }],
});
const files = handedOverFiles(turn);

let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = undefined;
});
// The picture viewer's zooming view, as iOS's scroll view takes a zoom.
const zoomTo = vi.fn();
const createNodeMock = (element: { type: unknown }) =>
  element.type === "ScrollView" ? { scrollResponderZoomTo: zoomTo } : null;
function phone(
  send: (command: BridgeCommand) => Promise<unknown>,
  gatewayId: string | null = stamp.gatewayId,
) {
  const drawnOn = { ...stamp, gatewayId };
  const connection = { ...drawnOn, status: "connected" };
  const listeners = new Set<() => void>();
  const picturePixels = vi.fn(async () => 16);
  const shareFile = vi.fn<ShareFile>(async () => "shared");
  const photosOff = vi.fn(() => true);
  runtime.mockReturnValue({
    shareFile,
    photosOff,
    previews: { picturePixels },
    inlinePictures: createInlinePictures(),
    client: {
      store: {
        get: () => ({ connection }),
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
    send,
    redact: (s: string) => s.replaceAll("private words", "•••"),
  });
  return {
    connection,
    picturePixels,
    shareFile,
    photosOff,
    identify: (id: string) =>
      act(async () => {
        connection.gatewayId = id;
        for (const listener of listeners) listener();
      }),
    show: (onScreen: boolean, canLoad = true, fill = false, attachments = files, inFront = true) =>
      act(async () => {
        const el = createElement(BotFiles, {
          taskKey: key,
          drawnOn,
          files: attachments,
          onScreen,
          canLoad,
          fill,
        });
        const chat = createElement(ChatInFrontContext.Provider, { value: inFront }, el);
        if (tree) tree.update(chat);
        else tree = create(chat, { createNodeMock });
      }),
  };
}
const host = (id: string) =>
  tree!.root.find((n) => typeof n.type === "string" && n.props.testID === id);
const images = () => tree!.root.findAll((n) => (n.type as unknown) === "Image");

it("F-535: the visible image-only message reads its id once, shows the failure, retries and opens the verified bytes larger", async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce({ status: "failed", message: "Refused private words." })
    .mockResolvedValue(content);
  const app = phone(send);
  await app.show(false);
  expect(send).not.toHaveBeenCalled();
  await app.show(true);
  expect(JSON.stringify(host("bot-picture-error").props.children)).toContain("Refused •••.");
  expect(images()).toHaveLength(0);
  await act(async () => host("bot-picture-retry").props.onPress({ nativeEvent: {} }));
  expect(images().map((n) => n.props.source.uri)).toEqual([uri]);
  expect(() => host("bot-picture")).toThrow();
  expect(host("bot-picture-loading").props.accessibilityState.busy).toBe(true);
  await act(async () =>
    images()[0]!.props.onLoad({ nativeEvent: { source: { width: 800, height: 400 } } }),
  );
  expect(host("bot-picture").props.accessibilityLabel).toBe("A picture the bot handed over");
  expect(send.mock.calls).toEqual(
    Array(2).fill([{ type: "readChatPicture", key, artifactId, stamp: expectedStamp }]),
  );
  await act(async () => host("bot-picture").props.onPress({ nativeEvent: {} }));
  expect(host("picture-viewer")).toBeDefined();
  expect(images().map((n) => n.props.source.uri)).toEqual([uri]);
  await act(async () => host("picture-viewer-close").props.onPress({ nativeEvent: {} }));
});

it("#1936: Share in the picture viewer hands the share sheet the bytes drawn, named by their type, and says why it couldn't", async () => {
  const app = phone(vi.fn().mockResolvedValue(content));
  await app.show(true);
  await act(async () =>
    images()[0]!.props.onLoad({ nativeEvent: { source: { width: 800, height: 400 } } }),
  );
  await act(async () => host("bot-picture").props.onPress({ nativeEvent: {} }));
  const share = () => host("picture-viewer-share");
  expect(share().props).toMatchObject({
    accessibilityLabel: "Share",
    accessibilityHint: "Opens the share sheet",
  });
  await act(async () => share().props.onPress({ nativeEvent: {} }));
  expect(app.shareFile).toHaveBeenCalledWith("picture.png", fromBase64(data), expect.anything());
  expect(() => host("picture-viewer-share-error")).toThrow();
  app.shareFile.mockRejectedValueOnce(new Error(SHARE_WORDS.noSheet));
  await act(async () => share().props.onPress({ nativeEvent: {} }));
  expect(host("picture-viewer-share-error").props.children).toBe(SHARE_WORDS.noSheet);
});

it("#8489: with Photos refused, the picture viewer and a file's row open iPhone Settings", async () => {
  const app = phone(vi.fn().mockResolvedValue(content));
  await app.show(true);
  await act(async () =>
    images()[0]!.props.onLoad({ nativeEvent: { source: { width: 800, height: 400 } } }),
  );
  await act(async () => host("bot-picture").props.onPress({ nativeEvent: {} }));
  app.shareFile.mockRejectedValueOnce(new Error(SHARE_WORDS.notSavedToPhotos));
  await act(async () => host("picture-viewer-share").props.onPress({ nativeEvent: {} }));
  expect(() => host("open-iphone-settings")).toThrow();
  app.shareFile.mockRejectedValueOnce(new Error(SHARE_WORDS.photosOff));
  await act(async () => host("picture-viewer-share").props.onPress({ nativeEvent: {} }));
  await act(async () => host("open-iphone-settings").props.onPress({ nativeEvent: {} }));
  await act(async () => host("picture-viewer-close").props.onPress({ nativeEvent: {} }));
  await app.show(true, true, true, [
    { artifactId, name: "leaf.png", mimeType: "image/png", sizeBytes: 4 } as never,
  ]);
  app.shareFile.mockRejectedValueOnce(new Error(SHARE_WORDS.photosOff));
  await act(async () => host("bot-file-save").props.onPress({ nativeEvent: {} }));
  await act(async () => host("open-iphone-settings").props.onPress({ nativeEvent: {} }));
  expect(openURL.mock.calls).toEqual([["app-settings:"], ["app-settings:"]]);
});

it("#8716: back from iPhone Settings with Photos on, a picture and a file's row no longer say it is off", async () => {
  const app = phone(vi.fn().mockResolvedValue(content));
  const settings = async (off: boolean) => {
    app.photosOff.mockReturnValue(off);
    await act(async () => host("open-iphone-settings").props.onPress({ nativeEvent: {} }));
    await act(async () => {
      for (const change of [...appChanges]) change("active");
    });
  };
  const refused = async (button: string) => {
    app.shareFile.mockRejectedValueOnce(new Error(SHARE_WORDS.photosOff));
    await act(async () => host(button).props.onPress({ nativeEvent: {} }));
    await settings(true);
    expect(host("open-iphone-settings")).toBeDefined();
    await settings(false);
    expect(() => host("open-iphone-settings")).toThrow();
  };
  await app.show(true);
  await act(async () =>
    images()[0]!.props.onLoad({ nativeEvent: { source: { width: 800, height: 400 } } }),
  );
  await act(async () => host("bot-picture").props.onPress({ nativeEvent: {} }));
  await refused("picture-viewer-share");
  expect(() => host("picture-viewer-share-error")).toThrow();
  await act(async () => host("picture-viewer-close").props.onPress({ nativeEvent: {} }));
  await app.show(true, true, true, [
    { artifactId, name: "leaf.png", mimeType: "image/png", sizeBytes: 4 } as never,
  ]);
  await refused("bot-file-save");
  expect(app.shareFile).toHaveBeenCalledTimes(2);
});

it("#5878: the picture viewer opens fitted in a view that zooms, under Share and Close; a double tap zooms in around the tap and back to fit, and it opens fitted again", async () => {
  const app = phone(vi.fn().mockResolvedValue(content));
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
  onTestFinished(() => now.mockRestore());
  zoomTo.mockClear();
  await app.show(true);
  const open = async () => {
    await act(async () =>
      images()[0]!.props.onLoad({ nativeEvent: { source: { width: 800, height: 400 } } }),
    );
    await act(async () => host("bot-picture").props.onPress({ nativeEvent: {} }));
    const zoomer = host("picture-viewer-zoom");
    const picture = host("picture-viewer-picture").parent!;
    await act(async () => {
      zoomer.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } } });
      picture.props.onLayout({
        nativeEvent: { layout: { x: 16, y: 300, width: 368, height: 184 } },
      });
    });
    const tap = (locationX: number, locationY: number) =>
      act(async () => picture.props.onPress({ nativeEvent: { locationX, locationY } }));
    return { zoomer, picture, tap };
  };
  let viewer = await open();
  expect(viewer.zoomer.props).toMatchObject({ minimumZoomScale: 1, bouncesZoom: true });
  expect(viewer.zoomer.props.maximumZoomScale).toBeGreaterThan(1);
  for (const control of ["picture-viewer-share", "picture-viewer-close"])
    expect(viewer.zoomer.findAll((n) => n.props.testID === control)).toHaveLength(0);
  // One tap, or two too far apart, zooms nothing.
  await viewer.tap(100, 50);
  now.mockReturnValue(1_600);
  await viewer.tap(100, 50);
  expect(zoomTo).not.toHaveBeenCalled();
  await viewer.tap(100, 50);
  // 2.5x closer, centred on the tap: the picture's place in the view plus the point in it.
  const closer = { x: 116 - 80, y: 350 - 160, width: 160, height: 320, animated: true };
  expect(zoomTo).toHaveBeenLastCalledWith(closer, true);
  await act(async () => viewer.zoomer.props.onScroll({ nativeEvent: { zoomScale: 2.5 } }));
  await viewer.tap(10, 10);
  await viewer.tap(10, 10);
  const fit = { x: 0, y: 0, width: 400, height: 800, animated: true };
  expect(zoomTo).toHaveBeenLastCalledWith(fit, true);
  // Closed while zoomed, it opens fitted: a double tap zooms in again.
  await act(async () => viewer.zoomer.props.onScroll({ nativeEvent: { zoomScale: 3 } }));
  await act(async () => host("picture-viewer-close").props.onPress({ nativeEvent: {} }));
  viewer = await open();
  await viewer.tap(100, 50);
  await viewer.tap(100, 50);
  expect(zoomTo).toHaveBeenLastCalledWith(closer, true);
  // A tap beside the picture closes it, as the backdrop does.
  await act(async () => viewer.picture.parent!.props.onPress({ nativeEvent: {} }));
  expect(() => host("picture-viewer")).toThrow();
});

it("F-535: the inline image receives bytes only after the device checks their dimensions and frames", async () => {
  const app = phone(vi.fn().mockResolvedValue(content));
  let finish!: (pixels: number) => void;
  app.picturePixels.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await app.show(true);
  expect(app.picturePixels).toHaveBeenCalledWith(data, "image/png");
  expect(images()).toHaveLength(0);
  await act(async () => finish(0));
  expect(images()).toHaveLength(0);
  expect(host("bot-file-info")).toBeDefined();
});

it("F-535: a picture from an old connection or an unprotected route asks for no bytes", async () => {
  const send = vi.fn().mockResolvedValue(content);
  const app = phone(send);
  await app.show(true, false);
  expect(JSON.stringify(host("bot-picture-error").props.children)).toContain("connection");
  app.connection.target++;
  await app.show(true);
  expect(JSON.stringify(host("bot-picture-error").props.children)).toContain(
    "connection couldn't be confirmed",
  );
  expect(send).not.toHaveBeenCalled();
  expect(images()).toHaveLength(0);
});

it("F-535: waits for the history connection to identify itself before requesting a picture", async () => {
  const send = vi.fn().mockResolvedValue(content);
  const app = phone(send, null);
  await app.show(true);
  expect(send).not.toHaveBeenCalled();
  await app.identify(stamp.gatewayId);
  expect(send.mock.calls).toEqual([
    [{ type: "readChatPicture", key, artifactId, stamp: expectedStamp }],
  ]);
});

it("F-535: a later connection cannot supply the missing identity for a picture", async () => {
  const send = vi.fn().mockResolvedValue(content);
  const app = phone(send, null);
  await app.show(true);
  app.connection.connectedAt++;
  await app.identify("another-gateway");
  expect(send).not.toHaveBeenCalled();
  expect(host("bot-picture-error")).toBeDefined();
});

it.each(["row leaves", "gateway changes"] as const)(
  "F-535: releases the transfer before asking for another part when the %s",
  async (change) => {
    let finish!: (value: unknown) => void;
    const send = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    const app = phone(send);
    await app.show(true);
    expect(send).toHaveBeenCalledWith({
      type: "readChatPicture",
      key,
      artifactId,
      stamp: expectedStamp,
    });
    if (change === "row leaves") await app.show(false);
    else await app.identify("replacement");
    await act(async () => finish({ ...content, transfer: { id: "pending", chunks: 2, data } }));
    expect(send.mock.calls).toEqual([
      [{ type: "readChatPicture", key, artifactId, stamp: expectedStamp }],
      [{ type: "releaseFile", id: "pending" }],
    ]);
    expect(images()).toHaveLength(0);
  },
);

async function sentPdfs(ids: string[]) {
  const attachments = ids.map((fileId) => ({
    fileId,
    fileName: "Map.pdf",
    mimeType: "application/pdf",
    sizeBytes: 4,
  }));
  const history = transcript(key, [said("user", "sent", "", { attachments, timestamp: 42 })]);
  const rows = chatRows(task({ key, botId: "pip" }), history, "Pip", 100, {
    connected: true,
    closed: false,
  });
  const row = rows.find((each) => each.kind === "user")!;
  const onOpen = vi.fn();
  phone(vi.fn());
  await act(async () => {
    tree = create(
      createElement(SentFiles, {
        taskKey: key,
        messageKey: row.messageKey,
        files: row.files,
        sentAt: row.sentAt,
        onScreen: false,
        renderDocument: (file, place) =>
          createElement(BotFile, {
            key: file.artifactId,
            file,
            place,
            taskKey: key,
            drawnOn: stamp,
            canLoad: true,
            onScreen: false,
            fill: false,
            onOpen,
          }),
      }),
    );
  });
  return onOpen;
}

it("#8423: two sent documents of one name and size show and announce their places", async () => {
  await sentPdfs([artifactId, "second"]);
  const labels = (id: string) =>
    tree!.root
      .findAll((n) => typeof n.type === "string" && n.props.testID === id)
      .map((node) => node.props.accessibilityLabel);
  expect(labels("bot-file-info")).toEqual(["Map.pdf, 1 of 2, 4 B", "Map.pdf, 2 of 2, 4 B"]);
  expect(labels("bot-file-save")).toEqual(["Save Map.pdf, 1 of 2", "Save Map.pdf, 2 of 2"]);
  for (const place of ["1 of 2", "2 of 2"]) {
    expect(
      tree!.root.findAll(
        (n) => (n.type as unknown) === "Text" && n.children.join("").includes(place),
      ),
    ).toHaveLength(1);
  }
});

it.each([
  [1.35, "row"],
  [1.65, "column"],
])("#8423: at %s times the text size a file's name and Save stand in a %s", async (scale, way) => {
  screen.fontScale = scale;
  onTestFinished(() => void (screen.fontScale = 1));
  await sentPdfs([artifactId]);
  expect(host("bot-file-row").props.style.flexDirection).toBe(way);
});

it("#8423: the reader gets the time of the message you sent the document with", async () => {
  const onOpen = await sentPdfs([artifactId]);
  await act(async () => host("bot-file-info").props.onPress({ nativeEvent: {} }));
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ artifactId, sentAt: 42 }));
});

it("#8423: a document you sent opens beside chat by its stored id and offers Save", async () => {
  const onOpen = await sentPdfs([artifactId]);
  await act(async () => host("bot-file-info").props.onPress({ nativeEvent: {} }));
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ artifactId, name: "Map.pdf" }));
  expect(host("bot-file-save").props.accessibilityLabel).toBe("Save Map.pdf");
});

it("F-115: opening a file beside chat carries its send time to the reader", async () => {
  const onOpen = vi.fn();
  phone(vi.fn());
  await act(async () => {
    tree = create(
      createElement(BotFiles, {
        taskKey: key,
        drawnOn: stamp,
        files: [
          { artifactId, name: "Map.pdf", mimeType: "application/pdf", sizeBytes: 4, sentAt: 42 },
        ],
        onScreen: false,
        canLoad: true,
        onOpen,
      }),
    );
  });
  await act(async () => host("bot-file-info").props.onPress({ nativeEvent: {} }));
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ artifactId, sentAt: 42 }));
});

it("#1488: a file that won't open in the reader says the engine's reason in the Mac's words, and Try again only while asking again may help", async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce({ status: "failed", message: "The file didn't load." })
    .mockResolvedValueOnce({ status: "failed", message: "This file is gone.", gone: true });
  phone(send);
  await act(async () => {
    tree = create(
      createElement(BotFiles, {
        taskKey: key,
        drawnOn: stamp,
        files: [{ artifactId, name: "plan.md", mimeType: "text/markdown", sizeBytes: 4 }],
        onScreen: false,
        canLoad: true,
      }),
    );
  });
  await act(async () => host("bot-file-info").props.onPress({ nativeEvent: {} }));
  expect(host("bot-file-note").props.children).toBe("Couldn't open plan.md. The file didn't load.");
  await act(async () => host("bot-file-preview-retry").props.onPress({ nativeEvent: {} }));
  expect(host("bot-file-note").props.children).toBe("Couldn't open plan.md. This file is gone.");
  expect(() => host("bot-file-preview-retry")).toThrow();
});

it("F-535: the same picture in the task's file list keeps its file preview and Save button", async () => {
  const send = vi.fn();
  await phone(send).show(false, true, true);
  expect(host("bot-file-info").props.accessibilityHint).toBe("Opens a preview");
  expect(host("bot-file-save").props.accessibilityLabel).toBe("Save trail.png");
  expect(images()).toHaveLength(0);
  expect(send).not.toHaveBeenCalled();
});

it("#1905: a file's Save button keeps the page's fill at rest and shows a pill's press", async () => {
  await phone(vi.fn()).show(false, true, true);
  const face = (pressed: boolean) =>
    Object.assign({}, ...[host("bot-file-save").props.style({ pressed })].flat(9).filter(Boolean));
  expect(face(false).backgroundColor).toBe(DARK.bg);
  expect(face(true).backgroundColor).toBe(DARK["bg-inset"]);
});

const attachments = (count: number) =>
  Array.from({ length: count }, (_, index) => {
    const file = files[0]!;
    const id = artifactId.slice(0, -1) + (index + 2);
    return {
      ...file,
      artifactId: id,
      picture: { ...file.picture!, artifactId: id, prompt: `Picture ${index + 1}` },
    };
  });

it("F-535: counts the actual canvas of each inline picture, lets the user show another and reuses the recent checked bytes on scroll", async () => {
  const send = vi.fn().mockResolvedValue(content);
  const app = phone(send);
  const batch = attachments(3);
  app.picturePixels.mockResolvedValue(8_388_608);
  await app.show(true, true, false, batch);
  expect(images()).toHaveLength(2);
  expect(host("bot-picture-show").props.accessibilityLabel).toBe("Show picture: Picture 3");
  await act(async () => host("bot-picture-show").props.onPress({ nativeEvent: {} }));
  expect(images()).toHaveLength(2);
  expect(host("bot-picture-show").props.accessibilityLabel).toBe("Show picture: Picture 2");
  const reads = send.mock.calls.length;
  await app.show(false);
  await app.show(true, true, false, [batch[2]!]);
  expect(images()).toHaveLength(1);
  expect(send).toHaveBeenCalledTimes(reads);
  await app.show(false);
  app.connection.connectedAt++;
  await app.show(true, true, false, [batch[2]!]);
  expect(host("bot-picture-error")).toBeDefined();
  expect(images()).toHaveLength(0);
});

it("F-535: limits tiny pictures too and gives the next visible one space when another leaves", async () => {
  const app = phone(vi.fn().mockResolvedValue(content));
  const batch = attachments(7);
  await app.show(true, true, false, batch);
  expect(images()).toHaveLength(6);
  expect(host("bot-picture-show").props.accessibilityLabel).toBe("Show picture: Picture 7");
  await app.show(true, true, false, batch.slice(1));
  expect(images()).toHaveLength(6);
  expect(() => host("bot-picture-show")).toThrow();
});

it("F-535: only one gateway picture transfer runs at once, and queued rows that leave never read", async () => {
  let finish!: (value: unknown) => void;
  const send = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(content);
  const app = phone(send);
  const batch = attachments(4);
  await app.show(true, true, false, batch);
  expect(send).toHaveBeenCalledTimes(1);
  await app.show(false);
  await app.show(true, true, false, [batch[3]!]);
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => finish(content));
  expect(send.mock.calls.map(([cmd]) => cmd.artifactId)).toEqual([
    batch[0]!.artifactId,
    batch[3]!.artifactId,
  ]);
  expect(images()).toHaveLength(1);
});

it("#1667: a picture that failed stays failed when its row scrolls away and back, and reads again only on Try again", async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce({ status: "failed", message: "Service unavailable." })
    .mockResolvedValue(content);
  const app = phone(send);
  const away = async () => {
    await app.show(false);
    await app.show(true);
    // Far offscreen the transcript unmounts the row itself.
    await act(async () => tree!.unmount());
    tree = undefined;
    await app.show(true);
  };
  await app.show(true);
  await away();
  expect(JSON.stringify(host("bot-picture-error").props.children)).toContain(
    "Service unavailable.",
  );
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => host("bot-picture-retry").props.onPress({ nativeEvent: {} }));
  expect(send).toHaveBeenCalledTimes(2);
  expect(images()).toHaveLength(1);
});

it("#1667: a picture that fails to draw gives its share of the on-screen budget to the next one", async () => {
  const app = phone(vi.fn().mockResolvedValue(content));
  app.picturePixels.mockResolvedValue(DISPLAY_PIXELS);
  await app.show(true, true, false, attachments(2));
  expect(images()).toHaveLength(1);
  expect(host("bot-picture-show").props.accessibilityLabel).toBe("Show picture: Picture 2");
  await act(async () => images()[0]!.props.onError());
  expect(host("bot-file-info")).toBeDefined();
  expect(() => host("bot-picture-show")).toThrow();
  expect(images()).toHaveLength(1);
});

it("#1667: VoiceOver reads a picture by the description it was made from", async () => {
  await phone(vi.fn().mockResolvedValue(content)).show(true, true, false, attachments(1));
  await act(async () =>
    images()[0]!.props.onLoad({ nativeEvent: { source: { width: 800, height: 400 } } }),
  );
  expect(host("bot-picture").props.accessibilityLabel).toBe(
    "Picture made from the description: Picture 1",
  );
});

it.each([
  ["over the pixels it draws", content, DISPLAY_PIXELS + 1],
  ["it can't measure", content, 0],
  ["over 5 MB whose size came with its bytes", { status: "piece" }, 16],
])(
  "#8925: on iPhone, a bot's picture %s is a file that opens and saves, also after it scrolled away",
  async (_, read, pixels) => {
    const send = vi.fn(async (command: BridgeCommand) =>
      command.type === "readChatPicture" ? read : { status: "failed", message: "Gone." },
    );
    const app = phone(send);
    app.picturePixels.mockResolvedValue(pixels);
    await app.show(true);
    expect(() => host("bot-picture-error")).toThrow();
    expect(host("bot-file-info").props).toMatchObject({
      accessibilityRole: "button",
      accessibilityLabel: "trail.png",
    });
    expect(host("bot-file-save")).toBeDefined();
    await app.show(false);
    expect(host("bot-file-info")).toBeDefined();
    await act(async () => tree!.unmount());
    tree = undefined;
    await app.show(true);
    expect(host("bot-file-info")).toBeDefined();
    expect(send.mock.calls.filter(([each]) => each.type === "readChatPicture")).toHaveLength(1);
    await act(async () => host("bot-file-save").props.onPress({ nativeEvent: {} }));
    expect(send).toHaveBeenLastCalledWith({
      type: "readChatFile",
      key,
      artifactId,
      stamp: expectedStamp,
    });
  },
);

it("#8924: on iPhone, Save hands on a bot's file over 5 MB whole, and never one cut short", async () => {
  const size = MAX_CHAT_FILE_BYTES + 3;
  const whole = new Uint8Array(size).fill(7);
  const send = vi.fn();
  const app = phone(send);
  let given = [whole.subarray(0, 1_000), whole.subarray(1_000)];
  const handedFile = vi.fn(() => ({
    name: "Tour.mp4",
    size,
    async *pieces() {
      yield* given;
    },
  }));
  runtime.mockReturnValue({ ...runtime(), engine: true, handedFile });
  await app.show(true, true, false, [
    { artifactId: "tour", name: "Tour.mp4", mimeType: "video/mp4", sizeBytes: size },
  ]);
  expect(host("bot-file-note").props.children).toBe(
    "Too large to open here. Save it to open it in another app.",
  );
  expect(host("bot-file-info").props.disabled).toBe(true);
  await act(async () => host("bot-file-save").props.onPress({ nativeEvent: {} }));
  expect(handedFile).toHaveBeenCalledWith(expectedStamp, key, "tour");
  expect(send).not.toHaveBeenCalled();
  const [name, bytes] = app.shareFile.mock.calls[0]!;
  expect(name).toBe("Tour.mp4");
  expect(Buffer.compare(bytes, whole)).toBe(0);
  given = [whole.subarray(0, 1_000)];
  await act(async () => host("bot-file-save").props.onPress({ nativeEvent: {} }));
  expect(app.shareFile).toHaveBeenCalledOnce();
  expect(host("bot-file-note").props.children).toBe(
    "Couldn't save it. The file's content could not be read.",
  );
  expect(host("bot-file-retry")).toBeDefined();
});

it("#8925: a picture that passes the pixel check and iOS then can't draw is its file row, also after it scrolled away", async () => {
  const send = vi.fn().mockResolvedValue(content);
  const app = phone(send);
  await app.show(true);
  await act(async () => images()[0]!.props.onError());
  expect(() => host("bot-picture-error")).toThrow();
  expect(host("bot-file-save")).toBeDefined();
  await act(async () => tree!.unmount());
  tree = undefined;
  await app.show(true);
  expect(host("bot-file-save")).toBeDefined();
  expect(send.mock.calls.filter(([each]) => each.type === "readChatPicture")).toHaveLength(1);
});

/** Files over 5 MB on an engine: each read waits for `go`, then gives its bytes in one piece. */
function large(size = MAX_CHAT_FILE_BYTES + 3) {
  const send = vi.fn(async () => ({ status: "too-large", limit: MAX_CHAT_FILE_BYTES }));
  const app = phone(send);
  const go = Promise.withResolvers<void>();
  const handedFile = vi.fn((_stamp: unknown, _task: string, name: string) => ({
    name,
    size,
    async *pieces() {
      await go.promise;
      yield new Uint8Array(size);
    },
  }));
  runtime.mockReturnValue({ ...runtime(), engine: true, handedFile });
  const files = (sizeBytes: number | null, ...names: string[]) =>
    names.map((name) => ({ artifactId: name, name, mimeType: "video/mp4", sizeBytes }));
  const press = (id: string, at = 0) =>
    act(async () =>
      tree!.root
        .findAll((n) => typeof n.type === "string" && n.props.testID === id)
        [at]!.props.onPress({ nativeEvent: {} }),
    );
  // Only the names: printing a failed check of 32 MB runs out of memory.
  const shared = () => app.shareFile.mock.calls.map(([name]) => name);
  return { ...app, send, go, handedFile, files, press, shared };
}

it("#8924: one large Save runs at a time, and another says so before it reads anything", async () => {
  const app = large();
  await app.show(true, true, false, app.files(MAX_CHAT_FILE_BYTES + 3, "One.mp4", "Two.mp4"));
  await app.press("bot-file-save");
  await app.press("bot-file-save", 1);
  expect(app.handedFile).toHaveBeenCalledOnce();
  const notes = () =>
    tree!.root
      .findAll((n) => typeof n.type === "string" && n.props.testID === "bot-file-note")
      .map((n) => n.props.children);
  expect(notes()).toEqual([
    "Reading…",
    "Couldn't save it. Another large file is being saved. Try again once it is done.",
  ]);
  await act(async () => app.go.resolve());
  await app.press("bot-file-retry");
  expect(app.shared()).toEqual(["One.mp4", "Two.mp4"]);
});

it("#8924: a file the engine says is over the most it sends is never read", async () => {
  const size = 32 * 1024 * 1024 + 1;
  const app = large(size);
  app.go.resolve();
  await app.show(true, true, false, app.files(size, "Tour.mp4"));
  await app.press("bot-file-save");
  expect(app.shared()).toEqual([]);
  expect(host("bot-file-note").props.children).toBe(
    "Couldn't save it. Tour.mp4 is too large. Files can be up to 32 MB.",
  );
  expect(() => host("bot-file-retry")).toThrow();
});

it("#8924: a file of unknown size that is over 5 MB keeps Save when it can't be opened, and saves", async () => {
  const app = large();
  app.go.resolve();
  await app.show(true, true, false, app.files(null, "Tour.mp4"));
  await app.press("bot-file-info");
  expect(host("bot-file-note").props.children).toBe(
    "Too large to open here. Save it to open it in another app.",
  );
  await app.press("bot-file-save");
  expect(app.shared()).toEqual(["Tour.mp4"]);
});

it("#8924: VoiceOver hears that a large file is read and shared, and never the limit it isn't held to", async () => {
  const app = large();
  app.go.resolve();
  await app.show(true, true, false, app.files(MAX_CHAT_FILE_BYTES + 3, "Tour.mp4"));
  announced.length = 0;
  await app.press("bot-file-save");
  expect(announced).toEqual(["Reading…", "Shared."]);
  app.shareFile.mockResolvedValueOnce("dismissed");
  await app.press("bot-file-save");
  expect(announced).toEqual(["Reading…", "Shared.", "Reading…"]);
});

it("#9089: covering the chat cancels a pending Save and the row can save again", async () => {
  const app = large();
  const row = app.files(MAX_CHAT_FILE_BYTES + 3, "Tour.mp4");
  await app.show(true, true, false, row);
  await app.press("bot-file-save");
  await app.show(true, true, false, row, false);
  await app.show(true, true, false, row);
  expect(host("bot-file-save").props.accessibilityState.busy).toBe(false);
  await app.press("bot-file-save");
  await act(async () => app.go.resolve());
  expect(app.handedFile).toHaveBeenCalledTimes(2);
  expect(app.shared()).toEqual(["Tour.mp4"]);
});

it("#9090: the picture viewer shares a bot's named file under its own name", async () => {
  const app = phone(vi.fn().mockResolvedValue(content));
  runtime.mockReturnValue({ ...runtime(), engine: true });
  await app.show(true);
  await act(async () =>
    images()[0]!.props.onLoad({ nativeEvent: { source: { width: 800, height: 400 } } }),
  );
  await act(async () => host("bot-picture").props.onPress({ nativeEvent: {} }));
  await act(async () => host("picture-viewer-share").props.onPress({ nativeEvent: {} }));
  expect(app.shareFile).toHaveBeenCalledWith("trail.png", fromBase64(data), expect.anything());
});

it("#9091: Save offers no retry for a large file the engine says is gone", async () => {
  const app = large();
  await app.show(true, true, false, app.files(MAX_CHAT_FILE_BYTES + 3, "Tour.mp4"));
  await app.press("bot-file-save");
  await act(async () => app.go.reject(new EngineRefusal("This file is gone.")));
  expect(host("bot-file-note").props.children).toBe("Couldn't save it. This file is gone.");
  expect(() => host("bot-file-retry")).toThrow();
});

it("#9092: a file stays busy until its native reader opens or fails", async () => {
  const app = phone(vi.fn().mockResolvedValue(content));
  const opening = Promise.withResolvers<string>();
  const open = vi.fn(() => opening.promise);
  runtime.mockReturnValue({ ...runtime(), previews: { open } });
  await app.show(false, true, false, [
    { artifactId, name: "map.pdf", mimeType: "application/pdf", sizeBytes: bytes },
  ]);
  await act(async () => host("bot-file-info").props.onPress({ nativeEvent: {} }));
  expect(open).toHaveBeenCalledOnce();
  expect(host("bot-file-note").props.children).toBe("Reading…");
  expect(host("bot-file-save").props.disabled).toBe(true);
  await act(async () => opening.resolve("failed"));
  expect(host("bot-file-save").props.disabled).toBe(false);
  expect(host("bot-file-preview-retry")).toBeDefined();
});

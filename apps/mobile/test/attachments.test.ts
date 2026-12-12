// Files from "+" on iPhone (#54: F-284, F-285, F-286), rendered: the real chat and its composer
// over the real core client and a bridge session with core's file store, against the in-memory
// gateway core's own tests use, as composer.test.ts draws them. The system's pickers are a fake
// that hands back files of the test's own; their native side has checks of its own here, over
// Expo's modules as stand-ins. Files under a message are drawn by `SentFiles`, which has tests of
// its own (own-pictures.test.ts), so here it is a host element that keeps its props.

import {
  AttachmentStore,
  createBridgeSession,
  createStore,
  type BridgeCommand,
  type ClawtrateClient,
  type ClawtrateState,
  toBase64,
  type Task,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  grantingGateway,
  KEY,
  openTask,
  sentTexts,
} from "../../../packages/core/test/client-harness.ts";
import {
  deferred,
  GatewayError,
  memoryStorage,
  sleep,
  until,
  type FakeGateway,
} from "../../../packages/core/test/fake-gateway.ts";
import { sentRow, solidPng } from "../../../packages/core/test/sent-attachments-rows.ts";
import { createArrangements } from "../src/arrangements.ts";
import { createAttached, type Attached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts, DRAFTS_KEY, draftKey, type Drafts } from "../src/drafts.ts";
import { createQuestionDrafts } from "../src/question-drafts.ts";
import { createPickers, type Picked, type PickedFile, type Pickers } from "../src/host/pickers.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { ATTACH_WORDS, attachedView } from "../src/presentation/attachments.ts";
import { COMPOSER_WORDS } from "../src/presentation/composer.ts";
import { createReadsForget, READS_KEY } from "../src/reads.ts";
import { FOLDED_KEY } from "../src/folded.ts";
import { eraseLocalGateway, RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { UseAnotherGateway } from "../src/screens/Connect.tsx";
import { NewTask } from "../src/screens/NewTask.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { LIGHT } from "../src/theme/tokens.ts";

type Sheet = {
  options: { options: string[]; cancelButtonIndex?: number };
  pick: (n: number) => void;
};

const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  /** The menus "+" opened, the latest last. */
  sheets: [] as Sheet[],
  /** What Expo's modules were asked, in order (the pickers' own checks). */
  asked: [] as Array<[string, unknown]>,
  /** The camera's answer when it is asked for. */
  camera: { granted: true },
  /** Whether the device has a camera (modules/clawtrate-camera). */
  hasCamera: true,
  /** The sizes of the files the stand-in file system has. */
  sizes: new Map<string, number>(),
  /** What exists in the stand-in file system. */
  exists: new Set<string>(),
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Image: "Image",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
    useWindowDimensions: () => native.window,
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: () => {},
      sendAccessibilityEvent: () => {},
    },
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], pick: (n: number) => void) =>
        native.sheets.push({ options, pick }),
    },
  };
});
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<object>()),
  StatusStrip: "StatusStrip",
}));
vi.mock("../src/gateway-read.ts", async (load) => ({
  ...(await load<typeof GatewayReadModule>()),
  useGatewayRead: () => {},
}));
vi.mock("expo-clipboard", () => ({}));
vi.mock("../src/host/index.ts", () => ({
  APP_VERSION: "0.1.0",
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));
// Expo's native modules, as the pickers use them: each call is noted, and the answers are the
// test's own.
vi.mock("expo-image-picker", () => ({
  UIImagePickerPreferredAssetRepresentationMode: { Current: "current", Compatible: "compatible" },
  launchImageLibraryAsync: async (options: unknown) => {
    native.asked.push(["launchImageLibraryAsync", options]);
    // What the system hands over in its compatible form: a HEIC photo as JPEG, named for it.
    return {
      canceled: false,
      assets: [
        {
          uri: "file:///cache/ImagePicker/A1.jpg",
          fileName: "IMG_0001.jpg",
          mimeType: "image/jpeg",
        },
        { uri: "file:///cache/ImagePicker/B2.mov", fileName: null, mimeType: undefined },
        // A name that doesn't end as the copy handed over does, and one with no ending.
        {
          uri: "file:///cache/ImagePicker/E5.jpg",
          fileName: "IMG_0003.HEIC",
          mimeType: "image/jpeg",
        },
        { uri: "file:///cache/ImagePicker/F6.png", fileName: "Screenshot", mimeType: "image/png" },
      ],
    };
  },
  requestCameraPermissionsAsync: async () => {
    native.asked.push(["requestCameraPermissionsAsync", null]);
    return native.camera;
  },
  requestMediaLibraryPermissionsAsync: async () => {
    native.asked.push(["requestMediaLibraryPermissionsAsync", null]);
    return { granted: true };
  },
  launchCameraAsync: async (options: unknown) => {
    native.asked.push(["launchCameraAsync", options]);
    return {
      canceled: false,
      assets: [{ uri: "file:///cache/ImagePicker/C3.jpg", fileName: null, mimeType: "image/jpeg" }],
    };
  },
}));
vi.mock("expo-document-picker", () => ({
  getDocumentAsync: async (options: unknown) => {
    native.asked.push(["getDocumentAsync", options]);
    return {
      canceled: false,
      assets: [
        {
          uri: "file:///cache/DocumentPicker/D4.pdf",
          name: "lease.pdf",
          mimeType: "application/pdf",
        },
      ],
    };
  },
}));
vi.mock("expo-file-system", () => {
  const CACHE = "file:///cache/";
  class File {
    readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    get size() {
      return native.sizes.get(this.uri) ?? 0;
    }
    get exists() {
      return native.exists.has(this.uri);
    }
    delete() {
      native.asked.push(["delete", this.uri]);
      native.exists.delete(this.uri);
    }
    base64() {
      native.asked.push(["base64", this.uri]);
      return Promise.resolve("Ynl0ZXM=");
    }
  }
  class Directory {
    readonly uri: string;
    constructor(parent: { uri: string }, name: string) {
      this.uri = `${parent.uri}${name}`;
    }
    get exists() {
      return native.exists.has(this.uri);
    }
    delete() {
      native.asked.push(["delete", this.uri]);
      native.exists.delete(this.uri);
    }
  }
  return { File, Directory, Paths: { cache: { uri: CACHE } } };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BOT = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const TASK: Task = {
  key: KEY,
  botId: "otto",
  sessionId: null,
  title: "Disk space",
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: false,
};
const OTHER: Task = { ...TASK, key: "agent:otto:backups", title: "Backups" };
const MIB = 1024 * 1024;
/** A credential this device holds: never shown, a file's name included. */
const SECRET = "device-token-7f3a9c2e";

beforeEach(() => {
  native.sheets = [];
  native.asked = [];
  native.camera = { granted: true };
  native.hasCamera = true;
  native.sizes = new Map();
  native.exists = new Set();
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
afterEach(() => vi.unstubAllGlobals());

/** The system's pickers, as the test sets them: what each gives, and each read and delete. */
type FakePickers = Pickers & {
  next: Partial<Record<"photos" | "camera" | "files", Picked | Error>>;
  /** The room Photos was offered each time. */
  rooms: number[];
  content: Map<string, string>;
  reads: string[];
  removed: string[];
  /** Reads that wait for this before they give the content. */
  hold: Promise<void> | null;
  unreadable: Set<string>;
};

function fakePickers(): FakePickers {
  const answer = (which: "photos" | "camera" | "files") => {
    const next = pickers.next[which] ?? { status: "cancelled" as const };
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  const pickers: FakePickers = {
    next: {},
    rooms: [],
    content: new Map(),
    reads: [],
    removed: [],
    hold: null,
    unreadable: new Set(),
    photos: (most) => {
      pickers.rooms.push(most);
      return answer("photos");
    },
    camera: () => answer("camera"),
    files: () => answer("files"),
    read: async (uri) => {
      pickers.reads.push(uri);
      if (pickers.hold) await pickers.hold;
      if (pickers.unreadable.has(uri)) throw new Error("The file is gone.");
      return pickers.content.get(uri)!;
    },
    write: async () => "file:///cache/Edited/1",
    remove: (uri) => void pickers.removed.push(uri),
    sweep: () => {},
  };
  return pickers;
}

/** A file the person chose, with content of the test's own, or only a size when it is never read. */
function chosen(
  pickers: FakePickers,
  name: string,
  mimeType: string,
  content: Uint8Array | number,
) {
  const uri = `file:///cache/DocumentPicker/${name}`;
  if (typeof content !== "number") pickers.content.set(uri, toBase64(content));
  return { uri, name, mimeType, bytes: typeof content === "number" ? content : content.length };
}

const SHOT = solidPng(6, 4, [38, 110, 196]);
const NOTES = Uint8Array.from("Disk is 91% full.\n", (char) => char.charCodeAt(0));

/** The scroll view's and the field's native parts: what the chat asks of them. */
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView"
    ? { scrollTo: () => {}, scrollToEnd: () => {} }
    : element.type === "TextInput"
      ? { focus: () => {} }
      : null;

type Screen = {
  task?: Task;
  newTask?: boolean;
  state?: (state: ClawtrateState) => ClawtrateState;
};

type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  pickers: FakePickers;
  store: AttachmentStore;
  drafts: Drafts;
  attached: Attached;
  update: (screen: Screen) => Promise<void>;
};

/** The chat of a task, drawn from the client's state, over a session with core's file store. */
async function draw(
  client: ClawtrateClient,
  screen: Screen = {},
  options: {
    drafts?: Drafts;
    refuse?: (command: BridgeCommand) => Error | null;
  } = {},
): Promise<Drawn> {
  const pickers = fakePickers();
  let ids = 0;
  const store = new AttachmentStore({ newId: () => `held-${(ids += 1)}` });
  const session = createBridgeSession(client, { attachments: store });
  const drafts = options.drafts ?? createDrafts(memoryStorage(), client.store);
  const commands: BridgeCommand[] = [];
  const attached = createAttached(store, pickers);
  const runtime = {
    client,
    send: (command: BridgeCommand) => {
      commands.push(command);
      const refused = options.refuse?.(command);
      return refused ? Promise.reject(refused) : session.apply(command);
    },
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts,
    pickers,
    attached,
  } as unknown as Runtime;
  function Live({ task, newTask, state: shape }: Screen) {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    const state = shape ? shape(live) : live;
    return newTask
      ? createElement(NewTask, { state, bot: BOT, onBack: () => {}, onCreated: () => {} })
      : createElement(Chat, {
          state,
          bot: BOT,
          task: task ?? TASK,
          now: 0,
          onBack: () => {},
          onRead: () => {},
          autoFocus: false,
        });
  }
  const tree = (each: Screen) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(ThemeContext.Provider, { value: themeFor("light") }, createElement(Live, each)),
    );
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(screen), { createNodeMock });
  });
  return {
    renderer,
    commands,
    pickers,
    store,
    drafts,
    attached,
    update: (next) => act(async () => renderer.update(tree(next))),
  };
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const all = (drawn: Drawn, id: string) =>
  drawn.renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (drawn: Drawn, id: string) => {
  const found = all(drawn, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
const texts = (drawn: Drawn, id: string) => all(drawn, id).map(textOf);
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const type = (drawn: Drawn, text: string) =>
  act(async () => one(drawn, "composer-field").props.onChangeText(text));
const settle = (check: () => boolean) => act(() => until(check));

/** Open "+" and choose its item `index` (Photos, Camera, Files), with what the picker gives. */
async function choose(drawn: Drawn, which: "photos" | "camera" | "files", picked: Picked | Error) {
  drawn.pickers.next[which] = picked;
  await press(one(drawn, "attach"));
  const sheet = native.sheets.at(-1)!;
  await act(async () => {
    sheet.pick(["photos", "camera", "files"].indexOf(which));
    await sleep(0);
  });
}
const files = (...each: PickedFile[]): Picked => ({ status: "picked", files: each });

/** The chosen files as VoiceOver reads them: name and size, or why one can't go. */
const chips = (drawn: Drawn) =>
  drawn.renderer.root
    .findAll(
      (node) =>
        typeof node.type === "string" &&
        ["attached-file", "attached-refused"].includes(node.props.testID as string),
    )
    .map((chip) => {
      const label = chip.findAll(
        (node) => typeof node.type === "string" && node.props.accessible,
      )[0]!.props.accessibilityLabel as string;
      return `${chip.props.testID === "attached-refused" ? "refused" : "file"}: ${label}`;
    });

/** The files `SentFiles` is given under each of your messages, outbox and history, in order. */
const filesShown = (drawn: Drawn) =>
  drawn.renderer.root
    .findAll((node) => (node.type as unknown) === "SentFiles")
    .map((node) => (node.props.files as Array<{ fileName: string }>).map((f) => f.fileName));

type Sent = {
  message: string;
  attachments?: Array<{ type: string; mimeType: string; fileName: string; content: string }>;
};
const sends = (gateway: FakeGateway) => gateway.calls("chat.send") as Sent[];
const base64 = toBase64;

/** The connection drops and comes back, and says who its gateway is once the test answers. */
async function reconnecting(client: ClawtrateClient, gateway: FakeGateway) {
  const named = deferred<unknown>();
  gateway.handlers["gateway.identity.get"] = () => named.promise;
  gateway.dropAll();
  await settle(
    () =>
      client.state.connection.status === "connected" && client.state.connection.gatewayId === null,
  );
  return async (deviceId: string) => {
    named.resolve({ deviceId });
    await settle(() => client.state.connection.gatewayId === deviceId);
    await act(() => sleep(30));
  };
}

describe('files from "+" in a task\'s composer (F-284)', () => {
  it('F-284: "+" at the left of the bar opens Photos, Camera and Files; what is chosen sits above the field with its name, its size and Remove', async () => {
    const { client } = await openTask();
    const drawn = await draw(client);
    // "+" comes first in the bar, a round 40-point button with a 44-point target.
    const bar = one(drawn, "composer");
    const first = bar.findAll(
      (node) => typeof node.type === "string" && node !== bar && node.props.testID,
    )[0]!;
    expect(first.props).toMatchObject({
      testID: "attach",
      accessibilityRole: "button",
      accessibilityLabel: "Attach files",
      hitSlop: 2,
    });
    await press(one(drawn, "attach"));
    expect(native.sheets.at(-1)!.options).toEqual({
      options: ["Photos", "Camera", "Files", "Cancel"],
      cancelButtonIndex: 3,
    });
    // Cancel adds nothing, and asks no picker.
    await act(async () => native.sheets.at(-1)!.pick(3));
    expect(drawn.pickers.rooms).toEqual([]);
    expect(all(drawn, "attached")).toHaveLength(0);

    await choose(
      drawn,
      "photos",
      files(
        chosen(drawn.pickers, "shot.png", "image/png", SHOT),
        chosen(drawn.pickers, "notes.txt", "text/plain", 2_048),
      ),
    );
    await choose(
      drawn,
      "files",
      files(chosen(drawn.pickers, "lease.pdf", "application/pdf", 3 * MIB)),
    );
    expect(chips(drawn)).toEqual([
      "file: shot.png, 1 KB",
      "file: notes.txt, 2 KB",
      "file: lease.pdf, 3.0 MB",
    ]);
    // A picture shows a small preview of the app's copy; any other file, the file icon.
    const previews = drawn.renderer.root.findAll((node) => (node.type as unknown) === "Image");
    expect(previews.map((node) => node.props.source)).toEqual([
      { uri: "file:///cache/DocumentPicker/shot.png" },
    ]);
    // Nothing is read until the message is sent.
    expect(drawn.pickers.reads).toEqual([]);
    // Each has Remove, by its name; removed, its copy goes with it.
    const removes = all(drawn, "attached-remove");
    expect(removes.map((node) => node.props.accessibilityLabel)).toEqual([
      "Remove shot.png",
      "Remove notes.txt",
      "Remove lease.pdf",
    ]);
    await press(removes[1]!);
    expect(chips(drawn)).toEqual(["file: shot.png, 1 KB", "file: lease.pdf, 3.0 MB"]);
    expect(drawn.pickers.removed).toEqual(["file:///cache/DocumentPicker/notes.txt"]);
    // Files and no words: Send is there.
    expect(one(drawn, "send").props.accessibilityState).toBeUndefined();
    client.stop();
  });

  it('F-284: a new task\'s composer has no "+": a new task takes no files', async () => {
    const { client } = await openTask();
    const drawn = await draw(client, { newTask: true });
    expect(all(drawn, "composer-field")).toHaveLength(1);
    expect(all(drawn, "attach")).toHaveLength(0);
    // The field keeps its own left edge in the bar then.
    expect(one(drawn, "composer").props.style.paddingLeft).toBe(16);
    client.stop();
  });

  it("F-284: Photos offers only the room left in the message, by core's count", async () => {
    const { client } = await openTask();
    const drawn = await draw(client);
    await choose(drawn, "photos", files());
    await choose(
      drawn,
      "files",
      files(
        ...Array.from({ length: 3 }, (_, n) =>
          chosen(drawn.pickers, `n${n}.txt`, "text/plain", 10),
        ),
      ),
    );
    await choose(drawn, "photos", files());
    expect(drawn.pickers.rooms).toEqual([20, 17]);
    client.stop();
  });

  it("F-284: the files go with the words in one message, through core, each read only as it is sent; the copies go once core has them", async () => {
    const { client, gateway, transcript } = await openTask();
    const drawn = await draw(client);
    await type(drawn, "Here is the disk report");
    await choose(
      drawn,
      "files",
      files(
        chosen(drawn.pickers, "shot.png", "image/png", SHOT),
        chosen(drawn.pickers, "notes.txt", "text/plain", NOTES),
      ),
    );
    expect(drawn.pickers.reads).toEqual([]);
    await press(one(drawn, "send"));
    await settle(() => sends(gateway).length === 1);
    expect(sends(gateway)[0]).toMatchObject({
      message: "Here is the disk report",
      attachments: [
        { type: "image", mimeType: "image/png", fileName: "shot.png", content: base64(SHOT) },
        { type: "file", mimeType: "text/plain", fileName: "notes.txt", content: base64(NOTES) },
      ],
    });
    expect(drawn.pickers.reads).toEqual([
      "file:///cache/DocumentPicker/shot.png",
      "file:///cache/DocumentPicker/notes.txt",
    ]);
    // The field and the files above it are free for the next message.
    expect(one(drawn, "composer-field").props.value).toBe("");
    expect(all(drawn, "attached")).toHaveLength(0);
    // Core holds them for the message now: the app's copies are gone, and the store is empty.
    expect(drawn.pickers.removed).toEqual(drawn.pickers.reads);
    expect(drawn.store.available()).toBe(32 * MIB);
    expect(transcript().outbox[0]!.attachments.map((each) => each.fileName)).toEqual([
      "shot.png",
      "notes.txt",
    ]);
    client.stop();
  });

  it("F-284: files alone send too, with no words", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    expect(all(drawn, "send")).toHaveLength(0);
    await choose(drawn, "camera", files(chosen(drawn.pickers, "photo.jpg", "image/jpeg", SHOT)));
    await press(one(drawn, "send"));
    await settle(() => sends(gateway).length === 1);
    expect(sends(gateway)[0]!.message).toBe("");
    expect(sends(gateway)[0]!.attachments!.map((each) => each.fileName)).toEqual(["photo.jpg"]);
    client.stop();
  });

  it("F-284: a HEIC from Files goes as it is, as on the desktop: an image by its type, with its own name, bytes and limit", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    const scan = Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112, 104, 101, 105, 99]);
    await choose(
      drawn,
      "files",
      files(
        chosen(drawn.pickers, "scan.heic", "image/heic", scan),
        chosen(drawn.pickers, "large.heic", "image/heic", 7 * MIB),
      ),
    );
    // An image's limit, as core and the desktop give any image/ type.
    expect(chips(drawn)).toEqual([
      "file: scan.heic, 1 KB",
      "refused: large.heic, 7.0 MB. Images can be up to 6 MB.",
    ]);
    await press(all(drawn, "attached-remove")[1]!);
    await press(one(drawn, "send"));
    await settle(() => sends(gateway).length === 1);
    expect(sends(gateway)[0]!.attachments).toEqual([
      { type: "image", mimeType: "image/heic", fileName: "scan.heic", content: base64(scan) },
    ]);
    client.stop();
  });

  it("F-284: Camera turned off for the app, or no camera at all, says what to do in one line, and adds nothing; a picker that fails says so", async () => {
    const { client } = await openTask();
    const drawn = await draw(client);
    await choose(drawn, "camera", { status: "camera-off" });
    expect(texts(drawn, "attach-line")).toEqual([
      "Camera access is off for Clawtrate. Turn it on in Settings.",
    ]);
    expect(chips(drawn)).toEqual([]);
    // A device with no camera, such as the Simulator, and a camera picker that fails, each say so.
    await choose(drawn, "camera", { status: "no-camera" });
    expect(texts(drawn, "attach-line")).toEqual([
      "This device has no camera. Choose Photos or Files instead.",
    ]);
    await choose(drawn, "camera", new Error("Missing camera or camera roll permission"));
    expect(texts(drawn, "attach-line")).toEqual(["Couldn't open Camera."]);
    expect(chips(drawn)).toEqual([]);
    // The next pick starts afresh.
    await choose(drawn, "files", new Error("No view to present from"));
    expect(texts(drawn, "attach-line")).toEqual(["Couldn't open Files."]);
    await choose(drawn, "files", files(chosen(drawn.pickers, "a.txt", "text/plain", 5)));
    expect(all(drawn, "attach-line")).toHaveLength(0);
    expect(chips(drawn)).toEqual(["file: a.txt, 1 KB"]);
    client.stop();
  });
});

describe("a file the gateway won't take (F-285)", () => {
  it("F-285: stays as a marked chip naming the limit, Send is disabled until it is removed, and then a valid 1 MiB file in the same message sends", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    await type(drawn, "Two pictures");
    const big = chosen(drawn.pickers, "big.png", "image/png", Math.round(8.2 * MIB));
    const pdf = chosen(drawn.pickers, "lease.pdf", "application/pdf", new Uint8Array(MIB).fill(7));
    await choose(drawn, "photos", files(big, pdf));
    expect(chips(drawn)).toEqual([
      "refused: big.png, 8.2 MB. Images can be up to 6 MB.",
      "file: lease.pdf, 1.0 MB",
    ]);
    expect(one(drawn, "attached-refused").props.style.backgroundColor).toBe(LIGHT["danger-soft"]);
    // Send is grey, and says why.
    expect(one(drawn, "send").props).toMatchObject({
      disabled: true,
      accessibilityState: { disabled: true },
      accessibilityHint: "Remove the files that are too large to send.",
    });
    expect(one(drawn, "send").props.style({ pressed: false }).backgroundColor).toBe(
      LIGHT["bg-bubble"],
    );
    // Pressed anyway, nothing is tried: nothing goes, nothing is read, no refusal comes back,
    // and the words and the files stay as they are.
    await press(one(drawn, "send"));
    await act(() => sleep(30));
    expect(drawn.commands.filter((each) => each.type === "sendMessage")).toEqual([]);
    expect(all(drawn, "composer-notice")).toHaveLength(0);
    expect(sends(gateway)).toEqual([]);
    expect(drawn.pickers.reads).toEqual([]);
    expect(one(drawn, "composer-field").props.value).toBe("Two pictures");
    // Removing it lets the rest go.
    await press(all(drawn, "attached-remove")[0]!);
    expect(one(drawn, "send").props).toMatchObject({ disabled: false });
    await press(one(drawn, "send"));
    await settle(() => sends(gateway).length === 1);
    expect(sends(gateway)[0]!.attachments!.map((each) => each.fileName)).toEqual(["lease.pdf"]);
    expect(drawn.pickers.reads).toEqual([pdf.uri]);
    client.stop();
  });

  it("F-285: the gateway's own smaller limits mark a file, in the same words", async () => {
    const gateway = grantingGateway();
    const hello = gateway.connectReply;
    gateway.connectReply = (params, url) => {
      const reply = hello(params, url) as { ok: true; payload: { policy: object } };
      return {
        ...reply,
        payload: {
          ...reply.payload,
          policy: {
            ...reply.payload.policy,
            attachments: { maxImageBytes: MIB, maxBytes: 2 * MIB },
          },
        },
      };
    };
    const { client } = await openTask({ gateway });
    await until(() => client.state.connection.sendLimits?.imageBytes === MIB);
    const drawn = await draw(client);
    await choose(
      drawn,
      "files",
      files(
        chosen(drawn.pickers, "shot.png", "image/png", 2 * MIB),
        chosen(drawn.pickers, "log.txt", "text/plain", 3 * MIB),
      ),
    );
    expect(chips(drawn)).toEqual([
      "refused: shot.png, 2.0 MB. Images can be up to 1 MB.",
      "refused: log.txt, 3.0 MB. Files can be up to 2 MB.",
    ]);
    client.stop();
  });

  it("F-285: a pick past the message's file limit keeps the files up to it and says the rest weren't added; many files scroll, with Remove and Send in reach", async () => {
    const { client } = await openTask();
    const drawn = await draw(client);
    const many = Array.from({ length: 22 }, (_, n) =>
      chosen(drawn.pickers, `n${n}.txt`, "text/plain", 10),
    );
    await choose(drawn, "files", files(...many.slice(0, 3)));
    await choose(drawn, "files", files(...many.slice(3)));
    expect(chips(drawn)).toHaveLength(20);
    expect(chips(drawn).at(-1)).toBe("file: n19.txt, 1 KB");
    expect(texts(drawn, "attach-line")).toEqual([
      "2 files weren't added. A message can carry up to 20 files.",
    ]);
    // Their copies go; nothing past the limit is marked or sent.
    expect(drawn.pickers.removed).toEqual([many[20]!.uri, many[21]!.uri]);
    expect(all(drawn, "attached-note")).toHaveLength(0);
    // The chips scroll within a fifth of the window, above the bar with Send.
    const list = one(drawn, "attached-list");
    expect(list.props.style).toEqual({ maxHeight: 169 });
    expect(list.findAll((node) => node.props.testID === "attached-remove")).toHaveLength(20);
    expect(one(drawn, "send").props.disabled).toBe(false);
    client.stop();
  });

  it("a pick that comes back keeps files up to the limit as it is then", async () => {
    const { client } = await openTask();
    let most = 2;
    const limited = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: {
        ...state.connection,
        sendLimits: { ...state.connection.sendLimits!, files: most },
      },
    });
    const drawn = await draw(client, { state: limited });
    const picked = deferred<Picked>();
    drawn.pickers.files = () => picked.promise;
    await press(one(drawn, "attach"));
    await act(async () => native.sheets.at(-1)!.pick(2));
    // The limit grows while Files is open.
    most = 4;
    await drawn.update({ state: limited });
    const three = ["a", "b", "c"].map((name) =>
      chosen(drawn.pickers, `${name}.txt`, "text/plain", 10),
    );
    await act(async () => {
      picked.resolve(files(...three));
      await sleep(0);
    });
    expect(chips(drawn)).toHaveLength(3);
    expect(all(drawn, "attach-line")).toHaveLength(0);
    expect(drawn.pickers.removed).toEqual([]);
    client.stop();
  });

  it("F-285: more files than a message can carry, however they came, or more than it can send, says so under them in the desktop's words", async () => {
    const twentyOne = Array.from({ length: 21 }, (_, n) => ({
      key: `f${n}`,
      name: `n${n}.txt`,
      mimeType: "text/plain",
      bytes: 10,
      uri: `file:///cache/DocumentPicker/n${n}.txt`,
      error: null,
    }));
    const view = attachedView(twentyOne, { taskKey: KEY, text: "", steer: false }, null);
    expect(view.note).toBe("21 files attached. A message can carry up to 20 files.");
    expect(view.sendReason).toBe(view.note);
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    // Two files each within their limit but together too much.
    await choose(
      drawn,
      "files",
      files(
        chosen(drawn.pickers, "a.pdf", "application/pdf", 10 * MIB),
        chosen(drawn.pickers, "b.pdf", "application/pdf", 10 * MIB),
      ),
    );
    expect(chips(drawn)).toEqual(["file: a.pdf, 10.0 MB", "file: b.pdf, 10.0 MB"]);
    expect(texts(drawn, "attached-note")).toEqual([
      expect.stringMatching(
        /^26\.7 MB to send with its files\. A message can carry up to 25 MB\.$/,
      ),
    ]);
    await press(one(drawn, "send"));
    await act(() => sleep(30));
    expect(all(drawn, "composer-notice")).toHaveLength(0);
    expect(sends(gateway)).toEqual([]);
    client.stop();
  });
});

describe("a message with files on its way (F-286)", () => {
  it("F-286: shows Sending with its files under it while it goes, then history's row with them, shown once", async () => {
    const { client, gateway, transcript } = await openTask();
    const answer = deferred<unknown>();
    gateway.handlers["chat.send"] = () => answer.promise;
    const drawn = await draw(client);
    await type(drawn, "Here is the shelf");
    await choose(drawn, "photos", files(chosen(drawn.pickers, "shelf.png", "image/png", SHOT)));
    await press(one(drawn, "send"));
    await settle(() => sends(gateway).length === 1);
    const id = transcript().outbox[0]!.id;
    expect(texts(drawn, "outgoing-caption")).toEqual(["Sending"]);
    const under = one(drawn, "outgoing").findAll((node) => (node.type as unknown) === "SentFiles");
    expect(under).toHaveLength(1);
    expect(under[0]!.props).toMatchObject({
      taskKey: KEY,
      messageKey: id,
      files: [{ fileName: "shelf.png", mimeType: "image/png", sizeBytes: SHOT.length }],
      onScreen: false,
    });
    // Its picture is read, from this app's copy, once the message comes on screen.
    const lay = (node: ReactTestInstance, y: number, height: number) =>
      act(async () =>
        node.props.onLayout({ nativeEvent: { layout: { x: 0, y, width: 390, height } } }),
      );
    await lay(one(drawn, "transcript"), 0, 700);
    let row = one(drawn, "outgoing");
    while (!row.props.onLayout) row = row.parent!;
    await lay(row, 40, 160);
    expect(one(drawn, "outgoing").findByType("SentFiles" as never).props.onScreen).toBe(true);
    answer.resolve({ runId: "run-1", status: "started" });
    await settle(() => transcript().outbox[0]?.status === "sent");
    gateway.handlers["chat.history"] = () => ({
      messages: [
        sentRow(id, "Here is the shelf", [
          {
            url: "media://inbound/shelf---3f2a8c1e-7d44-4b0e-9a51-6c2d1e8f0b7a.png",
            contentType: "image/png",
            kind: "image",
            fileName: "shelf.png",
            sizeBytes: SHOT.length,
          },
        ]),
      ],
      hasMore: false,
    });
    gateway.emit("chat", {
      runId: transcript().runs.at(-1)!.id,
      sessionKey: KEY,
      seq: 2,
      state: "final",
    });
    await settle(() => transcript().outbox.length === 0);
    // History's row stands in its place, with the file, once.
    expect(all(drawn, "outgoing")).toHaveLength(0);
    expect(texts(drawn, "turn-user")).toEqual(["Here is the shelf"]);
    expect(filesShown(drawn)).toEqual([["shelf.png"]]);
    client.stop();
  });

  it("a file's name never shows a credential this device holds, chosen or sent, and goes as it is", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["chat.send"] = () => new Promise(() => {});
    const drawn = await draw(client);
    await choose(
      drawn,
      "files",
      files(chosen(drawn.pickers, `${SECRET}.txt`, "text/plain", NOTES)),
    );
    expect(chips(drawn)).toEqual([`file: ${REDACTED}.txt, 1 KB`]);
    expect(all(drawn, "attached-remove")[0]!.props.accessibilityLabel).toBe(
      `Remove ${REDACTED}.txt`,
    );
    await press(one(drawn, "send"));
    await settle(() => sends(gateway).length === 1);
    expect(filesShown(drawn)).toEqual([[`${REDACTED}.txt`]]);
    expect(sends(gateway)[0]!.attachments![0]!.fileName).toBe(`${SECRET}.txt`);
    client.stop();
  });

  it("F-286: a message that is files alone has its state read from its line, Sent too once the gateway takes it", async () => {
    const { client, gateway, transcript } = await openTask();
    const answer = deferred<unknown>();
    gateway.handlers["chat.send"] = () => answer.promise;
    const drawn = await draw(client);
    await choose(drawn, "files", files(chosen(drawn.pickers, "notes.txt", "text/plain", NOTES)));
    await press(one(drawn, "send"));
    await settle(() => sends(gateway).length === 1);
    expect(all(drawn, "outgoing-waiting")).toHaveLength(0);
    expect(one(drawn, "outgoing-caption").props.accessibilityElementsHidden).toBe(false);
    expect(filesShown(drawn)).toEqual([["notes.txt"]]);
    answer.resolve({ runId: "run-1", status: "started" });
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(texts(drawn, "outgoing-caption")).toEqual(["Sent"]);
    expect(one(drawn, "outgoing-caption").props.accessibilityElementsHidden).toBe(false);
    client.stop();
  });
});

describe("a message with files that doesn't go", () => {
  it("F-075: a refused send keeps its files for Resend, which sends them again", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "The bot is busy." });
    };
    const drawn = await draw(client);
    await type(drawn, "Check the disk");
    await choose(drawn, "files", files(chosen(drawn.pickers, "notes.txt", "text/plain", NOTES)));
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "failed");
    expect(texts(drawn, "outgoing-caption")).toEqual(["Failed to send"]);
    expect(filesShown(drawn)).toEqual([["notes.txt"]]);
    let run = 0;
    gateway.handlers["chat.send"] = () => ({ runId: `run-${(run += 1)}`, status: "started" });
    await press(one(drawn, "outgoing-retryMessage"));
    await settle(() => sends(gateway).length === 2 && transcript().outbox[0]?.status === "sent");
    expect(sends(gateway).map((each) => each.attachments)).toEqual([
      [{ type: "file", mimeType: "text/plain", fileName: "notes.txt", content: base64(NOTES) }],
      [{ type: "file", mimeType: "text/plain", fileName: "notes.txt", content: base64(NOTES) }],
    ]);
    // Read once: Resend is core's own copy.
    expect(drawn.pickers.reads).toHaveLength(1);
    client.stop();
  });

  it("F-287: written offline, files and words are marked to send after reconnect and sent exactly once", async () => {
    const { client, gateway, transcript } = await openTask();
    const drawn = await draw(client);
    gateway.refuseConnections = true;
    gateway.dropAll();
    await settle(() => client.state.connection.status !== "connected");
    await type(drawn, "While you were away");
    await choose(drawn, "files", files(chosen(drawn.pickers, "notes.txt", "text/plain", NOTES)));
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox.length === 1);
    expect(texts(drawn, "outgoing-caption")).toEqual(["Sends when reconnected"]);
    expect(filesShown(drawn)).toEqual([["notes.txt"]]);
    expect(sends(gateway)).toEqual([]);
    gateway.refuseConnections = false;
    await settle(() => transcript().outbox[0]?.status === "sent");
    await act(() => sleep(60));
    expect(sentTexts(gateway)).toEqual(["While you were away"]);
    expect(sends(gateway)[0]!.attachments!.map((each) => each.fileName)).toEqual(["notes.txt"]);
    client.stop();
  });

  it("refused before the gateway is asked, the words and files come back, ahead of files chosen since, with why", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(
      client,
      {},
      {
        refuse: (command) =>
          command.type === "sendMessage"
            ? new Error(
                "Files of earlier messages are still waiting to go out; send or delete some of them first.",
              )
            : null,
      },
    );
    await type(drawn, "Two files");
    await choose(drawn, "files", files(chosen(drawn.pickers, "a.txt", "text/plain", NOTES)));
    // The read waits, so another file can be chosen while the first goes.
    const reading = deferred<void>();
    drawn.pickers.hold = reading.promise;
    await press(one(drawn, "send"));
    expect(all(drawn, "attached")).toHaveLength(0);
    await choose(drawn, "files", files(chosen(drawn.pickers, "b.txt", "text/plain", NOTES)));
    expect(chips(drawn)).toEqual(["file: b.txt, 1 KB"]);
    await act(async () => reading.resolve());
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(chips(drawn)).toEqual(["file: a.txt, 1 KB", "file: b.txt, 1 KB"]);
    expect(one(drawn, "composer-field").props.value).toBe("Two files");
    expect(textOf(one(drawn, "composer-notice"))).toBe(
      "Couldn't send this message.Files of earlier messages are still waiting to go out; send or delete some of them first.",
    );
    // What core's store held for it is let go, and the copy kept to send again.
    expect(drawn.store.available()).toBe(32 * MIB);
    expect(drawn.pickers.removed).toEqual([]);
    expect(sends(gateway)).toEqual([]);
    client.stop();
  });

  it("a file that can't be read as it is sent comes back marked, nothing is sent, and Send waits until it is removed", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    await type(drawn, "Report");
    const gone = chosen(drawn.pickers, "gone.txt", "text/plain", NOTES);
    await choose(drawn, "files", files(chosen(drawn.pickers, "ok.txt", "text/plain", NOTES), gone));
    drawn.pickers.unreadable.add(gone.uri);
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(chips(drawn)).toEqual([
      "file: ok.txt, 1 KB",
      "refused: gone.txt, Couldn't be read. Remove it and add it again.",
    ]);
    expect(textOf(one(drawn, "composer-notice"))).toBe(
      "Couldn't send this message.gone.txt: Couldn't be read. Remove it and add it again.",
    );
    expect(one(drawn, "send").props.accessibilityHint).toBe("Remove the files that can't be sent.");
    expect(drawn.store.available()).toBe(32 * MIB);
    expect(drawn.commands.filter((each) => each.type === "sendMessage")).toEqual([]);
    expect(sends(gateway)).toEqual([]);
    client.stop();
  });
});

describe("a copy that changed", () => {
  it("a copy whose content isn't the size it was chosen at comes back marked unreadable, and nothing is sent", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    const changed = chosen(drawn.pickers, "notes.txt", "text/plain", NOTES);
    drawn.pickers.content.set(changed.uri, toBase64(Uint8Array.from([1, 2, 3])));
    await choose(drawn, "files", files(changed));
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(chips(drawn)).toEqual([
      "refused: notes.txt, Couldn't be read. Remove it and add it again.",
    ]);
    expect(sends(gateway)).toEqual([]);
    expect(drawn.store.available()).toBe(32 * MIB);
    client.stop();
  });
});

describe("files follow their draft", () => {
  it("files that take a while to read go only if Send still goes, to the gateway it was pressed on: else words and files go back to their draft", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    const mine = draftKey(client.state.connection, KEY);
    await type(drawn, "Here is the report");
    await choose(drawn, "files", files(chosen(drawn.pickers, "report.txt", "text/plain", NOTES)));
    const reading = deferred<void>();
    drawn.pickers.hold = reading.promise;
    await press(one(drawn, "send"));
    // Another gateway answers at the same address while the file is read.
    const answer = await reconnecting(client, gateway);
    await answer("another-gateway");
    await act(async () => reading.resolve());
    await settle(() => drawn.attached.get(mine).length === 1);
    expect(sends(gateway)).toEqual([]);
    expect(drawn.commands.filter((each) => each.type === "sendMessage")).toEqual([]);
    expect(drawn.drafts.get(mine)).toBe("Here is the report");
    expect(drawn.attached.get(mine).map((chip) => chip.name)).toEqual(["report.txt"]);
    expect(drawn.store.available()).toBe(32 * MIB);
    client.stop();
  });

  it("a chat left while its files are read sends nothing once another gateway is named: core's state decides, not the chat's last look", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    const mine = draftKey(client.state.connection, KEY);
    await type(drawn, "Sent as I left");
    await choose(drawn, "files", files(chosen(drawn.pickers, "large.txt", "text/plain", NOTES)));
    const reading = deferred<void>();
    drawn.pickers.hold = reading.promise;
    await press(one(drawn, "send"));
    await act(async () => drawn.renderer.unmount());
    const answer = await reconnecting(client, gateway);
    await answer("another-gateway");
    await act(async () => reading.resolve());
    await settle(() => drawn.attached.get(mine).length === 1);
    expect(sends(gateway)).toEqual([]);
    expect(drawn.commands.filter((each) => each.type === "sendMessage")).toEqual([]);
    expect(drawn.drafts.get(mine)).toBe("Sent as I left");
    client.stop();
  });

  it("a Send pressed while it waits goes with exactly the words and files it was pressed with, or not at all", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    await type(drawn, "With the first file");
    await choose(drawn, "files", files(chosen(drawn.pickers, "first.txt", "text/plain", NOTES)));
    let answer = await reconnecting(client, gateway);
    await press(one(drawn, "send"));
    expect(texts(drawn, "composer-waits")).toEqual([
      `${COMPOSER_WORDS.naming}${COMPOSER_WORDS.retry}`,
    ]);
    // Another file in place of the first: once Send may go, nothing goes by itself.
    await press(all(drawn, "attached-remove")[0]!);
    await choose(drawn, "files", files(chosen(drawn.pickers, "second.txt", "text/plain", NOTES)));
    await answer("gateway-test");
    expect(sends(gateway)).toEqual([]);
    expect(chips(drawn)).toEqual(["file: second.txt, 1 KB"]);
    // Pressed again while it waits, and left as it was: those words and that file go.
    answer = await reconnecting(client, gateway);
    await press(one(drawn, "send"));
    await answer("gateway-test");
    await settle(() => sends(gateway).length === 1);
    expect(sends(gateway)[0]).toMatchObject({
      message: "With the first file",
      attachments: [{ fileName: "second.txt" }],
    });
    client.stop();
  });

  it("a Send that waits sends nothing, and reads no file, once the gateway's limits refuse its files", async () => {
    const gateway = grantingGateway();
    const { client } = await openTask({ gateway });
    const drawn = await draw(client);
    await type(drawn, "With the log");
    await choose(drawn, "files", files(chosen(drawn.pickers, "log.txt", "text/plain", 3 * MIB)));
    const reads = drawn.pickers.reads.length;
    await reconnecting(client, gateway);
    await press(one(drawn, "send"));
    expect(all(drawn, "composer-waits")).toHaveLength(1);
    // While it waits, the gateway comes back with a smaller limit, and then names itself.
    const hello = gateway.connectReply;
    gateway.connectReply = (params, url) => {
      const reply = hello(params, url) as { ok: true; payload: { policy: object } };
      const policy = {
        ...reply.payload.policy,
        attachments: { maxImageBytes: MIB, maxBytes: MIB },
      };
      return { ...reply, payload: { ...reply.payload, policy } };
    };
    const answer = await reconnecting(client, gateway);
    await answer("gateway-test");
    expect(chips(drawn)).toEqual(["refused: log.txt, 3.0 MB. Files can be up to 1 MB."]);
    expect(sends(gateway)).toEqual([]);
    expect(drawn.pickers.reads).toHaveLength(reads);
    expect(one(drawn, "composer-field").props.value).toBe("With the log");
    client.stop();
  });

  it('"+" shows only once the gateway has named itself: no file waits under a name it may not keep', async () => {
    const { client } = await openTask();
    // Drafts that have seen no gateway named yet, on a connection that hasn't named one.
    const drawn = await draw(
      client,
      {
        state: (state) => ({ ...state, connection: { ...state.connection, gatewayId: null } }),
      },
      { drafts: createDrafts(memoryStorage()) },
    );
    expect(all(drawn, "composer-field")).toHaveLength(1);
    expect(all(drawn, "attach")).toHaveLength(0);
    expect(one(drawn, "composer").props.style.paddingLeft).toBe(16);
    await drawn.update({});
    expect(all(drawn, "attach")).toHaveLength(1);
    client.stop();
  });

  it("Use another gateway ends a pick or a send under way: what lands after it keeps nothing and deletes its copies", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    const mine = draftKey(client.state.connection, KEY);
    // A pick that lands after it.
    const picked = deferred<Picked>();
    drawn.pickers.files = () => picked.promise;
    await press(one(drawn, "attach"));
    await act(async () => native.sheets.at(-1)!.pick(2));
    await act(async () => {
      drawn.drafts.forget();
      drawn.attached.forget();
    });
    const late = chosen(drawn.pickers, "late.txt", "text/plain", NOTES);
    await act(async () => picked.resolve(files(late)));
    expect(drawn.attached.get(mine)).toEqual([]);
    expect(drawn.pickers.removed).toEqual([late.uri]);
    // A send whose file is read after it: nothing goes, and nothing comes back.
    drawn.pickers.files = () =>
      Promise.resolve(files(chosen(drawn.pickers, "read.txt", "text/plain", NOTES)));
    await type(drawn, "Read after Forget");
    await press(one(drawn, "attach"));
    await act(async () => native.sheets.at(-1)!.pick(2));
    const reading = deferred<void>();
    drawn.pickers.hold = reading.promise;
    await press(one(drawn, "send"));
    await act(async () => {
      drawn.drafts.forget();
      drawn.attached.forget();
    });
    await act(async () => reading.resolve());
    await act(() => sleep(30));
    expect(sends(gateway)).toEqual([]);
    expect(drawn.attached.get(mine)).toEqual([]);
    expect(drawn.drafts.get(mine)).toBe("");
    expect(all(drawn, "composer-notice")).toHaveLength(0);
    expect(drawn.pickers.removed).toEqual([late.uri, "file:///cache/DocumentPicker/read.txt"]);
    expect(drawn.store.available()).toBe(32 * MIB);
    client.stop();
  });

  it("another task shows its own files and none of these; back in the first, they are there", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    await choose(drawn, "files", files(chosen(drawn.pickers, "a.txt", "text/plain", NOTES)));
    await drawn.update({ task: OTHER });
    expect(chips(drawn)).toEqual([]);
    await drawn.update({ task: TASK });
    expect(chips(drawn)).toEqual(["file: a.txt, 1 KB"]);
    expect(sends(gateway)).toEqual([]);
    client.stop();
  });

  it("another gateway shows none of them, and nothing goes there or, once back, by itself", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    await choose(drawn, "files", files(chosen(drawn.pickers, "a.txt", "text/plain", NOTES)));
    const elsewhere = (state: ClawtrateState) => ({
      ...state,
      connection: { ...state.connection, gatewayId: "another-gateway" },
    });
    await drawn.update({ state: elsewhere });
    expect(chips(drawn)).toEqual([]);
    await type(drawn, "Just words");
    await press(one(drawn, "send"));
    expect(all(drawn, "composer-waits")).toHaveLength(1);
    await drawn.update({});
    await act(() => sleep(30));
    expect(chips(drawn)).toEqual(["file: a.txt, 1 KB"]);
    expect(sends(gateway)).toEqual([]);
    expect(drawn.pickers.reads).toEqual([]);
    client.stop();
  });

  it("files a picker gives after the screen moved on go to the draft it was opened for", async () => {
    const { client } = await openTask();
    const drawn = await draw(client);
    const picked = deferred<Picked>();
    drawn.pickers.files = () => picked.promise;
    await press(one(drawn, "attach"));
    await act(async () => native.sheets.at(-1)!.pick(2));
    await drawn.update({ task: OTHER });
    await act(async () =>
      picked.resolve(files(chosen(drawn.pickers, "a.txt", "text/plain", NOTES))),
    );
    expect(chips(drawn)).toEqual([]);
    await drawn.update({ task: TASK });
    expect(chips(drawn)).toEqual(["file: a.txt, 1 KB"]);
    client.stop();
  });

  it("F-014 F-027: Use another gateway forgets the words and the files written for it, how this phone arranged and folded its bots, and what it read there (#1200)", async () => {
    const pickers = fakePickers();
    const attached = createAttached(new AttachmentStore({ newId: () => "x" }), pickers);
    attached.add("gw|a", [chosen(pickers, "a.txt", "text/plain", 1)]);
    const drafts = { forgetGateway: vi.fn() };
    const kept = new Map<string, string>();
    const arrangements = createArrangements({
      get: (key) => kept.get(key) ?? null,
      set: (key, value) => void kept.set(key, value),
    });
    arrangements.change("gw", { op: "pin", botId: "otto", pinned: true });
    const read = { usedAt: 1, seen: { "agent:otto:main": 1 } };
    kept.set(READS_KEY, JSON.stringify({ gw: read, "gw-other": read }));
    kept.set(FOLDED_KEY, JSON.stringify({ gw: ["otto"], "gw-other": ["pip"] }));
    const reads = createReadsForget({
      get: (key) => kept.get(key) ?? null,
      set: (key, value) => void kept.set(key, value),
    });
    const remove = vi.fn(async () => {
      const save = {
        gatewayId: "gw",
        botId: "otto",
        before: null,
        avatar: "pending",
        sending: false,
      };
      const other = { ...save, gatewayId: "gw-other" };
      const profilePictures = createStore<readonly (typeof save)[]>([save, other]);
      await eraseLocalGateway("gw", {
        profilePictures,
        attached,
        arrangements,
        drafts,
        reads,
        questions: createQuestionDrafts(),
      });
      expect(profilePictures.get()).toEqual([other]);
      return true;
    });
    const runtime = { gateways: { remove } } as unknown as Runtime;
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        createElement(
          RuntimeContext.Provider,
          { value: runtime },
          createElement(
            ThemeContext.Provider,
            { value: themeFor("light") },
            createElement(UseAnotherGateway, {
              gatewayUrl: "ws://127.0.0.1:1",
              onForgotten: () => {},
            }),
          ),
        ),
      );
    });
    const button = renderer.root.findAll(
      (node) => typeof node.type === "string" && node.props.testID === "use-another",
    )[0]!;
    await act(async () => button.props.onPress({ nativeEvent: {} }));
    expect(remove).toHaveBeenCalledWith("ws://127.0.0.1:1", false);
    expect(drafts.forgetGateway).toHaveBeenCalledWith("gw");
    expect(attached.get("gw|a")).toEqual([]);
    expect(pickers.removed).toEqual(["file:///cache/DocumentPicker/a.txt"]);
    expect(arrangements.get("gw")).toBeNull();
    expect(
      createArrangements({ get: (key) => kept.get(key) ?? null, set: () => {} }).get("gw"),
    ).toBeNull();
    // Another gateway's reads and folds stay.
    expect(JSON.parse(kept.get(READS_KEY)!)).toEqual({ "gw-other": read });
    expect(JSON.parse(kept.get(FOLDED_KEY)!)).toEqual({ "gw-other": ["pip"] });
  });

  it("files of refused sends come back in the order chosen, also when two sends overlap", async () => {
    const pickers = fakePickers();
    const attached = createAttached(new AttachmentStore({ newId: () => "x" }), pickers);
    const draft = "gw|a";
    attached.add(draft, [chosen(pickers, "a.txt", "text/plain", NOTES)]);
    const first = deferred<never>();
    const sendingA = attached.send(draft, () => first.promise);
    attached.add(draft, [chosen(pickers, "b.txt", "text/plain", NOTES)]);
    const second = deferred<never>();
    const sendingB = attached.send(draft, () => second.promise);
    attached.add(draft, [chosen(pickers, "c.txt", "text/plain", NOTES)]);
    await until(() => attached.get(draft).length === 1);
    first.reject(new Error("refused"));
    await expect(sendingA).rejects.toThrow("refused");
    second.reject(new Error("refused"));
    await expect(sendingB).rejects.toThrow("refused");
    expect(attached.get(draft).map((chip) => chip.name)).toEqual(["a.txt", "b.txt", "c.txt"]);
  });

  it("forgetting every draft's files deletes all their copies", () => {
    const pickers = fakePickers();
    const attached = createAttached(new AttachmentStore({ newId: () => "x" }), pickers);
    attached.add("gw|a", [chosen(pickers, "a.txt", "text/plain", 1)]);
    attached.add("gw|b", [chosen(pickers, "b.txt", "text/plain", 1)]);
    attached.forget();
    expect(attached.get("gw|a")).toEqual([]);
    expect(attached.get("gw|b")).toEqual([]);
    expect(pickers.removed).toEqual([
      "file:///cache/DocumentPicker/a.txt",
      "file:///cache/DocumentPicker/b.txt",
    ]);
  });
});

describe("files and the end of the app", () => {
  it("never go into the drafts item, which keeps only how many went with words not known to have gone, in the same store change as the words", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["chat.send"] = () => new Promise(() => {});
    const storage = memoryStorage();
    // Every write of the drafts item, in order.
    const writes: string[] = [];
    const set = storage.set.bind(storage);
    storage.set = (key, value) => {
      if (key === DRAFTS_KEY) writes.push(value);
      return set(key, value);
    };
    const drafts = createDrafts(storage, client.store);
    await drafts.ready;
    const drawn = await draw(client, {}, { drafts });
    await type(drawn, "Check the shelf");
    await choose(
      drawn,
      "photos",
      files(
        chosen(drawn.pickers, "shelf.png", "image/png", SHOT),
        chosen(drawn.pickers, "notes.txt", "text/plain", NOTES),
      ),
    );
    await press(one(drawn, "send"));
    await settle(() => sends(gateway).length === 1);
    await act(() => sleep(10));
    const key = draftKey(client.state.connection, KEY);
    const kept = storage.data.get(DRAFTS_KEY)!;
    expect(JSON.parse(kept)).toEqual({
      drafts: {},
      held: [[key, "Check the shelf", 2]],
      returned: [],
    });
    expect(kept).not.toMatch(/shelf\.png|notes\.txt|file:|cache/);
    // No write held the words without their files, or the words twice.
    const holding = writes.map((each) => JSON.parse(each) as { held: unknown[] });
    expect(holding.filter((each) => each.held.length > 0)).toEqual([
      { drafts: {}, held: [[key, "Check the shelf", 2]], returned: [] },
    ]);
    client.stop();
  });

  it("words iOS ended the app on come back saying their files weren't kept; files alone say so too; the line stays until the field is emptied or a message is sent", async () => {
    const A = "gateway-test|agent:otto:disk-space";
    const B = "gateway-test|agent:otto:backups";
    const storage = memoryStorage({
      [DRAFTS_KEY]: JSON.stringify({
        drafts: {},
        held: [
          [A, "Check the shelf", 2],
          [B, "", 1],
        ],
        returned: [],
      }),
    });
    const drafts = createDrafts(storage);
    await drafts.ready;
    expect(drafts.get(A)).toBe("Check the shelf");
    expect([drafts.returned(A), drafts.lostFiles(A)]).toEqual([true, true]);
    expect([drafts.get(B), drafts.returned(B), drafts.lostFiles(B)]).toEqual(["", false, true]);
    // Kept over another launch until it is seen.
    await act(() => sleep(10));
    const again = createDrafts(storage);
    await again.ready;
    expect([again.lostFiles(A), again.lostFiles(B)]).toEqual([true, true]);
    // Drawn under the field, with the words' own line.
    const { client } = await openTask();
    const drawn = await draw(client, {}, { drafts: again });
    expect(texts(drawn, "composer-returned")).toEqual([
      "This may already have been sent. Look before you send it again.",
    ]);
    expect(texts(drawn, "composer-files-lost")).toEqual([ATTACH_WORDS.filesNotKept]);
    expect(ATTACH_WORDS.filesNotKept).toBe(
      "Files sent just before the app closed weren't kept. Look in the task before you add them again.",
    );
    // An edit keeps it; an emptied field, or a message sent from the draft, ends it.
    await type(drawn, "Check the shelf again");
    expect(texts(drawn, "composer-files-lost")).toEqual([ATTACH_WORDS.filesNotKept]);
    await type(drawn, "");
    expect(all(drawn, "composer-files-lost")).toHaveLength(0);
    expect(again.lostFiles(B)).toBe(true);
    again.set(B, "Typed under it");
    expect(again.lostFiles(B)).toBe(true);
    again.hold(B, "Typed under it", undefined, 0);
    expect(again.lostFiles(B)).toBe(false);
    client.stop();
  });
});

describe("the line about lost files, emptied early or sent and refused", () => {
  const A = "gateway-test|agent:otto:disk-space";
  const kept = () =>
    memoryStorage({
      [DRAFTS_KEY]: JSON.stringify({
        drafts: { [A]: "Check the shelf" },
        held: [],
        returned: [],
        lost: [A],
      }),
    });

  it("a field emptied before the kept drafts are read ends the line, as one emptied after does", async () => {
    const storage = kept();
    const read = deferred<void>();
    const drafts = createDrafts({
      ...storage,
      get: async (key) => {
        await read.promise;
        return storage.get(key);
      },
    });
    drafts.set(A, "");
    read.resolve();
    await drafts.ready;
    expect([drafts.get(A), drafts.lostFiles(A)]).toEqual(["", false]);
  });

  it("a send refused brings the line back with its words, unless the draft was emptied since", async () => {
    const drafts = createDrafts(kept());
    await drafts.ready;
    expect(drafts.lostFiles(A)).toBe(true);
    const held = drafts.hold(A, "Check the shelf");
    expect(drafts.lostFiles(A)).toBe(false);
    held.release();
    expect(drafts.lostFiles(A)).toBe(true);
    const again = drafts.hold(A, "Check the shelf");
    drafts.set(A, "Something else");
    drafts.set(A, "");
    again.release();
    expect(drafts.lostFiles(A)).toBe(false);
  });
});

describe("the system's pickers (host/pickers.ts)", () => {
  /** modules/clawtrate-camera, as the test sets it. */
  const device = {
    available: async () => {
      native.asked.push(["available", null]);
      return native.hasCamera;
    },
  };

  it("F-284: Photos is the system picker, several in the order chosen, in the system's compatible form and not made smaller, and asks for no access", async () => {
    native.sizes.set("file:///cache/ImagePicker/A1.jpg", 2_400_000);
    native.sizes.set("file:///cache/ImagePicker/B2.mov", 9_000_000);
    native.sizes.set("file:///cache/ImagePicker/E5.jpg", 1_900_000);
    native.sizes.set("file:///cache/ImagePicker/F6.png", 600_000);
    const picked = await createPickers(device).photos(3);
    expect(native.asked).toEqual([
      [
        "launchImageLibraryAsync",
        {
          mediaTypes: ["images", "videos"],
          allowsMultipleSelection: true,
          selectionLimit: 3,
          orderedSelection: true,
          quality: 1,
          preferredAssetRepresentationMode: "compatible",
        },
      ],
    ]);
    // The name, type and size of the copy handed over: its picker's name ending as the copy does,
    // or the last part of the copy's address and the desktop's type.
    expect(picked).toEqual({
      status: "picked",
      files: [
        {
          uri: "file:///cache/ImagePicker/A1.jpg",
          name: "IMG_0001.jpg",
          mimeType: "image/jpeg",
          bytes: 2_400_000,
        },
        {
          uri: "file:///cache/ImagePicker/B2.mov",
          name: "B2.mov",
          mimeType: "application/octet-stream",
          bytes: 9_000_000,
        },
        {
          uri: "file:///cache/ImagePicker/E5.jpg",
          name: "IMG_0003.jpg",
          mimeType: "image/jpeg",
          bytes: 1_900_000,
        },
        {
          uri: "file:///cache/ImagePicker/F6.png",
          name: "Screenshot.png",
          mimeType: "image/png",
          bytes: 600_000,
        },
      ],
    });
    // No room left still offers one: 0 would be no limit at all.
    await createPickers(device).photos(0);
    expect(native.asked[1]![1]).toMatchObject({ selectionLimit: 1 });
  });

  it("F-284: Camera asks for the camera only once it is chosen, takes a JPEG at 0.8, and opens nothing when the app may not use it", async () => {
    const pickers = createPickers(device);
    expect(native.asked).toEqual([]);
    native.camera = { granted: false };
    expect(await pickers.camera()).toEqual({ status: "camera-off" });
    expect(native.asked).toEqual([
      ["available", null],
      ["requestCameraPermissionsAsync", null],
    ]);
    native.asked = [];
    native.camera = { granted: true };
    native.sizes.set("file:///cache/ImagePicker/C3.jpg", 1_200_000);
    expect(await pickers.camera()).toEqual({
      status: "picked",
      files: [
        {
          uri: "file:///cache/ImagePicker/C3.jpg",
          name: "C3.jpg",
          mimeType: "image/jpeg",
          bytes: 1_200_000,
        },
      ],
    });
    expect(native.asked).toEqual([
      ["available", null],
      ["requestCameraPermissionsAsync", null],
      ["launchCameraAsync", { mediaTypes: ["images"], quality: 0.8 }],
    ]);
    // Nothing anywhere asks for the photo library.
    await pickers.photos(1);
    await pickers.files();
    expect(native.asked.map(([what]) => what)).not.toContain("requestMediaLibraryPermissionsAsync");
  });

  it("F-284: Camera on a device with no camera, such as the Simulator, asks for nothing and opens nothing", async () => {
    native.hasCamera = false;
    expect(await createPickers(device).camera()).toEqual({ status: "no-camera" });
    expect(native.asked).toEqual([["available", null]]);
  });

  it("Files copies what is chosen into the app's cache; only the app's own copies are ever deleted, and an earlier launch's are swept", async () => {
    const pickers = createPickers(device);
    native.sizes.set("file:///cache/DocumentPicker/D4.pdf", 300_000);
    expect(await pickers.files()).toEqual({
      status: "picked",
      files: [
        {
          uri: "file:///cache/DocumentPicker/D4.pdf",
          name: "lease.pdf",
          mimeType: "application/pdf",
          bytes: 300_000,
        },
      ],
    });
    expect(native.asked[0]).toEqual([
      "getDocumentAsync",
      { multiple: true, copyToCacheDirectory: true },
    ]);
    native.asked = [];
    native.exists = new Set([
      "file:///cache/DocumentPicker/D4.pdf",
      "file:///elsewhere/lease.pdf",
      "file:///cache/ImagePicker",
      "file:///cache/DocumentPicker",
    ]);
    pickers.remove("file:///elsewhere/lease.pdf");
    pickers.remove("file:///cache/DocumentPicker/D4.pdf");
    expect(native.asked).toEqual([["delete", "file:///cache/DocumentPicker/D4.pdf"]]);
    pickers.sweep();
    expect(native.asked.slice(1)).toEqual([
      ["delete", "file:///cache/ImagePicker"],
      ["delete", "file:///cache/DocumentPicker"],
    ]);
    expect(await pickers.read("file:///cache/DocumentPicker/D4.pdf")).toBe("Ynl0ZXM=");
  });
});

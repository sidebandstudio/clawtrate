// Files from "+" on iPhone (#54: F-284, F-285, F-286), rendered: the real chat and its composer
// over a real engine in this process (fixtures/engine-chat.ts), with the phone's file store and the
// limits its engine client checks a message against, as the app makes them. The system's pickers
// are a fake that hands back files of the test's own; their native side has checks of its own
// here, over Expo's modules as stand-ins. Files above a message's words are drawn by `SentFiles`,
// which has tests of its own (own-pictures.test.ts), so here it is a host element that keeps its
// props.

import { randomUUID } from "node:crypto";
import {
  AttachmentStore,
  fromBase64,
  type BridgeCommand,
  type ClawtrateState,
  toBase64,
  type Task,
} from "@clawtrate/core";
import { ENGINE_ATTACHMENTS, ENGINE_SEND_LIMITS } from "@clawtrate/engine-client";
import { act, createElement, useState, useSyncExternalStore, type ReactElement } from "react";
import type { ReactTestInstance, ReactTestRenderer } from "react-test-renderer";
import { mount, stubAnimationFrames } from "./fixtures/render.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAttached, DeviceFull, type Attached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts, MAX_DRAFTS, DRAFTS_KEY, draftKey, type Drafts } from "../src/drafts.ts";
import {
  createPickers,
  openedFile,
  type NativePaste,
  type Pasted,
  type Picked,
  type PickedFile,
  type Pickers,
} from "../src/host/pickers.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { ATTACH_WORDS, attachedView, notKeptNote } from "../src/presentation/attachments.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { NewTask } from "../src/screens/NewTask.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { LIGHT } from "../src/theme/tokens.ts";
import { creaturePng } from "./fixtures/creature-png.ts";
import { engineChat, type EngineChat, type ScriptStep } from "./fixtures/engine-chat.ts";
import { deferred, memoryStorage, sleep, until } from "./fixtures/waits.ts";
import { attachedSize } from "../../../packages/ui/src/file-limits.ts";
import { addQuote, dropQuotes } from "../../../packages/ui/src/quotes.ts";

type Sheet = {
  options: { options: string[]; cancelButtonIndex?: number };
  pick: (n: number) => void;
};

const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  /** The menus "+" opened, the latest last. */
  sheets: [] as Sheet[],
  /** Who hears that the app went away or came back. */
  appChanges: new Set<(state: string) => void>(),
  /** What Expo's modules were asked, in order (the pickers' own checks). */
  asked: [] as Array<[string, ...unknown[]]>,
  /** The camera's answer when it is asked for. */
  camera: { granted: true },
  /** Whether the device has a camera (modules/clawtrate-camera). */
  hasCamera: true,
  /** The sizes of the files the stand-in file system has. */
  sizes: new Map<string, number>(),
  /** What exists in the stand-in file system. */
  exists: new Set<string>(),
  /** Why a move fails, when one does. */
  moveFails: null as Error | null,
  /** The free space the system reports, in bytes. */
  free: 64_000_000_000,
}));

const announced = vi.hoisted((): string[] => []);

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Linking: { openURL: async (url: string) => void native.asked.push(["openURL", url]) },
    Image: "Image",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
    useWindowDimensions: () => native.window,
    AppState: {
      currentState: "active",
      addEventListener: (_event: string, changed: (state: string) => void) => {
        native.appChanges.add(changed);
        return { remove: () => native.appChanges.delete(changed) };
      },
    },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: (words: string) => announced.push(words),
      sendAccessibilityEvent: () => {},
    },
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], pick: (n: number) => void) =>
        native.sheets.push({ options, pick }),
    },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  SafeAreaView: "SafeAreaView",
}));
vi.mock("@legendapp/list/keyboard", async () =>
  (await import("./legend-list-native.ts")).legendListKeyboard(),
);
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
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
    uri: string;
    constructor(at: string | { uri: string }, name?: string) {
      this.uri = typeof at === "string" ? at : `${at.uri}/${name}`;
    }
    get name() {
      return this.uri.slice(this.uri.lastIndexOf("/") + 1);
    }
    get type() {
      return this.uri.endsWith(".jpg") ? "image/jpeg" : "";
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
    copySync(to: { uri: string }) {
      native.exists.add(to.uri);
      native.sizes.set(to.uri, this.size);
    }
    moveSync(to: { uri: string }) {
      if (native.moveFails) throw native.moveFails;
      native.sizes.set(to.uri, this.size);
      native.asked.push(["move", this.uri, to.uri]);
      native.exists.delete(this.uri);
      native.exists.add(to.uri);
      this.uri = to.uri;
    }
    base64() {
      native.asked.push(["base64", this.uri]);
      return Promise.resolve("Ynl0ZXM=");
    }
  }
  class Directory {
    readonly uri: string;
    constructor(parent: { uri: string }, ...names: string[]) {
      this.uri = [parent.uri.replace(/\/$/, ""), ...names].join("/");
    }
    get exists() {
      return native.exists.has(this.uri);
    }
    create() {
      native.asked.push(["create", this.uri]);
      native.exists.add(this.uri);
    }
    list() {
      const inside = `${this.uri}/`;
      return [...native.exists]
        .filter((each) => each.startsWith(inside) && !each.slice(inside.length).includes("/"))
        .map((each) => new File(each));
    }
    delete() {
      native.asked.push(["delete", this.uri]);
      native.exists.delete(this.uri);
    }
  }
  return {
    File,
    Directory,
    Paths: {
      document: { parentDirectory: { uri: "file:///app/" } },
      cache: { uri: CACHE, parentDirectory: { uri: "file:///library/" } },
      get availableDiskSpace() {
        return native.free;
      },
    },
  };
});

const BOT = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const PIP = { ...BOT, id: "pip", name: "Pip" };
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
  stubAnimationFrames();
});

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
  /** Who listens for pasted images now: the field, while it is focused. */
  pasting: Array<(paste: Pasted) => void>;
  /** Copies moved into a folder of the app's own (`keep`), and each launch's look at one (`kept`). */
  moved: Array<[string, string]>;
  swept: Array<[string, string[]]>;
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
    pasting: [],
    pasted: (listener) => {
      pickers.pasting.push(listener);
      return () => void (pickers.pasting = pickers.pasting.filter((each) => each !== listener));
    },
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
    moved: [],
    swept: [],
    keep: (uri, folder) => {
      if (folder === null) return uri;
      pickers.moved.push([uri, folder]);
      const to = `file:///library/Application Support/Drafts/${folder}/${pickers.moved.length}`;
      const content = pickers.content.get(uri);
      if (content !== undefined) pickers.content.set(to, content);
      return to;
    },
    kept: (folder, names) => {
      pickers.swept.push([folder, [...names]]);
      return names.map((name) => {
        const uri = `file:///library/Application Support/Drafts/${folder}/${name}`;
        return pickers.unreadable.has(uri) ? null : uri;
      });
    },
    keptFolders: () => {},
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

const SHOT = fromBase64(creaturePng)!;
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
  /** The new task starts with Pip and can be given to Otto instead. */
  switches?: boolean;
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

/** The chat of a task, drawn from the client's state, over the engine's session and file store. */
async function draw(
  client: EngineChat["me"]["client"],
  screen: Screen,
  options: {
    drafts?: Drafts;
    refuse?: (command: BridgeCommand) => Error | null;
    /** What a command waits for before it is answered or refused. */
    wait?: (command: BridgeCommand) => Promise<void> | null;
    engine: EngineChat;
    /** Files are kept with the drafts across launches, their copies in folder "f", as the app's are. */
    keep?: true;
  },
): Promise<Drawn> {
  const pickers = fakePickers();
  const store = options.engine.files;
  const session = options.engine.session;
  const drafts = options.drafts ?? createDrafts(memoryStorage(), client.store);
  const commands: BridgeCommand[] = [];
  const attached = createAttached(
    store,
    pickers,
    options.keep && { drafts, pickers, folder: "f", device: "iPhone" },
  );
  const runtime = {
    client,
    send: (command: BridgeCommand) => {
      commands.push(command);
      const answer = () => {
        const refused = options.refuse?.(command);
        return refused ? Promise.reject(refused) : session.apply(command);
      };
      return options.wait?.(command)?.then(answer) ?? answer();
    },
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts,
    pickers,
    attached,
  } as unknown as Runtime;
  function Live({ task, newTask, switches, state: shape }: Screen) {
    const [bot, setBot] = useState(switches ? PIP : BOT);
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    const state = shape ? shape(live) : live;
    return newTask
      ? createElement(NewTask, {
          state,
          bot,
          onBack: () => {},
          onCreated: () => {},
          ...(switches && {
            choices: [PIP, BOT],
            onSwitch: (id: string) => setBot(id === PIP.id ? PIP : BOT),
          }),
        })
      : createElement(Chat, {
          state,
          bot: BOT,
          task:
            task ??
            state.tasksByBot[options.engine.botId]!.find(
              (each) => each.key === options.engine.key,
            )!,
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
  const renderer = await mount(tree(screen), { createNodeMock });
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

/** Choose an item in "+"'s system menu, as iOS sends it. */
const pick = (drawn: Drawn, which: "photos" | "camera" | "files") =>
  one(drawn, "attach").props.onChoose({ nativeEvent: { id: `attach:${which}`, offer: 0 } });
/** Open "+" and choose its item `index` (Photos, Camera, Files), with what the picker gives. */
async function choose(drawn: Drawn, which: "photos" | "camera" | "files", picked: Picked | Error) {
  drawn.pickers.next[which] = picked;
  await act(async () => {
    pick(drawn, which);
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

describe("more files than a message can carry (F-285)", () => {
  it("F-285: more files than a message can carry, however they came, says so under them in the desktop's words", () => {
    const twentyOne = Array.from({ length: 21 }, (_, n) => ({
      key: `f${n}`,
      name: `n${n}.txt`,
      mimeType: "text/plain",
      bytes: 10,
      uri: `file:///cache/DocumentPicker/n${n}.txt`,
      error: null,
    }));
    const view = attachedView(
      twentyOne,
      { taskKey: "agent:otto:disk-space", text: "", steer: false },
      null,
    );
    expect(view.note).toBe("21 files attached. A message can carry up to 20 files.");
    expect(view.sendReason).toBe(view.note);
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

  it("#5919: a field emptied before the kept drafts are read keeps the kept words and their line, which it never showed", async () => {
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
    expect([drafts.get(A), drafts.lostFiles(A)]).toEqual(["Check the shelf", true]);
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

  it("#1282: a message that went leaves no line over the emptied box", async () => {
    const storage = kept();
    const drafts = createDrafts(storage);
    await drafts.ready;
    drafts.hold(A, "Check the shelf").went();
    expect([drafts.get(A), drafts.lostFiles(A)]).toEqual(["", false]);
    await sleep(0);
    const again = createDrafts(storage);
    await again.ready;
    expect([again.get(A), again.lostFiles(A)]).toEqual(["", false]);
  });

  it("#1282: a send refused brings the line back, also when another chat's message was emptied or dropped meanwhile", async () => {
    const B = "gateway-test|agent:otto:backups";
    for (const empty of [
      (drafts: Drafts) => drafts.set(B, ""),
      (drafts: Drafts) => drafts.drop(B),
      (drafts: Drafts) => drafts.forgetGateway("gateway-other"),
    ]) {
      for (const end of ["release", "back"] as const) {
        const drafts = createDrafts(kept());
        await drafts.ready;
        drafts.set(B, "Did it finish?");
        const held = drafts.hold(A, "Check the shelf");
        await empty(drafts);
        held[end]();
        expect(drafts.lostFiles(A)).toBe(true);
      }
    }
  });

  const B = "gateway-test|agent:otto:backups";
  const heldOf = (storage: ReturnType<typeof memoryStorage>) =>
    JSON.parse(storage.data.get(DRAFTS_KEY)!).held as unknown[];

  it("#6259: words sent from a draft with the line come back with it after iOS ends the app; files alone too", async () => {
    const storage = memoryStorage({
      [DRAFTS_KEY]: JSON.stringify({
        drafts: { [A]: "Check the shelf" },
        held: [],
        returned: [],
        lost: [A, B],
      }),
    });
    const drafts = createDrafts(storage);
    await drafts.ready;
    drafts.hold(A, "Check the shelf");
    // The engine doesn't have the file yet: it stays the draft's, and only the line is held.
    drafts.hold(B, "", undefined, 1);
    await sleep(10);
    expect(heldOf(storage)).toEqual([
      [A, "Check the shelf", 0, null, [], true],
      [B, "", 0, null, [], true],
    ]);
    const again = createDrafts(storage);
    await again.ready;
    expect([again.get(A), again.returned(A), again.lostFiles(A)]).toEqual([
      "Check the shelf",
      true,
      true,
    ]);
    expect([again.get(B), again.lostFiles(B)]).toEqual(["", true]);
  });

  it("#6259: words sent from a draft without the line, or emptied since, come back without it", async () => {
    const storage = memoryStorage({
      [DRAFTS_KEY]: JSON.stringify({
        drafts: { [A]: "Check the shelf", [B]: "Did it finish?" },
        held: [],
        returned: [],
        lost: [B],
      }),
    });
    const drafts = createDrafts(storage);
    await drafts.ready;
    drafts.hold(A, "Check the shelf");
    drafts.hold(B, "Did it finish?");
    drafts.set(B, "Something else");
    drafts.set(B, "");
    await sleep(10);
    expect(heldOf(storage)).toEqual([
      [A, "Check the shelf"],
      [B, "Did it finish?"],
    ]);
    const again = createDrafts(storage);
    await again.ready;
    expect([again.get(A), again.returned(A), again.lostFiles(A)]).toEqual([
      "Check the shelf",
      true,
      false,
    ]);
    expect([again.get(B), again.lostFiles(B)]).toEqual(["Did it finish?", false]);
  });

  it("#6259: a send kept by an earlier version, with no line stored, comes back as it did", async () => {
    const chip = { kind: "skill", name: "review", description: null, insert: "/review" };
    const drafts = createDrafts(
      memoryStorage({
        [DRAFTS_KEY]: JSON.stringify({
          drafts: {},
          held: [
            [A, "Check the shelf", 0, chip, ["agent:otto:logs"]],
            [B, "Did it finish?"],
          ],
          returned: [],
        }),
      }),
    );
    await drafts.ready;
    expect([
      drafts.get(A),
      drafts.chip(A),
      drafts.taskKeys(A),
      drafts.returned(A),
      drafts.lostFiles(A),
    ]).toEqual(["Check the shelf", chip, ["agent:otto:logs"], true, false]);
    expect([drafts.get(B), drafts.returned(B), drafts.lostFiles(B)]).toEqual([
      "Did it finish?",
      true,
      false,
    ]);
  });

  it("#6259: in New task the line moves with the words to another bot, and to that bot's draft when New task closes, also once a send from it is refused", async () => {
    const pip = "gateway-test|new:Pip";
    const ada = "gateway-test|new:Ada";
    const newTasks = () =>
      memoryStorage({
        [DRAFTS_KEY]: JSON.stringify({
          drafts: { [pip]: "Water roses", [ada]: "Buy seeds" },
          held: [],
          returned: [],
          lost: [pip],
        }),
      });
    const drafts = createDrafts(newTasks());
    await drafts.ready;
    const field = `gateway-test|${drafts.moveNew(pip, ada)}`;
    expect([drafts.get(field), drafts.lostFiles(field), drafts.lostFiles(pip)]).toEqual([
      "Water roses",
      true,
      false,
    ]);
    drafts.closeNew(field);
    expect([drafts.get(ada), drafts.lostFiles(ada), drafts.lostFiles(field)]).toEqual([
      "Buy seeds\n\nWater roses",
      true,
      false,
    ]);

    const sending = createDrafts(newTasks());
    await sending.ready;
    const open = `gateway-test|${sending.moveNew(pip, ada)}`;
    const held = sending.hold(open, "Water roses", "Ada");
    sending.closeNew(open);
    held.back();
    expect([sending.get(ada), sending.lostFiles(ada)]).toEqual(["Buy seeds\n\nWater roses", true]);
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
  /** modules/clawtrate-paste, as the test drives it: its listeners, and a paste to hand them. */
  const listeners: Array<Parameters<NativePaste["addListener"]>[1]> = [];
  const paste: NativePaste = {
    addListener: (_event, listener) => {
      listeners.push(listener);
      return { remove: () => void listeners.splice(listeners.indexOf(listener), 1) };
    },
  };

  it("#3221: a paste of images gives the native side's copies by their own name, type and size, only while listened to; their folder is swept with the rest", () => {
    const pickers = createPickers(device, paste);
    const given: Pasted[] = [];
    const stop = pickers.pasted((each) => given.push(each));
    native.sizes.set("file:///cache/Pasted/A1.png", 2_400_000);
    native.sizes.set("file:///cache/Pasted/B2.jpg", 800_000);
    listeners.forEach((listener) =>
      listener({
        files: [
          { uri: "file:///cache/Pasted/A1.png", name: "Pasted image.png", mimeType: "image/png" },
          {
            uri: "file:///cache/Pasted/B2.jpg",
            name: "Pasted image 2.jpg",
            mimeType: "image/jpeg",
          },
        ],
        unread: 1,
      }),
    );
    expect(given).toEqual([
      {
        files: [
          {
            uri: "file:///cache/Pasted/A1.png",
            name: "Pasted image.png",
            mimeType: "image/png",
            bytes: 2_400_000,
          },
          {
            uri: "file:///cache/Pasted/B2.jpg",
            name: "Pasted image 2.jpg",
            mimeType: "image/jpeg",
            bytes: 800_000,
          },
        ],
        unread: 1,
      },
    ]);
    // Stopped, nothing listens, so the field pastes as it always has.
    stop();
    expect(listeners).toEqual([]);
    native.exists = new Set(["file:///cache/Pasted"]);
    pickers.sweep();
    expect(native.asked).toEqual([["delete", "file:///cache/Pasted"]]);
  });

  it("F-284: Photos is the system picker, several in the order chosen, in the system's compatible form and not made smaller, and asks for no access", async () => {
    native.sizes.set("file:///cache/ImagePicker/A1.jpg", 2_400_000);
    native.sizes.set("file:///cache/ImagePicker/B2.mov", 9_000_000);
    native.sizes.set("file:///cache/ImagePicker/E5.jpg", 1_900_000);
    native.sizes.set("file:///cache/ImagePicker/F6.png", 600_000);
    const picked = await createPickers(device, paste).photos(3);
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
    await createPickers(device, paste).photos(0);
    expect(native.asked[1]![1]).toMatchObject({ selectionLimit: 1 });
  });

  it("F-284: Camera asks for the camera only once it is chosen, takes a JPEG at 0.8, and opens nothing when the app may not use it", async () => {
    const pickers = createPickers(device, paste);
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
    expect(await createPickers(device, paste).camera()).toEqual({ status: "no-camera" });
    expect(native.asked).toEqual([["available", null]]);
  });

  it("#8187: a shared bot stays readable while waiting even if iOS clears its temporary Inbox", async () => {
    const uri = "file:///app/tmp/dev.clawtrate.mobile-Inbox/rose.clawtratebot";
    native.exists.add(uri);
    native.sizes.set(uri, 123);
    const file = openedFile(uri, "rose", vi.fn())!;
    native.exists.delete(uri);
    expect(file).toMatchObject({ name: "rose.clawtratebot", bytes: 123 });
    expect(native.exists.has(file.uri)).toBe(true);
    expect(openedFile(uri, "gone", vi.fn())).toBeNull();
    const pickers = createPickers(device, paste);
    expect(await pickers.read(file.uri)).toBe("Ynl0ZXM=");
    pickers.remove(file.uri);
    expect(native.exists.has(file.uri)).toBe(false);
  });

  it("#8187: an opened picture keeps its image type and removing it deletes the Inbox copy", () => {
    const uri = "file:///app/Documents/Inbox/blue%20sky.jpg";
    native.exists.add(uri);
    native.sizes.set(uri, 120);
    const file = openedFile(uri, "sky", vi.fn())!;
    expect(file).toMatchObject({
      name: "blue sky.jpg",
      mimeType: "image/jpeg",
      bytes: 120,
    });
    createPickers(device, paste).remove(file.uri);
    expect(native.exists.has(uri)).toBe(false);
    expect(native.exists.has(file.uri)).toBe(false);
  });

  it("#8325: a draft kept only for this launch takes the file off the queue and keeps it readable", async () => {
    const uri = "file:///app/Documents/Inbox/notes.txt";
    native.exists.add(uri);
    const finish = vi.fn();
    const file = openedFile(uri, "notes", finish)!;
    const pickers = createPickers(device, paste);
    const attached = createAttached(new AttachmentStore({ newId: randomUUID }), pickers);
    attached.add("main", [file]);
    const chip = attached.get("main")[0]!;
    expect(native.exists.has(file.uri)).toBe(false);
    expect(finish).toHaveBeenCalledOnce();
    expect(native.exists.has(chip.uri)).toBe(true);
    expect(await pickers.read(chip.uri)).toBe("Ynl0ZXM=");
    attached.forget();
    expect(native.exists.has(chip.uri)).toBe(false);
  });

  it("#8325: forgetting a computer during a draft write releases both copies exactly once", async () => {
    const uri = "file:///app/Documents/Inbox/spruce.pdf";
    native.exists.add(uri);
    const finish = vi.fn();
    const file = openedFile(uri, "spruce", finish)!;
    const pickers = createPickers(device, paste);
    const drafts = createDrafts(memoryStorage());
    const attached = createAttached(new AttachmentStore({ newId: randomUUID }), pickers, {
      drafts,
      pickers,
      folder: "f0",
      device: "iPhone",
    });
    await drafts.ready;
    const key = "engine-test|agent:otto:main";
    attached.add(key, [file]);
    const kept = attached.get(key)[0]!.uri;
    attached.forget();
    expect(native.exists.has(kept)).toBe(false);
    expect(native.exists.has(file.uri)).toBe(false);
    await drafts.forget();
    expect(finish).toHaveBeenCalledOnce();
  });

  it("#8325: typing after the first draft write fails releases a delivery saved by the next write", async () => {
    const uri = "file:///app/Documents/Inbox/plan.pdf";
    native.exists.add(uri);
    const finish = vi.fn();
    const file = openedFile(uri, "plan", finish)!;
    const pickers = createPickers(device, paste);
    const storage = memoryStorage();
    const set = vi.fn(storage.set).mockRejectedValueOnce(new Error("locked"));
    const drafts = createDrafts({ ...storage, set });
    const attached = createAttached(new AttachmentStore({ newId: randomUUID }), pickers, {
      drafts,
      pickers,
      folder: "f0",
      device: "iPhone",
    });
    await drafts.ready;
    const key = "engine-test|agent:otto:main";
    attached.add(key, [file]);
    await Promise.resolve();
    expect(finish).not.toHaveBeenCalled();
    expect(native.exists.has(file.uri)).toBe(true);
    drafts.set(key, "See the plan.");
    await drafts.saveBeforePairing();
    expect(finish).toHaveBeenCalledOnce();
    expect(native.exists.has(file.uri)).toBe(false);
    expect(native.exists.has(attached.get(key)[0]!.uri)).toBe(true);
  });

  it("#8325: a queued Inbox file resolves in the new container after an app update", () => {
    const pickers = createPickers(device, paste);
    for (const inbox of ["Documents/Inbox", "tmp/dev.clawtrate.mobile-Inbox"]) {
      const path = `${inbox}/new%20plan.jpg`;
      const uri = `file:///app/${path}`;
      for (const queued of [`file:///old/${path}`, path]) {
        native.exists.add(uri);
        const file = openedFile(queued, "relocated", vi.fn())!;
        expect(file).toMatchObject({ name: "new plan.jpg", mimeType: "image/jpeg" });
        expect(native.exists.has(uri)).toBe(false);
        pickers.remove(file.uri);
      }
    }
  });

  it("#8325: an opened file survives the cache sweep and stays queued until its draft is stored", async () => {
    const uri = "file:///app/tmp/dev.clawtrate.mobile-Inbox/garden%20plan.jpg";
    native.exists.add(uri);
    native.sizes.set(uri, 123);
    const finish = vi.fn();
    const first = openedFile(uri, "garden", finish)!;
    const pickers = createPickers(device, paste);
    pickers.sweep();
    const file = openedFile(uri, "garden", finish)!;
    expect(file).toEqual(first);
    expect(file).toMatchObject({ name: "garden plan.jpg", mimeType: "image/jpeg", bytes: 123 });
    const storage = memoryStorage();
    const write = deferred<void>();
    const drafts = createDrafts({
      ...storage,
      set: async (key, value) => {
        await write.promise;
        await storage.set(key, value);
      },
    });
    const key = "engine-test|agent:otto:main";
    const attached = createAttached(new AttachmentStore({ newId: randomUUID }), pickers, {
      drafts,
      pickers,
      folder: "f0",
      device: "iPhone",
    });
    await drafts.ready;
    attached.add(key, [file]);
    const kept = attached.get(key)[0]!.uri;
    expect(kept).not.toBe(file.uri);
    expect(native.exists.has(kept)).toBe(true);
    expect(native.exists.has(file.uri)).toBe(true);
    expect(finish).not.toHaveBeenCalled();
    write.resolve();
    await until(() => finish.mock.calls.length === 1);
    expect(native.exists.has(file.uri)).toBe(false);
    expect(native.exists.has(kept)).toBe(true);

    // Recreate the instant after the Keychain write and before the incoming copy went.
    native.exists.add(file.uri);
    const again = createDrafts(storage);
    const restored = createAttached(new AttachmentStore({ newId: randomUUID }), pickers, {
      drafts: again,
      pickers,
      folder: "f0",
      device: "iPhone",
    });
    await again.ready;
    const replay = openedFile(uri, "garden", finish)!;
    expect(restored.add(key, [replay], { generation: restored.generation(), most: 1 })).toBe(0);
    expect(restored.get(key)).toMatchObject([{ name: file.name, uri: kept }]);
    expect(native.exists.has(file.uri)).toBe(false);
    expect(finish).toHaveBeenCalledTimes(2);
    restored.forget();
    expect(native.exists.has(kept)).toBe(false);
  });

  it("Files copies what is chosen into the app's cache; only the app's own copies are ever deleted, and an earlier launch's are swept", async () => {
    const pickers = createPickers(device, paste);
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
      "file:///app/tmp/notes.json",
      "file:///app/Documents/Inbox/wren.clawtrate-bot.json",
      "file:///cache/ImagePicker",
      "file:///cache/DocumentPicker",
    ]);
    pickers.remove("file:///elsewhere/lease.pdf");
    pickers.remove("file:///app/tmp/notes.json");
    pickers.remove("file:///cache/DocumentPicker/D4.pdf");
    // iOS's copy of a file opened in Clawtrate, where iOS put it (#6036).
    const file = openedFile(
      "file:///app/Documents/Inbox/wren.clawtrate-bot.json",
      "wren",
      vi.fn(),
    )!;
    pickers.remove(file.uri);
    expect(native.asked.filter(([what]) => what === "delete")).toEqual([
      ["delete", "file:///cache/DocumentPicker/D4.pdf"],
      ["delete", file.uri],
    ]);
    native.asked = [];
    pickers.sweep();
    expect(native.asked).toEqual([
      ["delete", "file:///cache/ImagePicker"],
      ["delete", "file:///cache/DocumentPicker"],
    ]);
    expect(await pickers.read("file:///cache/DocumentPicker/D4.pdf")).toBe("Ynl0ZXM=");
  });

  it("#6052: a copy kept with a draft moves out of the cache into the app's own folder for its session, in Application Support, which the Files app doesn't show, under a name of its own; a later launch keeps there only the copies still named, and the cache's sweep leaves them", () => {
    const pickers = createPickers(device, paste);
    native.exists = new Set(["file:///cache/Pasted/A1.png"]);
    const kept = pickers.keep("file:///cache/Pasted/A1.png", "f0");
    expect(kept).toMatch(/^file:\/\/\/library\/Application Support\/Drafts\/f0\/\d+-1$/);
    expect(native.asked).toEqual([
      ["create", "file:///library/Application Support/Drafts/f0"],
      ["move", "file:///cache/Pasted/A1.png", kept],
    ]);
    native.asked = [];
    native.exists.add("file:///library/Application Support/Drafts/f0/left-by-a-crash");
    native.exists.add("file:///library/Application Support/Drafts/other/1-1");
    const name = kept.slice(kept.lastIndexOf("/") + 1);
    // A copy no longer there, for whatever reason, is said to be gone.
    expect(pickers.kept("f0", [name, "gone-1"])).toEqual([kept, null]);
    expect(native.asked).toEqual([
      ["delete", "file:///library/Application Support/Drafts/f0/left-by-a-crash"],
    ]);
    native.asked = [];
    pickers.sweep();
    expect(native.exists.has(kept)).toBe(true);
    pickers.remove(kept);
    expect(native.asked).toEqual([["delete", kept]]);
  });

  it("#6052: a copy that can't be moved is put down to a full device only when the system reports less free space than the file needs", () => {
    const pickers = createPickers(device, paste);
    const at = "file:///cache/Pasted/A1.png";
    native.exists = new Set([at]);
    native.sizes.set(at, 4_000_000);
    try {
      native.moveFails = new Error("The operation couldn't be completed.");
      native.free = 20_000_000;
      expect(() => pickers.keep(at, "f0")).toThrow(DeviceFull);
      // With room to spare, the failure is something else.
      native.free = 64_000_000_000;
      expect(() => pickers.keep(at, "f0")).toThrow("The operation couldn't be completed.");
      expect(() => pickers.keep(at, "f0")).not.toThrow(DeviceFull);
    } finally {
      native.moveFails = null;
      native.free = 64_000_000_000;
    }
  });

  it("#6052: a phone restored from a backup deletes at launch the kept files no draft or waiting message names: those of a session it no longer has, and those its drafts lost", async () => {
    const pickers = createPickers(device, paste);
    const at = "file:///library/Application Support/Drafts";
    const A = "engine-test|agent:otto:disk-space";
    native.exists = new Set([
      at,
      `${at}/f0`,
      `${at}/f0/1-1`,
      `${at}/f0/1-2`,
      `${at}/f0/1-3`,
      `${at}/gone`,
      `${at}/gone/1-1`,
    ]);
    // The sessions read at launch: only "f0" is still saved.
    pickers.keptFolders(["f0"]);
    expect(native.asked).toEqual([["delete", `${at}/gone`]]);
    native.asked = [];
    // f0's drafts name one file in a box and one of a message still waiting for the engine.
    const drafts = createDrafts(
      memoryStorage({
        [DRAFTS_KEY]: JSON.stringify({
          drafts: {},
          held: [[A, "Check the shelf"]],
          returned: [],
          files: {
            [A]: [
              ["1-1", "shelf.png", "image/png", 10, Date.now()],
              ["1-2", "notes.txt", "text/plain", 10, Date.now()],
            ],
          },
        }),
      }),
    );
    const attached = createAttached(new AttachmentStore({ newId: randomUUID }), pickers, {
      drafts,
      pickers,
      folder: "f0",
      device: "iPhone",
    });
    await drafts.ready;
    await until(() => attached.get(A).length === 2);
    expect(native.asked).toEqual([["delete", `${at}/f0/1-3`]]);
  });
});

// On the engine ---------------------------------------------------------------------------------

// Files from "+" over a real engine in this process (fixtures/engine-chat.ts): the chat drawn over
// the engine's client and its session, with the phone's file store and the limits its client
// checks a message against, as the app makes them (`ENGINE_ATTACHMENTS`, `ENGINE_SEND_LIMITS`).

const SAY: ScriptStep = { type: "say", pieces: ["Got them."] };

/**
 * Otto's task on an engine, its chat drawn with the fake pickers. `drafts` is the app's drafts,
 * or made from the engine's chat, whose draft keys name the engine.
 */
async function onEngine(
  screen: Screen = {},
  options: {
    drafts?: Drafts | ((chat: EngineChat) => Promise<Drafts>);
    refuse?: (command: BridgeCommand) => Error | null;
    wait?: (command: BridgeCommand) => Promise<void> | null;
    keep?: true;
  } = {},
) {
  const chat = await engineChat([[SAY], [SAY], [SAY]], {
    files: new AttachmentStore({ newId: randomUUID, ...ENGINE_ATTACHMENTS }),
    fileLimits: ENGINE_SEND_LIMITS,
  });
  const client = chat.me.client;
  const drafts = typeof options.drafts === "function" ? await options.drafts(chat) : options.drafts;
  const drawn = await draw(client, screen, {
    engine: chat,
    ...(drafts ? { drafts } : {}),
    ...(options.refuse ? { refuse: options.refuse } : {}),
    ...(options.wait ? { wait: options.wait } : {}),
    ...(options.keep && { keep: options.keep }),
  });
  /** Your messages as the engine keeps them: words and file names. */
  const kept = () =>
    (chat.me.client.record(chat.key)?.messages ?? [])
      .filter((message) => message.role === "person")
      .map((message) => [message.text, message.files.map((file) => file.name)]);
  /** Your messages' files as the engine keeps them: name, type and size. */
  const keptFiles = () =>
    (chat.me.client.record(chat.key)?.messages ?? [])
      .filter((message) => message.role === "person")
      .map((message) =>
        message.files.map((file) => ({ name: file.name, type: file.type, size: file.size })),
      );
  const outbox = () => chat.me.client.state.transcripts[chat.key]!.outbox;
  /** The messages this phone asked the engine to send. */
  const sent = () => chat.sent("message.send") as Array<{ text: string; files?: string[] }>;
  const mine = () => draftKey(chat.me.client.state.connection, chat.key);
  return { chat, client, drawn, kept, keptFiles, outbox, sent, mine };
}

describe('files from "+" in a task\'s composer on the engine (F-284)', () => {
  it("#9133: similar attachment names wrap at large text and keep distinct Remove labels", async ({
    onTestFinished,
  }) => {
    native.window.fontScale = 3.571;
    onTestFinished(() => void (native.window.fontScale = 1));
    const { drawn } = await onEngine();
    const names = ["Quarterly report A.pdf", "Quarterly report B.pdf"];
    await choose(
      drawn,
      "files",
      files(...names.map((name) => chosen(drawn.pickers, name, "application/pdf", 2048))),
    );
    for (const name of names) {
      const label = drawn.renderer.root.find(
        (node) => String(node.type) === "Text" && node.props.children === name,
      );
      expect(label.props.numberOfLines).toBeUndefined();
    }
    expect(all(drawn, "attached-remove").map((node) => node.props.accessibilityLabel)).toEqual(
      names.map((name) => "Remove " + name),
    );
  });

  it('F-284 #3417: "+" at the left of the bar opens a system menu of Photos, Camera and Files; what is chosen sits above the field with its name, its size and Remove', async () => {
    const { drawn } = await onEngine();
    // "+" comes first in the bar, a round 40-point button with a 44-point target.
    const bar = one(drawn, "composer-row");
    const first = bar.findAll(
      (node) => typeof node.type === "string" && node !== bar && node.props.testID,
    )[0]!;
    // #3417: the system's menu button, its symbol "plus", with a 44-point target.
    expect(first.props).toMatchObject({
      testID: "attach",
      symbol: "plus",
      buttonLabel: "Attach files",
      style: { width: 44, height: 44, margin: -2 },
    });
    expect(first.props.menu).toEqual({
      offer: 0,
      rows: [
        { id: "attach:photos", title: "Photos", symbol: "photo.on.rectangle" },
        { id: "attach:camera", title: "Camera", symbol: "camera" },
        { id: "attach:files", title: "Files", symbol: "folder" },
      ],
    });
    // Opening the menu asks no picker.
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
      "file: shot.png, 387 B",
      "file: notes.txt, 2 KB",
      "file: lease.pdf, 3.0 MB",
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
    expect(chips(drawn)).toEqual(["file: shot.png, 387 B", "file: lease.pdf, 3.0 MB"]);
    expect(drawn.pickers.removed).toEqual(["file:///cache/DocumentPicker/notes.txt"]);
    // Files and no words: Send is there.
    expect(one(drawn, "send").props.accessibilityState).toBeUndefined();
  });

  it("F-284: Photos offers only the room left in the message, by the engine's count", async () => {
    const { drawn } = await onEngine();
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
    expect(ENGINE_SEND_LIMITS.files).toBe(10);
    expect(drawn.pickers.rooms).toEqual([10, 7]);
  });

  it("F-284: a HEIC from Files goes as it is, as on the desktop: an image by its type, with its own name, bytes and limit", async () => {
    const { chat, drawn, kept, keptFiles } = await onEngine();
    const scan = Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112, 104, 101, 105, 99]);
    await choose(
      drawn,
      "files",
      files(
        chosen(drawn.pickers, "scan.heic", "image/heic", scan),
        chosen(drawn.pickers, "large.heic", "image/heic", 33 * MIB),
      ),
    );
    // The engine's limit, named for an image as core and the desktop name it for any image/ type.
    expect(chips(drawn)).toEqual([
      "file: scan.heic, 12 B",
      "refused: large.heic, 33.0 MB. Images can be up to 32 MB.",
    ]);
    await press(all(drawn, "attached-remove")[1]!);
    await press(one(drawn, "send"));
    await settle(() => kept().length === 1);
    // Put as it is, under its own name and type; the engine keeps its name and bytes, and tells
    // its type from them itself.
    expect(chat.sent("file.put.begin")).toEqual([
      {
        ...{ taskId: chat.key, uploadId: expect.any(String) },
        ...{ name: "scan.heic", size: scan.length, type: "image/heic" },
      },
    ]);
    expect(keptFiles()).toEqual([
      [{ name: "scan.heic", type: expect.any(String), size: scan.length }],
    ]);
  });

  it("F-284: Camera turned off for the app, or no camera at all, says what to do in one line, and adds nothing; a picker that fails says so", async () => {
    const { drawn } = await onEngine();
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
    expect(texts(drawn, "attach-line")).toEqual(["Nothing was added from Camera. Try again."]);
    expect(chips(drawn)).toEqual([]);
    // The next pick starts afresh.
    await choose(drawn, "files", new Error("No view to present from"));
    expect(texts(drawn, "attach-line")).toEqual([
      "Nothing was added from Files. Try again, or choose fewer at a time.",
    ]);
    await choose(drawn, "files", files(chosen(drawn.pickers, "a.txt", "text/plain", 5)));
    expect(all(drawn, "attach-line")).toHaveLength(0);
    expect(chips(drawn)).toEqual(["file: a.txt, 5 B"]);
  });

  it("#8935: Send waits while iOS still hands over the chosen photos, so the words never go without them", async () => {
    const { drawn, sent, kept } = await onEngine();
    await type(drawn, "What is in these?");
    const picked = deferred<Picked>();
    drawn.pickers.photos = () => picked.promise;
    announced.length = 0;
    await act(async () => pick(drawn, "photos"));
    await press(one(drawn, "send"));
    await act(() => sleep(50));
    expect(sent()).toEqual([]);
    expect(announced).toEqual(["Adding your files…"]);
    expect(texts(drawn, "attach-line")).toEqual(["Adding your files…"]);
    expect(one(drawn, "send").props).toMatchObject({
      disabled: true,
      accessibilityHint: "Adding your files…",
    });
    await act(async () =>
      picked.resolve(files(chosen(drawn.pickers, "shot.png", "image/png", SHOT))),
    );
    expect(all(drawn, "attach-line")).toHaveLength(0);
    await press(one(drawn, "send"));
    await settle(() => kept().length === 1);
    expect(kept()).toEqual([["What is in these?", ["shot.png"]]]);
  });

  it("#8935: Send is free again once a pick is closed or fails, and never waits for another chat's", async () => {
    const { chat, drawn } = await onEngine();
    const { key: other } = await act(() =>
      chat.session.apply({ type: "newTask", botId: chat.botId, label: "Backups" }),
    );
    await settle(() => chat.me.client.state.tasksByBot[chat.botId]!.some((t) => t.key === other));
    const task = (key: string) =>
      chat.me.client.state.tasksByBot[chat.botId]!.find((each) => each.key === key)!;
    await type(drawn, "Hello");
    const held = () => one(drawn, "send").props.disabled;
    for (const end of ["cancelled", "failed"]) {
      const picked = deferred<Picked>();
      drawn.pickers.files = () => picked.promise;
      await act(async () => pick(drawn, "files"));
      expect(held()).toBe(true);
      await act(async () =>
        end === "failed"
          ? picked.reject(new Error("No view to present from"))
          : picked.resolve({ status: "cancelled" }),
      );
      expect(held()).toBe(false);
    }
    drawn.pickers.photos = () => deferred<Picked>().promise;
    await act(async () => pick(drawn, "photos"));
    await drawn.update({ task: task(other) });
    await type(drawn, "Back up now");
    expect(held()).toBe(false);
    expect(all(drawn, "attach-line")).toHaveLength(0);
  });

  it("#8935: Send still waits for the photos after the chat was left and opened again", async () => {
    const { drawn, sent, kept } = await onEngine();
    await type(drawn, "What is in these?");
    const photos = deferred<Picked>();
    drawn.pickers.photos = () => photos.promise;
    await act(async () => pick(drawn, "photos"));
    await drawn.update({ newTask: true });
    await drawn.update({});
    expect(one(drawn, "composer-field").props.value).toBe("What is in these?");
    expect(one(drawn, "send").props.disabled).toBe(true);
    // A second pick that fails first says so only once the photos are there.
    await choose(drawn, "files", new Error("No view to present from"));
    expect(texts(drawn, "attach-line")).toEqual(["Adding your files…"]);
    await press(one(drawn, "send"));
    expect(sent()).toEqual([]);
    await act(async () =>
      photos.resolve(files(chosen(drawn.pickers, "shot.png", "image/png", SHOT))),
    );
    expect(texts(drawn, "attach-line")).toEqual([
      "Nothing was added from Files. Try again, or choose fewer at a time.",
    ]);
    await press(one(drawn, "send"));
    await settle(() => kept().length === 1);
    expect(kept()).toEqual([["What is in these?", ["shot.png"]]]);
  });

  it("#8936: photos iOS can't hand over say none was added and what to try, not that Photos didn't open", async () => {
    const { drawn } = await onEngine();
    await type(drawn, "What is in these?");
    // One photo still in iCloud, with no network, fails the whole pick.
    await choose(drawn, "photos", new Error("Failed to load the selected image"));
    expect(texts(drawn, "attach-line")).toEqual([
      "Nothing was added from Photos. Try again, or choose fewer at a time.",
    ]);
    expect(chips(drawn)).toEqual([]);
    expect(one(drawn, "send").props.disabled).toBe(false);
  });

  it("#8489: a refused camera opens Clawtrate's page of iPhone Settings, and what was typed stays", async () => {
    const { drawn } = await onEngine();
    await choose(drawn, "camera", { status: "no-camera" });
    expect(all(drawn, "open-iphone-settings")).toHaveLength(0);
    await choose(drawn, "camera", { status: "camera-off" });
    native.asked.length = 0;
    await act(async () => one(drawn, "composer-field").props.onChangeText("Is this mould?"));
    await press(one(drawn, "open-iphone-settings"));
    expect(native.asked).toEqual([["openURL", "app-settings:"]]);
    expect(one(drawn, "composer-field").props.value).toBe("Is this mould?");
  });

  it("#8716: back from iPhone Settings, the camera is tried again: it opens when on, and stays said when still off", async () => {
    const { drawn } = await onEngine();
    const camera = vi.spyOn(drawn.pickers, "camera");
    const back = async (picked: Picked) => {
      drawn.pickers.next = { camera: picked };
      await act(async () => {
        for (const change of [...native.appChanges]) change("background");
        for (const change of [...native.appChanges]) change("active");
      });
    };
    await choose(drawn, "camera", { status: "camera-off" });
    // Coming back from anywhere else asks nothing.
    await back({ status: "cancelled" });
    expect(camera).toHaveBeenCalledTimes(1);
    await press(one(drawn, "open-iphone-settings"));
    await back({ status: "camera-off" });
    expect(camera).toHaveBeenCalledTimes(2);
    expect(all(drawn, "open-iphone-settings")).toHaveLength(1);
    await press(one(drawn, "open-iphone-settings"));
    await back(files(chosen(drawn.pickers, "photo.jpg", "image/jpeg", SHOT)));
    expect(camera).toHaveBeenCalledTimes(3);
    expect(all(drawn, "attach-line")).toHaveLength(0);
    expect(all(drawn, "attached-file")).toHaveLength(1);
  });

  it('F-708 F-284: a new task\'s composer has "+", and Send makes the task and sends the files into it', async () => {
    const { drawn, sent } = await onEngine({ newTask: true });
    expect(all(drawn, "attach")).toHaveLength(1);
    await type(drawn, "Here is the disk report");
    await choose(drawn, "files", files(chosen(drawn.pickers, "shot.png", "image/png", SHOT)));
    await press(one(drawn, "send"));
    const made = () => drawn.commands.filter((each) => each.type === "sendMessage");
    await settle(() => made().length === 1);
    expect(
      drawn.commands
        .map((each) => each.type)
        .filter((type) => ["newTask", "createTask", "sendMessage"].includes(type)),
    ).toEqual(["newTask", "sendMessage"]);
    await settle(() => sent().length === 1);
    expect(sent()).toMatchObject([
      { text: "Here is the disk report", files: [expect.any(String)] },
    ]);
    expect(one(drawn, "composer-field").props.value).toBe("");
    expect(all(drawn, "attached")).toHaveLength(0);
  });

  it("F-708 F-284: a new task's message with files that is refused goes into the same task on Send again", async () => {
    let refusals = 1;
    const { drawn } = await onEngine(
      { newTask: true },
      {
        refuse: (command) =>
          command.type === "sendMessage" && refusals-- > 0 ? new Error("Not now.") : null,
      },
    );
    await type(drawn, "Here is the disk report");
    await choose(drawn, "files", files(chosen(drawn.pickers, "shot.png", "image/png", SHOT)));
    await press(one(drawn, "send"));
    await settle(() => one(drawn, "composer-field").props.value === "Here is the disk report");
    expect(chips(drawn)).toEqual(["file: shot.png, 387 B"]);
    await press(one(drawn, "send"));
    const sent = () =>
      drawn.commands.filter(
        (each): each is Extract<BridgeCommand, { type: "sendMessage" }> =>
          each.type === "sendMessage",
      );
    await settle(() => sent().length === 2 && one(drawn, "composer-field").props.value === "");
    expect(drawn.commands.filter((each) => each.type === "newTask")).toHaveLength(1);
    expect(new Set(sent().map((each) => each.key)).size).toBe(1);
  });

  it("F-708 F-284: a file picked while Send makes the new task stays for the next message", async () => {
    let made!: () => void;
    const making = new Promise<void>((resolve) => (made = resolve));
    const { drawn, sent } = await onEngine(
      { newTask: true },
      { wait: (command) => (command.type === "newTask" ? making : null) },
    );
    await type(drawn, "Here is the disk report");
    await choose(drawn, "files", files(chosen(drawn.pickers, "shot.png", "image/png", SHOT)));
    await press(one(drawn, "send"));
    await choose(drawn, "files", files(chosen(drawn.pickers, "notes.txt", "text/plain", NOTES)));
    await act(async () => made());
    await settle(() => sent().length === 1);
    expect(sent()).toMatchObject([
      { text: "Here is the disk report", files: [expect.any(String)] },
    ]);
    expect(chips(drawn)).toEqual(["file: notes.txt, 18 B"]);
  });

  it("F-708 F-284: Send again after a refused first message goes into the task already made, with its file taken off or after New task is opened again", async () => {
    let refusals = 2;
    const { drawn } = await onEngine(
      { newTask: true },
      {
        refuse: (command) =>
          command.type === "sendMessage" && refusals-- > 0 ? new Error("Not now.") : null,
      },
    );
    await type(drawn, "Here is the disk report");
    await choose(drawn, "files", files(chosen(drawn.pickers, "shot.png", "image/png", SHOT)));
    await press(one(drawn, "send"));
    await settle(() => one(drawn, "composer-field").props.value === "Here is the disk report");
    await press(one(drawn, "attached-remove"));
    await press(one(drawn, "send"));
    await settle(() => one(drawn, "composer-field").props.value === "Here is the disk report");
    // Closed and opened again: the same Composer is gone, and the task it made is not.
    await drawn.update({});
    await drawn.update({ newTask: true });
    expect(one(drawn, "composer-field").props.value).toBe("Here is the disk report");
    await press(one(drawn, "send"));
    const sent = () =>
      drawn.commands.filter(
        (each): each is Extract<BridgeCommand, { type: "sendMessage" }> =>
          each.type === "sendMessage",
      );
    await settle(() => sent().length === 3 && one(drawn, "composer-field").props.value === "");
    expect(drawn.commands.filter((each) => each.type === "createTask")).toHaveLength(0);
    expect(drawn.commands.filter((each) => each.type === "newTask")).toHaveLength(1);
    expect(new Set(sent().map((each) => each.key)).size).toBe(1);
  });

  it("F-708 F-284: a first message that went on Send again makes its bot the one New task starts with, whatever was started meanwhile", async () => {
    let refusals = 1;
    const { drawn, client } = await onEngine(
      { newTask: true },
      {
        refuse: (command) =>
          command.type === "sendMessage" && refusals-- > 0 ? new Error("Not now.") : null,
      },
    );
    const engineId = client.store.get().connection.gatewayId!;
    await type(drawn, "Here is the disk report");
    await choose(drawn, "files", files(chosen(drawn.pickers, "shot.png", "image/png", SHOT)));
    await press(one(drawn, "send"));
    await settle(() => one(drawn, "composer-field").props.value === "Here is the disk report");
    expect(drawn.drafts.lastBot(engineId)).toBe(null);
    // Another bot's task is started meanwhile.
    drawn.drafts.started(engineId, "pip");
    await press(one(drawn, "send"));
    await settle(() => drawn.drafts.lastBot(engineId) === BOT.id);
    expect(drawn.commands.filter((each) => each.type === "sendMessage")).toHaveLength(2);
  });

  it("F-708 F-284: Send makes a new task once the refused message's draft is emptied, or its task is deleted", async () => {
    let refusals = 2;
    const { drawn, chat, client } = await onEngine(
      { newTask: true },
      {
        refuse: (command) =>
          command.type === "sendMessage" && refusals-- > 0 ? new Error("Not now.") : null,
      },
    );
    const made = () =>
      drawn.commands.flatMap((each) => (each.type === "newTask" ? [each] : [])).length;
    const sent = () =>
      drawn.commands.filter(
        (each): each is Extract<BridgeCommand, { type: "sendMessage" }> =>
          each.type === "sendMessage",
      );
    await type(drawn, "Here is the disk report");
    await choose(drawn, "files", files(chosen(drawn.pickers, "shot.png", "image/png", SHOT)));
    await press(one(drawn, "send"));
    await settle(() => one(drawn, "composer-field").props.value === "Here is the disk report");
    // Emptied: the words and the file taken away.
    await type(drawn, "");
    await press(one(drawn, "attached-remove"));
    await type(drawn, "Something else");
    await choose(drawn, "files", files(chosen(drawn.pickers, "notes.txt", "text/plain", NOTES)));
    await press(one(drawn, "send"));
    await settle(() => one(drawn, "composer-field").props.value === "Something else");
    expect(made()).toBe(2);
    // Deleted: the next Send goes into a new task, not the one gone.
    const gone = sent().at(-1)!.key;
    await act(() =>
      chat.session.apply({
        type: "deleteTask",
        key: gone,
        stamp: {
          gatewayId: client.store.get().connection.gatewayId,
          target: client.store.get().connection.target,
        },
      }),
    );
    await settle(() => !client.store.get().tasksByBot[BOT.id]?.some((each) => each.key === gone));
    await press(one(drawn, "send"));
    await settle(() => sent().length === 3 && one(drawn, "composer-field").props.value === "");
    expect(made()).toBe(3);
    expect(sent().at(-1)!.key).not.toBe(gone);
  });

  it("#5916: a new task's message with files refused at the bot's weekly limit leaves its empty task and deletes nothing; Send again goes into it", async () => {
    const atLimit = "Otto has used its 1,000 tokens this week. New work can start on Monday.";
    const weekLimit = {
      botId: BOT.id,
      botName: "Otto",
      tokens: 1000,
      resetsAt: 0,
      mayChange: true,
    };
    let refusals = 1;
    const { drawn, client, sent } = await onEngine(
      { newTask: true },
      {
        refuse: (command) =>
          command.type === "sendMessage" && refusals-- > 0
            ? Object.assign(new Error(atLimit), { weekLimit })
            : null,
      },
    );
    const tasks = () => client.store.get().tasksByBot[BOT.id]!.map((each) => each.key);
    const before = tasks();
    await type(drawn, "Here is the disk report");
    await choose(drawn, "files", files(chosen(drawn.pickers, "shot.png", "image/png", SHOT)));
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(texts(drawn, "composer-notice")).toEqual([`Couldn't start this task.${atLimit}`]);
    expect(one(drawn, "composer-field").props.value).toBe("Here is the disk report");
    expect(chips(drawn)).toEqual(["file: shot.png, 387 B"]);
    // A delete sent by itself could go again after a reconnect, once someone wrote in that chat.
    expect(drawn.commands.filter((each) => each.type === "deleteTask")).toEqual([]);
    expect(tasks()).toHaveLength(before.length + 1);
    await press(one(drawn, "send"));
    await settle(() => sent().length === 1);
    expect(drawn.commands.filter((each) => each.type === "newTask")).toHaveLength(1);
    expect(tasks()).toHaveLength(before.length + 1);
  });

  it("F-708 F-284: a new task's first message with no answer opens its task and leaves its files out of New task", async () => {
    let unanswered = 1;
    const { drawn } = await onEngine(
      { newTask: true },
      {
        refuse: (command) =>
          command.type === "sendMessage" && unanswered-- > 0
            ? Object.assign(new Error("No answer."), { unanswered: true })
            : null,
      },
    );
    await type(drawn, "Here is the disk report");
    await choose(drawn, "files", files(chosen(drawn.pickers, "shot.png", "image/png", SHOT)));
    await press(one(drawn, "send"));
    await settle(() => drawn.commands.some((each) => each.type === "sendMessage"));
    await act(() => sleep(20));
    expect(one(drawn, "composer-field").props.value).toBe("");
    expect(chips(drawn)).toEqual([]);
  });

  it("#5916: a message whose photo the engine took, though its answer was lost, leaves the photo out of the box so it can't go twice", async () => {
    let lost = 1;
    const engine = await onEngine(
      {},
      {
        wait: (command) =>
          command.type === "sendMessage" && lost > 0
            ? engine.chat.session.apply(command).then(() => {})
            : null,
        refuse: (command) =>
          command.type === "sendMessage" && lost-- > 0
            ? Object.assign(new Error("No answer."), { unanswered: true })
            : null,
      },
    );
    const { drawn, kept } = engine;
    await type(drawn, "Here is the disk report");
    await choose(drawn, "photos", files(chosen(drawn.pickers, "shot.png", "image/png", SHOT)));
    await press(one(drawn, "send"));
    await settle(() => kept().length === 1 && lost === 0);
    await act(() => sleep(20));
    expect(kept()).toEqual([["Here is the disk report", ["shot.png"]]]);
    expect(one(drawn, "composer-field").props.value).toBe("");
    expect(chips(drawn)).toEqual([]);
    expect(drawn.pickers.removed).toEqual(drawn.pickers.reads);
  });

  it("F-284: the files go with the words in one message, each read only as it is sent; the copies go once the engine has them", async () => {
    const { drawn, kept } = await onEngine();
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
    await settle(() => kept().length === 1);
    expect(kept()).toEqual([["Here is the disk report", ["shot.png", "notes.txt"]]]);
    expect(drawn.pickers.reads).toEqual([
      "file:///cache/DocumentPicker/shot.png",
      "file:///cache/DocumentPicker/notes.txt",
    ]);
    // The field and the files above it are free for the next message.
    expect(one(drawn, "composer-field").props.value).toBe("");
    expect(all(drawn, "attached")).toHaveLength(0);
    // The app's copies are gone once the message has them.
    expect(drawn.pickers.removed).toEqual(drawn.pickers.reads);
  });

  it("F-284: files alone send too, with no words", async () => {
    const { drawn, kept } = await onEngine();
    expect(all(drawn, "send")).toHaveLength(0);
    await choose(drawn, "camera", files(chosen(drawn.pickers, "photo.jpg", "image/jpeg", SHOT)));
    await press(one(drawn, "send"));
    await settle(() => kept().length === 1);
    expect(kept()).toEqual([["", ["photo.jpg"]]]);
  });

  it('F-284: "+" shows only once the connection has named itself: no file waits under a name it may not keep', async () => {
    // Drafts that have seen no connection named yet, on a connection that hasn't named one.
    const { drawn } = await onEngine(
      { state: (state) => ({ ...state, connection: { ...state.connection, gatewayId: null } }) },
      { drafts: createDrafts(memoryStorage()) },
    );
    expect(all(drawn, "composer-field")).toHaveLength(1);
    expect(all(drawn, "attach")).toHaveLength(0);
    await drawn.update({});
    expect(all(drawn, "attach")).toHaveLength(1);
  });
});

/** Images pasted into the field, as the native side hands them to whoever listens. */
const paste = (drawn: Drawn, ...files: PickedFile[]) => pasteWith(drawn, { files, unread: 0 });
const pasteWith = (drawn: Drawn, pasted: Pasted) =>
  act(async () => drawn.pickers.pasting.forEach((listener) => listener(pasted)));
const focus = (drawn: Drawn, focused: boolean) =>
  act(async () => one(drawn, "composer-field").props[focused ? "onFocus" : "onBlur"]({}));

describe("the line about files past the limit", () => {
  it("#9407: it leaves with the message it was about", async () => {
    const { drawn, kept } = await onEngine();
    const many = Array.from({ length: 12 }, (_, n) =>
      chosen(drawn.pickers, `n${n}.txt`, "text/plain", NOTES),
    );
    await type(drawn, "Read these");
    await choose(drawn, "files", files(...many));
    expect(texts(drawn, "attach-line")).toEqual([
      "2 files weren't added. A message can carry up to 10 files.",
    ]);
    await press(one(drawn, "send"));
    await settle(() => kept().length === 1);
    expect(kept()[0]![1]).toHaveLength(10);
    expect(texts(drawn, "attach-line")).toEqual([]);
  });
});

describe("images pasted into a task's composer on the engine (#3221)", () => {
  it("#3221: one pasted image sits above the field as Photos' would, the words kept and nothing sent", async () => {
    const { drawn, sent } = await onEngine();
    await type(drawn, "Why is the disk full?");
    await focus(drawn, true);
    await paste(drawn, chosen(drawn.pickers, "Pasted image.png", "image/png", SHOT));
    expect(chips(drawn)).toEqual(["file: Pasted image.png, 387 B"]);
    expect(one(drawn, "composer-field").props.value).toBe("Why is the disk full?");
    expect(all(drawn, "attach-line")).toHaveLength(0);
    expect(drawn.pickers.reads).toEqual([]);
    expect(sent()).toEqual([]);
    expect(all(drawn, "attached-remove").map((node) => node.props.accessibilityLabel)).toEqual([
      "Remove Pasted image.png",
    ]);
  });

  it("#3221: several images in one paste each show once, after the files already chosen, and each can be removed", async () => {
    const { drawn, sent } = await onEngine();
    await choose(drawn, "files", files(chosen(drawn.pickers, "lease.pdf", "application/pdf", 10)));
    await focus(drawn, true);
    await paste(
      drawn,
      chosen(drawn.pickers, "Pasted image.png", "image/png", SHOT),
      chosen(drawn.pickers, "Pasted image 2.jpg", "image/jpeg", 2 * MIB),
    );
    expect(chips(drawn)).toEqual([
      "file: lease.pdf, 10 B",
      "file: Pasted image.png, 387 B",
      "file: Pasted image 2.jpg, 2.0 MB",
    ]);
    await press(all(drawn, "attached-remove")[2]!);
    expect(chips(drawn)).toEqual(["file: lease.pdf, 10 B", "file: Pasted image.png, 387 B"]);
    expect(sent()).toEqual([]);
  });

  it("#3221: a pasted image over the engine's limit stays marked with the limit, Send waits, and the draft is kept", async () => {
    const { drawn } = await onEngine();
    await type(drawn, "This one");
    await focus(drawn, true);
    await paste(drawn, chosen(drawn.pickers, "Pasted image.png", "image/png", 33 * MIB));
    expect(chips(drawn)).toEqual([
      "refused: Pasted image.png, 33.0 MB. Images can be up to 32 MB.",
    ]);
    expect(one(drawn, "send").props.accessibilityState).toEqual({ disabled: true });
    expect(one(drawn, "composer-field").props.value).toBe("This one");
  });

  it("#3221: images that couldn't be read say so in one line and add nothing, the draft kept; past the message's limit, the rest weren't added", async () => {
    const { drawn } = await onEngine();
    await type(drawn, "Look");
    await focus(drawn, true);
    await pasteWith(drawn, { files: [], unread: 1 });
    expect(texts(drawn, "attach-line")).toEqual([
      "The pasted image couldn't be read. Copy it again and paste it.",
    ]);
    expect(chips(drawn)).toEqual([]);
    expect(one(drawn, "composer-field").props.value).toBe("Look");
    await pasteWith(drawn, {
      files: Array.from({ length: 11 }, (_, n) =>
        chosen(drawn.pickers, `Pasted image ${n + 1}.png`, "image/png", 10),
      ),
      unread: 2,
    });
    expect(texts(drawn, "attach-line")).toEqual([
      "2 pasted images couldn't be read. Copy them again and paste them. 1 file wasn't added. A message can carry up to 10 files.",
    ]);
    expect(chips(drawn)).toHaveLength(10);
  });

  it("#3221: only the focused field takes images, so a text paste, or any paste elsewhere, is the field's own as before", async () => {
    const { drawn } = await onEngine();
    expect(drawn.pickers.pasting).toHaveLength(0);
    await focus(drawn, true);
    expect(drawn.pickers.pasting).toHaveLength(1);
    // Text pasted arrives as typed words, as ever, and adds no file.
    await type(drawn, "pasted words");
    expect(one(drawn, "composer-field").props.value).toBe("pasted words");
    expect(chips(drawn)).toEqual([]);
    await focus(drawn, false);
    expect(drawn.pickers.pasting).toHaveLength(0);
  });
});

describe("a file the engine won't take (F-285)", () => {
  it("#8326: a joined emoji or a name over 255 UTF-8 bytes stops Send before New task makes a task", async () => {
    const { drawn } = await onEngine({ newTask: true });
    const names = ["\u{1f469}\u200d\u{1f4bb}.txt", "é".repeat(126) + ".txt"];
    await type(drawn, "Check these");
    await choose(
      drawn,
      "files",
      files(...names.map((name) => chosen(drawn.pickers, name, "text/plain", NOTES))),
    );
    expect(chips(drawn)).toEqual(
      names.map(
        (name) => `refused: ${name}, Its name can't be sent. Rename the file, then add it again.`,
      ),
    );
    expect(one(drawn, "send").props.disabled).toBe(true);
    await press(one(drawn, "send"));
    expect(
      drawn.commands.filter((each) => each.type === "newTask" || each.type === "createTask"),
    ).toEqual([]);
    expect(drawn.pickers.reads).toEqual([]);
  });

  it("#8326: Send waits above 128 MB of new files, excluding files already on the engine", async () => {
    const { drawn, mine } = await onEngine();
    const videos = Array.from({ length: 5 }, (_, i) =>
      chosen(drawn.pickers, `${i}.mov`, "video/quicktime", 27 * MIB),
    );
    await choose(drawn, "photos", files(...videos));
    const reason = "These files are over 128 MB together. Send fewer at a time.";
    expect(texts(drawn, "attached-note")).toEqual([reason]);
    expect(one(drawn, "send").props).toMatchObject({ disabled: true, accessibilityHint: reason });
    await press(one(drawn, "send"));
    expect(drawn.pickers.reads).toEqual([]);
    await press(all(drawn, "attached-remove")[0]!);
    await choose(
      drawn,
      "files",
      files(chosen(drawn.pickers, "short.mov", "video/quicktime", 20 * MIB)),
    );
    await act(async () =>
      drawn.attached.putBack(mine(), [
        { id: "kept", fileName: "kept.mov", mimeType: "video/quicktime", sizeBytes: 27 * MIB },
      ]),
    );
    expect(all(drawn, "attached-note")).toHaveLength(0);
    expect(one(drawn, "send").props.disabled).toBe(false);
  });

  it("#8326: ten missing files leave room to pick and send ten replacements", async () => {
    const { drawn, kept } = await onEngine(
      {},
      {
        keep: true,
        drafts: async (chat) => {
          const drafts = createDrafts(memoryStorage());
          await drafts.ready;
          drafts.setFiles(
            draftKey(chat.me.client.state.connection, chat.key),
            Array.from({ length: 10 }, (_, i) => ({
              copy: `old-${i}`,
              name: `old-${i}.jpg`,
              mimeType: "image/jpeg",
              bytes: 27 * MIB,
              at: 0,
            })),
          );
          return drafts;
        },
      },
    );
    expect(all(drawn, "attached-refused")).toHaveLength(10);
    const photos = Array.from({ length: 10 }, (_, i) =>
      chosen(drawn.pickers, `${i}.png`, "image/png", SHOT),
    );
    await choose(drawn, "photos", files(...photos));
    expect(drawn.pickers.rooms).toEqual([10]);
    expect(all(drawn, "attached-file")).toHaveLength(10);
    await press(one(drawn, "send"));
    await settle(() => kept().length === 1);
    expect(kept()).toEqual([["", photos.map((file) => file.name)]]);
  });

  it("F-285: stays as a marked chip naming the limit, Send is disabled until it is removed, and then a valid 1 MiB file in the same message sends", async () => {
    const { drawn, kept, sent } = await onEngine();
    await type(drawn, "Two pictures");
    const big = chosen(drawn.pickers, "big.png", "image/png", Math.round(33.2 * MIB));
    const pdf = chosen(drawn.pickers, "lease.pdf", "application/pdf", new Uint8Array(MIB).fill(7));
    await choose(drawn, "photos", files(big, pdf));
    expect(chips(drawn)).toEqual([
      "refused: big.png, 33.2 MB. Images can be up to 32 MB.",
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
    expect(sent()).toEqual([]);
    expect(drawn.pickers.reads).toEqual([]);
    expect(one(drawn, "composer-field").props.value).toBe("Two pictures");
    // Removing it lets the rest go.
    await press(all(drawn, "attached-remove")[0]!);
    expect(one(drawn, "send").props).toMatchObject({ disabled: false });
    await press(one(drawn, "send"));
    await settle(() => kept().length === 1);
    expect(kept()).toEqual([["Two pictures", ["lease.pdf"]]]);
    expect(drawn.pickers.reads).toEqual([pdf.uri]);
  });

  it("F-285: a pick past the message's file limit keeps the files up to it and says the rest weren't added; many files scroll, with Remove and Send in reach", async () => {
    const { drawn } = await onEngine();
    const many = Array.from({ length: 12 }, (_, n) =>
      chosen(drawn.pickers, `n${n}.txt`, "text/plain", 10),
    );
    await choose(drawn, "files", files(...many.slice(0, 3)));
    await choose(drawn, "files", files(...many.slice(3)));
    expect(chips(drawn)).toHaveLength(10);
    expect(chips(drawn).at(-1)).toBe("file: n9.txt, 10 B");
    expect(texts(drawn, "attach-line")).toEqual([
      "2 files weren't added. A message can carry up to 10 files.",
    ]);
    // Their copies go; nothing past the limit is marked or sent.
    expect(drawn.pickers.removed).toEqual([many[10]!.uri, many[11]!.uri]);
    expect(all(drawn, "attached-note")).toHaveLength(0);
    // The chips scroll within a fifth of the window, above the bar with Send.
    const list = one(drawn, "attached-list");
    expect(list.props.style).toEqual({ maxHeight: 169 });
    expect(list.findAll((node) => node.props.testID === "attached-remove")).toHaveLength(10);
    expect(one(drawn, "send").props.disabled).toBe(false);
  });
});

describe("a message with files on its way to the engine (F-286)", () => {
  /** The files `SentFiles` is given above your words on their way, and that message's key. */
  const underOutgoing = (drawn: Drawn) =>
    one(drawn, "outgoing").findAll((node) => (node.type as unknown) === "SentFiles");

  it("F-286: shows Sending with its files above its words while it goes, then the engine's row with them, shown once", async () => {
    const { chat, drawn, kept, outbox } = await onEngine();
    await type(drawn, "Here is the shelf");
    await choose(drawn, "photos", files(chosen(drawn.pickers, "shelf.png", "image/png", SHOT)));
    // What the engine answers waits, so the message stays on its way.
    chat.held.hold();
    await press(one(drawn, "send"));
    await settle(() => outbox().length === 1);
    const id = outbox()[0]!.id;
    expect(texts(drawn, "outgoing-caption")).toEqual(["Sending"]);
    const under = underOutgoing(drawn);
    expect(under).toHaveLength(1);
    expect(under[0]!.props).toMatchObject({
      taskKey: chat.key,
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
    expect(underOutgoing(drawn)[0]!.props.onScreen).toBe(true);
    await act(() => chat.held.release());
    await settle(() => kept().length === 1 && outbox().length === 0);
    // The engine's row stands in its place, with the file, once.
    expect(all(drawn, "outgoing")).toHaveLength(0);
    expect(texts(drawn, "turn-user")).toEqual(["Here is the shelf"]);
    expect(filesShown(drawn)).toEqual([["shelf.png"]]);
  });

  it("a file's name never shows a credential this device holds, chosen or sent, and goes as it is", async () => {
    const { chat, drawn, kept } = await onEngine();
    await choose(
      drawn,
      "files",
      files(chosen(drawn.pickers, `${SECRET}.txt`, "text/plain", NOTES)),
    );
    expect(chips(drawn)).toEqual([`file: ${REDACTED}.txt, 18 B`]);
    expect(all(drawn, "attached-remove")[0]!.props.accessibilityLabel).toBe(
      `Remove ${REDACTED}.txt`,
    );
    chat.held.hold();
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "outgoing").length === 1);
    expect(filesShown(drawn)).toEqual([[`${REDACTED}.txt`]]);
    await act(() => chat.held.release());
    await settle(() => kept().length === 1);
    expect(kept()).toEqual([["", [`${SECRET}.txt`]]]);
    expect(filesShown(drawn)).toEqual([[`${REDACTED}.txt`]]);
  });

  it("F-286: a message that is files alone has its state read from its line while it goes, then stands as the engine's row", async () => {
    const { chat, drawn, kept, outbox } = await onEngine();
    await choose(drawn, "files", files(chosen(drawn.pickers, "notes.txt", "text/plain", NOTES)));
    chat.held.hold();
    await press(one(drawn, "send"));
    await settle(() => outbox().length === 1);
    expect(all(drawn, "outgoing-waiting")).toHaveLength(0);
    expect(texts(drawn, "outgoing-caption")).toEqual(["Sending"]);
    expect(one(drawn, "outgoing-caption").props.accessibilityElementsHidden).toBe(false);
    expect(filesShown(drawn)).toEqual([["notes.txt"]]);
    await act(() => chat.held.release());
    await settle(() => kept().length === 1 && outbox().length === 0);
    expect(all(drawn, "outgoing-caption")).toHaveLength(0);
    expect(filesShown(drawn)).toEqual([["notes.txt"]]);
  });
});

describe("a message with files that doesn't go, on the engine", () => {
  it("#8326: a temporary attachment id expires while reading the next file, and Send again reads and sends both", async () => {
    let now = 0;
    const chat = await engineChat([[SAY]], {
      files: new AttachmentStore({ newId: randomUUID, now: () => now, ...ENGINE_ATTACHMENTS }),
      fileLimits: ENGINE_SEND_LIMITS,
    });
    const drawn = await draw(chat.me.client, {}, { engine: chat });
    const { pickers } = drawn;
    const first = chosen(pickers, "first.txt", "text/plain", NOTES);
    const second = chosen(pickers, "second.txt", "text/plain", NOTES);
    await choose(drawn, "files", files(first, second));
    const read = pickers.read;
    pickers.read = (uri) => {
      if (uri === second.uri) now = 16 * 60_000;
      return read(uri);
    };
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(chat.sent("message.send")).toEqual([]);
    expect(chips(drawn)).toEqual(["file: first.txt, 18 B", "file: second.txt, 18 B"]);
    await press(one(drawn, "send"));
    await settle(() => filesShown(drawn).length === 1 && all(drawn, "outgoing").length === 0);
    expect(filesShown(drawn)).toEqual([["first.txt", "second.txt"]]);
    expect(pickers.reads).toEqual([first.uri, second.uri, first.uri, second.uri]);
  });

  it("F-075: a send the engine refuses gives its words and files back to the composer, with the engine's words; sent again, they go", async () => {
    const { chat, drawn, kept, outbox } = await onEngine();
    // The engine refuses it: the message names a task the engine does not hold.
    chat.held.rewrite = (frame) => {
      if (frame.kind === "message.send") (frame.payload as { taskId: string }).taskId = "gone";
    };
    await type(drawn, "Check the disk");
    await choose(drawn, "files", files(chosen(drawn.pickers, "notes.txt", "text/plain", NOTES)));
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(texts(drawn, "composer-notice")).toEqual([
      "Couldn't send this message.That task does not exist.",
    ]);
    // No row stays to resend: the words and the file are back where they were written.
    expect(outbox()).toEqual([]);
    expect(all(drawn, "outgoing")).toHaveLength(0);
    expect(one(drawn, "composer-field").props.value).toBe("Check the disk");
    expect(chips(drawn)).toEqual(["file: notes.txt, 18 B"]);
    chat.held.rewrite = null;
    await press(one(drawn, "send"));
    await settle(() => kept().length === 1);
    expect(kept()).toEqual([["Check the disk", ["notes.txt"]]]);
  });

  it("refused before the engine is asked, the words and files come back, ahead of files chosen since, with why", async () => {
    const { drawn, sent } = await onEngine(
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
    expect(chips(drawn)).toEqual(["file: b.txt, 18 B"]);
    await act(async () => reading.resolve());
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(chips(drawn)).toEqual(["file: a.txt, 18 B", "file: b.txt, 18 B"]);
    expect(one(drawn, "composer-field").props.value).toBe("Two files");
    expect(textOf(one(drawn, "composer-notice"))).toBe(
      "Couldn't send this message.Files of earlier messages are still waiting to go out; send or delete some of them first.",
    );
    // What the phone's store held for it is let go, and the copy kept to send again.
    expect(drawn.store.available()).toBe(ENGINE_ATTACHMENTS.maxTotalBytes);
    expect(drawn.pickers.removed).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it("a file that can't be read as it is sent comes back marked, nothing is sent, and Send waits until it is removed", async () => {
    const { drawn, sent } = await onEngine();
    await type(drawn, "Report");
    const gone = chosen(drawn.pickers, "gone.txt", "text/plain", NOTES);
    await choose(drawn, "files", files(chosen(drawn.pickers, "ok.txt", "text/plain", NOTES), gone));
    drawn.pickers.unreadable.add(gone.uri);
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(chips(drawn)).toEqual([
      "file: ok.txt, 18 B",
      "refused: gone.txt, Couldn't be read. Remove it and add it again.",
    ]);
    expect(textOf(one(drawn, "composer-notice"))).toBe(
      "Couldn't send this message.gone.txt: Couldn't be read. Remove it and add it again.",
    );
    expect(one(drawn, "send").props.accessibilityHint).toBe("Remove the files that can't be sent.");
    expect(drawn.store.available()).toBe(ENGINE_ATTACHMENTS.maxTotalBytes);
    expect(drawn.commands.filter((each) => each.type === "sendMessage")).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it("a copy whose content isn't the size it was chosen at comes back marked unreadable, and nothing is sent", async () => {
    const { drawn, sent } = await onEngine();
    const changed = chosen(drawn.pickers, "notes.txt", "text/plain", NOTES);
    drawn.pickers.content.set(changed.uri, toBase64(Uint8Array.from([1, 2, 3])));
    await choose(drawn, "files", files(changed));
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(chips(drawn)).toEqual([
      "refused: notes.txt, Couldn't be read. Remove it and add it again.",
    ]);
    expect(sent()).toEqual([]);
    expect(drawn.store.available()).toBe(ENGINE_ATTACHMENTS.maxTotalBytes);
  });
});

describe("files follow their draft, on the engine", () => {
  it("another task shows its own files and none of these; back in the first, they are there", async () => {
    const { chat, drawn, sent } = await onEngine();
    const { key: other } = await act(() =>
      chat.session.apply({
        type: "newTask",
        botId: chat.botId,
        label: "Backups",
      }),
    );
    await settle(() => chat.me.client.state.tasksByBot[chat.botId]!.some((t) => t.key === other));
    const task = (key: string) =>
      chat.me.client.state.tasksByBot[chat.botId]!.find((each) => each.key === key)!;
    await choose(drawn, "files", files(chosen(drawn.pickers, "a.txt", "text/plain", NOTES)));
    await drawn.update({ task: task(other) });
    expect(chips(drawn)).toEqual([]);
    await drawn.update({ task: task(chat.key) });
    expect(chips(drawn)).toEqual(["file: a.txt, 18 B"]);
    expect(sent()).toEqual([]);
  });

  it.each([
    ["with words", "What is in this?"],
    ["with nothing typed yet", ""],
  ])(
    "#9407: a photo still on its way when a new task %s is given to another bot goes with it",
    async (_, words) => {
      const { drawn, sent } = await onEngine({ newTask: true, switches: true }, { keep: true });
      await type(drawn, words);
      const picked = deferred<Picked>();
      drawn.pickers.photos = () => picked.promise;
      await act(async () => pick(drawn, "photos"));
      await press(one(drawn, "new-task-bot"));
      await press(one(drawn, "choose-otto"));
      expect(texts(drawn, "attach-line")).toEqual(["Adding your files…"]);
      expect(all(drawn, "send").filter((node) => !node.props.disabled)).toEqual([]);
      await act(async () =>
        picked.resolve(files(chosen(drawn.pickers, "shot.png", "image/png", SHOT))),
      );
      expect(chips(drawn)).toEqual([expect.stringContaining("shot.png")]);
      await press(one(drawn, "send"));
      await settle(() => sent().length === 1);
      expect(sent()).toEqual([expect.objectContaining({ files: [expect.any(String)] })]);
    },
  );

  it("files a picker gives after the screen moved on go to the draft it was opened for", async () => {
    const { chat, drawn } = await onEngine();
    const { key: other } = await act(() =>
      chat.session.apply({
        type: "newTask",
        botId: chat.botId,
        label: "Backups",
      }),
    );
    await settle(() => chat.me.client.state.tasksByBot[chat.botId]!.some((t) => t.key === other));
    const task = (key: string) =>
      chat.me.client.state.tasksByBot[chat.botId]!.find((each) => each.key === key)!;
    const picked = deferred<Picked>();
    drawn.pickers.files = () => picked.promise;
    await act(async () => pick(drawn, "files"));
    await drawn.update({ task: task(other) });
    await act(async () =>
      picked.resolve(files(chosen(drawn.pickers, "a.txt", "text/plain", NOTES))),
    );
    expect(chips(drawn)).toEqual([]);
    await drawn.update({ task: task(chat.key) });
    expect(chips(drawn)).toEqual(["file: a.txt, 18 B"]);
  });
});

describe("files follow their draft", () => {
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

describe("files and the end of the app, on the engine", () => {
  const A = "engine-test|agent:otto:disk-space";
  /** A launch of the app over `storage`: its drafts, and the files kept with them in folder "f". */
  async function launch(
    storage: ReturnType<typeof memoryStorage>,
    device: "iPhone" | "iPad" = "iPhone",
  ) {
    const pickers = fakePickers();
    const drafts = createDrafts(storage);
    const attached = createAttached(
      new AttachmentStore({ newId: randomUUID, ...ENGINE_ATTACHMENTS }),
      pickers,
      { drafts, pickers, folder: "f", device },
    );
    await drafts.ready;
    return { drafts, attached, pickers };
  }
  /** The files the drafts item keeps, by draft. */
  const keptFiles = (storage: ReturnType<typeof memoryStorage>) =>
    (JSON.parse(storage.data.get(DRAFTS_KEY) ?? "{}") as { files?: unknown }).files;

  const pip = "engine-test|new:pip";
  const ada = "engine-test|new:ada";

  it("#8272: switching before storage answers keeps earlier fields with the bot's saved draft and out of Send", async () => {
    const storage = memoryStorage();
    const first = await launch(storage);
    first.drafts.set(ada, "Saved", null, ["Beds"]);
    const legacy = "engine-test|field:new:ada";
    first.attached.add(legacy, [chosen(first.pickers, "private.txt", "text/plain", NOTES)]);
    first.drafts.set(pip, "Earlier", null, ["Plan"]);
    const earlier = `engine-test|${first.drafts.moveNew(pip, ada)}`;
    first.attached.add(earlier, [chosen(first.pickers, "plan.txt", "text/plain", NOTES)]);
    await first.drafts.saveBeforePairing();

    const drafts = createDrafts(storage);
    const pickers = fakePickers();
    const attached = createAttached(new AttachmentStore({ newId: randomUUID }), pickers, {
      drafts,
      pickers,
      folder: "f",
      device: "iPhone",
    });
    drafts.set(pip, "Today", null, ["Walk"]);
    const field = `engine-test|${drafts.moveNew(pip, ada)}`;
    await drafts.ready;
    expect(attached.get(field)).toEqual([]);
    expect(drafts.get(field)).toBe("Today");
    expect(drafts.taskKeys(field)).toEqual(["Walk"]);
    const held = drafts.hold(field, drafts.get(field), "ada");
    held.linked(drafts.taskKeys(field), "Today");
    await attached.send(field, async (ids) => expect(ids).toEqual([]));
    held.went();
    drafts.closeNew(field);
    expect(drafts.get(ada)).toBe("Saved\n\nEarlier");
    expect(drafts.taskKeys(ada)).toEqual(["Beds", "Plan"]);
    expect(
      attached
        .get(ada)
        .map((chip) => chip.name)
        .sort(),
    ).toEqual(["plan.txt", "private.txt"]);
    expect(pickers.removed).toEqual([]);
  });

  it("#8272: switches before storage answers never push out the bot's saved draft", async () => {
    const storage = memoryStorage();
    const first = createDrafts(storage);
    first.set(ada, "Saved");
    for (let each = 2; each < MAX_DRAFTS; each++) first.set(`engine-test|task-${each}`, "Kept");
    await first.saveBeforePairing();

    const drafts = createDrafts(storage);
    for (const text of ["One", "Two"]) {
      drafts.set(pip, text);
      drafts.closeNew(`engine-test|${drafts.moveNew(pip, ada)}`);
    }
    await drafts.ready;
    expect(drafts.get(ada)).toBe("Saved\n\nOne\n\nTwo");
  });

  it("#8272: switching bots sends only the files chosen for this message and leaves a file-only draft alone", async () => {
    const storage = memoryStorage();
    const { drafts, attached, pickers } = await launch(storage);
    attached.add(ada, [chosen(pickers, "saved.txt", "text/plain", NOTES)]);
    const [saved] = attached.get(ada);
    drafts.set(pip, "Read the plan", null, ["Plan"]);
    attached.add(pip, [chosen(pickers, "plan.txt", "text/plain", NOTES)]);
    const [plan] = attached.get(pip);
    const field = `engine-test|${drafts.moveNew(pip, ada)}`;
    expect(attached.get(field)).toEqual([plan]);
    expect(attached.get(pip)).toEqual([]);
    expect(drafts.taskKeys(field)).toEqual(["Plan"]);
    await attached.send(field, async (ids) => expect(ids).toHaveLength(1));
    expect(pickers.reads).toEqual([plan!.uri]);
    expect(pickers.removed).toEqual([plan!.uri]);
    expect(attached.get(ada)).toEqual([saved]);
  });

  it("#8272: Back keeps both files even when their copies are temporary and the message is over the limit", async () => {
    const { drafts, attached, pickers } = await launch(memoryStorage());
    pickers.keep = () => {
      throw new DeviceFull();
    };
    attached.add(ada, [chosen(pickers, "saved.txt", "text/plain", NOTES)]);
    const field = `engine-test|${drafts.moveNew(pip, ada)}`;
    expect(attached.get(field)).toEqual([]);
    attached.add(field, [
      chosen(pickers, "large.txt", "text/plain", ENGINE_SEND_LIMITS.fileBytes + 1),
    ]);
    drafts.closeNew(field);
    const chips = attached.get(ada);
    expect(chips.map((chip) => chip.name)).toEqual(["saved.txt", "large.txt"]);
    const message = { taskKey: "", text: "", steer: false };
    expect(attachedView(chips, message, { ...ENGINE_SEND_LIMITS, files: 1 }).note).toBeTruthy();
    expect(attachedView(chips, message, ENGINE_SEND_LIMITS).sendReason).toBe(ATTACH_WORDS.tooLarge);
    expect(pickers.removed).toEqual([]);
  });

  for (const close of [true, false]) {
    it(`#8272: files added after a switch return with the saved draft on ${close ? "Back" : "restart with New task open"}`, async () => {
      const storage = memoryStorage();
      const { drafts, attached, pickers } = await launch(storage);
      drafts.set(ada, "Saved");
      attached.add(ada, [chosen(pickers, "saved.txt", "text/plain", NOTES)]);
      if (close) drafts.set(pip, "Read the plan");
      const field = `engine-test|${drafts.moveNew(pip, ada)}`;
      attached.add(field, [chosen(pickers, "plan.txt", "text/plain", NOTES)]);
      if (close) drafts.closeNew(field);
      await drafts.saveBeforePairing();
      const next = await launch(storage);
      expect(next.drafts.get(ada)).toBe(close ? "Saved\n\nRead the plan" : "Saved");
      expect(next.attached.get(ada).map((chip) => chip.name)).toEqual(["saved.txt", "plan.txt"]);
      expect(next.attached.get(field)).toEqual([]);
      expect(next.pickers.swept).toEqual([["f", ["1", "2"]]]);
      expect(pickers.removed).toEqual([]);
    });
  }

  it("#8272: a file-only switch leaves a send in progress with its own draft", async () => {
    const storage = memoryStorage();
    const { drafts, attached, pickers } = await launch(storage);
    attached.add(pip, [chosen(pickers, "sending.txt", "text/plain", NOTES)]);
    const [sending] = attached.get(pip);
    const accepted = deferred<void>();
    const sent = attached.send(pip, () => accepted.promise);
    attached.add(pip, [chosen(pickers, "next.txt", "text/plain", NOTES)]);
    const [next] = attached.get(pip);
    drafts.moveNew(pip, ada);
    await drafts.saveBeforePairing();
    const back = await launch(storage);
    expect(back.attached.get(pip).map((chip) => chip.name)).toEqual(["sending.txt"]);
    expect(back.attached.get(ada).map((chip) => chip.name)).toEqual(["next.txt"]);
    accepted.resolve();
    await sent;
    expect(pickers.removed).toEqual([sending!.uri]);
    expect(attached.get(ada)).toEqual([next]);
  });

  it("#6052: a file in the box is kept in the app's own folder with its draft and is back in the box after iOS ends the app; removed, it goes from both", async () => {
    const storage = memoryStorage();
    const first = await launch(storage);
    first.attached.add(A, [chosen(first.pickers, "shelf.png", "image/png", SHOT)]);
    // Out of the cache iOS may clear, into the app's own folder for this session's drafts.
    expect(first.pickers.moved).toEqual([["file:///cache/DocumentPicker/shelf.png", "f"]]);
    await until(() => keptFiles(storage) !== undefined);
    expect(keptFiles(storage)).toEqual({
      [A]: [["1", "shelf.png", "image/png", SHOT.length, expect.any(Number)]],
    });
    expect(storage.data.get(DRAFTS_KEY)).not.toMatch(/file:|cache|library/);
    const second = await launch(storage);
    expect(second.attached.get(A)).toMatchObject([
      {
        name: "shelf.png",
        mimeType: "image/png",
        bytes: SHOT.length,
        uri: "file:///library/Application Support/Drafts/f/1",
        error: null,
      },
    ]);
    // Only the copies a draft still holds stay in the folder.
    expect(second.pickers.swept).toEqual([["f", ["1"]]]);
    second.attached.remove(A, second.attached.get(A)[0]!.key);
    expect(second.pickers.removed).toEqual(["file:///library/Application Support/Drafts/f/1"]);
    await until(() => keptFiles(storage) === undefined);
    const third = await launch(storage);
    expect(third.attached.get(A)).toEqual([]);
    // The session forgotten, every copy kept for it goes.
    third.attached.forget();
    expect(third.pickers.swept.at(-1)).toEqual(["f", []]);
  });

  it("#6319: a waiting message's file the engine keeps goes ahead in the box by the engine's id, is back there after iOS ends the app, and goes again under that id with nothing read here", async () => {
    const storage = memoryStorage();
    const first = await launch(storage);
    first.attached.add(A, [chosen(first.pickers, "shelf.png", "image/png", SHOT)]);
    const plan = {
      id: "engine-file-1",
      fileName: "plan.png",
      mimeType: "image/png",
      sizeBytes: 12,
    };
    first.attached.putBack(A, [plan]);
    expect(first.attached.get(A).map((chip) => chip.name)).toEqual(["plan.png", "shelf.png"]);
    // Nothing of it is here to show.
    const view = attachedView(first.attached.get(A), { taskKey: A, text: "", steer: false }, null);
    expect(view.rows.map((row) => row.picture)).toEqual([false, true]);
    await until(
      () => (keptFiles(storage) as Record<string, unknown[]> | undefined)?.[A]?.length === 2,
    );
    expect(keptFiles(storage)).toEqual({
      [A]: [
        ["engine-file-1", "plan.png", "image/png", 12, expect.any(Number), 1],
        ["1", "shelf.png", "image/png", SHOT.length, expect.any(Number)],
      ],
    });
    const second = await launch(storage);
    expect(second.attached.get(A).map((chip) => [chip.name, chip.engine])).toEqual([
      ["plan.png", plan],
      ["shelf.png", undefined],
    ]);
    // Only the copy on the phone is looked for in its folder.
    expect(second.pickers.swept).toEqual([["f", ["1"]]]);
    second.attached.remove(A, second.attached.get(A)[1]!.key);
    const given = await second.attached.send(A, async (ids, engineFiles) => ({ ids, engineFiles }));
    expect(given).toEqual({ ids: ["engine-file-1"], engineFiles: [plan] });
    expect(second.pickers.reads).toEqual([]);
    expect(second.attached.get(A)).toEqual([]);
  });

  it("#8326: a failed draft write after the engine keeps a file leaves the phone's copy for the next launch", async () => {
    const storage = memoryStorage();
    const { attached, pickers } = await launch(storage);
    pickers.remove = (uri) => void pickers.unreadable.add(uri);
    attached.add(A, [chosen(pickers, "notes.txt", "text/plain", NOTES)]);
    await until(() => keptFiles(storage) !== undefined);
    await expect(
      attached.send(A, async ([id]) => {
        storage.set = async () => {
          throw new Error("Full");
        };
        const file = {
          id: "new",
          fileName: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: NOTES.length,
        };
        throw Object.assign(new Error("Refused"), { files: { missing: [], kept: [{ id, file }] } });
      }),
    ).rejects.toThrow("Refused");
    expect(attached.get(A)[0]?.engine?.id).toBe("new");
    const drafts = createDrafts(storage);
    const store = new AttachmentStore({ newId: randomUUID, ...ENGINE_ATTACHMENTS });
    const again = createAttached(store, pickers, {
      drafts,
      pickers,
      folder: "f",
      device: "iPhone",
    });
    await drafts.ready;
    const files = await again.send(A, async (ids) => store.get(ids));
    expect(files).toMatchObject([{ fileName: "notes.txt", content: toBase64(NOTES) }]);
  });

  it("#8326: the draft remembers missing files and the engine's new file id after a restart", async () => {
    const storage = memoryStorage();
    const { attached, pickers } = await launch(storage);
    const file = { fileName: "notes.txt", mimeType: "text/plain", sizeBytes: NOTES.length };
    attached.putBack(A, [
      { ...file, id: "old" },
      { ...file, id: "sent" },
    ]);
    attached.add(A, [chosen(pickers, file.fileName, file.mimeType, NOTES)]);
    await expect(
      attached.send(A, async ([old, sent, added]) => {
        throw Object.assign(new Error("Refused"), {
          files: {
            missing: [
              { id: old, why: "gone" },
              { id: sent, why: "sent" },
            ],
            kept: [{ id: added, file: { ...file, id: "new" } }],
          },
        });
      }),
    ).rejects.toThrow("Refused");
    await until(() => storage.data.get(DRAFTS_KEY)?.includes('"new"') === true);
    const again = await launch(storage);
    expect(again.pickers.swept).toEqual([["f", []]]);
    const view = attachedView(
      again.attached.get(A),
      { taskKey: A, text: "", steer: false },
      ENGINE_SEND_LIMITS,
    );
    expect(view.rows.map((row) => row.line)).toEqual([
      "Wasn't kept. Add it again.",
      "Already sent. Add it again to send it twice.",
      "18 B",
    ]);
    expect(await again.attached.send(A, async (ids) => ids)).toEqual(["new"]);
  });

  it("#6052: a message held with its files when iOS ends the app is back in the box with its words and files; once the engine has them, their copies go", async () => {
    const storage = memoryStorage();
    const { chat, drawn, mine } = await onEngine(
      {},
      {
        drafts: async (chat) => {
          const drafts = createDrafts(storage, chat.me.client.store);
          await drafts.ready;
          return drafts;
        },
        keep: true,
      },
    );
    await type(drawn, "Check the shelf");
    await choose(
      drawn,
      "photos",
      files(
        chosen(drawn.pickers, "shelf.png", "image/png", SHOT),
        chosen(drawn.pickers, "notes.txt", "text/plain", NOTES),
      ),
    );
    // The engine's answers wait: the words are not known to have gone.
    chat.held.hold();
    await press(one(drawn, "send"));
    await settle(() => drawn.pickers.reads.length === 2);
    await act(() => sleep(10));
    const key = mine();
    expect(JSON.parse(storage.data.get(DRAFTS_KEY)!)).toEqual({
      drafts: {},
      held: [[key, "Check the shelf"]],
      returned: [],
      files: {
        [key]: [
          ["1", "shelf.png", "image/png", SHOT.length, expect.any(Number)],
          ["2", "notes.txt", "text/plain", NOTES.length, expect.any(Number)],
        ],
      },
    });
    // iOS ends the app now: the next launch finds the words and the files in the box, and no line
    // says the files are gone.
    const again = await launch(memoryStorage({ [DRAFTS_KEY]: storage.data.get(DRAFTS_KEY)! }));
    expect(again.drafts.get(key)).toBe("Check the shelf");
    expect([again.drafts.returned(key), again.drafts.lostFiles(key)]).toEqual([true, false]);
    expect(again.attached.get(key).map((chip) => [chip.name, chip.uri])).toEqual([
      ["shelf.png", "file:///library/Application Support/Drafts/f/1"],
      ["notes.txt", "file:///library/Application Support/Drafts/f/2"],
    ]);
    // Had the app gone on, the engine takes them: their copies go, and the draft keeps none.
    await act(() => chat.held.release());
    await settle(() => drawn.pickers.removed.length === 2);
    expect(drawn.pickers.removed).toEqual([
      "file:///library/Application Support/Drafts/f/1",
      "file:///library/Application Support/Drafts/f/2",
    ]);
    await settle(() => keptFiles(storage) === undefined);
  });

  it("#6052: a file kept 30 days goes: its words stay, and its chip says to add it again, in the desktop's words, also after the next launch, until it is removed; it doesn't hold the message back", async () => {
    const day = 24 * 60 * 60_000;
    const storage = memoryStorage({
      [DRAFTS_KEY]: JSON.stringify({
        drafts: { [A]: "Check the shelf" },
        held: [],
        returned: [],
        files: {
          [A]: [
            ["1-1", "old.png", "image/png", 10, Date.now() - 31 * day],
            ["1-2", "new.png", "image/png", 10, Date.now() - 29 * day],
          ],
        },
      }),
    });
    const first = await launch(storage);
    expect(first.drafts.get(A)).toBe("Check the shelf");
    expect(first.attached.get(A).map((chip) => [chip.name, chip.gone ?? false])).toEqual([
      ["old.png", true],
      ["new.png", false],
    ]);
    // Its copy goes; the other stays.
    expect(first.pickers.swept).toEqual([["f", ["1-2"]]]);
    const view = attachedView(first.attached.get(A), { taskKey: A, text: "", steer: false }, null);
    expect(view.rows.map((row) => [row.line, row.refused])).toEqual([
      ["Wasn't kept. Add it again.", true],
      ["10 B", false],
    ]);
    expect(view.sendReason).toBeNull();
    await sleep(10);
    const second = await launch(storage);
    expect(second.attached.get(A).map((chip) => chip.gone ?? false)).toEqual([true, false]);
    second.attached.remove(A, second.attached.get(A)[0]!.key);
    await sleep(10);
    expect((await launch(storage)).attached.get(A).map((chip) => chip.name)).toEqual(["new.png"]);
  });

  it("#6052: a file whose copy can't be kept, as on a full phone, stays in the box for this launch, and its chip says at once that it won't be kept if Clawtrate closes", async () => {
    const storage = memoryStorage();
    const first = await launch(storage);
    first.pickers.keep = () => {
      throw new DeviceFull();
    };
    first.attached.add(A, [chosen(first.pickers, "shelf.png", "image/png", SHOT)]);
    const [chip] = first.attached.get(A);
    expect(chip).toMatchObject({ uri: "file:///cache/DocumentPicker/shelf.png", error: null });
    const view = attachedView(first.attached.get(A), { taskKey: A, text: "", steer: false }, null);
    expect(view.rows.map((row) => [row.line, row.refused])).toEqual([
      ["Won't be kept if Clawtrate closes. This iPhone is full.", false],
    ]);
    expect(view.sendReason).toBeNull();
    await sleep(10);
    expect(keptFiles(storage)).toBeUndefined();
    // On an iPad, it names the iPad.
    const pad = await launch(memoryStorage(), "iPad");
    pad.pickers.keep = first.pickers.keep;
    pad.attached.add(A, [chosen(pad.pickers, "shelf.png", "image/png", SHOT)]);
    expect(
      attachedView(pad.attached.get(A), { taskKey: A, text: "", steer: false }, null).rows[0]!.line,
    ).toBe("Won't be kept if Clawtrate closes. This iPad is full.");
  });

  /** What the phone stores while a message with `names` is on its way, those in `full` not kept. */
  async function endedSending(
    names: readonly string[],
    full: readonly string[],
    { text = "", own = null as string | null, later = null as string | null } = {},
  ) {
    const storage = memoryStorage();
    const { drafts, attached, pickers } = await launch(storage);
    const keep = pickers.keep;
    pickers.keep = (uri, folder) => {
      if (full.some((name) => uri.endsWith(name))) throw new DeviceFull();
      return keep(uri, folder);
    };
    if (own !== null) drafts.set(ada, own);
    if (text) drafts.set(pip, text);
    attached.add(
      pip,
      names.map((name) => chosen(pickers, name, "text/plain", NOTES)),
    );
    // Moved to a bot with a draft of its own, New task's field stays apart from it.
    const field = `engine-test|${drafts.moveNew(pip, ada)}`;
    expect(field === ada).toBe(own === null);
    drafts.hold(field, text, "ada", names.length);
    let onItsWay = false;
    void attached.send(field, () => {
      onItsWay = true;
      return new Promise(() => {});
    });
    await until(() => onItsWay);
    if (later) attached.add(field, [chosen(pickers, later, "text/plain", NOTES)]);
    await drafts.saveBeforePairing();
    return storage;
  }
  /** What the bot's box holds and says at the next start, and at the one after it. */
  async function nextStarts(storage: ReturnType<typeof memoryStorage>) {
    const said = [];
    for (let start = 0; start < 2; start += 1) {
      const { drafts, attached } = await launch(storage);
      said.push({
        text: drafts.get(ada),
        files: attached.get(ada).map((chip) => chip.name),
        lost: drafts.lostFiles(ada),
        returned: drafts.returned(ada),
      });
      await drafts.saveBeforePairing();
    }
    expect(said[1]).toEqual(said[0]);
    return said[0];
  }

  it("#8644: a file a full iPhone couldn't keep, sent without words as iOS ends the app, is said to be lost at the next start, also beside the bot's own draft", async () => {
    const lost = { files: [], lost: true, returned: false };
    expect(await nextStarts(await endedSending(["a.txt"], ["a.txt"]))).toEqual({
      ...lost,
      text: "",
    });
    expect(await nextStarts(await endedSending(["a.txt"], ["a.txt"], { own: "Saved" }))).toEqual({
      ...lost,
      text: "Saved",
    });
    // A file chosen after it went was never sent, and isn't said to have been.
    expect(await nextStarts(await endedSending(["a.txt"], ["a.txt"], { later: "b.txt" }))).toEqual({
      ...lost,
      text: "",
      files: ["b.txt"],
    });
  });

  it("#8644: with words, or beside a file that was kept, the lost file is said too, and what came back may already have been sent", async () => {
    const both = { lost: true, returned: true };
    expect(await nextStarts(await endedSending(["a.txt"], ["a.txt"], { text: "Look" }))).toEqual({
      ...both,
      text: "Look",
      files: [],
    });
    expect(await nextStarts(await endedSending(["a.txt", "b.txt"], ["a.txt"]))).toEqual({
      ...both,
      text: "",
      files: ["b.txt"],
    });
    // Every file kept, none is said to be lost.
    expect(await nextStarts(await endedSending(["a.txt"], []))).toEqual({
      lost: false,
      returned: true,
      text: "",
      files: ["a.txt"],
    });
  });

  it("#8644: files that wait in the box as words alone are sent aren't said to be lost with them", async () => {
    const storage = memoryStorage();
    const { drafts, attached, pickers } = await launch(storage);
    pickers.keep = () => {
      throw new DeviceFull();
    };
    attached.add(A, [chosen(pickers, "a.txt", "text/plain", NOTES)]);
    drafts.hold(A, "Only words");
    await drafts.saveBeforePairing();
    const again = await launch(storage);
    expect([again.drafts.get(A), again.drafts.lostFiles(A)]).toEqual(["Only words", false]);
  });

  it("#8644: the box of a full iPhone says so after Send was pressed with a file alone and iOS ended the app", async () => {
    const storage = memoryStorage();
    const keeping = async (chat: EngineChat, kept: ReturnType<typeof memoryStorage>) => {
      const drafts = createDrafts(kept, chat.me.client.store);
      await drafts.ready;
      return drafts;
    };
    const { chat, drawn, mine } = await onEngine(
      {},
      { drafts: (chat) => keeping(chat, storage), keep: true },
    );
    drawn.pickers.keep = () => {
      throw new DeviceFull();
    };
    await choose(drawn, "photos", files(chosen(drawn.pickers, "shelf.png", "image/png", SHOT)));
    chat.held.hold();
    await press(one(drawn, "send"));
    await settle(() => drawn.pickers.reads.length === 1);
    await act(() => sleep(10));
    const stored = storage.data.get(DRAFTS_KEY)!;
    const key = mine();
    await act(() => chat.held.release());

    const again = await onEngine(
      {},
      {
        drafts: (chat) => {
          const here = draftKey(chat.me.client.state.connection, chat.key);
          return keeping(chat, memoryStorage({ [DRAFTS_KEY]: stored.replaceAll(key, here) }));
        },
        keep: true,
      },
    );
    expect(texts(again.drawn, "composer-files-lost")).toEqual([
      "Files sent just before the app closed weren't kept. Look in the task before you add them again.",
    ]);
    // Nothing goes again by itself.
    expect(again.sent()).toEqual([]);
  });

  it("#6052: a file whose copy can't be kept for another reason than a full device says only that it won't be kept if Clawtrate closes", async () => {
    const { attached, pickers } = await launch(memoryStorage());
    pickers.keep = () => {
      throw new Error("The operation couldn't be completed.");
    };
    attached.add(A, [chosen(pickers, "shelf.png", "image/png", SHOT)]);
    const view = attachedView(attached.get(A), { taskKey: A, text: "", steer: false }, null);
    expect(view.rows.map((row) => [row.line, row.refused])).toEqual([
      ["Won't be kept if Clawtrate closes.", false],
    ]);
    expect(view.sendReason).toBeNull();
  });

  it("#6052: a kept file whose copy is gone at launch, for any other reason, says so on its chip as one kept 30 days does", async () => {
    const storage = memoryStorage({
      [DRAFTS_KEY]: JSON.stringify({
        drafts: { [A]: "Check the shelf" },
        held: [],
        returned: [],
        files: { [A]: [["1-1", "shelf.png", "image/png", 10, Date.now()]] },
      }),
    });
    const pickers = fakePickers();
    pickers.unreadable.add("file:///library/Application Support/Drafts/f/1-1");
    const drafts = createDrafts(storage);
    const attached = createAttached(new AttachmentStore({ newId: randomUUID }), pickers, {
      drafts,
      pickers,
      folder: "f",
      device: "iPhone",
    });
    await drafts.ready;
    await until(() => attached.get(A).length === 1);
    expect(attached.get(A)[0]).toMatchObject({ name: "shelf.png", gone: true });
    expect(
      attachedView(attached.get(A), { taskKey: A, text: "", steer: false }, null).rows[0]!.line,
    ).toBe("Wasn't kept. Add it again.");
  });

  it("#6052: above the box, the desktop's words name the files that weren't kept, and Send sends the message without them", async () => {
    const day = 24 * 60 * 60_000;
    const { drawn, kept } = await onEngine(
      {},
      {
        drafts: async (chat) => {
          const key = draftKey(chat.me.client.state.connection, chat.key);
          const drafts = createDrafts(
            memoryStorage({
              [DRAFTS_KEY]: JSON.stringify({
                drafts: { [key]: "Check the shelf" },
                held: [],
                returned: [],
                files: {
                  [key]: [
                    ["1-1", "image.png", "image/png", 10, Date.now() - 31 * day],
                    ["1-2", "notes.txt", "text/plain", 10, Date.now() - 31 * day],
                  ],
                },
              }),
            }),
          );
          await drafts.ready;
          return drafts;
        },
        keep: true,
      },
    );
    await settle(() => all(drawn, "composer-files-gone").length === 1);
    expect(texts(drawn, "composer-files-gone")).toEqual([
      "image.png and notes.txt weren't kept. Add them again, or send without them.",
    ]);
    await press(one(drawn, "send"));
    await settle(() => kept().length === 1);
    expect(kept()).toEqual([["Check the shelf", []]]);
    expect(all(drawn, "composer-files-gone")).toHaveLength(0);
    // One file, and more than two, as the desktop says them.
    expect(notKeptNote(["image.png"])).toBe(
      "image.png wasn't kept. Add it again, or send without it.",
    );
    expect(notKeptNote(["a.png", "b.png", "c.png"])).toBe(
      "3 files weren't kept. Add them again, or send without them.",
    );
  });

  it("#6052: files beside words typed for a secret live only while the app runs, as those words do (#6045)", async () => {
    const storage = memoryStorage();
    const first = await launch(storage);
    first.drafts.set(A, "hunter2", undefined, undefined, { answer: "question-1", secret: true });
    first.attached.add(A, [chosen(first.pickers, "shelf.png", "image/png", SHOT)]);
    await sleep(10);
    expect(storage.data.get(DRAFTS_KEY) ?? "").not.toMatch(/hunter2|shelf/);
    expect(keptFiles(storage)).toBeUndefined();
    const second = await launch(storage);
    expect(second.attached.get(A)).toEqual([]);
    // Kept by nothing, its copy goes.
    expect(second.pickers.swept).toEqual([["f", []]]);
  });

  it("words iOS ended the app on come back saying their files weren't kept; files alone say so too; the line stays until the field is emptied or a message is sent", async () => {
    let A = "";
    let B = "";
    let again!: Drafts;
    const { drawn } = await onEngine(
      {},
      {
        drafts: async (chat) => {
          const { connection } = chat.me.client.state;
          A = draftKey(connection, chat.key);
          B = draftKey(connection, "backups");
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
          expect([drafts.get(B), drafts.returned(B), drafts.lostFiles(B)]).toEqual([
            "",
            false,
            true,
          ]);
          // Kept over another launch until it is seen.
          await sleep(10);
          again = createDrafts(storage);
          await again.ready;
          expect([again.lostFiles(A), again.lostFiles(B)]).toEqual([true, true]);
          return again;
        },
      },
    );
    // Drawn under the field, with the words' own line.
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
  });

  it("#8488: a draft of files or quotes alone has its Draft row, named by what is in it, also after a restart", async () => {
    const storage = memoryStorage();
    const { drafts, attached, pickers } = await launch(storage);
    const engineId = A.slice(0, A.indexOf("|"));
    const row = (of = drafts) => of.list(engineId).get(A.slice(engineId.length + 1));
    let told = 0;
    drafts.subscribe(() => (told += 1));
    attached.add(A, [chosen(pickers, "leak.jpg", "image/jpeg", SHOT)]);
    expect(row()).toEqual({ text: "leak.jpg", at: expect.any(Number) });
    expect(row()!.at).toBeGreaterThan(0);
    expect(told).toBeGreaterThan(0);
    attached.add(A, [chosen(pickers, "notes.txt", "text/plain", NOTES)]);
    expect(row()!.text).toBe("2 files");
    drafts.set(A, "The leak");
    expect(row()!.text).toBe("The leak");
    drafts.set(A, "");
    await drafts.saveBeforePairing();
    const again = await launch(storage);
    expect(row(again.drafts)!.text).toBe("2 files");
    for (const { key } of attached.get(A)) attached.remove(A, key);
    expect(row()).toBeUndefined();

    const place = { gatewayId: engineId, taskKey: "agent:otto:backups" };
    const quote = { title: "Disk space", text: "Got it", comment: "", where: null, cut: false };
    const before = told;
    addQuote(place, quote);
    expect(drafts.list(engineId).get(place.taskKey)?.text).toBe("Quote");
    addQuote(place, { ...quote, text: "it" });
    expect(drafts.list(engineId).get(place.taskKey)?.text).toBe("2 quotes");
    expect(told).toBeGreaterThan(before);
    dropQuotes(place.gatewayId, place.taskKey);
    expect(drafts.list(engineId).size).toBe(0);
  });

  it("#8488: files alone that were on their way when iOS ended the app are back, with the line that they may have gone", async () => {
    const storage = memoryStorage();
    const first = await launch(storage);
    first.attached.add(A, [chosen(first.pickers, "leak.jpg", "image/jpeg", SHOT)]);
    first.drafts.hold(A, "", undefined, 0);
    void first.attached.send(A, () => new Promise(() => {}));
    await first.drafts.saveBeforePairing();
    const again = await launch(storage);
    expect(again.attached.get(A).map((chip) => chip.name)).toEqual(["leak.jpg"]);
    expect(again.drafts.returned(A)).toBe(true);
    again.attached.remove(A, again.attached.get(A)[0]!.key);
    expect(again.drafts.returned(A)).toBe(false);
  });

  it("#8488: the chat still says why a message came back after it was left and after a restart, until it is changed", async () => {
    const storage = memoryStorage();
    const { drawn, mine } = await onEngine(
      {},
      {
        drafts: async (chat) => {
          const drafts = createDrafts(storage, chat.me.client.store);
          await drafts.ready;
          return drafts;
        },
        keep: true,
        refuse: (command) =>
          command.type === "sendMessage" ? new Error("leak.jpg stopped part way.") : null,
      },
    );
    const said = ["Couldn't send this message.leak.jpg stopped part way."];
    const fails = async () => {
      await press(one(drawn, "send"));
      await settle(() => all(drawn, "composer-notice").length === 1);
      expect(texts(drawn, "composer-notice")).toEqual(said);
    };
    await choose(drawn, "photos", files(chosen(drawn.pickers, "leak.jpg", "image/jpeg", SHOT)));
    await fails();
    await drawn.update({ newTask: true });
    expect(all(drawn, "composer-notice")).toHaveLength(0);
    await drawn.update({});
    expect(texts(drawn, "composer-notice")).toEqual(said);
    await drawn.drafts.saveBeforePairing();
    const again = await launch(memoryStorage({ [DRAFTS_KEY]: storage.data.get(DRAFTS_KEY)! }));
    expect(again.drafts.notice(mine())).toEqual({
      title: "Couldn't send this message.",
      reason: "leak.jpg stopped part way.",
    });
    await type(drawn, "The leak");
    expect(all(drawn, "composer-notice")).toHaveLength(0);
    await fails();
    await press(one(drawn, "attached-remove"));
    expect(all(drawn, "composer-notice")).toHaveLength(0);
    await fails();
    await press(one(drawn, "notice-dismiss"));
    expect(all(drawn, "composer-notice")).toHaveLength(0);
    expect(drawn.drafts.notice(mine())).toBeNull();
  });

  it("#8488: that line goes with a passage taken out of the message, and with a file added while the drafts are still read", async () => {
    const { drawn, mine } = await onEngine();
    const [gatewayId, ...rest] = mine().split("|");
    const place = { gatewayId: gatewayId!, taskKey: rest.join("|") };
    const quote = { title: "Disk space", text: "Got it", where: null, cut: false };
    const failed = { title: "Couldn't send this message.", reason: "The connection was lost." };
    await act(async () => {
      addQuote(place, quote);
      drawn.drafts.setNotice(mine(), failed);
    });
    expect(all(drawn, "composer-notice")).toHaveLength(1);
    await press(one(drawn, "composer-quote-remove"));
    expect(all(drawn, "composer-notice")).toHaveLength(0);

    const storage = memoryStorage();
    const first = await launch(storage);
    first.drafts.set(A, "The leak");
    first.drafts.setNotice(A, failed);
    await first.drafts.saveBeforePairing();
    const kept = createDrafts(storage);
    await kept.ready;
    expect(kept.notice(A)).toEqual(failed);
    const early = createDrafts(storage);
    early.setNotice(A, null);
    await early.ready;
    expect(early.notice(A)).toBeNull();
  });

  it("#8488: an empty file is 0 B, as on the Mac", async () => {
    const { attached, pickers } = await launch(memoryStorage());
    attached.add(A, [chosen(pickers, "empty.txt", "text/plain", 0)]);
    const message = { taskKey: A, text: "", steer: false };
    expect(attachedView(attached.get(A), message, null).rows[0]!.line).toBe(attachedSize(0));
    expect(attachedSize(0)).toBe("0 B");
  });
});

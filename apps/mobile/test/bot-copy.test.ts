// Duplicate, Share and Import a bot on iPhone, rendered over a real engine in this process
// (fixtures/engine-chat.ts) whose bots are Otto and Pip: a held bot's Duplicate… and Share…, and
// a chosen bot file's review before Add Bot. Every name and text is invented.

import "./row-gestures.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  JOB_TOO_LONG,
  readBotFile,
  sha256Hex,
  utf8Bytes,
  writeBotFile,
  type Bot,
  type BotFile,
} from "@clawtrate/core";
import { createElement, Fragment, useState, type ComponentProps } from "react";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { waitForScreen as settle } from "./fixtures/render.ts";
import { heldMenu } from "./fixtures/held-menu.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bot, stamp } from "../../../packages/engine-client/test/engine.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { createArrangements } from "../src/arrangements.ts";
import { DuplicateSheet, ImportSheet } from "../src/components/BotCopy.tsx";
import { VerticalBarHost } from "../src/components/VerticalBar.tsx";
import type { WindowShape } from "../src/presentation/panes.ts";
import type { Pickers } from "../src/host/pickers.ts";
import type { ShareFile, Viewer } from "../src/host/share.ts";
import { homeWork } from "../src/lists.ts";
import { Home } from "../src/screens/Home.tsx";
import { themeFor } from "../src/theme/index.ts";
import { drawOver, engineChat, type EngineChat } from "./fixtures/engine-chat.ts";

type Sheet = {
  options: { title?: string; options: string[]; cancelButtonIndex?: number };
  choose: (index: number) => void;
};
const native = vi.hoisted(() => ({
  sheets: [] as Sheet[],
  alert: vi.fn<(title: string, line?: string, choices?: { onPress?: () => void }[]) => void>(),
  /** Each picture drawn again: what it was, and its side in pixels. */
  drawn: [] as Array<{ href: string; px: number }>,
  /** The base64 PNG a drawing `px` pixels a side gives. */
  png: (_px: number): string => "",
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  class Value {
    value: number;
    constructor(value: number) {
      this.value = value;
    }
    setValue(to: number) {
      this.value = to;
    }
    interpolate(config: object) {
      return config;
    }
  }
  return {
    FlatList: (await import("./flat-list-native.ts")).FlatList,
    View: "View",
    Text: "Text",
    Image: "Image",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    RefreshControl: "RefreshControl",
    Modal: "Modal",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
    Animated: {
      View: "Animated.View",
      Value,
      spring: (value: Value, config: { toValue: number }) => ({
        start: () => void (value.value = config.toValue),
      }),
    },
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => {},
    },
    Alert: { alert: native.alert },
    StyleSheet: { hairlineWidth: 0.5 },
    AccessibilityInfo: {
      announceForAccessibilityWithOptions: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  SafeAreaListener: "SafeAreaListener",
  SafeAreaView: "SafeAreaView",
}));
vi.mock("@legendapp/list/keyboard", async () =>
  (await import("./legend-list-native.ts")).legendListKeyboard(),
);
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
// A picture loads at once, and its drawing is native.png at the side asked for, at the scale of 3,
// in lines of 76 characters, as iOS gives it. With no side asked for, iOS draws at the size the
// view was last drawn on screen: one out of sight never was, and gives nothing.
vi.mock("react-native-svg", async () => {
  const { createElement, forwardRef, useEffect, useImperativeHandle } = await import("react");
  const px = (points: number) => Math.round(points * 3);
  return {
    default: forwardRef<unknown, object>((props, ref) => {
      useImperativeHandle(ref, () => ({
        toDataURL: (done: (base64?: string) => void, size?: { width: number }) =>
          done(size && native.png(px(size.width)).replace(/.{76}/g, "$&\n")),
      }));
      return createElement("Svg", props);
    }),
    Image: (props: { href: string; width: number; onLoad: () => void }) => {
      useEffect(() => {
        native.drawn.push({ href: props.href, px: px(props.width) });
        props.onLoad();
      }, []);
      return createElement("SvgImage", props);
    },
    Circle: "Circle",
    Path: "Path",
  };
});
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
vi.mock("../src/host/index.ts", () => ({
  APP_VERSION: "9.9.9",
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

beforeEach(() => {
  native.sheets = [];
  native.drawn = [];
  shared = [];
});

function settings() {
  const data = new Map<string, string>();
  return {
    get: (key: string) => data.get(key) ?? null,
    set: (k: string, v: string) => void data.set(k, v),
  };
}

const all = (renderer: ReactTestRenderer, id: string) =>
  renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (renderer: ReactTestRenderer, id: string) => {
  const found = all(renderer, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const type = (node: ReactTestInstance, text: string) =>
  act(async () => node.props.onChangeText(text));

/** Home with the Duplicate sheet the app holds for it. */
function Duplicating(props: ComponentProps<typeof Home>) {
  const [copying, setCopying] = useState<Bot | null>(null);
  return createElement(
    Fragment,
    null,
    createElement(Home, { ...props, onDuplicate: setCopying }),
    copying &&
      createElement(DuplicateSheet, {
        state: props.state,
        bot: copying,
        onClose: (copy) => {
          setCopying(null);
          if (copy !== null) props.onOpenBot(copy);
        },
      }),
  );
}

/**
 * Otto and Pip on an engine, Home drawn over it; `extra` goes into the runtime, and `shown.active`
 * is read at each draw.
 */
async function home(extra: object = {}, shown = { active: true }) {
  const chat = await engineChat([]);
  const pip = await bot(chat.me, "Pip", "Plans the week.");
  await settle(() => chat.me.client.state.bots.some((each) => each.id === pip));
  const opened: string[] = [];
  const runtime = chat.runtime({
    arrangements: createArrangements(settings()),
    redactExcerpt: (text: string) => text,
    ...extra,
  } as never);
  const renderer = await drawOver(
    chat,
    (state) =>
      createElement(Duplicating, {
        state,
        seen: {},
        selectedKey: null,
        work: {
          ...homeWork(state, {}, runtime.drafts.list(state.connection.gatewayId!)),
          allTasks: false,
          open: vi.fn(),
          start: vi.fn(),
          toggle: vi.fn(),
        },
        now: Date.now(),
        kept: null,
        active: shown.active,
        onOpenBot: (botId: string) => void opened.push(botId),
        onOpenChat: () => {},
        onDuplicate: () => {},
        onNewBot: () => {},
        onProfile: () => {},
        onNewTask: () => {},
        onSettings: () => {},
        onSearch: () => {},
      }),
    { runtime },
  );
  return { chat, renderer, opened };
}
/** Home drawn again, as a change to core's state would. */
const redraw = (chat: EngineChat) =>
  act(async () => chat.me.client.store.set({ ...chat.me.client.store.get() }));

/** Hold Otto's row and choose `word` on the sheet it opens. */
async function choose(renderer: ReactTestRenderer, word: string) {
  await heldMenu(one(renderer, "bot-otto"))!.choose(word);
}

/** Share… on Otto, and its sheet once it shows what the file holds. */
async function shareSheet(renderer: ReactTestRenderer) {
  await choose(renderer, "Share…");
  await settle(() =>
    all(renderer, "share-bot-send").some((each) => !each.props.accessibilityState.disabled),
  );
}

/** Share…, then the sheet's Share. */
async function share(renderer: ReactTestRenderer) {
  await shareSheet(renderer);
  await press(one(renderer, "share-bot-send"));
}

const named = (chat: EngineChat, name: string) =>
  chat.me.client.state.bots.find((each) => each.name === name);

/** A PNG that says it is this large, with nothing drawn in it, and `more` bytes after. */
function png(width: number, height = width, more = 0) {
  const bytes = Buffer.alloc(33 + more);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}
const urlOf = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;

/** Otto's picture, put in its folder as a bot brought over keeps its own; its URL. */
async function onDisk(chat: EngineChat, bytes: Buffer) {
  await chat.me.apply({
    type: "setBotPicture",
    botId: chat.botId,
    avatar: urlOf(png(128)),
    expected: null,
    stamp: stamp(chat.me.client),
  });
  writeFileSync(join(chat.home, "bots", chat.botId, "picture.png"), bytes);
  return urlOf(bytes);
}

/** The files Share… handed to the share sheet. */
let shared: Uint8Array[] = [];
const sharing: ShareFile = async (_name, bytes) => {
  shared.push(bytes);
  return "shared";
};
/** The next file Share… hands over, read. */
async function fileShared() {
  await settle(() => shared.length > 0);
  const read = readBotFile(shared.shift()!);
  if (!read.ok) throw new Error(read.reason);
  return read.file;
}
/** The picture in the next file Share… hands over. */
const pictureShared = async () => (await fileShared()).picture;

describe("a bot copied, shared and added from a file on iPhone", () => {
  it("F-048: on iPhone, Duplicate… asks only for the copy's name, keeps a refused name with the engine's reason under it, and opens the copy it makes", async () => {
    const { chat, renderer, opened } = await home();
    await choose(renderer, "Duplicate…");
    expect(textOf(one(renderer, "duplicate"))).toContain("Duplicate Otto");
    const field = one(renderer, "duplicate-name");
    expect(field.props.value).toBe("Otto copy");
    // Duplicate is the sheet's one filled button, and the title sits whole between the two.
    const fill = (id: string) =>
      one(renderer, id).props.style({ pressed: false })[0].backgroundColor;
    expect(fill("duplicate-send")).toBe(themeFor("light").c["bg-inverse"]);
    expect(fill("duplicate-cancel")).toBe("transparent");
    const title = header(renderer);
    expect(title.props.numberOfLines).toBeUndefined();
    expect(title.props.style).toContainEqual({ flex: 1, textAlign: "center" });
    expect(rowOf(title).findAll((node) => node.props.testID === "duplicate-send")).not.toEqual([]);

    await type(field, "Pip");
    await press(one(renderer, "duplicate-send"));
    await settle(() => all(renderer, "duplicate-error").length > 0);
    expect(textOf(one(renderer, "duplicate-error"))).toBe("Another bot is already called Pip.");
    expect(one(renderer, "duplicate-name").props.value).toBe("Pip");
    expect(one(renderer, "duplicate-send").props.accessibilityState).toMatchObject({
      disabled: true,
    });
    expect(chat.me.client.state.bots.filter((each) => each.name === "Pip")).toHaveLength(1);

    await type(one(renderer, "duplicate-name"), "Otto two");
    expect(all(renderer, "duplicate-error")).toHaveLength(0);
    await press(one(renderer, "duplicate-send"));
    await settle(() => opened.length > 0);
    const copy = named(chat, "Otto two");
    expect(copy).toBeDefined();
    expect(opened).toEqual([copy!.id]);
    expect(all(renderer, "duplicate")).toHaveLength(0);
  });

  it("#9464: on iPhone, a second Duplicate offers a name no bot has, and makes the copy with it", async () => {
    const { chat, renderer, opened } = await home();
    await bot(chat.me, "Otto copy", "Looks after the house.");
    await settle(() => named(chat, "Otto copy") !== undefined);
    await choose(renderer, "Duplicate…");
    expect(one(renderer, "duplicate-name").props.value).toBe("Otto copy 2");
    await press(one(renderer, "duplicate-send"));
    await settle(() => opened.length > 0);
    expect(opened).toEqual([named(chat, "Otto copy 2")!.id]);
  });

  it("on iPhone, Duplicate of a bot that asks, where its agent can't yet, says why and makes nothing", async () => {
    const chat = await engineChat([]);
    const drawn = (permissions: "ask" | "full") =>
      drawOver(chat, (state) => {
        const cant = state.accounts.accounts.map((each) => ({
          ...each,
          asksNotYet: true as const,
        }));
        const bot = { ...chat.bot(), permissions };
        const bots = state.bots.map((each) => (each.id === bot.id ? bot : each));
        return createElement(DuplicateSheet, {
          state: { ...state, bots, accounts: { ...state.accounts, accounts: cant } },
          bot,
          onClose: () => {},
        });
      });
    const asks = await drawn("ask");
    expect(textOf(one(asks, "duplicate-error"))).toContain(
      "on Windows yet. Choose another agent, or give Otto full access.",
    );
    expect(one(asks, "duplicate-send").props.accessibilityState).toMatchObject({ disabled: true });
    expect(all(await drawn("full"), "duplicate-error")).toHaveLength(0);
  });

  it("F-049: on iPhone, Share… hands Otto's Clawtrate file, without its instruction files, to the share sheet", async () => {
    const shared: Array<{ name: string; bytes: Uint8Array }> = [];
    const shareFile = vi.fn<ShareFile>(async (name, bytes) => {
      shared.push({ name, bytes });
      return "shared";
    });
    const { renderer } = await home({ shareFile });
    await share(renderer);
    await settle(() => shared.length > 0);
    expect(shared[0]!.name).toBe("otto.clawtrate-bot.json");
    const read = readBotFile(shared[0]!.bytes);
    if (!read.ok) throw new Error(read.reason);
    expect(read.file).toMatchObject({
      name: "Otto",
      writtenBy: "Clawtrate 9.9.9",
      instructions: {},
    });
  });

  it("F-049: on iPhone, a Share… still writing its file when Settings covers Home presents no sheet over Settings", async () => {
    const viewers: Viewer[] = [];
    const shareFile = vi.fn<ShareFile>(async (_name, _bytes, viewer) => {
      viewers.push(viewer);
      return "dismissed";
    });
    const shown = { active: true };
    const { chat, renderer } = await home({ shareFile }, shown);
    await share(renderer);
    await settle(() => viewers.length === 1);
    expect(viewers[0]!.gone()).toBe(false);
    shown.active = false;
    await redraw(chat);
    expect(viewers[0]!.gone()).toBe(true);
    expect(all(renderer, "share-bot")).toHaveLength(0);
    shown.active = true;
    await redraw(chat);
    await share(renderer);
    await settle(() => viewers.length === 2);
    expect(viewers[1]!.gone()).toBe(false);
  });

  it("F-049: on iPhone, Share… first shows Otto's name, model and whole job, and hands on exactly that: the job left out with its switch off, and a longer Personality never, which the sheet says", async () => {
    const { chat, renderer } = await home({ shareFile: sharing });
    await shareSheet(renderer);
    expect(textOf(one(renderer, "share-bot-title"))).toBe("Share Otto");
    expect(textOf(one(renderer, "share-bot-name"))).toBe("Otto");
    expect(textOf(one(renderer, "share-bot-model"))).toBe("Codex picks");
    expect(textOf(one(renderer, "share-bot-job-text"))).toBe("Helps with the garden.");
    expect(one(renderer, "share-bot-job").props.isOn).toBe(true);
    expect(all(renderer, "share-bot-personality")).toHaveLength(0);
    await press(one(renderer, "share-bot-send"));
    expect(await fileShared()).toMatchObject({ name: "Otto", job: "Helps with the garden." });
    // Sent, the sheet has nothing more to do.
    expect(all(renderer, "share-bot")).toHaveLength(0);

    await shareSheet(renderer);
    await act(async () => one(renderer, "share-bot-job").props.onIsOnChange(false));
    expect(all(renderer, "share-bot-job-text")).toHaveLength(0);
    await press(one(renderer, "share-bot-send"));
    expect((await fileShared()).job).toBeNull();

    const soul = "Helps with the garden.\n\nThe spare key is under the marigolds.\n";
    const now = await chat.me.apply({ type: "readBotExport", botId: chat.botId });
    const before = now.files["SOUL.md"];
    if (before.state !== "present") throw new Error(before.state);
    await chat.me.apply({
      type: "writeBotInstruction",
      botId: chat.botId,
      name: "SOUL.md",
      content: soul,
      expectedHash: sha256Hex(utf8Bytes(before.text)),
      stamp: stamp(chat.me.client),
    });
    await shareSheet(renderer);
    expect(textOf(one(renderer, "share-bot-personality"))).toBe("Personality isn't included.");
    expect(all(renderer, "share-bot-job")).toHaveLength(0);
    await press(one(renderer, "share-bot-send"));
    await settle(() => shared.length > 0);
    const text = new TextDecoder().decode(shared[0]);
    expect(text).not.toContain("garden");
    expect(text).not.toContain("marigolds");
    expect((await fileShared()).job).toBeNull();
  });

  it("#1458: on iPhone, Share… writes Otto's photo drawn again at most 128 pixels a side, with none of what the camera wrote into it", async () => {
    const { chat, renderer } = await home({ shareFile: sharing });
    const photo = await onDisk(
      chat,
      Buffer.concat([png(600, 400), Buffer.from("Exif camera place")]),
    );
    native.png = (px) => png(px, px, 200).toString("base64");
    await share(renderer);
    // 42 points at the scale of 3: iOS draws out of sight in whole points.
    expect(await pictureShared()).toBe(urlOf(png(126, 126, 200)));
    expect(native.drawn).toEqual([{ href: photo, px: 126 }]);
  });

  it("#1458: on iPhone, Share… takes a picture larger than a file holds, drawn again small enough to fit", async () => {
    const { chat, renderer } = await home({ shareFile: sharing });
    const large = await onDisk(chat, Buffer.concat([png(600, 400), Buffer.alloc(40_000)]));
    // At the largest side it is still too large for a file, as a photo's PNG can be.
    native.png = (px) => png(px, px, px === 126 ? 30_000 : 0).toString("base64");
    await share(renderer);
    expect(await pictureShared()).toBe(urlOf(png(96)));
    expect(native.drawn).toEqual([
      { href: large, px: 126 },
      { href: large, px: 96 },
    ]);
  });

  it("#1458: on iPhone, Share… writes no picture for a bot with none, or with one too large to draw, and draws nothing", async () => {
    const { chat, renderer } = await home({ shareFile: sharing });
    await share(renderer);
    expect(await pictureShared()).toBeNull();
    await onDisk(chat, png(60_000, 60_000));
    await share(renderer);
    expect(await pictureShared()).toBeNull();
    expect(native.drawn).toEqual([]);
  });

  it("F-048: on iPhone, a name another device took after Duplicate was pressed is refused under the field, and Duplicate waits for a new name", async () => {
    const chat = await engineChat([]);
    // The sheet holds the list from before Ivy was made elsewhere.
    const before = chat.me.client.state;
    const ivy = await bot(chat.me, "Ivy", "Waters the ferns.");
    await settle(() => chat.me.client.state.bots.some((each) => each.id === ivy));
    const renderer = await drawOver(chat, () =>
      createElement(DuplicateSheet, { state: before, bot: chat.bot(), onClose: () => {} }),
    );
    await type(one(renderer, "duplicate-name"), "Ivy");
    await press(one(renderer, "duplicate-send"));
    await settle(() => all(renderer, "duplicate-error").length > 0);
    expect(textOf(one(renderer, "duplicate-error"))).toBe("Another bot is already called Ivy.");
    expect(one(renderer, "duplicate-name").props.value).toBe("Ivy");
    expect(one(renderer, "duplicate-send").props.accessibilityState).toMatchObject({
      disabled: true,
    });
  });
});

it("#3321: a copy made after the Duo folds opens through the onClose of the sheet's latest draw", async () => {
  const chat = await engineChat([]);
  const base = chat.runtime();
  let answer = () => {};
  const answered = new Promise<void>((done) => (answer = done));
  const runtime = chat.runtime({
    send: async (command) => {
      if (command.type === "duplicateBot") await answered;
      return base.send(command);
    },
  });
  const opened: string[] = [];
  let posture = "open";
  const renderer = await drawOver(
    chat,
    (state) => {
      const drawnIn = posture;
      return createElement(DuplicateSheet, {
        state,
        bot: chat.bot(),
        onClose: (copy) => void opened.push(`${drawnIn} ${copy}`),
      });
    },
    { runtime },
  );
  await press(one(renderer, "duplicate-send"));
  posture = "folded";
  await redraw(chat);
  await act(async () => answer());
  await settle(() => opened.length > 0);
  expect(opened).toEqual([`folded ${named(chat, "Otto copy")!.id}`]);
});

const WREN: BotFile = {
  writtenBy: "Clawtrate 1.0.0",
  name: "Wren",
  label: "Gardener",
  picture: null,
  model: "codex/gpt-z",
  effort: "high",
  job: "Keeps the garden.",
  instructions: { "AGENTS.md": "Water the beans first.\n" },
};

/** The sheet's title: the duplicate sheet's own, apart from Home's headings under it. */
const header = (renderer: ReactTestRenderer) =>
  one(renderer, "duplicate").find(
    (node) => String(node.type) === "Text" && node.props.accessibilityRole === "header",
  );
/** The row a node is drawn in: its nearest parent laid out as a row. */
function rowOf(node: ReactTestInstance): ReactTestInstance {
  let at = node.parent;
  while (at && [at.props.style].flat().every((each) => each?.flexDirection !== "row"))
    at = at.parent;
  if (!at) throw new Error("not in a row");
  return at;
}

it("F-048: on the folded Duo, Duplicate's title takes its own row under Cancel and Duplicate, whole, clear of the clock", async () => {
  const chat = await engineChat([]);
  // Folded, the clock and the connection mark take a column on the right.
  const shape: WindowShape = {
    width: 466,
    height: 678,
    hasHinge: true,
    sizeClass: "compact",
    verticalBarEdge: "right",
    nativeBar: true,
    safeArea: { left: 8, right: 84, top: 0, bottom: 8 },
    regions: [],
  };
  const renderer = await drawOver(chat, (state) =>
    createElement(
      VerticalBarHost.Provider,
      { value: { shape, BarView: () => null } },
      createElement(DuplicateSheet, { state, bot: chat.bot(), onClose: () => {} }),
    ),
  );
  const title = header(renderer);
  expect(textOf(title)).toBe("Duplicate Otto");
  expect(title.props.numberOfLines).toBeUndefined();
  expect(rowOf(one(renderer, "duplicate-send")).findAll((node) => node === title)).toEqual([]);
});

describe("a Clawtrate bot file added on iPhone", () => {
  it("F-265: on iPhone, a chosen bot file shows its name, who wrote it, what it's for and rows that unfold to what will be made, and nothing is made until Add Bot", async () => {
    const chat = await engineChat([]);
    const bytes = writeBotFile(WREN);
    const removed: string[] = [];
    const uri = "file:///cache/DocumentPicker/wren.clawtrate-bot.json";
    const pickers = {
      files: async () => ({
        status: "picked",
        files: [
          {
            uri,
            name: "wren.clawtrate-bot.json",
            mimeType: "application/json",
            bytes: bytes.length,
          },
        ],
      }),
      read: async () => Buffer.from(bytes).toString("base64"),
      remove: (each: string) => void removed.push(each),
    } as unknown as Pickers;
    const closed: Array<string | null> = [];
    const renderer = await drawOver(
      chat,
      (state) => createElement(ImportSheet, { state, onClose: (open) => void closed.push(open) }),
      { runtime: chat.runtime({ pickers } as never) },
    );
    const before = chat.me.client.state.bots.length;
    // Before a file, Add Bot holds its place in the header, not offered, so the title stays centred.
    expect(textOf(one(renderer, "import-send"))).toBe("Add Bot");
    expect(one(renderer, "import-send").props.accessibilityState).toMatchObject({ disabled: true });
    expect(textOf(one(renderer, "import-cancel"))).toBe("Cancel");
    const creates = chat.sent("bot.create").length;
    await press(one(renderer, "import-choose"));
    await settle(() => all(renderer, "import-name").length > 0);
    // The picker's copy goes once the bytes are read.
    expect(removed).toEqual([uri]);
    expect(textOf(one(renderer, "import"))).toContain("Add Wren?");
    expect(one(renderer, "import-name").props.value).toBe("Wren");
    expect(one(renderer, "import-job").props.value).toBe("Keeps the garden.");
    expect(textOf(one(renderer, "import-line"))).toBe(
      "Label: Gardener · wren.clawtrate-bot.json. The file says it was written by Clawtrate 1.0.0.",
    );
    // Each row unfolds in place to exactly what it holds.
    expect(all(renderer, "import-file-AGENTS.md-line")).toHaveLength(0);
    await press(one(renderer, "import-file-AGENTS.md-toggle"));
    expect(textOf(one(renderer, "import-file-AGENTS.md-line"))).toBe("Water the beans first.\n");
    await settle(() => !textOf(one(renderer, "import-settings")).includes("Reading"));
    await press(one(renderer, "import-settings-toggle"));
    expect(all(renderer, "import-settings-line").map(textOf)).toEqual([
      // The engine has no list of Codex's models yet.
      "Model: codex/gpt-z · Can't be checked now, left out",
      "How hard it thinks: high · Left out with the model",
      expect.stringContaining("With its model left out, Codex picks Wren's model"),
    ]);
    await press(one(renderer, "import-never-toggle"));
    expect(all(renderer, "import-never-line").map(textOf)).toContain("Routines");
    expect(chat.me.client.state.bots).toHaveLength(before);
    expect(chat.sent("bot.create")).toHaveLength(creates);

    await press(one(renderer, "import-send"));
    await settle(() => closed.length > 0);
    const made = named(chat, "Wren");
    expect(made).toBeDefined();
    expect(closed).toEqual([made!.id]);
    expect(chat.sent("bot.create")).toHaveLength(creates + 1);
  });

  it("#6036: a bot file opened in Clawtrate shows the bot to add with no file to choose, and iOS's copy goes once read", async () => {
    const chat = await engineChat([]);
    const bytes = writeBotFile(WREN);
    const removed: string[] = [];
    const uri = "file:///app/Documents/Inbox/wren.clawtrate-bot.json";
    const files = vi.fn();
    const pickers = {
      files,
      read: async () => Buffer.from(bytes).toString("base64"),
      remove: (each: string) => void removed.push(each),
    } as unknown as Pickers;
    const opened = {
      uri,
      name: "wren.clawtrate-bot.json",
      mimeType: "application/json",
      bytes: bytes.length,
    };
    const renderer = await drawOver(
      chat,
      (state) => createElement(ImportSheet, { state, opened, onClose: () => {} }),
      { runtime: chat.runtime({ pickers } as never) },
    );
    await settle(() => all(renderer, "import-name").length > 0);
    expect(files).not.toHaveBeenCalled();
    expect(removed).toEqual([uri]);
    expect(textOf(one(renderer, "import"))).toContain("Add Wren?");
    expect(textOf(one(renderer, "import-line"))).toBe(
      "Label: Gardener · wren.clawtrate-bot.json. The file says it was written by Clawtrate 1.0.0.",
    );
  });

  it("on iPhone, a bot file whose agent can't ask before changes yet says so, and Add Bot waits until the person gives it full access", async () => {
    const chat = await engineChat([]);
    const bytes = writeBotFile(WREN);
    const pickers = {
      read: async () => Buffer.from(bytes).toString("base64"),
      remove: () => {},
    } as unknown as Pickers;
    const opened = {
      ...{ uri: "file:///app/Documents/Inbox/wren.json", name: "wren.json" },
      ...{ mimeType: "application/json", bytes: bytes.length },
    };
    const closed: Array<string | null> = [];
    const renderer = await drawOver(
      chat,
      (state) => {
        const cant = state.accounts.accounts.map((each) => ({
          ...each,
          asksNotYet: true as const,
        }));
        return createElement(ImportSheet, {
          state: { ...state, accounts: { ...state.accounts, accounts: cant } },
          opened,
          onClose: (open) => void closed.push(open),
        });
      },
      { runtime: chat.runtime({ pickers } as never) },
    );
    await settle(() => all(renderer, "import-asks-not-yet").length > 0);
    const says = () => textOf(one(renderer, "import-asks-not-yet"));
    expect(says()).toContain("on Windows yet. To add Wren here, give it full access.");
    const off = { accessibilityState: { disabled: true } };
    expect(one(renderer, "import-send").props).toMatchObject(off);
    expect(one(renderer, "import-ask-first-ask").props).toMatchObject(off);
    await press(one(renderer, "import-ask-first-full"));
    expect(says()).not.toContain("To add Wren here");
    await press(one(renderer, "import-send"));
    await settle(() => closed.length > 0);
    expect(named(chat, "Wren")).toMatchObject({ id: closed[0], permissions: "full" });
  });

  it("#8490: on iPhone, the import review keeps all of a job that is too long and says so, and Add Bot waits until it fits", async () => {
    const chat = await engineChat([]);
    const long = "Keeps the garden. ".repeat(40).trim();
    const bytes = writeBotFile(WREN);
    const pickers = {
      read: async () => Buffer.from(bytes).toString("base64"),
      remove: () => {},
    } as unknown as Pickers;
    const opened = {
      ...{ uri: "file:///app/Documents/Inbox/wren.json", name: "wren.json" },
      ...{ mimeType: "application/json", bytes: bytes.length },
    };
    const closed: Array<string | null> = [];
    const renderer = await drawOver(
      chat,
      (state) =>
        createElement(ImportSheet, { state, opened, onClose: (open) => void closed.push(open) }),
      { runtime: chat.runtime({ pickers } as never) },
    );
    await settle(() => all(renderer, "import-job").length > 0);
    await settle(() => !textOf(one(renderer, "import-settings")).includes("Reading"));
    await act(async () => one(renderer, "import-job").props.onChangeText(long));
    expect(one(renderer, "import-job").props.value).toBe(long);
    expect(textOf(one(renderer, "import-job-too-long"))).toBe(JOB_TOO_LONG);
    expect(one(renderer, "import-send").props.accessibilityState).toMatchObject({ disabled: true });
    await act(async () => one(renderer, "import-job").props.onChangeText("Keeps the garden."));
    expect(all(renderer, "import-job-too-long")).toHaveLength(0);
    await press(one(renderer, "import-send"));
    await settle(() => closed.length > 0);
    expect(named(chat, "Wren")).toBeDefined();
  });

  it("#9340: Cancel asks before it gives up a name or a job changed in a chosen bot's file", async () => {
    const chat = await engineChat([]);
    const bytes = Buffer.from(writeBotFile(WREN));
    const pickers = { read: async () => bytes.toString("base64"), remove: () => {} };
    const opened = {
      ...{ uri: "file:///app/Documents/Inbox/wren.json", name: "wren.json" },
      ...{ mimeType: "application/json", bytes: bytes.length },
    };
    const onClose = vi.fn();
    const renderer = await drawOver(
      chat,
      (state) => createElement(ImportSheet, { state, opened, onClose }),
      { runtime: chat.runtime({ pickers } as never) },
    );
    await settle(() => all(renderer, "import-job").length > 0);
    native.alert.mockClear();
    for (const [id, text] of [
      ["import-name", "Robin"],
      ["import-job", "Keeps the orchard."],
    ] as const) {
      const was = one(renderer, id).props.value as string;
      await act(async () => one(renderer, id).props.onChangeText(text));
      await press(one(renderer, "import-cancel"));
      expect(native.alert.mock.lastCall![0]).toBe("Discard changes?");
      expect(one(renderer, id).props.value).toBe(text);
      if (id === "import-name") await act(async () => one(renderer, id).props.onChangeText(was));
    }
    expect(native.alert).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => native.alert.mock.lastCall![2]!.at(-1)!.onPress!());
    expect(onClose).toHaveBeenCalledExactlyOnceWith(null);
  });
});

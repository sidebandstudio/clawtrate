// The workspace's pages in the Library tab when Settings > Rules reads the same folder's first page
// in the same window (#2111). The window's real Work pane, with its real Files tab, Settings and
// Rules page, is driven by the buttons a person presses. `listWorkspace` goes to the engine client's
// real handler over one viewer, as a window's session does, so both readers share its marks. The
// engine's folder is invented: 415 names no two of which differ only in case, answered by exact
// name in pages of 200 with opaque marks.
import {
  initialAccountsState,
  initialState,
  type AccountsState,
  type Bot,
  type ClawtrateBridge,
  type ConnectionState,
  type Task,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WORK_FILE_COMMANDS } from "../../engine-client/src/commands/work-files.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { readFolderStart } from "../src/bots/BotRules.tsx";
import { WorkPanel, type WorkTab } from "../src/WorkPanel.tsx";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: unknown[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Drawn = { props: Record<string, unknown> };
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options: { createNodeMock: (drawn: Drawn) => unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

// No DOM: focus moves and announcements look for elements, find none and change nothing.
const element = (): Record<string, unknown> =>
  new Proxy({ style: {}, dataset: {}, childNodes: [], children: [] } as Record<string, unknown>, {
    get(target, key) {
      if (typeof key === "symbol") return undefined;
      if (key in target) return target[key];
      if (["then", "nodeType", "ownerDocument", "parentNode"].includes(key)) return undefined;
      if (key === "querySelectorAll" || key === "getElementsByTagName") return () => [];
      if (key === "contains") return () => false;
      if (key === "getBoundingClientRect") return () => ({ top: 0, left: 0, width: 0, height: 0 });
      if (key.startsWith("querySelector") || key === "getElementById" || key === "closest")
        return () => null;
      return () => undefined;
    },
  });

// The pane's one scroller, which every tab and the Settings page share, holding more than a screen.
// The Files tab finds it from its own root, so its effects read and set this scroll as they do in
// the app. Every other ref stays null.
const pane = { scrollHeight: 9000, clientHeight: 600, scrollTop: 0 };
const createNodeMock = (drawn: Drawn) =>
  String(drawn.props.className ?? "")
    .split(" ")
    .includes("files")
    ? Object.assign(element(), {
        closest: (selector: string) => (selector === ".work-sections" ? pane : null),
      })
    : null;

// The engine's folder. Exact-name order: A-* < AAA-new.txt < CLAUDE.md < Docs < README.md <
// bot.json < m-* < notes.md < src < todo.md < z-*. The first page (200 names, two of them the
// engine's own) shows 198 and ends on m-045.txt.
const PAGE = 200;
const ENGINE = new Set(["bot.json", "CLAUDE.md"]);
const ADDED = "AAA-new.txt";
const REMOVED = "A-000.txt";
let names: string[] = [];
const pad = (n: number) => String(n).padStart(3, "0");
function seed(as: "plain" | "engine-after-first-page") {
  // In the second shape the name after the first page is bot.json, so taking a name off the first
  // page changes how many of its names show.
  const [a, m] = as === "plain" ? [150, 250] : [197, 197];
  names = [
    ...Array.from({ length: a }, (_, i) => `A-${pad(i)}.txt`),
    ...Array.from({ length: m }, (_, i) => `m-${pad(i)}.txt`),
    ...Array.from({ length: 10 }, (_, i) => `z-${pad(i)}.txt`),
    ...["CLAUDE.md", "bot.json", "README.md", "notes.md", "todo.md", "Docs", "src"],
  ];
}
const visible = () => names.filter((name) => !ENGINE.has(name)).sort();
const mark = (name: string) => Buffer.from(name).toString("base64url");
let held: Promise<void> | null = null;
let release = () => {};
let failNext = false;
// The read that fails, counted from now: 2 is the one after the next.
let failIn = 0;
// Holds each folder answer between the host, whose mark is written, and the window.
let inTransit: Promise<void> | null = null;
function enginePage(after: string | null) {
  const rest = [...names].sort().filter((name) => after === null || name > after);
  const page = rest.slice(0, PAGE);
  return {
    entries: page.map((name, at) => ({
      name,
      path: name,
      kind: name === "Docs" || name === "src" ? "folder" : "file",
      size: 1,
      changedAt: 1_000_000 - at,
      engine: ENGINE.has(name),
    })),
    next: rest.length > PAGE ? mark(page.at(-1)!) : null,
  };
}

const connection: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  engine: true,
  gatewayId: "gw-1",
  gatewayUrl: "engine://local",
  canManage: true,
  scopes: ["operator.read", "operator.write", "operator.admin"],
} as ConnectionState;
// The engine keeps rules for a bot with an account binding: Settings shows its Rules row.
const BOT = {
  id: "bot-1",
  name: "Wren",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
  allowed: [],
} as unknown as Bot;
const ACCOUNTS = {
  ...initialAccountsState,
  status: "ready",
  bindings: [
    {
      botId: "bot-1",
      primary: null,
      provider: "claude",
      model: null,
      account: null,
      mode: "default-model",
      fallbacks: null,
      suffixLost: false,
      accountMissing: false,
      effort: null,
    },
  ],
} as unknown as AccountsState;

type Read = { by: "rules" | "files"; offset: number; first: string | undefined };
let reads: Read[] = [];
let task: Task;
let taskNumber = 0;
let renderer: Renderer | null = null;
let keyWarnings: string[] = [];

function windowBridge(): ClawtrateBridge {
  // A slow engine answers the one held read from the folder as it was asked, later.
  const read = async (kind: string, payload: { after: string | null }) => {
    expect(kind).toBe("bot.workspace");
    if (failNext || (failIn > 0 && --failIn === 0)) {
      failNext = false;
      throw new Error("The engine stopped answering.");
    }
    const wait = held;
    held = null;
    const page = enginePage(
      payload.after === null ? null : Buffer.from(payload.after, "base64url").toString(),
    );
    if (wait) await wait;
    return page;
  };
  const client = {
    state: { connection },
    read,
    readNow: read,
    sendsNow: () => true,
    store: { subscribe: () => () => {} },
  };
  const viewer = { client, pages: { stamp: null, marks: new Map<string, string>() } };
  const state = { ...initialState, connection, bots: [BOT], tasks: [task], accounts: ACCOUNTS };
  return {
    info: { kind: "desktop", version: "1.0.0", engine: true },
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: { type: string; key?: string; offset?: number }) => {
      if (command.type === "listWorkspace") {
        const by = /BotRules\.tsx/.test(new Error().stack ?? "") ? "rules" : "files";
        const page = await WORK_FILE_COMMANDS.listWorkspace(command as never, viewer as never);
        if (inTransit) await inTransit;
        reads.push({ by, offset: command.offset!, first: page.entries[0]?.name });
        return page;
      }
      if (command.type === "listTaskFiles")
        return {
          key: command.key,
          root: null,
          folder: { kind: "workspace", sameAsWorkspace: false },
          gitCheckout: null,
          files: [],
          omitted: 0,
          checkedAt: 1,
        };
      return new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
}

let setOnline: (online: boolean) => void = () => {};
function Shell({ bridge }: { bridge: ClawtrateBridge }) {
  const [tab, setTab] = useState<WorkTab>("files");
  const [online, setOnlineState] = useState(true);
  setOnline = setOnlineState;
  return createElement(BridgeProvider, {
    bridge,
    children: createElement(WorkPanel, {
      bot: BOT,
      task,
      transcript: undefined,
      drawer: false,
      onClose: () => {},
      closeRef: { current: null },
      panelRef: { current: null },
      tab,
      onTab: setTab,
      online,
      connectedAt: 1,
      fileRequest: null,
      onShowInChat: null,
      onFilePath: () => {},
      computer: undefined,
      connection,
      interactive: true,
      onShowStep: null,
      onShowQuestion: () => {},
      onRequestAccess: null,
      accounts: ACCOUNTS,
      bots: [BOT],
      tasks: [task],
      transcripts: {},
    }),
  });
}

const settle = () =>
  act(async () => {
    for (let i = 0; i < 40; i++) await new Promise((done) => setTimeout(done, 0));
  });
const button = (test: (node: Instance) => boolean) =>
  renderer!.root.findAll((node) => node.type === "button" && test(node))[0];
const className = (name: string) => (node: Instance) =>
  String(node.props.className ?? "").includes(name);
async function press(what: string, test: (node: Instance) => boolean) {
  const found = button(test);
  expect(found, `${what} is on screen`).toBeDefined();
  expect(found!.props.disabled ?? false, `${what} is enabled`).toBe(false);
  await act(async () => (found!.props.onClick as () => void)());
  await settle();
}
const showMore = () => press("Show more", className("files-more"));
async function showAll() {
  for (let i = 0; i < 10 && button(className("files-more")); i++) await showMore();
}
const rows = () =>
  renderer!.root
    .findAll(
      (node) =>
        typeof node.type === "string" && String(node.props["data-row"] ?? "").startsWith("folder:"),
    )
    .map((node) => String(node.props["data-row"]).slice("folder:".length));
const filesReads = () => reads.filter((read) => read.by === "files");

const alerts = () =>
  renderer!.root.findAll((node) => node.props.className === "files-alert").length;

async function openWorkspace() {
  const bridge = windowBridge();
  await act(async () => {
    renderer = create(createElement(Shell, { bridge }), { createNodeMock });
  });
  await settle();
  await press("Workspace row", (node) => node.props["data-row"] === "workspace");
  return bridge;
}
const openRules = async () => {
  await press("Settings", className("work-gear"));
  await press("Rules row", (node) => node.props["data-bs"] === "rules");
};
const backToLibrary = async () => {
  await press("Back to settings", (node) => node.props["aria-label"] === "Back to settings");
  await press("Back", className("work-back"));
};

beforeEach(() => {
  // The Files tab keeps each task's open folder: a new task for each case.
  task = {
    key: `agent:bot-1:task-${(taskNumber += 1)}`,
    botId: "bot-1",
    sessionId: "s-1",
    title: "Sorting the notes",
    preview: null,
    updatedAt: 1,
    status: "idle",
    unread: false,
  } as unknown as Task;
  seed("plain");
  pane.scrollTop = 0;
  reads = [];
  keyWarnings = [];
  vi.stubGlobal("document", {
    ...element(),
    head: element(),
    body: element(),
    documentElement: element(),
    activeElement: null,
    getElementById: () => null,
    createElement: element,
    createTextNode: element,
    hasFocus: () => true,
    visibilityState: "visible",
  });
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  vi.stubGlobal("requestAnimationFrame", (done: (at: number) => void) => setTimeout(done, 0, 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("removeEventListener", () => {});
  const error = console.error;
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    const text = args.map(String).join(" ");
    if (text.includes("same key")) keyWarnings.push(text);
    else error(...args);
  });
});
afterEach(async () => {
  release();
  held = null;
  failNext = false;
  failIn = 0;
  inTransit = null;
  if (renderer) await act(async () => renderer!.unmount());
  renderer = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Library's workspace pages after Settings > Rules", () => {
  it("#2111: a file added before the first page's end is listed once, and no name repeats", async () => {
    await openWorkspace();
    names.push(ADDED);
    await openRules();
    await backToLibrary();
    await showAll();
    expect(rows().sort()).toEqual(visible());
    expect(keyWarnings).toEqual([]);
  });

  it("#2111: a file taken off the first page leaves no other file unlisted", async () => {
    await openWorkspace();
    names = names.filter((name) => name !== REMOVED);
    await openRules();
    await backToLibrary();
    await showAll();
    expect(rows().sort()).toEqual(visible());
  });

  it("#2111: a second page already shown stays, and nothing is read again", async () => {
    await openWorkspace();
    await showMore();
    const shown = rows();
    names.push(ADDED);
    await openRules();
    await backToLibrary();
    expect(rows()).toEqual(shown);
    expect(filesReads().map((read) => read.offset)).toEqual([0, 198]);
    await showAll();
    expect(rows().sort()).toEqual(visible().filter((name) => name !== ADDED));
    expect(keyWarnings).toEqual([]);
  });

  it("#2111: Settings opened and closed without Rules reads nothing again", async () => {
    await openWorkspace();
    names = names.filter((name) => name !== REMOVED);
    await press("Settings", className("work-gear"));
    await press("Back", className("work-back"));
    expect(reads).toEqual([{ by: "files", offset: 0, first: "A-000.txt" }]);
  });

  it("#2111: a Rules first page of another length reads nothing again", async () => {
    seed("engine-after-first-page");
    await openWorkspace();
    names = names.filter((name) => name !== REMOVED);
    await openRules();
    await backToLibrary();
    expect(reads.map((read) => `${read.by}@${read.offset}`)).toEqual(["files@0", "rules@0"]);
    await showAll();
    expect(rows().sort()).toEqual([REMOVED, ...visible()].sort());
  });

  it("#2111: a Rules answer that comes after Show more is pressed keeps the page it shows", async () => {
    await openWorkspace();
    names.push(ADDED);
    await press("Settings", className("work-gear"));
    held = new Promise((done) => (release = done));
    await press("Rules row", (node) => node.props["data-bs"] === "rules");
    await backToLibrary();
    await showMore();
    await act(async () => release());
    await settle();
    expect(reads.map((read) => `${read.by}@${read.offset}`)).toEqual([
      "files@0",
      "rules@0",
      "files@198",
    ]);
    expect(rows()).toHaveLength(398);
    await showAll();
    expect(rows().sort()).toEqual(visible().filter((name) => name !== ADDED));
    expect(keyWarnings).toEqual([]);
  });

  it("#2111: after a Show more that failed while Rules was read, the next press goes on from the Rules page", async () => {
    await openWorkspace();
    names.push(ADDED);
    await press("Settings", className("work-gear"));
    held = new Promise((done) => (release = done));
    await press("Rules row", (node) => node.props["data-bs"] === "rules");
    await backToLibrary();
    await showMore();
    failNext = true;
    await act(async () => release());
    await settle();
    expect(rows()).toHaveLength(198);
    await showMore();
    expect(filesReads().map((read) => read.offset)).toEqual([0, 198]);
    expect(rows().length).toBeGreaterThan(390);
    await showAll();
    expect(rows().sort()).toEqual(visible());
    expect(keyWarnings).toEqual([]);
  });

  it("#2111: Refresh after the visit reads the first page once and pages on from it", async () => {
    await openWorkspace();
    names.push(ADDED);
    await openRules();
    await backToLibrary();
    const before = filesReads().length;
    const refresh = renderer!.root.findAll(
      (node) => node.type === "button" && node.props["aria-label"] === "Refresh the file list",
    );
    await act(async () => (refresh.at(-1)!.props.onClick as () => void)());
    await settle();
    expect(filesReads().slice(before)).toEqual([{ by: "files", offset: 0, first: "A-000.txt" }]);
    await showAll();
    expect(rows().sort()).toEqual(visible());
  });

  it("#2111: Rules keeps its place on the page when its files arrive", async () => {
    await openWorkspace();
    names.push(ADDED);
    let arrive = () => {};
    inTransit = new Promise((done) => (arrive = done));
    await openRules();
    pane.scrollTop = 300;
    await act(async () => arrive());
    await settle();
    expect(reads.map((read) => `${read.by}@${read.offset}`)).toContain("rules@0");
    expect(pane.scrollTop).toBe(300);
  });

  it("#2111: Rules opens at its top when the folder keeps a place further down", async () => {
    await openWorkspace();
    pane.scrollTop = 4000;
    await press("Docs", (node) => node.props["data-row"] === "folder:Docs");
    pane.scrollTop = 0;
    await press(
      "Back to the workspace",
      (node) => node.props["aria-label"] === "Back to the workspace",
    );
    // The folder's own effect puts its place back, so this scroller is the one it moves.
    expect(pane.scrollTop).toBe(4000);
    await press("Settings", className("work-gear"));
    pane.scrollTop = 0;
    await press("Rules row", (node) => node.props["data-bs"] === "rules");
    expect(pane.scrollTop).toBe(0);
  });

  const changes = [
    ["added", () => void names.push(ADDED)],
    ["taken off", () => void (names = names.filter((name) => name !== REMOVED))],
  ] as const;
  for (const [what, change] of changes) {
    it(`#2111: a file ${what}, and the read after Rules fails: Show more still lists every name once`, async () => {
      await openWorkspace();
      change();
      failIn = 2;
      await openRules();
      await backToLibrary();
      await showMore();
      expect(alerts()).toBe(1);
      expect(rows()).toHaveLength(198);
      await showAll();
      expect(alerts()).toBe(0);
      expect(rows().sort()).toEqual(visible());
      expect(keyWarnings).toEqual([]);
    });

    it(`#2111: a file ${what}, and Refresh after Rules fails: Show more still lists every name once`, async () => {
      await openWorkspace();
      change();
      await openRules();
      await backToLibrary();
      failNext = true;
      await press("Refresh", (node) => node.props["aria-label"] === "Refresh the file list");
      expect(alerts()).toBe(1);
      await showAll();
      expect(rows().sort()).toEqual(visible());
      expect(keyWarnings).toEqual([]);
    });

    it(`#2111: a file ${what}, and Show more pressed while the Rules answer is on its way`, async () => {
      await openWorkspace();
      change();
      let arrive = () => {};
      inTransit = new Promise((done) => (arrive = done));
      await openRules();
      await backToLibrary();
      await showMore();
      expect(rows()).toHaveLength(198);
      inTransit = null;
      await act(async () => arrive());
      await settle();
      // One press shows the next page, read again after the page Rules had.
      expect(filesReads().map((read) => read.offset)).toEqual([0, 198, 198]);
      expect(rows().length).toBeGreaterThan(390);
      await showAll();
      expect(rows().sort()).toEqual(visible());
      expect(keyWarnings).toEqual([]);
    });
  }

  it("#2111: a file taken off while Show more waits behind Rules skips no other file", async () => {
    await openWorkspace();
    names = names.filter((name) => name !== REMOVED);
    await press("Settings", className("work-gear"));
    held = new Promise((done) => (release = done));
    await press("Rules row", (node) => node.props["data-bs"] === "rules");
    await backToLibrary();
    await showMore();
    await act(async () => release());
    await settle();
    // The page followed the names shown, so it is kept as it was read.
    expect(filesReads().map((read) => read.offset)).toEqual([0, 198]);
    await showAll();
    expect(rows().sort()).toEqual([REMOVED, ...visible()].sort());
  });

  it("#2111: a file that goes and comes back between two quick visits to Rules hides no other file", async () => {
    await openWorkspace();
    let arrive = () => {};
    inTransit = new Promise((done) => (arrive = done));
    names = names.filter((name) => name !== REMOVED);
    // The first visit's answer has left the host and has not reached the window.
    await openRules();
    await press("Back to settings", (node) => node.props["aria-label"] === "Back to settings");
    names.push(REMOVED);
    // The engine is still reading for the second visit when Show more takes the first one's mark.
    held = new Promise((done) => (release = done));
    await press("Rules row", (node) => node.props["data-bs"] === "rules");
    await backToLibrary();
    await showMore();
    await act(async () => release());
    await settle();
    inTransit = null;
    await act(async () => arrive());
    await settle();
    await showAll();
    expect(rows().sort()).toEqual(visible());
    expect(keyWarnings).toEqual([]);
  });

  it("#2111: one press of Show more after Rules shows the next page with one read", async () => {
    await openWorkspace();
    names.push(ADDED);
    await openRules();
    await backToLibrary();
    await showMore();
    expect(reads.map((read) => `${read.by}@${read.offset}`)).toEqual([
      "files@0",
      "rules@0",
      "files@198",
    ]);
    expect(rows()).toContain(ADDED);
    expect(rows().length).toBeGreaterThan(390);
  });

  it("#2111: a connection lost after Rules reads the folder again when it returns", async () => {
    await openWorkspace();
    names.push(ADDED);
    await openRules();
    await act(async () => setOnline(false));
    await backToLibrary();
    failNext = true;
    await showMore();
    expect(alerts()).toBe(1);
    expect(rows()).toHaveLength(198);
    await act(async () => setOnline(true));
    await settle();
    expect(filesReads().map((read) => read.offset)).toEqual([0, 0]);
    expect(alerts()).toBe(0);
    await showAll();
    expect(rows().sort()).toEqual(visible());
    expect(keyWarnings).toEqual([]);
  });

  it("#2111: another bot's first page, or another window's, leaves the folder's pages alone", async () => {
    const bridge = await openWorkspace();
    names.push(ADDED);
    await act(async () => {
      await readFolderStart(bridge, "bot-2", "");
      await readFolderStart(windowBridge(), "bot-1", "");
    });
    await showAll();
    expect(rows().sort()).toEqual(visible().filter((name) => name !== ADDED));
    expect(keyWarnings).toEqual([]);
  });
});

// #652: the iPhone says what #595 made core keep. A task whose live updates couldn't be started
// says so with Try again, in the chat's note, in the strip after a drop or as its empty state; bots
// and tasks that failed to load put the gateway's own message behind the strip's "Gateway's
// message" disclosure; and only the connection says offline. The Simulator can't make the
// gateway give every answer, so the screens are drawn here without a native runtime.

import {
  actionWords,
  DISCOVERY_NOT_READY,
  emptyActivity,
  initialState,
  LIVE_UPDATES_NOT_STARTED,
  newRun,
  type BridgeCommand,
  type Bot,
  type ClawtrateState,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import type * as ReactModule from "react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DETAIL_SHOWN_CHARS } from "../../../packages/ui/src/strip-detail.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { homeModel } from "../src/lists.ts";
import { CONVERSATION_WORDS } from "../src/presentation/conversation-words.ts";
import { GATEWAY_APPEARANCE, gatewayState } from "../src/presentation/gateway-state.ts";
import {
  refreshNoteShown,
  refreshNoteWords,
  reloadCommand,
  STRIP_DETAIL_LABEL,
  stripDetail,
  stripFor,
  type Strip,
  type SyncPhase,
} from "../src/presentation/strip.ts";
import type * as ThemeModule from "../src/theme/index.ts";
import { SIZE_TOKENS } from "../src/theme/tokens.ts";

// Every state a component asks for, kept by the order it asks in, so a later draw shows what a
// press set. `phase` is the strip's phase as the chat reads it.
const state = vi.hoisted(() => ({ slots: [] as unknown[], next: 0, phase: "none" as string }));
const send = vi.hoisted(() => vi.fn<(command: unknown) => Promise<unknown>>());
const redact = vi.hoisted(() => vi.fn<(text: string) => string>());
const WINDOW = vi.hoisted(() => ({ width: 402, height: 874, scale: 3, fontScale: 1 }));
vi.mock("react", async (load) => ({
  ...(await load<typeof ReactModule>()),
  useState: (initial: unknown) => {
    const index = state.next++;
    if (!(index in state.slots))
      state.slots[index] = typeof initial === "function" ? initial() : initial;
    return [
      state.slots[index],
      (next: unknown) => {
        state.slots[index] = typeof next === "function" ? next(state.slots[index]) : next;
      },
    ];
  },
  useRef: (initial: unknown) => ({ current: initial }),
  useEffect: () => {},
}));
vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
  ScrollView: "ScrollView",
  useWindowDimensions: () => WINDOW,
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/icons.tsx", () => ({
  BackIcon: "BackIcon",
  ChevronIcon: "ChevronIcon",
  EyeIcon: "EyeIcon",
  SettingsIcon: "SettingsIcon",
}));
// The chat reads the strip's phase from the test; the strip keeps its own. Untyped: the module's
// types would bring Expo's globals into the Node project.
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<object>()),
  useSyncPhase: () => state.phase,
}));
vi.mock("../src/runtime.ts", () => ({
  useRuntime: () => ({ send, redact, readOn: () => null }),
}));
vi.mock("../src/theme/index.ts", async (load) => {
  const theme = await load<typeof ThemeModule>();
  return { ...theme, useTheme: () => theme.themeFor("light") };
});

type Props = Record<string, unknown> & { children?: ReactNode; testID?: string };
type Element = ReactElement<Props>;

// Loaded at run time, so Expo's globals stay out of the Node project.
const { Chat } = await vi.importActual<{
  Chat(props: {
    state: ClawtrateState;
    bot: Bot;
    task: Task;
    now: number;
    onBack: () => void;
    onRead: (task: Task) => void;
  }): Element;
}>("../src/screens/Chat.tsx");
const Strip = await vi.importActual<{
  StatusStrip(props: { state: ClawtrateState; taskKey: string | null }): Element | null;
  DETAIL_TOGGLE: { width: number; height: number };
  DETAIL_TOGGLE_SLOP: { top: number; bottom: number; left: number; right: number };
  DETAIL_TOGGLE_CLEAR: number;
  DETAIL_MAX_SHARE: number;
}>("../src/components/Strip.tsx");
const { SettingsButton, Top } = await vi.importActual<{
  SettingsButton(props: { state: ClawtrateState; onPress: () => void }): Element;
  Top: unknown;
}>("../src/components/Top.tsx");

beforeEach(() => {
  state.slots.length = 0;
  state.phase = "none";
  send.mockReset();
  send.mockResolvedValue(undefined);
  redact.mockReset();
  redact.mockImplementation((text) => text);
});

/** `node` with every component drawn but the top band, down to the native elements. */
function drawn(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(drawn);
  if (!isValidElement<Props>(node)) return node;
  if (typeof node.type === "function" && node.type !== Top) {
    return drawn((node.type as (props: Props) => ReactNode)(node.props));
  }
  return { ...node, props: { ...node.props, children: drawn(node.props.children) } } as Element;
}

/** Draw a screen or the strip again from the top, as React would after a state change. */
function draw(element: () => ReactNode): Element {
  state.next = 0;
  return drawn(element()) as Element;
}

function walk(node: ReactNode, visit: (element: Element) => void): void {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<Props>(child)) continue;
    visit(child);
    walk(child.props.children, visit);
  }
}

function all(node: ReactNode, test: (element: Element) => boolean): Element[] {
  const found: Element[] = [];
  walk(node, (element) => {
    if (test(element)) found.push(element);
  });
  return found;
}

const byId = (node: ReactNode, id: string) => all(node, (e) => e.props.testID === id)[0];

/** Every string drawn under `node`. */
function strings(node: ReactNode): string[] {
  const found: string[] = [];
  const visit = (each: ReactNode) => {
    for (const child of Children.toArray(each)) {
      if (typeof child === "string" || typeof child === "number") found.push(String(child));
      else if (isValidElement<Props>(child)) visit(child.props.children);
    }
  };
  visit(node);
  return found;
}

const press = (element: Element | undefined) => {
  expect(element?.props.onPress).toBeTypeOf("function");
  (element!.props.onPress as () => void)();
};

const KEY = "agent:otto:disk-space";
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
const BOT: Bot = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: true,
};
const ITEMS: TranscriptItem[] = [
  {
    id: "u1",
    role: "user",
    timestamp: 1_800_000_000_000,
    blocks: [{ kind: "text", text: "What is eating the space?" }],
    model: null,
  },
];
const MESSAGE = "Could not load tasks: The task list is not available";

function transcript(extra: Partial<Transcript> = {}): Transcript {
  return {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: KEY,
    status: "ready",
    items: ITEMS,
    error: null,
    hasMore: false,
    live: null,
    loadedAt: 2,
    ...extra,
  };
}
/** History shown, and nothing live reaching it after core's tries (#595). */
const unsubscribed = (extra: Partial<Transcript> = {}) =>
  transcript({ status: "error", error: LIVE_UPDATES_NOT_STARTED, ...extra });
/** A reload that failed, with what was loaded before still shown. */
const failedReload = transcript({ status: "error", error: "chat.history failed" });

function connected(extra: Partial<ClawtrateState> = {}): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayUrl: "ws://127.0.0.1:19201",
      connectedAt: 1,
    },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [BOT],
    ...extra,
  };
}
/** Bots and tasks failed while connected, as core keeps it after its tries. */
const discoveryFailed = (error: string | null = null, detail: string | null = MESSAGE) =>
  connected({
    discovery: { status: "error", error, detail, partial: false, tasksRead: null },
  });
const withTask = (base: ClawtrateState, task: Transcript | undefined) => ({
  ...base,
  transcripts: task ? { [KEY]: task } : {},
});

const chat = (shown: ClawtrateState) => () =>
  Chat({ state: shown, bot: BOT, task: TASK, now: 0, onBack: () => {}, onRead: () => {} });
const strip =
  (shown: ClawtrateState, taskKey: string | null = null) =>
  () =>
    Strip.StatusStrip({ state: shown, taskKey });

/** The strip's own frame: its state, its chevron and its action. */
const stripRow = (drawnStrip: Element) => byId(drawnStrip, "status-strip")!;
/** A Pressable's style as drawn at rest. */
const restStyle = (element: Element) => {
  const style = element.props.style;
  return (typeof style === "function" ? style({ pressed: false }) : style) as Record<
    string,
    number
  >;
};

describe("#652: a task whose live updates couldn't be started, on iPhone", () => {
  it("says the desktop's words above what was loaded, with Try again, the request core offers the desktop", () => {
    const screen = draw(chat(withTask(connected(), unsubscribed())));
    const note = byId(screen, "refresh-note");
    expect(note?.props.accessibilityRole).toBe("alert");
    expect(strings(note)).toContain(LIVE_UPDATES_NOT_STARTED);
    expect(strings(note)).not.toContain(CONVERSATION_WORDS.refreshFailed);
    // What was loaded stays under it.
    expect(byId(screen, "turn-user")).toBeDefined();
    press(byId(note, "refresh-try-again"));
    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: "reloadSession",
      key: KEY,
      failed: LIVE_UPDATES_NOT_STARTED,
    } satisfies BridgeCommand);
  });

  it("says a reload that failed as before, and asks for it again the same way", () => {
    const note = byId(draw(chat(withTask(connected(), failedReload))), "refresh-note");
    expect(strings(note)).toContain(CONVERSATION_WORDS.refreshFailed);
    expect(strings(note)).not.toContain(LIVE_UPDATES_NOT_STARTED);
    press(byId(note, "refresh-try-again"));
    expect(send).toHaveBeenCalledWith({
      type: "reloadSession",
      key: KEY,
      failed: "chat.history failed",
    });
  });

  it("with its history loaded empty, says it as the desktop's empty state does", () => {
    const screen = draw(chat(withTask(connected(), unsubscribed({ items: [] }))));
    const empty = byId(screen, "chat-empty");
    expect(strings(empty)).toEqual([
      CONVERSATION_WORDS.liveNotStarted,
      LIVE_UPDATES_NOT_STARTED,
      CONVERSATION_WORDS.tryAgain,
    ]);
    expect(CONVERSATION_WORDS.liveNotStarted).toBe("Live updates didn't start");
    press(byId(empty, "chat-try-again"));
    expect(send).toHaveBeenCalledWith({
      type: "reloadSession",
      key: KEY,
      failed: LIVE_UPDATES_NOT_STARTED,
    });
    // So does one whose items draw nothing: a reply of thinking alone, with no time to stamp.
    const thinking: TranscriptItem = {
      id: "a1",
      role: "assistant",
      timestamp: null,
      blocks: [{ kind: "reasoning", text: "Which disk is it?" }],
      model: null,
    };
    const hidden = draw(chat(withTask(connected(), unsubscribed({ items: [thinking] }))));
    expect(strings(byId(hidden, "chat-empty"))).toEqual(strings(empty));
    // A history that couldn't be read keeps its own title.
    const unread = draw(
      chat(withTask(connected(), transcript({ status: "error", error: "busy", items: [] }))),
    );
    expect(strings(byId(unread, "chat-empty"))[0]).toBe(CONVERSATION_WORDS.loadFailed);
  });

  it("after a drop, leaves the words to the strip, unless the strip says bots and tasks failed", () => {
    state.phase = "dropped";
    expect(byId(draw(chat(withTask(connected(), unsubscribed()))), "refresh-note")).toBeUndefined();
    const both = withTask(discoveryFailed(), unsubscribed());
    expect(strings(byId(draw(chat(both)), "refresh-note"))).toContain(LIVE_UPDATES_NOT_STARTED);
    // The same rule, as the strip and the note share it.
    expect(refreshNoteShown(withTask(connected(), unsubscribed()), "dropped", unsubscribed())).toBe(
      false,
    );
    expect(refreshNoteShown(both, "dropped", unsubscribed())).toBe(true);
    for (const phase of ["none", "synced"] as SyncPhase[])
      expect(refreshNoteShown(withTask(connected(), unsubscribed()), phase, unsubscribed())).toBe(
        true,
      );
  });

  it("in the strip after a drop, says the task couldn't sync and why, and Try again asks as the chat does", () => {
    const task = unsubscribed();
    // The strip was there for the drop; back on the connection the task's live updates failed.
    draw(
      strip(
        { ...connected(), connection: { ...connected().connection, status: "reconnecting" } },
        KEY,
      ),
    );
    const after = draw(strip(withTask(connected(), task), KEY));
    expect(strings(stripRow(after))).toEqual([
      "Couldn't sync this task",
      ` · ${LIVE_UPDATES_NOT_STARTED}`,
      "Try again",
    ]);
    press(byId(after, "status-strip-action"));
    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: "reloadSession",
      key: KEY,
      failed: LIVE_UPDATES_NOT_STARTED,
    });
    // A reload that failed says only that.
    expect(stripFor(withTask(connected(), failedReload), "dropped", KEY)).toMatchObject({
      text: "Couldn't sync this task",
      more: null,
      action: "reload",
    });
  });

  it("when the retry works, the words go and the chat is live", () => {
    // Try again: core reads again, the task loading while what was loaded stays.
    const retrying = draw(
      chat(withTask(connected(), unsubscribed({ status: "loading", error: null }))),
    );
    expect(byId(retrying, "refresh-note")).toBeUndefined();
    const live = withTask(connected(), transcript());
    const screen = draw(chat(live));
    expect(byId(screen, "refresh-note")).toBeUndefined();
    expect(strings(screen).join(" ")).not.toContain(LIVE_UPDATES_NOT_STARTED);
    expect(stripFor(live, "none", KEY)).toBeNull();
    // A run going on now is said in live words, with the live dot.
    const running = withTask(
      connected(),
      transcript({
        runs: [newRun("run-1", { state: "running", origin: "local", bound: true }, 1)],
      }),
    );
    const runningScreen = draw(chat(running));
    expect(strings(byId(runningScreen, "running-text"))).toEqual([actionWords.PHRASES.thinking]);
    expect(byId(runningScreen, "running-dot-live")).toBeDefined();
  });

  it("asks for a task that hasn't failed without naming a failure", () => {
    expect(reloadCommand(KEY, transcript())).toEqual({ type: "reloadSession", key: KEY });
    expect(reloadCommand(KEY, undefined)).toEqual({ type: "reloadSession", key: KEY });
    expect(refreshNoteWords(unsubscribed())).toBe(LIVE_UPDATES_NOT_STARTED);
    expect(refreshNoteWords(failedReload)).toBe(CONVERSATION_WORDS.refreshFailed);
  });
});

describe("#652: the gateway's message in the iPhone's strip", () => {
  it("reads that bots and tasks couldn't load, adding that the gateway wasn't ready only when core says so", () => {
    const plain = draw(strip(discoveryFailed()));
    const row = stripRow(plain);
    // The whole state is read; the phone shows its shorter words, as the desktop's phone does.
    expect(row.props.accessibilityLabel).toBe("Couldn't load bots and tasks");
    expect(strings(byId(row, "status-strip-text"))).toEqual(["Couldn't load bots"]);
    const notReady = stripRow(draw(strip(discoveryFailed(DISCOVERY_NOT_READY))));
    expect(notReady.props.accessibilityLabel).toBe(
      `Couldn't load bots and tasks · ${DISCOVERY_NOT_READY}`,
    );
    expect(strings(byId(notReady, "status-strip-text"))).toEqual([
      "Couldn't load bots",
      ` · ${DISCOVERY_NOT_READY}`,
    ]);
    expect(stripFor(discoveryFailed(), "none", null)).toMatchObject({
      text: "Couldn't load bots and tasks",
      more: null,
      detail: MESSAGE,
      action: "retry",
    });
  });

  it("puts the message behind a chevron named as the desktop's, a 44-point target that says whether it is open", () => {
    const closed = draw(strip(discoveryFailed()));
    // Closed, nothing of the message is drawn, in the strip or under it.
    expect(strings(closed).join(" ")).not.toContain("not available");
    expect(byId(closed, "status-strip-detail")).toBeUndefined();
    const toggle = byId(closed, "status-strip-detail-toggle")!;
    expect(toggle.props).toMatchObject({
      accessibilityRole: "button",
      accessibilityLabel: STRIP_DETAIL_LABEL,
      accessibilityState: { expanded: false },
    });
    expect(STRIP_DETAIL_LABEL).toBe("Gateway's message");
    // The chevron alone, as on the desktop's phone layout.
    expect(strings(toggle)).toEqual([]);
    expect(all(toggle, (e) => e.type === "ChevronIcon")).toHaveLength(1);
    const { width = 0, height = 0 } = restStyle(toggle);
    const slop = toggle.props.hitSlop as typeof Strip.DETAIL_TOGGLE_SLOP;
    expect(width + slop.left + slop.right).toBeGreaterThanOrEqual(SIZE_TOKENS["tap-min"]);
    expect(height + slop.top + slop.bottom).toBeGreaterThanOrEqual(SIZE_TOKENS["tap-min"]);
    // Its touch ends before Retry now's begins.
    const action = byId(closed, "status-strip-action")!;
    const gap = (stripRow(closed).props.style as { gap: number }).gap;
    expect(gap + restStyle(toggle).marginRight!).toBeGreaterThanOrEqual(
      slop.right + (action.props.hitSlop as number),
    );
    // Opened, it says so, and the message shows.
    press(toggle);
    const open = draw(strip(discoveryFailed()));
    expect(byId(open, "status-strip-detail-toggle")!.props.accessibilityState).toEqual({
      expanded: true,
    });
    expect(strings(byId(open, "status-strip-detail"))).toEqual([MESSAGE]);
    // Pressed again, it closes.
    press(byId(open, "status-strip-detail-toggle"));
    expect(byId(draw(strip(discoveryFailed())), "status-strip-detail")).toBeUndefined();
  });

  it("opens the message under the strip, outside its words, as plain text that scrolls within its bound", () => {
    const markdown = "See [the logs](https://gateway.example/logs) and **retry**";
    draw(strip(discoveryFailed(null, markdown)));
    press(byId(draw(strip(discoveryFailed(null, markdown))), "status-strip-detail-toggle"));
    const open = draw(strip(discoveryFailed(null, markdown)));
    const [row, panel] = Children.toArray(open.props.children).filter(isValidElement<Props>);
    expect(row?.props.testID).toBe("status-strip");
    expect(panel?.props.testID).toBe("status-strip-detail");
    // Nothing of it is in the strip's own words or name.
    expect(strings(row).join(" ")).not.toContain("logs");
    expect(String(row?.props.accessibilityLabel)).not.toContain("logs");
    // Its words as written, in one text, never Markdown or a link.
    const text = byId(panel, "status-strip-detail-text")!;
    expect(text.type).toBe("Text");
    expect(text.props.children).toBe(markdown);
    expect(all(panel, (e) => e.type === "Markdown" || e.props.onPress !== undefined)).toEqual([]);
    expect(panel?.props.accessibilityLabel).toBe(STRIP_DETAIL_LABEL);
    // Whole on screen at any text size: at most this share of the window, scrolling within.
    expect(panel?.type).toBe("ScrollView");
    const style = panel?.props.style as { maxHeight: number };
    expect(style.maxHeight).toBe(WINDOW.height * Strip.DETAIL_MAX_SHARE);
    expect(style.maxHeight).toBeLessThanOrEqual(WINDOW.height / 2);
    // Nothing above it takes touches meant for the chat beside the strip.
    expect(open.props.pointerEvents).toBe("box-none");
  });

  it("removes control characters and shows at most 600 characters, as the desktop does", () => {
    expect(stripDetail(stripWith("  a\u0000b\u0007c\td\u007f  "), (t) => t)).toBe("a b c d");
    const long = stripDetail(stripWith("x".repeat(5_000)), (t) => t)!;
    expect(DETAIL_SHOWN_CHARS).toBe(600);
    expect(long).toHaveLength(600);
    expect(long.endsWith("…")).toBe(true);
    // Nothing left to show is no disclosure.
    expect(stripDetail(stripWith("\u0000\u0001 \t"), (t) => t)).toBeNull();
    expect(stripDetail(stripWith(null), (t) => t)).toBeNull();
    expect(byId(draw(strip(discoveryFailed(null, null))), "status-strip-detail-toggle")).toBe(
      undefined,
    );
  });

  it("redacts every credential this host holds, before the bound can cut one in two", () => {
    const token = "example-gateway-credential-0123456789";
    const secrets = createSecrets();
    secrets.learn("connection", JSON.stringify({ token }));
    // The token starts 10 characters before the bound and runs past it.
    const message = `${"x".repeat(590)}${token} and more`;
    const shown = stripDetail(stripWith(message), secrets.redact)!;
    expect(shown).toContain(REDACTED);
    expect(shown).not.toContain(token.slice(0, 8));
    // Drawn, the panel shows the redacted words.
    redact.mockImplementation(secrets.redact);
    const said = `Could not load tasks: refused ${token}`;
    press(byId(draw(strip(discoveryFailed(null, said))), "status-strip-detail-toggle"));
    const panel = byId(draw(strip(discoveryFailed(null, said))), "status-strip-detail");
    expect(strings(panel)).toEqual([`Could not load tasks: refused ${REDACTED}`]);
  });

  it("starts closed again once the message has gone and another comes", () => {
    press(byId(draw(strip(discoveryFailed())), "status-strip-detail-toggle"));
    expect(byId(draw(strip(discoveryFailed())), "status-strip-detail")).toBeDefined();
    // Loaded: no strip, and the disclosure closes.
    expect(draw(strip(connected()))).toBeNull();
    expect(byId(draw(strip(discoveryFailed())), "status-strip-detail")).toBeUndefined();
  });
});

/** A strip that failed with the gateway's message `detail`. */
function stripWith(detail: string | null): Strip {
  return { ...stripFor(discoveryFailed(null, detail), "none", null)!, detail };
}

describe("#652: on iPhone, only the connection says offline", () => {
  const OFFLINE = /offline|reconnect|disconnected/i;
  const loading = connected({
    discovery: { status: "loading", error: null, detail: null, partial: false, tasksRead: null },
  });
  const loads: [string, ClawtrateState][] = [
    ["bots and tasks being asked again", loading],
    ["bots and tasks failed", discoveryFailed()],
    ["bots and tasks failed, the gateway not ready", discoveryFailed(DISCOVERY_NOT_READY)],
    ["loaded", connected()],
  ];
  const tasks: [string, Transcript | undefined][] = [
    ["no task open", undefined],
    ["its live updates not started", unsubscribed()],
    ["its reload failed", failedReload],
    ["read again after Try again", unsubscribed({ status: "loading", error: null })],
  ];

  it("in the strip, in every phase, whatever bots, tasks and the open task are doing", () => {
    let checked = 0;
    for (const [, load] of loads)
      for (const [, task] of tasks)
        for (const phase of ["none", "dropped", "synced"] as SyncPhase[]) {
          const shown = stripFor(withTask(load, task), phase, task ? KEY : null);
          for (const words of [shown?.text, shown?.short, shown?.more])
            expect(words ?? "").not.toMatch(OFFLINE);
          checked += 1;
        }
    expect(checked).toBe(48);
  });

  it("on the Settings button, on Home's rows and in a running task's line", () => {
    for (const [name, load] of loads) {
      expect(gatewayState(load.connection), name).toBe("connected");
      const button = draw(() => SettingsButton({ state: load, onPress: () => {} }));
      expect(byId(button, "settings-button")?.props.accessibilityLabel, name).toBe(
        `Settings. Gateway ${GATEWAY_APPEARANCE.connected.label.toLowerCase()}.`,
      );
      const rows = homeModel(
        { ...load, tasksByBot: load.discovery.status === "ready" ? { otto: [TASK] } : {} },
        {},
        0,
      ).rows;
      expect(rows.map((row) => `${row.preview} ${row.spoken}`).join(" "), name).not.toMatch(
        OFFLINE,
      );
      for (const [taskName, task] of tasks) {
        if (!task) continue;
        const run = newRun("run-1", { state: "running", origin: "local", bound: true }, 1);
        const screen = draw(chat(withTask(load, { ...task, runs: [run] })));
        const line = strings(byId(screen, "running-text")).join(" ");
        expect(line, `${name}, ${taskName}`).not.toBe("");
        expect(line, `${name}, ${taskName}`).not.toMatch(OFFLINE);
        expect(strings(screen).join(" "), `${name}, ${taskName}`).not.toMatch(OFFLINE);
      }
    }
  });
});

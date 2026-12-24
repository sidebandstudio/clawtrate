// One H1 in the conversation (#2688): with a task open, its name (the task's title, or the bot's
// name in its main conversation) in every state, first in its transcript, and the state's own words
// under it; with none open, the screen's own words. Drawn by the real Conversation.
import {
  emptyActivity,
  initialState,
  type Bot,
  type BotHome,
  type BotTeam,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Conversation } from "../src/Conversation.tsx";

// A store read with no server snapshot of its own reads the client's (a bot's saved job).
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return {
    ...react,
    useSyncExternalStore: <T>(
      subscribe: (listener: () => void) => () => void,
      get: () => T,
      server?: () => T,
    ) => react.useSyncExternalStore(subscribe, get, server ?? get),
  };
});
// The server renderer can't draw Conversation's composer portal (#2011): draw it in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
// Markup renders have no browser storage or external-store subscriptions: defaults for device switches.
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [false, () => {}],
  useShowThinking: () => [false, () => {}],
}));
vi.mock("../src/task-model.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useModelChanges: () => [],
  useRunEffortsVersion: () => 0,
}));
vi.mock("../src/actions/view-state.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useView: (_task: string, _key: string, fallback: unknown) => [fallback, () => {}],
}));

const KEY = "agent:otto:disk-space";
const T0 = 1_795_000_000_000;
const bot = { id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot;
const task = {
  key: KEY,
  botId: "otto",
  title: "Disk space",
  status: "idle",
  updatedAt: T0,
} as unknown as Task;
const main = { ...task, key: "agent:otto:main", title: "Main", isMain: true } as Task;
const info: HostInfo = { kind: "desktop", version: "0.1.0" };

const transcriptOf = (
  status: Transcript["status"],
  words: string[] = [],
  error: string | null = null,
): Transcript =>
  ({
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: KEY,
    status,
    items: words.map((text, n) => ({
      id: `m-${n}`,
      role: n % 2 === 0 ? "user" : "assistant",
      timestamp: T0 + n,
      model: null,
      blocks: [{ kind: "text", text }],
    })),
    error,
    hasMore: false,
    live: null,
    loadedAt: T0,
  }) as unknown as Transcript;

type Drawn = {
  task?: Task | null;
  bot?: Bot | undefined;
  transcript?: Transcript | undefined;
  openError?: string | null;
  online?: boolean;
  connection?: Partial<ConnectionState>;
  taskCount?: number;
  firstConversation?: boolean;
  botHomes?: BotHome[];
  botTeams?: BotTeam[];
  setupAsk?: { state: "unasked"; ask: () => void; drop: () => void } | null;
};

/** The real Conversation, as HTML. */
function drawn(options: Drawn): string {
  const shown = options.task === undefined ? task : options.task;
  const connection: ConnectionState = {
    ...initialState.connection,
    status: "connected",
    canOperate: true,
    ...options.connection,
  };
  const transcript = options.transcript;
  const state: ClawtrateState = {
    ...initialState,
    connection,
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [bot],
    ...(options.botHomes && { botHomes: options.botHomes }),
    ...(options.botTeams && { botTeams: options.botTeams }),
    tasksByBot: { otto: shown ? [shown] : [] },
    transcripts: shown && transcript ? { [shown.key]: transcript } : {},
  };
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: () => Promise.reject(new Error("not in this test")),
  } as unknown as ClawtrateBridge;
  vi.stubGlobal("document", { documentElement: { dataset: {} }, createElement: () => ({}) });
  try {
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(Conversation, {
          task: shown,
          bot: "bot" in options ? options.bot : bot,
          taskCount: options.taskCount ?? (shown ? 1 : 0),
          discovery: state.discovery,
          transcript,
          openError: options.openError ?? null,
          panelOpen: false,
          onTogglePanel: () => {},
          onOpenPanel: () => {},
          onBack: () => {},
          onReload: () => {},
          strip: null,
          refreshNote: false,
          interactive: true,
          connection,
          online: options.online ?? true,
          current: true,
          granted: false,
          ...(options.firstConversation ? { firstConversation: true } : {}),
          ...(options.setupAsk ? { setupAsk: options.setupAsk } : {}),
        }),
      }),
    ).replaceAll("&#x27;", "'");
  } finally {
    vi.unstubAllGlobals();
  }
}

/** Each H1 drawn: its words, whether it is hidden, and whether it is first in the transcript. */
function headings(html: string) {
  return [...html.matchAll(/<h1([^>]*)>([^<]*)<\/h1>/g)].map(([whole, attrs, words]) => ({
    words,
    hidden: attrs!.includes("visually-hidden"),
    taskLine: attrs!.includes("task-line"),
    firstInTranscript: new RegExp(
      `data-testid="transcript"[^>]*><div class="transcript-inner"[^>]*>${escape(whole)}`,
    ).test(html),
  }));
}
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const h2s = (html: string) => [...html.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map(([, w]) => w);

describe("with a task open, its name is the conversation's one H1 in every state", () => {
  const states: [string, Drawn, string | null, boolean][] = [
    ["its messages", { transcript: transcriptOf("ready", ["Hello", "Hi."]) }, null, false],
    ["loading", { transcript: transcriptOf("loading") }, null, false],
    ["empty", { transcript: transcriptOf("ready") }, "Nothing here yet", true],
    [
      "empty, its first conversation",
      { transcript: transcriptOf("ready"), firstConversation: true },
      "Send a message to start",
      true,
    ],
    [
      "waiting for its machine",
      { transcript: undefined, online: false, connection: { status: "error" } },
      "Waiting for the gateway",
      true,
    ],
    [
      "couldn't open",
      { transcript: undefined, openError: "Refused." },
      "Could not load this conversation",
      true,
    ],
    [
      "its history failed",
      { transcript: transcriptOf("error", [], "Broke.") },
      "Could not load this conversation",
      true,
    ],
    [
      "the set-up ask",
      {
        transcript: transcriptOf("ready"),
        setupAsk: { state: "unasked", ask: () => {}, drop: () => {} },
      },
      "Otto hasn't been asked to set itself up yet.",
      true,
    ],
  ];
  for (const [name, options, words, hidden] of states)
    it(name, () => {
      const html = drawn(options);
      expect(headings(html)).toEqual([
        { words: "Disk space", hidden, taskLine: true, firstInTranscript: true },
      ]);
      if (words !== null) expect(h2s(html)).toContain(words);
    });

  it("a bot's main conversation: the bot's name, for screen readers only, empty or not", () => {
    for (const transcript of [transcriptOf("ready"), transcriptOf("ready", ["Hello", "Hi."])]) {
      const html = drawn({ task: main, transcript });
      expect(headings(html)).toEqual([
        { words: "Otto", hidden: true, taskLine: true, firstInTranscript: true },
      ]);
    }
  });
});

describe("with no task open, the screen's own words are its one H1", () => {
  it("pick a task, no tasks yet, no bots", () => {
    for (const [options, words] of [
      [{ task: null, taskCount: 1 }, "Pick a task"],
      [{ task: null, taskCount: 0 }, "No tasks yet"],
      [{ task: null, bot: undefined }, "No bots to show"],
    ] as const) {
      const html = drawn(options);
      expect(headings(html).map(({ words: w, taskLine }) => ({ w, taskLine }))).toEqual([
        { w: words, taskLine: false },
      ]);
    }
  });
});

describe("the computer's name under the bot's, where the app shows more than one", () => {
  const home = (name: string, kind: "here" | "code") => [
    {
      id: kind,
      name,
      kind,
      current: true,
      connected: true,
      bots: [bot],
      tasksByBot: {},
    } as BotHome,
  ];
  /** The heading's name as spoken, its tooltip, and the computer it shows. */
  const pill = (options: Drawn) => {
    const html = drawn({ transcript: transcriptOf("ready"), ...options });
    const [, attrs] = /<button([^>]*class="title-pill"[^>]*)>/.exec(html)!;
    return [
      /aria-label="([^"]*)"/.exec(attrs!)?.[1],
      / title="([^"]*)"/.exec(attrs!)?.[1],
      /<bdi class="title-pill-machine">([^<]*)</.exec(html)?.[1],
    ];
  };

  it("#5163: this computer's has a capital there, and a name a person gave stays as it is", () => {
    expect(pill({ botHomes: home("this Mac", "here") })).toEqual([
      "Otto, This Mac, Disk space. Show details.",
      "Otto · This Mac · Disk space",
      "This Mac",
    ]);
    for (const kind of ["here", "code"] as const)
      expect(pill({ botHomes: home("this old Mac", kind) })).toEqual([
        "Otto, this old Mac, Disk space. Show details.",
        "Otto · this old Mac · Disk space",
        "this old Mac",
      ]);
  });

  it("#5163: a team's heading has it too", () => {
    const team = { id: "team-1", name: "House", leadId: "otto", members: [] } as unknown as BotTeam;
    const chat = {
      ...task,
      teamChat: { teamId: "team-1", route: "lead", botIds: ["otto"] },
    } as unknown as Task;
    const on = (botHomes: BotHome[]) => pill({ task: chat, botTeams: [team], botHomes });
    const [spoken, tooltip, shown] = on(home("this Mac", "here"));
    expect(spoken).toContain(", This Mac.");
    expect(tooltip).toMatch(/ · This Mac$/);
    expect(shown).toBe("This Mac");
    const [theirs, title, name] = on(home("this old Mac", "code"));
    expect(theirs).toContain(", this old Mac.");
    expect(title).toMatch(/ · this old Mac$/);
    expect(name).toBe("this old Mac");
  });
});

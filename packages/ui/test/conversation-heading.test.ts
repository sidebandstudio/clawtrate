// One H1 in the conversation (#2688): with a task open, its name (the task's title, or the bot's
// name in its main conversation) in every state, first in its transcript, and the state's own words
// under it; with none open, the screen's own words. Drawn by the real Conversation.
import {
  emptyActivity,
  initialState,
  STARTER_BOTS,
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
import {
  chatExample,
  FIRST_REQUEST_EXAMPLE,
  NO_JOB_EXAMPLE,
  STARTER_EXAMPLES,
} from "../src/bots/first-request.ts";
import { Conversation } from "../src/Conversation.tsx";
import { writeDraft } from "../src/kept-drafts.ts";
import { draftScopeOf } from "../src/legacy-drafts.ts";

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
  bots?: readonly Bot[];
  transcript?: Transcript | undefined;
  openError?: string | null;
  online?: boolean;
  connection?: Partial<ConnectionState>;
  taskCount?: number;
  /** The bot's listed tasks; the open one alone unless said. */
  tasks?: Task[];
  firstConversation?: boolean;
  botHomes?: BotHome[];
  botTeams?: BotTeam[];
  setupAsk?: { state: "unasked"; ask: () => void; drop: () => void } | null;
  /** What the engine says of the agents and of the bot's own. */
  runsOn?: Partial<Pick<ClawtrateState, "accounts" | "engineAgents" | "workMachines">>;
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
    bots: [...(options.bots ?? [bot])],
    ...options.runsOn,
    ...(options.botHomes && { botHomes: options.botHomes }),
    ...(options.botTeams && { botTeams: options.botTeams }),
    tasksByBot: { otto: options.tasks ?? (shown ? [shown] : []) },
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

describe("#5716: a new bot's empty chat offers an example of a first message", () => {
  const offers = (options: Drawn) =>
    drawn({ task: main, transcript: transcriptOf("ready"), ...options }).includes(
      '<button type="button" class="button">Fill in an example</button>',
    );

  it("#5716: in the main chat of a bot nobody has written to, also first setup's", () => {
    expect(offers({})).toBe(true);
    expect(offers({ firstConversation: true })).toBe(true);
  });

  it("#5716: not once the chat holds a message, or in one of the bot's tasks", () => {
    expect(offers({ transcript: transcriptOf("ready", ["Hello"]) })).toBe(false);
    expect(offers({ task })).toBe(false);
  });

  it("#5716: not for a bot that has another task, listed or archived", () => {
    expect(offers({ tasks: [main, task] })).toBe(false);
    expect(offers({ bot: { ...bot, archivedTasks: 1 } })).toBe(false);
  });

  it("#5716: not while the field holds words, and again once it is empty", () => {
    const key = `${draftScopeOf(initialState.connection) ?? ""}|${main.key}`;
    writeDraft(key, "Hello");
    expect(offers({})).toBe(false);
    writeDraft(key, "");
    expect(offers({})).toBe(true);
  });

  it("#5716: not where this person can't write, or the bot waits to be asked to set up", () => {
    expect(offers({ task: { ...main, cantWrite: true } as Task })).toBe(false);
    expect(offers({ setupAsk: { state: "unasked", ask: () => {}, drop: () => {} } })).toBe(false);
  });

  it("#5716: the example is the starter's own, one for any job, or one for a bot without a job", () => {
    for (const { id, job } of STARTER_BOTS) {
      expect(chatExample(job)).toBe(STARTER_EXAMPLES[id]);
      expect(chatExample(`${job} And my mail.`)).toBe(FIRST_REQUEST_EXAMPLE);
    }
    expect(chatExample("Plans my week.")).toBe(FIRST_REQUEST_EXAMPLE);
    for (const none of [null, undefined, ""]) expect(chatExample(none)).toBe(NO_JOB_EXAMPLE);
  });
});

describe("#6641: a new bot's empty chat says what it does by itself and when it asks", () => {
  const on = (provider: string, account: object = {}) =>
    ({
      engineAgents: [
        { agent: "claude", canAskFirst: true },
        { agent: "codex", canAskFirst: true },
        { agent: "opencode", canAskFirst: true },
        { agent: "kiro", canAskFirst: false },
      ],
      accounts: {
        ...initialState.accounts,
        accounts: [{ id: provider, provider, ...account }],
        bindings: [{ botId: "otto", provider, account: provider }],
      },
    }) as unknown as NonNullable<Drawn["runsOn"]>;
  const said = (more: Partial<Bot>, options: Drawn = {}) =>
    /<p class="empty-does" data-testid="does-by-itself">([^<]*)<\/p>/.exec(
      drawn({
        task: main,
        transcript: transcriptOf("ready"),
        runsOn: on("claude"),
        bot: { ...bot, ...more },
        ...options,
      }),
    )?.[1];
  const ASKS =
    "Otto can answer and read most files in its folder by itself. It asks before it changes files " +
    "or runs a command";
  const FREE =
    "Otto can read and change files and run commands without asking. " +
    "Some things, such as deleting a bot, still need a yes.";

  it("#6641: with asking on and off, also in first setup's chat, and never names what is left out", () => {
    const asksWithout = "While Otto asks before changes, it can't hand parts of its work on.";
    for (const firstConversation of [false, true]) {
      expect(said({ permissions: "ask", asksWithout }, { firstConversation })).toBe(
        `${ASKS} that changes something, unless that was already allowed.`,
      );
      expect(said({ permissions: "full" }, { firstConversation })).toBe(FREE);
    }
    const computer =
      "Otto can answer by itself and read most files on the computer it runs on. " +
      "It asks before it changes files or runs a command";
    expect(said({ permissions: "ask", asksWithout }, { runsOn: on("opencode") })).toBe(
      `${computer}.`,
    );
    expect(said({ permissions: "ask" }, { runsOn: on("codex") })).toBe(
      `${computer} that changes something, unless that was already allowed.`,
    );
  });

  it("#6641: no promise of full access on a computer that no longer allows it", () => {
    const there = (limited?: true) =>
      ({
        ...on("opencode"),
        workMachines: [{ id: "studio", asksNotYet: { agents: ["opencode"], limited } }],
      }) as unknown as NonNullable<Drawn["runsOn"]>;
    const away = { permissions: "full", worksOn: "studio" } as const;
    expect(said(away, { runsOn: there() })).toBe(FREE);
    expect(said(away, { runsOn: there(true) })).toBeUndefined();
  });

  it("#6641: the bot's rules keep either setting from promising more", () => {
    const askFirst = ["shell"];
    expect(said({ permissions: "full", askFirst })).toBe(
      "Otto works without asking, but its rules can still stop it or make it ask. " +
        "Some things, such as deleting a bot, still need a yes.",
    );
    expect(said({ permissions: "ask", askFirst })).toContain(
      "Its rules can also stop it or make it ask.",
    );
  });

  it("#6641: an agent that decides by itself is said to, whatever the setting", () => {
    for (const permissions of ["ask", "full"] as const)
      expect(said({ permissions }, { runsOn: on("kiro") })).toBe(
        "Kiro decides by itself when it asks.",
      );
  });

  it("#6641: nothing where it isn't known, or the bot can't ask there yet", () => {
    expect(said({})).toBeUndefined();
    expect(said({ permissions: "ask" }, { runsOn: {} })).toBeUndefined();
    for (const cant of [{ asksNotYet: true }, { programNeeds: "asks" }]) {
      const runsOn = on("opencode", cant);
      expect(said({ permissions: "ask" }, { runsOn })).toBeUndefined();
      expect(said({ permissions: "full" }, { runsOn })).toBe(FREE);
    }
  });

  it("#6641: not once someone has written to the bot, there or in another task", () => {
    const permissions = "ask";
    expect(said({ permissions }, { transcript: transcriptOf("ready", ["Hello"]) })).toBeUndefined();
    expect(said({ permissions }, { tasks: [main, task] })).toBeUndefined();
    expect(said({ permissions, archivedTasks: 1 })).toBeUndefined();
  });
});

describe("with no task open, the screen's own words are its one H1", () => {
  it("#7270: when the unfinished copy was replaced the person can pick a bot", () => {
    const html = drawn({ task: null, bot: undefined, bots: [bot] });
    expect(headings(html).map(({ words }) => words)).toEqual(["Choose a bot"]);
  });

  it("pick a task, no tasks yet, no bots", () => {
    for (const [options, words] of [
      [{ task: null, taskCount: 1 }, "Pick a task"],
      [{ task: null, taskCount: 0 }, "No tasks yet"],
      [{ task: null, bot: undefined, bots: [] }, "No bots to show"],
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

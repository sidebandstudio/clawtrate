// The main window and a task on the engine: what only a gateway answers is not drawn (the Computer
// tab, Request access, the rail button's "Open the gateway menu."), and on a gateway everything is
// as it was.
import {
  emptyActivity,
  initialState,
  newRun,
  type Bot,
  type CatalogModel,
  type ClawtrateBridge,
  type ClawtrateState,
  type Run,
  type TaskFileList,
  type Transcript,
  type WorkMachine,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { stampTime } from "../src/format.ts";
import { RunEnding } from "../src/LiveTurn.tsx";
import { settingEntries } from "../src/search/SearchPalette.tsx";
import { SETTINGS_SECTIONS } from "../src/Settings.tsx";
import { Shell } from "../src/Shell.tsx";
import { engineLimitSentence } from "../src/work/files-format.ts";
import { checkoutCompared, Reader, type ReaderSource } from "../src/work/Reader.tsx";

// Drawn once on the server: a store's snapshot is its current one.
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

// The server renderer can't draw Conversation's composer portal: draw it in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));

const TASK = "agent:ada:main";

/** An added subscription that lists a model of its own, and the bot on it. */
const OWN = {
  accounts: [
    {
      ...{ id: "codex:w1", provider: "codex", subscription: "w1", title: "Work" },
      models: [
        { provider: "codex", id: "gpt-c", name: "GPT C", available: true, supportsFast: true },
      ],
    },
  ],
  bindings: [{ botId: "ada", provider: "codex", account: "codex:w1" }],
} as unknown as Pick<ClawtrateState["accounts"], "accounts" | "bindings">;

/** One bot on its main task, the Work pane open on the tab kept from before: Computer. */
function stateOn(engine: boolean, may: { write: boolean }): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayUrl: "ws://127.0.0.1:1/ws",
      gatewayId: "g1",
      target: 1,
      connectedAt: 9,
      serverVersion: "2026.12.1",
      canOperate: may.write,
      canAnswer: may.write,
      canApprove: may.write,
      canManage: may.write,
      ...(engine ? { engine: true as const, computer: "this Mac" } : {}),
    },
    discovery: { ...initialState.discovery, status: "ready", partial: false },
    bots: [
      {
        id: "ada",
        name: "Ada",
        emoji: null,
        avatarUrl: null,
        theme: null,
        model: null,
        isDefault: false,
      },
    ],
    tasksByBot: {
      ada: [
        {
          key: TASK,
          botId: "ada",
          sessionId: "s1",
          title: "Main",
          preview: null,
          updatedAt: 1,
          status: "idle",
          unread: false,
          isMain: true,
        },
      ],
    },
  };
}

function draw(
  engine: boolean,
  may = { write: true },
  change: (state: ClawtrateState) => ClawtrateState = (state) => state,
): string {
  const state = change(stateOn(engine, may));
  const bridge = {
    send: () => Promise.resolve(),
    invoke: () => new Promise(() => {}),
    getState: () => state,
    subscribe: () => () => {},
    info: { readOnly: false },
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Shell, {
        state,
        info: { readOnly: false } as never,
        theme: "dark",
        onTheme: () => {},
        bubbles: "on",
        onBubbles: () => {},
        onOpenSettings: () => {},
      } as never),
    }),
  );
}

const kept: Record<string, string> = {
  "clawtrate.panel": "open",
  "clawtrate.workTab": "computer",
  "clawtrate.selection": JSON.stringify({ bot: "ada", task: TASK }),
};

beforeAll(() => {
  vi.stubGlobal("document", {
    activeElement: null,
    documentElement: { dataset: {} },
    createElement: () => ({}),
  });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept[key] ?? null,
    setItem: () => {},
    removeItem: () => {},
  });
});
afterAll(() => vi.unstubAllGlobals());

describe("the main window and a task on the engine", () => {
  it("#3970: opening Work keeps the gear's target without building the hidden settings page", () => {
    const html = draw(true);
    expect(html).toContain('aria-controls="work-tabpanel-settings"');
    expect(html).toContain('id="work-tabpanel-settings"');
    expect(html).not.toContain('data-testid="bot-settings"');
  });

  it("has no Computer tab, and a pane kept on it opens on Details", () => {
    const html = draw(true);
    expect(html).toContain('id="work-tab-details"');
    expect(html).not.toContain('id="work-tab-computer"');
    expect(html).not.toContain('id="work-tabpanel-computer"');
    expect(html).toMatch(/id="work-tab-details"[^>]*aria-selected="true"/);
  });

  it("names the rail's connection by the computer the bots run on, and that it runs", () => {
    const html = draw(true);
    expect(html).toContain(
      '<button type="button" class="gateway-pill" aria-haspopup="menu" aria-expanded="false" aria-label="This Mac, running.">',
    );
    expect(html).toContain("<strong>This Mac</strong><span>Running</span>");
    expect(html).not.toContain("127.0.0.1");
    // A paired app is told the computer's name.
    const paired = draw(true, undefined, (state) => ({
      ...state,
      connection: { ...state.connection, computer: "studio-mini" },
    }));
    expect(paired).toContain('aria-label="studio-mini, running."');
    expect(paired).toContain("<strong>studio-mini</strong><span>Running</span>");
  });

  it("offers Attach files on a message, as a gateway does", () => {
    const html = draw(true);
    expect(html).toContain('data-testid="composer-input"');
    expect(html).toContain('aria-label="Attach files"');
    expect(html).toContain('type="file"');
  });

  it("offers a task's model and effort in its Details, by the names the agent gives", () => {
    // The model menu measures the window it opens in.
    vi.stubGlobal("innerHeight", 900);
    const listed = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      accounts: {
        ...state.accounts,
        models: [
          {
            provider: "codex",
            id: "default",
            name: "Codex picks",
            available: true,
            levels: ["low", "high"],
            defaultLevel: "high",
            supportsFast: true,
          },
        ],
      },
      tasksByBot: {
        ada: state.tasksByBot.ada!.map((task) => ({
          ...task,
          inheritedModel: "codex/default",
          fast: { mode: false, from: "none" as const },
        })),
      },
    });
    const html = text(draw(true, undefined, listed));
    expect(html).toContain(
      'aria-label="Model: Codex picks" data-label="hidden" disabled="" data-testid="task-model-select"',
    );
    expect(html).toContain('data-testid="task-effort-select"');
    expect(html).toContain('data-testid="task-fast-mode-switch"');
    // Its own fast mode left on, on a model not in a list that names only the agent's own pick:
    // nothing is known of it, and there is no switch.
    const unlisted = (state: ClawtrateState): ClawtrateState => {
      const shown = listed(state);
      return {
        ...shown,
        tasksByBot: {
          ada: shown.tasksByBot.ada!.map((task) => ({
            ...task,
            modelOverride: "codex/gpt-old",
            fast: { mode: true, from: "task" as const, own: true },
          })),
        },
      };
    };
    expect(text(draw(true, undefined, unlisted))).not.toContain(
      'data-testid="task-fast-mode-switch"',
    );
    // #4240: with models listed, the switch stays while it is on, and says why it does nothing.
    const left = (fast: boolean, more: Partial<Bot> = {}, there?: CatalogModel[]) =>
      text(
        draw(true, undefined, (state) => {
          const shown = unlisted(state);
          const models = [
            ...shown.accounts.models,
            { ...shown.accounts.models[0]!, id: "gpt-old", name: "GPT Old", supportsFast: false },
          ];
          return {
            ...shown,
            accounts: { ...shown.accounts, models },
            workMachines: [
              { id: "m-mini", name: "Garden Mac", connected: true, lastSeenAt: 9 },
            ].map((each) => ({ ...each, ...(there && { models: there }) })),
            bots: shown.bots.map((bot) => ({ ...bot, ...more })),
            tasksByBot: {
              ada: shown.tasksByBot.ada!.map((task) => ({
                ...task,
                fast: { mode: fast, from: "task" as const, own: fast },
              })),
            },
          };
        }),
      );
    const said = "GPT Old has no fast mode, so runs go at the usual speed.";
    expect(left(true)).toContain(said);
    expect(left(true)).toMatch(/aria-checked="true"[^>]*data-testid="task-fast-mode-switch"/);
    expect(left(false)).not.toContain('data-testid="task-fast-mode-switch"');
    expect(left(true, { worksOn: "m-mini" })).not.toContain('data-testid="task-fast-mode-switch"');
    // For a bot on another computer, by that computer's list once it is known.
    const old = { provider: "codex", id: "gpt-old", name: "Old There", available: true };
    const there = [{ ...old, levels: [], defaultLevel: null, supportsFast: false }];
    expect(left(true, { worksOn: "m-mini" }, there)).toContain(
      "Old There has no fast mode, so runs go at the usual speed.",
    );
    // On a gateway the model goes by its id, as before.
    expect(text(draw(false, undefined, listed))).toContain('aria-label="Model: default"');
  });

  it("#4240: a task's Details names its bot's own subscription's model, with its fast mode", () => {
    const html = text(
      draw(true, undefined, (state) => ({
        ...state,
        accounts: { ...state.accounts, ...OWN },
        tasksByBot: {
          ada: state.tasksByBot.ada!.map((task) => ({
            ...task,
            inheritedModel: "codex/gpt-c",
            fast: { mode: false, from: "none" as const },
          })),
        },
      })),
    );
    expect(html).toContain('aria-label="Model: GPT C"');
    expect(html).toContain('data-testid="task-fast-mode-switch"');
  });

  it("offers Duplicate… and Export… in a bot's Settings on the engine, as on a gateway", () => {
    kept["clawtrate.workTab"] = "settings";
    try {
      for (const engine of [true, false]) {
        const html = draw(engine);
        expect(html).toContain('data-bs="duplicate-bot"');
        expect(html).toContain('data-bs="export-bot"');
      }
    } finally {
      kept["clawtrate.workTab"] = "computer";
    }
  });

  it("#6247: a bot on another computer has Duplicate… offered in its Settings, as one here has", () => {
    kept["clawtrate.workTab"] = "settings";
    try {
      const button = (html: string) => /<button[^>]*data-bs="duplicate-bot"[^>]*>/.exec(html)?.[0];
      const away = draw(true, undefined, (state) => ({
        ...state,
        workMachines: [
          { id: "machine-1", name: "Air", connected: true, lastSeenAt: 0, canDuplicate: true },
        ],
        bots: state.bots.map((bot) => ({
          ...bot,
          worksOn: "machine-1",
          createdAt: 1,
          botSequence: 1,
        })),
      }));
      for (const html of [draw(true), away]) {
        expect(button(html)).toBeDefined();
        expect(button(html)).not.toContain("disabled");
      }
    } finally {
      kept["clawtrate.workTab"] = "computer";
    }
  });

  it("offers Change picture on the engine, as on a gateway", () => {
    expect(text(draw(true))).toContain('aria-label="Change Ada\'s picture"');
    expect(text(draw(false))).toContain('aria-label="Change Ada\'s picture"');
  });

  it("offers no Request access on a connection that only reads", () => {
    const html = draw(true, { write: false });
    expect(html).toContain('data-testid="access-bar"');
    expect(html).not.toContain("Request access");
    // The bar keeps its one line; nothing empty is left where the button was.
    expect(html).toContain("Read-only.");
  });
});

/** No bots yet: read and none listed, or still being read. */
const noBots =
  (status: "loading" | "ready") =>
  (state: ClawtrateState): ClawtrateState => ({
    ...state,
    bots: [],
    tasksByBot: {},
    discovery: { ...state.discovery, status },
  });

/** The page's text with its apostrophes as written. */
const text = (html: string) => html.replaceAll("&#x27;", "'");
const READS = { write: false };

describe("no bots on the engine", () => {
  it("says it is loading, and that there are none, without the gateway's lines", () => {
    const loading = text(draw(true, READS, noBots("loading")));
    expect(loading).toContain("<strong>Loading bots</strong></li>");
    expect(loading).toContain('<h1 tabindex="-1">Loading</h1>');
    expect(loading).not.toContain("Loading this gateway's bots.");
    const none = text(draw(true, READS, noBots("ready")));
    expect(none).toContain('<h1 tabindex="-1">No bots to show</h1>');
    expect(none).not.toContain("This gateway has no bots yet.");
  });

  it("keeps a gateway's lines in the conversation, and none in the rail", () => {
    const loading = text(draw(false, READS, noBots("loading")));
    expect(loading).toContain("<strong>Loading bots</strong></li>");
    expect(loading.split("Loading this gateway's bots.")).toHaveLength(2);
    expect(text(draw(false, READS, noBots("ready")))).toContain("<strong>No bots</strong></li>");
    expect(text(draw(false, READS, noBots("ready")))).toContain("This gateway has no bots yet.");
  });
});

describe("the same on a gateway", () => {
  it("keeps the Computer tab, open as it was kept", () => {
    const html = draw(false);
    expect(html).toMatch(/id="work-tab-computer"[^>]*aria-selected="true"/);
    expect(html).toContain('id="work-tabpanel-computer"');
  });

  it("keeps the rail's gateway menu", () => {
    expect(draw(false)).toContain('aria-label="127.0.0.1:1, connected. Open the gateway menu."');
    expect(draw(false)).toContain("<strong>127.0.0.1:1</strong><span>Connected</span>");
  });
});

describe("a task's turn errors and file changes on the engine", () => {
  const reason = "Codex Computer Use readiness failed: plugin/list timed out";
  /** The same Computer Use not-run twice in a row: the card offers its repair on a gateway. */
  function notRunCard(engine: boolean, canManage: boolean): string {
    const failed = (id: string, at: number): Run => ({
      ...newRun(id, { state: "running", origin: "local", bound: true }, at),
      state: "failed",
      outcomeKnown: true,
      endedAt: at + 300,
      error: { message: reason, kind: null },
    });
    const runs = [failed("run-1", 1_000), failed("run-2", 2_000)];
    const transcript = {
      ...emptyActivity,
      sessionKey: TASK,
      status: "ready",
      items: [],
      runs,
      error: null,
      hasMore: false,
    } as unknown as Transcript;
    const state = {
      ...initialState,
      connection: {
        ...initialState.connection,
        status: "connected",
        canManage,
        ...(engine ? { engine: true as const } : {}),
      },
    };
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: { getState: () => state, info: { readOnly: false } } as unknown as ClawtrateBridge,
        children: createElement(RunEnding, {
          run: runs[1]!,
          bot: { id: "ada", name: "Ada" } as Bot,
          transcript,
          taskKey: TASK,
        }),
      }),
    );
  }

  it("offers no Computer Use repair or admin request on a not-run card", () => {
    for (const canManage of [true, false]) {
      const html = notRunCard(true, canManage);
      expect(html).not.toContain("Turn off Computer Use");
      expect(html).not.toContain("Request admin access");
    }
    expect(notRunCard(false, true)).toContain("Turn off Computer Use on this gateway");
  });

  it("says the engine's words for a turn its agent wouldn't run on its model, once", () => {
    const words = "The agent would not run this model or effort. Pick another one and send again.";
    const card = (engine: boolean, choice?: string) => {
      const run: Run = {
        ...newRun("run-1", { state: "running", origin: "local", bound: true }, 1_000),
        state: "failed",
        outcomeKnown: true,
        reportedStartAt: 1_000,
        endedAt: 1_300,
        error: {
          ...{ message: words, kind: "model-refused" },
          ...(choice && { choice, subscription: "w1" }),
        },
      };
      const transcript = {
        ...emptyActivity,
        sessionKey: TASK,
        status: "ready",
        items: [],
        runs: [run],
        error: null,
        hasMore: false,
      } as unknown as Transcript;
      const state = {
        ...initialState,
        accounts: { ...initialState.accounts, ...(choice && OWN) },
        connection: {
          ...initialState.connection,
          status: "connected",
          ...(engine ? { engine: true as const } : {}),
        },
      };
      return text(
        renderToStaticMarkup(
          createElement(BridgeProvider, {
            bridge: {
              getState: () => state,
              info: { readOnly: false },
            } as unknown as ClawtrateBridge,
            children: createElement(RunEnding, {
              run,
              bot: { id: "ada", name: "Ada" } as Bot,
              transcript,
              taskKey: TASK,
            }),
          }),
        ),
      );
    };
    const engine = card(true);
    expect(engine).toContain("Ada couldn't finish");
    expect(engine).toContain(`<p class="turn-error-reason">${words}</p>`);
    expect(engine.split(words)).toHaveLength(2);
    expect(engine).not.toContain("refused the request");
    // #4240: the model it asked for, by the name its own subscription's list gives it.
    expect(card(true, "gpt-c")).toContain("The agent wouldn't run GPT C for this turn.");
    const gateway = card(false);
    expect(gateway).toContain("The model's provider refused the request.");
  });

  it("draws no Raw for a failed run on the engine; a gateway's keeps it", () => {
    const card = (engine: boolean) => {
      const run: Run = {
        ...newRun("run-1", { state: "running", origin: "local", bound: true }, 1_000),
        state: "failed",
        outcomeKnown: true,
        reportedStartAt: 1_000,
        endedAt: 1_300,
        error: { message: "", kind: "failed", raw: { holds: "chat-event", chars: 120 } },
      };
      const transcript = {
        ...emptyActivity,
        sessionKey: TASK,
        status: "ready",
        items: [],
        runs: [run],
        error: null,
        hasMore: false,
      } as unknown as Transcript;
      const state = {
        ...initialState,
        connection: {
          ...initialState.connection,
          status: "connected",
          ...(engine ? { engine: true as const } : {}),
        },
      };
      return renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge: {
            getState: () => state,
            info: { readOnly: false },
          } as unknown as ClawtrateBridge,
          children: createElement(RunEnding, {
            run,
            bot: { id: "ada", name: "Ada" } as Bot,
            transcript,
            taskKey: TASK,
          }),
        }),
      );
    };
    expect(card(true)).not.toMatch(/>Raw</);
    expect(card(false)).toMatch(/>Raw</);
  });

  it("doesn't compare a file in the task's checkout", () => {
    const list = { gitCheckout: true };
    expect(checkoutCompared({ kind: "task" }, list, { engine: true })).toBe(false);
    expect(checkoutCompared({ kind: "task" }, list, {})).toBe(true);
  });
});

describe("a task's Files tab", () => {
  it("draws the task's files and offers the bot's folder on the engine, as on a gateway", () => {
    kept["clawtrate.workTab"] = "files";
    try {
      for (const engine of [true, false]) {
        const html = draw(engine);
        expect(html).toMatch(/id="work-tab-files"[^>]*aria-selected="true"/);
        expect(html).toContain('data-testid="files"');
        // The bot's folder, offered as one row at the Library's foot, read by its full name.
        expect(html).toContain('aria-label="Ada&#x27;s workspace, all files, by folder"');
        expect(html).toContain('<span class="file-name">Workspace</span>');
        expect(html).not.toContain("available yet");
      }
    } finally {
      kept["clawtrate.workTab"] = "computer";
    }
  });
});

describe("a file opened from the Files tab on the engine", () => {
  const reading = (
    source: ReaderSource,
    list: TaskFileList | null = null,
    workMachines?: WorkMachine[],
    /** The other computer the bot works on now. */
    worksOn?: string,
  ) => {
    const on = stateOn(true, { write: true });
    const bots = on.bots.map((bot) => ({ ...bot, ...(worksOn && { worksOn }) }));
    const state = { ...on, bots, ...(workMachines && { workMachines }) };
    const bridge = {
      invoke: () => new Promise(() => {}),
      getState: () => state,
      subscribe: () => () => {},
    } as unknown as ClawtrateBridge;
    return renderToStaticMarkup(
      createElement(Reader, {
        bridge,
        source,
        bot: "Ada",
        transcript: undefined,
        list,
        now: 1,
        initialView: null,
        focusStep: null,
        backLabel: "Back",
        onBack: () => {},
        onShowInChat: () => {},
        announce: () => {},
        headingRef: { current: null },
      }),
    );
  };
  const path = "a\u0007b/notes.txt";

  it("names it and its folder only by the engine's names, never by its path", () => {
    const folder = reading({
      kind: "workspace",
      botId: "ada",
      path,
      name: "notes.txt",
      folder: "a\ufffdb",
      size: 12,
      key: TASK,
    });
    const listed = reading({ kind: "task", key: TASK, path }, {
      files: [{ path, workspacePath: "a\ufffdb/notes.txt", name: "notes.txt", kind: "modified" }],
    } as unknown as TaskFileList);
    for (const html of [folder, listed]) {
      expect(html).toContain('<p class="reader-meta">a\ufffdb</p>');
      expect(html).toContain("notes.txt");
      expect(html).not.toContain("\u0007");
    }
  });

  it("#9550: a changed file outside the bot's folder isn't read, and its words say how to get it", () => {
    const html = reading({
      kind: "task",
      key: TASK,
      path: "notes.txt",
      name: "notes.txt",
      folder: null,
    });
    expect(html).toContain(
      "notes.txt is outside Ada&#x27;s workspace, so it isn&#x27;t shown here. Ask Ada to send it.",
    );
    expect(html).toContain(
      '<dt>Folder</dt><dd title="Outside the workspace">Outside the workspace</dd>',
    );
    expect(html).not.toContain("The task&#x27;s folder");
    expect(html).not.toContain("no longer exists");
    // Nothing is opening: the file is never asked for.
    expect(html).not.toContain('aria-label="Opening');
  });

  const studio = { id: "m1", name: "Studio", connected: true, lastSeenAt: 1 };
  const there = {
    kind: "task",
    key: TASK,
    path: "report.md",
    name: "report.md",
    folder: null,
    worksOn: "m1",
    botId: "ada",
  } as const;

  it("#2531: a file the bot changed on another computer says it is there, and to ask the bot to send it", () => {
    // Connected or away, and before that computer has said whether it can send files.
    for (const machine of [
      studio,
      { ...studio, sendsFiles: true },
      { ...studio, sendsFiles: true, connected: false },
    ]) {
      const html = reading(there, null, [machine], "m1");
      expect(html).toContain("report.md is on Studio. Ask Ada to send it.");
      expect(html).not.toContain("workspace");
      expect(html).not.toContain('aria-label="Opening');
    }
  });

  it("#2531: ...and where Clawtrate is too old there to send files, to update it", () => {
    const html = reading(there, null, [{ ...studio, sendsFiles: false }], "m1");
    expect(html).toContain("Update Clawtrate on Studio to get files from there.");
    expect(html).not.toContain("Ask Ada");
    expect(html).not.toContain("workspace");
  });

  it("#2531: one there with the name of a file at home shows when it was changed there", () => {
    const row = { path: "report.md", name: "report.md", kind: "modified", missing: false };
    const at = Date.UTC(2026, 10, 9, 12);
    const files = [
      { ...row, workspacePath: "report.md", size: 5, updatedAt: at },
      { ...row, workspacePath: null, size: null, updatedAt: at + 86_400_000, worksOn: "m1" },
    ];
    const list = { files } as unknown as TaskFileList;
    expect(reading(there, list, [studio], "m1")).toContain(stampTime(at + 86_400_000));
  });

  it("#2531: ...and once the bot works at home or on a third computer, that it can't be opened here", () => {
    // Before "Update Clawtrate", which wouldn't help either.
    for (const machine of [studio, { ...studio, sendsFiles: false }])
      for (const now of [undefined, "m2"]) {
        const html = reading(there, null, [machine, { ...studio, id: "m2", name: "Mini" }], now);
        expect(html).toContain("report.md is on Studio, so it can&#x27;t be opened here.");
        expect(html).not.toContain("Update Clawtrate");
        expect(html).not.toContain("workspace");
      }
  });

  it("#2531: a file on a computer the app doesn't know is on another computer", () => {
    for (const machines of [undefined, [], [{ ...studio, id: "m2" }]])
      for (const now of [undefined, "m1", "m2"]) {
        const html = reading(there, null, machines, now);
        expect(html).toContain(
          "report.md is on another computer, so it can&#x27;t be opened here.",
        );
        expect(html).not.toContain("workspace");
      }
  });

  it("says why it can't show a file in its own words", () => {
    const limit = {
      code: "text-too-large",
      size: 6 * 1024 * 1024,
      limit: 5 * 1024 * 1024,
    } as const;
    expect(engineLimitSentence("big.log", limit)).toBe(
      "big.log is 6 MB. Files up to 5 MB are shown here.",
    );
    expect(engineLimitSentence("disk.img", { code: "not-text-or-media", mimeType: null })).toBe(
      "disk.img isn't text or a picture, so it can't be shown here.",
    );
  });
});

describe("Settings' parts on the engine", () => {
  it("offers search no words for what is hidden", () => {
    const engine = settingEntries(true);
    const words = engine.flatMap(([, name, line]) => [name, line ?? ""]).join(" ");
    for (const hidden of ["T3 Code", "OpenClaw", "budgets", "skills", "paired devices"])
      expect(words).not.toContain(hidden);
    // Each entry left keeps its name and, where it has one, its own line.
    expect(engine.map(([, name]) => name)).toEqual([
      "General",
      "Appearance",
      "Providers",
      "Usage",
      "Allowed without asking",
      "Computers",
      "Updates",
      "Advanced",
    ]);
    // Usage counts no tokens on the engine: found by its name alone.
    const usage = engine.find(([section]) => section === "usage")!;
    expect(usage[2]).toBeNull();
    // Computers has the desk's line, and is found by what it holds.
    const machines = engine.find(([section]) => section === "gateway")!;
    expect(machines[2]).toBe("Where your bots live, other computers, and phones");
    expect(machines[3]).toEqual([
      "computer",
      "machine",
      "server",
      "SSH",
      "phone",
      "iPhone",
      "pair",
      "devices",
      "your phone",
      "your iPhone",
    ]);
    // On a gateway, the sections as registered, in the list's order.
    expect(settingEntries(false).map((entry) => entry[0])).toEqual([
      "general",
      "appearance",
      "accounts",
      "usage",
      "gateway",
      "updates",
      "advanced",
    ]);
    for (const [section, name, line] of settingEntries(false))
      expect([name, line]).toEqual(SETTINGS_SECTIONS.find(([id]) => id === section)!.slice(1));
  });
});

describe("the engine's first launch on a clean Mac", () => {
  /** No bots and no computer yet, the owner's scopes not yet arrived: connecting, then welcomed. */
  const launch =
    (status: "connecting" | "connected", scopes: string[]) =>
    (state: ClawtrateState): ClawtrateState => {
      const connection = { ...state.connection, status, scopes };
      delete connection.computer;
      return { ...state, connection, bots: [], tasksByBot: {} };
    };

  it("draws the rail and its connection while connecting and once welcomed", () => {
    const connecting = draw(true, READS, launch("connecting", []));
    expect(connecting).toContain('aria-label="Bots"');
    // The rail's foot says the strip's wait.
    expect(connecting).toContain('aria-label="This computer, connecting."');
    for (const scopes of [[], ["owner", "operate", "manage"]]) {
      const welcomed = draw(true, READS, launch("connected", scopes));
      expect(welcomed).toContain('aria-label="Bots"');
      expect(welcomed).toContain('aria-label="This computer, running."');
    }
  });
});

// The main window and a task on the engine: what only a gateway answers is not drawn (the Computer
// tab, Request access, the full-control offer, the rail button's "Open the gateway menu."), and on a
// gateway everything is as it was.
import {
  emptyActivity,
  initialState,
  newRun,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
  type Run,
  type TaskFileList,
  type Transcript,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { AdminBar } from "../src/bots/parts.tsx";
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
      canWrite: may.write,
      canAnswer: may.write,
      canApprove: may.write,
      canAdmin: may.write,
      // A gateway's one-time offer; the engine never makes one, and its screen doesn't draw it.
      fullOffer: "offer",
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
            name: "Codex's default",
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
      'aria-label="Model: Codex\'s default" disabled="" data-testid="task-model-select"',
    );
    expect(html).toContain('data-testid="task-effort-select"');
    expect(html).toContain('data-testid="task-fast-mode-switch"');
    // Its own fast mode left on, on a model the list doesn't say can run fast: no switch.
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
    // On a gateway the model goes by its id, as before.
    expect(text(draw(false, undefined, listed))).toContain('aria-label="Model: default"');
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

  it("offers Change picture on the engine, as on a gateway", () => {
    expect(text(draw(true))).toContain('aria-label="Change Ada\'s picture"');
    expect(text(draw(false))).toContain('aria-label="Change Ada\'s picture"');
  });

  it("draws no full-control offer", () => {
    expect(draw(true)).not.toContain("full control");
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

  it("keeps the rail's gateway menu, the offer and Request access", () => {
    expect(draw(false)).toContain('aria-label="127.0.0.1:1, connected. Open the gateway menu."');
    expect(draw(false)).toContain("<strong>127.0.0.1:1</strong><span>Connected</span>");
    expect(draw(false)).toContain("full control");
    expect(draw(false, { write: false })).toContain("Request access");
  });
});

describe("a task's turn errors and file changes on the engine", () => {
  const reason = "Codex Computer Use readiness failed: plugin/list timed out";
  /** The same Computer Use not-run twice in a row: the card offers its repair on a gateway. */
  function notRunCard(engine: boolean, canAdmin: boolean): string {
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
        canAdmin,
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
    for (const canAdmin of [true, false]) {
      const html = notRunCard(true, canAdmin);
      expect(html).not.toContain("Turn off Computer Use");
      expect(html).not.toContain("Request admin access");
    }
    expect(notRunCard(false, true)).toContain("Turn off Computer Use on this gateway");
    expect(notRunCard(false, false)).toContain("Request admin access");
  });

  it("says the engine's words for a turn its agent wouldn't run on its model, once", () => {
    const words = "The agent would not run this model or effort. Pick another one and send again.";
    const card = (engine: boolean) => {
      const run: Run = {
        ...newRun("run-1", { state: "running", origin: "local", bound: true }, 1_000),
        state: "failed",
        outcomeKnown: true,
        reportedStartAt: 1_000,
        endedAt: 1_300,
        error: { message: words, kind: "model-refused" },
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
        expect(html).toContain('<span class="file-name">Ada&#x27;s workspace</span>');
        expect(html).not.toContain("available yet");
      }
    } finally {
      kept["clawtrate.workTab"] = "computer";
    }
  });
});

describe("a file opened from the Files tab on the engine", () => {
  const reading = (source: ReaderSource, list: TaskFileList | null = null) => {
    const state = stateOn(true, { write: true });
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

  it("says a changed file outside the bot's folder isn't shown, without reading it", () => {
    const html = reading({
      kind: "task",
      key: TASK,
      path: "notes.txt",
      name: "notes.txt",
      folder: null,
    });
    expect(html).toContain(
      "notes.txt is outside Ada&#x27;s workspace, so it isn&#x27;t shown here.",
    );
    expect(html).toContain(
      '<dt>Folder</dt><dd title="Outside the workspace">Outside the workspace</dd>',
    );
    expect(html).not.toContain("The task&#x27;s folder");
    expect(html).not.toContain("no longer exists");
    // Nothing is opening: the file is never asked for.
    expect(html).not.toContain('aria-label="Opening');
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
  const bar = (engine: boolean) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: { getState: () => initialState } as unknown as ClawtrateBridge,
        children: createElement(AdminBar, {
          connection: {
            ...initialState.connection,
            status: "connected",
            canWrite: true,
            ...(engine ? { engine: true as const } : {}),
          },
          info: { readOnly: false } as HostInfo,
          need: "Changing this needs admin access.",
        }),
      }),
    );

  it("draws no admin bar, which only asks for access", () => {
    expect(bar(true)).toBe("");
    expect(bar(false)).toContain("Changing this needs admin access.");
  });

  it("offers search no Computer section, and no words for what is hidden", () => {
    const engine = settingEntries(true);
    expect(engine.map(([section]) => section)).not.toContain("computer");
    const words = engine.flatMap(([, name, line]) => [name, line ?? ""]).join(" ");
    for (const hidden of ["T3 Code", "OpenClaw", "budgets", "skills", "paired devices"])
      expect(words).not.toContain(hidden);
    // Each entry left keeps its name and, where it has one, its own line.
    expect(engine.map(([, name]) => name)).toEqual([
      "Providers",
      "General",
      "Usage",
      "Machines",
      "Updates",
    ]);
    // Providers has no default model on the engine: found by its name alone.
    expect(engine[0]![2]).toBeNull();
    // Machines has the desk's line, and is found by what it holds.
    const machines = engine.find(([section]) => section === "gateway")!;
    expect(machines[2]).toBe("Where your bots live, other machines, and phones");
    expect(machines[3]).toEqual([
      "computer",
      "machine",
      "server",
      "SSH",
      "phone",
      "pair",
      "devices",
    ]);
    expect(settingEntries(false)).toEqual(SETTINGS_SECTIONS);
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
    expect(connecting).toContain('aria-label="This computer, reconnecting."');
    for (const scopes of [[], ["owner", "operate", "manage"]]) {
      const welcomed = draw(true, READS, launch("connected", scopes));
      expect(welcomed).toContain('aria-label="Bots"');
      expect(welcomed).toContain('aria-label="This computer, running."');
    }
  });
});

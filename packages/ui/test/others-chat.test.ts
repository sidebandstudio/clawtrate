// Another person's chat on an engine several share (#3617), drawn by the real Conversation: read
// here, with whose it is and New chat in the composer's place. Every name and text is invented.
import {
  emptyActivity,
  initialState,
  newRun,
  type Bot,
  type BotTeam,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type EngineLine,
  type HostInfo,
  type MemoryEntry,
  type MessageReaction,
  type OwnMark,
  type PersonShown,
  type Routine,
  type RoutineBrief,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { BriefReply } from "../src/brief/BriefReply.tsx";
import { type StopThere, type WaitingThere } from "../src/ClosedChat.tsx";
import { KnowledgePage } from "../src/bots/BotKnowledge.tsx";
import { OPTIONS } from "../src/bots/knowledge-words.ts";
import { CANT_ASK_WORDS } from "../src/whose.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, OpenTaskContext, type CardEnv } from "../src/cards/context.tsx";
import { Conversation } from "../src/Conversation.tsx";
import { EngineMemory } from "../src/memory/EngineMemory.tsx";
import { keepSheet, sheetKey } from "../src/kept-sheets.ts";
import { reactionName } from "../src/message-words.ts";
import { OthersChat } from "../src/OthersChat.tsx";
import { OpenSettings } from "../src/settings-close.ts";
import { taskMenuItems } from "../src/task-menu.ts";
import { TEAM_CHAT_WORDS } from "../src/TeamChat.tsx";
import { useEngineMachines } from "../src/setup/MachinesSection.tsx";

// The renderer the phone app's tests use, taken from where it is installed.
type Instance = {
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAllByType(type: string): Instance[];
};
type Renderer = {
  root: Instance;
  update(element: unknown): void;
  toJSON(): unknown;
  unmount(): void;
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: { createNodeMock(drawn: Instance): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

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

const KEY = "t1";
const T0 = 1_795_000_000_000;
const bot = { id: "ada", name: "Ada", role: "", status: "idle" } as unknown as Bot;
const info: HostInfo = { kind: "desktop", version: "0.1.0" };
const engine: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  engine: true,
  canOperate: true,
  canAnswer: true,
  canApprove: true,
  scopes: ["read", "operate", "manage"],
  computer: "Studio",
};
/** Nothing waits to be sent there. */
const waiting: WaitingThere = {
  messages: [],
  scope: null,
  place: { gatewayId: null, taskKey: KEY, sessionId: undefined },
  offline: false,
  takesBack: false,
};
const taskOf = (more: Partial<Task>) =>
  ({ key: KEY, botId: "ada", title: "Garden", status: "idle", updatedAt: T0, ...more }) as Task;
const transcript = {
  ...emptyActivity,
  linkedRuns: {},
  interSession: [],
  mcpTools: {},
  sessionKey: KEY,
  status: "ready",
  items: [
    {
      id: "m1",
      role: "assistant",
      timestamp: T0,
      model: null,
      blocks: [{ kind: "text", text: "The roses are in." }],
    },
  ],
  error: null,
  hasMore: false,
  live: null,
  loadedAt: T0,
} as unknown as Transcript;

/** The conversation of the chat, as HTML. */
function drawn(
  more: Partial<Task>,
  connection: Partial<ConnectionState> = {},
  change: Partial<Transcript> = {},
  held: Partial<ClawtrateState> = {},
  of: Partial<Bot> = {},
): string {
  const task = taskOf(more);
  const shownBot = { ...bot, ...of };
  const now = { ...engine, ...connection };
  const shown = { ...transcript, ...change };
  const state: ClawtrateState = {
    ...initialState,
    connection: now,
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [shownBot],
    tasksByBot: { ada: [task] },
    transcripts: { [KEY]: shown },
    ...held,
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
          task,
          bot: shownBot,
          taskCount: 1,
          discovery: state.discovery,
          transcript: shown,
          openError: null,
          panelOpen: false,
          onTogglePanel: () => {},
          onOpenPanel: () => {},
          onBack: () => {},
          onReload: () => {},
          onNewChat: async () => {},
          strip: null,
          refreshNote: false,
          interactive: now.canOperate,
          connection: now,
          online: now.status === "connected",
          current: true,
        }),
      }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
}

const BOX = 'class="composer-input';
const NEW_CHAT = ">New chat</button>";
const NOT_MARKED =
  "This device isn&#x27;t marked as yours, so it can&#x27;t write here. Mark it in Settings › Computers on Studio.";

it("#6499: the heading of a bot team's chat offers to schedule a message, also with words left once the team is gone", () => {
  const team = {
    ...{ id: "homes", name: "Homes", goal: null, example: null, leadBotId: "ada", revision: 1 },
    ...{ route: "lead", chatKey: KEY, members: [{ botId: "ada", role: "" }] },
  } as BotTeam;
  const teamChat = { teamId: "homes", route: "lead" as const, botIds: ["ada"], atWork: false };
  const can = { gatewayId: "e1", pairingId: "mine", canManage: true, teamRoutines: true };
  const offers = (more: Partial<Task>, botTeams: BotTeam[]) => {
    const html = drawn(more, can, {}, { botTeams });
    const heading = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    return heading.includes("Schedule a message…");
  };
  expect(offers({ teamChat }, [team])).toBe(true);
  expect(offers({ teamChat, cantWrite: true }, [team])).toBe(false);
  expect(offers({}, [])).toBe(false);
  const mode = { mode: "new", botId: "ada", team: { taskId: KEY, team } };
  const key = sheetKey("e1", "ada", "team-routine", KEY, can.pairingId);
  onTestFinished(() => keepSheet(key, null));
  keepSheet(key, { mode });
  expect(offers({}, [])).toBe(true);
});

describe("another person's chat on a shared engine", () => {
  it("#3617: it is read with whose it is and New chat where the message box would be, by the owner's name once they have one", () => {
    for (const [whose, name] of [
      [{ name: "Sam" }, "Sam"],
      [{ name: "Theo", owner: true as const }, "Theo"],
      [{ owner: true as const }, "the owner"],
    ] as const) {
      const html = drawn({ cantWrite: true, whose });
      expect(html).toContain(`This is ${name}&#x27;s chat. Only ${name} can write here.`);
      expect(html).toContain("The roses are in.");
      expect(html).toContain(NEW_CHAT);
      expect(html).not.toContain(BOX);
    }
  });

  it("#3617: with a bot that takes none of this person's messages either, only why stands there, with no New chat", () => {
    const cantAsk = CANT_ASK_WORDS.replaceAll("'", "&#x27;");
    for (const more of [
      { cantWrite: true, whose: { name: "Sam" } },
      { cantWrite: true },
    ] as const) {
      const html = drawn(more, {}, {}, {}, { cantChat: true });
      expect(html).toContain(cantAsk);
      expect(html).not.toContain("can write here");
      expect(html).not.toContain(NOT_MARKED);
      expect(html).not.toContain(NEW_CHAT);
      expect(html).not.toContain(BOX);
    }
  });

  it("#3617: what waits in another person's chat stands above whose it is, to cancel by whom may, never to edit or send", () => {
    const waits = (cantChange?: true) => {
      const from = { name: "Sam" };
      const message = {
        ...{ id: "w1", text: "And the bulbs.", mode: "queue", status: "queued", runId: null },
        ...{ messageSeq: null, leftAt: null, createdAt: 1, error: null, attachments: [] },
        ...{ from, ...(cantChange && { cantChange }) },
      } as unknown as Transcript["outbox"][number];
      const html = drawn({ cantWrite: true, whose: from }, {}, { runs: [], outbox: [message] });
      const shelf = html.slice(html.indexOf('aria-label="Waiting to send"'));
      expect(shelf.indexOf("And the bulbs.")).toBeGreaterThan(0);
      expect(shelf.indexOf("And the bulbs.")).toBeLessThan(shelf.indexOf("can write here"));
      return ["Edit", "Tell it now", "Cancel"].filter((each) =>
        shelf.includes(`>${each}</button>`),
      );
    };
    expect(waits()).toEqual(["Cancel"]);
    expect(waits(true)).toEqual([]);
  });

  it("#3617: a device nobody marked has no message box in a bot's first chat and reacts to nothing", () => {
    const connection = { onlyReads: true } as const;
    const first = drawn({ isMain: true }, connection, { items: [] });
    expect(first).toContain(NOT_MARKED);
    expect(first).not.toContain(BOX);
    const reactions = { m1: [{ emoji: "👍", mine: false, count: 1 }] };
    const items = [{ ...transcript.items[0]!, role: "user" as const, messageId: "m1" }];
    const badge = (more: Partial<Task>, on: Partial<ConnectionState>) =>
      /<(\w+)[^>]* class="reaction"/.exec(drawn(more, on, { reactions, items }))?.[1];
    expect(badge({ cantWrite: true, whose: { name: "Sam" } }, {})).toBe("button");
    expect(badge({ cantWrite: true }, connection)).toBe("span");
  });

  it("#9081: a read-only chat explains why there is no way to mark the device", () => {
    const html = drawn({ cantWrite: true }, { noDeviceMark: true });
    expect(html).toContain("No device can be marked as yours on Studio yet.");
    expect(html).not.toContain("Mark it in Settings");
    expect(html).not.toContain(BOX);
  });

  it("#3617: on a device nobody marked it says how to mark it, with no New chat", () => {
    const html = drawn({ cantWrite: true });
    expect(html).toContain(NOT_MARKED);
    expect(html).not.toContain(NEW_CHAT);
    expect(html).not.toContain(BOX);
  });

  /** A bridge that says of this device's mark what `mark` gives, once connected. */
  const marking = (mark: () => Promise<OwnMark>, connection = engine) => {
    const state = { ...initialState, connection };
    return {
      info,
      getState: () => state,
      subscribe: () => () => {},
      send: async () => {},
      invoke: vi.fn(({ type }: BridgeCommand) =>
        type === "ownMark" ? mark() : type === "machinesFound" ? Promise.resolve([]) : undefined!,
      ),
    } as unknown as ClawtrateBridge;
  };
  /** The bar's Stop there listens for its keys. */
  const keys = () => {
    vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
    onTestFinished(() => void vi.unstubAllGlobals());
  };
  const MARK = "Mark as yours";
  const words = (node: Instance | string): string =>
    typeof node === "string" ? node : node.children.map(words).join("");

  it("#9081: the open shared chat follows the last app closing and reopening", async () => {
    keys();
    const mark = vi.fn(async () => ({ kind: "offered", by: "app" }) as const);
    const bridge = marking(mark);
    const task = taskOf({ cantWrite: true });
    const bar = (connection: ConnectionState) =>
      createElement(OpenSettings.Provider, {
        value: vi.fn(),
        children: createElement(BridgeProvider, {
          bridge,
          children: createElement(OthersChat, {
            bot: "Ada",
            task,
            connection,
            stop: null,
            waiting,
            onNewChat: async () => {},
            onAnnounce: () => {},
          }),
        }),
      });
    let tree!: Renderer;
    await act(async () => {
      tree = create(bar(engine));
    });
    const buttons = () => tree.root.findAllByType("button").map(words);
    expect(buttons()).toEqual([MARK]);
    await act(async () => tree.update(bar({ ...engine, noDeviceMark: true })));
    expect(buttons()).toEqual([]);
    expect(words(tree.root)).toContain("No device can be marked as yours on Studio yet.");
    await act(async () => tree.update(bar(engine)));
    expect(mark).toHaveBeenCalledTimes(2);
    expect(buttons()).toEqual([MARK]);
    await act(() => tree.unmount());
  });

  it("#3617: a device nobody marked that can show its code has Mark as yours beside that, which opens its own row in Settings", async () => {
    keys();
    const opened = vi.fn();
    const said: string[] = [];
    const buttons = async (mark: () => Promise<OwnMark>, whose?: Task["whose"]) => {
      let tree!: Renderer;
      const task = taskOf({ cantWrite: true, ...(whose && { whose }) });
      const bar = { bot: "Ada", task, connection: engine, stop: null, waiting };
      await act(async () => {
        tree = create(
          createElement(OpenSettings.Provider, {
            value: opened,
            children: createElement(BridgeProvider, {
              bridge: marking(mark),
              children: createElement(OthersChat, {
                ...bar,
                onNewChat: async () => {},
                onAnnounce: () => {},
              }),
            }),
          }),
        );
      });
      const spans = tree.root.findAllByType("span").map(words);
      said.splice(0, said.length, ...spans.filter((text) => text.includes("marked as yours")));
      return tree.root.findAllByType("button");
    };
    const offered = async () => ({ kind: "offered", by: "terminal" }) as const;
    const [button, ...more] = await buttons(offered);
    expect([words(button!), more]).toEqual([MARK, []]);
    // Beside the button the sentence doesn't say where to mark it.
    expect(said).toEqual(["This device isn't marked as yours, so it can't write here."]);
    (button!.props.onClick as () => void)();
    expect(opened.mock.calls).toEqual([["gateway", false, "own-mark"]]);
    // Where it can't show one, the sentence stands alone.
    for (const mark of [
      async () => ({ kind: "none" }) as const,
      async () => ({ kind: "not-administrator" }) as const,
      () => Promise.reject(new Error("Not here.")),
    ]) {
      expect(await buttons(mark)).toEqual([]);
      expect(said).toEqual([
        "This device isn't marked as yours, so it can't write here. Mark it in Settings › Computers on Studio.",
      ]);
    }
    // Someone's own device has New chat there, and no such button.
    expect((await buttons(offered, { name: "Sam" })).map(words)).toEqual(["New chat"]);
  });

  it("#3617: opened for this device's own row, Settings shows the page of the computer the bots live on, with the keyboard on its button", async () => {
    let given: (mark: OwnMark) => void = () => {};
    const connection: ConnectionState = {
      ...engine,
      gatewayId: "gw",
      otherComputer: {
        name: "Studio",
        host: "studio.example.invalid",
        current: true,
        here: "this Mac",
      },
    };
    const bridge = marking(() => new Promise((resolve) => (given = resolve)), connection);
    const Page = () =>
      createElement(
        "main",
        null,
        useEngineMachines({
          ...{ active: true, connection, hereState: null, toNav: null, phoneAsk: 0 },
          ...{ onClose: () => {}, onPhone: () => {}, initialOwnMark: true },
        }).body,
      );
    const focused: string[] = [];
    const node = ({ props }: Instance) => ({
      querySelector: () => ({
        focus: () => focused.push(`${String(props["data-testid"])} button`),
      }),
    });
    let tree!: Renderer;
    await act(async () => {
      tree = create(createElement(BridgeProvider, { bridge, children: createElement(Page) }), {
        createNodeMock: node,
      });
    });
    expect(focused).toEqual([]);
    await act(async () => given({ kind: "offered", by: "terminal" }));
    expect(focused).toEqual(["own-mark button"]);
    expect(tree.root.findAllByType("button").map(words)).toContain(MARK);
    await act(() => tree.unmount());
  });

  it("#3617: one's own chat keeps its message box and says nothing of whose it is", () => {
    const html = drawn({});
    expect(html).toContain(BOX);
    expect(html).not.toContain("can write here");
    expect(html).not.toContain(NEW_CHAT);
  });

  it("#3617: a read-only device keeps its own words there, not New chat", () => {
    const html = drawn({ cantWrite: true, whose: { name: "Sam" } }, { canOperate: false });
    expect(html).toContain("Read-only.");
    expect(html).not.toContain(NEW_CHAT);
  });

  /** The chat with a report that has these reactions, and its badges alone. */
  const badges = (
    reactions: MessageReaction[],
    more: Partial<Task> = {},
    on: Partial<ConnectionState> = {},
  ): string => {
    const [item] = transcript.items;
    const blocks = [{ kind: "text" as const, text: "The roses are in.", messageId: "m1" }];
    const items = [{ ...item!, messageId: "m1", blocks }];
    const html = drawn(more, on, { items, reactions: { m1: reactions } });
    return /<div class="reactions".*?<\/div>/.exec(html)![0];
  };

  it("#3617: with one person on the engine a message's reactions are drawn as they were", () => {
    const own = [
      { emoji: "👍", count: 1, mine: true },
      { emoji: "🎉", count: 2, mine: false },
    ];
    expect(badges(own)).toBe(
      [
        '<div class="reactions" data-side="bot" data-testid="reactions" role="group" aria-label="Reactions">',
        '<button type="button" class="reaction" aria-pressed="true" aria-label="👍 1 reaction, yours among them. Remove yours" title="👍 1 reaction, yours among them. Remove yours" tabindex="-1" data-testid="reaction"><span aria-hidden="true">👍</span><span aria-hidden="true">1</span></button>',
        '<button type="button" class="reaction" aria-pressed="false" aria-label="🎉 2 reactions. Add yours" title="🎉 2 reactions. Add yours" tabindex="-1" data-testid="reaction"><span aria-hidden="true">🎉</span><span aria-hidden="true">2</span></button>',
        "</div>",
      ].join(""),
    );
  });

  it("#3617: with a team a reaction says who gave it, to a screen reader the same as on pointing at it", () => {
    const sam = { name: "Sam" };
    const html = badges([{ emoji: "👍", count: 2, mine: true, others: [sam] }]);
    const words = "👍 Sam and you. Remove yours";
    expect(html).toContain(`<button type="button" class="reaction" aria-pressed="true"`);
    expect(html).toContain(`aria-label="${words}"`);
    expect(html).toContain(`<span class="reaction-tip" aria-hidden="true">${words}</span>`);
    expect(html).toContain(`<span aria-hidden="true">2</span>`);
    expect(html).not.toContain("title=");
  });

  it("#3617: a device nobody marked is offered no React and no Mark as read or unread, and still says who reacted", () => {
    const sams = [{ emoji: "👍", count: 1, mine: false, others: [{ name: "Sam" }] }];
    const theirs = badges(sams, { cantWrite: true, whose: { name: "Sam" } });
    expect(theirs).toContain('aria-label="👍 Sam. Add yours"');
    const nobody = { onlyReads: true } as const;
    const nobodys = badges(sams, { cantWrite: true }, nobody);
    expect(nobodys).not.toContain("<button");
    expect(nobodys).toContain('aria-label="👍 Sam"');
    // The keyboard comes to who gave it, and to nothing that says no more than it shows.
    expect(nobodys).toContain('tabindex="-1"');
    const mine = [{ emoji: "👍", count: 1, mine: true }];
    expect(badges(mine, { cantWrite: true }, nobody)).not.toContain("tabindex");
    // Nor in a chat that is open but not listed, such as an archived one.
    expect(badges(sams, {}, nobody)).not.toContain("<button");
    expect(taskMenuItems({ cantWrite: true, whose: { name: "Sam" } }, true)).toContain("mark");
    expect(taskMenuItems({ cantWrite: true }, true)).not.toContain("mark");
    expect(taskMenuItems({}, true)).toContain("mark");
  });

  it("#3617: a reaction names up to three people, then two and how many more, with oneself among them", () => {
    const [sam, ana, kit] = ["Sam", "Ana", "Kit"].map((name) => ({ name }));
    const says = (count: number, others: PersonShown[], mine = false) =>
      reactionName({ emoji: "👍", count, mine, others }, true);
    expect(says(1, [sam!])).toBe("👍 Sam. Add yours");
    expect(says(2, [sam!], true)).toBe("👍 Sam and you. Remove yours");
    expect(says(3, [sam!, ana!, kit!])).toBe("👍 Sam, Ana and Kit. Add yours");
    expect(says(3, [sam!, ana!], true)).toBe("👍 Sam, Ana and you. Remove yours");
    expect(says(4, [sam!, ana!, kit!])).toBe("👍 Sam, Ana and 2 others. Add yours");
    expect(says(4, [sam!, ana!, kit!], true)).toBe("👍 Sam, Ana, you and 1 other. Remove yours");
    expect(says(5, [sam!, ana!, kit!], true)).toBe("👍 Sam, Ana, you and 2 others. Remove yours");
    expect(says(1, [{ owner: true }])).toBe("👍 The owner. Add yours");
    expect(says(2, [sam!, {}])).toBe("👍 Sam and someone else. Add yours");
    expect(reactionName({ emoji: "👍", count: 2, mine: true, others: [sam!] }, false)).toBe(
      "👍 Sam and you",
    );
  });

  it("#3617: New chat starts one a press, waits for the connection, and says why when it couldn't", async () => {
    keys();
    let end: (error?: Error) => void = () => {};
    const onNewChat = vi.fn(
      () =>
        new Promise<void>((done, fail) => {
          end = (error) => (error ? fail(error) : done());
        }),
    );
    const said: string[] = [];
    const bridge = marking(async () => ({ kind: "none" }));
    const bar = (connection: ConnectionState) =>
      createElement(BridgeProvider, {
        bridge,
        children: createElement(OthersChat, {
          bot: "Ada",
          task: taskOf({ cantWrite: true, whose: { name: "Sam" } }),
          connection,
          stop: null,
          waiting,
          onNewChat,
          onAnnounce: (text: string) => said.push(text),
        }),
      });
    let tree!: Renderer;
    await act(() => {
      tree = create(bar({ ...engine, status: "reconnecting" }));
    });
    expect(tree.root.findAllByType("button")[0]!.props.disabled).toBe(true);
    await act(() => tree.unmount());
    await act(() => {
      tree = create(bar(engine));
    });
    const press = () =>
      act(() => (tree.root.findAllByType("button").at(-1)!.props.onClick as () => void)());
    await press();
    await press();
    expect(onNewChat).toHaveBeenCalledTimes(1);
    await act(async () => end(new Error("The engine is busy.")));
    expect(said).toEqual([expect.stringContaining("start a chat with Ada")]);
    expect(JSON.stringify(tree.toJSON())).toContain("The engine is busy.");
    await press();
    expect(onNewChat).toHaveBeenCalledTimes(2);
    await act(async () => end());
    await act(() => tree.unmount());
  });

  const STOP = 'aria-label="Stop Ada"';
  const running = {
    runs: [newRun("run-1", { state: "running", origin: "local", bound: true }, T0)],
  } as Partial<Transcript>;

  it("#3617: whoever may stop a run finds Stop there while one goes, on a device nobody marked too", () => {
    const sams = { cantWrite: true, whose: { name: "Sam" } } as const;
    const html = drawn(sams, {}, running);
    expect(html).toContain(STOP);
    expect(html).toContain(NEW_CHAT);
    expect(drawn({ cantWrite: true }, {}, running)).toContain(STOP);
    // Not while nothing runs, nor where nothing can be sent.
    expect(drawn(sams)).not.toContain(STOP);
    expect(drawn(sams, { canOperate: false }, running)).not.toContain(STOP);
    expect(drawn(sams, { status: "reconnecting" }, running)).not.toContain(STOP);
  });

  it("#3617: a bot team's chat of someone else's has the team's Stop while anyone there is at work", () => {
    const team = {
      ...{ id: "garden", name: "Garden team", goal: null, leadBotId: "ada", example: null },
      ...{ revision: 1, route: "lead", chatKey: KEY, members: [{ botId: "ada", role: "" }] },
    } as BotTeam;
    const chat = (atWork: boolean) =>
      drawn(
        {
          cantWrite: true,
          whose: { name: "Sam" },
          teamChat: { teamId: "garden", route: "lead", botIds: ["ada"], atWork },
        },
        {},
        {},
        { botTeams: [team] },
      );
    const stop = `aria-label="${TEAM_CHAT_WORDS.stop("Garden team")}"`;
    expect(chat(true)).toContain(stop);
    expect(chat(false)).not.toContain(stop);
  });

  it("#3617: Stop there stops that run, keeps the keyboard on the bar, and says why when it couldn't", async () => {
    keys();
    let refuse: (error: Error) => void = () => {};
    const invoke = vi.fn(() => new Promise((_, fail) => (refuse = fail)));
    const state = { ...initialState, connection: engine };
    const bridge = {
      info,
      getState: () => state,
      subscribe: () => () => {},
      send: async () => {},
      invoke,
    } as unknown as ClawtrateBridge;
    const stop: StopThere = {
      name: "Stop Ada",
      command: { type: "stopRun", key: KEY, runId: "run-1" },
    };
    const told: string[] = [];
    const focused = vi.fn();
    let tree!: Renderer;
    await act(() => {
      tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(OthersChat, {
            bot: "Ada",
            task: taskOf({ cantWrite: true, whose: { name: "Sam" } }),
            connection: engine,
            stop,
            waiting,
            onNewChat: async () => {},
            onAnnounce: (text: string) => told.push(text),
          }),
        }),
        { createNodeMock: () => ({ focus: focused }) },
      );
    });
    const [button] = tree.root.findAllByType("button");
    expect(button!.props["aria-label"]).toBe("Stop Ada");
    await act(() => (button!.props.onClick as () => void)());
    expect(invoke.mock.calls).toEqual([[stop.command]]);
    expect(focused).toHaveBeenCalledTimes(1);
    expect(told).toEqual(["Stopping"]);
    await act(async () => refuse(new Error("The engine is busy.")));
    expect(JSON.stringify(tree.toJSON())).toContain("The engine is busy.");
    await act(() => tree.unmount());
  });

  it("#3617: a brief offers Answer for one's own question, and opens the task of someone else's", () => {
    const row = {
      text: "Ada asks which roses to order.",
      sources: [{ kind: "task", taskId: KEY, botId: "ada" }],
      answers: [{ taskId: KEY, turnId: "turn-1", requestId: "ask-1" }],
    };
    const brief = {
      ...{ routineId: null, title: "Monday brief", today: [], overnight: [] },
      ...{ needsYou: [row], read: { since: 0, bots: 1 } },
    } as unknown as RoutineBrief;
    const buttons = (more: Partial<Task>) => {
      const task = taskOf({ waitingFor: "question", ...more } as Partial<Task>);
      const state = {
        ...initialState,
        connection: engine,
        bots: [bot],
        tasksByBot: { ada: [task] },
      };
      const bridge = {
        info,
        getState: () => state,
        subscribe: () => () => {},
      } as unknown as ClawtrateBridge;
      const env = {
        bot,
        connection: engine,
        connected: true,
        taskKey: "home",
        transcript,
      } as unknown as CardEnv;
      const html = renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(CardEnvContext.Provider, {
            value: env,
            children: createElement(OpenTaskContext.Provider, {
              value: () => {},
              children: createElement(BriefReply, { brief, sentAt: null }),
            }),
          }),
        }),
      );
      return [...html.matchAll(/<button[^>]*>([^<]+)/g)].map(([, name]) => name);
    };
    expect(buttons({})).toEqual(["Answer", "1 source"]);
    expect(buttons({ openRequests: ["turn-1:ask-1"] })).toEqual(["Answer", "1 source"]);
    expect(buttons({ openRequests: ["turn-2:ask-1"] })).toEqual(["Open task", "1 source"]);
    expect(buttons({ cantWrite: true, whose: { name: "Sam" } })).toEqual(["Open task", "1 source"]);
  });

  const SAMS = { cantWrite: true, whose: { name: "Sam" } } as const;
  const MANAGES: Partial<ConnectionState> = {
    ...{ gatewayId: "gw", canManage: true, briefRoutines: true, routineGuards: true },
    ...{ proposalReceipts: true, botTeamProposals: true },
  };
  /** The chat with these items after its last message, as someone who may change bots sees it. */
  const withItems = (
    more: Partial<Task>,
    items: Partial<TranscriptItem>[],
    held: Partial<ClawtrateState> = {},
    told: Partial<ConnectionState> = {},
  ) =>
    drawn(
      more,
      { ...MANAGES, ...told },
      {
        items: [
          ...transcript.items,
          ...items.map((item, index) => ({
            ...{ id: `n${index}`, messageId: `n${index}`, role: "system", timestamp: T0 },
            ...{ model: null, blocks: [], ...item },
          })),
        ] as TranscriptItem[],
      },
      {
        routines: {
          ...initialState.routines,
          ...{ status: "loaded", revision: 1, omitted: 0, routines: [] },
        },
        ...held,
      },
    );

  it("#3617: a brief there has no Repeat this brief", () => {
    const routineBrief = {
      ...{ routineId: null, title: "Monday brief", today: [], overnight: [], needsYou: [] },
      read: { since: 0, bots: 1 },
    } as unknown as RoutineBrief;
    const blocks = [{ kind: "text" as const, text: "Your Monday." }];
    const brief: Partial<TranscriptItem> = { role: "assistant", blocks, routineBrief };
    expect(withItems({}, [brief])).toContain("Repeat this brief");
    const theirs = withItems(SAMS, [brief]);
    expect(theirs).toContain("Monday brief");
    expect(theirs).not.toContain("Repeat this brief");
    expect(theirs).not.toContain("Want this brief every weekday");
  });

  it("#3617: a bot's proposal there says what it proposed, with nothing to press, and who may save a bot team", () => {
    const proposed: EngineLine = {
      ...{ kind: "brief-proposed", botId: "ada", proposalId: "p1", routineId: null, change: null },
      ...{ days: [1, 2, 3, 4, 5], time: "08:00", timeZone: "UTC", phone: null, receipt: null },
    };
    const mine = withItems({}, [{ engineLine: proposed }]);
    expect(mine).toContain(">Turn on</button>");
    const theirs = withItems(SAMS, [{ engineLine: proposed }]);
    expect(theirs).toContain('data-testid="proposal-earlier"');
    expect(theirs).toContain("Ada proposed ");
    for (const pressed of [">Turn on</button>", ">Cancel</button>", "repeat-card"])
      expect(theirs).not.toContain(pressed);

    const team: EngineLine = {
      ...{ kind: "bot-team-proposed", botId: "ada", proposalId: "p2", teamId: null },
      ...{ revision: null, receipt: null },
      team: {
        ...{ name: "Garden team", goal: null, leadBotId: "ada", route: "lead" },
        members: [{ botId: "ada", name: "Ada", role: "Leads." }],
      },
    } as unknown as EngineLine;
    const card = (more: Partial<Task>, told?: Partial<ConnectionState>) =>
      withItems(more, [{ engineLine: team }], { botTeams: [] }, told);
    expect(card({})).toContain('data-testid="review-team"');
    expect(card(SAMS)).toContain("New bot team: Garden team");
    expect(card(SAMS)).not.toContain('data-testid="review-team"');
    // Whoever may not save it is told who may; a device nobody marked, how it comes to.
    const ROLES = "Only an Owner or a Manager can save a bot team.";
    const UNMARKED = "so it can&#x27;t change this. Mark it in Settings › Computers on studio.</p>";
    const member = card({}, { canManage: false });
    expect([member.includes(ROLES), member.includes(UNMARKED)]).toEqual([true, false]);
    const nobodys = card({}, { canManage: false, onlyReads: true, computer: "studio" });
    expect([nobodys.includes(ROLES), nobodys.includes(UNMARKED)]).toEqual([false, true]);
    expect(nobodys).not.toContain('data-testid="review-team"');
  });

  it("#7496: a newer change in Routines takes Undo off the bot's pause in chat", () => {
    const pause: EngineLine = {
      kind: "routine-changed",
      checkInId: "r1",
      messageId: "n0",
      name: "Tides",
      change: "paused",
      changeId: "pause",
      undone: false,
    };
    const offered = (change?: string, listedOn = engine.hello, line = pause) =>
      withItems({}, [{ engineLine: line }], {
        routines: {
          ...initialState.routines,
          status: "loaded",
          listedOn,
          routines: [{ id: "r1", name: "Tides", change } as Routine],
        },
      }).includes('aria-label="Undo: ');
    expect(offered("pause")).toBe(true);
    expect(offered("resume")).toBe(false);
    expect(offered()).toBe(true);
    expect(offered("resume", engine.hello - 1)).toBe(true);
    const older = { ...pause };
    delete older.changeId;
    expect(offered("resume", engine.hello, older)).toBe(true);
  });

  it("#3617: a routine's line has no Undo that would put back another person's words, and still its Undo of a time or a pause", () => {
    const line = (change: "message" | "schedule" | "paused"): Partial<TranscriptItem> => ({
      engineLine: {
        ...{ kind: "routine-changed", checkInId: "r1", messageId: "n0", name: "Tide check" },
        ...{ change, undone: false },
      },
    });
    const undo = (
      more: Partial<Task>,
      change: "message" | "schedule" | "paused",
      routine?: Partial<Routine>,
    ) => {
      const routines = routine ? [{ id: "r1", name: "Tide check", ...routine } as Routine] : [];
      return withItems(more, [line(change)], {
        routines: { ...initialState.routines, status: "loaded", routines },
      }).includes('aria-label="Undo: ');
    };
    const theirs = { cantReword: true, whose: { name: "Sam" } } as const;
    expect(undo({}, "message", {})).toBe(true);
    expect(undo({}, "message")).toBe(true);
    // By what the engine says of the routine, or of the chat while the routine isn't listed.
    expect(undo(SAMS, "message", theirs)).toBe(false);
    expect(undo({}, "message", theirs)).toBe(false);
    expect(undo(SAMS, "message", {})).toBe(true);
    expect(undo(SAMS, "message")).toBe(false);
    for (const change of ["schedule", "paused"] as const)
      expect(undo(SAMS, change, theirs), change).toBe(true);
  });

  describe("Another person's chat on the bot's Memory page", () => {
    const connection = { ...engine, ...MANAGES } as ConnectionState;
    const note = (id: string, more: Partial<MemoryEntry>): MemoryEntry => ({
      ...{ id, scope: "task", taskId: KEY, file: `memory/tasks/${KEY}.md`, text: `Note ${id}.` },
      ...{ source: { by: "person" }, updatedAt: T0, ...more },
    });
    const memory = async (more: Partial<MemoryEntry>, held: Partial<ClawtrateState> = {}) => {
      const state = { ...initialState, connection, bots: [bot], ...held };
      const bridge = {
        info,
        getState: () => state,
        subscribe: () => () => {},
        invoke: async () => ({ items: [note("a", more)], unread: [], files: [] }),
      } as unknown as ClawtrateBridge;
      let tree!: Renderer;
      await act(async () => {
        tree = create(
          createElement(BridgeProvider, {
            bridge,
            children: createElement(EngineMemory, {
              ...{ botId: "ada", name: "Ada", missingFolder: undefined, visible: true },
              ...{ connection, announce: () => {}, onBack: () => {} },
            }),
          }),
        );
      });
      expect(JSON.stringify(tree.toJSON())).toContain("Note a.");
      const shown = words(tree.root);
      const names = tree.root.findAllByType("button").map(words);
      await act(() => tree.unmount());
      return { shown, buttons: names.filter((name) => ["Edit", "Forget"].includes(name)) };
    };

    it("#7154: You requires a current list from an engine without a team", async () => {
      const { gatewayId, target, connectedAt } = connection;
      const discovery = { ...initialState.discovery, botsRead: { gatewayId, target, connectedAt } };
      const alone = { discovery, hasTeam: false };
      expect((await memory({}, alone)).shown).toContain("You · ");
      expect((await memory({}, { discovery, hasTeam: true })).shown).toContain("A person · ");
      expect((await memory({}, { discovery })).shown).toContain("A person · ");
      const moved = { ...connection, gatewayId: "elsewhere" };
      expect((await memory({}, { ...alone, connection: moved })).shown).toContain("A person · ");
    });

    it("#7154: a note on another person's chat doesn't say the reader wrote it", async () => {
      const { shown } = await memory({ cantChange: true });
      expect(shown).toContain("A person · ");
      expect(shown).not.toContain("You · ");
    });

    it("#3617: on the bot's memory page the notes of another person's chat are read, with no Edit or Forget", async () => {
      expect((await memory({})).buttons).toEqual(["Edit", "Forget"]);
      expect((await memory({ cantChange: true })).buttons).toEqual([]);
    });
  });

  it("#3617: on the bot's Knowledge page a note from another person's chat has no options", async () => {
    const connection = { ...engine, ...MANAGES } as ConnectionState;
    const options = async (more: { cantChange?: true }) => {
      const note = { id: "a", scope: "task", taskId: KEY, text: "The gate opens at six." };
      const from = { kind: "passage" };
      const memory = [{ ...note, from, updatedAt: T0, ...more }];
      const state = { ...initialState, connection, bots: [bot] };
      const bridge = {
        info,
        getState: () => state,
        subscribe: () => () => {},
        invoke: async () => ({ files: [], memory, steps: [] }),
      } as unknown as ClawtrateBridge;
      let tree!: Renderer;
      await act(async () => {
        tree = create(
          createElement(BridgeProvider, {
            bridge,
            children: createElement(KnowledgePage, {
              ...{ botId: "ada", name: "Ada", usesProfile: true, visible: true, admin: true },
              ...{
                connection,
                activity: "",
                show: null,
                changes: { by: () => null, gone: () => [] },
              },
              ...{ announce: () => {}, onBack: () => {}, onShow: () => {} },
            }),
          }),
        );
      });
      const drawn = JSON.stringify(tree.toJSON());
      expect(drawn).toContain("The gate opens at six.");
      await act(() => tree.unmount());
      return drawn.includes(`"${OPTIONS("The gate opens at six.")}"`);
    };
    expect(await options({})).toBe(true);
    expect(await options({ cantChange: true })).toBe(false);
  });
});

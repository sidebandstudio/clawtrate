// With a team, the Mac leaves out what the engine says this person can't do, and names who wrote
// someone else's message. With one person nothing of it shows. The rail runs over a real engine with
// stand-in people; a chat is drawn from the record's own fields.
import {
  emptyActivity,
  initialState,
  unreadEvidence,
  type Bot,
  type BotTeam,
  type ClawtrateBridge,
  type ClawtrateState,
  type OutgoingMessage,
  type PersonShown,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { connected, peer, until, type Peer } from "../../engine-client/test/engine.ts";
import { alone, row, team } from "../../engine-client/test/team.ts";
import { BridgeProvider, useBridge } from "../src/bridge.tsx";
import { CANT_ASK_REFUSED } from "../../engine/src/devices/roles.ts";
import { ShelfRow } from "../src/Composer.tsx";
import { Conversation } from "../src/Conversation.tsx";
import { writeDraft } from "../src/kept-drafts.ts";
import { Menu, type MenuEntry } from "../src/Menu.tsx";
import { MessageProvider, ThreadView } from "../src/Messages.tsx";
import { Settings, type SettingsSection } from "../src/Settings.tsx";
import { BotTeamsSection } from "../src/settings/BotTeams.tsx";
import { GeneralPage } from "../src/settings/GeneralPage.tsx";
import { ROUTINES_HOME, RoutinesView } from "../src/routines/RoutinesView.tsx";
import { PlanLimits } from "../src/settings/UsagePage.tsx";
import { ShortcutList } from "../src/Shortcuts.tsx";
import { settingEntries } from "../src/search/SearchPalette.tsx";
import { archivedMenuItems } from "../src/task-menu.ts";
import { showLinkBox } from "../src/thread-links.ts";
import { CANT_ASK_WORDS, makesBotsSomewhere, runsBots } from "../src/whose.ts";
import { useAskAboutThis } from "../src/work/ask-about-this.tsx";
import {
  act,
  drawRail,
  pressBot,
  setUpRailWorld,
  storage,
  taskBlock,
  waitUntil,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

// A store read with no server snapshot of its own reads the client's.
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
setUpRailWorld();

// The rail ------------------------------------------------------------------------

const AT = { left: 0, right: 200, top: 0, bottom: 30 };
const press = (node: Instance) =>
  act(async () => {
    (node.props.onClick as (event: unknown) => void)({
      detail: 1,
      currentTarget: { getBoundingClientRect: () => AT, isConnected: true },
    });
  });
/** What the menu a "More for …" button opens offers. */
async function menuOf(tree: Renderer, name: string): Promise<string[]> {
  await press(tree.root.findAllByProps({ "aria-label": `More for ${name}`, type: "button" })[0]!);
  const menu = tree.root.findAll((node) => node.type === Menu)[0]!;
  const entries = menu.props.entries as MenuEntry[];
  await act(async () => (menu.props.onClose as (refocus: boolean) => void)(false));
  return entries.flatMap((each) => ("label" in each ? [each.label] : []));
}
const EVERY = [
  "Rename",
  "Regenerate name",
  "Pin",
  "Mark as unread",
  "Copy link",
  "Settle",
  "Delete…",
];

describe("Link in this chat, in a chat's menu", () => {
  it("#7263: links that chat in the message box beside the list, and is offered only where the box takes it", async () => {
    const { me, botId, key } = await alone();
    storage.clear();
    const tree = await drawRail(me);
    await pressBot(tree, botId);
    await waitUntil(() => taskBlock(tree) !== undefined, "the chats");
    const linked: string[] = [];
    let takes = true;
    let shown = true;
    const end = showLinkBox({
      ...{ bot: "Otto", shown: () => shown, takes: (each) => takes && each === key },
      link: (markdown) => void linked.push(markdown),
    });
    const label = "Link in this chat";
    const labels = await menuOf(tree, "Plan");
    expect(labels.indexOf(label)).toBe(labels.indexOf("Copy link") + 1);
    await press(tree.root.findAllByProps({ "aria-label": "More for Plan", type: "button" })[0]!);
    const menu = tree.root.findAll((node) => node.type === Menu)[0]!;
    const item = (menu.props.entries as MenuEntry[]).find(
      (each) => "label" in each && each.label === label,
    );
    await act(async () => (item as { onSelect(): void }).onSelect());
    expect(linked).toEqual([expect.stringContaining(`/${key})`)]);
    // This chat itself, one linked already, a box behind another page, and none at all.
    takes = false;
    expect(await menuOf(tree, "Plan")).not.toContain(label);
    [takes, shown] = [true, false];
    expect(await menuOf(tree, "Plan")).not.toContain(label);
    shown = true;
    end();
    expect(await menuOf(tree, "Plan")).not.toContain(label);
    await act(async () => tree.unmount());
  });
});

/** What the rail offers `who` on two chats, `Plan` and `Mine`, and on their bot. */
async function offered(who: Peer, botId: string, chats: Record<string, string>) {
  storage.clear();
  const tree = await drawRail(who);
  await pressBot(tree, botId);
  await waitUntil(() => taskBlock(tree) !== undefined, "the chats");
  const of = async ([title, key]: [string, string]) => {
    const [chat] = taskBlock(tree)!.findAllByProps({ "data-testid": "task", "data-key": key });
    return [
      title,
      {
        menu: await menuOf(tree, title),
        circle: tree.root.findAllByProps({ "aria-label": `Settle ${title}` }).length === 1,
        renames: chat!.props.onDoubleClick !== undefined,
      },
    ] as const;
  };
  const rows = [];
  for (const each of Object.entries(chats)) rows.push(await of(each));
  const name = who.client.state.bots.find((each) => each.id === botId)!.name;
  const bot = await menuOf(tree, name);
  const newTask =
    tree.root.findAllByProps({ "aria-label": `New task with ${name}`, type: "button" }).length > 0;
  // Its button, or the space it would take, is there either way.
  const places = tree.root.findAll(
    (node) =>
      typeof node.type === "string" && String(node.props.className).includes("rail-new-task"),
  );
  expect(places).toHaveLength(who.client.state.bots.length);
  expect([...new Set(places.map((each) => each.type))]).toEqual([newTask ? "button" : "span"]);
  if (!newTask)
    expect(places[0]!.props).toMatchObject({
      "aria-hidden": "true",
      style: { visibility: "hidden" },
    });
  await act(async () => tree.unmount());
  return { chats: Object.fromEntries(rows), bot, newTask };
}

const ALL = { menu: EVERY, circle: true, renames: true };

describe("#3617: the sidebar offers each person what they may do", () => {
  it("#3617: a Member isn't offered Rename, Pin or Settle on another's chat, nor Delete on any", async () => {
    const { sam, botId, key, own } = await team();
    const got = await offered(sam, botId, { Plan: key, Mine: own });
    expect(got.chats.Plan).toEqual({
      menu: ["Mark as unread", "Copy link"],
      circle: false,
      renames: false,
    });
    expect(got.chats.Mine).toEqual({
      menu: EVERY.filter((each) => each !== "Delete…"),
      circle: true,
      renames: true,
    });
    expect(got.newTask).toBe(true);
    expect(got.bot).toContain("New task");
  });

  it("#3617: a Member isn't offered a new chat with a bot that takes none of theirs", async () => {
    const { sam, botId, own } = await team(false);
    await until(sam.client, (state) =>
      state.bots.find((each) => each.id === botId && each.cantChat),
    );
    const got = await offered(sam, botId, { Mine: own });
    expect(got.newTask).toBe(false);
    expect(got.bot).not.toContain("New task");
  });

  it("#3617: on a device nobody marked the sidebar offers only to read: no new chat, name, pin, Settle or Delete", async () => {
    const { address, unmarked, owner, botId, key, own } = await team();
    await until(owner.client, (state) => row(state, own));
    const nobody = await peer(address, { credential: unmarked });
    await connected(nobody.client);
    await until(nobody.client, (state) => row(state, own));
    const got = await offered(nobody, botId, { Plan: key, Mine: own });
    const reads = { menu: ["Copy link"], circle: false, renames: false };
    expect([got.chats.Plan, got.chats.Mine, got.newTask]).toEqual([reads, reads, false]);
    const every = (await offered(owner, botId, { Plan: key })).bot;
    expect(every).toContain("New task");
    const kept = every.filter((each) => each !== "New task" && !each.startsWith("Mark as"));
    expect(got.bot).toEqual(kept);
    expect(kept).toHaveLength(every.length - 2);
    const routines = ({ client }: Peer) => {
      const read = { ...client.state.routines, status: "loaded" as const };
      const state = { ...client.state, routines: read };
      const page = createElement(RoutinesView, {
        ...{ state, owner: state.connection.gatewayId, nav: ROUTINES_HOME },
        ...{ onNav() {}, onClose() {}, onOpenTask() {}, narrow: false, phone: false },
        reading: { shown: true, kept: new Set<string>(), read() {} },
      });
      return markup(page, state);
    };
    expect(routines(owner)).toContain("New routine");
    expect(routines(nobody)).not.toContain("New routine");
    expect(makesBotsSomewhere(nobody.client.state)).toBe(false);
    // What the bots used is theirs to see.
    expect(runsBots(nobody.client.state)).toBe(true);
    const general = ({ client }: Peer) =>
      markup(
        createElement(GeneralPage, { announce() {}, aboutYou: null, onOpenAboutYou() {} }),
        client.state,
      );
    expect(general(owner)).toContain('data-testid="turn-limit"');
    expect(general(nobody)).not.toContain('data-testid="turn-limit"');
    expect(general(nobody)).toContain(
      "This device isn't marked as yours, so it can't change this. Mark it in Settings › Computers on",
    );
  });

  it("#3617: a Manager and the owner are offered everything on every chat", async () => {
    const { owner, sam, botId, key, own } = await team(true, "manager");
    await until(owner.client, (state) => row(state, own));
    for (const who of [sam, owner]) {
      const got = await offered(who, botId, { Plan: key, Mine: own });
      expect([got.chats.Plan, got.chats.Mine, got.newTask]).toEqual([ALL, ALL, true]);
      expect(makesBotsSomewhere(who.client.state)).toBe(true);
    }
  });

  it("#3617: with one person on the engine the sidebar offers all it did", async () => {
    const { me, botId, key } = await alone();
    await me.apply({ type: "newTask", botId, label: "Mine" });
    const got = await offered(me, botId, { Plan: key });
    expect([got.chats.Plan, got.newTask]).toEqual([ALL, true]);
    expect(got.bot).toContain("New task");
    expect(makesBotsSomewhere(me.client.state)).toBe(true);
  });

  it("#3617: New bot is offered where a connected computer still takes one", async () => {
    const { sam } = await team();
    const { bots } = sam.client.state;
    expect(makesBotsSomewhere({ bots })).toBe(false);
    const home = { id: "b", name: "Studio", current: false, connected: true, tasksByBot: {} };
    const free = { ...bots[0]! };
    delete free.cantStartMain;
    expect(makesBotsSomewhere({ bots, botHomes: [{ ...home, bots }] })).toBe(false);
    expect(makesBotsSomewhere({ bots, botHomes: [{ ...home, bots: [free] }] })).toBe(true);
    expect(
      makesBotsSomewhere({ bots, botHomes: [{ ...home, connected: false, bots: [free] }] }),
    ).toBe(false);
    const keys = (newBot: boolean) =>
      renderToStaticMarkup(createElement(ShortcutList, { newBot, onClose: () => {} }));
    expect(keys(true)).toContain("New bot");
    expect(keys(false)).not.toContain("New bot");
  });

  it("#3617: a settled chat offers Reopen and Delete only to who may", () => {
    expect(archivedMenuItems(true)).toEqual(["restore", "delete"]);
    expect(archivedMenuItems(true, { cantDelete: true })).toEqual(["restore"]);
    expect(archivedMenuItems(true, { cantChange: true, cantDelete: true })).toEqual([]);
  });
});

// A chat --------------------------------------------------------------------------

const KEY = "task-1";
const T0 = 1_795_000_000_000;
const ADA = { id: "ada", name: "Ada", role: "", status: "idle" } as unknown as Bot;
const SAM: PersonShown = { name: "Sam" };
const YOU: PersonShown = { name: "Robin", you: true };
const says = (id: string, from?: PersonShown, extra: Partial<TranscriptItem> = {}) =>
  ({
    id,
    messageId: id,
    role: from === undefined && id.startsWith("a") ? "assistant" : "user",
    timestamp: T0,
    model: null,
    blocks: [{ kind: "text", text: `Words of ${id}`, messageId: id }],
    ...(from && { from }),
    ...extra,
  }) as TranscriptItem;

function markup(child: React.ReactNode, state: ClawtrateState = initialState): string {
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: () => Promise.reject(new Error("not in this test")),
  } as unknown as ClawtrateBridge;
  vi.stubGlobal("document", { documentElement: { dataset: {} }, createElement: () => ({}) });
  try {
    return renderToStaticMarkup(
      createElement(BridgeProvider, { bridge, children: child }),
    ).replaceAll("&#x27;", "'");
  } finally {
    vi.unstubAllGlobals();
  }
}

const message = (extra: Partial<OutgoingMessage>): OutgoingMessage => ({
  id: "m-1",
  text: "And the budget.",
  mode: "queue",
  status: "queued",
  runId: null,
  messageSeq: null,
  leftAt: null,
  createdAt: 1,
  error: null,
  attachments: [],
  ...extra,
});
const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].flatMap(([, label]) => label || []);

function chat(
  items: TranscriptItem[],
  runs: unknown[] = [],
  of: Partial<Bot> = {},
  outbox: OutgoingMessage[] = [],
  seesComputers = true,
): string {
  const bot = { ...ADA, ...of };
  const task = { key: KEY, botId: "ada", title: "Plan", status: "idle", updatedAt: T0 } as Task;
  const transcript = {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: KEY,
    status: "ready",
    items,
    runs,
    outbox,
    error: null,
    hasMore: false,
    live: null,
    loadedAt: T0,
  } as unknown as Transcript;
  const connection = {
    ...initialState.connection,
    status: "connected" as const,
    engine: true as const,
    canOperate: true,
    sendsAsRun: true,
    retryTargets: seesComputers,
  };
  const state: ClawtrateState = {
    ...initialState,
    connection,
    ...(seesComputers && { workMachines: [] }),
    accounts: {
      ...initialState.accounts,
      bindings: [
        {
          botId: bot.id,
          primary: "codex/default@codex:codex",
          provider: "codex",
          model: "default",
          account: "codex:codex",
          mode: "account",
          fallbacks: null,
          suffixLost: false,
          accountMissing: false,
          effort: null,
          order: null,
          evidence: unreadEvidence,
          fallbacksUnwritten: false,
        },
      ],
    },
    bots: [bot],
    tasksByBot: { ada: [task] },
    transcripts: { [KEY]: transcript },
  };
  return markup(
    createElement(Conversation, {
      task,
      bot,
      taskCount: 1,
      discovery: state.discovery,
      transcript,
      openError: null,
      panelOpen: false,
      onTogglePanel: () => {},
      onOpenPanel: () => {},
      onBack: () => {},
      onReload: () => {},
      strip: null,
      refreshNote: false,
      interactive: true,
      connection,
      online: true,
      current: true,
    }),
    state,
  );
}
/** The names over messages and the messages' words, in the order they stand. */
const order = (html: string) =>
  [...html.matchAll(/data-testid="message-from"><span>([^<]*)|Words of (\w+)/g)].map(
    ([, name, id]) => name ?? id,
  );

describe("#3617: a chat says who wrote someone else's message, and who stopped a run", () => {
  it("#3617: a name stands over the first of someone else's messages in a row, never your own", () => {
    const html = chat([
      says("u1", YOU),
      says("u2", SAM),
      says("u3", SAM),
      says("a1"),
      says("u4", SAM),
      says("u5", { owner: true }),
      says("u6", YOU),
    ]);
    expect(order(html)).toEqual([
      "u1",
      "Sam",
      "u2",
      "u3",
      "a1",
      "Sam",
      "u4",
      "The owner",
      "u5",
      "u6",
    ]);
    const labels = [...html.matchAll(/data-role="user" role="group" aria-label="([^"]*)"/g)];
    expect(labels.map(([, label]) => label)).toEqual([
      "You",
      "Sam",
      "Sam",
      "Sam",
      "The owner",
      "You",
    ]);
    expect(html).toContain('aria-label="More for Sam\'s message"');
    expect(html).toContain('aria-label="More for the owner\'s message"');
  });

  it("#3617: with one person on the engine no message is named", () => {
    const html = chat([says("u1"), says("a1"), says("u2")]);
    expect(order(html)).toEqual(["u1", "a1", "u2"]);
    expect(html).toContain('role="group" aria-label="You"');
  });

  it("#4187: the account stands over each message from Slack or Discord, and is its name for a screen reader", () => {
    const slack = { via: "slack" } as const;
    const sent = [
      says("u1", YOU),
      says("u2", YOU, slack),
      says("u3", YOU, slack),
      says("u4", YOU),
      says("u5", SAM, { via: "discord" }),
      says("u6", SAM),
      says("u7", { owner: true }, slack),
      // A name the service gives is nothing the chat reads.
      says("u8", { unknown: true }, { ...slack, senderName: "Admin" } as Partial<TranscriptItem>),
    ];
    const html = chat(sent);
    const over = [
      ...html.matchAll(/data-testid="message-(via|from)"><span>([^<]*)|Words of (\w+)/g),
    ].map(([, kind, name, id]) => (kind ? `${kind}: ${name}` : id));
    expect(over).toEqual([
      "u1",
      ...["via: Your Slack account", "u2"],
      ...["via: Your Slack account", "u3"],
      "u4",
      ...["via: Sam's Discord account", "u5"],
      ...["from: Sam", "u6"],
      ...["via: The owner's Slack account", "u7"],
      ...["via: A Slack account", "u8"],
    ]);
    const labels = [...html.matchAll(/data-role="user" role="group" aria-label="([^"]*)"/g)];
    expect(labels.map(([, label]) => label)).toEqual([
      "You",
      "Your Slack account",
      "Your Slack account",
      "You",
      "Sam's Discord account",
      "Sam",
      "The owner's Slack account",
      "A Slack account",
    ]);
    expect(html).toContain('aria-label="More for the message from your Slack account"');
    expect(html).toContain('aria-label="More for the message from a Slack account"');
    expect(html).not.toContain("Admin");
    // With one person on the engine a message from there is theirs.
    const alone = chat([says("u1", undefined, slack), says("u2")]);
    expect(alone).toContain('data-testid="message-via"><span>Your Slack account<');
    expect(alone.match(/data-testid="message-(via|from)"/g)).toHaveLength(1);
  });

  it("#3617: a stopped run says who stopped it", () => {
    const line = (who: object) =>
      says("s1", undefined, {
        role: "system",
        timestamp: null,
        blocks: [],
        engineLine: { kind: "run-stopped", turnId: "t", ...who },
      });
    expect(chat([says("u1", YOU), line({ name: "Sam" })])).toContain(">Sam stopped this.<");
    expect(chat([says("u1", YOU), line({ owner: true })])).toContain(">The owner stopped this.<");
    for (const mine of [{ name: "Robin" }, { owner: true }])
      expect(chat([says("u1", YOU), line({ ...mine, you: true })])).toContain(
        ">You stopped this.<",
      );
  });

  it("#3617: a bot that takes none of a person's messages has why in place of the box, Stop while it works, and keeps their draft", () => {
    expect(CANT_ASK_WORDS).toBe(CANT_ASK_REFUSED);
    const run = {
      id: "run-1",
      state: "running",
      anchorItemId: "u1",
      steps: [],
      pendingCards: [],
      suspendedCards: [],
      text: "",
      textComplete: false,
      startedAt: T0,
      endedAt: null,
      outcomeKnown: true,
    };
    const closed = { cantChat: true } as const;
    const talk = [says("u1", YOU), says("a1")];
    const open = chat(talk);
    expect(open).toContain("<textarea");
    expect(open).not.toContain(CANT_ASK_WORDS);
    writeDraft(`|${KEY}`, "Half a thought");
    const shut = chat(talk, [], closed);
    expect(shut).toContain(`>${CANT_ASK_WORDS}<`);
    expect(shut).not.toContain("<textarea");
    expect(shut).not.toContain("Half a thought");
    expect(shut).not.toContain('aria-label="Stop Ada"');
    expect(chat(talk, [run], closed)).toContain('aria-label="Stop Ada"');
    // Reading and reacting stay; replying and trying again go with the box.
    expect(shut).toContain('title="Add a reaction"');
    expect(open).toContain('title="Reply in a thread"');
    expect(shut).not.toContain('title="Reply in a thread"');
    const failed = { ...run, state: "failed", endedAt: T0 + 1, error: { message: "It broke." } };
    expect(chat(talk, [failed])).toContain(">Try again<");
    expect(chat(talk, [failed], closed)).not.toContain(">Try again<");
    expect(chat([], [], closed)).toContain(">Nothing here yet<");
    expect(chat(talk)).toContain(">Half a thought</textarea>");
    writeDraft(`|${KEY}`, "");
  });

  it("#3617: Try again is offered only on your own message", () => {
    const failed = {
      id: "run-1",
      state: "failed",
      anchorItemId: "u1",
      steps: [],
      text: "",
      textComplete: true,
      startedAt: T0,
      endedAt: T0 + 1,
      outcomeKnown: true,
      error: { message: "It broke.", kind: "other" },
    };
    expect(chat([says("u1", YOU)], [failed])).toContain(">Try again<");
    expect(chat([says("u1")], [failed])).toContain(">Try again<");
    const theirs = chat([says("u1", SAM)], [failed]);
    expect(theirs).toContain('data-testid="turn-error"');
    expect(theirs).not.toContain(">Try again<");
    // From a device nobody marked: it is nobody's to send again.
    const nobodys = chat([says("u1", { unknown: true })], [failed]);
    expect(nobodys).toContain('data-testid="turn-error"');
    expect(nobodys).not.toContain(">Try again<");
  });

  it("#7824: someone who can't see the computers has Try again on their own failed message", () => {
    const failed = {
      id: "run-1",
      state: "failed",
      anchorItemId: "u1",
      steps: [],
      text: "",
      textComplete: true,
      startedAt: T0,
      endedAt: T0 + 1,
      outcomeKnown: true,
      error: { message: "It broke.", kind: "other", subscription: "codex" },
    };
    const mine = chat([says("u1", YOU)], [failed], {}, [], false);
    expect(mine).toContain(">Try again<");
    const theirs = chat([says("u1", SAM)], [failed], {}, [], false);
    expect(theirs).toContain('data-testid="turn-error"');
    expect(theirs).not.toContain(">Try again<");
  });

  it("#3617: a message from a device nobody marked is someone else's, over it and for a screen reader", () => {
    const html = chat([says("u1", YOU), says("u2", { unknown: true }), says("u3", SAM)]);
    expect(order(html)).toEqual(["u1", "Someone else", "u2", "Sam", "u3"]);
    expect(html).toContain('role="group" aria-label="Someone else"');
    expect(html).toContain('aria-label="More for someone else\'s message"');
  });

  it("#3617: what waits or wasn't sent stands above the bar in the box's place, to edit, cancel or remove, never to send", () => {
    const waits = [
      message({ from: YOU }),
      message({ id: "m-2", text: "Theirs.", from: SAM, cantChange: true }),
      message({ id: "m-3", text: "Lost.", status: "not-sent", error: "It was stopped." }),
    ];
    const drawn = (of: Partial<Bot>) => {
      const html = chat([says("u1", YOU), says("a1")], [], of, waits);
      return html.slice(html.indexOf('aria-label="Waiting to send"'));
    };
    expect(buttons(drawn({}))).toEqual(expect.arrayContaining(["Send", "Tell it now", "Cancel"]));
    const shut = drawn({ cantChat: true });
    expect(shut.indexOf("Lost.")).toBeLessThan(shut.indexOf(CANT_ASK_WORDS));
    expect(shut).toContain('data-testid="message-from">Sam<');
    const offered = buttons(shut);
    expect(offered).toEqual(expect.arrayContaining(["Edit", "Cancel", "Remove"]));
    for (const sends of ["Send", "Try again", "Tell it now"]) expect(offered).not.toContain(sends);
    // Their own two alone.
    expect(offered.filter((each) => each === "Cancel" || each === "Remove")).toHaveLength(2);
  });

  it("#3617: someone else's waiting reply in a thread carries its name", () => {
    const transcript = {
      ...emptyActivity,
      sessionKey: KEY,
      status: "ready",
      items: [says("a1")],
      runs: [],
      outbox: [
        message({ replyToId: "a1", from: SAM, cantChange: true }),
        message({ id: "m-2", text: "Mine.", replyToId: "a1", from: YOU }),
      ],
    } as unknown as Transcript;
    const thread = (more: object) =>
      markup(
        createElement(MessageProvider, {
          env: {
            ...{ taskKey: KEY, transcript, botName: "Ada", canOperate: true, connected: true },
            ...{ openThread() {}, announce() {} },
            ...more,
          },
          children: createElement(ThreadView, { draftKey: "t", messageId: "a1", onClose() {} }),
        }),
      );
    const names = (html: string) =>
      [...html.matchAll(/data-testid="message-from">([^<]*)</g)].map(([, name]) => name);
    expect(names(thread({}))).toEqual(["Sam"]);
    const shut = thread({ canOperate: false, canReact: true });
    expect(names(shut)).toEqual(["Sam"]);
    expect(buttons(shut)).not.toContain("Tell it now");
  });

  it("#4187: a thread says of each message from Slack whose account it came from, waiting ones too", () => {
    const slack = { via: "slack", replyToId: "u0" } as const;
    const transcript = {
      ...emptyActivity,
      sessionKey: KEY,
      status: "ready",
      items: [
        says("u0", YOU, { via: "slack" }),
        says("u1", SAM, { via: "slack", replyTo: { id: "u0", text: "Words", sender: null } }),
        says("u2", YOU, { replyTo: { id: "u0", text: "Words", sender: null } }),
      ],
      runs: [],
      outbox: [
        message({ from: YOU, ...slack }),
        message({ id: "m-2", from: YOU, replyToId: "u0" }),
        message({ id: "m-3", from: SAM, cantChange: true, ...slack }),
      ],
    } as unknown as Transcript;
    const html = markup(
      createElement(MessageProvider, {
        env: {
          ...{ taskKey: KEY, transcript, botName: "Ada", canOperate: true, connected: true },
          ...{ openThread() {}, announce() {} },
        },
        children: createElement(ThreadView, { draftKey: "t", messageId: "u0", onClose() {} }),
      }),
    );
    const all = (pattern: RegExp) => [...html.matchAll(pattern)].map(([, name]) => name);
    expect(all(/class="thread-author">([^<]*)</g)).toEqual([
      "Your Slack account",
      "Sam's Slack account",
      "You",
    ]);
    expect(all(/data-testid="message-from">([^<]*)</g)).toEqual([
      "Your Slack account",
      "You",
      "Sam's Slack account",
    ]);
  });

  it("#4187: what waits above the message box, or in its place, names the account it came from", () => {
    const waits = [
      message({ from: YOU, via: "slack" }),
      message({ id: "m-2", text: "Mine.", from: YOU }),
    ];
    for (const of of [{}, { cantChat: true }] as const) {
      const html = chat([says("u1", YOU), says("a1")], [], of, waits);
      const shelf = html.slice(html.indexOf('aria-label="Waiting to send"'));
      const names = [...shelf.matchAll(/data-testid="message-from">([^<]*)</g)];
      expect(names.map(([, name]) => name)).toEqual(["Your Slack account", "You"]);
    }
  });

  it("#3617: Ask about this is offered only in a chat of this person's whose bot takes their messages", () => {
    const Reader = () => {
      const { ask } = useAskAboutThis({
        bridge: useBridge(),
        bodyRef: { current: null },
        title: "Plan.md",
        place: { gatewayId: null, taskKey: KEY, sessionId: undefined },
        announce: () => {},
      });
      return createElement("p", null, ask ? "asks" : "asks nothing");
    };
    const task = { key: KEY, botId: "ada", title: "Plan", status: "idle", updatedAt: T0 } as Task;
    const read = (of: Partial<Bot>, more: Partial<Task> = {}, reads: { onlyReads?: true } = {}) =>
      markup(createElement(Reader), {
        ...initialState,
        connection: { ...initialState.connection, status: "connected", canOperate: true, ...reads },
        bots: [{ ...ADA, ...of }],
        tasksByBot: { ada: [{ ...task, ...more }] },
      });
    expect(read({})).toContain(">asks<");
    expect(read({ cantChat: true })).toContain(">asks nothing<");
    expect(read({}, { cantWrite: true, whose: { name: "Sam" } })).toContain(">asks nothing<");
    expect(read({}, {}, { onlyReads: true })).toContain(">asks nothing<");
  });

  it("#3617: someone else's waiting message is named, and offers what this person may do with it", () => {
    const shelf = (extra: Partial<OutgoingMessage>, by: string | null) =>
      markup(
        createElement(ShelfRow, {
          message: message(extra),
          by,
          taskKey: KEY,
          stopping: false,
          asking: false,
          steers: true,
          engine: true,
          act: () => {},
          onTakenBack: () => {},
          onNotice: () => {},
        }),
      );
    const theirs = shelf({ from: SAM, cantChange: true }, "Sam");
    expect(theirs).toContain('data-testid="message-from">Sam<');
    expect(buttons(theirs)).toEqual([]);
    expect(buttons(shelf({ from: SAM }, "Sam"))).toEqual(["Edit", "Tell it now", "Cancel"]);
    expect(buttons(shelf({}, null))).toEqual(["Edit", "Tell it now", "Cancel"]);
  });
});

it("#3617: a bot team starts no chat where its lead takes none of this person's messages, nor on a device nobody marked, and the chat it has still opens", async () => {
  const team: BotTeam = {
    ...{ id: "t", name: "Trips", goal: null, leadBotId: "ada", example: "Plan a weekend." },
    ...{ revision: 1, route: "lead", chatKey: null },
    members: ["ada", "bo"].map((botId) => ({ botId, role: "" })),
  };
  const page = (
    of: Partial<Bot>,
    other: Partial<Bot> = {},
    reads: { onlyReads?: true } = {},
    chatKey: string | null = null,
  ) =>
    buttons(
      markup(createElement(BotTeamsSection, { announce() {}, onOpenTask: async () => {} }), {
        ...initialState,
        connection: {
          ...{ ...initialState.connection, status: "connected", engine: true },
          canOperate: true,
          ...reads,
        },
        bots: [
          { ...ADA, ...of },
          { ...ADA, id: "bo", name: "Bo", ...other },
        ],
        botTeams: [{ ...team, chatKey }],
      }).replaceAll(/<svg[\s\S]*?<\/svg>/g, ""),
    );
  const opens = ["Open chat", "Try in chat"];
  expect(page({})).toEqual(expect.arrayContaining(opens));
  expect(page({}, { cantChat: true })).toEqual(expect.arrayContaining(opens));
  for (const shut of [page({ cantChat: true }), page({}, {}, { onlyReads: true })])
    for (const each of opens) expect(shut).not.toContain(each);
  for (const shut of [
    page({ cantChat: true }, {}, {}, "t9"),
    page({}, {}, { onlyReads: true }, "t9"),
  ])
    expect(shut.filter((each) => opens.includes(each))).toEqual(["Open chat"]);
});

it("#3617: an engine with no bots says who can make the first one to who can't, and offers them no New bot", async () => {
  const { owner, sam } = await team();
  for (const { id: botId } of owner.client.state.bots)
    await owner.client.command("bot.remove", { botId, stopWork: true });
  await until(sam.client, (state) => state.bots.length === 0);
  const empty = ({ client: { state } }: Peer) =>
    markup(
      createElement(Conversation, {
        ...{ task: null, bot: undefined, taskCount: 0, transcript: undefined, openError: null },
        ...{ discovery: state.discovery, connection: state.connection },
        ...{ panelOpen: false, strip: null, refreshNote: false, interactive: true, online: true },
        ...{ current: true, onFirstBot: null },
        ...{ onTogglePanel() {}, onOpenPanel() {}, onBack() {}, onReload() {} },
      }),
      state,
    );
  const words = [
    "There are no bots here yet.",
    "A Manager or the owner can make the first one.",
  ] as const;
  await until(owner.client, (state) => state.bots.length === 0);
  for (const each of words) {
    expect(empty(sam)).toContain(`>${each}<`);
    expect(empty(owner)).not.toContain(each);
  }
  expect(makesBotsSomewhere(sam.client.state)).toBe(false);
  expect(makesBotsSomewhere(owner.client.state)).toBe(true);
  expect(runsBots(sam.client.state)).toBe(false);
});

it("#3617: plan limits show only to who is told them, and a Member sees no empty group", async () => {
  const { owner, sam } = await team();
  const limits = (who: Peer) =>
    markup(createElement(PlanLimits, { tone: () => 0, onOpenAccount: () => {} }), who.client.state);
  expect(owner.client.state.accounts.accounts.length).toBeGreaterThan(0);
  expect(limits(owner)).toContain("Plan limits");
  expect(limits(sam)).toBe("");
});

it("#3617: Settings and its search list Usage and Allowed without asking for who runs the bots, and open on General", async () => {
  const pages = async (role?: "member" | "manager") => {
    const who = role === undefined ? (await alone()).me : (await team(true, role)).sam;
    const { state } = who.client;
    const draw = (initialSection: SettingsSection | null) =>
      markup(
        createElement(Settings, {
          connection: state.connection,
          info: { kind: "desktop", version: "0.1.0" } as ClawtrateBridge["info"],
          accounts: state.accounts,
          bots: state.bots,
          waitingMessages: "",
          initialSection,
          updateReading: {} as never,
          onClose: () => {},
        }),
        state,
      );
    const list = /<nav[\s\S]*?<\/nav>/.exec(draw(null))![0];
    const shown = { access: false, computerUse: false, teams: false, skills: false, people: false };
    const found = settingEntries(true, {
      ...{ ...shown, notifications: false, voice: false },
      runsBots: runsBots(state),
    });
    return {
      list: ["Usage", "Allowed without asking", "Providers", "Advanced"].filter((name) =>
        list.includes(`>${name}<`),
      ),
      found: found.map(([section]) => section),
      opens: /aria-current="[^"]*"[^>]*>(?:<[^>]*>)*([^<]+)/.exec(list)?.[1],
      all: draw("accounts").includes('data-bs="view-usage"'),
      page: draw("usage"),
    };
  };
  const every = ["general", "appearance", "accounts", "usage", "allowed", "gateway", "updates"];
  const whole = {
    list: ["Usage", "Allowed without asking", "Providers", "Advanced"],
    found: [...every, "advanced"],
    opens: "General",
    all: true,
  };
  expect(await pages()).toMatchObject(whole);
  expect(await pages("manager")).toMatchObject(whole);
  const member = await pages("member");
  expect(member).toMatchObject({
    list: ["Providers", "Advanced"],
    found: whole.found.filter((each) => each !== "usage" && each !== "allowed"),
    opens: "General",
    all: false,
  });
  // A link still opens the page.
  expect(member.page).toContain('data-testid="settings-usage"');
});

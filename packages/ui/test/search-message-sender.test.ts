// A message the person sent, found by search (#2906): its row says "You to" the bot it went to, in
// the line it draws and in its accessible name, so two bots' tasks of one title and one message
// give two results that say which bot each opens. A bot's message names the bot, and so does a
// message another bot sent in the person's place (#4355), as the chat names it. The same palette
// draws the routines held here, on the engine (#9333).
import {
  emptyActivity,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type MessageHit,
  type PersonShown,
  type Task,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { senderOf } from "../src/cards/model.ts";
import { clockTime } from "../src/format.ts";
import {
  dayAndTime,
  hitSender,
  messageRowName,
  messageSender,
  openedSaid,
  PAUSE_MS,
} from "../src/search/rules.ts";
import type { SearchTarget } from "../src/search/SearchPalette.tsx";

type Instance = {
  children: (Instance | string)[];
  props: Record<string, unknown>;
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
// No page here: the palette finds no row to scroll to, and the avatars' keyframes are in already.
(globalThis as { document?: unknown }).document ??= Object.assign(new EventTarget(), {
  getElementById: (id: string) => (id === "avatar-keyframes" ? {} : null),
});

const NOW = new Date(2026, 10, 16, 17, 40).getTime();
const MINUTE = 60_000;
const TITLE = "Garden notes";
const SENT = "Water the tomatoes";
const bot = (id: string, name: string): Bot => ({
  id,
  name,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
});
const task = (botId: string): Task => ({
  key: `agent:${botId}:garden`,
  botId,
  sessionId: `s-${botId}`,
  title: TITLE,
  preview: null,
  updatedAt: NOW - 5 * MINUTE,
  status: "idle",
  unread: false,
});
const hit = (botId: string, role: MessageHit["role"], n: number): MessageHit => ({
  sessionKey: `agent:${botId}:garden`,
  sessionId: `s-${botId}`,
  messageId: `m-${botId}-${role}`,
  botId,
  role,
  timestamp: null,
  snippet: role === "user" ? SENT : `Watered, ${n}`,
});

const state: ClawtrateState = {
  ...initialState,
  connection: { ...initialState.connection, status: "connected", gatewayUrl: "ws://test/ws" },
  bots: [bot("ada", "Ada"), bot("otto", "Otto"), bot("mia", "Mia")],
  tasksByBot: {
    ada: [task("ada")],
    otto: [task("otto")],
    // The engine titles a main conversation by its first message; the rail calls it Main.
    mia: [{ ...task("mia"), key: "agent:mia:main", title: "Plan the week", isMain: true }],
  },
};

let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const { SearchPalette } = await import("../src/search/SearchPalette.tsx");

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  opened = [];
  vi.useRealTimers();
});

/** The text an element draws, its pieces joined. */
function text(node: Instance | string): string {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

/** What the palette opened, each as it handed it on. */
let opened: SearchTarget[] = [];
const palette = (shown: ClawtrateState) =>
  createElement(SearchPalette, {
    state: shown,
    mac: true,
    onOpen: (target: SearchTarget) => void opened.push(target),
    onClose: () => {},
  });

async function search(query: string, hits: MessageHit[], shown = state) {
  vi.useFakeTimers({ now: NOW });
  bridge = {
    invoke: (command: { type: string }) =>
      command.type === "searchMessages"
        ? Promise.resolve({
            hits,
            titles: {},
            truncated: false,
            indexing: false,
            archivedExcluded: 0,
          })
        : new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  await act(async () => {
    tree = create(palette(shown));
  });
  const field = tree!.root.findAllByProps({ role: "combobox" })[0]!;
  await act(async () => {
    (field.props.onChange as (event: unknown) => void)({ target: { value: query } });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
  });
}

it("F-033: two bots' tasks of one title and one sent message give two results, each naming its bot", async () => {
  const hits = [hit("ada", "user", 1), hit("otto", "user", 2), hit("ada", "assistant", 3)];
  await search("water", hits);
  const [group] = tree!.root.findAllByProps({ "data-testid": "search-group-messages" });
  const rows = group!.findAllByProps({ role: "option" }).filter((row) => row.props["aria-label"]);
  expect(rows.map((row) => [text(row), row.props["aria-label"]])).toEqual([
    [`${TITLE} · You to Ada${SENT}Go to message`, `Message in ${TITLE}, from you to Ada: ${SENT}`],
    [
      `${TITLE} · You to Otto${SENT}Go to message`,
      `Message in ${TITLE}, from you to Otto: ${SENT}`,
    ],
    [`${TITLE} · AdaWatered, 3Go to message`, `Message in ${TITLE}, from Ada: Watered, 3`],
  ]);
});

it("F-033: a routine's message names the routine, not the person, as its sender", async () => {
  await search("water", [{ ...hit("ada", "user", 1), routine: true }]);
  const [group] = tree!.root.findAllByProps({ "data-testid": "search-group-messages" });
  const rows = group!.findAllByProps({ role: "option" }).filter((row) => row.props["aria-label"]);
  expect(rows.map((row) => [text(row), row.props["aria-label"]])).toEqual([
    [`${TITLE} · Routine${SENT}Go to message`, `Message in ${TITLE}, from a routine: ${SENT}`],
  ]);
});

/** Each message row: what it draws, and its accessible name. */
const messageRows = () => {
  const [group] = tree!.root.findAllByProps({ "data-testid": "search-group-messages" });
  const rows = group!.findAllByProps({ role: "option" }).filter((row) => row.props["aria-label"]);
  return rows.map((row) => [text(row), row.props["aria-label"]]);
};

it("#4355: a message another bot sent names that bot by the name it has now, a gone one as the chat does, and the person's own still says You", async () => {
  const fromOtto = { ...hit("ada", "user", 1), messageId: "m-from-otto", fromBot: "otto" };
  const fromGone = { ...hit("ada", "user", 2), messageId: "m-from-gone", fromBot: "gone-bot" };
  // Ada's task is loaded with Otto's message in it, so that result opens at once.
  const loaded: ClawtrateState = {
    ...state,
    transcripts: {
      [fromOtto.sessionKey]: {
        ...emptyActivity,
        linkedRuns: {},
        interSession: [],
        mcpTools: {},
        sessionKey: fromOtto.sessionKey,
        status: "ready",
        items: [
          {
            id: "item-from-otto",
            role: "user",
            timestamp: null,
            blocks: [{ kind: "text", text: SENT }],
            model: null,
            messageId: fromOtto.messageId,
          },
        ],
        error: null,
        hasMore: false,
        live: null,
        loadedAt: NOW,
        runs: [],
      },
    },
  };
  await search("water", [fromOtto, fromGone, hit("ada", "user", 3)], loaded);
  expect(messageRows()).toEqual([
    [
      `${TITLE} · Otto to Ada${SENT}Go to message`,
      `Message in ${TITLE}, from Otto to Ada: ${SENT}`,
    ],
    [
      `${TITLE} · gone-bot to Ada${SENT}Go to message`,
      `Message in ${TITLE}, from gone-bot to Ada: ${SENT}`,
    ],
    [`${TITLE} · You to Ada${SENT}Go to message`, `Message in ${TITLE}, from you to Ada: ${SENT}`],
  ]);

  // Otto renamed while the results show: its row says the new name, with no new search.
  const renamed: ClawtrateState = {
    ...loaded,
    bots: state.bots.map((each) => (each.id === "otto" ? { ...each, name: "Otis" } : each)),
  };
  await act(async () => tree!.update(palette(renamed)));
  expect(messageRows()[0]).toEqual([
    `${TITLE} · Otis to Ada${SENT}Go to message`,
    `Message in ${TITLE}, from Otis to Ada: ${SENT}`,
  ]);
  // Opened, it is said to be Otis's message.
  const [group] = tree!.root.findAllByProps({ "data-testid": "search-group-messages" });
  const [row] = group!.findAllByProps({
    "aria-label": `Message in ${TITLE}, from Otis to Ada: ${SENT}`,
  });
  await act(async () => (row!.props.onClick as () => void)());
  expect(opened.length).toBeGreaterThan(0);
  for (const each of opened)
    expect(each).toMatchObject({ kind: "message", said: `Opened ${TITLE}, at Otis's message` });

  // The chat's card names each sender the same, from the same list of bots.
  const name = (id: string) => renamed.bots.find((each) => each.id === id)?.name ?? id;
  for (const [hit, chat] of [
    [fromOtto, "Otis"],
    [fromGone, "gone-bot"],
  ] as const) {
    const card = {
      itemId: hit.messageId,
      text: SENT,
      sourceSessionKey: null,
      sourceTool: null,
      senderLabel: null,
      senderAgentId: hit.fromBot,
      timestamp: null,
    };
    expect(senderOf(card, renamed.bots).name).toBe(chat);
    expect(hitSender(hit, name)).toEqual({ name: chat, inside: chat });
    expect(openedSaid(TITLE, hitSender(hit, name), "Ada", null)).toBe(
      `Opened ${TITLE}, at ${chat}'s message`,
    );
  }
});

it("#4355: a message a bot sent in its own task names that bot alone, and one from another bot of the same name says both", () => {
  const said = (fromBot: string) => {
    const sender = hitSender({ role: "user", botId: "ada", fromBot }, () => "Ada");
    return [messageSender(sender, "Ada"), messageRowName(TITLE, sender, "Ada", null, SENT)];
  };
  expect(said("ada")).toEqual(["Ada", `Message in ${TITLE}, from Ada: ${SENT}`]);
  expect(said("ada-2")).toEqual(["Ada to Ada", `Message in ${TITLE}, from Ada to Ada: ${SENT}`]);
});

it("#3617: with a team, a message found names who sent it, and says You only of the person's own", () => {
  const said = (from?: PersonShown) => {
    const sender = hitSender({ role: "user", botId: "ada", ...(from && { from }) });
    return [
      messageSender(sender, "Ada"),
      messageRowName(TITLE, sender, "Ada", null, SENT),
      openedSaid(TITLE, sender, "Ada", null),
    ];
  };
  const row = (by: string) => `Message in ${TITLE}, from ${by} to Ada: ${SENT}`;
  const at = (whose: string) => `Opened ${TITLE}, at ${whose} message`;
  expect(said({ name: "Sam" })).toEqual(["Sam to Ada", row("Sam"), at("Sam's")]);
  expect(said({ owner: true })).toEqual(["The owner to Ada", row("the owner"), at("the owner's")]);
  expect(said({ unknown: true })).toEqual([
    "Someone else to Ada",
    row("someone else"),
    at("someone else's"),
  ]);
  for (const own of [undefined, { owner: true, you: true }, { name: "Robin", you: true }] as const)
    expect(said(own)).toEqual(["You to Ada", row("you"), at("the user")]);
});

it("a message found whose writer isn't known is a message to its bot, and never the person's own", () => {
  const label = { name: "OpenClaw didn't keep the name" };
  for (const from of [undefined, label]) {
    const hit = { role: "user", botId: "ada", writerUnknown: true, ...(from && { from }) } as const;
    const sender = hitSender(hit);
    expect([
      messageSender(sender, "Ada"),
      messageRowName(TITLE, sender, "Ada", null, SENT),
      openedSaid(TITLE, sender, "Ada", null),
    ]).toEqual([
      "Message to Ada",
      `Message in ${TITLE}, to Ada: ${SENT}`,
      `Opened ${TITLE}, at the message`,
    ]);
  }
});

it("#4187: a message found from Slack or Discord names the account it came from", () => {
  const said = (via: "slack" | "discord", from?: PersonShown) => {
    const sender = hitSender({ role: "user", botId: "ada", via, ...(from && { from }) });
    return [
      messageSender(sender, "Ada"),
      messageRowName(TITLE, sender, "Ada", null, SENT),
      openedSaid(TITLE, sender, "Ada", null),
    ];
  };
  const words = (plain: string, inside: string) => [
    `${plain} to Ada`,
    `Message in ${TITLE}, from ${inside} to Ada: ${SENT}`,
    `Opened ${TITLE}, at the message from ${inside}`,
  ];
  const own = words("Your Slack account", "your Slack account");
  expect(said("slack")).toEqual(own);
  expect(said("slack", { name: "Robin", you: true })).toEqual(own);
  expect(said("discord", { name: "Sam" })).toEqual(
    words("Sam's Discord account", "Sam's Discord account"),
  );
  expect(said("slack", { owner: true })).toEqual(
    words("The owner's Slack account", "the owner's Slack account"),
  );
  expect(said("slack", { unknown: true })).toEqual(words("A Slack account", "a Slack account"));
});

it("task results age in place and keep the full activity time in their name", async () => {
  await search("garden", []);
  const [row] = tree!.root.findAllByProps({ "data-kind": "task" });
  const name = `Task ${TITLE}, Ada, ${clockTime(NOW - 5 * MINUTE)}`;
  expect(row!.props["aria-label"]).toBe(name);
  expect(text(row!)).toContain("Ada · 5m");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(MINUTE);
  });
  expect(text(row!)).toContain("Ada · 6m");
  expect(row!.props["aria-label"]).toBe(name);
});

it("message results age in place and keep the original date in their name", async () => {
  const timestamp = NOW - 59 * MINUTE;
  await search("water", [{ ...hit("ada", "user", 1), timestamp }]);
  const [row] = tree!.root.findAllByProps({ "data-kind": "message" });
  const name = `Message in ${TITLE}, from you to Ada, ${dayAndTime(timestamp)}: ${SENT}`;
  expect(row!.props["aria-label"]).toBe(name);
  expect(text(row!)).toContain("You to Ada · 59m");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(MINUTE);
  });
  expect(text(row!)).toContain("You to Ada · 1h");
  expect(row!.props["aria-label"]).toBe(name);
});

it("#3896: a bot's main conversation is Main in its message and task results, as in the rail", async () => {
  const main = {
    ...hit("mia", "assistant", 4),
    sessionKey: "agent:mia:main",
    snippet: "Week planned",
  };
  await search("week", [main]);
  const [message] = tree!.root.findAllByProps({ "data-kind": "message" });
  expect(text(message!)).toBe("Main · MiaWeek plannedGo to message");
  expect(message!.props["aria-label"]).toBe("Message in Main, from Mia: Week planned");
  // Found by the name the rail shows, not the engine's title.
  expect(tree!.root.findAllByProps({ "data-kind": "task" })).toEqual([]);
  await act(() => tree!.unmount());
  await search("main", []);
  const [task] = tree!.root.findAllByProps({ "data-kind": "task" });
  expect(task!.props["aria-label"]).toBe(`Task Main, Mia, ${clockTime(NOW - 5 * MINUTE)}`);
});

const onEngine = (routines: Partial<ClawtrateState["routines"]>): ClawtrateState => ({
  ...state,
  connection: { ...state.connection, engine: true, computer: "this Mac" },
  routines: {
    ...state.routines,
    status: "loaded",
    routines: [
      ["r1", "Evening tidings", "ada", true],
      ["r2", "Tidings", "otto", false],
      ["r3", "Water the garden", "ada", true],
      ["r4", "Tidings of a bot no longer here", "gone", true],
    ].map(([id, name, botId, enabled]) => ({ id, name, botId, enabled, nextRunAt: null }) as never),
    ...routines,
  },
});

it("#9333: on the engine a routine is found by its name, the one named by the words first, and opens", async () => {
  await search("tidings", [], onEngine({}));
  const [group] = tree!.root.findAllByProps({ "data-testid": "search-group-routines" });
  const rows = group!.findAllByProps({ role: "option" }).filter((row) => row.props["aria-label"]);
  expect(rows.map((row) => row.props["aria-label"])).toEqual([
    "Routine Tidings, Otto, off. Opens routine.",
    "Routine Evening tidings, Ada, on. Opens routine.",
  ]);
  await act(() => (rows[0]!.props.onClick as () => void)());
  expect(opened).toEqual([{ kind: "routine", botId: "otto", id: "r2" }]);
});

it("#9332: a routine is found by words that stand apart in its name", async () => {
  await search("tidings evening", [], onEngine({}));
  const [group] = tree!.root.findAllByProps({ "data-testid": "search-group-routines" });
  expect(text(group!)).toContain("Evening tidings");
});

it("#9333: routines that couldn't be read are said to be missing, and one that is still being read isn't", async () => {
  const lines = () => {
    const [group] = tree!.root.findAllByProps({ "data-testid": "search-group-routines" });
    return group ? text(group) : null;
  };
  await search("quince", [], onEngine({ status: "error", routines: [] }));
  expect(lines()).toContain("Couldn't load routines.");
  await act(() => tree!.update(palette(onEngine({ status: "error" }))));
  expect(lines()).toContain("Couldn't refresh routines. Showing the ones loaded before.");
  await act(() => tree!.update(palette(onEngine({ status: "loading", routines: [] }))));
  expect(lines()).toBeNull();
});

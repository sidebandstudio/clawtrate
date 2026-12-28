// Search tells bots that share a name apart as Settings › Connections does: a task's or a message's
// row has the bot's label after its name, or its place among them, drawn and in its spoken name.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  emptyActivity,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type MessageHit,
  type Task,
} from "@clawtrate/core";
import { PAUSE_MS } from "../src/search/rules.ts";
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

let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const { SearchPalette } = await import("../src/search/SearchPalette.tsx");

const NOW = new Date(2026, 10, 16, 17, 40).getTime();
const ASKED = "When do I water the beans?";
const bot = (id: string, theme: string | null, name = "Reed"): Bot => ({
  id,
  name,
  emoji: null,
  avatarUrl: null,
  theme,
  model: null,
  isDefault: false,
});
const task = (botId: string): Task => ({
  key: `agent:${botId}:beans`,
  botId,
  sessionId: `s-${botId}`,
  title: ASKED,
  preview: null,
  updatedAt: NOW,
  status: "idle",
  unread: false,
});
const hit = (botId: string, more: Partial<MessageHit> = {}): MessageHit => ({
  sessionKey: `agent:${botId}:beans`,
  sessionId: `s-${botId}`,
  messageId: `m-${botId}`,
  botId,
  role: "user",
  timestamp: null,
  snippet: ASKED,
  ...more,
});

let tree: Renderer | null = null;
let opened: SearchTarget[] = [];
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  opened = [];
  vi.useRealTimers();
});

const text = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");

/** Search for the question over `bots`, each asked it in a task of its own, with `hits` found. */
async function search(bots: Bot[], hits: MessageHit[], settled: Task[] = [], reverseTasks = false) {
  vi.useFakeTimers({ now: NOW });
  const sent: unknown[] = [];
  const restored: string[] = [];
  bridge = {
    send: async (command: unknown) => void sent.push(command),
    invoke: (command: { type: string; key: string }) => {
      if (command.type === "restoreTask") {
        restored.push(command.key);
        return Promise.resolve();
      }
      return command.type === "searchMessages"
        ? Promise.resolve({
            hits,
            titles: Object.fromEntries(settled.map(({ key, title }) => [key, title])),
            truncated: false,
            indexing: false,
            archivedExcluded: 0,
            settled,
          })
        : new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  const live = bots.filter(({ id }) => !settled.some(({ botId }) => botId === id));
  if (reverseTasks) live.reverse();
  const state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      gatewayId: "e",
      target: 1,
      hello: 1,
    },
    bots,
    tasksByBot: Object.fromEntries(live.map(({ id }) => [id, [task(id)]])),
  };
  const view = (now: ClawtrateState) =>
    createElement(SearchPalette, {
      state: now,
      term: "beans",
      mac: true,
      onOpen: (target: SearchTarget) => void opened.push(target),
      onClose: () => {},
    });
  await act(() => void (tree = create(view(state))));
  await act(async () => void (await vi.advanceTimersByTimeAsync(PAUSE_MS)));
  // Deliver only the requested conversation, as a preview arriving after the press.
  const deliver = async ({ sessionKey, messageId, role, timestamp, snippet }: MessageHit) => {
    expect(sent.splice(0)).toEqual([{ type: "openSession", key: sessionKey, preview: true }]);
    const transcripts: ClawtrateState["transcripts"] = {
      [sessionKey]: {
        ...emptyActivity,
        linkedRuns: {},
        interSession: [],
        mcpTools: {},
        sessionKey,
        status: "ready",
        items: [
          {
            id: `item-${messageId}`,
            messageId,
            role,
            timestamp,
            model: null,
            blocks: [{ kind: "text", text: snippet }],
          },
        ],
        error: null,
        hasMore: false,
        live: null,
        loadedAt: NOW,
        runs: [],
      },
    };
    await act(() => tree!.update(view({ ...state, transcripts })));
  };
  return { deliver, restored };
}

/** A group's rows, each as drawn and as spoken. */
const rows = (group: "tasks" | "messages") =>
  tree!.root
    .findAllByProps({ "data-testid": `search-group-${group}` })[0]!
    .findAllByProps({ role: "option" })
    .filter((row) => typeof row.props["aria-label"] === "string")
    .map((row) => ({ drawn: text(row), said: String(row.props["aria-label"]), row }));

/** Each row names its own bot of `names`, both ways. */
function names(group: "tasks" | "messages", expected: string[]) {
  const found = rows(group);
  expect(found).toHaveLength(expected.length);
  found.forEach(({ drawn, said }, at) => {
    expect(drawn).toContain(expected[at]);
    expect(said).toContain(expected[at]);
  });
  expect(new Set(found.map(({ said }) => said)).size).toBe(expected.length);
}

for (const same of [false, true]) {
  for (const reverse of [false, true]) {
    it(`#6693: each task and message opens the right same-name bot with ${same ? "matching" : "different"} labels, ${reverse ? "south" : "north"} task first`, async () => {
      const bots = [bot("north", same ? "Balcony" : "Allotment"), bot("south", "Balcony")];
      // Keep the bot list fixed. The results can arrive in either order, independently.
      const tasks = reverse ? ["south", "north"] : ["north", "south"];
      const messages = tasks.toReversed().map((id) => hit(id, { timestamp: NOW }));
      const { deliver, restored } = await search(bots, messages, [], reverse);
      const label = (id: string) =>
        same
          ? `${id === "north" ? 1 : 2} of 2 · Reed · Balcony`
          : `Reed · ${id === "north" ? "Allotment" : "Balcony"}`;
      names("tasks", tasks.map(label));
      names(
        "messages",
        messages.map(({ botId }) => `to ${label(botId)}`),
      );
      for (const [index, botId] of tasks.entries()) {
        const { row } = rows("tasks")[index]!;
        await act(() => (row.props.onClick as () => void)());
        expect(opened.splice(0)).toEqual([{ kind: "task", botId, key: task(botId).key }]);
      }
      for (const [index, message] of messages.entries()) {
        const { row } = rows("messages")[index]!;
        await act(() => (row.props.onClick as () => void)());
        expect(opened).toEqual([]);
        await deliver(message);
        expect(opened.splice(0)).toMatchObject([
          {
            kind: "message",
            botId: message.botId,
            key: message.sessionKey,
            messageId: message.messageId,
          },
        ]);
      }
      expect(restored).toEqual([]);
    });
  }
}

it.each(["tasks", "messages"] as const)(
  "#6693: opening a settled result in %s restores the right chat even when both labels match",
  async (group) => {
    const settled = hit("south", { settled: true });
    const { deliver, restored } = await search(
      [bot("north", "Balcony"), bot("south", "Balcony")],
      [hit("north", { role: "assistant" }), settled],
      [task("south")],
    );
    names("tasks", ["1 of 2 · Reed · Balcony", "2 of 2 · Reed · Balcony"]);
    names("messages", ["1 of 2 · Reed · Balcony", "to 2 of 2 · Reed · Balcony"]);
    const { row } = rows(group)[1]!;
    await act(async () => (row.props.onClick as () => void)());
    expect(restored).toEqual([settled.sessionKey]);
    if (group === "messages") {
      expect(opened).toEqual([]);
      await deliver(settled);
    }
    expect(opened).toMatchObject([
      {
        botId: "south",
        key: settled.sessionKey,
        ...(group === "messages"
          ? { kind: "message", messageId: settled.messageId }
          : { kind: "task" }),
      },
    ]);
  },
);

it("#6693: with no labels each is told by its place, and Enter opens the selected one's own chat", async () => {
  const messages = [hit("north", { timestamp: NOW }), hit("south", { timestamp: NOW - 1 })];
  const { deliver } = await search([bot("north", null), bot("south", null)], messages);
  names("tasks", ["1 of 2 · Reed", "2 of 2 · Reed"]);
  names("messages", ["to 1 of 2 · Reed", "to 2 of 2 · Reed"]);
  const press = (key: string) =>
    act(async () => {
      const [palette] = tree!.root.findAllByProps({ className: "s-palette" });
      const nothing = () => {};
      const event = { target: null, nativeEvent: {}, preventDefault: nothing };
      (palette!.props.onKeyDown as (event: unknown) => void)({
        ...event,
        key,
        stopPropagation: nothing,
      });
    });
  await press("ArrowDown");
  await press("Enter");
  expect(opened.splice(0)).toEqual([{ kind: "task", botId: "south", key: task("south").key }]);
  await press("ArrowDown");
  await press("ArrowDown");
  await press("Enter");
  await deliver(messages[1]!);
  expect(opened).toMatchObject([
    { kind: "message", botId: "south", key: task("south").key, messageId: "m-south" },
  ]);
});

it("#6693: a bot with a name of its own is named by it alone", async () => {
  await search(
    [bot("north", "Allotment"), bot("kite", "Balcony", "Kite")],
    [hit("north"), hit("kite")],
  );
  expect(rows("tasks").map(({ said }) => said)).toEqual([
    expect.stringMatching(/, Reed(,|$)/),
    expect.stringMatching(/, Kite(,|$)/),
  ]);
  expect(rows("messages").map(({ said }) => said)).toEqual([
    `Message in ${ASKED}, from you to Reed: ${ASKED}`,
    `Message in ${ASKED}, from you to Kite: ${ASKED}`,
  ]);
});

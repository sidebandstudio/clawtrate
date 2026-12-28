// Who said what in a bot team's chat, and the way from a helper's answer to the task it was written
// in: the real conversation over the engine client's fold of made-up events, in both team modes.
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
  type TeamAsked,
  type TeamEntry,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import type { StoredEvent, Task as EngineTask } from "../../engine/src/wire/frames.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { OpenTaskContext } from "../src/cards/index.ts";
import { Conversation } from "../src/Conversation.tsx";
import {
  act,
  create,
  setUpRailWorld,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();
beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  const head = { append: () => {} };
  Object.assign(globalThis.document, { createElement: element, getElementById: () => null, head });
  Object.assign(globalThis, { innerHeight: 900, cancelAnimationFrame: () => {} });
});

const CHAT = "chat";
const T0 = Date.UTC(2026, 11, 28, 15);
const BOTS = ["Lark", "Moss", "Reed"].map(
  (name) => ({ id: name.toLowerCase(), name, role: "", status: "idle" }) as unknown as Bot,
);
/** Lark asks Moss two like things and Reed one, in one run; each answers in a line. */
const ASKS = [
  { taskId: "moss-1", botId: "moss", asked: "How many blue labels?", said: "42 blue." },
  { taskId: "moss-2", botId: "moss", asked: "How many green labels?", said: "61 green." },
  { taskId: "reed-1", botId: "reed", asked: "Which shelf is free?", said: "The third." },
];

type Given = {
  route?: "open" | "lead";
  /** The helpers' tasks the list here holds. */
  listed?: readonly string[];
  bots?: readonly Bot[];
  /** What each helper's run did besides answering. */
  actions?: number;
  /** Each answer is longer than the chat holds. */
  cut?: true;
};

let shown: Renderer | null = null;
afterEach(async () => {
  await act(() => shown?.unmount());
  shown = null;
});

function chatOf(listed: readonly string[], bots: readonly Bot[]) {
  let n = 0;
  const event = (kind: string, payload: Record<string, unknown>): StoredEvent => {
    n += 1;
    const ids = { sequence: n, eventId: `e${n}`, commandId: `c${n}`, taskId: CHAT };
    return { ...ids, kind, occurredAt: T0 + n * 60_000, payload };
  };
  const message = (messageId: string, text: string, more: object) =>
    event("message.sent", { messageId, role: "person", text, ordinal: n, ...more });
  const row = {
    ...{ id: CHAT, botId: "lark", title: "Parcel", status: "idle", archivedAt: null },
    ...{ startedBy: null, isMain: false, createdAt: T0, updatedAt: T0, lastSequence: 0 },
  } as unknown as EngineTask;
  const empty = fromSnapshot({
    ...{ t: "task.snapshot", taskId: CHAT, sequence: 0, task: row, earlier: false },
    ...{ messages: [], turns: [], items: [], requests: [] },
  });
  const events = [
    message("ask", "Is the parcel ready?", { startsTurn: "r1" }),
    event("turn.began", { turnId: "r1", canSteer: false }),
    ...ASKS.map(({ taskId, botId, asked }) =>
      event("item.changed", {
        ...{ turnId: "r1", itemId: `call-${taskId}`, kind: "tool_call", status: "completed" },
        ...{ title: "clawtrate: message_bot", engineTool: "message_bot", detail: "Started." },
        ...{ startedTaskId: taskId, startedTurnId: `${taskId}:run`, messagedBotId: botId, asked },
      }),
    ),
    event("turn.ended", { turnId: "r1", status: "finished" }),
    ...ASKS.flatMap(({ taskId, botId, said }) => [
      message(`${taskId}:back`, said, {
        ...{ fromBot: botId, fromTask: taskId, startsTurn: `${taskId}:read` },
      }),
      event("turn.began", { turnId: `${taskId}:read`, canSteer: false }),
      event("turn.ended", { turnId: `${taskId}:read`, status: "finished" }),
    ]),
  ];
  const tasks: Record<string, { key: string }[]> = { lark: [{ key: CHAT }], moss: [], reed: [] };
  for (const { taskId, botId } of ASKS)
    if (listed.includes(taskId)) tasks[botId]!.push({ key: taskId });
  const folded = applyEvents(empty, events);
  return { transcript: transcriptOf(CHAT, folded, T0, undefined, [...bots], tasks), tasks };
}

/** The chat as someone sees it, and each task a press in it opened. */
async function draw({ route = "open", actions = 0, cut, ...given }: Given = {}) {
  const { bots = BOTS, listed = ASKS.map(({ taskId }) => taskId) } = given;
  const { transcript, tasks } = chatOf(listed, bots);
  const by = { at: T0 + 180_000, runId: "r1", messageId: null };
  const asked = ASKS.map(
    ({ taskId, botId }) =>
      ({
        ...{ taskKey: taskId, botId, asked: by, state: "answered", actions, run: null },
      }) as TeamAsked,
  );
  const entries = ASKS.map(
    ({ taskId, botId, said }, i) =>
      ({
        ...{ id: `${taskId}:reply`, at: T0 + i, n: i, botId, taskKey: taskId, asked: by },
        ...{ kind: "answer", text: said, pictures: [], files: [], ...(cut && { cut }) },
      }) as TeamEntry,
  );
  const task = {
    ...{ key: CHAT, botId: "lark", title: "Parcel", status: "done", updatedAt: T0 },
    teamChat: { teamId: "t", route, botIds: ["lark", "moss", "reed"], atWork: false },
  } as unknown as Task;
  const state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...{ status: "connected", engine: true, canOperate: true, canManage: true, connectedAt: 1 },
      ...{ gatewayId: "g", botTeams: true, botTeamOpen: true },
    },
    bots: [...bots],
    tasksByBot: { ...tasks, lark: [task] } as ClawtrateState["tasksByBot"],
    transcripts: { [CHAT]: transcript },
  };
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async ({ type }: { type: string }) =>
      type === "readTeamAsked"
        ? { status: "read", asked }
        : type === "readTeamEntries"
          ? { status: "page", entries, earlier: null }
          : new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  const opened: string[] = [];
  const props = {
    ...{ task, bot: BOTS[0], taskCount: 1, discovery: state.discovery, transcript },
    ...{ openError: null, panelOpen: false, strip: null, refreshNote: false },
    ...{ interactive: true, connection: state.connection, online: true, current: true },
    ...{ onTogglePanel() {}, onOpenPanel() {}, onBack() {}, onReload() {} },
  };
  const openTask = (botId: string, key: string) => void opened.push(`${botId}/${key}`);
  await act(async () => {
    shown = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(
          OpenTaskContext.Provider,
          { value: openTask },
          createElement(Conversation, props as never),
        ),
      }),
    );
  });
  return { root: shown!.root, opened };
}

const host = (node: Instance, test: (props: Instance["props"]) => boolean) =>
  node.findAll((each) => typeof each.type === "string" && test(each.props));
/** All the words `node` shows, in order. */
const words = (node: Instance | string): string =>
  typeof node === "string"
    ? node
    : (node as Instance & { children: (Instance | string)[] }).children.map(words).join(" ");
const plain = (node: Instance) => words(node).replace(/\s+/g, " ").trim();
const faceOf = (node: Instance) =>
  node.findAll(({ type, props }) => typeof type === "function" && props.bot !== undefined)[0]!.props
    .bot as Bot;

it("#6681: each opened request names the lead that asked it above its words, and which bot it asked", async () => {
  const { root } = await draw();
  const [line] = host(root, (props) => props["data-testid"] === "team-asked");
  const items = host(line!, (props) => props.className === "exchange-item");
  expect(items.map((item) => plain(item))).toEqual([
    expect.stringMatching(/^Lark asked Moss \d+:\d\d [AP]M How many blue labels\?$/),
    expect.stringMatching(/^Lark asked Moss \d+:\d\d [AP]M How many green labels\?$/),
    expect.stringMatching(/^Lark asked Reed \d+:\d\d [AP]M Which shelf is free\?$/),
  ]);
  // The name in bold and the face beside the words are the speaker's.
  for (const item of items) {
    expect(item.findAll(({ type }) => type === "b").map(textOf)).toEqual(["Lark"]);
    expect(faceOf(item).name).toBe("Lark");
  }
});

it("#6681: each reply stays under the name of the bot that wrote it", async () => {
  const { root } = await draw();
  const rows = host(root, (props) => props.className === "team-said");
  expect(rows.map((row) => [row.props["aria-label"], faceOf(row).name])).toEqual([
    ["Moss", "Moss"],
    ["Moss", "Moss"],
    ["Reed", "Reed"],
  ]);
  for (const [i, { said }] of ASKS.entries()) expect(plain(rows[i]!)).toContain(said);
});

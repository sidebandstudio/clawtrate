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
import { approvalCard, questionCard } from "../../engine-client/src/fold/cards.ts";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import type { StoredEvent, Task as EngineTask } from "../../engine/src/wire/frames.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { OpenTaskContext } from "../src/cards/index.ts";
import { goBack } from "../src/cards/MessagedCard.tsx";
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
  /** What has become of a helper's task, which the list then no longer holds. */
  ended?: Readonly<Record<string, "archived" | "gone">>;
  /** Who is on the team now, where that isn't who the chat began with. */
  members?: readonly string[];
  /** The last bot asked answered first. */
  reversed?: true;
  /** The record has no words of what was asked. */
  wordless?: true;
  /** The helper's task that waits on the person, though it answered. */
  waits?: string;
  /** A direct message after the lead's run. */
  direct?: "no-reply" | "stopped";
  request?: "waiting" | "stopped" | "missing";
  /** This helper finished with a file but no words to return. */
  fileOnly?: string;
};

let shown: Renderer | null = null;
afterEach(async () => {
  await act(() => shown?.unmount());
  shown = null;
});

function chatOf(
  listed: readonly string[],
  bots: readonly Bot[],
  ended: NonNullable<Given["ended"]> = {},
  answers: typeof ASKS = ASKS,
  wordless = false,
  direct?: Given["direct"],
) {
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
        ...{ startedTaskId: taskId, startedTurnId: `${taskId}:run`, messagedBotId: botId },
        ...(!wordless && { asked }),
      }),
    ),
    event("turn.ended", { turnId: "r1", status: "finished" }),
    ...answers.flatMap(({ taskId, botId, said }) => [
      message(`${taskId}:back`, said, {
        ...{ fromBot: botId, fromTask: taskId, startsTurn: `${taskId}:read` },
      }),
      event("turn.began", { turnId: `${taskId}:read`, canSteer: false }),
      event("turn.ended", { turnId: `${taskId}:read`, status: "finished" }),
    ]),
    ...Object.entries(ended).map(([taskId, targetState]) =>
      event("handoff.target", { taskId, targetState, targetEnd: "replied" }),
    ),
  ];
  const tasks: Record<string, { key: string }[]> = { lark: [{ key: CHAT }], moss: [], reed: [] };
  for (const { taskId, botId } of ASKS)
    if (listed.includes(taskId)) tasks[botId]!.push({ key: taskId });
  if (direct) {
    const taskId = "moss-direct";
    const botId = "moss";
    tasks.moss!.push({ key: taskId });
    events.push(
      message("direct", "Send the table.", { handedTo: { taskId, botId, state: "open" } }),
    );
    events.push(event("handoff.target", { taskId, targetState: "open", targetEnd: direct }));
    if (direct === "stopped") {
      const runs = [{ taskId, botId, turnId: "direct-run", was: "waiting" }];
      events.push(
        message("stop", "The team was stopped.", { role: "system", chatStopped: { runs } }),
      );
    }
  }
  const folded = applyEvents(empty, events);
  return { transcript: transcriptOf(CHAT, folded, T0, undefined, [...bots], tasks), tasks };
}

/** The chat as someone sees it, and each task a press in it opened. */
async function draw({ route = "open", actions = 0, cut, ...given }: Given = {}) {
  const { bots = BOTS, ended = {}, members } = given;
  const answers = (given.reversed ? ASKS.toReversed() : ASKS).filter(
    ({ taskId }) => taskId !== given.fileOnly,
  );
  const { listed = ASKS.map(({ taskId }) => taskId).filter((id) => !(id in ended)) } = given;
  const { transcript, tasks } = chatOf(listed, bots, ended, answers, given.wordless, given.direct);
  const by = { at: T0 + 180_000, runId: "r1", messageId: null };
  const asked = ASKS.map(
    ({ taskId, botId }) =>
      ({
        ...{ taskKey: taskId, botId, asked: by, actions, run: null },
        state:
          taskId === given.fileOnly ? "no-reply" : taskId === given.waits ? "waiting" : "answered",
      }) as TeamAsked,
  );
  const helper = asked[0]!;
  if (given.request) {
    helper.state = given.request === "stopped" ? "stopped" : "waiting";
    helper.openQuestion = helper.state === "stopped";
    if (given.request !== "missing") helper.run = { ...transcript.runs[0]!, id: "team" };
  }
  const entries = answers.map(
    ({ taskId, botId, said }, i) =>
      ({
        ...{ id: `${taskId}:reply`, at: T0 + i, n: i, botId, taskKey: taskId, asked: by },
        ...{ kind: "answer", text: said, pictures: [], files: [], ...(cut && { cut }) },
      }) as TeamEntry,
  );
  if (given.direct) {
    const at = T0 + 20 * 60_000;
    const taskKey = "moss-direct";
    const who = { taskKey, botId: "moss", asked: { at, runId: null, messageId: "direct" } };
    const stopped = given.direct === "stopped";
    const turnId = "direct-run";
    asked.push({
      ...who,
      state: given.direct,
      actions: 0,
      run: {
        ...transcript.runs[0]!,
        id: turnId,
        state: stopped ? "stopped" : "completed",
        steps: [],
        startedAt: at,
        endedAt: at + 1000,
      },
    });
    if (stopped) {
      const card = questionCard({
        id: "size",
        turnId,
        taskId: taskKey,
        kind: "question",
        prompt: "Which size?",
        options: [],
        status: "open",
        answer: null,
        createdAt: at,
      });
      entries.push({ ...who, kind: "question", id: "size", n: entries.length, at, card });
    }
  }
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
    ...(members && {
      botTeams: [
        {
          ...{ id: "t", name: "Parcel", leadBotId: "lark", example: null, goal: null, route },
          ...{ revision: 2, chatKey: null },
          members: members.map((botId) => ({ botId, role: "" })),
        },
      ] as unknown as NonNullable<ClawtrateState["botTeams"]>,
    }),
  };
  if (given.request) {
    const request = {
      id: "ask",
      taskId: helper.taskKey,
      status: "open",
      answer: null,
      options: [],
      createdAt: T0,
    };
    state.transcripts[helper.taskKey] = {
      ...transcript,
      sessionKey: helper.taskKey,
      questions: [
        questionCard({ ...request, turnId: "team", kind: "question", prompt: "Which shelf?" }),
      ],
      approvals: [
        approvalCard(
          { ...request, turnId: "later", kind: "approval", prompt: "Move the labels?" },
          helper.botId,
        ),
      ],
    };
  }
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

/** Where a press came from: no transcript is laid out here. */
const PRESSED = { closest: () => null };
const press = (button: Instance) =>
  act(async () => (button.props.onClick as (event: object) => void)({ currentTarget: PRESSED }));
const nameOf = (button: Instance) => (button.props["aria-label"] as string) ?? plain(button);
/** The ways to a helper's task under `node`. */
const waysIn = (node: Instance) =>
  node
    .findAll(({ type }) => type === "button")
    .filter((each) => /Open in |Open this message in /.test(nameOf(each)));

it("#7113: a direct request that finished with no words back opens the helper's own chat", async () => {
  const { root, opened } = await draw({ direct: "no-reply" });
  const rows = host(root, (props) => props.className === "team-said");
  const finished = rows.filter((row) => plain(row).includes("Moss finished"));
  expect(finished).toHaveLength(1);
  const ways = waysIn(finished[0]!);
  expect(ways.map(nameOf)).toEqual(["Open in Moss"]);
  await press(ways[0]!);
  expect(opened).toEqual(["moss/moss-direct"]);
});

it("#7114: Stop all says a helper was waiting without claiming its question closed", async () => {
  const { root } = await draw({ direct: "stopped" });
  const [stop] = host(root, (props) => props["data-testid"] === "team-stopped");
  expect(plain(stop!)).toContain("Stopped while waiting");
  expect(plain(stop!)).not.toMatch(/closed|for you/);
});

it("#6683: in Team chat each short answer opens the task it was written in, though its bot did nothing else", async () => {
  const { root, opened } = await draw();
  const rows = host(root, (props) => props.className === "team-said");
  expect(rows.map((row) => waysIn(row).map(nameOf))).toEqual([
    ["Open in Moss"],
    ["Open in Moss"],
    ["Open in Reed"],
  ]);
  for (const row of rows) await press(waysIn(row)[0]!);
  expect(opened).toEqual(["moss/moss-1", "moss/moss-2", "reed/reed-1"]);
});

it("#8069: when only a file stays with a helper, its finished row opens that exact task", async () => {
  const { root, opened } = await draw({ fileOnly: "moss-2" });
  const rows = host(root, (props) => props.className === "team-said");
  const finished = rows.filter((row) => plain(row).includes("Moss finished"));
  expect(finished).toHaveLength(1);
  const links = waysIn(finished[0]!);
  expect(links.map(nameOf)).toEqual(["Open in Moss"]);
  await press(links[0]!);
  expect(opened).toEqual(["moss/moss-2"]);
  expect(rows.filter((row) => plain(row).includes("42 blue."))).toHaveLength(1);

  // The other request is still listed. It cannot stand in for the missing task.
  await act(() => shown?.unmount());
  const other = await draw({ fileOnly: "moss-2", listed: ["moss-1"] });
  const missing = host(other.root, (props) => props.className === "team-said").find((row) =>
    plain(row).includes("Moss finished"),
  );
  expect(waysIn(missing!)).toEqual([]);
});

it("#6683: Through the lead each short answer opens the task it was written in", async () => {
  const { root, opened } = await draw({ route: "lead" });
  const rows = host(root, (props) => props["data-testid"] === "received-card");
  for (const [i, { said }] of ASKS.entries()) expect(plain(rows[i]!)).toContain(said);
  for (const row of rows) await press(waysIn(row)[0]!);
  expect(opened).toEqual(["moss/moss-1", "moss/moss-2", "reed/reed-1"]);
});

it("#6683: an answer has one way to its task, with what its bot did or after words the chat cut", async () => {
  const ways = async (given: Given) => {
    const { root } = await draw(given);
    const [row] = host(root, (props) => props.className === "team-said");
    const names = waysIn(row!).map(nameOf);
    await act(() => shown?.unmount());
    return names;
  };
  expect(await ways({ actions: 3 })).toEqual(["3 actions by Moss. Open in Moss"]);
  expect(await ways({ cut: true })).toEqual(["Open in Moss"]);
});

for (const route of ["open", "lead"] as const) {
  it(`#6683: an answer whose task is gone or out of this person's reach keeps its words and offers no way there (${route})`, async () => {
    // Moss still has its other task: only the one the answer was written in counts.
    const { root, opened } = await draw({ route, listed: ["moss-2"], actions: 2 });
    for (const { said } of ASKS) expect(plain(root)).toContain(said);
    for (const way of waysIn(root)) await press(way);
    expect(new Set(opened)).toEqual(new Set(["moss/moss-2"]));
    if (route === "open") expect(plain(root)).toContain("2 actions");
  });
}

for (const request of ["waiting", "stopped", "missing"] as const) {
  it(`#8155: a helper's ${request} run never shows a later run's approval in the team chat`, async () => {
    const { root } = await draw({ request });
    const rows = host(root, (props) => props.className === "team-said");
    const needs = rows.at(-1)!;
    expect(waysIn(needs).map(nameOf)).toEqual(["Open in Moss"]);
    expect(host(needs, (props) => props["data-testid"] === "approval-card")).toHaveLength(0);
    expect(host(needs, (props) => props["data-testid"] === "question-card")).toHaveLength(
      request === "missing" ? 0 : 1,
    );
  });
}

it("#6683: a bot that answered and waits on the person has a way to its task in each row, told apart", async () => {
  const { root, opened } = await draw({ waits: "moss-1" });
  const rows = host(root, (props) => props.className === "team-said");
  const ways = rows.flatMap(waysIn);
  expect(ways.map(nameOf)).toEqual([
    "Open in Moss",
    "Open in Moss",
    "Open in Reed",
    "Open in Moss",
  ]);
  expect(new Set(ways.map((way) => way.props.id)).size).toBe(4);
  for (const way of ways) await press(way);
  expect(opened).toEqual(["moss/moss-1", "moss/moss-2", "reed/reed-1", "moss/moss-1"]);
});

it("#6683: an answer of a bot that was deleted offers no way to its task", async () => {
  for (const route of ["open", "lead"] as const) {
    const { root } = await draw({ route, listed: ["moss-1", "moss-2"], bots: BOTS.slice(0, 2) });
    expect(plain(root)).toContain("The third.");
    expect(waysIn(root).map(nameOf).join()).not.toMatch(/Reed|removed|another bot/);
    await act(() => shown?.unmount());
  }
});

/** Each request's card through the lead: the ways to its task beside the folded line, then in it. */
const requestsOf = (root: Instance) =>
  host(root, (props) => props.className === "peer-line peer-send").map((send) => {
    const [card] = host(send, (props) => props["data-testid"] === "messaged-card");
    const opened = waysIn(card!);
    return { card: card!, opened, folded: waysIn(send).filter((way) => !opened.includes(way)) };
  });

it("#6683: Through the lead each request opens the task it started, folded and opened, and each card names who wrote it", async () => {
  const { root, opened } = await draw({ route: "lead" });
  const requests = requestsOf(root);
  const answers = host(root, (props) => props["data-testid"] === "received-card");
  const writer = (card: Instance) =>
    faceOf(host(card, (props) => props.className === "exchange-item")[0]!).name;
  expect(requests.map(({ card }) => writer(card))).toEqual(["Lark", "Lark", "Lark"]);
  expect(answers.map(writer)).toEqual(["Moss", "Moss", "Reed"]);
  for (const [i, { asked }] of ASKS.entries()) expect(plain(requests[i]!.card)).toContain(asked);
  for (const way of ["folded", "opened"] as const) {
    expect(requests.map((request) => request[way].map(nameOf))).toEqual([
      ["Open this message in Moss's task"],
      ["Open this message in Moss's task"],
      ["Open this message in Reed's task"],
    ]);
    // The last asked first: each goes by its own request, not by its place or its bot.
    for (const request of requests.toReversed()) await press(request[way][0]!);
    expect(opened.splice(0)).toEqual(["reed/reed-1", "moss/moss-2", "moss/moss-1"]);
  }
});

it("#6683: a request and an answer whose task was archived or deleted keep their words with no way there, folded or opened", async () => {
  const ended = { "moss-1": "archived", "reed-1": "gone" } as const;
  const { root, opened } = await draw({ route: "lead", ended });
  const requests = requestsOf(root);
  const answers = host(root, (props) => props["data-testid"] === "received-card");
  for (const [i, { asked, said }] of ASKS.entries()) {
    expect(plain(requests[i]!.card)).toContain(asked);
    expect(plain(answers[i]!)).toContain(said);
  }
  expect(requests.map(({ folded, opened }) => [folded.length, opened.length])).toEqual([
    [0, 0],
    [1, 1],
    [0, 0],
  ]);
  expect(answers.map((answer) => waysIn(answer).length)).toEqual([0, 1, 0]);
  for (const way of waysIn(root)) await press(way);
  expect(new Set(opened)).toEqual(new Set(["moss/moss-2"]));
});

for (const route of ["open", "lead"] as const)
  it(`#6683: a helper since swapped out of the team keeps its name over what it said, and its task opens (${route})`, async () => {
    const { root, opened } = await draw({ route, members: ["lark", "reed"] });
    const answers = host(root, (props) =>
      route === "open" ? props.className === "team-said" : props["data-testid"] === "received-card",
    );
    expect(answers.map((answer) => faceOf(answer).name)).toEqual(["Moss", "Moss", "Reed"]);
    for (const answer of answers) await press(waysIn(answer)[0]!);
    expect(opened).toEqual(["moss/moss-1", "moss/moss-2", "reed/reed-1"]);
    // What Lark asked still names Moss.
    expect(plain(root)).toContain(route === "open" ? "Lark asked Moss" : "Messaged Moss");
  });

for (const route of ["open", "lead"] as const)
  it(`#6683: with answers back in the other order and one's task gone, each opens its own, and the way back is to this chat with its unsent words (${route})`, async () => {
    const DRAFT = "Then print the labels.";
    const given = { route, reversed: true, ended: { "moss-1": "archived" } } as const;
    let { root, opened } = await draw(given);
    const field = () => root.findAllByProps({ "data-testid": "composer-input" })[0]!;
    const type = (value: string) =>
      act(async () => {
        const target = { value, selectionStart: value.length, selectionEnd: value.length };
        (field().props.onChange as (event: object) => void)({ target, currentTarget: target });
      });
    await type(DRAFT);
    const answers = () =>
      host(root, (props) =>
        route === "open"
          ? props.className === "team-said"
          : props["data-testid"] === "received-card",
      );
    // Reed's words first, then Moss's second and first: each under its own writer.
    expect(answers().map((answer) => faceOf(answer).name)).toEqual(["Reed", "Moss", "Moss"]);
    for (const [i, { said }] of ASKS.toReversed().entries())
      expect(plain(answers()[i]!)).toContain(said);
    expect(answers().map((answer) => waysIn(answer).length)).toEqual([1, 1, 0]);

    // The ways that come back here: an answer's in Team chat, a request's through the lead.
    const ways = () =>
      route === "open"
        ? answers().flatMap((answer) => waysIn(answer))
        : requestsOf(root)
            .toReversed()
            .flatMap(({ folded }) => folded);
    if (route === "lead") {
      for (const answer of answers()) for (const way of waysIn(answer)) await press(way);
      expect(opened.splice(0)).toEqual(["reed/reed-1", "moss/moss-2"]);
    }
    for (const [i, task] of ["reed/reed-1", "moss/moss-2"].entries()) {
      expect(ways()).toHaveLength(2);
      await press(ways()[i]!);
      expect(opened).toEqual([task]);
      // That task covers this chat, then the way back opens it again.
      await act(() => shown?.unmount());
      const back: string[] = [];
      expect(goBack(task.split("/")[1]!, (botId, key) => back.push(`${botId}/${key}`))).toBe(true);
      expect(back).toEqual([`lark/${CHAT}`]);
      ({ root, opened } = await draw(given));
      expect(field().props.value).toBe(DRAFT);
    }
    await type("");
  });

for (const from of ["answer", "request"] as const)
  it(`#6683: back from the task of either of two like ${from}s, the focus is on the link that opened it`, async () => {
    // A request without its words has the way to its task in their place.
    const given: Given = from === "request" ? { wordless: true } : {};
    const waysFrom = (root: Instance) =>
      host(root, (props) =>
        from === "answer" ? props.className === "team-said" : props["data-testid"] === "team-asked",
      ).flatMap(waysIn);
    for (const [i, task] of ["moss/moss-1", "moss/moss-2"].entries()) {
      const left = await draw(given);
      await press(waysFrom(left.root)[i]!);
      expect(left.opened).toEqual([task]);
      await act(() => shown?.unmount());
      expect(goBack(task.split("/")[1]!, () => {})).toBe(true);

      const frames: (() => void)[] = [];
      vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
      vi.stubGlobal("HTMLDetailsElement", class {});
      vi.stubGlobal("Element", class {});
      const line = { open: false, setAttribute() {}, removeAttribute() {}, closest: () => null };
      const focused: Instance[] = [];
      try {
        const back = await draw(given);
        vi.spyOn(document, "getElementById").mockImplementation((id) => {
          const [node] = host(shown!.root, (props) => props.id === id);
          if (node === undefined) return null;
          return {
            closest: (what: string) => (what === "details" && from === "request" ? line : null),
            ...{ parentElement: null, scrollIntoView() {}, focus: () => void focused.push(node) },
          } as never;
        });
        await act(() => {
          for (let n = 0; n < 30 && frames.length > 0; n += 1)
            for (const run of frames.splice(0)) run();
        });
        expect(focused.map(plain)).toEqual(["Open in Moss"]);
        // Its place in the chat, and the task it goes to: not the other's with the same words.
        const ids = waysFrom(back.root).map((way) => way.props.id);
        expect(ids.indexOf(focused[0]!.props.id)).toBe(i);
        expect(new Set(ids).size).toBe(ids.length);
        await press(focused[0]!);
        expect(back.opened).toEqual([task]);
        expect(line.open).toBe(from === "request");
      } finally {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
      }
      await act(() => shown?.unmount());
    }
  });

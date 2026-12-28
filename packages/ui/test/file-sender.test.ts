// Who a file's Info says sent it, from the engine's own record to the Work pane: the record is folded
// as the client folds it, the card draws the message, its file is pressed, and the real pane of the
// task it is open in says who sent it.
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type InterSessionMessage,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredEvent, Task as EngineTask } from "../../engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BotFiles } from "../src/BotFiles.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { BotMessageCardView, IncomingLine, ReceivedCardView } from "../src/cards/MessagedCard.tsx";
import { MessageFiles } from "../src/cards/MessageFiles.tsx";
import { stampTime } from "../src/format.ts";
import type { ArtifactRequest } from "../src/work/artifact-request.ts";
import { ExchangePage } from "../src/work/ExchangePage.tsx";
import { WorkLinksContext, type WorkLinks } from "../src/work/links.tsx";
import { steppedRequest } from "../src/work/reader-steps.ts";
import { WorkPanel } from "../src/WorkPanel.tsx";
import {
  act,
  create,
  setOpen,
  setUpOpenWatch,
  setUpRailWorld,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
setUpOpenWatch();
beforeAll(() => {
  vi.stubGlobal("HTMLDetailsElement", class {});
  vi.stubGlobal("HTMLElement", class {});
});
afterAll(() => vi.unstubAllGlobals());

const T0 = 1_795_000_000_000;
const HERE = "marlow-task";
const THEIRS = "juno-task";

const named = (id: string, name: string) =>
  ({ id, name, role: "", status: "idle" }) as never as Bot;
const JUNO = named("juno", "Juno");
const MARLOW = named("marlow", "Marlow");

let gateway = 0;
/** The bots the state lists now: a test renames or removes one. */
let bots: Bot[] = [];
let connection = initialState.connection;
let exchange: unknown[] = [];
beforeEach(() => {
  bots = [JUNO, MARLOW];
  // Each test has a gateway of its own, so none reopens the file the last one left open.
  gateway += 1;
  connection = {
    ...initialState.connection,
    ...{ status: "connected", engine: true, gatewayId: `g${gateway}`, target: 1, connectedAt: 1 },
  } as typeof connection;
  exchange = [];
});
const bridge = {
  info: { kind: "desktop", version: "0.0.0-test", engine: true },
  getState: () => ({ ...initialState, connection, bots }),
  subscribe: () => () => {},
  send: async () => {},
  invoke: (command: { type: string }) =>
    command.type === "readExchange"
      ? Promise.resolve({ status: "page", asked: 1, earlier: null, messages: exchange })
      : new Promise(() => {}),
} as unknown as ClawtrateBridge;

// The engine's record ------------------------------------------------------------------

const PLAN = { id: "file-plan", name: "bed-plan.pdf", type: "application/pdf", size: 861 };
const REPORT = { id: "file-report", name: "report.pdf", type: "application/pdf", size: 412 };
let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => {
  sequence += 1;
  return {
    ...{ sequence, eventId: `e${sequence}`, commandId: `c${sequence}`, taskId: HERE },
    ...{ kind, occurredAt: T0, payload },
  } as StoredEvent;
};

/** Marlow's task, which Juno started by sending `bed-plan.pdf`; Marlow hands `report.pdf` back. */
function marlowsTask(from: Record<string, unknown> = { fromBot: "juno" }): Transcript {
  const task = {
    ...{ id: HERE, botId: "marlow", title: "Beds", status: "idle", waitingFor: null },
    startedBy: from.fromBot ? { botId: "juno", taskId: THEIRS, depth: 1 } : null,
    ...{ createdAt: T0, updatedAt: T0, lastSequence: 0, archivedAt: null },
  } as unknown as EngineTask;
  const record = applyEvents(
    fromSnapshot({
      ...{ t: "task.snapshot", taskId: HERE, sequence: 0, task, earlier: false },
      ...{ messages: [], turns: [], items: [], requests: [] },
    } as never),
    [
      event("message.sent", {
        ...{ messageId: "m1", role: "person", text: "Here is the plan", ordinal: 1 },
        ...{ startsTurn: "u1", files: [PLAN], ...from },
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      event("file.sent", { messageId: "m2", turnId: "u1", text: "", ordinal: 2, file: REPORT }),
      event("turn.ended", { turnId: "u1", status: "finished" }),
    ],
  );
  return transcriptOf(HERE, record, T0, undefined, bots);
}

// The conversation and the pane --------------------------------------------------------

const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((done) => setTimeout(done, 0));
  });
const all = (tree: Renderer, test: (node: Instance) => boolean) =>
  tree.root.findAll((node) => typeof node.type === "string" && test(node));
const words = (node: Instance | string): string =>
  typeof node === "string"
    ? node
    : (node as Instance & { children: Array<Instance | string> }).children.map(words).join("");
/** The `<details>` drawn last, as the page holds it; every other element is only drawn. */
let card: object | null = null;
const mocks = {
  createNodeMock: (host: { type: unknown }) =>
    host.type === "details"
      ? (card = { focus: () => {}, querySelector: () => null, contains: () => false })
      : null,
};
async function drawn(element: ReactElement): Promise<Renderer> {
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: element }), mocks);
  });
  await settle();
  return tree;
}
const pressFile = (tree: Renderer, name: string) =>
  act(async () => {
    const row = all(tree, ({ props }) => String(props["aria-label"]).startsWith(`${name}, `))[0];
    expect(row, `${name} is a row that opens`).toBeDefined();
    (row!.props.onClick as () => void)();
  });

/** `element` drawn in the conversation of `me`'s task, `name` pressed: what the pane is asked for. */
async function asked(element: ReactElement, name = PLAN.name, me = MARLOW, taskKey = HERE) {
  let request: ArtifactRequest | null = null;
  const openArtifact: WorkLinks["openArtifact"] = (each) => {
    request = { ...each, openedOn: each.shown, nonce: (sequence += 1) };
  };
  const env = {
    ...{ taskKey, bot: me, bots, connection, connected: true, openTask: null },
    transcript: { items: [], runs: [], approvals: [], questions: [] },
    ...{ runOf: () => undefined, transcripts: {} },
  } as unknown as CardEnv;
  const tree = await drawn(
    createElement(WorkLinksContext.Provider, {
      value: { openArtifact } as unknown as WorkLinks,
      children: createElement(CardEnvContext.Provider, { value: env, children: element }),
    }),
  );
  // A card of a message this bot sent reads what was said back once it is open.
  if (me !== MARLOW) await act(async () => setOpen(card!, true));
  await settle();
  await pressFile(tree, name);
  expect(request).not.toBeNull();
  return request!;
}

/** The Work pane of `me`'s task, on Library, with `request` asked of it. */
function pane(request: ArtifactRequest | null, transcript?: Transcript, me = MARLOW, key = HERE) {
  const task = { key, botId: me.id, title: "Beds", status: "idle" } as unknown as Task;
  return createElement(WorkPanel, {
    ...{ bot: bots.find((bot) => bot.id === me.id) ?? me, bots, task, tasks: [task], transcript },
    ...{ drawer: false, onClose: () => {}, tab: "files", onTab: () => {}, online: true },
    ...{ closeRef: { current: null }, panelRef: { current: null }, connectedAt: 1 },
    ...{ fileRequest: null, artifactRequest: request, onShowInChat: null, onFilePath: () => {} },
    ...{ connection, interactive: true, transcripts: {} },
  } as never);
}
/** What the open file's Info says after "Sent", or null when it has no such line. */
function sentLine(tree: Renderer): string | null {
  const facts = all(tree, ({ props }) => props.className === "facts reader-facts");
  expect(facts, "one file is open").toHaveLength(1);
  const row = facts[0]!.findAll((node) => node.type === "div" && words(node).startsWith("Sent"))[0];
  return row ? words(row).slice("Sent".length) : null;
}
const infoOf = async (request: ArtifactRequest, transcript?: Transcript) =>
  sentLine(await drawn(pane(request, transcript)));

const received = (transcript: Transcript) =>
  createElement(ReceivedCardView, { message: transcript.interSession[0]!, run: undefined });
const AT = stampTime(T0);

describe("Info names the bot that sent the file, not the bot whose task it is open in", () => {
  it("#6457: a file another bot sent says that bot, in its card and in its line", async () => {
    const transcript = marlowsTask();
    expect(await infoOf(await asked(received(transcript)), transcript)).toBe(`By Juno, ${AT}`);
    const line = createElement(IncomingLine, { message: transcript.interSession[0]! });
    expect(await infoOf(await asked(line), transcript)).toBe(`By Juno, ${AT}`);
  });

  it("#6457: a file the task's own bot made says that bot", async () => {
    const transcript = marlowsTask();
    const { files } = transcript.items.find((item) => item.files)!;
    const own = createElement(BotFiles, { taskKey: HERE, files: files!, sentAt: T0 });
    expect(await infoOf(await asked(own, REPORT.name), transcript)).toBe(`By Marlow, ${AT}`);
  });

  it("#6457: a renamed sender has its name now, also while its file is open", async () => {
    const transcript = marlowsTask();
    const request = await asked(received(transcript));
    const tree = await drawn(pane(request, transcript));
    expect(sentLine(tree)).toBe(`By Juno, ${AT}`);
    bots = [named("juno", "Juniper"), MARLOW];
    await act(async () =>
      tree.update(createElement(BridgeProvider, { bridge, children: pane(request, transcript) })),
    );
    expect(sentLine(tree)).toBe(`By Juniper, ${AT}`);
  });

  it("#6457: removing a sender clears its name from a file that is already open", async () => {
    const request = await asked(received(marlowsTask()));
    bots = [MARLOW];
    expect(await infoOf(request)).toBe(AT);
    // Read again after it was deleted, the record has only its id: no id, no other bot's name.
    const later = marlowsTask();
    expect(later.interSession[0]).toMatchObject({ senderAgentId: "juno", senderLabel: null });
    expect(await infoOf(await asked(received(later)), later)).toBe(AT);
  });

  it("#6457: a rename followed by removal cannot put the old sender back on a file", async () => {
    const transcript = marlowsTask();
    const request = await asked(received(transcript));
    const tree = await drawn(pane(request, transcript));
    const refresh = () =>
      act(async () =>
        tree.update(createElement(BridgeProvider, { bridge, children: pane(request, transcript) })),
      );
    bots = [named("juno", "Juniper"), MARLOW];
    await refresh();
    expect(sentLine(tree)).toBe(`By Juniper, ${AT}`);
    bots = [MARLOW];
    await refresh();
    expect(sentLine(tree)).toBe(AT);
    // The chat still holds the name it derived when this message first appeared.
    expect(transcript.interSession[0]?.senderLabel).toBe("Juno");
    expect(await infoOf(await asked(received(transcript)), transcript)).toBe(AT);
  });

  it("#6457: an older message says the name its record kept, or only when it was sent", async () => {
    const older = (senderLabel: string | null) => {
      const [message] = marlowsTask().interSession;
      const kept = { ...message, senderAgentId: null, sourceSessionKey: null, senderLabel };
      return createElement(IncomingLine, { message: kept as InterSessionMessage });
    };
    expect(await infoOf(await asked(older("Old Juno")))).toBe(`By Old Juno, ${AT}`);
    expect(await infoOf(await asked(older(null)))).toBe(AT);
  });

  it("#6457: a file a request names with no sender says none", async () => {
    const files = [{ artifactId: "f1", name: PLAN.name, mimeType: PLAN.type, sizeBytes: 861 }];
    const inRequest = createElement(MessageFiles, { taskKey: HERE, files, sender: null });
    expect(await infoOf(await asked(inRequest))).toBeNull();
  });

  it("#6457: a person's own attachment stays separate from files sent by bots", () => {
    const transcript = marlowsTask({});
    expect(transcript.interSession).toEqual([]);
    const names = transcript.items.flatMap((item) => (item.files ?? []).map(({ name }) => name));
    expect(names).toEqual([REPORT.name]);
  });

  it("#6457: the file reopened with its task says the same bot", async () => {
    const transcript = marlowsTask();
    const tree = await drawn(pane(await asked(received(transcript)), transcript));
    await act(() => tree.unmount());
    expect(sentLine(await drawn(pane(null, transcript)))).toBe(`By Juno, ${AT}`);
  });

  it("#6457: Previous and Next leave the sender with the file it sent", async () => {
    const request = await asked(received(marlowsTask()));
    const file = { artifactId: "f2", name: REPORT.name, mimeType: REPORT.type, sizeBytes: 412 };
    expect(await infoOf(steppedRequest(request, { file, sentAt: T0 }))).toBe(`By Marlow, ${AT}`);
  });
});

describe("Info on both sides of what two bots said", () => {
  const file = ({ id, name, type, size }: typeof PLAN) => ({
    ...{ artifactId: id, name, mimeType: type, sizeBytes: size },
  });
  const said = () => [
    { id: "x1", botId: "juno", taskKey: HERE, text: "Plan", at: T0, files: [file(PLAN)] },
    { id: "x2", botId: "marlow", taskKey: HERE, text: "Done", at: T0, files: [file(REPORT)] },
  ];

  it("#6457: in the sender's task, its message's file is its own and the reply's is the other bot's", async () => {
    exchange = said();
    const card = {
      ...{ id: "tool:c1", stepId: "s1", runId: "r1", state: "replied", engine: true },
      ...{ requestedAt: T0, resultAt: T0, text: "Plan", files: [file(PLAN)] },
      reply: { text: "Done" },
      recipient: { agentId: "marlow", label: null, sessionKey: HERE, source: "result" },
    } as never;
    const read = { state: "available" as const, raw: null, load: () => {} };
    const view = createElement(BotMessageCardView, { card, read });
    const info = async (name: string) =>
      sentLine(await drawn(pane(await asked(view, name, JUNO, THEIRS), undefined, JUNO, THEIRS)));
    expect(await info(PLAN.name)).toBe(`By Juno, ${AT}`);
    expect(await info(REPORT.name)).toBe(`By Marlow, ${AT}`);
  });

  /** The full exchange as Juno's task opens it, with `name` open in it. */
  async function inExchange(name: string, other = { id: "marlow", name: "Marlow" }) {
    exchange = said();
    const request = { taskKey: THEIRS, me: { id: "juno", name: "Juno" }, other, openTask: null };
    const tree = await drawn(
      createElement(ExchangePage, {
        ...{ request: request as never, bots, closeRef: { current: null }, onClose: () => {} },
      }),
    );
    await pressFile(tree, name);
    await settle();
    return sentLine(tree);
  }

  it("#6457: in the full exchange, each file says the bot whose message carried it", async () => {
    expect(await inExchange(PLAN.name)).toBe(`By Juno, ${AT}`);
    expect(await inExchange(REPORT.name)).toBe(`By Marlow, ${AT}`);
  });

  it("#6457: in the full exchange, a deleted bot known only by its id is not named by it", async () => {
    bots = [JUNO];
    expect(await inExchange(REPORT.name, { id: "marlow", name: "marlow" })).toBe(AT);
  });
});

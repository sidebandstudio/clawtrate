// A no to what a bot on OpenCode, Kiro or Copilot asks to do, as the chat draws it from the
// engine's record: the card with the words every program's has, and one line when the run ended on
// that no.
// Every name is invented.

import {
  initialState,
  type ApprovalCard,
  type ClawtrateBridge,
  type Transcript,
} from "@clawtrate/core";
import type { AgentRequest, Message, Turn, WorkItem } from "@clawtrate/engine/wire";
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { approvalCard, drawnAs, optionFor } from "../../engine-client/src/fold/cards.ts";
import { fromSnapshot, type TaskRecord } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { buildLive } from "../src/Conversation.tsx";

vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useClawtrateState: () => initialState,
  useClawtrateSelector: (select: (state: unknown) => unknown) => select(initialState),
  useEngineMachine: () => "this Mac",
}));

const LINE = "You didn't allow this, so Juniper stopped. Tell Juniper what to do instead.";
const ELSES = "This wasn't allowed, so Juniper stopped. Tell Juniper what to do instead.";
const QUIET = "Juniper finished without replying.";

const asked: AgentRequest = {
  ...{ id: "acp:1", turnId: "u1", taskId: "t1", kind: "approval", prompt: "ls beds" },
  options: [
    { id: "allow_once", label: "Allow once" },
    { id: "decline", label: "Don't allow" },
  ],
  ...{ status: "open", answer: null, createdAt: 20, itemId: "i1" },
  action: { kind: "command", command: "ls beds" },
};
/** As the engine sends the person their own no in a team. */
const refused = {
  ...{ status: "answered", answer: { optionId: "decline" }, answeredAt: 30 },
  answeredBy: { you: true as const },
};
const { itemId: _, ...unnamed } = asked;

const message = (more: Partial<Message> & Pick<Message, "id" | "role" | "text">): Message => ({
  ...{ taskId: "t1", status: "whole", turnId: null, fromBot: null, commandId: null, file: null },
  ...{ files: [], links: [], checkInId: null, line: null, reactions: [], createdAt: 1 },
  ordinal: 1,
  ...more,
});
const said = (text: string, createdAt: number): Message =>
  message({ id: `b${createdAt}`, role: "bot", text, turnId: "u1", createdAt, ordinal: createdAt });
const item = (id: string, ordinal: number, more: Partial<WorkItem> = {}): WorkItem =>
  ({
    ...{ id, turnId: "u1", taskId: "t1", kind: "command", status: "failed", title: "bash" },
    ...{ detail: null, ordinal },
    ...more,
  }) as WorkItem;

/** The record of a run that asked and was refused, read whole, as after a restart. */
function record({
  request = { ...asked, ...refused },
  requests = [],
  messages = [],
  items = [],
  turn = {},
}: {
  request?: AgentRequest;
  requests?: AgentRequest[];
  messages?: Message[];
  items?: WorkItem[];
  turn?: Partial<Turn>;
} = {}): TaskRecord {
  return fromSnapshot({
    ...{ t: "task.snapshot", taskId: "t1", sequence: 9, earlier: false },
    task: { id: "t1", botId: "juniper", title: "Garden", status: "idle" } as TaskRecord["task"],
    messages: [message({ id: "m1", role: "person", text: "What grows?" }), ...messages],
    items: [item("i1", 1), ...items],
    requests: [request, ...requests],
    turns: [
      {
        ...{ id: "u1", taskId: "t1", messageId: "m1", status: "finished", canSteer: false },
        ...{ stopRequested: false, createdAt: 1, startedAt: 2, endedAt: 40, failureKind: null },
        ...{ failureMessage: null, resetsAt: null, stopReason: null, handed: true },
        ...turn,
      },
    ],
  });
}

const keyOf = (node: ReactNode) => String((node as { key?: unknown } | null)?.key);
/** The lines the chat draws at the end of its runs, as drawn. */
function drawn(held: TaskRecord): string {
  const transcript: Transcript = transcriptOf("t1", held, 50);
  const parts = buildLive(
    { id: "juniper", name: "Juniper" } as never,
    { key: "t1" } as never,
    transcript,
    {
      ...{ connected: true, current: true, interactive: true, engine: true, leaving: null },
      may: { canApprove: true, canAnswer: true },
      onShowAction: () => false,
      onReview: () => {},
    },
  );
  const lines = [...parts.endingsBefore.values()]
    .flat()
    .filter((node) => /^(no-reply|stopped-on-no)-/u.test(keyOf(node)));
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {} as ClawtrateBridge,
      children: lines as ReactNode,
    }),
  );
}
/** Their words alone. */
const ending = (held: TaskRecord) =>
  drawn(held)
    .replace(/<[^>]+>/gu, "|")
    .replaceAll("&#x27;", "'");
const count = (markup: string, words: string) => markup.split(words).length - 1;

it("#6832: the card is an approval with Don't allow, never a question with the agent's own list", () => {
  expect(drawnAs(asked)).toBe("approval");
  expect(optionFor(asked, "allow-once")).toBe("allow_once");
  expect(optionFor(asked, "deny")).toBe("decline");
  expect(optionFor(asked, "allow-always")).toBeUndefined();
  const draw = (card: ApprovalCard) =>
    renderToStaticMarkup(
      createElement(
        CardEnvContext.Provider,
        {
          value: {
            ...{ taskKey: "t1", bots: [], connected: true, runOf: () => undefined },
            bot: { id: "juniper", name: "Juniper" },
            invoke: async () => {},
            connection: {
              ...{ ...initialState.connection, status: "connected", engine: true },
              ...{ scopes: ["read", "operate"], canApprove: true },
            },
          } as unknown as CardEnv,
        },
        createElement(ApprovalCardView, { card, domId: "card" }),
      ),
    );
  const open = draw(approvalCard(asked, "juniper"));
  expect(open.match(/data-decision="[^"]+"/gu)).toHaveLength(2);
  expect(open).toContain("Don&#x27;t allow");
  // Read again later, or after a restart, it still says that the answer was no.
  const over = approvalCard({ ...asked, ...refused }, "juniper");
  expect(over).toMatchObject({ status: "denied", decision: "deny" });
  expect(draw(over)).toContain("Denied");
});

it("#6832: a run that ended on the person's no says so once, also with words from before it", () => {
  for (const held of [record(), record({ messages: [said("Let me look.", 10)] })]) {
    const lines = ending(held);
    expect(count(lines, LINE)).toBe(1);
    expect(lines).not.toContain(QUIET);
  }
});

it("#6832: a no is said to be yours only where the record says so: never someone else's, nor one nobody is named for", () => {
  const { answeredBy: _by, ...unsaid } = refused;
  const said = (request: AgentRequest) => {
    const words = ending(record({ request }));
    expect(count(words, "so Juniper stopped")).toBe(1);
    return words;
  };
  expect(said({ ...asked, ...refused, answeredBy: { name: "Kit", you: true } })).toContain(LINE);
  for (const answeredBy of [{ name: "Wren" }, { owner: true }, { unknown: true }] as const)
    expect(said({ ...asked, ...refused, answeredBy })).toContain(ELSES);
  // A phone given to nobody said no before the team began, and Kit, who joined later, reads it.
  expect(said({ ...asked, ...unsaid })).toContain(ELSES);
});

it("#6832: the line that says what to do next is in the colour of ordinary text, and a quiet one stays faint", () => {
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const colourOf = (selector: string) => {
    const at = css.indexOf(`\n${selector} {`);
    expect(at, selector).toBeGreaterThan(-1);
    return /\scolor: ([^;]+);/u.exec(css.slice(at, css.indexOf("}", at)))?.[1];
  };
  const theirs = { ...asked, ...refused, answeredBy: { name: "Wren" } };
  for (const held of [record(), record({ request: theirs })])
    expect(drawn(held)).toContain('class="event-line" data-tone="text"');
  expect(colourOf('.event-line[data-tone="text"]')).toBe("var(--text)");

  const quiet = record({ request: { ...asked, ...refused, answer: { optionId: "allow_once" } } });
  expect(drawn(quiet)).toContain(QUIET);
  expect(drawn(quiet)).not.toContain("data-tone");
  expect(colourOf(".event-line")).toBe("var(--text-faint)");
});

it("#6832: a run that went on after the no has no such line", () => {
  const later = { ...asked, id: "acp:2", itemId: "i2", createdAt: 32 };
  const yes = { status: "answered", answer: { optionId: "allow_once" }, answeredAt: 34 };
  const done = item("i2", 2, { status: "completed" });
  expect(ending(record({ messages: [said("I can't see the beds.", 31)] }))).toBe("");
  for (const held of [
    record({ items: [done] }),
    record({ items: [done], requests: [{ ...later, ...yes }] }),
  ]) {
    expect(ending(held)).not.toContain("stopped");
    expect(ending(held)).toContain(QUIET);
  }
});

it.each<[string, Partial<WorkItem>, boolean]>([
  // The no came at 30, to the step in place 1.
  [
    "began before the approval and ended after the no",
    { ordinal: 0, startedAt: 15, endedAt: 35 },
    false,
  ],
  ["began before the no and never ended", { ordinal: 0, startedAt: 15 }, false],
  ["began after the no", { ordinal: 2, startedAt: 31, endedAt: 33 }, false],
  ["is only known to have ended after the no", { ordinal: 0, endedAt: 31 }, false],
  [
    "began after the approval and ended before the no",
    { ordinal: 2, startedAt: 25, endedAt: 28 },
    true,
  ],
  ["ended before the approval", { ordinal: 0, startedAt: 5, endedAt: 9 }, true],
  // From an engine that kept no times, its place is all there is.
  ["has no times and stands after the refused one", { ordinal: 2 }, false],
  ["has no times and stands before it", { ordinal: 0 }, true],
])(
  "#6832: beside a step that %s, the line stands only if nothing came after the no",
  (_, step, stands) => {
    const refusedStep = item("i1", 1, { startedAt: 18, endedAt: 34 });
    const held = record({ items: [item("i2", 9, { status: "completed", ...step })] });
    const timed = {
      ...held,
      items: held.items.map((each) => (each.id === "i1" ? refusedStep : each)),
    };
    expect(count(ending(timed), LINE)).toBe(stands ? 1 : 0);
  },
);

it("#6832: words that only end what was said before the no don't take the line away, and any after it do", () => {
  expect(
    count(ending(record({ messages: [said("Let me look.", 10), said("\n", 31)] })), LINE),
  ).toBe(1);
  const on = record({ messages: [said("Let me look.", 10), said("I can't see them.", 31)] });
  expect(ending(on)).not.toContain("so Juniper stopped");
  // A file handed over after it has no words of its own.
  const sheet = { id: "f1", name: "beds.txt", type: "text/plain", size: 3 };
  for (const handed of [{ file: sheet }, { files: [sheet] }])
    expect(ending(record({ messages: [{ ...said("", 31), ...handed }] }))).not.toContain(
      "so Juniper stopped",
    );
});

it("#6832: a later step that failed, or a later question, isn't put down to the no", () => {
  const { action: _action, ...plain } = unnamed;
  const question = { ...plain, id: "acp:2", kind: "question", createdAt: 31 } as const;
  for (const held of [
    record({ items: [item("i2", 2)] }),
    record({ requests: [question] }),
    record({ requests: [{ ...question, status: "skipped" }] }),
  ])
    expect(ending(held)).not.toContain("so Juniper stopped");
});

it.each<[string, Parameters<typeof record>[0]]>([
  ["was allowed", { request: { ...asked, ...refused, answer: { optionId: "allow_once" } } }],
  ["was closed unanswered", { request: { ...asked, status: "closed" } }],
  ["is the engine's own card", { request: { ...unnamed, ...refused, id: "tool-1" } }],
  ["was in a run that was stopped", { turn: { status: "stopped", stopRequested: true } }],
  ["was in a run that failed", { turn: { status: "failed", failureKind: "other" } }],
])("#6832: no such line for one that %s", (_, more) => {
  expect(ending(record(more))).not.toContain("so Juniper stopped");
});

it("#6832: one closed as the run ended, asked beside the refused one, changes nothing", () => {
  const beside = { ...asked, id: "acp:2", itemId: "i2", createdAt: 31, status: "closed" };
  const held = record({ requests: [beside], items: [item("i2", 2)] });
  expect(count(ending(held), LINE)).toBe(1);
});

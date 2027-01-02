// The status line of a run that has sent nothing for a while (#1672): its step's words, then how
// long it has been quiet. A run waiting on someone or stopping is never called quiet, and a lost
// connection keeps its own line.

import {
  emptyActivity,
  newRun,
  type Bot,
  type QuestionCard,
  type Run,
  type Step,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StatusLine } from "../src/StatusLine.tsx";
import { useNothingNew } from "../src/nothing-new.ts";
import { act, create, type Renderer } from "./rail-harness.ts";
import { composerFor, statusLineFor } from "../src/live.ts";

const NOW = 1_800_000_000_000;

function transcript(runs: Run[], change: Partial<Transcript> = {}): Transcript {
  return {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: "agent:otto:a",
    status: "ready",
    items: [],
    error: null,
    hasMore: false,
    live: null,
    loadedAt: NOW,
    runs,
    ...change,
  };
}

const run = (change: Partial<Run> = {}): Run =>
  newRun(
    "run-1",
    { state: "running", origin: "local", bound: true, reportedStartAt: NOW - 42_000, ...change },
    NOW - 42_000,
  );

const read: Step = {
  id: "tool:read",
  kind: "tool",
  title: "read",
  toolName: "read",
  toolCallId: "read",
  status: "running",
  startedAt: NOW,
  endedAt: null,
  argsText: { text: '{"path":"/var/log/backup.log"}', totalChars: 30 },
  output: null,
  result: null,
  error: null,
  approvalId: null,
  failureKind: null,
  truncated: false,
  replaceable: false,
  correction: 0,
  continuation: null,
  raw: null,
  rawSize: null,
};

const question: QuestionCard = {
  id: "q-1",
  runId: "run-1",
  status: "pending",
  questions: [],
  createdAt: NOW,
  expiresAt: null,
  answers: null,
  submitting: false,
  error: null,
  raw: null,
  ordinary: true,
  sent: null,
  settledBy: [],
};

const live = { connected: true, interactive: true, nothingNewFor: 3 };

describe("F-642: the status line of a run that has sent nothing for a while", () => {
  it("F-642: keeps its step's words and adds how long it has been quiet", () => {
    const writing = run({ text: "The backup finished at 02:14 and" });
    expect(statusLineFor(writing, transcript([writing]), live)).toMatchObject({
      phrase: "Writing",
      nothingNew: "nothing new for 3 min",
      tone: "live",
    });
    const reading = run({ steps: [read] });
    expect(statusLineFor(reading, transcript([reading]), live)).toMatchObject({
      phrase: "Reading backup.log",
      nothingNew: "nothing new for 3 min",
    });
    expect(statusLineFor(reading, transcript([reading]), { ...live, quiet: true })).toMatchObject({
      phrase: "Reading files",
      nothingNew: "nothing new for 3 min",
    });
    // Below the bound nothing is added.
    expect(
      statusLineFor(reading, transcript([reading]), { ...live, nothingNewFor: null }),
    ).not.toHaveProperty("nothingNew");
  });

  it("F-642: Waiting for you, Waiting for an answer and Stopping are never quiet", () => {
    const approval = run({
      pendingCards: [{ id: "approval-1", kind: "approval", since: NOW }],
    });
    const forYou = statusLineFor(approval, transcript([approval]), live);
    expect(forYou.phrase).toBe("Waiting for you");
    expect(forYou).not.toHaveProperty("nothingNew");
    const asked = run();
    const answer = statusLineFor(asked, transcript([asked], { questions: [question] }), live);
    expect(answer.phrase).toBe("Waiting for you");
    expect(answer).not.toHaveProperty("nothingNew");
    const waiting = run({ state: "waiting" });
    const forAnswer = statusLineFor(waiting, transcript([waiting]), {
      ...live,
      interactive: false,
    });
    expect(forAnswer.phrase).toBe("Waiting for an answer");
    expect(forAnswer).not.toHaveProperty("nothingNew");
    const stopping = run({ state: "stopping", stopRequestedAt: NOW });
    const stop = statusLineFor(stopping, transcript([stopping]), live);
    expect(stop.phrase).toBe("Stopping…");
    expect(stop).not.toHaveProperty("nothingNew");
  });

  it("F-642: Reconnecting and catching up win over it", () => {
    const reading = run({ steps: [read] });
    const lost = statusLineFor(reading, transcript([reading]), { ...live, connected: false });
    expect(lost.phrase).toBe("Reconnecting. Last seen reading backup.log");
    expect(lost).not.toHaveProperty("nothingNew");
    const back = statusLineFor(reading, transcript([reading]), { ...live, current: false });
    expect(back.phrase).toBe("Catching up. Last seen reading backup.log");
    expect(back).not.toHaveProperty("nothingNew");
  });

  it("F-642: the line reads it after the phrase, and says it in its name; Stop stays offered", () => {
    const writing = run({ text: "The backup finished at 02:14 and" });
    const shown = transcript([writing]);
    const view = statusLineFor(writing, shown, live);
    const bot = { id: "otto", name: "Otto", emoji: null, avatarUrl: null } as Bot;
    const html = renderToStaticMarkup(createElement(StatusLine, { bot, view, onShow: null }));
    expect(html).toContain(
      '<span class="status-nothing-new" data-testid="status-nothing-new">· nothing new for 3 min</span>',
    );
    expect(html).toContain('aria-label="Otto, thinking: Writing · nothing new for 3 min."');
    expect(html).toContain('title="Writing · nothing new for 3 min"');
    const plain = statusLineFor(writing, shown, { ...live, nothingNewFor: null });
    expect(
      renderToStaticMarkup(createElement(StatusLine, { bot, view: plain, onShow: null })),
    ).not.toContain("nothing new");
    expect(composerFor(shown, { bot: "Otto", connected: true, chosen: null }).stoppable).toBe(
      writing,
    );
  });
});

it("#7314: a run that starts in an open chat counts from here even if the engine clock is behind", async () => {
  const active = run({ origin: "gateway", lastSeq: null, reportedStartAt: Date.now() - 600_000 });
  function Line({ scope, view }: { scope: string; view: Transcript }) {
    const minutes = useNothingNew(scope, view.runs[0], view);
    return createElement("span", { minutes });
  }
  const line = (scope: string, view: Transcript) => createElement(Line, { scope, view });
  let tree!: Renderer;
  await act(() => {
    tree = create(line("here", transcript([])));
  });
  try {
    const minutes = () => tree.root.findAll((node) => node.type === "span")[0]!.props.minutes;
    await act(() => tree.update(line("here", transcript([active]))));
    expect(minutes()).toBeNull();
    await act(() => tree.update(line("away", transcript([], { status: "loading" }))));
    await act(() => tree.update(line("away", transcript([active]))));
    expect(minutes()).toBe(10);
  } finally {
    await act(() => tree.unmount());
  }
});

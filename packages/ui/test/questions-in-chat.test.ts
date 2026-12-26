// A bot's questions in a long turn on the engine, as the conversation draws them: everything in
// time order, the open question last, an answered one as the person's own message under its
// question, and no "Steer" under a message sent while the bot works. The transcript is the engine
// client's fold of a turn it saw happen. Every name and text is invented.
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Task as EngineTask } from "../../engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Conversation } from "../src/Conversation.tsx";
import { composerFor, withOpenQuestions } from "../src/live.ts";

// The server renderer can't draw Conversation's composer portal (#2011): draw it in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
// Markup renders have no browser storage or external-store subscriptions: the device switches,
// off unless a test turns them on (`render`).
const shown = vi.hoisted(() => ({ commands: false, thinking: false }));
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [shown.commands, () => {}],
  useShowThinking: () => [shown.thinking, () => {}],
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
const bot = { id: "ada", name: "Ada", role: "", status: "working" } as unknown as Bot;
const task = { key: KEY, botId: "ada", title: "Garden", status: "running" } as unknown as Task;
const info: HostInfo = { kind: "desktop", version: "0.1.0" };

let sequence = 0;
type StoredEvent = Parameters<typeof applyEvents>[1][number];
const event = (kind: string, payload: Record<string, unknown>): StoredEvent =>
  ({
    sequence: ++sequence,
    eventId: `e${sequence}`,
    commandId: `c${sequence}`,
    taskId: KEY,
    kind,
    occurredAt: 1_000 * sequence,
    payload,
  }) as StoredEvent;

const ROSES = "Roses or tulips for the back bed?";
const BENCH = "Where should the bench go?";
const person = (messageId: string, text: string, ordinal: number, more = {}) =>
  event("message.sent", { messageId, role: "person", text, ordinal, ...more });
/** A steer of the turn, given to the agent's program as it came (`message.handed`). */
const steer = (messageId: string, text: string, ordinal: number, more = {}) => [
  person(messageId, text, ordinal, { status: "steered", turnId: "u1", ...more }),
  event("message.handed", { messageId }),
];
const said = (messageId: string, text: string, ordinal: number) =>
  event("bot.message", { messageId, turnId: "u1", text, status: "whole", ordinal });
const asked = (requestId: string, prompt: string) =>
  event("request.changed", {
    turnId: "u1",
    requestId,
    kind: "question",
    prompt,
    options: [
      { id: "roses", label: "Roses" },
      { id: "tulips", label: "Tulips" },
    ],
    status: "open",
  });

/** The record of a task that holds nothing yet. */
const empty = () =>
  fromSnapshot({
    t: "task.snapshot",
    taskId: KEY,
    sequence: 0,
    task: { id: KEY, botId: "ada", startedBy: null } as unknown as EngineTask,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });

/** Ada's long turn: a question answered, a steer, and a second question still open. */
function asking(
  more: () => StoredEvent[] = () => [],
  bots: { id: string; name: string }[] = [],
): Transcript {
  const record = applyEvents(empty(), [
    person("m1", "Plan the garden", 1, { startsTurn: "u1" }),
    event("turn.began", { turnId: "u1", canSteer: true }),
    said("b1", "I'll look at the beds first.", 2),
    ...more(),
    ...steer("s1", "Only the back yard", 3),
    asked("q1", ROSES),
    event("request.answered", { turnId: "u1", requestId: "q1", answer: { optionId: "roses" } }),
    person("a1", "Roses", 4, { turnId: "u1", answers: { turnId: "u1", requestId: "q1" } }),
    said("b2", "Roses it is.", 5),
    ...steer("s2", "And a bench", 6),
    asked("q2", BENCH),
  ]);
  return { ...transcriptOf(KEY, record, 5, undefined, bots), loadedAt: 5 };
}

/** The real Conversation, on the engine, drawn to HTML with this transcript loaded. */
function render(transcript: Transcript, switches = { commands: false, thinking: false }): string {
  Object.assign(shown, switches);
  const state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      canOperate: true,
      canAnswer: true,
      engine: true,
      computer: "this Mac",
    },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [bot],
    tasksByBot: { ada: [task] },
    transcripts: { [KEY]: transcript },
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
          connection: state.connection,
          online: true,
          current: true,
        }),
      }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
}

/** Where each of `words` first stands in the markup, in order. */
const places = (html: string, words: string[]) => words.map((each) => html.indexOf(each));

/**
 * A turn that ran two calls, asked a question, took the answer, thought on it and replied: with
 * `asks`, through the engine's own ask_question call; without, as Claude Code's AskUserQuestion,
 * which leaves no call in the turn's record.
 */
function answered(asks: boolean): Transcript {
  const ran = (itemId: string, title: string) =>
    event("item.changed", { turnId: "u1", itemId, kind: "command", status: "completed", title });
  // The engine's own ask_question call, as its record keeps it: running while the question waits.
  const ask = (status: string) =>
    asks
      ? [
          event("item.changed", {
            turnId: "u1",
            itemId: "i3",
            kind: "tool_call",
            status,
            title: "clawtrate: ask_question",
            engineTool: "ask_question",
          }),
        ]
      : [];
  const callsBefore = asks ? 3 : 2;
  const record = applyEvents(empty(), [
    person("m1", "Plan the garden", 1, { startsTurn: "u1" }),
    event("turn.began", { turnId: "u1", canSteer: true }),
    ran("i1", "cat beds.md"),
    ran("i2", "cat seeds.md"),
    ...ask("running"),
    asked("q1", ROSES),
    event("request.answered", { turnId: "u1", requestId: "q1", answer: { optionId: "roses" } }),
    person("a1", "Roses", 2, {
      turnId: "u1",
      callsBefore,
      answers: { turnId: "u1", requestId: "q1" },
    }),
    ...ask("completed"),
    event("item.changed", {
      turnId: "u1",
      itemId: "r1",
      kind: "thinking",
      status: "completed",
      title: "Thinking",
      detail: "Roses suit the back bed.",
    }),
    event("bot.message", {
      messageId: "b1",
      turnId: "u1",
      text: "Roses it is.",
      status: "whole",
      ordinal: 3,
      callsBefore,
    }),
    event("turn.ended", { turnId: "u1", status: "finished" }),
  ]);
  return { ...transcriptOf(KEY, record, 5), loadedAt: 5 };
}

/** A turn that ran two calls, was steered, thought on the steer and replied. */
function steered(): Transcript {
  const ran = (itemId: string, title: string) =>
    event("item.changed", { turnId: "u1", itemId, kind: "command", status: "completed", title });
  const record = applyEvents(empty(), [
    person("m1", "Plan the garden", 1, { startsTurn: "u1" }),
    event("turn.began", { turnId: "u1", canSteer: true }),
    ran("i1", "cat beds.md"),
    ran("i2", "cat seeds.md"),
    ...steer("s1", "Only the back yard", 2, { callsBefore: 2 }),
    event("item.changed", {
      turnId: "u1",
      itemId: "r1",
      kind: "thinking",
      status: "completed",
      title: "Thinking",
      detail: "Only the back bed, then.",
    }),
    event("bot.message", {
      messageId: "b1",
      turnId: "u1",
      text: "The back yard gets roses.",
      status: "whole",
      ordinal: 3,
      callsBefore: 2,
    }),
    event("turn.ended", { turnId: "u1", status: "finished" }),
  ]);
  return { ...transcriptOf(KEY, record, 5), loadedAt: 5 };
}

describe("a bot's questions in a long turn on the engine", () => {
  it("#5890: a choice-only card leaves the box for a waiting message, and older engines still offer typing", () => {
    const box = { bot: bot.name, connected: true, chosen: null, engine: true, canAnswer: true };
    for (const freeText of [false, true, undefined]) {
      const card = asked("q", ROSES);
      const detail = freeText === undefined ? {} : { freeText };
      const record = applyEvents(empty(), [
        person("m1", "Plan the garden", 1, { startsTurn: "u1" }),
        event("turn.began", { turnId: "u1", canSteer: true }),
        event("request.changed", { ...card.payload, ...detail }),
      ]);
      const transcript = { ...transcriptOf(KEY, record, 5), loadedAt: 5 };
      const html = render(transcript);
      expect(html).toContain('data-testid="question-card"');
      expect(html.includes('class="own-answer"')).toBe(freeText !== false);
      const view = composerFor(transcript, box);
      expect(view.mode).toBe("hold");
      expect(view.answers?.id ?? null).toBe(freeText === false ? null : "u1:q");
      expect(view.modeWord).toBe(freeText === false ? "Wait" : "Answer");
    }
  });

  it("draws everything in time order, the answer under its question, and the open question last", () => {
    const html = render(asking());
    const at = places(html, [
      "Plan the garden",
      "I&#x27;ll look at the beds first.",
      "Only the back yard",
      `data-testid="question-quote"`,
      "<p>Roses</p>",
      "Roses it is.",
      "And a bench",
      `data-testid="question-card"`,
    ]);
    expect(at.every((place) => place >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // The answered question is no card, only the quote above the answer; the open one is the card.
    expect(html.match(/data-testid="question-card"/g)).toHaveLength(1);
    expect(html.slice(html.indexOf(`data-testid="question-card"`))).toContain(BENCH);
    expect(html).toContain(`aria-label="Answer to: ${ROSES}"`);
    expect(html).toMatch(/data-testid="question-quote"[^>]*aria-expanded="false"/);
  });

  it("draws an approval decided while the turn runs where it was asked, not at the turn's end", () => {
    const approval = { turnId: "u1", requestId: "w1" };
    const html = render(
      asking(() => [
        event("request.changed", {
          ...approval,
          kind: "approval",
          prompt: "Water the beds?",
          options: [
            { id: "allow_once", label: "Allow" },
            { id: "decline", label: "Deny" },
          ],
          status: "open",
        }),
        event("request.answered", { ...approval, answer: { optionId: "allow_once" } }),
      ]),
    );
    const at = places(html, [
      "I&#x27;ll look at the beds first.",
      `data-testid="approval-card"`,
      "Only the back yard",
      `data-testid="question-card"`,
    ]);
    expect(at.every((place) => place >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("F-119: draws a Messaged card where its call was made, above an answer given after it", () => {
    const html = render(
      asking(
        () =>
          ["running", "completed"].map((status) =>
            event("item.changed", {
              turnId: "u1",
              itemId: "i1",
              kind: "tool_call",
              status,
              title: "clawtrate: message_bot",
              startedTaskId: "p2",
              messagedBotId: "pip",
            }),
          ),
        [{ id: "pip", name: "Pip" }],
      ),
    );
    const at = places(html, [
      "I&#x27;ll look at the beds first.",
      "Messaged",
      "Only the back yard",
      `data-testid="question-quote"`,
      "<p>Roses</p>",
    ]);
    expect(at.every((place) => place >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("puts no Steer under a message sent while the bot works", () => {
    const html = render(asking());
    expect(html).not.toMatch(/<span>Steer<\/span>/);
    expect(html).not.toContain("msg-caption");
  });

  it("draws every bot message the same way, short or long", () => {
    const html = render(asking());
    const bots = [
      ...html.matchAll(
        /<div class="msg" data-role="assistant" role="group" aria-label="Ada" tabindex="-1"><div class="(bubble)"/g,
      ),
    ];
    expect(bots).toHaveLength(2);
  });

  it("keeps a question card only while it is open, on the engine alone; an approval drawn as one keeps its card", () => {
    const transcript = asking(() => [
      event("request.changed", {
        turnId: "u1",
        requestId: "w1",
        kind: "approval",
        prompt: "Use the north tap?",
        options: [{ id: "tap", label: "North tap" }],
        status: "open",
      }),
      event("request.answered", { turnId: "u1", requestId: "w1", answer: { optionId: "tap" } }),
    ]);
    // The fold keeps every card, settled or not, for each screen to draw by its own rule.
    expect(transcript.questions.map((card) => [card.id, card.status])).toEqual([
      ["u1:w1", "answered"],
      ["u1:q1", "answered"],
      ["u1:q2", "pending"],
    ]);
    expect(withOpenQuestions(transcript, true).questions.map((card) => card.id)).toEqual([
      "u1:w1",
      "u1:q2",
    ]);
    expect(withOpenQuestions(transcript, false)).toBe(transcript);
  });

  it("#4163: an answered question stays before the reply that uses it, and the run line counts every call", () => {
    const html = render(answered(true), { commands: true, thinking: true });
    const at = places(html, [
      "Plan the garden",
      `data-testid="question-quote"`,
      "<p>Roses</p>",
      "Roses it is.",
      `data-testid="run-line"`,
      ...["i1", "i2", "i3"].map((call) => `data-call="${call}"`),
    ]);
    expect(at.every((place) => place >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).not.toContain(`data-testid="question-card"`);
    // Every call the engine recorded is drawn: the line has no "shown" count.
    expect(html).toContain(`<span class="run-count">3 actions</span>`);
    expect(html).not.toContain("run-shown");
  });

  for (const asks of [true, false])
    it(`#4199: an answer keeps its place, and the calls made before it are in the run's block, before what it thought on it (${asks ? "with the ask_question call" : "no call for the question"})`, () => {
      const html = render(answered(asks), { commands: true, thinking: true });
      const calls = ["i1", "i2", ...(asks ? ["i3"] : [])].map((call) => `data-call="${call}"`);
      const at = places(html, [
        "Plan the garden",
        `data-testid="question-quote"`,
        "<p>Roses</p>",
        "Roses it is.",
        `data-testid="run-line"`,
        ...calls,
        `data-thought="reasoning:r1"`,
      ]);
      expect(at.every((place) => place >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      for (const call of calls) expect(html.split(call)).toHaveLength(2);
      expect(html).toContain(`<span class="run-count">${calls.length} actions</span>`);
    });

  it("#4237: a steer keeps its place, and the calls made before it are in the run's block, before the thinking on it", () => {
    const html = render(steered(), { commands: true, thinking: true });
    const calls = ['data-call="i1"', 'data-call="i2"'];
    const at = places(html, [
      "Plan the garden",
      "Only the back yard",
      "The back yard gets roses.",
      `data-testid="run-line"`,
      ...calls,
      `data-thought="reasoning:r1"`,
    ]);
    expect(at.every((place) => place >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    for (const call of calls) expect(html.split(call)).toHaveLength(2);
    expect(html).toContain(`<span class="run-count">2 actions</span>`);
  });

  it("#4237 #3888: with commands hidden, a steer keeps its place between the message and the reply, with no run line", () => {
    const html = render(steered());
    const at = places(html, ["Plan the garden", "Only the back yard", "The back yard gets roses."]);
    expect(at.every((place) => place >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).not.toContain(`data-testid="run-line"`);
    for (const call of ['data-call="i1"', 'data-call="i2"']) expect(html).not.toContain(call);
    expect(html).not.toContain("run-count");
  });

  it("#4237 #3888: with commands shown, the calls before a steer are in the run line, once each, and it counts them", () => {
    const html = render(steered(), { commands: true, thinking: false });
    const calls = ['data-call="i1"', 'data-call="i2"'];
    const at = places(html, [
      "Plan the garden",
      "Only the back yard",
      "The back yard gets roses.",
      `data-testid="run-line"`,
      ...calls,
    ]);
    expect(at.every((place) => place >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    for (const call of calls) expect(html.split(call)).toHaveLength(2);
    expect(html).toContain(`<span class="run-count">2 actions</span>`);
    expect(html).not.toContain("run-shown");
  });

  /** Ada's turn: a note, two calls, a steer, a word on it and a third call, then what `more` says. */
  const working = (
    more: () => StoredEvent[] = () => [],
    bots: { id: string; name: string }[] = [],
  ) => {
    const ran = (itemId: string, status: string, more = {}) =>
      event("item.changed", {
        turnId: "u1",
        itemId,
        kind: "command",
        status,
        title: "ls",
        ...more,
      });
    const record = applyEvents(empty(), [
      person("m1", "Plan the garden", 1, { startsTurn: "u1" }),
      event("turn.began", { turnId: "u1", canSteer: true }),
      said("b1", "I'll look at the beds first.", 2),
      event("item.changed", {
        turnId: "u1",
        itemId: "r1",
        kind: "thinking",
        status: "completed",
        title: "Thinking",
        detail: "The beds come first.",
      }),
      ran("i1", "completed"),
      ran("i2", "completed", { title: "cat seeds.md" }),
      ...steer("s1", "Only the back yard", 3, { callsBefore: 2 }),
      event("bot.message", {
        messageId: "b2",
        turnId: "u1",
        text: "Just the back, then.",
        status: "whole",
        ordinal: 4,
        callsBefore: 2,
      }),
      ran("i3", "running", { title: "cat soil.md" }),
      ...more(),
    ]);
    return { ...transcriptOf(KEY, record, 5, undefined, bots), loadedAt: 5 };
  };
  const SHOWN = { commands: true, thinking: true };
  const CALLS = ["i1", "i2", "i3"].map((call) => `data-call="${call}"`);
  const TALK = [
    "Plan the garden",
    "I&#x27;ll look at the beds first.",
    "Only the back yard",
    "Just the back, then.",
  ];

  it("#4730: while a bot works, its actions are one closed block under its working line, and every message keeps its place", () => {
    const html = render(working(), SHOWN);
    const at = places(html, [
      ...TALK,
      `data-testid="status-line"`,
      `data-testid="status-panel" hidden=""`,
      ...CALLS,
    ]);
    expect(at.every((place) => place >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // What it thought before its first action is inside that action, not among its words.
    expect(html).not.toContain("data-thought");
    for (const call of CALLS) expect(html.split(call)).toHaveLength(2);
    expect(html).toMatch(/<button[^>]*class="status-line"[^>]*aria-expanded="false"/);
    expect(html).not.toContain(`data-testid="run-line"`);
  });

  it("#4730: once the run ends, the same block is under its run line and nothing the bot said moved", () => {
    const ended = () => [
      event("item.changed", {
        turnId: "u1",
        itemId: "i3",
        kind: "command",
        status: "completed",
        title: "cat soil.md",
      }),
      event("turn.ended", { turnId: "u1", status: "finished" }),
    ];
    const live = render(working(), SHOWN);
    const html = render(working(ended), SHOWN);
    const at = places(html, [...TALK, `data-testid="run-line"`, ...CALLS]);
    expect(at.every((place) => place >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).not.toContain(`data-testid="status-line"`);
    // The same list, in the same order, live and ended.
    const listed = (from: string) =>
      [...from.matchAll(/data-(?:call|first|thought)="([^"]+)"/g)].map((each) => each[1]);
    expect(listed(html)).toEqual(listed(live));
  });

  it("#4730: an action a run failed on stays in the chat, out of its block", () => {
    const html = render(
      working(() => [
        event("item.changed", {
          turnId: "u1",
          itemId: "i3",
          kind: "command",
          status: "failed",
          title: "cat soil.md",
        }),
        event("turn.ended", { turnId: "u1", status: "failed" }),
      ]),
      SHOWN,
    );
    const line = html.indexOf(`data-testid="run-line"`);
    const at = places(html, ["Just the back, then.", CALLS[2]!]);
    expect(at.every((place) => place >= 0 && place < line)).toBe(true);
    for (const call of CALLS.slice(0, 2)) expect(html.indexOf(call)).toBeGreaterThan(line);
  });

  /** The third call done, then a call of the engine's own tool that failed, and how the turn ended. */
  const endedOnOwnTool = (status: "finished" | "failed") => () => [
    event("item.changed", {
      turnId: "u1",
      itemId: "i3",
      kind: "command",
      status: "completed",
      title: "cat soil.md",
    }),
    event("item.changed", {
      turnId: "u1",
      itemId: "i4",
      kind: "tool_call",
      status: "failed",
      title: "clawtrate: read_task",
      detail: "That task is gone.",
      engineTool: "read_task",
    }),
    event("turn.ended", { turnId: "u1", status }),
  ];

  it("#4730: a failed last action is in the line of a run that finished, and in the chat of one that couldn't, also when it was a Clawtrate tool", () => {
    const place = (html: string) => ({
      call: html.indexOf(`data-call="i4"`),
      line: html.indexOf(`data-testid="run-line"`),
    });
    const finished = render(working(endedOnOwnTool("finished")), SHOWN);
    const inLine = place(finished);
    expect(inLine.line).toBeGreaterThan(-1);
    expect(inLine.call).toBeGreaterThan(inLine.line);
    // The closed line says nothing of it.
    const summary = finished.slice(inLine.line, finished.indexOf("</summary>", inLine.line));
    expect(summary).toContain("4 actions");
    expect(summary).not.toMatch(/fail|couldn/i);

    const failed = place(render(working(endedOnOwnTool("failed")), SHOWN));
    expect(failed.call).toBeGreaterThan(-1);
    expect(failed.call).toBeLessThan(failed.line);
  });

  it("#4730: a message to another bot is its card alone, never a row of the block, while the run works and once it ends", () => {
    const messaged = (more: () => StoredEvent[] = () => []) =>
      render(
        working(
          () => [
            event("item.changed", {
              turnId: "u1",
              itemId: "i4",
              kind: "tool_call",
              status: "completed",
              title: "clawtrate: message_bot",
              startedTaskId: "p2",
              messagedBotId: "pip",
            }),
            ...more(),
          ],
          [{ id: "pip", name: "Pip" }],
        ),
        SHOWN,
      );
    const live = messaged();
    const ended = messaged(() => [event("turn.ended", { turnId: "u1", status: "finished" })]);
    for (const html of [live, ended]) {
      expect(html.match(/data-testid="messaged-card"/g)).toHaveLength(1);
      const block = html.slice(html.indexOf(`class="run-actions"`));
      for (const call of CALLS) expect(block).toContain(call);
      expect(block).not.toContain(`data-call="i4"`);
      expect(block).not.toContain("message_bot");
      expect(block).not.toContain(`data-testid="messaged-card"`);
    }
  });

  it("#48: a message to T3 Code is its card alone, with no row of its own, while the run works, once it ends and when it ended on that message failing", () => {
    const handed = (more: () => StoredEvent[], failed: boolean, switches: typeof SHOWN) =>
      render(
        working(() => [
          event("t3.call.changed", {
            ...{ turnId: "u1", itemId: "i4", tool: "send", title: "Beds", project: "project-1" },
            ...{ computer: "studio", sent: "Draw the back beds." },
            ...(failed ? { outcome: "failed", reason: "It is archived." } : { outcome: "sent" }),
          }),
          event("item.changed", {
            ...{ turnId: "u1", itemId: "i4", kind: "tool_call" },
            status: failed ? "failed" : "completed",
            title: "clawtrate: send_to_t3_thread",
            engineTool: "send_to_t3_thread",
            ...(failed && { detail: "It is archived." }),
          }),
          ...more(),
        ]),
        switches,
      );
    const finished = () => [event("turn.ended", { turnId: "u1", status: "finished" })];
    const failed = () => [
      event("turn.ended", {
        ...{ turnId: "u1", status: "failed", handed: true },
        ...{ failureKind: "other", failureMessage: "The turn ended early." },
      }),
    ];
    for (const commands of [true, false])
      for (const [ends, notSent] of [
        [() => [], false],
        [finished, false],
        [finished, true],
        [failed, true],
      ] as const) {
        const html = handed(ends, notSent, { commands, thinking: commands });
        expect(html.match(/data-testid="t3-card"/g)).toHaveLength(1);
        // The one place that names the call is the card.
        expect(html.match(/data-(?:call|first)="i4"/g)).toHaveLength(1);
        expect(html).toMatch(/<details class="card messaged"[^>]* data-call="i4"/);
        // The closed card doesn't say why, so the failed turn does.
        if (ends === failed) expect(html).toContain("The turn ended early.");
        if (!commands) continue;
        const at = html.indexOf(`class="run-actions"`);
        expect(at).toBeGreaterThan(html.indexOf(`data-testid="t3-card"`));
        for (const call of CALLS) expect(html.slice(at)).toContain(call);
      }
  });

  it("#48: when an agent names calls of two runs alike, each run draws its own", () => {
    const turn = (turnId: string, ordinal: number, call: () => StoredEvent[]) => [
      person(`m-${turnId}`, `Do ${turnId}`, ordinal, { startsTurn: turnId }),
      event("turn.began", { turnId, canSteer: true }),
      ...call(),
      event("bot.message", {
        ...{ messageId: `b-${turnId}`, turnId, text: "Done.", status: "whole" },
        ordinal: ordinal + 1,
      }),
      event("turn.ended", { turnId, status: "finished" }),
    ];
    const sent = (turnId: string, words: string) => () => [
      event("item.changed", {
        ...{ turnId, itemId: "call-1", kind: "tool_call", status: "completed" },
        ...{ title: "clawtrate: send_to_t3_thread", engineTool: "send_to_t3_thread" },
      }),
      event("t3.call.changed", {
        ...{ turnId, itemId: "call-1", tool: "send", title: "Beds", project: "project-1" },
        ...{ computer: "studio", sent: words, outcome: "sent" },
      }),
    ];
    const drawn = (first: () => StoredEvent[], second: () => StoredEvent[]) => {
      const events = [...turn("u1", 1, first), ...turn("u2", 3, second)];
      const record = applyEvents(empty(), events);
      return render({ ...transcriptOf(KEY, record, 5), loadedAt: 5 }, SHOWN);
    };
    const both = drawn(sent("u1", "First words."), sent("u2", "Second words."));
    expect(both.match(/aria-label="Messaged T3 Code: [^"]*"/g)).toEqual([
      'aria-label="Messaged T3 Code: First words. Sent."',
      'aria-label="Messaged T3 Code: Second words. Sent."',
    ]);
    const ids = [...both.matchAll(/id="(card-t3-code-[^"]*)"/g)].map(([, id]) => id);
    expect(new Set(ids).size).toBe(2);

    // The second run's is an ordinary command: the first run's card doesn't take its row.
    const one = drawn(sent("u1", "First words."), () => [
      event("item.changed", {
        ...{ turnId: "u2", itemId: "call-1", kind: "command", status: "completed", title: "ls" },
      }),
    ]);
    expect(one.match(/data-testid="t3-card"/g)).toHaveLength(1);
    const block = one.indexOf(`class="run-actions"`);
    expect(block).toBeGreaterThan(-1);
    expect(one.slice(block)).toContain(`data-call="call-1"`);
  });
});

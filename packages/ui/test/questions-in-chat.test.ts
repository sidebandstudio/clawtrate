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
import { withOpenQuestions } from "../src/live.ts";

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
          granted: false,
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
    const reply = html.indexOf("Roses it is.");
    const at = places(html, [
      "Plan the garden",
      `data-testid="question-quote"`,
      "<p>Roses</p>",
      "Roses it is.",
    ]);
    expect(at.every((place) => place >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    for (const call of ["i1", "i2", "i3"]) {
      expect(html.indexOf(`data-call="${call}"`)).toBeGreaterThan(-1);
      expect(html.indexOf(`data-call="${call}"`)).toBeLessThan(reply);
    }
    expect(html).not.toContain(`data-testid="question-card"`);
    // Every call the engine recorded is drawn: the line has no "shown" count.
    expect(html).toContain(`<span class="run-count">3 actions</span>`);
    expect(html).not.toContain("run-shown");
  });

  for (const asks of [true, false])
    it(`#4199: an answer comes after the calls made before it (${asks ? "with the ask_question call" : "no call for the question"})`, () => {
      const html = render(answered(asks), { commands: true, thinking: true });
      const calls = ["i1", "i2", ...(asks ? ["i3"] : [])].map((call) => `data-call="${call}"`);
      const at = places(html, [
        "Plan the garden",
        ...calls,
        `data-testid="question-quote"`,
        "<p>Roses</p>",
        // What the bot thought on the answer, after it, even right after the call that asked.
        `data-thought="reasoning:r1"`,
        "Roses it is.",
      ]);
      expect(at.every((place) => place >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      for (const call of calls) expect(html.split(call)).toHaveLength(2);
      expect(html).toContain(`<span class="run-count">${calls.length} actions</span>`);
    });

  it("#4237: a steer comes after the calls made before it, and the thinking on it after the steer", () => {
    const html = render(steered(), { commands: true, thinking: true });
    const calls = ['data-call="i1"', 'data-call="i2"'];
    const at = places(html, [
      "Plan the garden",
      ...calls,
      "Only the back yard",
      // What the bot thought on the steer, after it, even right after the call before it.
      `data-thought="reasoning:r1"`,
      "The back yard gets roses.",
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

  it("#4237 #3888: with commands shown, the calls before a steer come before it, once each, and the run line counts them", () => {
    const html = render(steered(), { commands: true, thinking: false });
    const calls = ['data-call="i1"', 'data-call="i2"'];
    const at = places(html, [
      "Plan the garden",
      ...calls,
      "Only the back yard",
      "The back yard gets roses.",
      `data-testid="run-line"`,
    ]);
    expect(at.every((place) => place >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    for (const call of calls) expect(html.split(call)).toHaveLength(2);
    expect(html).toContain(`<span class="run-count">2 actions</span>`);
    expect(html).not.toContain("run-shown");
  });
});

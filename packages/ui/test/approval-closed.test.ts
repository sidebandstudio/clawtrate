// A bot's approval card once it has closed, opened again: the text it was about, and under it what
// the card said of that text. The card is the engine client's own fold of the engine's events.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { initialState, type Bot } from "@clawtrate/core";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";

// "Show commands" reads the device's storage, which a markup render has none of: off, as by default.
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [false, () => {}],
}));

const HIDDEN =
  "This has characters that don&#x27;t show, or that change the order of the text. Each is written here as its code, such as [U+202E]. They&#x27;re sent as they are.";
const CUT = "Only its first 20,000 characters are shown.";
const ada = { id: "ada", name: "Ada" } as Bot;
const REQUEST = { turnId: "a", requestId: "r" };

/** The card of a request holding `text`, after what ended it. */
function closed(text: string, textCut: boolean, kind: string, end: Record<string, unknown>) {
  const task = { id: "t-ada", botId: "ada", title: "Tide", status: "waiting" };
  const events = [
    {
      kind: "request.changed",
      payload: {
        ...REQUEST,
        kind: "approval",
        prompt: "Message Bo: The tide tables changed.",
        options: [
          { id: "allow_once", label: "Allow" },
          { id: "decline", label: "Decline" },
        ],
        status: "open",
        text,
        ...(textCut && { textCut }),
      },
    },
    { kind, payload: { ...REQUEST, ...end } },
  ].map((event, n) => ({ ...event, taskId: task.id, sequence: n + 1, occurredAt: 1000 + n }));
  const empty = fromSnapshot({
    t: "task.snapshot",
    task,
    sequence: 0,
    messages: [],
    turns: [],
    requests: [],
    items: [],
    earlier: false,
  } as never);
  const [request] = applyEvents(empty, events as never).requests;
  const env = {
    taskKey: task.id,
    bot: ada,
    bots: [ada],
    connection: { ...initialState.connection, status: "connected", engine: true },
    connected: true,
    runOf: () => undefined,
  } as unknown as CardEnv;
  return renderToStaticMarkup(
    createElement(CardEnvContext, { value: env }, [
      createElement(ApprovalCardView, {
        key: "card",
        card: approvalCard(request!, null),
        domId: "card",
      }),
    ]),
  );
}

describe("#4168: a closed card keeps what it said of its text", () => {
  it.each([
    ["allowed", "request.answered", { answer: { optionId: "allow_once" } }],
    ["denied", "request.answered", { answer: { optionId: "decline" } }],
    ["skipped", "request.skipped", {}],
    ["closed with its run", "request.changed", { kind: "approval", status: "dismissed" }],
  ])("#4168: when it was %s, both notes are under the opened text", (_how, kind, end) => {
    const html = closed(`Pay \u202Eevil\u202C now.${"x".repeat(80)}`, true, kind, end);
    expect(html).toContain('data-resolved=""');
    const text = html.indexOf("Pay [U+202E]evil[U+202C] now.");
    expect(text).toBeGreaterThan(-1);
    expect(html.indexOf(HIDDEN)).toBeGreaterThan(text);
    expect(html.indexOf(CUT)).toBeGreaterThan(text);
  });

  it("#4168: a text shown whole, with nothing hidden, has neither", () => {
    const end = { answer: { optionId: "decline" } };
    const html = closed("Water the beds.\nThen the pots.", false, "request.answered", end);
    expect(html).toContain("Water the beds.\nThen the pots.");
    expect(html).not.toContain("characters");
  });
});

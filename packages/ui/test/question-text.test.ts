// A bot's question on its card and wherever its words stand, drawn to markup: read as the bot's
// messages are, with only what can stand inside a line, while an approval's text stays plain.
import {
  initialState,
  type LateQuestion,
  type QuestionCard,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { questionCard } from "../../engine-client/src/fold/cards.ts";
import type { AgentRequest } from "../../engine/src/wire/frames.ts";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { LateQuestionCard } from "../src/cards/LateQuestionCard.tsx";
import { questionName } from "../src/cards/model.ts";
import { answersOf, chooseOption, draftOf, settledName } from "../src/cards/question-draft.ts";
import { QuestionCardView } from "../src/cards/QuestionCard.tsx";
import { clockTime } from "../src/format.ts";
import { withOpenQuestions } from "../src/live.ts";
import { QuestionText } from "../src/Markdown.tsx";

vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useBridge: () => ({}),
}));

const ADDRESS = `https://plants.example.com/${"seedlings".repeat(68)}`;
const PROMPT = `Read [the guide](${ADDRESS}), it says **wait**. Move the pots?`;
const WORDS = "Read the guide, it says wait. Move the pots?";

const card = (more: Partial<AgentRequest> = {}): QuestionCard =>
  questionCard({
    id: "q1",
    turnId: "t1",
    taskId: "task-1",
    kind: "question",
    prompt: PROMPT,
    options: [
      { id: "yes", label: "Yes, **all** of [them](https://example.com)" },
      { id: "no", label: "No" },
    ],
    status: "open",
    answer: null,
    createdAt: 1,
    ...more,
  });

const env = {
  taskKey: "task-1",
  bot: undefined,
  bots: [],
  connection: {
    ...initialState.connection,
    status: "connected",
    engine: true,
    canAnswer: true,
    canOperate: true,
  },
  connected: true,
  transcript: { runs: [] },
  runOf: () => undefined,
} as unknown as CardEnv;

const drawn = (element: ReactElement): string =>
  renderToStaticMarkup(createElement(CardEnvContext.Provider, { value: env }, element));
const shown = (of: QuestionCard): string =>
  drawn(createElement(QuestionCardView, { card: of, domId: "card" }));
const text = (question: string): string =>
  renderToStaticMarkup(createElement(QuestionText, { text: question }));

describe("a question's text on its card", () => {
  it("#8339: each choice shows what the bot's program says of it, and its own letter", () => {
    const names = ["East", "West", "North", "South", "Skip"];
    const html = shown(
      card({
        options: names.map((label, at) => ({
          id: label,
          label,
          ...(at === 0 && { description: "Arrives at 6 pm" }),
        })),
      }),
    );
    expect(html.match(/option-sub">[^<]*/g)).toEqual(['option-sub">Arrives at 6 pm']);
    expect([...html.matchAll(/class="option-key"[^>]*>([^<]*)</g)].map((each) => each[1])).toEqual([
      ...["A", "B", "C", "D", "E"],
    ]);
  });

  it("#4124: a question the engine marks secret is one on its card, and no other is", () => {
    expect(card({ secret: true }).questions[0]!.secret).toBe(true);
    expect(card().questions[0]).not.toHaveProperty("secret");
  });

  it("#4731: its link and bold are drawn as in the chat, more than one sentence isn't all bold, and its name has only words", () => {
    const html = shown(card());
    expect(html).toContain(
      `<a href="${ADDRESS}" target="_blank" rel="noreferrer noopener">the guide</a>`,
    );
    expect(html).toContain("<strong>wait</strong>");
    expect(html).toContain('<h2 class="request-title" data-prose="true">');
    expect(html).toContain(`aria-label="The bot asks: ${WORDS}"`);
    expect(html).toContain(`role="group" aria-label="${WORDS}"`);
    expect(shown(card({ prompt: "Move the pots?" }))).not.toContain("data-prose");
  });

  it("#4731: a choice's label stays plain, and what is sent back is the choice as it was", () => {
    const of = card();
    expect(shown(of)).toContain("Yes, **all** of [them](https://example.com)");
    const item = of.questions[0]!;
    const drafts = { [item.id]: chooseOption(item, draftOf({}, item.id), 0) };
    expect(answersOf(of.questions, drafts)).toEqual({ [item.id]: [{ option: 0 }] });
    expect(item.question).toBe(PROMPT);
  });

  it("#4731: an approval drawn as a question keeps its text as written, on the card and in its name", () => {
    const of = card({ kind: "approval" });
    const html = shown(of);
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("<strong>");
    expect(html).toContain(`[the guide](${ADDRESS})`);
    expect(questionName(of, "Fern")).toBe(`Fern asks: ${PROMPT}`);
  });

  it("#4731: settled, its card draws the link and its name has only words", () => {
    const of = card({ status: "answered", answer: { optionId: "no" } });
    expect(shown(of)).toContain(">the guide</a>");
    expect(settledName(of)).toBe(`Question, answered: ${WORDS}`);
  });

  it("#6447: a private answer's card says only what became of it, with a time once the bot has it", () => {
    const at = Date.UTC(2026, 5, 3, 15, 4);
    const of = (
      delivery: NonNullable<AgentRequest["delivery"]>,
      more: Partial<AgentRequest> = {},
    ) =>
      card({
        prompt: "Which word?",
        secret: true,
        status: "answered",
        answeredAt: at,
        delivery,
        ...more,
      });
    const given = shown(of("given"));
    expect(given).toContain("You answered");
    expect(given).toContain(
      `<time dateTime="${new Date(at).toISOString()}">${clockTime(at)}</time>`,
    );
    const sending = shown(of("sending"));
    const unsure = shown(of("unsure"));
    expect(sending).toContain("Sending your answer…");
    expect(unsure).toContain("Your answer may not have arrived.");
    for (const html of [sending, unsure]) {
      expect(html).not.toContain("You answered");
      expect(html).not.toContain("<time");
    }
    const sams = { answeredBy: { name: "Sam" } };
    expect(shown(of("given", sams))).toContain("Sam answered");
    expect(shown(of("sending", sams))).toContain("Sam is answering…");
    expect(shown(of("unsure", sams))).toContain("Sam’s answer may not have arrived.");
  });

  it("#6447: a private question whose run is over names the bot that has to ask again and takes no answer, and one still asked does", () => {
    const at = (state: Run["state"] | undefined, more: Partial<AgentRequest> = {}) => {
      const asker = state && ({ id: "t1", state } as Run);
      const value = { ...env, bot: { id: "fern", name: "Fern" }, runOf: () => asker };
      return renderToStaticMarkup(
        createElement(
          CardEnvContext.Provider,
          { value: value as unknown as CardEnv },
          createElement(QuestionCardView, {
            card: card({ prompt: "Which word?", secret: true, options: [], ...more }),
            domId: "card",
          }),
        ),
      );
    };
    const lost = { delivery: "not-given" } as const;
    const over = "Fern has to ask again before you can answer.";
    for (const [html, says] of [
      [at("stopped"), `This run ended. ${over}`],
      [at("failed", lost), `The answer didn&#x27;t reach Fern. ${over}`],
    ] as const) {
      expect(html).toContain(says);
      expect(html).not.toContain("textarea");
      expect(html).toContain("Dismiss Fern&#x27;s question");
    }
    const again = at("waiting", lost);
    expect(again).toContain("The answer didn&#x27;t reach Fern. Answer again.");
    for (const html of [again, at("waiting"), at(undefined)]) {
      expect(html).toContain("textarea");
      expect(html).not.toContain(over);
      // A private answer never goes as a message, also where its run isn't known here.
      expect(html).not.toContain("new message");
    }
    // Any other question takes its answer after the run too.
    const plain = card({ prompt: "Which word?", options: [] });
    const value = { ...env, runOf: () => ({ id: "t1", state: "stopped" }) as Run };
    const view = createElement(QuestionCardView, { card: plain, domId: "card" });
    const html = renderToStaticMarkup(
      createElement(CardEnvContext.Provider, { value: value as unknown as CardEnv }, view),
    );
    expect(html).toContain("textarea");
    expect(html).not.toContain(over);
  });

  it("#6447: on the desktop a private answer's card stays once answered, and any other leaves for its message", () => {
    const answered = { status: "answered", secret: true } as const;
    const questions = [
      card({ id: "given", ...answered, delivery: "given" }),
      card({ id: "unsure", ...answered, delivery: "unsure" }),
      card({ id: "gone", ...answered, delivery: "not-given" }),
      card({ id: "older", ...answered }),
      card({ id: "plain", status: "answered", answer: { optionId: "no" } }),
      card({ id: "open" }),
    ];
    const transcript = { questions } as unknown as Transcript;
    const left = (keepsPrivate?: boolean) =>
      withOpenQuestions(transcript, true, keepsPrivate).questions.map(({ id }) => id);
    expect(left(true)).toEqual(["t1:given", "t1:unsure", "t1:open"]);
    expect(left()).toEqual(["t1:open"]);
  });

  it("#4731: a late question reads the same, and folded to one line it has only words", () => {
    const late: LateQuestion = {
      id: "late:t1:c1",
      runId: "t1",
      toolCallId: "c1",
      stepId: "s1",
      kind: "needs",
      questions: [{ id: "needs_pots", question: PROMPT, options: ["Yes", "No"] }],
      waitMs: 60_000,
      state: "open",
      askedAt: 1,
      gatewayIds: [],
    };
    const view = (state: LateQuestion["state"]) =>
      drawn(
        createElement(LateQuestionCard, {
          card: { ...late, state },
          sessionId: "session",
          domId: "late",
        }),
      );
    expect(view("open")).toContain(">the guide</a>");
    expect(view("closed")).toContain(`<span>${WORDS}</span>`);
  });
});

describe("what a question's text may draw", () => {
  it("#4731: no heading, list, table, picture or HTML, and none of their words lost", () => {
    const html = text(
      "# Beds\n\n- one\n- two\n\n| a | b |\n| - | - |\n\n![a rose](https://example.com/r.png) <b>x</b>",
    );
    expect(html).not.toMatch(/<(h\d|ul|ol|li|table|img|b|p|div)\b/);
    for (const words of ["# Beds", "- one\n- two", "| a | b |", "[image: a rose]", "&lt;b&gt;x"])
      expect(html).toContain(words);
  });

  it("#4731: a fenced block's opening line is drawn, whatever stands on it", () => {
    expect(text("Run this?\n```rm -rf build\n```")).toContain("<code>rm -rf build</code>");
    expect(text("~~~ Delete the old backups?")).toContain("<code>Delete the old backups?</code>");
  });

  it("#4731: a link the chat refuses is words here too", () => {
    for (const address of ["javascript:alert(1)", "file:///etc/hosts", "mailto:fern@example.com"])
      expect(text(`Open [this](${address})?`)).not.toContain("<a ");
  });

  it("#4731: Markdown nested too deep is shown as it was written", () => {
    const deep = `${"*a ".repeat(100)}x${" b*".repeat(100)}`;
    expect(text(deep)).toContain(deep);
    expect(settledName(card({ prompt: deep, status: "skipped" }))).toContain(deep);
  });
});

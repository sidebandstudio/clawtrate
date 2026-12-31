// A bot's question past the gateway's wait (core's `late-questions.ts`), drawn from the
// conversation's own record of the call. A `needs_` question stays open with its options and its
// field, with no line about time. A `default_` one says the bot said it would go with its first
// option, and an unmarked one that the bot was free to carry on; both still take an answer. Once a
// message of the person's follows it, it folds to one line, "Otto asked · Which route?", and
// offers nothing. A press sends one message, which core writes; the X skips. Every press is
// stamped with the gateway, session, run and call the card was drawn from.

import {
  lateQuestionAsked,
  lateQuestionLine,
  type LateChoice,
  type LateQuestion,
} from "@clawtrate/core";
import { severalSentences } from "@clawtrate/engine/question-words";
import { useEffect, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { draftScopeOf } from "../legacy-drafts.ts";
import { QuestionText } from "../Markdown.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { useCardEnv } from "./context.tsx";
import { DecideButton } from "./DecideButton.tsx";
import { keptAnswers, recordOf } from "./kept-answers.ts";
import { LETTERS } from "./model.ts";
import { ArrowUpIcon, CloseIcon, focusField, Glyph } from "./parts.tsx";
import { QUESTION_WORDS, wordsShown } from "./question-draft.ts";

type Given = { option: number } | { text: string };
type Answers = { given: Record<number, Given>; own: Record<number, string> };

const isGiven = (value: unknown): value is Given => {
  const { option, text } = (value ?? {}) as { option?: unknown; text?: unknown };
  return Number.isInteger(option) || typeof text === "string";
};
const isText = (value: unknown): value is string => typeof value === "string";
const kept = keptAnswers<Answers>(
  "late-question",
  ({ given, own }) => Object.keys(given).length > 0 || Object.values(own).some(Boolean),
  (value): value is Answers => {
    const { given, own } = (value ?? {}) as Partial<Answers>;
    return recordOf(given, isGiven) && recordOf(own, isText);
  },
);

export function LateQuestionCard({
  card,
  sessionId,
  domId,
}: {
  card: LateQuestion;
  /** The session of the conversation the card was drawn from: what the press names. */
  sessionId: string | null;
  domId: string;
}) {
  const env = useCardEnv();
  const bridge = useBridge();
  const name = env.bot?.name ?? "The bot";
  const [shown] = useState(() => shownStamp(env.connection));
  const answersKey = `${draftScopeOf(env.connection) ?? ""}|${env.taskKey}|${card.id}`;
  const [{ given, own }, setAnswers] = useState<Answers>(
    () => kept.get(answersKey) ?? { given: {}, own: {} },
  );
  const keep = (next: Answers) => {
    kept.set(answersKey, next);
    setAnswers(next);
  };
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const writable = env.connected && env.connection.canOperate && sessionId !== null;
  const several = card.questions.length > 1;
  const closed = card.state === "closed";
  useEffect(() => {
    if (closed) kept.delete(answersKey);
  }, [closed, answersKey]);

  if (closed) {
    const { who, question } = lateQuestionAsked(card, name);
    return (
      <p className="late-closed" id={domId} data-testid="late-question-card" data-late="closed">
        <b>{who}</b>
        <span aria-hidden="true">·</span>
        <span>{wordsShown(question)}</span>
      </p>
    );
  }

  const send = (choice: LateChoice) => {
    if (sending || !writable) return;
    setSending(true);
    setFailure(null);
    void (async () => {
      try {
        await env.invoke({
          type: "answerLateQuestion",
          key: env.taskKey,
          sessionId: sessionId!,
          runId: card.runId,
          toolCallId: card.toolCallId,
          choice,
          stamp: await screenStamp(bridge, shown),
        });
        kept.delete(answersKey);
      } catch (error) {
        setFailure(error instanceof Error ? error.message : String(error));
      } finally {
        setSending(false);
      }
    })();
  };

  // One question goes at once; several go together, with Send, once each has an answer.
  const give = (number: number, answer: Given) => {
    if (!several) return send({ answers: [answer] });
    keep({ own, given: { ...given, [number]: answer } });
  };
  const complete = card.questions.every((_, number) => given[number] !== undefined);
  const line = lateQuestionLine(card, name);

  return (
    <section
      className="card request"
      data-kind="question"
      data-state="pending"
      data-late={card.state}
      data-pending={card.state === "open" ? "true" : undefined}
      id={domId}
      tabIndex={-1}
      role="region"
      aria-label={`${name} asks: ${wordsShown(card.questions[0]!.question)}`}
      aria-busy={sending || undefined}
      data-testid="late-question-card"
    >
      {card.questions.map((item, number) => {
        const chosen = given[number];
        const title = wordsShown(item.question);
        return (
          <div className="question" key={number}>
            <header className="request-head">
              <h2 className="request-title" data-prose={severalSentences(title) || undefined}>
                <QuestionText text={item.question} />
              </h2>
              {number === 0 && writable && (
                <DecideButton
                  type="button"
                  className="icon-button"
                  data-variant="quiet"
                  aria-label={`Skip ${name}'s question`}
                  title="Skip"
                  aria-disabled={sending || undefined}
                  onClick={() => send("skip")}
                >
                  <CloseIcon />
                </DecideButton>
              )}
            </header>
            <ul className="options" role={several ? "radiogroup" : "group"} aria-label={title}>
              {item.options.map((label, index) => {
                const checked =
                  chosen !== undefined && "option" in chosen && chosen.option === index;
                return (
                  <li key={index}>
                    <DecideButton
                      type="button"
                      className="option"
                      role={several ? "radio" : undefined}
                      aria-checked={several ? checked : undefined}
                      aria-disabled={sending || !writable || undefined}
                      onClick={() => give(number, { option: index })}
                    >
                      <span className="option-key" aria-hidden="true">
                        {LETTERS[index]}
                      </span>
                      <span>{label}</span>
                      <Glyph state="check" />
                    </DecideButton>
                  </li>
                );
              })}
            </ul>
            {writable && (
              <div className="own-answer" data-keeps-words="" onMouseDown={focusField}>
                <textarea
                  rows={1}
                  aria-label={QUESTION_WORDS.ownAnswer}
                  placeholder={QUESTION_WORDS.ownAnswer}
                  value={own[number] ?? ""}
                  readOnly={sending}
                  onChange={(event) => {
                    const text = event.target.value;
                    const next = { ...given };
                    if (several && text.trim()) next[number] = { text };
                    else if (several) delete next[number];
                    keep({ own: { ...own, [number]: text }, given: next });
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !several && (own[number] ?? "").trim() !== "") {
                      event.preventDefault();
                      // A held key sends nothing (#5578).
                      if (!event.repeat) give(number, { text: own[number]! });
                    }
                  }}
                />
                {!several && (
                  <DecideButton
                    type="button"
                    className="icon-button"
                    aria-label={QUESTION_WORDS.sendOwn}
                    disabled={(own[number] ?? "").trim() === ""}
                    aria-disabled={sending || undefined}
                    onClick={() => give(number, { text: own[number]! })}
                  >
                    <ArrowUpIcon />
                  </DecideButton>
                )}
              </div>
            )}
          </div>
        );
      })}
      {(line || (several && writable)) && (
        <div className="request-actions">
          {line && (
            <span className="request-foot" data-testid="late-question-line">
              {line}
            </span>
          )}
          {several && writable && (
            <>
              <span className="spacer" />
              <DecideButton
                type="button"
                className="button"
                data-variant="primary"
                aria-disabled={sending || !complete || undefined}
                onClick={() =>
                  complete && send({ answers: card.questions.map((_, number) => given[number]!) })
                }
              >
                Send
              </DecideButton>
            </>
          )}
        </div>
      )}
      {failure && !sending && (
        <p className="standing-error" role="alert">
          <b>{QUESTION_WORDS.couldNotSend}</b> {failure}
        </p>
      )}
    </section>
  );
}

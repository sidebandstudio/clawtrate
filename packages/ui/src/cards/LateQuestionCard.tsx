// A bot's question past the gateway's wait (core's `late-questions.ts`), drawn from the
// conversation's own record of the call. A `needs_` question stays open with its options and its
// field, with no line about time. A `default_` one says the bot went with its first option, and an
// unmarked one that it carried on without one; both still take an answer. Each press sends one
// ordinary message in fixed words, which core writes; the X skips the first open question.

import { lateQuestionLine, type LateQuestion } from "@clawtrate/core";
import { useState } from "react";
import { useCardEnv } from "./context.tsx";
import { LETTERS } from "./model.ts";
import { ArrowUpIcon, CloseIcon, Glyph } from "./parts.tsx";
import { QUESTION_WORDS } from "./question-draft.ts";

export function LateQuestionCard({ card, domId }: { card: LateQuestion; domId: string }) {
  const env = useCardEnv();
  const name = env.bot?.name ?? "The bot";
  const [own, setOwn] = useState<Record<number, string>>({});
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const writable = env.connected && env.connection.canWrite;
  const settled = card.state === "answered" || card.state === "skipped";
  const line = lateQuestionLine(card, name);
  const firstOpen = card.answers.findIndex((each) => each === null);

  const send = (questionIndex: number, choice: { option: number } | { text: string } | "skip") => {
    if (sending || !writable) return;
    setSending(true);
    setFailure(null);
    env
      .invoke({
        type: "answerLateQuestion",
        key: env.taskKey,
        stepId: card.stepId,
        questionIndex,
        choice,
      })
      .then(
        () => setSending(false),
        (error: unknown) => {
          setSending(false);
          setFailure(error instanceof Error ? error.message : String(error));
        },
      );
  };

  return (
    <section
      className="card request"
      data-kind="question"
      // Drawn as a question that waits until it is answered; `data-late` says which stage.
      data-state={settled ? "answered" : "pending"}
      data-late={card.state}
      data-pending={card.state === "open" ? "true" : undefined}
      id={domId}
      tabIndex={-1}
      role="region"
      aria-label={`${name} asks: ${card.questions[0]?.question ?? ""}`}
      aria-busy={sending || undefined}
      data-testid="late-question-card"
    >
      {card.questions.map((item, number) => {
        const answer = card.answers[number] ?? null;
        return (
          <div className="question" key={number}>
            <header className="request-head">
              <h3 className="request-title">{item.question}</h3>
              {number === 0 && !settled && writable && firstOpen !== -1 && (
                <button
                  type="button"
                  className="icon-button"
                  data-variant="quiet"
                  aria-label={`Skip ${name}'s question`}
                  title="Skip"
                  aria-disabled={sending || undefined}
                  onClick={() => send(firstOpen, "skip")}
                >
                  <CloseIcon />
                </button>
              )}
            </header>
            {answer === "skipped" ? (
              <div className="answer">
                <span />
                <span>Skipped</span>
              </div>
            ) : answer !== null ? (
              <div className="answer">
                <span />
                <span>{answer}</span>
                <Glyph state="check" />
              </div>
            ) : (
              <>
                <ul className="options" role="radiogroup" aria-label={item.question}>
                  {item.options.map((label, index) => (
                    <li key={index}>
                      <button
                        type="button"
                        className="option"
                        role="radio"
                        aria-checked={false}
                        aria-disabled={sending || !writable || undefined}
                        onClick={() => send(number, { option: index })}
                      >
                        <span className="option-key" aria-hidden="true">
                          {LETTERS[index]}
                        </span>
                        <span>{label}</span>
                        <Glyph state="check" />
                      </button>
                    </li>
                  ))}
                </ul>
                {writable && (
                  <label className="own-answer">
                    <span className="visually-hidden">{QUESTION_WORDS.ownAnswer}</span>
                    <input
                      type="text"
                      placeholder={QUESTION_WORDS.ownAnswer}
                      value={own[number] ?? ""}
                      readOnly={sending}
                      onChange={(event) => setOwn({ ...own, [number]: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && (own[number] ?? "").trim() !== "") {
                          event.preventDefault();
                          send(number, { text: own[number]! });
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={QUESTION_WORDS.sendOwn}
                      disabled={(own[number] ?? "").trim() === ""}
                      aria-disabled={sending || undefined}
                      onClick={() => send(number, { text: own[number]! })}
                    >
                      <ArrowUpIcon />
                    </button>
                  </label>
                )}
              </>
            )}
          </div>
        );
      })}
      {line && !settled && (
        <p className="request-foot" data-testid="late-question-line">
          {line}
        </p>
      )}
      {failure && !sending && (
        <p className="standing-error" role="alert">
          <b>{QUESTION_WORDS.couldNotSend}</b> {failure}
        </p>
      )}
    </section>
  );
}

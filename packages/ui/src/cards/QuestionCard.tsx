// Question cards (conversation.md section 13). Only an ordinary ask-user
// record is answerable here; any other is shown readable with its Raw. An
// answer names each chosen option by its place, as the engine gives it. How an answer is put
// together, and the words, are in question-draft.ts, which the iPhone's card shares. An answer
// or dismissal goes stamped with where the card was drawn (question-press.ts).

import {
  isActive,
  isTerminal,
  questionKind,
  type QuestionCard as Question,
  type QuestionItem,
} from "@clawtrate/core";
import { severalSentences } from "@clawtrate/engine/question-words";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useCardEnv } from "./context.tsx";
import { DecideButton } from "./DecideButton.tsx";
import {
  answerKeys,
  discardAnswer,
  keptDrafts,
  leftAnswer,
  presses,
  type LeftAnswer,
} from "./unsent-answers.ts";
import { answeredRows, LETTERS, questionName, questionNote } from "./model.ts";
import {
  ArrowUpIcon,
  CardFoot,
  CloseIcon,
  focusField,
  Glyph,
  useAnnounce,
  useRawDisclosure,
  type RawContent,
} from "./parts.tsx";
import {
  answersAtOnce,
  answersOf,
  asksApproval,
  chooseOption,
  dismissName,
  draftOf,
  itemCount,
  itemTitle,
  optionsLine,
  ownAnswerName,
  pendingTitle,
  privateAnswerWords,
  progressWords,
  QUESTION_WORDS,
  readsOnly,
  readyToSend,
  sendWords,
  settledName,
  titleWords,
  typedDraft,
  unanswerableTitle,
  type Drafts,
} from "./question-draft.ts";
import { failureWords, pressQuestion, type QuestionPress, type Refusal } from "./question-press.ts";
import { runOver, secretOver } from "./placement.ts";
import { settlingRaw } from "./raw.ts";
import { cardStands } from "./still.ts";
import { useAnswerMask } from "../answer-mask.tsx";
import { useBridge } from "../bridge.tsx";
import { CopyFace, useCopied } from "../copied.tsx";
import { GONE_WORDS } from "../gone-chat.ts";
import { QuestionText } from "../Markdown.tsx";
import { SECRET_WORDS } from "../secret-draft.ts";
import { shownStamp } from "../stamp.ts";
import { clockTime, engineMachine } from "../format.ts";
import { draftScopeOf } from "../legacy-drafts.ts";

/**
 * Raw for a question shows the engine's request with its answer, or the gateway's
 * original question and any separate records of how it was settled.
 */
function questionRaw(card: Question, on?: string): RawContent {
  const notes: string[] = [];
  if (card.raw === null) notes.push("The question was too long for this app to keep as received.");
  const settling = settlingRaw(
    card.status !== "pending",
    card.settledBy,
    card.sent ? [card.sent] : [],
    on,
  );
  notes.push(...settling.notes);
  return {
    state: "loaded",
    events: [
      ...(card.raw === null
        ? []
        : [
            [
              on === undefined
                ? "The question record, as the gateway sent it (question.requested or question.list)"
                : `The question record, as ${on} sent it`,
              card.raw,
            ] as [string, unknown],
          ]),
      ...settling.events,
    ],
    ids: [
      { label: "Question", value: card.id },
      ...(card.runId ? [{ label: "Run", value: card.runId }] : []),
    ],
    ...(notes.length ? { notes } : {}),
  };
}

/**
 * What the X sends: a question that needs an answer is skipped in words, by the gateway record's
 * own ids (core's `dismissQuestion` with `skip`), so the bot is told what a skip means; any other
 * is dismissed as before.
 */
export function dismissPress(card: Pick<Question, "id" | "questions">, key: string): QuestionPress {
  return {
    type: "dismissQuestion",
    key,
    questionId: card.id,
    ...(questionKind(card.questions[0]?.id) === "needs" ? { skip: true as const } : {}),
  };
}

const draftKeyOf = ({ connection, taskKey }: ReturnType<typeof useCardEnv>, id: string) =>
  `${draftScopeOf(connection) ?? ""}|${taskKey}|${id}`;

const STOPPED = "This run was stopped.";

/** The engine keeps a closed question in the record, even when withOpenQuestions
 * leaves it out of the chat. Only this device's unsent words still need a place. */
export function UnsentAnswers() {
  const env = useCardEnv();
  const { connection, openRequests, taskKey, transcript } = env;
  const scope = draftScopeOf(connection);
  const home =
    connection.engine && !env.othersChat && !connection.onlyReads && scope
      ? `${scope}|${taskKey}|`
      : null;
  const questions = env.transcripts[taskKey]?.questions ?? [];
  const [typed, setTyped] = useState<string[]>([]);
  useLayoutEffect(() => {
    if (home === null) return;
    const read = (event?: StorageEvent) => {
      if (event?.key && !event.key.startsWith(`clawtrate.draft.kept/${home}`)) return;
      setTyped(answerKeys(home));
    };
    read();
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, [home, openRequests, questions.length]);
  if (home === null) return null;
  const cards = new Map(questions.map((card) => [home + card.id, card]));
  // One on a page of the chat that isn't loaded has closed once the list of chats names it no more.
  const away =
    openRequests && transcript.status === "ready"
      ? typed.filter(
          (key) =>
            key.startsWith(home) &&
            !cards.has(key) &&
            !openRequests.includes(key.slice(home.length)),
        )
      : [];
  return [...away, ...cards.keys()].map((key) => {
    const card = cards.get(key);
    if (
      card &&
      (card.status === "pending" || (card.raw as { kind?: string } | null)?.kind !== "question")
    )
      return null;
    return <UnsentAnswer key={key} draftKey={key} card={card} typed={typed} />;
  });
}

function UnsentAnswer({
  draftKey,
  card,
  typed,
}: {
  draftKey: string;
  card: Question | undefined;
  /** New as another window changes what is typed here: its Discard or its send holds here too. */
  typed: readonly string[];
}) {
  const env = useCardEnv();
  const announce = useAnnounce();
  const [answer, setAnswer] = useState<LeftAnswer | null>(null);
  useLayoutEffect(() => {
    let here = true;
    const read = () => {
      if (!here) return;
      if (card && keptDrafts.isSecret(draftKey)) keptDrafts.delete(draftKey);
      setAnswer(leftAnswer(draftKey, card));
    };
    const press = presses.get(draftKey);
    if (press) void press.then(read);
    else read();
    return () => {
      here = false;
    };
  }, [card, draftKey, typed]);
  if (!answer) return null;
  const line =
    card?.status === "answered"
      ? "This question was answered."
      : card && env.runOf(card.runId)?.state === "stopped"
        ? STOPPED
        : SECRET_WORDS.closed.title;
  return (
    <AnswerCopy
      answer={answer}
      // Only the record can tell that they never went.
      title={card ? "Your unsent answer" : "Your answer"}
      line={line}
      announce={announce}
      onDiscard={() => setAnswer(leftAnswer(draftKey, card))}
    />
  );
}

export function AnswerCopy({
  answer,
  title = "Your unsent answer",
  line,
  announce,
  onDiscard,
}: {
  answer: LeftAnswer;
  title?: string;
  /** What became of the question, in its own chat. */
  line?: string;
  announce: (message: string) => void;
  onDiscard: () => void;
}) {
  const titleId = useId();
  const { copied, copy } = useCopied();
  const { words } = answer;
  return (
    <section className="card request" aria-labelledby={titleId}>
      <h2 id={titleId} className="request-title">
        {title}
      </h2>
      {line && (
        <p className="request-foot" role="status">
          {line}
        </p>
      )}
      <p className="unsent-answer" tabIndex={0}>
        {words}
      </p>
      <div className="request-actions">
        <button
          type="button"
          className="button"
          data-variant="primary"
          onClick={() =>
            void copy(words).then((result) =>
              announce(result === "copied" ? "Copied." : "Couldn't copy."),
            )
          }
        >
          <CopyFace copied={copied}>{GONE_WORDS.copy}</CopyFace>
        </button>
        <button
          type="button"
          className="button"
          onClick={(event) => {
            if (line)
              event.currentTarget
                .closest<HTMLElement>(".transcript")
                ?.focus({ preventScroll: true });
            discardAnswer(answer);
            onDiscard();
          }}
        >
          {GONE_WORDS.discard}
        </button>
      </div>
    </section>
  );
}

// A key meant for the departing field must not reach the window's Send or Review
// shortcut, even while this card's own Send is waiting for a reply.
function answerField(field: HTMLDivElement | null) {
  if (!field) return;
  return () => {
    if (!field.contains(document.activeElement)) return;
    const chat = field.closest<HTMLElement>(".transcript");
    if (!chat) return;
    chat.focus({ preventScroll: true });
    if (document.activeElement !== chat) return;
    const guard = (event: globalThis.KeyboardEvent) => {
      if (
        event.key === "Enter" ||
        ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "j")
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    chat.addEventListener("keydown", guard);
    chat.addEventListener("blur", () => chat.removeEventListener("keydown", guard), { once: true });
  };
}

export function QuestionCardView({
  card,
  domId,
  answerOnly = false,
}: {
  card: Question;
  domId: string;
  /**
   * Drawn away from its task, where it is only answered (a brief): Esc is left to what holds it, and
   * it is not one of the conversation's own waiting cards. It has a × only where a question takes
   * several answers: with one answer, Decline is among the choices.
   */
  answerOnly?: boolean;
}) {
  const env = useCardEnv();
  const raw = useRawDisclosure();
  const name = env.bot?.name ?? "The bot";
  const focusInside = useRef(false);
  const wasPending = useRef(card.status === "pending");
  const settled = useRef<HTMLElement>(null);
  const keptAt = card.status === "pending" ? null : draftKeyOf(env, card.id);
  useEffect(() => {
    // A Brief or embedded request may draw the settled card before the chat does.
    if (keptAt !== null && keptDrafts.isSecret(keptAt)) keptDrafts.delete(keptAt);
  }, [keptAt]);

  useLayoutEffect(() => {
    if (
      wasPending.current &&
      card.status !== "pending" &&
      focusInside.current &&
      // The departing answer field may have moved focus to this transcript.
      (document.activeElement === document.body ||
        document.activeElement === settled.current?.closest(".transcript"))
    ) {
      settled.current?.focus();
    }
    wasPending.current = card.status === "pending";
  }, [card.status]);

  // On the engine an answered or dismissed card leaves the conversation (`withOpenQuestions`):
  // focus that was in it goes to the composer, where the person carries on, never to the page.
  useLayoutEffect(
    () => () => {
      if (!focusInside.current) return;
      requestAnimationFrame(() => {
        const lost = document.activeElement === null || document.activeElement === document.body;
        if (lost) document.querySelector<HTMLElement>(".composer-input")?.focus();
      });
    },
    [],
  );

  const track = {
    onFocus: () => (focusInside.current = true),
    onBlur: (event: React.FocusEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        focusInside.current = false;
      }
    },
  };

  if (card.status !== "pending") {
    const run = env.runOf(card.runId);
    return (
      <section
        ref={settled}
        className="card request"
        data-kind="question"
        data-state={card.status}
        id={domId}
        tabIndex={-1}
        aria-label={settledName(card)}
        data-testid="question-card"
        {...track}
      >
        {card.questions.map((item) => (
          <div key={item.id} className="question-settled">
            <h2 className="request-title">
              <QuestionText text={itemTitle(item)} plain={asksApproval(card)} />
            </h2>
            {card.status === "answered" && card.delivery !== undefined ? (
              <PrivateAnswer card={card} />
            ) : card.status === "answered" ? (
              answeredRows(item, card.answers?.[item.id]).map((row, index) => (
                <div className="answer" key={index}>
                  {row.letter ? (
                    <span className="option-key" aria-hidden="true">
                      {row.letter}
                    </span>
                  ) : (
                    <span />
                  )}
                  <span>{row.text}</span>
                  <Glyph state="check" />
                </div>
              ))
            ) : (
              <div className="answer">
                <span />
                <span>{questionNote(card, run)}</span>
              </div>
            )}
          </div>
        ))}
        <CardFoot disclosure={raw} raw={questionRaw(card, engineMachine(env.connection))} />
      </section>
    );
  }

  if (!card.ordinary) {
    return (
      <section
        className="card request"
        data-kind="question"
        data-state="unanswerable"
        id={domId}
        tabIndex={-1}
        role="region"
        aria-label={unanswerableTitle(name)}
        data-testid="question-card"
      >
        <h2 className="request-title">{unanswerableTitle(name)}</h2>
        {card.questions.map((item) => {
          const options = optionsLine(item);
          return (
            <div key={item.id}>
              <p className="request-summary">
                <QuestionText text={itemTitle(item)} plain={asksApproval(card)} />
              </p>
              {options !== null && <p className="request-foot">{options}</p>}
            </div>
          );
        })}
        <p className="request-foot">{QUESTION_WORDS.nothingSent}</p>
        <CardFoot disclosure={raw} raw={questionRaw(card, engineMachine(env.connection))} />
      </section>
    );
  }

  return (
    <PendingQuestion
      key={draftKeyOf(env, card.id)}
      card={card}
      domId={domId}
      name={name}
      raw={raw}
      track={track}
      answerOnly={answerOnly}
    />
  );
}

/** What became of an answer the engine keeps no words of, in place of them. */
function PrivateAnswer({ card }: { card: Question }) {
  const given = card.delivery === "given";
  return (
    <div className="answer">
      <span />
      <span>
        {privateAnswerWords(card)}
        {given && card.answeredAt !== undefined && (
          <>
            {" "}
            <time dateTime={new Date(card.answeredAt).toISOString()}>
              {clockTime(card.answeredAt)}
            </time>
          </>
        )}
      </span>
      {given && <Glyph state="check" />}
    </div>
  );
}

function PendingQuestion({
  card,
  domId,
  name,
  raw,
  track,
  answerOnly,
}: {
  card: Question;
  domId: string;
  name: string;
  raw: ReturnType<typeof useRawDisclosure>;
  track: { onFocus: () => void; onBlur: (event: React.FocusEvent) => void };
  answerOnly: boolean;
}) {
  const env = useCardEnv();
  const bridge = useBridge();
  const items = card.questions;
  const several = items.length > 1;
  const plain = asksApproval(card);
  // Only the run that asked takes a private answer: once it is over, the card takes none.
  const run = env.runOf(card.runId);
  const draftKey = draftKeyOf(env, card.id);
  // The receipt can clear storage while the editor still holds the words.
  const [privateDraft, setPrivateDraft] = useState(() => keptDrafts.isSecret(draftKey));
  const marked = items.some((item) => item.secret);
  const stillPrivate = privateDraft && !marked;
  const over = secretOver(card, run) || (stillPrivate && !!run && isTerminal(run.state));
  // A choice for an earlier run needs a separate press to send a new message.
  const late = !over && !answerOnly && runOver(card, run);
  const instant = !late && answersAtOnce(items);
  const shared = several && !marked && !privateDraft;
  const [drafts, setDraftsState] = useState<Drafts>(() => keptDrafts.get(draftKey, shared) ?? {});
  const setDrafts = (id: string, next: Drafts) => {
    const secret = (privateDraft || marked) && Object.values(next).some(({ own }) => own !== "");
    setPrivateDraft(secret);
    // Preserve answers from another window on disk. A press here sends only what's on this card.
    const save = shared ? { ...keptDrafts.get(draftKey, true), [id]: next[id]! } : next;
    keptDrafts.set(draftKey, save, marked || secret, shared ? id : undefined);
    setDraftsState(next);
  };
  // Nothing takes what was typed for it then, so nothing holds it.
  useEffect(() => {
    if (!over) return;
    keptDrafts.delete(draftKey);
    setDraftsState({});
  }, [over, draftKey]);
  const [focusIndex, setFocusIndex] = useState<Record<string, number>>({});
  const draftFor = (id: string) => draftOf(drafts, id);
  const readOnly = readsOnly(env.connected, env.connection.canAnswer);
  // Where the card was drawn: a press goes stamped with it, never with the connection at the press.
  const [shown] = useState(() => shownStamp(env.connection));
  const [pressing, setPressing] = useState(false);
  // Why the last press wasn't taken, when core refused it without recording it on the card.
  const [refused, setRefused] = useState<Refusal | null>(null);
  const busy = card.submitting || pressing;
  const { mask, hide } = useAnswerMask(draftKey, busy || readOnly || over || stillPrivate);

  const ready = !over && readyToSend(items, drafts);

  const press = (command: QuestionPress) => {
    if (busy) return;
    hide();
    setPressing(true);
    setRefused(null);
    const over = card.error;
    const clear = keptDrafts.clearOnReceipt(draftKey);
    // Sent through the card's own `invoke`, which sends nothing this connection may not answer.
    const result = pressQuestion(bridge, env.invoke, shown, command);
    presses.set(draftKey, result);
    void result.then((reason) => {
      if (presses.get(draftKey) === result) presses.delete(draftKey);
      if (reason === null) clear();
      setRefused(reason === null ? null : { words: reason, over });
      setPressing(false);
    });
  };

  const submit = (next: Drafts = drafts) =>
    press({
      type: "answerQuestion",
      key: env.taskKey,
      questionId: card.id,
      answers: answersOf(items, next),
      ...(run && !isTerminal(run.state) && { liveOnly: true as const }),
    });

  const dismiss = () => press(dismissPress(card, env.taskKey));
  const failure = failureWords(refused, card.error);

  const choose = (item: QuestionItem, index: number) => {
    if (busy || readOnly) return;
    // Choosing an option clears the typed answer; several answers toggle.
    if (item.secret) hide();
    const next = { ...drafts, [item.id]: chooseOption(item, draftFor(item.id), index) };
    // An instant choice goes straight to the engine. Saving it first would replace
    // a different answer another window is typing.
    if (instant) setDraftsState(next);
    else setDrafts(item.id, next);
    setFocusIndex((current) => ({ ...current, [item.id]: index }));
    if (instant) submit(next);
  };

  const type = (item: QuestionItem, own: string) => {
    if (own === "" && item.secret) hide();
    setDrafts(item.id, { ...drafts, [item.id]: typedDraft(own) });
  };

  const optionRefs = useRef<Record<string, Array<HTMLButtonElement | null>>>({});

  const onOptionKey = (item: QuestionItem, index: number, event: KeyboardEvent) => {
    const count = item.options.length;
    const move = (to: number) => {
      event.preventDefault();
      setFocusIndex((current) => ({ ...current, [item.id]: to }));
      optionRefs.current[item.id]?.[to]?.focus();
    };
    if (event.key === "ArrowDown") move((index + 1) % count);
    else if (event.key === "ArrowUp") move((index - 1 + count) % count);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(count - 1);
    else if ((event.key === " " || event.key === "Enter") && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      // An answer can go out as it is chosen: a held key chooses none (#5578), nor does one pressed
      // as the card appeared (#7286).
      if (!event.repeat && cardStands(event.currentTarget)) choose(item, index);
    } else if (/^[a-z]$/i.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const letter = LETTERS.indexOf(event.key.toUpperCase());
      if (letter >= 0 && letter < count) {
        event.preventDefault();
        if (event.repeat || !cardStands(event.currentTarget)) return;
        optionRefs.current[item.id]?.[letter]?.focus();
        choose(item, letter);
      }
    }
  };

  // ⌘↵ anywhere in the card sends when the answers are complete, including from a typed field.
  // Escape goes back to a typed answer, clears it from there, and only then dismisses; answered
  // only, it is left to what holds the card.
  const onCardKey = (event: KeyboardEvent) => {
    // A key an input method takes (ending or cancelling a composition) is its own, not the card's
    // nor what holds it: a brief's answer would close on its Escape.
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      // On a link in the question it opens the link, which is the browser's to do.
      if ((event.target as HTMLElement).closest(".question-text a")) {
        event.stopPropagation();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (ready && !readOnly && !event.repeat && cardStands(event.currentTarget)) submit();
      return;
    }
    if (event.key === "Escape" && !readOnly) {
      // The key that cleared the field can't also skip the question or close its dialog.
      if (event.repeat || busy) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const target = event.target as HTMLElement;
      const field = target.closest<HTMLElement>("[data-question]");
      const id = field?.dataset.question;
      if (target instanceof HTMLTextAreaElement && id && draftFor(id).own !== "") {
        event.stopPropagation();
        type(
          items.find((item) => item.id === id)!,
          "",
        );
        return;
      }
      const typed = over ? undefined : items.find((item) => draftFor(item.id).own !== "");
      if (typed) {
        event.stopPropagation();
        event.currentTarget
          .querySelector<HTMLElement>(`[data-question="${CSS.escape(typed.id)}"] textarea`)
          ?.focus();
        return;
      }
      if (answerOnly) return;
      event.stopPropagation();
      // Clearing what was typed, above, takes nothing from anyone: only a skip waits (#7286).
      if (cardStands(event.currentTarget)) dismiss();
    }
  };

  return (
    <section
      className="card request"
      data-kind="question"
      data-state="pending"
      data-pending={answerOnly ? undefined : late ? "late" : "true"}
      id={domId}
      tabIndex={-1}
      role="region"
      aria-label={questionName(card, name)}
      aria-busy={busy || undefined}
      data-testid="question-card"
      onKeyDown={onCardKey}
      {...track}
    >
      <header className="request-head">
        <h2
          className="request-title"
          data-prose={(!several && severalSentences(titleWords(card, items[0]!))) || undefined}
        >
          {several ? (
            pendingTitle(items, name)
          ) : (
            <QuestionText text={pendingTitle(items, name)} plain={plain} />
          )}
        </h2>
        {!readOnly && (!answerOnly || items.some((item) => item.multiSelect)) && (
          <DecideButton
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label={dismissName(name, several)}
            title={QUESTION_WORDS.dismiss}
            aria-disabled={busy || undefined}
            onClick={dismiss}
          >
            <CloseIcon />
          </DecideButton>
        )}
      </header>
      {!over &&
        run?.state === "stopped" &&
        items.some((item) => !item.secret && draftFor(item.id).own.trim()) && (
          <p className="request-ended" role="status">
            {STOPPED}
          </p>
        )}
      {over && !readOnly && (
        <p className="request-ended">
          {QUESTION_WORDS.asksAgain(name, card.delivery === "not-given")}
        </p>
      )}
      {late && !readOnly && (
        <p className="request-ended">
          {QUESTION_WORDS.runOver(env.transcript.runs.some((run) => isActive(run.state)))}
        </p>
      )}
      {card.delivery === "not-given" && !over && !readOnly && (
        <p className="request-ended">{QUESTION_WORDS.notGiven(name)}</p>
      )}
      {(over ? [] : items).map((item, number) => {
        const draft = draftFor(item.id);
        const answer = mask(
          item.secret || stillPrivate ? item.id : null,
          draft.own,
          several ? number : undefined,
        );
        const focused = focusIndex[item.id] ?? draft.picked[0] ?? 0;
        const title = titleWords(card, item);
        return (
          <div className="question" key={item.id} data-question={item.id}>
            {several && (
              <h3 className="question-title" data-prose={severalSentences(title) || undefined}>
                <span>{itemCount(number, items.length)}</span>
                <QuestionText text={itemTitle(item)} plain={plain} />
              </h3>
            )}
            {item.multiSelect && <p className="request-hint">{QUESTION_WORDS.chooseAll}</p>}
            <ul
              className="options"
              role={instant || item.multiSelect ? "group" : "radiogroup"}
              aria-label={title}
            >
              {item.options.map((option, index) => (
                <li key={option.index}>
                  <DecideButton
                    ref={(element) => {
                      (optionRefs.current[item.id] ??= [])[index] = element;
                    }}
                    type="button"
                    className="option"
                    role={instant ? undefined : item.multiSelect ? "checkbox" : "radio"}
                    aria-checked={instant ? undefined : draft.picked.includes(index)}
                    aria-pressed={instant && draft.picked.includes(index) ? true : undefined}
                    aria-disabled={busy || readOnly || undefined}
                    tabIndex={index === focused ? 0 : -1}
                    onClick={() => choose(item, index)}
                    onKeyDown={(event) => onOptionKey(item, index, event)}
                  >
                    <span className="option-key" aria-hidden="true">
                      {LETTERS[index]}
                    </span>
                    <span>
                      {option.label}
                      {option.description && (
                        <span className="option-sub">{option.description}</span>
                      )}
                    </span>
                    <Glyph state="check" />
                  </DecideButton>
                </li>
              ))}
            </ul>
            {item.allowsOther && !readOnly && (
              <div
                ref={answerField}
                className="own-answer"
                data-keeps-words=""
                onMouseDown={focusField}
              >
                <textarea
                  {...answer.field}
                  rows={1}
                  aria-label={ownAnswerName(several, number)}
                  placeholder={QUESTION_WORDS.ownAnswer}
                  value={draft.own}
                  readOnly={busy}
                  aria-disabled={busy || undefined}
                  onChange={(event) => type(item, event.target.value)}
                  onKeyDown={(event) => {
                    // ⌘↵ is the card's own shortcut; plain Enter sends a single question's answer.
                    if (
                      instant &&
                      event.key === "Enter" &&
                      !event.nativeEvent.isComposing &&
                      event.keyCode !== 229 &&
                      !event.shiftKey &&
                      !event.metaKey &&
                      !event.ctrlKey &&
                      draft.own.trim() !== ""
                    ) {
                      event.preventDefault();
                      if (!event.repeat && cardStands(event.currentTarget)) submit();
                    }
                  }}
                />
                {answer.control}
                {instant && (
                  <DecideButton
                    type="button"
                    className="icon-button"
                    aria-label={QUESTION_WORDS.sendOwn}
                    disabled={draft.own.trim() === ""}
                    aria-disabled={busy || undefined}
                    onClick={() => submit()}
                  >
                    <ArrowUpIcon />
                  </DecideButton>
                )}
              </div>
            )}
          </div>
        );
      })}
      {readOnly && !env.othersChat && <p className="request-ended">{QUESTION_WORDS.readOnly}</p>}
      {failure && !busy && (
        <p className="standing-error" role="alert">
          <b>{QUESTION_WORDS.couldNotSend}</b> {failure}
        </p>
      )}
      {!instant && !readOnly && !over && (
        <div className="request-actions">
          <DecideButton
            type="button"
            className="button"
            data-variant="primary"
            disabled={!ready}
            aria-disabled={busy || undefined}
            onClick={() => submit()}
          >
            {late && !busy ? QUESTION_WORDS.sendNew : sendWords(busy, several)}
          </DecideButton>
          <span className="request-foot question-count">{progressWords(items, drafts)}</span>
        </div>
      )}
      <CardFoot disclosure={raw} raw={questionRaw(card, engineMachine(env.connection))} />
    </section>
  );
}

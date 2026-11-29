// A bot's question in a task's chat (conversation.md section 13): the desktop's card at touch
// size. Pending, it has the question, Dismiss, the options lettered A to D with their grey second
// lines, and "Type your own answer"; one question with one answer is answered by tapping an
// option or sending a typed answer, and several answers or several questions by "Send answer"
// or "Send answers" at the foot, with how far the answers are. A choice shows at once and stays
// while the answer goes. What is chosen and typed, and the last press, are kept outside the card
// (`question-drafts.ts`), so leaving the chat loses nothing. A press is bound to the gateway the
// card was shown for and goes only there (`stamp`): while that gateway isn't connected, or is
// saying who it is again, it waits, and it never goes to another. If the gateway refuses it or
// the connection is lost, the card says so in the gateway's words and offers Try again, which
// sends exactly what was pressed once more; core reads the gateway's list first when the last
// reply was lost, so nothing is answered twice. Settled, it folds to each title and what was
// answered, or how it ended, which VoiceOver reads as one sentence. A record this app can't answer
// is shown readable. On a connection that can't answer, the card shows in full without its
// controls, with the way to get access: the line at the foot of the chat, or, while the
// connection writes, the same line here. Every word the gateway sent is scrubbed of this host's
// credentials, after an answer is matched to its option.

import type {
  ConnectionState,
  GatewayStamp,
  QuestionCard as Question,
  QuestionItem,
  Run,
} from "@clawtrate/core";
import { useEffect, useRef, useSyncExternalStore, type ComponentRef, type ReactNode } from "react";
import { Pressable, TextInput, View } from "react-native";
import { canWrite } from "../../../../packages/ui/src/access.ts";
import { LETTERS } from "../../../../packages/ui/src/cards/model.ts";
import {
  answersAtOnce,
  answersOf,
  chooseOption,
  dismissName,
  draftOf,
  itemCount,
  itemTitle,
  optionsLine,
  ownAnswerName,
  pendingTitle,
  progressWords,
  QUESTION_WORDS as W,
  readsOnly,
  readyToSend,
  sendWords,
  typedDraft,
  unanswerableTitle,
} from "../../../../packages/ui/src/cards/question-draft.ts";
import { refusalWords } from "../presentation/composer.ts";
import { CONVERSATION_WORDS } from "../presentation/conversation-words.ts";
import { OUTBOX_WORDS } from "../presentation/outbox.ts";
import {
  ASKED_WORDS,
  optionSpoken,
  redactCard,
  settledLines,
  settledSpoken,
  type AskedRow,
} from "../presentation/questions.ts";
import { questionKey, type QuestionAttempt } from "../question-drafts.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { Access } from "./Access.tsx";
import { ArrowUpIcon, CheckIcon, CloseIcon } from "./icons.tsx";
import { Button, Txt } from "./ui.tsx";

/** Option rows and the own-answer field at touch size (section 13, Phone). */
const OPTION_ROW = 52;
const OWN_FIELD = 48;

/** The own-answer field's row, which the chat keeps above the keyboard while it has the focus. */
export type FieldRow = Pick<ComponentRef<typeof View>, "measureInWindow">;

export function QuestionCard({
  card,
  botName,
  taskKey,
  connection,
  run,
  onFieldFocus,
}: {
  card: Question;
  botName: string;
  taskKey: string;
  connection: ConnectionState;
  /** The run that asked, for how a closed card says it ended. */
  run: Pick<Run, "state" | "outcomeKnown"> | undefined;
  /** An own-answer field took the focus (its row), or gave it up (null). */
  onFieldFocus?: ((row: FieldRow | null) => void) | undefined;
}) {
  const { redact, drafts, questions } = useRuntime();
  // The gateway the card is shown for: its answer so far is that gateway's, and goes only there.
  const gatewayId = drafts.shown(connection);
  const key = questionKey(gatewayId ?? `#${connection.target}`, taskKey, card.id);
  const settled = card.status !== "pending";
  // Settled, what was chosen, typed and pressed for it goes.
  useEffect(() => {
    if (settled) questions.clear(key);
  }, [settled, key, questions]);
  const name = redact(botName);
  if (settled) return <Folded card={card} run={run} />;
  const shown = redactCard(card, redact);
  if (!shown.ordinary) return <Unanswerable card={shown} name={name} />;
  return (
    <Pending
      card={shown}
      name={name}
      taskKey={taskKey}
      connection={connection}
      entryKey={key}
      stamp={{ gatewayId, target: connection.target }}
      onFieldFocus={onFieldFocus}
    />
  );
}

/**
 * An open ask-user call on a connection the gateway sends no questions (conversation.md 7.10):
 * its line and the question from the call's arguments, read as one, and why it can't be answered
 * here. On a read-only connection the way to more access is the line at the foot of the chat;
 * on one that writes, the same line asks for answering here.
 */
export function AskedLine({ row, connection }: { row: AskedRow; connection: ConnectionState }) {
  const { redact } = useRuntime();
  const question = redact(row.question);
  const writes = canWrite(connection);
  return (
    <Frame testID="question-asked">
      <View
        testID="question-asked-line"
        accessible
        accessibilityLabel={[row.title, question, writes ? "" : ASKED_WORDS.readOnly]
          .filter((part) => part)
          .join(". ")}
        style={{ gap: S["space-2"] }}
      >
        <Txt size={S["text-md"]} color="text-muted">
          {row.title}
        </Txt>
        {question !== "" && (
          <Txt testID="question-asked-text" size={S["text-base"]}>
            {question}
          </Txt>
        )}
        {!writes && (
          <Txt testID="question-asked-note" size={S["text-sm"]} color="text-muted">
            {ASKED_WORDS.readOnly}
          </Txt>
        )}
      </View>
      {writes && <Access connection={connection} need="answer" testID="question-access" />}
    </Frame>
  );
}

function Frame({
  testID,
  folded = false,
  children,
  label,
}: {
  testID: string;
  folded?: boolean;
  children: ReactNode;
  /** Read as one element, with this name. */
  label?: string;
}) {
  const { c } = useTheme();
  return (
    <View
      testID={testID}
      {...(label === undefined ? {} : { accessible: true, accessibilityLabel: label })}
      style={{
        width: "100%",
        maxWidth: 640,
        borderRadius: S["radius-lg"],
        backgroundColor: c["bg-bubble"],
        paddingTop: folded ? S["space-3"] : S["space-4"],
        paddingHorizontal: folded ? 14 : S["space-4"],
        paddingBottom: folded ? 14 : S["space-4"],
        gap: S["space-3"],
      }}
    >
      {children}
    </View>
  );
}

/** A letter in its tile: filled once chosen. It grows with the text. */
function LetterTile({ letter, chosen = false }: { letter: string; chosen?: boolean }) {
  const { c } = useTheme();
  return (
    <View
      style={{
        minWidth: 24,
        minHeight: 24,
        paddingHorizontal: 4,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: chosen ? c["bg-inverse"] : c["bg-bubble"],
      }}
    >
      <Txt size={S["text-xs"]} weight="medium" color={chosen ? "text-inverse" : "text-muted"}>
        {letter}
      </Txt>
    </View>
  );
}

/** The settled card, from the card as the gateway sent it: matched first, then scrubbed. */
function Folded({
  card,
  run,
}: {
  card: Question;
  run: Pick<Run, "state" | "outcomeKnown"> | undefined;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const lines = settledLines(card, run, redact);
  return (
    <Frame testID="question-folded" folded label={settledSpoken(lines)}>
      {lines.map((line) => (
        <View key={line.id} style={{ gap: 6 }}>
          <Txt testID="question-folded-title" size={S["text-md"]} color="text-muted">
            {line.title}
          </Txt>
          {(line.note === null ? line.answers : [{ letter: null, text: line.note }]).map(
            (row, index) => (
              <View
                key={index}
                testID={line.note === null ? "question-answer" : "question-note"}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: S["space-3"],
                  minHeight: 40,
                  paddingVertical: 6,
                  paddingLeft: 10,
                  paddingRight: 14,
                  borderRadius: S["radius-sm"],
                  backgroundColor: c.bg,
                }}
              >
                {row.letter ? <LetterTile letter={row.letter} /> : <View style={{ width: 24 }} />}
                <Txt size={S["text-md"]} color="text-muted" style={{ flex: 1 }}>
                  {row.text}
                </Txt>
                {line.note === null && <CheckIcon color={c.accent} size={14} />}
              </View>
            ),
          )}
        </View>
      ))}
    </Frame>
  );
}

function Unanswerable({ card, name }: { card: Question; name: string }) {
  return (
    <Frame testID="question-unanswerable">
      <Txt accessibilityRole="header" size={S["text-lg"]} weight="strong">
        {unanswerableTitle(name)}
      </Txt>
      {card.questions.map((item) => {
        const options = optionsLine(item);
        return (
          <View key={item.id} style={{ gap: S["space-1"] }}>
            <Txt size={S["text-base"]}>{itemTitle(item)}</Txt>
            {options !== null && (
              <Txt size={S["text-sm"]} color="text-muted">
                {options}
              </Txt>
            )}
          </View>
        );
      })}
      <Txt size={S["text-sm"]} color="text-muted">
        {W.nothingSent}
      </Txt>
    </Frame>
  );
}

function Pending({
  card,
  name,
  taskKey,
  connection,
  entryKey: key,
  stamp,
  onFieldFocus,
}: {
  card: Question;
  name: string;
  taskKey: string;
  connection: ConnectionState;
  entryKey: string;
  /** Where the card was shown: a press goes only to that gateway. */
  stamp: GatewayStamp;
  onFieldFocus?: ((row: FieldRow | null) => void) | undefined;
}) {
  const { send, redact, questions } = useRuntime();
  const { c } = useTheme();
  const items = card.questions;
  const several = items.length > 1;
  const instant = answersAtOnce(items);
  const entry = useSyncExternalStore(questions.subscribe, () => questions.get(key));
  const drafts = entry.choices;
  const readOnly = readsOnly(connection.status === "connected", connection.canAnswer);
  const busy = card.submitting || entry.sending || entry.waiting;
  // The gateway the card was shown for is connected and has said so: a press can go now.
  const reachable =
    connection.status === "connected" &&
    stamp.gatewayId !== null &&
    connection.gatewayId === stamp.gatewayId;
  const fields = useRef(new Map<string, FieldRow | null>());
  // A press from a card no longer in the chat does nothing.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** The attempt goes to core, bound to where the card was shown; its outcome is this entry's. */
  const dispatch = (attempt: QuestionAttempt) => {
    questions.update(key, (now) => ({ ...now, waiting: false, sending: true, refused: null }));
    const sent =
      attempt.kind === "dismiss"
        ? send({ type: "dismissQuestion", key: taskKey, questionId: card.id, stamp })
        : send({
            type: "answerQuestion",
            key: taskKey,
            questionId: card.id,
            answers: attempt.answers,
            stamp,
          });
    void sent.then(
      () => questions.update(key, (now) => ({ ...now, sending: false })),
      (error: unknown) =>
        questions.update(key, (now) => ({
          ...now,
          sending: false,
          refused: refusalWords(error, redact),
        })),
    );
  };
  /**
   * A press: what it sends is taken now, from the kept answer and not this render's copy, and
   * goes at once, or once the gateway the card was shown for is back. Nothing else is taken
   * while one waits or goes.
   */
  const go = (attempt: QuestionAttempt) => {
    const now = questions.get(key);
    if (!mounted.current || readOnly || card.submitting || now.sending || now.waiting) return;
    questions.update(key, (was) => ({ ...was, attempt, refused: null, waiting: !reachable }));
    if (reachable) dispatch(attempt);
  };
  // A press that waits goes once the gateway it was shown for is connected and says so; while
  // another is, this card is that gateway's and has an answer of its own.
  useEffect(() => {
    if (entry.waiting && entry.attempt && reachable && !card.submitting) dispatch(entry.attempt);
  });

  const answer = () =>
    go({ kind: "answer", answers: answersOf(items, questions.get(key).choices) });
  const dismiss = () => go({ kind: "dismiss" });
  const choose = (item: QuestionItem, index: number) => {
    const now = questions.get(key);
    if (!mounted.current || readOnly || card.submitting || now.sending || now.waiting) return;
    const choices = {
      ...now.choices,
      [item.id]: chooseOption(item, draftOf(now.choices, item.id), index),
    };
    // Another answer is put together: Try again is for what was pressed, not for this.
    questions.update(key, (was) => ({ ...was, choices, attempt: null, refused: null }));
    if (instant) go({ kind: "answer", answers: answersOf(items, choices) });
  };
  const type = (item: QuestionItem, own: string) => {
    const now = questions.get(key);
    if (card.submitting || now.sending || now.waiting) return;
    questions.update(key, (was) => ({
      ...was,
      choices: { ...was.choices, [item.id]: typedDraft(own) },
      attempt: null,
      refused: null,
    }));
  };
  // Why the last press didn't go, while the answer is still the one pressed.
  const failure = entry.attempt && !busy ? (entry.refused ?? card.error) : null;

  return (
    <Frame testID="question-card">
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: S["space-3"] }}>
        <Txt
          testID="question-title"
          accessibilityRole="header"
          size={S["text-lg"]}
          weight="strong"
          style={{ flex: 1, paddingTop: S["space-2"] }}
        >
          {pendingTitle(items, name)}
        </Txt>
        {!readOnly && (
          <Pressable
            testID="question-dismiss"
            accessibilityRole="button"
            accessibilityLabel={dismissName(name, several)}
            accessibilityState={{ disabled: busy }}
            hitSlop={(TOUCH.taskRow - TOUCH.roundButton) / 2}
            onPress={dismiss}
            style={({ pressed }) => ({
              width: TOUCH.roundButton,
              height: TOUCH.roundButton,
              borderRadius: TOUCH.roundButton / 2,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: pressed && !busy ? c["bg-selected"] : "transparent",
            })}
          >
            <CloseIcon color={c["text-muted"]} />
          </Pressable>
        )}
      </View>
      {items.map((item, number) => {
        const draft = draftOf(drafts, item.id);
        const typed = draft.own.trim() !== "";
        return (
          <View key={item.id} testID="question-item" style={{ gap: S["space-2"] }}>
            {several && (
              <Txt accessibilityRole="header" size={S["text-base"]} weight="strong">
                <Txt size={S["text-xs"]} color="text-muted">
                  {`${itemCount(number, items.length)}  `}
                </Txt>
                {itemTitle(item)}
              </Txt>
            )}
            {item.multiSelect && (
              <Txt testID="question-hint" size={S["text-md"]} color="text-muted">
                {W.chooseAll}
              </Txt>
            )}
            <View
              style={{ borderRadius: S["radius-md"], backgroundColor: c.bg, overflow: "hidden" }}
            >
              {item.options.map((option, index) => {
                const letter = LETTERS[index] ?? "";
                const chosen = draft.picked.includes(index);
                return (
                  <Pressable
                    key={option.index}
                    testID={`question-option-${letter}`}
                    accessibilityRole="button"
                    accessibilityLabel={optionSpoken(letter, option)}
                    accessibilityState={{ selected: chosen, disabled: busy || readOnly }}
                    onPress={() => choose(item, index)}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: S["space-3"],
                      minHeight: OPTION_ROW,
                      paddingVertical: S["space-2"],
                      paddingLeft: 10,
                      paddingRight: 14,
                      borderTopWidth: index > 0 ? 1 : 0,
                      borderTopColor: c.border,
                      backgroundColor:
                        pressed && !busy && !readOnly ? c["bg-hover"] : "transparent",
                    })}
                  >
                    <LetterTile letter={letter} chosen={chosen} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Txt size={S["text-base"]}>{option.label}</Txt>
                      {option.description ? (
                        <Txt testID="question-option-sub" size={S["text-md"]} color="text-muted">
                          {option.description}
                        </Txt>
                      ) : null}
                    </View>
                    <View style={{ opacity: chosen ? 1 : 0 }}>
                      <CheckIcon color={c.text} size={14} />
                    </View>
                  </Pressable>
                );
              })}
            </View>
            {item.allowsOther && !readOnly && (
              <View
                testID="question-own-row"
                ref={(row) => {
                  fields.current.set(item.id, row);
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  minHeight: OWN_FIELD,
                  borderRadius: OWN_FIELD / 2,
                  backgroundColor: c.bg,
                  paddingLeft: 14,
                  paddingRight: 4,
                }}
              >
                <TextInput
                  testID="question-own"
                  accessibilityLabel={ownAnswerName(several, number)}
                  placeholder={W.ownAnswer}
                  placeholderTextColor={c["text-muted"]}
                  value={draft.own}
                  editable={!busy}
                  onChangeText={(text) => type(item, text)}
                  onFocus={() => onFieldFocus?.(fields.current.get(item.id) ?? null)}
                  onBlur={() => onFieldFocus?.(null)}
                  returnKeyType={instant ? "send" : "done"}
                  onSubmitEditing={() => {
                    if (instant && typed) answer();
                  }}
                  style={{
                    flex: 1,
                    minHeight: TOUCH.roundButton,
                    paddingVertical: 10,
                    fontFamily: FONTS.regular,
                    fontSize: S["text-base"],
                    color: c.text,
                  }}
                />
                {instant && (
                  <Pressable
                    testID="question-send-own"
                    accessibilityRole="button"
                    accessibilityLabel={W.sendOwn}
                    accessibilityState={{ disabled: !typed || busy }}
                    disabled={!typed}
                    hitSlop={(TOUCH.taskRow - TOUCH.roundButton) / 2}
                    onPress={answer}
                    style={{
                      width: TOUCH.roundButton,
                      height: TOUCH.roundButton,
                      borderRadius: TOUCH.roundButton / 2,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: typed ? c["bg-inverse"] : c["bg-bubble"],
                    }}
                  >
                    <ArrowUpIcon color={typed ? c["text-inverse"] : c["text-muted"]} />
                  </Pressable>
                )}
              </View>
            )}
          </View>
        );
      })}
      {readOnly &&
        (canWrite(connection) ? (
          <Access connection={connection} need="answer" testID="question-access" />
        ) : (
          <Txt testID="question-read-only" size={S["text-sm"]} color="text-muted">
            {W.readOnly}
          </Txt>
        ))}
      {entry.waiting ? (
        <Txt testID="question-waiting" size={S["text-sm"]} color="text-muted">
          {OUTBOX_WORDS.reconnect}
        </Txt>
      ) : (
        instant &&
        busy && (
          <Txt testID="question-sending" size={S["text-sm"]} color="text-muted">
            {sendWords(true, false)}
          </Txt>
        )
      )}
      {failure !== null && (
        <View
          testID="question-error"
          accessibilityRole="alert"
          style={{
            backgroundColor: c["danger-soft"],
            borderRadius: S["radius-md"],
            padding: S["space-3"],
            gap: S["space-2"],
          }}
        >
          <Txt size={S["text-sm"]}>
            <Txt size={S["text-sm"]} weight="strong">
              {W.couldNotSend}
            </Txt>
            {` ${redact(failure)}`}
          </Txt>
          {!readOnly && (
            <Button
              label={CONVERSATION_WORDS.tryAgain}
              onPress={() => {
                const attempt = questions.get(key).attempt;
                if (attempt) go(attempt);
              }}
              testID="question-try-again"
            />
          )}
        </View>
      )}
      {!instant && !readOnly && (
        <View style={{ gap: S["space-2"] }}>
          <Button
            label={sendWords(busy, several)}
            variant="primary"
            large
            disabled={!readyToSend(items, drafts)}
            busy={busy}
            onPress={answer}
            testID="question-send"
          />
          <Txt
            testID="question-progress"
            size={S["text-sm"]}
            color="text-muted"
            style={{ textAlign: "center" }}
          >
            {progressWords(items, drafts)}
          </Txt>
        </View>
      )}
    </Frame>
  );
}

// A bot's question in a task's chat (conversation.md section 13): the desktop's card at touch
// size. Pending, it has the question, Dismiss, the options lettered A to D with their grey second
// lines, and "Type your own answer"; one question with one answer is answered by tapping an
// option or sending a typed answer, and several answers or several questions by "Send answer"
// or "Send answers" at the foot, with how far the answers are. A choice shows at once and stays
// while the answer goes. If the gateway refuses it or the connection is lost, the card says so
// in the gateway's words and offers Try again, which sends the same answer or dismissal once
// more; core sends nothing while one is on its way, and nothing for a question no longer open.
// Settled, it folds to each title and what was answered, or how it ended, which VoiceOver reads
// as one sentence. A record this app can't answer is shown readable. On a connection that can't
// answer, the card shows in full without its controls, with the way to get access: the line at
// the foot of the chat, or, while the connection writes, the same line here. Every word the
// gateway sent is scrubbed of this host's credentials.

import type { ConnectionState, QuestionCard as Question, QuestionItem, Run } from "@clawtrate/core";
import { useState, type ReactNode } from "react";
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
  type Drafts,
} from "../../../../packages/ui/src/cards/question-draft.ts";
import { CONVERSATION_WORDS } from "../presentation/conversation-words.ts";
import {
  optionSpoken,
  redactCard,
  settledLines,
  settledSpoken,
} from "../presentation/questions.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { Access } from "./Access.tsx";
import { ArrowUpIcon, CheckIcon, CloseIcon } from "./icons.tsx";
import { Button, Txt } from "./ui.tsx";

/** Option rows and the own-answer field at touch size (section 13, Phone). */
const OPTION_ROW = 52;
const OWN_FIELD = 48;

export function QuestionCard({
  card,
  botName,
  taskKey,
  connection,
  run,
}: {
  card: Question;
  botName: string;
  taskKey: string;
  connection: ConnectionState;
  /** The run that asked, for how a closed card says it ended. */
  run: Pick<Run, "state"> | undefined;
}) {
  const { redact } = useRuntime();
  const shown = redactCard(card, redact);
  const name = redact(botName);
  if (shown.status !== "pending") return <Folded card={shown} run={run} />;
  if (!shown.ordinary) return <Unanswerable card={shown} name={name} />;
  return <Pending card={shown} name={name} taskKey={taskKey} connection={connection} />;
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

function Folded({ card, run }: { card: Question; run: Pick<Run, "state"> | undefined }) {
  const { c } = useTheme();
  const lines = settledLines(card, run);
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
}: {
  card: Question;
  name: string;
  taskKey: string;
  connection: ConnectionState;
}) {
  const { send } = useRuntime();
  const { c } = useTheme();
  const items = card.questions;
  const several = items.length > 1;
  const instant = answersAtOnce(items);
  const [drafts, setDrafts] = useState<Drafts>({});
  // What the last press sent, which Try again sends once more.
  const [tried, setTried] = useState<"answer" | "dismiss" | null>(null);
  const readOnly = readsOnly(connection.status === "connected", connection.canAnswer);
  const busy = card.submitting;

  const answer = (next: Drafts = drafts) => {
    if (busy || readOnly) return;
    setTried("answer");
    void send({
      type: "answerQuestion",
      key: taskKey,
      questionId: card.id,
      answers: answersOf(items, next),
    }).catch(() => {});
  };
  const dismiss = () => {
    if (busy || readOnly) return;
    setTried("dismiss");
    void send({ type: "dismissQuestion", key: taskKey, questionId: card.id }).catch(() => {});
  };
  const choose = (item: QuestionItem, index: number) => {
    if (busy || readOnly) return;
    const next = { ...drafts, [item.id]: chooseOption(item, draftOf(drafts, item.id), index) };
    setDrafts(next);
    if (instant) answer(next);
  };
  const type = (item: QuestionItem, own: string) => {
    if (busy) return;
    setDrafts((current) => ({ ...current, [item.id]: typedDraft(own) }));
  };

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
                    onPress={() => answer()}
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
      {instant && busy && (
        <Txt testID="question-sending" size={S["text-sm"]} color="text-muted">
          {sendWords(true, false)}
        </Txt>
      )}
      {card.error !== null && !busy && (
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
            {` ${card.error}`}
          </Txt>
          {tried !== null && !readOnly && (
            <Button
              label={CONVERSATION_WORDS.tryAgain}
              onPress={() => (tried === "dismiss" ? dismiss() : answer())}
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
            onPress={() => answer()}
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

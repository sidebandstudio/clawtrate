// A bot's question in a task's chat (conversation.md section 13): the desktop's card at touch
// size. Pending, it has the question, Dismiss, the options lettered from A with their grey second
// lines, and "Type your own answer"; one question with one answer is answered by tapping an
// option or sending a typed answer, and several answers or several questions by "Send answer"
// or "Send answers" at the foot, with how far the answers are. A choice shows at once and stays
// while the answer goes. What is chosen and typed, and the last press, are kept outside the card
// (`question-drafts.ts`), for the gateway the chat shows, as its draft is (`Drafts.place`), so
// leaving the chat loses nothing. A press goes by the composer's rule, as Send does: only to the
// gateway the chat was opened on (`opened`, its `stamp`), once its list came from it (`sendWait`).
// Until then, and while offline, since core holds no answer as its outbox holds a message, it
// waits and says why in the composer's own words, the field still open, and goes as it was
// pressed once it may; a change meanwhile, or leaving the chat, sends nothing. It never goes to another
// gateway. If the gateway refuses it or the connection is lost, the card says so in the gateway's
// words and offers Try again, which sends exactly what was pressed once more; core reads the
// gateway's list first when the last reply was lost, so nothing is answered twice. Settled, it folds to each title and what was
// answered, or how it ended, which VoiceOver reads as one sentence. A record this app can't answer
// is shown readable. On a connection that can't answer, the card shows in full without its
// controls, with the way to get access: the line at the foot of the chat, or, while the
// connection writes, the same line here. Every word the gateway sent is scrubbed of this host's
// credentials, after an answer is matched to its option.

import {
  isTerminal,
  lateQuestionAsked,
  lateQuestionLine,
  questionKind,
  trimTyped,
  type BridgeCommand,
  type ConnectionState,
  type GatewayStamp,
  type LateQuestion,
  type QuestionCard as Question,
  type QuestionItem,
  type Run,
} from "@clawtrate/core";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useSyncExternalStore, type ComponentRef, type ReactNode } from "react";
import { Pressable, TextInput, useWindowDimensions, View } from "react-native";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { runOver, secretOver } from "../../../../packages/ui/src/cards/placement.ts";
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
  progressWords,
  QUESTION_WORDS as W,
  readsOnly,
  readyToSend,
  sendWords,
  typedDraft,
  unanswerableTitle,
  wordsShown,
} from "../../../../packages/ui/src/cards/question-draft.ts";
import {
  COMPOSER_WORDS,
  refusalWords,
  waitWords,
  type SendWait,
} from "../presentation/composer.ts";
import { CONVERSATION_WORDS } from "../presentation/conversation-words.ts";
import {
  ASKED_WORDS,
  optionSpoken,
  redactCard,
  settledLines,
  settledSpoken,
  type AskedRow,
} from "../presentation/questions.ts";
import { questionKey, type QuestionAttempt, type QuestionDrafts } from "../question-drafts.ts";
import { useRuntime } from "../runtime.ts";
import { accessibilitySize, FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { Access } from "./Access.tsx";
import { ArrowUpIcon, CheckIcon, CloseIcon } from "./icons.tsx";
import { QuestionText } from "./Markdown.tsx";
import { Button, RoundButton, Txt, useSpoken } from "./ui.tsx";

/** Option rows and the own-answer field at touch size (section 13, Phone). */
const OPTION_ROW = 52;
const OWN_FIELD = 48;

/** The own-answer field's row, which the chat keeps above the keyboard while it has the focus. */
export type FieldRow = Pick<ComponentRef<typeof View>, "measureInWindow">;

type CardProps = {
  botName: string;
  taskKey: string;
  connection: ConnectionState;
  /** The gateway the chat was opened on (`useOpenedOn`), the composer's: the one a press goes to. */
  opened: GatewayStamp;
  /** Why a press waits, or null when it goes: the composer's `sendWait`. */
  wait: SendWait | null;
  onOwn?: (() => void) | undefined;
  messageOnly?: boolean;
  onFieldFocus?: ((row: FieldRow | null) => void) | undefined;
  /**
   * Someone else's chat, or a device nobody marked (`chatHere`): read, with nothing to press and no
   * field. The line in the message box's place says why.
   */
  othersChat?: boolean;
};

export function QuestionCard({
  card,
  botName,
  opened,
  run,
  chatRuns = false,
  ...props
}: CardProps & {
  card: Question;
  /** The run that asked, for how a closed card says it ended. */
  run: Pick<Run, "state" | "outcomeKnown"> | undefined;
  /** A run goes in the chat now: a new message waits for it. */
  chatRuns?: boolean;
}) {
  const { redact, drafts, questions } = useRuntime();
  // Its answer so far is kept where the composer keeps the chat's draft: for the gateway shown.
  const place = drafts.place(props.connection, props.taskKey).key;
  const key = questionKey(place, card.id);
  const settled = card.status !== "pending";
  const over = !settled && secretOver(card, run);
  // An expired or unconfirmed question may still become a late card with this draft.
  useEffect(() => {
    if (
      over ||
      card.delivery === "not-given" ||
      (settled && card.status !== "expired" && card.status !== "closed")
    )
      questions.clear(key);
  }, [over, settled, card.status, card.delivery, key, questions]);
  const name = redact(botName);
  if (settled) return <Folded card={card} run={run} />;
  const shown = redactCard(card, redact);
  if (!shown.ordinary) return <Unanswerable card={shown} name={name} />;
  return (
    <Pending
      {...props}
      items={shown.questions}
      name={name}
      entryKey={key}
      stamp={opened}
      source={{
        ...{ kind: "live", card: shown, over, place },
        runs: !!run && !isTerminal(run.state),
        ended: !over && runOver(card, run) ? { chatRuns } : null,
      }}
    />
  );
}

function carryLateDraft(store: QuestionDrafts, place: string, key: string, card: LateQuestion) {
  if (Object.keys(store.get(key).choices).length !== 0) return;
  const from = card.gatewayIds
    .map((id) => questionKey(place, id))
    .find((id) => Object.keys(store.get(id).choices).length !== 0);
  if (from === undefined) return;
  const earlier = store.get(from).choices;
  const choices = Object.fromEntries(
    card.questions.flatMap((item, index) => {
      const draft = draftOf(earlier, item.id);
      // A late card accepts one option or typed text per question.
      const picked =
        draft.picked.length === 1 && draft.picked[0]! < item.options.length ? draft.picked : [];
      return draft.own || picked.length
        ? [[String(index), { own: draft.own, picked }] as const]
        : [];
    }),
  );
  // An attempt to resolve the live question can never become a message by itself.
  store.update(key, (entry) => ({ ...entry, choices }));
  store.clear(from);
}

export function LateQuestionCard({
  card,
  sessionId,
  botName,
  opened,
  ...props
}: CardProps & { card: LateQuestion; sessionId: string | null }) {
  const { redact, drafts, questions } = useRuntime();
  const large = accessibilitySize(useWindowDimensions().fontScale);
  const place = drafts.place(props.connection, props.taskKey).key;
  const key = questionKey(place, JSON.stringify([sessionId, card.id]));
  const name = redact(botName);
  const settled = card.state === "closed";
  useEffect(() => {
    // An outgoing message folds the card while it sends. The bounded draft can still be used
    // if that message never arrives and the card opens again.
    if (!settled && sessionId !== null) carryLateDraft(questions, place, key, card);
  }, [settled, sessionId, key, place, card, questions]);
  if (settled) {
    const { who, question } = lateQuestionAsked(card, name);
    const words = wordsShown(redact(question));
    return (
      <RequestFrame testID="late-question-folded" folded label={`${who} · ${words}`}>
        <Txt numberOfLines={large ? undefined : 1} size={S["text-md"]} color="text-muted">
          <Txt size={S["text-md"]} weight="medium">
            {who}
          </Txt>
          {` · ${words}`}
        </Txt>
      </RequestFrame>
    );
  }

  // Use each question's place in the call for drafts and for the order of the answers.
  const items: QuestionItem[] = card.questions.map(({ question, options }, index) => ({
    id: String(index),
    header: "",
    question: redact(question),
    options: options.map((label, index) => ({
      index,
      label: redact(label),
      description: null,
      value: null,
    })),
    optionsOmitted: 0,
    multiSelect: false,
    allowsOther: true,
  }));
  return (
    <Pending
      {...props}
      items={items}
      name={name}
      entryKey={key}
      stamp={opened}
      source={{ kind: "late", card, sessionId }}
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
  const question = wordsShown(redact(row.question));
  const writes = canOperate(connection);
  return (
    <RequestFrame testID="question-asked">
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
    </RequestFrame>
  );
}

export function RequestFrame({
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
    <RequestFrame testID="question-folded" folded label={settledSpoken(lines)}>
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
    </RequestFrame>
  );
}

function Unanswerable({ card, name }: { card: Question; name: string }) {
  return (
    <RequestFrame testID="question-unanswerable">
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
    </RequestFrame>
  );
}

function Pending({
  source,
  items,
  name,
  taskKey,
  connection,
  entryKey: key,
  stamp,
  wait: sends,
  onOwn,
  messageOnly = false,
  onFieldFocus,
  othersChat = false,
}: {
  source:
    /** `runs`: the run that asked still goes, so its answer is for that run alone. */
    | {
        kind: "live";
        card: Question;
        over: boolean;
        runs: boolean;
        ended: { chatRuns: boolean } | null;
        place: string;
      }
    | { kind: "late"; card: LateQuestion; sessionId: string | null };
  items: QuestionItem[];
  name: string;
  taskKey: string;
  connection: ConnectionState;
  entryKey: string;
  /** The gateway the chat was opened on: a press goes only there. */
  stamp: GatewayStamp;
  wait: SendWait | null;
  onOwn?: (() => void) | undefined;
  messageOnly?: boolean;
  onFieldFocus?: ((row: FieldRow | null) => void) | undefined;
  othersChat?: boolean;
}) {
  const { send, redact, questions, drafts: box, attached } = useRuntime();
  const { c } = useTheme();
  const stack = accessibilitySize(useWindowDimensions().fontScale);
  const live = source.kind === "live" ? source.card : null;
  const over = source.kind === "live" && source.over;
  const late = source.kind === "late" ? source.card : null;
  const plain = live !== null && asksApproval(live);
  const submitting = live?.submitting === true;
  const skip = late !== null || questionKind(items[0]?.id) === "needs";
  const several = items.length > 1;
  const ended = source.kind === "live" ? source.ended : null;
  const instant = !ended && answersAtOnce(items);
  const entry = useSyncExternalStore(questions.subscribe, () => questions.get(key));
  // The helper's own chat types its answer in the composer. Both fields edit that one draft.
  const place = source.kind === "live" && connection.engine ? source.place : null;
  const typedHere = () => {
    if (!place) return "";
    const id = box.questionId(place);
    if ((id && id !== live?.id) || box.chip(place) || box.taskKeys(place).length) return null;
    return id ? box.get(place) : "";
  };
  const ownText = useSyncExternalStore(box.subscribe, typedHere);
  const changed = (attempt: QuestionAttempt) => {
    if (!place || attempt.kind !== "answer") return false;
    const words = attempt.answers[items[0]!.id]?.[0];
    return typeof words === "string" && words !== trimTyped(typedHere() ?? "");
  };
  const files = useSyncExternalStore(
    place ? attached.subscribe : box.subscribe,
    () => !!place && attached.get(place).length > 0,
  );
  const typeInChat = ownText === null || files;
  const choicesFor = (text: string | null) =>
    !onOwn && text ? { [items[0]!.id]: typedDraft(text) } : questions.get(key).choices;
  const drafts = choicesFor(ownText);
  const defaulted = late?.state === "went-default";
  const readOnly =
    defaulted ||
    othersChat ||
    (source.kind === "late"
      ? !canOperate(connection) || source.sessionId === null
      : readsOnly(connection.status === "connected", connection.canAnswer));
  const busy = submitting || entry.sending || entry.sent;
  const line = defaulted
    ? `No answer in time. ${name} went with ${items[0]!.options[0]!.label}.`
    : late
      ? lateQuestionLine(late, name)
      : over
        ? W.asksAgain(name, live?.delivery === "not-given")
        : live?.delivery === "not-given"
          ? W.notGiven(name)
          : ended
            ? W.runOver(ended.chatRuns)
            : null;
  // Send's wait (`sendWait`), and offline too: Send goes to core's outbox then, which holds a
  // message until the connection is back, but core holds no answer.
  const wait = sends ?? (connection.status === "connected" ? null : "waiting");
  const fields = useRef(new Map<string, FieldRow | null>());
  // A press from a card no longer in the chat does nothing, and one made here that waits, for
  // whichever gateway's card, goes nothing once the chat is left.
  const mounted = useRef(true);
  const pressed = useRef(new Set<string>());
  useEffect(() => {
    mounted.current = true;
    const made = pressed.current;
    return () => {
      mounted.current = false;
      for (const each of made)
        questions.update(each, (was) => (was.waiting ? { ...was, waiting: false } : was));
    };
  }, [questions]);

  /** The attempt goes to core, bound to where the card was shown; its outcome is this entry's. */
  const dispatch = (attempt: QuestionAttempt) => {
    if (over && attempt.kind === "answer") return;
    const target = { key: taskKey, stamp };
    let command: BridgeCommand;
    if (attempt.kind === "late") {
      if (source.kind !== "late" || source.sessionId === null) return;
      command = {
        ...target,
        type: "answerLateQuestion",
        sessionId: source.sessionId,
        runId: source.card.runId,
        toolCallId: source.card.toolCallId,
        choice: attempt.choice,
      };
    } else {
      if (!live) return;
      const question = { ...target, questionId: live.id };
      command =
        attempt.kind === "dismiss"
          ? { ...question, type: "dismissQuestion", ...(skip ? { skip: true } : {}) }
          : {
              ...question,
              type: "answerQuestion",
              answers: attempt.answers,
              ...(source.kind === "live" && source.runs && { liveOnly: true as const }),
            };
    }
    questions.update(key, (now) => ({ ...now, waiting: false, sending: true, refused: null }));
    void send(command).then(
      () => {
        if (
          place &&
          live &&
          box.questionId(place) === live.id &&
          (attempt.kind === "answer"
            ? attempt.answers[items[0]!.id]?.[0] === trimTyped(box.get(place))
            : !onOwn)
        )
          box.set(place, "");
        questions.update(key, (now) => ({ ...now, sending: false, sent: live !== null }));
        if (attempt.kind === "answer" || (attempt.kind === "late" && attempt.choice !== "skip"))
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      },
      (error: unknown) =>
        questions.update(key, (now) => ({
          ...now,
          sending: false,
          refused: refusalWords(error, redact),
        })),
    );
  };
  /**
   * A press: what it sends is taken now, from the kept answer and not this render's copy. It goes
   * at once when Send would, or else waits (`wait`); a later press takes its place. Nothing else
   * is taken while one goes.
   */
  const go = (attempt: QuestionAttempt) => {
    const now = questions.get(key);
    if (!mounted.current || readOnly || submitting || now.sending || now.sent) return;
    questions.update(key, (was) => ({ ...was, attempt, refused: null, waiting: wait !== null }));
    pressed.current.add(key);
    if (wait === null) dispatch(attempt);
  };
  // A press that waited goes, as it was pressed, once Send would. On another gateway's card the
  // entry is that gateway's, and has no press of this one. A card that only reads sends nothing,
  // and the press no longer waits.
  useEffect(() => {
    const now = questions.get(key);
    if (now.attempt && !now.sending && changed(now.attempt)) {
      questions.update(key, (was) => ({ ...was, attempt: null, refused: null, waiting: false }));
      return;
    }
    if (!now.waiting) return;
    if (readOnly) questions.update(key, (was) => ({ ...was, waiting: false }));
    else if (now.attempt && wait === null && !submitting) dispatch(now.attempt);
  });

  const answer = (picked?: typeof drafts) => {
    const choices = picked ?? choicesFor(typedHere());
    if (!readyToSend(items, choices)) return;
    const answers = answersOf(items, choices);
    if (late) {
      go({
        kind: "late",
        choice: {
          answers: items.map((item) => {
            const given = answers[item.id]![0]!;
            return typeof given === "string" ? { text: given } : given;
          }),
        },
      });
    } else go({ kind: "answer", answers });
  };
  const dismiss = () => go(late ? { kind: "late", choice: "skip" } : { kind: "dismiss" });
  const choose = (item: QuestionItem, index: number) => {
    const now = questions.get(key);
    if (!mounted.current || readOnly || submitting || now.sending || now.sent) return;
    const choices = {
      ...now.choices,
      [item.id]: chooseOption(item, draftOf(now.choices, item.id), index),
    };
    // Another answer is put together: Try again, or a press that waits, is for what was
    // pressed, not for this.
    questions.update(key, (was) => ({
      ...was,
      choices,
      attempt: null,
      refused: null,
      waiting: false,
    }));
    // Words typed on this card would still be what Send sends (`choicesFor`).
    if (place && !instant && !onOwn && typedHere()) box.set(place, "");
    if (instant) answer(choices);
  };
  const type = (item: QuestionItem, own: string) => {
    const now = questions.get(key);
    if (!mounted.current || readOnly || submitting || now.sending || typeInChat) return;
    if (place && live) {
      const id = box.questionId(place);
      if (id && id !== live.id) return;
      const aside = [box.aside(place), id ? "" : box.get(place)].filter(Boolean).join("\n");
      box.set(place, own, undefined, undefined, {
        answer: live.id,
        aside,
        ...(item.secret && { secret: true }),
      });
    }
    questions.update(key, (was) => ({
      ...was,
      choices: place ? {} : { ...was.choices, [item.id]: typedDraft(own) },
      keepOwn: !place && !!connection.engine && !!live && !items.some((each) => each.secret),
      attempt: null,
      refused: null,
      waiting: false,
    }));
  };
  // Why the last press didn't go, while the answer is still the one pressed: scrubbed already,
  // the card's by `redactCard`, a refusal by `refusalWords`.
  const failure =
    entry.attempt && !busy && !entry.waiting ? (entry.refused ?? live?.error ?? null) : null;
  useSpoken(failure !== null && (late ? failure : `${W.couldNotSend} ${failure}`));

  return (
    <RequestFrame testID={late ? "late-question-card" : "question-card"}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: S["space-3"] }}>
        <Txt
          testID="question-title"
          accessibilityRole="header"
          lineBreakStrategyIOS="push-out"
          size={S["text-lg"]}
          weight="strong"
          style={{ flex: 1 }}
        >
          {several && !late ? (
            pendingTitle(items, name)
          ) : (
            <QuestionText
              text={late ? itemTitle(items[0]!) : pendingTitle(items, name)}
              size={S["text-lg"]}
              plain={plain}
            />
          )}
        </Txt>
        {!readOnly && (
          <RoundButton
            testID="question-dismiss"
            label={
              skip ? `Skip ${name}'s question${several ? "s" : ""}` : dismissName(name, several)
            }
            disabled={busy}
            small
            fill="button-fill"
            onPress={() => dismiss()}
          >
            <CloseIcon color={c["text-muted"]} size={14} />
          </RoundButton>
        )}
      </View>
      {line !== null && (
        <Txt
          testID={late ? "late-question-line" : "question-note"}
          size={S["text-sm"]}
          color="text-muted"
        >
          {redact(line)}
        </Txt>
      )}
      {(over ? [] : items).map((item, number) => {
        const draft = draftOf(drafts, item.id);
        const typed = draft.own.trim() !== "";
        return (
          <View key={item.id} testID="question-item" style={{ gap: S["space-2"] }}>
            {several && (!late || number > 0) && (
              <Txt accessibilityRole="header" size={S["text-base"]} weight="strong">
                {!late && (
                  <Txt size={S["text-xs"]} color="text-muted">
                    {`${itemCount(number, items.length)}  `}
                  </Txt>
                )}
                <QuestionText text={itemTitle(item)} size={S["text-base"]} plain={plain} />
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
                // Agents offer more than four: a Claude Code question adds Decline, Codex's Skip.
                const letter = String.fromCharCode(65 + index);
                const chosen = draft.picked.includes(index);
                return (
                  <Pressable
                    // Drawn anew: iOS keeps the width of the words from the large sizes.
                    key={`${option.index} ${stack}`}
                    testID={`question-option-${letter}`}
                    accessibilityRole="button"
                    accessibilityLabel={optionSpoken(letter, option)}
                    accessibilityState={{ selected: chosen, disabled: busy || readOnly }}
                    disabled={busy || readOnly}
                    onPress={() => choose(item, index)}
                    style={({ pressed }) => ({
                      flexDirection: stack ? "column" : "row",
                      alignItems: stack ? "flex-start" : "center",
                      gap: stack ? S["space-1"] : S["space-3"],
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
                    <View style={stack ? { alignSelf: "stretch" } : { flex: 1, minWidth: 0 }}>
                      <Txt size={S["text-base"]}>{option.label}</Txt>
                      {option.description ? (
                        <Txt testID="question-option-sub" size={S["text-md"]} color="text-muted">
                          {option.description}
                        </Txt>
                      ) : null}
                    </View>
                    <View
                      style={{
                        opacity: chosen ? 1 : 0,
                        ...(stack && { position: "absolute", top: S["space-3"], right: 14 }),
                      }}
                    >
                      <CheckIcon color={c.text} size={14} />
                    </View>
                  </Pressable>
                );
              })}
            </View>
            {item.allowsOther && !readOnly && onOwn && (
              <Button
                testID="question-own"
                label="Own answer"
                style={{ minHeight: TOUCH.taskRow }}
                disabled={busy || messageOnly}
                onPress={onOwn}
              />
            )}
            {item.allowsOther && !readOnly && !onOwn && typeInChat && (
              <Txt color="text-muted" size={S["text-sm"]}>
                Open {name}'s chat to type your own answer.
              </Txt>
            )}
            {item.allowsOther && !readOnly && !onOwn && !typeInChat && (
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
        !defaulted &&
        !othersChat &&
        (!late && canOperate(connection) ? (
          <Access connection={connection} need="answer" testID="question-access" />
        ) : (
          <Txt testID="question-read-only" size={S["text-sm"]} color="text-muted">
            {W.readOnly}
          </Txt>
        ))}
      {entry.waiting && wait !== null ? (
        <View testID="question-waits" style={{ gap: S["space-2"] }}>
          <Txt size={S["text-sm"]} color="text-muted">
            {waitWords(wait, connection)}
          </Txt>
          {wait === "naming" && (
            <Button
              testID="question-retry"
              label={COMPOSER_WORDS.retry}
              onPress={() => void send({ type: "retry" }).catch(() => {})}
            />
          )}
        </View>
      ) : (
        !late &&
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
            {!late && <Txt size={S["text-sm"]} weight="strong">{`${W.couldNotSend} `}</Txt>}
            {failure}
          </Txt>
          {!late && !readOnly && (
            <Button
              label={CONVERSATION_WORDS.tryAgain}
              onPress={() => {
                const attempt = questions.get(key).attempt;
                if (attempt && !changed(attempt)) go(attempt);
              }}
              testID="question-try-again"
            />
          )}
        </View>
      )}
      {!instant && !readOnly && !over && (
        <View style={{ gap: S["space-2"] }}>
          <Button
            label={late && !busy ? "Send" : ended && !busy ? W.sendNew : sendWords(busy, several)}
            variant="primary"
            large
            disabled={!readyToSend(items, drafts)}
            busy={busy}
            onPress={() => answer()}
            testID="question-send"
          />
          {!late && (
            <Txt
              testID="question-progress"
              size={S["text-sm"]}
              color="text-muted"
              style={{ textAlign: "center" }}
            >
              {progressWords(items, drafts)}
            </Txt>
          )}
        </View>
      )}
    </RequestFrame>
  );
}

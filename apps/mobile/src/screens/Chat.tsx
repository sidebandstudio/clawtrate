// A task's chat (visual-language.md, sections 8 and 12; conversation.md,
// section 18). The bot's face and floating controls stay above the transcript.
// The status strip sits above the transcript, in its own space. A task opens
// at its end, its name kept in the header under the bot's. The
// stamps, your messages and the bot's as bubbles, the files you sent under your
// message (a picture is read once it is on screen), the bot's markdown, the files
// it handed over under the message that carried them (Save, F-115), and
// the run's activity line and the cards it opens in place follow, with your messages core holds until history has them and
// how a run you stopped ended (presentation/outbox.ts), a waiting one's buttons
// acting where the chat was opened (`useShelf`). Jump to latest takes a
// reader who is not at the end there. At the foot, above the keyboard, is the
// composer where the connection writes, and until then the read-only
// explanation with its request for access (`Access`). Nothing shown
// carries a credential the gateway sent back. When the chat changes width
// (iPhone Duo folding, unfolding or turning), the reader stays at the same
// message (presentation/reading-place.ts). A task whose reload or live updates failed says
// which, with Try again: above what was loaded, or in the status strip after a drop
// (`failureInChat`), one place at a time. Pressed, it says "Retrying…" there until
// the task settles. The note coming or going keeps the reader at the same message.
// A bot's questions are cards among the rows (presentation/questions.ts); opening a
// task that waits for an answer brings its card into view once, unless the reader
// moved first, and a question that comes while the chat is open moves nothing. A
// card's own field that has the focus is kept above the keyboard.
// Touching and holding a message offers its actions, its reactions show under it, and
// a reply names what it answers (`MessageActions`). The message being replied to lives
// while the chat is open on that task and gateway; sending, Clear or leaving drops it.
// A bot's message to another bot is its Messaged card among the action cards, and one from
// another bot its "Message from" card (`MessagedCard`); "Open in <bot>" goes to that task, and
// opening it there brings its card into view, open. A chat covered by the one it opened marks
// nothing read until it shows again.

import {
  actionWords,
  botMainConversationKey,
  callFromStep,
  GATEWAY_CUT_NOTE,
  gatewayStamp,
  LIVE_UPDATES_NOT_STARTED,
  makeBotMainChat,
  type ActionCall,
  type Bot,
  type ClawtrateState,
  type GatewayStamp,
  type ReadingContext,
  type ReplyQuote as SentQuote,
  type Step,
  type Task,
} from "@clawtrate/core";
import { runningTurn } from "@clawtrate/engine-client";
import { CUT_WORDS } from "../../../../packages/ui/src/message-words.ts";
import { MESSAGE_ACTION_WORDS } from "../presentation/message-actions.ts";
import {
  CONVERSATION_WORDS as W,
  emptyBody,
  opensAtLatest,
} from "../presentation/conversation-words.ts";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  finishesReturn,
  keptPlace,
  offsetFor,
  nextReturning,
  returnOffset,
  revealOffset,
  type ReadingPlace,
  type Returning,
  type RowBox,
} from "../presentation/reading-place.ts";
import {
  AccessibilityInfo,
  Alert,
  Animated,
  findNodeHandle,
  Keyboard,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { ScreenFrame } from "../components/ScreenFrame.tsx";
import { canWrite } from "../../../../packages/ui/src/access.ts";
import { readView, viewKeys, writeView } from "../../../../packages/ui/src/actions/view-state.ts";
import {
  askWords,
  JOB_ROW,
  notAskedWords,
  type SetupAsk,
} from "../../../../packages/ui/src/bots/setup-ask.ts";
import { BotFiles } from "../components/BotFiles.tsx";
import { ApprovalCard } from "../components/ApprovalCard.tsx";
import { Composer, type ComposerNotice } from "../components/Composer.tsx";
import { useKeyboardHeight, useOutside } from "../components/ComposerMenu.tsx";
import { KeyboardPadding } from "../components/KeyboardPadding.tsx";
import { useReduceMotion } from "../components/motion.ts";
import { ChatHeader } from "../components/ChatHeader.tsx";
import { ChatBackdrop } from "../components/ChatBackdrop.tsx";
import {
  chatReadingTop,
  compactChatHeader,
  JUMP_BOTTOM,
  jumpShortfall,
} from "../presentation/chat-header-layout.ts";
import { Outgoing } from "../components/Outgoing.tsx";
import { useShelf, type Shelf } from "../components/Shelf.ts";
import { EngineLine } from "../components/EngineLine.tsx";
import { BotLine } from "../components/BotLine.tsx";
import { SystemLine } from "../components/SystemLine.tsx";
import { DraftCard } from "../components/DraftCard.tsx";
import { MessagedCard, type OpenTarget } from "../components/MessagedCard.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { sentThreadLinks } from "../markdown.ts";
import { ThreadLinksContext } from "../thread-links.ts";
import { createFileLinks, FileLinksContext } from "../file-links.ts";
import {
  HeldMessage,
  OutboxQuote,
  ReplyBar,
  QuestionQuote,
  ReplyQuote,
  SentText,
  useMessageActions,
  type MessageEnv,
} from "../components/MessageActions.tsx";
import { SentFiles } from "../components/SentFiles.tsx";
import { Access } from "../components/Access.tsx";
import {
  ActionCard,
  useActionCards,
  type ActionCards,
  type Column,
} from "../components/ActionCard.tsx";
import {
  AskedLine,
  LateQuestionCard,
  QuestionCard,
  type FieldRow,
} from "../components/QuestionCard.tsx";
import { StatusStrip, useTaskRetry } from "../components/Strip.tsx";
import { chatBarActions, type Sidebar } from "../presentation/vertical-bar.ts";
import { useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { HEADER_FONT_SCALE_LIMIT } from "../components/Top.tsx";
import {
  chatMenuRows,
  otherTaskCount,
  type MenuActions,
  type ChatMenuChoice,
} from "../presentation/chat-menu.ts";
import { TASK_ACTION_WORDS } from "../presentation/task-actions.ts";
import { StatusLine, useRunAnnouncement } from "../components/StatusLine.tsx";
import { RunRecord, StopNote, TurnError, type EndingEnv } from "../components/RunEnd.tsx";
import { RunActivity } from "../components/RunActivity.tsx";
import { ThoughtLine } from "../components/ThoughtLine.tsx";
import { Button, EmptyPane, Txt } from "../components/ui.tsx";
import { useGatewayRead, useOpenedOn } from "../gateway-read.ts";
import { generationOf } from "../host/secrets.ts";
import { redactCall, scrubAction } from "../presentation/action-details.ts";
import {
  createMessagedCards,
  createSameView,
  messagedKey,
  messagedView,
  receivedView,
  routineView,
  type MessagedEnv,
  type MessagedView,
} from "../presentation/messaged.ts";
import { elsewhere, refusalWords, sendWait } from "../presentation/composer.ts";
import { draftParts } from "../presentation/draft-card.ts";
import { createDrawn, createKept, createLast } from "../presentation/kept.ts";
import {
  BackLayer,
  SwipeBack,
  type BackReveal,
  type SwipeBackProps,
} from "../components/SwipeBack.tsx";
import { changesHere, modelChanges } from "../presentation/task-model.ts";
import type { Attachment } from "../task-files.ts";
import { TaskInfo } from "./TaskInfo.tsx";
import { useRuntime } from "../runtime.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { canLoadHere } from "../presentation/bot-files.ts";
import { rowsOnScreen } from "../presentation/sent-files.ts";
import {
  failureInChat,
  refreshNoteShown,
  refreshNoteWords,
  type SyncPhase,
} from "../presentation/strip.ts";
import type { ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { liveFlags } from "../../../../packages/ui/src/live-flags.ts";
import { engineMachine } from "../../../../packages/ui/src/format.ts";
import { replyCount } from "../presentation/reply-thread.ts";
import {
  chatFaceEnding,
  chatFaceState,
  chatReplyIdentity,
  chatRows,
  runningWords,
  wantsEarlier,
} from "../transcript.ts";
import { runUnfolds, withRunActivity, type ConversationRow } from "../presentation/run-activity.ts";
import { withOutgoing, type OutgoingRow, type ShownRow } from "../presentation/outbox.ts";
import { oldestPending } from "../../../../packages/ui/src/cards/placement.ts";
import { answerTarget, questionKey } from "../question-drafts.ts";
import { answersHere, withQuestions } from "../presentation/questions.ts";
import { QuoteJumpContext, SentReplyQuotes, useQuoteMark } from "../components/ReplyQuotes.tsx";
import { QUOTE_WORDS, quoteJump } from "../reply-quotes.ts";

/** A row's words with any credential this host holds scrubbed out. */
function redactRow(
  row: ShownRow,
  redact: (text: string) => string,
  ctx: ReadingContext = {},
  excerpt: (text: string) => string = redact,
): ShownRow {
  if (row.kind === "outgoing")
    return {
      ...row,
      text: redact(row.text),
      reason: row.reason && redact(row.reason),
      files: row.files.map((file) => ({ ...file, fileName: redact(file.fileName) })),
    };
  if (row.kind === "thought")
    return {
      ...row,
      thought: {
        ...row.thought,
        segments: row.thought.segments.map((segment) => ({
          ...segment,
          text: excerpt(segment.text),
        })),
      },
    };
  // An action's calls, scrubbed before anything reads them, and its words read from them.
  if (row.kind === "action") return scrubAction(row, ctx, redact);
  if (row.kind === "bot" && row.cut) {
    const marker =
      row.cut === "gateway" && row.text.endsWith(GATEWAY_CUT_NOTE) ? GATEWAY_CUT_NOTE : "";
    return { ...row, text: excerpt(row.text.slice(0, row.text.length - marker.length)) + marker };
  }
  // Only ids: its words are scrubbed as its view is made (presentation/messaged.ts).
  if (row.kind === "messaged" || row.kind === "received") return row;
  if (row.kind === "user")
    return {
      ...row,
      text: redact(row.text),
      ...(row.question === undefined ? {} : { question: redact(row.question) }),
      files: row.files.map((file) => ({ ...file, fileName: redact(file.fileName) })),
    };
  if (row.kind === "files")
    return { ...row, files: row.files.map((file) => ({ ...file, name: redact(file.name) })) };
  if (row.kind === "running") return { ...row, text: redact(row.text), name: redact(row.name) };
  if (row.kind === "engine-line")
    return {
      ...row,
      before: redact(row.before),
      path: row.path && redact(row.path),
      after: redact(row.after),
    };
  if (row.kind === "ending")
    return { ...row, lead: redact(row.lead), text: redact(row.text), lines: redact(row.lines) };
  // The reason scrubbed before it is cut, so no cut leaves part of a credential; core may have cut
  // it already, so a credential's piece at its edge goes too (`redactExcerpt`).
  if (row.kind === "turn-error")
    return {
      ...row,
      title: redact(row.title),
      reason: refusalWords(row.reason, excerpt),
      notes: redact(row.notes),
      // Core cut the gateway's words to their bound first, so a piece of one may end them too.
      details: row.details && excerpt(row.details),
    };
  // Undo sends the line's own names: `BotLine` scrubs only what it shows.
  if (row.kind === "bot-line") return row;
  // The model is the gateway's text, and the record shows it.
  if (row.kind === "run-line")
    return {
      ...row,
      head: redact(row.head),
      problems: redact(row.problems),
      text: redact(row.text),
      model: row.model && redact(row.model),
      ...(row.effort ? { effort: redact(row.effort) } : {}),
    };
  return { ...row, text: redact(row.text) };
}

/** Within this distance of the end, new content is followed. */
const NEAR_END = 96;

/** Within this distance of the top, the page before what is shown is read: the desktop's. */
const EARLIER_AT = 400;

/** The transcript's start: the first of the rows whose places are kept, and where the checks scroll up to. */
const TRANSCRIPT_START = "transcript-start";
const rowKey = (row: ConversationRow) => `${row.kind}:${row.id}`;

// A gateway history index changes on prepend. Keep the block within a reply or the place
// of its files so we can find the same row after the move.
function historyKey(row: ConversationRow) {
  const key = rowKey(row);
  switch (row.kind) {
    case "user":
    case "received":
    case "event":
    case "stamp":
    case "note":
      return key.replace(/:\d+$/, "");
    case "bot":
    case "thought":
      return key.replace(/:\d+(?=:[tr]\d+$)/, "");
    case "files":
      return key.replace(/:\d+(?=:\d+$)/, "");
    default:
      return key;
  }
}

/** Your messages, in history or still in the outbox. */
const mine = (row: ConversationRow) => row.kind === "user" || row.kind === "outgoing";
/** A card in a run's column of cards: an action's, or a message to another bot's (F-439). */
const inColumn = (
  row: ConversationRow | undefined,
): row is Extract<ConversationRow, { kind: "action" | "messaged" }> =>
  row?.kind === "action" || row?.kind === "messaged";

/** Where a chat opens: a message Search found, or the card of the run a Messaged card named. */
type Goal = { messageId: string; said: string } | { runId: string };

/**
 * An event the reader opened, whether they were following the end when they
 * did, and whether content came in below it while it was held.
 */
type OpenedEvent = {
  key: string;
  toggleY: number | null;
  positioned: boolean;
  following: boolean;
  newBelow: boolean;
};

/** Your message in the outbox, with its files and core's commands under it (`useShelf`). */
function MessageOut({
  row,
  taskKey,
  onScreen,
  shelf,
}: {
  row: OutgoingRow;
  taskKey: string;
  onScreen: boolean;
  shelf: Shelf | undefined;
}) {
  return (
    <Outgoing
      row={row}
      files={
        row.files.length > 0 && (
          <SentFiles taskKey={taskKey} messageKey={row.id} files={row.files} onScreen={onScreen} />
        )
      }
      note={shelf?.notes.get(row.id) ?? null}
      onAction={(command) => shelf?.act(row.id, command)}
    />
  );
}

type DisclosureChange = (
  key: string,
  open: boolean,
  toggleY: number | null,
  positioned?: boolean,
) => void;

/**
 * Something opened or closed; `positioned` when it is to stay where it is, as a card does. Made
 * once, from the chat's refs alone: a row kept from draw to draw holds nothing else of the chat.
 */
function useDisclosureChange(at: {
  openedEvent: { current: OpenedEvent | null };
  following: { current: boolean };
  heading: { current: boolean };
  returning: { current: Returning };
  closedEvent: { current: boolean };
}): DisclosureChange {
  const [change] = useState(() => disclosureChange(at));
  return change;
}

function disclosureChange(at: Parameters<typeof useDisclosureChange>[0]): DisclosureChange {
  return (key, open, toggleY, positioned = false) => {
    if (open) {
      // Whether the end can still be followed waits for the opened height (`showOpenedEvent`).
      at.openedEvent.current = {
        key,
        toggleY,
        positioned,
        following: at.following.current,
        newBelow: false,
      };
      at.following.current = false;
      at.heading.current = false;
      at.returning.current = null;
    } else {
      if (at.openedEvent.current?.key === key) at.openedEvent.current = null;
      at.closedEvent.current = true;
    }
  };
}

/**
 * The ring on a message opened from Search (search.md §9): 2 points of `--accent-line` that fade
 * after 2 seconds, or with Reduce Motion stay until the reader scrolls. A mark, never text.
 */
function Ring({ reduce, done }: { reduce: boolean; done: () => void }) {
  const { c } = useTheme();
  const [opacity] = useState(() => new Animated.Value(1));
  // The chat draws again often while a reply streams: only Reduce Motion changing restarts the fade.
  const faded = useRef(done);
  useEffect(() => {
    faded.current = done;
  });
  useEffect(() => {
    if (reduce) return;
    const fade = Animated.timing(opacity, {
      toValue: 0,
      delay: RING_MS,
      duration: 200,
      useNativeDriver: true,
    });
    fade.start(({ finished }) => {
      if (finished) faded.current();
    });
    return () => fade.stop();
  }, [reduce, opacity]);
  return (
    <Animated.View
      testID="message-ring"
      pointerEvents="none"
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        borderRadius: S["radius-lg"],
        borderWidth: 2,
        borderColor: c["accent-line"],
        opacity,
      }}
    />
  );
}

/** How long a message opened from Search keeps its ring before it fades. */
export const RING_MS = 2_000;

function RowView({
  row,
  taskKey = "",
  onScreen = false,
  files,
  actions,
  cards,
  column = { above: false, below: false },
  line,
  onEventDisclosureChange,
  shelf,
  ring,
  ending,
  messaged,
  mainChat,
  first = false,
}: {
  row: ShownRow;
  taskKey?: string;
  /** What a waiting message's buttons do (`useShelf`). */
  shelf?: Shelf;
  /** The row has come on screen: its pictures are read. */
  onScreen?: boolean;
  /** For a bot's files: where the history they come from was read, and whether this connection loads them. */
  files?:
    | { drawnOn: ShownStamp; canLoad: boolean; onOpen?: ((file: Attachment) => void) | undefined }
    | undefined;
  /** What its message is held in (`useMessageActions`). */
  actions?: MessageEnv | null;
  /** What an action's card reads (`useActionCards`), and the cards it sits between. */
  cards?: ActionCards | null;
  column?: Column;
  /** The status line's bot and whether it is on screen. */
  line?: { bot: Bot; onScreen: boolean };
  onEventDisclosureChange?: (
    key: string,
    open: boolean,
    toggleY: number | null,
    positioned?: boolean,
  ) => void;
  /** The message opened from Search: its bubble's ring, and how long it stays (`Ring`). */
  ring?: { reduce: boolean; done: () => void } | undefined;
  /** What a run's ending acts in, and the effort its task asks for (`RunEnd.tsx`). */
  ending?: { env: EndingEnv; effort: string | null };
  /** A message between bots: its card's view, and what "Open in <bot>" does. */
  messaged?: { view: MessagedView | null; onOpen: ((target: OpenTarget) => void) | null };
  /** A `make_bot` call that failed outside its bot's main chat: that bot, and opening the chat. */
  mainChat?: { name: string; open: () => void } | null;
  /** The row starts the transcript. */
  first?: boolean;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  // Opened or closed in place, it holds the reader's place, as a card does.
  const toggled = (open: boolean) => onEventDisclosureChange?.(rowKey(row), open, null, true);
  const ringed = ring && <Ring {...ring} />;
  const mark = useQuoteMark(row.kind === "bot" ? row.messageId : undefined);
  switch (row.kind) {
    case "thought":
      return cards ? <ThoughtLine row={row} cards={cards} onToggle={toggled} /> : null;
    case "stamp":
      return (
        <Txt
          testID="stamp"
          size={S["text-xs"]}
          color="text-faint"
          // Its top margin parts it from the message above; the first has none above it.
          style={{ textAlign: "center", marginTop: first ? 0 : 22, marginBottom: 10 }}
        >
          {row.text}
        </Txt>
      );
    case "user": {
      const bubble =
        row.text === "" ? null : (
          <HeldMessage
            env={actions}
            messageId={row.messageId}
            text={row.text}
            side="user"
            parts={sentThreadLinks(row.text) !== null}
            testID="turn-user"
            style={{
              alignSelf: "flex-end",
              maxWidth: "78%",
              backgroundColor: c["bubble-user"],
              borderRadius: S["radius-lg"],
              paddingVertical: 9,
              paddingHorizontal: 14,
            }}
          >
            {/* Held, Select Text selects it; with no id to hold it by, the system does. */}
            <SentText
              text={row.text}
              color="bubble-user-text"
              selectable={row.messageId === undefined}
            />
            {ringed}
          </HeldMessage>
        );
      const quote = (
        <>
          {row.question !== undefined ? (
            <QuestionQuote question={row.question} onToggle={toggled} />
          ) : (
            row.replyTo && <ReplyQuote reference={row.replyTo} env={actions} />
          )}
          {row.quotes && <SentReplyQuotes messageKey={row.id} quotes={row.quotes} />}
        </>
      );
      if (row.files.length === 0)
        return (
          <>
            {quote}
            {bubble}
          </>
        );
      const sent = (
        <SentFiles
          taskKey={taskKey}
          messageKey={row.messageKey}
          files={row.files}
          onScreen={onScreen}
        />
      );
      return (
        <View style={{ gap: 6 }}>
          {quote}
          {bubble}
          {bubble ? (
            sent
          ) : (
            // Files alone are held as the message: a reply names them.
            <HeldMessage
              env={actions}
              messageId={row.messageId}
              text=""
              quote={row.files.map((file) => file.fileName).join(", ")}
              parts
              side="user"
              testID="turn-user-files"
              style={{ alignSelf: "stretch" }}
            >
              {sent}
              {ringed}
            </HeldMessage>
          )}
        </View>
      );
    }
    case "outgoing":
      return (
        <ThreadLinksContext.Provider value={null}>
          <OutboxQuote env={actions} messageId={row.id} />
          <MessageOut row={row} taskKey={taskKey} onScreen={onScreen} shelf={shelf} />
        </ThreadLinksContext.Provider>
      );
    case "ending":
      return <StopNote row={row} />;
    case "turn-error":
      return ending ? <TurnError row={row} env={ending.env} onToggle={toggled} /> : null;
    case "run-line":
      return <RunRecord row={row} effort={row.effort ?? ending?.effort ?? null} />;
    case "bot": {
      const { messageId, text } = row;
      // Every message of the bot's is drawn one way, short or long: its words across the chat, with
      // no bubble.
      const bubble = { paddingHorizontal: 14 } as const;
      const parts = draftParts({ role: "assistant", text, cut: row.cut }, redact);
      if (parts)
        return (
          <HeldMessage
            env={actions}
            messageId={messageId}
            text={text}
            side="bot"
            bubbleKey={row.id}
            testID="turn-bot"
            style={{ gap: S["space-2"] }}
            hasDraft
          >
            {parts.map((part, index) =>
              part.type === "draft" ? (
                <DraftCard key={index} draft={part.draft} />
              ) : part.text.trim() ? (
                <View key={index} style={bubble}>
                  <Markdown
                    text={part.text}
                    streaming={row.streaming === true}
                    onScreen={onScreen}
                  />
                </View>
              ) : null,
            )}
            {ringed}
          </HeldMessage>
        );
      const shown =
        row.cut === "gateway" && text.endsWith(GATEWAY_CUT_NOTE)
          ? text.slice(0, -GATEWAY_CUT_NOTE.length)
          : text;
      return (
        <HeldMessage
          env={actions}
          messageId={row.messageId}
          text={row.text}
          side="bot"
          bubbleKey={row.id}
          testID={mark ? "turn-bot-quoted" : "turn-bot"}
          style={bubble}
        >
          <Markdown
            text={shown}
            streaming={row.streaming === true}
            onScreen={onScreen}
            mark={mark}
          />
          {row.cut && <Txt testID="reply-ellipsis">…</Txt>}
          {row.cut && messageId && actions?.canReadWhole && (
            <Button
              label={CUT_WORDS.showAll}
              variant="quiet"
              testID="reply-show-all"
              style={{ paddingHorizontal: 0 }}
              onPress={() => actions.select(messageId, text, row.id)}
            />
          )}
          {ringed}
        </HeldMessage>
      );
    }
    case "files":
      return files ? (
        <BotFiles
          taskKey={taskKey}
          files={row.files}
          drawnOn={files.drawnOn}
          canLoad={files.canLoad}
          onOpen={files.onOpen}
          onScreen={onScreen}
        />
      ) : null;
    case "action":
      return cards ? (
        <ActionCard
          row={row}
          cards={cards}
          held={actions}
          column={column}
          mainChat={mainChat ?? null}
          // Opened, it holds the reader's place: nothing scrolls, and the end isn't followed.
          onDisclosureChange={toggled}
        />
      ) : null;
    case "messaged":
    case "received":
      return messaged?.view ? (
        <View>
          <MessagedCard
            view={messaged.view}
            viewKey={messagedKey(row)}
            taskKey={taskKey}
            cards={cards ?? null}
            held={actions}
            column={row.kind === "messaged" ? column : { above: false, below: false }}
            // Opened, it holds the reader's place, as an action card does.
            onDisclosureChange={toggled}
            onOpen={messaged.onOpen}
          />
          {ringed}
        </View>
      ) : null;
    case "no-reply":
      return (
        <Txt
          testID="no-reply"
          accessible
          accessibilityLabel={row.text}
          size={S["text-sm"]}
          color="text-faint"
          style={{ paddingHorizontal: 14 }}
        >
          {row.text}
        </Txt>
      );
    case "note":
      return (
        <Txt
          testID={
            row.id === "earlier"
              ? "earlier-note"
              : row.id.startsWith("incomplete:")
                ? "incomplete"
                : row.id.startsWith("model-change:")
                  ? "task-model-change"
                  : "shortened-note"
          }
          size={S["text-sm"]}
          color="text-faint"
          style={{ paddingHorizontal: 14, textAlign: row.id === "earlier" ? "center" : "left" }}
        >
          {row.text}
        </Txt>
      );
    case "engine-line":
      return <EngineLine words={row} />;
    case "bot-line":
      return <BotLine line={row.line} maker={row.maker} />;
    case "event":
      return <SystemLine line={row.text} />;
    case "running":
      return line ? <StatusLine line={row} bot={line.bot} onScreen={line.onScreen} /> : null;
  }
}

/** The chat pane beside the list when no task is open (iPhone Duo unfolded). */
export function NoChat() {
  const { c } = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <EmptyPane testID="no-chat" body={W.noChat} />
    </View>
  );
}

function Empty({
  title,
  body,
  children,
}: {
  title: string;
  body: string | null;
  children?: ReactNode;
}) {
  return (
    <View
      testID="chat-empty"
      style={{ alignItems: "center", gap: S["space-2"], paddingTop: S["space-10"] }}
    >
      <Txt weight="medium" accessibilityRole="header" style={{ textAlign: "center" }}>
        {title}
      </Txt>
      {body && (
        <Txt size={S["text-sm"]} color="text-faint" style={{ textAlign: "center" }}>
          {body}
        </Txt>
      )}
      {children}
    </View>
  );
}

/** Jump to latest (conversation.md, section 18): while a run goes on, its phrase; else the words. */
function JumpToLatest({
  phrase,
  onPress,
  compact,
  onHeight,
}: {
  phrase: string | null;
  onPress: () => void;
  compact: boolean;
  onHeight: (height: number) => void;
}) {
  const { c, scheme } = useTheme();
  const large = stacked(useWindowDimensions().fontScale);
  const gutter = large ? S["space-2"] : 0;
  const label = compact ? W.jumpToLatest : (phrase ?? W.jumpToLatest);
  return (
    <View
      pointerEvents="box-none"
      onLayout={({ nativeEvent }) => onHeight(nativeEvent.layout.height)}
      style={{
        position: "absolute",
        left: gutter,
        right: gutter,
        bottom: JUMP_BOTTOM,
        zIndex: 2,
        flexDirection: "row",
        justifyContent: "center",
      }}
    >
      <Pressable
        testID="jump-to-latest"
        accessibilityRole="button"
        accessibilityLabel={phrase ? `${phrase}. ${W.jumpToLatest}` : W.jumpToLatest}
        onPress={() => onPress()}
        style={{
          minHeight: TOUCH.taskRow,
          maxWidth: 380,
          flexShrink: 1,
          paddingHorizontal: S["space-4"],
          borderRadius: TOUCH.taskRow / 2,
          justifyContent: "center",
          backgroundColor: c["bg-raised"],
          borderWidth: 1,
          borderColor: scheme === "dark" ? "rgba(255, 255, 255, 0.07)" : "rgba(17, 18, 19, 0.06)",
          shadowColor: "#111213",
          shadowOpacity: scheme === "dark" ? 0.6 : 0.16,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 12 },
        }}
      >
        <Txt
          size={S["text-md"]}
          weight="medium"
          maxFontSizeMultiplier={HEADER_FONT_SCALE_LIMIT}
          numberOfLines={large && !compact ? undefined : 1}
          style={{ textAlign: "center" }}
        >
          {`${label} ↓`}
        </Txt>
      </Pressable>
    </View>
  );
}

export function Chat({
  state,
  bot,
  task,
  now,
  onBack,
  onRead,
  autoFocus = false,
  at = null,
  backLabel,
  backMenu,
  places,
  resume,
  question,
  onOpenTask,
  onTasks,
  onInfo,
  onProfile,
  arrive = null,
  covered = false,
  syncPhase: phase = "none",
  setupAsk = null,
  backSwipe,
  sidebar,
  duo = false,
}: {
  state: ClawtrateState;
  bot: Bot;
  task: Task;
  now: number;
  onBack: () => void;
  /** The task has been read as of what it now shows. */
  onRead: (task: Task) => void;
  /** The composer has focus as the chat opens: a task just created. */
  autoFocus?: boolean;
  /** A message opened from Search, and what VoiceOver hears once it is in view. */
  at?: { messageId: string; said: string } | null;
  /** Where Back goes, in words, when not to the bot's tasks: Search, for a task it opened. */
  backLabel?: string;
  backMenu?: MenuActions | undefined;
  places?: Map<string, ReadingPlace> | undefined;
  resume?: boolean;
  question?: string | null | undefined;
  /** "Open in <bot>" on a card: the task it names. */
  onOpenTask?: (target: OpenTarget) => void;
  onTasks?: (() => void) | undefined;
  onInfo?: ((opened: GatewayStamp, file?: Attachment) => void) | undefined;
  onProfile?: (() => void) | undefined;
  sidebar?: Sidebar | undefined;
  duo?: boolean;
  /** Opened from a Messaged card: the run its message started, whose card comes into view open. */
  arrive?: { runId: string } | null;
  /** Under the chat it opened, unseen: nothing is marked read. */
  covered?: boolean;
  syncPhase?: SyncPhase;
  setupAsk?: {
    state: SetupAsk["state"];
    firstMessage?: string;
    job?: string;
    ask: () => void;
  } | null;
  backSwipe?: SwipeBackProps;
}) {
  const runtime = useRuntime();
  const { send, redact, redactExcerpt = redact, readOn } = runtime;
  const { c } = useTheme();
  const transcript = state.transcripts[task.key];
  // On the engine, its machine's name, said where the gateway was.
  const machine = engineMachine(state.connection);
  // Each row scrubbed once for the credentials known now, and each row as last drawn: a draw
  // while a reply streams scrubs and draws again only what changed (`presentation/kept.ts`).
  const [scrubbed] = useState(() => createKept<ShownRow, ShownRow>());
  const [liveCalls] = useState(() => createKept<Step, ActionCall>());
  const [drawn] = useState(() => createDrawn<ReactNode>());
  const generation = generationOf(redact);
  // A bot's files are read only from the gateway whose history drew them (`historyStamps`).
  const files = transcript
    ? {
        drawnOn: readOn(transcript.items),
        onOpen: onInfo ? (file: Attachment) => onInfo(opened, file) : undefined,
        canLoad: canLoadHere(runtime.engine === true, state.connection.gatewayUrl),
      }
    : undefined;
  const online = state.connection.status === "connected";
  const link = {
    connected: online,
    closed: state.connection.status === "disconnected",
    canApprove: state.connection.engine === true && state.connection.canApprove,
  };
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const writes = canWrite(state.connection);
  const hasComposer = writes || runtime.sample !== undefined;
  // The composer's notice, kept while it is gone with the connection.
  const [composerNotice, keepComposerNotice] = useState<ComposerNotice | null>(null);
  // A touch on the chat above the composer closes its "/" or "@" menu.
  const outside = useOutside();
  const savedPlace = resume && !at && !arrive ? places?.get(task.key) : undefined;
  const resumeAt = useRef(savedPlace);
  const [startAtEnd] = useState(() => !savedPlace && !question && opensAtLatest(at, arrive));
  const following = useRef(startAtEnd);
  /** Where the reader was when the following last held at the end, or on its way there. */
  const followedAt = useRef(0);
  // A scroll to the end made here is on its way: the places it passes don't end the following, so
  // what comes in meanwhile is followed too. The reader's own drag ends it.
  const heading = useRef(startAtEnd);
  // A tap on the status line is bringing its card into view, to this place: until the scroll
  // settles there or the reader takes over, nothing it passes near the end follows the end.
  const openedEvent = useRef<OpenedEvent | null>(null);
  // An event was closed: once the content shrinks, a reader left at the end follows it.
  const closedEvent = useRef(false);
  const [atEnd, setAtEnd] = useState(startAtEnd);
  const [contentHeight, setContentHeight] = useState(0);
  const [viewHeight, setViewHeight] = useState(0);
  // Jump to latest's height once it has shown: the transcript keeps that room above the composer.
  const [jumpHeight, setJumpHeight] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(0);
  const [chatHeight, setChatHeight] = useState(0);
  const [noticeHeight, setNoticeHeight] = useState(0);
  const { height: windowHeight, fontScale } = useWindowDimensions();
  const keyboardHeight = useKeyboardHeight(duo);
  // Leave a reading area beside the keyboard, even with a multi-line draft at AX5.
  const tightChat =
    duo && stacked(fontScale) && keyboardHeight > 0 && windowHeight - keyboardHeight < 480;
  // Where the title and each row sit in the scroll content, the reader's place
  // among them, and, while the view goes back to that place after the chat
  // changed width, that width and whether the content has its layout there
  // (`nextReturning` says when the return starts and ends).
  const boxes = useRef(new Map<string, { y: number; height: number }>());
  const extent = useRef({ top: 0, width: 0, view: 0, content: 0, contentWidth: 0 });
  const place = useRef<ReadingPlace | null>(null);
  const scrollY = useRef(0);
  const returning = useRef<Returning>(null);
  // The page before what is shown, read as the reader nears the top, one read at a time. By itself,
  // with no scroll, only once for each first message: a read that brought nothing isn't repeated.
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const askingEarlier = useRef(false);
  const askedEarlierFor = useRef<string | null>(null);
  // An item's id ends in its place in the history, which rows added above change.
  const firstItem = transcript?.items[0]?.id.replace(/:\d+$/, "") ?? "";
  const askEarlier = (byItself: boolean) => {
    if (askingEarlier.current || !transcript || !wantsEarlier(transcript)) return;
    if (byItself && askedEarlierFor.current === firstItem) return;
    askedEarlierFor.current = firstItem;
    askingEarlier.current = true;
    setLoadingEarlier(true);
    void send({ type: "loadEarlier", key: task.key })
      .catch(() => {})
      .finally(() => {
        askingEarlier.current = false;
        setLoadingEarlier(false);
      });
  };
  const [visibleBotFiles, setVisibleBotFiles] = useState<ReadonlySet<string>>(() => new Set());
  // The messages with files that have been on screen: their pictures are read.
  const [onScreen, setOnScreen] = useState<ReadonlySet<string>>(() => new Set());
  // The status line is inside the view: only then does it move.
  const [lineOnScreen, setLineOnScreen] = useState(false);
  const [cardOnScreen, setCardOnScreen] = useState(false);

  // The task is open while its chat is on screen; what reads it waits until it is (`taskOpen`).
  const [taskOpen, setTaskOpen] = useState(false);
  useEffect(() => {
    let here = true;
    void send({ type: "openSession", key: task.key }).then(
      () => here && setTaskOpen(true),
      () => {},
    );
    return () => {
      here = false;
      void send({ type: "closeSession", key: task.key }).catch(() => {});
    };
  }, [send, task.key]);
  useEffect(() => {
    if (!covered && taskOpen && transcript?.status === "ready" && setupAsk?.state === "send")
      setupAsk.ask();
  }, [covered, setupAsk, taskOpen, transcript?.status]);

  // What is on screen has been read: on the gateway too, once the connection writes (F-022).
  const ready = transcript?.status === "ready";
  // The gateway this chat was opened on: Send, Resend and a question card's press go only to it
  // (`sendWait`).
  const opened = useOpenedOn(state.connection);
  const wait = sendWait(opened, state);
  const modelStore = modelChanges(runtime);
  const receipts = useSyncExternalStore(modelStore.subscribe, modelStore.get);
  const visibleChanges = elsewhere(opened, gatewayStamp(state.connection))
    ? []
    : changesHere(receipts, task, opened);
  const [info, setInfo] = useState(false);
  const menuGateway = gatewayStamp(state.connection);
  const canShowInfo = !covered && !elsewhere(opened, menuGateway);
  const showingInfo = info && canShowInfo;
  if (info && !canShowInfo) setInfo(false);
  const [focusMore, setFocusMore] = useState(false);
  const closeInfo = () => {
    setInfo(false);
    setFocusMore(true);
  };
  const [infoReveal, setInfoReveal] = useState<BackReveal | null>(null);
  const obscured = covered || showingInfo;
  const visible = useRef(!obscured);
  useLayoutEffect(() => {
    visible.current = !obscured;
  }, [obscured]);
  useEffect(() => {
    if (ready && !obscured) onRead(task);
  }, [ready, task, onRead, obscured]);
  useGatewayRead(state.connection, task, ready && !obscured, send);
  const cards = useActionCards(
    task.key,
    transcript,
    state.connection,
    opened,
    taskOpen && !obscured,
  );
  // The Messaged cards: core's selection, each state only moving forward from the last, and each
  // card's view, kept while it says the same, so only a card that changed is drawn again.
  const [messaged] = useState(() => ({ select: createMessagedCards(), same: createSameView() }));
  const selected = transcript && messaged.select(transcript);
  const messagedEnv: MessagedEnv = {
    bots: state.bots,
    bot,
    transcripts: state.transcripts,
    lost: !online,
    mainKey: (botId) =>
      state.bots.some((each) => each.id === botId)
        ? botMainConversationKey(botId, state.tasksByBot[botId])
        : null,
    listed: (botId, key) => (state.tasksByBot[botId] ?? []).some((each) => each.key === key),
    approvals: transcript?.approvals ?? [],
    questions: transcript?.questions ?? [],
    redact,
    excerpt: redactExcerpt,
  };
  const viewOf = (row: ConversationRow): MessagedView | null => {
    if (!transcript) return null;
    if (row.kind === "messaged") {
      const card = selected?.botMessages.find((each) => each.toolCallId === row.callId);
      const run = card && transcript.runs.find((each) => each.id === card.runId);
      const step = card && run?.steps.find((each) => each.id === card.stepId);
      return card ? messagedView(card, step, run, messagedEnv) : null;
    }
    if (row.kind === "received") {
      const message = transcript.interSession.find((each) => each.itemId === row.itemId);
      const run = transcript.runs.find((each) => each.id === row.runId);
      const item = transcript.items.find((each) => each.id === row.itemId);
      if (row.routine) return item ? routineView(item, run, messagedEnv) : null;
      return message ? receivedView(message, run, messagedEnv, item) : null;
    }
    return null;
  };
  const [fileLinks] = useState(createFileLinks);
  // "Open in <bot>", made once: a card kept from draw to draw calls the chat's handler as now.
  const openTask = useRef(onOpenTask);
  useLayoutEffect(() => {
    openTask.current = onOpenTask;
  });
  const [onOpen] = useState(() => (target: OpenTarget) => openTask.current?.(target));
  // A waiting message's buttons; Edit puts it back in the field, with its reply, and the focus.
  const [focusAt, setFocusAt] = useState(0);
  const { drafts, attached, questions } = runtime;
  const draftKey = drafts.place(state.connection, task.key).key;
  const waitingId = transcript?.runs.find((run) => run.state === "waiting")?.id;
  const [own, setOwn] = useState<{
    draftKey: string;
    id: string;
    waitingId: string | undefined;
  } | null>(null);
  const separateFor = useSyncExternalStore(drafts.subscribe, () =>
    state.connection.engine ? drafts.separateFor(draftKey) : null,
  );
  const draft = useSyncExternalStore(drafts.subscribe, () =>
    state.connection.engine && drafts.get(draftKey) ? drafts.questionId(draftKey) : undefined,
  );
  const extras = useSyncExternalStore(
    drafts.subscribe,
    () =>
      state.connection.engine === true &&
      (!!drafts.chip(draftKey) || drafts.taskKeys(draftKey).length > 0),
  );
  const filesAttached = useSyncExternalStore(
    attached.subscribe,
    () => state.connection.engine === true && attached.get(draftKey).length > 0,
  );
  const answerMode =
    state.connection.engine && transcript && !elsewhere(opened, gatewayStamp(state.connection))
      ? answerTarget(
          transcript,
          draft,
          own?.draftKey === draftKey && own.waitingId === waitingId ? own.id : null,
          separateFor,
        )
      : null;
  const answering = answerMode?.active && !extras && !filesAttached ? answerMode.card : null;
  const previewId = answering?.id ?? draft;
  // The answer bar or Answer takes the reply bar's place: a reply would go unseen, or as the answer.
  const replies = !previewId && !(answerMode && !extras && !filesAttached);
  const actions = useMessageActions({
    taskKey: task.key,
    transcript,
    botName: bot.name,
    writes,
    connection: state.connection,
    opened,
    covered,
    replies,
  });
  const targetId = previewId ?? answerMode?.card.id;
  const sendingAnswer = useSyncExternalStore(
    targetId ? questions.subscribe : drafts.subscribe,
    () => !!targetId && questions.get(questionKey(draftKey, targetId)).sending,
  );
  const switchAnswer = (id: string, active: boolean) => {
    if (sendingAnswer || questions.get(questionKey(draftKey, id)).sending) return;
    // Focusing the field while a turn waits must not keep an empty answer open after Stop.
    setOwn(active ? { draftKey, id, waitingId } : null);
    drafts.set(
      draftKey,
      drafts.get(draftKey),
      undefined,
      undefined,
      active ? id : { separateFor: id },
    );
    if (active) setFocusAt((count) => count + 1);
  };
  const shelf = useShelf({
    taskKey: task.key,
    transcript,
    botName: bot.name,
    connection: state.connection,
    opened,
    replying: actions.replying,
    replies,
    onEdited: (quote) => {
      if (quote) actions.env?.reply(quote);
      setFocusAt((count) => count + 1);
    },
  });

  // The one Try again, shared with the strip; `failed` is the task as its failure is said.
  const retry = useTaskRetry(task.key, transcript, online);
  const failed = retry.shown;
  const inChat = failureInChat(state, phase);
  // The run's line says what was last seen until the task has caught up with this connection.
  const fresh = { ...link, current: liveFlags(state, phase, task.key).current };
  const tryAgain = (testID: string) => (
    <Button
      label={retry.pending ? W.retrying : W.tryAgain}
      busy={retry.pending}
      onPress={retry.retry}
      testID={testID}
    />
  );

  const items = transcript?.items.length ?? 0;
  const here = answersHere(transcript, state.connection, opened);
  // Try again and the shelf's buttons that send act only where the connection writes, on the
  // gateway the chat was opened on.
  const sends = canWrite(state.connection) && wait === null;
  const thinkingHere =
    files?.drawnOn != null &&
    !elsewhere(files.drawnOn, opened) &&
    !elsewhere(opened, gatewayStamp(state.connection));
  const shownRows = transcript
    ? withQuestions(
        withOutgoing(
          chatRows(task, transcript, bot.name, now, fresh, redact, {
            showThinking: thinkingHere,
            writes: sends,
            bots: state.bots,
            on: machine,
            modelChanges: visibleChanges,
          }),
          transcript,
          online,
          bot.name,
          sends,
          here,
          state.bots,
          machine,
          runningTurn(runtime.work?.record(task.key))?.steers !== false,
        ).map((row) =>
          scrubbed(row, generation, [], () => redactRow(row, redact, cards?.ctx, redactExcerpt)),
        ),
        transcript,
        state.connection,
      )
    : [];
  const [, refreshActivity] = useState(0);
  const expanded = (id: string) => readView(task.key, viewKeys.run(id)) === true;
  const rows = transcript
    ? withRunActivity(
        shownRows,
        transcript,
        thinkingHere,
        (step, run) =>
          liveCalls(step, generation, [online, run.state, run.error, run.ending, run.origin], () =>
            redactCall({ ...callFromStep(step, run), lastSeen: !online, readOnly: true }, redact),
          ),
        redactExcerpt,
        expanded,
      )
    : shownRows;
  // Home names a particular question, or passes null for an approval.
  const pendingCard = question
    ? { kind: "question", id: question }
    : transcript
      ? oldestPending(transcript, {
          canApprove: state.connection.engine === true,
          canAnswer: question !== null,
        })
      : null;
  const bringCard = useRef(
    question !== undefined ||
      (task.status === "waiting" &&
        (task.waitingFor === "question" ||
          (state.connection.engine && task.waitingFor === "approval"))) ||
      pendingCard !== null,
  );
  const lateCard = shownRows.find(
    (row) => row.kind === "late-question" && row.card.state === "open",
  );
  const shownCard =
    pendingCard !== null
      ? `${pendingCard.kind === "approval" ? "approval-card" : "question"}:${pendingCard.id}`
      : lateCard
        ? rowKey(lateCard)
        : null;
  // The reader's drags: one after the move to the card was queued cancels it.
  const drags = useRef(0);
  useLayoutEffect(
    () => () => {
      if (!places || !drags.current) return;
      if (following.current) places.delete(task.key);
      else places.set(task.key, place.current ?? { key: TRANSCRIPT_START, into: 0, height: 0 });
    },
    [places, task.key],
  );
  // A message opened from Search (search.md §9), or the card a Messaged card opened this chat at,
  // until its row is laid out and brought into view; then the row its ring is on, and the row
  // VoiceOver goes to.
  const target = useRef<Goal | null>(at ?? arrive);
  // Each jump queued for the next frame has its ticket: a new target or the chat closing takes it.
  const jump = useRef(0);
  const [ringed, setRinged] = useState<string | null>(null);
  const unring = () => setRinged(null);
  // Asked only while a message has its ring.
  const reduce = useReduceMotion(ringed !== null);
  // The ringed row, once drawn: VoiceOver goes to it.
  const [ringRow, setRingRow] = useState<ComponentRef<typeof View> | null>(null);
  useEffect(() => {
    const node = ringRow === null ? null : findNodeHandle(ringRow);
    if (typeof node === "number") AccessibilityInfo.setAccessibilityFocus(node);
  }, [ringRow]);
  const hasConversation =
    items > 0 ||
    rows.some((row) =>
      ["bot", "outgoing", "question", "approval-card", "late-question", "asked"].includes(row.kind),
    );
  const hasMessages =
    items > 0 || shownRows.some((row) => row.kind === "bot" || row.kind === "outgoing");
  // The large creature is the face of an empty task; once there are messages, they get the room.
  const compactHeader =
    hasMessages ||
    tightChat ||
    (chatHeight > 0 && compactChatHeader(Math.max(1, chatHeight - noticeHeight), headerHeight));
  const readingTop = chatReadingTop(compactHeader, headerHeight);
  const runningRow = rows.find(
    (row) => row.kind === "running" || (row.kind === "activity" && row.running),
  );
  const running = runningRow?.kind === "activity" ? runningRow.running : runningRow;
  // A failed turn is heard in its card's words, whose reason core may have cut.
  useRunAnnouncement(bot.name, transcript, redact, redactExcerpt, obscured, machine);
  const note = refreshNoteShown(state, phase, failed) ? refreshNoteWords(failed) : null;
  // The note is above every row: when it comes, goes or changes, the rows move at the same width,
  // and the reader goes back to the same place as after a change of width. Before the rows
  // report where they moved, so the first of them already goes back.
  const shownNote = useRef(note);
  useLayoutEffect(() => {
    if (shownNote.current === note) return;
    shownNote.current = note;
    returning.current = nextReturning(returning.current, {
      kind: "moved-above",
      width: extent.current.width,
      following: following.current,
      place: place.current,
    });
  }, [note]);
  const laidOut = (): RowBox[] =>
    [TRANSCRIPT_START, ...rows.map(rowKey)].flatMap((key) => {
      const box = boxes.current.get(key);
      return box ? [{ key, ...box }] : [];
    });
  // A page can push the entire old viewport off screen. Keep the measured row even if
  // iOS drops its native view, and skip the first stamp which can disappear on prepend.
  const scrollKey = state.connection.engine ? rowKey : historyKey;
  const previousPage = useRef({ rows, firstItem, loadingEarlier });
  const earlierAnchor = useRef<{ key: string; y: number; ready: boolean } | null>(null);
  const moving = useRef(false);
  useLayoutEffect(() => {
    const previous = previousPage.current;
    previousPage.current = { rows, firstItem, loadingEarlier };
    if (firstItem === previous.firstItem && loadingEarlier === previous.loadingEarlier) return;
    if (following.current || obscured || returning.current) {
      earlierAnchor.current = null;
      return;
    }
    // If the line and the page arrive before the same frame, measure from before both.
    if (earlierAnchor.current) {
      earlierAnchor.current = { ...earlierAnchor.current, ready: false };
      return;
    }
    const kept = new Set(rows.map(scrollKey));
    for (const row of previous.rows) {
      if (row.kind === "stamp" && row === previous.rows[0]) continue;
      const box = boxes.current.get(rowKey(row));
      if (!box || box.y + box.height <= scrollY.current + readingTop) continue;
      const key = scrollKey(row);
      if (!kept.has(key)) continue;
      earlierAnchor.current = { key, y: box.y, ready: false };
      break;
    }
  }, [rows, firstItem, loadingEarlier, obscured, readingTop, scrollKey]);
  const restoreEarlier = () => {
    const anchor = earlierAnchor.current;
    if (!anchor?.ready || moving.current) return;
    earlierAnchor.current = null;
    if (following.current || obscured || returning.current) return;
    const row = previousPage.current.rows.find((row) => scrollKey(row) === anchor.key);
    const box = row && boxes.current.get(rowKey(row));
    if (!box) return;
    const y = Math.max(0, scrollY.current + box.y - anchor.y);
    if (y === scrollY.current) return;
    scroller.current?.scrollTo({ y, animated: false });
    scrollY.current = y;
  };
  const stopped = (y: number) => {
    moving.current = false;
    scrollY.current = y;
    // A drag can hand off to momentum before the next frame. A scrollTo would end it.
    if (earlierAnchor.current?.ready) requestAnimationFrame(restoreEarlier);
  };
  const returnToPlace = () => {
    // With nothing to go back to, the rows are not read: each row's layout calls this.
    if (returning.current === null || place.current === null) return;
    const { view, content } = extent.current;
    const y = returnOffset(returning.current, place.current, laidOut(), content - view, readingTop);
    if (y !== null) scroller.current?.scrollTo({ y, animated: false });
  };
  /**
   * Once the chat and its content both have the new width, in whichever order
   * they came: on the next frame, when the rows have reported where they moved,
   * go back to the place one last time and stop, so later growth does not move
   * the reader.
   */
  const settle = () => {
    const target = returning.current;
    if (!finishesReturn(target)) return;
    requestAnimationFrame(() => {
      if (returning.current !== target) return;
      returnToPlace();
      returning.current = nextReturning(target, { kind: "settled" });
    });
  };
  const measure = (key: string, event: LayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout;
    const was = boxes.current.get(key);
    boxes.current.set(key, { y, height });
    // A row wholly above the reader's place changed height (Raw that came late, output streaming
    // into an open card, a fold that changed): the rows under it move, so the reader goes back to
    // their place, as when the note above the rows comes or goes. A return under way has its own.
    // Above is the rows' order, not where they were measured: the row at the place may report
    // where it moved before this one does. The order is read only once a return may start.
    const at = place.current && boxes.current.has(place.current.key) ? place.current.key : null;
    const above = (order: string[]) =>
      order.includes(key) && order.indexOf(key) < order.indexOf(at!);
    if (
      was &&
      !earlierAnchor.current &&
      was.height !== height &&
      returning.current === null &&
      at !== null &&
      at !== TRANSCRIPT_START &&
      above([TRANSCRIPT_START, ...rows.map(rowKey)])
    ) {
      returning.current = nextReturning(
        nextReturning(null, {
          kind: "moved-above",
          width: extent.current.width,
          following: following.current,
          place: place.current,
        }),
        { kind: "content-laid-out", width: extent.current.width },
      );
      settle();
    }
    returnToPlace();
    look();
    bringIntoView();
    bringTarget();
  };
  /**
   * Once its row, the view and the content have each reported where they are, whichever comes
   * last, the message opened from Search comes into view by the smallest scroll under the band,
   * ringed, and VoiceOver goes to it and hears where it opened; then never again for that message.
   * A drag first leaves the reader where they are.
   */
  const bringTarget = () => {
    const goal = target.current;
    if (obscured || !goal || extent.current.view === 0 || extent.current.content === 0) return;
    const row = rows.find((each) =>
      "runId" in goal
        ? each.kind === "received" && each.runId === goal.runId
        : (each.kind === "user" || each.kind === "bot") && each.messageId === goal.messageId,
    );
    const key = row ? rowKey(row) : null;
    if (!row || key === null || !boxes.current.has(key)) return;
    target.current = null;
    // The card arrived at opens, as it is brought into view; VoiceOver hears its line.
    if (row.kind === "received") writeView(task.key, messagedKey(row), true);
    const said = "said" in goal ? goal.said : (viewOf(row)?.spoken ?? "");
    const dragged = drags.current;
    const ticket = jump.current;
    requestAnimationFrame(() => {
      const box = boxes.current.get(key);
      if (!visible.current || !box || drags.current !== dragged || jump.current !== ticket) return;
      const { view, content } = extent.current;
      const y = revealOffset(box, {
        scrollY: scrollY.current,
        view,
        content,
        band: readingTop,
        gap: S["space-2"],
      });
      scroller.current?.scrollTo({ y, animated: false });
      scrollY.current = y;
      setRinged(key);
      AccessibilityInfo.announceForAccessibilityWithOptions(said, { queue: true });
    });
  };
  // Each message opened from Search, and each card arrived at, is brought into view once; a
  // question card waits its turn.
  useLayoutEffect(() => {
    target.current = at ?? arrive;
    if (at || arrive) bringCard.current = false;
    bringTarget();
    // A jump still queued for this message goes once another is opened or the chat closes.
    return () => {
      jump.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each message opened
  }, [at, arrive]);
  // A sent quote opens its passage the way Search opens a message, with the exact words lit for
  // a moment, and Back to where the reader was. It never jumps to a guess (`quoteJump`).
  const [quoteStatus, setQuoteStatus] = useState<{ anchor: string; words: string } | null>(null);
  const [marked, setMarked] = useState<{
    messageId: string;
    range: { start: number; end: number };
  } | null>(null);
  // Back's place: a row and how far into it, so history loaded meanwhile above doesn't move it.
  const [quoteBack, setQuoteBack] = useState<{ key: string; offset: number } | null>(null);
  useEffect(() => {
    if (!marked) return;
    const timer = setTimeout(() => setMarked(null), 2200);
    return () => clearTimeout(timer);
  }, [marked]);
  const openQuote = useRef((_quote: SentQuote, _anchor: string) => {});
  openQuote.current = (quote, anchor) => {
    const found = transcript ? quoteJump(transcript, quote) : { status: QUOTE_WORDS.notShown };
    if ("status" in found) {
      setQuoteStatus({ anchor, words: found.status });
      return;
    }
    setQuoteStatus(null);
    const top = scrollY.current + readingTop;
    const row = laidOut().find((box) => box.y + box.height > top) ?? {
      key: TRANSCRIPT_START,
      y: 0,
    };
    setQuoteBack({ key: row.key, offset: scrollY.current - row.y });
    setMarked(found);
    target.current = { messageId: found.messageId, said: "Quoted passage" };
    bringTarget();
  };
  const quoteJumps = useMemo(
    () => ({
      status: quoteStatus,
      marked,
      open: (quote: SentQuote, anchor: string) => openQuote.current(quote, anchor),
    }),
    [quoteStatus, marked],
  );
  /** Once laid out, the card goes under the header band, as far as the content allows; then never again. */
  const bringIntoView = () => {
    const saved = resumeAt.current;
    if (saved && extent.current.content && extent.current.view && boxes.current.has(saved.key)) {
      const { view, content } = extent.current;
      const top = offsetFor(saved, laidOut(), content - view + readingTop);
      if (top !== null) {
        resumeAt.current = undefined;
        const y = Math.max(0, top - readingTop);
        scroller.current?.scrollTo({ y, animated: false });
        scrollY.current = y;
      }
    }
    const key = shownCard;
    if (!bringCard.current || key === null || !boxes.current.has(key) || extent.current.view === 0)
      return;
    bringCard.current = false;
    const dragged = drags.current;
    requestAnimationFrame(() => {
      const box = boxes.current.get(key);
      if (!box || drags.current !== dragged) return;
      const { view, content } = extent.current;
      const y = Math.max(0, Math.min(content - view, box.y - readingTop - S["space-2"]));
      scroller.current?.scrollTo({ y, animated: false });
      scrollY.current = y;
    });
  };
  // A card's own-answer field with the focus: once the keyboard takes room, it stays above it.
  const field = useRef<FieldRow | null>(null);
  const revealField = () => {
    const row = field.current;
    const view = scroller.current;
    if (!row || !view) return;
    view.measureInWindow((_vx, viewY, _vw, viewHeight) =>
      row.measureInWindow((_x, y, _w, height) => {
        if (field.current !== row || viewHeight <= 0) return;
        const gap = S["space-2"];
        const above = y - (viewY + readingTop + gap);
        const below = y + height + gap - (viewY + viewHeight);
        const shift = above < 0 ? above : Math.max(0, below);
        const to = Math.max(0, scrollY.current + shift);
        if (to === scrollY.current) return;
        scroller.current?.scrollTo({ y: to, animated: true });
        scrollY.current = to;
      }),
    );
  };
  const fieldFocused = (row: FieldRow | null) => {
    field.current = row;
    revealField();
  };
  /** Mark the messages with files that are on screen now; a message once seen stays so. */
  const look = () => {
    if (obscured) return;
    const { view } = extent.current;
    if (view === 0) return;
    const line = runningRow && boxes.current.get(rowKey(runningRow));
    setLineOnScreen(
      line !== undefined &&
        rowsOnScreen([{ key: "running", ...line }], scrollY.current + readingTop, view - readingTop)
          .length > 0,
    );
    const card = shownCard === null ? undefined : boxes.current.get(shownCard);
    setCardOnScreen(
      card !== undefined &&
        rowsOnScreen([{ key: "card", ...card }], scrollY.current + readingTop, view - readingTop)
          .length > 0,
    );
    const withFiles = new Set(
      rows.flatMap((row) =>
        (row.kind === "user" || row.kind === "outgoing") && row.files.length > 0
          ? [rowKey(row)]
          : [],
      ),
    );
    const botFiles = new Set(rows.filter((row) => row.kind === "files").map(rowKey));
    const visibleRows = rowsOnScreen(laidOut(), scrollY.current + readingTop, view - readingTop);
    const visibleFiles = visibleRows.filter((key) => botFiles.has(key));
    if (
      visibleFiles.length !== visibleBotFiles.size ||
      !visibleFiles.every((key) => visibleBotFiles.has(key))
    )
      setVisibleBotFiles(new Set(visibleFiles));
    const visible = visibleRows.filter((key) => withFiles.has(key));
    if (visible.every((key) => onScreen.has(key))) return;
    setOnScreen((was) =>
      visible.every((key) => was.has(key)) ? was : new Set([...was, ...visible]),
    );
  };

  useEffect(() => {
    if (!obscured) look();
  }, [obscured]); // eslint-disable-line react-hooks/exhaustive-deps

  const eventDisclosureChanged = useDisclosureChange({
    openedEvent,
    following,
    heading,
    returning,
    closedEvent,
  });

  const showOpenedEvent = (opened: OpenedEvent) => {
    if (openedEvent.current !== opened || opened.positioned) return;
    opened.positioned = true;
    const box = boxes.current.get(opened.key);
    const { view, content } = extent.current;
    if (!box || opened.toggleY === null || view <= readingTop) return;
    const top = box.y + opened.toggleY;
    const bottom = box.y + box.height;
    // At the end, the button and attribution stay below the floating header.
    const fits = content - view <= top - readingTop;
    // Otherwise show as much as fits without moving the button behind the header.
    const maxY = Math.min(content - view, top - readingTop);
    const y =
      opened.following && fits
        ? Math.max(0, content - view)
        : Math.max(0, Math.min(maxY, Math.max(scrollY.current, bottom - view)));
    const end = content - (y + view) < NEAR_END;
    if (fits && end) {
      openedEvent.current = null;
      following.current = true;
    }
    scroller.current?.scrollTo({ y, animated: false });
    scrollY.current = y;
    setAtEnd(end);
  };

  const [toggleActivity] = useState(() => (taskKey: string, id: string, open: boolean) => {
    eventDisclosureChanged(`activity:${id}`, open, null, true);
    writeView(taskKey, viewKeys.run(id), open);
    refreshActivity((version) => version + 1);
  });
  const line = { bot, onScreen: lineOnScreen };
  // What a run's ending acts in: one object while the task, its bot and the gateway stay.
  const [endingEnv] = useState(() => createLast<{ env: EndingEnv; effort: string | null }>());
  const ending = endingEnv([task.key, bot.name, opened, task.effort ?? null], () => ({
    env: { taskKey: task.key, bot: bot.name, opened },
    effort: task.effort ? redactExcerpt(task.effort) : null,
  }));

  // Each draw keeps only the rows it draws: one with none lets go of every row, and of every card's
  // view.
  const draw = drawn();
  const sameView = messaged.same();
  let body: ReactNode;
  if (!online && !hasConversation) {
    // Nothing loaded to show; what the task was last seen doing is still said.
    const last = runningWords(task, transcript, bot.name, fresh, redact);
    body = (
      <View>
        <Empty title={W.waitingTitle} body={W.waitingBody} />
        {last && (
          <RowView
            row={redactRow({ kind: "running", id: "running", ...last }, redact)}
            line={{ bot, onScreen: false }}
          />
        )}
      </View>
    );
  } else if (transcript && failed?.status === "error" && (!hasConversation || rows.length === 0)) {
    // Its history may have loaded empty while its live updates didn't start (#592), or hold only
    // items that draw nothing, such as thinking. After a drop the strip offers Try again.
    body = (
      <Empty
        title={failed.error === LIVE_UPDATES_NOT_STARTED ? W.liveNotStarted : W.loadFailed}
        body={failed.error === null ? null : redact(failed.error)}
      >
        {inChat && tryAgain("chat-try-again")}
      </Empty>
    );
  } else if (!transcript || (transcript.status === "loading" && !hasConversation)) {
    body = (
      <View
        accessibilityLabel={W.loading}
        testID="chat-loading"
        style={{ gap: S["space-4"], paddingTop: S["space-4"] }}
      >
        <View
          style={{
            alignSelf: "flex-end",
            width: "46%",
            height: 40,
            borderRadius: S["radius-lg"],
            backgroundColor: c["bg-bubble"],
          }}
        />
        <View
          style={{
            width: "62%",
            height: 88,
            borderRadius: S["radius-lg"],
            backgroundColor: c["bg-bubble"],
          }}
        />
        <View
          style={{
            width: "38%",
            height: 40,
            borderRadius: S["radius-lg"],
            backgroundColor: c["bg-bubble"],
          }}
        />
      </View>
    );
  } else if (rows.length === 0) {
    body =
      setupAsk?.state === "unasked" ? null : (
        <Empty title={W.emptyTitle} body={redact(emptyBody(bot.name, task.isMain))} />
      );
  } else {
    body = (
      <>
        {note !== null && (
          <View
            testID="refresh-note"
            accessibilityRole="alert"
            style={{
              backgroundColor: c["danger-soft"],
              borderRadius: S["radius-md"],
              padding: S["space-3"],
              gap: S["space-2"],
            }}
          >
            <Txt size={S["text-sm"]}>{note}</Txt>
            {tryAgain("refresh-try-again")}
          </View>
        )}
        {loadingEarlier && (
          <Txt
            testID="earlier-loading"
            size={S["text-sm"]}
            color="text-faint"
            style={{ paddingHorizontal: 14, textAlign: "center", marginTop: note ? 4 : 0 }}
          >
            {W.loadingEarlier}
          </Txt>
        )}
        {rows.map((row, index) => {
          const parentId = (row.kind === "user" || row.kind === "bot") && row.messageId;
          const count = parentId ? (actions.threads.get(parentId)?.count ?? 0) : 0;
          const botReplyTo = row.kind === "bot" && row.replyToId;
          const previous = rows[index - 1];
          const next = rows[index + 1];
          const above =
            inColumn(row) && inColumn(previous) && previous.activityId === row.activityId;
          const below = inColumn(row) && inColumn(next) && next.activityId === row.activityId;
          // A projected action or thought can have a new array of the same calls or segments.
          const content =
            row.kind === "action"
              ? { text: row.text, spoken: row.spoken }
              : row.kind === "thought"
                ? { ms: row.thought.ms, revision: row.revision }
                : row;
          const details =
            row.kind === "action"
              ? row.calls
              : row.kind === "thought"
                ? row.thought.segments.flatMap(({ id, text, startedAt, endedAt }) => [
                    id,
                    text,
                    startedAt,
                    endedAt,
                  ])
                : [];
          const made = viewOf(row);
          const view = made && sameView(rowKey(row), made);
          const mainChat =
            row.kind === "action" && row.calls.length === 1
              ? makeBotMainChat(cards?.stepOf(row.calls[0]!.id)?.step, task.key, state)
              : null;
          // 16 points when the sender changes or a card comes or ends, 4 within one sender.
          const changes =
            (previous !== undefined && previous.kind !== "stamp" && mine(previous) !== mine(row)) ||
            row.kind === "approval-card" ||
            row.kind === "question" ||
            row.kind === "late-question" ||
            row.kind === "asked" ||
            row.kind === "turn-error" ||
            previous?.kind === "approval-card" ||
            previous?.kind === "question" ||
            previous?.kind === "late-question" ||
            previous?.kind === "asked" ||
            previous?.kind === "turn-error";
          const gap = previous || note !== null || loadingEarlier ? 4 : 0;
          return (
            <View
              key={scrollKey(row)}
              ref={ringed === rowKey(row) ? setRingRow : undefined}
              style={{ marginTop: gap + (changes ? 12 : 0) }}
              onLayout={(event) => measure(rowKey(row), event)}
            >
              {botReplyTo && (
                <Button
                  label="View thread"
                  variant="quiet"
                  testID="bot-reply-thread"
                  onPress={() => actions.env?.openThread(botReplyTo)}
                />
              )}
              {row.kind === "question" ? (
                <QuestionCard
                  card={row.card}
                  botName={bot.name}
                  taskKey={task.key}
                  connection={state.connection}
                  opened={opened}
                  wait={wait}
                  run={transcript?.runs.find((run) => run.id === row.card.runId)}
                  onOwn={state.connection.engine ? () => switchAnswer(row.id, true) : undefined}
                  messageOnly={extras || filesAttached}
                  onFieldFocus={fieldFocused}
                />
              ) : row.kind === "late-question" ? (
                <LateQuestionCard
                  card={row.card}
                  sessionId={transcript?.sessionId ?? null}
                  botName={bot.name}
                  taskKey={task.key}
                  connection={state.connection}
                  opened={opened}
                  wait={wait}
                  onFieldFocus={fieldFocused}
                />
              ) : row.kind === "asked" ? (
                <AskedLine row={row} connection={state.connection} />
              ) : row.kind === "approval-card" ? (
                <ApprovalCard
                  card={row.card}
                  bot={bot}
                  taskKey={task.key}
                  opened={opened}
                  enabled={sends && link.canApprove && fresh.current}
                />
              ) : row.kind === "approval" ? (
                draw(rowKey(row), row, [], () => (
                  <Txt
                    testID="pending-approval"
                    size={S["text-sm"]}
                    style={{ paddingHorizontal: 14 }}
                  >
                    {actionWords.STATE_WORDS.waitingForApproval}
                  </Txt>
                ))
              ) : row.kind === "activity" ? (
                draw(
                  rowKey(row),
                  row.running ?? row.finished ?? { text: row.text },
                  [
                    bot,
                    expanded(row.id),
                    runUnfolds(row, ending?.effort ?? null),
                    !obscured && (row.running ? lineOnScreen : onScreen.has(rowKey(row))),
                    // Only a finished run's line is held, so a running one isn't drawn again for it.
                    row.finished && actions.env?.drawn,
                  ],
                  () => (
                    <RunActivity
                      id={row.id}
                      taskKey={task.key}
                      line={row.running}
                      finished={row.finished}
                      text={row.text}
                      hasDetails={runUnfolds(row, ending?.effort ?? null)}
                      bot={bot}
                      open={expanded(row.id)}
                      onScreen={
                        !obscured && (row.running ? lineOnScreen : onScreen.has(rowKey(row)))
                      }
                      onToggle={toggleActivity}
                      held={actions.env}
                    />
                  ),
                )
              ) : (
                // Drawn again only when it or what it draws from changed (`MessageEnv.drawn`,
                // `ActionCards.drawn`), or a credential was learned since. A message in the outbox
                // is a new row each draw, so it is drawn every time. What a row acts in reads the
                // chat now (`useCurrent`), so a kept row holds nothing of an earlier draw.
                draw(
                  rowKey(row),
                  content,
                  [
                    ...details,
                    task.key,
                    generation,
                    row.kind === "files"
                      ? !obscured && visibleBotFiles.has(rowKey(row))
                      : !obscured && onScreen.has(rowKey(row)),
                    files?.drawnOn,
                    files?.canLoad,
                    row.kind === "files" && !!files?.onOpen,
                    row.kind === "action" || row.kind === "thought"
                      ? cards?.drawn
                      : actions.env?.drawn,
                    row.kind === "user" &&
                      row.replyTo?.text === null &&
                      actions.threads.get(row.replyTo.id)?.parent[0]?.item,
                    above,
                    below,
                    // The status line, again only when what it draws beside its words changes.
                    row.kind === "running" ? bot : null,
                    row.kind === "running" && line.onScreen,
                    ringed === rowKey(row),
                    reduce,
                    row.kind === "turn-error" || row.kind === "run-line" ? ending : null,
                    view,
                    mainChat?.bot.name,
                    mainChat?.key,
                    index === 0,
                  ],
                  () => (
                    <RowView
                      row={row}
                      taskKey={task.key}
                      onScreen={
                        row.kind === "files"
                          ? !obscured && visibleBotFiles.has(rowKey(row))
                          : onScreen.has(rowKey(row))
                      }
                      files={files}
                      actions={actions.env}
                      cards={cards}
                      column={{ above, below }}
                      line={line}
                      onEventDisclosureChange={eventDisclosureChanged}
                      shelf={shelf}
                      ring={ringed === rowKey(row) ? { reduce, done: unring } : undefined}
                      ending={ending}
                      messaged={{ view, onOpen }}
                      mainChat={
                        mainChat && {
                          name: mainChat.bot.name,
                          open: () =>
                            onOpen({ botId: mainChat.bot.id, key: mainChat.key, runId: null }),
                        }
                      }
                      first={index === 0}
                    />
                  ),
                )
              )}
              {parentId && count > 0 && (
                <Button
                  label={replyCount(count)}
                  hint="Opens the thread"
                  variant="quiet"
                  testID="thread-count-link"
                  style={{
                    alignSelf: row.kind === "user" ? "flex-end" : "flex-start",
                    minHeight: TOUCH.taskRow,
                  }}
                  onPress={() => actions.env?.openThread(parentId)}
                />
              )}
            </View>
          );
        })}
      </>
    );
  }

  const toEnd = () => {
    earlierAnchor.current = null;
    resumeAt.current = undefined;
    places?.delete(task.key);
    openedEvent.current = null;
    following.current = true;
    heading.current = !atEnd;
    returning.current = nextReturning(returning.current, { kind: "reader-scrolled" });
    scroller.current?.scrollToEnd({ animated: true });
  };

  const listed = state.tasksByBot[bot.id] ?? [];
  const taskCount = onTasks && !obscured ? otherTaskCount(bot.id, listed, task.key) : null;
  const vertical = useVerticalBar(!covered);
  useEffect(() => {
    if (!focusMore) return;
    const frame = requestAnimationFrame(() => setFocusMore(false));
    return () => cancelAnimationFrame(frame);
  }, [focusMore]);
  const back = redact(backLabel ?? `Back to ${bot.name}'s tasks`);
  const moreLabel = redact("More chat actions");
  const [offer, setOffer] = useState(() => ({
    number: 0,
    key: task.key,
    session: task.sessionId,
    at: menuGateway,
    obscured,
  }));
  if (
    offer.key !== task.key ||
    offer.session !== task.sessionId ||
    offer.at.target !== menuGateway.target ||
    offer.at.gatewayId !== menuGateway.gatewayId ||
    offer.obscured !== obscured
  )
    setOffer({
      number: offer.number + 1,
      key: task.key,
      session: task.sessionId,
      at: menuGateway,
      obscured,
    });
  const menu = {
    offer: offer.number,
    rows: chatMenuRows(taskCount, canShowInfo && !obscured, redact),
  };
  const chooseMore = (choice: ChatMenuChoice) => {
    const now = runtime.client.store.get();
    const at = gatewayStamp(now.connection);
    const latest = (now.tasksByBot[bot.id] ?? []).find((each) => each.key === task.key);
    if (
      choice.offer !== menu.offer ||
      at.target !== menuGateway.target ||
      at.gatewayId !== menuGateway.gatewayId ||
      (latest
        ? latest.sessionId !== task.sessionId
        : listed.some((each) => each.key === task.key)) ||
      !menu.rows.some((row) => row.id === choice.id)
    ) {
      if (!obscured) Alert.alert(redact(TASK_ACTION_WORDS.taskChanged));
      return;
    }
    if (!onInfo) Keyboard.dismiss();
    if (choice.id === "tasks") onTasks?.();
    else if (onInfo) onInfo(opened);
    else setInfo(true);
  };
  const faceState = chatFaceState(
    task,
    transcript,
    running?.kind === "running" ? running : runningWords(task, transcript, bot.name, fresh),
  );
  const reply = chatReplyIdentity(rows, transcript);
  const faceEnding = chatFaceEnding(transcript?.runs);
  const statusStrip = (compact = false) => (
    <View style={{ paddingHorizontal: S["space-3"] }}>
      <StatusStrip state={state} taskKey={task.key} phase={phase} retry={retry} compact={compact} />
    </View>
  );
  const frame = (
    <ScreenFrame
      rail={vertical}
      pane={sidebar && !sidebar.hidden ? "detail" : undefined}
      pointerEvents={showingInfo ? "none" : "auto"}
      accessibilityElementsHidden={showingInfo}
      importantForAccessibility={showingInfo ? "no-hide-descendants" : "auto"}

      style={{ flex: 1, backgroundColor: c.bg }}
    >
      <View
        style={{ flex: 1 }}
        onTouchStart={outside.tap}
        onLayout={({ nativeEvent }) => setChatHeight(nativeEvent.layout.height)}
      >
        {/* Reserve the notice's space before placing the blur below it. */}
        <ScrollView
          testID="chat-notice"
          keyboardShouldPersistTaps="handled"
          onLayout={({ nativeEvent }) => setNoticeHeight(nativeEvent.layout.height)}
          style={{
            flexGrow: 0,
            flexShrink: 0,
            maxHeight: windowHeight * 0.2,
            zIndex: 3,
            backgroundColor: c.bg,
          }}
        >
          {!obscured && statusStrip(tightChat)}
        </ScrollView>
        <View
          testID={compactHeader ? "chat-header-compact" : "chat-header-overlay"}
          pointerEvents="box-none"
          onLayout={
            compactHeader
              ? undefined
              : ({ nativeEvent }) => setHeaderHeight(nativeEvent.layout.height)
          }
          style={
            compactHeader
              ? undefined
              : {
                  position: "absolute",
                  top: noticeHeight,
                  left: 0,
                  right: 0,
                  zIndex: 1,
                }
          }
        >
          {!compactHeader && <ChatBackdrop />}
          <ChatHeader
            bot={bot}
            pose={faceState}
            reply={reply}
            ending={faceEnding}
            current={fresh.current && ready}
            visible={!obscured}
            vertical={vertical}
            duo={duo}
            compact={compactHeader}
            back={back}
            backMenu={backMenu}
            onBack={onBack}
            onProfile={canShowInfo ? onProfile : undefined}
            more={{
              menu,
              buttonLabel: moreLabel,
              focus: focusMore && !obscured,
              onChoose: ({ nativeEvent }) => chooseMore(nativeEvent),
            }}
            sidebar={sidebar}
            task={task.isMain ? undefined : task.title}
          />
        </View>
        <ScrollView
          ref={scroller}
          testID="transcript"
          accessibilityLabel="Conversation"
          // A drag puts the keyboard away; a tap on a message's button acts at once.
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            // The compact header's own padding parts it from the transcript.
            paddingTop: compactHeader ? 0 : readingTop + S["space-2"],
            paddingHorizontal: S["space-4"],
            paddingBottom: S["space-6"],
          }}
          scrollEventThrottle={64}
          onScroll={({ nativeEvent }) => {
            if (showingInfo) return;
            actions.scrolled();
            const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
            // Before the view has its height, nothing says where the reader is.
            if (layoutMeasurement.height === 0) return;
            const left = contentSize.height - (contentOffset.y + layoutMeasurement.height);
            const held = openedEvent.current;
            // Content that came in under a held event isn't followed, so the near-end
            // margin doesn't count there: the hold lasts until the reader is within a
            // point of the end. Otherwise leaving the margin ends the hold, though a
            // scroll event from before expansion can still report the old end.
            const end = left < (held?.newBelow ? 1 : NEAR_END);
            if (held?.newBelow ? end : !end && held?.positioned) openedEvent.current = null;
            if (end) heading.current = false;
            // What comes in can reach a scroll event before its own size change (#1286): a reader
            // no higher than where the following last held hasn't left the end, and it is still
            // followed. Up a point at a time, they leave it as one move does.
            const stayed = following.current && contentOffset.y >= followedAt.current - 1;
            following.current = (end || heading.current || stayed) && openedEvent.current === null;
            if (end || heading.current) followedAt.current = contentOffset.y;
            setAtEnd(end);
            scrollY.current = contentOffset.y;
            if (contentOffset.y < EARLIER_AT) askEarlier(false);
            place.current = keptPlace(
              returning.current,
              place.current,
              laidOut(),
              scrollY.current,
              readingTop,
            );
            look();
          }}
          onScrollEndDrag={({ nativeEvent }) => stopped(nativeEvent.contentOffset.y)}
          onMomentumScrollBegin={() => {
            moving.current = true;
          }}
          onMomentumScrollEnd={({ nativeEvent }) => {
            heading.current = false;
            stopped(nativeEvent.contentOffset.y);
          }}
          onScrollBeginDrag={() => {
            moving.current = true;
            // A drag on the way to the end stops the following now, not at the next scroll event.
            if (heading.current) following.current = false;
            heading.current = false;
            openedEvent.current = null;
            bringCard.current = false;
            resumeAt.current = undefined;
            // A message opened from Search that hasn't been brought in yet stays where it is.
            target.current = null;
            drags.current += 1;
            // With Reduce Motion the ring stays until the reader scrolls.
            if (reduce) setRinged(null);
            returning.current = nextReturning(returning.current, { kind: "reader-scrolled" });
          }}
          onLayout={({ nativeEvent }) => {
            const { y, width, height } = nativeEvent.layout;
            const top = y + readingTop;
            setViewHeight(height);
            const { top: previousTop, width: was, view, content } = extent.current;
            // A notice or a compact header can move the clear reading area. Keep the same
            // words at the same screen position, as far as the transcript can scroll.
            if (!showingInfo && height !== view && following.current) {
              scroller.current?.scrollToEnd({ animated: false });
            } else if (!showingInfo && view > 0 && was === width && top !== previousTop) {
              const y = Math.max(
                0,
                Math.min(content - height, scrollY.current + top - previousTop),
              );
              if (y !== scrollY.current) {
                scroller.current?.scrollTo({ y, animated: false });
                scrollY.current = y;
              }
            }
            extent.current = { ...extent.current, top, width, view: height };
            // A new width rewraps every message: go back to the reader's place.
            returning.current = nextReturning(returning.current, {
              kind: "resized",
              from: was,
              to: width,
              contentWidth: extent.current.contentWidth,
              following: following.current,
              place: place.current,
            });
            returnToPlace();
            settle();
            look();
            bringIntoView();
            bringTarget();
            revealField();
          }}
          onContentSizeChange={(contentWidth, height) => {
            setContentHeight(height);
            const grew = height > extent.current.content;
            extent.current = { ...extent.current, content: height, contentWidth };
            // A held event isn't followed, so content that comes in below it shows
            // Jump to latest, however near the end the hold left the reader.
            const held = openedEvent.current;
            if (grew && held?.positioned) {
              held.newBelow = true;
              setAtEnd(false);
            }
            // Closing can leave the reader at the end without a scroll event to say so.
            if (
              closedEvent.current &&
              openedEvent.current === null &&
              height - (scrollY.current + extent.current.view) < NEAR_END
            ) {
              following.current = true;
              followedAt.current = scrollY.current;
              setAtEnd(true);
            }
            closedEvent.current = false;
            returning.current = nextReturning(returning.current, {
              kind: "content-laid-out",
              width: contentWidth,
            });
            if (showingInfo && grew && following.current) {
              following.current = false;
              heading.current = false;
              setAtEnd(false);
            }
            if (!showingInfo && following.current)
              scroller.current?.scrollToEnd({ animated: false });
            else if (!showingInfo) returnToPlace();
            // The rows moved without a scroll (a message grew): once they have
            // reported, read the place again from where the view is.
            if (returning.current !== null) earlierAnchor.current = null;
            else {
              const opened = openedEvent.current;
              const anchor = earlierAnchor.current;
              requestAnimationFrame(() => {
                if (anchor && earlierAnchor.current === anchor) {
                  anchor.ready = true;
                  restoreEarlier();
                }
                if (opened !== null) showOpenedEvent(opened);
                place.current = keptPlace(
                  returning.current,
                  place.current,
                  laidOut(),
                  scrollY.current,
                  readingTop,
                );
              });
            }
            settle();
            bringIntoView();
            bringTarget();
            // A top already in view, or one the end it follows will show, asks with no scroll.
            const top = following.current
              ? Math.max(0, height - extent.current.view)
              : scrollY.current;
            // A prepend still has the old offset until its correction scrolls the view.
            if (!showingInfo && !earlierAnchor.current && top < EARLIER_AT) askEarlier(true);
          }}
        >
          <View
            testID={TRANSCRIPT_START}
            collapsable={false}
            onLayout={(event) => measure(TRANSCRIPT_START, event)}
            style={{ paddingBottom: S["space-2"] }}
          />
          {body}
          {setupAsk?.state === "unasked" && (
            <Empty
              title={setupAsk.firstMessage ? "Message not sent" : notAskedWords(redact(bot.name))}
              body={setupAsk.firstMessage ? redact(setupAsk.firstMessage) : null}
            >
              {setupAsk.job !== undefined && (
                <View testID="setup-ask-job" style={{ alignSelf: "stretch", gap: S["space-1"] }}>
                  <Txt accessibilityRole="header" weight="medium">
                    {JOB_ROW}
                  </Txt>
                  <Txt selectable color="text-muted">
                    {redact(setupAsk.job)}
                  </Txt>
                </View>
              )}
              <Button
                testID="ask-to-set-up"
                label={setupAsk.firstMessage ? "Retry" : askWords(redact(bot.name))}
                disabled={!online || !writes || !taskOpen}
                onPress={setupAsk.ask}
              />
            </Empty>
          )}
        </ScrollView>
        {/* Beside the card the run waits on, the pill only says so again, over its choices (#3222). */}
        {hasMessages &&
          !atEnd &&
          !cardOnScreen &&
          contentHeight > viewHeight &&
          quoteBack === null && (
            <JumpToLatest
              phrase={running?.kind === "running" ? running.text : null}
              onPress={toEnd}
              compact={tightChat}
              onHeight={setJumpHeight}
            />
          )}
        {quoteBack !== null && (
          <View
            pointerEvents="box-none"
            // Where Jump to latest sits, clear of the header's own Back.
            style={{
              position: "absolute",
              bottom: JUMP_BOTTOM,
              left: 0,
              right: 0,
              flexDirection: "row",
              justifyContent: "center",
              zIndex: 2,
            }}
          >
            <Button
              testID="quote-back"
              label={QUOTE_WORDS.back}
              onPress={() => {
                const box = boxes.current.get(quoteBack.key);
                scroller.current?.scrollTo({ y: (box?.y ?? 0) + quoteBack.offset, animated: true });
                setQuoteBack(null);
              }}
            />
          </View>
        )}
      </View>
      <KeyboardPadding>
        {actions.copying && (
          <Txt
            testID="copy-reading"
            size={S["text-sm"]}
            color="text-muted"
            style={{ paddingHorizontal: S["space-4"] }}
          >
            {MESSAGE_ACTION_WORDS.reading}
          </Txt>
        )}
        {hasComposer && (
          <Composer
            bot={bot}
            taskKey={task.key}
            transcript={transcript}
            connected={online}
            connection={state.connection}
            opened={opened}
            wait={wait}
            draft={task.key}
            answersHere={here}
            answer={answering}
            onSeparate={previewId ? () => switchAnswer(previewId, false) : undefined}
            autoFocus={autoFocus}
            replyToId={actions.replying?.messageId ?? null}
            quote={actions.replying}
            focusAt={focusAt}
            outside={outside}
            replyPreview={
              previewId ? (
                <ReplyBar
                  answer={
                    // The card shows the question: the bar only says what Send answers.
                    answering
                      ? { title: redact(`Answering ${bot.name}`) }
                      : { title: "Unsent answer", text: "This question is unavailable." }
                  }
                  disabled={sendingAnswer}
                  onClear={() => switchAnswer(previewId, false)}
                />
              ) : answerMode && !extras && !filesAttached ? (
                <Button
                  testID="answer-resume"
                  style={{ minHeight: TOUCH.taskRow }}
                  small
                  label="Answer"
                  disabled={sendingAnswer}
                  onPress={() => switchAnswer(answerMode.card.id, true)}
                />
              ) : (
                actions.replying && (
                  <ReplyBar target={actions.replying} onClear={() => actions.clearReply()} />
                )
              )
            }
            fieldLines={tightChat ? 1 : undefined}
            fieldShortfall={
              hasMessages && jumpHeight > 0 && viewHeight > 0
                ? jumpShortfall(viewHeight, readingTop, jumpHeight)
                : undefined
            }
            notice={composerNotice}
            onNotice={keepComposerNotice}
            onStarted={(replied) => replied && actions.clearReply(replied)}
            onSent={(replied, messageId, chosen) => {
              toEnd();
              if (replied) actions.clearReply(replied);
              if (chosen) actions.sent(messageId, chosen);
            }}
          />
        )}
      </KeyboardPadding>
      {!hasComposer && (
        <ScrollView
          testID="read-only-scroll"
          style={{ flexGrow: 0, maxHeight: "35%" }}
          keyboardShouldPersistTaps="handled"
        >
          <Access
            connection={state.connection}
            botName={bot.name}
            testID="read-only"
            style={{ marginHorizontal: S["space-4"], marginBottom: S["space-2"] }}
          />
        </ScrollView>
      )}
      {actions.sheet}
      {actions.renderThread(shownRows)}
    </ScreenFrame>
  );
  const conversation = (
    <FileLinksContext.Provider value={fileLinks}>
      <QuoteJumpContext.Provider value={quoteJumps}>{frame}</QuoteJumpContext.Provider>
    </FileLinksContext.Provider>
  );

  return (
    <View style={{ flex: 1 }}>
      {vertical && !showingInfo && (
        <VerticalBar
          focusItem={focusMore ? "chat-more" : undefined}
          actions={chatBarActions(back, onBack, moreLabel, menu, chooseMore, backMenu, sidebar)}
        />
      )}
      {backSwipe ? (
        <BackLayer shown={!showingInfo} reveal={infoReveal}>
          <SwipeBack {...backSwipe} onBack={obscured || sidebar ? undefined : onBack}>
            {conversation}
          </SwipeBack>
        </BackLayer>
      ) : (
        conversation
      )}
      {showingInfo && (
        <TaskInfo
          state={state}
          opened={opened}
          task={task.isMain ? { ...task, title: bot.name } : task}
          bot={bot}
          transcript={transcript}
          status={statusStrip()}
          onClose={closeInfo}
          left={backSwipe?.left ?? 0}
          onPreviewChat={backSwipe ? setInfoReveal : undefined}
        />
      )}
    </View>
  );
}

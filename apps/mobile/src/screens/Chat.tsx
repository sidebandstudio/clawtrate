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
// explanation with its request for access (`Access`). In someone else's chat on an engine several
// people share, or on a device nobody marked, whose it is stands there instead, with New chat or
// Mark as yours and Stop (`OthersChat`), and nothing in the chat writes. Nothing shown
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
// With a team, someone else's name stands over the first of their messages in a row (`withTeam`).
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
  activeRun,
  isActive,
  LIVE_UPDATES_NOT_STARTED,
  makeBotMainChat,
  takesAnswer,
  sameStamp,
  widgetsByRun,
  type ActionCall,
  type Bot,
  type ClawtrateState,
  type GatewayStamp,
  type OutgoingMessage,
  type ReadingContext,
  type ReplyQuote as SentQuote,
  type Step,
  type Task,
  type WidgetSummary,
} from "@clawtrate/core";
import { runningTurn } from "@clawtrate/engine-client";
import { teamTitle } from "../presentation/bot-teams.ts";
import { tasksToCome } from "../presentation/access.ts";
import { useTeamHistory, useTeamRead } from "../../../../packages/ui/src/team-chat/reads.ts";
import { OPEN_CHAT_WORDS, TEAM_CHAT_WORDS } from "../../../../packages/ui/src/team-chat/words.ts";
import { whoMaySee } from "../../../../packages/ui/src/team-chat/at-team.ts";
import { CUT_WORDS } from "../../../../packages/ui/src/message-words.ts";
import {
  liveRead,
  recordedRunEffort,
  recordRunEffort,
  runEffortKey,
  useRunEffortsVersion,
} from "../../../../packages/ui/src/task-model.ts";
import { MESSAGE_ACTION_WORDS } from "../presentation/message-actions.ts";
import {
  CONVERSATION_WORDS as W,
  emptyBody,
  opensAtLatest,
} from "../presentation/conversation-words.ts";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  offsetFor,
  readingPlace,
  revealOffset,
  resized,
  rewrapped,
  type Rewrap,
  type ReadingPlace,
  type RowBox,
} from "../presentation/reading-place.ts";
import { KeyboardAwareLegendList } from "@legendapp/list/keyboard";
import type { LegendListRef } from "@legendapp/list/react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import {
  AccessibilityInfo,
  Alert,
  findNodeHandle,
  Keyboard,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { ClockRow, ScreenFrame, useScreenInsets } from "../components/ScreenFrame.tsx";
import { SettledChat } from "../components/SettledChat.tsx";
import type { GoneChat } from "../../../../packages/ui/src/gone-chat.ts";
import { RoutineEditor } from "../components/RoutineEditor.tsx";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { newDraft, type Draft } from "../../../../packages/ui/src/routines/draft.ts";
import { routineBotOf } from "../../../../packages/ui/src/routines/runnable.ts";
import {
  actionKey,
  readView,
  viewKeys,
  writeView,
} from "../../../../packages/ui/src/actions/view-state.ts";
import { itemOf } from "../../../../packages/ui/src/search/rules.ts";
import {
  askWords,
  JOB_ROW,
  notAskedWords,
  type SetupAsk,
} from "../../../../packages/ui/src/bots/setup-ask.ts";
import { BotFile, BotFiles } from "../components/BotFiles.tsx";
import { ChatFileLinks } from "../components/ChatFileLinks.tsx";
import { ServiceCard, useServiceCards } from "../components/ServiceCard.tsx";
import { ApprovalCard } from "../components/ApprovalCard.tsx";
import { AppTag } from "../components/AppTile.tsx";
import { Composer, type AppEdit, type ComposerNotice } from "../components/Composer.tsx";
import { useKeyboardHeight, useOutside } from "../components/ComposerMenu.tsx";
import { mayMove, useInFront, useReduceMotion } from "../components/motion.ts";
import { ChatHeader, TitlePill } from "../components/ChatHeader.tsx";
import { NavBar, useNavBar } from "../components/NavBar.tsx";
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
import { BotProposal, type SetUpBot } from "../components/BotProposal.tsx";
import { BriefProposal } from "../components/BriefProposal.tsx";
import { BotLine, SettingChangeLine } from "../components/BotLine.tsx";
import { SystemLine } from "../components/SystemLine.tsx";
import { DraftCard } from "../components/DraftCard.tsx";
import {
  MessagedCard,
  OpenExchange,
  type FoundCard,
  type OpenTarget,
} from "../components/MessagedCard.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { sentThreadLinks } from "../markdown.ts";
import { ThreadLinksContext } from "../thread-links.ts";
import {
  AppFieldContext,
  type AppField,
  type AppFieldReport,
  createFileLinks,
  ChatInFrontContext,
  FileLinksContext,
  ShowPageContext,
} from "../file-links.ts";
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
import { OthersChat, useMarkOffered } from "../components/OthersChat.tsx";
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
import { NeedsSubscriptionLine } from "../components/WhereItWorks.tsx";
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
import { WidgetCard } from "../components/WidgetCard.tsx";
import { MemoryReceipt } from "../components/MemoryReceipt.tsx";
import {
  RunRecord,
  SkippedRoutine,
  StopNote,
  TurnError,
  type EndingEnv,
} from "../components/RunEnd.tsx";
import { RunActivity } from "../components/RunActivity.tsx";
import { ThoughtLine } from "../components/ThoughtLine.tsx";
import { Button, EmptyPane, say, Txt } from "../components/ui.tsx";
import { useGatewayRead, useOpenedOn } from "../gateway-read.ts";
import { generationOf } from "../host/secrets.ts";
import { redactCall, scrubAction } from "../presentation/action-details.ts";
import {
  createKeyedView,
  createMessagedCards,
  messagedKey,
  messagedView,
  receivedView,
  routineView,
  type MessagedEnv,
  type MessagedView,
} from "../presentation/messaged.ts";
import {
  chatHere,
  COMPOSER_WORDS,
  chatStop,
  composerView,
  elsewhere,
  fieldMaxHeight,
  refusalWords,
  sendWait,
  waitWords,
} from "../presentation/composer.ts";
import { draftParts } from "../presentation/draft-card.ts";
import { createKept, createKeyedDrawn, createLast } from "../presentation/kept.ts";
import {
  BackLayer,
  SwipeBack,
  type BackReveal,
  type SwipeBackProps,
} from "../components/SwipeBack.tsx";
import { changesHere, modelChanges } from "../presentation/task-model.ts";
import type { Attachment } from "../task-files.ts";
import { Exchange } from "./Exchange.tsx";
import { TaskInfo } from "./TaskInfo.tsx";
import { watchMachine } from "../engine.ts";
import { useRuntime } from "../runtime.ts";
import { accessibilitySize, S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { canLoadHere } from "../presentation/bot-files.ts";
import { rowsOnScreen } from "../presentation/sent-files.ts";
import {
  failureInChat,
  refreshNoteShown,
  refreshNoteWords,
  type SyncPhase,
} from "../presentation/strip.ts";
import type { ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { liveFlags, taskInSync } from "../../../../packages/ui/src/live-flags.ts";
import { useQuickSteps } from "../../../../packages/ui/src/actions/quick-steps.ts";
import { currentRun, goesUnsaid, STILL_SENDING_MS } from "../../../../packages/ui/src/live.ts";
import { useNothingNew } from "../../../../packages/ui/src/nothing-new.ts";
import { allowedOn, engineMachine } from "../../../../packages/ui/src/format.ts";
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
import {
  othersRows,
  holdsOf,
  withOutgoing,
  withTeam,
  type OutgoingRow,
  type ShownRow,
} from "../presentation/outbox.ts";
import {
  answeredThere,
  listedTask,
  needsApproval,
  recipientTask,
  thereLine,
  waitsHere,
} from "../../../../packages/ui/src/cards/model.ts";
import { oldestPending, openCards } from "../../../../packages/ui/src/cards/placement.ts";
import { answerTarget, CLOSED_SECRET, questionKey } from "../question-drafts.ts";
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
      status: redact(row.status),
      caption: row.caption && redact(row.caption),
      reason: row.reason && redact(row.reason),
      files: row.files.map((file) => ({ ...file, fileName: redact(file.fileName) })),
      ...(row.named === undefined ? {} : { named: redact(row.named) }),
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
  if (row.kind === "team-request" || row.kind === "messaged" || row.kind === "received") return row;
  if (row.kind === "user")
    return {
      ...row,
      text: redact(row.text),
      ...(row.question === undefined ? {} : { question: redact(row.question) }),
      files: row.files.map((file) => ({ ...file, fileName: redact(file.fileName) })),
      ...(row.named === undefined ? {} : { named: redact(row.named) }),
    };
  if (row.kind === "files")
    return { ...row, files: row.files.map((file) => ({ ...file, name: redact(file.name) })) };
  if (row.kind === "running") return { ...row, text: redact(row.text), name: redact(row.name) };
  if (row.kind === "engine-line")
    return {
      ...row,
      ...(row.branch && { branch: { ...row.branch, title: redact(row.branch.title) } }),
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
  if (row.kind === "bot-line" || row.kind === "brief-proposal" || row.kind === "bot-proposal")
    return row;
  // Undo sends the item's own words: `MemoryReceipt` scrubs only what it shows.
  if (row.kind === "memory-receipt") return row;
  // The model is the gateway's text, and the record shows it.
  if (row.kind === "run-line")
    return {
      ...row,
      head: redact(row.head),
      problems: redact(row.problems),
      text: redact(row.text),
      model: row.model && redact(row.model),
    };
  return { ...row, text: redact(row.text) };
}

/**
 * Within this distance of the end, a move the reader didn't make keeps following, as when the
 * keyboard rises. A drag or its momentum stops following at a point away (#3402).
 */
const NEAR_END = 96;

/** Within this distance of the top, the page before what is shown is read: the desktop's. */
const EARLIER_AT = 400;

/**
 * How long a page above keeps the message being read pinned. The list measures the new rows and
 * drops the old top stamp over several layouts, the last some way past half a second (#3400).
 */
const PIN_MS = 1000;

/** The transcript's start: the first of the rows whose places are kept, and where the checks scroll up to. */
const TRANSCRIPT_START = "transcript-start";
/** A row's key: an action's, a thought's and a Messaged card's by its run too (`actionKey`). */
const rowId = (row: ConversationRow) =>
  `${row.kind}:${
    row.kind === "action"
      ? actionKey(row.calls[0]!)
      : row.kind === "messaged"
        ? actionKey({ id: row.callId, runId: row.runId })
        : row.kind === "thought"
          ? actionKey(row.thought.segments[0]!)
          : row.id
  }`;

// A gateway history index changes on prepend. Keep the block within a reply or the place
// of its files so we can find the same row after the move.
function historyKey(row: ConversationRow) {
  const key = rowId(row);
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

/**
 * Where a chat opens: a message Search found, or the card of the run a Messaged card named; or
 * where it goes: the page Show page names, by its first version.
 */
type MessageGoal = { messageId: string; said: string; query?: string };
type Goal = MessageGoal | { runId: string } | { page: string; said: string };

/**
 * An event the reader opened, whether they were at the end when they did, and whether content
 * came in below it while it was held.
 */
type OpenedEvent = {
  key: string;
  toggleY: number | null;
  positioned: boolean;
  following: boolean;
  newBelow: boolean;
};

/**
 * The messages on their way that have gone `STILL_SENDING_MS` with nothing said of them, each
 * timed from when it began to (`goesUnsaid`), as the Mac's bubble times its own.
 */
function useStillSending(
  outbox: readonly OutgoingMessage[] | undefined,
  connected: boolean,
): ReadonlySet<string> {
  const going = (outbox ?? [])
    .flatMap((message) => (goesUnsaid(message, connected) ? [message.id] : []))
    .join("\n");
  const since = useRef(new Map<string, number>());
  const [still, setStill] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const at = Date.now();
    const ids = going === "" ? [] : going.split("\n");
    since.current = new Map(ids.map((id) => [id, since.current.get(id) ?? at]));
    // One that stopped going unanswered starts from nothing if it goes so again.
    setStill((was) =>
      [...was].every((id) => ids.includes(id)) ? was : new Set(ids.filter((id) => was.has(id))),
    );
    const timers = [...since.current].map(([id, from]) =>
      setTimeout(
        () => setStill((was) => (was.has(id) ? was : new Set(was).add(id))),
        from + STILL_SENDING_MS - at,
      ),
    );
    return () => timers.forEach(clearTimeout);
  }, [going]);
  return still;
}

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
      files={(words) => (
        <SentFiles taskKey={taskKey} messageKey={row.id} files={row.files} onScreen={onScreen}>
          {words}
        </SentFiles>
      )}
      note={shelf?.notes.get(row.id) ?? null}
      onAction={(command, to) => shelf?.act(row.id, command, to)}
    />
  );
}

/**
 * With a team, who sent someone else's message, small over the first of theirs in a row, as the
 * desktop's chat names them; VoiceOver reads it before the message.
 */
function SentBy({ name }: { name: string }) {
  return (
    <Txt
      testID="message-from"
      size={S["text-xs"]}
      color="text-muted"
      style={{ textAlign: "right", paddingHorizontal: 14, marginBottom: 4 }}
    >
      {name}
    </Txt>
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
  closedEvent: { current: boolean };
  /** While an opened event is held, the list follows no end. */
  hold: (held: boolean) => void;
  /** The row stays where it is on screen as it grows or shrinks; `held` while it is open. */
  keep: (key: string, held: boolean) => void;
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
      at.hold(true);
      if (positioned) at.keep(key, true);
    } else {
      if (at.openedEvent.current?.key === key) {
        at.openedEvent.current = null;
        at.hold(false);
      }
      at.closedEvent.current = true;
      if (positioned) at.keep(key, false);
    }
  };
}

/**
 * The ring on a message opened from Search (search.md §9): 2 points of `--accent-line` that fade
 * after 2 seconds, or with Reduce Motion stay until the reader scrolls. A mark, never text.
 */
function Ring({ reduce, done }: { reduce: boolean; done: () => void }) {
  const { c } = useTheme();
  const opacity = useSharedValue(1);
  // The chat draws again often while a reply streams: only Reduce Motion changing restarts the fade.
  const faded = useRef(done);
  useEffect(() => {
    faded.current = done;
  });
  useEffect(() => {
    if (reduce) return;
    const end = () => faded.current();
    opacity.set(
      withDelay(
        RING_MS,
        withTiming(0, { duration: 200 }, (finished) => {
          if (finished) scheduleOnRN(end);
        }),
      ),
    );
    return () => cancelAnimation(opacity);
  }, [reduce, opacity]);
  const fading = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  return (
    <Animated.View
      testID="message-ring"
      pointerEvents="none"
      style={[
        {
          position: "absolute",
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          borderRadius: S["radius-lg"],
          borderWidth: 2,
          borderColor: c["accent-line"],
        },
        fading,
      ]}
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
  rowKey = rowId(row),
  onEventDisclosureChange,
  shelf,
  ring,
  ending,
  messaged,
  mainChat,
  setUpBot,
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
  rowKey?: string;
  onEventDisclosureChange?: DisclosureChange;
  /** The message opened from Search: its bubble's ring, and how long it stays (`Ring`). */
  ring?: { reduce: boolean; done: () => void } | undefined;
  /** What a run's ending acts in, and the effort each run asked for (`RunEnd.tsx`). */
  ending?: { env: EndingEnv; effort: (runId: string) => string | null };
  /** A message between bots: its card's view, and what "Open in <bot>" does. */
  messaged?: {
    view: MessagedView | null;
    requests?: ReactNode;
    onOpen: ((target: OpenTarget) => void) | null;
    found?: FoundCard | undefined;
  };
  /** A `make_bot` call that failed outside its bot's main chat: that bot, and opening the chat. */
  mainChat?: { name: string; open: () => void } | null;
  /** "Set it up" on a bot's suggestion of a new bot. */
  setUpBot?: SetUpBot | undefined;
  /** The row starts the transcript. */
  first?: boolean;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const toggled = (open: boolean) => onEventDisclosureChange?.(rowKey, open, null, true);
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
            <QuestionQuote
              taskKey={taskKey}
              rowKey={rowKey}
              question={row.question}
              onToggle={toggled}
            />
          ) : (
            row.replyTo && <ReplyQuote reference={row.replyTo} env={actions} />
          )}
          {row.app && <AppTag id={row.app} />}
          {row.quotes && <SentReplyQuotes messageKey={row.id} quotes={row.quotes} />}
          {row.named !== undefined && <SentBy name={row.named} />}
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
          sentAt={row.sentAt}
          renderDocument={
            files &&
            ((file, place) => (
              <BotFile
                key={file.artifactId}
                taskKey={taskKey}
                file={file}
                place={place}
                {...files}
                onScreen={onScreen}
                fill={false}
              />
            ))
          }
          onScreen={onScreen}
        >
          {bubble}
        </SentFiles>
      );
      return (
        <View style={{ gap: 6 }}>
          {quote}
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
          {row.named !== undefined && <SentBy name={row.named} />}
          <MessageOut row={row} taskKey={taskKey} onScreen={onScreen} shelf={shelf} />
        </ThreadLinksContext.Provider>
      );
    case "ending":
      return <StopNote row={row} env={ending?.env} />;
    case "turn-error":
      return ending ? <TurnError row={row} env={ending.env} onToggle={toggled} /> : null;
    case "run-line":
      return <RunRecord row={row} effort={ending?.effort(row.runId) ?? null} />;
    case "memory-receipt":
      return <MemoryReceipt row={row} taskKey={taskKey} />;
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
                    selectable={row.streaming !== true}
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
            selectable={row.streaming !== true}
            onSelectQuote={
              row.streaming !== true && !row.cut && messageId && actions?.canQuote
                ? (passage) => actions.quotePassage(messageId, row.id, shown, passage)
                : null
            }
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
        <View>
          <BotFiles
            taskKey={taskKey}
            files={row.files}
            drawnOn={files.drawnOn}
            canLoad={files.canLoad}
            onOpen={files.onOpen}
            onScreen={onScreen}
          />
          {ringed}
        </View>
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
            requests={messaged.requests}
            found={messaged.found}
            viewKey={messagedKey(row)}
            taskKey={taskKey}
            cards={cards ?? null}
            held={actions}
            column={row.kind === "messaged" ? column : { above: false, below: false }}
            files={files}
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
    case "engine-line": {
      const { branch, botId } = row;
      return (
        <EngineLine
          words={row}
          open={
            branch && botId && messaged?.onOpen
              ? () =>
                  messaged.onOpen?.({
                    botId,
                    key: branch.taskId,
                    messageId: branch.messageId,
                    runId: null,
                  })
              : undefined
          }
        />
      );
    }
    case "brief-proposal":
      return <BriefProposal key={row.line.proposalId} row={row} taskKey={taskKey} />;
    case "bot-proposal":
      return <BotProposal row={row} setUp={setUpBot} />;
    case "bot-line":
      return <BotLine line={row.line} maker={row.maker} makerId={row.makerId} />;
    case "event":
      return row.missedRun && ending ? (
        <SkippedRoutine line={row.missedRun} fallback={row.text} env={ending.env} />
      ) : (
        <SystemLine line={row.text} />
      );
    case "running":
      return line ? <StatusLine line={row} bot={line.bot} onScreen={line.onScreen} /> : null;
  }
}

function BotRequests({
  part,
  opened,
  enabled,
  onFieldFocus,
  onOpenTask,
}: {
  part:
    | Extract<ShownRow, { kind: "team-request" }>["part"]
    | Extract<MessagedView["back"], { kind: "requests" }>;
  opened: GatewayStamp;
  enabled: boolean;
  onFieldFocus: (row: FieldRow | null) => void;
  onOpenTask?: ((target: OpenTarget) => void) | undefined;
}) {
  const { send, redact, client } = useRuntime();
  const { taskKey: key, botId } = part.ask;
  const state = useSyncExternalStore(watchMachine(client.store), client.store.get);
  const { connection } = state;
  const bot = state.bots.find((bot) => bot.id === botId);
  const task = listedTask(state, botId, key);
  const [held, setHeld] = useState<boolean | null>(null);
  const wait = sendWait(opened, state);
  const pending = part.kind !== "request" && !!task && wait !== "elsewhere";
  // Answer on the helper's live session. The team history only holds a copy of the card.
  useEffect(() => {
    if (!pending) return;
    let live = true;
    setHeld(null);
    let ours = false;
    // One that failed holds nothing: closing it would let go of another card's.
    const release = () => void send({ type: "closeSession", key, preview: true }).catch(() => {});
    void send({ type: "openSession", key, preview: true }).then(
      () => {
        if (!live) return release();
        ours = true;
        setHeld(true);
      },
      () => live && setHeld(false),
    );
    return () => {
      live = false;
      // At once: a chat opened in the same moment must not take over this preview.
      if (ours) release();
    };
  }, [send, key, pending]);
  const transcript = state.transcripts[key];
  const ready =
    held === true && taskInSync(state, key) && transcript?.error !== LIVE_UPDATES_NOT_STARTED;
  const stood = part.kind === "requests" ? undefined : part.ask.stand?.run;
  const runId = part.kind === "requests" ? part.ask.runId : stood?.id;
  const run = transcript?.runs.find((run) => run.id === runId) ?? stood;
  const name = redact(bot?.name ?? "A removed bot");
  const entries =
    part.kind === "request"
      ? [part.entry]
      : pending && held && transcript && transcript.status !== "error"
        ? openCards(transcript)
            .map(({ kind, id }) =>
              kind === "question"
                ? { kind, card: transcript.questions.find((card) => card.id === id)! }
                : {
                    kind: "approval" as const,
                    card: transcript.approvals.find((card) => card.id === id)!,
                  },
            )
            .filter(({ card }) => card.runId === runId)
        : [];
  const note =
    wait === "elsewhere"
      ? waitWords(wait, connection)
      : pending && (held === false || transcript?.status === "error")
        ? needsApproval(name)
        : pending && !entries.length && !ready
          ? "Loading…"
          : null;
  return (
    <View
      testID={part.kind === "requests" ? "bot-requests" : "team-request"}
      style={{ gap: S["space-2"] }}
    >
      <Txt size={S["text-sm"]} accessibilityRole="header">
        {name}
      </Txt>
      {note && (
        <Txt size={S["text-sm"]} color="text-muted">
          {note}
        </Txt>
      )}
      {bot &&
        entries.map((entry) => {
          if (entry.kind === "question")
            return (
              <QuestionCard
                key={entry.card.id}
                card={entry.card}
                botName={bot.name}
                taskKey={key}
                connection={connection}
                opened={opened}
                wait={ready ? wait : (wait ?? "waiting")}
                run={run ?? undefined}
                onFieldFocus={onFieldFocus}
                othersChat={
                  !task || !chatHere(task, connection, false).writes || !takesAnswer(entry.card)
                }
              />
            );
          const { card } = entry;
          return part.kind === "requests" && answeredThere(card) ? (
            <Txt key={card.id} size={S["text-sm"]} color="text-muted">
              {redact(thereLine(card, bot, connection))}
            </Txt>
          ) : (
            <ApprovalCard
              key={card.id}
              card={card}
              bot={bot}
              taskKey={key}
              opened={opened}
              enabled={ready && enabled && connection.canApprove && wait === null}
              connection={connection}
            />
          );
        })}
      {pending && bot && onOpenTask && (
        <Button
          variant="quiet"
          label={redact(OPEN_CHAT_WORDS.open(bot.name))}
          onPress={() => onOpenTask({ botId, key, runId: null })}
        />
      )}
    </View>
  );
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
  footGap,
}: {
  phrase: string | null;
  onPress: () => void;
  compact: boolean;
  onHeight: (height: number) => void;
  footGap: number;
}) {
  const { c, scheme } = useTheme();
  const large = stacked(useWindowDimensions().fontScale);
  const gutter = large ? S["space-2"] : 0;
  const label = compact ? W.jumpToLatest : (phrase ?? W.jumpToLatest);
  return (
    // It rides on the keyboard with the composer below it.
    <KeyboardStickyView
      offset={{ opened: footGap }}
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
    </KeyboardStickyView>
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
  edit,
  at = null,
  backLabel,
  backMenu,
  places,
  resume,
  service,
  question,
  onOpenTask,
  onTasks,
  onInfo,
  onProfile,
  onRules,
  onNewChat,
  onOwnMark,
  onSetUpBot,
  arrive = null,
  covered = false,
  syncPhase: phase = "none",
  setupAsk = null,
  backSwipe,
  sidebar,
  duo = false,
  gone = null,
}: {
  state: ClawtrateState;
  bot: Bot;
  task: Task;
  /** It left the engine's list while it was open here: what became of it. */
  gone?: GoneChat | null;
  now: number;
  onBack: () => void;
  /** The task has been read as of what it now shows. */
  onRead: (task: Task) => void;
  /** The composer has focus as the chat opens: a task just created. */
  autoFocus?: boolean;
  edit?: AppEdit | undefined;
  /** A message opened from Search, and what VoiceOver hears once it is in view. */
  at?: MessageGoal | null;
  /** Where Back goes, in words, when not to the bot's tasks: Search, for a task it opened. */
  backLabel?: string;
  backMenu?: MenuActions | undefined;
  places?: Map<string, ReadingPlace> | undefined;
  resume?: boolean;
  question?: string | null | undefined;
  service?: string | undefined;
  /** "Open in <bot>" on a card: the task it names. */
  onOpenTask?: (target: OpenTarget) => void;
  onTasks?: (() => void) | undefined;
  /** Task info beside the chat: at a file, or at a Model page, the chat's own or its bot's. */
  onInfo?: ((opened: GatewayStamp, file?: Attachment, model?: "task" | "bot") => void) | undefined;
  onProfile?: (() => void) | undefined;
  /** Opens the bot's Rules page. */
  onRules?: (() => void) | undefined;
  /** Starts this person's own chat with the bot, from someone else's. */
  onNewChat?: (() => void) | undefined;
  /** Opens this device's row in Settings, where it can be marked as the owner's. */
  onOwnMark?: (() => void) | undefined;
  /** Opens New bot filled in from a bot's suggestion. */
  onSetUpBot?: SetUpBot | undefined;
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
    /** Why the engine refused its last send, in its words. */
    refused?: string;
    ask: () => void;
  } | null;
  backSwipe?: SwipeBackProps;
}) {
  const runtime = useRuntime();
  const { send, redact, redactExcerpt = redact, readOn } = runtime;
  const { c } = useTheme();
  const transcript = state.transcripts[task.key];
  const rowKey = state.connection.engine ? rowId : historyKey;
  // On the engine, its machine's name, said where the gateway was.
  const machine = engineMachine(state.connection);
  // Each row scrubbed once for the credentials known now, and each row as last drawn: a draw
  // while a reply streams scrubs and draws again only what changed (`presentation/kept.ts`).
  const [scrubbed] = useState(() => createKept<ShownRow, ShownRow>());
  const [liveCalls] = useState(() => createKept<Step, ActionCall>());
  const [drawn] = useState(() => createKeyedDrawn<ReactNode>());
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
  const scroller = useRef<LegendListRef>(null);
  const writes = canOperate(state.connection);
  const marks = useMarkOffered(
    (task.cantWrite === true || state.connection.onlyReads === true) && task.whose === undefined,
    state.connection,
  );
  const may = chatHere(task, state.connection, marks && onOwnMark !== undefined);
  const composes = writes || runtime.sample !== undefined;
  const hasComposer = composes && may.writes;
  // The composer's notice, kept while it is gone with the connection.
  const [composerNotice, keepComposerNotice] = useState<ComposerNotice | null>(null);
  // A touch on the chat above the composer closes its "/" or "@" menu.
  const outside = useOutside();
  const savedPlace = resume && !at && !arrive ? places?.get(task.key) : undefined;
  // Pending until the saved passage is in place in the loaded conversation, not the loading view
  // (#3400). Meanwhile the list follows no end, and offsets it reports on the way say nothing.
  const resumeAt = useRef(savedPlace);
  const [restoring, setRestoring] = useState(savedPlace !== undefined);
  const endRestore = () => {
    resumeAt.current = undefined;
    setRestoring(false);
  };
  const [startAtEnd] = useState(
    () => !savedPlace && !question && !service && opensAtLatest(at, arrive),
  );
  // The list owns following, even during a jump: a scroll event can include a new
  // reply before its size change (#1286). Only a reader's drag interrupts the jump.
  const following = useRef(startAtEnd);
  // A tap on the status line is bringing its card into view, to this place: until the scroll
  // settles there or the reader takes over, nothing it passes near the end follows the end.
  const openedEvent = useRef<OpenedEvent | null>(null);
  const [holding, setHolding] = useState(false);
  // Re-enabling follow on return from Task info would take the reader past an unseen reply.
  const [unseenAt, setUnseenAt] = useState<number | null>(null);
  // An event was closed: once the content shrinks, a reader left at the end follows it.
  const closedEvent = useRef(false);
  const [atEnd, setAtEnd] = useState(startAtEnd);
  const [transcriptFits, setTranscriptFits] = useState(true);
  const [viewHeight, setViewHeight] = useState(0);
  // Jump to latest's height once it has shown: the transcript keeps that room above the composer.
  const [jumpHeight, setJumpHeight] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(0);
  const navBar = useNavBar();
  const [chatHeight, setChatHeight] = useState(0);
  const chatHeightRef = useRef(0);
  const [noticeHeight, setNoticeHeight] = useState(0);
  const { height: windowHeight, fontScale } = useWindowDimensions();
  const keyboardHeight = useKeyboardHeight();
  // The composer rides on the keyboard, which covers the screen's foot below the composer too.
  const footGap = useScreenInsets().bottom;
  // What the keyboard and the composer riding on it cover of the chat above the composer.
  const keyboardInset = Math.max(0, keyboardHeight - footGap);
  const [footHeight, setFootHeight] = useState(0);
  const [fixedParts, setFixedParts] = useState<Readonly<Record<string, number>>>({});
  const fixPart = useCallback(
    (part: string, height: number) =>
      setFixedParts((all) => (all[part] === height ? all : { ...all, [part]: height })),
    [],
  );
  const underfoot = hasComposer ? footHeight + footGap : 0;
  // Leave a reading area beside the keyboard, even with a multi-line draft at AX5.
  const short = stacked(fontScale) && keyboardHeight > 0 && windowHeight - keyboardHeight < 480;
  const tightChat = duo && short;
  // Where each row sits in its cell of the list, and the reader's place among the rows.
  const boxes = useRef(new Map<string, { y: number; width: number; height: number }>());
  const extent = useRef({ view: 0, content: 0 });
  const visibleHeight = () => Math.max(0, extent.current.view - keyboardInset);
  const place = useRef<ReadingPlace | null>(null);
  const rewrap = useRef<Rewrap>({ view: 0, content: 0, place: null });
  const scrollY = useRef(0);

  // The page before what is shown, read as the reader nears the top, one read at a time. By itself,
  // with no scroll, only once for each first message: a read that brought nothing isn't repeated.
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const askingEarlier = useRef(false);
  const askedEarlierFor = useRef<string | null>(null);
  const measuredFirst = useRef<string | null>(null);
  // An item's id ends in its place in the history, which rows added above change.
  const firstItem = transcript?.items[0]?.id.replace(/:\d+$/, "") ?? "";
  /** With no scroll, once the view, the content and where the chat opens are known, in any order. */
  const earlierByItself = () => {
    measuredFirst.current = firstItem;
    const { view, content } = extent.current;
    if (showingInfo || !view || !content || resumeAt.current) return;
    // A prepend still reports the old offset until the list moves the reader with the page.
    if (content - visibleHeight() < EARLIER_AT) askEarlier(true);
  };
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

  const team = task.teamChat && state.botTeams?.find((each) => each.id === task.teamChat!.teamId);
  const title = teamTitle(state.botTeams, task);
  const bridge = useMemo(
    () => ({
      getState: runtime.client.store.get,
      subscribe: runtime.client.store.subscribe,
      invoke: send,
    }),
    [runtime.client, send],
  );
  const teamRead = useTeamRead(
    bridge,
    task.key,
    !!task.teamChat && taskOpen,
    transcript?.items.find((item) => item.timestamp !== null)?.timestamp ?? null,
  );
  const teamHistory = useTeamHistory(
    transcript,
    task.botId,
    task.teamChat && state.connection.botTeamOpen ? teamRead : null,
  );
  // What is on screen has been read: on the gateway too, once the connection writes (F-022).
  const ready = transcript?.status === "ready";
  // The gateway this chat was opened on: Send, Resend and a question card's press go only to it
  // (`sendWait`).
  const opened = useOpenedOn(state.connection);
  const wait =
    sendWait(opened, state) ?? (gone && (gone.how === "settled" ? "settled" : "unlisted"));
  const modelStore = modelChanges(runtime);
  const receipts = useSyncExternalStore(modelStore.subscribe, modelStore.get);
  const [lastVisibleChanges] = useState(() => createLast<ReturnType<typeof changesHere>>());
  const visibleChanges = lastVisibleChanges(
    [
      opened.gatewayId,
      opened.target,
      state.connection.gatewayId,
      state.connection.target,
      receipts,
      task,
    ],
    () =>
      elsewhere(opened, gatewayStamp(state.connection)) ? [] : changesHere(receipts, task, opened),
  );
  // Each turn's effort, recorded once when this app first sees it under way, from a row read on the
  // live connection, as on the Mac: a turn it never saw running, as after a restart, has none.
  const effortsRead = liveRead(state.discovery.tasksRead, state.connection);
  const where = { key: task.key, botId: task.botId, sessionId: task.sessionId ?? null };
  useEffect(() => {
    if (!effortsRead) return;
    for (const run of transcript?.runs ?? [])
      if (isActive(run.state))
        recordRunEffort(runEffortKey(where, effortsRead, run.id), task.effort ?? null);
  });
  const effortsRecorded = useRunEffortsVersion();
  // A bot opens its exchange here. "task" or "bot" opens the corresponding Model page.
  const [info, setInfo] = useState<boolean | "task" | "bot" | Bot>(false);
  const menuGateway = gatewayStamp(state.connection);
  const canShowInfo = !covered && !elsewhere(opened, menuGateway);
  const showingInfo = info !== false && canShowInfo;
  // A short prepend can finish laying out while its read is still pending. Never go by
  // the previous page's height if the new rows haven't measured yet.
  const checkHeight = useEffectEvent(earlierByItself);
  useEffect(() => {
    if (!loadingEarlier && measuredFirst.current === firstItem) checkHeight();
  }, [loadingEarlier, firstItem]);
  if (info && !canShowInfo) setInfo(false);
  const [focusMore, setFocusMore] = useState(false);
  const closeInfo = () => {
    setInfo(false);
    setFocusMore(true);
  };
  const [infoReveal, setInfoReveal] = useState<BackReveal | null>(null);
  const obscured = covered || showingInfo;
  const refusal = setupAsk?.refused === undefined ? null : refusalWords(setupAsk.refused, redact);
  const refusalHeard = useRef(refusal);
  useEffect(() => {
    // It waits for the chat to be in view again.
    if (refusal && obscured) return;
    if (refusal && refusal !== refusalHeard.current) say(refusal);
    refusalHeard.current = refusal;
  }, [refusal, obscured]);
  // Under Task info, another screen or Control Center, the engine must leave replies unread.
  // Follow the other way first so the engine never sees the task unfollowed.
  const foreground = useInFront(true);
  const unseen = obscured || !foreground;
  const { work } = runtime;
  useEffect(() => {
    if (!work || !taskOpen || !unseen) return;
    work.follow(task.key, true);
    work.unfollow(task.key);
    return () => {
      work.follow(task.key);
      work.unfollow(task.key, true);
    };
  }, [work, taskOpen, unseen, task.key]);
  const visible = useRef(!obscured);
  useLayoutEffect(() => {
    const fits = extent.current.content <= extent.current.view - keyboardInset;
    setTranscriptFits(fits);
    visible.current = !obscured;
    // Once the whole reply fits there's no hidden end to drag to.
    if (!obscured && unseenAt !== null && fits) {
      setUnseenAt(null);
      following.current = openedEvent.current === null;
      setAtEnd(true);
    }
  }, [obscured, unseenAt, transcriptFits, keyboardInset]);
  useGatewayRead(
    state.connection,
    task,
    taskOpen && !obscured && taskInSync(state, task.key),
    send,
    onRead,
  );
  const current = liveFlags(state, phase, task.key).current;
  // A step that ends at once keeps its running words for a moment, in its card and the live line.
  const quick = useQuickSteps(transcript?.runs ?? [], current);
  // How long the open run has sent nothing (F-642): one count, for this task on this gateway.
  const nothingNewFor = useNothingNew(
    JSON.stringify([state.connection.gatewayId, state.connection.target, task.key]),
    currentRun(transcript),
    transcript,
  );
  const cards = useActionCards(
    task.key,
    transcript,
    state.connection,
    opened,
    taskOpen && !obscured,
    task.botId,
    quick,
  );
  // The Messaged cards: core's selection, each state only moving forward from the last, and each
  // card's view, kept while it says the same, so only a card that changed is drawn again.
  const [messaged] = useState(() => ({ select: createMessagedCards(), view: createKeyedView() }));
  const selected = transcript && messaged.select(transcript);
  const { tasksByBot } = state;
  const waitingMessages = useMemo(
    () =>
      selected?.botMessages.flatMap((card) => {
        const target = recipientTask(card);
        if (!target || !card.toolCallId) return [];
        const theirs = listedTask({ tasksByBot }, target.botId, target.key);
        if (!waitsHere(card, theirs, transcript)) return [];
        // An open team chat already has a row for this run's requests.
        if (
          teamHistory?.items.some(
            ({ team }) =>
              team?.kind === "needs" &&
              team.ask.taskKey === target.key &&
              team.ask.stand?.run?.id === card.recipientRunId,
          )
        )
          return [];
        return [actionKey({ id: card.toolCallId, runId: card.runId })];
      }) ?? [],
    [selected, tasksByBot, transcript, teamHistory],
  );
  const messagedEnv: MessagedEnv = {
    bots: state.bots,
    bot,
    transcripts: state.transcripts,
    lost: !online,
    mainKey: (botId) =>
      state.bots.some((each) => each.id === botId)
        ? botMainConversationKey(botId, state.tasksByBot[botId])
        : null,
    listed: (botId, key) =>
      (state.tasksByBot[botId] ?? []).some((each) => each.key === key) ||
      (tasksToCome(state) ? null : false),
    approvals: transcript?.approvals ?? [],
    questions: transcript?.questions ?? [],
    redact,
    excerpt: redactExcerpt,
  };
  const viewOf = (row: ConversationRow): MessagedView | null => {
    if (!transcript) return null;
    if (row.kind === "messaged") {
      const card = selected?.botMessages.find(
        (each) => each.toolCallId === row.callId && each.runId === row.runId,
      );
      const run = card && transcript.runs.find((each) => each.id === card.runId);
      const step = card && run?.steps.find((each) => each.id === card.stepId);
      return card
        ? messagedView(
            card,
            step,
            run,
            messagedEnv,
            waitingMessages.includes(actionKey({ id: row.callId, runId: row.runId })),
          )
        : null;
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
  const [asideAt, setAsideAt] = useState(0);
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
  // Words written before the question go as a message until the box is empty once (#5923).
  const asMessage =
    draft === null && answerMode && !extras && !filesAttached && separateFor === null
      ? answerMode.card
      : null;
  const secret = useSyncExternalStore(drafts.subscribe, () => drafts.secret(draftKey));
  // An empty box can return to the waiting question without a press, also on reopening.
  // Wait for the chat before deciding which questions have ended.
  const parked = useSyncExternalStore(
    drafts.subscribe,
    () => !drafts.get(draftKey) && (!!drafts.aside(draftKey) || drafts.hasOtherAnswers(draftKey)),
  );
  useLayoutEffect(() => {
    if (parked && ready && transcript)
      drafts.switchAnswer(draftKey, transcript.questions, answering?.id ?? null);
  }, [parked, ready, transcript, drafts, draftKey, answering?.id]);
  const tightAnswer = previewId && keyboardHeight > 0 && accessibilitySize(fontScale);
  // The answer bar or Answer takes the reply bar's place: a reply would go unseen, or as the answer.
  const replies = !previewId && !(answerMode && !extras && !filesAttached);
  const routineBot = routineBotOf(state, task);
  // Make routine's editor, over the chat: what is in the message box stays as it is.
  const [routine, setRoutine] = useState<Draft | null>(null);
  const actions = useMessageActions({
    tightQuote: short,
    taskKey: task.key,
    transcript,
    botName: bot.name,
    writes: writes && may.reacts,
    connection: state.connection,
    opened,
    covered,
    replies: replies && may.writes,
    composer: may.writes,
    branched:
      state.connection.branchTask && may.writes && !task.teamChat && onOpenTask
        ? (key) => onOpen({ botId: bot.id, key, runId: null, compose: true })
        : undefined,
    makeRoutine: routineBot
      ? (text) => {
          const { routines } = state;
          const blank = newDraft(routineBot, routines.routines, Date.now(), routines.omitted === 0);
          setRoutine({ ...blank, text });
        }
      : undefined,
  });
  const targetId = previewId ?? answerMode?.card.id;
  const sendingAnswer = useSyncExternalStore(
    targetId ? questions.subscribe : drafts.subscribe,
    () => !!targetId && questions.get(questionKey(draftKey, targetId)).sending,
  );
  // The card Answer or Own answer was pressed on: it comes into view once the keyboard leaves it
  // room (`revealAnswered`), unless the reader drags first or the box no longer answers it.
  const answerAsked = useRef<string | null>(null);
  const switchAnswer = (id: string, active: boolean) => {
    if (sendingAnswer || questions.get(questionKey(draftKey, id)).sending) return;
    // Words typed for a secret go as nothing else until the box is empty (#5923).
    const from = drafts.questionId(draftKey);
    if (drafts.secret(draftKey) && !(active && from === id)) return;
    // Focusing the field while a turn waits must not keep an empty answer open after Stop.
    setOwn(active ? { draftKey, id, waitingId } : null);
    drafts.switchAnswer(
      draftKey,
      transcript?.questions ?? [],
      active ? id : null,
      active ? undefined : id,
    );
    answerAsked.current = active ? id : null;
    if (!active) return;
    setFocusAt((count) => count + 1);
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
      edit?.remove();
      if (quote) actions.env?.reply(quote);
      setFocusAt((count) => count + 1);
    },
    onAside: () => setAsideAt((count) => count + 1),
  });

  // The one Try again, shared with the strip; `failed` is the task as its failure is said.
  const retry = useTaskRetry(task.key, transcript, online);
  const failed = retry.shown;
  const inChat = failureInChat(state, phase);
  // The run's line says what was last seen until the task has caught up with this connection.
  const [lastFresh] = useState(() =>
    createLast<{
      connected: boolean;
      closed: boolean;
      engine: boolean;
      canApprove: boolean;
      current: boolean;
      quick: ReadonlySet<string>;
      nothingNewFor: number | null;
    }>(),
  );
  const fresh = lastFresh(
    [
      online,
      state.connection.status,
      state.connection.engine,
      state.connection.canApprove,
      current,
      quick,
      nothingNewFor,
    ],
    () => ({
      connected: online,
      closed: state.connection.status === "disconnected",
      engine: state.connection.engine === true,
      canApprove: state.connection.engine === true && state.connection.canApprove,
      current,
      quick,
      nothingNewFor,
    }),
  );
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
  // Approvals act only where the connection writes, on the gateway the chat was opened on; Try
  // again and the shelf's buttons that send only where this person writes too.
  const decides = canOperate(state.connection) && wait === null;
  const sends = decides && may.writes;
  // Where the message box is away, its Stop stays: for whoever may stop what runs there.
  const stop =
    may.bar && decides && online
      ? chatStop(
          task.key,
          bot.name,
          composerView(transcript, bot.name, true).stoppable?.id ?? null,
          task.teamChat?.atWork ? (team?.name ?? title) : undefined,
        )
      : null;
  const thinkingHere =
    files?.drawnOn != null &&
    !elsewhere(files.drawnOn, opened) &&
    !elsewhere(opened, gatewayStamp(state.connection));
  const steers = runningTurn(runtime.work?.record(task.key))?.steers !== false;
  const still = useStillSending(transcript?.outbox, online);
  const services = useServiceCards(state, covered ? null : task, opened);
  const [lastShownRows] = useState(() => createLast<ReturnType<typeof withQuestions>>());
  const shownRows = lastShownRows(
    [
      teamHistory,
      services.waits,
      transcript,
      task,
      bot,
      now,
      fresh,
      redact,
      redactExcerpt,
      generation,
      thinkingHere,
      sends,
      online,
      here,
      state.bots,
      machine,
      steers,
      state.workMachines,
      state.accounts,
      state.runsHeld,
      state.connection,
      visibleChanges,
      cards?.ctx,
      still,
    ],
    () =>
      transcript
        ? withQuestions(
            withTeam(
              withOutgoing(
                chatRows(task, transcript, bot.name, now, fresh, redact, {
                  team: teamHistory ?? undefined,
                  showThinking: thinkingHere,
                  writes: sends,
                  bots: state.bots,
                  on: machine,
                  machines: state.workMachines,
                  mac: allowedOn(state.connection),
                  modelChanges: visibleChanges,
                  serviceCards: services.waits.length > 0,
                }),
                transcript,
                online,
                bot.name,
                sends,
                here,
                state.bots,
                machine,
                steers,
                state.workMachines,
                still,
                holdsOf(state, task.key),
              ),
              bot,
            ).map((row) =>
              scrubbed(row, generation, [], () =>
                redactRow(row, redact, cards?.ctx, redactExcerpt),
              ),
            ),
            transcript,
            state.connection,
            services.waits,
          )
        : [],
  );
  const [activityVersion, refreshActivity] = useState(0);
  const expanded = useCallback(
    (id: string) => readView(task.key, viewKeys.run(id)) === true,
    [task.key],
  );
  const [lastRows] = useState(() => createLast<ConversationRow[]>());
  const rows = lastRows(
    [
      transcript,
      shownRows,
      may.writes,
      thinkingHere,
      generation,
      online,
      redact,
      redactExcerpt,
      expanded,
      activityVersion,
      ...waitingMessages,
    ],
    () =>
      transcript
        ? withRunActivity(
            may.writes ? shownRows : othersRows(shownRows),
            transcript,
            thinkingHere,
            (step, run) =>
              liveCalls(
                step,
                generation,
                [online, run.state, run.error, run.ending, run.origin],
                () =>
                  redactCall(
                    { ...callFromStep(step, run), lastSeen: !online, readOnly: true },
                    redact,
                  ),
              ),
            redactExcerpt,
            expanded,
            waitingMessages,
          )
        : shownRows,
  );
  // Home names a particular question, or passes null for an approval.
  const pendingCard = service
    ? { kind: "service", id: service }
    : question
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
  // The card last brought into view, and the offset that left the chat at.
  const brought = useRef<{ key: string; offset: number } | null>(null);
  const lateCard = shownRows.find(
    (row) => row.kind === "late-question" && row.card.state === "open",
  );
  const shownCard =
    pendingCard !== null
      ? `${pendingCard.kind === "approval" ? "approval-card" : pendingCard.kind}:${pendingCard.id}`
      : lateCard
        ? rowKey(lateCard)
        : null;
  // The card the latest run ended in, under only its run line, has choices too. At the largest
  // text size it is taller than the chat, so a reader inside it is always beside one of them.
  const lastRow = rows.findLast((row) => row.kind !== "run-line");
  const choicesCard = shownCard ?? (lastRow?.kind === "turn-error" ? rowKey(lastRow) : null);
  const [appField, setAppField] = useState<AppField | null>(null);
  const reportAppField = useCallback((report: AppFieldReport) => {
    setAppField((field) => {
      // A redraw can move the field, but only another tap can resume following after a drag.
      if ("tapped" in report && report.tapped) return report;
      if (report.page !== field?.page) return field;
      if ("blur" in report) return null;
      return "layout" in report ? { ...field } : report;
    });
  }, []);
  const followedAtShow = useRef<number | null>(null);
  const beforeApp = useRef<{ y: number; place: ReadingPlace | null; following: boolean } | null>(
    null,
  );
  // The reader's drags: one after the move to the card was queued cancels it.
  const drags = useRef(0);
  // While the reader's finger or its momentum moves the list.
  const moving = useRef(false);
  useLayoutEffect(
    () => () => {
      if (!places || !drags.current) return;
      const saved = beforeApp.current;
      if (saved?.following ?? following.current) places.delete(task.key);
      else
        places.set(
          task.key,
          (saved ? saved.place : place.current) ?? { key: TRANSCRIPT_START, into: 0, height: 0 },
        );
    },
    [places, task.key],
  );
  // A message opened from Search (search.md §9), or the card a Messaged card opened this chat at,
  // until its row is laid out and brought into view; then the row its ring is on, and the row
  // VoiceOver goes to.
  const target = useRef<Goal | null>(at ?? arrive);
  // Each jump queued for the next frame has its ticket: a new target or the chat closing takes it.
  const jump = useRef(0);
  const reached = useRef<string | null>(null);
  const [pendingQuote, setPendingQuote] = useState<{
    quote: SentQuote;
    anchor: string;
    first: string;
  } | null>(null);
  const leaveAppField = () => {
    followedAtShow.current = null;
    beforeApp.current = null;
    setAppField(null);
  };
  const cancelJump = () => {
    setPendingQuote(null);
    leaveAppField();
    rewrap.current.place = null;
    target.current = null;
    reached.current = null;
    jump.current += 1;
  };
  const [ringed, setRinged] = useState<string | null>(null);
  const [foundCard, setFoundCard] = useState<(FoundCard & { key: string }) | null>(null);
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
      [
        "bot",
        "outgoing",
        "question",
        "approval-card",
        "service",
        "late-question",
        "asked",
      ].includes(row.kind),
    );
  const hasMessages =
    items > 0 || shownRows.some((row) => row.kind === "bot" || row.kind === "outgoing");
  // The large creature is the face of an empty task; once there are messages, they get the room.
  // A saved place is in a conversation: the loading view before it keeps the compact header, so
  // the content's top doesn't move under the list as the conversation comes (#3400).
  const effectiveChatHeight = chatHeight || chatHeightRef.current;
  const compactHeader =
    hasMessages ||
    restoring ||
    tightChat ||
    (effectiveChatHeight > 0 &&
      compactChatHeader(
        Math.max(1, effectiveChatHeight - keyboardInset - noticeHeight),
        headerHeight,
      ));
  // Under the system's navigation bar the transcript passes under the bar, not a band of the
  // header's own: the empty chat's face stands in the page above it.
  const floating = !compactHeader && !navBar;
  const readingTop = chatReadingTop(!floating, headerHeight);
  const runningRow = rows.find(
    (row) => row.kind === "running" || (row.kind === "activity" && row.running),
  );
  const running = runningRow?.kind === "activity" ? runningRow.running : runningRow;
  // A failed turn is heard in its card's words, whose reason core may have cut.
  useRunAnnouncement(
    bot.name,
    transcript,
    redact,
    redactExcerpt,
    obscured,
    machine,
    link.canApprove,
    state.workMachines,
  );
  const note = refreshNoteShown(state, phase, failed) ? refreshNoteWords(failed) : null;
  // The list draws each row in a cell of its own under its header, from the top of the content: a
  // row's place there is its cell's and its own in the cell. A row the list hasn't placed is where
  // it says it is.
  const contentTop = floating ? readingTop + S["space-2"] : 0;
  const headerSize = useRef(0);
  // The list's header has been laid out with the conversation, not the loading view. Until then
  // its height and the content's top padding are still to change, and the list moves the reader
  // with them.
  const headerReady = useRef(false);
  const boxOf = (key: string) => {
    const box = boxes.current.get(key);
    const cell = scroller.current?.getState().positionByKey(key);
    return box && cell !== undefined
      ? { y: contentTop + headerSize.current + cell + box.y, height: box.height }
      : box;
  };
  const laidOut = (): RowBox[] =>
    [TRANSCRIPT_START, ...rows.map(rowKey)].flatMap((key) => {
      const box = boxOf(key);
      return box ? [{ key, ...box }] : [];
    });
  // A page above comes in: the message being read and where it was on screen, from the last
  // layout. The list anchors rows by their cells, but the loading line, a stamp moving to the new
  // top and the margin that follows also move it (#3400).
  // A row opened in place is `held`, with its hold, until the reader moves, jumps to the end or
  // closes it: its Raw can arrive from the engine well after it opened and grow it again (#1755).
  const pin = useRef<{ key: string; screen: number; held?: true } | null>(null);
  const shownFirst = useRef(firstItem);
  const shownLoading = useRef(loadingEarlier);
  const loadingGone = shownLoading.current && !loadingEarlier;
  shownLoading.current = loadingEarlier;
  if (shownFirst.current !== firstItem || loadingGone) {
    const had = shownFirst.current;
    // Only the page asked for: a first row that changes otherwise pins nothing, or the pin
    // would fight the list following the end (#3400).
    const paged = had !== firstItem && askedEarlierFor.current === had;
    shownFirst.current = firstItem;
    const top = scrollY.current + readingTop;
    const row =
      (paged || loadingGone) && had && !following.current && !resumeAt.current
        ? laidOut().find(
            (box) =>
              box.key !== TRANSCRIPT_START &&
              !box.key.startsWith("stamp:") &&
              box.y + box.height > top,
          )
        : undefined;
    // The loading line can go a render before its page comes: the place pinned then waits for
    // the page, as a new pin so a settle queued for the line alone passes it by. Or a render
    // after: the list has moved the rows by the page but not yet the reader, and a place read
    // now is the page's height below the one the page pinned.
    if ((paged || loadingGone) && pin.current) pin.current = { ...pin.current };
    else pin.current = row ? { key: row.key, screen: row.y - scrollY.current } : null;
  }
  // After each layout of the page, whatever the list left of the move. Relative, so a fling goes on.
  const settlePin = () => {
    const at = pin.current;
    const box = at && boxOf(at.key);
    const moved = box ? box.y - scrollY.current - at.screen : 0;
    if (Math.abs(moved) >= 0.5)
      scroller.current?.setVisibleContentAnchorOffset((offset) => offset + moved);
  };
  // The list's own move comes as a scroll a frame later. One a pin: two in the same frame would
  // each add the whole move, as the first has yet to show in the offset.
  const pinSettling = useRef<typeof pin.current>(null);
  const settlePinSoon = () => {
    const pinned = pin.current;
    if (pinSettling.current === pinned) return;
    pinSettling.current = pinned;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (pinSettling.current === pinned) pinSettling.current = null;
        if (pin.current === pinned) settlePin();
      }),
    );
  };
  const restore = (saved: ReadingPlace) => {
    const y = offsetFor(saved, laidOut(), extent.current.content - visibleHeight(), readingTop);
    if (y === null) return false;
    void scroller.current?.scrollToOffset({ offset: y, animated: false });
    scrollY.current = y;
    return true;
  };
  /**
   * Moves toward the saved place, from `offset` with `maxScroll` to go to; true once the list is
   * there in the conversation, clear of its end. A saved place is never at the end: there the
   * chat follows it and nothing is saved.
   */
  const resumed = (offset: number, maxScroll: number) => {
    const saved = resumeAt.current;
    if (!saved || !headerReady.current || !extent.current.view || maxScroll <= 0) return false;
    if (saved.key === TRANSCRIPT_START ? !hasMessages : !boxes.current.has(saved.key)) return false;
    const y = offsetFor(saved, laidOut(), maxScroll, readingTop);
    if (y === null) return false;
    if (Math.abs(y - offset) <= 1) return maxScroll - offset > NEAR_END;
    void scroller.current?.scrollToOffset({ offset: y, animated: false });
    scrollY.current = y;
    return false;
  };
  const measured = (at: Rewrap) => {
    const box = at.place && boxes.current.get(at.place.key);
    return box && rewrapped(at, box.width + 2 * S["space-4"]);
  };
  const finishResize = (at: Rewrap) => {
    if (rewrap.current !== at || !at.place) return;
    const saved = at.place;
    if (measured(at)) at.place = null;
    else if (at.fallback) return;
    else at.fallback = true;
    restore(saved);
  };
  const resize = (part: "view" | "content", width: number) => {
    const at = resized(rewrap.current, part, width, following.current ? null : place.current);
    if (at === rewrap.current) return;
    rewrap.current = at;
    if (!at.place || !rewrapped(at)) return;
    // The list places cells after measuring them. Give a late row one more frame,
    // then use its last measurement: a row outside the render window may never report.
    const finish = () => finishResize(at);
    if (measured(at)) requestAnimationFrame(finish);
    else requestAnimationFrame(() => requestAnimationFrame(finish));
  };
  const measure = (key: string, event: LayoutChangeEvent) => {
    const { y, width, height } = event.nativeEvent.layout;
    boxes.current.set(key, { y, width, height });
    // A fallback lets scrolling resume, but the old height only approximated the place.
    const at = rewrap.current;
    if (at.fallback && at.place?.key === key && measured(at))
      requestAnimationFrame(() => finishResize(at));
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
    let row = rows.find((each) =>
      "runId" in goal
        ? each.kind === "received" && each.runId === goal.runId
        : "page" in goal
          ? each.kind === "files" && each.files.some((file) => file.artifactId === goal.page)
          : (each.kind === "user" || each.kind === "bot") && each.messageId === goal.messageId,
    );
    if (!row && "messageId" in goal) {
      const item = itemOf(transcript, goal.messageId);
      const memory = goal === at && goal.query === undefined;
      row = rows.find((each) =>
        each.kind === "bot" && each.speaker
          ? each.id === item?.id
          : each.kind === "received" && (!each.routine || memory) && each.itemId === item?.id,
      );
    }
    const key = row ? rowKey(row) : null;
    if (!row || key === null) return;
    if (!boxes.current.has(key)) return reach(key);
    target.current = null;
    if (row.kind === "received") {
      if ("runId" in goal) writeView(task.key, messagedKey(row), true);
      else if ("messageId" in goal)
        setFoundCard({ key, query: goal.query ?? "", dismiss: () => setFoundCard(null) });
    }
    const said = "said" in goal ? goal.said : (viewOf(row)?.spoken ?? "");
    const dragged = drags.current;
    const ticket = jump.current;
    requestAnimationFrame(() => {
      const box = boxOf(key);
      if (!visible.current || !box || drags.current !== dragged || jump.current !== ticket) return;
      const { content } = extent.current;
      const view = visibleHeight();
      const y = revealOffset(box, {
        scrollY: scrollY.current,
        view,
        content,
        band: readingTop,
        gap: S["space-2"],
      });
      void scroller.current?.scrollToOffset({ offset: y, animated: false });
      scrollY.current = y;
      setRinged(key);
      AccessibilityInfo.announceForAccessibilityWithOptions(said, { queue: true });
    });
  };
  // Each message opened from Search, and each card arrived at, is brought into view once; a
  // question card waits its turn.
  useLayoutEffect(() => {
    target.current = at ?? arrive;
    setFoundCard(null);
    if (at || arrive) {
      rewrap.current.place = null;
      bringCard.current = false;
    }
    bringTarget();
    // A jump still queued for this message goes once another is opened or the chat closes.
    return () => {
      jump.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each message opened
  }, [at, arrive]);
  // A row the list hasn't drawn yet, far from the view, is drawn where the view goes to it: once
  // it says where it is, it is brought into view as it would have been.
  const reach = (key: string) => {
    const list = scroller.current;
    // Recent can open before history arrives. A jump to an absent key times out in the list.
    if (
      reached.current === key ||
      !extent.current.view ||
      list?.getState().indexByKey(key) === undefined
    )
      return;
    reached.current = key;
    void list.scrollToKey({ key, animated: false, viewOffset: readingTop });
  };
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
    setPendingQuote(null);
    const found = transcript ? quoteJump(transcript, quote) : { status: QUOTE_WORDS.notShown };
    if ("status" in found) {
      if (
        found.status === QUOTE_WORDS.notShown &&
        state.connection.engine &&
        transcript &&
        wantsEarlier(transcript)
      ) {
        setQuoteStatus(null);
        setPendingQuote({ quote, anchor, first: firstItem });
        askEarlier(false);
        return;
      }
      setQuoteStatus({ anchor, words: found.status });
      return;
    }
    setQuoteStatus(null);
    leaveAppField();
    rewrap.current.place = null;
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
  useEffect(() => {
    if (!pendingQuote || loadingEarlier) return;
    const { quote, anchor, first } = pendingQuote;
    if (obscured || first === firstItem) {
      setPendingQuote(null);
      if (!obscured) setQuoteStatus({ anchor, words: QUOTE_WORDS.notShown });
      return;
    }
    openQuote.current(quote, anchor);
  }, [pendingQuote, loadingEarlier, firstItem, obscured]);
  // Show page, under a revision drawn in its page's place, goes to that page as Search goes to a
  // message.
  const showPage = useRef((_page: string, _title: string) => {});
  showPage.current = (page, title) => {
    leaveAppField();
    rewrap.current.place = null;
    target.current = { page, said: title };
    bringTarget();
  };
  const [pageShower] = useState(
    () => (page: string, title: string) => showPage.current(page, title),
  );
  const activeMark = actions.quotingMark ?? marked;
  const quoteJumps = useMemo(
    () => ({
      status: quoteStatus,
      marked: activeMark,
      open: (quote: SentQuote, anchor: string) => openQuote.current(quote, anchor),
    }),
    [quoteStatus, activeMark],
  );
  /**
   * Once laid out, the card goes under the header band, as far as the content allows. Rows above it
   * can still be at the list's estimate then (#6298): it goes there again whenever their real
   * heights move it out of view, until anything else moves the chat.
   */
  const bringIntoView = () => {
    const saved = resumeAt.current;
    if (saved && !boxes.current.has(saved.key) && saved.key !== TRANSCRIPT_START) reach(saved.key);
    if (resumed(scrollY.current, extent.current.content - visibleHeight())) {
      endRestore();
      if (scrollY.current < EARLIER_AT) askEarlier(false);
    }
    const key = shownCard;
    const again = brought.current?.key === key;
    if ((!bringCard.current && !again) || key === null || extent.current.view === 0) return;
    if (!boxes.current.has(key)) return reach(key);
    bringCard.current = false;
    const dragged = drags.current;
    requestAnimationFrame(() => {
      const box = boxOf(key);
      if (!box || drags.current !== dragged) return;
      const last = brought.current;
      const view = visibleHeight();
      if (again && (last?.key !== key || Math.abs(scrollY.current - last.offset) >= 1)) {
        brought.current = null;
        return;
      }
      const top = scrollY.current + readingTop;
      if (again && rowsOnScreen([{ key, ...box }], top, view - readingTop).length > 0) return;
      const { content } = extent.current;
      const y = Math.max(0, Math.min(content - view, box.y - readingTop - S["space-2"]));
      brought.current = { key, offset: y };
      // The rows can move before the content grows enough to reach them.
      if (again && Math.abs(y - scrollY.current) < 1) return;
      void scroller.current?.scrollToOffset({ offset: y, animated: false });
      scrollY.current = y;
    });
  };
  // WebKit knows the field's place in its page, but only the list knows what the keyboard covers.
  const jumpShown = hasMessages && !atEnd && !cardOnScreen && !transcriptFits && quoteBack === null;
  const pillHeight = jumpShown || quoteBack ? jumpHeight + JUMP_BOTTOM : 0;
  useLayoutEffect(() => {
    const page = appField?.page.current;
    const list = scroller.current?.getNativeScrollRef() as ComponentRef<typeof View> | undefined;
    if (!appField || !page || !list || !keyboardInset || obscured) return;
    let current = true;
    const reveal = () =>
      list.measureInWindow((_x, listY, _w, height) => {
        page.measureInWindow((_px, pageY, _pw, pageHeight) => {
          if (!current || moving.current || appField.bottom > pageHeight || height <= keyboardInset)
            return;
          const scroll = scrollY.current;
          const view = height - keyboardInset - pillHeight;
          const fieldHeight = appField.bottom - appField.top;
          const y = revealOffset(
            { y: scroll + pageY - listY + appField.top, height: fieldHeight },
            {
              scrollY: scroll,
              view,
              content: extent.current.content - pillHeight,
              band: readingTop,
              gap: Math.max(0, Math.min(S["space-2"], (view - readingTop - fieldHeight) / 2)),
            },
          );
          beforeApp.current ??= {
            y: scroll,
            place: place.current,
            following: followedAtShow.current === drags.current || following.current,
          };
          if (Math.abs(y - scroll) < 1) return;
          void scroller.current?.scrollToOffset({ offset: y, animated: false });
        });
      });
    if (Keyboard.isVisible()) reveal();
    const shown = Keyboard.addListener("keyboardDidShow", reveal);
    return () => {
      current = false;
      shown.remove();
    };
  }, [appField, keyboardInset, viewHeight, readingTop, pillHeight, obscured]);
  const restoreApp = useEffectEvent(() => {
    const saved = beforeApp.current;
    leaveAppField();
    if (!saved) return;
    if (saved.following) void scroller.current?.scrollToEnd({ animated: false });
    else if (!saved.place || !restore(saved.place))
      void scroller.current?.scrollToOffset({ offset: saved.y, animated: false });
  });
  // A card's own-answer field with the focus: once the keyboard takes room, it stays above it.
  const field = useRef<FieldRow | null>(null);
  const revealField = () => {
    const row = field.current;
    const view = scroller.current?.getNativeScrollRef() as ComponentRef<typeof View> | undefined;
    if (!row || !view) return;
    view.measureInWindow((_vx, viewY, _vw, viewHeight) =>
      row.measureInWindow((_x, y, _w, height) => {
        if (field.current !== row || viewHeight <= 0) return;
        const gap = S["space-2"];
        const above = y - (viewY + readingTop + gap);
        // The keyboard and the composer on it cover the list's foot.
        const below = y + height + gap - (viewY + viewHeight - keyboardInset);
        const shift = above < 0 ? above : Math.max(0, below);
        const to = Math.max(0, scrollY.current + shift);
        if (to === scrollY.current) return;
        rewrap.current.place = null;
        void scroller.current?.scrollToOffset({ offset: to, animated: mayMove() });
        scrollY.current = to;
      }),
    );
  };
  const fieldFocused = (row: FieldRow | null) => {
    field.current = row;
    revealField();
  };
  // Risen at the chat's end while the composer answers a card, the keyboard leaves only the card's
  // foot in view on a short screen: its question and choices come into view instead (#3824), as
  // they do on Answer or Own answer.
  const revealAnswered = () => {
    const key = answering ? `question:${answering.id}` : null;
    const list = scroller.current?.getNativeScrollRef() as ComponentRef<typeof View> | undefined;
    if (!key || !list) return;
    // The list as drawn now: the answer bar that comes with the field's focus takes its room before
    // the list's layout says so (#6442).
    list.measureInWindow((_x, _y, _width, height) => {
      const box = boxOf(key);
      if (!box || height <= 0) return;
      const y = revealOffset(box, {
        scrollY: scrollY.current,
        view: Math.max(0, height - keyboardInset),
        content: extent.current.content,
        band: readingTop,
        gap: S["space-2"],
      });
      if (y === scrollY.current) return;
      rewrap.current.place = null;
      void scroller.current?.scrollToOffset({ offset: y, animated: mayMove() });
      scrollY.current = y;
    });
  };
  const takeAsked = () => {
    const asked = answerAsked.current === answering?.id;
    answerAsked.current = null;
    return asked;
  };
  // Once the keyboard has risen, and the list's foot with it.
  const revealNow = useRef<(atEnd: boolean) => void>(revealField);
  useLayoutEffect(() => {
    revealNow.current = (atEnd) => {
      revealField();
      if (takeAsked() || atEnd) revealAnswered();
    };
  });
  // With the keyboard already up no keyboardDidShow comes: the card comes into view as pressed.
  useEffect(() => {
    if (keyboardHeight > 0 && takeAsked()) revealAnswered();
  }, [focusAt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // The new inset can put the old end off screen before the keyboard finishes rising.
    let followed: number | null = null;
    const rising = Keyboard.addListener("keyboardWillShow", () => {
      followed = following.current && !moving.current ? drags.current : null;
      followedAtShow.current = followed;
    });
    const shown = Keyboard.addListener("keyboardDidShow", () => {
      revealNow.current(followed === drags.current);
      followed = null;
    });
    const hidden = Keyboard.addListener("keyboardDidHide", restoreApp);
    return () => {
      hidden.remove();
      rising.remove();
      shown.remove();
    };
  }, []);
  const [lastFileSets] = useState(() =>
    createLast<{ withFiles: ReadonlySet<string>; botFiles: ReadonlySet<string> }>(),
  );
  const { withFiles, botFiles } = lastFileSets([rows, rowKey], () => {
    const withFiles = new Set<string>();
    const botFiles = new Set<string>();
    for (const row of rows) {
      if ((row.kind === "user" || row.kind === "outgoing") && row.files.length > 0)
        withFiles.add(rowKey(row));
      else if (row.kind === "files") botFiles.add(rowKey(row));
    }
    return { withFiles, botFiles };
  });
  /** Mark the messages with files that are on screen now; a message once seen stays so. */
  const look = () => {
    if (obscured) return;
    const view = visibleHeight();
    if (view === 0) return;
    const top = scrollY.current + readingTop;
    const span = view - readingTop;
    const line = runningRow && boxOf(rowKey(runningRow));
    setLineOnScreen(
      line !== undefined && rowsOnScreen([{ key: "running", ...line }], top, span).length > 0,
    );
    const cardBox = choicesCard !== null ? boxOf(choicesCard) : undefined;
    setCardOnScreen(
      cardBox !== undefined &&
        rowsOnScreen([{ key: choicesCard!, ...cardBox }], top, span).length > 0,
    );
    if (botFiles.size > 0 || visibleBotFiles.size > 0) {
      const botFileBoxes: RowBox[] = [];
      for (const key of botFiles) {
        const box = boxOf(key);
        if (box) botFileBoxes.push({ key, ...box });
      }
      const visibleFiles = botFileBoxes.length > 0 ? rowsOnScreen(botFileBoxes, top, span) : [];
      if (
        visibleFiles.length !== visibleBotFiles.size ||
        !visibleFiles.every((key) => visibleBotFiles.has(key))
      )
        setVisibleBotFiles(new Set(visibleFiles));
    }
    if (withFiles.size > 0) {
      const fileBoxes: RowBox[] = [];
      for (const key of withFiles) {
        if (onScreen.has(key)) continue;
        const box = boxOf(key);
        if (box) fileBoxes.push({ key, ...box });
      }
      if (fileBoxes.length > 0) {
        const visible = rowsOnScreen(fileBoxes, top, span);
        if (visible.length > 0)
          setOnScreen((was) =>
            visible.every((key) => was.has(key)) ? was : new Set([...was, ...visible]),
          );
      }
    }
  };

  useEffect(() => {
    if (!obscured) look();
  }, [obscured, keyboardInset, choicesCard]); // eslint-disable-line react-hooks/exhaustive-deps

  const keepRow = useRef((_key: string, _held: boolean) => {});
  keepRow.current = (key, held) => {
    const box = boxOf(key);
    if (!box) return;
    const screen = box.y - scrollY.current;
    pin.current = held ? { key, screen, held } : { key, screen };
  };
  const eventDisclosureChanged = useDisclosureChange({
    openedEvent,
    following,
    closedEvent,
    // The list also follows its end by itself, and turning `maintainScrollAtEnd` off doesn't stop
    // that: still following, it would go to the end as the hold ends, when a card closes.
    hold: (held) => {
      if (held) {
        scroller.current?.cancelScroll();
        brought.current = null;
      }
      setHolding(held);
    },
    keep: (key, held) => keepRow.current(key, held),
  });

  const showOpenedEvent = (opened: OpenedEvent) => {
    if (openedEvent.current !== opened || opened.positioned) return;
    opened.positioned = true;
    const box = boxOf(opened.key);
    const { content } = extent.current;
    const view = visibleHeight();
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
    const end = content - (y + view) <= NEAR_END;
    if (fits && end) {
      openedEvent.current = null;
      setHolding(false);
    }

    rewrap.current.place = null;
    void scroller.current?.scrollToOffset({ offset: y, animated: false });
    scrollY.current = y;
    setAtEnd(end);
  };

  const [toggleActivity] = useState(() => (taskKey: string, id: string, open: boolean) => {
    eventDisclosureChanged(`activity:${id}`, open, null, true);
    writeView(taskKey, viewKeys.run(id), open);
    refreshActivity((version) => version + 1);
  });
  const line = { bot, onScreen: lineOnScreen };
  // Get help's Change model (#5230): the Model page of the model the run went by, as on the Mac
  // (`requestRunModel`): this chat's own where it has one, else its bot's. Made once, as "Open in
  // <bot>" is: a kept card calls the chat as it is now.
  const changeModel = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    changeModel.current = () => {
      const page = task.modelOverride === undefined ? "bot" : "task";
      if (onInfo) onInfo(opened, undefined, page);
      else {
        Keyboard.dismiss();
        setInfo(page);
      }
    };
  });
  const [onModel] = useState(() => () => changeModel.current());
  // What a run's ending acts in: one object while the task, its bot and the gateway stay.
  const [endingEnv] = useState(() =>
    createLast<{ env: EndingEnv; effort: (runId: string) => string | null }>(),
  );
  const shownOn = gatewayStamp(state.connection);
  const ending = endingEnv(
    [
      ...[task.key, task.sessionId, bot.id, bot.name, opened, !onOpenTask],
      ...[effortsRecorded, shownOn.gatewayId, shownOn.target],
    ],
    () => ({
      env: {
        taskKey: task.key,
        botId: bot.id,
        bot: bot.name,
        opened,
        onModel,
        onOpenTask: onOpenTask && ((target) => onOpen({ ...target, runId: null })),
      },
      effort: (runId) => {
        const effort = recordedRunEffort(runEffortKey(where, shownOn, runId));
        return effort ? redactExcerpt(effort) : null;
      },
    }),
  );

  // Each draw keeps only rows still in `listRows`, letting go of gone rows and empty chats.
  let listRows: ConversationRow[] = [];
  let body: ReactNode;
  if (!online && !hasConversation) {
    // Nothing loaded to show; what the task was last seen doing is still said.
    const last = runningWords(task, transcript, bot.name, fresh, redact);
    body = (
      <View>
        <Empty title={machine ? `Waiting for ${machine}` : W.waitingTitle} body={W.waitingBody} />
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
  } else if (
    // A task the engine lists with no messages opens on its empty chat, not a loading view that
    // its record then replaces as the page slides in (#3220).
    !task.noMessages &&
    (!transcript || (transcript.status === "loading" && !hasConversation))
  ) {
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
      team && task.teamChat ? (
        <Empty
          title={redact(team.name)}
          body={redact(
            TEAM_CHAT_WORDS.sees(
              bot.name,
              !!team.goal,
              task.teamChat.route,
              whoMaySee(
                task.teamChat.botIds,
                team.members.map((each) => each.botId),
              ),
            ),
          )}
        />
      ) : setupAsk?.state === "unasked" ? null : (
        <Empty title={W.emptyTitle} body={redact(emptyBody(bot.name, task.isMain))} />
      );
  } else {
    listRows = rows;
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
      </>
    );
  }
  const lastPrunedRows = useRef<ConversationRow[] | null>(null);
  if (listRows.length === 0) {
    drawn.clear();
    messaged.view.clear();
    lastPrunedRows.current = null;
  } else if (lastPrunedRows.current !== listRows) {
    lastPrunedRows.current = listRows;
    const activeKeys = new Set<string>();
    for (let i = 0; i < listRows.length; i += 1) activeKeys.add(rowKey(listRows[i]!));
    drawn.keep(activeKeys);
    messaged.view.keep(activeKeys);
  }
  const byId = useMemo(() => {
    if (!state.widgets?.length) return;
    const entries = new Map<string, WidgetSummary>();
    for (const entry of state.widgets) {
      if (entry.botId === task.botId) entries.set(entry.id, entry);
    }
    return entries;
  }, [state.widgets, task.botId]);
  const widgetRuns = byId?.size ? transcript?.runs : undefined;
  const widgets = useMemo(() => widgetRuns && widgetsByRun(widgetRuns), [widgetRuns]);
  const renderRowRef = useRef<(row: ConversationRow, index: number) => ReactNode>(() => null);
  renderRowRef.current = (row: ConversationRow, index: number): ReactNode => {
    const key = rowKey(row);
    const parentId = (row.kind === "user" || row.kind === "bot") && row.messageId;
    const count = parentId ? (actions.threads.get(parentId)?.count ?? 0) : 0;
    const botReplyTo = row.kind === "bot" && row.replyToId;
    const previous = listRows[index - 1];
    const next = listRows[index + 1];
    const above = inColumn(row) && inColumn(previous) && previous.activityId === row.activityId;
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
    const found = foundCard?.key === key ? foundCard : undefined;
    const view = made && messaged.view.same(key, made);
    const requests = view?.back?.kind === "requests" && !obscured ? view.back : null;
    const mainChat =
      row.kind === "action" && row.calls.length === 1
        ? makeBotMainChat(cards?.stepOf(row.calls[0]!)?.step, task.key, state)
        : null;
    // 16 points when the sender changes or a card comes or ends, 4 within one sender.
    const changes =
      (previous !== undefined && previous.kind !== "stamp" && mine(previous) !== mine(row)) ||
      row.kind === "approval-card" ||
      row.kind === "service" ||
      row.kind === "question" ||
      row.kind === "late-question" ||
      row.kind === "asked" ||
      row.kind === "turn-error" ||
      previous?.kind === "approval-card" ||
      previous?.kind === "service" ||
      previous?.kind === "question" ||
      previous?.kind === "late-question" ||
      previous?.kind === "asked" ||
      previous?.kind === "turn-error";
    const gap = previous || note !== null || loadingEarlier ? 4 : 0;
    return (
      <View
        ref={ringed === key ? setRingRow : undefined}
        style={{ marginTop: gap + (changes ? 12 : 0) }}
        onLayout={(event) => measure(key, event)}
      >
        {task.teamChat &&
          (row.kind === "bot" ||
            row.kind === "files" ||
            row.kind === "approval-card" ||
            row.kind === "question" ||
            row.kind === "late-question") && (
            <Txt size={S["text-sm"]} style={{ paddingHorizontal: 14 }}>
              {redact(("speaker" in row && row.speaker) || bot.name)}
            </Txt>
          )}
        {botReplyTo && (
          <Button
            label="View thread"
            variant="quiet"
            testID="bot-reply-thread"
            onPress={() => actions.env?.openThread(botReplyTo)}
          />
        )}
        {row.kind === "team-request" ? (
          <BotRequests
            part={row.part}
            opened={opened}
            enabled={decides && fresh.current}
            onFieldFocus={fieldFocused}
            onOpenTask={onOpenTask}
          />
        ) : row.kind === "question" ? (
          <QuestionCard
            card={row.card}
            botName={bot.name}
            taskKey={task.key}
            connection={state.connection}
            opened={opened}
            wait={wait}
            run={transcript?.runs.find((run) => run.id === row.card.runId)}
            chatRuns={!!transcript && !!activeRun(transcript)}
            onOwn={state.connection.engine ? () => switchAnswer(row.id, true) : undefined}
            messageOnly={extras || filesAttached}
            onFieldFocus={fieldFocused}
            othersChat={!may.writes}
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
            othersChat={!may.writes}
          />
        ) : row.kind === "asked" ? (
          <AskedLine row={row} connection={state.connection} />
        ) : row.kind === "service" ? (
          <ServiceCard
            wait={row.wait}
            services={services}
            enabled={!obscured && fresh.current && wait === null && services.current}
          />
        ) : row.kind === "approval-card" ? (
          <ApprovalCard
            card={row.card}
            bot={bot}
            taskKey={task.key}
            opened={opened}
            enabled={decides && link.canApprove && fresh.current}
            connection={state.connection}
            onRules={onRules}
          />
        ) : row.kind === "event" && row.settingChange && sameStamp(files?.drawnOn, opened) ? (
          <SettingChangeLine
            change={row.settingChange}
            text={row.text}
            taskKey={task.key}
            connection={state.connection}
            opened={opened}
          />
        ) : row.kind === "approval" ? (
          drawn.draw(key, row, [], () => (
            <Txt testID="pending-approval" size={S["text-sm"]} style={{ paddingHorizontal: 14 }}>
              {actionWords.STATE_WORDS.waitingForApproval}
            </Txt>
          ))
        ) : row.kind === "activity" ? (
          drawn.draw(
            key,
            row.running ?? row.finished ?? { text: row.text },
            [
              bot,
              expanded(row.id),
              runUnfolds(row, row.finished && ending.effort(row.finished.runId)),
              !obscured && (row.running ? lineOnScreen : onScreen.has(key)),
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
                hasDetails={runUnfolds(row, row.finished && ending.effort(row.finished.runId))}
                bot={bot}
                open={expanded(row.id)}
                onScreen={!obscured && (row.running ? lineOnScreen : onScreen.has(key))}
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
          drawn.draw(
            key,
            content,
            [
              ...details,
              task.key,
              generation,
              row.kind === "files"
                ? !obscured && visibleBotFiles.has(key)
                : !obscured && onScreen.has(key),
              files?.drawnOn,
              files?.canLoad,
              row.kind === "files" && !!files?.onOpen,
              row.kind === "action" || row.kind === "thought" ? cards?.drawn : actions.env?.drawn,
              row.kind === "user" &&
                row.replyTo?.text === null &&
                actions.threads.get(row.replyTo.id)?.parent[0]?.item,
              above,
              below,
              // The status line, again only when what it draws beside its words changes.
              row.kind === "running" ? bot : null,
              row.kind === "running" && line.onScreen,
              ringed === key,
              found,
              reduce,
              row.kind === "turn-error" ||
              row.kind === "run-line" ||
              (row.kind === "event" && row.missedRun)
                ? ending
                : null,
              row.kind === "outgoing" ? shelf.notes : null,
              row.kind === "bot-proposal" && may.writes,
              view,
              requests,
              requests && decides && fresh.current,
              requests && opened,
              mainChat?.bot.name,
              mainChat?.key,
              index === 0,
            ],
            () => (
              <RowView
                row={row}
                taskKey={task.key}
                onScreen={
                  row.kind === "files" ? !obscured && visibleBotFiles.has(key) : onScreen.has(key)
                }
                files={files}
                actions={actions.env}
                cards={cards}
                column={{ above, below }}
                line={line}
                rowKey={key}
                onEventDisclosureChange={eventDisclosureChanged}
                shelf={shelf}
                ring={ringed === key ? { reduce, done: unring } : undefined}
                ending={ending}
                messaged={{
                  view,
                  onOpen,
                  found,
                  requests: requests && (
                    <BotRequests
                      key={requests.ask.taskKey}
                      part={requests}
                      opened={opened}
                      enabled={decides && fresh.current}
                      onFieldFocus={fieldFocused}
                    />
                  ),
                }}
                mainChat={
                  mainChat && {
                    name: mainChat.bot.name,
                    open: () => onOpen({ botId: mainChat.bot.id, key: mainChat.key, runId: null }),
                  }
                }
                setUpBot={may.writes ? onSetUpBot : undefined}
                first={index === 0}
              />
            ),
          )
        )}
        {row.kind === "activity" &&
          widgets
            ?.get(row.id)
            ?.map((id) => (
              <WidgetCard
                key={id}
                entry={byId?.get(id)}
                connection={state.connection}
                readOnly={!may.writes}
              />
            ))}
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
  };
  useEffect(
    () => () => {
      renderRowRef.current = () => null;
      drawn.clear();
      messaged.view.clear();
    },
    [drawn, messaged],
  );
  const renderItem = useCallback(
    ({ item, index }: { item: ConversationRow; index: number }) =>
      renderRowRef.current(item, index),
    [],
  );
  const [lastExtraData] = useState(() => createLast<object>());
  const listExtraData = lastExtraData(
    [
      listRows,
      services,
      note !== null,
      loadingEarlier,
      bot,
      task.key,
      generation,
      obscured,
      lineOnScreen,
      onScreen,
      visibleBotFiles,
      files?.drawnOn,
      files?.canLoad,
      !!files?.onOpen,
      cards?.drawn,
      actions.env?.drawn,
      actions.threads,
      ringed,
      foundCard,
      reduce,
      ending,
      shelf.notes,
      activityVersion,
      decides,
      link.canApprove,
      fresh.current,
      state.connection,
      extras,
      filesAttached,
      may.writes,
      wait,
      opened,
      selected,
      state.bots,
      state.tasksByBot,
      tasksToCome(state),
      transcript?.runs,
      widgets,
      byId,
      transcript?.sessionId,
    ],
    () => ({}),
  );

  // Jump to latest and a send are newer than a Search result or card still to be brought in (#3401).
  const toEnd = () => {
    cancelJump();
    pin.current = null;
    if (resumeAt.current) endRestore();
    places?.delete(task.key);
    setUnseenAt(null);
    openedEvent.current = null;
    setHolding(false);
    void scroller.current?.scrollToEnd({ animated: mayMove() });
  };

  const listed = state.tasksByBot[bot.id] ?? [];
  // Covered, the chat keeps its rows: the system bar draws More while the next page slides over or
  // away, and emptied it shows a bare outline (#3220). The offer still turns over with `obscured`.
  const taskCount = onTasks && !showingInfo ? otherTaskCount(bot.id, listed, task.key) : null;
  // On the folded Duo iOS draws the system bar's items in the vertical bar: the rail is there
  // either way, and the page keeps clear of it. Covered, the chat still leaves its controls to the
  // bar, held by the page in front, so they never show in the page as it slides (#3220).
  const rail = useVerticalBar();
  const vertical = rail && !navBar;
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
    rows: chatMenuRows(
      taskCount,
      !showingInfo && !elsewhere(opened, menuGateway),
      redact,
      tasksToCome(state),
    ),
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
  // Never taller than what the header and the keyboard leave, less a line of the chat to read and
  // to drag: what stands over the message box scrolls instead. Where even that is too little, the
  // chat's line goes before the box, Send or a button (`fixedParts`).
  const footRoom = Math.max(0, viewHeight + footHeight - keyboardInset - readingTop);
  const footFixed = Object.values(fixedParts).reduce((sum, height) => sum + height, 0);
  const chatLine = Math.max(TOUCH.taskRow, fieldMaxHeight(fontScale, windowHeight, 1));
  const footMost = actions.inlineQuote
    ? footRoom
    : Math.max(footRoom - chatLine, Math.min(footRoom, footFixed));
  const settledLine = (asked: boolean) =>
    gone && (
      <SettledChat
        gone={gone}
        connection={state.connection}
        opened={opened}
        canReopen={writes && may.writes && !task.cantChange}
        heard={!obscured}
        asked={asked}
      />
    );
  const statusStrip = (compact = false) => (
    <View style={{ paddingHorizontal: S["space-3"] }}>
      <StatusStrip state={state} taskKey={task.key} phase={phase} retry={retry} compact={compact} />
    </View>
  );
  const frame = (
    <ScreenFrame
      top={!navBar}
      rail={rail}
      pane={sidebar && !sidebar.hidden ? "detail" : undefined}
      pointerEvents={showingInfo ? "none" : "auto"}
      accessibilityElementsHidden={showingInfo}
      importantForAccessibility={showingInfo ? "no-hide-descendants" : "auto"}

      style={{ flex: 1, backgroundColor: c.bg }}
    >
      <View
        style={{ flex: 1 }}
        onTouchStart={outside.tap}
        onLayout={({ nativeEvent }) => {
          chatHeightRef.current = nativeEvent.layout.height;
          if (!hasMessages && !restoring && !tightChat) setChatHeight(nativeEvent.layout.height);
        }}
      >
        {/* Reserve the notice's space before placing the blur below it. */}
        <ScrollView
          testID="chat-notice"
          keyboardShouldPersistTaps="handled"
          onLayout={({ nativeEvent }) => {
            // The strip moves the keyboard wrapper. Its inner scroll view still reports y = 0.
            const height = nativeEvent.layout.height;
            const diff = height - noticeHeight;
            setNoticeHeight(height);
            if (diff && !showingInfo && !following.current && extent.current.view > 0)
              scroller.current?.setVisibleContentAnchorOffset((offset) => offset + diff);
          }}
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
        {/* Under the bar a main conversation with messages has nothing left of its header. */}
        {!(navBar && compactHeader && task.isMain) && (
          <View
            testID={compactHeader ? "chat-header-compact" : "chat-header-overlay"}
            pointerEvents="box-none"
            onLayout={
              compactHeader
                ? undefined
                : ({ nativeEvent }) => setHeaderHeight(nativeEvent.layout.height)
            }
            style={
              !floating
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
            {floating && <ChatBackdrop />}
            <ChatHeader
              bot={bot}
              pose={faceState}
              reply={reply}
              ending={faceEnding}
              current={fresh.current && ready}
              visible={!obscured}
              vertical={vertical}
              inBar={navBar}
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
              task={task.isMain ? undefined : title}
            />
          </View>
        )}
        {/* The rows go on under the message box's glass: this clips them at the screen's foot, and
            the list keeps its own height, so what counts as its end is unchanged. */}
        <View
          style={{
            flex: 1,
            marginBottom: -underfoot,
            paddingBottom: underfoot,
            overflow: "hidden",
          }}
        >
          <KeyboardAwareLegendList
            style={{ flex: 1, overflow: "visible" }}
            ref={scroller}
            testID="transcript"
            accessibilityLabel="Conversation"
            data={listRows}
            keyExtractor={rowKey}
            renderItem={renderItem}
            extraData={listExtraData}
            // A mounted row never takes another row's state. Offscreen rows can still unmount.
            recycleItems={false}
            initialScrollAtEnd={startAtEnd}
            maintainScrollAtEnd={
              !showingInfo && !holding && unseenAt === null && !restoring && !actions.inlineQuote
            }
            // Not following, the list takes up the end again only where the chat does: at it.
            maintainScrollAtEndThreshold={atEnd && viewHeight > 0 ? NEAR_END / viewHeight : 0}
            // A page can push the old viewport offscreen and replace its first stamp. The list
            // anchors by surviving keys, also when Raw or streaming output grows a row above
            // the reader. Row order matters here: layout callbacks can arrive out of order.
            maintainVisibleContentPosition
            keyboardOffset={footGap}
            // The native near-end preset uses 20 points. Lift exactly when the chat follows.
            keyboardLiftBehavior={
              atEnd && !holding && !showingInfo && !actions.inlineQuote ? "always" : "never"
            }
            // A drag down takes the keyboard with it; a tap on a message's button acts at once.
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{
              // The compact header's own padding parts it from the transcript.
              paddingTop: contentTop,
              paddingHorizontal: S["space-4"],
              paddingBottom: S["space-6"],
            }}
            ListHeaderComponent={
              <View
                onLayout={({ nativeEvent }) => {
                  // On iOS the list anchors rows but skips its header. A refresh note or loading
                  // line can change in the same frame as a prepend: add both movements without
                  // an absolute scroll, which would stop a drag handing off to momentum.
                  const previous = headerSize.current;
                  const height = nativeEvent.layout.height;
                  headerSize.current = height;
                  headerReady.current = listRows.length > 0;
                  // Then the saved place is checked again, once the list's own move for the new
                  // header has come as a scroll a frame later.
                  if (resumeAt.current)
                    requestAnimationFrame(() => requestAnimationFrame(bringIntoView));
                  // The loading line going moves the reader at once, not at the next size change.
                  if (pin.current && height !== previous) settlePinSoon();
                  if (
                    !pin.current &&
                    previous &&
                    height !== previous &&
                    !following.current &&
                    scrollY.current >= contentTop + previous
                  )
                    scroller.current?.setVisibleContentAnchorOffset(
                      (offset) => offset + height - previous,
                    );
                }}
              >
                <View
                  testID={TRANSCRIPT_START}
                  collapsable={false}
                  onLayout={(event) => measure(TRANSCRIPT_START, event)}
                  style={{ paddingBottom: S["space-2"] }}
                />
                {body}
              </View>
            }
            ListFooterComponent={
              setupAsk?.state === "unasked" ? (
                <Empty
                  title={
                    setupAsk.firstMessage ? "Message not sent" : notAskedWords(redact(bot.name))
                  }
                  body={setupAsk.firstMessage ? redact(setupAsk.firstMessage) : null}
                >
                  {setupAsk.refused !== undefined && (
                    <Txt
                      testID="setup-ask-refused"
                      accessibilityRole="alert"
                      size={S["text-sm"]}
                      color="text-muted"
                      style={{ textAlign: "center" }}
                    >
                      {refusalWords(setupAsk.refused, redact)}
                    </Txt>
                  )}
                  {setupAsk.job !== undefined && (
                    <View
                      testID="setup-ask-job"
                      style={{ alignSelf: "stretch", gap: S["space-1"] }}
                    >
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
              ) : null
            }
            onScroll={({ nativeEvent }) => {
              if (showingInfo || (rewrap.current.place && !rewrap.current.fallback)) return;
              actions.scrolled();
              const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
              // Before the view has its height, nothing says where the reader is.
              if (layoutMeasurement.height === 0) return;
              const inset = nativeEvent.contentInset?.bottom ?? keyboardInset;
              const left =
                contentSize.height + inset - (contentOffset.y + layoutMeasurement.height);
              if (resumeAt.current) {
                scrollY.current = contentOffset.y;
                if (!resumed(contentOffset.y, left + contentOffset.y)) return;
                endRestore();
              }
              const held = openedEvent.current;
              // Content that came in under a held event isn't followed, so the near-end
              // margin doesn't count there: the hold lasts until the reader is within a
              // point of the end. Otherwise leaving the margin ends the hold, though a
              // scroll event from before expansion can still report the old end. The margin
              // only keeps an end already followed, and never through the reader's own move.
              const end =
                (unseenAt === null || drags.current > unseenAt) &&
                (left < 1 ||
                  (unseenAt === null &&
                    !held?.newBelow &&
                    atEnd &&
                    !moving.current &&
                    left <= NEAR_END));
              if (end && unseenAt !== null) setUnseenAt(null);
              // The list's own move to keep a row below in place doesn't end the hold of a row it pinned.
              if (!pin.current?.held && (held?.newBelow ? end : !end && held?.positioned)) {
                openedEvent.current = null;
                setHolding(false);
              }
              following.current = end && openedEvent.current === null;
              setAtEnd(end);
              scrollY.current = contentOffset.y;
              // The list places a row that measures anew at once, but its move to keep the reader
              // there comes as this scroll, which can land after the pin settled against the old one.
              if (pin.current && !moving.current) settlePinSoon();
              if (contentOffset.y < EARLIER_AT) askEarlier(false);
              place.current = readingPlace(
                laidOut(),
                scrollY.current > 0 ? scrollY.current + readingTop : scrollY.current,
              );
              look();
            }}
            onScrollBeginDrag={() => {
              // A drag takes over even if a jump to the end is still in flight.
              openedEvent.current = null;
              pin.current = null;
              setHolding(false);
              bringCard.current = false;
              brought.current = null;
              answerAsked.current = null;
              field.current = null;
              if (resumeAt.current) endRestore();
              // A message opened from Search that hasn't been brought in yet stays where it is.
              cancelJump();
              drags.current += 1;
              moving.current = true;
              // With Reduce Motion the ring stays until the reader scrolls.
              if (reduce) setRinged(null);
            }}
            onScrollEndDrag={() => {
              moving.current = false;
            }}
            onMomentumScrollBegin={() => {
              moving.current = true;
            }}
            onMomentumScrollEnd={() => {
              moving.current = false;
            }}
            onLayout={({ nativeEvent }) => {
              const { height } = nativeEvent.layout;
              setViewHeight(height);
              extent.current.view = height;
              setTranscriptFits(extent.current.content <= height - keyboardInset);
              resize("view", nativeEvent.layout.width);
              look();
              bringIntoView();
              bringTarget();
              revealField();
              earlierByItself();
            }}
            onContentSizeChange={(width, height) => {
              const grew = height > extent.current.content;
              extent.current.content = height;
              setTranscriptFits(height <= extent.current.view - keyboardInset);
              resize("content", width);
              if (appField) reportAppField({ page: appField.page, layout: true });
              // A held event isn't followed, so content that comes in below it shows
              // Jump to latest, however near the end the hold left the reader.
              const held = openedEvent.current;
              if (grew && held?.positioned) {
                held.newBelow = true;
                setAtEnd(false);
              }
              // Closing can leave the reader at the end without a scroll event to say so. As on a
              // scroll, the margin only keeps an end already followed, so a card closing near the
              // end leaves the chat where it is.
              const left = height - (scrollY.current + visibleHeight());
              if (
                closedEvent.current &&
                openedEvent.current === null &&
                unseenAt === null &&
                (left < 1 || (atEnd && left <= NEAR_END))
              ) {
                following.current = true;
                setAtEnd(true);
              }
              closedEvent.current = false;
              if (showingInfo && grew && height > visibleHeight()) {
                setUnseenAt(drags.current);
                following.current = false;
                setAtEnd(false);
              }
              // After a drag the list takes up the end again only by itself. Until then, content that
              // comes in far below leaves the reader above the end, where Jump to latest shows (#6298).
              if (
                grew &&
                drags.current > 0 &&
                left > NEAR_END &&
                !scroller.current?.getState().isFollowingEnd
              ) {
                following.current = false;
                setAtEnd(false);
              }
              // A reply can grow without scrolling. Once its rows report, remember the new
              // share already read for the next fold or return from Recent.
              const opened = openedEvent.current;
              const pinned = pin.current;
              if (pinned) {
                settlePinSoon();
                if (!pinned.held)
                  setTimeout(() => {
                    if (pin.current === pinned) pin.current = null;
                  }, PIN_MS);
              }
              requestAnimationFrame(() => {
                if (opened !== null) showOpenedEvent(opened);
                if (rewrap.current.place && !rewrap.current.fallback) return;
                place.current = readingPlace(
                  laidOut(),
                  scrollY.current > 0 ? scrollY.current + readingTop : scrollY.current,
                );
              });
              bringIntoView();
              bringTarget();
              earlierByItself();
            }}
          />
        </View>
        {/* Beside the card the run waits on, the pill only says so again, over its choices (#3222). */}
        {jumpShown && (
          <JumpToLatest
            phrase={running?.kind === "running" ? running.text : null}
            onPress={toEnd}
            compact={tightChat}
            onHeight={setJumpHeight}
            footGap={footGap}
          />
        )}
        {quoteBack !== null && (
          <KeyboardStickyView
            offset={{ opened: footGap }}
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
                cancelJump();
                const box = boxOf(quoteBack.key);
                void scroller.current?.scrollToOffset({
                  offset: (box?.y ?? 0) + quoteBack.offset,
                  animated: mayMove(),
                });
                setQuoteBack(null);
              }}
            />
          </KeyboardStickyView>
        )}
      </View>
      <KeyboardStickyView
        offset={{ opened: footGap }}
        onLayout={({ nativeEvent }) => setFootHeight(nativeEvent.layout.height)}
        style={{ flexShrink: 1, ...(viewHeight > 0 && footHeight > 0 && { maxHeight: footMost }) }}
      >
        {/* The chat fades under the message box, down to the keyboard or the screen's foot. */}
        {hasComposer && (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: -Math.max(keyboardHeight, footGap),
              // The quote bar has no glass of its own to be read on.
              ...(actions.inlineQuote
                ? { backgroundColor: c.bg }
                : {
                    backgroundImage: `linear-gradient(to bottom, ${c.bg}00, ${c.bg}cc ${footHeight}px, ${c.bg}cc)`,
                  }),
            }}
          />
        )}
        {actions.copying && (
          <Txt
            testID="copy-reading"
            size={S["text-sm"]}
            color="text-muted"
            style={{ paddingHorizontal: S["space-4"], backgroundColor: c.bg }}
          >
            {MESSAGE_ACTION_WORDS.reading}
          </Txt>
        )}
        {hasComposer &&
          actions.inlineQuote &&
          (stacked(fontScale) ? (
            <ScrollView style={{ flexGrow: 0 }} keyboardShouldPersistTaps="handled">
              <ClockRow>{actions.inlineQuote}</ClockRow>
            </ScrollView>
          ) : (
            <ClockRow>{actions.inlineQuote}</ClockRow>
          ))}
        {(!hasComposer || actions.inlineQuote) && settledLine(false)}
        {hasComposer && (
          <View style={actions.inlineQuote ? { display: "none" } : { flexShrink: 1 }}>
            <Composer
              over={(asked) => (
                <>
                  {!actions.inlineQuote && settledLine(asked)}
                  <NeedsSubscriptionLine bot={bot} state={state} />
                </>
              )}
              onFixed={fixPart}
              team={
                team && task.teamChat
                  ? { chat: task.teamChat, info: team, bots: state.bots }
                  : undefined
              }
              edit={edit}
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
              asMessage={asMessage}
              onSeparate={previewId ? () => switchAnswer(previewId, false) : undefined}
              autoFocus={autoFocus}
              replyToId={actions.replying?.messageId ?? null}
              quote={actions.replying}
              focusAt={focusAt}
              asideAt={asideAt}
              outside={outside}
              replyPreview={
                // Until the chat is read, as when it opens again, its question may still be open.
                previewId && secret && !answering ? (
                  ready && (
                    <View
                      testID="secret-closed"
                      style={{
                        flexDirection: stacked(fontScale) ? "column" : "row",
                        alignItems: stacked(fontScale) ? "flex-start" : "center",
                        gap: S["space-3"],
                      }}
                    >
                      <View
                        accessible
                        accessibilityLabel={`${CLOSED_SECRET.title} ${CLOSED_SECRET.text}`}
                        style={!stacked(fontScale) && { flex: 1 }}
                      >
                        <Txt size={S["text-sm"]} weight="medium">
                          {CLOSED_SECRET.title}
                        </Txt>
                        <Txt size={S["text-sm"]} color="text-muted">
                          {CLOSED_SECRET.text}
                        </Txt>
                      </View>
                      <Button
                        testID="secret-clear"
                        small
                        label="Clear"
                        onPress={() => drafts.set(draftKey, "")}
                      />
                    </View>
                  )
                ) : previewId ? (
                  <ReplyBar
                    answer={
                      // The card shows the question: the bar only says what Send answers.
                      answering
                        ? { title: redact(`Answering ${bot.name}`) }
                        : {
                            title: COMPOSER_WORDS.unsentAnswer,
                            text: COMPOSER_WORDS.questionGone,
                          }
                    }
                    disabled={sendingAnswer || secret}
                    onClear={() => switchAnswer(previewId, false)}
                  />
                ) : asMessage ? null : answerMode && !extras && !filesAttached ? (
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
              fieldLines={tightChat || tightAnswer ? 1 : undefined}
              fieldShortfall={
                hasMessages && jumpHeight > 0 && viewHeight > 0
                  ? jumpShortfall(viewHeight - keyboardInset, readingTop, jumpHeight)
                  : undefined
              }
              notice={composerNotice}
              onNotice={keepComposerNotice}
              onStarted={(replied) => replied && actions.clearReply(replied)}
              // Its reply went as it left the field (`onReply`): one chosen since stays.
              onSent={(_replied, messageId, chosen) => {
                toEnd();
                if (chosen) actions.sent(messageId, chosen);
              }}
              // Back with its words, the reply is the one chosen again, unless the bar holds another.
              onReply={(replied, back) =>
                back ? !actions.replying && actions.env?.reply(back) : actions.clearReply(replied)
              }
            />
          </View>
        )}
      </KeyboardStickyView>
      {!hasComposer &&
        (composes && may.bar ? (
          <OthersChat
            bar={may.bar}
            stop={
              stop && {
                name: redact(stop.name),
                press: () =>
                  void send(stop.command).catch((error) => {
                    if (stop.command.type === "stopBotTeam")
                      Alert.alert(
                        redact(TEAM_CHAT_WORDS.notStopped(team?.name ?? title, error)),
                        refusalWords(error, redact),
                      );
                  }),
              }
            }
            onNewChat={onNewChat}
            onMark={onOwnMark}
          />
        ) : (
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
        ))}
      {actions.sheet}
      {actions.renderThread(shownRows)}
      {routine && (
        <RoutineEditor
          state={state}
          target={{ mode: "new", botId: routine.botId, from: routine }}
          now={now}
          onClose={() => setRoutine(null)}
          onSaved={() => {
            setRoutine(null);
            AccessibilityInfo.announceForAccessibilityWithOptions("Routine created", {
              queue: true,
            });
          }}
        />
      )}
    </ScreenFrame>
  );
  const conversation = (
    <FileLinksContext.Provider value={fileLinks}>
      <ChatInFrontContext.Provider value={!obscured}>
        {transcript && files && (
          <ChatFileLinks taskKey={task.key} items={transcript.items} opening={files} />
        )}
        <ShowPageContext.Provider value={pageShower}>
          <OpenExchange.Provider value={canShowInfo ? setInfo : null}>
            <AppFieldContext.Provider value={reportAppField}>
              <QuoteJumpContext.Provider value={quoteJumps}>{frame}</QuoteJumpContext.Provider>
            </AppFieldContext.Provider>
          </OpenExchange.Provider>
        </ShowPageContext.Provider>
      </ChatInFrontContext.Provider>
    </FileLinksContext.Provider>
  );

  return (
    <View style={{ flex: 1 }}>
      {navBar && !showingInfo && (
        <NavBar
          title={redact(task.isMain ? bot.name : title)}
          titleView={
            <TitlePill
              bot={bot}
              pose={faceState}
              reply={reply}
              ending={faceEnding}
              current={fresh.current && ready}
              visible={!obscured}
              compact
              onProfile={canShowInfo ? onProfile : undefined}
            />
          }
          items={
            menu.rows.length > 0
              ? [
                  {
                    id: "chat-more",
                    label: moreLabel,
                    symbol: "ellipsis",
                    // A row of an earlier offer is not this one's: its press finds nothing.
                    menu: menu.rows.map((row) => ({
                      id: `${menu.offer}:${row.id}`,
                      label: row.title,
                      symbol: row.symbol,
                      onPress: () => chooseMore({ offer: menu.offer, id: row.id }),
                    })),
                  },
                ]
              : []
          }
        />
      )}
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
      {showingInfo && typeof info === "object" && (
        <Exchange
          key={task.key}
          state={state}
          taskKey={task.key}
          me={bot}
          other={info}
          files={files}
          onBack={() => setInfo(false)}
          left={backSwipe?.left ?? 0}
          onPreviewChat={backSwipe ? setInfoReveal : undefined}
        />
      )}
      {showingInfo && typeof info !== "object" && (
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
          model={typeof info === "string" ? info : undefined}
        />
      )}
    </View>
  );
}

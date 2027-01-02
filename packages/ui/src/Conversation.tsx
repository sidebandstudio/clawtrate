import { keepTabInside } from "./chat-focus.ts";
import { GONE_WORDS, goneLine, type GoneChat } from "./gone-chat.ts";
import { SettledChat } from "./SettledChat.tsx";
import { OnePaneUpdate } from "./ThisMacUpdate.tsx";
import { BesideAppContext, ChatApps } from "./apps/AppCard.tsx";
import { AppTag } from "./apps/AppChat.tsx";
import { ThemeExchangeRow, useThemeExchanges } from "./appearance/designer/ThemeExchange.tsx";
import { exchangePositions, type ThemeExchange } from "./appearance/designer/theme-chat.ts";
import type {
  ApprovalCard,
  ReadingContext,
  Bot,
  ConnectionState,
  DiscoveryState,
  GatewayStamp,
  Run,
  Task,
  TaskCall,
  TeamItem,
  Transcript,
  TranscriptItem,
  WeekLimitRefused,
} from "@clawtrate/core";
import { QuoteNavigation, SentReplyQuotes } from "./ReplyQuotes.tsx";
import { OTHER_WORDS, SavedWait, syncHold, useWait, WayInRow } from "./OtherComputer.tsx";
import { BackgroundEngineCard } from "./BackgroundEngine.tsx";
import { WaitFigure } from "./WaitScene.tsx";
import { awayReason, confirmedNow, reconnectHold, type Confirmations } from "./reconnect-hold.ts";
import {
  adoptLegacyDraft,
  draftScopeOf,
  perEngineSince,
  provenLegacyScope,
} from "./legacy-drafts.ts";
import {
  THREAD_DRAG_TYPE,
  cutRow,
  echoesError,
  gatewayStamp,
  isActive,
  isTerminal,
  lastSaidItem,
  listedBots,
  LIVE_UPDATES_NOT_STARTED,
  mainTaskKey,
  noReplyWords,
  openServiceWaits,
  readingContextOf,
  rowAt,
  runWaits,
  saidErrorRows,
  serviceWaitId,
  starterAsk,
  stoppedOnNoWords,
  unansweredMessage,
  updateNoticeLine,
  updateNoticeScope,
  userMessageAfter,
  waitsForPerson,
} from "@clawtrate/core";
import { refreshNoteWords } from "./StatusStrip.tsx";
import type { LateFiles } from "./late-files.ts";
import { holdFiles } from "./unsent-here.ts";
import { useMachineChange } from "./machine-change.ts";
import { macAsk } from "./needs-you/words.ts";
import {
  changesDue,
  changesHere,
  liveRead,
  recordedRunEffort,
  recordRunEffort,
  runEffortKey,
  useModelChanges,
  useRunEffortsVersion,
} from "./task-model.ts";
import {
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { AccessBar } from "./AccessBar.tsx";
import { ClosedChat, type StopThere } from "./ClosedChat.tsx";
import { OthersChat } from "./OthersChat.tsx";
import { onReadingSent, useReadingAsk } from "./work/reading-ask.ts";
import { WeekLimitNote } from "./usage/WeekLimitNote.tsx";
import { WeekLimitRefusal } from "./usage/WeekLimitRefusal.tsx";
import { PageRequestContext, type PageRequest } from "./work/InteractivePage.tsx";
import { NameLine } from "./bots/NameLine.tsx";
import { byItselfLine } from "./bots/by-itself.ts";
import { JobLine } from "./bots/JobLine.tsx";
import { NeedsSubscriptionLine } from "./bots/WorksOn.tsx";
import { NOT_NOW, offerScope } from "./bots/setup-offers.ts";
import { NewBotLines } from "./bots/NewBotLine.tsx";
import {
  askWords,
  JOB_ROW,
  notAskedWords,
  readBotJob,
  useSavedJob,
  type SetupAsk,
} from "./bots/setup-ask.ts";
import { FirstSuggestions } from "./FirstSuggestions.tsx";
import { FirstRequestLine } from "./bots/FirstRequestField.tsx";
import {
  chatExample,
  FILL_EXAMPLE,
  requestNotSentWords,
  sendRequestWords,
} from "./bots/first-request.ts";
import { placeOnce, type UnsentDraft } from "./bots/first-request-window.ts";
import { endForm } from "./bots/bot-forms.ts";
import { requestOver } from "./bots/request-kept.ts";
import { useWithRequest } from "./bots/request-shown.ts";
import { railTaskTitles } from "./rail-task-title.ts";
import { TEAM_CHAT_WORDS, TeamHeading } from "./TeamChat.tsx";
import { namesHomes } from "./computer-title.ts";
import { TitleHome } from "./TitleHome.tsx";
import { TeamChatContext, useBotOf } from "./team-chat/context.ts";
import { TeamBand } from "./team-chat/TeamBand.tsx";
import { TeamRow } from "./team-chat/TeamRows.tsx";
import { TeamSchedule } from "./team-chat/TeamSchedule.tsx";
import { teamReceives, TeamStart, TeamSwitched } from "./team-chat/TeamStart.tsx";
import { askedFrom, waitsElsewhere } from "./team-chat/reads.ts";
import { useOpenChat, useSameSet } from "./team-chat/useOpenChat.ts";
import { OPEN_CHAT_WORDS } from "./team-chat/words.ts";
import { spokenReply, useAnnouncer } from "./announcer.ts";
import { shallowEqual, useBridge, useClawtrateSelector, useCommand } from "./bridge.tsx";
import { Avatar, Presence } from "./Avatar.tsx";
import { useClippedText } from "./clipped-text.ts";
import {
  CardScope,
  CardSlot,
  focusPending,
  oldestPending,
  OpenTaskContext,
  openWaits,
  pendingCards,
  ServiceWaitsContext,
  TrailingCards,
  useServiceWaits,
} from "./cards/index.ts";
import { macBlockedWords, macBlockOf } from "./cards/mac-blocked-words.ts";
import { waitTitle } from "./cards/service-card-words.ts";
import type { ShownWait } from "./cards/service-waits.ts";
import { approvalView, questionName } from "./cards/model.ts";
import { cardDomId } from "./cards/placement.ts";
import {
  Composer,
  draftHome,
  followDraft,
  onComposerSent,
  reachable,
  useFieldEmpty,
  useWhyBack,
  type AddDraft,
  type AttachFiles,
  type NeedsYou,
  type Notice,
  type PickFiles,
  SHORT_WINDOW,
} from "./Composer.tsx";
import { endWhy, sayWhy } from "./draft-why.ts";
import { restartingSaid } from "./engine-update.ts";
import { useWaitingSends, WaitingSends } from "./WaitingSends.tsx";
import { takeCardArrival, type CardArrival } from "./notify.ts";
import {
  callsWithoutRow,
  composerFor,
  currentRun,
  folderExplains,
  folderNotice,
  heldByEngine,
  earlierPlace,
  historyEnding,
  nextRunRow,
  lifecycleWords,
  outgoingBubbles,
  phraseCallOf,
  refusalWords,
  resentCopies,
  sendingLineFor,
  shelfMessages,
  pausedOn,
  statusLineFor,
  steersOutside,
  stopNotice,
  withOpenQuestions,
  folderWords,
  type FolderWords,
  type StatusLineView,
} from "./live.ts";
import {
  IncompleteCaption,
  OutgoingBubble,
  ResumedNote,
  RunEnding,
  RunReply,
} from "./LiveTurn.tsx";
import {
  ActionScope,
  ItemFeed,
  useQuickSteps,
  WorkingLine,
  RunFeed,
  RunLine,
  showAction,
  TurnPictures,
} from "./actions/index.ts";
import { ConversationWallpaper } from "./appearance/ConversationWallpaper.tsx";
import { LeavingStatusLine, StatusLine } from "./StatusLine.tsx";
import { useNothingNew } from "./nothing-new.ts";
import { FindBar } from "./Find.tsx";
import { droppedFiles } from "./file-refusals.ts";
import { earlierReader, findHistory } from "./find-history.ts";
import { GapContext, GapLine, GAP_WORDS, LoadFailed, LoadMore } from "./GapLine.tsx";
import {
  byItself,
  EARLIER_AT_PX,
  gapBetween,
  gapFrom,
  goesUp,
  moves,
  MOVES,
  pageEdge,
  READ_PAST,
  seekOn,
  selectsIn,
  type SeekWay,
  type Way,
} from "./read-back.ts";
import {
  allowedOn,
  availableScreen,
  contextWords,
  daysAgo,
  fullDate,
  homeLabel,
  machineName,
  sentence,
  sessionMac,
  stampTime,
} from "./format.ts";
import { railClock } from "./railTime.ts";
import { BudgetLine, UsageNotes } from "./usage/ConversationUsage.tsx";
import { VoiceKeyLines } from "./VoiceKeyLine.tsx";
import { HeldLines } from "./routines/HeldLine.tsx";
import { ArrowDownIcon, ArrowLeftIcon, BackIcon, CloseIcon, PanelIcon } from "./icons.tsx";
import { SystemLine } from "./GatewayEventLine.tsx";
import { EngineLine, MissedRunLine } from "./EngineLine.tsx";
import { RoutineMadeLine } from "./routines/RoutineMade.tsx";
import { RunsUsedLine } from "./bots/RunLimit.tsx";
import { OwnChanges } from "./bots/OwnChanges.tsx";
import { ownChangesByRun, type OwnChange } from "./bots/own-changes.ts";
import { SettingChangeLine, SettingLine } from "./bots/SettingLine.tsx";
import { HandedCard } from "./cards/HandedCard.tsx";
import { withoutCardAnswers } from "./hand-to.ts";
import { UpdateLine } from "./UpdateLine.tsx";
import { SkillNoteLine, type SkillNoteItem } from "./SkillNotes.tsx";
import {
  FilesMessage,
  itemText,
  MessageProvider,
  MessageUnit,
  QuestionQuote,
  ReplyQuote,
  ThreadView,
  userCut,
} from "./Messages.tsx";
import { CutNotice, cutOf, PersonText, useWholeReads, WholeReadsProvider } from "./whole-text.tsx";
import { commentsOf, routineWords } from "./message-words.ts";
import { routineBotOf } from "./routines/runnable.ts";
import { SentFiles } from "./SentFiles.tsx";
import { SentLinkActionsContext, SentLinksContext } from "./ThreadLink.tsx";
import { draggedThread, LINK_CHAT_WORDS, linkBox } from "./thread-links.ts";
import { ReplyFiles } from "./ReplyFiles.tsx";
import { AnswerFiles } from "./AnswerFiles.tsx";
import { CitedOpen } from "./CitedOpen.tsx";
import { NO_BOTS_WORDS, quotedAs, takesChats, writtenBy } from "./whose.ts";
import { citedAnswers } from "./work/cited-answers.ts";
import { computerSession } from "./work/live-computer.ts";
import { LiveComputer } from "./work/LiveComputer.tsx";
import { macKey } from "./work/mac-watch.ts";
import { createReplyCache, ReplyCache } from "./Markdown.tsx";
import { keptApart, MessageBoundary, MessageWords } from "./MessageBoundary.tsx";
import { ChatDocuments, ChatDocumentsContext } from "./BotFiles.tsx";
import { FilesSaved, MessageFilesProvider } from "./MessageFiles.tsx";
import { messageFiles, type MessageFiles } from "./message-files.ts";
import { WorkLinksContext, type CallRef } from "./work/links.tsx";
import { OldDrafts } from "./OldDrafts.tsx";
import { FollowingContext } from "./brief/Repeat.tsx";
import { drawnBrief } from "./brief/words.ts";
import { itemIdentity, NEAR_BOTTOM_PX, useHoldPlace } from "./hold-place.ts";
import { moveFloor, pressPlace } from "./press-place.ts";
import { keepShown, landOn, prepareHistoryJump, rowAtEdge, turnAtLine } from "./reading-line.ts";
import { useShowCommands, useShowThinking } from "./preferences.ts";
import { BriefTurn, StartedLine, starterOf, type Starter } from "./StartedBy.tsx";
import { JUMP_OPENED, openedLine, openFoldsAround, runOfWorkingLine } from "./folds.ts";
import { NewerContext, NewerNote, type Newer } from "./search/found.tsx";
import { FIRST_RUN_WORDS } from "./setup/first-run-words.ts";
import {
  awayFrom,
  chatOn,
  keepLastRead,
  lastReadOf,
  onLeaving,
  onReturn,
  placeAmong,
  placeIn,
  readingLine,
  returnedCaret,
  sawThen,
  tookReturn,
  waitingFor,
  type MessagePlace,
  type WayBack,
} from "./return-place.ts";
import { foldCalls } from "./calls.ts";
import { CallRow, type OpenedCalls } from "./CallRow.tsx";
import { CallLayer, CallProvider } from "./Call.tsx";
import { command, shortcutKeys } from "./shortcut-keys.ts";

/** No task confirmed: a conversation drawn without the shell's confirmations. */
const NO_CONFIRMATIONS: Confirmations = new Map();

/** When drafts were first kept per engine on this device; never, when storage can't say. */
let perEngine: number | null = null;
const draftsPerEngineSince = () => {
  if (perEngine === null) {
    try {
      perEngine = perEngineSince(localStorage, Date.now());
    } catch {
      perEngine = Number.NEGATIVE_INFINITY;
    }
  }
  return perEngine;
};

function scrolledAway(element: HTMLElement, pinned: number | null): boolean {
  return (
    pinned !== null &&
    pinned - element.scrollTop >= 1 &&
    element.scrollHeight - element.scrollTop - element.clientHeight >= 1
  );
}

/** "@June" before the words of a message that went to June alone. */
function NamedBot({ botId }: { botId: string }) {
  return <bdi className="team-named">@{useBotOf()(botId).name}</bdi>;
}

/**
 * One transcript item. Your message is a bubble; the bot's item is its
 * bubbles, action cards and "Thought" lines in their order (section 7).
 */
const Turn = memo(function Turn({
  taskKey,
  item,
  live = false,
  incomplete = false,
  starter = null,
  to,
  named = false,
}: {
  taskKey: string;
  item: TranscriptItem;
  live?: boolean;
  incomplete?: boolean;
  /** Who started the task, for the brief it wrote (F-565). */
  starter?: Starter | null;
  /** In a bot team's open chat, the one bot a person's message named with "@". */
  to?: string | undefined;
  /** With a team, the first of someone else's messages in a row: their name stands over it. */
  named?: boolean;
}) {
  if (item.brief && starter)
    return <BriefTurn text={itemText(item)} messageId={item.messageId} starter={starter} />;
  const role = item.role === "user" ? "user" : "assistant";
  const time = role === "user" && item.timestamp !== null ? fullDate(item.timestamp) : undefined;
  const by = writtenBy(item);
  return (
    <div
      className="turn"
      data-role={role}
      data-item={item.id}
      // A turn with words: one a machine's kept view keeps, so a reader's place can be held by it.
      data-words={
        !!item.quotes?.length ||
        item.blocks.some((block) => block.kind === "text" && block.text !== "") ||
        undefined
      }
      data-testid={live ? "live-turn" : "transcript-turn"}
    >
      {item.app && <AppTag id={item.app} />}
      {item.replyTo && <ReplyQuote item={item} />}
      {item.answers && <QuestionQuote item={item} />}
      {(named || item.via) && by !== null && (
        <div
          className="msg-caption"
          data-over=""
          data-testid={item.via ? "message-via" : "message-from"}
        >
          <span>{by}</span>
        </div>
      )}
      {role === "assistant" ? (
        <>
          <ItemFeed itemId={item.id} />
          {(!!item.pictures?.length || !!item.files?.length) && (
            <>
              <TurnPictures taskKey={taskKey} item={item} />
              <FilesSaved itemId={item.id} />
            </>
          )}
          <NewerNote item={item.id} />
        </>
      ) : (
        <MessageUnit
          message={
            item.messageId
              ? {
                  messageId: item.messageId,
                  role: "user",
                  text: itemText(item),
                  comments: commentsOf(item),
                  cut: userCut(item),
                  routine: routineWords(item, true) ?? undefined,
                  routineFiles: !!item.attachments?.length,
                  from: item.from,
                  via: item.via,
                  writerUnknown: item.writerUnknown,
                }
              : null
          }
        >
          {item.quotes && (
            <MessageBoundary shows={item.quotes}>
              <SentReplyQuotes messageKey={item.idempotencyKey ?? item.id} quotes={item.quotes} />
            </MessageBoundary>
          )}
          <SentFiles
            taskKey={taskKey}
            messageKey={item.idempotencyKey ?? item.messageId ?? null}
            files={item.attachments ?? []}
            sentAt={item.timestamp}
          >
            {item.blocks.some((block) => block.kind === "text" && block.text.trim()) && (
              <SentLinksContext.Provider
                value={{
                  links: item.links ?? [],
                  // Nothing to unlink on a message this person can't change.
                  messageId: item.cantChange ? null : (item.messageId ?? null),
                  taskKey,
                }}
              >
                {item.blocks.map((block, i) => {
                  if (block.kind !== "text" || !block.text.trim()) return null;
                  const cut = cutOf(item, i);
                  const inBubble = (words: ReactNode) => (
                    // Named for a screen reader by who wrote it; to the eye its side says it.
                    <div
                      className="msg"
                      data-role={role}
                      role="group"
                      aria-label={quotedAs(item)}
                      tabIndex={-1}
                    >
                      <div className="bubble" title={time}>
                        {to !== undefined && i === 0 && <NamedBot botId={to} />}
                        {words}
                      </div>
                    </div>
                  );
                  return (
                    <Fragment key={i}>
                      {/* Passages quoted with "Ask about this" above the words, drawn in part or whole. */}
                      <MessageWords text={block.text} person bubble={inBubble}>
                        <PersonText text={block.text} cut={cut} bubble={inBubble} />
                      </MessageWords>
                      <CutNotice text={block.text} cut={cut} />
                    </Fragment>
                  );
                })}
              </SentLinksContext.Provider>
            )}
          </SentFiles>
        </MessageUnit>
      )}
      {/* On the engine, a steer its turn's agent has not been given yet is not part of the reply:
          it says so until the engine records that it was given. */}
      {item.steerWaiting && (
        <div className="msg-caption" data-testid="steer-waiting">
          <span>Telling it now…</span>
        </div>
      )}
      {incomplete && <IncompleteCaption />}
    </div>
  );
});

export { cutRow, echoesError, heldByEngine, historyEnding };

/**
 * The conversation's one heading while a task is open: a task's title, or in the bot's main
 * conversation the bot's name, for screen readers only, since the header already names the bot
 * (docs/design/bot-opens-main.md). Drawn once for the task, first in its transcript, whatever
 * state the conversation is in (`TaskTranscript`): the same heading from loading to empty to its
 * first message, so focus on it stays and nothing reads it again. A task's title shows where its
 * messages do (`shown`); elsewhere only a screen reader has it, as the state's words show instead.
 */
function TaskHeading({ task, bot, shown }: { task: Task; bot: Bot; shown: boolean }) {
  const main = task.isMain === true;
  return (
    <h1
      className={shown && !main ? "task-line" : "task-line visually-hidden"}
      dir="auto"
      tabIndex={-1}
    >
      {main ? bot.name : task.title}
    </h1>
  );
}

/**
 * An open task's transcript, kept through every state of its conversation: its scroller, its
 * column and its heading first in it, with the state drawn after the heading. The messages
 * (`normal`) make it the Transcript region the reader scrolls and tabs to; while loading, its
 * column says so; a state with nothing to read (`empty`) lays out as if the column weren't there.
 */
function TaskTranscript({
  task,
  bot,
  state,
  status,
  wrap,
  children,
}: {
  task: Task;
  bot: Bot;
  state: "normal" | "loading" | "empty";
  status: string | undefined;
  wrap: (element: HTMLDivElement | null) => void;
  children: ReactNode;
}) {
  const normal = state === "normal";
  // Leaving the messages, the scroller lets go of where they were followed or read to, before the
  // state is drawn: its floor and its scroll would keep a long chat's height and put the state,
  // and what it offers, above the view. The messages, when they come back, put themselves.
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || normal) return;
    element.scrollTop = 0;
  }, [normal]);
  return (
    <div className="transcript-wrap" ref={wrap}>
      <div
        ref={scroller}
        className="transcript"
        tabIndex={normal ? 0 : undefined}
        role={normal ? "region" : undefined}
        aria-label={normal ? "Transcript" : undefined}
        data-testid="transcript"
        data-status={normal ? status : undefined}
        onKeyDown={normal ? moveBetweenMessages : undefined}
      >
        <div
          className="transcript-inner"
          data-empty={state === "empty" || undefined}
          aria-busy={state === "loading" || undefined}
          aria-label={state === "loading" ? "Loading conversation" : undefined}
        >
          <TaskHeading task={task} bot={bot} shown={state !== "empty"} />
          {children}
        </div>
        {normal && <div className="transcript-floor" aria-hidden="true" />}
      </div>
    </div>
  );
}

/**
 * The transcript is one Tab stop: Up and Down go from it to the first or last message in view, and
 * from a message to the one before or after it. Past the ends they scroll, as on the transcript.
 */
function moveBetweenMessages(event: ReactKeyboardEvent<HTMLDivElement>) {
  const down = event.key === "ArrowDown";
  if (!down && event.key !== "ArrowUp") return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const region = event.currentTarget;
  const at = event.target as HTMLElement;
  const messages = [...region.querySelectorAll<HTMLElement>(".msg-unit, .files-message")].flatMap(
    (unit) =>
      unit.matches(".files-message") ? unit : (unit.querySelector<HTMLElement>(".msg") ?? []),
  );
  const view = region.getBoundingClientRect();
  // The protected band at the top keeps the header and the strip clear, as Find's match does.
  const top =
    view.top + Number.parseFloat(getComputedStyle(region.firstElementChild ?? region).paddingTop);
  let next: HTMLElement | undefined;
  if (at === region) {
    let index = down ? rowAtEdge(messages, top) : rowAtEdge(messages, view.bottom, "bottom");
    while (messages[index]) {
      const box = messages[index]!.getBoundingClientRect();
      if (down ? box.bottom > top : box.top < view.bottom) {
        next = messages[index];
        break;
      }
      index += down ? 1 : -1;
    }
  } else {
    const index = messages.indexOf(at);
    if (index === -1) return;
    next = messages[index + (down ? 1 : -1)];
  }
  if (!next) return;
  event.preventDefault();
  // Over the gap of a chat being read back there is more: it is read first.
  if (at !== region && gapBetween(region, at, next)) {
    region.dispatchEvent(new CustomEvent(READ_PAST, { detail: down ? "down" : "newest" }));
    return;
  }
  next.focus({ preventScroll: true });
  const box = next.getBoundingClientRect();
  if (box.top < top) region.scrollTop += box.top - top;
  else if (box.bottom > view.bottom)
    region.scrollTop += Math.min(box.bottom - view.bottom, box.top - top);
}

/** Under the task's name: how much of the model's context the task uses, once the gateway reports it. */
function TaskContext({ task }: { task: Task }) {
  const words = contextWords(task.context);
  if (!words) return null;
  return (
    <p className="task-context" data-testid="task-context">
      {words}
    </p>
  );
}

const STAMP_GAP_MS = 10 * 60_000;
const startOfDay = () => new Date(railClock.minute()).setHours(0, 0, 0, 0);

/** Said where a conversation's history begins inside a run whose start wasn't read (#1670). */
export const EARLIER_NOT_SHOWN = "Earlier messages aren't shown here.";

/** Said at the top while the page before what is shown is read (#1670). */
export const EARLIER_LOADING = "Loading earlier messages…";

export { EARLIER_AT_PX };

/**
 * Whether the page before what is shown is to be read (#1670): the reader is within
 * `EARLIER_AT_PX` of the top, and the task has history before it that it can still keep.
 */
export function wantsEarlier(
  transcript: Pick<Transcript, "status" | "hasMore" | "startsInRun" | "earlierLimit" | "readsBack">,
  scrollTop: number,
): boolean {
  return transcript.status === "ready" && goesUp(transcript) && scrollTop < EARLIER_AT_PX;
}

/**
 * The line over a conversation whose history begins inside a run, the message that started it not
 * read (`Transcript.startsInRun`): one line, in place of a time with nothing of the run under it.
 */
export function EarlierNotShown({
  transcript,
  loading = false,
  onAgain,
  onLoad,
}: {
  transcript: Pick<Transcript, "startsInRun" | "earlierLimit" | "readsBack" | "gapBefore">;
  /** The page before what is shown is being read (`loadEarlier`). */
  loading?: boolean;
  /** That read failed: a press tries it again. */
  onAgain?: () => void;
  /** The chat is as long as it can be shown: a press brings the page before, if no scroll did. */
  onLoad?: () => void;
}) {
  const ends =
    transcript.startsInRun === true ||
    (transcript.earlierLimit === true &&
      transcript.readsBack !== true &&
      transcript.gapBefore === undefined);
  if (loading && !ends)
    return (
      <p className="event-line" data-side="center" data-testid="earlier-loading" role="status">
        {EARLIER_LOADING}
      </p>
    );
  if (onAgain && !ends) return <LoadFailed words={GAP_WORDS.earlierFailed} onAgain={onAgain} />;
  if (!ends) return onLoad ? <LoadMore words={GAP_WORDS.loadEarlier} onLoad={onLoad} /> : null;
  return (
    <p className="event-line" data-side="center" data-testid="earlier-not-shown">
      {EARLIER_NOT_SHOWN}
    </p>
  );
}

/** What the reading of an action needs beyond each call: the bots' names, as the cards name them. */
function useReading(): ReadingContext {
  const bots = useClawtrateSelector((s) => s.bots);
  return useMemo(
    () => ({ botName: (id: string) => bots.find((each) => each.id === id)?.name ?? null }),
    [bots],
  );
}

/**
 * A long task opens with its newest messages, several screens of them, and draws the older ones
 * this many at a time once the frame is drawn, so opening it never waits on all of them (#3090).
 */
const DRAWN_AT_A_TIME = 40;
const HISTORY_SECTION_SIZE = 10;

// Keep the most recent screenfuls independent. In older history the browser
// can lay out a section at a time. Keep a question with its reply, a run's
// updates together, and a timestamp with the message it introduces. Keep
// boundaries by id so prepends and new messages don't remount existing rows.
function historyBreaks(
  items: TranscriptItem[],
  last = items.length - HISTORY_SECTION_SIZE,
): string[] {
  const breaks: string[] = [];
  if (items.length <= 2 * DRAWN_AT_A_TIME) return breaks;
  for (let i = last; i > 0; i--) {
    const item = items[i]!;
    const previous = items[i - 1]!;
    if (
      item.role !== "user" &&
      (item.role !== "assistant" ||
        previous.role !== "assistant" ||
        (item.runId && item.runId === previous.runId))
    )
      continue;
    breaks.push(item.id);
    i -= HISTORY_SECTION_SIZE - 1;
  }
  return breaks.reverse();
}

/** The first message of the next batch, or null when it reaches the start. */
function drawnBefore(
  items: TranscriptItem[],
  from: number,
  count = DRAWN_AT_A_TIME,
): string | null {
  return from > count ? items[from - count]!.id : null;
}

/** How long after the reader stops scrolling their place goes to the host. */
const PLACE_WAIT_MS = 400;

/** Whether a view this far above the end shows the end: less than a pixel is rounding. */
const showsEnd = (distance: number) => distance < 1;

/**
 * The scrolling transcript of one task. Mounted per task, so opening a task
 * starts at its latest message, or where it was left in this window. New output
 * follows only a reader who is already at the end; anyone reading older messages
 * keeps their place and gets a "Jump to latest" control instead.
 */
const TranscriptView = memo(function TranscriptView({
  exchanges,
  task,
  bot,
  transcript: given,
  suggestions,
  note,
  liveOptions,
  onAnnounce,
  wrap,
  whole,
  readEarlier,
  approvalInView,
}: {
  exchanges: ThemeExchange[];
  task: Task;
  bot: Bot;
  transcript: Transcript;
  suggestions: ReactNode;
  note: ReactNode;
  liveOptions: LiveOptions;
  onAnnounce: (text: string) => void;
  /** The task's transcript's wrap, kept through its states (`TaskTranscript`). */
  wrap: HTMLDivElement | null;
  /** Something looks for a message in the transcript, such as Find: every message is drawn. */
  whole: boolean;
  readEarlier: ((way?: Way) => Promise<void>) | null;
  /** The approval "Needs you" points at is on screen, so the pill doesn't repeat it. */
  approvalInView: boolean;
}) {
  // A bot team's open chat (#4322) is drawn from its transcript with every bot's rows in it.
  const team = useOpenChat(task, given, onAnnounce);
  const transcript = team?.chat.transcript ?? given;
  const teamQuiet = useSameSet(team?.chat.quiet ?? null);
  const reading = useReading();
  const { bots, tasksByBot, connection, openclawUpdating, discovery } = useClawtrateSelector(
    (s) => ({
      bots: s.bots,
      tasksByBot: s.tasksByBot,
      connection: s.connection,
      openclawUpdating: s.openclawUpdating,
      discovery: s.discovery,
    }),
    shallowEqual,
  );
  const starter = useMemo(() => starterOf(task, bots, tasksByBot), [task, bots, tasksByBot]);
  const routineBot = useClawtrateSelector((s) => routineBotOf(s, task));
  const keepsFiles = connection.routineFiles === true;
  // The gateway's update notice is drawn as a line only in the main bot's main conversation (F-590).
  const noticeScope = useMemo(
    () =>
      updateNoticeScope({
        bots,
        tasksByBot,
        connection,
        ...(openclawUpdating ? { openclawUpdating } : {}),
      }),
    [bots, tasksByBot, connection, openclawUpdating],
  );
  const openTask = useContext(OpenTaskContext);
  // This device's changes to the task's model and effort (F-045): a grey line each, where the
  // gateway took it, and the effort each turn asked for (F-044).
  const allChanges = useModelChanges();
  const changes = useMemo(
    () =>
      changesHere(
        allChanges,
        { key: task.key, botId: task.botId, sessionId: task.sessionId ?? null },
        gatewayStamp(connection),
      ),
    [allChanges, task.key, task.botId, task.sessionId, connection],
  );
  // Each turn's effort, as recorded when this app first saw it under way, from a row read on the
  // live connection: a turn it never saw running has none, and nothing relabels one later.
  const read = liveRead(discovery.tasksRead, connection);
  const taskEffort = task.effort ?? null;
  useEffect(() => {
    if (!read) return;
    const where = { key: task.key, botId: task.botId, sessionId: task.sessionId ?? null };
    for (const run of transcript.runs)
      if (isActive(run.state)) recordRunEffort(runEffortKey(where, read, run.id), taskEffort);
  }, [read, transcript.runs, task.key, task.botId, task.sessionId, taskEffort]);
  const recorded = useRunEffortsVersion();
  const runEfforts = useMemo(() => {
    void recorded;
    const where = { key: task.key, botId: task.botId, sessionId: task.sessionId ?? null };
    const stamp = gatewayStamp(connection);
    return new Map(
      transcript.runs.map((run) => [
        run.id,
        recordedRunEffort(runEffortKey(where, stamp, run.id)) ?? null,
      ]),
    );
  }, [recorded, transcript.runs, task.key, task.botId, task.sessionId, connection]);
  // The thread open over the transcript, and what opened it, for focus to go back to.
  const [thread, setThread] = useState<{ messageId: string; from: HTMLElement | null } | null>(
    null,
  );
  const openThread = useCallback(
    (messageId: string, from: HTMLElement | null) => setThread({ messageId, from }),
    [],
  );
  const messageEnv = useMemo(
    () => ({
      taskKey: task.key,
      transcript,
      branchBot: connection.branchTask && !task.teamChat && !task.cantWrite ? bot.id : undefined,
      botName: bot.name,
      canOperate: liveOptions.interactive,
      canReact: liveOptions.mayReact,
      connected: liveOptions.connected,
      openThread,
      announce: onAnnounce,
      routineBot,
      keepsFiles,
      task,
    }),
    [
      task,
      transcript,
      connection.branchTask,
      task.teamChat,
      task.cantWrite,
      bot.id,
      bot.name,
      liveOptions.interactive,
      liveOptions.mayReact,
      liveOptions.connected,
      openThread,
      onAnnounce,
      routineBot,
      keepsFiles,
    ],
  );
  // Without commands shown, the status line says the kind of work; with thinking shown, what the
  // bot thinks shows under it (7.11).
  const [commandsShown] = useShowCommands();
  const [thinkingShown] = useShowThinking();
  // How long the open run has sent nothing (F-642): one count, for this task on this gateway.
  const nothingNewFor = useNothingNew(
    JSON.stringify([connection.gatewayId, connection.target, task.key]),
    currentRun(transcript),
    transcript,
  );
  // The run whose status line was drawn here last: only that line leaves with a fade. A run that
  // ended before the chat was opened has none here, and drawing one just to take it away would
  // move the messages above it under a press (#4789).
  const activeId = currentRun(transcript)?.id;
  const [watched, setWatched] = useState(activeId);
  if (activeId !== undefined && activeId !== watched) setWatched(activeId);
  const leaving = liveOptions.leaving?.run.id === watched ? liveOptions.leaving : null;
  // Drawing another batch of history or moving the scroll controls does not
  // change any runs. Keep their feeds and the messages that read them intact.
  // A step that ended at once keeps its running words for a moment, in its card and in this line.
  const quick = useQuickSteps(transcript.runs, liveOptions.current);
  const waitsOn = pausedOn(task, bot, connection);
  const inUse = task.personAtMac ? sessionMac(connection) : undefined;
  // The Mac this device may see the bot use. A virtual screen stays in the Computer tab.
  const macName = connection.virtualScreen ? undefined : availableScreen(connection, bot);
  const macChat = JSON.stringify([connection.gatewayId, task.key]);
  const macOf = macKey(connection, task.key);
  const mac = useMemo(
    () => (macName === undefined ? undefined : { name: macName, chat: macChat, of: macOf }),
    [macName, macChat, macOf],
  );
  const live = useMemo(
    () =>
      buildLive(bot, task, transcript, {
        ...liveOptions,
        quick,
        leaving,
        engine: connection.engine === true,
        reading,
        quiet: !commandsShown,
        thinking: thinkingShown,
        nothingNewFor,
        personAtMac: inUse,
        pausedOn: waitsOn,
        mac,
        announce: onAnnounce,
        loadsTools: task.loadsTools,
        checkingApp: task.checkingApp ? task.running?.turnId : undefined,
        limitIn: task.limitIn,
        team: teamQuiet,
      }),
    [
      bot,
      task,
      transcript,
      liveOptions,
      leaving,
      connection.engine,
      waitsOn,
      inUse,
      mac,
      onAnnounce,
      reading,
      commandsShown,
      thinkingShown,
      nothingNewFor,
      teamQuiet,
      quick,
    ],
  );
  const items: TeamItem[] = transcript.items;
  const heldCalls = transcript.calls;
  const hasMore = transcript.hasMore;
  const { gapBefore } = transcript;
  // With a gap and nothing more above it, the first message shown is the chat's first.
  const moreAbove = gapBefore === undefined ? hasMore : goesUp(transcript);
  // The calls opened here, kept while this task's transcript is drawn: a row moved into another
  // history section by an earlier page is drawn anew and opens as it was.
  const [openedCalls] = useState<OpenedCalls>(() => new Set());
  // Good call and Bad call write, as a reaction does: offered to a connection that may operate.
  const callWrites = liveOptions.mayReact === true && liveOptions.connected;
  // The task's scroller, kept through its states (`TaskTranscript`), found from this view's own
  // mark in it before anything else here reads it.
  const scroller = useRef<HTMLDivElement | null>(null);
  const mark = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    scroller.current = mark.current?.closest<HTMLDivElement>(".transcript") ?? null;
  }, []);
  // The view, while at the end, follows any change to what is drawn: its count or its last item.
  // "Jump to latest" goes by the last item, by the gateway's id of the message it shows, or else
  // its identity, never a count: a row pushed off the top of a full page, even a merged turn's
  // first row, and the "Show commands" switch are not new activity.
  const lastExchange = exchanges.at(-1);
  const studio = lastExchange ? `:${lastExchange.id}:${!!lastExchange.reply}` : "";
  const contentSize = `${items.length}:${itemIdentity(items.at(-1)?.id)}:${live.signature}${studio}`;
  // A skill note, folded or not, and a failed run's hidden error row are not new activity (F-560, #1277).
  const activity = `${activitySignature(items, live.echoes, live.signature)}${studio}`;
  // The kept view of this chat opens where its reader was (`ConnectionState.saved`), not at the end;
  // and so does a chat gone back to from a search result (`returnTo`), or left before in this window.
  const chat = chatOn(draftScopeOf(connection), task.key);
  const [last] = useState(() => (waitingFor(task.key) ? undefined : lastReadOf(chat)));
  const [opensAt] = useState(() => {
    const back = waitingFor(task.key);
    if (back) return back.place;
    if (last) return last.place && placeAmong(items, last.place);
    return connection.saved?.tasks.includes(task.key) ? (connection.saved.place ?? null) : null;
  });
  useEffect(() => tookReturn(task.key), [task.key]);
  const [atEnd, setAtEnd] = useState(opensAt === null);
  // The first message drawn, or null once all are: the newest first, down to the kept place.
  const [firstDrawn, setFirstDrawn] = useState(() => {
    const kept = opensAt && items.findIndex((item) => item.id === opensAt.item);
    // Two above the kept message, so there is something to scroll above it.
    if (kept !== null) return drawnBefore(items, kept - 2);
    // Fill the window even with short, single-line messages. Larger batches
    // can wait for the first paint, especially with tables and code to parse.
    const height = typeof window === "undefined" ? 0 : window.innerHeight;
    return drawnBefore(
      items,
      items.length,
      Math.min(DRAWN_AT_A_TIME, Math.max(20, Math.ceil(height / 40))),
    );
  });
  // Where the sections of older messages end. They stay as pages come above and below, and go with
  // their messages, so no row is drawn anew.
  const [sections, setSections] = useState(() => ({
    first: items[0]?.id,
    breaks: historyBreaks(items),
  }));
  if (sections.first !== items[0]?.id) {
    const held = new Set(items.map(({ id }) => id));
    const older = items.findIndex((item) => item.id === sections.first);
    setSections({
      first: items[0]?.id,
      breaks: [
        ...(older > 0 ? historyBreaks(items, older) : []),
        ...sections.breaks.filter((id) => held.has(id)),
      ],
    });
  }
  if (whole && firstDrawn !== null) setFirstDrawn(null);
  const drawWhole = useCallback(() => setFirstDrawn(null), []);
  // Read the latest history when the batch runs. A reply can change every
  // frame, and restarting the wait on each word would leave older rows out.
  const drawEarlier = useEffectEvent(() => {
    if (firstDrawn === null) return;
    const from = items.findIndex((item) => item.id === firstDrawn);
    setFirstDrawn(from < 0 ? null : drawnBefore(items, from));
  });
  useEffect(() => {
    if (firstDrawn === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Wait for a paint between batches. Keep the update at normal priority
    // so a stream of new words cannot interrupt every attempt to draw it.
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(drawEarlier);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [firstDrawn]);
  // What came while the reader was away is new to them.
  const [seenActivity, setSeenActivity] = useState(() =>
    last && !sawThen(last, activity) ? "" : activity,
  );
  // Yesterday's messages leave Today at midnight, also in a chat left open.
  const now = useSyncExternalStore(railClock.minutes, startOfDay, startOfDay);
  // What each finished answer offers to open, kept while nothing it depends on changes.
  const [offers] = useState(() => citedAnswers());
  // The end can come to the reader, as when a card above it folds. It is not followed from then on
  // (#3402), but with nothing further down there is nothing to go to (#9609).
  const [endShown, setEndShown] = useState(false);
  const away = !atEnd && !endShown;
  const newActivity = away && activity !== seenActivity;
  // Only a recorded answer of a completed run can change the ordinary button.
  // A first page, including the one that catches up on reconnect, sets the starting point.
  const ended = useMemo(
    () =>
      new Map(
        transcript.runs
          .filter((run) => run.state === "completed" && run.textComplete && !run.error)
          .map((run) => [run.id, run]),
      ),
    [transcript.runs],
  );
  const reply = items.findLast(
    (item) =>
      item.role === "assistant" &&
      item.runId &&
      ended.has(item.runId) &&
      !item.progress &&
      !item.callId &&
      !item.skillNote &&
      !item.updateRunId &&
      !live.echoes.has(item.id) &&
      !live.incomplete.has(item.id) &&
      (itemText(item) !== "" || !!item.pictures?.length || !!item.files?.length),
  );
  const synced = liveOptions.current ? connection.hello : null;
  const [seen, setSeen] = useState(() => ({ synced, reply: reply ?? items.at(-1) }));
  if (seen.synced !== synced) setSeen({ synced, reply: reply ?? items.at(-1) });
  const replied = synced !== null && seen.synced === synced && repliedSince(reply, seen.reply);
  // A screen or more from the end, the way back shows even with nothing new (#3006).
  const [farFromEnd, setFarFromEnd] = useState(false);

  // Whether the view follows the end, and where it last put the end. A scroll
  // the reader did not make (the content grew under a followed end) keeps
  // following; only the reader moving up stops it.
  const following = useRef(opensAt === null);
  const followTop = useRef<number | null>(null);
  const lastTop = useRef(0);
  const drawnEnd = useRef<number | null>(null);
  // A long chat is read again from its newest messages. The place in an older one waits here for
  // the pages before them, at the end, until the reader goes anywhere themselves (#6476).
  const sought = useRef(opensAt === null ? (last?.place ?? null) : null);
  // The same for one that went while the chat was open and read further back: after a long gap only
  // its newest messages come again (#7275). Emptied as the reader goes anywhere (`useHoldPlace`).
  const lost = useRef<MessagePlace | null>(null);
  /** The one looked for now, and the oldest message drawn before. */
  const lookedFor = useRef<MessagePlace | null>(null);
  const oldest = useRef("");
  // What a pointer that is down here has pressed. Until it is up, the end is still followed, and
  // the view goes to it only after.
  const [press] = useState(pressPlace);
  // The transcript's floor keeps the scrollable area at least one
  // view below where the end was put, so the browser never clamps the scroll
  // under a followed end when the content shrinks or the view grows. A clamp
  // that lands while the pin's own scroll event is queued is reported by that
  // event in the next frame, before the resize observer has followed the change;
  // if the content grew again in between, it read as the reader moving up and
  // following stopped short of the end (#219).
  // Only a place the view can rest at becomes the floor. An elastic bounce reports scroll
  // positions past either end; kept as the floor, one past the end would make itself reachable,
  // and every bounce would add empty space below the last message.
  const pinAt = useCallback(
    (top: number | null) => {
      const element = scroller.current;
      const held =
        top === null || !element
          ? top
          : Math.min(Math.max(top, 0), element.scrollHeight - element.clientHeight);
      followTop.current = held;
      if (!element) return;
      if (press.holding()) press.pin(held ?? 0);
      else moveFloor(element, held ?? 0);
    },
    [press],
  );
  const holdingRequest = useRef<{ card: Element; top: number } | null>(null);
  const toEnd = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    // In a short window the end of a request can push its title behind the floating header.
    const request =
      live.needsYou && window.matchMedia(SHORT_WINDOW).matches
        ? (element.querySelector('.request[data-pending]:not([data-pending="late"])') ??
          element.querySelector(".request[data-pending]"))
        : null;
    // A reader can scroll down past that heading. Releasing a click in the answer field
    // follows the end too, but must not put the heading back over the field.
    const held = holdingRequest.current;
    if (held?.card === request && element.scrollTop - held.top >= 1) return;
    moveFloor(element, 0);
    let top = element.scrollHeight;
    if (request) {
      const band = Number.parseFloat(getComputedStyle(element).scrollPaddingTop);
      top =
        element.scrollTop +
        request.getBoundingClientRect().top -
        element.getBoundingClientRect().top -
        band;
    }
    element.scrollTop = top;
    holdingRequest.current = request && { card: request, top: element.scrollTop };
    pinAt(element.scrollTop);
  }, [pinAt, live.needsYou]);

  // What the reader has just opened stays in view (section 18): following the
  // end never pushes the line of a card, a fold or a row they opened above the
  // top of the view. That line is held at the top instead, and the reader is
  // no longer following. So is a run's working line, known by its run: the
  // line the run ends with takes its place (#4730).
  const opened = useRef<HTMLDetailsElement | { run: string } | null>(null);
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const onToggle = (event: Event) => {
      const details = event.target as HTMLDetailsElement;
      if (details.open && details.contains(document.activeElement)) opened.current = details;
    };
    // Before the press opens it: what it opens to is then drawn under a line already held.
    const onPress = (event: Event) => {
      const target = event.target as Element;
      const run = runOfWorkingLine(target.closest('.status-line[aria-expanded="false"]'));
      const details = target.closest("summary")?.parentElement;
      if (run) opened.current = { run };
      else if (details instanceof HTMLDetailsElement && !details.open) opened.current = details;
    };
    element.addEventListener("toggle", onToggle, true);
    element.addEventListener("click", onPress, true);
    return () => {
      element.removeEventListener("toggle", onToggle, true);
      element.removeEventListener("click", onPress, true);
    };
  }, []);
  const followsEnd = useCallback(() => {
    const element = scroller.current;
    return following.current && !!element && !scrolledAway(element, followTop.current);
  }, []);
  const seeReply = useCallback(() => {
    const element = scroller.current;
    if (!replied || !reply || !element) return;
    if (followsEnd() || replyInView(element, reply.id)) setSeen({ synced, reply });
  }, [replied, reply, followsEnd, synced]);
  const follow = useCallback(() => {
    const element = scroller.current;
    // A jump that opened a fold puts the view itself: its scroll is still to be seen (onScroll).
    if (!element || press.holding() || element.querySelector(`[${JUMP_OPENED}]`)) return;
    // The browser reports a scroll a frame late, so an update can arrive before it. A view
    // moved up from where the end was put was scrolled away by the reader, and onScroll will
    // stop following it: so does this, instead of pulling it back (#3402).
    // A hidden transcript measures zero, so it counts as at the end and keeps following.
    if (scrolledAway(element, followTop.current)) {
      pinAt(null);
      following.current = false;
      setAtEnd(false);
      return;
    }
    const line = openedLine(opened.current, element);
    const inner = element.firstElementChild;
    const band = inner ? Number.parseFloat(getComputedStyle(inner).paddingTop) || 0 : 0;
    const lineTop = () => element.getBoundingClientRect().top + band;
    // Only a line in view is held: one the reader has scrolled away from is not theirs to keep.
    const inView = line !== null && line.getBoundingClientRect().top >= lineTop() - 1;
    toEnd();
    if (!line || !inView) return;
    const over = lineTop() - line.getBoundingClientRect().top;
    if (over <= 0) return;
    element.scrollTop -= over;
    pinAt(null);
    following.current = false;
    setAtEnd(false);
  }, [toEnd, pinAt, press]);

  // The page before what is shown, read when the reader reaches the top (#1670), one at a time.
  // Its top in view asks by itself only once for each first item: a read that brought nothing is
  // asked again by the reader scrolling, never in a loop.
  const send = useCommand();
  const [loading, setLoading] = useState<Way | null>(null);
  const loadingEarlier = loading !== null;
  const [failed, setFailed] = useState<{ way: Way; edge: string } | null>(null);
  const asking = useRef(false);
  const askedFor = useRef<string | null>(null);
  const edge = useMemo(() => pageEdge(items, gapBefore, itemIdentity), [items, gapBefore]);
  // Another page takes the place of what is farthest from the reader.
  const full = transcript.earlierLimit === true;
  const threadOpen = thread !== null;
  const letFocusGo = useRef(false);
  // Whether the reader scrolled since the last page, and which way the search for a message goes.
  const moved = useRef(false);
  const seek = useRef<SeekWay | null>(null);
  // Only a change to the start of the loaded window needs an automatic check.
  // Reading scrollTop on every new token would force the browser to lay it out.
  const earlierAvailable = firstDrawn === null && wantsEarlier(transcript, 0);
  const askEarlier = useCallback(
    (source: "scroll" | "auto" | "quote" | Way) => {
      const element = scroller.current;
      // A page is asked for only once every message here is drawn.
      if (!element || asking.current || !readEarlier || firstDrawn !== null) return false;
      const gap = gapBefore === undefined ? null : gapFrom(element, followsEnd());
      const unasked = source === "scroll" || source === "auto";
      let way: Way | null;
      if (unasked) {
        const up = earlierAvailable && element.scrollTop < EARLIER_AT_PX;
        way = byItself({ gap, up, full, moved: moved.current });
      } else if (source === "quote") {
        // A quote's message is above it, and a place left from the end above that: in the gap when
        // that is where the search begins, then only further up.
        const from = seek.current ?? (gap?.way === "newest" ? "newest" : "up");
        way = seekOn({ gap: gap !== null, up: earlierAvailable }, from);
        seek.current = way;
        // Looked for all the way: the place is gone.
        if (way === null) sought.current = null;
      } else way = source;
      if (way === null || (source === "auto" && askedFor.current === edge)) return false;
      if (unasked) {
        // One that failed waits for the press that tries it again.
        if (failed?.way === way && failed.edge === edge) return false;
        if (full && (threadOpen || selectsIn(element))) return false;
      }
      askedFor.current = edge;
      moved.current = false;
      asking.current = true;
      const focused = document.activeElement;
      letFocusGo.current = full && focused !== element && element.contains(focused);
      setFailed(null);
      setLoading(way);
      void readEarlier(full ? way : undefined)
        .catch(() => setFailed({ way, edge }))
        .finally(() => {
          asking.current = false;
          setLoading(null);
        });
      return true;
    },
    [
      readEarlier,
      earlierAvailable,
      firstDrawn,
      gapBefore,
      edge,
      failed,
      full,
      threadOpen,
      followsEnd,
    ],
  );
  // A scroll moves the view after its own event, and at the top not at all: so the event asks too.
  useEffect(() => {
    const element = scroller.current;
    if (!element || !full) return;
    const onMove = (event: Event) => {
      if (!moves(event, element)) return;
      moved.current = true;
      askEarlier("scroll");
    };
    for (const kind of MOVES) element.addEventListener(kind, onMove, { passive: true });
    return () => {
      for (const kind of MOVES) element.removeEventListener(kind, onMove);
    };
  }, [full, askEarlier]);
  // The message that had the keyboard was let go: the transcript has it now, not the page.
  useLayoutEffect(() => {
    if (letFocusGo.current && document.activeElement === document.body)
      scroller.current?.focus({ preventScroll: true });
  }, [edge]);
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const past = (event: Event) => void askEarlier((event as CustomEvent<Way>).detail);
    element.addEventListener(READ_PAST, past);
    return () => element.removeEventListener(READ_PAST, past);
  }, [askEarlier]);
  // The newest search wins: a place still looked for is given up for a quote's message.
  const openQuote = useCallback(() => {
    drawWhole();
    sought.current = null;
    seek.current = null;
  }, [drawWhole]);
  const gapLine = useMemo(
    () => ({
      loading: loading === "down" || loading === "newest",
      failed: failed !== null && failed.way !== "up" && failed.edge === edge,
      load:
        readEarlier === null
          ? null
          : () => {
              const element = scroller.current;
              const from = element && gapFrom(element, followsEnd());
              if (from) askEarlier(from.way);
            },
    }),
    [loading, failed, edge, readEarlier, askEarlier, followsEnd],
  );
  useEffect(() => {
    if (!loadingEarlier) askEarlier("auto");
  }, [askEarlier, loadingEarlier]);

  // On another machine's engine, where the reader is goes to the host once they stop scrolling: the
  // message at the reading line and how far its top is from it, or the end.
  const otherMachine = connection.otherComputer?.current === true;
  const placeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const placeSent = useRef("");
  const report = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const line = readingLine(element);
    // The turn with words at the reading line, else the nearest one above it (a tool's turn, or a
    // line, isn't kept), else the first below.
    const turn = following.current ? undefined : turnAtLine(element, line);
    const place = turn
      ? { item: turn.dataset.item!, offset: Math.round(turn.getBoundingClientRect().top - line) }
      : { item: null, offset: 0 };
    const said = JSON.stringify(place);
    if (said === placeSent.current) return;
    placeSent.current = said;
    void send({ type: "keepPlace", key: task.key, ...place }).catch(() => {});
  }, [send, task.key]);
  const keepPlace = useCallback(() => {
    clearTimeout(placeTimer.current);
    placeTimer.current = undefined;
    if (!otherMachine) return;
    placeTimer.current = setTimeout(() => {
      placeTimer.current = undefined;
      report();
    }, PLACE_WAIT_MS);
  }, [otherMachine, report]);
  // Leaving the task before the wait is over: the place goes now, measured before the chat is
  // taken down.
  const reportNow = useRef(report);
  useLayoutEffect(() => {
    reportNow.current = report;
  }, [report]);
  useLayoutEffect(
    () => () => {
      if (placeTimer.current === undefined) return;
      clearTimeout(placeTimer.current);
      placeTimer.current = undefined;
      reportNow.current();
    },
    [],
  );

  // The scroller is the task's own, kept through its states: its scrolls come here while it is read.
  const onScrollRef = useRef<() => void>(() => {});
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const scrolled = () => onScrollRef.current();
    element.addEventListener("scroll", scrolled, { passive: true });
    return () => element.removeEventListener("scroll", scrolled);
  }, []);
  const onScroll = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    keepPlace();
    askEarlier("scroll");
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    // Less than a pixel from where the end was put is rounding or a bounce: any more is the
    // reader's, and stops following however near the end it leaves them. Only a scroll down
    // that reaches the end follows it again, not the end coming to the reader (#3402).
    // A jump into a fold it opened can scroll down past the old end, to a message with more below
    // it: that is the jump's place, not the end followed (#4046).
    const kept =
      following.current &&
      followTop.current !== null &&
      followTop.current - element.scrollTop < 1 &&
      !element.querySelector(`[${JUMP_OPENED}]`);
    // A reply can extend the chat before the browser reports a scroll to the end.
    // Compare the actual position with the end the reader could see in the last
    // frame. Even one pixel short means they are still reading back.
    const down = element.scrollTop > lastTop.current;
    const reachedPreviousEnd =
      down &&
      !following.current &&
      distance >= 1 &&
      drawnEnd.current !== null &&
      Math.abs(element.scrollTop - drawnEnd.current) < 1 &&
      !element.querySelector(`[${JUMP_OPENED}]`);
    const near = kept || reachedPreviousEnd || (showsEnd(distance) && down);
    lastTop.current = element.scrollTop;
    // A newly reached end is followed by the resize observer, which also
    // keeps the line of an opened card visible.
    if (kept && distance > 1 && !holdingRequest.current && !press.holding()) toEnd();
    else if (near) pinAt(element.scrollTop);
    // Just up from the end, the floor stays where the end was put, so content shrinking below
    // the reader can't clamp their place.
    else if (distance < NEAR_BOTTOM_PX) followTop.current = null;
    else pinAt(null);
    following.current = near;
    if (!near) sought.current = null;
    setAtEnd(near);
    setFarFromEnd(!near && distance >= element.clientHeight);
    setEndShown(!near && showsEnd(distance));
    if (near || showsEnd(distance)) setSeenActivity(activity);
    seeReply();
  }, [activity, toEnd, pinAt, askEarlier, keepPlace, press, seeReply]);
  const activityNow = useRef(activity);
  useEffect(() => {
    onScrollRef.current = onScroll;
    activityNow.current = activity;
  }, [onScroll, activity]);
  // Content that grows or shrinks with no scroll, such as a page preview that finishes drawing,
  // moves the end all the same: a reader reading back gets the way back by the same rule (#3037).
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      drawnEnd.current = element.scrollHeight - element.clientHeight;
      if (following.current) return;
      const distance = drawnEnd.current - element.scrollTop;
      setFarFromEnd(distance >= NEAR_BOTTOM_PX && distance >= element.clientHeight);
      // A hidden chat measures zero: its end is not seen.
      const shown = element.clientHeight > 0 && showsEnd(distance);
      setEndShown(shown);
      if (shown) setSeenActivity(activityNow.current);
    });
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, []);

  // Show all draws a message's rest below where the reader is: their place stays (#1257). So does
  // the match Find opened a fold for.
  const holdPlace = useCallback(() => {
    // Releasing a press can move the end before the click opens the message.
    // Its queued scroll belongs to this hold, not a new scroll by the reader.
    if (scroller.current) lastTop.current = scroller.current.scrollTop;
    pinAt(null);
    following.current = false;
    setAtEnd(false);
  }, [pinAt]);
  const wholeReads = useWholeReads(task.key, transcript.sessionId, holdPlace);

  const [jumps, setJumps] = useState(0);
  const jumpToLatest = useCallback(() => {
    sought.current = null;
    lost.current = null;
    setJumps((count) => count + 1);
    holdingRequest.current = null;
    following.current = true;
    toEnd();
    setAtEnd(true);
    setSeenActivity(activity);
  }, [activity, toEnd]);

  // A message the person sends from here shows, even while they were reading older ones.
  useEffect(
    () =>
      onComposerSent((key) => {
        if (key === task.key) jumpToLatest();
      }),
    [task.key, jumpToLatest],
  );

  // A question asked from the reading view lands here: the latest message, the question in view.
  useEffect(
    () =>
      onReadingSent((key) => {
        if (key === task.key) jumpToLatest();
      }),
    [task.key, jumpToLatest],
  );

  // In a bot team's open chat, the way to one of its rows: its name focused, its place lit once.
  // `from`: the closing answer it was pressed in, which the pill goes back to.
  const [found, setFound] = useState<string | null>(null);
  const [teamBack, setTeamBack] = useState<string | null>(null);
  const goToRow = useCallback(
    (row: string, from: string | null = null) => {
      setFirstDrawn(null);
      holdPlace();
      setFound(null);
      setTeamBack(from);
      requestAnimationFrame(() => {
        const element = scroller.current?.querySelector<HTMLElement>(
          `[data-team-row="${CSS.escape(row)}"]`,
        );
        if (!element) return;
        landOn(element);
        element
          .querySelector<HTMLElement>(".team-meta, .request-title, summary, button")
          ?.focus({ preventScroll: true });
        setFound(row);
      });
    },
    [holdPlace],
  );
  useEffect(() => {
    if (found === null) return;
    const timer = setTimeout(() => setFound(null), 1500);
    return () => clearTimeout(timer);
  }, [found]);
  const teamView = useMemo(
    () =>
      team && {
        ...{ chat: team.chat, entries: team.entries, taskKey: task.key, lead: bot },
        ...{ botIds: task.teamChat!.botIds, goTo: goToRow, holdPlace, found },
      },
    [team, task.key, task.teamChat, bot, goToRow, holdPlace, found],
  );
  const answered = team?.chat.lastAnswer ?? null;
  const [seenAnswer, setSeenAnswer] = useState(answered);
  if (atEnd && seenAnswer !== answered) setSeenAnswer(answered);
  if (atEnd && teamBack !== null) setTeamBack(null);
  // The team's own pill, while nobody works: the closing answer that came, or the one left for
  // another. While someone works there is the one of every chat.
  const teamJump =
    team === null || atEnd || team.chat.atWork !== null
      ? null
      : teamBack !== null
        ? { words: OPEN_CHAT_WORDS.backTo(bot.name), row: teamBack }
        : answered !== null && answered !== seenAnswer
          ? { words: OPEN_CHAT_WORDS.hasAnswered(bot.name), row: answered }
          : null;

  // Follow new output while the reader is at the end.
  useLayoutEffect(() => {
    if (atEnd) follow();
  }, [contentSize, atEnd, follow]);

  /** To where a reader was: that message at the reading line, as far from it as it was. */
  const toPlace = useCallback(
    (place: MessagePlace) => {
      const element = scroller.current;
      if (!element) return;
      const turn = element.querySelector(`[data-item="${CSS.escape(place.item)}"]`);
      if (turn) openFoldsAround(turn);
      if (turn === null) element.scrollTop = 0;
      else {
        prepareHistoryJump(turn);
        element.scrollTop += awayFrom(turn, place, readingLine(element));
      }
      pinAt(null);
      if (turn) keepShown(turn, returnedCaret(element, place));
    },
    [pinAt],
  );
  useLayoutEffect(() => {
    if (!sought.current || loadingEarlier) return;
    const place = placeAmong(items, sought.current);
    if (!followsEnd() || press.holding() || (!place && !transcript.hasMore)) {
      sought.current = null;
    } else if (place && firstDrawn === null) {
      sought.current = null;
      following.current = false;
      toPlace(place);
      setAtEnd(false);
    } else if (!place && askedFor.current !== edge) askEarlier("quote");
  }, [
    items,
    transcript.hasMore,
    loadingEarlier,
    firstDrawn,
    edge,
    askEarlier,
    followsEnd,
    toPlace,
    press,
  ]);
  // Left, the chat keeps where it was being read. Hidden, it kept that as it went.
  const keepRead = useRef(() => {});
  useLayoutEffect(() => {
    keepRead.current = () => {
      const element = scroller.current;
      if (!element || element.clientHeight === 0 || sought.current) return;
      const at = lost.current ?? (followsEnd() ? null : placeIn(element));
      keepLastRead(chat, at, seenActivity);
    };
  });
  useLayoutEffect(() => onLeaving(() => keepRead.current()), []);
  // Back from a search result in this same chat to where the reader was, or to the latest message
  // when they were following it.
  useEffect(
    () =>
      onReturn((key, place) => {
        if (key !== task.key) return false;
        if (place === null) jumpToLatest();
        else if (!placeAmong(items, place)) {
          // Let go meanwhile: read again from the end, as a chat opened where it was left is.
          jumpToLatest();
          sought.current = place;
          seek.current = null;
          askEarlier("quote");
        } else {
          following.current = false;
          toPlace(place);
          setAtEnd(false);
        }
        return true;
      }),
    [task.key, items, askEarlier, jumpToLatest, toPlace],
  );
  useHoldPlace(scroller, following, followTop, follow, press, firstDrawn, holdPlace, lost);
  // After the hold, which says that the place went. Each page before is read until one has it or the
  // chat holds no more, and the view then stays as it is. A page can come after its read has ended.
  useLayoutEffect(() => {
    const before = oldest.current;
    oldest.current = itemIdentity(items[0]?.id);
    const place = lost.current;
    if (!place) return;
    // The shorter page can clamp the view to its end. Holding it there as older rows appear
    // scrolls down by their height. Only a move beyond that is the reader following the end.
    if (scroller.current) lastTop.current = scroller.current.scrollTop;
    if (lookedFor.current !== place) {
      lookedFor.current = place;
      // A message that went by itself, from a chat still held as far back, isn't there to be read.
      if (items.some(({ id }) => itemIdentity(id) === before)) return void (lost.current = null);
      // The page before the same message may have been read before the gap.
      seek.current = null;
      askedFor.current = null;
    }
    if (asking.current || firstDrawn !== null) return;
    if (!following.current && !press.holding()) {
      const at = placeAmong(items, place);
      if (at && scroller.current?.querySelector(`[data-item="${CSS.escape(at.item)}"]`))
        toPlace(at);
      else if (!at && (earlierAvailable || gapBefore !== undefined)) {
        if (askedFor.current === edge || askEarlier("quote")) return;
      }
    }
    lost.current = null;
  });
  // Opened where the reader of the kept view was; at the window's start when the kept window no
  // longer holds it. The place is held from here, so this comes after what holds it.
  useLayoutEffect(() => {
    if (opensAt !== null) toPlace(opensAt);
  }, [opensAt, toPlace]);
  // After all that moves the view: a reply is seen where the reader ends up.
  useLayoutEffect(seeReply, [seeReply, atEnd]);

  // The messages with files, each to save from its menu (#4313). Read again as messages come, not
  // as words do.
  const documents = useContext(ChatDocumentsContext);
  const opens = useContext(WorkLinksContext)?.openArtifact !== undefined;
  const echoed = [...live.echoes].join("\n");
  const restarted = [...live.resumedBefore.keys()].join("\n");
  const withFiles = useMemo(() => {
    const { folded } = foldCalls({ items, calls: heldCalls, hasMore: moreAbove });
    const hidden = new Set([...echoed.split("\n"), ...folded.keys()]);
    return messageFiles(items, {
      documents: opens ? documents : null,
      hidden,
      restarts: new Set(restarted.split("\n")),
    });
  }, [items, heldCalls, moreAbove, documents, opens, echoed, restarted]);

  // Drawing more history moves just the start of the window. Keep the previous rows
  // intact so a prepend does not rebuild and reconcile every message already shown.
  const { rows, starts, replies } = useMemo(() => {
    // A centred stamp before the first message, and wherever more than ten
    // minutes pass or the day changes.
    const rows: ReactNode[] = [];
    let previous: number | null = null;
    const endingsBefore = live.endingsBefore;
    const waiting = [...changes];
    const changeLines = (until: number) => {
      for (const change of changesDue(waiting, until)) {
        rows.push(
          <p
            className="event-line"
            data-side="center"
            data-testid="model-change"
            key={`model-change-${change.id}`}
          >
            {change.text}
          </p>,
        );
      }
    };
    // Keep a command and its eventual reply together when more messages arrive.
    const byPosition = exchangePositions(items, exchanges);
    const addExchanges = (index: number) => {
      const group = byPosition.get(index);
      if (group)
        for (const turn of group)
          rows.push(<ThemeExchangeRow key={`studio-${turn.id}`} turn={turn} />);
    };
    // A held call is one row at its start; the messages said in it fold under that row.
    const calls = foldCalls({ items, calls: heldCalls, hasMore: moreAbove });
    const callRows = (list: readonly TaskCall[] | undefined) => {
      for (const call of list ?? [])
        rows.push(
          <CallRow
            key={`call-${call.id}`}
            call={call}
            said={calls.said.get(call.id) ?? []}
            taskKey={task.key}
            bot={bot.name}
            canOperate={callWrites}
            announce={onAnnounce}
            opened={openedCalls}
          />,
        );
    };
    // Save each message's first row, including a stamp or group that introduces it.
    const starts = new Map<string, number>();
    const replies: string[] = [];
    // The messages with only files, by their first item: their rows are one message's.
    const filesOnly = new Map(
      withFiles.flatMap((message) => (message.alone ? [[message.first, message] as const] : [])),
    );
    let gathering: { message: MessageFiles; at: number; from: number } | null = null;
    // Each call's first row: a message folded under it starts where its call's row does, so a
    // window of drawn rows, or a section, never begins inside a call and leaves its row out.
    const callStarts = new Map<string, number>();
    // An answer that names a row or a page of the file its question quoted offers to open it there
    // (#3880), whatever is shown of the work: once its run has ended, under its last message. So
    // does the line of the files the person gave the bot that its run read (#3867).
    const answers = new Map<string, string>();
    for (const item of items)
      if (item.role === "assistant" && item.runId) answers.set(item.runId, item.id);
    const citedIn = offers(items, transcript.runs, !hasMore);
    /** Who sent the row before, when that was someone else's message. */
    let lastBy: string | null = null;
    for (const [index, item] of items.entries()) {
      if (item.id === gapBefore) rows.push(<GapLine key="gap" />);
      const start = rows.length;
      starts.set(item.id, start);
      if (exchanges.length) addExchanges(index);
      const callId = calls.folded.get(item.id);
      if (callId !== undefined) {
        const first = callStarts.get(callId);
        if (first === undefined) callStarts.set(callId, start);
        else starts.set(item.id, first);
        // What ended the turn before still shows; the message itself is under its call's row,
        // which its first message introduces with the time, as a message would be.
        const before = item.role === "user" ? endingsBefore.get(item.id) : undefined;
        if (before) rows.push(...before);
        const at = item.timestamp;
        const opens = calls.before.get(item.id);
        if (opens && at !== null) {
          changeLines(at);
          if (previous === null || at - previous > STAMP_GAP_MS || daysAgo(previous, at) !== 0)
            rows.push(
              <div className="stamp" key={`stamp-${item.id}`}>
                {stampTime(at, now)}
              </div>,
            );
        }
        if (at !== null) previous = at;
        callRows(opens);
        continue;
      }
      // A call with nothing said shown sits before what came after it began.
      callRows(calls.before.get(item.id));
      const resumed = live.resumedBefore.get(item.id);
      if (resumed) rows.push(resumed);
      // Drawn with its run's line.
      if (live.folded.has(item.id)) continue;
      if (item.role === "user") {
        // What ended the turn before this message sits under that turn: above the time
        // that introduces this message, which is not when that turn's work happened.
        const before = endingsBefore.get(item.id);
        if (before) rows.push(...before);
        // Above its time too: the calls its turn made before an answer or steer (`followsCall`).
        if (item.followsCall) rows.push(<ItemFeed key={`calls-${item.id}`} itemId={item.id} />);
        // Its send again is drawn for it, where and when that went.
        if (live.resent.has(item.id)) continue;
      }
      const at = item.timestamp;
      if (at !== null) changeLines(at);
      if (
        at !== null &&
        (previous === null || at - previous > STAMP_GAP_MS || daysAgo(previous, at) !== 0)
      ) {
        rows.push(
          <div className="stamp" key={`stamp-${item.id}`}>
            {stampTime(at, now)}
          </div>,
        );
      }
      if (at !== null) previous = at;
      const updateLine = updateNoticeLine(item, task.key, noticeScope);
      const by = item.handedTo ? null : writtenBy(item);
      const named = by !== lastBy;
      if (!live.echoes.has(item.id)) lastBy = by;
      const incomplete = live.incomplete.has(item.id);
      const turn = () => {
        if (
          item.role === "assistant" &&
          !item.progress &&
          !item.brief &&
          (!item.team || item.team.kind === "lead") &&
          !incomplete &&
          !item.truncated &&
          item.sender !== "check-in" &&
          (!item.runId || ended.has(item.runId))
        )
          replies.push(item.id);
        if (item.team?.kind === "lead")
          return <Turn taskKey={task.key} item={item} incomplete={incomplete} />;
        return (
          <Turn
            taskKey={task.key}
            item={item}
            live={live.briefItem === item.id}
            incomplete={incomplete}
            starter={starter}
            to={item.team?.kind === "to" ? item.team.botId : undefined}
            named={named}
          />
        );
      };
      rows.push(
        <CardSlot key={item.id} item={item}>
          {item.team && item.team.kind !== "to" ? (
            <TeamRow item={item}>
              {item.team.kind === "lead" && !live.echoes.has(item.id) && turn()}
            </TeamRow>
          ) : item.handedTo && !item.team ? (
            <HandedCard item={item} handed={item.handedTo} />
          ) : item.missedRun ? (
            <MissedRunLine line={item.missedRun} text={itemText(item)} announce={onAnnounce} />
          ) : item.routineMade ? (
            <RoutineMadeLine line={item.routineMade} itemId={item.id} />
          ) : item.runsUsed !== undefined ? (
            <RunsUsedLine
              botId={bot.id}
              text={item.blocks.map((block) => (block.kind === "text" ? block.text : "")).join(" ")}
            />
          ) : item.limitLowered ? (
            <SettingLine line={item.limitLowered} bot={bot.name} />
          ) : item.settingChange ? (
            <SettingChangeLine
              change={item.settingChange}
              text={item.blocks.map((block) => (block.kind === "text" ? block.text : "")).join(" ")}
            />
          ) : item.engineLine ? (
            <EngineLine
              line={item.engineLine}
              bot={bot.name}
              botId={bot.id}
              messageId={item.messageId}
            />
          ) : updateLine ? (
            <UpdateLine
              line={updateLine}
              {...(item.messageId ? { messageId: item.messageId } : {})}
            />
          ) : item.skillNote ? (
            <SkillNoteLine notes={[item as SkillNoteItem]} taskKey={task.key} botName={bot.name} />
          ) : item.role === "system" ? (
            <SystemLine item={item} />
          ) : live.echoes.has(item.id) ? null : (
            turn()
          )}
        </CardSlot>,
      );
      const begins = filesOnly.get(item.id);
      if (begins) gathering = { message: begins, at: rows.length - 1, from: index };
      if (gathering?.message.last === item.id) {
        const { message, at, from } = gathering;
        const members = rows.splice(at);
        rows.push(
          <FilesMessage key={`files-${message.key}`} id={message.key}>
            {members}
          </FilesMessage>,
        );
        for (const member of items.slice(from, index + 1))
          starts.set(member.id, Math.min(starts.get(member.id)!, at));
        gathering = null;
      }
      const answered =
        item.runId &&
        answers.get(item.runId) === item.id &&
        !live.echoes.has(item.id) &&
        !incomplete
          ? ended.get(item.runId)
          : undefined;
      if (answered?.filesRead?.length)
        rows.push(
          <AnswerFiles key={`read-${item.id}`} botId={bot.id} files={answered.filesRead} />,
        );
      const cited = answered ? citedIn(item, answered.id) : null;
      if (cited)
        rows.push(
          <CitedOpen
            key={`cited-${item.id}`}
            taskKey={task.key}
            cited={cited}
            answerId={item.id}
          />,
        );
      if (suggestions && answered && item.messageId === task.suggestionsAfter)
        rows.push(suggestions);
    }
    if (gapBefore === "") rows.push(<GapLine key="gap" />);
    const trailing = endingsBefore.get(null);
    if (trailing) rows.push(...trailing);
    callRows(calls.after);
    changeLines(Infinity);
    addExchanges(items.length);
    return { rows: rows.map(keptApart), starts, replies };
  }, [
    withFiles,
    heldCalls,
    hasMore,
    moreAbove,
    gapBefore,
    openedCalls,
    callWrites,
    onAnnounce,
    items,
    changes,
    live,
    offers,
    ended,
    transcript.runs,
    exchanges,
    now,
    task.key,
    task.suggestionsAfter,
    suggestions,
    noticeScope,
    bot.name,
    bot.id,
    starter,
  ]);
  const cut = firstDrawn === null ? 0 : (starts.get(firstDrawn) ?? 0);
  const drawnReplies = useMemo(
    () => replies.filter((id) => starts.get(id)! >= cut),
    [replies, starts, cut],
  );
  const visible = useMemo(() => {
    const { breaks } = sections;
    if (!breaks.length) return cut ? rows.slice(cut) : rows;
    const drawn: ReactNode[] = [];
    let from = cut;
    for (const id of breaks) {
      const to = starts.get(id);
      if (to === undefined || to <= from) continue;
      drawn.push(
        <div
          className="history-section"
          key={`history-${id}`}
          style={{ containIntrinsicBlockSize: `auto ${96 * (to - from)}px` }}
        >
          {rows.slice(from, to)}
        </div>,
      );
      from = to;
    }
    return drawn.concat(rows.slice(from));
  }, [sections, starts, rows, cut]);

  return (
    <TeamChatContext.Provider value={teamView}>
      <CardScope taskKey={task.key} transcript={transcript} onTarget={drawWhole}>
        <ActionScope
          taskKey={task.key}
          transcript={transcript}
          engineRuns={live.engineRuns}
          drawnReplies={drawnReplies}
          lost={!liveOptions.current}
          readOnly={!liveOptions.interactive}
          effort={task.effort ?? null}
          runEfforts={runEfforts}
          quick={quick}
          ctx={reading}
        >
          <WholeReadsProvider reads={wholeReads}>
            <MessageProvider env={messageEnv}>
              {starter && <StartedLine starter={starter} onOpen={openTask} />}
              <TaskContext task={task} />
              {note}
              <EarlierNotShown
                transcript={transcript}
                loading={loading === "up"}
                {...(failed?.way === "up" &&
                  failed.edge === edge && { onAgain: () => void askEarlier("up") })}
                {...(full && earlierAvailable && { onLoad: () => void askEarlier("up") })}
              />
              <FollowingContext.Provider value={followsEnd}>
                <MessageFilesProvider
                  taskKey={task.key}
                  items={items}
                  messages={withFiles}
                  announce={onAnnounce}
                >
                  <QuoteNavigation
                    transcript={transcript}
                    loadingEarlier={loadingEarlier}
                    askEarlier={askEarlier}
                    onOpen={openQuote}
                    jumps={jumps}
                  >
                    <GapContext.Provider value={gapLine}>{visible}</GapContext.Provider>
                    {keptApart(<BudgetLine bot={bot} />)}
                    <TrailingCards except={live.drawsCards} />
                    <VoiceKeyLines taskId={task.key} />
                    <HeldLines taskKey={task.key} />
                    {Array.isArray(live.foot) ? live.foot.map(keptApart) : live.foot}
                    {teamView && (
                      <TeamBand current={liveOptions.current} onReview={live.onReview} />
                    )}
                    {task.teamChat && <TeamSwitched chat={task.teamChat} lead={bot} />}
                  </QuoteNavigation>
                </MessageFilesProvider>
              </FollowingContext.Provider>
              {/* Where this view is in the task's transcript: never drawn, never read. */}
              <span hidden ref={mark} />
            </MessageProvider>
          </WholeReadsProvider>
        </ActionScope>
      </CardScope>
      {/* After the scroller, in the transcript's own wrap, as they always were. */}
      {wrap !== null &&
        createPortal(
          <>
            {thread && (
              <WholeReadsProvider reads={wholeReads}>
                <MessageProvider env={messageEnv}>
                  <ThreadView
                    draftKey={JSON.stringify([
                      draftScopeOf(connection),
                      task.botId,
                      task.key,
                      thread.messageId,
                    ])}
                    messageId={thread.messageId}
                    onClose={() => {
                      // While the thread still has the keyboard, never a frame later: a key
                      // pressed straight after goes on from there (#531). The chat stays where the
                      // reader left it, even with what opened the thread scrolled away.
                      thread.from?.focus({ preventScroll: true });
                      setThread(null);
                    }}
                  />
                </MessageProvider>
              </WholeReadsProvider>
            )}
            {teamJump ? (
              <button
                type="button"
                className="jump-latest"
                onClick={() => {
                  setSeenAnswer(answered);
                  goToRow(teamJump.row);
                }}
                data-testid="jump-latest"
              >
                <Presence bot={bot} state="idle" hidden />
                <span>{teamJump.words}</span>
                <ArrowDownIcon />
              </button>
            ) : live.needsYou && away && !approvalInView ? (
              <button
                type="button"
                className="jump-latest"
                data-state="needs-you"
                onClick={() => live.onReview()}
                data-testid="jump-latest"
              >
                <span className="glyph" data-state="waiting" aria-hidden="true" />
                <span>Needs you</span>
                <ArrowDownIcon />
              </button>
            ) : live.status && away && !(live.needsYou && approvalInView) ? (
              <button
                type="button"
                className="jump-latest"
                data-state="live"
                onClick={jumpToLatest}
                data-testid="jump-latest"
                aria-label={`Jump to latest: ${live.status.phrase}`}
              >
                <Presence
                  bot={live.bot}
                  state={live.status.state}
                  badge={live.status.badge}
                  hidden
                />
                <span>{live.status.phrase}</span>
                <ArrowDownIcon />
              </button>
            ) : (
              (newActivity || farFromEnd) && (
                <button
                  type="button"
                  className="jump-latest"
                  onClick={jumpToLatest}
                  data-testid="jump-latest"
                >
                  {replied ? "Jump to latest · New reply" : "Jump to latest"}
                  <ArrowDownIcon />
                </button>
              )
            )}
          </>,
          wrap,
        )}
    </TeamChatContext.Provider>
  );
});

/**
 * A main conversation with nothing in it. A starter's (F-676) says what to ask it for, while its
 * job is still the starter's own; any other bot's, or one whose job isn't read yet, says what all do.
 * The job is the one `JobLine` takes: read on each connection, or saved since in Settings. A bot
 * nobody has written to (`fresh`) says what it does by itself and when it asks, and offers an example
 * of a first message (`onExample`).
 */
function MainEmpty({
  bot,
  connection,
  first,
  fresh,
  fieldEmpty,
  onExample,
}: {
  bot: Bot;
  connection: ConnectionState;
  /** The conversation first setup has just opened. */
  first: boolean;
  /** Nobody has written to the bot, in any of its tasks. */
  fresh: boolean;
  /** While the message field holds words, the example keeps its place unseen, so nothing moves. */
  fieldEmpty: boolean;
  /** Puts the words in the message field, unsent; null where no example is offered. */
  onExample: ((words: string) => void) | null;
}) {
  const bridge = useBridge();
  const online = connection.status === "connected";
  const at = connection.connectedAt;
  const [read, setRead] = useState<{
    botId: string;
    at: number | null;
    job: string | null;
    stamp: GatewayStamp;
    since: number;
  }>();
  // Read again when its job changes, by the bot or on any device (`instructionsRev`).
  const instructionsRev = bot.instructionsRev ?? 0;
  useEffect(() => {
    if (!online) return;
    return readBotJob(bridge, bot.id, ({ job, stamp, since }) =>
      setRead({ botId: bot.id, at, job, stamp, since }),
    );
  }, [bridge, bot.id, at, online, instructionsRev]);
  const shown = read?.botId === bot.id && read.at === at ? read : undefined;
  const savedJob = useSavedJob(bot.id, offerScope(shown?.stamp), shown?.since ?? 0);
  const job = savedJob ?? shown?.job;
  const byItself = useClawtrateSelector((s) => (fresh ? byItselfLine(s, bot) : null));
  return (
    <EmptyState
      under
      bot={bot}
      title={first ? "Send a message to start" : "Nothing here yet"}
      body={
        first
          ? null
          : ((job && starterAsk(job, bot.name)) ??
            `Ask ${bot.name} anything. Bigger work can go in its own task.`)
      }
      does={byItself}
    >
      {onExample && (
        <button
          type="button"
          className="button"
          data-away={!fieldEmpty || undefined}
          onClick={() => onExample(chatExample(job))}
        >
          {FILL_EXAMPLE}
        </button>
      )}
    </EmptyState>
  );
}

/**
 * A state with nothing to read. With no task open, its title is the screen's heading. With one
 * open (`under`), it is drawn in the task's transcript after the task's own heading
 * (`TaskTranscript`), and its title is a heading under that one.
 */
function EmptyState({
  bot,
  title,
  body,
  does = null,
  busy = false,
  children,
  job,
  note,
  under = false,
  figure,
}: {
  bot?: Bot | undefined;
  /** In place of the bot's face: the bot at work, while the app waits for its engine. */
  figure?: ReactNode;
  title: string;
  under?: boolean;
  body: string | null;
  /** What the bot does by itself and when it asks, under the body. */
  does?: string | null;
  busy?: boolean;
  children?: ReactNode;
  /** A bot's whole job, as written, above its action: "What it's for". */
  job?: string | undefined;
  /** What became of its action, under it. */
  note?: ReactNode;
}) {
  const empty = (
    <div className="empty" aria-busy={busy || undefined}>
      <div>
        {figure ?? (bot && <Avatar bot={bot} />)}
        {under ? <h2 className="empty-title">{title}</h2> : <h1 tabIndex={-1}>{title}</h1>}
        {body && <p>{body}</p>}
        {does && (
          <p className="empty-does" data-testid="does-by-itself">
            {does}
          </p>
        )}
        {job && (
          <section className="empty-job" aria-label={JOB_ROW} data-testid="setup-ask-job">
            <h2>{JOB_ROW}</h2>
            {/* Read-only, never cut: a long one scrolls in its box, reached by keyboard too. */}
            <p tabIndex={0}>{job}</p>
          </section>
        )}
        {children && <div className="empty-actions">{children}</div>}
        {typeof note === "string" ? <p role="alert">{note}</p> : note}
      </div>
    </div>
  );
  if (under) return empty;
  return (
    <div className="transcript-wrap">
      <div className="transcript" data-testid="transcript">
        {empty}
      </div>
    </div>
  );
}

/** What "Jump to latest" watches for new activity: the last drawn message and the live parts. */
export function activitySignature(
  items: readonly TranscriptItem[],
  echoes: ReadonlySet<string>,
  signature: string,
): string {
  const lastSaid = lastSaidItem(items, echoes);
  return `${lastSaid?.messageId ?? itemIdentity(lastSaid?.id)}:${signature}`;
}

/**
 * Whether `reply` came after what was seen: another message, and no older, as the newest one left
 * is when a later one is deleted. The same reply read again is not another.
 */
function repliedSince(
  reply: TranscriptItem | undefined,
  seen: TranscriptItem | undefined,
): boolean {
  if (!reply) return false;
  const known = seen && (seen.messageId ?? itemIdentity(seen.id));
  return (
    (reply.messageId ?? itemIdentity(reply.id)) !== known &&
    (reply.timestamp ?? 0) >= (seen?.timestamp ?? 0)
  );
}

/** Whether a reply is in view: all of a short one, or the start of a long one. */
function replyInView(scroller: HTMLElement, id: string): boolean {
  // A hidden transcript measures zero: nothing is in view there.
  if (scroller.clientHeight === 0) return false;
  const box = scroller.querySelector(`[data-item="${CSS.escape(id)}"]`)?.getBoundingClientRect();
  const foot = scroller.getBoundingClientRect().bottom;
  return !!box && box.top + Math.min(box.height, NEAR_BOTTOM_PX) <= foot;
}

/** Under the message a run took and never answered, a routine's or a bot's too: one quiet line (#1244). */
function NoReplyLine({ bot }: { bot: Bot }) {
  return (
    <div className="event-line" data-testid="no-reply">
      {noReplyWords(bot.name)}
    </div>
  );
}

/** In its place under a run that ended on a no to what it asked to do: what to do next. */
function StoppedOnNoLine({ bot, by }: { bot: Bot; by: NonNullable<Run["endedOnNo"]> }) {
  return (
    <div className="event-line" data-tone="text" data-testid="stopped-on-no">
      {stoppedOnNoWords(bot.name, by)}
    </div>
  );
}

/** What the engine holds beyond history, laid out for the transcript. */
type LiveParts = {
  bot: Bot;
  /** Everything after the last history item: your messages, the live run, the status line. */
  foot: ReactNode;
  /** Run endings, placed before the next message of yours, or at the end (`null`). */
  endingsBefore: Map<string | null, ReactNode[]>;
  /**
   * A run a restart put back that its agent took again says so before the row of its new
   * attempt's first reply, where that work begins, by that row's id.
   */
  resumedBefore: Map<string, ReactNode>;
  /** The active run's published brief, already drawn in its message row. */
  briefItem: string | null;
  /** History items that end a reply cut off by a stop or a failure. */
  incomplete: Set<string>;
  /** History items that only repeat a failed run's error, which its card already says. */
  echoes: Set<string>;
  /**
   * Rows drawn with a run's line: the skill notes that follow it, as a line of their own (F-560), and
   * what its bot changed of itself in it (`OwnChanges`).
   */
  folded: Set<string>;
  /** Runs whose cards the foot draws under their message, so the trailing cards leave them out. */
  drawsCards: Set<string>;
  /** History rows of messages sent again: their send again is drawn for them (`resentCopies`). */
  resent: Set<string>;
  /** Runs drawn from the engine's state rather than from history. */
  engineRuns: Run[];
  /** Changes whenever the foot's content does, for following the end. */
  signature: string;
  status: StatusLineView | null;
  needsYou: boolean;
  onReview: () => void;
};

type LiveOptions = {
  alerts?: ReadonlySet<string>;
  engine?: boolean;
  /** What the reading needs beyond each call, as the cards read it. */
  reading?: ReadingContext;
  /** "Show commands" is off (7.11). */
  quiet?: boolean;
  /** "Show thinking" is on (7.11). */
  thinking?: boolean;
  /** Whole minutes the open run has sent nothing, once that is long enough to say (F-642). */
  nothingNewFor?: number | null;
  /** The bot waits while someone uses its Mac. */
  personAtMac?: string | undefined;
  /** The computer the bot waits for while someone has control of it. */
  pausedOn?: string | undefined;
  /** The Mac this device may see the bot use, and this chat for what is hidden in it. */
  mac?: { name: string; chat: string; of: string } | undefined;
  announce?: ((text: string) => void) | undefined;
  /** The run waits while OpenCode loads the person's own tools. */
  loadsTools?: boolean | undefined;
  checkingApp?: string | undefined;
  /** The minutes before the engine's time limit stops the run, once few are left (#7312). */
  limitIn?: number | undefined;
  /** The calls that have just ended and still say they run (`useQuickSteps`). */
  quick?: ReadonlySet<string>;
  /**
   * In a bot team's open chat, whose own line (`TeamBand`) says who works, the lead too: its runs
   * whose end isn't said here (`OpenChat.quiet`).
   */
  team?: ReadonlySet<string> | null;
  connected: boolean;
  /** What the task shows is this connection's (`statusLineFor`): otherwise live work is last seen. */
  current: boolean;
  interactive: boolean;
  /**
   * Reacting to a message, where it isn't `interactive` that says so: in another person's chat, or
   * with a bot closed to them.
   */
  mayReact?: boolean;
  /** What this connection may act on: "Needs you" points only at a card it can answer. */
  may: { canApprove: boolean; canAnswer: boolean };
  /** What waits for the person here from Slack and Discord (`openWaits`). */
  services?: ReturnType<typeof openWaits>;
  /** Bring the running action's card into view; false when there is none. */
  onShowAction: (call: CallRef) => boolean;
  onReview: () => void;
  leaving: { key: string; run: Run } | null;
};

const actionsOf = (run: Run) => run.steps.filter((step) => step.kind === "tool").length;

const renderRunReply = (each: Run) => <RunReply run={each} />;

export function buildLive(
  bot: Bot,
  task: Task,
  transcript: Transcript,
  options: LiveOptions,
): LiveParts {
  const active = currentRun(transcript);
  const foot: ReactNode[] = [];
  const placed = new Set<string>();
  const endingsBefore = new Map<string | null, ReactNode[]>();
  const resumedBefore = new Map<string, ReactNode>();
  const incomplete = new Set<string>();
  // Wherever the run's card is drawn, so search, which leaves out the same rows, agrees (#723).
  const echoes = new Set(saidErrorRows(transcript));
  const drawsCards = new Set<string>();
  const folded = new Set<string>();
  const itemIndex = (id: string | null) =>
    id === null ? transcript.items.length : rowAt(transcript.items, id);
  // The gateway's skill notes between a run's message and the next message of yours: they follow
  // that run, and are drawn with its line.
  const notesAfter = (anchor: string, next: string | null): SkillNoteItem[] => {
    const from = itemIndex(anchor);
    const to = itemIndex(next);
    if (from < 0 || to < 0) return [];
    const notes = transcript.items
      .slice(from + 1, to)
      .filter(
        (item): item is SkillNoteItem => item.skillNote !== undefined && !folded.has(item.id),
      );
    for (const note of notes) folded.add(note.id);
    return notes;
  };
  const changesIn = ownChangesByRun(transcript.items);
  const changesOf = (run: Run): OwnChange[] =>
    (changesIn.get(run.id) ?? []).map(({ id, line }) => {
      folded.add(id);
      return line;
    });
  const shown = new Set(transcript.items.map((item) => item.id));
  // A run a restart put back that its agent took again says so once: before the row of its new
  // attempt's first reply when history draws it (true), else where its run's block begins.
  const resumedAtReply = (run: Run): boolean => {
    const target = run.recovery?.target;
    if (target?.kind !== "reply" || !shown.has(target.id)) return false;
    resumedBefore.set(target.id, <ResumedNote key={`resumed-${run.id}`} run={run} bot={bot} />);
    return true;
  };
  const signature: string[] = [];
  const resent = resentCopies(transcript, task.key);

  // Which user message comes after a run's anchor, to place an ending under its turn.
  const nextUser = (anchor: string): string | null => userMessageAfter(transcript.items, anchor);

  const footRuns = transcript.runs.filter(
    (run) =>
      run.state !== "queued" &&
      run.state !== "cancelled" &&
      !resent.runs.has(run.id) &&
      (run === active || heldByEngine(run, transcript) || run.anchorItemId === null),
  );
  // A finished run with a steer history doesn't hold yet draws its ending in the foot, under it.
  const afterSteers: Run[] = [];
  const engineRuns: Run[] = [];
  for (const run of transcript.runs) {
    if (footRuns.includes(run) || run.anchorItemId === null || resent.runs.has(run.id)) continue;
    // A finished run that history holds: its ending sits under its turn, after every message
    // sent into it (#1244).
    const { at, foot: outside, cut } = historyEnding(run, transcript);
    if (cut?.kind === "incomplete") incomplete.add(cut.itemId);
    if (outside.length > 0) {
      afterSteers.push(run);
      continue;
    }
    const list = endingsBefore.get(at) ?? [];
    // Before its new attempt's first reply, where that work begins; with none drawn, its ending's.
    if (run.recovery?.outcome === "resumed" && !resumedAtReply(run))
      list.push(<ResumedNote key={`resumed-${run.id}`} run={run} bot={bot} />);
    if (callsWithoutRow(run, transcript.items)) {
      // No row of history draws its calls, so they come from the engine's record, in its place.
      engineRuns.push(run);
      drawsCards.add(run.id);
      list.push(<RunFeed key={`feed-${run.id}`} runId={run.id} reply={renderRunReply} />);
    }
    const quiet = options.team?.has(run.id) === true;
    list.push(
      !quiet && (
        <RunEnding
          history={!options.alerts?.has(run.id)}
          key={`end-${run.id}`}
          run={run}
          bot={bot}
          transcript={transcript}
          taskKey={task.key}
        />
      ),
      !quiet &&
        (run.endedOnNo !== undefined ? (
          <StoppedOnNoLine key={`stopped-on-no-${run.id}`} bot={bot} by={run.endedOnNo} />
        ) : (
          unansweredMessage(run, transcript) !== null && (
            <NoReplyLine key={`no-reply-${run.id}`} bot={bot} />
          )
        )),
      <RunLine
        key={`line-${run.id}`}
        run={run}
        notes={isTerminal(run.state) ? notesAfter(run.anchorItemId, at) : []}
        changes={changesOf(run)}
        botName={bot.name}
      />,
    );
    endingsBefore.set(at, list);
  }

  const bubble = (id: string) => {
    const message = transcript.outbox.find((each) => each.id === id);
    if (!message || placed.has(id) || resent.messages.has(id)) return;
    if (!outgoingBubbles(transcript).includes(message)) return;
    placed.add(id);
    signature.push(`${id}:${message.status}:${message.carried ?? ""}`);
    foot.push(
      <OutgoingBubble
        key={`out-${id}`}
        message={message}
        taskKey={task.key}
        connected={options.connected}
      />,
    );
  };

  for (const run of afterSteers) {
    for (const message of steersOutside(run, transcript)) bubble(message.id);
    signature.push(`${run.id}:${run.state}`);
    const anchor = run.anchorItemId!;
    foot.push(
      <RunEnding
        history={!options.alerts?.has(run.id)}
        key={`end-${run.id}`}
        run={run}
        bot={bot}
        transcript={transcript}
        taskKey={task.key}
      />,
      <RunLine
        key={`line-${run.id}`}
        run={run}
        notes={
          shown.has(anchor) && isTerminal(run.state) ? notesAfter(anchor, nextUser(anchor)) : []
        }
        changes={changesOf(run)}
        botName={bot.name}
      />,
    );
  }

  // The live run's block and its status line end its own turn, after its own rows and above the
  // next run's message, such as one queued behind it (#2485): not in the foot, under them.
  const liveRun = active ?? options.leaving?.run;
  const nextAt = liveRun ? nextRunRow(liveRun, transcript) : null;
  const liveBlock: ReactNode[] = [];
  let briefItem: string | null = null;

  for (const run of footRuns) {
    // Where the run's block is drawn, whole, when it is not the foot's (`earlierPlace`, #1373).
    const start = foot.length;
    const bubbles = placed.size;
    if (run.messageId) bubble(run.messageId);
    // Once the published brief has its own row, draw it there through the end of the run.
    // Moving it from the live reply to history would replace a button mid-press.
    if (
      run === active &&
      run.textComplete &&
      run.textItemId &&
      transcript.items.some(
        (item) => item.id === run.textItemId && item.runId === run.id && drawnBrief(item),
      )
    )
      briefItem = run.textItemId;
    const held = (run === active && !briefItem) || heldByEngine(run, transcript);
    // The live run a restart put back says so, once its agent took it, before its reply.
    if (run.recovery?.outcome === "resumed" && !resumedAtReply(run))
      foot.push(<ResumedNote key={`resumed-${run.id}`} run={run} bot={bot} />);
    if (held) {
      // The run's record, from the engine: its action cards, the cards at their calls,
      // its text beside calls, its reply.
      engineRuns.push(run);
      drawsCards.add(run.id);
      foot.push(<RunFeed key={`feed-${run.id}`} runId={run.id} reply={renderRunReply} />);
    } else if (!run.anchorItemId || !shown.has(run.anchorItemId)) {
      // A run whose message history does not show yet is drawn from the engine's record, its
      // actions with its cards, under that message: what the engine holds is never left out.
      engineRuns.push(run);
      drawsCards.add(run.id);
      foot.push(<RunFeed key={`feed-${run.id}`} runId={run.id} reply={renderRunReply} />);
    }
    signature.push(
      `${run.id}:${run.state}:${run.text.length}:${run.steps.map((step) => step.status[0]).join("")}:${run.preambles?.length ?? 0}`,
    );
    for (const message of transcript.outbox) {
      if (message.mode === "steer" && message.runId === run.id) bubble(message.id);
    }
    if (run !== active) {
      // A finished run the engine still draws folds the notes after its message, as above.
      const anchor = run.anchorItemId;
      foot.push(
        <RunEnding
          history={!options.alerts?.has(run.id)}
          key={`end-${run.id}`}
          run={run}
          bot={bot}
          transcript={transcript}
          taskKey={task.key}
        />,
        <RunLine
          key={`line-${run.id}`}
          run={run}
          notes={
            anchor && shown.has(anchor) && isTerminal(run.state)
              ? notesAfter(anchor, nextUser(anchor))
              : []
          }
          changes={changesOf(run)}
          botName={bot.name}
        />,
      );
    } else {
      const changes = changesOf(run);
      if (changes.length > 0) {
        signature.push(`changes:${changes.length}`);
        foot.push(
          <OwnChanges
            key={`changes-${run.id}`}
            taskKey={task.key}
            run={run}
            bot={bot.name}
            changes={changes}
          />,
        );
      }
    }
    const to = held || !isTerminal(run.state) ? null : earlierPlace(run, transcript);
    if (to !== null && placed.size === bubbles) {
      // An earlier run the page starts inside: its block goes before the next run's message,
      // under its own rows, in one piece.
      endingsBefore.set(to, [...(endingsBefore.get(to) ?? []), ...foot.splice(start)]);
    }
    if (run === active && nextAt !== null) liveBlock.push(...foot.splice(start));
  }
  for (const message of outgoingBubbles(transcript)) bubble(message.id);

  const statusRows = nextAt === null ? foot : liveBlock;
  let status: StatusLineView | null = null;
  const sending = active ? null : sendingLineFor(transcript, options.connected);
  if (active) {
    status = statusLineFor(active, transcript, options);
    const running = status.callId && { id: status.callId, runId: active.id };
    // A wait this tier can't answer. The gateway doesn't send it the request; the engine does.
    if (
      active.state === "waiting" &&
      options.connected &&
      !options.interactive &&
      !options.may.canApprove &&
      !options.may.canAnswer
    ) {
      statusRows.push(
        <div className="turn-note" data-testid="read-only-wait" key={`wait-${active.id}`}>
          <span className="glyph" data-state="blocked" aria-hidden="true" />
          <p>
            {bot.name} is waiting for an approval or an answer.{" "}
            {options.engine
              ? "This device can read it but not answer it."
              : "This device can't see it on a read-only connection."}
          </p>
        </div>,
      );
    }
    signature.push(status.phrase, status.thought ?? "");
    // In a bot team's open chat the team's line says who works. With commands shown, what the lead
    // does is still under a line of its own.
    const phrase =
      !options.team ||
      (options.limitIn !== undefined && status.nothingNew !== undefined) ||
      !!status.thought ||
      !!options.pausedOn ||
      !!options.personAtMac ||
      options.checkingApp === active.id ||
      !!options.loadsTools;
    const line =
      phrase || !options.quiet ? (
        <WorkingLine
          phrase={phrase}
          key={`status-${active.id}`}
          taskKey={task.key}
          run={active}
          // Read as the status line reads it: with what the gateway said of the task's tools.
          callId={
            phraseCallOf(
              active,
              { ...options.reading, ...readingContextOf(transcript) },
              options.quick,
            )?.id ?? null
          }
          bot={bot}
          view={status}
          onShow={running ? () => options.onShowAction(running) : null}
          actions={actionsOf(active)}
        />
      ) : null;
    const isCurrent = options.connected && options.current;
    if (options.mac)
      statusRows.push(
        <LiveComputer
          key={`computer-${active.id}`}
          bot={bot}
          mac={options.mac.name}
          chat={options.mac.chat}
          of={options.mac.of}
          run={active}
          session={computerSession(task, active, status, isCurrent)}
          current={isCurrent}
          line={line}
          // Its actions open there, its thinking stands under it, and only it says these.
          keepsLine={!options.quiet || !!options.thinking || !!status.nothingNew || !!active.retry}
          // A connection that is away says so itself, and nothing of what the bot does meanwhile.
          announce={isCurrent ? options.announce : undefined}
        />,
      );
    else if (line) statusRows.push(line);
  } else if (sending) {
    // Your message on its way where nothing runs: its run's line takes this place once it shows.
    signature.push(sending.phrase);
    statusRows.push(<StatusLine key="status-sending" bot={bot} view={sending} onShow={null} />);
  } else if (options.leaving) {
    const { key, run } = options.leaving;
    // With commands shown on the engine, the finished line of a run with actions takes its working
    // line's place at once (#4730).
    const line = !options.team && !(options.engine && !options.quiet && actionsOf(run)) && (
      <LeavingStatusLine
        key={key}
        bot={bot}
        run={run}
        view={statusLineFor(run, transcript, options)}
      />
    );
    if (options.mac)
      statusRows.push(
        <LiveComputer
          key={`computer-${run.id}`}
          bot={bot}
          mac={options.mac.name}
          chat={options.mac.chat}
          of={options.mac.of}
          run={run}
          session={null}
          current
          line={line}
          keepsLine={false}
          announce={options.announce}
        />,
      );
    else if (line) statusRows.push(line);
  }

  if (nextAt !== null)
    endingsBefore.set(nextAt, [...(endingsBefore.get(nextAt) ?? []), ...liveBlock]);

  const { services = [] } = options;
  const needsYou = oldestPending({ ...transcript, services }, options.may) !== null;
  return {
    bot,
    foot,
    endingsBefore,
    resumedBefore,
    briefItem,
    incomplete,
    echoes,
    folded,
    drawsCards,
    resent: resent.items,
    engineRuns,
    signature: signature.join("|"),
    status,
    needsYou,
    onReview: options.onReview,
  };
}

/** An approval's own title, or `otherwise`: one that can't be read never takes the chat with it. */
function approvalTitle(card: ApprovalCard, bots: Bot[], bot: Bot, otherwise: string): string {
  try {
    return approvalView(card, bots, bot).title;
  } catch {
    return otherwise;
  }
}

/** The oldest card that needs the person, which "Review" and ⌘J go to: the cards' own choice. */
function needsYouOf(
  bot: Bot,
  bots: Bot[],
  transcript: Transcript | undefined,
  may: { canApprove: boolean; canAnswer: boolean },
  /** On a device that isn't the owner's, the computer the bots live on (`allowedOn`). */
  on: string | undefined,
  waits: readonly ShownWait[],
): { line: NeedsYou; title: string } | null {
  if (!transcript) return null;
  const oldest = oldestPending({ ...transcript, services: openWaits(waits) }, may);
  if (oldest?.kind === "service") {
    const text = waitTitle(waits.find((wait) => serviceWaitId(wait.seq) === oldest.id)!);
    return { line: { kind: "approval", text }, title: text };
  }
  if (oldest?.kind === "approval") {
    const card = transcript.approvals.find((card) => card.id === oldest.id)!;
    if (card.action?.computer) {
      const title = card.plugin?.title ?? "";
      return { line: null, title: card.action.computer === "consent" ? macAsk(title, on) : title };
    }
    const block = macBlockOf(card.action);
    if (block)
      return {
        line: null,
        title: macBlockedWords(block, bot.name, on ?? "this Mac", on === undefined).title,
      };
    const plain = `${bot.name} needs your approval`;
    const text =
      card.kind === "plugin" && !card.action ? plain : approvalTitle(card, bots, bot, plain);
    return { line: { kind: "approval", text }, title: text };
  }
  if (oldest?.kind === "question") {
    const card = transcript.questions.find((card) => card.id === oldest.id)!;
    return {
      line: { kind: "question", text: `${bot.name} asked you a question` },
      title: questionName(card, bot.name),
    };
  }
  return null;
}

function MissingFolder({
  botId,
  words,
  onRemove,
}: {
  botId: string;
  words: FolderWords;
  onRemove: (() => void) | null;
}) {
  const bridge = useBridge();
  const connection = useClawtrateSelector((s) => s.connection);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = connection.status === "connected";
  const check = async () => {
    setChecking(true);
    try {
      await bridge.invoke({ type: "readBotInstructions", botId, stamp: gatewayStamp(connection) });
    } catch (error) {
      const line = error instanceof Error ? error.message : String(error);
      setError(folderExplains(words, line) ? null : line);
    } finally {
      setChecking(false);
    }
  };
  const notice = folderNotice(words, error);
  return (
    <div className="card fr-notice" role="alert" data-testid="missing-folder">
      <p className="fr-name">{notice.title}</p>
      <p className="fr-line">{notice.reason}</p>
      {notice.error && <p className="fr-line">{notice.error}</p>}
      <div className="fr-acts">
        <button
          type="button"
          className="button"
          data-size="sm"
          data-variant="primary"
          disabled={!online || checking}
          onClick={() => void check()}
        >
          {checking ? "Checking…" : "Check again"}
        </button>
        {onRemove && (
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={!online || checking}
            onClick={onRemove}
          >
            Remove bot…
          </button>
        )}
      </div>
    </div>
  );
}

export function Conversation({
  onCalling,
  onSearch,
  aboveComposer,
  task,
  bot,
  taskCount,
  discovery,
  transcript: recorded,
  openError,
  panelOpen,
  onTogglePanel,
  onOpenPanel,
  onBack,
  beside,
  gone = null,
  onReload,
  onDeleteBot,
  onNewChat,
  onLateFiles,
  toggleRef,
  strip,
  asks = null,
  holds = null,
  refreshNote,
  interactive: operates,
  connection,
  online,
  current,
  inert = false,
  updatingWords = null,
  restarting = false,
  onFirstBot,
  signInSlot,
  signInWaits = false,
  firstConversation = false,
  setupAsk = null,
  unsentDraft = null,
  confirmations = NO_CONFIRMATIONS,
  machine = null,
  revealing = false,
  newer = null,
  wayBack = null,
}: {
  /** When the rail is hidden, its notice fits above the composer without moving the field. */
  aboveComposer?: ReactNode;
  onCalling?: (task: string | null) => void;
  onSearch?: (query: string) => void;
  /** Each task the window saw writable and in sync on the engine (the shell's). */
  confirmations?: Confirmations;
  /** The engine or gateway last verified, by its id (the shell's): another is another machine. */
  machine?: string | null;
  /** A search result is being brought into view in this task. */
  revealing?: boolean;
  /** A newer message says what a result shown here was searched for. */
  newer?: Newer | null;
  /** The way back from a result shown here to the chat it was opened from. */
  wayBack?: WayBack | null;
  task: Task | null;
  bot: Bot | undefined;
  taskCount: number;
  discovery: DiscoveryState;
  onFirstBot?: (() => void) | null;
  /** After Skip for now: where the first run shows its sign-ins, and whether one waits. */
  signInSlot?: ((slot: HTMLElement | null) => void) | undefined;
  signInWaits?: boolean;
  firstConversation?: boolean;
  /**
   * A bot made with New bot, in its main conversation: its first message to send once the
   * conversation is open (`send`), or, not sent, the line with a button that asks it (#1444).
   * On the engine, `job` is a made bot's whole job, shown before the ask is pressed.
   */
  setupAsk?: {
    state: SetupAsk["state"];
    ask: () => void;
    refused?: string | undefined;
    /** With `refused`, at the bot's weekly limit: `askPast` sends it once anyway. */
    week?: WeekLimitRefused;
    askPast?: () => void;
    /** That limit refuses it no more. */
    over?: () => void;
    job?: string;
    /** New bot's first request (#3734), as it is sent: its line says so and shows it. */
    request?: string;
    /** With `request`, the id it goes under. */
    id?: string | undefined;
    /** The person takes it away: it is offered no more. */
    drop: () => void;
  } | null;
  /** Words typed in New bot's request that no press sent: put in the message field once, unsent. */
  unsentDraft?: UnsentDraft | null;
  transcript: Transcript | undefined;
  /** Why the host refused to open this task, while this view doesn't hold it. */
  openError: string | null;
  panelOpen: boolean;
  onTogglePanel: () => void;
  onOpenPanel: () => void;
  onBack: () => void;
  /** The chat is with an open app, not a place of its own: its bar closes it. */
  beside?: { id: string; close: () => void; over: boolean } | undefined;
  /**
   * The open chat left the engine's lists by no press here (#7283): it stays, and Send waits. Deleted,
   * it is the line over the first run, which has its place.
   */
  gone?: GoneChat | null;
  /** Reload the open task's transcript. */
  onReload: () => void;
  onDeleteBot?: (bot: Bot) => void;
  /** Start and open a chat of one's own with the bot, from one that is another person's. */
  onNewChat?: (bot: Bot) => Promise<void>;
  /** Says what became of files picked for a chat once its box was gone. */
  onLateFiles?: (said: LateFiles) => void;
  toggleRef?: RefObject<HTMLButtonElement | null>;
  /** A card over the chat that asks something first, in the strip's place. */
  asks?: ReactNode;
  /** Why nothing can be sent on this engine whatever the chat: what is typed stays. */
  holds?: string | null;
  /** The status strip, rendered first so it is centred on the conversation. */
  strip: ReactNode;
  /** The open task failed to refresh, and that is the conversation's news, not the strip's. */
  refreshNote: boolean;
  /**
   * This connection may send, stop and answer (`canOperate`), with a bot this person may use, in a
   * chat that is theirs.
   */
  interactive: boolean;
  connection: ConnectionState;
  /** The gateway is connected, so a task without a transcript can load. */
  online: boolean;
  /**
   * The open task's live work is this connection's: false from a reconnect until the task has
   * reloaded (or failed to), and while the connection is down. Until then it is last seen.
   */
  current: boolean;
  /** Set while the Work drawer covers the conversation, so focus cannot land behind it. */
  inert?: boolean;
  /** While OpenClaw updates on the gateway, what the strip says: said instead of "Reconnecting". */
  updatingWords?: string | null;
  /** The engine is known to restart on its update (`engineRestart`). */
  restarting?: boolean;
}) {
  const given = useWithRequest(recorded, task, setupAsk);
  const paneUpdate = useContext(OnePaneUpdate);
  // On the engine a bot's question is a card only while it is open (`withOpenQuestions`).
  // An answer to a message sent straight to another bot is in that message's card, not a row.
  const givenItems = given?.items;
  // In a bot team's open chat it is that bot's row, and there is no card.
  const openTeam = task?.teamChat?.route === "open";
  const items = useMemo(
    () => (openTeam ? givenItems : givenItems && withoutCardAnswers(givenItems)),
    [givenItems, openTeam],
  );
  const transcript = useMemo(() => {
    const drawn = given && items && items !== given.items ? { ...given, items } : given;
    return drawn && withOpenQuestions(drawn, connection.engine === true, true);
  }, [given, items, connection.engine]);
  // Even before anyone speaks, the call has a row of its own.
  const itemCount = (transcript?.items.length ?? 0) + (transcript?.calls?.length ?? 0);
  // Reopening a task on this machine can reuse its Markdown.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- A machine change must discard every cached reply.
  const replyCache = useMemo(() => createReplyCache(), [connection.target, connection.gatewayId]);
  const send = useCommand();
  // New bot's first message goes once the conversation it belongs to has loaded.
  const setupReady = setupAsk?.state === "send" && recorded?.status === "ready";
  useEffect(() => {
    if (setupReady) setupAsk?.ask();
    // Once per readiness: the ask itself moves the state on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setupReady]);
  // The task whose first request was asked again from above its composer (#4436): only a refusal of
  // that press says why there. An older reason would read as one that holds now.
  const [askedAbove, setAskedAbove] = useState<string | null>(null);
  // Words New bot's press didn't send wait in the message field for a press of their own (#3734),
  // put there once: never again when the conversation is drawn again.
  const unsentReady = !!unsentDraft && transcript?.status === "ready";
  useEffect(() => {
    const add = addDraft.current;
    if (!unsentReady || !unsentDraft || !add) return;
    const text = placeOnce(unsentDraft);
    if (text) add(text, []);
    // In the field, its draft keeps it.
    requestOver(unsentDraft.id);
    endForm(connection.gatewayId, unsentDraft.form);
    // Each bot's own words, placed only once each.
  }, [unsentReady, unsentDraft, connection.gatewayId]);
  const sectionRef = useRef<HTMLElement>(null);
  // The open task's transcript's wrap, kept through its states (`TaskTranscript`).
  const [transcriptWrap, setTranscriptWrap] = useState<HTMLDivElement | null>(null);
  // A file of this task in the reading view: its composer floats over the view (rule 6). The
  // composer is drawn once, into an element of its own that moves between its place here and the
  // view's slot, so it is never rebuilt: its files, chips, menu and focus stay as they were.
  const { callSpeech, voice, invoke } = useBridge();
  const readingSlot = useReadingAsk(connection.gatewayId, task?.key ?? "")?.slot ?? null;
  const [composerHost] = useState(() => {
    const host = document.createElement("div");
    host.className = "composer-host";
    return host;
  });
  // Bot notices keep their dismissals and pending actions when the task's composer is replaced.
  const [notesHost] = useState(() => document.createElement("div"));
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (beside?.over && active && active !== document.body && !sectionRef.current?.contains(active))
      fieldRef.current?.focus({ preventScroll: true });
  }, [beside?.over]);
  const addDraft = useRef<AddDraft>(null);
  const attachFiles = useRef<AttachFiles>(null);
  const pickFiles = useRef<PickFiles>(null);
  const pageRequest = useRef<PageRequest>(null);
  // A file or another chat held over the conversation, while it has a composer to take it (F-074).
  const [over, setOver] = useState<"file" | "chat" | null>(null);
  const carriesFiles = (event: DragEvent) =>
    attachFiles.current !== null && event.dataTransfer.types.includes("Files");
  const carriesChat = (event: DragEvent) => event.dataTransfer.types.includes(THREAD_DRAG_TYPE);
  const onDragOver = (event: DragEvent) => {
    const chat = carriesChat(event);
    // This chat's own row, or one linked already, is not taken.
    if (chat ? !linkBox()?.takes(draggedThread()) : !carriesFiles(event)) return;
    event.preventDefault();
    // A form over the chat takes none, and neither does the chat behind it (#6499).
    const covered = Boolean((event.target as Element).closest?.("dialog"));
    event.dataTransfer.dropEffect = covered ? "none" : chat ? "link" : "copy";
    setOver(covered ? null : chat ? "chat" : "file");
  };
  // Moving between the conversation's own elements leaves one and enters another: only a leave
  // to somewhere else ends the target. The composer may be over the reading view, outside it.
  const onDragLeave = (event: DragEvent) => {
    const to = event.relatedTarget as Node | null;
    if (!sectionRef.current?.contains(to) && !composerHost.contains(to)) setOver(null);
  };
  const onDrop = (event: DragEvent) => {
    setOver(null);
    if (carriesChat(event)) {
      // Never its link as text in a field under the pointer.
      event.preventDefault();
      if (linkBox()?.takes(draggedThread()))
        linkBox()!.link(event.dataTransfer.getData(THREAD_DRAG_TYPE));
      return;
    }
    if (!carriesFiles(event) || event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    attachFiles.current!(droppedFiles(event.dataTransfer));
  };
  // A cancelled drag or a drop elsewhere may end with no leave here, from an element since redrawn.
  useEffect(() => {
    if (over === null) return;
    const end = (event: Event) => {
      if (!(event instanceof KeyboardEvent) || event.key === "Escape") setOver(null);
    };
    for (const name of ["keydown", "drop", "dragend"]) window.addEventListener(name, end);
    return () => {
      for (const name of ["keydown", "drop", "dragend"]) window.removeEventListener(name, end);
    };
  }, [over]);
  const composerPlace = useRef<HTMLDivElement>(null);
  // After a question from the view, the composer has focus once it is back in its place here.
  const focusAfterAsk = useRef(false);
  useEffect(
    () =>
      onReadingSent((key) => {
        if (key === task?.key) focusAfterAsk.current = true;
      }),
    [task?.key],
  );
  useLayoutEffect(() => {
    const into = readingSlot ?? composerPlace.current;
    if (!into) return;
    if (composerHost.parentElement !== into) {
      const focused = composerHost.contains(document.activeElement)
        ? (document.activeElement as HTMLElement)
        : null;
      into.appendChild(composerHost);
      // Moving an element takes focus from it: what had it has it again.
      focused?.focus({ preventScroll: true });
    }
    if (focusAfterAsk.current && !readingSlot) {
      focusAfterAsk.current = false;
      fieldRef.current?.focus({ preventScroll: true });
    }
  });
  // Each notice belongs to the task it was raised in, and shows only there.
  const [notices, setNotices] = useState<Array<Notice & { task: string }>>([]);
  const [dismissedStops, setDismissedStops] = useState<Set<string>>(() => new Set());
  const [findingIn, setFindingIn] = useState<string | null>(null);
  const findOpener = useRef<HTMLElement | null>(null);
  // The control that last held focus in the conversation, for the recovery below.
  const lastFocus = useRef<HTMLElement | null>(null);
  // A different chat must not inherit the query or take focus when a delayed page arrives.
  const findKey =
    task && itemCount + (transcript?.live ? 1 : 0) > 0
      ? JSON.stringify([connection.target, machine, task.key, task.sessionId])
      : null;
  const finding = findingIn !== null && findingIn === findKey;
  if (findingIn !== null && !finding) setFindingIn(null);

  // Cmd/Ctrl+F finds in the open conversation, while one is on screen.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!command(event) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "f" || inert || !findKey) return;
      if (!sectionRef.current || !reachable(sectionRef.current)) return;
      event.preventDefault();
      if (!finding) findOpener.current = document.activeElement as HTMLElement | null;
      setFindingIn(findKey);
      sectionRef.current.querySelector<HTMLInputElement>(".find-bar input")?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inert, findKey, finding]);

  const closeFind = useCallback(() => {
    setFindingIn(null);
    const opener = findOpener.current;
    findOpener.current = null;
    // Find gives focus back itself, below: the recovery for a control that has gone leaves it be.
    lastFocus.current = null;
    requestAnimationFrame(() => {
      // Focus that moved on meanwhile (into the file reader, say) stays where it went (#3433).
      const now = document.activeElement;
      if (now !== null && now !== document.body) return;
      if (opener?.isConnected && opener !== document.body) opener.focus();
      else sectionRef.current?.querySelector<HTMLElement>(".transcript")?.focus();
    });
  }, []);

  // The first run's screen, as with no task: it also covers the gateway's own bot's main
  // conversation while the bot has no conversation at all, which is a stand-in with nothing on the
  // gateway yet (docs/design/bot-opens-main.md).
  const firstRun = !!onFirstBot && (!task || (task.isMain === true && taskCount === 0));
  // A bot that takes none of this person's messages: read here, with why in the composer's place.
  const closed = !!bot && !takesChats(bot);
  // Another person's chat on an engine several share: read here too, with whose it is there. On a
  // device nobody marked that is every chat, a bot's first one too. The engine refuses what is
  // written there anyway.
  const { onlyReads } = connection;
  const othersChat = task?.cantWrite === true || onlyReads === true;
  const interactive = operates && !closed && !othersChat;
  // The bot's main conversation is the bot: its name alone. A task adds its title.
  // The view kept of the machine, shown while it answers: Send waits until this task's own read.
  const { saved } = connection;
  // Each task this window saw writable and in sync on the engine, kept by the shell
  // (`nextConfirmations`): such a chat keeps its composer while its connection comes back, and Send
  // waits (`reconnectHold`), also after Settings or Routines covered it meanwhile.
  const confirmation = task ? confirmedNow(connection, operates, transcript) : null;
  const confirmed = task ? confirmations.get(task.key) : undefined;
  const reconnecting = task
    ? reconnectHold({
        connection,
        interactive: operates,
        confirmed: confirmation ?? confirmed,
        transcript,
        restarting,
      })
    : null;
  // While an engine this window wrote to is away, a chat not confirmed on it shows no composer and
  // no read-only words: its connection isn't read-only, it is coming back.
  const awayFromOwn =
    connection.engine === true &&
    connection.status !== "connected" &&
    connection.status !== "error" &&
    !connection.error &&
    [...confirmations.values()].some((each) => each.engineId === connection.gatewayId);
  // Why Send waits while the engine is away, also in a chat not confirmed: the composer holds Send
  // by it, and the line over the box says it.
  const away = awayReason(connection, restarting);
  const waitsFor = gone && (gone.how === "settled" ? GONE_WORDS.waits : GONE_WORDS.unknown);
  const held = task
    ? (syncHold(connection, task.key, transcript) ?? reconnecting ?? waitsFor ?? holds)
    : null;
  // On the engine, while it is tried: a chat with nothing kept shows its bot at work.
  const { stage } = useWait(connection);
  const engineWait =
    connection.engine === true &&
    connection.status !== "connected" &&
    (stage === "opening" || stage === "slow" || stage === "trying");
  const draftScope = draftScopeOf(connection);
  const fieldEmpty = useFieldEmpty(draftScope, task?.key ?? "");
  const exchanges = useThemeExchanges(draftScope, task?.key);
  // An older build's draft of this chat, kept under its address, moves to the engine's own scope
  // only where a machine's kept view from before proves whose it is (`provenLegacyScope`); once a
  // chat, before its composer reads its draft.
  const legacy = task ? provenLegacyScope(connection, task.key, draftsPerEngineSince()) : null;
  const adoption =
    task && legacy && draftScope === `engine:${legacy.engineId}`
      ? `${legacy.url}|${task.key}->${draftScope}|${task.key}`
      : null;
  const [adopted, setAdopted] = useState<string | null>(null);
  if (adoption !== null && adoption !== adopted) {
    setAdopted(adoption);
    try {
      adoptLegacyDraft(localStorage, `${legacy!.url}|${task!.key}`, `${draftScope}|${task!.key}`);
    } catch {
      // Storage may be unavailable: nothing old is read, and nothing is lost.
    }
  }
  // A bot's main conversation, drawn as a stand-in at the bot's own key until the engine lists it
  // under its own id (#3784): once, before its composer reads, the stand-in's draft follows it.
  const standIn = task?.isMain === true ? mainTaskKey(task.botId) : null;
  const shown = task ? `${draftScope ?? ""}|${task.key}` : null;
  const arrival = standIn !== null && standIn !== task!.key ? shown : null;
  // The key the composer was drawn for: the stand-in's composer stays as the conversation arrives,
  // so its words, caret, focus, files and chips are as they were, but only when its draft moved as it
  // is. Joined to one kept for the listed conversation already, both show in a composer drawn anew.
  const [drawn, setDrawn] = useState(() => {
    if (arrival !== null) followDraft(draftScope, connection.gatewayId, standIn!, task!.key);
    return { shown, composer: task?.key, carried: false };
  });
  // Decided once per change of key: a second drawing of the same change (as StrictMode makes) finds
  // the draft moved already, and keeps the first drawing's answer.
  const followed = useRef<{ from: string | null; to: string | null; moved: boolean } | null>(null);
  if (drawn.shown !== shown) {
    const fromStandIn = arrival !== null && drawn.shown === `${draftScope ?? ""}|${standIn}`;
    if (followed.current?.from !== drawn.shown || followed.current.to !== shown)
      followed.current = {
        from: drawn.shown,
        to: shown,
        moved:
          arrival !== null && followDraft(draftScope, connection.gatewayId, standIn!, task!.key),
      };
    const carried = fromStandIn && followed.current.moved;
    setDrawn({ shown, composer: carried ? drawn.composer : task?.key, carried });
  }
  // The stand-in's files no longer wait in its own composer once they moved: a restart counts them
  // once. Files that stayed with the stand-in, or are kept there for want of room, keep their warning.
  useEffect(() => {
    const from = `${draftScope ?? ""}|${standIn}`;
    if (drawn.carried && draftHome(from) !== from) holdFiles(from, 0);
  }, [drawn.carried, draftScope, standIn]);
  const onHome = useClawtrateSelector((state) => {
    const home = namesHomes(state.botHomes) && state.botHomes?.find((each) => each.current);
    return home ? homeLabel(home) : undefined;
  });
  // The team of a team's chat: absent for any other task, and once the team is removed.
  const botTeams = useClawtrateSelector((state) => state.botTeams);
  const team = botTeams?.find((each) => each.id === task?.teamChat?.teamId);
  const [measureName, nameClipped] = useClippedText(bot?.name);
  const who = onHome ? `${bot?.name}, ${onHome}` : bot?.name;
  const pillName = bot
    ? task && !firstRun
      ? task.isMain === true
        ? `${who}. Show details.`
        : `${who}, ${task.title}. Show details.`
      : `${who}, no task selected. Show details.`
    : "";

  const pillTitle = onHome
    ? [bot?.name, onHome, task && !task.isMain && !firstRun ? task.title : null]
        .filter(Boolean)
        .join(" · ")
    : task && !firstRun && task.isMain !== true
      ? nameClipped && bot
        ? `${bot.name} · ${task.title}`
        : task.title
      : (task && !firstRun) || nameClipped
        ? bot?.name
        : undefined;

  const active = currentRun(transcript);
  const { canApprove } = connection;
  const canAnswer = connection.canAnswer && !othersChat;
  // What waits here from Slack and Discord, beside the run's own requests (#4187).
  const serviceLinks = useClawtrateSelector((s) => s.serviceLinks);
  const cantMakeBots = useClawtrateSelector((s) => s.cantMakeBots === true);
  const serviceWaits = useServiceWaits(task, transcript?.runs, connection, serviceLinks, invoke);
  const services = useMemo(() => openWaits(serviceWaits.waits), [serviceWaits.waits]);
  const review = useCallback(() => {
    const oldest = transcript
      ? oldestPending({ ...transcript, services }, { canApprove, canAnswer })
      : null;
    if (oldest) focusPending(oldest);
  }, [transcript, services, canApprove, canAnswer]);
  // While the approval itself is on screen, the "Needs you" pill doesn't repeat it. The strip
  // above the box stays, so the card doesn't move as it comes into view (#3576).
  const oldestCard = transcript
    ? oldestPending({ ...transcript, services }, { canApprove, canAnswer })
    : null;
  const approvalDomId =
    oldestCard?.kind === "approval" || oldestCard?.kind === "service"
      ? cardDomId(oldestCard)
      : null;
  const [approvalInView, setApprovalInView] = useState(false);
  useEffect(() => {
    setApprovalInView(false);
    const element = approvalDomId === null ? null : document.getElementById(approvalDomId);
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) =>
      setApprovalInView(entries.some((entry) => entry.isIntersecting)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [approvalDomId]);
  // A chosen notification's card (notifications.md, section 4): once the task holds a card that
  // waits, it comes into view and takes focus, as Review does. On the engine that is the very
  // card the notification named, never another one waiting beside it. The wait ends with another
  // task, or once the task is read and no longer waits on that card.
  const cardArrival = useRef<CardArrival | null>(null);
  const arrivalKey = task?.key ?? null;
  const taskWaits = task !== null && waitsForPerson(task);
  const askingIds = [
    task?.asking?.requestId,
    ...(task ? openServiceWaits(task).map(({ seq }) => serviceWaitId(seq)) : []),
  ];
  useEffect(() => {
    const taken = arrivalKey === null ? null : takeCardArrival(arrivalKey);
    if (taken) cardArrival.current = taken;
    if (cardArrival.current === null) return;
    if (cardArrival.current.taskKey !== arrivalKey) {
      cardArrival.current = null;
      return;
    }
    const { requestId } = cardArrival.current;
    const pending = transcript
      ? pendingCards({ ...transcript, services }, { canApprove, canAnswer })
      : [];
    const card =
      requestId === undefined ? pending[0] : pending.find((each) => each.id === requestId);
    if (card) {
      cardArrival.current = null;
      requestAnimationFrame(() => focusPending(card));
    } else if (
      transcript?.status === "ready" &&
      (requestId === undefined ? !taskWaits : !askingIds.includes(requestId))
    )
      cardArrival.current = null;
  });
  // The status line brings the running action's card into view and focuses its line (7.8).
  const onShowAction = useCallback(
    (call: CallRef) => showAction(call, sectionRef.current ?? document),
    [],
  );

  // The status line leaves with a short fade when its run ends.
  const ended = !active ? transcript?.runs.findLast((run) => run.state !== "queued") : undefined;
  // A reload may bring several endings together. Keep the last read while this chat reloads.
  const runs = transcript?.status === "ready" ? transcript.runs : undefined;
  const known = useMemo(
    () =>
      runs &&
      new Map(
        runs.map((run) => [run.id, isTerminal(run.state) && run.outcomeKnown ? run.state : null]),
      ),
    [runs],
  );
  const earlier = transcript?.hasMore;
  const here = { machine, key: task?.key, known, earlier, alerts: new Set<string>() };
  const [read, setRead] = useState(here);
  const before = read.known;
  if (machine !== read.machine || here.key !== read.key) setRead(here);
  else if (!known && read.alerts.size) setRead({ ...here, known: before });
  else if (runs && known && known !== before) {
    if (!before) setRead(here);
    else if (runs.some(({ id }) => known.get(id) !== before.get(id))) {
      // Loading earlier messages puts history before the first run already in view.
      // With no run in view and nothing earlier left to load, all are new.
      // When none of them is known, more ended than one page holds: only the newest is said.
      const seen = runs.findIndex(({ id }) => before.has(id));
      const first = seen >= 0 ? seen : before.size ? runs.length - 1 : read.earlier ? -1 : 0;
      if (first >= 0)
        for (const run of runs.slice(first))
          if (known.get(run.id) && before.get(run.id) !== run.state) here.alerts.add(run.id);
      // A run that left the list and comes back is no news.
      setRead({ ...here, known: new Map([...before, ...known]) });
    }
  }
  const { alerts } = read;
  const liveOptions = useMemo<LiveOptions>(
    () => ({
      alerts,
      connected: online,
      current,
      interactive,
      mayReact: operates && !onlyReads,
      may: { canApprove, canAnswer },
      services,
      onShowAction,
      onReview: review,
      leaving:
        ended &&
        (ended.state === "completed" || ended.state === "stopped" || ended.state === "failed")
          ? { key: `leaving-${ended.id}`, run: ended }
          : null,
    }),
    [
      online,
      current,
      interactive,
      operates,
      onlyReads,
      canApprove,
      canAnswer,
      services,
      onShowAction,
      review,
      alerts,
      ended,
    ],
  );

  // The conversation's one polite live region. It speaks a run's lifecycle,
  // the connection and access, and the result of what the person did; not
  // each phrase. A repeated message is spoken again.
  // A removed bot's status, still the line, is not left to be read; the bot shown with the same
  // status owns the line instead.
  const { bots, tasksByBot } = useClawtrateSelector(
    (s) => ({ bots: s.bots, tasksByBot: s.tasksByBot }),
    shallowEqual,
  );
  const teamTitle = useMemo(
    () => team && task && railTaskTitles(tasksByBot[task.botId] ?? [], bots, botTeams)(task),
    [team, task, tasksByBot, bots, botTeams],
  );
  const needs =
    bot &&
    needsYouOf(
      bot,
      bots,
      transcript,
      { canApprove, canAnswer },
      allowedOn(connection),
      serviceWaits.waits,
    );
  // A bot team's open chat says its own: who answered and who is still at it (`useOpenChat`).
  const waits = active && transcript ? runWaits(active, transcript) : undefined;
  const lifecycle =
    bot && !openTeam ? lifecycleWords(bot, active, ended, needs?.title, waits) : null;
  const waiting = useMemo(
    () => bots.filter((each) => tasksByBot[each.id]?.some(waitsForPerson)),
    [bots, tasksByBot],
  );
  // A team's open chat says itself who waits in what was asked from it: of its bots, those that wait
  // in any other task are told of here.
  const elsewhere = useMemo(() => {
    if (!openTeam) return waiting;
    const asked = askedFrom(transcript ?? undefined);
    return waiting.filter((each) => waitsElsewhere(tasksByBot[each.id], asked));
  }, [openTeam, transcript, waiting, tasksByBot]);
  const announcer = useAnnouncer(
    discovery.status === "ready" ? bots : null,
    bot ? { botId: bot.id, words: lifecycle } : null,
  );
  const announcement = announcer.text;
  // Nothing said on another machine is left to be read, or said late (#2652).
  const stillOn = useMachineChange(machine, announcer.clear);
  const { say } = announcer;
  const onAnnounce = useCallback(
    (text: string) => {
      if (stillOn()) say(text);
    },
    [stillOn, say],
  );
  const setupAtLimit = setupAsk?.week && (
    <WeekLimitRefusal
      at={{ refused: setupAsk.week, reason: setupAsk.refused ?? "" }}
      disabled={!interactive}
      announce={onAnnounce}
      onSend={() => {
        if (task) setAskedAbove(task.key);
        setupAsk.askPast?.();
      }}
      onOver={() => setupAsk.over?.()}
    />
  );
  const heard = [
    lifecycle,
    connection.status === "reconnecting"
      ? (updatingWords ?? (restarting ? restartingSaid(connection) : "Reconnecting"))
      : connection.status === "connected"
        ? "Connected"
        : null,
    // No run waits on it, so the run's own words never say it.
    oldestCard?.kind === "service" ? (needs?.title ?? null) : null,
  ];
  const now = {
    alerts,
    heard,
    waiting,
    elsewhere,
    machine,
    task: transcript?.status === "ready" ? task?.key : null,
  };
  const previous = useRef(now);
  useLayoutEffect(() => {
    const spoken = previous.current;
    previous.current = now;
    // Track the open bot too, so switching away from its card isn't a new wait.
    const arrivals = waiting.filter(
      (each) => !spoken.waiting.some((before) => before.id === each.id),
    );
    // In a team's open chat a bot that waited there already can come to wait in another task too.
    if (openTeam && now.task === spoken.task)
      for (const each of elsewhere)
        if (!arrivals.includes(each) && !spoken.elsewhere.some((before) => before.id === each.id))
          arrivals.push(each);
    // A first hello is not news; a return after a drop is.
    const changed = heard.filter(
      (words, index) =>
        words &&
        words !== spoken.heard[index] &&
        (index !== 0 ||
          (active && (needs || (now.task === spoken.task && machine === spoken.machine)))) &&
        (words !== "Connected" || spoken.heard[1] !== null),
    );
    let said = changed.at(-1);
    let owner = said === lifecycle ? bot?.id : null;
    if (bot && transcript && !openTeam && alerts.size && alerts !== spoken.alerts) {
      // A failure can have a note instead of an alert. Only the cards actually drawn speak for themselves.
      const cards = sectionRef.current?.querySelectorAll<HTMLElement>('.turn-error[role="alert"]');
      const raised = new Set(Array.from(cards ?? [], (card) => card.dataset.run));
      const results: string[] = [];
      const news = transcript.runs.filter(({ id }) => alerts.has(id) && !raised.has(id));
      for (const run of news) {
        const reply = run.state === "completed" && spokenReply(run, transcript.items);
        // "Finished" without a reply says nothing beside a later result.
        if (run.state === "completed" && !reply && run !== news.at(-1)) continue;
        const words = reply ? `${bot.name}: ${reply}` : lifecycleWords(bot, undefined, run);
        if (words) results.push(words);
      }
      if (results.length) {
        if (said && said !== "Connected") results.push(said);
        said = results
          .map((words, i) => (i === results.length - 1 ? words : sentence(words)))
          .join(" ");
        owner = bot.id;
      }
    }
    const others = arrivals.filter(
      (each) => each.id !== bot?.id && machine === spoken.machine && elsewhere.includes(each),
    );
    if (others.length) {
      const words = others.map((each) => `${each.name} needs you`).join(". ");
      if (said) announcer.say(`${sentence(said)} ${words}`);
      else announcer.say(words, others.length === 1 ? others[0]!.id : null);
    } else if (said) announcer.say(said, owner);
  });

  // A control that held focus and has gone (a failed message's Resend or
  // Delete, the status line when its run ends) leaves focus on nothing: it
  // moves to the message field, or else to the transcript.
  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const onFocus = (event: FocusEvent) => {
      lastFocus.current = event.target as HTMLElement;
    };
    section.addEventListener("focusin", onFocus);
    return () => section.removeEventListener("focusin", onFocus);
  }, []);
  useEffect(() => {
    const gone = lastFocus.current;
    if (!gone || gone.isConnected) return;
    // Search handles focus in the press. Forget the old chat's control even if
    // the result opened later, once its history loaded.
    if (revealing) {
      lastFocus.current = null;
      return;
    }
    const active = document.activeElement;
    if (active && active !== document.body) return;
    lastFocus.current = null;
    const section = sectionRef.current;
    (
      section?.querySelector<HTMLElement>(".composer-input") ??
      section?.querySelector<HTMLElement>("[data-testid=transcript]")
    )?.focus();
  });

  // ⌘J goes to what needs you. The listener is attached once, before the first paint, and
  // reads the latest `review` when the key comes: a card on screen is always the one it finds,
  // never a transcript from before that card arrived.
  const latestReview = useRef(review);
  useLayoutEffect(() => {
    latestReview.current = review;
  }, [review]);
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "j" &&
        reachable(sectionRef.current?.querySelector("[data-testid=transcript]") ?? null)
      ) {
        event.preventDefault();
        latestReview.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const taskKey = task?.key ?? null;
  // The transcript can still show the previous connection's messages while its follow is pending.
  // Scrolling and following a quote must wait for the same confirmation as Find.
  const history = task
    ? findHistory(task.key, given, current && !inert && !openError)
    : "unavailable";
  // A reload drops the page the host was reading, even when the same first message returns.
  // Only share a pending read while that task's history stays current.
  const earlierKey = current && given?.status === "ready" ? taskKey : null;
  const readEarlier = useMemo(() => earlierReader(earlierKey, send), [earlierKey, send]);
  const whyKey = draftHome(`${draftScope ?? ""}|${taskKey ?? ""}`);
  const whyHere = useWhyBack(whyKey);
  // The chat's own draft, and its stand-in's: what came back to either may wait for the box.
  const draftKeys = [whyKey, ...(standIn === null ? [] : [`${draftScope ?? ""}|${standIn}`])];
  const waitingSends = useWaitingSends(
    draftKeys,
    (id) =>
      transcript?.outbox.some((message) => message.id === id) === true ||
      transcript?.items.some((item) => item.messageId === id || item.idempotencyKey === id) ===
        true,
  );
  const addNotice = useCallback(
    ({ back, ...notice }: Omit<Notice, "id">) => {
      if (!taskKey) return;
      // Its words may come back long after the press, with this chat or all of this gone meanwhile.
      if (back) return sayWhy(draftHome(`${draftScope ?? ""}|${taskKey}`), notice);
      setNotices((current) => [
        ...current,
        { ...notice, task: taskKey, id: `${Date.now()}:${Math.random()}` },
      ]);
    },
    [taskKey, draftScope],
  );
  const [dismissing, setDismissing] = useState<string | null>(null);
  const stopNotices: Notice[] =
    transcript && bot
      ? transcript.runs.flatMap((run) => {
          const notice = stopNotice(run, bot.name);
          return notice && !dismissedStops.has(notice.id) ? [notice] : [];
        })
      : [];

  const hasLive =
    !!transcript &&
    (exchanges.length > 0 ||
      waitingSends.length > 0 ||
      transcript.outbox.length > 0 ||
      transcript.runs.some((run) => run.state !== "queued" && run.state !== "cancelled"));

  const hasComposer =
    !firstRun && !closed && !othersChat && (interactive || saved || reconnecting !== null);
  const receives = team && task?.teamChat ? teamReceives(team, task.teamChat, bots) : null;
  const folder = folderWords(bot);
  let body: ReactNode;
  // With a task open, what its transcript holds: its messages, its loading, or a state of its own.
  let transcriptState: "normal" | "loading" | null = null;
  if (firstRun) {
    body = (
      <EmptyState title="Set up your first bot" body={gone && goneLine(gone)}>
        {signInSlot && <div ref={signInSlot} className="fr-home" />}
        <button type="button" className="button" data-variant="primary" onClick={onFirstBot}>
          {signInWaits ? FIRST_RUN_WORDS.resume : "Get started"}
        </button>
        <BackgroundEngineCard wrap="empty-way-in" />
        {connection.engine && !connection.otherComputer?.current && (
          <div className="empty-way-in">
            <WayInRow connection={connection} />
          </div>
        )}
      </EmptyState>
    );
  } else if (!bot) {
    body =
      discovery.status === "loading" ? (
        <EmptyState
          title="Loading"
          body={connection.engine ? null : "Loading this gateway's bots."}
          busy
        />
      ) : listedBots({ bots, tasksByBot }).length > 0 ? (
        <EmptyState title="Choose a bot" body={null} />
      ) : (
        <EmptyState
          title={cantMakeBots ? NO_BOTS_WORDS.title : "No bots to show"}
          body={
            cantMakeBots
              ? NO_BOTS_WORDS.who
              : connection.engine
                ? null
                : "This gateway has no bots yet."
          }
        />
      );
  } else if (taskCount === 0 && !task) {
    // A task opened from elsewhere (a routine's run, a search) shows though the list holds none.
    body = (
      <EmptyState
        bot={bot}
        title="No tasks yet"
        body={`Conversations with ${bot.name} will be listed here.`}
      />
    );
  } else if (!task) {
    body = (
      <EmptyState
        bot={bot}
        title="Pick a task"
        body={`Choose one of ${bot.name}'s tasks to read the conversation.`}
      >
        <button type="button" className="button choose-task" onClick={onBack}>
          Choose a task
        </button>
      </EmptyState>
    );
  } else if (
    held !== null &&
    (!transcript || (transcript.status === "loading" && itemCount === 0)) &&
    !hasLive &&
    !(online && !transcript && openError)
  ) {
    // The view kept of a machine, with no words kept for this chat: its bot, and one line, until
    // the chat's own answer; at work while the engine is away.
    body = (
      <EmptyState
        under
        bot={bot}
        {...(engineWait ? { figure: <WaitFigure bot={bot} /> } : {})}
        title={OTHER_WORDS.loadingMessages}
        body={null}
      />
    );
  } else if (!online && (!transcript || itemCount === 0) && !hasLive && engineWait) {
    // Nothing was saved for this task: its bot at work, while the strip says the wait.
    body = (
      <EmptyState
        under
        bot={bot}
        figure={<WaitFigure bot={bot} />}
        title={OTHER_WORDS.loadingMessages}
        body={null}
      />
    );
  } else if (!online && (!transcript || itemCount === 0) && !hasLive) {
    // Nothing was saved for this task, and nothing can load until the gateway is back.
    body = (
      <EmptyState
        under
        bot={bot}
        title={
          connection.engine ? `Waiting for ${machineName(connection)}` : "Waiting for the gateway"
        }
        body="This conversation loads when the connection returns."
      />
    );
  } else if (!transcript && openError) {
    body = (
      <EmptyState
        under
        bot={bot}
        title="Could not load this conversation"
        body={refusalWords(openError)}
      >
        <button type="button" className="button" onClick={onReload}>
          Try again
        </button>
      </EmptyState>
    );
  } else if (!transcript || (transcript.status === "loading" && itemCount === 0 && !hasLive)) {
    transcriptState = "loading";
    body = (
      <>
        <TaskContext task={task} />
        <div className="skeleton" data-side="end" style={{ width: "46%", marginTop: 22 }} />
        <div className="skeleton" style={{ width: "62%", height: 88, marginTop: 16 }} />
        <div className="skeleton" style={{ width: "38%" }} />
      </>
    );
  } else if (transcript.status === "error" && itemCount === 0 && !hasLive) {
    // Its history may have loaded empty while its live updates didn't start (#592).
    const live = transcript.error === LIVE_UPDATES_NOT_STARTED;
    body = (
      <EmptyState
        under
        bot={bot}
        title={live ? "Live updates didn't start" : "Could not load this conversation"}
        body={transcript.error}
      >
        <button type="button" className="button" onClick={onReload}>
          Try again
        </button>
      </EmptyState>
    );
  } else if (itemCount === 0 && !hasLive && bot.missingFolder) {
    transcriptState = "normal";
    body = null;
  } else if (itemCount === 0 && !hasLive && setupAsk?.state === "unasked") {
    body = (
      <EmptyState
        under
        bot={bot}
        title={
          setupAsk.request === undefined ? notAskedWords(bot.name) : requestNotSentWords(bot.name)
        }
        body={setupAsk.request ?? null}
        job={connection.engine ? setupAsk.job : undefined}
        note={connection.engine ? (setupAtLimit ?? setupAsk.refused) : undefined}
      >
        <button
          type="button"
          className="button"
          data-variant="primary"
          disabled={!interactive}
          onClick={setupAsk.ask}
        >
          {setupAsk.request === undefined ? askWords(bot.name) : sendRequestWords(bot.name)}
        </button>
        {setupAsk.request !== undefined && (
          <button type="button" className="button" data-variant="quiet" onClick={setupAsk.drop}>
            {NOT_NOW}
          </button>
        )}
      </EmptyState>
    );
  } else if (itemCount === 0 && !hasLive && team && (openTeam || receives)) {
    body = <TeamStart team={team} chat={task.teamChat!} lead={bot} />;
  } else if (itemCount === 0 && !hasLive && (closed || othersChat)) {
    body = <EmptyState under bot={bot} title="Nothing here yet" body={null} />;
  } else if (itemCount === 0 && !hasLive && task.isMain === true) {
    // Nobody has written to the bot, in any of its tasks.
    const fresh =
      !bot.archivedTasks && (tasksByBot[bot.id] ?? []).every((each) => each.key === task.key);
    const offersExample = hasComposer && setupAsk === null && fresh;
    body = (
      <MainEmpty
        bot={bot}
        connection={connection}
        first={firstConversation}
        fresh={fresh}
        fieldEmpty={fieldEmpty}
        onExample={offersExample ? (words) => addDraft.current?.(words, []) : null}
      />
    );
  } else if (itemCount === 0 && !hasLive) {
    body = (
      <EmptyState
        under
        bot={bot}
        title={firstConversation ? "Send a message to start" : "Nothing here yet"}
        body={
          firstConversation
            ? null
            : `Messages between you and ${bot.name} in this task will appear here.`
        }
      />
    );
  } else {
    transcriptState = "normal";
    // The words kept of a chat the host won't open now: why, as nothing newer comes by itself.
    const notOpened = online && connection.saved?.tasks.includes(task.key) ? openError : null;
    const messageId = task.suggestionsAfter;
    const suggestions =
      messageId &&
      messageId !== dismissing &&
      hasComposer &&
      interactive &&
      online &&
      held === null &&
      !team &&
      fieldEmpty &&
      transcript.status === "ready" ? (
        <FirstSuggestions
          key={`suggestions-${messageId}`}
          choose={(words, withFile) => {
            if (words) {
              if (!addDraft.current) return;
              addDraft.current(words, []);
              onAnnounce("Example added to your draft.");
              if (withFile) pickFiles.current?.();
            }
            setDismissing(messageId);
            void send({
              type: "dismissSuggestions",
              key: task.key,
              messageId,
              stamp: gatewayStamp(connection),
            }).catch(() => {
              setDismissing(null);
              addNotice({
                title: "Couldn't dismiss suggestions.",
                reason: "They may appear again.",
              });
            });
          }}
        />
      ) : null;
    body = (
      <TranscriptView
        suggestions={suggestions}
        exchanges={exchanges}
        key={task.key}
        task={task}
        bot={bot}
        transcript={transcript}
        wrap={transcriptWrap}
        whole={finding || revealing}
        readEarlier={history === "unavailable" ? null : readEarlier}
        approvalInView={approvalInView}
        liveOptions={liveOptions}
        onAnnounce={onAnnounce}
        note={
          (notOpened || refreshNote) && (
            <p className="load-note" role="alert">
              {notOpened ? refusalWords(notOpened) : refreshNoteWords(transcript)}
              <button type="button" className="button" data-size="sm" onClick={onReload}>
                Try again
              </button>
            </p>
          )
        }
      />
    );
  }

  if (!firstRun && bot && task) {
    body = (
      <TaskTranscript
        key={task.key}
        task={teamTitle ? { ...task, title: teamTitle } : task}
        bot={bot}
        state={transcriptState ?? "empty"}
        status={transcript?.status}
        wrap={setTranscriptWrap}
      >
        <ReplyFiles taskKey={task.key} transcript={transcript} connection={connection}>
          <ServiceWaitsContext.Provider value={serviceWaits}>
            <BesideAppContext.Provider value={beside && !beside.over ? beside.id : null}>
              <ChatApps>
                <ChatDocuments transcript={transcript}>{body}</ChatDocuments>
              </ChatApps>
            </BesideAppContext.Provider>
          </ServiceWaitsContext.Provider>
          {connection.engine && (
            <WaitingSends
              bot={bot}
              waiting={waitingSends}
              taskKey={task.key}
              keys={draftKeys}
              box={!closed && !othersChat}
              connected={interactive && online && held === null}
              onAnnounce={onAnnounce}
            />
          )}
          {folder && (
            <MissingFolder
              key={bot.id}
              botId={bot.id}
              words={folder}
              onRemove={onDeleteBot && connection.canManage ? () => onDeleteBot(bot) : null}
            />
          )}
        </ReplyFiles>
      </TaskTranscript>
    );
  }

  // As the composer offers it: what runs there now, or anyone still at work in a bot team's chat.
  const stopsThere = (): StopThere | null => {
    if (!task || !bot || !(closed || othersChat) || !operates || !online || held !== null)
      return null;
    const { key } = task;
    if (team)
      return task.teamChat?.atWork
        ? { name: TEAM_CHAT_WORDS.stop(team.name), command: { type: "stopBotTeam", key } }
        : null;
    const run = composerFor(transcript, { bot: bot.name, connected: true, chosen: null }).stoppable;
    return run && { name: `Stop ${bot.name}`, command: { type: "stopRun", key, runId: run.id } };
  };
  // What stands in the composer's place where it is away for good.
  const inPlace = task &&
    bot &&
    (closed || othersChat) && {
      bot: bot.name,
      stop: stopsThere(),
      waiting: {
        messages: shelfMessages(transcript),
        transcript: team ? undefined : transcript,
        scope: draftScope,
        place: {
          gatewayId: connection.gatewayId,
          taskKey: task.key,
          sessionId: transcript?.sessionId || undefined,
        },
        offline: !online || held !== null,
        takesBack: !othersChat,
      },
      onAnnounce,
    };
  const notes = task && !firstRun && bot && (
    <>
      {gone && (
        <SettledChat
          key={task.key}
          gone={gone}
          connection={connection}
          canReopen={operates && !othersChat && !task.cantChange}
          onAnnounce={onAnnounce}
        />
      )}
      <UsageNotes bot={bot} />
      {/* The main chat has the engine's own line. */}
      {hasComposer && task.isMain !== true && (
        <WeekLimitNote
          key={`week:${connection.gatewayId}:${connection.target}:${bot.id}`}
          bot={bot}
          announce={onAnnounce}
          fallbackFocus={fieldRef}
        />
      )}
      <NameLine bot={bot} onAnnounce={onAnnounce} />
      {(itemCount > 0 || hasLive) &&
        setupAsk?.state === "unasked" &&
        setupAsk.request !== undefined && (
          <FirstRequestLine
            bot={bot.name}
            request={setupAsk.request}
            refused={
              connection.engine && askedAbove === task.key && !setupAtLimit
                ? setupAsk.refused
                : undefined
            }
            atLimit={askedAbove === task.key ? setupAtLimit : null}
            disabled={!interactive}
            onAsk={() => {
              setAskedAbove(task.key);
              setupAsk.ask();
            }}
            onDrop={setupAsk.drop}
          />
        )}
      {/* Not in the conversation first setup has just opened: there it would come before hello. */}
      {task.isMain === true && (
        <JobLine bot={bot} connection={connection} firstConversation={firstConversation} />
      )}
      {task.isMain === true && <NewBotLines bot={bot} />}
      <NeedsSubscriptionLine bot={bot} connection={connection} />
      {saved && <SavedWait connection={connection} />}
      {away !== null && (reconnecting !== null || needs?.line?.kind === "approval") && (
        <div className="saved-wait" role="status">
          {/* With no box here there is nothing to keep writing in. */}
          <span className="other-wrap">
            {hasComposer || connection.diskFull ? away : OTHER_WORDS.away}
          </span>
        </div>
      )}
      {hasComposer &&
        connection.engine === true &&
        draftScope !== null &&
        connection.otherComputer?.current !== true &&
        connection.machine?.kept?.current !== true && (
          <OldDrafts
            key={`${draftScope}:${task.key}`}
            scope={draftScope}
            taskKey={task.key}
            addDraft={addDraft}
            onAnnounce={onAnnounce}
          />
        )}
    </>
  );

  const section = (
    <section
      ref={sectionRef}
      className="conversation"
      id={beside && "app-chat"}
      aria-label="Conversation"
      role={beside?.over ? "dialog" : undefined}
      aria-modal={beside?.over || undefined}
      onKeyDown={beside?.over ? keepTabInside : undefined}
      inert={inert}
      data-strip={strip ? "true" : undefined}
      data-asks={asks ? "true" : undefined}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <ConversationWallpaper sceneAllowed={!!bot && !!task && !firstRun} />
      {strip}
      {asks}
      <header className="conversation-header">
        <div className="header-side">
          <button
            type="button"
            className="icon-button back-button"
            onClick={onBack}
            aria-label="Back to bots"
            title="Back to bots"
          >
            <BackIcon />
          </button>
          {paneUpdate}
        </div>
        {finding && task && transcriptState === "normal" ? (
          <FindBar
            scope={sectionRef}
            history={history}
            connectedAt={connection.connectedAt}
            first={given?.items[0]?.id}
            readEarlier={readEarlier}
            onSearch={onSearch}
            onClose={closeFind}
          />
        ) : bot && team && !firstRun ? (
          <TeamHeading
            key={task!.key}
            team={team}
            name={teamTitle ?? team.name}
            chat={task!.teamChat!}
            lead={bot}
            machine={onHome}
            savedAt={saved?.at ?? null}
          />
        ) : bot ? (
          <button
            type="button"
            className="title-pill"
            aria-label={pillName}
            aria-description={
              saved ? `${OTHER_WORDS.syncing} ${OTHER_WORDS.lastSynced(saved.at)}` : undefined
            }
            title={pillTitle}
            onClick={onOpenPanel}
          >
            <Avatar bot={bot} />
            {onHome ? (
              <TitleHome name={bot.name} home={onHome} />
            ) : (
              <bdi ref={measureName} className="title-pill-name">
                {bot.name}
              </bdi>
            )}
            {task && !firstRun && task.isMain !== true && (
              <span className="title-pill-task">
                <bdi>{task.title}</bdi>
              </span>
            )}
            {/* Where the rail isn't, the pill says it syncs. */}
            {saved && (
              <span className="title-pill-sync" title={OTHER_WORDS.lastSynced(saved.at)}>
                {OTHER_WORDS.syncing}
              </span>
            )}
          </button>
        ) : (
          <span />
        )}
        <div className="header-side" data-side="end">
          {bot && task && !firstRun && (
            <TeamSchedule
              key={task.key}
              botId={bot.id}
              taskId={task.key}
              onSaved={() => announcer.say("Routine created")}
            />
          )}
          {beside ? (
            <button
              type="button"
              className="icon-button"
              aria-label="Close chat"
              title="Close chat"
              onClick={beside.close}
            >
              <CloseIcon />
            </button>
          ) : (
            bot && (
              <button
                ref={toggleRef}
                type="button"
                className="icon-button"
                aria-pressed={panelOpen}
                aria-label={panelOpen ? "Hide work panel" : "Show work panel"}
                title={`${panelOpen ? "Hide" : "Show"} work panel (${shortcutKeys("⌘\\")})`}
                onClick={onTogglePanel}
              >
                <PanelIcon />
              </button>
            )
          )}
        </div>
      </header>
      {/* A sent chip's Unlink; its refusal goes to the task's notices, as a take-back's does. */}
      <SentLinkActionsContext.Provider
        value={{
          canOperate: connection.canOperate,
          stamp: gatewayStamp(connection),
          notice: addNotice,
        }}
      >
        <ReplyCache.Provider value={replyCache}>
          {/* A page's edits go to the bot through this task's composer, while it has one. */}
          <PageRequestContext.Provider value={task && bot && hasComposer ? pageRequest : null}>
            <NewerContext.Provider value={newer}>{body}</NewerContext.Provider>
          </PageRequestContext.Provider>
        </ReplyCache.Provider>
      </SentLinkActionsContext.Provider>
      {wayBack &&
        transcriptWrap &&
        createPortal(
          <button
            type="button"
            className="way-back"
            title={wayBack.label}
            onClick={wayBack.go}
            data-testid="way-back"
          >
            <ArrowLeftIcon />
            <span>{wayBack.label}</span>
          </button>,
          transcriptWrap,
        )}
      {aboveComposer}
      {hasComposer ? createPortal(notes, notesHost) : notes}
      {task && bot && hasComposer && (
        <>
          {/* Where the composer stands in the conversation, when the reading view hasn't it. */}
          <div className="composer-place" ref={composerPlace} />
          {createPortal(
            <Composer
              key={`composer:${draftScope ?? ""}:${drawn.composer}`}
              bot={bot}
              appId={beside?.id}
              notesHost={notesHost}
              quoteWrap={connection.replyQuotes ? transcriptWrap : null}
              quoteTags={connection.quoteTags === true}
              gateway={draftScope}
              gatewayId={connection.gatewayId}
              taskKey={task.key}
              transcript={transcript}
              recordedQuestions={
                current && recorded?.status === "ready" ? recorded.questions : undefined
              }
              // Writable only when connected and not held: while Send waits, every write control is
              // offline too, and the held Send says why itself (`holding`).
              connected={online && held === null}
              canAnswer={connection.canAnswer}
              team={
                team
                  ? {
                      ...{ name: team.name, atWork: task.teamChat!.atWork },
                      members: team.members.map((member) => member.botId),
                      paused: team.members
                        .filter((member) => member.paused && member.botId !== task.botId)
                        .map((member) => member.botId),
                      open: openTeam
                        ? { botIds: task.teamChat!.botIds, empty: transcriptState === null }
                        : null,
                      receives,
                    }
                  : null
              }
              limits={connection.sendLimits}
              notices={[
                ...stopNotices.map((notice) => ({
                  ...notice,
                  retry: () => {
                    // Nothing is written while the connection is away or this chat not caught up.
                    if (!online || held !== null) return;
                    const run = transcript?.runs.find((each) =>
                      notice.id.startsWith(`${each.id}:`),
                    );
                    if (run && task)
                      void send({ type: "stopRun", key: task.key, runId: run.id }).catch(() => {});
                  },
                })),
                ...notices.filter((notice) => notice.task === task.key),
                ...whyHere,
              ]}
              needsYou={needs?.line ?? null}
              onReview={review}
              onNotice={addNotice}
              onDismissNotice={(id) => {
                setNotices((current) => current.filter((notice) => notice.id !== id));
                setDismissedStops((current) => new Set(current).add(id));
                endWhy(whyKey, id);
              }}
              onClearNotices={() => {
                setNotices((current) => current.filter((notice) => notice.task !== task.key));
                endWhy(whyKey);
                setDismissedStops((current) => {
                  const next = new Set(current);
                  for (const notice of stopNotices) next.add(notice.id);
                  return next;
                });
              }}
              onAnnounce={onAnnounce}
              focusRef={fieldRef}
              addDraft={addDraft}
              attachFiles={attachFiles}
              pickFiles={pickFiles}
              chatOver={over === "chat"}
              onLateFiles={onLateFiles}
              pageRequest={pageRequest}
              holding={held}
              away={away}
            />,
            composerHost,
          )}
        </>
      )}
      {task && !firstRun && bot && !operates && !saved && reconnecting === null && !awayFromOwn && (
        <AccessBar bot={bot.name} connection={connection} />
      )}
      {task &&
        !firstRun &&
        bot &&
        inPlace &&
        (operates || saved || reconnecting !== null || awayFromOwn) &&
        // Where both hold, only why the bot can't be used: a new chat with it couldn't be either.
        (closed ? (
          <ClosedChat key={task.key} why={bot.cantChatWhy} {...inPlace} />
        ) : (
          <OthersChat
            key={task.key}
            task={task}
            connection={connection}
            onNewChat={() => onNewChat?.(bot) ?? Promise.resolve()}
            {...inPlace}
          />
        ))}
      <p className="visually-hidden" role="status" aria-live="polite" data-testid="announcer">
        {announcement}
      </p>
      {over && bot && (
        <div className="file-drop" data-testid={`${over}-drop`}>
          {over === "chat" ? (
            <p>
              {LINK_CHAT_WORDS.let} <bdi>{linkBox()?.bot ?? bot.name}</bdi> {LINK_CHAT_WORDS.read}
            </p>
          ) : (
            <p>
              Drop to attach to your message to <bdi>{bot.name}</bdi>
            </p>
          )}
        </div>
      )}
      {task && bot && !firstRun && (
        <CallLayer
          bot={bot}
          transcript={transcript}
          wrap={readingSlot?.parentElement ?? transcriptWrap}
        />
      )}
    </section>
  );
  // A call belongs to the task: another task is another scope, and leaving one hangs up.
  return callSpeech && voice && task && bot && !firstRun ? (
    <CallProvider
      key={task.key}
      taskKey={task.key}
      transcript={transcript}
      connection={connection}
      interactive={interactive && !!hasComposer}
      blocked={held !== null}
      onCalling={onCalling}
    >
      {section}
    </CallProvider>
  ) : (
    section
  );
}

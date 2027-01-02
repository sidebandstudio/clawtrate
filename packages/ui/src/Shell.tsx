import {
  appBadge,
  botMainConversation,
  callSteps,
  CONNECTION_CHANGED,
  gatewayStamp,
  mapSessionRow,
  NO_SUCH_TASK,
  NOT_OPEN_IN_VIEW,
  waitsForMark,
  type AppSummary,
  type BridgeCommand,
  type Bot,
  selectedForCopy,
  type CopySelection,
  type ClawtrateState,
  type HostInfo,
  type NoticeTarget,
  type Task,
  type Transcript,
  type GatewayStamp,
} from "@clawtrate/core";
import { useStartHere } from "./BackgroundEngine.tsx";
import { copiedHold, CopiedCard, useCopied } from "./CopiedCard.tsx";
import { sayInAppearance } from "./appearance/AppearanceSection.tsx";
import { ThemePanel, ThemePanelNotice } from "./appearance/ThemePanel.tsx";
import { themePanel } from "./appearance/theme-panel.ts";
import { keepShown, landOn } from "./reading-line.ts";
import { canOperate, runsComputer } from "./access.ts";
import { SetUpSuggested } from "./bots/BotProposal.tsx";
import { OpenTaskContext, type OpenTask } from "./cards/context.tsx";
import { HANDED_WORDS } from "./cards/handed-words.ts";
import { findHistory, searchEarlier } from "./find-history.ts";
import { taskInSync, transcriptInSync } from "./live-flags.ts";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { ThemeEditor, chooseTheme, type ThemeEditorHandle } from "./appearance/theme-choice.ts";
import { appearanceStore, SESSION_LINE } from "./appearance/store.ts";
import { RailNoticeLine, useActionRunner } from "./RailActions.tsx";
import { makesBots, makesBotsSomewhere } from "./whose.ts";
import { StudioNotice } from "./appearance/designer/StudioNotice.tsx";
import { useBridge, useCommand } from "./bridge.tsx";
import { modalOver } from "./bots/on-top.ts";
import { Conversation } from "./Conversation.tsx";
import { DOCK_FROM, ONE_PANE_BELOW, useElementWidth, useMainLayout } from "./layout.ts";
import {
  readPanelWidth,
  readReadingWidth,
  writePanelWidth,
  writeReadingWidth,
} from "./panel-width.ts";
import { ReadingContext } from "./work/reading.ts";
import { macTarget } from "./work/mac-watch.ts";
import { MacViewing } from "./work/MacViewing.tsx";
import { EDGE_WIDTHS, PanelEdge, RailEdge } from "./RailEdge.tsx";
import {
  RAIL_PICTURES,
  railDefault,
  isFoldKey,
  railFoldToggled,
  railWidthShown,
  readRailUnfolded,
  readRailWidth,
  writeRailUnfolded,
  writeRailWidth,
} from "./rail-width.ts";
import { useRailFold } from "./rail-fold.ts";
import { readPreference, writePreference } from "./preferences.ts";
import { listenForShortcuts } from "./window-keys.ts";
import { Rail, type FoundAway } from "./Rail.tsx";
import { marksUntilRead } from "./run-state.ts";
import { summarize, useSelection } from "./selection.ts";
import {
  emptyVisits,
  historyKeyStep,
  holdsText,
  onGateway,
  scrollsSideways,
  stepped,
  swipeStep,
  visited,
  type Place,
  type Swipe,
} from "./history.ts";
import { useShowCommands } from "./preferences.ts";
import { quietOnCall, type HiddenTask } from "./unread.ts";
import { TellInRail } from "./newest-change.ts";
import { arriveAtCard, botOnScreen, noticeOpening } from "./notify.ts";
import { useChatCovered } from "./open-over-window.ts";
import { leavingLoses } from "./typed-words.ts";
import { choseElsewhere } from "./chat-link-ready.ts";
import { ChatOrigin, useChatOrigin } from "./chat-origin.ts";
import { canFocus, focusChat, focusUnmoved, tabStops } from "./chat-focus.ts";
import { DraftReturn } from "./draft-return.ts";
import { leaveDraft, messageBox, resumeDraft, takeCaret } from "./draft-caret.ts";
import {
  CATCHING_UP,
  engineRestart,
  liveFlags,
  refreshNoteShown,
  SHOWING_SAVED,
  StatusStrip,
  stripFor,
  useSyncPhase,
  type Strip,
} from "./StatusStrip.tsx";
import { useMachineChange } from "./machine-change.ts";
import { updatingHere, updatingStripWords } from "./bots/update-words.ts";
import { ShortcutList } from "./Shortcuts.tsx";
import { isWorkTab, WorkPanel, type WorkTab } from "./WorkPanel.tsx";
import { useWindowShown } from "./usage/parts.tsx";
import { setUsageOpener } from "./usage/navigation.ts";
import { requestBotSettings, setBotSettingsOpener } from "./bots/settings-request.ts";
import { setChatOpener, type ChatOpener } from "./memory/source-chat.ts";
import { leaveTaskModelRequest, setTaskModelOpener } from "./task-model-request.ts";
import { waitingLine, waitingMachine, workPlace } from "./bots/works-on-words.ts";
import { StarterOfferDialog, useStarterOffer } from "./bots/StarterOffer.tsx";
import { NewBot } from "./bots/NewBot.tsx";
import { MACHINES_WORDS } from "./setup/machine-words.ts";
import { MARKED_DEVICES, OWN_MARK_WORDS } from "./setup/own-mark-words.ts";
import { FirstRun } from "./setup/FirstRun.tsx";
import { BringBotsOver, type Toggled, type View as BringView } from "./import/BringBotsOver.tsx";
import { BringNotice } from "./import/BringParts.tsx";
import { setBringOverHandler } from "./import/door.ts";
import {
  connectedEngine,
  runEnded,
  useBringOver,
  useFound,
  type ChosenNote,
} from "./import/run.ts";
import { WhereBotsLive } from "./setup/WhereBotsLive.tsx";
import {
  backToProviders,
  pageOf,
  setAgentsPageHandler,
  settledPage,
  signedInBack,
  type AgentsPage,
} from "./setup/agents-page.ts";
import { useHeldCreates } from "./bots/held-creates.ts";
import { setSetupAskHandler, type SetupAsk } from "./bots/setup-ask.ts";
import { sendSetup } from "./bots/send-setup.ts";
import type { SuggestedBot } from "./bots/first-request.ts";
import {
  askBecame,
  askTaken,
  createFailed,
  draftHere,
  draftTaken,
  heldAskFor,
  keptAttempt,
  madeAway,
  madeBotNow,
  madeBotOf,
  notMadeStill,
  openFrom,
  openSuggested,
  requestWaits,
  type HeldAsk,
  type HeldDraft,
  type NotMade,
} from "./bots/first-request-window.ts";
import { endForm } from "./bots/bot-forms.ts";
import { endRequests, requestAgain, requestIsLeft, requestOver } from "./bots/request-kept.ts";
import {
  askAnswered,
  askGoing,
  dropTakenOffers,
  keepSetupOffers,
  offerScope,
} from "./bots/setup-offers.ts";
import { firstBotModel } from "./bots/words.ts";
import { restoreDeletedBot, UNDO_DELETE } from "./bots/delete-words.ts";
import { DeleteBot } from "./bots/DeleteBot.tsx";
import { UNDO } from "./bots/line-words.ts";
import { useDeletedNotice } from "./bots/DeletedBots.tsx";
import { useJoinedDevice } from "./settings/JoinedDevice.tsx";
import { copyOffer, duplicateReason } from "./bots/copy-words.ts";
import { importUnavailable } from "./bots/file-words.ts";
import { DuplicateBot } from "./bots/DuplicateBot.tsx";
import { ExportBot } from "./bots/ExportBot.tsx";
import { ImportBot } from "./bots/ImportBot.tsx";
import "./bots/bots.css";
import { RoutinesView } from "./routines/RoutinesView.tsx";
import { ROUTINES_HOME, type RoutinesNav } from "./routines/nav.ts";
import { OpenAppContext } from "./apps/AppCard.tsx";
import { AppChatEdge } from "./apps/AppChat.tsx";
import { AppsPlaces } from "./apps/AppsPlaces.tsx";
import { KeptPages } from "./work/KeptPages.tsx";
import { useAppRequest } from "./apps/app-request.ts";
import { RailApps } from "./apps/RailApps.tsx";
import { appTask, useAppsNav, type AppsNav } from "./apps/nav.ts";
import { sendKeptEntries } from "./apps/open-apps.ts";
import { BriefShellContext, type BriefShell } from "./brief/BriefReply.tsx";
import { botListStamp, sameShown, shownStamp } from "./stamp.ts";
import { ThreadLinksContext, type ThreadLinks } from "./ThreadLink.tsx";
import { listedThreads } from "./thread-links.ts";
import { artifactBelongs, type ArtifactRequest } from "./work/artifact-request.ts";
import type { ExchangeRequest } from "./cards/exchange.ts";
import { requestRow, revealFileRow } from "./work/change-request.ts";
import { ExchangePage } from "./work/ExchangePage.tsx";
import {
  choose,
  revealStep,
  stepFiles,
  WorkLinksContext,
  type FileRequest,
  type StepRef,
  type WorkLinks,
} from "./work/links.tsx";
import { SearchPalette, type SearchTarget } from "./search/SearchPalette.tsx";
import {
  closeOpened,
  foundElement,
  foundWords,
  markWords,
  newerMention,
  NEWER_WORDS,
  onScreen,
  openForWords,
  ringTarget,
  unfound,
  type Newer,
} from "./search/found.tsx";
import { itemOf } from "./search/rules.ts";
import {
  chatOn,
  forgetLastRead,
  leaveChat,
  placeIn,
  returnTo,
  WAY_BACK_WORDS,
  type ReturnPlace,
  type WayBack,
} from "./return-place.ts";
import { draftHome, onComposerSent } from "./Composer.tsx";
import { addLinkWords } from "./link-words.ts";
import { draftScopeOf } from "./legacy-drafts.ts";
import { onReadingSent } from "./work/reading-ask.ts";
import {
  CoveredBot,
  openedOver,
  OpenNewBot,
  OpenUnfinished,
  type Behind,
  type OpenCopy,
} from "./settings-close.ts";
import { SettingsSlotsContext, type SettingsSection } from "./settings-meta.ts";
import { EngineUpdatedNotice } from "./Updates.tsx";
import { ComputerNotice } from "./joining/ComputerQuestion.tsx";
import { JoinNotice } from "./joining/JoinQuestion.tsx";
import { PanelBoundary } from "./PanelBoundary.tsx";
import { DialogsWait } from "./bots/Dialog.tsx";
import { onQuotes } from "./quotes.ts";
import { botRestored, holdWords, listEngines } from "./unsent-here.ts";
import { followGoneChats } from "./gone-chats.ts";
import { DeletedChat, nothingUnsent, useUnsent } from "./DeletedChat.tsx";
import { goneLine, useGoneChat } from "./gone-chat.ts";
import { useLeftWords } from "./left-words.ts";
import { followHeldFiles } from "./kept-files.ts";
import { endGone, finishBotDelete, onComputerForgotten } from "./bots/forget-typed.ts";
import { isSecretDraft, wordKeys } from "./kept-drafts.ts";
import { availableScreen, engineMachine, hereOf } from "./format.ts";
import { haptic } from "./haptics.ts";
import { nextConfirmations, type Confirmations } from "./reconnect-hold.ts";
import { forgetRemovedSheets } from "./kept-sheets.ts";
import { allBotsListed } from "./whole-lists.ts";
import { addedInUse, onSavedMachine, useHeldChatLink, useWait } from "./OtherComputer.tsx";
import { WaitFigure } from "./WaitScene.tsx";
import { openFoldsAround } from "./folds.ts";
import { command, isMac } from "./shortcut-keys.ts";

/**
 * Command for Try again on an open task: carries the failure text this view is retrying so the
 * host ignores a stale click once the history has recovered or moved to another failure.
 */
export function reloadCommand(
  key: string,
  transcript: Transcript | undefined,
): Extract<BridgeCommand, { type: "reloadSession" }> {
  return transcript?.status === "error" && transcript.error !== null
    ? { type: "reloadSession", key, failed: transcript.error }
    : { type: "reloadSession", key };
}

/** "Show in chat" on a step the chat draws, and on one it doesn't. */
const SHOWING_STEP = "Showing the step in the chat";
const NOT_IN_CHAT = "This step isn't in the chat: it is not loaded here, or not kept.";

/** Opens a bot's conversation, or one of its tasks with `words` for its message box. */
export type OpenBot = (botId: string, task?: { key: string; words?: string | undefined }) => void;

/** A bot as it was when Delete bot… was chosen; `open`: its conversation, if it was on screen. */
type DeletedBot = {
  id: string;
  name: string;
  isDefault: boolean;
  open: string | null;
  on: string | null;
};

export function Shell({
  state: read,
  info,
  onUnreadCount,
  railTop,
  onOpenSettings,
  onOpenComputer,
  inert = false,
  routinesLinkRef,
  botLinkRef,
  watchLinkRef,
  cover: card,
  settings = null,
  onCloseSettings,
}: {
  state: ClawtrateState;
  info: HostInfo;
  onUnreadCount?: ((count: number) => void) | undefined;
  /** The brand and the update button the one-pane layout shows at the top of the rail. */
  railTop?: ReactNode;
  /** Opens Settings at a section; from search, at the row it was found by. */
  onOpenSettings: (section?: SettingsSection, openClaw?: boolean, row?: string | null) => void;
  /** Opens Settings at the page of the computer in use, another one than this. */
  onOpenComputer?: (() => void) | undefined;
  /** Set while a window over the shell (Get help) covers it. */
  inert?: boolean;
  /**
   * Settings, while it is shown: its list takes the rail's place of the bots and its section the
   * chat's. Both stay as they were underneath, for when it is closed.
   */
  settings?: ReactNode;
  /** Back to the chats: opening a chat from Settings (search, a link) closes it. */
  onCloseSettings?: () => void;
  /** Set to what opens a bot's routines, for Settings. */
  routinesLinkRef?: RefObject<((botId: string) => void) | null>;
  /** Set to what opens a bot's own conversation, for Settings. */
  botLinkRef?: RefObject<OpenBot | null>;
  /** Set to what opens a bot's chat with its Computer tab, for Settings. */
  watchLinkRef?: RefObject<((botId: string, key: string) => void) | null>;
  /**
   * What stands where a chat would be while there are no bots to show (another computer that
   * can't be reached, or let this one go); in one pane, under the rail's top. The app's frame
   * stays, with none of that computer's bots listed.
   */
  cover?: ReactNode;
}) {
  const [routines, setRoutinesAlone] = useState<RoutinesNav | null>(null);
  const [apps, setApps] = useAppsNav(read);
  // One page has the main pane: opening Routines, or the chat by closing it, leaves Apps.
  const setRoutines = useCallback(
    (next: RoutinesNav | null) => {
      setApps(null);
      setRoutinesAlone(next);
    },
    [setApps],
  );
  // A routine being written stays on screen with its Routines, over the card, until its editor
  // closes: what was typed in it is nowhere else.
  const [routineUnsaved, setRoutineUnsaved] = useState(false);
  const cover = routines && routineUnsaved ? undefined : card;
  const covered = !!cover;
  // A bot New bot just made, until the bots listed say so themselves (#6639): its chat opens at once,
  // never "No bots" or another bot's chat in between. The host had it as it answered, so the first
  // list since then (`before`: the one then) has it, or says that it's gone again.
  const [arriving, setArriving] = useState<{
    on: string | null;
    before: readonly Bot[];
    bot: Bot;
  } | null>(null);
  const listedSince =
    arriving !== null &&
    (read.bots !== arriving.before || read.connection.gatewayId !== arriving.on);
  if (listedSince) setArriving(null);
  const justMade = listedSince ? null : (arriving?.bot ?? null);
  const state = useMemo(
    () =>
      covered
        ? { ...read, bots: [], tasksByBot: {} }
        : justMade
          ? { ...read, bots: [...read.bots, justMade] }
          : read,
    [covered, read, justMade],
  );
  const bridge = useBridge();
  const send = useCommand();
  const { botHomeId, botHomes } = state;
  // What waits for a chat of a computer that isn't listed any more holds nothing back.
  const { gatewayId } = read.connection;
  useEffect(
    () => listEngines(read.botHomes?.map((home) => home.gatewayId) ?? [gatewayId]),
    [read.botHomes, gatewayId],
  );
  // The files added to messages stay while they wait, and one that's lost says so: asked for again
  // at once on each connection, as the host may be another by then.
  const { connectedAt } = read.connection;
  useEffect(() => followHeldFiles(bridge), [bridge, connectedAt]);
  // Nor does what waits for a chat deleted on another device.
  const { discovery, bots: readBots, tasksByBot: readTasks, botHomes: readHomes } = read;
  useEffect(
    () => followGoneChats(read, (botId) => bridge.invoke({ type: "listArchived", botId })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [read.connection.connectedAt, discovery.tasksRead, readBots, readTasks, readHomes, bridge],
  );
  // The view kept of a machine is there to read: its rows and chat act on nothing until it is live.
  const interactive = canOperate(state.connection) && state.connection.saved === undefined;
  // Each task seen writable and in sync on the engine: kept here, past Settings and Routines, so a
  // chat whose engine is coming back keeps its held composer when it is shown again.
  const [confirmations, setConfirmations] = useState<Confirmations>(new Map());

  const connectedNow = state.connection.status === "connected";

  // The engine or gateway last verified, by its id: kept while Routines is closed and while the
  // connection is away, so Routines opened from a kept list still belongs to it. On a confirmed
  // change of that id Routines is the new one's home, mounted anew: no page, filter, run, editor,
  // menu, confirmation or read of the one before reaches it, even where the ids are the same on
  // both. A reconnect, or the same identity at another address, keeps it.
  const [lastVerified, setLastVerified] = useState<string | null>(state.connection.gatewayId);
  const [routinesMount, setRoutinesMount] = useState(0);
  const verifiedId = state.connection.status === "connected" ? state.connection.gatewayId : null;
  if (verifiedId !== null && verifiedId !== lastVerified) {
    if (lastVerified !== null) {
      setRoutinesMount((n) => n + 1);
      if (routines !== null) setRoutines(ROUTINES_HOME);
    }
    setLastVerified(verifiedId);
  }
  // A notification can open a chat while the person is describing a new app.
  const [appRequest, setAppRequest] = useAppRequest(lastVerified);
  // Closing Routines lets the view's late replies go as well: one opened again is a new mount.
  const [routinesWasOpen, setRoutinesWasOpen] = useState(false);
  if ((routines !== null) !== routinesWasOpen) {
    setRoutinesWasOpen(routines !== null);
    if (routines === null) setRoutinesMount((n) => n + 1);
  }
  // The mount on screen now. What an older one calls when a reply it waited for comes back late
  // (a delete, a save) does nothing: its place belongs to the machine before.
  const routinesMountNow = useRef(routinesMount);
  useLayoutEffect(() => {
    routinesMountNow.current = routinesMount;
  }, [routinesMount]);
  const routinesNav = useCallback(
    (next: RoutinesNav) => {
      if (routinesMountNow.current === routinesMount) setRoutines(next);
    },
    [routinesMount, setRoutines],
  );
  const routinesOpen = routines !== null;
  // An open app can have its bot's chat with it.
  const appChat = apps?.chat === true;
  const keepApps =
    !waitsForMark(state.connection) && (apps || (state.connection.apps && !!state.apps?.length));
  /** Routines or Apps has the main pane: no Work under it. */
  const paged = routinesOpen || apps !== null;
  const paneCovered = paged && !appChat;
  // A conversation that failed to draw shows none of the task: nothing is read while it does.
  const [conversationFailed, setConversationFailed] = useState(false);
  // Set as the boundary catches, before this render's effects run: a read the same render
  // schedules sees it too.
  const conversationFailedRef = useRef(false);
  const onConversationFailed = useCallback((failed: boolean) => {
    conversationFailedRef.current = failed;
    setConversationFailed(failed);
  }, []);
  const windowShown = useWindowShown();
  const opened = useRef<{
    key: string;
    marker: number | null;
    through: number;
    hello: number | null;
  } | null>(null);
  const selection = useSelection(state, interactive, opened, covered);
  const { bot, task, held } = selection;
  const gone = useGoneChat(held, state, bridge);
  /** What stands in place of a chat that is no more. */
  const deletedChat = gone?.how === "deleted" ? gone : null;
  const unsentThere = useUnsent(deletedChat, bridge);
  const [panelHere, setPanelHere] = useState(() => readPreference("panel") === "open");
  // Put away, with all that is typed in it, as the window got too small for it beside the chat (#9600).
  const [panelFolded, setPanelFolded] = useState(false);
  const panelOpen = panelHere && !panelFolded;
  // Whether the pane has the whole window (a handed-over file's view asks for it).
  const [workWide, setWorkWide] = useState(false);
  // In the one-pane layout the rail and the conversation take turns.
  const [view, setView] = useState<"list" | "detail">("detail");
  // The card has the pane without moving the person: the chat they were in is back after it.
  if (botHomes && !bot && view === "detail" && !paged && !cover) setView("list");
  const shellRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const shellWidth = useElementWidth(shellRef);
  const layout = useMainLayout(mainRef, settings !== null);
  const onePane = shellWidth !== null && shellWidth < ONE_PANE_BELOW;
  // The sidebar's width (#792): the one this device keeps, else the default, fitted to the window.
  // At phone width the sidebar is the list pane and has no width of its own.
  const [railKept, setRailKept] = useState(readRailWidth);
  // While a drag crosses into or out of the rail of pictures, the width it reached.
  const [railLive, setRailLive] = useState<number | null>(null);
  const railWidth =
    shellWidth === null || onePane
      ? null
      : (railLive ?? railWidthShown(railKept ?? railDefault(shellWidth), shellWidth));
  // The width kept before ⌘B folded the sidebar (F-626), kept beside the width itself.
  const [railBefore, setRailBefore] = useState(readRailUnfolded);
  const fold = useRailFold(shellRef);
  const keepRailWidth = useCallback((width: number | null, before: number | null = null) => {
    setRailLive(null);
    setRailKept(width);
    writeRailWidth(width);
    setRailBefore(before);
    writeRailUnfolded(before);
  }, []);
  // ⌘B (Ctrl+B) folds the sidebar to its rail of pictures and brings back the width it had, from
  // anywhere in the window, a text field included, where it types nothing (F-626).
  const foldKeys = useRef({ fold: () => {}, inert });
  useLayoutEffect(() => {
    foldKeys.current = {
      fold: () => {
        // While its edge is dragged, the pointer has the width, and letting go decides it.
        if (railWidth === null || shellRef.current?.hasAttribute("data-resizing")) return;
        const next = railFoldToggled(railWidth, railKept, railBefore);
        fold.prepare();
        keepRailWidth(next.kept, next.before);
        haptic("align");
      },
      inert,
    };
  });
  useEffect(() => {
    const mac = isMac();
    const onKey = (event: KeyboardEvent) => {
      const keys = foldKeys.current;
      if (keys.inert || !isFoldKey(event, mac) || modalOver()) return;
      event.preventDefault();
      if (!event.repeat) keys.fold();
    };
    return listenForShortcuts(onKey, true);
  }, []);

  // Whether Work is a drawer is decided here, from the width of .main-pane, and
  // in the stylesheet by the same width (DOCK_FROM); nowhere else.
  const overlay = layout !== null && layout !== "docked";
  // Work would cover the message being written and take the cursor: it folds away instead, until
  // there is room beside the chat again or the person opens it.
  const [layoutBefore, setLayoutBefore] = useState(layout);
  if (layout !== layoutBefore) {
    setLayoutBefore(layout);
    if (!overlay) setPanelFolded(false);
    else if (layoutBefore === "docked" && document.activeElement?.matches(".composer-input"))
      setPanelFolded(true);
  }
  // Whether Work will be a drawer beside a sidebar `rail` wide, once Settings and the whole window
  // are gone. Both change the main pane's width, so this comes from the sidebar's width, else from
  // the last measurement. In one pane it always is.
  const drawerBeside = (rail: number | null) =>
    onePane || (shellWidth === null || rail === null ? overlay : shellWidth - rail < DOCK_FROM);
  const drawerAfter = drawerBeside(railWidth);
  // Routines and Apps take the main pane, Work included: no drawer, scrim or inert rail behind it.
  // Settings takes the main pane too, Work included.
  const openCopy = useRef<OpenCopy | null>(null);
  const settingsShown = settings !== null;
  // Nor is there Work of a bot that went with the open chat: it never changes to another bot's.
  const workless = paged || deletedChat?.botToo === true;
  const drawerOpen = panelOpen && overlay && !workless && !settingsShown;
  const appsCovered = settingsShown || (onePane && view !== "detail");
  const appChatOver = appChat && layout !== "split" && layout !== "docked" && !settingsShown;
  // The same once a file gives the whole window back: over all of it, the pane measures as docked.
  const drawerBack = drawerOpen || (panelOpen && workWide && drawerAfter);
  // Settings takes the keyboard from the chat it covers as it opens: a key pressed before its own
  // control takes focus (a frame later) never reaches the hidden composer.
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (settingsShown && at instanceof HTMLElement && mainRef.current?.contains(at))
      if (!at.closest(".settings-pane")) at.blur();
  }, [settingsShown]);
  // The Work pane's width (#1370): the one this device keeps, else the default, fitted to the main
  // pane. Only docked: as a drawer, at phone width and in the whole window it has no width of its own.
  const [panelKept, setPanelKept] = useState(readPanelWidth);
  // While a file is open in a reader, the pane's reading width, kept apart from its own (#1370).
  const [readingKept, setReadingKept] = useState(readReadingWidth);
  const [readerOpen, setReaderOpen] = useState(false);
  // Settings over the shell (`inert`) keeps the keyboard, not the drawer behind.
  const drawerKeys = drawerOpen && !inert;

  // The whole exchange between two bots, in the pane's place until it is closed (#4326): what it
  // was asked for, the connection it was opened on, whether the pane was open before it, and where
  // the card's button stood in the conversation.
  const [exchange, setExchange] = useState<{
    request: ExchangeRequest;
    on: { gatewayId: string | null; target: number };
    paneWasOpen: boolean;
    top: number;
  } | null>(null);

  const setPanel = useCallback(
    (open: boolean) => {
      setExchange(null);
      if (open) {
        const active = document.activeElement as HTMLElement | null;
        openerRef.current = canFocus(active) ? active : null;
      }
      // Work is beside a chat in the main pane, not one with an app.
      if (open && appChat) setApps(null);
      setPanelHere(open);
      setPanelFolded(false);
      // Closing the pane gives the window back: it opens beside the conversation next time.
      if (!open) setWorkWide(false);
      writePreference("panel", open ? "open" : "closed");
    },
    [appChat, setApps],
  );
  const togglePanel = useCallback(() => setPanel(!panelOpen), [panelOpen, setPanel]);

  // The chosen tab belongs to the pane: kept across tasks and bots, and across opening it.
  /** Closes what the pane shows: an exchange alone where the pane was open under it. */
  const closePane = useRef(() => {});
  const [workTab, setWorkTabState] = useState<WorkTab>(() => {
    const stored = readPreference("workTab");
    // The Instructions tab is now Settings' first section (#3599).
    if (stored === "instructions") return "settings";
    return isWorkTab(stored) ? stored : "files";
  });
  // The whole window is the pane's only while it shows a handed-over file in Files.
  const wideShown = workWide && panelOpen && !workless && !settingsShown && workTab === "files";
  const setWorkTab = useCallback((next: WorkTab) => {
    setExchange(null);
    setWorkTabState(next);
    writePreference("workTab", next);
  }, []);
  // Where Back on the bot's Settings page goes: the tab its gear was pressed on, or Library when it
  // was opened from anywhere else. Kept with the pane, so closing and reopening it keeps it too.
  const [settingsBack, setSettingsBack] = useState<Exclude<WorkTab, "settings">>("files");
  const onWorkTab = useCallback(
    (next: WorkTab) => {
      if (next === "settings" && workTab !== "settings") setSettingsBack(workTab);
      setWorkTab(next);
    },
    [workTab, setWorkTab],
  );
  // "Raise budget" above the composer opens the bot's Usage page in the Settings tab.
  useEffect(
    () =>
      setUsageOpener(() => {
        setPanel(true);
        setSettingsBack("files");
        setWorkTab("settings");
      }),
    [setPanel, setWorkTab],
  );
  // "Change model" and "Change account" under a message the gateway couldn't run (#663), and Get
  // help's repairs (#1649). From a failed routine run, Routines is left (Work shows only without
  // it) and the run's bot selected, so its Settings tab is the one that opens.
  const settingsBotId = bot?.id;
  useEffect(
    () =>
      setBotSettingsOpener((botId) => {
        setRoutines(null);
        if (botId !== settingsBotId) selection.selectBot(botId);
        setPanel(true);
        setSettingsBack("files");
        setWorkTab("settings");
      }),
    // The selection's own functions change with it; the latest is the one registered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setPanel, setWorkTab, settingsBotId, selection.selectBot],
  );
  // The same for a chat with a model of its own: that chat's Details (#5230).
  const detailsKey = task?.key;
  useEffect(
    () =>
      setTaskModelOpener((botId, key) => {
        setRoutines(null);
        if (key !== detailsKey) selection.selectTask(botId, key);
        setPanel(true);
        setWorkTab("details");
      }),
    // As above: the latest of the selection's own functions is the one registered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setPanel, setWorkTab, detailsKey, selection.selectTask],
  );
  // Left before its menu opened, the request goes: it never opens on a later look at Details.
  const detailsShown = panelOpen && !paged && workTab === "details";
  useEffect(
    () => leaveTaskModelRequest(detailsShown ? (detailsKey ?? null) : null),
    [detailsShown, detailsKey],
  );
  // "Open file" on a step, the file the reader shows, and the way back after "Show in chat".
  const [fileRequest, setFileRequest] = useState<FileRequest | null>(null);
  // A file a bot handed over, opened in the pane.
  const [artifactRequest, setArtifactRequest] = useState<ArtifactRequest | null>(null);
  // Its nonce only grows, across a file open that clears the request: a mounted Files tab skips
  // a nonce it has handled, so a reused one would never open.
  const artifactNonce = useRef(0);
  const [openFilePath, setOpenFilePath] = useState<string | null>(null);
  const [backTo, setBackTo] = useState<{ path: string; step: StepRef } | null>(null);
  const [chatNote, setChatNote] = useState("");
  /**
   * Says `words` in the chat's own line, if they still hold at the next frame. The line is emptied on
   * the page first: drawn together, the same words as last time would be no change, and a screen
   * reader would say nothing.
   */
  const sayInChat = useCallback((words: string, still: () => boolean) => {
    flushSync(() => setChatNote(""));
    requestAnimationFrame(() => {
      if (still()) setChatNote(words);
    });
  }, []);
  /** Set while "Show in chat" closes the drawer: focus goes to the step, not back to the opener. */
  const keepFocus = useRef(false);
  /** "Back to <file>" while a step offers it, for ⌘[ in the conversation. */
  const backLinkRef = useRef<(() => void) | null>(null);

  const [shortcuts, setShortcuts] = useState<false | "all" | "zoom">(false);
  // The search palette (search.md): ⌘K or Ctrl+K anywhere, unless another dialog is open.
  const [palette, setPalette] = useState<"search" | "themes" | null>(null);
  const [canLeave, setCanLeave] = useState(false);
  const searchOpen = palette !== null;
  const themeEditor = useRef<ThemeEditorHandle>(null);
  const themeNotice = useActionRunner(setChatNote);
  const searchOpener = useRef<HTMLElement | null>(null);
  const openPalette = useCallback((view: "search" | "themes" = "search") => {
    const active = document.activeElement as HTMLElement | null;
    searchOpener.current = canFocus(active) ? active : null;
    setCanLeave(!leavingLoses(document));
    setPalette(view);
  }, []);
  const closePalette = useCallback((refocus: boolean) => {
    const opener = searchOpener.current;
    searchOpener.current = null;
    if (!refocus) return setPalette(null);
    // Closed within the press, and focus given back in it, once the dialog is gone: never later.
    flushSync(() => setPalette(null));
    if (canFocus(opener)) opener.focus();
    // What opened it went while it was open, as Work's controls do when Work closes.
    else if (opener) focusChat();
  }, []);
  /** A message opened from search: scrolled into view and ringed once its conversation shows. */
  const [reveal, setReveal] = useState<{
    key: string;
    messageId: string;
    said: string;
    /** The words searched for, marked in the message. */
    term: string;
    /**
     * Another bot's answer, opened from its card: earlier pages of its chat are read until one holds
     * it, and these words are shown when none does.
     */
    missing?: string;
  } | null>(null);
  /** The words typed when a result was opened: Search opens with them again over a chat, until closed. */
  const [searchTerm, setSearchTerm] = useState("");
  /** A result on another computer: the sidebar opens it there. */
  const [foundAway, setFoundAway] = useState<FoundAway | null>(null);
  /** The message last opened from search, ringed in its chat while that chat is shown. */
  const [landed, setLanded] = useState<{
    key: string;
    messageId: string;
    term: string;
    /** Its chat has been shown since: leaving it then ends the mark. */
    shown: boolean;
  } | null>(null);
  /** The chat a result was opened from and the reader's place in it, while the way back shows. */
  const [left, setLeft] = useState<{
    botId: string;
    task: Task;
    /** The task's list held it: gone from there, the chat is gone. */
    listed: boolean;
    place: ReturnPlace;
    /** The chat the result is in, and whether it has been shown: leaving it then ends the way back. */
    at: string;
    shown: boolean;
    /** Left to look at a task its draft links: the way back goes on writing it. */
    draft?: boolean;
  } | null>(null);
  // On another machine, confirmed: what "Show in chat" or a search said, and a message still to be
  // shown, go; a reveal begun on the machine before does nothing from then on, even back there.
  const stillOnMachine = useMachineChange(lastVerified, () => {
    setSearchTerm("");
    setChatNote("");
    setReveal(null);
    setLanded(null);
    setLeft(null);
  });
  // Another machine can still make a bot while this one is offline or read-only.
  const multipleHomes = !!state.botHomes;
  const makesHere = makesBots(state);
  // One its owner hasn't marked yet says so there.
  const canOpenNewBot =
    ((interactive || multipleHomes) && makesBotsSomewhere(state)) || waitsForMark(state.connection);
  const [newBot, setNewBot] = useState<{ first: boolean; setUp?: AgentsPage["open"] } | null>(null);
  const afterSubscription = useRef<{
    first: boolean;
    gateway: string | null;
    home: typeof botHomeId;
  } | null>(null);
  useEffect(() => {
    const back = afterSubscription.current;
    if (!back || settingsShown) return;
    afterSubscription.current = null;
    if (back.gateway === state.connection.gatewayId && back.home === botHomeId)
      setNewBot({ first: back.first });
  }, [settingsShown, state.connection.gatewayId, botHomeId]);
  const [firstPromptedTarget, setFirstPromptedTarget] = useState<number | null>(null);
  const focusCreatedComposer = useRef<{ botId: string; target: number } | null>(null);
  /** Counts asks for that handoff, so one for the bot already open is taken too. */
  const [composerAsks, setComposerAsks] = useState(0);
  const [firstConversation, setFirstConversation] = useState<{
    botId: string;
    target: number;
  } | null>(null);
  // New bot's first message for the bot it made (#1444): sent once, as soon as that bot's main
  // conversation is open, on the connection New bot was read on; or the line that it wasn't. Each
  // with the engine it was made on: another gateway on the same home, even one listing the same
  // bot id, never shows or sends it. The same engine back, on another port, keeps it. A first
  // request not sent yet is kept for its engine and bot (#3734): another bot never clears it.
  const [setupAsks, setSetupAsks] = useState<readonly HeldAsk[]>([]);
  // Words typed in New bot's request that no press sent: put in that conversation's message field
  // once, never sent (#3734). Each bot's own, kept for it as its engine made it, as the asks are.
  const [heldDrafts, setHeldDrafts] = useState<readonly HeldDraft[]>([]);
  // Both are only here, so a restart waits for them while their bot can still be opened. A Create
  // that waits is drawn again too (`useHeldCreates`).
  const requestHolds = requestWaits(setupAsks, heldDrafts, read);
  useEffect(() => {
    holdWords("first-request", requestHolds);
    return () => holdWords("first-request", false);
  }, [requestHolds]);
  const setupTaken = useRef<SetupAsk | null>(null);
  const setupBridge = useBridge();
  // Another home can have the same bot and task ids before the first message goes out: an ask to
  // set up ends here. A first request stays for its own engine and bot, as unsent words do (#3934).
  const stillOnSetupHome = useMachineChange(state.botHomeId ?? null, () => {
    setSetupAsks((held) => held.filter((each) => each.ask.request === true));
    setFirstConversation(null);
    setFirstPromptedTarget(null);
  });
  // An ask made in a bot's Settings: its main conversation opens, and sends it once loaded.
  useEffect(
    () =>
      setSetupAskHandler((ask) => {
        const now = setupBridge.getState();
        const on = ask.stamp?.gatewayId ?? now.connection.gatewayId;
        setSetupAsks((held) => askTaken(held, ask, madeBotOf(ask.botId, on, now)));
        selection.selectBot(ask.botId);
      }),
    // The selection's own functions change with it; the latest is the one registered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selection.selectBot],
  );
  const [refusals, setRefusals] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [openedHome, setOpenedHome] = useState(botHomeId);
  if (openedHome !== botHomeId) {
    setOpenedHome(botHomeId);
    setRefusals(new Map());
  }
  const shown = useRef<string | null>(null);
  const [heldChat, setHeldChat] = useState<{ home: typeof botHomeId; key: string } | null>(null);
  const opens = useRef({ count: 0, latest: new Map<string, number>() });
  const setRefusal = useCallback((key: string, error: string | null) => {
    setRefusals((now) => {
      if ((now.get(key) ?? null) === error) return now;
      const next = new Map(now);
      if (error === null) next.delete(key);
      else next.set(key, error);
      return next;
    });
  }, []);
  const open = useCallback(
    (key: string, preview = false): Promise<void> => {
      const asked = (opens.current.count += 1);
      opens.current.latest.set(key, asked);
      const settle = (error: string | null) => {
        if (bridge.getState().botHomeId !== botHomeId || opens.current.latest.get(key) !== asked)
          return;
        // Settled: any answer still to come is to an earlier open, and is ignored without it.
        opens.current.latest.delete(key);
        if (!preview && shown.current === key)
          setHeldChat(error === null ? { home: botHomeId, key } : null);
        setRefusal(key, error);
      };
      return send({
        type: "openSession",
        key,
        ...(preview ? { preview: true as const } : {}),
      }).then(
        () => settle(null),
        (error: unknown) => settle(error instanceof Error ? error.message : String(error)),
      );
    },
    [send, setRefusal, bridge, botHomeId],
  );
  // Known before the effect below closes the chat a result was opened from.
  const leftKey = left && left.task.key !== left.at ? left.task.key : null;
  const heldOpen = useRef<string | null>(null);
  useLayoutEffect(() => {
    heldOpen.current = leftKey;
  }, [leftKey]);
  /** Done showing a task: closed, or kept while there is room when the way back goes to it. */
  const doneWith = useCallback(
    (key: string) =>
      void send(
        heldOpen.current === key
          ? { type: "openSession", key, preview: true, spare: true }
          : { type: "closeSession", key },
      ).catch(() => {}),
    [send],
  );
  const askSetup = (key: string, { ask, bot, away }: HeldAsk, past = false) => {
    if (!stillOnSetupHome() || setupBridge.getState().botHomeId !== state.botHomeId) return;
    // Only to the bot it was made for, on its engine, as that engine made it.
    if (madeBotNow(bot, setupBridge.getState()) !== "here") return;
    // Once per ask: a second call for the same one, or one already going, sends nothing.
    if (setupTaken.current === ask || ask.state === "sending") return;
    setupTaken.current = ask;
    // An offer already answered, here or in another window, sends nothing.
    const going = askGoing(ask.request && ask.state === "unasked" ? requestAgain(ask) : ask);
    if (!going) return setSetupAsks((held) => askBecame(held, ask, null));
    const sending: SetupAsk = { ...going, state: "sending" };
    setSetupAsks((held) => askBecame(held, ask, sending));
    // A message goes only to a task this window holds open. One whose chat isn't shown is held as
    // a preview until it went, so the chat this window remembers stays.
    const holds = away === true && shown.current !== key;
    if (holds) void open(key, true);
    void sendSetup(
      going,
      key,
      gatewayStamp(state.connection),
      (command) => setupBridge.invoke(command),
      state.connection.engine,
      past,
    ).then((next) => {
      // An ask from a job's offer: the offer says when it wasn't sent, in any conversation.
      const kept = askAnswered(going, next);
      if (kept === null && going.request) {
        requestOver(going.id);
        // Nothing else of its form is left to keep, but where its chat is still to say.
        if (!requestIsLeft(going.id ?? "")) endForm(bot.on, going.form);
      }
      setSetupAsks((held) => askBecame(held, sending, kept));
      if (holds && shown.current !== key && stillOnSetupHome()) doneWith(key);
    });
  };
  // A bot made once New bot was closed (#3932): what it is to be sent is held for it as any is,
  // and nothing opens.
  useEffect(
    () =>
      madeAway.set(({ bot: made, ask, draft }) => {
        if (ask) setSetupAsks((held) => [...held, { ask, bot: made, away: true }]);
        if (draft) setHeldDrafts((held) => draftTaken(held, draft, made));
        return true;
      }),
    [],
  );
  // Its request goes once the window is connected and the bot's main conversation is listed;
  // refused, it is offered there.
  const mainOf = ({ bot: made }: HeldAsk) =>
    state.tasksByBot[made.botId]?.find((task) => task.isMain === true)?.key;
  const awayAsk = setupAsks.find(
    (each) =>
      state.connection.status === "connected" &&
      each.away === true &&
      each.ask.state === "send" &&
      madeBotNow(each.bot, state) === "here" &&
      mainOf(each) !== undefined,
  );
  useEffect(() => {
    const key = awayAsk && mainOf(awayAsk);
    if (awayAsk && key) askSetup(key, awayAsk);
    // Once per ask: the ask itself moves the state on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awayAsk]);
  // The ask the open bot's main conversation shows or sends: the one held for it as it was made,
  // on this engine. One for a bot removed, or made again under its id, is never offered.
  const heldAsk = bot ? heldAskFor(setupAsks, state, bot.id) : null;
  const setupAsk = heldAsk?.ask ?? null;
  // An offer stands only for a bot the gateway still lists, as it made it. Under a cover `state` has
  // none of them.
  const botsRead = state.discovery.botsRead;
  const allBots = allBotsListed(read);
  useEffect(() => {
    const scope = offerScope(botsRead);
    if (scope && allBots && !covered) keepSetupOffers(scope, state.bots);
  }, [botsRead, state.bots, allBots, covered]);
  // What nothing ended goes once its time is over, wherever it was typed.
  useEffect(() => void wordKeys(), []);
  // Keep the bot's drafts from the first list without it through Undo, including the time
  // between pressing Undo and the engine answering. Another computer can have the same bot id.
  const [deleting, setDeleting] = useState<DeletedBot | null>(null);
  // A later delete can replace the notice while an earlier Undo still has no answer.
  type BotUndo = {
    bot: DeletedBot;
    press: (() => void) | "waiting" | "refused";
  };
  const [undos, setUndos] = useState<BotUndo[]>([]);
  useEffect(
    () =>
      onComputerForgotten((on) => {
        setUndos((current) => current.filter(({ bot }) => bot.on !== on));
      }),
    [],
  );
  // The open chat's bot, once the person allowed it there to delete itself.
  const leaving = useRef<{ gone: DeletedBot; stamp: GatewayStamp; until: number } | null>(null);
  const mayReturn = useCallback(
    (id: string) =>
      (deleting?.on === gatewayId && deleting.id === id) ||
      (leaving.current?.gone.on === gatewayId && leaving.current.gone.id === id) ||
      undos.some(({ bot }) => bot.on === gatewayId && bot.id === id),
    [deleting, undos, gatewayId],
  );
  // What was typed for a bot deleted since goes at the first read of its engine's bots.
  const allRead = read.discovery.botsRead?.gatewayId;
  useEffect(() => {
    if (allRead && allRead === gatewayId) {
      endGone(allRead, read.bots, allBots, mayReturn);
      endRequests(allRead, read.bots);
    }
  }, [allRead, gatewayId, read.bots, allBots, mayReturn]);
  useEffect(() => {
    if (connectedNow && allRead && allRead === gatewayId) void sendKeptEntries(bridge);
  }, [connectedNow, allRead, gatewayId, read.apps, bridge]);
  const undoPress = themeNotice.notice?.action?.onSelect;
  useEffect(() => {
    if (!allBots || !gatewayId || !undos.length) return;
    const waiting = undos.filter(({ bot, press }) => {
      // The delete reply can arrive before the list without the bot. The old row
      // while Undo is offered isn't proof that the bot came back.
      if (bot.on !== gatewayId || press === undoPress) return true;
      const listed = read.bots.some((each) => each.id === bot.id);
      // A lost answer can leave a full list without the bot while its folder is coming back.
      if (!listed && press === "waiting") return true;
      finishBotDelete(gatewayId, bot.id, listed);
      return false;
    });
    if (waiting.length !== undos.length) setUndos(waiting);
  }, [undos, undoPress, gatewayId, allBots, read.bots]);
  const { botTeams: teamsRead, routines: routinesRead } = read;
  useEffect(
    () => forgetRemovedSheets(read, mayReturn),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Only as what it reads changes.
    [
      read.connection.gatewayId,
      read.connection.status,
      read.connection.saved,
      read.connection.hello,
      allBots,
      read.bots,
      read.accounts.accounts,
      read.accounts.readOn,
      teamsRead,
      routinesRead,
      mayReturn,
    ],
  );
  const offersOn = offerScope(state.connection);
  useEffect(() => {
    if (offersOn) dropTakenOffers(offersOn, state.transcripts);
  }, [offersOn, state.transcripts]);
  const {
    target: firstTarget,
    connectedAt: firstHello,
    gatewayId: firstGateway,
  } = state.connection;
  const onlyBot = state.bots[0];
  const machine = state.connection.machine;
  const onMachine = onSavedMachine(state);
  const addedMachine = onMachine ? addedInUse(state.connection) : null;
  // Continue sign-in on an empty remote machine only when no other machine has bots to show.
  const firstBotSetup =
    (!state.botHomes ||
      ((addedMachine !== null || state.connection.otherComputer?.current === true) &&
        !newBot &&
        state.botHomes.every(
          (home) => home.current || home.ended || (home.connected && home.bots.length === 0),
        ))) &&
    interactive &&
    state.connection.status === "connected" &&
    state.connection.canManage &&
    firstGateway !== null &&
    state.discovery.status === "ready" &&
    !state.discovery.partial &&
    !state.removedAppsWithoutBot &&
    !state.apps?.some((app) => app.saved) &&
    (state.bots.length === 0 ||
      (state.bots.length === 1 &&
        onlyBot?.id === "main" &&
        onlyBot.isDefault &&
        !onlyBot.ownerless &&
        (state.tasksByBot.main?.length ?? 0) === 0));
  // A reconnect keeps everything open (setup.md, Failover and failback). From the drop, which takes
  // `canManage` away, until the bots are read again after the hello, on the same target, the first
  // run reads as it did before the drop: it stays where it was, under a sheet opened from it, and
  // never opens again on top (#2416).
  const comingBack =
    state.connection.status === "reconnecting" ||
    state.connection.status === "connecting" ||
    (state.connection.status === "connected" &&
      (firstGateway === null || state.discovery.status === "loading"));
  const setsUp = state.connection.canManage && runsComputer(state.connection);
  const [lastSettled, setLastSettled] = useState({
    target: firstTarget,
    first: firstBotSetup,
    setsUp,
  });
  const holding = comingBack && lastSettled.target === firstTarget;
  if (
    !holding &&
    (lastSettled.target !== firstTarget ||
      lastSettled.first !== firstBotSetup ||
      lastSettled.setsUp !== setsUp)
  )
    setLastSettled({ target: firstTarget, first: firstBotSetup, setsUp });
  const firstRunOn = holding ? lastSettled.first : firstBotSetup;
  // The only bot went on another device: the first run is back once nothing unsent is left of the
  // open chat, and gives way again to what comes back to it later (#7507).
  const firstAgain = firstRunOn && deletedChat !== null && nothingUnsent(unsentThere.unsent);
  const firstAgainLine = firstAgain ? goneLine(deletedChat) : null;
  // On the engine, the first run of a connection that may set agents up opens on what the bots run
  // on (FirstRun): by itself, and again from the welcome's Get started, Settings or a chat's card
  // (with its agent's row open); Start goes on to New bot. A paired app's sign-ins go by code.
  const engineAgents =
    state.connection.engine && (holding ? lastSettled.setsUp : setsUp)
      ? (state.engineAgents ?? [])
      : [];
  // `first`: opened by the welcome's Get started, as the first run; `from`: Providers' Sign in.
  const [setupRefused, setSetupRefused] = useState(false);
  const [agentsPage, setAgentsPage] = useState<AgentsPage | false | null>(null);
  const engineOn = state.connection.engine
    ? `${state.connection.gatewayId}#${state.connection.target}`
    : null;
  // Setup stays with the computer it was opened on, also when that is reached at a new address, and
  // is null until a computer answers. From Providers, it closes by itself once the record shows its
  // agent turn signed in while it is open.
  const setupOn = state.connection.engine ? state.connection.gatewayId : null;
  // A chat can ask for setup before this computer has listed any programs.
  useLayoutEffect(
    () => setAgentsPageHandler((open, from) => setAgentsPage(pageOf(open, from, setupOn))),
    [setupOn],
  );
  const [signedInBacks, setSignedInBacks] = useState(0);
  const settled = settledPage(agentsPage, setupOn, engineAgents);
  if (settled !== agentsPage) setAgentsPage(settled);
  else if (signedInBack(agentsPage, engineAgents)) {
    setAgentsPage(false);
    setSignedInBacks((count) => count + 1);
  }
  const focusAfterDelete = useRef(false);
  useEffect(() => {
    if (!focusAfterDelete.current) return;
    focusAfterDelete.current = false;
    const shell = shellRef.current;
    if (!shell) return;
    [
      shell.querySelector<HTMLElement>(".composer-input"),
      ...Array.from(shell.querySelectorAll<HTMLButtonElement>(".rail-notice .button")).filter(
        (button) => button.textContent === UNDO,
      ),
      shell.querySelector<HTMLElement>(".conversation .empty-actions > button"),
      shell.querySelector<HTMLElement>(".conversation h1"),
    ]
      .find(canFocus)
      ?.focus();
  }, [deleting]);
  // The last bot gone under its delete's dialog opens no first run over the dialog or its Undo.
  const agentsPageOpen =
    interactive &&
    engineAgents.length > 0 &&
    (agentsPage === null
      ? firstRunOn && deleting === null && (deletedChat === null || firstAgain)
      : !!agentsPage);
  // The keyboard was in what this took the place of. The first run's own page lies over it.
  const firstAgainSeen = firstAgain && !agentsPageOpen;
  useEffect(() => {
    if (!firstAgainSeen) return;
    if (!document.activeElement || document.activeElement === document.body)
      document.querySelector<HTMLElement>(".conversation h1")?.focus({ preventScroll: true });
  }, [firstAgainSeen]);
  // Bring your bots over, opened from the first run or the machine's ready page, at its sources or
  // at a chosen folder's bots.
  const [bringOpen, setBringOpen] = useState<BringView | null>(null);
  // The bots chosen there, while the person is away in setup, on the engine they were chosen on.
  const [bringToggled, setBringToggled] = useState<(Toggled & { on: string | null }) | null>(null);
  // In the desktop app on this computer's own engine, the first run asks first where the bots
  // live (WhereBotsLive); on a machine set up over SSH it goes on there, by its name.
  const [hereChosen, setHereChosen] = useState(false);
  const whereFirst =
    firstRunOn &&
    (agentsPage === null || (agentsPage !== false && agentsPage.first === true)) &&
    !onMachine &&
    !hereChosen &&
    info.kind === "desktop" &&
    state.connection.scopes.includes("owner");
  // Skip for now closes the page, not a sign-in on this computer that waits: FirstRun stays, out of
  // sight, with what it started, and home shows the wait. One by code ends with its step.
  const skipped =
    interactive &&
    engineAgents.length > 0 &&
    firstRunOn &&
    agentsPage === false &&
    state.connection.scopes.includes("owner");
  const [signInSlot, setSignInSlot] = useState<HTMLElement | null>(null);
  const [signInWaits, setSignInWaits] = useState(false);
  const ranOnMachine = addedMachine?.results.keepRunning;
  const lingerCommand = (ranOnMachine as { lingerCommand?: unknown } | undefined)?.lingerCommand;
  const deletingOpen = deleting !== null;
  const latestSelection = useRef(selection);
  latestSelection.current = selection;
  const askDelete = ({ id, name, isDefault }: Omit<DeletedBot, "open" | "on">) =>
    setDeleting({
      ...{ id, name, isDefault, on: gatewayId },
      open: selection.bot?.id === id ? (selection.task?.key ?? null) : null,
    });
  /** A chat of one's own with the bot, from another person's: open, with the cursor in its composer. */
  const newChat = async ({ id }: { id: string }) => {
    const stillHere = captureChat();
    const { key } = await bridge.invoke({ type: "newTask", botId: id, label: null });
    if (!stillHere()) return;
    focusCreatedComposer.current = { botId: id, target: firstTarget };
    setComposerAsks((n) => n + 1);
    selection.selectTask(id, key);
  };
  /** Said once the bot is gone, with Undo, as a settled task is: shown while it is still gone. */
  const offerRestore = (gone: DeletedBot, name: string, stamp: GatewayStamp) => {
    const still = () => !bridge.getState().bots.some((bot) => bot.id === gone.id);
    const action = { label: UNDO, undo: true, onSelect: () => void restore() };
    const on = stamp.gatewayId === null ? {} : { on: stamp.gatewayId };
    const held = { bot: gone, press: action.onSelect };
    setUndos((current) => [...current, held]);
    const restore = async () => {
      setUndos((current) =>
        current.map((each) => (each.bot === gone ? { bot: gone, press: "waiting" } : each)),
      );
      const stillHere = captureChat();
      const outcome = await restoreDeletedBot(
        bridge.invoke,
        { botId: gone.id, name, stamp },
        () => {
          botRestored(stamp.gatewayId, gone.id);
          haptic("return");
          if (gone.open !== null && stillHere())
            latestSelection.current.selectTask(gone.id, gone.open);
        },
      );
      // After a lost reply, keep waiting for this engine to show the bot again, even if
      // another notice takes the place of the retry.
      if (outcome.kind === "refused" && (!outcome.again || outcome.answered)) {
        // For good, the client checked the engine's list before answering, even if nothing
        // changed. Else the drafts stay as long as the notice offers Undo again.
        const press = outcome.again ? action.onSelect : "refused";
        setUndos((current) =>
          current.map((each) => (each.bot === gone ? { bot: gone, press } : each)),
        );
      }
      if (outcome.kind === "refused")
        return themeNotice.tell({
          text: outcome.text,
          tone: "danger",
          ...(outcome.again && { action }),
          ...on,
          still,
        });
      if (outcome.next) themeNotice.tell({ text: outcome.next, tone: "info", ...on });
      else setChatNote(UNDO_DELETE.back(name));
    };
    themeNotice.tell({ text: UNDO_DELETE.deleted(name), tone: "info", action, ...on, still });
  };
  // Duplicate <Bot>: the bot as it was when chosen.
  const [duplicating, setDuplicating] = useState<CopySelection | null>(null);
  const [exporting, setExporting] = useState<CopySelection | null>(null);
  const [importing, setImporting] = useState(false);
  // Keep the review in place when a dialog opens Settings.
  const waitingDialogOpen =
    agentsPageOpen || bringOpen !== null || duplicating !== null || exporting !== null || importing;
  // Another device that joined as this person: its notice, and what Remove on it asks.
  const joined = useJoinedDevice(themeNotice.tell, setChatNote);
  const unsent = useLeftWords(read, bridge, deletedChat?.task.key);
  const unsentAway = useUnsent(unsent.open, bridge);
  const otherDialog =
    unsent.open !== null ||
    joined.asking ||
    shortcuts !== false ||
    searchOpen ||
    newBot !== null ||
    deletingOpen ||
    (waitingDialogOpen && !settingsShown);
  // Every dialog the shell opens itself: none opens over another, by a shortcut or by itself.
  const starters = useStarterOffer(
    state,
    otherDialog || waitingDialogOpen || inert || settingsShown,
  );
  const dialogShown = otherDialog || starters !== null;
  const shellDialogOpen = dialogShown || waitingDialogOpen;
  useEffect(() => {
    if (firstBotSetup && firstGateway !== null)
      void send({ type: "refreshAccounts" }).catch(() => {});
  }, [firstBotSetup, firstTarget, firstHello, firstGateway, send]);
  const accountRead = state.accounts.readOn;
  // On the engine, first setup opens only from the welcome's Get started.
  if (
    firstBotSetup &&
    !state.connection.engine &&
    firstGateway !== null &&
    firstPromptedTarget !== firstTarget &&
    !shellDialogOpen &&
    !inert &&
    !settingsShown &&
    !drawerOpen &&
    !paged &&
    state.accounts.status === "ready" &&
    state.accounts.modelsStatus === "ready" &&
    accountRead?.gatewayId === firstGateway &&
    accountRead.target === firstTarget &&
    accountRead.connectedAt === firstHello &&
    !firstBotModel(state.accounts, null)
  ) {
    setFirstPromptedTarget(firstTarget);
    setNewBot({ first: true });
  }
  const finishingFirstBot =
    firstPromptedTarget === firstTarget &&
    (state.accounts.creation?.status === "partial" || state.accounts.creation?.uncertain === true);
  const openNewBot = useCallback(
    (setUp: AgentsPage["open"] = null) => {
      if (firstRunOn) setFirstPromptedTarget(firstTarget);
      // First setup's Create that couldn't be confirmed waits there, whatever bots there are since.
      const waits = keptAttempt(firstGateway, true)?.told === true;
      setNewBot({ first: waits || (!multipleHomes && (firstRunOn || finishingFirstBot)), setUp });
    },
    [firstRunOn, finishingFirstBot, firstTarget, firstGateway, multipleHomes],
  );
  // From a bot's suggestion, only where this person makes bots on its own engine.
  const setUpSuggested = useCallback((suggested: SuggestedBot) => {
    openSuggested(suggested);
    setNewBot({ first: false });
  }, []);
  // A Create that failed with New bot closed is said where a refused action is, once no dialog
  // covers it (#3931), and only on its engine: New bot opens with what was typed.
  const [notMade, setNotMade] = useState<readonly NotMade[]>([]);
  useEffect(
    () =>
      createFailed.set((failed) => {
        setNotMade((said) => [...said.filter(notMadeStill), failed]);
        return true;
      }),
    [],
  );
  // A Create no dialog holds, New bot's or first setup's, finishes by itself on its own engine:
  // after both effects above, so one due as the window opens finds who takes what it leaves.
  useHeldCreates(setupBridge, state);
  const saying =
    dialogShown || inert || themeNotice.notice
      ? undefined
      : notMade.find((each) => each.on === state.connection.gatewayId && notMadeStill(each));
  useEffect(() => {
    if (saying === undefined) return;
    themeNotice.tell({
      text: saying.why,
      tone: "danger",
      action: {
        label: "New bot",
        onSelect: () => {
          openFrom(saying);
          setNewBot({ first: saying.first });
        },
      },
      on: saying.on,
      still: () => notMadeStill(saying),
    });
    setNotMade((said) => said.filter((each) => each !== saying));
    // Once each: told, it is out of the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saying]);
  // Another device marked as the person's own, said once where the app says such things, after what
  // is said above.
  const marked =
    dialogShown || inert || themeNotice.notice || saying !== undefined
      ? undefined
      : state.deviceMarked;
  const markedId = marked?.id;
  const markSaid = useRef<string>(undefined);
  useEffect(() => {
    if (marked === undefined || marked.id === markSaid.current) return;
    markSaid.current = marked.id;
    themeNotice.tell({
      text: OWN_MARK_WORDS.otherMarked(marked.name, marked.computer, marked.app),
      tone: "info",
      stays: true,
    });
    void bridge.send({ type: "dismissDeviceMarked", id: marked.id });
    // Once each, by its id: a name read again says nothing new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markedId]);
  // A press connected to another engine on that computer than the one this one knew, the same way,
  // after what is said above.
  const newEngine =
    dialogShown || inert || themeNotice.notice || saying !== undefined || marked !== undefined
      ? undefined
      : state.newEngine;
  const newEngineId = newEngine?.id;
  const engineSaid = useRef<string>(undefined);
  useEffect(() => {
    if (newEngine === undefined || newEngine.id === engineSaid.current) return;
    engineSaid.current = newEngine.id;
    themeNotice.tell({
      text: MACHINES_WORDS.newEngine(hereOf(state.connection), newEngine.name),
      tone: "info",
      stays: true,
    });
    void bridge.send({ type: "dismissNewEngine", id: newEngine.id });
    // Once each, by its id: a name read again says nothing new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newEngineId]);
  // And on a computer just added, that devices are marked there already.
  const already =
    dialogShown || inert || themeNotice.notice || marked !== undefined || newEngine !== undefined
      ? undefined
      : state.markedAlready;
  const alreadyId = already?.id;
  const alreadySaid = useRef<string>(undefined);
  useEffect(() => {
    if (already === undefined || already.id === alreadySaid.current) return;
    alreadySaid.current = already.id;
    const { gatewayId } = state.connection;
    themeNotice.tell({
      text: OWN_MARK_WORDS.already(already.count, already.computer),
      tone: "info",
      stays: true,
      action: {
        label: OWN_MARK_WORDS.seeAlready(already.count),
        onSelect: () => onOpenSettings("gateway", false, MARKED_DEVICES),
      },
      ...(gatewayId !== null && { on: gatewayId }),
    });
    void bridge.send({ type: "dismissDeviceMarked", id: already.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alreadyId]);
  // The same for the bots others deleted.
  useDeletedNotice(
    !dialogShown &&
      !inert &&
      !themeNotice.notice &&
      saying === undefined &&
      marked === undefined &&
      newEngine === undefined &&
      already === undefined,
    themeNotice.tell,
  );
  const mac = isMac();
  useEffect(() => {
    // A dialog waiting behind Settings isn't shown: search opens over Settings as ever.
    if (inert || dialogShown) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        !(mac ? event.metaKey : event.ctrlKey)
      )
        return;
      const key = event.key.toLowerCase();
      if (event.shiftKey && key === "e") {
        // The floating panel cannot take focus through a modal, such as Import theme.
        if (modalOver()) return;
        event.preventDefault();
        if (event.repeat) return;
        if (themePanel.get().open) themePanel.forward();
        else themePanel.open({ kind: "edit", theme: appearanceStore().shownTheme() });
        return;
      }
      if (event.shiftKey ? key !== "y" : key !== "k") return;
      // Adjust theme and Import theme let the chooser open and keep unfinished edits.
      const modal = modalOver();
      if (modal) {
        const editing = modal.matches("dialog.ap-adjust") || modal.querySelector(".ap-dialog");
        if (!event.shiftKey || !editing) return;
      }
      event.preventDefault();
      if (!event.repeat) openPalette(event.shiftKey ? "themes" : "search");
    };
    return listenForShortcuts(onKey);
  }, [inert, dialogShown, mac, openPalette]);
  useEffect(() => {
    // A dialog of the shell's keeps ⌘N, as it keeps ⌘K: nothing opens over it.
    if (!canOpenNewBot || inert || shellDialogOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        command(event) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "n" &&
        !modalOver()
      ) {
        event.preventDefault();
        openNewBot();
      }
    };
    return listenForShortcuts(onKey);
  }, [canOpenNewBot, inert, shellDialogOpen, openNewBot]);
  // Work doesn't show under Settings, a page or another computer's card, nor in the list of one pane.
  // An app with its chat makes way for it.
  const workShows =
    !inert &&
    !settingsShown &&
    !covered &&
    (appChat || !workless) &&
    (!onePane || view === "detail");
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const command = event.metaKey || event.ctrlKey;
      const drawerKey = drawerKeys && (event.key === "Escape" || event.key === "Tab");
      if (event.defaultPrevented || (!command && !drawerKey) || modalOver()) return;
      if (command && event.key === "/") {
        event.preventDefault();
        setShortcuts((open) => (open ? false : "all"));
      } else if (command && event.key === "\\") {
        event.preventDefault();
        if (workShows) togglePanel();
      } else if (
        command &&
        event.key === "[" &&
        backLinkRef.current &&
        !panelRef.current?.contains(document.activeElement)
      ) {
        // ⌘[ in the conversation goes back to the file while "Back to <file>" is offered.
        event.preventDefault();
        backLinkRef.current();
      } else if (event.key === "Escape" && drawerKeys && !wideShown && !deletingOpen) {
        closePane.current();
      } else if (event.key === "Tab" && drawerKeys && !deletingOpen && panelRef.current) {
        // The drawer keeps focus inside itself, between the controls Tab can reach: a disabled one
        // (a select still loading) is never its first or last stop.
        const items = tabStops(panelRef.current);
        const first = items[0];
        const last = items.at(-1);
        const active = document.activeElement;
        if (!panelRef.current.contains(active)) {
          event.preventDefault();
          first?.focus();
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    return listenForShortcuts(onKey);
  }, [workShows, togglePanel, drawerKeys, wideShown, setPanel, deletingOpen]);

  // A selected chat may be behind Settings or a dialog. Reading, the Dock and notifications
  // all go by the conversation the person can actually see.
  const modalCover = useChatCovered() || dialogShown;
  const chatCovered = modalCover || drawerOpen || wideShown;
  const paneSeen = windowShown && !settingsShown && !(onePane && view === "list");
  const paneVisible = windowShown && !inert && !settingsShown && !chatCovered;
  const showingBot = botOnScreen({
    botId: bot?.id ?? null,
    conversationVisible: !paneCovered && !conversationFailed,
    covered: !paneVisible,
    listShown: onePane && view === "list",
  });
  const conversationVisible = showingBot !== null;
  const captureChat = useChatOrigin(
    bot?.id,
    task?.key,
    conversationVisible
      ? "chat"
      : settingsShown
        ? "settings"
        : routinesOpen
          ? "routines"
          : apps
            ? "apps"
            : onePane && view === "list"
              ? "list"
              : "covered",
  );
  // A bot the person allowed to delete itself (`leaving`): gone, it has Undo here,
  // as a delete of the person's own has. `asked` is the card seen waiting there: only its own yes
  // counts, once, and never one from before. The yes stands for no other delete: it ends with a run
  // that goes on and ends, as one whose delete was refused does, and after a minute.
  const asked = useRef<string | null>(null);
  useEffect(() => {
    const { bots, connection, transcripts } = state;
    const left = leaving.current;
    if (left !== null && !bots.some((each) => each.id === left.gone.id)) {
      leaving.current = null;
      const { stamp, until } = left;
      if (connection.gatewayId === stamp.gatewayId && Date.now() < until && deleting === null)
        offerRestore(left.gone, left.gone.name, stamp);
      return;
    }
    const { bot, task } = selection;
    if (!bot || !task) return;
    const card = transcripts[task.key]?.approvals.findLast(
      ({ id, setting }) => setting === "bot-deleted" && id.includes(`:bot-deleted:${bot.id}:`),
    );
    if (card?.status === "pending") asked.current = card.id;
    else if (card?.decision === "allow-once" && card.id === asked.current) {
      asked.current = null;
      const { id, name, isDefault } = bot;
      leaving.current = {
        gone: { id, name, isDefault, open: task.key, on: connection.gatewayId },
        stamp: gatewayStamp(connection),
        until: Date.now() + 60_000,
      };
    } else if (left?.gone.open === task.key && ["done", "failed", "idle"].includes(task.status))
      leaving.current = null;
  });

  // Older hosts can keep following a hidden chat as read. Remember its last visible activity
  // for the badge, without losing an unread reply that arrived before the window hid.
  const [calling, setCalling] = useState<string | null>(null);
  const [atHide, setAtHide] = useState<HiddenTask | null>(null);
  // Only a reply unread as the window hides counts by itself. One that turns unread later is
  // measured against what was there, and stays quiet when it was heard on a call.
  // What a call says while Settings or a dialog covers the chat was heard as well.
  const heard =
    !conversationVisible &&
    task !== null &&
    (quietOnCall(task, calling) ||
      (atHide?.onCall === true && atHide.key === task.key && atHide.updatedAt === task.updatedAt));
  const hiddenTask =
    !heard && (windowShown || (task?.unread && atHide?.key !== task.key)) ? null : task;
  // Keep words exchanged on this call quiet even after hang-up.
  if (hiddenTask?.key !== atHide?.key || (atHide?.unread && !hiddenTask?.unread))
    setAtHide(hiddenTask && { key: hiddenTask.key, updatedAt: hiddenTask.updatedAt });
  else if (atHide && hiddenTask?.unread && !atHide.unread) setAtHide({ ...atHide, unread: true });
  else if (
    hiddenTask &&
    quietOnCall(hiddenTask, calling) &&
    (!atHide?.onCall || hiddenTask.updatedAt !== atHide.updatedAt)
  )
    setAtHide({ ...atHide, key: hiddenTask.key, updatedAt: hiddenTask.updatedAt, onCall: true });
  // This window's own call: its replies are heard, so they count for nothing, hidden or not.
  const badge = appBadge(state, {
    kept: selection.kept,
    seen: selection.unreadSeen,
    onScreenKey: conversationVisible ? (task?.key ?? null) : null,
    atHide,
    calling,
  });
  useEffect(() => {
    onUnreadCount?.(badge);
  }, [badge, onUnreadCount]);
  useEffect(() => () => onUnreadCount?.(0), [onUnreadCount]);

  // Keep exactly the selected task's transcript open on the host. A refused open
  // (every task slot taken, say) leaves this view without the task, and says why.
  // Only the latest open of a task decides its refusal: a late answer to an earlier
  // one says nothing about now.
  // The host can publish focus before it answers the press. Never open or mark the
  // remembered chat while the exact destination is still being verified.
  const opening = selection.openingHome === botHomeId;
  const taskKey = opening ? null : (task?.key ?? null);
  const panelShows = `${bot?.id ?? ""}\n${taskKey ?? ""}`;
  useEffect(() => {
    const wanted = focusCreatedComposer.current;
    if (
      newBot ||
      !wanted ||
      !taskKey ||
      !interactive ||
      wanted.botId !== bot?.id ||
      wanted.target !== firstTarget
    )
      return;
    // As it is drawn, never a frame later: a key pressed straight after is typed here (#531).
    const composer = mainRef.current?.querySelector<HTMLElement>(".composer-input");
    composer?.focus();
    if (composer && document.activeElement === composer) focusCreatedComposer.current = null;
  }, [newBot, taskKey, bot?.id, interactive, firstTarget, view, composerAsks]);
  // If the page starts covered, tell the host before opening the transcript. Announce a
  // visible chat only after opening it, so the host can report presence there (#5276).
  const { chatOnScreen } = bridge;
  const shownKey = conversationVisible ? taskKey : null;
  useLayoutEffect(() => {
    if (shownKey === null) chatOnScreen?.(null);
  }, [chatOnScreen, shownKey]);
  useEffect(() => {
    if (!taskKey) return;
    shown.current = taskKey;
    return () => {
      shown.current = null;
      setHeldChat(null);
      if (bridge.getState().botHomeId === botHomeId) doneWith(taskKey);
    };
  }, [taskKey, doneWith, bridge, botHomeId]);
  // The web host has no chatOnScreen. Keep following a covered chat there without reading it.
  const previewChat =
    !chatOnScreen && !!state.connection.engine && !conversationVisible && calling !== taskKey;
  useEffect(() => {
    if (taskKey) void open(taskKey, previewChat);
  }, [taskKey, previewChat, open]);
  useEffect(() => {
    if (shownKey !== null) chatOnScreen?.(shownKey);
  }, [chatOnScreen, shownKey]);
  useEffect(() => () => chatOnScreen?.(null), [chatOnScreen]);
  // File cards can read only an open task. Preview keeps the run's task open
  // without replacing the chat this window remembers.
  const runKey = routines?.run && "sessionKey" in routines.run ? routines.run.sessionKey : null;
  const previewKey = runKey !== taskKey ? runKey : null;
  useEffect(() => {
    if (!previewKey) return;
    void open(previewKey, true);
    return () => {
      if (bridge.getState().botHomeId === botHomeId) doneWith(previewKey);
    };
  }, [previewKey, open, doneWith, bridge, botHomeId]);
  // The chat a result was opened from stays open while the way back shows, so the messages read
  // there are still held on going back; it closes once the way back ends anywhere else, or when
  // another task needs its room.
  // On another machine it is not open, and nothing is sent there. Shown now, as this chat or as a
  // routine's run, it is that one's to close.
  const openLeft = useRef<{ key: string; still: () => boolean } | null>(null);
  useEffect(() => {
    const was = openLeft.current;
    if (was?.key === leftKey) return;
    const still = () => stillOnMachine() && bridge.getState().botHomeId === botHomeId;
    openLeft.current = leftKey === null ? null : { key: leftKey, still };
    if (was === null || !was.still()) return;
    // Back reuses the held history. Its read can travel with the open even on a slow connection.
    if (was.key === taskKey) {
      if (!refusals.has(taskKey)) setHeldChat({ home: botHomeId, key: taskKey });
    } else if (was.key !== previewKey) void send({ type: "closeSession", key: was.key });
  }, [leftKey, taskKey, previewKey, send, bridge, botHomeId, stillOnMachine, refusals]);
  // What the engine found to bring over, read when the first run opens, and again on each engine
  // the app connects to (a machine set up from here is another); the run itself is held here, so it
  // carries on after its sheet is closed.
  // Of several people on the engine, only its owner brings bots over.
  const brings = state.connection.ownersAlone !== true;
  const {
    found,
    again: lookAgain,
    choose: chooseHome,
  } = useFound(
    bridge,
    brings && (agentsPageOpen || bringOpen !== null),
    connectedEngine(state.connection),
  );
  // Each opening reads what is there again: a bot brought over since is no longer new.
  const openBring = useCallback(() => {
    lookAgain();
    setBringOpen({ at: "sources" });
  }, [lookAgain]);
  // Choose folder, only on this Mac's own engine: a folder picked here is a folder on this Mac. On
  // a machine set up over SSH its path is typed instead. A folder refused or without bots says so
  // under Choose folder until another one is chosen.
  const [folderNote, setFolderNote] = useState<ChosenNote | null>(null);
  const lookIn = async (path: string, picked = false) => {
    const chosen = await chooseHome(path);
    if (chosen === null) {
      const live = bridge.getState();
      if (picked && !onSavedMachine(live) && live.connection.scopes.includes("owner"))
        setFolderNote("interrupted");
      return null;
    }
    setFolderNote(typeof chosen === "string" ? chosen : null);
    return typeof chosen === "string" ? null : chosen.home;
  };
  const pickFolder = bridge.chooseFolder?.bind(bridge);
  const chooseFolder =
    pickFolder && !onMachine && state.connection.scopes.includes("owner")
      ? async () => {
          const path = await pickFolder().catch(() => null);
          return path === null ? null : lookIn(path, true);
        }
      : undefined;
  const typeFolder = onMachine && state.connection.scopes.includes("manage") ? lookIn : undefined;
  useEffect(() => setBringOverHandler(openBring), [openBring]);
  const bringOver = useBringOver(bridge, state.engineImport);
  // The first launch after the move from an OpenClaw gateway is past once the first run is skipped
  // or bots were brought over: later launches open as usual.
  const gatewaySeen = useCallback(() => {
    if (info.gatewayBefore) void bridge.gatewayWelcomeSeen?.().catch(() => {});
  }, [bridge, info.gatewayBefore]);
  const brought = bringOver.run;
  const broughtOver =
    brought !== null &&
    runEnded(brought) &&
    brought.result?.bots.some((bot) => bot.botId !== null) === true;
  useEffect(() => {
    if (broughtOver) gatewaySeen();
  }, [broughtOver, gatewaySeen]);
  // First run closed: back to Settings › Providers, or to New bot's draft, when opened from there.
  const closeAgentsPage = useCallback(
    (setUp: AgentsPage["open"]) => {
      const back = backToProviders(agentsPage);
      const toNewBot = agentsPage !== false && agentsPage?.from === "new-bot";
      setAgentsPage(false);
      gatewaySeen();
      if (back) onOpenSettings("accounts");
      else if (toNewBot) openNewBot(setUp);
    },
    [agentsPage, gatewaySeen, onOpenSettings, openNewBot],
  );
  // Opened from Providers, it closed by itself once the record showed its agent signed in: back
  // there, once for each such close.
  const shownBack = useRef(0);
  useEffect(() => {
    if (signedInBacks === shownBack.current) return;
    shownBack.current = signedInBacks;
    gatewaySeen();
    onOpenSettings("accounts");
  }, [signedInBacks, gatewaySeen, onOpenSettings]);
  // A reconnect can restore a chat whose first open lost its reply.
  useEffect(
    () =>
      bridge.onReopen?.((key, error) => {
        if (shown.current === key && !opens.current.latest.has(key)) {
          setHeldChat(error === null ? { home: botHomeId, key } : null);
          setRefusal(key, error);
        }
      }),
    [bridge, botHomeId, setRefusal],
  );

  // Opening a task reads it on the gateway too (F-022), and so do new replies while it
  // is open and leaving it. The engine makes that read only while the connection
  // already writes, never asking for access. A task marked unread here while open is
  // left unread, and so is one another device marked unread while it was open here
  // (the gateway's explicit marker), until it is opened again.
  const keptRef = useRef(selection.keptUnread);
  // The view kept of the machine reads nothing there: what it shows wasn't seen live.
  const savedView = state.connection.saved !== undefined;
  const savedRef = useRef(savedView);
  const taskUnread = task?.unread === true;
  const marker = task?.unreadMarker ?? null;
  // A read made on leaving must use the row this window saw, even if the host is ahead.
  const listedRef = useRef<Record<string, Task>>({});
  useEffect(() => {
    keptRef.current = selection.keptUnread;
    savedRef.current = savedView;
    listedRef.current = Object.fromEntries(
      Object.values(state.tasksByBot)
        .flat()
        .map((each) => [each.key, each]),
    );
  });
  // A read the gateway refused, or that failed, leaves the task unread here too, as the gateway has it.
  const forgetRead = selection.forgetReadHere;
  const readNow = useCallback(
    (key: string, unreadMarker: number | null, readThrough?: number) => {
      if (
        bridge.getState().botHomeId !== botHomeId ||
        savedRef.current ||
        bridge.getState().connection.onlyReads
      )
        return;
      void send({
        type: "markTask",
        key,
        unread: false,
        opened: true,
        ...(unreadMarker !== null && { unreadMarker }),
        ...(readThrough !== undefined && { readThrough }),
      }).catch(() => forgetRead(key));
    },
    [send, forgetRead, bridge, botHomeId],
  );
  const readTask = useCallback(
    (key: string, explicitToo: boolean) => {
      const mark = listedRef.current[key]?.unreadMarker ?? null;
      if (keptRef.current.has(key) || (!explicitToo && mark !== null)) return;
      readNow(key, mark, listedRef.current[key]?.readThrough);
    },
    [readNow],
  );
  // One effect, so opening a task makes one read however its row changes meanwhile: the
  // opening reads it once; later, a new reply while it is open reads it again; leaving does too.
  const through = task?.readThrough ?? 0;
  const { reopened, markRead } = selection;
  const readingChat =
    conversationVisible &&
    !savedView &&
    connectedNow &&
    (!state.connection.engine ||
      (heldChat?.home === botHomeId && heldChat?.key === taskKey && taskInSync(state, taskKey)));
  // Keep the initial mark while history loads, even under a dialog or after reconnecting.
  const openingMark = useRef<number | null | undefined>(undefined);
  const visitBehind = useRef<typeof opened.current>(null);
  const { hello } = state.connection;
  useEffect(() => {
    opened.current = null;
    visitBehind.current = null;
    openingMark.current = undefined;
  }, [taskKey, botHomeId, reopened, paneCovered]);
  useEffect(() => {
    // Coming back to a chat that was out of sight opens it again. Settings or a dialog over it
    // with nothing new behind them leaves the visit as it was.
    if (!conversationVisible) {
      const onlyCovered = windowShown && !paneCovered && !conversationFailed;
      visitBehind.current = onlyCovered ? (opened.current ?? visitBehind.current) : null;
      opened.current = null;
    }
    if (!connectedNow) visitBehind.current = null;
    // The preview host can reconnect to the same engine hello. Keep the mark we opened.
    if (!connectedNow && opened.current) opened.current.hello = null;
    if (
      !taskKey ||
      !connectedNow ||
      savedView ||
      !conversationVisible ||
      conversationFailedRef.current
    )
      return;
    if (openingMark.current === undefined) openingMark.current = marker;
    if (!readingChat) return;
    const before = visitBehind.current;
    visitBehind.current = null;
    if (
      before?.key === taskKey &&
      !taskUnread &&
      through <= before.through &&
      before.hello === hello
    )
      opened.current = before;
    // An intervening reply can leave the opening mark in place. A different mark stays unread.
    const last = opened.current;
    if (
      last?.key !== taskKey ||
      (taskUnread && marker === last.marker && (through > last.through || last.hello !== hello))
    ) {
      opened.current = { key: taskKey, marker: openingMark.current, through, hello };
      readTask(taskKey, marker === openingMark.current);
    } else if (taskUnread && marker === null) readTask(taskKey, false);
  }, [
    taskKey,
    taskUnread,
    marker,
    through,
    hello,
    connectedNow,
    savedView,
    readTask,
    conversationVisible,
    readingChat,
    reopened,
    windowShown,
    paneCovered,
    conversationFailed,
  ]);
  // Search can cover a chat before the next selection records the local read.
  useEffect(() => {
    if (!readingChat) return;
    if ((!interactive && taskUnread) || (task && marksUntilRead(task))) markRead();
  }, [readingChat, interactive, taskUnread, task, markRead, reopened]);
  // The engine marks a reply in the chat left for Search unread. Repeating that mark here
  // would look like a person's choice and survive Back. Only older engines need this fallback.
  const leftChat = leftKey === null ? undefined : state.transcripts[leftKey];
  const leftNews =
    leftChat?.status === "ready"
      ? [
          leftChat.items.findLast((item) => item.role === "assistant" && item.messageId)?.id,
          ...[...leftChat.approvals, ...leftChat.questions].map((each) => each.id),
        ]
      : null;
  const newsSeen = useRef<{ key: string; ids: ReadonlySet<string | undefined> } | null>(null);
  const newsNow = leftNews && JSON.stringify(leftNews);
  useEffect(() => {
    if (leftKey === null) newsSeen.current = null;
    if (leftKey === null || newsNow === null) return;
    const ids = JSON.parse(newsNow) as (string | undefined)[];
    const seen = newsSeen.current;
    newsSeen.current = { key: leftKey, ids: new Set(ids) };
    if (seen?.key !== leftKey || ids.every((id) => seen.ids.has(id))) return;
    // In a routine's run it is on the screen.
    const { connection, tasksByBot } = bridge.getState();
    if (leftKey === previewKey || !connection.canOperate || !connection.needsUnreadMark) return;
    const left = Object.values(tasksByBot)
      .flat()
      .find((each) => each.key === leftKey);
    if (!left || left.cantWrite || left.unread) return;
    void send({
      type: "markTask",
      key: leftKey,
      unread: true,
      opened: false,
      stamp: gatewayStamp(connection),
    }).catch(() => {});
  }, [leftKey, previewKey, newsNow, send, bridge]);
  const visibleRef = useRef(readingChat);
  useEffect(() => {
    visibleRef.current = readingChat;
  }, [readingChat]);
  useEffect(() => {
    if (!taskKey) return;
    return () => {
      opened.current = null;
      if (visibleRef.current) readTask(taskKey, false);
    };
  }, [taskKey, readTask]);

  // The one place that moves focus for Work. As a drawer it takes focus, unless
  // focus is already inside it. When the pane closes, focus that was inside it
  // (a drawer's, or a docked pane's that went with it) returns to the control
  // that opened it, or else to the Work toggle. Docking or undocking an open
  // pane moves nothing except off what has just become inert.
  const drawerWasOpen = useRef(false);
  const panelWasOpen = useRef(panelOpen);
  const settingsWasShown = useRef(settingsShown);
  const focusOpener = () => {
    const opener = openerRef.current;
    (canFocus(opener) ? opener : toggleRef.current)?.focus();
  };
  useEffect(() => {
    // Right after a resize the last measurement can lag a frame behind, so
    // focus is decided from the pane's width as it is now.
    const main = mainRef.current;
    const drawerNow =
      panelOpen && !settingsShown && (main ? main.clientWidth < DOCK_FROM : drawerOpen);
    const inDrawer = () => panelRef.current?.contains(document.activeElement) === true;
    if (drawerNow && settingsWasShown.current) {
      // Settings gives focus back to what opened it a frame after it closes: Close only after that.
      requestAnimationFrame(() => {
        if (!inDrawer()) closeRef.current?.focus();
      });
    } else if (drawerNow) {
      if (!inDrawer()) closeRef.current?.focus();
    } else if (!panelOpen && panelWasOpen.current && keepFocus.current) {
      keepFocus.current = false;
    } else if (!panelOpen && panelWasOpen.current) {
      const active = document.activeElement;
      if (drawerWasOpen.current || !active || active === document.body) {
        focusOpener();
      }
    }
    drawerWasOpen.current = drawerNow;
    panelWasOpen.current = panelOpen;
    settingsWasShown.current = settingsShown;
  }, [drawerOpen, panelOpen, layout, settingsShown]);

  // One pane at a time: moving between the list and a conversation hides the
  // control that was used, so focus goes to the destination. Into a
  // conversation, its heading; back to the list, the row that opened it.
  const navigatedTo = useRef<"list" | "detail" | "composer" | null>(null);
  /** Into a conversation: its heading, or its composer for a task just made (New task). */
  const openDetail = useCallback(
    (options?: { composer?: boolean }) => {
      if (onePane) navigatedTo.current = options?.composer ? "composer" : "detail";
      setRoutines(null);
      setView("detail");
    },
    [onePane, setRoutines],
  );
  const showList = useCallback(() => {
    leaveChat();
    setView("list");
  }, []);

  // Back and forward through the places opened in this window (F-625): a bot's conversation or a
  // task, an app or the library of them, never Settings. In memory only, and the gateway's: emptied
  // on another gateway.
  const historyGateway = { target: state.connection.target, gatewayId: state.connection.gatewayId };
  const [visitsHeld, setVisits] = useState(() => emptyVisits(historyGateway));
  // The place shown now is the newest, unless it is the one gone back or forward to.
  const onHere = onGateway(visitsHeld, historyGateway);
  const visits = apps
    ? visited(onHere, { app: apps.app })
    : bot && task
      ? visited(onHere, { botId: bot.id, key: task.key })
      : onHere;
  if (visits !== visitsHeld) setVisits(visits);
  const scopeHere = draftScopeOf(state.connection);
  /** Back (-1) or forward (1) to the nearest place that is still there. False when there is none. */
  const goThrough = (direction: -1 | 1): boolean => {
    const exists = (place: Place) => {
      if ("app" in place)
        return place.app === null
          ? state.connection.apps === true
          : state.apps?.some(({ id }) => id === place.app) === true;
      const { botId, key } = place;
      if (!selection.listed.some((each) => each.id === botId)) return false;
      const tasks = state.tasksByBot[botId];
      return (
        botMainConversation(botId, tasks).key === key || (tasks ?? []).some((t) => t.key === key)
      );
    };
    const next = stepped(visits, direction, exists);
    if (!next) return false;
    setVisits(next.visits);
    if ("app" in next.place) {
      openApps({ app: next.place.app, chat: false });
      return true;
    }
    const { botId, key } = next.place;
    const open = () => {
      if (botMainConversation(botId, state.tasksByBot[botId]).key === key)
        selection.selectBot(botId);
      else selection.selectTask(botId, key);
      openDetail();
    };
    const caret = takeCaret(chatOn(scopeHere, key));
    if (!caret) {
      open();
      return true;
    }
    // Within the press, never later: what is typed next goes where the person was.
    flushSync(open);
    const conversation = mainRef.current?.querySelector(".conversation") ?? null;
    resumeDraft(messageBox(mainRef.current), caret, conversation);
    return true;
  };
  const historyKeys = useRef({ go: goThrough, blocked: false });
  useLayoutEffect(() => {
    historyKeys.current = { go: goThrough, blocked: inert || shellDialogOpen };
  });
  useEffect(() => {
    const mac = isMac();
    // ⌘[ ⌘] on a Mac, Alt+Left Alt+Right elsewhere. What takes the key first keeps it: Back in
    // Files, Back to a file, the way back from "Open in <bot>".
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || historyKeys.current.blocked) return;
      const step = historyKeyStep(event, mac, holdsText(document.activeElement));
      if (step === 0 || modalOver()) return;
      // ⌘[ goes back to the file first while "Back to <file>" is offered (the handler above).
      if (
        mac &&
        step === -1 &&
        backLinkRef.current &&
        !panelRef.current?.contains(document.activeElement)
      )
        return;
      event.preventDefault();
      historyKeys.current.go(step);
    };
    // A two-finger swipe sideways on a trackpad reaches the page as horizontal wheel events.
    let swipe: Swipe | null = null;
    const onWheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const next = swipeStep(swipe, event, event.timeStamp, () =>
        scrollsSideways(target, document.body),
      );
      swipe = next.swipe;
      if (next.step !== 0 && !historyKeys.current.blocked) historyKeys.current.go(next.step);
    };
    const stopKeys = listenForShortcuts(onKey);
    window.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      stopKeys();
      window.removeEventListener("wheel", onWheel);
    };
  }, []);

  // System notifications (docs/design/notifications.md): a chosen one opens its task here, on the
  // gateway it came from, with its waiting card brought into view.
  const notifyHost = useBridge().notifications;
  const onCalling = useCallback(
    (key: string | null) => {
      setCalling(key);
      notifyHost?.calling?.(key);
    },
    [notifyHost],
  );
  const { selectTask } = selection;
  /** A link in a chat opens the task it leads to at its latest message, not where it was left. */
  const openLinked = useCallback<typeof selectTask>(
    (id, key, ...more) => {
      forgetLastRead(chatOn(scopeHere, key));
      selectTask(id, key, ...more);
    },
    [scopeHere, selectTask],
  );
  /** From a card: the task at its latest, or at the very message the card names. */
  const openFromCard = useCallback<OpenTask>(
    (id, key, answer) => {
      if (answer === "compose") {
        focusCreatedComposer.current = { botId: id, target: firstTarget };
        setComposerAsks((n) => n + 1);
      }
      if (answer === undefined || answer === "compose") {
        openLinked(id, key);
        return setReveal(null);
      }
      const at = { key, messageId: answer.messageId, term: "" };
      flushSync(() => {
        openLinked(id, key);
        setLanded({ ...at, shown: false });
        setReveal({ ...at, said: HANDED_WORDS.shown, missing: HANDED_WORDS.notThere });
      });
      // The card goes with its chat: this one takes focus in the press, as a search result's does.
      const shown = mainRef.current?.querySelector<HTMLElement>(".transcript") ?? null;
      if (canFocus(shown)) shown.focus({ preventScroll: true });
    },
    [openLinked, firstTarget],
  );
  const [, setNoticesChosen] = useState(0);
  const chatAsked = useRef<boolean | "from-larger">(false);
  const heldLink = useHeldChatLink();
  const openNotice = useRef<(target: NoticeTarget) => void>(() => {});
  useLayoutEffect(() => {
    openNotice.current = (target) => {
      const opening = noticeOpening(target, state);
      if (!opening) return;
      // Chosen while a link to what waits is still held: this is where the person goes.
      if (heldLink.link?.status === "waiting") heldLink.done(heldLink.link.id);
      // A chat link still waiting is offered instead of opening, as after a press in the window.
      choseElsewhere();
      // As a drawer Work closes, so the conversation and its card can take focus. A file in the
      // whole window goes back beside the conversation for the same reason.
      const closing = panelOpen && drawerAfter;
      if (closing) {
        keepFocus.current = true;
        setPanel(false);
      } else setWorkWide(false);
      // Search and a picture or page opened larger would cover it. A dialog stays: it may hold typed
      // words.
      setSearchTerm("");
      closePalette(false);
      const larger = document.querySelectorAll<HTMLElement>("[data-closes-larger]");
      for (const close of larger) close.click();
      if (settingsShown) onCloseSettings?.();
      // With no card to go to, the keyboard that was in one of them goes to the chat, also from what
      // opened the larger one, which gets it back as it closes.
      else if (!opening.card && larger.length > 0) chatAsked.current = "from-larger";
      else if ((closing || searchOpen) && !opening.card) chatAsked.current = true;
      if (opening.card) arriveAtCard(opening.taskKey, opening.requestId);
      forgetLastRead(chatOn(scopeHere, opening.taskKey));
      // Already open, the chat may still wait for earlier messages to go back to where it was left.
      returnTo(opening.taskKey, null);
      selection.selectTask(opening.botId, opening.taskKey, null, opening.sessionId);
      openDetail();
      // Closing Search can focus the heading before the notification gives the chat the keyboard.
      if (chatAsked.current) navigatedTo.current = null;
      // Drawn again even when the task is already the one open, so its card is reached now.
      setNoticesChosen((count) => count + 1);
    };
  });
  useEffect(() => notifyHost?.onOpen((target) => openNotice.current(target)), [notifyHost]);

  // A row of Needs you goes to the very request it names, as a chosen notification does.
  const showCard = (key: string, requestId: string): void => {
    arriveAtCard(key, requestId);
    forgetLastRead(chatOn(scopeHere, key));
    returnTo(key, null);
    setNoticesChosen((count) => count + 1);
  };

  // Show the list. Only choosing a row opens its chat.
  const showWaiting = (): boolean => {
    if (inert || shellDialogOpen || leavingLoses(document)) return false;
    const unfolds = railWidth === RAIL_PICTURES;
    const railNext = unfolds
      ? railWidthShown(
          railFoldToggled(railWidth, railKept, railBefore).kept ?? railDefault(shellWidth),
          shellWidth,
        )
      : railWidth;
    if (panelOpen && drawerBeside(railNext)) {
      keepFocus.current = true;
      setPanel(false);
    } else setWorkWide(false);
    if (settingsShown) onCloseSettings?.();
    setRoutines(null);
    if (onePane) showList();
    else if (unfolds) foldKeys.current.fold();
    return true;
  };

  // A search result, a link or a shortcut that shows a chat or Routines closes Settings, also when
  // it shows what was already under it. Focus that was in Settings goes to the chat, not the gear.
  const closeSettingsNow = useRef(onCloseSettings);
  useEffect(() => {
    closeSettingsNow.current = onCloseSettings;
  });
  const leaveSettings = () => {
    requestAnimationFrame(focusChat);
    closeSettingsNow.current?.();
  };
  // Asked by a chosen notification, once Work has closed.
  useEffect(() => {
    const asked = chatAsked.current;
    if (!asked) return;
    chatAsked.current = false;
    requestAnimationFrame(() => {
      if (asked === "from-larger") (document.activeElement as HTMLElement | null)?.blur();
      focusChat();
    });
  });

  // Entering Routines or Apps closes Work (automation.md section 1); leaving returns focus to what
  // opened it.
  const pageOpener = useRef<HTMLElement | null>(null);
  const enterPage = () => {
    if (settingsShown) leaveSettings();
    if (!paged) {
      const active = document.activeElement as HTMLElement | null;
      pageOpener.current = canFocus(active) ? active : null;
    }
    if (panelOpen) {
      keepFocus.current = true;
      setPanel(false);
    }
    setView("detail");
  };
  const openRoutines = (nav: RoutinesNav) => {
    enterPage();
    setRoutines(nav);
  };
  function openApps(nav: AppsNav) {
    enterPage();
    setRoutinesAlone(null);
    setApps(nav);
  }
  // From its card in a chat. Beside the app already, that chat stays.
  const openAppNow = useRef<(app: string) => void>(() => {});
  useLayoutEffect(() => {
    openAppNow.current = (app) => openApps({ app, chat: appChat && apps?.app === app });
  });
  const openAppHere = useCallback((app: string) => openAppNow.current(app), []);
  /** The chat about an app: with it, begun for the person to say what to change, or in its place. */
  const openAppChat = (app: AppSummary, beside: boolean) => {
    const key = appTask(app, state.tasksByBot);
    if (key) selection.selectTask(app.botId, key);
    else selection.selectBot(app.botId);
    if (!beside) return openDetail({ composer: true });
    focusCreatedComposer.current = { botId: app.botId, target: firstTarget };
    setComposerAsks((n) => n + 1);
    setApps({ app: app.id, chat: true });
  };
  const closeAppChat = () => {
    setApps(apps && { ...apps, chat: false });
    requestAnimationFrame(() =>
      mainRef.current?.querySelector<HTMLElement>('[data-testid="app-edit"]')?.focus(),
    );
  };
  // A brief's routine source opens that routine; one past those the app keeps, by its bot's list.
  // A quote's hold on a task leaves it open once the chat shows it.
  const openRoutineFromBrief = (routine: { id: string; botId: string }) => {
    const kept = state.routines.routines.some((each) => each.id === routine.id);
    openRoutines({ ...ROUTINES_HOME, bot: kept ? null : routine.botId, routine: routine.id });
  };
  const openRoutineNow = useRef(openRoutineFromBrief);
  useLayoutEffect(() => {
    openRoutineNow.current = openRoutineFromBrief;
  });
  const briefShell = useMemo<BriefShell>(
    () => ({
      openRoutine: (routine) => openRoutineNow.current(routine),
      closeTask: (key) => {
        if (shown.current !== key) doneWith(key);
      },
    }),
    [doneWith],
  );
  useEffect(() => {
    if (!routinesLinkRef) return;
    // openRoutines is redefined each render and reads only refs and setters.
    routinesLinkRef.current = (botId) => openRoutines({ ...ROUTINES_HOME, bot: botId });
    return () => {
      routinesLinkRef.current = null;
    };
  });
  useEffect(() => {
    if (!botLinkRef) return;
    // Settings' "Message <Bot>" (#1657): that bot's conversation, with the cursor in its message
    // field, as after first-run setup, once Settings is closed and the conversation is shown. Or
    // one of its tasks, with words for its message box: nothing is sent.
    botLinkRef.current = (botId, task) => {
      // As a drawer Work closes, so the chat asked for shows and takes focus. Beside it, Work stays.
      if (panelOpen && overlay) {
        keepFocus.current = true;
        setPanel(false);
      }
      setRoutines(null);
      focusCreatedComposer.current = { botId, target: firstTarget };
      setComposerAsks((n) => n + 1);
      if (task) selection.selectTask(botId, task.key);
      else selection.selectBot(botId);
      if (task?.words && state.connection.gatewayId !== null)
        addLinkWords({
          gatewayId: state.connection.gatewayId,
          taskKey: task.key,
          text: task.words,
          // Pressed again before sending: the box holds them once.
          once: true,
        });
      if (onePane) setView("detail");
    };
    return () => {
      botLinkRef.current = null;
    };
  });
  /** Leaves Routines or Apps, named as its button in the rail is. */
  const closePage = (name: "Routines" | "Apps") => {
    setRoutines(null);
    if (onePane) setView("list");
    const opener = pageOpener.current;
    pageOpener.current = null;
    const unmoved = focusUnmoved();
    requestAnimationFrame(() => {
      if (!unmoved()) return;
      if (canFocus(opener)) return opener.focus();
      // What opened it is gone (Settings' link to a bot's routines closed with Settings): a
      // live control of the shell, the page's button in the rail first.
      const shell = shellRef.current;
      [
        shell?.querySelector<HTMLElement>(`.rail button[aria-label="${name}"]`) ?? null,
        mainRef.current?.querySelector<HTMLElement>(".conversation h1") ?? null,
        mainRef.current?.querySelector<HTMLElement>(".composer-input") ?? null,
      ]
        .find(canFocus)
        ?.focus();
    });
  };
  const closeRoutines = () => closePage("Routines");
  const backToList = useCallback(() => {
    navigatedTo.current = "list";
    leaveChat();
    setView("list");
  }, []);
  useEffect(() => {
    const target = navigatedTo.current;
    if (!target) return;
    navigatedTo.current = null;
    const composer = mainRef.current?.querySelector<HTMLElement>(".composer-input");
    if (target === "composer" && composer) {
      composer.focus();
    } else if (target === "detail" || target === "composer") {
      const conversation = mainRef.current?.querySelector(".conversation");
      const heading = conversation?.querySelector<HTMLElement>("h1");
      (heading ?? conversation?.querySelector<HTMLElement>(".back-button"))?.focus({
        preventScroll: true,
      });
    } else {
      const rail = shellRef.current?.querySelector(".rail");
      (
        rail?.querySelector<HTMLElement>('.task[aria-current="true"]') ??
        rail?.querySelector<HTMLElement>(':is(.bot, .pin)[aria-current="true"]') ??
        rail?.querySelector<HTMLElement>(".bot")
      )?.focus();
    }
    // Returning from Routines or choosing the open task in Search can leave both
    // view and taskKey unchanged.
  }, [view, taskKey, paged, botHomeId, searchOpen]);

  // One connection state drives the strip, the footer and the composer.
  const transcript = taskKey ? state.transcripts[taskKey] : undefined;
  const confirmedNext = nextConfirmations(
    confirmations,
    state.connection,
    interactive,
    taskKey,
    transcript,
  );
  if (confirmedNext !== confirmations) setConfirmations(confirmedNext);

  const chatShown = !paneCovered && !settingsShown && (!onePane || view === "detail");
  const returning = useContext(DraftReturn);
  useLayoutEffect(() => {
    returning?.show(
      read,
      task,
      !paneCovered && !settingsShown && !covered && !opening && !inert && !dialogShown,
      (id, key) => {
        selection.selectTask(id, key);
        setView("detail");
      },
      onePane && view === "list",
    );
  });
  // Said only while the chat is on screen: in Settings or on another page it waits for the way back.
  const firstAgainNote = chatShown ? firstAgainLine : null;
  useEffect(() => {
    if (firstAgainNote === null) return;
    setChatNote(firstAgainNote);
    return () => setChatNote((said) => (said === firstAgainNote ? "" : said));
  }, [firstAgainNote]);
  /** Where the reader is now, for a way back; null on a screen that is no chat. */
  const readerNow = useCallback(() => {
    const scroller = mainRef.current?.querySelector<HTMLElement>(".transcript");
    return chatShown && !agentsPageOpen && bot && task && scroller
      ? {
          botId: bot.id,
          task,
          listed: (state.tasksByBot[bot.id] ?? []).some((each) => each.key === task.key),
          place: placeIn(scroller),
        }
      : null;
  }, [chatShown, agentsPageOpen, bot, task, state.tasksByBot]);
  const openFromSearch = useCallback(
    (target: SearchTarget, term = "", pressed = true) => {
      // A setting is no list of results to go back to: the next search starts empty.
      const setting = ["setting", "bot-model", "zoom-shortcuts"].includes(target.kind);
      setSearchTerm(setting ? "" : term);
      if (target.kind === "zoom-shortcuts") {
        // Focus goes back first: the list gives it back there as it closes.
        closePalette(true);
        setShortcuts("zoom");
        return;
      }
      if (target.kind === "theme") {
        const store = appearanceStore();
        store.themeRevision();
        if (!store.catalog().some((theme) => theme.id === target.id)) return;
        if (target.id === store.shownTheme().id || themeEditor.current?.beforeSwitch() === false)
          return closePalette(true);
        // A blocked pick gives focus to the panel, even if Search opened from another control.
        if (!themePanel.allowsChoice()) return closePalette(false);
        closePalette(true);
        if (!chooseTheme(bridge, target.id)) themeNotice.show({ text: SESSION_LINE, tone: "info" });
        return;
      }
      if (target.kind === "setting") {
        closePalette(false);
        onOpenSettings(target.section, false, target.row ?? null);
        return;
      }
      if (target.kind === "bot-model") {
        closePalette(false);
        if (settingsShown) closeSettingsNow.current?.();
        choose();
        requestBotSettings(target.botId, "model");
        return;
      }
      if (target.kind === "bring-over") {
        closePalette(false);
        // As its row in Computers does: the sheet waits out of sight while Settings is shown.
        if (settingsShown) closeSettingsNow.current?.();
        openBring();
        return;
      }
      if (target.kind === "away") {
        // The sidebar goes there, as from a press on its row. Settings and Routines give way to it.
        const { homeId, botId, key } = target;
        closePalette(false);
        if (settingsShown) closeSettingsNow.current?.();
        setFoundAway({ homeId, botId, ...(key !== undefined && { key }) });
        return;
      }
      if (target.kind === "routine") {
        closePalette(false);
        // A routine past those the app keeps is found by reading its bot's routines.
        const kept = state.routines.routines.some((each) => each.id === target.id);
        openRoutines({ ...ROUTINES_HOME, bot: kept ? null : target.botId, routine: target.id });
        return;
      }
      if (target.kind === "app") {
        closePalette(false);
        openApps({ app: target.id, chat: false });
        return;
      }
      if (target.kind === "file") {
        closePalette(false);
        setRoutines(null);
        if (settingsShown) leaveSettings();
        if (target.botId !== bot?.id) selection.selectBot(target.botId);
        choose();
        setFileRequest((previous) => ({
          path: target.path,
          source: "workspace",
          step: null,
          view: null,
          nonce: (previous?.nonce ?? 0) + 1,
        }));
        setArtifactRequest(null);
        setWorkTab("files");
        setPanel(true);
        return;
      }
      if (target.kind === "message") {
        // Where the reader is, read before the chat changes. From a result whose way back still
        // shows, it stays the one from before it; from a screen that is no chat, there is none.
        const from = readerNow();
        setLeft(
          (now) =>
            from && { ...(now?.at === from.task.key ? now : from), at: target.key, shown: false },
        );
      }
      // Settings closes with no focus of its own a frame later: focus is given below, in the press.
      if (settingsShown) closeSettingsNow.current?.();
      // Even for the open task, show the chat. Keep the file beside it where it fits.
      if (drawerBack) {
        keepFocus.current = true;
        setPanel(false);
      } else setWorkWide(false);
      if (target.kind === "task" && target.latest) {
        // The reader asked for the end, even when the chat is already open partway up.
        setReveal(null);
        setLanded(null);
        setLeft(null);
        returnTo(target.key, null);
      }
      if (target.kind === "message") forgetLastRead(chatOn(scopeHere, target.key));
      if (target.kind === "bot") selection.selectBot(target.botId);
      else selection.selectTask(target.botId, target.key);
      if (target.kind === "message") {
        setLanded({
          key: target.key,
          messageId: target.messageId,
          term: term.trim(),
          shown: false,
        });
        setReveal({
          key: target.key,
          messageId: target.messageId,
          said: target.said,
          term: term.trim(),
        });
        openDetail();
        // A message skips the heading. The transcript takes focus in the press,
        // never later when a history finishes loading.
        navigatedTo.current = null;
        if (!pressed) return closePalette(false);
        flushSync(() => closePalette(false));
        const shown = mainRef.current?.querySelector<HTMLElement>(".transcript") ?? null;
        if (canFocus(shown)) shown.focus({ preventScroll: true });
        return;
      }
      openDetail();
      if (onePane) return closePalette(false);
      closePalette(true);
      // What opened Search can have gone with Settings: then the composer, or the page's heading.
      const main = mainRef.current;
      if (main && !canFocus(document.activeElement as HTMLElement | null))
        (
          main.querySelector<HTMLElement>(".composer-input") ??
          main.querySelector<HTMLElement>(".conversation h1")
        )?.focus();
    },
    // openRoutines, openApps and leaveSettings are redefined each render and read only refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      settingsShown,
      bridge,
      themeNotice.show,
      closePalette,
      onOpenSettings,
      selection,
      openDetail,
      onePane,
      drawerBack,
      setPanel,
      state.routines,
      state.tasksByBot,
      bot,
      task,
      chatShown,
      agentsPageOpen,
      setWorkTab,
      scopeHere,
      openBring,
    ],
  );
  // From a memory to the chat a bot saved it in (#6696), as Search opens a message.
  const chatOpener = useRef<ChatOpener | null>(null);
  const shownNow = JSON.stringify([
    ...[taskKey, botHomeId, settingsShown, routinesOpen],
    ...[state.connection.target, state.connection.gatewayId],
  ]);
  const shownLast = useRef(shownNow);
  const chatAskedFrom = useRef<() => boolean>(() => false);
  useLayoutEffect(() => {
    shownLast.current = shownNow;
    chatOpener.current = {
      begin: () => {
        chatAskedFrom.current = focusUnmoved();
        const newest = choose();
        return () => newest() && shownLast.current === shownNow;
      },
      open: ({ botId, key, messageId, said }) => {
        // The keyboard goes to the chat, unless it went somewhere else meanwhile.
        const follows = chatAskedFrom.current();
        if (follows) (document.activeElement as HTMLElement | null)?.blur();
        openFromSearch(
          messageId === null
            ? { kind: "task", botId, key, latest: true }
            : { kind: "message", botId, key, messageId, said },
          "",
          follows,
        );
      },
      done: briefShell.closeTask,
    };
  });
  useEffect(
    () =>
      setChatOpener({
        begin: () => chatOpener.current!.begin(),
        open: (chat) => chatOpener.current!.open(chat),
        done: (key) => chatOpener.current!.done(key),
      }),
    [],
  );
  // An answer opened from its card can be further back than its chat has loaded: the pages before are
  // read, one at a time, until one holds it. Only its id finds it, never its words.
  const unloaded =
    reveal?.missing !== undefined &&
    reveal.key === taskKey &&
    transcript?.status === "ready" &&
    itemOf(transcript, reveal.messageId) === undefined
      ? reveal
      : null;
  // What was kept of the chat from before can lack it: only what the engine has answered since counts.
  const further =
    unloaded &&
    findHistory(
      unloaded.key,
      transcript,
      state.connection.status === "connected" && transcriptInSync(state.connection, transcript),
    );
  const firstLoaded = transcript?.items[0]?.id;
  const showNotice = themeNotice.show;
  useEffect(() => {
    if (!setupRefused || (agentsPageOpen && !whereFirst)) return;
    showNotice({ text: CONNECTION_CHANGED, tone: "info" });
    setSetupRefused(false);
  }, [setupRefused, agentsPageOpen, whereFirst, showNotice]);
  useEffect(() => {
    // Offline, or not read again yet, it waits.
    if (unloaded === null || further === "unavailable") return;
    const notThere = () => {
      setReveal(null);
      setLanded(null);
      showNotice({ text: unloaded.missing!, tone: "info" });
    };
    if (further !== "searching") return notThere();
    return searchEarlier(() => bridge.send({ type: "loadEarlier", key: unloaded.key }), notThere);
  }, [unloaded, further, firstLoaded, bridge, showNotice]);
  const revealReady =
    reveal !== null &&
    unloaded === null &&
    reveal.key === taskKey &&
    transcript?.status === "ready";
  const [commandsShown] = useShowCommands();
  /** The open task's transcript as of the last render: what a reveal's frames read its items from. */
  const shownTranscript = useRef(transcript);
  useLayoutEffect(() => {
    shownTranscript.current = transcript;
  });
  /** Ends the ring and the marks on what a search hit landed on, there while its chat is shown. */
  const endFound = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!revealReady || !reveal) return;
    const still = stillOnMachine;
    let frames = 0;
    let raf = 0;
    const find = () => {
      if (!still()) return;
      // The hit's item, by its id: the message's own element, or the item's row (`foundElement`).
      const main = mainRef.current;
      const unit = main && foundElement(main, shownTranscript.current, reveal.messageId);
      const scroller = main?.querySelector(".transcript");
      if (unit && scroller) {
        // One item at a time: what an earlier result landed on in this chat keeps no ring.
        endFound.current?.();
        endFound.current = null;
        openFoldsAround(unit);
        openForWords(unit, reveal.term);
        // Kept clear of the header as it is brought into view (search.css), ringed only where the
        // ring sits on it whole.
        const ring = ringTarget(unit);
        unit.dataset.found = ring ? "ring" : "";
        if (ring) ring.dataset.foundRing = "";
        // With room above and below it: centred when it fits in the chat, else at its top, or at
        // the first of the words searched for when they are further down.
        landOn(unit, foundWords(unit, reveal.term)[0]);
      }
      if (!unit || !scroller || !onScreen(unit, scroller)) {
        if (unit) unfound(unit);
        if ((frames += 1) < 60) raf = requestAnimationFrame(find);
        else {
          // Not drawn, or never on screen: no ring, and the chat as it opened.
          setReveal(null);
          setLanded((now) => (now?.messageId === reveal.messageId ? null : now));
          if (reveal.missing !== undefined) showNotice({ text: reveal.missing, tone: "info" });
        }
        return;
      }
      setReveal(null);
      // On screen, and ringed while its chat is shown. A call's line has a ring on its words. The
      // landing only scrolls and rings: it never moves focus, which the person may have moved.
      const unmark = markWords(unit, reveal.term);
      endFound.current = () => {
        unmark();
        unfound(unit);
      };
      const bubbles = [...unit.querySelectorAll<HTMLElement>(".call-line-words")];
      for (const bubble of bubbles) {
        bubble.classList.remove("search-hit");
        void bubble.offsetWidth;
        bubble.classList.add("search-hit");
        bubble.addEventListener("animationend", () => bubble.classList.remove("search-hit"), {
          once: true,
        });
      }
      // With reduced motion the ring stays until the next scroll or key.
      const clear = (event: Event) => {
        if (event.type === "keydown" && document.documentElement.dataset.inspect) return;
        for (const bubble of bubbles) bubble.classList.remove("search-hit");
        window.removeEventListener("keydown", clear, true);
        mainRef.current?.querySelector(".transcript")?.removeEventListener("wheel", clear);
      };
      window.addEventListener("keydown", clear, true);
      mainRef.current?.querySelector(".transcript")?.addEventListener("wheel", clear);
      sayInChat(reveal.said, still);
    };
    raf = requestAnimationFrame(find);
    return () => cancelAnimationFrame(raf);
  }, [revealReady, reveal, stillOnMachine, sayInChat, showNotice]);

  // The mark stays while its chat is the one shown: another chat, Routines, Settings or the list
  // opened after it ends it, and coming back shows none.
  useEffect(() => {
    if (!landed || taskKey === null) return;
    if (landed.key === taskKey && chatShown) {
      if (!landed.shown) setLanded({ ...landed, shown: true });
    } else if (landed.shown) {
      setLanded(null);
      // An answer still being looked for no longer is: coming back opens the chat where it was left.
      setReveal(null);
    }
  }, [landed, taskKey, chatShown]);
  // The ring goes with the mark, and with an item the record no longer holds; nothing restores it.
  const ringed = landed !== null && landed.key === taskKey ? landed.messageId : null;
  const itemHeld =
    ringed === null || transcript?.status !== "ready" || itemOf(transcript, ringed) !== undefined;
  useEffect(() => {
    if (ringed !== null && itemHeld) return;
    endFound.current?.();
    endFound.current = null;
  }, [ringed, itemHeld]);

  // A newer message that says what was searched for, told under the one found (`NewerNote`). Read
  // once that one is ringed, and again as a message is kept or a reply starts or ends, never on
  // each word of a reply still arriving.
  const [mention, setMention] = useState<ReturnType<typeof newerMention>>(null);
  // An answer opened from its card was not searched for: there are no words to find again.
  const foundTerm = ringed !== null && landed?.term ? landed.term : null;
  const revealing = reveal !== null;
  const messagesKept = useMemo(
    () =>
      foundTerm === null
        ? null
        : `${(transcript?.items ?? []).reduce((sum, item) => sum + item.blocks.length + 1, 0)} ${transcript?.live?.runId ?? ""}`,
    [foundTerm, transcript?.items, transcript?.live?.runId],
  );
  useEffect(() => {
    if (ringed === null || foundTerm === null || revealing) return setMention(null);
    const frame = requestAnimationFrame(() => {
      const main = mainRef.current;
      const scroller = main?.querySelector(".transcript");
      const found = main && foundElement(main, shownTranscript.current, ringed);
      setMention(
        scroller && found
          ? newerMention(scroller, shownTranscript.current, found, foundTerm)
          : null,
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [ringed, foundTerm, revealing, messagesKept]);
  const newer = useMemo<Newer | null>(
    () =>
      mention &&
      landed && {
        at: mention.at,
        term: landed.term,
        show: () => {
          setLanded({ ...landed, messageId: mention.to });
          setReveal({
            key: landed.key,
            messageId: mention.to,
            said: NEWER_WORDS.shown,
            term: landed.term,
          });
          // The line goes with the press: the chat takes focus in it.
          const shown = mainRef.current?.querySelector<HTMLElement>(".transcript") ?? null;
          if (canFocus(shown)) shown.focus({ preventScroll: true });
        },
      },
    [mention, landed],
  );

  // The way back from a result ends once another chat is opened, or a message is sent in this one.
  useEffect(() => {
    if (!left || taskKey === null) return;
    if (left.at === taskKey) {
      if (!left.shown) setLeft({ ...left, shown: true });
    } else if (left.shown) setLeft(null);
  }, [left, taskKey]);
  useEffect(() => {
    const sent = (key: string) => setLeft((now) => (now?.at === key ? null : now));
    const stops = [onComposerSent(sent), onReadingSent(sent)];
    return () => stops.forEach((stop) => stop());
  }, []);
  const leftBot = left ? selection.listed.find((each) => each.id === left.botId) : undefined;
  const leftTasks = leftBot && state.tasksByBot[leftBot.id];
  /** The chat's name now: its bot's for the main one. Undefined once the chat is gone. */
  const leftName =
    left && leftBot
      ? botMainConversation(leftBot.id, leftTasks).key === left.task.key
        ? leftBot.name
        : (leftTasks?.find((each) => each.key === left.task.key)?.title ??
          (left.listed ? undefined : left.task.title))
      : undefined;
  const wayBack: WayBack | null =
    left && leftName !== undefined && left.at === taskKey
      ? {
          label: left.at === left.task.key ? WAY_BACK_WORDS.here : WAY_BACK_WORDS.chat(leftName),
          go: () => {
            closeOpened(mainRef.current);
            // Where it is drawn, the chat goes back to the place at once; else it opens there.
            returnTo(left.task.key, left.place);
            // Taken before the chat shows again, which ends it (#6488).
            const caret = left.draft ? takeCaret(chatOn(scopeHere, left.task.key)) : null;
            flushSync(() => {
              setLeft(null);
              setReveal(null);
              setLanded(null);
              if (left.at !== left.task.key)
                selection.selectTask(left.botId, left.task.key, left.listed ? null : left.task);
            });
            // Within the press, never later: the chat takes focus, and its unsent words stay.
            if (caret) {
              const conversation = mainRef.current?.querySelector(".conversation") ?? null;
              resumeDraft(messageBox(mainRef.current), caret, conversation);
              return;
            }
            const shown =
              mainRef.current?.querySelector<HTMLElement>(
                left.draft ? ".composer-input" : ".transcript",
              ) ?? null;
            if (canFocus(shown)) shown.focus({ preventScroll: true });
          },
        }
      : null;

  // The way between a step and its file (work-pane.md, section 10). Without commands shown the
  // chat draws no steps, so nothing offers to go to one (#3888).
  // Turning them off ends every way to a step in that same change, not in a later effect: Back to
  // the file and its ⌘[, and what was said about a step. ⌘[ then goes back in the conversation.
  useEffect(
    () =>
      useShowCommands.onChange((shown) => {
        if (shown) return;
        backLinkRef.current = null;
        setBackTo(null);
        setChatNote((said) => (said === SHOWING_STEP || said === NOT_IN_CHAT ? "" : said));
      }),
    [],
  );
  const runs = transcript?.runs;
  const queueAliases = transcript?.queueAliases;
  const calls = useMemo(
    () => (runs && queueAliases ? callSteps({ runs, queueAliases }) : null),
    [runs, queueAliases],
  );
  const showInChat = useCallback(
    (step: StepRef, from: { path: string }) => {
      const call = { id: step.stepId.replace(/^tool:/, ""), runId: step.runId };
      const still = stillOnMachine;
      const reveal = () => {
        if (!still()) return;
        const here = () => still() && shownTranscript.current?.sessionKey === taskKey;
        const found = taskKey !== null && revealStep(taskKey, call, here);
        sayInChat(found ? SHOWING_STEP : NOT_IN_CHAT, still);
        if (found) setBackTo({ path: from.path, step });
      };
      if (drawerOpen) {
        // As a drawer the pane closes so the step can be seen; it keeps its place.
        keepFocus.current = true;
        setPanel(false);
        requestAnimationFrame(() => requestAnimationFrame(reveal));
      } else reveal();
    },
    [drawerOpen, setPanel, taskKey, stillOnMachine, sayInChat],
  );
  // "Message <Bot>" on the plan's card in the pane (#1657): the message field takes focus; as a
  // drawer the pane closes first, since it covers the chat.
  const messageFromPane = useCallback(() => {
    const focus = () => mainRef.current?.querySelector<HTMLElement>(".composer-input")?.focus();
    if (drawerOpen) {
      keepFocus.current = true;
      setPanel(false);
      requestAnimationFrame(() => requestAnimationFrame(focus));
    } else focus();
  }, [drawerOpen, setPanel]);
  // "Ask about this" in the pane: as a drawer it closes, so the message field can take focus.
  useEffect(
    () =>
      onQuotes((added) => {
        if (!added || !drawerOpen) return;
        keepFocus.current = true;
        setPanel(false);
      }),
    [drawerOpen, setPanel],
  );
  // A row of the chat the pane goes to, scrolled to and filled for 1.6 s.
  const showRow = useCallback(
    (find: () => HTMLElement | null, said: string, missing: string) => {
      const fromDrawer = drawerBack;
      const still = stillOnMachine;
      const reveal = () => {
        if (!still()) return;
        const found = revealFileRow(find());
        if (!found && fromDrawer) focusOpener();
        sayInChat(found ? said : missing, still);
      };
      if (drawerBack) {
        keepFocus.current = true;
        setPanel(false);
        requestAnimationFrame(() => requestAnimationFrame(reveal));
      } else {
        setWorkWide(false);
        requestAnimationFrame(reveal);
      }
    },
    [drawerBack, setPanel, stillOnMachine, sayInChat],
  );
  // "Show in chat" on a handed-over file in the pane.
  const showArtifact = useCallback(
    (rowId: string) =>
      showRow(
        () => document.getElementById(rowId),
        "Showing the file in the chat",
        "This file isn't in the chat: it is not loaded here, or not kept.",
      ),
    [showRow],
  );
  // "Show request" on a file's change, also with Show commands off: the message itself.
  const showRequest = useCallback(
    (itemId: string) =>
      showRow(
        () => requestRow(mainRef.current, shownTranscript.current, taskKey, itemId),
        "Showing the request in the chat",
        "This request isn't in the chat: it is not loaded here, or not kept.",
      ),
    [showRow, taskKey],
  );
  const showComputer = useCallback(() => {
    const unmoved = focusUnmoved();
    setPanel(true);
    setWorkTab("computer");
    requestAnimationFrame(() => {
      if (unmoved()) document.getElementById("work-tab-computer")?.focus();
    });
  }, [setPanel, setWorkTab]);
  useEffect(() => {
    if (!watchLinkRef) return;
    watchLinkRef.current = (botId, key) => {
      selection.selectTask(botId, key);
      openDetail();
      showComputer();
    };
    return () => {
      watchLinkRef.current = null;
    };
  });
  const goBackToFile = useCallback(() => {
    choose();
    setPanel(true);
    setWorkTab("files");
  }, [setPanel, setWorkTab]);
  const backShown =
    commandsShown && backTo && !(panelOpen && workTab === "files" && openFilePath === backTo.path)
      ? backTo
      : null;
  useEffect(() => {
    backLinkRef.current = backShown ? goBackToFile : null;
  }, [backShown, goBackToFile]);
  // A thread's link opens it as its row does, from the list as the rail shows it: only the
  // tasks of the bots the sidebar lists, each with its bot's face.
  const tasksRead = state.discovery.tasksRead;
  const { listed } = selection;
  const threadLinks = useMemo<ThreadLinks>(
    () => ({
      gatewayId: (tasksRead ?? shownStamp(state.connection)).gatewayId,
      tasks: listedThreads(listed, state.tasksByBot),
      open: (botId, key, from) => {
        const look = from !== undefined;
        if (taskKey !== null && key !== taskKey) {
          // A secret answer is in its own draft alone: nothing of it is kept for the way back.
          const secret = isSecretDraft(draftHome(`${scopeHere ?? ""}|${taskKey}`));
          const box = secret ? null : (from ?? messageBox(mainRef.current));
          leaveDraft(chatOn(scopeHere, taskKey), box, look);
        }
        if (!look) {
          openLinked(botId, key);
          openDetail();
          return;
        }
        const reader = readerNow();
        flushSync(() => {
          setLeft(reader && { ...reader, at: key, shown: false, draft: true });
          openLinked(botId, key);
          openDetail();
          navigatedTo.current = null;
        });
        // The chip pressed went with its chat: the one opened takes the keyboard, to be read.
        const shown = mainRef.current?.querySelector<HTMLElement>(".transcript") ?? null;
        if (canFocus(shown)) shown.focus({ preventScroll: true });
      },
      bot: (botId) => state.bots.find((each) => each.id === botId) ?? null,
      engine: state.connection.engine === true,
    }),
    [
      tasksRead,
      state.connection,
      listed,
      state.tasksByBot,
      state.bots,
      openLinked,
      openDetail,
      readerNow,
      scopeHere,
      taskKey,
    ],
  );
  // Shown again some other way, a chat has no place to come back to from before.
  useEffect(() => {
    if (taskKey !== null) takeCaret(chatOn(scopeHere, taskKey));
  }, [scopeHere, taskKey]);
  const openExchange = useCallback(
    (request: ExchangeRequest) => {
      choose();
      const { gatewayId, target } = bridge.getState().connection;
      const paneWasOpen = panelOpen;
      const { top } = request.opener.getBoundingClientRect();
      if (!paneWasOpen) setPanel(true);
      setExchange({ request, on: { gatewayId, target }, paneWasOpen, top });
    },
    [bridge, panelOpen, setPanel],
  );
  // It belongs to the task and the machine it was opened on: with another of either, it goes and
  // the pane is as it was before it.
  const exchangeHere =
    exchange !== null &&
    exchange.request.taskKey === taskKey &&
    exchange.on.target === state.connection.target &&
    (state.connection.gatewayId ?? exchange.on.gatewayId) === exchange.on.gatewayId;
  const endExchange = useCallback(() => {
    if (exchange?.paneWasOpen === false) setPanel(false);
    else setExchange(null);
  }, [exchange, setPanel]);
  useLayoutEffect(() => {
    if (exchange === null || exchangeHere) return;
    // The task gone to takes the keyboard, not the button that went with the other.
    keepFocus.current = !exchange.paneWasOpen;
    endExchange();
  }, [exchange, exchangeHere, endExchange]);
  // Closed, the conversation and the keyboard are back where the button was pressed, once the
  // conversation has its width again.
  const closeExchange = () => {
    if (exchange === null) return;
    const { request, top } = exchange;
    endExchange();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const { opener, cardId } = request;
        // Its card folded, or its button gone, since: the card's own line takes the keyboard.
        if (!opener.checkVisibility()) {
          const line = document.getElementById(cardId)?.querySelector<HTMLElement>("summary");
          return line?.focus();
        }
        const scroller = opener.closest<HTMLElement>(".transcript");
        if (!scroller) return;
        scroller.scrollTop += opener.getBoundingClientRect().top - top;
        keepShown(opener);
        scroller.dispatchEvent(new Event("scroll"));
        opener.focus({ preventScroll: true });
      }),
    );
  };
  useLayoutEffect(() => {
    closePane.current = exchangeHere ? closeExchange : () => setPanel(false);
  });
  const workLinks = useMemo<WorkLinks>(
    () => ({
      filesOf: (call) => calls && stepFiles(calls, call),
      openFile: (path, from) => {
        choose();
        setFileRequest((previous) => ({
          path,
          source: "task",
          step: from.step,
          view: from.change ? "changes" : "source",
          nonce: (previous?.nonce ?? 0) + 1,
        }));
        // The file is the newest ask: a handed-over file asked for earlier is not opened over it
        // when the pane mounts again.
        setArtifactRequest(null);
        setWorkTab("files");
        setPanel(true);
      },
      back: backShown,
      goBack: goBackToFile,
      openArtifact: (request) => {
        choose();
        artifactNonce.current += 1;
        // Stamped with the connection live at the press: the file stays only on that one.
        const openedOn = shownStamp(bridge.getState().connection);
        setArtifactRequest({ ...request, openedOn, nonce: artifactNonce.current });
        setWorkTab("files");
        setPanel(true);
      },
      openExchange,
    }),
    [calls, backShown, goBackToFile, setPanel, setWorkTab, bridge, openExchange],
  );
  const phase = useSyncPhase(state, taskKey);
  // Connected is not caught up: until the open task has loaded again after a
  // drop, its live work is last seen. That says nothing about the connection.
  const { connected: online, current } = liveFlags(state, phase, taskKey);
  // On the engine, the wait for it: one through every try, as the window has seen it.
  const wait = useWait(state.connection);
  const startHere = useStartHere(state.connection.backgroundEngine);
  const connectionStrip = stripFor(
    state,
    phase,
    taskKey,
    state.connection.engine ? wait.stage : null,
  );
  // OpenClaw updating on this gateway, as the update engine knows it: the strip, the footer and
  // the conversation's announcement say so (#590).
  const updating = state.connection.engine ? null : updatingHere(state);
  // On the engine, runs for the open bot's machine wait: its chats say why, with nothing to press.
  const machineAway = waitingMachine(state.workMachines, bot?.worksOn);
  const strip =
    connectionStrip ??
    (machineAway && {
      tone: "off" as const,
      ...waitingLine(machineAway, bot!.name, state.connection.canManage),
      action: null,
      countdown: false,
    }) ??
    null;
  const catchingUp =
    phase === "dropped" && state.connection.status === "connected" && strip?.more === CATCHING_UP;
  // Reading again keeps every hold: closing and opening would not read while another view holds
  // the task. A view the host doesn't count as holding it (its open was refused, or a reopen
  // after a reconnect was) is told so, and opens the task instead, unless it has left the task
  // by then: its close is sent, so an open would hold the task with nothing to let it go.
  const transcriptRef = useRef(transcript);
  const reloading = useRef<{
    key: string;
    snapshot: typeof transcript;
    inFlight: boolean;
  } | null>(null);
  useEffect(() => {
    transcriptRef.current = transcript;
    const active = reloading.current;
    if (!active) return;
    if (active.key !== taskKey || (!active.inFlight && transcript !== active.snapshot))
      reloading.current = null;
  }, [taskKey, transcript]);
  const reload = useCallback(() => {
    if (!taskKey) return;
    const key = taskKey;
    const snapshot = transcriptRef.current;
    // A second Try again while one is in flight, or before the host's updated snapshot arrives,
    // is ignored: a second reloadSession for a held task can queue a second read.
    if (
      reloading.current?.key === key &&
      (reloading.current.inFlight || reloading.current.snapshot === snapshot)
    )
      return;
    const attempt = { key, snapshot, inFlight: true };
    reloading.current = attempt;
    let keepUntilSnapshot = false;
    send(reloadCommand(key, snapshot))
      .then(
        () => {
          if (snapshot !== undefined && transcriptRef.current === snapshot)
            keepUntilSnapshot = true;
        },
        (error: unknown) => {
          // The desktop's IPC puts its own words before the host's.
          if (
            shown.current === key &&
            error instanceof Error &&
            error.message.endsWith(NOT_OPEN_IN_VIEW)
          )
            // The guard stays set until this open has answered, as Try again stays shown till then.
            return open(key);
        },
      )
      .finally(() => {
        attempt.inFlight = false;
        if (
          reloading.current === attempt &&
          (!keepUntilSnapshot || transcriptRef.current !== snapshot)
        )
          reloading.current = null;
      });
  }, [taskKey, open, send]);
  // A chat that is there again, as its bot was put back or it is settled, is read again: what was
  // last read of it says that it is no more.
  const backAgain =
    transcript?.error === NO_SUCH_TASK &&
    (gone === null ? held === null && selection.tasks.includes(task!) : gone.how === "settled");
  useEffect(() => {
    if (backAgain) reload();
  }, [backAgain, reload]);

  // A handed-over file belongs to the gateway and the task it was opened from: once either
  // changes, the request is cleared, and nothing of the file is drawn under another bot.
  const artifactHere =
    artifactRequest !== null && artifactBelongs(artifactRequest, state.connection, taskKey);
  if (artifactRequest !== null && !artifactHere) setArtifactRequest(null);

  // A question sent from the reading view lands in its conversation: the file beside it, or,
  // where Work is a drawer over the conversation and nothing stands beside it, the conversation
  // alone, its composer keeping focus. The file is one press away on the message's own card.
  const onWorkWide = useCallback(
    (next: boolean, asked = false) => {
      if (asked && drawerBack) {
        keepFocus.current = true;
        setPanel(false);
        return;
      }
      setWorkWide(next);
    },
    [drawerBack, setPanel],
  );
  useEffect(() => {
    notifyHost?.showing(showingBot, shownKey);
  }, [notifyHost, showingBot, shownKey]);
  useEffect(() => () => notifyHost?.showing(null, null), [notifyHost]);
  const reading = readerOpen && workTab === "files";
  // CSS fits a kept width to the available space. A reader without one follows half
  // of the main pane as it changes. Only the separator needs the exact pixels.
  const docked = !onePane && layout === "docked";
  const panelWidth = reading ? readingKept : panelKept;
  // The edge keeps whichever width shows: the reading width while a file is open, else the pane's.
  const keepPanelWidth = (width: number | null) => {
    if (reading) {
      setReadingKept(width);
      writeReadingWidth(width);
    } else {
      setPanelKept(width);
      writePanelWidth(width);
    }
  };
  // Escape anywhere gives the window back (the reader's own Escape comes first, and stops there).
  useEffect(() => {
    if (!wideShown) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // An Escape an input method took (ending its composition), or one held down, is not a press
      // to give the window back: the composer floats over the view, and leaves those alone too.
      if (event.isComposing || event.keyCode === 229 || event.repeat) return;
      if (modalOver()) return;
      event.preventDefault();
      setWorkWide(false);
    };
    return listenForShortcuts(onKey);
  }, [wideShown]);

  // Settings' two places: the rail's, where the bots were, and the main pane's, over the chat.
  // Settings is drawn once both are there.
  const [settingsNav, setSettingsNav] = useState<HTMLElement | null>(null);
  const [settingsPane, setSettingsPane] = useState<HTMLElement | null>(null);
  // In one pane, which of the two Settings shows: its list (in the rail), or a section.
  const [settingsShows, setSettingsShows] = useState<"nav" | "section">("section");
  const settingsSlots = useMemo(
    () => ({
      nav: settingsNav,
      pane: settingsPane,
      onPane: setSettingsShows,
      openSearch: () => openPalette("search"),
    }),
    [settingsNav, settingsPane, openPalette],
  );
  // On a phone the rail disappears while reading a chat or a Settings section.
  const railHidden =
    onePane && (settingsShown ? settingsShows === "section" : !cover && view === "detail");
  const aboveComposer = railHidden && !settingsShown && !paneCovered;
  const noticeSlot = railHidden && !aboveComposer;
  const told = themeNotice.notice;
  const sayNotice =
    told &&
    (told.on === undefined || told.on === state.connection.gatewayId) &&
    told.still?.() !== false;
  const studioNotice = (
    <>
      {sayNotice && (
        <RailNoticeLine notice={told} dismiss={themeNotice.dismiss} onHold={themeNotice.hold} />
      )}
      {!sayNotice && unsent.notice && !dialogShown && !inert && (
        <RailNoticeLine notice={unsent.notice} dismiss={unsent.dismiss} />
      )}
      <StudioNotice open={() => onOpenSettings("appearance")} />
      <ThemePanelNotice />
    </>
  );
  // Beside a sidebar of pictures the chat has the room a phone's has: above its message box.
  const joinedAbove =
    aboveComposer || (railWidth === RAIL_PICTURES && !settingsShown && !paneCovered && !cover);
  /** Why a change to the computers didn't happen: in the rail, or in the pane that hides it. */
  const computerNotice = <ComputerNotice />;
  // The rail of pictures has no room for the sections' names: Settings shows it at its own width.
  const settingsWide = settingsShown && railWidth === RAIL_PICTURES;
  // A chat or Routines opened while Settings is shown (from search, a link or a shortcut) is
  // shown: Settings closes. Only a change made while it is open counts (`openedOver`).
  const behind = useRef<Behind | null>(null);
  const { gatewayId: behindGateway } = state.connection;
  const behindChat = apps
    ? `app\u0000${apps.app ?? ""}`
    : selection.bot
      ? `${selection.bot.id}\u0000${taskKey ?? ""}`
      : null;
  const listStamp = botListStamp(state.connection, state.discovery);
  const botsListed = listStamp !== null;
  const unreadSeen =
    palette === "search" &&
    canLeave &&
    windowShown &&
    !conversationFailed &&
    !paged &&
    !settingsShown &&
    !calling &&
    !opening &&
    !savedView &&
    !catchingUp &&
    state.connection.engine &&
    state.connection.scopes.includes("read") &&
    (!botHomes || botHomes.some((home) => home.current && home.connected)) &&
    discovery.status === "ready" &&
    listStamp &&
    tasksRead &&
    sameShown(listStamp, tasksRead)
      ? selection.unreadSeen
      : null;
  const { openedHere } = selection;
  useEffect(() => {
    const now = settingsShown
      ? {
          gatewayId: behindGateway,
          chat: behindChat,
          routines: routinesOpen,
          listed: botsListed,
          opened: openedHere,
        }
      : null;
    if (now && behind.current && openedOver(behind.current, now)) leaveSettings();
    else behind.current = now;
  }, [settingsShown, behindGateway, behindChat, routinesOpen, botsListed, openedHere]);

  // One of them at a time: the strip says nothing while the card asks above the same chats.
  const copied = useCopied(state);
  const copiedCard = copied && !cover && (
    <CopiedCard key={copied} shown={copied} connection={state.connection} />
  );
  const statusStrip = (strip: Strip | null) =>
    strip &&
    !copiedCard && (
      <StatusStrip
        strip={strip}
        retryAt={state.connection.retryAt}
        figure={<WaitFigure bot={bot ?? state.bots[0] ?? null} />}
        onRetry={
          strip.action === "tryAgain" || strip.action === "restart"
            ? wait.tryNow
            : () => void send({ type: "retry" })
        }
        onReload={reload}
        onOpenComputer={onOpenComputer}
        start={startHere}
      />
    );

  const content = (
    <KeptPages>
      <div
        className="shell"
        data-notice-slot={noticeSlot || undefined}
        ref={shellRef}
        data-panel={panelOpen && !workless && !settingsShown ? "open" : "closed"}
        data-view={
          settingsShown
            ? settingsShows === "nav"
              ? "list"
              : "detail"
            : cover && onePane
              ? "list"
              : view
        }
        data-wide={wideShown || undefined}
        data-covers-window={wideShown || undefined}
        // The default width is the stylesheet's, which follows the window at once; a kept or
        // dragged width is set here.
        style={
          {
            ...(railWidth === null || (railKept === null && railLive === null) || settingsWide
              ? {}
              : { [EDGE_WIDTHS.rail.kept]: `${railWidth}px` }),
            ...(!docked || (panelWidth === null && !reading)
              ? {}
              : {
                  [EDGE_WIDTHS.panel.kept]:
                    panelWidth === null ? "round(nearest, 50%, 1px)" : `${panelWidth}px`,
                }),
          } as CSSProperties
        }
        inert={inert}
      >
        <Rail
          id="bots-rail"
          openCopy={openCopy}
          pictures={railWidth === RAIL_PICTURES && !settingsWide}
          botHomes={botHomes}
          botHomeId={botHomeId}
          foundAway={foundAway}
          bots={selection.listed}
          knownBotIds={state.bots.map((bot) => bot.id)}
          tasksByBot={state.tasksByBot}
          discovery={state.discovery}
          connection={state.connection}
          catchingUp={catchingUp}
          selection={selection}
          onePane={onePane}
          onOpen={openDetail}
          onShowList={showList}
          onShowWaiting={showWaiting}
          onShowCard={showCard}
          onFold={() => foldKeys.current.fold()}
          top={railTop}
          aboveList={onePane && !settingsShown && copiedCard}
          botsPaused={state.engineCopied?.state !== undefined}
          // The engine lets a device in by its one-time code: no device waits for approval.
          unseen={!!cover}
          notice={
            <>
              {!railHidden && !joinedAbove && joined.notice}
              {!railHidden && studioNotice}
              {cover && onePane ? (
                <div className="rail-cover">{cover}</div>
              ) : (
                // Another engine's welcome puts away a notice of the one before.
                <EngineUpdatedNotice key={state.connection.gatewayId} />
              )}
              {!(cover && onePane) && (
                <>
                  <JoinNotice />
                  {!railHidden && computerNotice}
                </>
              )}
            </>
          }
          onOpenSettings={onOpenSettings}
          updating={updating}
          engineRestarting={state.engineUpdate?.phase === "restarting"}
          onNewBot={canOpenNewBot ? openNewBot : null}
          onDuplicateBot={
            makesHere
              ? (each) => setDuplicating(selectedForCopy(each, state.connection.gatewayId))
              : null
          }
          onExportBot={(each) => setExporting(selectedForCopy(each, state.connection.gatewayId))}
          onImportBot={makesHere ? () => setImporting(true) : null}
          importReason={importUnavailable(copyOffer(state.connection), state.connection)}
          duplicateReason={(each) => duplicateReason(each, state.connection, state.workMachines)}
          routines={state.routines.routines}
          showRoutineRuns={state.showOtherToolSessions === true}
          routinesOpen={routinesOpen}
          chatVisible={conversationVisible}
          // None to show, nor a place for them, until its owner marked this device.
          {...(!waitsForMark(state.connection) && {
            onOpenRoutines: () => openRoutines(ROUTINES_HOME),
          })}
          onOpenRoutineRun={(id, runAt) =>
            openRoutines({ ...ROUTINES_HOME, routine: id, run: runAt === null ? null : { runAt } })
          }
          apps={
            state.connection.apps &&
            !waitsForMark(state.connection) &&
            !cover && (
              <RailApps
                apps={state.apps ?? []}
                nav={apps}
                pictures={railWidth === RAIL_PICTURES && !settingsWide}
                onOpen={openApps}
              />
            )
          }
          appsOpen={apps !== null && !appChat}
          onOpenPalette={() => openPalette()}
          inert={drawerOpen || appChatOver || inert || searchOpen || wideShown}
          interactive={interactive}
          sidebar={state.sidebar}
          settingsSlot={settingsShown ? setSettingsNav : null}
          onCloseSettings={onCloseSettings}
        />
        {noticeSlot && (
          <div className="shell-notices">
            {joined.notice}
            {studioNotice}
            {computerNotice}
          </div>
        )}
        {/* Under the whole window the sidebar is covered and inert: so is its edge, by not being there.
            Settings shows the rail at its own width when it is only pictures: no edge then either. */}
        {railWidth !== null && !wideShown && !settingsWide && (
          <RailEdge
            width={railWidth}
            windowWidth={shellWidth}
            undocks={(next) => panelOpen && !workless && !settingsShown && drawerBeside(next)}
            shellRef={shellRef}
            controls="bots-rail"
            fold={fold}
            onLive={setRailLive}
            onChange={keepRailWidth}
          />
        )}
        <div
          className="main-pane"
          ref={mainRef}
          data-settings={settingsShown || undefined}
          data-app-chat={appChat || undefined}
        >
          {settingsShown && <div className="settings-pane" ref={setSettingsPane} />}
          <AppsPlaces
            engine={lastVerified}
            active={!!keepApps && !cover}
            over={appChatOver}
            request={appRequest}
            onRequest={setAppRequest}
            state={state}
            nav={apps}
            covered={appsCovered}
            onNav={setApps}
            onClose={() => closePage("Apps")}
            onChat={openAppChat}
            onCloseChat={closeAppChat}
            onMade={(botId, key) => {
              selection.selectTask(botId, key, mapSessionRow({ key, agentId: botId }));
              openDetail({ composer: true });
            }}
            interactive={interactive}
            narrow={onePane || layout === "narrow"}
            phone={onePane}
            openBot={bot?.id ?? null}
            strip={
              state.connection.status === "connected"
                ? null
                : statusStrip(strip?.more === SHOWING_SAVED ? { ...strip, more: null } : strip)
            }
          />
          {cover && !onePane ? (
            cover
          ) : routines ? (
            <PanelBoundary
              key={`routines:${routinesMount}`}
              back={{ label: "Close Routines", onClick: closeRoutines }}
            >
              <RoutinesView
                workLinks={workLinks}
                state={state}
                owner={lastVerified}
                nav={routines}
                onNav={routinesNav}
                onClose={() => {
                  if (routinesMountNow.current === routinesMount) closeRoutines();
                }}
                onOpenTask={(botId, key) => {
                  if (routinesMountNow.current !== routinesMount) return;
                  selection.selectTask(botId, key, mapSessionRow({ key, agentId: botId }));
                  openDetail();
                }}
                narrow={onePane || layout === "narrow"}
                phone={onePane}
                openBot={bot?.id ?? null}
                openChat={task}
                reading={{ shown: paneVisible, kept: selection.keptUnread, read: readNow }}
                onUnsaved={setRoutineUnsaved}
              />
            </PanelBoundary>
          ) : (
            <>
              {appChat && (
                <AppChatEdge
                  mainRef={mainRef}
                  shellRef={shellRef}
                  over={appChatOver}
                  onClose={closeAppChat}
                />
              )}
              {!paneCovered && deletedChat && !firstAgain && (
                <DeletedChat
                  key={`deleted:${deletedChat.gatewayId}|${deletedChat.task.key}`}
                  gone={deletedChat}
                  held={unsentThere}
                  inert={drawerOpen || inert || opening}
                  onBack={backToList}
                  onAnnounce={setChatNote}
                />
              )}
              {!paneCovered && (!deletedChat || firstAgain) && (
                <PanelBoundary
                  key={`conversation:${botHomeId ?? ""}`}
                  shows={panelShows}
                  onFailed={onConversationFailed}
                  {...(onePane ? { back: { label: "Back to tasks", onClick: backToList } } : {})}
                >
                  <OpenTaskContext.Provider value={openFromCard}>
                    <SetUpSuggested.Provider
                      value={interactive && makesHere ? setUpSuggested : null}
                    >
                      <BriefShellContext.Provider value={briefShell}>
                        <OpenAppContext.Provider value={openAppHere}>
                          <ThreadLinksContext.Provider value={threadLinks}>
                            <WorkLinksContext.Provider value={workLinks}>
                              <Conversation
                                onCalling={onCalling}
                                onSearch={(query) => {
                                  setSearchTerm(query);
                                  openPalette();
                                }}
                                aboveComposer={
                                  <>
                                    {joinedAbove && joined.notice}
                                    {aboveComposer && studioNotice}
                                    {aboveComposer && computerNotice}
                                  </>
                                }
                                confirmations={confirmations}
                                machine={lastVerified}
                                revealing={reveal !== null && reveal.key === taskKey}
                                newer={newer}
                                wayBack={wayBack}
                                task={firstAgain ? null : task}
                                bot={firstAgain ? undefined : bot}
                                taskCount={selection.tasks.length}
                                discovery={state.discovery}
                                transcript={firstAgain ? undefined : transcript}
                                openError={taskKey ? (refusals.get(taskKey) ?? null) : null}
                                panelOpen={panelOpen}
                                onTogglePanel={togglePanel}
                                onOpenPanel={() => setPanel(true)}
                                onBack={backToList}
                                beside={
                                  apps?.chat && apps.app
                                    ? { id: apps.app, close: closeAppChat, over: appChatOver }
                                    : undefined
                                }
                                gone={gone}
                                onReload={reload}
                                onDeleteBot={askDelete}
                                onNewChat={newChat}
                                onLateFiles={themeNotice.tell}
                                strip={statusStrip(strip)}
                                asks={copiedCard || null}
                                holds={copiedHold(state)}
                                refreshNote={refreshNoteShown(state, phase, transcript)}
                                interactive={interactive}
                                connection={state.connection}
                                online={online}
                                current={current}
                                toggleRef={toggleRef}
                                inert={drawerOpen || inert || wideShown || opening}
                                restarting={engineRestart(state, wait.stage) !== null}
                                updatingWords={updating ? updatingStripWords(updating).text : null}
                                onFirstBot={
                                  !firstRunOn
                                    ? null
                                    : engineAgents.length > 0
                                      ? () => {
                                          // One waits: its bots live here, so the page opens on it.
                                          if (skipped && signInWaits) setHereChosen(true);
                                          setAgentsPage({ open: null, first: true });
                                        }
                                      : openNewBot
                                }
                                signInSlot={skipped ? setSignInSlot : undefined}
                                signInWaits={skipped && signInWaits}
                                firstConversation={
                                  firstConversation?.botId === bot?.id &&
                                  firstConversation?.target === firstTarget
                                }
                                setupAsk={
                                  setupAsk && heldAsk && task && task.isMain === true
                                    ? {
                                        state: setupAsk.state,
                                        ask: () => askSetup(task.key, heldAsk),
                                        drop: () => {
                                          requestOver(setupAsk.id);
                                          endForm(heldAsk.bot.on, setupAsk.form);
                                          setSetupAsks((held) => askBecame(held, setupAsk, null));
                                        },
                                        refused: setupAsk.refused,
                                        ...(setupAsk.week && {
                                          week: setupAsk.week,
                                          askPast: () => askSetup(task.key, heldAsk, true),
                                          over: () =>
                                            setSetupAsks((held) => {
                                              const {
                                                refused: _why,
                                                week: _limit,
                                                ...ask
                                              } = setupAsk;
                                              return askBecame(held, setupAsk, ask);
                                            }),
                                        }),
                                        ...(state.connection.engine && setupAsk.job !== undefined
                                          ? { job: setupAsk.job }
                                          : {}),
                                        ...(setupAsk.request
                                          ? { request: setupAsk.text, id: setupAsk.id }
                                          : {}),
                                      }
                                    : null
                                }
                                unsentDraft={
                                  task?.isMain ? draftHere(heldDrafts, bot?.id, state) : null
                                }
                              />
                            </WorkLinksContext.Provider>
                          </ThreadLinksContext.Provider>
                        </OpenAppContext.Provider>
                      </BriefShellContext.Provider>
                    </SetUpSuggested.Provider>
                  </OpenTaskContext.Provider>
                </PanelBoundary>
              )}
            </>
          )}
          <button
            type="button"
            className="drawer-scrim"
            aria-label="Close work panel"
            tabIndex={-1}
            onClick={() => closePane.current()}
          />
          {panelHere && !workless && (
            <PanelBoundary
              key={`work:${botHomeId ?? ""}`}
              className="work-panel"
              rootRef={panelRef}
              shows={panelShows}
              back={{ label: "Close work panel", onClick: () => setPanel(false) }}
              {...(drawerOpen ? { dialog: "Work" } : {})}
            >
              <ReadingContext.Provider value={setReaderOpen}>
                <WorkPanel
                  exchange={
                    exchangeHere && (
                      <OpenAppContext.Provider value={openAppHere}>
                        <ThreadLinksContext.Provider value={threadLinks}>
                          <ExchangePage
                            key={`${exchange.request.taskKey}\n${exchange.request.other.id}`}
                            request={exchange.request}
                            bots={state.bots}
                            closeRef={closeRef}
                            onClose={closeExchange}
                          />
                        </ThreadLinksContext.Provider>
                      </OpenAppContext.Provider>
                    )
                  }
                  bot={bot}
                  task={task}
                  transcript={transcript}
                  machine={lastVerified}
                  tab={
                    state.connection.engine &&
                    workTab === "computer" &&
                    !availableScreen(state.connection, bot) &&
                    !(
                      bot?.worksOn !== undefined &&
                      workPlace(bot, state.workMachines, state.connection)
                    )
                      ? "details"
                      : workTab
                  }
                  onTab={onWorkTab}
                  settingsBack={settingsBack}
                  online={state.connection.status === "connected"}
                  connectedAt={state.connection.connectedAt}
                  fileRequest={fileRequest}
                  artifactRequest={artifactHere ? artifactRequest : null}
                  onShowInChat={commandsShown ? showInChat : null}
                  onShowArtifact={showArtifact}
                  onShowRequest={showRequest}
                  wide={wideShown}
                  onWide={onWorkWide}
                  onFilePath={setOpenFilePath}
                  connection={state.connection}
                  interactive={interactive}
                  onDeleteBot={askDelete}
                  onDuplicateBot={
                    makesHere
                      ? (each) => setDuplicating(selectedForCopy(each, state.connection.gatewayId))
                      : undefined
                  }
                  onExportBot={(each) =>
                    setExporting(selectedForCopy(each, state.connection.gatewayId))
                  }
                  onMessageBot={messageFromPane}
                  onRoutines={(botId) => openRoutines({ ...ROUTINES_HOME, bot: botId })}
                  drawer={drawerOpen}
                  edge={
                    docked &&
                    !wideShown && (
                      <PanelEdge
                        mainRef={mainRef}
                        reading={reading}
                        kept={{ panel: panelKept, reading: readingKept }}
                        shellRef={shellRef}
                        controls="work-panel"
                        onChange={keepPanelWidth}
                      />
                    )
                  }
                  onClose={() => setPanel(false)}
                  closeRef={closeRef}
                  panelRef={panelRef}
                  accounts={state.accounts}
                  bots={state.bots}
                  tasks={bot ? (state.tasksByBot[bot.id] ?? []) : []}
                  transcripts={state.transcripts}
                />
              </ReadingContext.Provider>
            </PanelBoundary>
          )}
          {/* After what shows the small picture: its full view opens over the whole window. */}
          <MacViewing
            target={macTarget(state.connection, bot, task)}
            chatSeen={paneSeen && !chatCovered}
            tabSeen={paneSeen && !modalCover}
          />
        </div>
        {shortcuts && (
          <ShortcutList
            newBot={canOpenNewBot}
            atZoom={shortcuts === "zoom"}
            onClose={() => setShortcuts(false)}
          />
        )}
        {/* Above every screen, so an edit survives moving between them. */}
        <ThemePanel onSaved={sayInAppearance} />
        {searchOpen && (
          <SearchPalette
            unreadSeen={unreadSeen}
            themesFirst={palette === "themes"}
            // Over Settings a search is for a setting, not back to what a chat was found by.
            term={palette === "search" && !settingsShown ? searchTerm : ""}
            bot={bot?.id ?? null}
            state={state}
            mac={mac}
            onOpen={openFromSearch}
            onClose={() => {
              // Closed without a result: the words go with it.
              setSearchTerm("");
              closePalette(true);
            }}
          />
        )}
        {starters && <StarterOfferDialog {...starters} />}
        {newBot && (
          <NewBot
            state={state}
            info={info}
            first={newBot.first}
            setUp={newBot.setUp ?? null}
            canSetUp={interactive && engineAgents.length > 0}
            onClose={() => setNewBot(null)}
            onSubscription={() => {
              afterSubscription.current = {
                first: newBot.first,
                gateway: state.connection.gatewayId,
                home: botHomeId,
              };
              setNewBot(null);
            }}
            // A bot made on the plan, then undone: Delete bot… as anywhere, with its confirmation.
            onDeleteBot={(each) => {
              setNewBot(null);
              askDelete(each);
            }}
            onCreated={(id, key, setup, unsent, made, look) => {
              if (newBot.first) setFirstConversation({ botId: id, target: firstTarget });
              const on = setup?.stamp?.gatewayId ?? state.connection.gatewayId;
              const madeBot = { on, botId: id, made: made ?? madeBotOf(id, on, state).made };
              const { bots: before, connection } = bridge.getState();
              if (look && !before.some((each) => each.id === id))
                setArriving({
                  ...{ on: connection.gatewayId, before },
                  bot: {
                    ...{ id, emoji: null, theme: null, model: null, isDefault: false, ...look },
                    ...(made !== undefined && { createdAt: made }),
                  },
                });
              setSetupAsks((held) => askTaken(held, setup ?? null, madeBot));
              if (unsent) setHeldDrafts((held) => draftTaken(held, unsent, madeBot));
              focusCreatedComposer.current = { botId: id, target: firstTarget };
              setNewBot(null);
              if (key) selection.selectTask(id, key);
              else selection.selectBot(id);
              openDetail({ composer: true });
            }}
          />
        )}
        {/* The first run, and Bring your bots over from it, wait out of sight and as they were
            while Settings is shown. */}
        <DialogsWait.Provider value={settingsShown}>
          {agentsPageOpen && whereFirst && (
            <WhereBotsLive
              here={state.connection.computer ?? "this computer"}
              run={machine?.run ?? null}
              before={info.gatewayBefore}
              onThisMac={() => setHereChosen(true)}
              onClose={() => {
                setAgentsPage(false);
                gatewaySeen();
              }}
            />
          )}
          {((agentsPageOpen && !whereFirst) || skipped) && (
            <FirstRun
              // What the page pressed for one computer says nothing of the next. The first run is
              // one page through Skip for now and Resume.
              key={`${state.connection.target}:${agentsPage && !agentsPage.first ? `open:${agentsPage.open}` : "first"}`}
              refusal={[setupRefused, setSetupRefused]}
              home={skipped ? { slot: signInSlot, onWaiting: setSignInWaits } : undefined}
              agents={engineAgents}
              accounts={state.accounts.accounts}
              limits={firstRunOn ? state.usage?.limits : undefined}
              setupAccounts={
                state.accounts.status === "ready" &&
                state.accounts.modelsStatus === "ready" &&
                accountRead &&
                sameShown(accountRead, state.connection)
                  ? state.accounts
                  : null
              }
              computer={state.connection.computer ?? "this computer"}
              away={!state.connection.scopes.includes("owner")}
              hello={state.connection.hello}
              stamp={gatewayStamp(state.connection)}
              fromNewBot={!!agentsPage && agentsPage.from === "new-bot"}
              first={firstRunOn}
              opened={agentsPage ? agentsPage.open : null}
              machine={
                onMachine
                  ? { lingerCommand: typeof lingerCommand === "string" ? lingerCommand : null }
                  : null
              }
              found={brings ? found : null}
              onBringOver={openBring}
              folderNote={folderNote}
              gateway={firstRunOn && info.gatewayBefore !== undefined}
              onChooseFolder={
                chooseFolder
                  ? () =>
                      void chooseFolder().then((home) => {
                        if (home !== null) setBringOpen({ at: "choose", home });
                      })
                  : typeFolder && openBring
              }
              onStart={(setUp) => {
                setAgentsPage(false);
                openNewBot(setUp);
              }}
              onClose={closeAgentsPage}
            />
          )}
          {bringOpen !== null && state.connection.engine && (
            <BringBotsOver
              found={found}
              over={bringOver}
              agents={engineAgents}
              running={state.engineImport}
              bots={state.bots}
              where={state.connection.computer ?? "this computer"}
              initial={bringOpen}
              onAgain={lookAgain}
              onChooseFolder={chooseFolder}
              onTypeFolder={typeFolder}
              folderNote={folderNote}
              toggled={bringToggled?.on === engineOn ? bringToggled : null}
              onSetUp={
                engineAgents.length > 0
                  ? (agent, toggled) => {
                      setBringToggled({ ...toggled, on: engineOn });
                      setBringOpen(null);
                      setAgentsPage(pageOf(agent, null, setupOn));
                    }
                  : undefined
              }
              onUpdates={() => {
                setBringOpen(null);
                onOpenSettings("updates");
              }}
              onOpen={(botId) => {
                setBringToggled(null);
                setBringOpen(null);
                setAgentsPage(false);
                selection.selectBot(botId);
                lookAgain();
              }}
              onClose={() => {
                setBringToggled(null);
                setBringOpen(null);
                lookAgain();
              }}
            />
          )}
        </DialogsWait.Provider>
        {bringOpen === null && (
          <BringNotice
            run={bringOver.run}
            onShow={openBring}
            onRetry={bringOver.retry}
            onClose={bringOver.clear}
            starts={bringOver}
            where={state.connection.computer ?? "this computer"}
            onCheckAgain={bringOver.checkAgain}
            onDismiss={bringOver.dismissNotice}
          />
        )}
        {unsent.open && (
          <DeletedChat
            gone={unsent.open}
            held={unsentAway}
            onBack={unsent.close}
            onAnnounce={setChatNote}
          />
        )}
        <DialogsWait.Provider value={settingsShown}>
          {exporting && (
            <ExportBot
              bot={exporting}
              accounts={state.accounts.accounts}
              version={info.version}
              on={engineMachine(state.connection)}
              onClose={() => setExporting(null)}
            />
          )}
          {importing && (
            <ImportBot
              connection={state.connection}
              accounts={state.accounts}
              onClose={(open, said) => {
                setImporting(false);
                if (open) {
                  selection.selectBot(open);
                  openDetail();
                }
                if (said) setChatNote(said);
              }}
            />
          )}
          {duplicating && (
            <DuplicateBot
              bot={duplicating}
              bots={state.bots}
              connection={state.connection}
              accounts={state.accounts.accounts}
              onClose={(open, said) => {
                setDuplicating(null);
                if (open) {
                  selection.selectBot(open);
                  openDetail();
                }
                if (said) setChatNote(said);
              }}
            />
          )}
        </DialogsWait.Provider>
        {joined.question}
        {deleting && (
          <DeleteBot
            bot={deleting}
            connection={state.connection}
            onClose={(deleted, undo) => {
              setDeleting(null);
              if (!deleted) return;
              focusAfterDelete.current = true;
              if (drawerOpen) {
                keepFocus.current = true;
                setPanel(false);
              }
              if (undo) {
                offerRestore(deleting, undo.name, undo.stamp);
                // It was the last bot: Undo stays in reach, and the chat's Get started opens it.
                setAgentsPage((page) => page ?? false);
              }
              // The rail already follows the gateway's list; the app lands on the Main Bot's latest
              // task, or the Main Bot alone when it has none. While the gateway's own bot is out of
              // view (F-562), on the first other bot the rail lists, or on it once it is the only one.
              const kept = selection.listed.filter((each) => each.id !== deleting.id);
              const main =
                kept.find((each) => each.isDefault) ??
                kept[0] ??
                state.bots.find((each) => each.isDefault);
              if (main) {
                const latest = summarize(state.tasksByBot[main.id] ?? [], {}, null).latest;
                if (latest) selection.selectTask(main.id, latest.key);
                else selection.selectBot(main.id);
              }
            }}
          />
        )}
        <p
          className="visually-hidden"
          role="status"
          aria-live="polite"
          data-testid="chat-link-announcer"
        >
          {chatNote}
        </p>
        {settingsShown && settingsNav && settingsPane && (
          <SettingsSlotsContext.Provider value={settingsSlots}>
            <CoveredBot.Provider value={bot?.id ?? null}>
              <OpenNewBot.Provider value={interactive && makesHere ? openNewBot : null}>
                <OpenUnfinished.Provider value={openCopy}>
                  <ThemeEditor.Provider value={themeEditor}>{settings}</ThemeEditor.Provider>
                </OpenUnfinished.Provider>
              </OpenNewBot.Provider>
            </CoveredBot.Provider>
          </SettingsSlotsContext.Provider>
        )}
      </div>
    </KeptPages>
  );
  return (
    <ChatOrigin.Provider value={captureChat}>
      <TellInRail.Provider value={themeNotice.tell}>{content}</TellInRail.Provider>
    </ChatOrigin.Provider>
  );
}

import {
  type ChatServiceName,
  connectionEnded,
  offersDeviceCode,
  type ConnectionError,
  type HelpSubject,
  type HostInfo,
} from "@clawtrate/core";
import {
  machineView,
  OtherComputerCover,
  OtherComputerSheetProvider,
  useHeldChatLink,
  TailscaleCheckProvider,
  WaitPressProvider,
} from "./OtherComputer.tsx";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { DraftReturn } from "./draft-return.ts";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { hereOf } from "./format.ts";
import { modalOver } from "./bots/on-top.ts";
import { BackgroundEngineCover, useBackgroundScreen } from "./BackgroundEngine.tsx";
import { DeviceMenuSheet, phoneSheetKey } from "./ThisMacPhone.tsx";
import { ConnectScreen } from "./ConnectScreen.tsx";
import { connectionsAsked } from "./chat-links.ts";
import { answerAppSetting } from "./app-settings.ts";
import { appearanceStore } from "./appearance/store.ts";
import { readPreference, writePreference } from "./preferences.ts";
import { designerSession } from "./appearance/designer/session.ts";
import { designerProgress } from "./appearance/designer/progress.ts";
import { ignoreHeldKeys } from "./held-keys.ts";
import { keepFocusOverSaves } from "./kept-focus.ts";
import { screenFor } from "./screen.ts";
import { keepsSend } from "./kept-sends.ts";
import { chatStillSending, misplacedLines, restartWaitingMessages } from "./update-restart.ts";
import { useUnsentHere } from "./unsent-here.ts";
import { Settings, type SettingsSection } from "./Settings.tsx";
import type { Machine } from "./setup/MachinesSection.tsx";
import { useDesktopUpdateSnapshot } from "./update-reading.ts";
import { Shell, type OpenBot } from "./Shell.tsx";
import type { OpenTask } from "./settings/BotTeams.tsx";
import { DialogsWait, FromSettings } from "./bots/Dialog.tsx";
import { setProvidersPageHandler } from "./bots/providers-page.ts";
import { OpenOpenClawUpdates } from "./bots/UpdateOpenClaw.tsx";
import {
  AppUpdateOffered,
  ChatCovered,
  OpenSettings,
  returnFocus,
  settingsReturn,
} from "./settings-close.ts";
import type { AskedService } from "./connections/ServiceLinks.tsx";
import { GetHelp } from "./GetHelp.tsx";
import { ComputerQuestionProvider } from "./joining/ComputerQuestion.tsx";
import { JoinQuestionProvider } from "./joining/JoinQuestion.tsx";
import { HelpProvider } from "./help-context.tsx";
import { Brand, TitleBar, UpdateAnnouncer, UpdateButton, type WindowMenu } from "./TitleBar.tsx";
import { OnePaneUpdate } from "./ThisMacUpdate.tsx";
import { Restarting } from "./Restarting.tsx";
import { FeatureUpdates, type FeatureUpdateReading } from "./feature-update.tsx";
import { ArrivedQuestion, offersBackgroundDownload, shownUpdateAction } from "./Updates.tsx";
import { TrustComputer } from "./TrustComputer.tsx";
import { UnclaimedCover, useMarkCode, useUnclaimed } from "./setup/Unclaimed.tsx";
import { WhereBotsLive } from "./setup/WhereBotsLive.tsx";
import { useOpenOverWindow } from "./open-over-window.ts";
import { watchTypedWords } from "./typed-words.ts";
import { listenForShortcuts } from "./window-keys.ts";
import { useUndoShortcut } from "./undo-shortcut.ts";

/**
 * Touch sizes when the primary pointer is coarse, and reduced motion when the
 * viewer asked for it in the app (`?motion=reduce` or the stored preference).
 * Both are set on the root, beside `data-theme`.
 */
function useInputAndMotion() {
  useEffect(() => {
    const root = document.documentElement;
    const coarse = globalThis.matchMedia?.("(pointer: coarse)");
    const applyInput = () => {
      if (coarse?.matches) root.dataset.input = "touch";
      else delete root.dataset.input;
    };
    applyInput();
    coarse?.addEventListener("change", applyInput);
    const fromUrl = new URLSearchParams(globalThis.location?.search ?? "").get("motion");
    if ((fromUrl ?? readPreference("motion")) === "reduce") root.dataset.motion = "reduce";
    return () => coarse?.removeEventListener("change", applyInput);
  }, []);
}

/** The first control on the screen, for when focus has nowhere else to go. */
const FIRST_CONTROL = ".app :is(input, button, [tabindex='0']):not([disabled], [tabindex='-1'])";

/** The first of those that is shown and not behind a dialog: the title bar's are hidden on a phone. */
function firstControl(): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>(FIRST_CONTROL)].find(
    (el) => el.getClientRects().length > 0 && !el.closest("[inert]"),
  );
}

/**
 * The connection screen is for connecting and pairing. Once a gateway has
 * delivered anything, the shell stays mounted through reconnects, keeping
 * scroll position and open details, with a status strip on top.
 */
/**
 * What the shell's screens reach without a prop: OpenClaw's updates, Settings on a section, and
 * whether Settings covers the chat.
 */
function ShellContexts({
  appUpdate,
  openClaw,
  openSettings,
  updates,
  covered,
  children,
}: {
  appUpdate: boolean;
  openClaw: () => void;
  openSettings: (section?: SettingsSection, openClaw?: boolean, row?: string | null) => void;
  updates: FeatureUpdateReading;
  covered: boolean;
  children: ReactNode;
}) {
  return (
    <OpenOpenClawUpdates.Provider value={openClaw}>
      <OpenSettings.Provider value={openSettings}>
        <AppUpdateOffered.Provider value={appUpdate}>
          <FeatureUpdates.Provider value={updates}>
            <ChatCovered.Provider value={covered}>{children}</ChatCovered.Provider>
          </FeatureUpdates.Provider>
        </AppUpdateOffered.Provider>
      </OpenSettings.Provider>
    </OpenOpenClawUpdates.Provider>
  );
}

/** Opens Settings › Connections for a link that asks for it (`connectionsAsked`). */
function ConnectionsLink({
  open,
  settingsOpen,
  shown,
}: {
  open: (asked: AskedService) => void;
  settingsOpen: boolean;
  /** The service whose page is on screen. */
  shown: RefObject<ChatServiceName | null>;
}) {
  const { link, done } = useHeldChatLink();
  const { connection, discovery, serviceLinks } = useClawtrateState();
  useEffect(() => {
    if (link?.status !== "connections") return;
    const asked = connectionsAsked(
      link,
      { connection, discovery, ...(serviceLinks && { serviceLinks }) },
      { settingsOpen, shown: shown.current },
    );
    if (asked === undefined) return;
    done(link.id);
    if (asked) open(asked);
  }, [link, done, connection, discovery, serviceLinks, open, settingsOpen, shown]);
  return null;
}

export function App({
  info,
  onUnreadCount,
  onRestartWarning,
  windowMenu,
}: {
  info: HostInfo;
  onRestartWarning?: ((warning: string) => () => void) | undefined;
  /** The host's dock or taskbar badge: called with the number of waiting or unread tasks. */
  onUnreadCount?: ((count: number) => void) | undefined;
  /**
   * The host's window menu, where it shows no menu bar (Windows and Linux): the title row opens it.
   */
  windowMenu?: WindowMenu | undefined;
}) {
  const state = useClawtrateState();
  const bridge = useBridge();
  const returning = useContext(DraftReturn);
  const desktopUpdates = useMemo(
    () => returning?.withRestart(bridge.desktopUpdates) ?? bridge.desktopUpdates,
    [bridge.desktopUpdates, returning],
  );
  // Only the window going away can interrupt Studio. Remember that fact once at next launch,
  // never the question, its pictures or any subscription details.
  useEffect(() => {
    const studio = designerSession(bridge);
    const key = "studio-interrupted";
    if (readPreference(key) === "yes") {
      writePreference(key, null);
      designerProgress(studio).stopped();
    }
    const closing = (event: PageTransitionEvent) => {
      const { asking, fromChat } = studio.get();
      if (!event.persisted && asking && !fromChat) writePreference(key, "yes");
    };
    window.addEventListener("pagehide", closing);
    return () => window.removeEventListener("pagehide", closing);
  }, [bridge]);
  const updated = useDesktopUpdateSnapshot(
    desktopUpdates,
    state.connection,
    info,
    state.engineUpdate,
  );
  const [openSection, setOpenSection] = useState<SettingsSection | null>(null);
  const [atOpenClaw, setAtOpenClaw] = useState(false);
  // The row search found it by, opened at.
  const [openRow, setOpenRow] = useState<string | null>(null);
  // With Providers: the subscription whose page it opens on.
  const [openAccount, setOpenAccount] = useState<string | null>(null);
  // With Machines: the machine whose page it opens on.
  const [openMachine, setOpenMachine] = useState<Machine["kind"] | null>(null);
  // With Connections: the service whose page a link opens, or none for one that came too late.
  const [openService, setOpenService] = useState<AskedService | null>(null);
  const serviceShown = useRef<ChatServiceName | null>(null);
  const onServiceShown = useCallback((service: ChatServiceName | null) => {
    serviceShown.current = service;
  }, []);
  useInputAndMotion();
  useEffect(() => watchTypedWords(document), []);
  // On every screen, dialogs and menus included, a held key presses no button (#5578).
  useLayoutEffect(() => ignoreHeldKeys(window), []);
  // And a control that was off while it saved has the keyboard again.
  useLayoutEffect(() => keepFocusOverSaves(document), []);
  const setupPage = useOpenOverWindow(!!windowMenu);
  // Cmd/Ctrl+Z runs the Undo on offer (#3355).
  useUndoShortcut();
  // The chosen theme painted over the page, following the system where that is chosen.
  useLayoutEffect(() => appearanceStore().start(), []);
  // What a bot the person asked from here changes of what this page keeps (#3873).
  useEffect(() => bridge.onAppSetting?.((ask) => answerAppSetting(bridge, ask)), [bridge]);
  // Settings opens on either screen, with the gear, Cmd/Ctrl+, or the gateway menu: in the shell it
  // takes the rail's list and the chat's place; on the connection screen, the whole window. Each
  // time it is asked for it opens afresh, on the section asked for.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsOpened, setSettingsOpened] = useState(0);
  const settingsOpener = useRef<HTMLElement | null>(null);
  const openSettings = useCallback(
    (section?: SettingsSection, openClaw = false, row: string | null = null) => {
      if (section === "updates") returning?.leaving();
      setOpenSection(section ?? null);
      setAtOpenClaw(openClaw);
      setOpenRow(row);
      setOpenAccount(null);
      setOpenMachine(null);
      setOpenService(null);
      const active = document.activeElement as HTMLElement | null;
      // Asked for again while it is shown: it opens afresh, and Back still returns to where it was.
      setSettingsOpen((open) => {
        if (!open) settingsOpener.current = active && active !== document.body ? active : null;
        return true;
      });
      setSettingsOpened((n) => n + 1);
    },
    [returning],
  );
  const openConnections = useCallback(
    (asked: AskedService) => {
      openSettings("access");
      setOpenService(asked);
    },
    [openSettings],
  );
  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    const opener = settingsOpener.current;
    requestAnimationFrame(() => {
      // Focus that went on somewhere (a chat opened from search) stays there.
      if (document.activeElement && document.activeElement !== document.body) return;
      // What opened it, else the chat; with neither (the connection screen), the first control.
      const to =
        settingsReturn(opener, (selector) => [
          ...document.querySelectorAll<HTMLElement>(selector),
        ]) ?? firstControl();
      if (to) returnFocus(to);
    });
  }, []);
  // A chat's line about a subscription's moved folder opens Providers on that subscription.
  useEffect(
    () =>
      setProvidersPageHandler((account) => {
        openSettings("accounts");
        setOpenAccount(account);
      }),
    [openSettings],
  );
  // There as soon as the screen is: an effect after the paint would miss a key pressed before it.
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key === ",") {
        // A dialog can step aside only if it knows how to return after Settings closes.
        const modal = modalOver();
        if (modal && !modal.hasAttribute("data-waits-for-settings")) return;
        event.preventDefault();
        openSettings();
      }
    };
    return listenForShortcuts(onKey);
  }, [openSettings]);
  // A protocol mismatch stays on screen while Retry repeats the handshake, until
  // a handshake succeeds or the user chooses another gateway.
  const [mismatch, setMismatch] = useState<ConnectionError | null>(null);
  const { status, error } = state.connection;
  if (error?.code === "PROTOCOL_MISMATCH" && mismatch !== error) setMismatch(error);
  else if (
    mismatch &&
    (status === "connected" ||
      status === "idle" ||
      status === "pairing" ||
      status === "disconnected")
  ) {
    setMismatch(null);
  }
  // The other machine in use: its bots once they were read there, else its own cover, never the
  // setup steps; another version's screen is the connection screen's. Which one is never the
  // clock's: only the cover's own words are.
  const other = state.connection.otherComputer;
  const view = other?.current === true ? machineView(state, 0) : null;
  // The view kept of it is its bots too, shown at once while it answers.
  const onOther =
    view !== null && state.connection.saved && view !== "ended" && view !== "mismatch"
      ? "bots"
      : view;
  // This Mac's background bots, the app on them, while they can't be shown: their own cover, in
  // place of the connection screen too, until they answer. Once on screen, they stay.
  const backgroundRead = screenFor(state) === "shell" && !connectionEnded(state.connection);
  const background = useBackgroundScreen(state, backgroundRead, info.version);
  const backgroundCover = background === "cover";
  const screen = background
    ? "shell"
    : state.botHomes?.length
      ? "shell"
      : mismatch
        ? "connect"
        : onOther === "bots"
          ? "shell"
          : screenFor(state);
  // The other computer's bots aren't there to show: they are loading, or it let this one go. Of
  // another version: the connection screen says so instead. With the other computers' bots listed,
  // only one that let this one go has its card in the chat's place: no try brings its bots back.
  const otherScreen = backgroundCover
    ? false
    : state.botHomes?.length
      ? onOther === "ended"
      : onOther !== null && onOther !== "bots" && onOther !== "mismatch" && !mismatch;
  // The engine shows this device nothing until its owner marked it: its code, in the bots' place.
  const unclaimed = useUnclaimed(state) && screen === "shell" && !backgroundCover && !otherScreen;
  // Kept here: the page is drawn in another place at phone width, with the same code.
  const markCode = useMarkCode(state.connection, unclaimed);
  const waited = useRef(false);
  useEffect(() => {
    const over = waited.current && !unclaimed;
    waited.current = unclaimed;
    // The page went, and the keyboard with it.
    if (over && (document.activeElement ?? document.body) === document.body)
      firstControl()?.focus();
  }, [unclaimed]);
  // When one screen replaces another and takes focus with it, focus the first
  // control of the new one. Not on launch: nothing had focus to lose. The other
  // computer's cover is the shell's: focus stays through its wait.
  const drawn = screen === "shell" || otherScreen ? "shell" : "connect";
  const shown = useRef(drawn);
  useEffect(() => {
    if (shown.current === drawn) return;
    shown.current = drawn;
    if (document.activeElement && document.activeElement !== document.body) return;
    firstControl()?.focus();
  }, [drawn]);
  // One flag for the whole window: while the connection is anything but
  // connected, nothing that stands for the gateway's work moves; it is last
  // seen. A load still being tried, or one that failed, is not a lost
  // connection (#592).
  const lost = status !== "connected";
  const unsentHere = useUnsentHere();
  // Move asks about a waiting recording with other draft losses before copying and checks
  // again before quitting. Restart to Update asks about it here in the window.
  const moving = updated.snapshot && misplacedLines(updated.snapshot.install);
  const atRisk = moving ? { ...unsentHere, recording: null } : unsentHere;
  const waitingMessages = restartWaitingMessages(state, atRisk, keepsSend);
  useLayoutEffect(() => onRestartWarning?.(waitingMessages), [onRestartWarning, waitingMessages]);
  const openUpdates = useCallback(
    (row?: "update-changes") => openSettings("updates", false, row),
    [openSettings],
  );
  const railTop = useMemo(
    () => (
      <>
        <Brand reading={updated} menu={windowMenu} />
        <UpdateButton
          reading={updated}
          waitingMessages={waitingMessages}
          onOpenUpdates={openUpdates}
          round
        />
      </>
    ),
    [updated, windowMenu, waitingMessages, openUpdates],
  );
  const chatUpdate = useMemo(
    () => (
      <UpdateButton
        reading={updated}
        waitingMessages={waitingMessages}
        onOpenUpdates={openUpdates}
        round
        onlyThisMac
      />
    ),
    [updated, waitingMessages, openUpdates],
  );
  // Settings' "Message" after a bot is moved onto the person's plan opens its conversation (#1657).
  const botLink = useRef<OpenBot | null>(null);
  const openBot = useCallback((botId: string) => {
    setSettingsOpen(false);
    botLink.current?.(botId);
  }, []);
  // A bot team's chat, from its page: that task of its lead.
  const openTask = useCallback<OpenTask>((botId, key, words) => {
    setSettingsOpen(false);
    botLink.current?.(botId, { key, words });
  }, []);
  // Watch on the session that uses this Mac (#4657): its chat, with the Computer tab open.
  const watchLink = useRef<((botId: string, key: string) => void) | null>(null);
  const watch = useCallback((botId: string, key: string) => {
    setSettingsOpen(false);
    watchLink.current?.(botId, key);
  }, []);
  // A newer OpenClaw's line, in a bot's settings or near the Model menu, links here (#590).
  const openOpenClawUpdates = useCallback(() => openSettings("updates", true), [openSettings]);
  /** Settings at the page of the computer in use, another one than this. */
  const openComputer = () => {
    openSettings("gateway");
    setOpenMachine(state.connection.machine?.kept?.current === true ? "ssh" : "code");
  };
  // Get help (#1649) opens over either screen, from a failure's own button or the gateway menu.
  const [helpOpen, setHelpOpen] = useState(false);
  // A setup code's sheet can return to Add a computer. A refused sign-in opens it
  // with the saved SSH name, over the same opening of Settings, if any.
  const [addingOverSsh, setAddingOverSsh] = useState<{ over: number | null; name: string } | null>(
    null,
  );
  const settingsShown = settingsOpen ? settingsOpened : null;
  const addOverSsh = useCallback(
    (name = "") => {
      // Open under the code's sheet: the first run's own waits closed while Settings is shown.
      const under = document.querySelector(
        '[data-testid="add-machine"][open], [data-testid="machine-run"][open]',
      );
      if (!under) return setAddingOverSsh({ over: settingsShown, name });
      // After the closed sheet has given the keyboard back to what opened it (`Dialog`).
      requestAnimationFrame(() => under.querySelector<HTMLElement>("[data-b-focus]")?.focus());
    },
    [settingsShown],
  );
  // The bot's failure it was opened from, when it was; the panel checks that bot too.
  const [helpSubject, setHelpSubject] = useState<HelpSubject | undefined>(undefined);
  const openHelp = useCallback((subject?: HelpSubject) => {
    setHelpSubject(subject);
    setHelpOpen(true);
  }, []);
  const covered = settingsOpen || helpOpen;
  const settings = settingsOpen && (
    <Settings
      key={settingsOpened}
      connection={state.connection}
      info={info}
      accounts={state.accounts}
      bots={state.bots}
      waitingMessages={waitingMessages}
      stillSending={chatStillSending(state)}
      updateReading={updated}
      initialSection={openSection}
      initialAccount={openAccount}
      initialMachine={openMachine}
      initialService={openService}
      onServiceShown={onServiceShown}
      initialRow={openRow}
      atOpenClaw={atOpenClaw}
      onClose={closeSettings}
      onOpenBot={screen === "shell" ? openBot : null}
      onOpenTask={screen === "shell" ? openTask : null}
      onWatch={screen === "shell" ? watch : null}
    />
  );
  const here = hereOf(state.connection, info.setup?.platform);
  return (
    <OtherComputerSheetProvider here={here} onSsh={addOverSsh} settingsOpen={settingsOpen}>
      <WaitPressProvider>
        <TrustComputer connection={state.connection} />
        <TailscaleCheckProvider connection={state.connection}>
          <HelpProvider open={openHelp}>
            <JoinQuestionProvider fallbackFocus={firstControl}>
              <ComputerQuestionProvider fallbackFocus={firstControl}>
                <div className="app" data-connection={lost ? "lost" : undefined}>
                  {(drawn === "shell" || windowMenu) && (
                    <TitleBar
                      reading={updated}
                      waitingMessages={waitingMessages}
                      onOpenUpdates={openUpdates}
                      inert={helpOpen}
                      windowMenu={windowMenu}
                      setupPage={setupPage}
                      bare={drawn !== "shell"}
                    />
                  )}
                  {bridge.onConnectDevice && offersDeviceCode(state) && (
                    <DeviceMenuSheet
                      key={phoneSheetKey(state.connection, state.botHomeId ?? here)}
                      connection={state.connection}
                    />
                  )}
                  <UpdateAnnouncer reading={updated} />
                  <ArrivedQuestion reading={updated} waitingMessages={waitingMessages} />
                  {/* Settings, opened while Clawtrate restarts, stands in this screen's place until it closes. */}
                  {!settingsOpen &&
                    (updated.snapshot?.state.kind === "preparing" ||
                      updated.snapshot?.state.kind === "handing-off") && (
                      <Restarting state={state} platform={bridge.info.setup?.platform} />
                    )}
                  {helpOpen && (
                    <GetHelp
                      key={
                        helpSubject
                          ? `${helpSubject.botId}:${helpSubject.run?.runId ?? helpSubject.routine ?? ""}`
                          : "menu"
                      }
                      subject={helpSubject}
                      build={updated.snapshot?.build}
                      onClose={() => setHelpOpen(false)}
                      onOpenTask={drawn === "shell" ? openTask : undefined}
                    />
                  )}
                  {addingOverSsh && (
                    // Settings opened since shows, and this one is back as it was once that closes.
                    <DialogsWait.Provider
                      value={settingsShown !== null && settingsShown !== addingOverSsh.over}
                    >
                      <FromSettings.Provider value={addingOverSsh.over !== null}>
                        <WhereBotsLive
                          here={here}
                          run={state.connection.machine?.run ?? null}
                          adding
                          name={addingOverSsh.name}
                          onClose={() => setAddingOverSsh(null)}
                        />
                      </FromSettings.Provider>
                    </DialogsWait.Provider>
                  )}
                  {drawn !== "shell" && settings}
                  {drawn === "shell" ? (
                    <ShellContexts
                      appUpdate={
                        offersBackgroundDownload(updated.snapshot) ||
                        shownUpdateAction(updated.snapshot, updated.pending) !== null
                      }
                      updates={{
                        connection: state.connection,
                        app:
                          !updated.working &&
                          shownUpdateAction(updated.snapshot, updated.pending) !== null,
                        engine: updated.engine,
                      }}
                      openClaw={openOpenClawUpdates}
                      openSettings={openSettings}
                      covered={!!settings}
                    >
                      <ConnectionsLink
                        open={openConnections}
                        settingsOpen={settingsOpen}
                        shown={serviceShown}
                      />
                      <OnePaneUpdate.Provider value={chatUpdate}>
                        <Shell
                          state={state}
                          {...(backgroundCover
                            ? { cover: <BackgroundEngineCover read={backgroundRead} /> }
                            : otherScreen
                              ? {
                                  cover: (
                                    <OtherComputerCover
                                      state={state}
                                      onOpenMachine={openComputer}
                                    />
                                  ),
                                }
                              : unclaimed
                                ? { cover: <UnclaimedCover code={markCode} /> }
                                : {})}
                          info={info}
                          onUnreadCount={onUnreadCount}
                          railTop={railTop}
                          onOpenSettings={openSettings}
                          onOpenComputer={openComputer}
                          settings={settings || null}
                          onCloseSettings={closeSettings}
                          inert={helpOpen}
                          botLinkRef={botLink}
                          watchLinkRef={watchLink}
                        />
                      </OnePaneUpdate.Provider>
                    </ShellContexts>
                  ) : (
                    <ConnectScreen
                      connection={state.connection}
                      mismatch={mismatch}
                      inert={covered}
                    />
                  )}
                </div>
              </ComputerQuestionProvider>
            </JoinQuestionProvider>
          </HelpProvider>
        </TailscaleCheckProvider>
      </WaitPressProvider>
    </OtherComputerSheetProvider>
  );
}

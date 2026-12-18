import type { ConnectionError, HelpSubject, HostInfo } from "@clawtrate/core";
import {
  machineView,
  OtherComputerCover,
  OtherComputerSheetProvider,
  TailscaleCheckProvider,
  WaitPressProvider,
} from "./OtherComputer.tsx";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { ConnectScreen } from "./ConnectScreen.tsx";
import { appearanceStore } from "./appearance/store.ts";
import { readPreference, writePreference } from "./preferences.ts";
import { designerSession } from "./appearance/designer/session.ts";
import { designerProgress } from "./appearance/designer/progress.ts";
import { screenFor, setupHolds } from "./screen.ts";
import { restartWaitingMessages } from "./update-restart.ts";
import { useUnsentHere } from "./unsent-here.ts";
import { Settings, type SettingsSection } from "./Settings.tsx";
import type { Machine } from "./setup/MachinesSection.tsx";
import { useDesktopUpdateSnapshot } from "./update-reading.ts";
import { Shell } from "./Shell.tsx";
import { setProvidersPageHandler } from "./bots/providers-page.ts";
import { OpenOpenClawUpdates } from "./bots/UpdateOpenClaw.tsx";
import { OpenSettings } from "./settings-close.ts";
import { GetHelp } from "./GetHelp.tsx";
import { HelpProvider } from "./help-context.tsx";
import { Brand, TitleBar, UpdateAnnouncer, UpdateButton, type WindowMenu } from "./TitleBar.tsx";
import { Restarting } from "./Restarting.tsx";
import { useOpenOverWindow } from "./open-over-window.ts";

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
/** What the shell's screens reach without a prop: OpenClaw's updates, and Settings on a section. */
function ShellContexts({
  openClaw,
  openSettings,
  children,
}: {
  openClaw: () => void;
  openSettings: (section?: SettingsSection) => void;
  children: ReactNode;
}) {
  return (
    <OpenOpenClawUpdates.Provider value={openClaw}>
      <OpenSettings.Provider value={openSettings}>{children}</OpenSettings.Provider>
    </OpenOpenClawUpdates.Provider>
  );
}

export function App({
  info,
  onUnreadCount,
  windowMenu,
}: {
  info: HostInfo;
  /** The host's dock or taskbar badge: called with the number of waiting or unread tasks. */
  onUnreadCount?: ((count: number) => void) | undefined;
  /** The host's window menu, where it shows no menu bar (Windows): the title row opens it. */
  windowMenu?: WindowMenu | undefined;
}) {
  const state = useClawtrateState();
  const bridge = useBridge();
  const { desktopUpdates } = bridge;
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
  // With Providers: the subscription whose page it opens on.
  const [openAccount, setOpenAccount] = useState<string | null>(null);
  // With Machines: the machine whose page it opens on.
  const [openMachine, setOpenMachine] = useState<Machine["kind"] | null>(null);
  useInputAndMotion();
  useOpenOverWindow();
  // The chosen theme painted over the page, following the system where that is chosen.
  useLayoutEffect(() => appearanceStore().start(), []);
  // Settings opens on either screen, with the gear, Cmd/Ctrl+, or the gateway menu: in the shell it
  // takes the rail's list and the chat's place; on the connection screen, the whole window. Each
  // time it is asked for it opens afresh, on the section asked for.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsOpened, setSettingsOpened] = useState(0);
  const settingsOpener = useRef<HTMLElement | null>(null);
  const openSettings = useCallback((section?: SettingsSection, openClaw = false) => {
    setOpenSection(section ?? null);
    setAtOpenClaw(openClaw);
    setOpenAccount(null);
    setOpenMachine(null);
    const active = document.activeElement as HTMLElement | null;
    // Asked for again while it is shown: it opens afresh, and Back still returns to where it was.
    setSettingsOpen((open) => {
      if (!open) settingsOpener.current = active && active !== document.body ? active : null;
      return true;
    });
    setSettingsOpened((n) => n + 1);
  }, []);
  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    const opener = settingsOpener.current;
    requestAnimationFrame(() => {
      // Focus that went on somewhere (a chat opened from search) stays there.
      if (document.activeElement && document.activeElement !== document.body) return;
      if (opener?.isConnected && opener.getClientRects().length && !opener.closest("[inert]"))
        opener.focus();
      // The control that opened it is gone (another gateway was chosen): the
      // first control on the screen now showing.
      else {
        const gateway =
          opener?.classList.contains("update-button") &&
          [...document.querySelectorAll<HTMLElement>(".gateway-pill")].find(
            (el) => el.getClientRects().length,
          );
        (gateway || firstControl())?.focus();
      }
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
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key === ",") {
        event.preventDefault();
        openSettings();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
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
  const screen =
    mismatch || setupHolds(info, state.setup)
      ? "connect"
      : onOther === "bots"
        ? "shell"
        : screenFor(state);
  // The other computer's bots aren't there to show: they are loading, or it let this one go. Of
  // another version: the connection screen says so instead.
  const otherScreen = onOther !== null && onOther !== "bots" && onOther !== "mismatch" && !mismatch;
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
  const waitingMessages = restartWaitingMessages(state, unsentHere);
  const openUpdates = useCallback(() => openSettings("updates"), [openSettings]);
  const railTop = useMemo(
    () => (
      <>
        <Brand reading={updated} />
        <UpdateButton
          reading={updated}
          waitingMessages={waitingMessages}
          onOpenUpdates={openUpdates}
          round
        />
      </>
    ),
    [updated, waitingMessages, openUpdates],
  );
  // Settings' "Message" after a bot is moved onto the person's plan opens its conversation (#1657).
  const botLink = useRef<((botId: string) => void) | null>(null);
  const openBot = useCallback((botId: string) => {
    setSettingsOpen(false);
    botLink.current?.(botId);
  }, []);
  // A newer OpenClaw's line, in a bot's settings or near the Model menu, links here (#590).
  const openOpenClawUpdates = useCallback(() => openSettings("updates", true), [openSettings]);
  // Get help (#1649) opens over either screen, from a failure's own button or the gateway menu.
  const [helpOpen, setHelpOpen] = useState(false);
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
      updateReading={updated}
      initialSection={openSection}
      initialAccount={openAccount}
      initialMachine={openMachine}
      atOpenClaw={atOpenClaw}
      onClose={closeSettings}
      onOpenBot={screen === "shell" ? openBot : null}
    />
  );
  return (
    <OtherComputerSheetProvider
      here={state.connection.otherComputer?.here ?? state.connection.computer ?? "this computer"}
    >
      <WaitPressProvider>
        <TailscaleCheckProvider connection={state.connection}>
          {/* Get help has no checks on the engine yet: it isn't offered there. */}
          <HelpProvider open={info.engine === true || state.connection.engine ? null : openHelp}>
            <div className="app" data-connection={lost ? "lost" : undefined}>
              {(drawn === "shell" || windowMenu) && (
                <TitleBar
                  reading={updated}
                  waitingMessages={waitingMessages}
                  onOpenUpdates={openUpdates}
                  inert={helpOpen}
                  windowMenu={windowMenu}
                  bare={drawn !== "shell"}
                />
              )}
              <UpdateAnnouncer reading={updated} />
              {/* Settings, opened while Clawtrate restarts, stands in this screen's place until it closes. */}
              {!settingsOpen &&
                (updated.snapshot?.state.kind === "preparing" ||
                  updated.snapshot?.state.kind === "handing-off") && <Restarting state={state} />}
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
                />
              )}
              {drawn !== "shell" && settings}
              {drawn === "shell" ? (
                <ShellContexts openClaw={openOpenClawUpdates} openSettings={openSettings}>
                  <Shell
                    // While the other computer's bots aren't there to show, the app's frame stays
                    // with none listed, and the card where a chat would be.
                    state={otherScreen ? { ...state, bots: [], tasksByBot: {} } : state}
                    {...(otherScreen
                      ? {
                          cover: (
                            <OtherComputerCover
                              state={state}
                              onOpenMachine={() => {
                                openSettings("gateway");
                                setOpenMachine(
                                  state.connection.machine?.kept?.current === true ? "ssh" : "code",
                                );
                              }}
                            />
                          ),
                        }
                      : {})}
                    info={info}
                    onUnreadCount={onUnreadCount}
                    railTop={railTop}
                    onOpenSettings={openSettings}
                    settings={settings || null}
                    onCloseSettings={closeSettings}
                    inert={helpOpen}
                    botLinkRef={botLink}
                  />
                </ShellContexts>
              ) : (
                <ConnectScreen
                  connection={state.connection}
                  discovery={state.discovery}
                  info={info}
                  setup={state.setup}
                  mismatch={mismatch}
                  inert={covered}
                />
              )}
            </div>
          </HelpProvider>
        </TailscaleCheckProvider>
      </WaitPressProvider>
    </OtherComputerSheetProvider>
  );
}

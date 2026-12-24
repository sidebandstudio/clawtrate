// Settings, opened with the rail's gear or Cmd/Ctrl+, (bots.md section 7). A page, not a window:
// the rail's list of bots gives way to "Back to chats" and the list of sections, and the chosen
// section stands where the chat was. A section is rows; a row that holds more opens a page one
// level down, with a way back. It opens on Usage (Accounts on a gateway). Escape, or Back to
// chats, goes back to the chats, and focus returns to where it was. Where there is no rail (the
// connection screen) it is the same two panes over the whole window.

import type {
  AccountsState,
  Bot,
  ChatServiceName,
  ConnectionState,
  HostInfo,
} from "@clawtrate/core";
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal, flushSync } from "react-dom";
import type { useDesktopUpdateSnapshot } from "./update-reading.ts";
import { versionLabel } from "./version-label.ts";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { useAccountsSection, type SectionView } from "./bots/AccountsSection.tsx";
import { useProvidersSection } from "./bots/ProvidersSection.tsx";
import { defaultModelName } from "./bots/ModelsSection.tsx";
import { useOpenClawPages } from "./bots/OpenClawSection.tsx";
import { useUsageSection } from "./usage/UsageSection.tsx";
import { notYetOf } from "./background-engine.ts";
import { useUsagePage } from "./settings/UsagePage.tsx";
import { connectionsListed, useConnectionsSection } from "./connections/Connections.tsx";
import type { AskedService } from "./connections/ServiceLinks.tsx";
import { useT3Code } from "./connections/T3Code.tsx";
import { ACCESS_WORDS } from "./connections/words.ts";
import { useEngineMachines, type Machine } from "./setup/MachinesSection.tsx";
import { OWN_MARK_ROW } from "./setup/own-mark-words.ts";
import { AllowedSection } from "./bots/AllowedSection.tsx";
import { ComputerUsePage, computerUseGone, computerUseShown } from "./settings/ComputerUsePage.tsx";
import { NotificationsPage } from "./settings/NotificationsPage.tsx";
import { VoicePage } from "./settings/VoicePage.tsx";
import { useLanguages } from "./speech-languages.ts";
import { useSpokenReplies } from "./call-offered.ts";
import { useAnnouncer } from "./bots/parts.tsx";
import { ALLOWED_LABEL } from "./bots/rule-words.ts";
import { useLastVerified, useMachineChange } from "./machine-change.ts";
import "./bots/bots.css";
import { OPENCLAW_UPDATES_HEADING, OpenOpenClawUpdates } from "./bots/UpdateOpenClaw.tsx";
import { AppearanceModes, AppearanceSection } from "./appearance/AppearanceSection.tsx";
import { CloseSettings } from "./settings-close.ts";
import { PanelBoundary } from "./PanelBoundary.tsx";
import { CreditsPane } from "./CreditsPane.tsx";
import { ABOUT_YOU } from "./memory/memory-groups.ts";
import { AboutYouPage, useAboutYou } from "./settings/AboutYouPage.tsx";
import { AdvancedPage } from "./settings/AdvancedPage.tsx";
import { GeneralPage } from "./settings/GeneralPage.tsx";
import { BotTeamsSection, type OpenTask } from "./settings/BotTeams.tsx";
import { PageActionSlot, TitleRow } from "./settings/parts.tsx";
import { PeoplePage } from "./settings/PeoplePage.tsx";
import { PEOPLE_NAME } from "./settings/people-words.ts";
import { skillsGone, skillsShown, useSkillsSection } from "./settings/SkillsPage.tsx";
import { UpdatesPage } from "./settings/UpdatesPage.tsx";
import {
  ArrowBackIcon,
  AudioLinesIcon,
  BellIcon,
  BlocksIcon,
  BookIcon,
  ChatsIcon,
  ChevronIcon,
  CommandIcon,
  DevicesIcon,
  NodesIcon,
  PeopleIcon,
  PaletteIcon,
  ScreenPointerIcon,
  SearchIcon,
  SettingsIcon,
  ShieldIcon,
  TrendIcon,
  UpdatesIcon,
} from "./icons.tsx";

// The width below which a section replaces the list instead of sitting beside it (bots.css).
const NARROW = "(max-width: 687px)";

function onNarrowChange(listener: () => void): () => void {
  const query = globalThis.matchMedia?.(NARROW);
  query?.addEventListener("change", listener);
  return () => query?.removeEventListener("change", listener);
}

const isNarrow = () => globalThis.matchMedia?.(NARROW).matches ?? false;

function useNarrow(): boolean {
  return useSyncExternalStore(onNarrowChange, isNarrow, () => false);
}

import {
  COMPUTER_USE_TITLE,
  sectionNameOn,
  settingsGroupsOn,
  SETTINGS_SECTIONS,
  SettingsSlotsContext,
  TEAMS_NAME,
  type SettingsSection,
} from "./settings-meta.ts";
import { runsBots } from "./whose.ts";
export {
  sectionNameOn,
  SETTINGS_SECTIONS,
  SettingsSlotsContext,
  type SettingsSection,
  type SettingsSlots,
} from "./settings-meta.ts";

/** The connection's state, as the Gateway pane names it. */
export function gatewayState(connection: ConnectionState): string {
  switch (connection.status) {
    case "connected":
      // Re-pairing: the gateway holds this device's new authorization until its owner decides.
      return connection.upgrade.status === "requesting" || connection.upgrade.status === "pending"
        ? "Pairing pending"
        : "Connected";
    case "pairing":
      return "Pairing pending";
    case "disconnected":
      return "Disconnected";
    case "idle":
      return "Not connected";
    case "error":
      return "Offline";
    case "connecting":
    case "reconnecting":
      // An attempt under way is connecting; waiting for the next one is offline.
      return connection.retryAt === null ? "Connecting" : "Offline";
  }
}

/** The connection's state in words, saying so while it is offline and trying again by itself. */
export function gatewayWords(connection: ConnectionState): string {
  const state = gatewayState(connection);
  const trying = connection.status === "connecting" || connection.status === "reconnecting";
  return trying && state === "Offline" ? "Offline, trying again" : state;
}

type Section = SettingsSection;

/** Each section's mark in the list; on the engine the Gateway's place is Computers. */
function SectionIcon({ id, engine }: { id: Section; engine: boolean }) {
  switch (id) {
    case "accounts":
      return <BlocksIcon />;
    case "people":
      return <PeopleIcon />;
    case "access":
      return <NodesIcon />;
    case "usage":
      return <TrendIcon />;
    case "teams":
      return <ChatsIcon />;
    case "skills":
      return <BookIcon />;
    case "gateway":
      return engine ? <DevicesIcon /> : <ShieldIcon />;
    case "allowed":
      return <ShieldIcon />;
    case "computer-use":
      return <ScreenPointerIcon />;
    case "general":
      return <SettingsIcon />;
    case "appearance":
      return <PaletteIcon />;
    case "notifications":
      return <BellIcon />;
    case "voice":
      return <AudioLinesIcon />;
    case "updates":
      return <UpdatesIcon />;
    // Not the gear: that is the Settings button's own mark (#3888).
    case "advanced":
      return <CommandIcon />;
  }
}

/** A page one level down: the section whose row opens it, and its heading. */
export type SettingsPage = "models" | "credits" | "about-you";
export const SETTINGS_PAGES: Record<SettingsPage, [Section, string]> = {
  models: ["accounts", "Default model"],
  credits: ["advanced", "Credits and licenses"],
  "about-you": ["general", ABOUT_YOU],
};

/** How the pane moves to what it shows next: a page slides in or back, a section cross-fades. */
export function viewMove(
  from: { section: Section; depth: number },
  to: { section: Section; depth: number },
): "in" | "back" | "cross" {
  if (from.section !== to.section) return "cross";
  return to.depth > from.depth ? "in" : to.depth < from.depth ? "back" : "cross";
}

/**
 * A row that opens a page or a sheet: its name, at most one grey line under it and one short value,
 * and a chevron. The button is named by its name and value; the line describes it.
 */
function OpenRow({
  name,
  value,
  line,
  page,
  onOpen,
  testId,
  whole = false,
}: {
  name: string;
  value?: ReactNode;
  line?: string;
  page?: SettingsPage;
  onOpen: () => void;
  testId?: string;
  /** A value shown whole, never cut: under its name, left-aligned, when it doesn't fit beside. */
  whole?: boolean;
}) {
  const id = useId();
  const main = line ? (
    <span className="b-row-main">
      <span id={`${id}-name`}>{name}</span>
      <small id={`${id}-line`}>{line}</small>
    </span>
  ) : (
    <span>{name}</span>
  );
  const shown = value && (
    <span className="b-open-value">
      <span id={`${id}-value`}>{value}</span>
    </span>
  );
  return (
    <div>
      <button
        type="button"
        className="b-open"
        data-page={page}
        data-testid={testId}
        aria-labelledby={line ? (value ? `${id}-name ${id}-value` : `${id}-name`) : undefined}
        aria-describedby={line ? `${id}-line` : undefined}
        onClick={onOpen}
      >
        {whole ? (
          <span className="b-open-body">
            {main}
            {shown}
          </span>
        ) : (
          <>
            {main}
            {shown}
          </>
        )}
        <ChevronIcon />
      </button>
    </div>
  );
}

/**
 * Settings opened at a row: its control, in view. A control that can't take focus (switched off)
 * leaves focus on the page's title, the row still in view.
 */
export function focusAtRow(row: HTMLElement, title: HTMLElement | null): void {
  row.scrollIntoView?.({ block: "center" });
  row.focus();
  if (document.activeElement !== row) title?.focus({ preventScroll: true });
}

export function Settings({
  connection,
  info,
  accounts,
  bots,
  waitingMessages,
  initialSection,
  initialAccount = null,
  initialMachine = null,
  initialService = null,
  onServiceShown,
  initialRow = null,
  atOpenClaw = false,
  updateReading,
  onClose,
  onOpenBot = null,
  onOpenTask = null,
  onWatch = null,
}: {
  connection: ConnectionState;
  info: HostInfo;
  accounts: AccountsState;
  bots: readonly Bot[];
  waitingMessages: string;
  /** The section to open on; otherwise Usage (Accounts on a gateway). */
  initialSection: Section | null;
  /** With `initialSection` "accounts": the subscription whose page it opens on. */
  initialAccount?: string | null;
  /** With `initialSection` "gateway": the machine whose page it opens on. */
  initialMachine?: Machine["kind"] | null;
  /**
   * With `initialSection` "access": the service whose page it opens on; without a service, the way
   * back from one came too late, and the list says so.
   */
  initialService?: AskedService | null;
  /** Told the service whose page in Connections is on screen, and null for none. */
  onServiceShown?: (service: ChatServiceName | null) => void;
  /** With `initialSection`: the row it opens at, by its test id, with focus on its control. */
  initialRow?: string | null;
  /** With `initialSection` "updates": open at its OpenClaw section, with focus on its heading. */
  atOpenClaw?: boolean;
  updateReading: ReturnType<typeof useDesktopUpdateSnapshot>;
  /** Back to the chats (or the connection screen). */
  onClose: () => void;
  /** Closes Settings and opens a bot's own conversation; null when the shell isn't shown. */
  onOpenBot?: ((botId: string) => void) | null;
  /** Closes Settings and opens one of a bot's tasks; null when the shell isn't shown. */
  onOpenTask?: OpenTask | null;
  /** Closes Settings and opens a bot's chat with its Computer tab; null where no chat is shown. */
  onWatch?: ((botId: string, key: string) => void) | null;
}) {
  const slots = useContext(SettingsSlotsContext);
  // Settings is two parts, the list and the section: in the shell they stand in different places.
  const navRef = useRef<HTMLElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const openedAtRef = useRef(initialRow);
  const parts = () => [navRef.current, sectionRef.current];
  /** The first element in Settings that matches: the section's first, then the list's. */
  const find = (selector: string) =>
    sectionRef.current?.querySelector<HTMLElement>(selector) ??
    navRef.current?.querySelector<HTMLElement>(selector) ??
    null;
  const holdsFocus = () => parts().some((part) => part?.contains(document.activeElement));
  const engine = connection.engine === true;
  // Connections: for the engine's owner, with an account or a service there, or a way to add one;
  // for anyone, with T3 Code there.
  const known = useClawtrateState();
  const { connections: google, serviceLinks } = known;
  const t3Code = useT3Code(known);
  /** Something of Google's, Slack's or Discord's is there. */
  const accessOwn = connectionsListed(
    engine,
    connection.google,
    google?.accounts,
    serviceLinks?.offered,
  );
  // A page is listed only where it has something in it: notifications and Dictate are the host's.
  const bridge = useBridge();
  const replies = useSpokenReplies(connection);
  // Asked for as Settings opens: Voice then has its Language row from the start.
  useLanguages(bridge.speech?.languages);
  // On this Mac's background bots, a line in Connections says why it has no accounts.
  const { botHomes } = useClawtrateState();
  const accessNotYet = engine && !accessOwn && notYetOf(connection, botHomes).google;
  const shown = {
    people: known.people !== undefined,
    access: accessOwn || t3Code.row !== null || accessNotYet,
    computerUse: computerUseShown(useClawtrateState(), bridge),
    teams: connection.botTeams === true,
    skills: skillsShown(connection),
    notifications: bridge.notifications !== undefined,
    voice: bridge.speech?.choice !== undefined || replies,
    runsBots: runsBots(known),
  };
  const first: Section = !engine ? "accounts" : shown.runsBots ? "usage" : "general";
  const [section, setSectionState] = useState<Section>(() => initialSection ?? first);
  // Opened for that line or for T3 Code alone, it goes with it, as when the engine started again
  // and can use accounts, or T3 Code is off and gone.
  const forLine = useRef(false);
  useLayoutEffect(() => {
    if (section !== "access" || shown.access) forLine.current = section === "access" && !accessOwn;
    else if (forLine.current) setSectionState("accounts");
  }, [section, shown.access, accessOwn]);
  // The bots now live where none can use a Mac: its page goes, and Settings shows its first one.
  const computerUseLeft = computerUseGone(useClawtrateState(), bridge);
  if (section === "computer-use" && computerUseLeft) setSectionState(first);
  // The bots now live on an engine that keeps no shared skills.
  if (section === "skills" && skillsGone(connection)) setSectionState(first);
  // Or on one that keeps no bot teams, which each welcome says.
  if (section === "teams" && connection.status === "connected" && connection.botTeams !== true)
    setSectionState(first);
  // Or on one whose people this device may not read, or no longer.
  if (section === "people" && connection.status === "connected" && !shown.people)
    setSectionState(first);
  const sectionName = (id: Section, name: string) => sectionNameOn(engine, id, name);
  const [page, setPageState] = useState<SettingsPage | null>(null);
  // On a phone the list comes first; a section replaces it.
  const [pane, setPane] = useState<"nav" | "section">(initialSection ? "section" : "nav");
  const narrow = useNarrow();
  const sectionShown = pane === "section" || !narrow;
  const [announcer, announceHere] = useAnnouncer();
  // The line belongs to the machine verified now (#2701): a confirmed switch empties it, saying
  // nothing, and nothing asked for on a machine before (an answer late, or its frame) says, empties
  // or replaces anything after, even back on the same machine.
  const [switches, setSwitches] = useState(0);
  const stillOn = useMachineChange(useLastVerified(connection), () => setSwitches((n) => n + 1));
  useLayoutEffect(() => {
    if (switches > 0) announceHere("");
  }, [switches, announceHere]);
  const announce = (text: string) => {
    if (stillOn()) announceHere(text, stillOn);
  };
  // Your iPhone's presses: each opens Computers at the bots' computer and presses its Make a code.
  const [phoneAsk, setPhoneAsk] = useState(0);
  // The subscription whose page Usage opened in Providers: its way back is to Usage.
  const [fromUsage, setFromUsage] = useState<{ account: string } | null>(null);
  // Updates' rows of computers: each opens Computers at that computer's page.
  const [machineAsk, setMachineAsk] = useState<Pick<Machine, "kind" | "homeId"> | null>(null);
  const setSection = (
    next: Section,
    phone = false,
    fromUsage: string | null = null,
    machine?: Pick<Machine, "kind" | "homeId">,
  ) => {
    // Focus the mounted heading during navigation, before the next key can reach a control.
    flushSync(() => {
      setSectionState(next);
      setFromUsage(fromUsage === null ? null : { account: fromUsage });
      setPageState(null);
      setPane("section");
      if (phone) setPhoneAsk((n) => n + 1);
      if (machine) setMachineAsk({ ...machine });
    });
    find("#b-section-title")?.focus();
  };
  /** A page one level down, with focus on its heading; back, with focus on the row that opened it. */
  const openPage = (next: SettingsPage) => {
    flushSync(() => setPageState(next));
    find("#b-section-title")?.focus();
  };
  const closePage = () => {
    const was = page;
    flushSync(() => setPageState(null));
    (find(`[data-page="${was}"]`) ?? find("#b-section-title"))?.focus();
  };
  const state = gatewayState(connection);
  /** Settings › Updates' OpenClaw section, brought into view with focus on its heading. */
  const toOpenClaw = () => {
    const heading = find(`#${OPENCLAW_UPDATES_HEADING}`);
    if (!heading) return false;
    heading.focus();
    heading.scrollIntoView?.({ block: "start" });
    return true;
  };
  // The Gateway's link to it: the section changes, and focus lands on the OpenClaw heading.
  const openOpenClaw = () => {
    setSection("updates");
    toOpenClaw();
  };

  // The heading, when it was the last to take the keyboard in Settings. On the engine's Providers, an
  // update that swaps a subscription's page and the list (the subscription removed, or read in late)
  // takes that heading away and leaves the keyboard nowhere: it goes to the new heading, once.
  const headingHeld = useRef<HTMLElement | null>(null);
  // A row of Providers' list, when it was the last to take the keyboard in Settings.
  const rowHeld = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const took = (target: EventTarget | null) => {
      rowHeld.current =
        target instanceof HTMLElement && target.matches("button.b-choice[data-account]")
          ? target
          : null;
      headingHeld.current =
        target instanceof HTMLElement && target.id === "b-section-title" ? target : null;
    };
    // Focus already taken inside it as it opened counts too.
    if (holdsFocus()) took(document.activeElement);
    const onFocus = (event: FocusEvent) => took(event.target);
    const both = parts();
    for (const part of both) part?.addEventListener("focusin", onFocus);
    return () => {
      for (const part of both) part?.removeEventListener("focusin", onFocus);
    };
    // Once: the parts are there from the first render (the slots are, before Settings renders).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const was = headingHeld.current;
    if (!was || was.isConnected || !engine || section !== "accounts") return;
    headingHeld.current = null;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    find("#b-section-title")?.focus();
  });
  // On the engine's Providers, an update that removes the list's row with the keyboard (its
  // subscription removed) leaves the keyboard nowhere: it goes to the section's heading, once. Only
  // that row: every other section's moves, and its own "nothing takes focus", stay as they are. A
  // press that took the row away (opening its page) gives the keyboard on the next frame: this
  // waits that frame, and acts only if the keyboard is still nowhere.
  const rowFrame = useRef(0);
  useEffect(
    () => () => {
      if (rowFrame.current) cancelAnimationFrame(rowFrame.current);
    },
    [],
  );
  useEffect(() => {
    const was = rowHeld.current;
    if (!was || was.isConnected || !engine || section !== "accounts") return;
    rowHeld.current = null;
    if (rowFrame.current) cancelAnimationFrame(rowFrame.current);
    rowFrame.current = requestAnimationFrame(() => {
      rowFrame.current = 0;
      if (document.activeElement !== null && document.activeElement !== document.body) return;
      find("#b-section-title")?.focus();
    });
  });

  useEffect(() => {
    if (atOpenClaw && toOpenClaw()) return;
    // Opened on the list alone (a one-pane window): on the section it would open. Otherwise on the
    // section's heading, as choosing a section does. On the next frame: the shell shows the part
    // Settings asked for (`onPane`) only once Settings is drawn.
    const opener = document.activeElement;
    const focusOpened = () => {
      // Focus moved on since it opened (to a control of the section) stays there.
      const now = document.activeElement;
      if (now !== opener && now !== null && now !== document.body) return;
      const current = find('.b-nav-item[aria-current="page"]');
      if (!sectionShown && current) return void current.focus();
      // Opened at a row (search found it by its words): that row's control, in view.
      const row = initialRow ? find(`[data-testid="${initialRow}"]`) : null;
      if (row) return void focusAtRow(row, find("#b-section-title"));
      find("#b-section-title")?.focus();
    };
    if (typeof requestAnimationFrame !== "function") return void focusOpened();
    const frame = requestAnimationFrame(focusOpened);
    return () => cancelAnimationFrame(frame);
    // On open only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // An action that replaces its own button drops focus out of Settings, onto nothing. Put it on the
  // action that took its place, so Tab goes on from there. Anything else that goes leaves the
  // keyboard where it fell (#2700).
  useEffect(() => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (!lost || holdsFocus()) return;
    find(".settings-actions .button")?.focus();
  });

  // Escape goes back to the chats, unless something in Settings took it first (a menu, an "i"'s
  // card, a confirmation over it, a field putting its saved value back), or an input method or a
  // held key sent it. Otherwise it does what the Back on screen does: a page's Back, one level at
  // a time, at every width; where a section stands alone (narrow), its Back to the list too; and
  // from the list, back to the chats.
  const closeRef = useRef(onClose);
  const backRef = useRef<(() => boolean) | null>(null);
  useEffect(() => {
    closeRef.current = onClose;
    backRef.current = sectionShown
      ? () => {
          const back = sectionRef.current?.querySelector<HTMLElement>(".b-section-head > .b-back");
          // Wide, the section's own Back to the list is hidden: the list is beside it.
          if (back && (narrow || back.dataset.b !== "to-nav")) back.click();
          else if (narrow) {
            setPane("nav");
            requestAnimationFrame(() => find('.b-nav-item[aria-current="page"]')?.focus());
          } else return false;
          return true;
        }
      : null;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.isComposing || event.keyCode === 229 || event.repeat) return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (!backRef.current?.()) closeRef.current();
    };
    globalThis.addEventListener?.("keydown", onKey);
    return () => globalThis.removeEventListener?.("keydown", onKey);
  }, []);

  const dot =
    state === "Connected"
      ? "connected"
      : state === "Connecting" || state === "Pairing pending"
        ? "connecting"
        : state === "Offline"
          ? "error"
          : "disconnected";

  const toNav = (
    <button
      type="button"
      className="icon-button b-back"
      data-variant="quiet"
      data-b="to-nav"
      aria-label="Back to settings"
      onClick={() => {
        setPane("nav");
        requestAnimationFrame(() => find('.b-nav-item[aria-current="page"]')?.focus());
      }}
    >
      <ArrowBackIcon />
    </button>
  );
  const backToChats = (
    <button
      type="button"
      className="icon-button b-nav-back settings-close"
      data-variant="quiet"
      aria-label={slots ? "Back to chats" : "Back"}
      title={slots ? "Back to chats (Esc)" : "Back (Esc)"}
      onClick={onClose}
    >
      <ArrowBackIcon />
    </button>
  );

  const accountsSection = useAccountsSection({
    // On the engine, Subscriptions stands in this section's place and looks at the agents itself,
    // once each time it is opened: this section's own look on opening and its finder ask nothing
    // more, nor does Your plan, where Settings opens.
    refreshOnOpen:
      section !== "updates" && !(engine && (section === "accounts" || section === "usage")),
    shown: section === "accounts" && !engine,
    accounts,
    bots,
    connection,
    info,
    announce,
    toNav,
    openBot: onOpenBot,
  });
  const providersView = useProvidersSection({
    accounts,
    bots,
    connection,
    announce,
    toNav,
    shown: section === "accounts",
    initialShown: initialAccount,
    asked: fromUsage,
    onAskedBack: () => {
      const { account } = fromUsage!;
      setSection("usage");
      // The row that opened it: on the page, or on a bot's own.
      const row = CSS.escape(account);
      find(`[data-plan="${row}"], [data-page="usage-${row}"]`)?.focus();
    },
    onClose,
    ...(shown.runsBots && { onUsage: () => setSection("usage") }),
  });
  const showGatewayBot = useClawtrateState().showGatewayBot === true;
  const openClawPages = useOpenClawPages({
    accounts,
    bots,
    connection,
    info,
    announce,
    // All OpenClaw settings was the Gateway's page, which is gone.
    allShown: false,
    showGatewayBot,
  });
  const usageSection = useUsageSection({
    bots,
    connection,
    announce,
    toNav,
    shown: sectionShown,
  });
  const usagePage = useUsagePage({
    title: usageSection.title,
    bots,
    active: engine && section === "usage",
    shown: sectionShown,
    away: fromUsage !== null,
    toNav,
    announce,
    onOpenAccount: (account) => setSection("accounts", false, account),
  });
  const connections = useConnectionsSection({
    bots,
    back: toNav,
    announce,
    shown: sectionShown && section === "access",
    asked: initialService,
    onServiceShown,
    notYet: accessNotYet,
    t3Code,
  });
  const skillsSection = useSkillsSection({
    bots,
    toNav,
    announce,
    shown: sectionShown && section === "skills",
    onClose,
  });
  const [aboutYou, holdAboutYou] = useAboutYou(connection, section === "general" && page === null);
  // Escape presses the Back on screen, so it waits too.
  const [aboutYouBusy, setAboutYouBusy] = useState(false);
  const pageBack = (
    <button
      type="button"
      className="icon-button b-back"
      data-variant="quiet"
      aria-label={`Back to ${sectionName(section, SETTINGS_SECTIONS.find(([id]) => id === section)?.[1] ?? ACCESS_WORDS.section)}`}
      onClick={closePage}
      disabled={aboutYouBusy}
    >
      <ArrowBackIcon />
    </button>
  );
  // On the engine this section is Machines: where the bots live, the other machines, and phones.
  const enginePane = useEngineMachines({
    active: engine && section === "gateway" && page === null,
    connection,
    hereState: (
      <span className="settings-state" data-testid="gateway-state">
        <span className="status-dot" data-status={dot} aria-hidden="true" />
        {connection.status === "connected" ? "Running" : gatewayWords(connection)}
      </span>
    ),
    toNav,
    onClose,
    announce,
    initialMachine,
    initialOwnMark: initialRow === OWN_MARK_ROW,
    phoneAsk,
    onPhone: () => setSection("gateway", true),
    machineAsk,
  });

  // This copy's version, beside Updates in the list and on its page. A Beta build numbered with
  // three numbers shows its channel beside the number, as Updates does (F-561).
  const footVersion = versionLabel(info.version, info.runningTrack ?? null);
  const sectionView = (): SectionView => {
    if (page !== null) {
      const title = SETTINGS_PAGES[page][1];
      if (page === "about-you")
        return {
          title,
          back: pageBack,
          backTo: sectionName("general", "General"),
          body: (
            // Another engine's list is another person's, or none.
            <AboutYouPage
              key={connection.gatewayId}
              connection={connection}
              announce={announce}
              onList={holdAboutYou}
              onBusy={setAboutYouBusy}
            />
          ),
          foot: null,
        };
      const shown =
        page === "models" ? openClawPages.models : { body: <CreditsPane />, foot: null };
      return { title, back: pageBack, body: shown.body, foot: shown.foot };
    }
    switch (section) {
      case "accounts": {
        if (engine) return providersView;
        const view = accountsSection.view!;
        // The list ends with the default model, for new bots; an account's own page has only
        // that account.
        if (view.back !== toNav) return view;
        return {
          ...view,
          body: (
            <>
              {view.body}
              <h4 className="b-group">New bots</h4>
              <dl className="facts settings-card settings-new-bots">
                <OpenRow
                  name={SETTINGS_PAGES.models[1]}
                  value={defaultModelName(accounts)}
                  line="A new bot starts on this unless you choose another."
                  page="models"
                  whole
                  onOpen={() => openPage("models")}
                />
              </dl>
            </>
          ),
        };
      }
      case "general":
        return {
          title: "General",
          back: toNav,
          body: (
            <GeneralPage
              announce={announce}
              aboutYou={aboutYou}
              onOpenAboutYou={() => openPage("about-you")}
            />
          ),
          foot: null,
        };
      case "notifications":
        return {
          title: "Notifications",
          back: toNav,
          body: <NotificationsPage bots={bots} connection={connection} announce={announce} />,
          foot: null,
        };
      case "voice":
        return {
          title: "Voice",
          back: toNav,
          body: <VoicePage announce={announce} openedAtRef={openedAtRef} />,
          foot: null,
        };
      case "appearance":
        return { title: "Appearance", back: toNav, body: <AppearanceSection />, foot: null };
      case "usage":
        return engine ? usagePage : usageSection;
      case "teams":
        return {
          title: TEAMS_NAME,
          back: toNav,
          body: (
            <BotTeamsSection
              announce={announce}
              openedAtRef={openedAtRef}
              onOpenBot={onOpenBot}
              onOpenTask={onOpenTask}
            />
          ),
          foot: null,
        };
      case "skills":
        return skillsSection;
      case "people":
        return {
          title: PEOPLE_NAME,
          back: toNav,
          body: (
            <PeoplePage
              key={connection.gatewayId}
              announce={announce}
              onComputers={() => setSection("gateway")}
              focusTitle={() => find("#b-section-title")?.focus()}
            />
          ),
          foot: null,
        };
      case "access":
        return connections;
      case "computer-use":
        return {
          title: COMPUTER_USE_TITLE,
          back: toNav,
          body: <ComputerUsePage announce={announce} openBot={onOpenBot} onWatch={onWatch} />,
          foot: null,
        };
      case "allowed":
        return {
          title: ALLOWED_LABEL,
          back: toNav,
          body: <AllowedSection bots={bots} announce={announce} onClose={onClose} />,
          foot: null,
        };
      case "updates":
        return {
          title: "Updates",
          back: toNav,
          foot: null,
          body: (
            <UpdatesPage
              waitingMessages={waitingMessages}
              onOpenComputer={(machine) => setSection("gateway", false, null, machine)}
              {...updateReading}
            />
          ),
        };
      case "gateway":
        return engine ? enginePane : { title: "Gateway", back: toNav, body: null, foot: null };
      // Show thinking and Show commands, in a section of their own after Updates (#3888), with
      // the credits.
      case "advanced":
        return {
          title: "Advanced",
          back: toNav,
          foot: null,
          body: <AdvancedPage announce={announce} onOpenCredits={() => openPage("credits")} />,
        };
    }
  };
  const connecting =
    !engine && section === "accounts" && page === null && accountsSection.connect !== null;
  const view = connecting ? null : sectionView();
  // One level down is a page; the list of a section, the level the section list opens.
  const depth = connecting || view?.back !== toNav ? 1 : 0;
  const viewKey = `${section}:${page ?? ""}:${depth}`;
  // The end of the title row, where a page puts its action.
  const [actionSlot, setActionSlot] = useState<HTMLElement | null>(null);
  const [move, setMove] = useState({ key: viewKey, section, depth, dir: "none" });
  if (move.key !== viewKey)
    setMove({ key: viewKey, section, depth, dir: viewMove(move, { section, depth }) });
  const content = (
    <div className="b-view" key={viewKey} data-move={move.key === viewKey ? move.dir : "none"}>
      {view === null ? (
        <PanelBoundary key="accounts-connect">{accountsSection.connect}</PanelBoundary>
      ) : (
        <>
          <TitleRow
            back={view.back}
            backTo={view.backTo}
            mark={view.mark}
            title={view.title}
            actions={view.actions}
            actionRef={setActionSlot}
          >
            {section === "appearance" && page === null && <AppearanceModes />}
          </TitleRow>
          <div className="b-section-body">
            <PageActionSlot.Provider value={actionSlot}>
              <PanelBoundary key={section}>{view.body}</PanelBoundary>
            </PageActionSlot.Provider>
          </div>
          {view.foot && <footer className="b-section-foot">{view.foot}</footer>}
        </>
      )}
    </div>
  );

  // The entry of the page that opened shows whole, also where the list is longer than the window.
  // Only as a page opens: a list the person scrolled stays where it is.
  useLayoutEffect(() => {
    const current = navRef.current?.querySelector('.b-nav-item[aria-current="page"]');
    current?.scrollIntoView?.({ block: "nearest" });
  }, [section]);

  // A one-pane window shows the list or the section: the shell is told which.
  const onPane = slots?.onPane;
  useLayoutEffect(() => onPane?.(pane), [onPane, pane]);

  const searchKeys = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "") ? "⌘K" : "Ctrl+K";
  const nav = (
    <nav className="b-nav" aria-label="Settings" ref={navRef}>
      <div className="b-nav-head">
        {backToChats}
        <h2 id="settings-title">Settings</h2>
      </div>
      {slots?.openSearch && (
        <button
          type="button"
          className="b-nav-search"
          aria-keyshortcuts={searchKeys === "⌘K" ? "Meta+K" : "Control+K"}
          onClick={slots.openSearch}
        >
          <SearchIcon />
          <span>Search settings</span>
          <kbd aria-hidden="true">{searchKeys}</kbd>
        </button>
      )}
      {settingsGroupsOn(engine, shown).map(([group, entries]) => (
        <div
          key={group}
          className="b-nav-group"
          role="group"
          aria-labelledby={`settings-group-${group}`}
        >
          <h3 id={`settings-group-${group}`}>{group}</h3>
          {entries.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="b-nav-item"
              aria-current={id === section ? "page" : undefined}
              aria-describedby={id === "updates" ? "settings-version-said" : undefined}
              onClick={() => setSection(id)}
            >
              <SectionIcon id={id} engine={engine} />
              <span>{sectionName(id, label)}</span>
              {id === "updates" && (
                <>
                  <span className="b-nav-version" data-testid="settings-version" aria-hidden="true">
                    {footVersion}
                  </span>
                  <span id="settings-version-said" hidden>
                    Version {footVersion}
                  </span>
                </>
              )}
              <ChevronIcon className="b-nav-chevron" />
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
  const sectionPart = (
    <section
      className="b-section b-settings"
      aria-labelledby="b-section-title"
      data-testid="settings"
      ref={sectionRef}
    >
      {content}
      {section !== "updates" && announcer}
    </section>
  );

  return (
    <OpenOpenClawUpdates.Provider value={openOpenClaw}>
      <CloseSettings.Provider value={onClose}>
        {slots?.nav && slots.pane ? (
          <>
            {createPortal(nav, slots.nav)}
            {createPortal(sectionPart, slots.pane)}
          </>
        ) : (
          // No rail to stand in: the two panes over the whole window.
          <div className="b-settings-page" data-pane={pane}>
            {nav}
            {sectionPart}
          </div>
        )}
      </CloseSettings.Provider>
    </OpenOpenClawUpdates.Provider>
  );
}

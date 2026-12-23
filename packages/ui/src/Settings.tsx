// Settings, opened with the rail's gear or Cmd/Ctrl+, (bots.md section 7). A page, not a window:
// the rail's list of bots gives way to "Back to chats" and the list of sections, and the chosen
// section stands where the chat was. A section is rows; a row that holds more opens a page one
// level down, with a way back. It opens on Usage (Accounts on a gateway). Escape, or Back to
// chats, goes back to the chats, and focus returns to where it was. Where there is no rail (the
// connection screen) it is the same two panes over the whole window.

import type { AccountsState, Bot, ConnectionState, HostInfo } from "@clawtrate/core";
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
import { filledUpdate, shownUpdateAction, Updates } from "./Updates.tsx";
import { versionLabel } from "./version-label.ts";
import { InfoCard, InfoTip } from "./InfoTip.tsx";
import { useBridge, useClawtrateState, useCommand } from "./bridge.tsx";
import { DICTATION_WORDS } from "./dictation.ts";
import { useSpeechOn } from "./Dictation.tsx";
import { useAccountsSection, type SectionView } from "./bots/AccountsSection.tsx";
import { useProvidersSection } from "./bots/ProvidersSection.tsx";
import { defaultModelName } from "./bots/ModelsSection.tsx";
import { useOpenClawPages } from "./bots/OpenClawSection.tsx";
import { useUsageSection } from "./usage/UsageSection.tsx";
import { useUsagePage } from "./settings/UsagePage.tsx";
import { shownAccounts, useAppAccessSection } from "./connections/AppAccess.tsx";
import { ACCESS_WORDS } from "./connections/words.ts";
import { useEngineMachines, type Machine } from "./setup/MachinesSection.tsx";
import { MACHINES_WORDS } from "./setup/machine-words.ts";
import { AllowedSection } from "./bots/AllowedSection.tsx";
import { ComputerUsePage, computerUseGone, computerUseShown } from "./settings/ComputerUsePage.tsx";
import { QuietHoursRow } from "./bots/NotificationsRow.tsx";
import { useAnnouncer } from "./bots/parts.tsx";
import { ALLOWED_LABEL } from "./bots/rule-words.ts";
import { useLastVerified, useMachineChange } from "./machine-change.ts";
import "./bots/bots.css";
import {
  OPENCLAW_UPDATES_HEADING,
  OpenOpenClawUpdates,
  UpdatesWithOpenClaw,
} from "./bots/UpdateOpenClaw.tsx";
import { machineName } from "./format.ts";
import { useShowCommands, useShowThinking } from "./preferences.ts";
import { AppearanceModes, AppearanceSection } from "./appearance/AppearanceSection.tsx";
import { CloseSettings } from "./settings-close.ts";
import { PanelBoundary } from "./PanelBoundary.tsx";
import { CreditsPane } from "./CreditsPane.tsx";
import { PageActionSlot, TitleRow } from "./settings/parts.tsx";
import {
  BackIcon,
  BellIcon,
  BlocksIcon,
  ChevronIcon,
  CommandIcon,
  DevicesIcon,
  NodesIcon,
  PaletteIcon,
  RefreshIcon,
  ScreenIcon,
  SearchIcon,
  SettingsIcon,
  ShieldIcon,
  TrendIcon,
  WaveIcon,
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
  type SettingsSection,
} from "./settings-meta.ts";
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
    case "access":
      return <NodesIcon />;
    case "usage":
      return <TrendIcon />;
    case "gateway":
      return engine ? <DevicesIcon /> : <ShieldIcon />;
    case "allowed":
      return <ShieldIcon />;
    case "computer-use":
      return <ScreenIcon />;
    case "general":
      return <SettingsIcon />;
    case "appearance":
      return <PaletteIcon />;
    case "notifications":
      return <BellIcon />;
    case "voice":
      return <WaveIcon />;
    case "updates":
      return <RefreshIcon />;
    // Not the gear: that is the Settings button's own mark (#3888).
    case "advanced":
      return <CommandIcon />;
  }
}

/** A page one level down: the section whose row opens it, and its heading. */
export type SettingsPage = "models" | "credits";
export const SETTINGS_PAGES: Record<SettingsPage, [Section, string]> = {
  models: ["accounts", "Default model"],
  credits: ["advanced", "Credits and licenses"],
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
 * A row with a switch kept on this device, off by default, that changes what the conversation or
 * the lists show (conversation.md, 7.11). It applies at once; its explanation is behind its "i".
 */
function SwitchRow({
  id,
  label,
  line,
  note,
  on,
  onToggle,
}: {
  id: string;
  label: string;
  /** One grey line under the name, on a card. */
  line?: string;
  note: string;
  on: boolean;
  onToggle: () => void;
}) {
  const name = (
    <span>
      <span id={`${id}-label`}>{label}</span>
      <InfoTip id={`${id}-note`} about={label} />
    </span>
  );
  return (
    <>
      <div className="b-row">
        {line ? (
          <span className="b-row-main">
            {name}
            <small>{line}</small>
          </span>
        ) : (
          name
        )}
        <button
          type="button"
          className="b-switch"
          role="switch"
          aria-checked={on}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-note`}
          data-testid={id}
          onClick={onToggle}
        />
      </div>
      <InfoCard id={`${id}-note`}>{note}</InfoCard>
    </>
  );
}

/** "Show thinking" and "Show commands", both off by default (conversation.md, 7.11). */
function ShownSwitches({ announce }: { announce: (text: string) => void }) {
  const [commands, setCommands] = useShowCommands();
  const [thinking, setThinking] = useShowThinking();
  return (
    <>
      <SwitchRow
        id="show-thinking"
        label="Show thinking"
        line="A bot's reasoning, when its model shares it."
        note="Shows a bot's reasoning: Thought lines in the conversation, and its thinking while it works."
        on={thinking}
        onToggle={() => {
          setThinking(!thinking);
          announce(thinking ? "Thinking hidden" : "Thinking shown");
        }}
      />
      <SwitchRow
        id="show-commands"
        label="Show commands"
        line="Each action a bot takes, in the chat. Off, you see only what it says and asks."
        note="When on, each action shows as a card with its command or call, in the chat and in the Computer tab."
        on={commands}
        onToggle={() => {
          setCommands(!commands);
          announce(commands ? "Commands hidden" : "Commands shown");
        }}
      />
    </>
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

/** Dictate, on a host where it is the person's choice: off until they turn it on. */
function DictateSwitch({ announce }: { announce: (text: string) => void }) {
  const speech = useBridge().speech;
  const on = useSpeechOn(speech);
  const choice = speech?.choice;
  const words = DICTATION_WORDS.choice;
  // Said once the host has answered: what the switch then shows, not what was asked for.
  useEffect(
    () => choice?.subscribe(() => announce(choice.on() ? words.on : words.off)),
    [choice, announce, words],
  );
  if (!choice) return null;
  return (
    <SwitchRow
      id="dictate-switch"
      label={words.name}
      line={words.line}
      note={words.note}
      on={on}
      onToggle={() => choice.set(!on)}
    />
  );
}

/**
 * How long a bot's turn may run before Clawtrate stops it, in minutes; 50 by default (F-100),
 * edited in place on its row.
 */
function TurnLimitRow({ announce }: { announce: (text: string) => void }) {
  const send = useCommand();
  const state = useClawtrateState();
  const minutes = state.turnLimitMinutes ?? 50;
  // On the engine the limit is the engine's, for every turn whichever device started it.
  const engine = state.connection.engine === true;
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const next = Number(draft);
    if (!Number.isInteger(next) || next < 1 || next > 1440) {
      setError("Use a whole number of minutes from 1 to 1440.");
      return;
    }
    setError(null);
    setDraft(null);
    if (next === minutes) return;
    void send({ type: "setTurnLimit", minutes: next }).then(
      () => announce(`Replies stop after ${next} minutes`),
      (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)),
    );
  };
  return (
    <>
      <div className="b-row">
        <span className="b-row-main">
          <span>
            <label htmlFor="turn-limit-input" id="turn-limit-label">
              Stop a reply that runs longer than
            </label>
            <InfoTip id="turn-limit-note" about="stopping a long reply" />
          </span>
          <small>
            {engine
              ? "For every bot, whichever device started the reply."
              : "For replies started on this device."}
          </small>
        </span>
        <span className="turn-limit-field">
          <input
            id="turn-limit-input"
            className="input"
            type="number"
            inputMode="numeric"
            min={1}
            max={1440}
            step={1}
            value={draft ?? String(minutes)}
            data-testid="turn-limit"
            // Its unit is part of its name: "minutes" beside it is hidden from a screen reader.
            aria-labelledby="turn-limit-label turn-limit-unit"
            aria-describedby="turn-limit-note"
            aria-invalid={error ? true : undefined}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") commit();
              // An edit Escape drops puts the saved value back, and Settings stays open.
              if (event.key === "Escape" && draft !== null) {
                event.preventDefault();
                setDraft(null);
                setError(null);
              }
            }}
          />
          <span aria-hidden="true" id="turn-limit-unit">
            minutes
          </span>
        </span>
      </div>
      <InfoCard id="turn-limit-note">
        {engine
          ? `At the limit Clawtrate stops the reply so it doesn't hang. The reply ends with a note naming the limit; send a message to pick up where it left off. It applies to every reply on ${machineName(state.connection)}, whichever device started it.`
          : "At the limit Clawtrate asks the gateway to stop the reply, so it doesn't hang. Once the gateway confirms, the reply ends with a note naming the limit. Send a message to pick up where it left off. It applies to replies this device starts."}
      </InfoCard>
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
    </>
  );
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
  initialRow = null,
  atOpenClaw = false,
  updateReading,
  onClose,
  onOpenBot = null,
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
  /** With `initialSection`: the row it opens at, by its test id, with focus on its control. */
  initialRow?: string | null;
  /** With `initialSection` "updates": open at its OpenClaw section, with focus on its heading. */
  atOpenClaw?: boolean;
  updateReading: ReturnType<typeof useDesktopUpdateSnapshot>;
  /** Back to the chats (or the connection screen). */
  onClose: () => void;
  /** Closes Settings and opens a bot's own conversation; null when the shell isn't shown. */
  onOpenBot?: ((botId: string) => void) | null;
}) {
  const slots = useContext(SettingsSlotsContext);
  // Settings is two parts, the list and the section: in the shell they stand in different places.
  const navRef = useRef<HTMLElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const parts = () => [navRef.current, sectionRef.current];
  /** The first element in Settings that matches: the section's first, then the list's. */
  const find = (selector: string) =>
    sectionRef.current?.querySelector<HTMLElement>(selector) ??
    navRef.current?.querySelector<HTMLElement>(selector) ??
    null;
  const holdsFocus = () => parts().some((part) => part?.contains(document.activeElement));
  const engine = connection.engine === true;
  // Connections: the engine's owner alone has accounts, and the section once there is one.
  const googleAccounts = useClawtrateState().connections?.accounts;
  const accessShown = engine && shownAccounts(googleAccounts) !== null;
  // A page is listed only where it has something in it: notifications and Dictate are the host's.
  const bridge = useBridge();
  const shown = {
    access: accessShown,
    computerUse: computerUseShown(useClawtrateState()),
    notifications: bridge.notifications !== undefined,
    voice: bridge.speech?.choice !== undefined,
  };
  const [section, setSectionState] = useState<Section>(
    () => initialSection ?? (engine ? "usage" : "accounts"),
  );
  // The bots now live where none can use a Mac: its page goes, and Settings shows its first one.
  const computerUseLeft = computerUseGone(useClawtrateState());
  if (section === "computer-use" && computerUseLeft) setSectionState(engine ? "usage" : "accounts");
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
  const setSection = (next: Section, phone = false, fromUsage: string | null = null) => {
    // Focus the mounted heading during navigation, before the next key can reach a control.
    flushSync(() => {
      setSectionState(next);
      setFromUsage(fromUsage === null ? null : { account: fromUsage });
      setPageState(null);
      setPane("section");
      if (phone) setPhoneAsk((n) => n + 1);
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
      <BackIcon />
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
      <BackIcon />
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
    onUsage: () => setSection("usage"),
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
    onOpenAccount: (account) => setSection("accounts", false, account),
  });
  const appAccess = useAppAccessSection({
    bots,
    back: toNav,
    announce,
    shown: sectionShown && section === "access",
  });
  const pageBack = (
    <button
      type="button"
      className="icon-button b-back"
      data-variant="quiet"
      aria-label={`Back to ${sectionName(section, SETTINGS_SECTIONS.find(([id]) => id === section)?.[1] ?? ACCESS_WORDS.section)}`}
      onClick={closePage}
    >
      <BackIcon />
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
    phoneAsk,
  });

  // This copy's version, beside Updates in the list and on its page. A Beta build numbered with
  // three numbers shows its channel beside the number, as Updates does (F-561).
  const footVersion = versionLabel(info.version, info.runningTrack ?? null);
  const sectionView = (): SectionView => {
    if (page !== null) {
      const title = SETTINGS_PAGES[page][1];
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
            <div className="settings-cards settings-general">
              <h4 className="b-group">Conversation</h4>
              <div className="facts settings-card">
                <TurnLimitRow announce={announce} />
              </div>
            </div>
          ),
          foot: null,
        };
      case "notifications":
        return {
          title: "Notifications",
          back: toNav,
          body: (
            <div className="settings-cards settings-notifications">
              <QuietHoursRow announce={announce} />
            </div>
          ),
          foot: null,
        };
      case "voice":
        return {
          title: "Voice",
          back: toNav,
          body: (
            <div className="settings-cards settings-voice">
              <div className="facts settings-card">
                <DictateSwitch announce={announce} />
              </div>
            </div>
          ),
          foot: null,
        };
      case "appearance":
        return { title: "Appearance", back: toNav, body: <AppearanceSection />, foot: null };
      case "usage":
        return engine ? usagePage : usageSection;
      case "access":
        return appAccess;
      case "computer-use":
        return {
          title: COMPUTER_USE_TITLE,
          back: toNav,
          body: <ComputerUsePage announce={announce} openBot={onOpenBot} />,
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
            <UpdatesWithOpenClaw
              filled={
                filledUpdate(shownUpdateAction(updateReading.snapshot, updateReading.pending)) ===
                "openclaw"
              }
              app={
                <Updates
                  waitingMessages={waitingMessages}
                  version={footVersion}
                  {...updateReading}
                />
              }
            />
          ),
        };
      case "gateway":
        if (!engine) return { title: "Gateway", back: toNav, body: null, foot: null };
        // Your iPhone, first on the list of computers: it opens the bots' computer at its code.
        if (enginePane.back !== toNav) return enginePane;
        return {
          ...enginePane,
          body: (
            <>
              <div className="facts settings-card settings-your-phone">
                <OpenRow
                  name={MACHINES_WORDS.yourPhone}
                  testId="settings-your-phone"
                  onOpen={() => setSection("gateway", true)}
                />
              </div>
              {enginePane.body}
            </>
          ),
        };
      // Show thinking and Show commands, in a section of their own after Updates (#3888), with
      // the credits.
      case "advanced":
        return {
          title: "Advanced",
          back: toNav,
          foot: null,
          body: (
            <div className="settings-cards settings-advanced">
              <div className="facts settings-card">
                <ShownSwitches announce={announce} />
                <OpenRow
                  name={SETTINGS_PAGES.credits[1]}
                  page="credits"
                  onOpen={() => openPage("credits")}
                  testId="credits-open"
                />
              </div>
            </div>
          ),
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

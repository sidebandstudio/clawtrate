// Settings, opened with Cmd/Ctrl+, from any screen (bots.md section 7). Two
// panes: the list of six sections, and the chosen one. A section is rows; a row
// that holds more opens a page one level down, with a way back. Accounts comes
// first; the Gateway opens on the connection and its one action, with the
// connection's facts on its Details page. A modal dialog: focus stays inside it,
// Escape closes it, and focus returns to where it was.

import {
  LOCAL_ROUTE_ONLY,
  type AccountsState,
  type Bot,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { useDesktopUpdateSnapshot } from "./update-reading.ts";
import { filledUpdate, shownUpdateAction, Updates } from "./Updates.tsx";
import { versionLabel } from "./version-label.ts";
import { InfoCard, InfoTip } from "./InfoTip.tsx";
import { useClawtrateState, useCommand } from "./bridge.tsx";
import { useAccountsSection, type SectionView } from "./bots/AccountsSection.tsx";
import { useProvidersSection } from "./bots/ProvidersSection.tsx";
import { RUNS_ON_WORDS } from "./bots/runs-on-words.ts";
import { defaultModelName } from "./bots/ModelsSection.tsx";
import { useOpenClawPages } from "./bots/OpenClawSection.tsx";
import { useUsageSection } from "./usage/UsageSection.tsx";
import { useMachinesSection } from "./machines/Machines.tsx";
import { MACHINES_WORDS } from "./setup/machine-words.ts";
import { useEngineMachines } from "./setup/MachinesSection.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { recall, remember } from "./bots/memory.ts";
import { QuietHoursRow } from "./bots/NotificationsRow.tsx";
import { useAnnouncer } from "./bots/parts.tsx";
import "./bots/bots.css";
import {
  OPENCLAW_UPDATES_HEADING,
  OpenOpenClawUpdates,
  UpdatesWithOpenClaw,
} from "./bots/UpdateOpenClaw.tsx";
import { failureTitle } from "./ConnectScreen.tsx";
import { gatewayRowName, machineName } from "./format.ts";
import { useShowCommands, useShowThinking } from "./preferences.ts";
import { DeviceRequestsList } from "./DeviceApproval.tsx";
import { PanelBoundary } from "./PanelBoundary.tsx";
import { CreditsPane } from "./CreditsPane.tsx";
import { BackIcon, ChevronIcon, CloseIcon } from "./icons.tsx";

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

/**
 * The Gateway's first row: its state in words and its one action. Disconnect while connected or
 * trying again by itself, which stops the retries; Reconnect once it is stopped or failed and not
 * retrying; neither before there is anything to connect to.
 */
export function gatewayRow(connection: ConnectionState): {
  words: string;
  action: "retry" | "suspend" | null;
} {
  const state = gatewayState(connection);
  const trying =
    connection.status === "connected" ||
    connection.status === "connecting" ||
    connection.status === "reconnecting";
  if (trying)
    return { words: state === "Offline" ? "Offline, trying again" : state, action: "suspend" };
  return {
    words: state,
    action: state === "Offline" || state === "Disconnected" ? "retry" : null,
  };
}

/** The pane's error line: pairing rejected or expired, unreachable, protocol incompatible. */
export function gatewayProblem(
  connection: ConnectionState,
): { title: string; message: string } | null {
  const error = connection.error;
  if (!error) return null;
  if (error.code === "PROTOCOL_MISMATCH") {
    return { title: "This gateway speaks another protocol", message: error.message };
  }
  if (error.code === "PAIRING_ENDED") {
    return { title: failureTitle(error.code), message: error.message };
  }
  if (connection.status === "connected") return null;
  // This computer's check refused the connection, or the address is This computer's own:
  // nothing was unreachable, and no credential went.
  if (error.code === "LOCAL_UNVERIFIED" || error.code === LOCAL_ROUTE_ONLY)
    return {
      title: "Not connected",
      message: [error.message, error.hint].filter(Boolean).join(" "),
    };
  return {
    title: "Can't reach the gateway",
    message: [error.message, error.hint].filter(Boolean).join(" "),
  };
}

export type SettingsSection = "accounts" | "general" | "computer" | "usage" | "gateway" | "updates";
type Section = SettingsSection;
/** The sections Settings registers, in its order, each with the line search shows for it. */
export const SETTINGS_SECTIONS: Array<[Section, string, string]> = [
  ["accounts", "Accounts", "Provider accounts the bots run on, and the default model"],
  ["general", "General", "Thinking, commands, the turn time limit, other chats and quiet hours"],
  ["computer", "Computer", "The machines the bots run on, and paired devices"],
  ["usage", "Usage", "Tokens, cost and warning budgets"],
  ["gateway", "Gateway", "The connection to the gateway"],
  ["updates", "Updates", "Clawtrate's own updates, and OpenClaw's on the gateway"],
];

/**
 * A section's name as Settings shows it: on the engine, the section that stands in the Gateway's
 * place is the machines the bots live on, named Machines, and Accounts is Providers.
 */
export const sectionNameOn = (engine: boolean, id: SettingsSection, name: string) =>
  !engine
    ? name
    : id === "gateway"
      ? MACHINES_WORDS.name
      : id === "accounts"
        ? RUNS_ON_WORDS.section
        : name;

/** A page one level down: the section whose row opens it, and its heading. */
export type SettingsPage = "models" | "otherchats" | "details" | "credits";
export const SETTINGS_PAGES: Record<SettingsPage, [Section, string]> = {
  models: ["accounts", "Default model"],
  otherchats: ["general", "Other chats"],
  details: ["gateway", "Details"],
  credits: ["updates", "Credits and licenses"],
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
  error = null,
  testId = id,
}: {
  id: string;
  label: string;
  /** One grey line under the name, on a card. */
  line?: string;
  note: string;
  on: boolean;
  onToggle: () => void;
  error?: string | null;
  testId?: string | undefined;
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
          data-testid={testId}
          onClick={onToggle}
        />
      </div>
      <InfoCard id={`${id}-note`}>{note}</InfoCard>
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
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
        line="Each action a bot takes, as its own card."
        note="Shows each action as its own card with its command or call, in the conversation and the Computer tab."
        on={commands}
        onToggle={() => {
          setCommands(!commands);
          announce(commands ? "Commands hidden" : "Commands shown");
        }}
      />
    </>
  );
}

/** One of Other chats' switches: kept by the host, which may refuse a change. */
function HostSwitch({
  id,
  label,
  note,
  on,
  command,
  said,
  announce,
  testId,
}: {
  id: string;
  testId?: string;
  label: string;
  note: string;
  on: boolean;
  command: (on: boolean) => Parameters<ReturnType<typeof useCommand>>[0];
  /** What is announced once it is on, and once it is off. */
  said: [string, string];
  announce: (text: string) => void;
}) {
  const send = useCommand();
  const [error, setError] = useState<string | null>(null);
  const toggle = () => {
    const next = !on;
    setError(null);
    void send(command(next)).then(
      () => announce(next ? said[0] : said[1]),
      (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)),
    );
  };
  return (
    <SwitchRow
      id={id}
      testId={testId}
      label={label}
      note={note}
      on={on}
      onToggle={toggle}
      error={error}
    />
  );
}

/**
 * Other chats: whether chats from Discord, Telegram and other channels are listed (F-519),
 * whether sessions other tools opened are (F-563), and whether the gateway's own bot is in the
 * sidebar (F-562). All off by default, and kept by the host.
 */
function OtherChatsPane({ announce }: { announce: (text: string) => void }) {
  const state = useClawtrateState();
  return (
    <div className="facts">
      <HostSwitch
        id="channel-chats"
        label="Chats from channels"
        note="Chats that reach a bot through Discord, Telegram, Slack, iMessage, WhatsApp, Signal or another channel. While it's off they stay out of the task list, its previews and its unread marks. A bot's main conversation always shows, with any channel messages the gateway puts in it."
        on={state.showChannelChats === true}
        command={(on) => ({ type: "setShowChannelChats", on })}
        said={["Channel chats shown", "Channel chats hidden"]}
        announce={announce}
      />
      <HostSwitch
        id="other-tools"
        testId="other-tool-sessions"
        label="Sessions other tools started"
        note="Sessions an API client, a scheduled routine or another tool started with a bot. While it's off they stay out of the task list, its previews and its unread marks. A routine's runs open from Routines, and one waiting for your approval or answer always shows."
        on={state.showOtherToolSessions === true}
        command={(on) => ({ type: "setShowOtherToolSessions", on })}
        said={["Sessions from other tools shown", "Sessions from other tools hidden"]}
        announce={announce}
      />
      <HostSwitch
        id="gateway-bot"
        label="The gateway's own bot"
        note="Every gateway has a default bot: channel messages, other tools' calls and scheduled runs that name no bot land on it. While it's off and you have another bot, it stays out of the sidebar unless it is waiting on you."
        on={state.showGatewayBot === true}
        command={(on) => ({ type: "setShowGatewayBot", on })}
        said={["The gateway's own bot shown", "The gateway's own bot hidden"]}
        announce={announce}
      />
    </div>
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
      setError("A turn time limit is a whole number of minutes from 1 to 1440.");
      return;
    }
    setError(null);
    setDraft(null);
    if (next === minutes) return;
    void send({ type: "setTurnLimit", minutes: next }).then(
      () => announce(`Turn time limit set to ${next} minutes`),
      (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)),
    );
  };
  return (
    <>
      <div className="b-row">
        <span className="b-row-main">
          <span>
            <label htmlFor="turn-limit-input" id="turn-limit-label">
              Turn time limit
            </label>
            <InfoTip id="turn-limit-note" about="Turn time limit" />
          </span>
          <small>
            {engine
              ? "Stops any bot's turn that runs this long, whichever device started it."
              : "Stops a turn started on this device when it runs this long."}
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
            }}
          />
          <span aria-hidden="true" id="turn-limit-unit">
            minutes
          </span>
        </span>
      </div>
      <InfoCard id="turn-limit-note">
        {engine
          ? `At the limit Clawtrate stops the turn so it doesn't hang. The turn ends with a note naming the limit; send a message to pick up where it left off. It applies to every turn on ${machineName(state.connection)}, whichever device started it.`
          : "At the limit Clawtrate asks the gateway to stop the turn, so it doesn't hang. Once the gateway confirms, the turn ends with a note naming the limit. Send a message to pick up where it left off. It applies to turns this device starts."}
      </InfoCard>
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
    </>
  );
}

/** ⌘, opens on the section last shown, Accounts the first time. */
const SHOWN_LAST = "settings-section";

/** The gateway row's one action; what failed is said under the row. */
function GatewayConnectionButton({
  action,
  onFailed,
}: {
  action: "retry" | "suspend";
  onFailed: (failure: string | null) => void;
}) {
  const send = useCommand();
  const reconnect = action === "retry";
  const apply = () => {
    onFailed(null);
    void send({ type: action }).then(
      () => onFailed(null),
      () =>
        onFailed(
          reconnect
            ? "Could not reconnect to this gateway."
            : "Could not disconnect from this gateway.",
        ),
    );
  };
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      data-variant={reconnect ? "primary" : undefined}
      onClick={apply}
    >
      {reconnect ? "Reconnect" : "Disconnect"}
    </button>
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
  /** The section to open on; otherwise the one shown last. */
  initialSection: Section | null;
  /** With `initialSection` "accounts": the subscription whose page it opens on. */
  initialAccount?: string | null;
  /** With `initialSection` "updates": open at its OpenClaw section, with focus on its heading. */
  atOpenClaw?: boolean;
  updateReading: ReturnType<typeof useDesktopUpdateSnapshot>;
  onClose: () => void;
  /** Closes Settings and opens a bot's own conversation; null when the shell isn't shown. */
  onOpenBot?: ((botId: string) => void) | null;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const engine = connection.engine === true;
  const [chosenSection, setSectionState] = useState<Section>(
    () => initialSection ?? recall<Section>(SHOWN_LAST) ?? "accounts",
  );
  // Computer is the gateway's machines and devices: on the engine, Machines is the section that
  // stands in the Gateway's place.
  const section = engine && chosenSection === "computer" ? "gateway" : chosenSection;
  const sectionName = (id: Section, name: string) => sectionNameOn(engine, id, name);
  const [page, setPageState] = useState<SettingsPage | null>(null);
  // On a phone the list comes first; a section replaces it.
  const [pane, setPane] = useState<"nav" | "section">(initialSection ? "section" : "nav");
  const narrow = useNarrow();
  const sectionShown = pane === "section" || !narrow;
  const [announcer, announce] = useAnnouncer();
  const setSection = (next: Section) => {
    remember(SHOWN_LAST, next);
    // Focus the mounted heading during navigation, before the next key can reach a control.
    flushSync(() => {
      setSectionState(next);
      setPageState(null);
      setPane("section");
    });
    dialogRef.current?.querySelector<HTMLElement>("#b-section-title")?.focus();
  };
  /** A page one level down, with focus on its heading; back, with focus on the row that opened it. */
  const openPage = (next: SettingsPage) => {
    flushSync(() => setPageState(next));
    dialogRef.current?.querySelector<HTMLElement>("#b-section-title")?.focus();
  };
  const closePage = () => {
    const was = page;
    flushSync(() => setPageState(null));
    (
      dialogRef.current?.querySelector<HTMLElement>(`[data-page="${was}"]`) ??
      dialogRef.current?.querySelector<HTMLElement>("#b-section-title")
    )?.focus();
  };
  const [connectionFailure, setConnectionFailure] = useState<{
    url: string | null;
    text: string;
  } | null>(null);
  const gatewayUrl = connection.gatewayUrl;
  const state = gatewayState(connection);
  const problem = gatewayProblem(connection);
  const { action: rowAction, words: rowState } = gatewayRow(connection);
  const deviceName =
    info.deviceName ?? (info.kind === "desktop" ? "Clawtrate Desktop" : "Clawtrate Web");
  /** Settings › Updates' OpenClaw section, brought into view with focus on its heading. */
  const toOpenClaw = () => {
    const heading = dialogRef.current?.querySelector<HTMLElement>(`#${OPENCLAW_UPDATES_HEADING}`);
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

  useEffect(() => {
    const dialog = dialogRef.current;
    if (atOpenClaw && toOpenClaw()) return;
    const close = [...(dialog?.querySelectorAll<HTMLElement>(".settings-close") ?? [])].find(
      (each) => each.getClientRects().length > 0,
    );
    close?.focus();
    // On open only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // An action replaces its own button (Disconnect gives way to Reconnect, and
  // back), which drops focus out of the dialog. Put it on the action that took
  // its place, or on Close, so focus and Escape stay in the dialog.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.contains(document.activeElement)) return;
    (
      dialog.querySelector<HTMLElement>(".settings-actions .button") ??
      dialog.querySelector<HTMLElement>(".settings-close")
    )?.focus();
  });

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
        requestAnimationFrame(() =>
          dialogRef.current
            ?.querySelector<HTMLElement>('.b-nav-item[aria-current="page"]')
            ?.focus(),
        );
      }}
    >
      <BackIcon />
    </button>
  );
  const closeButton = (
    <button
      type="button"
      className="icon-button b-close settings-close"
      aria-label="Close settings"
      title="Close (Esc)"
      onClick={onClose}
    >
      <CloseIcon />
    </button>
  );

  const accountsSection = useAccountsSection({
    refreshOnOpen: section !== "updates",
    shown: section === "accounts",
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
    onClose,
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
    info,
    announce,
    toNav,
    shown: sectionShown,
  });
  const machinesSection = useMachinesSection({
    active: section === "computer",
    connection,
    info,
    bots,
    announce,
    toNav,
  });
  const pageBack = (
    <button
      type="button"
      className="icon-button b-back"
      data-variant="quiet"
      aria-label={`Back to ${sectionName(section, SETTINGS_SECTIONS.find(([id]) => id === section)![1])}`}
      onClick={closePage}
    >
      <BackIcon />
    </button>
  );
  // The Gateway's first level: this gateway (its state, Details, and its one action), and a failed
  // connection and the devices asking under the card.
  const gatewayName = gatewayRowName(connection);
  const gatewayPane = (
    <div className="settings-cards">
      <h4 className="b-group">This gateway</h4>
      <div className="facts settings-card">
        <div className="settings-card-row settings-gateway-row">
          <span className="settings-card-text">
            <span className="settings-card-title" title={gatewayName}>
              {gatewayName}
            </span>
          </span>
          <span className="settings-state" data-testid="gateway-state">
            <span className="status-dot" data-status={dot} aria-hidden="true" />
            {rowState}
          </span>
          <button
            type="button"
            className="settings-card-open settings-card-more"
            data-page="details"
            onClick={() => openPage("details")}
          >
            Details
            <ChevronIcon />
          </button>
        </div>
        {rowAction && (
          <div className="settings-card-row">
            <span className="settings-card-text">
              <span className="settings-card-title">
                {rowAction === "retry" ? "Reconnect" : "Disconnect"}
              </span>
              {rowAction === "suspend" && <small>Stop using this gateway on this device.</small>}
            </span>
            <span className="settings-actions">
              <GatewayConnectionButton
                action={rowAction}
                onFailed={(text) =>
                  setConnectionFailure(text === null ? null : { url: gatewayUrl, text })
                }
              />
            </span>
          </div>
        )}
      </div>
      {connectionFailure?.url === gatewayUrl && (
        <div className="form-error" role="alert">
          {connectionFailure.text}
        </div>
      )}
      {problem && (
        <div className="form-error" role="alert" data-testid="gateway-problem">
          <strong>{problem.title}</strong>
          {problem.message}
        </div>
      )}
      {/* Devices waiting for approval (setup-effortless.md §5). */}
      <DeviceRequestsList />
    </div>
  );

  // Details: everything else about the connection, for when it is asked for.
  const detailsPane = (
    <>
      <dl className="facts" data-testid="gateway-facts">
        <div>
          <dt>Address</dt>
          <dd title={connection.gatewayUrl ?? undefined}>{connection.gatewayUrl ?? "None yet"}</dd>
        </div>
        <div>
          <dt>This device</dt>
          <dd>
            {deviceName}
            {connection.deviceId ? ` · ${connection.deviceId.slice(0, 8)}` : ""}
          </dd>
        </div>
        <div>
          <dt>Granted scopes</dt>
          <dd data-testid="granted-scopes" className="b-wrap-value">
            {connection.status === "connected" && connection.scopes.length > 0
              ? connection.scopes.join(", ")
              : "None while not connected"}
          </dd>
        </div>
        {connection.serverVersion && (
          <div>
            <dt>Gateway</dt>
            <dd>
              OpenClaw {connection.serverVersion}
              {connection.protocol !== null ? ` · protocol ${connection.protocol}` : ""}
            </dd>
          </div>
        )}
      </dl>
    </>
  );

  // On the engine this section is Machines: where the bots live, the other machines, and phones.
  const enginePane = useEngineMachines({
    active: engine && section === "gateway" && page === null,
    connection,
    hereState: (
      <span className="settings-state" data-testid="gateway-state">
        <span className="status-dot" data-status={dot} aria-hidden="true" />
        {connection.status === "connected" ? "Running" : rowState}
      </span>
    ),
    toNav,
    onClose,
    announce,
  });

  const sectionView = (): SectionView => {
    if (page !== null) {
      const title = SETTINGS_PAGES[page][1];
      const shown =
        page === "models"
          ? openClawPages.models
          : page === "otherchats"
            ? { body: <OtherChatsPane announce={announce} />, foot: null }
            : page === "credits"
              ? { body: <CreditsPane />, foot: null }
              : { body: detailsPane, foot: null };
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
          // General's first level as cards under their labels: what the conversation shows, then
          // what the bots do, then this device's quiet hours.
          body: (
            <div className="settings-cards settings-general">
              <h4 className="b-group">Conversation</h4>
              <div className="facts settings-card">
                <ShownSwitches announce={announce} />
                <TurnLimitRow announce={announce} />
              </div>
              {/* None of these rows is the engine's. */}
              {!engine && (
                <>
                  <h4 className="b-group">Bots</h4>
                  <div className="facts settings-card">
                    <OpenRow
                      name={SETTINGS_PAGES.otherchats[1]}
                      line="Chats from channels and from other tools."
                      page="otherchats"
                      onOpen={() => openPage("otherchats")}
                    />
                  </div>
                </>
              )}
              <QuietHoursRow announce={announce} />
            </div>
          ),
          foot: null,
        };
      case "computer":
        return machinesSection;
      case "usage":
        return usageSection;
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
                  {...updateReading}
                  last={
                    <OpenRow
                      name={SETTINGS_PAGES.credits[1]}
                      page="credits"
                      onOpen={() => openPage("credits")}
                      testId="credits-open"
                    />
                  }
                />
              }
            />
          ),
        };
      case "gateway":
        return engine
          ? enginePane
          : { title: "Gateway", back: toNav, body: gatewayPane, foot: null };
    }
  };
  const connecting =
    !engine && section === "accounts" && page === null && accountsSection.connect !== null;
  const view = connecting ? null : sectionView();
  // One level down is a page; the list of a section, the level the section list opens.
  const depth = connecting || view?.back !== toNav ? 1 : 0;
  const viewKey = `${section}:${page ?? ""}:${depth}`;
  const [move, setMove] = useState({ key: viewKey, section, depth, dir: "none" });
  if (move.key !== viewKey)
    setMove({ key: viewKey, section, depth, dir: viewMove(move, { section, depth }) });
  const content = (
    <div className="b-view" key={viewKey} data-move={move.key === viewKey ? move.dir : "none"}>
      {view === null ? (
        <PanelBoundary key="accounts-connect">{accountsSection.connect}</PanelBoundary>
      ) : (
        <>
          <header className="b-section-head">
            {view.back}
            <h3 id="b-section-title" tabIndex={-1}>
              {view.title}
            </h3>
          </header>
          <div className="b-section-body">
            <PanelBoundary key={section}>{view.body}</PanelBoundary>
          </div>
          {view.foot && <footer className="b-section-foot">{view.foot}</footer>}
        </>
      )}
    </div>
  );

  // A Beta build numbered with three numbers shows its channel beside the number, as Updates
  // does (F-561).
  const footVersion = versionLabel(info.version, info.runningTrack ?? null);

  return (
    <Dialog kind="settings" labelledBy="settings-title" onClose={onClose} testId="settings">
      <OpenOpenClawUpdates.Provider value={openOpenClaw}>
        <div className="b-settings" data-pane={pane} ref={dialogRef}>
          <nav className="b-nav" aria-label="Settings">
            <div className="b-nav-head">
              <h2 id="settings-title">Settings</h2>
              {closeButton}
            </div>
            {SETTINGS_SECTIONS.filter(([id]) => !engine || id !== "computer").map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="b-nav-item"
                aria-current={id === section ? "page" : undefined}
                onClick={() => setSection(id)}
              >
                {sectionName(id, label)}
                <ChevronIcon />
              </button>
            ))}
            <p className="b-nav-foot" data-testid="settings-version">
              Clawtrate {footVersion}
            </p>
          </nav>
          <section className="b-section" aria-labelledby="b-section-title">
            {closeButton}
            {content}
          </section>
          {section !== "updates" && announcer}
        </div>
      </OpenOpenClawUpdates.Provider>
    </Dialog>
  );
}

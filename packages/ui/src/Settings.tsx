// Settings, opened with Cmd/Ctrl+, from any screen (bots.md section 7). Two
// panes: the list of six sections, and the chosen one. A section is rows; a row
// that holds more opens a page one level down, with a way back. Accounts comes
// first; the Gateway opens on the connection and its one action, with the
// connection's facts on its Details page. A modal dialog: focus stays inside it,
// Escape closes it, and focus returns to where it was.

import { OtherComputerPane, WayInRow } from "./OtherComputer.tsx";
import { ThisMacPhoneCards, ThisMacSharing, wifiOffered } from "./ThisMacPhone.tsx";
import { requestAgentsPage } from "./setup/agents-page.ts";
import { FIRST_RUN_WORDS } from "./setup/first-run-words.ts";
import {
  INTERACTIVE_SCOPES,
  LOCAL_ROUTE_ONLY,
  scopeSatisfied,
  type AccountsState,
  type Bot,
  type BotVoiceAnswer,
  type GatewayStamp,
  type CheckInsState,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import type { useDesktopUpdateSnapshot } from "./update-reading.ts";
import { filledUpdate, shownUpdateAction, Updates } from "./Updates.tsx";
import { BotGuidesPane } from "./BotGuides.tsx";
import { InfoCard, InfoTip } from "./InfoTip.tsx";
import { notAvailableWords } from "./NotAvailable.tsx";
import { useBridge, useClawtrateState, useCommand } from "./bridge.tsx";
import { useAccountsSection, type SectionView } from "./bots/AccountsSection.tsx";
import { defaultModelName } from "./bots/ModelsSection.tsx";
import { OPENCLAW_SETTINGS_NAME, useOpenClawPages } from "./bots/OpenClawSection.tsx";
import { useCheckInsSection } from "./check-ins/CheckIns.tsx";
import { checkInsCount } from "./check-ins/words.ts";
import { useUsageSection } from "./usage/UsageSection.tsx";
import { useMachinesSection } from "./machines/Machines.tsx";
import { RemoveOpenClaw } from "./setup/RemoveOpenClaw.tsx";
import { useSkillsSection } from "./skills/SkillsSection.tsx";
import { ConnectPhoneButton, phoneOffered } from "./ConnectPhone.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { recall, remember } from "./bots/memory.ts";
import { QuietHoursRow } from "./bots/NotificationsRow.tsx";
import { useAnnouncer } from "./bots/parts.tsx";
import "./bots/bots.css";
import { CopyValue } from "./AccessBar.tsx";
import {
  OPENCLAW_UPDATES_HEADING,
  OpenOpenClawUpdates,
  UpdateOpenClawLink,
  UpdatesWithOpenClaw,
  useUpdateLinkLine,
} from "./bots/UpdateOpenClaw.tsx";
import { FullControlAsk, isFullRequest, notGranted } from "./FullControl.tsx";
import { asksReadAtPlain } from "./access.ts";
import { ASKS_READ_LINE, AsksReadNote, CommandLine, failureTitle } from "./ConnectScreen.tsx";
import { gatewayRowName, gatewayTitle } from "./format.ts";
import { useShowCommands, useShowThinking } from "./preferences.ts";
import { useForget } from "./forget.ts";
import { thisComputer, ThisComputerStage } from "./this-computer.ts";
import { DeviceRequestsList } from "./DeviceApproval.tsx";
import { T3CodeConnect, T3CodeRow, useT3CodeWord } from "./bots/T3CodeConnect.tsx";
import { PanelBoundary } from "./PanelBoundary.tsx";
import { CreditsPane } from "./CreditsPane.tsx";
import { BackIcon, ChevronIcon, CloseIcon, ExternalIcon } from "./icons.tsx";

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

/**
 * Whether the connection ended because This computer's check refused it, or the address is
 * This computer's own, on a host that offers This computer: its way on is offered here too.
 */
export function thisComputerWayOn(connection: ConnectionState, info: HostInfo): boolean {
  const code = connection.error?.code;
  return (
    info.setup?.local === true &&
    connection.gatewayUrl !== null &&
    (code === "LOCAL_UNVERIFIED" || code === LOCAL_ROUTE_ONLY)
  );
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
  [
    "general",
    "General",
    "Thinking, commands, the turn time limit, other chats, bot voice, check-ins, skills and quiet hours",
  ],
  ["computer", "Computer", "The machines the bots run on, and paired devices"],
  ["usage", "Usage", "Tokens, cost and warning budgets"],
  ["gateway", "Gateway", "The connection, a phone, T3 Code and OpenClaw's own settings"],
  ["updates", "Updates", "Clawtrate's own updates, and OpenClaw's on the gateway"],
];

/**
 * A section's name as Settings shows it: on the engine, the section that stands in the Gateway's
 * place is the computer the bots run on, named Computer.
 */
export const sectionNameOn = (engine: boolean, id: SettingsSection, name: string) =>
  engine && id === "gateway" ? "Computer" : name;

/** A page one level down: the section whose row opens it, and its heading. */
export type SettingsPage =
  | "models"
  | "otherchats"
  | "voice"
  | "checkins"
  | "skills"
  | "details"
  | "t3"
  | "openclaw"
  | "credits";
export const SETTINGS_PAGES: Record<SettingsPage, [Section, string]> = {
  models: ["accounts", "Default model"],
  otherchats: ["general", "Other chats"],
  voice: ["general", "Bot voice"],
  checkins: ["general", "Check-ins"],
  skills: ["general", "Skills"],
  details: ["gateway", "Details"],
  t3: ["gateway", "T3 Code"],
  openclaw: ["gateway", OPENCLAW_SETTINGS_NAME],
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

/** A row the engine doesn't answer yet: one grey line, which names it, and nothing to press. */
function NotYetRow({ thing }: { thing: string }) {
  return (
    <div className="b-row" data-testid="not-yet">
      <span className="b-row-main">
        <small>{notAvailableWords(thing)}</small>
      </span>
    </div>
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
        At the limit Clawtrate asks the gateway to stop the turn, so it doesn&apos;t hang. Once the
        gateway confirms, the turn ends with a note naming the limit. Send a message to pick up
        where it left off. It applies to turns this device starts.
      </InfoCard>
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
    </>
  );
}

/** Bot voice's grey line on General, when there is no state to say instead. */
const VOICE_LINE = "Asks your bots to talk plainly and kindly.";

/** Where the voice plugin's guide doesn't reach, in its page in Clawtrate's own repository. */
const VOICE_LIMITS =
  "https://github.com/sidebandstudio/clawtrate/blob/main/plugins/clawtrate-voice/README.md#where-the-guide-doesnt-reach";

function VoiceLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      className="button"
      data-variant="quiet"
      data-size="sm"
      href={href}
      target="_blank"
      rel="noreferrer noopener"
    >
      {children} <ExternalIcon />
    </a>
  );
}

/** One of the two hook settings, what it must be, and whether it blocks the hook now. */
function HookSetting({
  name,
  rule,
  permits,
}: {
  name: string;
  rule: string;
  permits: boolean | undefined;
}) {
  return (
    <li data-testid={`bot-voice-${name}`}>
      <code>{name}</code> {rule}
      {permits === undefined ? "" : permits ? " It does." : " It doesn't, so it blocks the hook."}
    </li>
  );
}

/**
 * F-527: the voice plugin's setting, as the gateway reads it back, and whether the gateway
 * permits its prompt hook. Those are separate facts, and neither says that every run got the
 * guide: the gateway doesn't build a system prompt for every run (VOICE_LIMITS). The plugin
 * changes what the bots are asked to do; nothing here rewrites what a bot wrote. The value is
 * read again after every new hello, after the gateway reports a change (the plugin's event, or
 * its plugins changing), and after a save that failed. Until then whatever was read last, a
 * refusal included, is shown as unconfirmed. A gateway without the plugin shows nothing here
 * (#796): every bot already gets the same voice guide from Clawtrate's section in its
 * instructions, and there is nothing a person could do from here until Clawtrate installs its
 * plugins itself.
 */
function useBotVoice({
  canWrite,
  announce,
  shown,
  onOpen,
}: {
  canWrite: boolean;
  announce: (text: string) => void;
  /** General or its Bot voice page is on screen: one reading serves both. */
  shown: boolean;
  onOpen: () => void;
}): { row: ReactNode; page: ReactNode } {
  const bridge = useBridge();
  const { connection, voiceChanges } = useClawtrateState();
  const connected = connection.status === "connected";
  const [stored, setVoice] = useState<BotVoiceAnswer | null>(null);
  // Only the connected gateway's own answer is shown: after a switch, the last one's is dropped.
  // Same identity and same host target, or not this connection's at all (`GatewayStamp`).
  const here = (stamp: GatewayStamp | undefined) =>
    stamp?.gatewayId === connection.gatewayId && stamp.target === connection.target;
  const voice = here(stored?.stamp) ? stored : null;
  // Which read the value shown answers: a new hello, a reported change or a retry asks for another.
  const [readsDone, setReadsDone] = useState<string | null>(null);
  // A failed read, with the read it answered: a newer read, a retry or a switch, hides it.
  const [failedRead, setReadError] = useState<{ message: string; key: string } | null>(null);
  // A refused or lost save, with where its setting was read: shown only on that same connection.
  // `wanted`: what the save asked for. A lost answer may still have been stored, so "Not changed"
  // waits for a read after it that shows the old value.
  const [failedSave, setSaveError] = useState<{
    message: string;
    stamp: GatewayStamp;
    wanted: boolean;
  } | null>(null);
  const saveError = failedSave !== null && here(failedSave.stamp) ? failedSave.message : null;
  // The save on its way, with where its setting was read: it holds back only that same
  // connection's switch, and only its own answer clears it.
  const [pending, setPending] = useState<{ stamp: GatewayStamp } | null>(null);
  const saving = pending !== null && here(pending.stamp);
  // The latest save asked for, and the connection on screen now, for a save's late answer.
  const lastSave = useRef<object | null>(null);
  const shownOn = useRef({ gatewayId: connection.gatewayId, target: connection.target });
  useEffect(() => {
    shownOn.current = { gatewayId: connection.gatewayId, target: connection.target };
  }, [connection.gatewayId, connection.target]);
  const [reads, setReads] = useState(0);
  // Each time the link comes back, the browser's to the host or the host's to the gateway, the
  // read after it is a new one: an answer from before never confirms it.
  const [link, setLink] = useState({ connected, n: 0 });
  if (link.connected !== connected) setLink({ connected, n: link.n + (connected ? 1 : 0) });
  // A new hello, a reported change, a retry, a reconnect or the gateway naming itself: another read.
  const readKey = [
    reads,
    link.n,
    connection.connectedAt ?? "",
    voiceChanges ?? 0,
    connection.gatewayId ?? "",
    connection.target,
  ].join(":");
  const error = failedRead?.key === readKey ? failedRead.message : null;
  // The key now, for a save's answer that arrives after a newer read was asked for.
  const keyNow = useRef(readKey);
  useEffect(() => {
    keyNow.current = readKey;
  }, [readKey]);
  // A save's answer that arrives once General and its page are left belongs to no screen: it is
  // dropped, and what was read is let go, so coming back reads it afresh.
  const mounted = useRef(false);
  // Which visit of General is on screen: a save answers only the visit that asked for it.
  const visit = useRef(0);
  useEffect(() => {
    mounted.current = shown;
    return () => {
      mounted.current = false;
      visit.current += 1;
    };
  }, [shown]);
  const [wasShown, setWasShown] = useState(shown);
  if (wasShown !== shown) {
    setWasShown(shown);
    if (!shown) {
      setVoice(null);
      setReadsDone(null);
      setReadError(null);
      setSaveError(null);
      setPending(null);
    }
  }
  useEffect(() => {
    if (!connected || !shown) return;
    let live = true;
    bridge.invoke({ type: "readBotVoice" }).then(
      (read) => {
        if (!live) return;
        setVoice(read);
        setReadsDone(readKey);
        setReadError(null);
      },
      (failure: unknown) =>
        live &&
        setReadError({
          message: failure instanceof Error ? failure.message : String(failure),
          key: readKey,
        }),
    );
    return () => {
      live = false;
    };
  }, [bridge, readKey, connected, shown]);
  // True while the value shown is the gateway's latest answer to this connection.
  const fresh = readsDone === readKey;
  const confirmed = connected && fresh;
  const change = (on: boolean, stamp: GatewayStamp) => {
    const wanted = on;
    // Bound to the gateway whose setting is on screen: the host refuses it for any other.
    const asked = { key: readKey, stamp };
    setPending(asked);
    lastSave.current = asked;
    setSaveError(null);
    // Superseded once the pane closes or a newer read is asked for: its answer then neither
    // replaces that read nor is announced.
    const askedIn = visit.current;
    const sameVisit = () => mounted.current && visit.current === askedIn;
    const current = () => sameVisit() && keyNow.current === asked.key;
    void bridge.invoke({ type: "setBotVoice", on, stamp: asked.stamp }).then(
      (read) => {
        if (!sameVisit()) return;
        setPending((now) => (now === asked ? null : now));
        if (!current()) return;
        setVoice(read);
        setReadsDone(asked.key);
        if (read.status === "read") announce(`Bot voice ${read.on ? "on" : "off"}`);
      },
      (failure: unknown) => {
        if (!sameVisit()) return;
        setPending((now) => (now === asked ? null : now));
        // A failure is this screen's while it is the latest save on the connection it was made
        // on, even after a newer read: that read may predate what the gateway stored.
        const on = shownOn.current;
        if (
          lastSave.current !== asked ||
          on.gatewayId !== asked.stamp.gatewayId ||
          on.target !== asked.stamp.target
        )
          return;
        // Refused, or the answer was lost: either way, what the gateway holds is read back.
        setSaveError({
          message: failure instanceof Error ? failure.message : String(failure),
          stamp: asked.stamp,
          wanted,
        });
        setReads((n) => n + 1);
      },
    );
  };
  const view = (part: "row" | "page"): ReactNode => {
    const retry = (
      <div className="b-actions">
        <button type="button" className="button" onClick={() => setReads((n) => n + 1)}>
          Try again
        </button>
      </div>
    );

    // General's row when there is no switch to offer: the state in a word, opening the page.
    const openRow = (value: string) => (
      <OpenRow
        name="Bot voice"
        value={value}
        line={VOICE_LINE}
        page="voice"
        onOpen={onOpen}
        testId="bot-voice-row"
      />
    );
    // A read that failed: its line on the row, with Try again, as on the page.
    const readFailedRow = (words: string) => (
      <div className="b-row" data-testid="bot-voice-row">
        <span className="b-row-main">
          <button
            type="button"
            className="settings-row-name"
            data-page="voice"
            aria-label="Bot voice details"
            onClick={onOpen}
          >
            <span>Bot voice</span>
            <ChevronIcon />
          </button>
          <small data-testid="bot-voice-line" role="alert">
            {words}
          </small>
        </span>
        <button
          type="button"
          className="button"
          data-size="sm"
          onClick={() => setReads((n) => n + 1)}
        >
          Try again
        </button>
      </div>
    );
    if (!voice && part === "row")
      return error
        ? readFailedRow("Couldn't read it from the gateway")
        : openRow(connected ? "Reading…" : "Not connected");
    if (!voice)
      return error ? (
        <div className="b-note" data-tone="danger" role="alert" data-testid="bot-voice">
          <div>
            <p>Couldn't read the bots' voice setting. {error}</p>
            {retry}
          </div>
        </div>
      ) : (
        <p className="b-hint" data-testid="bot-voice">
          {connected
            ? "Reading the bots' voice setting from the gateway…"
            : "The bots' voice setting is read once Clawtrate is connected."}
        </p>
      );

    // A gateway that doesn't say which gateway it is: a change can't be tied to it, so none is offered.
    if (stored?.stamp.gatewayId === null && connected && fresh && part === "row")
      return openRow("Not available");
    if (stored?.stamp.gatewayId === null && connected && fresh)
      return (
        <div className="b-note" data-tone="warn" data-testid="bot-voice">
          <div>
            <p data-testid="bot-voice-unidentified">
              The gateway didn't say which gateway it is, so Clawtrate can't tie a change to it. Bot
              voice isn't available on this connection.
            </p>
            {retry}
          </div>
        </div>
      );

    // Whether what follows is the gateway's latest answer, for every kind of answer.
    const freshness = confirmed ? null : (
      <div data-testid="bot-voice-freshness">
        {!connected ? (
          <p className="b-hint">Not connected. This is what the gateway said when last read.</p>
        ) : error ? (
          <>
            <div className="form-error" role="alert">
              Couldn't read the setting again. {error} This is what the gateway said when last read.
            </div>
            {retry}
          </>
        ) : (
          <p className="b-hint">Checking with the gateway. This is what it said when last read.</p>
        )}
      </div>
    );

    // No plugin, or a refusal from a gateway that lists no methods, which is how one without it
    // answers: nothing to show.
    if (voice.status === "missing" || (voice.status === "refused" && voice.advertised === null))
      return null;
    if (voice.status === "refused" && part === "row") return openRow("Not available");
    if (voice.status === "refused")
      return (
        <div className="bot-voice" data-testid="bot-voice" data-confirmed={confirmed}>
          {freshness}
          <div className="b-note" data-tone="warn">
            <div>
              <p data-testid="bot-voice-refused">
                The gateway has Clawtrate's voice plugin, but it won't show this connection the
                setting. The plugin on the gateway may be a different version from the one this
                Clawtrate works with. The gateway said: {voice.message}
              </p>
            </div>
          </div>
        </div>
      );
    const onOff = voice.on ? "On" : "Off";
    const settings = voice.hookSettings;
    if (part === "row") {
      // One grey line at most: what keeps the switch from mattering, or from being pressed.
      // A refused change: the switch stays as the gateway holds it, and the row says so.
      if (error && connected) return readFailedRow("Couldn't check it again");
      // A failed save: "Not changed" once a read after it shows the old value; nothing if it shows
      // the new one, which the gateway stored; until then, what any unconfirmed value says.
      const notChanged =
        saveError !== null && confirmed && failedSave !== null && voice.on !== failedSave.wanted;
      const line = notChanged
        ? `Not changed. ${saveError}`
        : saveError !== null && confirmed
          ? null
          : !confirmed
            ? connected
              ? "Checking with the gateway…"
              : "Not connected"
            : voice.hook !== "allowed"
              ? "The gateway's config blocks it"
              : !canWrite
                ? "Changing it needs write access"
                : VOICE_LINE;
      return (
        <div className="b-row" data-testid="bot-voice-row">
          <span className="b-row-main">
            <button
              type="button"
              className="settings-row-name"
              data-page="voice"
              aria-label="Bot voice details"
              onClick={onOpen}
            >
              <span id="bot-voice-label">Bot voice</span>
              <ChevronIcon />
            </button>
            {line && (
              <small data-testid="bot-voice-line" role={notChanged ? "alert" : undefined}>
                {line}
              </small>
            )}
          </span>
          <button
            type="button"
            className="b-switch"
            role="switch"
            aria-checked={voice.on}
            aria-labelledby="bot-voice-label"
            aria-busy={saving || undefined}
            aria-disabled={saving || undefined}
            disabled={!canWrite || !confirmed}
            data-testid="bot-voice-switch"
            onClick={() => {
              if (!saving) change(!voice.on, voice.stamp);
            }}
          />
        </div>
      );
    }
    return (
      <div className="bot-voice" data-testid="bot-voice" data-confirmed={confirmed}>
        <div className="facts">
          <div className="b-row">
            <span className="b-row-main">
              <span>
                <span id="bot-voice-label">Bot voice</span>
                <InfoTip id="bot-voice-note" about="Bot voice" />
              </span>
              <small data-testid="bot-voice-state">
                {confirmed
                  ? `${onOff}, as the gateway reads it${voice.changedAt === null ? ", by default" : ""}.`
                  : connected
                    ? `${onOff} when last read. Checking with the gateway…`
                    : `${onOff} when last read. Not connected, so it isn't confirmed.`}
              </small>
            </span>
            <button
              type="button"
              className="b-switch"
              role="switch"
              aria-checked={voice.on}
              aria-labelledby="bot-voice-label"
              aria-describedby={canWrite ? "bot-voice-note" : "bot-voice-note bot-voice-write"}
              aria-busy={saving || undefined}
              // Unavailable while its own save is on its way, and still focused.
              aria-disabled={saving || undefined}
              disabled={!canWrite || !confirmed}
              data-testid="bot-voice-switch"
              onClick={() => {
                if (!saving) change(!voice.on, voice.stamp);
              }}
            />
          </div>
        </div>
        <InfoCard id="bot-voice-note">
          While it&apos;s on, a voice guide is added to a bot&apos;s system prompt each time the
          gateway runs the plugin&apos;s hook, if its config permits the hook. The guide asks the
          bots to talk plainly and kindly, with no em dashes.
        </InfoCard>
        {/* Why the switch can't be pressed: status, so it stays in view. */}
        {!canWrite && (
          <p className="b-hint" id="bot-voice-write">
            Changing it needs write access.
          </p>
        )}
        <dl className="facts bot-voice-hook">
          <div>
            <dt>Prompt hook permitted</dt>
            <dd data-testid="bot-voice-hook" className="b-wrap-value">
              {!confirmed ? "Not confirmed yet." : voice.hook === "allowed" ? "Yes" : "No"}
            </dd>
          </div>
        </dl>
        <div className="b-actions bot-voice-limits">
          <VoiceLink href={VOICE_LIMITS}>Where the guide doesn't reach</VoiceLink>
        </div>
        {confirmed && voice.hook !== "allowed" && (
          <div className="b-note" data-tone="warn" data-testid="bot-voice-blocked">
            <div>
              <p>
                The gateway's config doesn't permit the voice plugin's prompt hook, so the plugin
                adds its guide to no bot's system prompt. Under{" "}
                <code>plugins.entries.clawtrate-voice.hooks</code> both of these must permit it:
              </p>
              <ul>
                <HookSetting
                  name="allowConversationAccess"
                  rule="must be true."
                  permits={settings?.allowConversationAccess}
                />
                <HookSetting
                  name="allowPromptInjection"
                  rule="must not be false."
                  permits={settings?.allowPromptInjection}
                />
              </ul>
              <p>Then restart the gateway. Clawtrate doesn't change the gateway's config.</p>
            </div>
          </div>
        )}
        {saveError !== null && (
          <div className="form-error" role="alert">
            {saveError}
          </div>
        )}
        {freshness}
        <details className="b-disclosure" data-testid="bot-voice-guide">
          <summary>
            <ChevronIcon />
            What the guide asks the bots to do
          </summary>
          <div className="b-disclosure-body">
            <pre className="bot-voice-guide">{voice.guide}</pre>
          </div>
        </details>
      </div>
    );
  };
  return { row: view("row"), page: view("page") };
}

/**
 * General's Check-ins row: how many bots check in. Check-ins that can't be drawn fail on their
 * page, where the failure is said, never on General: the row then shows no value.
 */
function checkInsValue(...args: Parameters<typeof checkInsCount>): string | null {
  try {
    return checkInsCount(...args);
  } catch {
    return null;
  }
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
  checkIns,
  bots,
  waitingMessages,
  initialSection,
  atOpenClaw = false,
  updateReading,
  onClose,
  onOpenRoutines = null,
  onOpenBot = null,
}: {
  connection: ConnectionState;
  info: HostInfo;
  accounts: AccountsState;
  checkIns: CheckInsState | undefined;
  bots: readonly Bot[];
  waitingMessages: string;
  /** The section to open on; otherwise the one shown last. */
  initialSection: Section | null;
  /** With `initialSection` "updates": open at its OpenClaw section, with focus on its heading. */
  atOpenClaw?: boolean;
  updateReading: ReturnType<typeof useDesktopUpdateSnapshot>;
  onClose: () => void;
  /** Closes Settings and opens a bot's routines; null when the shell isn't shown. */
  onOpenRoutines?: ((botId: string) => void) | null;
  /** Closes Settings and opens a bot's own conversation; null when the shell isn't shown. */
  onOpenBot?: ((botId: string) => void) | null;
}) {
  const send = useCommand();
  const { engineAgents } = useClawtrateState();
  const dialogRef = useRef<HTMLDivElement>(null);
  const engine = connection.engine === true;
  const [chosenSection, setSectionState] = useState<Section>(
    () => initialSection ?? recall<Section>(SHOWN_LAST) ?? "accounts",
  );
  // Computer is the gateway's machines and devices: on the engine, the computer is the section
  // that stands in the Gateway's place, named Computer.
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
  const { forget, failure: forgetProblem } = useForget();
  const [connectionFailure, setConnectionFailure] = useState<{
    url: string | null;
    text: string;
  } | null>(null);
  const stageThisComputer = useContext(ThisComputerStage);
  const updateLine = useUpdateLinkLine();
  const gatewayUrl = connection.gatewayUrl;
  const state = gatewayState(connection);
  const problem = gatewayProblem(connection);
  const { action: rowAction, words: rowState } = gatewayRow(connection);
  const deviceName =
    info.deviceName ?? (info.kind === "desktop" ? "Clawtrate Desktop" : "Clawtrate Web");
  // Re-pair (F-456): ask the gateway's owner for this device's interactive access. The old
  // authorization keeps working until they approve; then the new one replaces it.
  const upgrade = connection.upgrade;
  const holdsAll =
    connection.status === "connected" &&
    INTERACTIVE_SCOPES.every((scope) => scopeSatisfied(connection.scopes, scope));
  const rePairing = upgrade.status === "requesting" || upgrade.status === "pending";
  // A full pairing's grant is the gateway's limit: nothing asks for more (setup-effortless.md §2).
  const canRePair =
    !info.readOnly &&
    connection.status === "connected" &&
    !holdsAll &&
    !rePairing &&
    !connection.fullPairing;
  const missing = notGranted(connection);
  const narrower =
    missing.length > 0
      ? `OpenClaw granted less than full control. Not granted: ${missing.join(", ")}. This device keeps what was granted.`
      : null;
  const access =
    connection.status === "connected" && (connection.fullPairing || connection.fullOffer !== null)
      ? connection.fullPairing && missing.length === 0
        ? "Full control"
        : "Less than full control"
      : null;
  // Said once when a reconnect changes the access shown, not each render nor when Settings opens.
  // What a connected gateway showed is kept across a disconnect, so the same grant after
  // Reconnect says nothing; another gateway, or one that shows no access, clears what was said.
  const accessSaid = [access && `Access: ${access}.`, narrower].filter(Boolean).join(" ");
  const gateway = connection.gatewayUrl;
  const accessShown = useRef({ gateway, said: accessSaid });
  useEffect(() => {
    const shown = accessShown.current;
    if (shown.gateway !== gateway) {
      accessShown.current = { gateway, said: accessSaid };
      announce("");
      return;
    }
    if (connection.status !== "connected" || shown.said === accessSaid) return;
    accessShown.current = { gateway, said: accessSaid };
    announce(accessSaid);
  }, [gateway, connection.status, accessSaid, announce]);
  const rePairProblem =
    upgrade.status === "rejected"
      ? "The gateway's owner rejected the new pairing. This device keeps its earlier access."
      : upgrade.status === "expired"
        ? "The pairing request expired before it was approved. This device keeps its earlier access."
        : upgrade.status === "error"
          ? `Couldn't re-pair. ${upgrade.error ?? ""}`.trim()
          : null;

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
  const showGatewayBot = useClawtrateState().showGatewayBot === true;
  const openClawPages = useOpenClawPages({
    accounts,
    bots,
    connection,
    info,
    announce,
    allShown: section === "gateway" && page === "openclaw",
    showGatewayBot,
  });
  const botVoice = useBotVoice({
    canWrite: connection.canWrite && !info.readOnly,
    announce,
    // Only while General or its page is on screen: on a phone, the section list ends the visit.
    shown: !engine && sectionShown && section === "general" && (page === null || page === "voice"),
    onOpen: () => openPage("voice"),
  });
  // Bot voice opened, then the read says the gateway has no plugin: the page would be empty, so
  // it goes back to General, where the row is gone too.
  const [wentBack, setWentBack] = useState(0);
  if (section === "general" && page === "voice" && botVoice.page === null) {
    setPageState(null);
    setWentBack((n) => n + 1);
  }
  useEffect(() => {
    if (wentBack > 0) dialogRef.current?.querySelector<HTMLElement>("#b-section-title")?.focus();
  }, [wentBack]);
  const t3Word = useT3CodeWord(connection, !engine && section === "gateway" && page === null);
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
  const checkInsSection = useCheckInsSection({
    active: section === "general" && page === "checkins",
    checkIns,
    bots,
    connection,
    info,
    announce,
    toNav,
    openRoutines: onOpenRoutines,
  });
  const skillsSection = useSkillsSection({
    active: section === "general" && page === "skills",
    connection,
    info,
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
  // The Gateway's first level as cards under their labels: this gateway (its state, Details, and
  // its actions), a phone, the services it connects, and its own settings; a device asking and a
  // failed connection, which are tasks, under the first card.
  const gatewayName = gatewayRowName(connection);
  // Connect a phone (F-506): only on a host that makes codes, for a device with admin.
  const phoneCard = phoneOffered(info, connection) && (
    <>
      <h4 className="b-group">Phone</h4>
      <div className="facts settings-card">
        <ConnectPhoneButton />
      </div>
    </>
  );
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
        {gatewayUrl && (
          <div className="settings-card-row">
            <span className="settings-card-text">
              <span className="settings-card-title" id="use-another-title">
                Use another gateway
              </span>
              <small>The gateway keeps this device&apos;s pairing while you are away.</small>
            </span>
            <button
              type="button"
              className="button"
              data-size="sm"
              aria-describedby="use-another-title"
              onClick={() => {
                // Settings stays open until the gateway is forgotten, to say if it was not.
                void forget(gatewayUrl).then((forgotten) => {
                  if (forgotten) onClose();
                });
              }}
            >
              Switch
            </button>
          </div>
        )}
        {gatewayUrl && thisComputerWayOn(connection, info) && (
          <OpenRow
            name="Use This computer"
            onOpen={() => {
              // A staged look on this computer, on the connection screen: this gateway stays
              // saved and selected until a Connect there replaces it, and Back returns here.
              onClose();
              void thisComputer(send, stageThisComputer ?? (() => {}));
            }}
          />
        )}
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
      {/* Under the card, so its "i" and the card after it are next to each other for the keyboard. */}
      {gatewayUrl && asksReadAtPlain(connection, info) && (
        <AsksReadNote id="asks-read-settings" line={ASKS_READ_LINE} url={gatewayUrl} fullControl />
      )}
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
      {forgetProblem && (
        <div className="form-error" role="alert" data-testid="forget-problem">
          {forgetProblem}
        </div>
      )}
      {/* Devices waiting for approval (setup-effortless.md §5). */}
      <DeviceRequestsList />
      {phoneCard}
      {/* T3 Code, which only the gateway talks to (bots.md section 16). */}
      {t3Word !== null && (
        <>
          <h4 className="b-group">Connected services</h4>
          <div className="facts settings-card">
            <T3CodeRow state={t3Word} onOpen={() => openPage("t3")} />
          </div>
        </>
      )}
      {/* The OpenClaw Clawtrate set up on this Mac, by the host's record (F-514). */}
      <RemoveOpenClaw info={info} onRemoved={onClose} />
      <h4 className="b-group">Advanced</h4>
      <div className="facts settings-card">
        <div>
          <button
            type="button"
            className="b-open settings-card-row"
            data-page="openclaw"
            aria-labelledby="openclaw-row-title"
            aria-describedby="openclaw-row-line"
            onClick={() => openPage("openclaw")}
          >
            <span className="settings-card-text">
              <span className="settings-card-title" id="openclaw-row-title">
                {OPENCLAW_SETTINGS_NAME}
              </span>
              <small id="openclaw-row-line">
                Everything the gateway has, for changes Clawtrate doesn&apos;t cover.
              </small>
            </span>
            <span className="settings-card-open" aria-hidden="true">
              Open
              <ChevronIcon />
            </span>
          </button>
        </div>
      </div>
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
        {connection.status === "connected" &&
          (connection.fullPairing || connection.fullOffer !== null) && (
            <div>
              <dt>Access</dt>
              <dd data-testid="gateway-access">{access}</dd>
            </div>
          )}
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
      {/* A newer OpenClaw, or its update under way: the line, and where it is made (#590). */}
      {updateLine && <UpdateOpenClawLink line={updateLine} where="gateway" />}
      {missing.length > 0 && (
        <p className="settings-note" data-testid="narrower-grant">
          {narrower}
        </p>
      )}
      {/* The one-time offer stays here once answered (setup-effortless.md §6). */}
      {!info.readOnly &&
        connection.status === "connected" &&
        connection.fullOffer !== null &&
        connection.gatewayId !== null && <FullControlAsk connection={connection} />}
      {/* The owner's decision on the full-control request shows whatever this device holds. */}
      {!info.readOnly && rePairProblem && (!holdsAll || isFullRequest(connection)) && (
        <div className="form-error" role="alert" data-testid="repair-problem">
          {rePairProblem}
        </div>
      )}
      {!info.readOnly && connection.status === "connected" && rePairing && (
        <div className="settings-repair" data-testid="repair-pending">
          <p>
            Waiting for the gateway's owner to approve this device's new pairing. It changes by
            itself once they approve or reject it; until then this device keeps its earlier access.
          </p>
          {upgrade.approveCommand && (
            <CommandLine command={upgrade.approveCommand} label="Copy approve command" />
          )}
          {upgrade.requestId && (
            <div className="access-id">
              <span className="mono">Request {upgrade.requestId.slice(0, 8)}</span>
              <CopyValue value={upgrade.requestId} label="Copy request id" />
            </div>
          )}
        </div>
      )}
      {canRePair && (
        <div className="settings-repair-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => void send({ type: "requestAccess" }).catch(() => {})}
          >
            Re-pair
          </button>
        </div>
      )}
      {connection.gatewayUrl && (
        <p className="settings-note">
          {gatewayTitle(connection)} keeps this device's pairing while it is disconnected.{" "}
          {connection.fullPairing
            ? ""
            : connection.canAdmin
              ? "This device holds admin access, which it asked for to change bots and accounts."
              : holdsAll
                ? "This device can send, stop and answer."
                : info.readOnly
                  ? "This device asks for read access only."
                  : "This device reads. Re-pair to ask for sending, stopping and answering."}
        </p>
      )}
    </>
  );

  // On the engine this section is the computer the bots run on: its state, Details with its
  // version, and paired devices, which aren't read yet. A window can't connect or disconnect it.
  const computer = connection.computer ?? "this computer";
  const enginePane = connection.otherComputer?.current ? (
    <div className="settings-cards">
      <OtherComputerPane connection={connection} />
    </div>
  ) : (
    <div className="settings-cards">
      <div className="facts settings-card">
        <div className="settings-card-row settings-gateway-row">
          <span className="settings-card-text">
            <span className="settings-card-title">{computer.replace(/^this /, "This ")}</span>
            <small>Your bots run here.</small>
          </span>
          <span className="settings-state" data-testid="gateway-state">
            <span className="status-dot" data-status={dot} aria-hidden="true" />
            {connection.status === "connected" ? "Running" : rowState}
          </span>
          {connection.serverVersion && (
            <button
              type="button"
              className="settings-card-open settings-card-more"
              data-page="details"
              onClick={() => openPage("details")}
            >
              Details
              <ChevronIcon />
            </button>
          )}
        </div>
        {/* What the bots run on, the first run's page, opened again. */}
        {connection.canAdmin && (engineAgents?.length ?? 0) > 0 && (
          <div>
            <button
              type="button"
              className="b-open settings-card-row"
              data-page="agents"
              onClick={() => {
                if (requestAgentsPage()) onClose();
              }}
            >
              <span className="settings-card-text">
                <span className="settings-card-title">{FIRST_RUN_WORDS.again}</span>
              </span>
              <span className="settings-card-open" aria-hidden="true">
                <ChevronIcon />
              </span>
            </button>
          </div>
        )}
        {!wifiOffered(info, connection) && <NotYetRow thing="Connecting a phone" />}
      </div>
      {wifiOffered(info, connection) && <ThisMacPhoneCards connection={connection} />}
      {phoneCard}
      <WayInRow connection={connection} />
      {wifiOffered(info, connection) && <ThisMacSharing connection={connection} />}
    </div>
  );
  const engineDetails = (
    <dl className="facts" data-testid="gateway-facts">
      <div>
        <dt>Version</dt>
        <dd>{connection.serverVersion}</dd>
      </div>
    </dl>
  );

  const sectionView = (): SectionView => {
    if (page !== null) {
      const title = SETTINGS_PAGES[page][1];
      const shown =
        page === "models"
          ? openClawPages.models
          : page === "openclaw"
            ? openClawPages.all
            : page === "checkins"
              ? checkInsSection
              : page === "skills"
                ? skillsSection
                : page === "otherchats"
                  ? { body: <OtherChatsPane announce={announce} />, foot: null }
                  : page === "voice"
                    ? {
                        body: botVoice.page,
                        foot: null,
                      }
                    : page === "t3"
                      ? {
                          body: (
                            <T3CodeConnect
                              connection={connection}
                              info={info}
                              announce={announce}
                            />
                          ),
                          foot: null,
                        }
                      : page === "credits"
                        ? { body: <CreditsPane />, foot: null }
                        : { body: engine ? engineDetails : detailsPane, foot: null };
      return { title, back: pageBack, body: shown.body, foot: shown.foot };
    }
    switch (section) {
      case "accounts": {
        const view = accountsSection.view!;
        // The list ends with the default model, for new bots; an account's own page has only
        // that account.
        // The engine keeps no list of models: no default model to choose.
        if (view.back !== toNav || engine) return view;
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
              {/* None of these rows is the engine's, whose check-ins are its routines. */}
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
                    {botVoice.row}
                    <OpenRow
                      name={SETTINGS_PAGES.checkins[1]}
                      value={checkInsValue(checkIns, bots)}
                      line="Bots check in on a schedule."
                      page="checkins"
                      onOpen={() => openPage("checkins")}
                    />
                    <OpenRow
                      name={SETTINGS_PAGES.skills[1]}
                      line="Your gateway skill library, and importing SKILL.md files."
                      page="skills"
                      onOpen={() => openPage("skills")}
                    />
                  </div>
                  <BotGuidesPane canWrite={connection.canAdmin && !info.readOnly} />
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
          ? { title: "Computer", back: toNav, body: enginePane, foot: null }
          : { title: "Gateway", back: toNav, body: gatewayPane, foot: null };
    }
  };
  const connecting = section === "accounts" && page === null && accountsSection.connect !== null;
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
              Clawtrate {info.version}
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

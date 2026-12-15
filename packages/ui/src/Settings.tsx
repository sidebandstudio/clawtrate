// Settings, opened with the rail's gear or Cmd/Ctrl+, (bots.md section 7). A page, not a window:
// the rail's list of bots gives way to "Back to chats" and the list of sections, and the chosen
// section stands where the chat was. A section is rows; a row that holds more opens a page one
// level down, with a way back. It opens on Providers (Accounts on a gateway). Escape, or Back to
// chats, goes back to the chats, and focus returns to where it was. Where there is no rail (the
// connection screen) it is the same two panes over the whole window.

import type { AccountsState, Bot, ConnectionState, HostInfo } from "@clawtrate/core";
import {
  createContext,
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
import { useClawtrateState, useCommand } from "./bridge.tsx";
import { useAccountsSection, type SectionView } from "./bots/AccountsSection.tsx";
import { useProvidersSection } from "./bots/ProvidersSection.tsx";
import { RUNS_ON_WORDS } from "./bots/runs-on-words.ts";
import { defaultModelName } from "./bots/ModelsSection.tsx";
import { useOpenClawPages } from "./bots/OpenClawSection.tsx";
import { useUsageSection } from "./usage/UsageSection.tsx";
import { MACHINES_WORDS } from "./setup/machine-words.ts";
import { useEngineMachines, type Machine } from "./setup/MachinesSection.tsx";
import { QuietHoursRow } from "./bots/NotificationsRow.tsx";
import { useAnnouncer } from "./bots/parts.tsx";
import { useLastVerified, useMachineChange } from "./machine-change.ts";
import "./bots/bots.css";
import {
  OPENCLAW_UPDATES_HEADING,
  OpenOpenClawUpdates,
  UpdatesWithOpenClaw,
} from "./bots/UpdateOpenClaw.tsx";
import { machineName } from "./format.ts";
import {
  BUBBLE_CHOICES,
  DEFAULT_THEME,
  THEME_CHOICES,
  useShowCommands,
  useShowThinking,
  type BubbleChoice,
  type ThemeChoice,
} from "./preferences.ts";
import { DeviceRequestsList } from "./DeviceApproval.tsx";
import { PanelBoundary } from "./PanelBoundary.tsx";
import { CreditsPane } from "./CreditsPane.tsx";
import {
  BackIcon,
  ChevronIcon,
  LinkIcon,
  MachineIcon,
  RefreshIcon,
  SettingsIcon,
  ShieldIcon,
  UsageIcon,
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

/**
 * Where the shell puts Settings: its list in the rail, in place of the bots, and its section in the
 * main pane, over the chat. `onPane` tells the shell which of the two a one-pane window shows.
 */
export type SettingsSlots = {
  nav: HTMLElement | null;
  pane: HTMLElement | null;
  onPane: (pane: "nav" | "section") => void;
};
export const SettingsSlotsContext = createContext<SettingsSlots | null>(null);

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

export type SettingsSection = "accounts" | "general" | "usage" | "gateway" | "updates";
type Section = SettingsSection;
/** The sections Settings registers, in its order, each with the line search shows for it. */
export const SETTINGS_SECTIONS: Array<[Section, string, string]> = [
  ["accounts", "Accounts", "Provider accounts the bots run on, and the default model"],
  ["usage", "Usage", "Tokens, cost and warning budgets"],
  ["gateway", "Gateway", "Device access requests"],
  ["general", "General", "Thinking, commands, the turn time limit and quiet hours"],
  ["updates", "Updates", "Clawtrate's own updates, and OpenClaw's on the gateway"],
];

/** Each section's mark in the list; on the engine the Gateway's place is Machines. */
function SectionIcon({ id, engine }: { id: Section; engine: boolean }) {
  switch (id) {
    case "accounts":
      return <LinkIcon />;
    case "usage":
      return <UsageIcon />;
    case "gateway":
      return engine ? <MachineIcon /> : <ShieldIcon />;
    case "general":
      return <SettingsIcon />;
    case "updates":
      return <RefreshIcon />;
  }
}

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
export type SettingsPage = "models" | "credits";
export const SETTINGS_PAGES: Record<SettingsPage, [Section, string]> = {
  models: ["accounts", "Default model"],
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

function AppearanceRow<T extends string>({
  label,
  choices,
  value,
  onChange,
}: {
  label: string;
  choices: readonly (readonly [T, string])[];
  value: T;
  onChange: (choice: T) => void;
}) {
  const id = useId();
  return (
    <div className="b-row">
      <span id={id}>{label}</span>
      <fieldset role="radiogroup" aria-labelledby={id}>
        {choices.map(([choice, name]) => (
          <label key={choice}>
            <input
              type="radio"
              name={id}
              checked={choice === value}
              onChange={() => onChange(choice)}
            />
            <span>
              {name}
              {choice === DEFAULT_THEME && <small>The default</small>}
            </span>
          </label>
        ))}
      </fieldset>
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

export function Settings({
  theme,
  onTheme,
  bubbles,
  onBubbles,
  connection,
  info,
  accounts,
  bots,
  waitingMessages,
  initialSection,
  initialAccount = null,
  initialMachine = null,
  atOpenClaw = false,
  updateReading,
  onClose,
  onOpenBot = null,
}: {
  theme: ThemeChoice;
  onTheme: (choice: ThemeChoice) => void;
  bubbles: BubbleChoice;
  onBubbles: (choice: BubbleChoice) => void;
  connection: ConnectionState;
  info: HostInfo;
  accounts: AccountsState;
  bots: readonly Bot[];
  waitingMessages: string;
  /** The section to open on; otherwise Providers (Accounts on a gateway). */
  initialSection: Section | null;
  /** With `initialSection` "accounts": the subscription whose page it opens on. */
  initialAccount?: string | null;
  /** With `initialSection` "gateway": the machine whose page it opens on. */
  initialMachine?: Machine["kind"] | null;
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
  const [section, setSectionState] = useState<Section>(() => initialSection ?? "accounts");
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
  const setSection = (next: Section) => {
    // Focus the mounted heading during navigation, before the next key can reach a control.
    flushSync(() => {
      setSectionState(next);
      setPageState(null);
      setPane("section");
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
      className="b-nav-back settings-close"
      title={slots ? "Back to chats (Esc)" : "Back (Esc)"}
      onClick={onClose}
    >
      <BackIcon />
      {slots ? "Back to chats" : "Back"}
    </button>
  );

  const accountsSection = useAccountsSection({
    // On the engine, Providers stands in this section's place and looks at the agents itself, once
    // each time it is opened: this section's own look on opening and its finder ask nothing more.
    refreshOnOpen: section !== "updates" && !(engine && section === "accounts"),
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
  // The Gateway's first level: the devices asking for approval.
  const gatewayPane = (
    <div className="settings-cards">
      {/* Devices waiting for approval (setup-effortless.md §5). */}
      <DeviceRequestsList />
    </div>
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
  });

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
              <h4 className="b-group">Appearance</h4>
              <div className="facts settings-card settings-appearance">
                <AppearanceRow
                  label="Theme"
                  choices={THEME_CHOICES}
                  value={theme}
                  onChange={onTheme}
                />
                <AppearanceRow
                  label="Your messages"
                  choices={BUBBLE_CHOICES}
                  value={bubbles}
                  onChange={onBubbles}
                />
              </div>
              <h4 className="b-group">Conversation</h4>
              <div className="facts settings-card">
                <ShownSwitches announce={announce} />
                <TurnLimitRow announce={announce} />
              </div>
              <QuietHoursRow announce={announce} />
            </div>
          ),
          foot: null,
        };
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

  // A one-pane window shows the list or the section: the shell is told which.
  const onPane = slots?.onPane;
  useLayoutEffect(() => onPane?.(pane), [onPane, pane]);

  const nav = (
    <nav className="b-nav" aria-label="Settings" ref={navRef}>
      {backToChats}
      <h2 id="settings-title">Settings</h2>
      {SETTINGS_SECTIONS.map(([id, label]) => (
        <button
          key={id}
          type="button"
          className="b-nav-item"
          aria-current={id === section ? "page" : undefined}
          onClick={() => setSection(id)}
        >
          <SectionIcon id={id} engine={engine} />
          <span>{sectionName(id, label)}</span>
          <ChevronIcon className="b-nav-chevron" />
        </button>
      ))}
      <p className="b-nav-foot" data-testid="settings-version">
        Clawtrate {footVersion}
      </p>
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
    </OpenOpenClawUpdates.Provider>
  );
}

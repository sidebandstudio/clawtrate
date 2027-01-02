// The title bar (docs/design/titlebar.md, section 2): Clawtrate's mark and
// name, the Beta pill on a Beta build only, and the update button. In the
// one-pane layout the rail's top band shows the same brand and button instead.

import { memo, useEffect, useId, useRef, useState, type CSSProperties, type JSX } from "react";
import { createPortal } from "react-dom";
import logoUrl from "./assets/logo-mark.png";
import { useClawtrateSelector } from "./bridge.tsx";
import { updatedElsewhere, updateName, type EngineResult } from "./engine-update.ts";
import { CheckIcon, ClockIcon, DownloadIcon, RefreshIcon, WarnIcon } from "./icons.tsx";
import { keyKept } from "./undo-shortcut.ts";
import type { useDesktopUpdateSnapshot } from "./update-reading.ts";
import {
  OR_LEAVE_IT,
  keepWorkingLine,
  needsRoomLine,
  restartCapability,
  restartStopsLine,
  misplacedLines,
} from "./update-restart.ts";
import { versionLabel } from "./version-label.ts";
import { ConfirmMove, ConfirmRestart, EngineUpdate, useEngineResult } from "./Updates.tsx";
import { updateEntry, type UpdateEntry } from "./update-entry.ts";
import { ThisMacButton } from "./ThisMacUpdate.tsx";
import { thisMacFace, thisMacWords, useThisMacUpdate } from "./this-mac-update.ts";
import { PanelBoundary } from "./PanelBoundary.tsx";
import type { ThisMacUpdates } from "@clawtrate/core";
import "./styles/titlebar.css";

type Reading = ReturnType<typeof useDesktopUpdateSnapshot>;

/**
 * The mark, the name and, only when the running copy is a Beta build, the Beta pill. Given the
 * host's window `menu` (Windows and Linux, which show no menu bar), the brand opens it.
 */
export const Brand = memo(function Brand({
  reading,
  menu,
}: {
  reading: Reading;
  menu?: WindowMenu | undefined;
}) {
  const beta = reading.snapshot?.runningTrack === "nightly";
  const content = (
    <>
      <img className="brand-mark" src={logoUrl} alt="" width={20} height={20} />
      <span className="brand-name">Clawtrate</span>
      {beta && (
        <span className="channel-pill" title="This copy is a Beta build">
          Beta
        </span>
      )}
    </>
  );
  if (menu) return <WindowMenuBrand menu={menu}>{content}</WindowMenuBrand>;
  return (
    <div className="brand" data-testid="brand">
      {content}
    </div>
  );
});

const icons: Record<Exclude<UpdateEntry["icon"], "busy">, () => JSX.Element> = {
  check: () => <CheckIcon />,
  download: () => <DownloadIcon />,
  restart: () => <RefreshIcon />,
  clock: () => <ClockIcon />,
  warn: () => <WarnIcon />,
};

/** Settings gives its heading the keyboard within a frame of opening. */
const AFTER_FOCUS_MS = 100;

/** The Mac installation tip arrives as the first plain line, separate from the changes. */
const INSTALL_TIP =
  /^If it says [“"]Couldn['’]t install[”"][:,] quit Clawtrate, drag it to Applications/;
const PANEL_CHANGES = 3;

/**
 * The update's panel under the button: the version, how far behind this copy is, the newest
 * lines of what it adds, a way to read the rest, and one main button: Download, Restart, Move to Applications or
 * Quit and open. A light-dismiss popover: Escape or a press outside closes it, and focus goes back to the button.
 */
function UpdatePanel({
  id,
  engineOnly,
  shown,
  onShown,
  result,
  reading,
  onChanges,
  onRestart,
  onDownload,
  onMove,
}: {
  id: string;
  engineOnly: boolean;
  shown: boolean;
  onShown: (shown: boolean) => void;
  result: EngineResult | null;
  reading: Reading;
  onChanges: () => void;
  onRestart: (offerId: string) => void;
  onDownload: (offerId: string) => void;
  onMove: () => void;
}) {
  const s = reading.snapshot;
  const misplaced = s && misplacedLines(s.install);
  const state = s?.state;
  const capability = s && restartCapability(s);
  const action = useRef<HTMLButtonElement>(null);
  /** A choice about the engine closed the panel, and the keyboard is on the button that opens it. */
  const engineChose = useRef(false);
  const app = !engineOnly && s && (state?.kind === "offered" || state?.kind === "verified");
  const coming = s?.whatsNew?.coming ?? [];
  // Several releases can repeat the same tip. Keep the newest one and count changes only.
  const tip = coming[0]?.items[0];
  const changes = coming.flatMap(({ items }) =>
    INSTALL_TIP.test(items[0] ?? "") ? items.slice(1) : items,
  );
  const lines = changes.slice(0, PANEL_CHANGES);
  if (tip && INSTALL_TIP.test(tip)) lines.unshift(tip);
  const more = changes.length - PANEL_CHANGES;
  // Read again as runs start and end, while the panel is open too.
  const keepWorkingNow = useClawtrateSelector(keepWorkingLine);
  const stopsNow = useClawtrateSelector(restartStopsLine);
  const there = useClawtrateSelector(({ connection }) => updatedElsewhere(connection));
  // Waiting for room, it says that alone: its button looks again, and restarts once there is enough.
  const needsRoom = s && needsRoomLine(s);
  const keepWorking = capability && !needsRoom && keepWorkingNow;
  const stops = capability && !needsRoom && stopsNow;
  return (
    <div
      id={id}
      popover="auto"
      className="update-panel"
      role="dialog"
      aria-label={app ? undefined : updateName(result ? result.there : there)}
      aria-labelledby={app ? `${id}-title` : undefined}
      tabIndex={-1}
      data-testid="update-panel"
      style={{ positionAnchor: `--${id}` } as CSSProperties}
      onToggle={(event) => {
        const open = (event.nativeEvent as ToggleEvent).newState === "open";
        onShown(open);
        if (!open) return;
        // Pressed again, the same key opens the panel. Once more, it must not start the app's own
        // Download or Restart, so the panel itself has the keyboard (#6922).
        const start = engineChose.current ? null : action.current;
        engineChose.current = false;
        (start ?? event.currentTarget).focus();
      }}
    >
      {app && (
        <>
          <h2 id={`${id}-title`}>Clawtrate {versionLabel(state.version, s.selectedTrack)}</h2>
          {coming.length > 1 && (
            <p className="update-panel-behind">{coming.length} updates newer than yours</p>
          )}
          {lines.length > 0 && (
            <ul className="update-panel-lines">
              {lines.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          )}
          {more > 0 && (
            <button
              type="button"
              className="link-button update-panel-more"
              onClick={(event) => {
                event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
                onChanges();
              }}
            >
              {`${more} more ${more === 1 ? "change" : "changes"}`}
            </button>
          )}
          <div className="update-panel-foot">
            {keepWorking && <p className="update-panel-keep">{keepWorking}</p>}
            {stops && (
              <p className="update-panel-keep">
                {stops}
                {s.installsByItself && ` ${OR_LEAVE_IT}`}
              </p>
            )}
            {needsRoom && (
              <p className="update-panel-keep" role="status">
                {needsRoom}
              </p>
            )}
            {misplaced && (
              <p className="update-panel-keep update-panel-move">
                {`${misplaced.title} ${misplaced.line}`}
              </p>
            )}
            <button
              ref={action}
              type="button"
              className="button"
              data-variant="primary"
              aria-disabled={reading.working || (misplaced && reading.moving) || undefined}
              onClick={(event) => {
                // The panel stays up while Clawtrate copies itself: its button says so.
                if (misplaced) return reading.moving ? undefined : onMove();
                if (reading.working) return;
                // It stays up while it looks for room again, and says what it finds.
                if (!needsRoom)
                  (event.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover();
                if (capability) onRestart(capability.offerId);
                else if (state.kind === "offered") onDownload(state.offerId);
              }}
            >
              {misplaced
                ? reading.moving && misplaced.button !== "Quit and open"
                  ? "Moving…"
                  : misplaced.button
                : needsRoom
                  ? "Try again"
                  : capability
                    ? "Restart"
                    : "Download"}
            </button>
          </div>
        </>
      )}
      <EngineUpdate
        engine={reading.engine}
        quiet={!!app}
        visible={shown}
        result={result}
        onHide={() => (engineChose.current = true)}
      />
    </div>
  );
}

/**
 * The update button, while the update has something to say. "Update available" and "Restart
 * to Update" open the panel, as do "Update needs space", "Update Devbox", "Updating Devbox…" and
 * "Devbox update waiting".
 * Restarting the app can't be pressed. Every other state opens Updates. Restart asks first only
 * while something unsent would be lost: a message, a file or a passage.
 */
export function UpdateButton(props: UpdateButtonProps) {
  const today = <TodayUpdateButton {...props} />;
  if (!props.reading.host.thisMac) return props.onlyThisMac ? null : today;
  // A new panel that breaks must not take the way to update with it.
  return (
    <PanelBoundary instead={today}>
      <ThisMacOrToday {...props} />
    </PanelBoundary>
  );
}

function ThisMacOrToday(props: UpdateButtonProps) {
  const { host, snapshot } = props.reading;
  const mac = useThisMacUpdate(host.thisMac);
  if (mac?.update && thisMacFace(mac.update))
    return (
      <ThisMacButton
        mac={mac}
        host={host}
        snapshot={snapshot}
        waitingMessages={props.waitingMessages}
        onOpenUpdates={() => props.onOpenUpdates()}
        round={props.round ?? false}
      />
    );
  return props.onlyThisMac ? null : <TodayUpdateButton {...props} />;
}

type UpdateButtonProps = {
  reading: Reading;
  waitingMessages: string;
  onOpenUpdates: (row?: "update-changes") => void;
  /** The one-pane form: an icon, its words in the tooltip and the name. */
  round?: boolean;
  /** Only this Mac's update from chat, nothing where the host has none. */
  onlyThisMac?: boolean;
};

/** Today's button and panel, where the host doesn't update this Mac from chat. */
function TodayUpdateButton({
  reading,
  waitingMessages,
  onOpenUpdates,
  round = false,
}: UpdateButtonProps) {
  const button = useRef<HTMLButtonElement>(null);
  const panel = `update-panel${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [confirmMove, setConfirmMove] = useState(false);
  const [openPanel, setOpenPanel] = useState<string | null>(null);
  const result = useEngineResult(openPanel !== null);
  const entry = updateEntry(
    reading.snapshot,
    reading.pending,
    // A check made from its open panel that finds no newer engine still says so there.
    (!!reading.engine &&
      !reading.engineKept &&
      (!reading.engineNewest || openPanel === "engine")) ||
      reading.engineFailed,
    reading.engineUpdating,
    result !== null,
    reading.engineWaits,
    reading.computer,
  );
  const s = reading.snapshot;
  const capability = s && restartCapability(s);
  const confirming = !!capability && capability.offerId === confirmId;
  if (confirmId && !confirming) setConfirmId(null);
  // A restart asked for here that the host refused or never answered: its reason is said only in
  // Settings → Updates, so that opens. So does it when the update waits for room, unless the panel
  // is still up and says it.
  const restartAsked = useRef<"panel up" | "panel closed" | null>(null);
  const needsRoom = !!capability?.needsRoom;
  useEffect(() => {
    if (!restartAsked.current || reading.working) return;
    const asked = restartAsked.current;
    restartAsked.current = null;
    if (reading.message || (asked === "panel closed" && needsRoom)) onOpenUpdates();
  }, [reading.working, reading.message, needsRoom, onOpenUpdates]);
  // The Windows check can rule out Download after the person presses it in the panel.
  const downloadAsked = useRef<string | null>(null);
  useEffect(() => {
    if (!downloadAsked.current || reading.working) return;
    const offerId = downloadAsked.current;
    downloadAsked.current = null;
    if (s?.state.kind === "offered" && s.state.offerId === offerId && entry?.press === "updates")
      onOpenUpdates();
  }, [reading.working, s, entry?.press, onOpenUpdates]);
  const engineOnly = !!entry?.state.startsWith("engine");
  const panelKey = entry?.press === "panel" ? (engineOnly ? "engine" : entry.state) : null;
  if (openPanel && panelKey !== openPanel) setOpenPanel(null);
  if (!entry) return null;
  const restart = (offerId: string, panelUp = false) => {
    restartAsked.current = panelUp ? "panel up" : "panel closed";
    void reading.restart(offerId, true);
  };
  const panelled = panelKey !== null;
  return (
    <>
      <button
        ref={button}
        type="button"
        className="update-button"
        data-state={entry.state}
        data-tone={entry.tone}
        data-shape={round ? "round" : undefined}
        aria-label={entry.name}
        title={entry.full ?? (round ? entry.text : undefined)}
        aria-disabled={entry.press === "none" || undefined}
        popoverTarget={panelled ? panel : undefined}
        style={panelled ? ({ anchorName: `--${panel}` } as CSSProperties) : undefined}
        onClick={() => {
          if (entry.press === "updates") onOpenUpdates();
        }}
      >
        {entry.icon === "busy" ? (
          <span className="update-spin" aria-hidden="true" />
        ) : (
          icons[entry.icon]()
        )}
        {!round && <span>{entry.text}</span>}
        {entry.received !== undefined && (
          <span
            className="update-bar"
            aria-hidden="true"
            style={{ "--received": `${entry.received}%` } as CSSProperties}
          />
        )}
      </button>
      {panelled && (
        <UpdatePanel
          key={panelKey}
          engineOnly={engineOnly}
          shown={openPanel === panelKey}
          onShown={(shown) => setOpenPanel(shown ? panelKey : null)}
          result={result}
          id={panel}
          reading={reading}
          onChanges={() => onOpenUpdates("update-changes")}
          onMove={() => {
            if (waitingMessages) setConfirmMove(true);
            else void reading.moveToApplications();
          }}
          onDownload={(offerId) => {
            downloadAsked.current = offerId;
            void reading.download(offerId);
          }}
          onRestart={(offerId) =>
            waitingMessages ? setConfirmId(offerId) : restart(offerId, needsRoom)
          }
        />
      )}
      {confirmMove && s && (
        <ConfirmMove
          install={s.install}
          fallbackFocus={button}
          details={waitingMessages}
          onCancel={() => setConfirmMove(false)}
          onAction={() => {
            setConfirmMove(false);
            void reading.moveToApplications();
          }}
        />
      )}
      {confirming && s.state.kind === "verified" && (
        <ConfirmRestart
          fallbackFocus={button}
          version={s.state.version}
          completesOnQuit={capability.completesOnQuit}
          details={waitingMessages}
          onCancel={() => setConfirmId(null)}
          onAction={() => {
            setConfirmId(null);
            restart(capability.offerId);
          }}
        />
      )}
    </>
  );
}

/**
 * Says each new state of the update button once, politely, wherever the button is shown, and again
 * for another computer in the same state. Progress is left to Settings → Updates. Also says why a
 * restart asked for in the title bar didn't happen: a screen reader can skip the words on that page,
 * which opens with them.
 */
export function UpdateAnnouncer({ reading }: { reading: Reading }) {
  const today = <Announcer reading={reading} />;
  if (!reading.host.thisMac) return today;
  // Words that can't be read must not take the rest of the window with them.
  return (
    <PanelBoundary instead={today}>
      <Announcer reading={reading} thisMac={reading.host.thisMac} />
    </PanelBoundary>
  );
}

function Announcer({ reading, thisMac }: { reading: Reading; thisMac?: ThisMacUpdates }) {
  const mac = useThisMacUpdate(thisMac);
  const face = mac?.update ? thisMacFace(mac.update) : null;
  // While this Mac updates, its step as the panel names it: once a step, not once a megabyte.
  const step = mac?.update && face && face !== "ready" ? thisMacWords(mac.update).title : null;
  const entry = updateEntry(
    reading.snapshot,
    reading.pending,
    (!!reading.engine && !reading.engineKept && !reading.engineNewest) || reading.engineFailed,
    reading.engineUpdating,
    false,
    reading.engineWaits,
    reading.computer,
  );
  // An engine's words are the same until its state or its computer changes.
  const now = step ?? (entry ? (entry.full ?? entry.state) : null);
  const refused = reading.fromTitleBar && !reading.working ? reading.message : null;
  const [said, setSaid] = useState<{ of: string | null; text: string; refusal?: true }>({
    of: now,
    text: "",
  });
  if (said.of !== now)
    setSaid({
      of: now,
      text: step ?? (entry ? (entry.full ?? entry.name.replace(/\. Open Updates$/, "")) : ""),
    });
  // Emptied for the next restart, so the same reason is said again.
  else if (said.refusal && !refused) setSaid({ of: now, text: "" });
  useEffect(() => {
    if (!refused) return;
    // Once Settings has the keyboard: reading out where that went would cut these words off.
    const later = setTimeout(
      () => setSaid(({ of }) => ({ of, text: refused, refusal: true })),
      AFTER_FOCUS_MS,
    );
    return () => clearTimeout(later);
  }, [refused]);
  return (
    <span className="visually-hidden" role="status" data-testid="update-announcer">
      {said.text}
    </span>
  );
}

/** The host's window menu, where it shows no menu bar of its own (Windows and Linux). */
export type WindowMenu = {
  /** Opens it at a point in the page, under the brand; `keyboard` when a key asked. */
  open(at: { x: number; y: number; keyboard: boolean }): void;
};

/**
 * The window's menu on Windows and Linux, which show no menu bar: the brand at the start of the
 * title row, or of the rail in one pane, opens it under itself. It looks as it does elsewhere; only
 * its focus ring shows it is a button.
 * F10 and Alt pressed and let go on its own open the menu from anywhere, the brand shown or not.
 */
function WindowMenuBrand({ menu, children }: { menu: WindowMenu; children: JSX.Element }) {
  const altSpace = useRef<"down" | "up" | null>(null);
  return (
    <button
      type="button"
      className="brand window-menu"
      data-testid="brand"
      aria-haspopup="menu"
      title="Menu (Alt)"
      onPointerDown={(event) => {
        // Keep the editor's selection and the reader's Find target for the Edit menu.
        const active = document.activeElement;
        if (event.button === 0 && (keyKept(active, false) || active?.closest(".reader")))
          event.preventDefault();
      }}
      onKeyDown={(event) => {
        // The system owns Alt+Space. Chromium can still click the focused button on Space up,
        // by which time Alt may already be up. Leave the keys alone and skip that click.
        if (event.key === " " && !event.repeat)
          altSpace.current =
            event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey ? "down" : null;
      }}
      onKeyUp={(event) => {
        if (event.key === " " && altSpace.current === "down")
          altSpace.current = event.defaultPrevented ? null : "up";
      }}
      onBlur={() => {
        altSpace.current = null;
      }}
      onClick={(event) => {
        const skip = altSpace.current === "up" && event.detail === 0;
        altSpace.current = null;
        if (skip) return;
        const box = event.currentTarget.getBoundingClientRect();
        // A press by Enter or Space is a click with no pointer: the menu opens with its first item.
        menu.open({ x: box.left, y: box.bottom, keyboard: event.detail === 0 });
      }}
    >
      {children}
    </button>
  );
}

/** Before the bridge starts there is no update state or brand to show: an empty row to drag by. */
export function StartupTitleBar() {
  return <header className="titlebar" data-testid="titlebar" />;
}

/**
 * The two-pane layout's title row. It drags the window everywhere but its buttons. On Windows and
 * Linux its brand opens the window's menu, and it stands over the connection screens too, `bare`,
 * empty.
 */
export const TitleBar = memo(function TitleBar({
  reading,
  waitingMessages,
  onOpenUpdates,
  inert = false,
  windowMenu,
  setupPage,
  bare = false,
}: {
  reading: Reading;
  waitingMessages: string;
  onOpenUpdates: (row?: "update-changes") => void;
  /** Set while Settings covers the window. */
  inert?: boolean;
  /** The host's window menu, where it shows no menu bar of its own (Windows and Linux). */
  windowMenu?: WindowMenu | undefined;
  setupPage: HTMLDialogElement | null;
  /** Without the brand and the update button: over a screen that isn't the app's frame. */
  bare?: boolean;
}) {
  // A modal page makes everything outside it inert, including the brand that opens the menu.
  // Keep the same header mounted for the minimized theme editor's restore button.
  // Setup draws its own active row inside the dialog's top layer.
  if (windowMenu && setupPage)
    return (
      <>
        <header className="titlebar" aria-hidden="true" inert />
        {createPortal(
          <header className="titlebar" data-testid="titlebar">
            <Brand reading={reading} menu={windowMenu} />
          </header>,
          setupPage,
        )}
      </>
    );
  return (
    <header className="titlebar" data-testid="titlebar" inert={inert}>
      {!bare && (
        <>
          <Brand reading={reading} menu={windowMenu} />
          <UpdateButton
            reading={reading}
            waitingMessages={waitingMessages}
            onOpenUpdates={onOpenUpdates}
          />
        </>
      )}
    </header>
  );
});

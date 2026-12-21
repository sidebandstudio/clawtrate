// The title bar (docs/design/titlebar.md, section 2): Clawtrate's mark and
// name, the Beta pill on a Beta build only, and the update button. In the
// one-pane layout the rail's top band shows the same brand and button instead.

import { memo, useEffect, useId, useRef, useState, type CSSProperties, type JSX } from "react";
import logoUrl from "./assets/logo-mark.png";
import { Confirm } from "./bots/Dialog.tsx";
import { useClawtrateSelector } from "./bridge.tsx";
import { CheckIcon, ClockIcon, DownloadIcon, RefreshIcon, WarnIcon } from "./icons.tsx";
import type { useDesktopUpdateSnapshot } from "./update-reading.ts";
import { keepWorkingLine, restartCapability, restartStopsLine } from "./update-restart.ts";
import { versionLabel } from "./version-label.ts";
import { EngineUpdate, useEngineResult } from "./Updates.tsx";
import { updateEntry, type UpdateEntry } from "./update-entry.ts";
import "./styles/titlebar.css";

type Reading = ReturnType<typeof useDesktopUpdateSnapshot>;

/** The mark, the name and, only when the running copy is a Beta build, the Beta pill. */
export const Brand = memo(function Brand({ reading }: { reading: Reading }) {
  const beta = reading.snapshot?.runningTrack === "nightly";
  return (
    <div className="brand" data-testid="brand">
      <img className="brand-mark" src={logoUrl} alt="" width={20} height={20} />
      <span className="brand-name">Clawtrate</span>
      {beta && (
        <span className="channel-pill" title="This copy is a Beta build">
          Beta
        </span>
      )}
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

/** How many of the newest "What's new" lines the panel shows. */
const PANEL_LINES = 4;

/**
 * The update's panel under the button: the version, how far behind this copy is, the newest
 * lines of what it adds, and one button, Download or Restart. A light-dismiss popover: Escape
 * or a press outside closes it, and focus goes back to the button.
 */
function UpdatePanel({
  id,
  engineOnly,
  shown,
  onShown,
  result,
  reading,
  onRestart,
}: {
  id: string;
  engineOnly: boolean;
  shown: boolean;
  onShown: (shown: boolean) => void;
  result: string | null;
  reading: Reading;
  onRestart: (offerId: string) => void;
}) {
  const s = reading.snapshot;
  const state = s?.state;
  const capability = s && restartCapability(s);
  const action = useRef<HTMLButtonElement>(null);
  const app = !engineOnly && s && (state?.kind === "offered" || state?.kind === "verified");
  const coming = s?.whatsNew?.coming ?? [];
  const lines = coming.flatMap((build) => build.items).slice(0, PANEL_LINES);
  // Read again as runs start and end, while the panel is open too.
  const keepWorkingNow = useClawtrateSelector(keepWorkingLine);
  const stopsNow = useClawtrateSelector(restartStopsLine);
  const keepWorking = capability && keepWorkingNow;
  const stops = capability && stopsNow;
  return (
    <div
      id={id}
      popover="auto"
      className="update-panel"
      role="dialog"
      aria-label={app ? undefined : "Engine update"}
      aria-labelledby={app ? `${id}-title` : undefined}
      tabIndex={app ? undefined : -1}
      data-testid="update-panel"
      style={{ positionAnchor: `--${id}` } as CSSProperties}
      onToggle={(event) => {
        const open = (event.nativeEvent as ToggleEvent).newState === "open";
        onShown(open);
        if (open) (action.current ?? event.currentTarget).focus();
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
          <div className="update-panel-foot">
            {keepWorking && <p className="update-panel-keep">{keepWorking}</p>}
            {stops && <p className="update-panel-keep">{stops}</p>}
            <button
              ref={action}
              type="button"
              className="button"
              data-variant="primary"
              aria-disabled={reading.working || undefined}
              onClick={(event) => {
                if (reading.working) return;
                (event.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover();
                if (capability) onRestart(capability.offerId);
                else if (state.kind === "offered") void reading.download(state.offerId);
              }}
            >
              {capability ? "Restart" : "Download"}
            </button>
          </div>
        </>
      )}
      <EngineUpdate engine={reading.engine} quiet={!!app} visible={shown} result={result} />
    </div>
  );
}

/**
 * The update button, while the update has something to say. "Update available" and "Restart
 * to Update" open the panel, as do "Engine update" and "Updating engine…". Restarting the app
 * can't be pressed. Every other state opens Updates. Restart asks first only while something unsent would
 * be lost: a message, a file or a passage.
 */
export function UpdateButton({
  reading,
  waitingMessages,
  onOpenUpdates,
  round = false,
}: {
  reading: Reading;
  waitingMessages: string;
  onOpenUpdates: () => void;
  /** The one-pane form: an icon, its words in the tooltip and the name. */
  round?: boolean;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const panel = `update-panel${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [openPanel, setOpenPanel] = useState<string | null>(null);
  const result = useEngineResult(openPanel !== null);
  const entry = updateEntry(
    reading.snapshot,
    reading.pending,
    !!reading.engine || reading.engineFailed,
    reading.engineUpdating,
    result !== null,
  );
  const s = reading.snapshot;
  const capability = s && restartCapability(s);
  const confirming = !!capability && capability.offerId === confirmId;
  if (confirmId && !confirming) setConfirmId(null);
  // A restart asked for here that the host refused or never answered: its reason is said only in
  // Settings → Updates, so that opens.
  const restartAsked = useRef(false);
  useEffect(() => {
    if (!restartAsked.current || reading.working) return;
    restartAsked.current = false;
    if (reading.message) onOpenUpdates();
  }, [reading.working, reading.message, onOpenUpdates]);
  const engineOnly = !!entry?.state.startsWith("engine");
  const panelKey = entry?.press === "panel" ? (engineOnly ? "engine" : entry.state) : null;
  if (openPanel && panelKey !== openPanel) setOpenPanel(null);
  if (!entry) return null;
  const restart = (offerId: string) => {
    restartAsked.current = true;
    void reading.restart(offerId);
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
        title={round ? entry.text : undefined}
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
          onRestart={(offerId) => (waitingMessages ? setConfirmId(offerId) : restart(offerId))}
        />
      )}
      {confirming && s.state.kind === "verified" && (
        <Confirm
          fallbackFocus={button}
          title="Restart to update?"
          action="Restart"
          text={`Restart asks Clawtrate to install version ${s.state.version} and reopen.${capability.completesOnQuit ? " If macOS stages the update, it can install the next time Clawtrate quits." : ""}`}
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
 * Says each new state of the update button once, politely, wherever the
 * button is shown. Progress is left to Settings → Updates.
 */
export function UpdateAnnouncer({ reading }: { reading: Reading }) {
  const entry = updateEntry(
    reading.snapshot,
    reading.pending,
    !!reading.engine || reading.engineFailed,
    reading.engineUpdating,
  );
  const state = entry?.state ?? null;
  const [said, setSaid] = useState<{ state: string | null; text: string }>({
    state,
    text: "",
  });
  if (said.state !== state)
    setSaid({ state, text: entry ? entry.name.replace(/\. Open Updates$/, "") : "" });
  return (
    <span className="visually-hidden" role="status" data-testid="update-announcer">
      {said.text}
    </span>
  );
}

/** The two-pane layout's title row. It drags the window everywhere but its button. */
export const TitleBar = memo(function TitleBar({
  reading,
  waitingMessages,
  onOpenUpdates,
  inert = false,
}: {
  reading: Reading;
  waitingMessages: string;
  onOpenUpdates: () => void;
  /** Set while Settings covers the window. */
  inert?: boolean;
}) {
  return (
    <header className="titlebar" data-testid="titlebar" inert={inert}>
      <Brand reading={reading} />
      <UpdateButton
        reading={reading}
        waitingMessages={waitingMessages}
        onOpenUpdates={onOpenUpdates}
      />
    </header>
  );
});

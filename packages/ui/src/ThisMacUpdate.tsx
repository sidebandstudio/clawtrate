// This Mac's update from chat: "Update available" at the top left opens a panel with what is ready,
// what is new and who it waits for. One button updates the app and its engine together; the panel
// then follows what the host records until the restart, and says it plainly when that failed.

import {
  createContext,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { DesktopUpdates, DesktopUpdateSnapshot, UpdateComputer } from "@clawtrate/core";
import logoUrl from "./assets/logo-mark.png";
import {
  CheckIcon,
  ChevronIcon,
  ClockIcon,
  DownloadIcon,
  MachineIcon,
  WarnIcon,
} from "./icons.tsx";
import {
  otherComputersLine,
  partsOf,
  thisMacFace,
  thisMacWords,
  type ThisMacState,
} from "./this-mac-update.ts";
import { ConfirmRestart } from "./Updates.tsx";
import "./styles/this-mac-update.css";

/** In one pane, the chat has no title row: its header shows this Mac's update beside Back. */
export const OnePaneUpdate = createContext<ReactNode>(null);

/** Plain-words highlights before the full list. */
const HIGHLIGHTS = 3;
/** The Mac installation tip is a step, not a change. */
const INSTALL_TIP =
  /^If it says [“"]Couldn['’]t install[”"][:,] quit Clawtrate, drag it to Applications/;

type Builds = ReadonlyArray<{ readonly version: string; readonly items: readonly string[] }>;

/** What is new: a few plain lines, opening into every change grouped by version. */
function WhatIsNew({ builds }: { builds: Builds }) {
  const groups = builds
    .map(({ version, items }) => ({
      version,
      items: items.filter((item) => !INSTALL_TIP.test(item)),
    }))
    .filter(({ items }) => items.length > 0);
  const all = groups.flatMap(({ items }) => items);
  if (!all.length) return null;
  return (
    <section className="this-mac-new" aria-label="What's new">
      <h3>What's new</h3>
      <ul className="this-mac-highlights">
        {all.slice(0, HIGHLIGHTS).map((line, index) => (
          <li key={index}>{line}</li>
        ))}
      </ul>
      {all.length > HIGHLIGHTS && (
        <details className="b-disclosure this-mac-all">
          <summary>
            <ChevronIcon />
            {`All ${all.length} changes`}
          </summary>
          <div className="b-disclosure-body">
            {groups.map(({ version, items }) => (
              <div key={version} className="this-mac-group">
                {groups.length > 1 && <h4>{version}</h4>}
                <ul>
                  {items.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

/** The other computers the host lists, read again when it says they changed. */
function useComputers(open: boolean, host: DesktopUpdates): UpdateComputer[] | null {
  const [list, setList] = useState<UpdateComputer[] | null>(null);
  useEffect(() => {
    if (!open || !host.computers) return;
    let live = true;
    const read = () =>
      host.computers!().then(
        (next) => live && setList(next),
        () => {},
      );
    read();
    const stop = host.onComputersChanged?.(read);
    return () => {
      live = false;
      stop?.();
    };
  }, [open, host]);
  return list;
}

export function ThisMacButton({
  mac,
  host,
  snapshot,
  waitingMessages,
  onOpenUpdates,
  round = false,
}: {
  mac: ThisMacState;
  /** For the other computers' line. */
  host: DesktopUpdates;
  snapshot: DesktopUpdateSnapshot | null;
  waitingMessages: string;
  onOpenUpdates: () => void;
  round?: boolean;
}) {
  const panel = `this-mac${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  const button = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const others = otherComputersLine(useComputers(open, host));
  const u = mac.update;
  const face = u && thisMacFace(u);
  // The buttons go once the update starts: the keyboard stays in the panel, not on the page.
  useEffect(() => {
    const here = sheet.current;
    if (
      face === "working" &&
      here?.matches(":popover-open") &&
      !here.contains(document.activeElement)
    )
      here.focus();
  }, [face, u?.step.kind]);
  if (!u || !face) return null;
  const { title, line } = thisMacWords(u);
  const { step, ready, last } = u;
  const version =
    last?.kind === "done"
      ? last.version
      : (ready?.version ?? ("version" in step ? step.version : last?.version));
  const toUpdates = (event: { currentTarget: HTMLElement }) => {
    event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
    onOpenUpdates();
  };
  const go = () => {
    if (!ready || mac.pressed) return;
    if (waitingMessages) setConfirm(ready.id);
    else mac.press(ready.id);
  };
  const entry: { text: string; icon: ReactNode; tone: "plain" | "warn" } =
    face === "ready"
      ? { text: "Update available", icon: <DownloadIcon />, tone: "plain" }
      : face === "failed"
        ? { text: "Couldn't update", icon: <WarnIcon />, tone: "warn" }
        : face === "done"
          ? { text: `Updated to ${version}`, icon: <CheckIcon />, tone: "plain" }
          : step.kind === "next-quit"
            ? { text: "Installs when you quit", icon: <ClockIcon />, tone: "plain" }
            : {
                text: step.kind === "restarting" ? "Restarting…" : "Updating…",
                icon: <span className="update-spin" aria-hidden="true" />,
                tone: "plain",
              };
  const received =
    step.kind === "downloading" && step.expected > 0
      ? Math.min(100, Math.floor((step.received / step.expected) * 100))
      : null;
  const builds =
    face === "done"
      ? snapshot?.whatsNew?.running && version
        ? [{ version, items: snapshot.whatsNew.running }]
        : []
      : (snapshot?.whatsNew?.coming ?? []);
  const filled = (label: string, onClick: () => void) => (
    <button
      type="button"
      className="button this-mac-go"
      data-variant="primary"
      aria-disabled={mac.pressed || undefined}
      onClick={onClick}
    >
      {label}
    </button>
  );
  let foot: ReactNode = null;
  if (face === "ready")
    foot = ready?.blocked
      ? filled("Open Updates", () => toUpdates({ currentTarget: sheet.current! }))
      : filled(others ? "Update this Mac" : "Update", go);
  else if (face === "failed" && last?.kind === "failed" && last.byHand)
    foot = filled("Open the download page", mac.openDownloadPage);
  else if (face === "failed" && last?.kind === "failed" && last.again && ready)
    foot = filled("Try again", go);
  else if (face === "done" && last?.kind === "done" && last.engineLeft)
    foot = filled("Open Updates", () => toUpdates({ currentTarget: sheet.current! }));
  else if (step.kind === "waiting" && step.for !== "other" && ready)
    foot = (
      <>
        {!step.out && (
          <button
            type="button"
            className="button"
            aria-disabled={mac.pressed || undefined}
            onClick={() => mac.stop()}
          >
            Not now
          </button>
        )}
        {filled("Update now", () => mac.press(ready.id, true))}
      </>
    );
  // The button stays where it was pressed: a second click of a double-click lands on it, not outside.
  else if (face === "working")
    foot = (
      <button type="button" className="button this-mac-go" data-variant="primary" aria-disabled>
        {step.kind === "next-quit" ? entry.text : "Updating…"}
      </button>
    );
  return (
    <>
      <button
        ref={button}
        type="button"
        className="update-button"
        data-state={`this-mac-${face}`}
        data-tone={entry.tone}
        data-shape={round ? "round" : undefined}
        aria-label={entry.text}
        title={round ? entry.text : undefined}
        popoverTarget={panel}
        style={{ anchorName: `--${panel}` } as CSSProperties}
      >
        {entry.icon}
        {!round && <span>{entry.text}</span>}
        {received !== null && (
          <span
            className="update-bar"
            aria-hidden="true"
            style={{ "--received": `${Math.floor(received / 10) * 10}%` } as CSSProperties}
          />
        )}
      </button>
      <div
        ref={sheet}
        id={panel}
        popover="auto"
        className="update-panel this-mac-panel"
        role="dialog"
        aria-labelledby={`${panel}-title`}
        aria-describedby={`${panel}-status`}
        tabIndex={-1}
        data-testid="this-mac-panel"
        data-face={face}
        style={{ positionAnchor: `--${panel}` } as CSSProperties}
        onToggle={(event) => {
          const shown = (event.nativeEvent as ToggleEvent).newState === "open";
          setOpen(shown);
          if (!shown) event.currentTarget.style.minHeight = "";
          // The panel itself has the keyboard: the key that opened it must not start the update.
          if (shown) event.currentTarget.focus();
          // The quiet line, or a failure with nothing to try again, goes once its panel was read.
          else if (
            face === "done" ||
            (face === "failed" && !(last?.kind === "failed" && last.again && ready))
          )
            mac.seen();
        }}
      >
        <header className="this-mac-head">
          <img src={logoUrl} alt="" width={43} height={43} />
          <div>
            <h2 id={`${panel}-title`}>
              {face === "failed" && <WarnIcon />}
              {face === "done" ? "Clawtrate is up to date" : title}
            </h2>
            {version && <p>{`Clawtrate ${version}`}</p>}
          </div>
        </header>
        {ready && face !== "done" && (
          <div className="this-mac-items">
            <div className="this-mac-item">
              <MachineIcon />
              <span>This Mac</span>
              <small>{partsOf(u)}</small>
            </div>
          </div>
        )}
        <div id={`${panel}-status`} role="status" className="this-mac-status">
          {line && <p className="this-mac-line">{line}</p>}
          {received !== null && (
            <div
              className="this-mac-meter"
              role="progressbar"
              aria-label="Downloaded"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={received}
            >
              <span style={{ width: `${received}%` }} />
            </div>
          )}
        </div>
        <WhatIsNew builds={builds} />
        {others && face !== "done" && (
          <p className="this-mac-others">
            {others}{" "}
            <button type="button" className="link-button" onClick={toUpdates}>
              Open Updates
            </button>
          </p>
        )}
        {foot && (
          <footer
            className="this-mac-foot"
            onClick={() => {
              // The panel keeps its height from a press until it closes: a next step with fewer words
              // would leave the second of two quick presses outside it, which closes it.
              const here = sheet.current!;
              here.style.minHeight = `${here.offsetHeight}px`;
            }}
          >
            {foot}
          </footer>
        )}
      </div>
      {ready && confirm === ready.id && (
        <ConfirmRestart
          fallbackFocus={button}
          version={ready.version}
          completesOnQuit={undefined}
          details={waitingMessages}
          onCancel={() => setConfirm(null)}
          onAction={() => {
            setConfirm(null);
            mac.press(ready.id);
          }}
        />
      )}
    </>
  );
}

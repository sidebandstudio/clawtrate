import {
  gatewayStamp,
  repairFor,
  sameStamp,
  UPDATE_TRACK_NAMES,
  updateTryFailed,
  type DesktopUpdateSnapshot,
  type GatewayStamp,
  type UpdateInspectionFailure,
  type UpdateTrack,
} from "@clawtrate/core";
import type { useDesktopUpdateSnapshot } from "./update-reading.ts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { selectContents, type CopyResult } from "./clipboard.ts";
import { CopyFace, useCopied } from "./copied.tsx";
import { Confirm } from "./bots/Dialog.tsx";
import { shallowEqual, useBridge, useClawtrateSelector, useClawtrateState } from "./bridge.tsx";
import {
  engineCard,
  engineCheckDue,
  sshHome,
  updatedElsewhere,
  updatedSaid,
  updateName,
  updateOffered,
  workingBots,
  type EngineCard,
  type EngineResult,
} from "./engine-update.ts";
import { EngineScene } from "./EngineScene.tsx";
import {
  downloadBlocked,
  handoffLocked,
  needsRoomLine,
  restartCapability,
  refusalLine,
  WINDOWS_INSTALL_STEPS,
  WINDOWS_NO_ROOM_STEPS,
  attemptLine,
  inspectionFailure,
  inspectionFailureDetails,
  inspectionFailureLine,
  cleanupLine,
  misplacedLines,
  opensItselfLine,
} from "./update-restart.ts";
import { CheckIcon, ChevronIcon, CloseIcon, WarnIcon } from "./icons.tsx";
import { versionLabel } from "./version-label.ts";
import { shortcutKeys } from "./shortcut-keys.ts";
import logoUrl from "./assets/logo-mark.png";
import "./styles/updates.css";

// In the composer's units (`file-limits.ts`), but nothing arrived reads 0.0 MB, never 1 KB. What
// arrived rounds down and the size up, so a download short of its last bytes never reads as whole.
// Tenths of a MB: a division by a power of two, so it is exact.
const megabytes = (bytes: number, round: (tenths: number) => number) =>
  `${(round((bytes * 10) / 1_048_576) / 10).toFixed(1)} MB`;

const names = UPDATE_TRACK_NAMES;
const capabilities = {
  "development-build": "A development build. It doesn't update itself.",
  "not-configured": "This copy can't check for updates: no update source is set up for it.",
  "no-updater": "This copy can't check for updates: no update source is set up for it.",
  "invalid-version": "This build can't check for updates.",
  "unsupported-system": "This build can't check for updates on this system.",
};
/**
 * Why the update source wasn't reached through the proxy this computer uses, after the line that
 * says what failed. `installer`: beside it the page has that of the version that didn't download.
 */
function proxyLine(reason: string, device: string | undefined, installer: boolean) {
  const here = device === "Windows" ? "this PC" : device === "Mac" ? "this Mac" : "this computer";
  switch (reason) {
    case "proxy-sign-in":
      return (
        ` The proxy on ${here} asks for a sign-in, which Clawtrate can't do.` +
        (installer ? " You can download the new version in your browser." : "")
      );
    case "proxy-refused":
      return ` The proxy on ${here} refused the connection.`;
    case "proxy-unreachable":
      return ` The proxy set on ${here} didn't answer.`;
    case "proxy-unsupported":
      return ` Clawtrate can't use the kind of proxy set on ${here}.`;
    case "certificate-refused":
      return " The connection to the update source couldn't be verified.";
    default:
      return "";
  }
}
/** Failures of a check that a browser may well get past. */
const BROWSER_MAY: readonly string[] = [
  "proxy-sign-in",
  "proxy-refused",
  "proxy-unreachable",
  "proxy-unsupported",
];
function capabilityLine(s: DesktopUpdateSnapshot) {
  const { state } = s;
  return state.kind === "failed" && Object.hasOwn(capabilities, state.reason)
    ? capabilities[state.reason as keyof typeof capabilities]
    : null;
}
/** The same switch is also a reason to offer Updates while a check is in progress. */
export function offersBackgroundDownload(s: DesktopUpdateSnapshot | null): boolean {
  return !!s && !!sourceFor(s) && !downloadBlocked(s.install);
}

function sourceFor(s: DesktopUpdateSnapshot) {
  if (capabilityLine(s)) return;
  return s.tracks.find((t) => t.track === s.selectedTrack)?.source;
}

/** Why a build can't install updates when nothing went wrong: it is merely so. */
const MERELY_UNAVAILABLE: readonly string[] = [
  "build-not-signed",
  "windows-install-pending-trial",
  "no-installer-path",
  "windows-folder-quote",
];
export function showUpdateFooter(s: DesktopUpdateSnapshot | null, pending = s?.pendingTrack) {
  if (!s || pending || !sourceFor(s)) return false;
  switch (s.state.kind) {
    case "offered":
    case "downloading":
    case "verified":
    case "preparing":
    case "handing-off":
    case "handed-to-system":
    case "handoff-unconfirmed":
    case "handoff-failed":
      return true;
    case "failed":
      return s.state.stage !== "preferences";
    default:
      return false;
  }
}

type UpdateAction =
  | "Open download page"
  | "Check for updates"
  | "Try again"
  | "Download"
  | "Restart to Update"
  | "Move to Applications"
  | "Quit and open";

function registrationFailed({ install }: DesktopUpdateSnapshot) {
  return (
    install.kind === "unavailable-in-this-build" && install.reason === "windows-registration-failed"
  );
}

/**
 * The failed try that still stands beside what shows now; null while it is what shows, and where no
 * update goes in from here, which has a notice of its own.
 */
function failedBefore(s: DesktopUpdateSnapshot, pending: UpdateTrack | null) {
  const last = downloadBlocked(s.install) ? null : s.lastFailure;
  const stands = !pending && s.state.kind !== "nothing-newer" && !updateTryFailed(s.state);
  return last && stands && last.track === s.selectedTrack ? last : null;
}

/**
 * Whether the page says that the connection couldn't be verified: nobody is sent to fetch an
 * installer over it.
 */
function unverified(s: DesktopUpdateSnapshot, pending: UpdateTrack | null) {
  return [pending ? null : s.state, failedBefore(s, pending)?.state].some(
    (state) => state?.kind === "failed" && state.reason === "certificate-refused",
  );
}

/** Why the page offers the Windows installer to run by hand; null where it doesn't. */
function windowsInstaller(s: DesktopUpdateSnapshot, pending: UpdateTrack | null, windows: boolean) {
  if (unverified(s, pending)) return null;
  if (s.install.kind === "unavailable-in-this-build" && s.install.reason === "windows-all-users")
    return "everyone";
  // Another download may well end the same way, so there is a way on without it.
  if (windows && !pending && updateTryFailed(s.state)) return "failed";
  if (windows && !pending && s.state.kind === "failed" && BROWSER_MAY.includes(s.state.reason))
    return "failed";
  if (!pending && s.state.kind === "offered" && registrationFailed(s)) return "retry";
  return failedBefore(s, pending) ? "failed" : null;
}

/**
 * The app's own update action as the card shows it: none without a track to act on. The move that
 * updates need first comes before it.
 */
export function shownUpdateAction(
  s: DesktopUpdateSnapshot | null,
  pending: UpdateTrack | null,
  windows = false,
): UpdateAction | null {
  if (!s) return null;
  if (windowsInstaller(s, pending, windows) && s.state.kind !== "nothing-newer")
    return "Open download page";
  const move = misplacedLines(s.install)?.button;
  if (move) return move;
  const { action } = updateRow(s, pending);
  return action && s.selectedTrack ? action : null;
}

/**
 * The page's one filled button: the download link or the move to Applications, else
 * "Restart to Update", else "Download", else OpenClaw's "Update OpenClaw to …". Every other button on the page is quiet.
 */
export function filledUpdate(appAction: UpdateAction | null): "app" | "openclaw" {
  return appAction === "Restart to Update" ||
    appAction === "Open download page" ||
    appAction === "Download" ||
    appAction === "Move to Applications" ||
    appAction === "Quit and open"
    ? "app"
    : "openclaw";
}

function updateRow(
  s: DesktopUpdateSnapshot,
  pending: UpdateTrack | null,
  device?: string,
  installer = false,
): {
  line: string;
  action?: UpdateAction | undefined;
  /** The row says the check failed: it carries the small triangle. */
  checkFailed?: boolean;
} {
  const { state } = s;
  const source = sourceFor(s);
  const unavailable = capabilityLine(s);
  const retryRegistration = registrationFailed(s);
  /** An offered build's version, on the track the check read (F-561). */
  const offered = (version: string) => versionLabel(version, s.selectedTrack);
  if (unavailable || !source) return { line: unavailable ?? capabilities["not-configured"] };
  if (pending) return { line: "Not checked yet." };
  switch (state.kind) {
    case "not-checked":
      return {
        line: "Not checked yet.",
        action: retryRegistration ? "Try again" : "Check for updates",
      };
    case "checking":
      return { line: `Checking ${source}…` };
    case "nothing-newer": {
      const date =
        s.lastCheck && s.lastCheck.track === s.selectedTrack ? new Date(s.lastCheck.readAt) : null;
      const time =
        date && Number.isFinite(date.getTime())
          ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
          : null;
      return {
        line:
          s.selectedTrack &&
          s.runningTrack &&
          s.runningVersion &&
          s.selectedTrack !== s.runningTrack
            ? `No newer ${names[s.selectedTrack]} build was offered. Clawtrate ${versionLabel(s.runningVersion, s.runningTrack)} is still running.`
            : "Up to date." + (time ? ` Checked at ${time}.` : ""),
        action: retryRegistration ? "Try again" : "Check for updates",
      };
    }
    case "offered":
      return {
        line: `Clawtrate ${offered(state.version)} is available.`,
        action: retryRegistration
          ? "Try again"
          : downloadBlocked(s.install)
            ? "Check for updates"
            : "Download",
      };
    case "downloading":
      if (state.received >= state.expected)
        return { line: `Checking the downloaded update for Clawtrate ${offered(state.version)}…` };
      return {
        line: `Downloading Clawtrate ${offered(state.version)}… ${megabytes(state.received, Math.floor)} of ${megabytes(state.expected, Math.ceil)}`,
      };
    case "preparing":
      return { line: `Preparing Clawtrate ${offered(state.version)} for restart…` };
    case "handing-off":
      return { line: `Handing Clawtrate ${offered(state.version)} to the system updater…` };
    case "handed-to-system":
      return {
        line: "Clawtrate handed the update to the macOS updater. After restart, Clawtrate reports the version that is running.",
      };
    case "handoff-unconfirmed":
      return {
        line: "Clawtrate couldn't confirm that the macOS updater accepted the update. macOS may still install it when Clawtrate quits. After reopening, Clawtrate reports the version that is running.",
      };
    case "handoff-failed":
      return {
        line: refusalLine(state.reason),
        action: "Check for updates",
      };
    case "verified": {
      const needsRoom = needsRoomLine(s);
      if (needsRoom) return { line: needsRoom, action: "Try again" };
      if (s.install.kind === "unavailable-in-this-build") {
        if (s.install.reason === "artifact-changed")
          return { line: refusalLine(s.install.reason), action: "Check for updates" };
        if (s.install.reason === "inspection-failed")
          return {
            line: `Clawtrate ${offered(state.version)} was downloaded.`,
            action: "Check for updates",
          };
      }
      if (restartCapability(s))
        return {
          line: `Clawtrate ${offered(state.version)} is downloaded and checked. Ready to install.`,
          action: "Restart to Update",
        };
      return {
        line: `Clawtrate ${offered(state.version)} is downloaded and checked. It can't be installed from this screen.`,
      };
    }
    case "failed":
      if (state.stage === "preferences")
        return { line: "Couldn't read or save the update settings.", action: "Check for updates" };
      if (state.stage === "download") {
        let line = `Couldn't download the update.${proxyLine(state.reason, device, installer)}`;
        if (state.reason === "hash-mismatch" || state.reason === "size-mismatch")
          line = "The downloaded file doesn't match the update source.";
        else if (state.reason === "artifact-changed")
          line = "Couldn't verify the saved update again.";
        else if (state.reason === "write-failed") line = "Couldn't save the update on this device.";
        return { line, action: "Check for updates" };
      }
      if (state.reason === "no-file-for-this-system")
        return {
          line: "The update source has no file for this system.",
          action: "Check for updates",
        };
      return {
        line: `Couldn't check for updates.${proxyLine(state.reason, device, installer)}`,
        action: "Try again",
        checkFailed: true,
      };
  }
}

function preferenceLine(s: DesktopUpdateSnapshot) {
  switch (s.preferenceIssue) {
    case "attempt-not-read":
      return "Couldn't read the last update attempt.";
    case "preferences-not-read":
      return "Couldn't read the saved update settings.";
    case "track-not-saved":
      return (
        s.selectedTrack && `Couldn't save the track. ${names[s.selectedTrack]} is still selected.`
      );
    case "last-check-not-saved":
      return "Couldn't save the time of the last check.";
    case "update-folder-unavailable":
      return "Couldn't prepare update storage on this device.";
    case null:
      return null;
  }
}

/** Why the last inspection failed, in plain words, and its full record to copy. */
function FailureDetails({
  failure,
  runningVersion,
}: {
  failure: UpdateInspectionFailure;
  runningVersion: string | null;
}) {
  const [copied, setCopied] = useState<CopyResult | null>(null);
  const { copied: checked, copy } = useCopied();
  const record = useRef<HTMLPreElement>(null);
  const details = inspectionFailureDetails(failure, runningVersion);
  useEffect(() => {
    if (copied === "manual" && record.current) selectContents(record.current);
  }, [copied]);
  return (
    <div className="update-failure">
      <p>{inspectionFailureLine(failure)}</p>
      <div className="b-actions">
        <button type="button" className="button" onClick={() => void copy(details).then(setCopied)}>
          <CopyFace copied={checked}>Copy details</CopyFace>
        </button>
      </div>
      {copied === "copied" && (
        <p className="b-hint" role="status">
          Copied the details.
        </p>
      )}
      {copied === "manual" && (
        <>
          <p className="b-hint" role="status">
            Couldn't copy. The details are selected: {shortcutKeys("press Command-C to copy them.")}
          </p>
          <pre ref={record} className="update-failure-record">
            {details}
          </pre>
        </>
      )}
    </div>
  );
}

// React detaches this ref before removing the focused button. Progress updates
// never move focus, and the result stays in the dialog's normal reading order.
function focusResultOnRemoval(button: HTMLButtonElement | null) {
  if (button)
    return () => {
      if (document.activeElement === button)
        button.closest<HTMLElement>(".update-result, .engine-update")?.focus();
    };
}

/**
 * The same for what goes for good: a row with its button, as after Cancel where it is only `offered`,
 * or a button alone.
 */
export function focusTitleOnRemoval(node: HTMLElement | null) {
  if (node)
    return () => {
      if (node.contains(document.activeElement))
        document.getElementById("b-section-title")?.focus();
    };
}

/**
 * One build's list of what it adds (F-554), behind a disclosure: plain lines,
 * no links. The panel's count opens all upcoming builds. Normally only the newest opens.
 */
function WhatsNew({
  title,
  lines,
  newest = false,
  open = false,
}: {
  title: string;
  lines: readonly string[];
  newest?: boolean;
  open?: boolean;
}) {
  return (
    <details className="b-disclosure whats-new" data-testid="whats-new" open={open}>
      <summary data-testid={newest ? "update-changes" : undefined}>
        <ChevronIcon />
        {title}
      </summary>
      <ul className="b-disclosure-body whats-new-lines">
        {lines.map((line, index) => (
          <li key={index}>{line}</li>
        ))}
      </ul>
    </details>
  );
}

/** The running build's date and commit, for support (F-561), closed until opened. */
/**
 * Build details, one level down from the card's first row: the standing facts about this copy and
 * where it looks for updates, and the build's date and commit for support. Shown whenever it has
 * one of them.
 */
function BuildDetails({
  build,
  facts,
  value,
}: {
  build: DesktopUpdateSnapshot["build"];
  facts: ReadonlyArray<{ id?: string; text: string }>;
  /** At the row's right end: the device and the track this build runs on, those known. */
  value: string;
}) {
  if (!build && facts.length === 0) return null;
  return (
    <details className="b-disclosure build-details" data-testid="build-details">
      <summary>
        <ChevronIcon />
        Build details
        {value && <span className="build-details-value">{value}</span>}
      </summary>
      {facts.map((fact) => (
        <p key={fact.text} id={fact.id} className="build-fact">
          {fact.text}
        </p>
      ))}
      {build && (
        <dl className="facts">
          {build.releaseDate && (
            <div>
              <dt>Built</dt>
              <dd className="b-wrap-value">
                {build.releaseDate.slice(0, 16).replace("T", " ")} UTC
              </dd>
            </div>
          )}
          {build.commit && (
            <div>
              <dt>Commit</dt>
              <dd className="b-wrap-value">
                <code>{build.commit}</code>
              </dd>
            </div>
          )}
        </dl>
      )}
    </details>
  );
}

/** The rail consumes a confirmed update immediately. A surface that was open when it arrived
 * keeps that same result until closed, another update starts, or we change machines. */
export function useEngineResult(open: boolean): EngineResult | null {
  const current = useClawtrateSelector(
    ({ engineUpdate, connection }) => ({
      ...gatewayStamp(connection),
      update: engineUpdate,
      version: connection.status === "connected" ? connection.serverVersion : null,
      there: updatedElsewhere(connection),
    }),
    shallowEqual,
  );
  const { update, there } = current;
  const [seen, setSeen] = useState<(GatewayStamp & EngineResult) | null>(null);
  if (!open || (update && (update.phase !== "updated" || update.atNextStart))) {
    if (seen) setSeen(null);
    return null;
  }
  if (update?.phase === "updated") {
    if (current.gatewayId !== null && (seen?.to !== update.to || !sameStamp(seen, current)))
      setSeen({ ...gatewayStamp(current), to: update.to, there });
    return { to: update.to, there };
  }
  if (seen && (!sameStamp(seen, current) || (current.version && current.version !== seen.to))) {
    setSeen(null);
    return null;
  }
  return seen;
}

/**
 * The engine's own update, in the title bar's panel and in Settings › Updates: where it stands and
 * what can be done. `quiet` beside the app's own filled button, as a card has one (rule 9).
 * `offered`: only where `updateOffered`, under a line that says why it has to be updated.
 * `onHide`: a choice here closes the panel it is in.
 */
export function EngineUpdate({
  engine,
  quiet = false,
  offered = false,
  visible = true,
  result = null,
  onHide,
}: {
  engine: ReturnType<typeof useDesktopUpdateSnapshot>["engine"];
  quiet?: boolean;
  offered?: boolean;
  visible?: boolean;
  result?: EngineResult | null;
  onHide?: () => void;
}) {
  const state = useClawtrateState();
  const bridge = useBridge();
  const card: EngineCard | null =
    result !== null ? { title: updatedSaid(result), actions: [] } : engineCard(engine, state);
  const scene = result !== null ? "updated" : repairFor(state.engineUpdate);
  const row = useRef<HTMLDivElement>(null);
  /** The card's height where the wait was chosen, kept until the update ends. */
  const [held, setHeld] = useState(0);
  const placed = useCallback(
    (node: HTMLDivElement | null) => {
      row.current = node;
      return offered ? focusTitleOnRemoval(node) : undefined;
    },
    [offered],
  );
  // When the illustration replaces the focused button in a short window, keep the
  // status below it in view. Leave anyone reading another part of the panel alone.
  useLayoutEffect(() => {
    if (visible && scene && row.current?.matches(":focus"))
      row.current.scrollIntoView({ block: "nearest" });
  }, [visible, scene]);
  const version =
    result?.to ??
    (state.engineUpdate?.phase === "rolled-back"
      ? state.engineUpdate.version
      : state.connection.serverVersion);
  // The engine is asked first, and Update engine offered only once it answers.
  const due = result === null && engineCheckDue(engine, state);
  useEffect(() => {
    if (due) void bridge.invoke({ type: "checkEngineUpdate" }).catch(() => {});
  }, [due, bridge]);
  if (!card || (offered && !updateOffered(card, state.engineUpdate))) return null;
  return (
    <div
      ref={placed}
      className="settings-card-row engine-update"
      data-scene={visible && scene ? scene : undefined}
      // The warning goes with the choice. A shorter card would bring the next computer's row up
      // under a second press.
      style={{
        minHeight: card.busy || card.actions[0]?.send === "now" ? held || undefined : undefined,
      }}
      aria-busy={card.busy}
      tabIndex={-1}
      role="group"
      aria-label={updateName(result ? result.there : updatedElsewhere(state.connection))}
    >
      <div className="settings-card-text">
        {visible && scene && <EngineScene phase={scene} version={version} />}
        {/* What it says changes as the update goes, with the buttons outside what is read out. */}
        <div className="settings-card-text" role="status">
          <span className="settings-card-title">
            {result !== null && <CheckIcon />}
            {card.title}
          </span>
          {card.line && <small>{card.line}</small>}
          {card.still && <small>{card.still}</small>}
        </div>
        {card.actions.length > 0 && (
          <div className="settings-actions">
            {card.actions.map(({ label, send, stops, filled }) => (
              <button
                ref={focusResultOnRemoval}
                key={label}
                type="button"
                data-send={send}
                className="button"
                data-variant={filled && !quiet ? "primary" : undefined}
                onClick={(event) => {
                  // Keep the waiting card under a second click or tap. Closing the panel
                  // would expose the sidebar. Keyboard presses and retries still close it.
                  const pointerChoice =
                    event.detail > 0 && card.actions.some((action) => action.send === "now");
                  if (send === "update" && pointerChoice)
                    setHeld(row.current?.getBoundingClientRect().height ?? 0);
                  if (
                    send === "dismiss" ||
                    (send === "update" && !pointerChoice && workingBots(state))
                  ) {
                    onHide?.();
                    event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
                  }
                  void bridge
                    .invoke(
                      send === "dismiss"
                        ? { type: "dismissEngineUpdate" }
                        : send === "check"
                          ? { type: "checkEngineUpdate" }
                          : send === "ssh"
                            ? {
                                type: "machineUpdateEngine",
                                homeId: sshHome(state.connection) ?? "",
                                ...(stops && { stops }),
                              }
                            : send === "now"
                              ? { type: "updateEngine", now: true }
                              : { type: "updateEngine" },
                    )
                    .catch(() => {});
                }}
              >
                <span>{label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * That the update went through, in the rail's notice once the engine came back on its new version.
 * The state it came from is put away at once; the notice stays until it is closed. The window may be
 * on its way to another computer by then, so it keeps the name of the one it is about.
 */
export function EngineUpdatedNotice() {
  const { engineUpdate, connection } = useClawtrateState();
  const bridge = useBridge();
  const to =
    engineUpdate?.phase === "updated" && !engineUpdate.atNextStart ? engineUpdate.to : null;
  const there = updatedElsewhere(connection);
  const [shown, setShown] = useState<EngineResult | null>(null);
  if (to !== null && (to !== shown?.to || there !== shown.there)) setShown({ to, there });
  useEffect(() => {
    if (to !== null) void bridge.invoke({ type: "dismissEngineUpdate" }).catch(() => {});
  }, [to, bridge]);
  if (shown === null) return null;
  return (
    <div className="rail-notice" data-tone="info" role="status" data-testid="engine-updated">
      <span>{updatedSaid(shown)}</span>
      <button
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Dismiss"
        onClick={() => setShown(null)}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

/**
 * Before a restart that would lose something unsent, from the title bar and from this page.
 * `version`: as the place that asks names it.
 */
export function ConfirmRestart({
  version,
  completesOnQuit,
  ...props
}: { version: string; completesOnQuit: true | undefined } & Pick<
  ComponentProps<typeof Confirm>,
  "fallbackFocus" | "details" | "onCancel" | "onAction"
>) {
  const opensItself = opensItselfLine(useBridge().info.setup?.platform);
  return (
    <Confirm
      title="Restart to update?"
      action="Restart"
      text={`Clawtrate closes, installs version ${version} and opens again.${completesOnQuit ? " If that doesn't finish, it may install the next time you quit." : ""}${opensItself ? ` ${opensItself}` : ""}`}
      {...props}
    />
  );
}

/** Before a move to Applications that would lose something unsent, as before a restart. */
export function ConfirmMove({
  install,
  ...props
}: { install: DesktopUpdateSnapshot["install"] } & Pick<
  ComponentProps<typeof Confirm>,
  "fallbackFocus" | "details" | "onCancel" | "onAction" | "focusSelf"
>) {
  const misplaced = misplacedLines(install);
  if (misplaced?.button === "Quit and open")
    return (
      <Confirm
        title={misplaced.title}
        action={misplaced.button}
        cancel="Not now"
        text={misplaced.line}
        plain={!props.details || undefined}
        {...props}
      />
    );
  return (
    <Confirm
      title="Move Clawtrate to Applications?"
      action="Move"
      text="Clawtrate closes and opens again."
      {...props}
    />
  );
}

/**
 * Asked by itself, once a start, when the person moved Clawtrate to Applications in Finder while it
 * was open (#5730).
 */
export function ArrivedQuestion({
  reading,
  waitingMessages,
}: {
  reading: ReturnType<typeof useDesktopUpdateSnapshot>;
  waitingMessages: string;
}) {
  const [answered, setAnswered] = useState(false);
  const install = reading.snapshot?.install;
  if (answered || !install || misplacedLines(install)?.button !== "Quit and open") return null;
  return (
    <ConfirmMove
      install={install}
      details={waitingMessages}
      focusSelf
      onCancel={() => setAnswered(true)}
      onAction={() => {
        setAnswered(true);
        void reading.moveToApplications();
      }}
    />
  );
}

export function Updates({
  snapshot: s,
  pending,
  message,
  working,
  retryRead,
  chooseTrack,
  check,
  download,
  restart,
  setBackgroundDownload,
  setIdleInstall,
  moveToApplications,
  moving = false,
  showAllChanges = false,
  waitingMessages = "",
  onOpenSending = null,
  version,
  device,
}: ReturnType<typeof useDesktopUpdateSnapshot> & {
  showAllChanges?: boolean;
  waitingMessages?: string;
  /** Opens the chat with a message still on its way, which an install by itself waits for. */
  onOpenSending?: (() => void) | null;
  /** This copy's version, said until a reading says it. */
  version?: string | undefined;
  /** What this device is, in a word: "Mac" or "Windows". Absent where the host doesn't say. */
  device?: string | undefined;
}) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [confirmMove, setConfirmMove] = useState(false);
  const result = useRef<HTMLDivElement>(null);
  if (!s)
    return (
      <div className="updates-section">
        {/* The card and its status row are keyed: they stay the same nodes when the settings are
            read, so focus on either survives. */}
        <div key="card" className="sp-card updates-card">
          <div
            key="result"
            className="update-result sp-row"
            tabIndex={-1}
            role="group"
            aria-label="Update status"
          >
            <span className="sp-icon" data-tile="" aria-hidden="true">
              <img className="update-app-mark" src={logoUrl} alt="" width={33} height={33} />
            </span>
            <span className="sp-words">
              <span className="sp-title">Clawtrate</span>
              <small className="sp-line update-status-line">
                {version && <span data-testid="update-version">{`Version ${version}`}</span>}
                {version && message && " · "}
                <span role="status">{message}</span>
              </small>
            </span>
            {message && (
              <button
                ref={focusResultOnRemoval}
                type="button"
                className="button"
                aria-disabled={working || undefined}
                onClick={retryRead}
              >
                Retry reading settings
              </button>
            )}
          </div>
        </div>
      </div>
    );

  const installer = windowsInstaller(s, pending, device === "Windows");
  // A failed check doesn't know of a new version.
  const newer = !!installer && s.state.kind === "failed" && s.state.stage === "download";
  const { line, action, checkFailed } = updateRow(s, pending, device, newer);
  const running = s.runningVersion ?? version;
  const source = sourceFor(s);
  const state = s.state;
  const downloading = !pending && state.kind === "downloading" && state.received < state.expected;
  const notice = preferenceLine(s);
  const capability = restartCapability(s);
  const unavailable =
    installer === "retry"
      ? "Clawtrate couldn't check how it's installed on this PC, so it can't download the update yet."
      : s.install.kind === "unavailable-in-this-build"
        ? refusalLine(s.install.reason)
        : null;
  // Where this copy can't be updated has a row of its own, there from the first moment.
  const misplaced = misplacedLines(s.install);
  const installNotice =
    installer !== "everyone" &&
    !misplaced &&
    (source ||
      (state.kind === "failed" &&
        state.reason === "unsupported-system" &&
        s.install.kind === "unavailable-in-this-build" &&
        s.install.reason === "no-installer-path")) &&
    state.kind !== "handoff-failed" &&
    !handoffLocked(state) &&
    // These two send the person to the installer.
    !(
      unverified(s, pending) &&
      s.install.kind === "unavailable-in-this-build" &&
      (s.install.reason === "windows-all-users" || s.install.reason === "windows-folder-quote")
    ) &&
    unavailable !== line
      ? unavailable
      : null;
  // A build or system that merely can't install updates itself says so in a plain line; the
  // tinted note with its triangle stays for what went wrong.
  const plainNotice =
    s.install.kind === "unavailable-in-this-build" && MERELY_UNAVAILABLE.includes(s.install.reason);
  const failure = inspectionFailure(s);
  // Under the message it explains: the notice above, or else the update result.
  const failureInNotice = !!failure && installNotice === refusalLine("inspection-failed");
  const failureDetails = failure && (
    <FailureDetails failure={failure} runningVersion={s.runningVersion} />
  );
  const confirm = capability && !pending && capability.offerId === confirmId;
  if (confirmId && !confirm) setConfirmId(null);
  const locked = handoffLocked(state);
  // An update that didn't go in is said until the person tries again: the app's own check soon
  // finds it once more, and an offer alone would look as if nothing had happened. Where the source
  // offers nothing newer, there is nothing to try again. Any other result is said once, at the start.
  const failedUpdate =
    s.lastAttempt?.kind === "old-version-running" &&
    !s.lastAttempt.triedAgain &&
    !!source &&
    state.kind !== "nothing-newer";
  const attempt =
    !message &&
    !pending &&
    s.selectedTrack === s.lastAttempt?.track &&
    (failedUpdate ||
      (s.revision === 0 &&
        !working &&
        (state.kind === "not-checked" ||
          (state.kind === "failed" && state.reason === "invalid-version"))))
      ? attemptLine(s.lastAttempt, s.runningTrack, state.kind === "not-checked")
      : null;
  // It names its own version, unless the attempt before it on its line does: the offer beside it may
  // be a newer one, which nobody tried yet.
  const before = failedBefore(s, pending);
  const failedLine =
    before &&
    (attempt && s.lastAttempt?.target === before.version
      ? ""
      : `Clawtrate ${versionLabel(before.version, before.track)} wasn't installed. `) +
      // Its own words say that no update ever installs here, which the offer beside it denies.
      (before.state.reason === "no-installer-path"
        ? "Couldn't install it from here."
        : updateRow({ ...s, state: before.state }, null, device, !!installer).line);
  const saving = s.pendingTrack
    ? `Saving ${names[s.pendingTrack]} as the update track…`
    : pending
      ? "Changing the update track…"
      : null;
  const announcement = downloading
    ? `Downloading Clawtrate ${versionLabel(state.version, s.selectedTrack)}… ${Math.floor((10 * state.received) / state.expected) * 10}%`
    : line;
  const nextSource =
    !pending && source && s.selectedTrack && s.runningTrack && s.selectedTrack !== s.runningTrack
      ? `The next check asks the ${names[s.selectedTrack]} source.`
      : null;
  const tracks = source && s.tracks.length === 2;
  // The background-download switch: wherever Download shows, so does it.
  const backgroundSwitch = offersBackgroundDownload(s);
  const shownAction = action && s.selectedTrack ? action : null;
  // Beside the installer's row, its link is the filled one.
  const filled = !installer && filledUpdate(shownAction) === "app";
  // Standing facts, one level down in Build details: what this copy is, where it looks, and that
  // a ready download matched the source.
  const runningTrackFact =
    s.runningVersion && s.runningTrack ? `This copy is a ${names[s.runningTrack]} build.` : null;
  // Where it checks, in the states that said so on the first row: never beside a Download, whose
  // file comes from elsewhere, nor while a track is being chosen.
  const sourceFact =
    shownAction &&
    shownAction !== "Restart to Update" &&
    shownAction !== "Download" &&
    !(shownAction === "Try again" && (state.kind === "offered" || capability))
      ? `Checks ${source} for a newer build.`
      : null;
  // A checked download, ready or not installable from here: never one that changed since.
  const checkedFact =
    state.kind === "verified" &&
    !(s.install.kind === "unavailable-in-this-build" && s.install.reason === "artifact-changed")
      ? "The download's size and checksum match the update source."
      : null;
  const facts = [
    ...(runningTrackFact ? [{ text: runningTrackFact }] : []),
    ...(sourceFact ? [{ id: "update-source-fact", text: sourceFact }] : []),
    ...(checkedFact ? [{ text: checkedFact }] : []),
  ];
  // What the action button is described by: where it checks.
  const describedBy = sourceFact ? "update-source-fact" : undefined;
  return (
    <div className="updates-section">
      {installNotice && !plainNotice && (
        <div className="b-note" data-tone="warn">
          <WarnIcon />
          {failureInNotice ? (
            <div>
              <p>{installNotice}</p>
              {failureDetails}
            </div>
          ) : (
            <p>{installNotice}</p>
          )}
        </div>
      )}
      <div key="card" className="sp-card updates-card">
        {/* This build, where its updates stand, and the one thing to do about it. */}
        <div
          key="result"
          ref={result}
          className="update-result sp-row"
          tabIndex={-1}
          role="group"
          aria-label="Update status"
        >
          <span className="sp-icon" data-tile="" aria-hidden="true">
            <img className="update-app-mark" src={logoUrl} alt="" width={33} height={33} />
          </span>
          <div className="sp-words">
            <span className="sp-title">Clawtrate</span>
            {/* The version, then what the check says, on one quiet line. */}
            <small className="sp-line update-status-line">
              {running && (
                <>
                  <span data-testid="update-version">{`Version ${running}`}</span>
                  {" · "}
                </>
              )}
              <span data-testid="update-line">
                {/* A check that failed: a small triangle before its sentence, never tinted, on a
                    signed and an unsigned build alike. */}
                {checkFailed && <WarnIcon className="update-failed-mark" aria-hidden="true" />}
                {line}
              </span>
            </small>
            {downloading && (
              <progress
                aria-label={`Downloading Clawtrate ${versionLabel(state.version, s.selectedTrack)}`}
                value={state.received}
                max={state.expected}
              />
            )}
            {!failureInNotice && failureDetails}
            {cleanupLine(s) && <small className="sp-line">{cleanupLine(s)}</small>}
            {notice && !pending && <small className="sp-line">{notice}</small>}
            {(attempt || failedLine) && (
              <small className="sp-line">{[attempt, failedLine].filter(Boolean).join(" ")}</small>
            )}
            {message && <small className="sp-line">{message}</small>}
          </div>
          {shownAction && (
            <button
              ref={focusResultOnRemoval}
              key={action}
              type="button"
              className="button"
              aria-disabled={working || undefined}
              data-variant={filled ? "primary" : undefined}
              aria-describedby={describedBy}
              onClick={() => {
                if (working) return;
                // Looks for room again first: nothing restarts unless there is enough now.
                if (capability?.needsRoom && !waitingMessages) void restart(capability.offerId);
                else if (capability) setConfirmId(capability.offerId);
                else if (
                  (action === "Download" || action === "Try again") &&
                  state.kind === "offered"
                )
                  void download(state.offerId);
                else if (s.selectedTrack) void check(s.selectedTrack, s.revision);
              }}
            >
              {action}
            </button>
          )}
        </div>
        {installer && (
          <div className="sp-row update-move">
            <span className="sp-words">
              <span className="sp-title">
                {installer === "everyone"
                  ? "Installed for everyone on this PC"
                  : "Install the update yourself"}
              </span>
              <small className="sp-line">
                {"version" in state && state.version === s.lastFailure?.noRoom
                  ? WINDOWS_NO_ROOM_STEPS
                  : WINDOWS_INSTALL_STEPS}
              </small>
            </span>
            <a
              className="button"
              data-variant={state.kind === "nothing-newer" ? undefined : "primary"}
              href="https://clawtrate.dev/download/windows/"
              target="_blank"
              rel="noreferrer noopener"
            >
              Open download page
            </a>
          </div>
        )}
        {misplaced && (
          <div className="sp-row update-move">
            <span className="sp-words">
              <span className="sp-title">{misplaced.title}</span>
              <small className="sp-line">{misplaced.line}</small>
            </span>
            {misplaced.button && (
              <button
                type="button"
                className="button"
                data-variant="primary"
                aria-disabled={moving || undefined}
                onClick={() => {
                  if (moving) return;
                  if (waitingMessages) setConfirmMove(true);
                  else void moveToApplications();
                }}
              >
                {moving && misplaced.button !== "Quit and open" ? "Moving…" : misplaced.button}
              </button>
            )}
          </div>
        )}
        {(tracks || saving || nextSource) && (
          <div className="sp-row update-track">
            <span className="sp-words">
              <span className="sp-title" id="update-track-title">
                Update track
              </span>
              {saving && <small className="sp-line">{saving}</small>}
              {nextSource && <small className="sp-line">{nextSource}</small>}
              {tracks && !saving && !nextSource && (
                <small className="sp-line">Use this track for the next check.</small>
              )}
            </span>
            {tracks && (
              <fieldset
                disabled={locked || !!confirm}
                role="radiogroup"
                aria-labelledby="update-track-title"
                className="update-track-choices"
              >
                {s.tracks.map(({ track }) => (
                  <label key={track}>
                    <input
                      type="radio"
                      name="update-track"
                      aria-disabled={pending ? true : undefined}
                      checked={s.selectedTrack === track}
                      onKeyDown={(e) => {
                        if (
                          pending &&
                          [" ", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)
                        )
                          e.preventDefault();
                      }}
                      onClick={(e) => {
                        if (pending) e.preventDefault();
                      }}
                      onChange={() => {
                        if (!pending) void chooseTrack(track);
                      }}
                    />
                    {names[track]}
                  </label>
                ))}
              </fieldset>
            )}
          </div>
        )}
        {/* Not where Download itself is withheld: nothing would install what it fetched. */}
        {backgroundSwitch && (
          <div className="sp-row background-download">
            <span className="sp-words">
              <span className="sp-title" id="background-download-label">
                Download updates in the background
              </span>
              <small className="sp-line" id="background-download-line">
                Downloads each newer build as soon as it's found.
              </small>
            </span>
            <button
              type="button"
              className="b-switch"
              role="switch"
              aria-checked={s.backgroundDownload === true}
              aria-labelledby="background-download-label"
              aria-describedby="background-download-line"
              onClick={() => void setBackgroundDownload(s.backgroundDownload !== true)}
            />
          </div>
        )}
        {/* A Mac's alone, and only while it has updates to install. */}
        {backgroundSwitch && s.backgroundDownload && s.idleInstall !== undefined && (
          <div className="sp-row idle-install">
            <span className="sp-words">
              <span className="sp-title" id="idle-install-label">
                Install while this Mac is idle
              </span>
              <small className="sp-line" id="idle-install-line">
                {s.asksPassword
                  ? "On this Mac an update needs an administrator's password, so it waits until you restart to update."
                  : "Only when the screen is locked or the screen saver is on, this Mac has been idle for 10 minutes, and no bot on this Mac would be interrupted."}
              </small>
              {state.kind === "verified" && s.installsByItself && onOpenSending && (
                <small className="sp-line update-waits">
                  Waiting for a message that hasn't been sent yet.{" "}
                  <button type="button" className="link-button" onClick={onOpenSending}>
                    Open chat
                  </button>
                </small>
              )}
            </span>
            <button
              type="button"
              className="b-switch"
              role="switch"
              aria-checked={s.idleInstall}
              aria-labelledby="idle-install-label"
              aria-describedby="idle-install-line"
              onClick={() => void setIdleInstall(!s.idleInstall)}
            />
          </div>
        )}
        {/* Notes from the site, not the app's own status: outside the status row, under their build. */}
        {s.whatsNew?.coming.map((build, index) => (
          <WhatsNew
            key={build.version}
            title={`What's new in ${versionLabel(build.version, s.selectedTrack)}`}
            lines={build.items}
            newest={index === 0}
            open={showAllChanges || index === 0}
          />
        ))}
        <BuildDetails
          build={s.build}
          facts={facts}
          value={[device, s.runningTrack && names[s.runningTrack]].filter(Boolean).join(" · ")}
        />
        {s.whatsNew?.running && (
          <WhatsNew title="What's new in this build" lines={s.whatsNew.running} />
        )}
      </div>
      {installNotice && plainNotice && <p className="updates-plain-note">{installNotice}</p>}
      {confirm && state.kind === "verified" && (
        <ConfirmRestart
          fallbackFocus={result}
          version={versionLabel(state.version, s.selectedTrack)}
          completesOnQuit={capability.completesOnQuit}
          details={waitingMessages}
          onCancel={() => setConfirmId(null)}
          onAction={() => {
            setConfirmId(null);
            void restart(capability.offerId);
          }}
        />
      )}
      {confirmMove && (
        <ConfirmMove
          install={s.install}
          fallbackFocus={result}
          details={waitingMessages}
          onCancel={() => setConfirmMove(false)}
          onAction={() => {
            setConfirmMove(false);
            void moveToApplications();
          }}
        />
      )}
      <span className="visually-hidden" role="status">
        {[
          saving ?? announcement,
          installNotice,
          !pending && notice,
          !downloading && attempt,
          !downloading && failedLine,
          message,
        ]
          .filter(Boolean)
          .join(" ")}
      </span>
    </div>
  );
}

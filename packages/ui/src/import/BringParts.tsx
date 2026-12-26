import { useBridge, useClawtrateState } from "../bridge.tsx";
import { ChevronIcon, CloseIcon } from "../icons.tsx";
import { requestBringOver } from "./door.ts";
import {
  connectedEngine,
  foundByProduct,
  noticeOf,
  useFound,
  type BringOver,
  type BringRun,
  type ChosenNote,
} from "./run.ts";
import { BRING_WORDS as W, foundWords } from "./words.ts";
import "./bring.css";

/** Under Choose folder: why the folder brought no bots, set apart as its answer. */
export function FolderNote({ note, typed = false }: { note: ChosenNote | null; typed?: boolean }) {
  if (note === null || (typed && note === "interrupted")) return null;
  // Typed for a machine, which runs macOS or Linux: a path of Windows's names no folder there.
  if (note === "windows" && typed) note = "refused";
  return (
    <p className="fr-line bring-folder-note" data-testid="bring-folder-note">
      {note === "refused"
        ? typed
          ? W.folderRefusedTyped
          : W.folderRefused
        : note === "link"
          ? typed
            ? W.folderLinkTyped
            : W.folderLink
          : note === "missing"
            ? W.folderMissing
            : note === "failed"
              ? W.folderFailed
              : note === "interrupted"
                ? W.folderInterrupted
                : note === "windows"
                  ? W.folderWindows
                  : W.folderEmpty}
    </p>
  );
}

/** What the notices of starts whose outcome is unknown show and do (`useBringOver`'s). */
export type StartNotices = Pick<BringOver, "starts" | "prevent" | "closeStart" | "retryStart">;

/** The notice when a run ended with its sheet closed: Show opens what came, Try again goes on. */
export function BringNotice({
  run,
  onShow,
  onRetry,
  onClose,
  starts = null,
  where = "this computer",
  onCheckAgain = () => {},
  onDismiss = onClose,
}: {
  run: BringRun | null;
  onShow: () => void;
  onRetry: () => void;
  onClose: () => void;
  /** Where the bringing over runs, for a run whose end couldn't be read. */
  where?: string;
  onCheckAgain?: () => void;
  /** Close on a run whose end couldn't be read: the notice goes, the run and its id stay. */
  onDismiss?: () => void;
  /** The starts whose outcome is unknown, on the machine the app is on: each one's notice. */
  starts?: StartNotices | null;
}) {
  // Newest first, each with only what it can do now.
  const unsure = [...(starts?.starts ?? [])].reverse().map((start) => (
    <div
      className="bring-notice"
      role="status"
      data-testid="bring-notice"
      data-start={start.state}
      key={start.press}
    >
      <p>
        {start.state === "refused"
          ? W.startRefused(where)
          : start.state === "settled"
            ? W.startSettled(where)
            : W.startUnsure(where)}
      </p>
      {start.state === "preventable" && (
        <button
          type="button"
          className="button"
          data-size="sm"
          onClick={() => void starts!.prevent(start.press).catch(() => {})}
        >
          {W.preventLateStart}
        </button>
      )}
      {start.canRetry && (
        <button
          type="button"
          className="button"
          data-size="sm"
          onClick={() => starts!.retryStart(start.press)}
        >
          {W.tryAgain}
        </button>
      )}
      <button
        type="button"
        className="icon-button"
        aria-label={W.close}
        title={W.close}
        onClick={() => starts!.closeStart(start.press)}
      >
        <CloseIcon />
      </button>
    </div>
  ));
  const front = runNotice({ run, onShow, onRetry, onClose, where, onCheckAgain, onDismiss });
  if (front === null && unsure.length === 0) return null;
  // A start left unconfirmed is never hidden by a later run: that run's notice goes above it.
  return (
    <div className="bring-notices">
      {front}
      {unsure}
    </div>
  );
}

function runNotice({
  run,
  onShow,
  onRetry,
  onClose,
  where,
  onCheckAgain,
  onDismiss,
}: {
  run: BringRun | null;
  onShow: () => void;
  onRetry: () => void;
  onClose: () => void;
  where: string;
  onCheckAgain: () => void;
  onDismiss: () => void;
}) {
  // A run whose end couldn't be read: said, with Check again, until it is known or put away.
  if (run?.unsettled !== undefined) {
    if (run.noticeHidden === true) return null;
    return (
      <div className="bring-notice" role="status" data-testid="bring-notice">
        <p>{W.checkFailed(where)}</p>
        <button type="button" className="button" data-size="sm" onClick={onCheckAgain}>
          {W.checkAgain}
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={W.close}
          title={W.close}
          onClick={onDismiss}
        >
          <CloseIcon />
        </button>
      </div>
    );
  }
  const notice = noticeOf(run);
  if (notice === null) return null;
  return (
    <div className="bring-notice" role="status" data-testid="bring-notice">
      <p>{notice.text}</p>
      <button
        type="button"
        className="button"
        data-size="sm"
        onClick={notice.partway ? onRetry : onShow}
      >
        {notice.partway ? W.tryAgain : W.show}
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label={W.close}
        title={W.close}
        onClick={onClose}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

/**
 * Settings' door, on the page of the machine the bots live on: what is found there, and the
 * sheet. Shown to a person who can manage it; it closes Settings for the sheet.
 */
export function BringOverRow({ name, onClose }: { name: string; onClose: () => void }) {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const brings = connection.canManage && connection.ownersAlone !== true;
  const { found } = useFound(bridge, brings, connectedEngine(connection));
  if (!brings) return null;
  const byProduct = foundByProduct(found);
  return (
    <div>
      <button
        type="button"
        className="b-open settings-card-row"
        data-page="bring-bots-over"
        onClick={() => {
          if (requestBringOver()) onClose();
        }}
      >
        <span className="settings-card-text">
          <span className="settings-card-title">{W.title}</span>
          {found.status === "ready" && (
            <small>{byProduct.length > 0 ? foundWords(byProduct) : W.noneYet(name)}</small>
          )}
        </span>
        <span className="settings-card-open" aria-hidden="true">
          <ChevronIcon />
        </span>
      </button>
    </div>
  );
}

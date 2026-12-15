// The files a bot handed over that aren't pictures, under the message that
// carried them (F-115): a document icon, the file's name and size, and Save.
// Nothing is fetched until the person asks. The desktop app saves it by its
// ids, up to the engine's own limit, and reads its bytes itself: none of them
// pass through the page. A host without that save reads the bytes
// (`readChatFile`) and hands them to the browser's download. Nothing is opened
// or run. "Saved" is said only once the host says the bytes are there. The file
// is read only while the host still has the connection that drew the row.
// Choosing the row opens the file in the Work pane (work-pane.md, section 12).

import {
  isTooLargeToSave,
  MAX_CHAT_FILE_BYTES,
  type ChatFile,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { useBridge } from "./bridge.tsx";
import { HandedCode, HandedPage, isCodeFile, isPageFile } from "./HandedPreview.tsx";
import { DownloadIcon, FileIcon } from "./icons.tsx";
import { screenStamp, shownStamp, type ShownStamp } from "./stamp.ts";
import { kindOf, metaLine } from "./work/artifact.ts";
import { collectBytes } from "./work/content.ts";
import { downloadBytes, saveHandedFile, type DownloadOutcome } from "./work/download.ts";
import { InteractivePage, interactivePage } from "./work/InteractivePage.tsx";
import { WorkLinksContext } from "./work/links.tsx";
import { noteRow } from "./work/reader-steps.ts";

export type Phase =
  /** `note`: a press while the host still saves this file from an earlier one says so. */
  | { status: "ready"; note?: string }
  | { status: "saving" }
  | { status: "saved" }
  | { status: "downloaded" }
  | { status: "too-large" }
  | { status: "failed"; message: string };

const LIMIT = `${MAX_CHAT_FILE_BYTES / 1_048_576} MB`;

/**
 * What the row says under the file's name, for each state. `hostReads`: the host saves the file by
 * its ids (`saveHanded`), so this app's own size limit isn't Save's.
 */
export function fileNote(file: ChatFile, phase: Phase, hostReads = false): string | null {
  if (file.artifactId === null)
    return "The gateway didn't hand this file over, so it can't be saved.";
  if (phase.status === "too-large" || (!hostReads && isTooLargeToSave(file.sizeBytes)))
    return `Too large to save here: Clawtrate saves files up to ${LIMIT}.`;
  switch (phase.status) {
    case "saving":
      return "Saving…";
    case "saved":
      return "Saved.";
    case "downloaded":
      return "Handed to your browser's downloads.";
    case "failed":
      return `Couldn't save it. ${phase.message}`;
    case "ready":
      return phase.note ?? null;
    default:
      return null;
  }
}

/** Whether Save hands the host only the file's ids: on the engine, where the host has that save. */
export const hostReadsSave = (bridge: ClawtrateBridge, onEngine: boolean) =>
  onEngine && bridge.saveHanded !== undefined;

/**
 * Save one file, saying each state as it comes: read it through the host, hand
 * its bytes to the host's save, and say "Saved" only once the host has. A
 * closed save dialog goes back to ready, saying nothing. A host that has its own save takes the
 * file by its ids (`hostReadsSave`).
 */
export async function saveChatFile(
  bridge: ClawtrateBridge,
  taskKey: string,
  file: ChatFile,
  set: (phase: Phase) => void,
  shown: ShownStamp,
): Promise<void> {
  const artifactId = file.artifactId;
  if (artifactId === null) return;
  set({ status: "saving" });
  const fail = (message: string) => set({ status: "failed", message });
  const ended = (outcome: DownloadOutcome | null) => {
    if (outcome === null) return set({ status: "ready" });
    if (!outcome.ok && outcome.busy) return set({ status: "ready", note: outcome.announcement });
    if (!outcome.ok) return fail(outcome.detail ?? outcome.announcement);
    set({ status: bridge.save ? "saved" : "downloaded" });
  };
  try {
    const stamp = await screenStamp(bridge, shown);
    if (hostReadsSave(bridge, true)) {
      const named = { taskId: taskKey, fileId: artifactId, name: file.name, stamp };
      return ended(await saveHandedFile(bridge, named));
    }
    const read = await bridge.invoke({ type: "readChatFile", key: taskKey, artifactId, stamp });
    if (read.status === "too-large") return set({ status: "too-large" });
    if (read.status !== "content") return fail(read.message);
    const data = await collectBytes(bridge, read.transfer, read.bytes);
    if (!(data instanceof Uint8Array)) return fail(data.message);
    ended(await downloadBytes(bridge, file.name, data));
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

/** The row's second line: its kind in the reader's own words, then its size; never its media type. */
export const fileDetails = (file: Pick<ChatFile, "name" | "mimeType" | "sizeBytes">) =>
  metaLine(file);

/** The row's name for its open button: "reviews-draft.pdf, PDF, 861 B. Open in the Work pane." */
export const openName = (file: ChatFile) =>
  `${[file.name, ...(file.updates ? ["Updated"] : []), ...metaLine(file).split(" · ")].join(", ")}. Open in the Work pane.`;

function BotFile({
  taskKey,
  file,
  sentAt,
}: {
  taskKey: string;
  file: ChatFile;
  sentAt: number | null;
}) {
  const bridge = useBridge();
  const links = useContext(WorkLinksContext);
  const rowId = `bot-file-${useId().replace(/[^\w-]/g, "")}`;
  // So Previous and Next in the pane know this file's row for "Show in chat".
  useEffect(() => noteRow(file, rowId), [file, rowId]);
  // The connection this row was drawn from: Save reads the file only while the host still has it.
  const [shown] = useState(() => shownStamp(bridge.getState().connection));
  const hostReads = hostReadsSave(bridge, true);
  const [phase, setPhase] = useState<Phase>({ status: "ready" });
  const row = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const artifactId = file.artifactId;
  const state =
    artifactId === null
      ? "unreadable"
      : !hostReads && isTooLargeToSave(file.sizeBytes)
        ? "too-large"
        : phase.status;
  const savable = state !== "unreadable" && state !== "too-large";

  const save = () => {
    // Pressed again while saving: nothing. The button stays focusable, so focus stays on it.
    if (phase.status === "saving") return;
    void saveChatFile(
      bridge,
      taskKey,
      file,
      (next) => {
        // The button goes once the file turns out too large: focus stays in the row.
        if (next.status === "too-large" && document.activeElement === button.current)
          row.current?.focus();
        setPhase(next);
      },
      shown,
    );
  };

  const note = fileNote(file, phase, hostReads);
  const [running, setRunning] = useState(false);
  if (interactivePage(file) || running)
    return (
      <div className="inline-delivery" id={rowId} ref={row} tabIndex={-1}>
        <InteractivePage
          taskKey={taskKey}
          file={file}
          onSave={save}
          saving={phase.status === "saving"}
          note={note}
          {...(running ? { onStop: () => setRunning(false) } : {})}
        />
      </div>
    );
  const details = fileDetails(file);
  const kind = kindOf(file.name, file.mimeType);
  const preview = artifactId !== null && !isTooLargeToSave(file.sizeBytes) && kind !== "other";
  const text = (
    <>
      <span className="bot-file-icon" data-kind={kind} aria-hidden="true">
        <FileIcon aria-hidden="true" />
        {kind === "word" && <b>W</b>}
      </span>
      <span className="bot-file-text">
        <span className="bot-file-name">{file.name}</span>
        {details && (
          <span className="bot-file-details">
            {file.updates && <span className="chip-tag">Updated · </span>}
            {details}
          </span>
        )}
      </span>
    </>
  );
  const open = links?.openArtifact;
  return (
    <>
      <div
        className="bot-file artifact"
        data-testid="bot-file"
        data-state={state}
        ref={row}
        tabIndex={-1}
        id={rowId}
      >
        {open ? (
          <button
            type="button"
            className="bot-file-open"
            aria-label={openName(file)}
            onClick={() => open({ taskKey, file, sentAt, shown, rowId })}
          >
            {text}
            <span className="bot-file-view" aria-hidden="true">
              {preview ? "Preview" : "Details"}
            </span>
          </button>
        ) : (
          text
        )}
        {savable && (
          <button
            ref={button}
            type="button"
            className="button bot-file-save"
            data-size="sm"
            aria-label={`Save ${file.name}`}
            aria-disabled={phase.status === "saving" ? true : undefined}
            onClick={save}
          >
            <DownloadIcon aria-hidden="true" />
            Save
          </button>
        )}
        {/* One live region, always in the page with the same role: each state's words are announced. */}
        <span className="bot-file-note" role="status">
          {note}
        </span>
      </div>
      {artifactId !== null &&
        (isPageFile(file) ? (
          <HandedPage
            taskKey={taskKey}
            file={file}
            sentAt={sentAt}
            onRun={() => setRunning(true)}
          />
        ) : isCodeFile(file) ? (
          <HandedCode taskKey={taskKey} file={file} sentAt={sentAt} />
        ) : null)}
    </>
  );
}

/** Files of a bot's message, in the order it gave them. */
export function BotFiles({
  taskKey,
  files,
  sentAt = null,
}: {
  taskKey: string;
  files: readonly ChatFile[];
  /** When the message that carried them was sent, when the conversation knows. */
  sentAt?: number | null;
}) {
  if (files.length === 0) return null;
  return (
    <div className="bot-files" data-testid="bot-files">
      {files.map((file, index) => (
        <BotFile
          key={`${file.artifactId ?? "none"}:${index}`}
          taskKey={taskKey}
          file={file}
          sentAt={sentAt}
        />
      ))}
    </div>
  );
}

// The files a bot handed over that aren't pictures, under the message that
// carried them (F-115): a document icon, the file's name and size, and Save.
// Nothing is fetched until the person asks. The desktop app saves it by its
// ids, up to the engine's own limit, and reads its bytes itself: none of them
// pass through the page. A host without that save reads the bytes
// (`readChatFile`) and hands them to the browser's download. Nothing is opened
// or run. "Saved" is said only once the host says the bytes are there. The file
// is read only while the host still has the connection that drew the row.
// Choosing the row opens the file in the Work pane (work-pane.md, section 12).
// The formats of one document the record names (`ChatFile.document`) are one card: its cover, its
// name, a chip for each format, and a chevron. Each opens in the Work pane, where it is saved.

import {
  isTooLargeToSave,
  MAX_CHAT_FILE_BYTES,
  type ChatFile,
  type ClawtrateBridge,
  type Transcript,
  type SavedPlace,
} from "@clawtrate/core";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppCard } from "./apps/AppCard.tsx";
import { useBridge } from "./bridge.tsx";
import { HandedCode, HandedPage, isCodeFile, isPageFile } from "./HandedPreview.tsx";
import { ChevronIcon, DownloadIcon, FileIcon } from "./icons.tsx";
import { messageFileDetail } from "./same-name-files.ts";
import { Saved } from "./SavedPlace.tsx";
import { screenStamp, shownStamp, type ShownStamp } from "./stamp.ts";
import { kindOf, metaLine } from "./work/artifact.ts";
import { collectBytes } from "./work/content.ts";
import { downloadBytes, saveHandedFile, type DownloadOutcome } from "./work/download.ts";
import type { FileSender } from "./work/file-sender.ts";
import { formatSize } from "./work/files-format.ts";
import { FormatMark, formatWord, SentIcon } from "./work/format-mark.tsx";
import { InteractivePage, interactivePage } from "./work/InteractivePage.tsx";
import { KeptWords, useKeptPages, usePagePlace } from "./work/KeptPages.tsx";
import { WorkLinksContext } from "./work/links.tsx";
import { noteRow } from "./work/reader-steps.ts";
import {
  chatDocuments,
  deliveryParts,
  placedParts,
  type ChatDocumentGroup,
} from "./work/sent-in-chat.ts";
import { coverFormat, SentCover } from "./work/Thumb.tsx";
import "./work/sent-in-chat.css";

export type Phase =
  /** `note`: a press while the host still saves this file from an earlier one says so. */
  | { status: "ready"; note?: string }
  | { status: "saving" }
  | { status: "saved"; note?: string; place?: SavedPlace }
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
      return phase.note ?? "Saved.";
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
 * file by its ids (`hostReadsSave`). How it ended, in words; null for a closed dialog.
 */
export async function saveChatFile(
  bridge: ClawtrateBridge,
  taskKey: string,
  file: ChatFile,
  set: (phase: Phase) => void,
  shown: ShownStamp,
): Promise<DownloadOutcome | null> {
  const artifactId = file.artifactId;
  if (artifactId === null) return null;
  set({ status: "saving" });
  const couldNot = (detail: string | null): DownloadOutcome => ({
    ok: false,
    announcement: `Couldn't save ${file.name}.`,
    detail,
  });
  const fail = (message: string) => {
    set({ status: "failed", message });
    return couldNot(message);
  };
  const ended = (outcome: DownloadOutcome | null) => {
    if (outcome === null) set({ status: "ready" });
    else if (!outcome.ok && outcome.busy) set({ status: "ready", note: outcome.announcement });
    else if (!outcome.ok)
      set({ status: "failed", message: outcome.detail ?? outcome.announcement });
    else if (outcome.alreadyThere) set({ status: "saved", note: outcome.announcement });
    else if (outcome.place) set({ status: "saved", place: outcome.place });
    else set({ status: bridge.save ? "saved" : "downloaded" });
    return outcome;
  };
  try {
    const stamp = await screenStamp(bridge, shown);
    if (hostReadsSave(bridge, true)) {
      const named = { taskId: taskKey, fileId: artifactId, name: file.name, stamp };
      return ended(await saveHandedFile(bridge, named));
    }
    const read = await bridge.invoke({ type: "readChatFile", key: taskKey, artifactId, stamp });
    if (read.status === "too-large") {
      set({ status: "too-large" });
      return couldNot(fileNote(file, { status: "too-large" }));
    }
    if (read.status !== "content") return fail(read.message);
    const data = await collectBytes(bridge, read.transfer, read.bytes);
    if (!(data instanceof Uint8Array)) return fail(data.message);
    return ended(await downloadBytes(bridge, file.name, data));
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

/** The row's second line: its kind in the reader's own words, then its size; never its media type. */
export const fileDetails = (file: Pick<ChatFile, "name" | "mimeType" | "sizeBytes">) =>
  metaLine(file);

/** The row's name for its open button: "reviews-draft.pdf, PDF, 861 B. Open in the Work pane." */
export const openName = (file: ChatFile, place?: string) =>
  `${[file.name, ...(place ? [place] : []), ...(file.updates ? ["Updated"] : []), ...metaLine(file).split(" · ")].join(", ")}. Open in the Work pane.`;

export function BotFile({
  taskKey,
  openTask,
  file,
  sender,
  sentAt,
  sent,
}: {
  taskKey: string;
  openTask: string;
  file: ChatFile;
  sender: FileSender | null | undefined;
  sentAt: number | null;
  sent?: { place: string | undefined };
}) {
  const bridge = useBridge();
  const links = useContext(WorkLinksContext);
  const rowId = `bot-file-${useId().replace(/[^\w-]/g, "")}`;
  // So Previous and Next in the pane know this file's row for "Show in chat".
  useEffect(() => noteRow(file, rowId, openTask), [file, rowId, openTask]);
  // The connection this row was drawn from: Save reads the file only while the host still has it.
  const [shown] = useState(() => shownStamp(bridge.getState().connection));
  const hostReads = hostReadsSave(bridge, true);
  // Each file's own: a page's row saves whichever of its versions is drawn.
  const [phases, setPhases] = useState<Readonly<Record<string, Phase>>>({});
  const phaseOf = (each: ChatFile): Phase => phases[each.artifactId ?? ""] ?? { status: "ready" };
  const phase = phaseOf(file);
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

  const save = (which: ChatFile) => {
    const id = which.artifactId;
    // Pressed again while saving: nothing. The button stays focusable, so focus stays on it.
    if (id === null || phaseOf(which).status === "saving") return;
    void saveChatFile(
      bridge,
      openTask,
      which,
      (next) => {
        // The button goes once the file turns out too large: focus stays in the row.
        if (next.status === "too-large" && document.activeElement === button.current)
          row.current?.focus();
        setPhases((all) => ({ ...all, [id]: next }));
      },
      shown,
    );
  };

  const note = fileNote(file, phase, hostReads);
  // One started here from its preview is still running if something is unfinished in it.
  const place = usePagePlace(taskKey, file.artifactId);
  const keptPages = useKeptPages();
  const [running, setRunning] = useState(
    () => !interactivePage(file) && !!keptPages?.waiting(place),
  );
  if (file.app)
    return (
      <div className="inline-delivery" id={rowId} ref={row} tabIndex={-1}>
        <AppCard file={file} task={taskKey} />
      </div>
    );
  if (!sent && (interactivePage(file) || running))
    return (
      <div className="inline-delivery" id={rowId} ref={row} tabIndex={-1}>
        <InteractivePage
          taskKey={taskKey}
          file={file}
          onSave={save}
          saving={(each) => phaseOf(each).status === "saving"}
          note={(each) => fileNote(each, phaseOf(each), hostReads)}
          {...(running ? { onStop: () => setRunning(false) } : {})}
        />
      </div>
    );
  const details = sent ? messageFileDetail(file.sizeBytes, sent.place) : fileDetails(file);
  const kind = kindOf(file.name, file.mimeType);
  // The reader draws neither a file of no known kind nor an archive: it opens to their facts.
  const preview =
    artifactId !== null && !isTooLargeToSave(file.sizeBytes) && kind !== "other" && kind !== "zip";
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
        data-testid={sent ? "sent-file" : "bot-file"}
        data-state={state}
        ref={row}
        tabIndex={-1}
        id={rowId}
      >
        {open ? (
          <button
            type="button"
            className="bot-file-open"
            aria-label={openName(file, sent?.place)}
            onClick={() => open({ taskKey: openTask, file, sender, sentAt, shown, rowId })}
          >
            {text}
            <span className="bot-file-view" data-preview={preview || undefined} aria-hidden="true">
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
            aria-description={sent?.place}
            aria-disabled={phase.status === "saving" ? true : undefined}
            onClick={() => save(file)}
          >
            <DownloadIcon aria-hidden="true" />
            Save
          </button>
        )}
        {/* One live region, always in the page with the same role: each state's words are announced. */}
        <span className="bot-file-note" role="status">
          {note !== null && phase.status === "saved" ? (
            <Saved words={note} place={phase.place} />
          ) : (
            note
          )}
        </span>
      </div>
      {!sent &&
        artifactId !== null &&
        (isPageFile(file) ? (
          <>
            <HandedPage taskKey={taskKey} file={file} onRun={() => setRunning(true)} />
            <KeptWords place={place} />
          </>
        ) : isCodeFile(file) ? (
          <HandedCode taskKey={openTask} file={file} sender={sender} sentAt={sentAt} />
        ) : null)}
    </>
  );
}

/**
 * A document the bot sent in several formats in one message, as one card: its cover (the first
 * page of its PDF), its name, a chip for each format, and a chevron. The cover, the name and the
 * chevron open its first format; each chip opens its own. The cover is no stop of its own for the
 * keyboard, as the name opens the same. Each format is saved from the Work pane.
 */
function BotDocument({
  openTask,
  name,
  files,
  sender,
  sentAt,
}: {
  openTask: string;
  name: string;
  files: readonly ChatFile[];
  sender: FileSender | null | undefined;
  sentAt: number | null;
}) {
  const bridge = useBridge();
  const open = useContext(WorkLinksContext)?.openArtifact;
  const rowId = `bot-file-${useId().replace(/[^\w-]/g, "")}`;
  // So Previous and Next in the pane know each format's card for "Show in chat".
  useEffect(() => {
    for (const file of files) noteRow(file, rowId, openTask);
  }, [files, rowId, openTask]);
  const [shown] = useState(() => shownStamp(bridge.getState().connection));
  const first = files[0]!;
  // One cover: from its PDF, else its Word file.
  const from = coverFormat(files);
  const icon = <SentIcon file={first} />;
  const show = (file: ChatFile) =>
    open?.({ taskKey: openTask, file, sender, sentAt, shown, rowId });
  return (
    <div
      className="bot-document artifact"
      data-testid="bot-document"
      data-document={first.document?.id}
      tabIndex={-1}
      id={rowId}
    >
      <button
        type="button"
        className="bot-document-cover"
        tabIndex={-1}
        aria-label={`Preview ${name}`}
        onClick={() => show(first)}
      >
        {from ? (
          <SentCover bridge={bridge} taskKey={openTask} file={from} fallback={icon} />
        ) : (
          <span className="file-cover">{icon}</span>
        )}
      </button>
      <div className="bot-document-body">
        <button type="button" className="bot-document-name" onClick={() => show(first)}>
          {name}
        </button>
        <div className="file-formats">
          {files.map((file, index) => (
            <button
              key={`${file.artifactId ?? "none"}:${index}`}
              type="button"
              className="file-format"
              aria-label={`Preview ${file.name} from chat`}
              title={formatSize(file.sizeBytes) || undefined}
              onClick={() => show(file)}
            >
              <FormatMark file={file} />
              <span className="file-format-word">{formatWord(file)}</span>
            </button>
          ))}
        </div>
      </div>
      <button
        type="button"
        className="bot-document-open"
        aria-label={`Open ${name} in the panel`}
        onClick={() => show(first)}
      >
        <ChevronIcon aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * The documents of several formats in the conversation drawn now (`chatDocuments`), by each of their
 * files: a document's card where its first format came. Without it, a message's own files alone.
 */
export const ChatDocumentsContext = createContext<ReadonlyMap<ChatFile, ChatDocumentGroup> | null>(
  null,
);

/** The documents of several formats in a conversation's loaded messages, for its file cards. */
export function ChatDocuments({
  transcript,
  children,
}: {
  transcript: Transcript | undefined;
  children: ReactNode;
}) {
  const items = transcript?.items;
  const documents = useMemo(() => chatDocuments(items ?? []), [items]);
  return (
    <ChatDocumentsContext.Provider value={documents}>{children}</ChatDocumentsContext.Provider>
  );
}

/**
 * Files of a bot's message, in the order it gave them. `openTask` is the task the page has open, where
 * that isn't the files' own, as in a team's chat: a file is saved and opened only from an open one.
 */
export function BotFiles({
  taskKey,
  openTask = taskKey,
  files,
  sender,
  sentAt = null,
}: {
  taskKey: string;
  openTask?: string;
  files: readonly ChatFile[];
  /** Who sent them; absent when the task's own bot did (`ArtifactRequest.sender`). */
  sender?: FileSender | null;
  /** When the message that carried them was sent, when the conversation knows. */
  sentAt?: number | null;
}) {
  // Each format opens in the Work pane and is saved there: with no pane, each is its own card.
  const opens = useContext(WorkLinksContext)?.openArtifact !== undefined;
  const documents = useContext(ChatDocumentsContext);
  const parts = !opens
    ? files.map((file) => ({ file }))
    : documents
      ? placedParts(files, documents)
      : deliveryParts(files);
  if (parts.length === 0) return null;
  return (
    <div className="bot-files" data-testid="bot-files">
      {parts.map((part, index) =>
        "document" in part ? (
          <BotDocument
            key={`document:${part.document.id}`}
            openTask={openTask}
            name={part.document.name}
            files={part.files}
            sender={sender}
            sentAt={sentAt}
          />
        ) : (
          <BotFile
            key={`${part.file.artifactId ?? "none"}:${index}`}
            taskKey={taskKey}
            openTask={openTask}
            file={part.file}
            sender={sender}
            sentAt={sentAt}
          />
        ),
      )}
    </div>
  );
}

// A page or code a bot handed over, shown under its file's row in the conversation
// (#1370, docs/design/work-pane.md, "Drawing a bot's HTML"). A page is drawn in its
// fence (`PageFrame`) at a fixed height with its own scroll; code is shown with
// highlighting (`CodeBlock`). Each is read through the download the gateway issues,
// as Save reads it, only once it is on screen, and only up to `MAX_DRAWN_PAGE_BYTES`.

import { MAX_DRAWN_PAGE_BYTES, type ChatFile, type ClawtrateBridge } from "@clawtrate/core";
import { useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { screenStamp, shownStamp, type ShownStamp } from "./stamp.ts";
import { collectBytes } from "./work/content.ts";
import {
  ARTIFACT_WORDS,
  isPreviewedPicture,
  languageOf,
  previewOf,
  typeWords,
} from "./work/artifact.ts";
import type { FileSender } from "./work/file-sender.ts";
import { formatSize } from "./work/files-format.ts";
import { CodeBlock } from "./work/CodeBlock.tsx";
import { WorkLinksContext } from "./work/links.tsx";
import { PageFrame, useLivePage, useOnScreen } from "./work/PageFrame.tsx";

const LIMIT = formatSize(MAX_DRAWN_PAGE_BYTES);

/** A page: an HTML file, as the Work pane names its kind. */
export const isPageFile = (file: Pick<ChatFile, "name" | "mimeType">): boolean =>
  typeWords(file.name, file.mimeType) === "HTML";

/** Code: a file in a language the pane colours, other than a page or Markdown. */
export function isCodeFile(file: Pick<ChatFile, "name" | "mimeType">): boolean {
  const kind = typeWords(file.name, file.mimeType);
  return kind !== "HTML" && kind !== "Markdown" && languageOf(file.name, file.mimeType) !== null;
}

export type HandedRead =
  | { status: "waiting" }
  | { status: "loading" }
  | { status: "shown"; text: string }
  /** Over what is drawn: its size when known; null when only the host's refusal says so. */
  | { status: "too-large"; bytes: number | null }
  | { status: "not-text" }
  /** `gone`: the file's content is no longer kept, so reading it again finds nothing. */
  | { status: "failed"; message: string; gone?: true }
  /** The row's gateway isn't the one connected: nothing of it is read or drawn, as for a row with no file. */
  | { status: "unreadable" };

/** The words a handed-over page or code shows in place of itself, by why; null when it shows. */
export function handedNote(name: string, read: HandedRead, kind: "page" | "code"): string | null {
  switch (read.status) {
    case "too-large":
      return `${name} is ${read.bytes === null ? `over ${LIMIT}` : formatSize(read.bytes)}. Clawtrate ${kind === "page" ? "draws pages" : "shows code"} here up to ${LIMIT}.`;
    case "not-text":
      return isPreviewedPicture(name, null)
        ? ARTIFACT_WORDS.pictureNotDrawn
        : ARTIFACT_WORDS.noPreview;
    case "failed":
      return `Couldn't open ${name}. ${read.message}`;
    default:
      return null;
  }
}

/** A code file longer than is drawn: one sentence naming the bound it met. */
export const codeCut = (cut: { by: "lines" | "chars"; shown: number; total: number }) =>
  `This shows the first ${cut.shown.toLocaleString("en-US")} of ${cut.total.toLocaleString("en-US")} ${cut.by === "lines" ? "lines" : "characters"}, the most it shows; Copy and Save give the whole file.`;

/** Read one handed-over file's text: whole, as UTF-8, or not at all. */
async function readText(
  bridge: ClawtrateBridge,
  taskKey: string,
  artifactId: string,
  shown: ShownStamp,
): Promise<HandedRead> {
  const stamp = await screenStamp(bridge, shown);
  const read = await bridge.invoke({ type: "readChatFile", key: taskKey, artifactId, stamp });
  if (read.status === "too-large") return { status: "too-large", bytes: null };
  if (read.status !== "content")
    return {
      status: "failed",
      message: read.message,
      ...(read.status === "failed" && read.gone && { gone: true as const }),
    };
  if (read.bytes > MAX_DRAWN_PAGE_BYTES) {
    if (read.transfer.id) void bridge.send({ type: "releaseFile", id: read.transfer.id });
    return { status: "too-large", bytes: read.bytes };
  }
  const data = await collectBytes(bridge, read.transfer, read.bytes);
  if (!(data instanceof Uint8Array)) return { status: "failed", message: data.message };
  try {
    return { status: "shown", text: new TextDecoder("utf-8", { fatal: true }).decode(data) };
  } catch {
    return { status: "not-text" };
  }
}

/** The connection a read belongs to: its gateway's name, the host's target and its start; null while any is unknown. */
const connectionOf = (connection: {
  gatewayId: string | null;
  target: number;
  connectedAt: number | null;
}) =>
  connection.gatewayId === null || connection.connectedAt === null
    ? null
    : `${connection.gatewayId}\n${connection.target}\n${connection.connectedAt}`;

type Live = Pick<ShownStamp, "gatewayId" | "target" | "connectedAt">;

/**
 * The stamp a row took when it was first drawn, with its gateway's name once that gateway names
 * itself on the connection the row was drawn on. Later connections never give it a name.
 */
export function rowStamp(drawn: ShownStamp, connection: Live): ShownStamp {
  return drawn.gatewayId === null &&
    connection.gatewayId !== null &&
    connection.target === drawn.target &&
    connection.connectedAt === drawn.connectedAt
    ? { ...drawn, gatewayId: connection.gatewayId }
    : drawn;
}

/**
 * Whether a row's preview may be read from the connection as it is now, for the page, the code
 * and anything else under a row alike. Only from the gateway the row was drawn from: "read",
 * with the row's own stamp, once that gateway is confirmed on the connection live now, the one
 * the row was drawn on or a later one; "wait" while the live gateway hasn't named itself; and
 * "elsewhere" under a different gateway or target, or for a row whose gateway never named itself
 * on the connection it was drawn on. Then nothing is read, and nothing read before is drawn.
 */
export function previewFrom(
  drawn: ShownStamp,
  connection: Live,
): { status: "read"; stamp: ShownStamp } | { status: "wait" } | { status: "elsewhere" } {
  const row = rowStamp(drawn, connection);
  if (connection.target !== row.target) return { status: "elsewhere" };
  if (row.gatewayId === null)
    return connection.connectedAt === row.connectedAt && connection.connectedAt !== null
      ? { status: "wait" }
      : { status: "elsewhere" };
  if (connection.gatewayId === null || connection.connectedAt === null) return { status: "wait" };
  return connection.gatewayId === row.gatewayId
    ? { status: "read", stamp: row }
    : { status: "elsewhere" };
}

/**
 * A handed-over file's text for a row drawn at `drawn`, read from the gateway the row was drawn
 * from or not at all (`previewFrom`): under any other gateway it is never asked for.
 */
export async function readHanded(
  bridge: ClawtrateBridge,
  taskKey: string,
  artifactId: string,
  drawn: ShownStamp,
): Promise<HandedRead> {
  const from = previewFrom(drawn, bridge.getState().connection);
  if (from.status === "elsewhere") return { status: "unreadable" };
  if (from.status === "wait") return { status: "waiting" };
  return readText(bridge, taskKey, artifactId, from.stamp);
}

/**
 * A handed-over file's text, read once it is on screen; `retry` reads it again. The row takes
 * its stamp once, when it is first drawn, as its Save button does, and its preview is only ever
 * read from that gateway (`previewFrom`). What was read belongs to the connection it was read
 * on, as a file in the pane does (`artifactBelongs`): a new connection of any kind, or a gateway
 * whose name isn't known, drops it, frame and all; it is read again once on screen only when the
 * gateway confirmed on the new connection is the row's own.
 */
export function useHandedText(
  taskKey: string,
  file: ChatFile,
  onScreen: boolean,
): [HandedRead, () => void, ShownStamp] {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const [drawn, setDrawn] = useState(() => shownStamp(bridge.getState().connection));
  const row = rowStamp(drawn, connection);
  // The gateway named itself on the connection the row was drawn on: the row keeps that name.
  if (row !== drawn) setDrawn(row);
  const from = previewFrom(row, connection).status;
  const on = from === "read" ? connectionOf(connection) : null;
  const tooLarge = file.sizeBytes !== null && file.sizeBytes > MAX_DRAWN_PAGE_BYTES;
  const [held, setHeld] = useState<{ on: string; id: string; read: HandedRead } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // What was read before Try again is no answer to it.
  const asked = on === null ? null : `${on}\n${attempt}`;
  // The connection, attempt and file whose read has finished: a block back on screen isn't read
  // again, and another file in its place (a page's revision) is.
  const settled = useRef<string | null>(null);
  const artifactId = file.artifactId;
  useEffect(() => {
    if (tooLarge || !artifactId || !onScreen || asked === null) return;
    const key = `${asked}\n${artifactId}`;
    if (settled.current === key) return;
    let current = true;
    const settle = (next: HandedRead) => {
      if (!current) return;
      settled.current = key;
      setHeld({ on: asked, id: artifactId, read: next });
    };
    setHeld({ on: asked, id: artifactId, read: { status: "loading" } });
    readHanded(bridge, taskKey, artifactId, row).then(settle, (error: unknown) =>
      settle({
        status: "failed",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    // Left before the answer came: the answer is dropped, and it is read again once back.
    return () => {
      current = false;
    };
  }, [bridge, taskKey, artifactId, tooLarge, onScreen, asked, row]);
  const read: HandedRead =
    from === "elsewhere"
      ? { status: "unreadable" }
      : tooLarge
        ? { status: "too-large", bytes: file.sizeBytes! }
        : held !== null && held.on === asked && held.id === artifactId
          ? held.read
          : { status: "waiting" };
  return [read, () => setAttempt((n) => n + 1), shownStamp(connection)];
}

/** What shows in place of a page or code that isn't shown: its one line, and Try again. */
export function HandedNote({
  name,
  read,
  kind,
  onRetry,
}: {
  name: string;
  read: HandedRead;
  kind: "page" | "code";
  onRetry: () => void;
}) {
  const note = handedNote(name, read, kind);
  if (note === null) return null;
  return (
    <p className="handed-note" data-testid="handed-note" data-state={read.status}>
      {note}
      {read.status === "failed" && (
        <button type="button" className="button handed-retry" onClick={onRetry}>
          Try again
        </button>
      )}
    </p>
  );
}

/** "Open in the pane": the file opened in the Work pane, as choosing its row does. */
function OpenInPane({
  taskKey,
  file,
  sender,
  sentAt,
  shown,
  blockId,
}: {
  taskKey: string;
  file: ChatFile;
  sender: FileSender | null | undefined;
  sentAt: number | null;
  shown: ShownStamp;
  blockId: string;
}) {
  const open = useContext(WorkLinksContext)?.openArtifact;
  if (!open) return null;
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      aria-label={`Open ${file.name} in the Work pane`}
      onClick={() => open({ taskKey, file, sender, sentAt, shown, rowId: blockId })}
    >
      Open in the pane
    </button>
  );
}

/** The row above names the file. Keep that name in the loading text for screen readers. */
function LoadingPreview({ name }: { name: string }) {
  return (
    <div className="empty">
      <span className="visually-hidden">{`Loading ${name}…`}</span>
      <p aria-hidden="true">Loading preview…</p>
    </div>
  );
}

/** A page a bot handed over, drawn under its row in a frame of a fixed height. */
export function HandedPage({
  onRun,
  taskKey,
  file,
}: {
  taskKey: string;
  file: ChatFile;
  onRun?: () => void;
}) {
  const [onScreen, watch] = useOnScreen<HTMLDivElement>();
  const [read, retry] = useHandedText(taskKey, file, onScreen);
  // Made ready only while it is alive; whatever goes wrong in that ends here, as a line.
  const [live, prepared] = useLivePage(read.status === "shown" ? read.text : null, onScreen);
  const notDrawn = prepared !== null && prepared.status !== "ready";
  const drawn =
    !notDrawn &&
    (read.status === "shown" || read.status === "loading" || read.status === "waiting");
  // Under another gateway the row stands alone, as a row with no file does.
  if (read.status === "unreadable")
    return (
      <div
        ref={watch}
        className="handed handed-page"
        data-testid="handed-page"
        data-state="unreadable"
        hidden
      />
    );
  return (
    <div
      ref={watch}
      className="handed handed-page"
      data-testid="handed-page"
      data-state={
        read.status === "shown"
          ? notDrawn
            ? "not-drawn"
            : live
              ? "drawn"
              : "resting"
          : read.status
      }
      aria-busy={read.status === "loading" || read.status === "waiting" ? true : undefined}
    >
      {drawn ? (
        <div className="handed-stage">
          {prepared?.status === "ready" ? (
            <PageFrame srcdoc={prepared.srcdoc} title={`Page: ${file.name}`} />
          ) : read.status !== "shown" ? (
            <LoadingPreview name={file.name} />
          ) : null}
        </div>
      ) : notDrawn ? (
        <p className="handed-note" data-testid="handed-note" data-state="not-drawn">
          {prepared.status === "too-much-work"
            ? ARTIFACT_WORDS.pageTooMuchWork
            : ARTIFACT_WORDS.noPreview}
        </p>
      ) : (
        <HandedNote name={file.name} read={read} kind="page" onRetry={retry} />
      )}
      {onRun &&
        read.status === "shown" &&
        prepared?.status === "ready" &&
        /<script\b[^>]*>\s*[^<\s]/i.test(read.text) && (
          <p className="handed-foot">
            <button type="button" className="button" data-size="sm" onClick={onRun}>
              Run in chat
            </button>
          </p>
        )}
    </div>
  );
}

/** Code a bot handed over, under its row: highlighted, with Copy, cut when long. */
export function HandedCode({
  taskKey,
  file,
  sender,
  sentAt,
}: {
  taskKey: string;
  file: ChatFile;
  sender: FileSender | null | undefined;
  sentAt: number | null;
}) {
  const [onScreen, watch] = useOnScreen<HTMLDivElement>();
  const [read, retry, shown] = useHandedText(taskKey, file, onScreen);
  const blockId = `handed-code-${useId().replace(/[^\w-]/g, "")}`;
  const language = languageOf(file.name, file.mimeType);
  // Cut to what is drawn before any line is built; Copy and Save give the whole file.
  const preview = useMemo(() => (read.status === "shown" ? previewOf(read.text) : null), [read]);
  const open = (
    <OpenInPane
      taskKey={taskKey}
      file={file}
      sender={sender}
      sentAt={sentAt}
      shown={shown}
      blockId={blockId}
    />
  );
  const waiting = read.status === "loading" || read.status === "waiting";
  // Under another gateway the row stands alone, as a row with no file does.
  if (read.status === "unreadable")
    return (
      <div
        ref={watch}
        id={blockId}
        className="handed"
        data-testid="handed-code"
        data-state="unreadable"
        hidden
      />
    );
  return (
    <div
      ref={watch}
      id={blockId}
      className="handed handed-code"
      data-testid="handed-code"
      data-state={read.status}
      aria-busy={waiting ? true : undefined}
    >
      {read.status === "shown" && preview ? (
        <>
          <CodeBlock text={preview.text} whole={read.text} language={language} name={file.name}>
            {open}
          </CodeBlock>
          {preview.cut && (
            <p className="handed-note" data-testid="handed-cut">
              {codeCut(preview.cut)}
            </p>
          )}
        </>
      ) : waiting ? (
        <div className="handed-code-wait">
          <LoadingPreview name={file.name} />
        </div>
      ) : (
        <>
          <HandedNote name={file.name} read={read} kind="code" onRetry={retry} />
          <p className="handed-foot">{open}</p>
        </>
      )}
    </div>
  );
}

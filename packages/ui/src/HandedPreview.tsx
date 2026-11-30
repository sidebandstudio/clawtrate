// A page or code a bot handed over, shown under its file's row in the conversation
// (#1370, docs/design/work-pane.md, "Drawing a bot's HTML"). A page is drawn in its
// fence (`PageFrame`) at a fixed height with its own scroll; code is shown with
// highlighting (`CodeBlock`). Each is read through the download the gateway issues,
// as Save reads it, only once it is on screen, and only up to `MAX_DRAWN_PAGE_BYTES`.

import { MAX_DRAWN_PAGE_BYTES, type ChatFile, type ClawtrateBridge } from "@clawtrate/core";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { useBridge } from "./bridge.tsx";
import { size } from "./Composer.tsx";
import { screenStamp, shownStamp, type ShownStamp } from "./stamp.ts";
import { collectBytes } from "./work/content.ts";
import { ARTIFACT_WORDS, languageOf, typeWords } from "./work/artifact.ts";
import { CodeBlock } from "./work/CodeBlock.tsx";
import { WorkLinksContext } from "./work/links.tsx";
import { PageFrame, useLiveFrame, useOnScreen, usePreparedPage } from "./work/PageFrame.tsx";

const LIMIT = `${MAX_DRAWN_PAGE_BYTES / 1_048_576} MB`;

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
  | { status: "failed"; message: string };

/** The words a handed-over page or code shows in place of itself, by why; null when it shows. */
export function handedNote(name: string, read: HandedRead, kind: "page" | "code"): string | null {
  switch (read.status) {
    case "too-large":
      return `${name} is ${read.bytes === null ? `over ${LIMIT}` : size(read.bytes)}. Clawtrate ${kind === "page" ? "draws pages" : "shows code"} here up to ${LIMIT}.`;
    case "not-text":
      return "There's no preview for this kind of file.";
    case "failed":
      return `Couldn't open ${name}. ${read.message}`;
    default:
      return null;
  }
}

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
  if (read.status !== "content") return { status: "failed", message: read.message };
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

/** A handed-over file's text, read once it is on screen; `retry` reads it again. */
export function useHandedText(
  taskKey: string,
  file: ChatFile,
  onScreen: boolean,
): [HandedRead, () => void, ShownStamp] {
  const bridge = useBridge();
  // The gateway this message was drawn from: the file is read only while the host still has it.
  const [shown] = useState(() => shownStamp(bridge.getState().connection));
  const tooLarge = file.sizeBytes !== null && file.sizeBytes > MAX_DRAWN_PAGE_BYTES;
  const [read, setRead] = useState<HandedRead>(
    tooLarge ? { status: "too-large", bytes: file.sizeBytes! } : { status: "waiting" },
  );
  const [attempt, setAttempt] = useState(0);
  // The attempt whose read has finished: a frame that comes back on screen isn't read again.
  const settled = useRef(-1);
  const artifactId = file.artifactId;
  useEffect(() => {
    if (tooLarge || !artifactId || !onScreen || settled.current === attempt) return;
    let current = true;
    const settle = (next: HandedRead) => {
      if (!current) return;
      settled.current = attempt;
      setRead(next);
    };
    setRead({ status: "loading" });
    readText(bridge, taskKey, artifactId, shown).then(settle, (error: unknown) =>
      settle({ status: "failed", message: error instanceof Error ? error.message : String(error) }),
    );
    // Left before the answer came: the answer is dropped, and it is read again once back.
    return () => {
      current = false;
    };
  }, [bridge, taskKey, artifactId, tooLarge, onScreen, attempt, shown]);
  return [read, () => setAttempt((n) => n + 1), shown];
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
  sentAt,
  shown,
  blockId,
}: {
  taskKey: string;
  file: ChatFile;
  sentAt: number | null;
  shown: ShownStamp;
  blockId: string;
}) {
  const open = useContext(WorkLinksContext)?.openArtifact;
  if (!open) return null;
  return (
    <button
      type="button"
      className="link-button"
      aria-label={`Open ${file.name} in the Work pane`}
      onClick={() => open({ taskKey, file, sentAt, shown, rowId: blockId })}
    >
      Open in the pane
    </button>
  );
}

/** An id for a block, for "Show in chat" to come back to. */
const useBlockId = (prefix: string) => `${prefix}-${useId().replace(/[^\w-]/g, "")}`;

/** A page a bot handed over, drawn under its row in a frame of a fixed height. */
export function HandedPage({
  taskKey,
  file,
  sentAt,
}: {
  taskKey: string;
  file: ChatFile;
  sentAt: number | null;
}) {
  const [onScreen, watch] = useOnScreen<HTMLDivElement>();
  const [read, retry, shown] = useHandedText(taskKey, file, onScreen);
  const blockId = useBlockId("handed-page");
  const live = useLiveFrame(onScreen && read.status === "shown");
  // Made ready only while it is alive; whatever goes wrong in that ends here, as a line.
  const prepared = usePreparedPage(read.status === "shown" && live ? read.text : null);
  const notDrawn = prepared !== null && prepared.status !== "ready";
  const drawn =
    !notDrawn &&
    (read.status === "shown" || read.status === "loading" || read.status === "waiting");
  return (
    <div
      ref={watch}
      id={blockId}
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
            <span className="visually-hidden">{`Loading ${file.name}…`}</span>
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
      <p className="handed-foot">
        <OpenInPane taskKey={taskKey} file={file} sentAt={sentAt} shown={shown} blockId={blockId} />
      </p>
    </div>
  );
}

/** Code a bot handed over, under its row: highlighted, with Copy, cut when long. */
export function HandedCode({
  taskKey,
  file,
  sentAt,
}: {
  taskKey: string;
  file: ChatFile;
  sentAt: number | null;
}) {
  const [onScreen, watch] = useOnScreen<HTMLDivElement>();
  const [read, retry, shown] = useHandedText(taskKey, file, onScreen);
  const blockId = useBlockId("handed-code");
  const language = languageOf(file.name, file.mimeType);
  const open = (
    <OpenInPane taskKey={taskKey} file={file} sentAt={sentAt} shown={shown} blockId={blockId} />
  );
  const waiting = read.status === "loading" || read.status === "waiting";
  return (
    <div
      ref={watch}
      id={blockId}
      className="handed handed-code"
      data-testid="handed-code"
      data-state={read.status}
      aria-busy={waiting ? true : undefined}
    >
      {read.status === "shown" ? (
        <CodeBlock text={read.text} language={language} name={file.name}>
          {open}
        </CodeBlock>
      ) : waiting ? (
        <div className="handed-code-wait">
          <span className="visually-hidden">{`Loading ${file.name}…`}</span>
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

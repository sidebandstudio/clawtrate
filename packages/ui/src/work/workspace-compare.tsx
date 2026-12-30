// "Compare with…" for a file opened from the bot's workspace, or from Changed in this task, on the
// engine: as it is there when the person asks, not as it was opened. With the other files of its
// folder, as each is there when it is chosen, and with the copies sent in this task's chat, which
// stay as they were sent. Each side of the comparison says which of the two it is, and when that
// version was changed or sent. The folder is read when the person asks, and nothing is kept once
// the comparison closes.

import { MAX_TRANSFER_BYTES, type ClawtrateBridge, type WorkspaceEntry } from "@clawtrate/core";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { CompareIcon } from "../icons.tsx";
import { shownStamp } from "../stamp.ts";
import {
  comparisonOf,
  paneScroller,
  readBack,
  type ArtifactPhase,
  type ArtifactRequest,
} from "./ArtifactReader.tsx";
import { ARTIFACT_WORDS, comparisonKind } from "./artifact.ts";
import { visibleText } from "./compare.ts";
import { collect, isShown, type Shown } from "./content.ts";
import { folderOf } from "./files-format.ts";
import type { Handed } from "./reader-steps.ts";
import {
  COMPARE_WORDS,
  ReaderCompare,
  type CompareChoice,
  type WorkVersions,
} from "./ReaderCompare.tsx";
import { textPhase } from "./WorkspaceKind.tsx";

/** The files sent in this task's chat that a file of `kind` can be compared with. */
export type SentToCompare = (request: ArtifactRequest, kind: "table" | "text") => readonly Handed[];

/** How many pages of a folder are looked through for files to offer. */
const MAX_FOLDER_PAGES = 10;

/** The files in a folder of the bot's workspace, and whether there are more than were read. */
async function filesIn(bridge: ClawtrateBridge, botId: string, path: string) {
  const files: WorkspaceEntry[] = [];
  for (let offset = 0, page = 0; page < MAX_FOLDER_PAGES; page += 1) {
    const read = await bridge.invoke({ type: "listWorkspace", botId, path, offset });
    files.push(...read.entries.filter((entry) => entry.kind === "file"));
    if (read.nextOffset >= read.totalEntries) return { files, more: false };
    offset = read.nextOffset;
  }
  return { files, more: true };
}

type Content = Extract<ArtifactPhase, { status: "content" }>;
/** The file at `path` as it is there now, or why it can't be compared. */
async function readNow(
  bridge: ClawtrateBridge,
  from: { botId: string; key: string },
  { path, name, size }: { path: string; name: string; size: number | null },
): Promise<{ read: Shown; content: Content } | { words: string; retry: boolean }> {
  const read = await bridge
    .invoke({ type: "readWorkspaceFile", ...from, path, size })
    .then((answer) => collect(bridge, answer))
    .catch(() => null);
  if (read && isShown(read)) {
    const content = textPhase(name, read);
    return content ? { read, content } : { words: COMPARE_WORDS.notText(name), retry: false };
  }
  // As the pane says it of a file that isn't there any more, or that it may not read.
  if (read?.status === "failed" && read.retryable === false)
    return { words: `${ARTIFACT_WORDS.failed(visibleText(name))} ${read.message}`, retry: false };
  if (read?.status !== "cannot-show") return { words: COMPARE_WORDS.failed(name), retry: true };
  return {
    words:
      (read.facts.size ?? 0) > MAX_TRANSFER_BYTES
        ? COMPARE_WORDS.tooLong
        : COMPARE_WORDS.notText(name),
    retry: false,
  };
}

type Stage =
  | { kind: "finding" }
  | { kind: "none"; words: string; retry: boolean }
  | {
      kind: "ready";
      request: ArtifactRequest;
      opened: Shown;
      content: Content;
      others: readonly CompareChoice[];
      more: boolean;
      work: WorkVersions;
    };

export function useWorkspaceCompare({
  bridge,
  botId,
  taskKey,
  path,
  name,
  shown,
  sent,
  bodyRef,
}: {
  bridge: ClawtrateBridge;
  botId: string | undefined;
  taskKey: string | null;
  path: string;
  name: string;
  /** The file as it is open now. */
  shown: Shown | null;
  /** Absent where a file can't be compared. */
  sent: SentToCompare | undefined;
  bodyRef: RefObject<HTMLDivElement | null>;
}): {
  /** The open file as read for this comparison, whichever side it is on. */
  opened: Shown | null;
  button: ReactNode;
  /** The comparison, in the body's place while it shows. */
  view: ReactNode;
  /** The comparison's own root, which Find searches while it shows. */
  rootRef: RefObject<HTMLDivElement | null>;
  table: boolean;
} {
  const [stage, setStage] = useState<Stage | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );
  // Closed, the file is back where it was read.
  const readAt = useRef<number | null>(null);
  const open = stage !== null;
  useLayoutEffect(() => {
    if (open || readAt.current === null) return;
    readBack(bodyRef.current, readAt.current);
    readAt.current = null;
  }, [open, bodyRef]);

  const kind = shown?.kind === "text" ? comparisonKind(name, null) : null;
  if (!sent || botId === undefined || taskKey === null || !shown || kind === null)
    return { opened: null, button: null, view: null, rootRef, table: false };

  const start = async () => {
    generation.current += 1;
    const mine = generation.current;
    const body = bodyRef.current;
    readAt.current ??= (body && paneScroller(body)?.scrollTop) ?? 0;
    setStage({ kind: "finding" });
    const from = { botId, key: taskKey };
    // Read again: the pane may show it as it was before a change in place.
    const [opened, found] = await Promise.all([
      readNow(bridge, from, { path, name, size: shown.facts.size }),
      filesIn(bridge, botId, folderOf(path)).catch(() => null),
    ]);
    if (mine !== generation.current) return;
    if ("words" in opened) return setStage({ kind: "none", ...opened });
    if (found === null)
      return setStage({ kind: "none", words: COMPARE_WORDS.notFound, retry: true });
    const { read: now, content } = opened;
    const drawnAs = comparisonOf(content);
    if (!drawnAs)
      return setStage({ kind: "none", words: COMPARE_WORDS.notText(name), retry: false });
    const stamp = shownStamp(bridge.getState().connection);
    const request: ArtifactRequest = {
      taskKey,
      file: {
        artifactId: null,
        name,
        mimeType: now.mimeType,
        sizeBytes: now.data.length,
      },
      sentAt: null,
      shown: stamp,
      openedOn: stamp,
      rowId: "",
      nonce: 0,
    };
    const others: CompareChoice[] = [
      ...sent(request, drawnAs),
      ...found.files
        .filter((entry) => entry.path !== path && comparisonKind(entry.name, null) === drawnAs)
        .map((entry) => ({
          file: {
            artifactId: null,
            name: entry.name,
            mimeType: null,
            sizeBytes: entry.size,
          },
          sentAt: null,
          work: { path: entry.path, changedAt: entry.updatedAt },
        })),
    ];
    if (others.length === 0)
      return setStage({ kind: "none", words: COMPARE_WORDS.none, retry: false });
    const work: WorkVersions = {
      changedAt: now.facts.updatedAt,
      async read(choice) {
        const { name: other, sizeBytes: size } = choice.file;
        const chosen = await readNow(bridge, from, { path: choice.work!.path, name: other, size });
        return "words" in chosen
          ? chosen
          : { phase: chosen.content, changedAt: chosen.read.facts.updatedAt };
      },
    };
    setStage({ kind: "ready", opened: now, request, content, others, more: found.more, work });
  };
  const close = () => {
    generation.current += 1;
    setStage(null);
  };

  const button = (
    <button
      type="button"
      className="icon-button"
      data-variant="quiet"
      aria-label={COMPARE_WORDS.actionLabel(name)}
      title={COMPARE_WORDS.action}
      onClick={() => void start()}
      data-testid="reader-compare"
    >
      <CompareIcon />
    </button>
  );
  const table = stage?.kind === "ready" && stage.content.table !== null;
  if (stage === null) return { opened: null, button, view: null, rootRef, table };
  const view =
    stage.kind === "ready" ? (
      <ReaderCompare
        bridge={bridge}
        request={stage.request}
        content={stage.content}
        others={stage.others}
        work={stage.work}
        note={stage.more ? COMPARE_WORDS.more : null}
        rootRef={rootRef}
        onClose={close}
      />
    ) : (
      <div className="reader-compare" ref={rootRef} tabIndex={-1}>
        <p
          className={stage.kind === "finding" ? "files-loading" : "reader-why"}
          role="status"
          aria-busy={stage.kind === "finding" || undefined}
        >
          {stage.kind === "finding" ? COMPARE_WORDS.finding : stage.words}
        </p>
        <div className="compare-bar">
          {stage.kind === "none" && stage.retry && (
            <button type="button" className="button" onClick={() => void start()}>
              Try again
            </button>
          )}
          <button type="button" className="button" onClick={close} data-testid="compare-close">
            {COMPARE_WORDS.cancel}
          </button>
        </div>
      </div>
    );
  return { opened: stage.kind === "ready" ? stage.opened : null, button, view, rootRef, table };
}

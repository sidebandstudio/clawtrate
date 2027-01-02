// The reader (work-pane.md, sections 6 to 9): a file's name, its facts, its
// views, and every state the gateway's limits produce, each with its reason.

import { backOf, useFocusAfterLoss } from "./open-focus.ts";
import { useReading } from "./reading.ts";
import {
  toBase64,
  fileChanges,
  fileMarks,
  fileSource,
  fileSteps,
  stepPatch,
  type CheckoutDiff,
  type ClawtrateBridge,
  type ConnectionState,
  type FileRead,
  type FileSource,
  type StepRead,
  type TaskFileList,
  type Transcript,
} from "@clawtrate/core";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { selectContents } from "../clipboard.ts";
import { CopyFace, useCopied } from "../copied.tsx";
import { runStepKey } from "../cards/raw-reads.ts";
import { clockTime, machineName, stampTime } from "../format.ts";
import { BackIcon, CopyIcon } from "../icons.tsx";
import { Markdown } from "../Markdown.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { shortcutKeys } from "../shortcut-keys.ts";
import {
  ARTIFACT_WORDS,
  contentDigest,
  isPreviewedPicture,
  kindOf,
  typeWords,
} from "./artifact.ts";
import { collect, isShown, type Shown, type Unshown } from "./content.ts";
import { useCopyForm } from "./copy-form.ts";
import { useExactCopy } from "./exact-copy.ts";
import { readMarkdownPreview, type MarkdownPreview } from "./markdown-preview.ts";
import { useAskAboutThis } from "./ask-about-this.tsx";
import { downloadBytes, saveWorkFile } from "./download.ts";
import type { Line } from "./highlight.ts";
import {
  elsewhereSentence,
  engineLimitSentence,
  folderOf,
  formatSize,
  limitSentence,
  outsideSentence,
  shownFolder,
  wholeFileSentence,
} from "./files-format.ts";
import { parseNumberedDiff, parsePatch, patchCounts, type Hunk } from "./patch.ts";
import { useFilesBeside } from "./page-files.ts";
import { useReaderTools } from "./ReaderFind.tsx";
import { editable, ReadingBar, selectAllKey, selectPageText } from "./ReadingBar.tsx";
import { changeRequest } from "./change-request.ts";
import type { StepRef } from "./links.tsx";
import { useWorkspaceCompare, type SentToCompare } from "./workspace-compare.tsx";
import { useReadingView, WideButton, type ReadingFile } from "./reading-view.tsx";
import { REFETCH_AFTER_MS } from "./useFiles.ts";
import { useFileWhere, useKeptRange, useReadPlace } from "./useReadPlace.ts";
import {
  drawnKind,
  drawnPdf,
  hasPreview,
  kindScope,
  sourceWhy,
  useOffice,
  WorkspaceKind,
} from "./WorkspaceKind.tsx";
import {
  ArtifactBodyView,
  HeadActions,
  headItems,
  SaveButton,
  useHeadWidth,
  type HeadItem,
} from "./ArtifactReader.tsx";
import { ZoomGroup, type PdfZoom } from "./PdfPages.tsx";
import { headPdfControls, reopenedZoom, zoomAfter, zoomKey, type Zoom } from "./pdf-view.ts";
import { keepZoom, keptZoom } from "./read-places.ts";
import { KeptRange } from "./cells-quote.ts";

/** Where the file is read from. */
/**
 * On the engine, `name` and `folder` are the file's name and its folder as the engine's names give
 * them, from the row that opened it; its path is never shown. A `folder` of null is outside the
 * bot's folder, and `worksOn` is the other computer such a file was changed on (`TaskFile.worksOn`)
 * by the bot `botId`.
 */
export type ReaderSource =
  | {
      kind: "task";
      key: string;
      path: string;
      name?: string | undefined;
      folder?: string | null | undefined;
      worksOn?: string | undefined;
      botId?: string | undefined;
    }
  | {
      kind: "workspace";
      botId: string;
      path: string;
      name?: string | undefined;
      folder?: string | null | undefined;
      size: number | null;
      key: string | null;
    };

export type View = "preview" | "source" | "changes";

const nameOf = (path: string) => path.split("/").pop() ?? path;
const isMarkdown = (name: string) => /\.(md|markdown|mdx)$/i.test(name);

/** A new byte array reopens the PDF and focuses its Find field. Keep the bytes when only the
 * file's facts changed. Whole files sent for Save have no content hash. */
function refreshedFile(previous: FileRead | null, next: Unshown): Unshown {
  const old: Unshown | null = previous?.status === "cannot-show" ? previous : null;
  const data = old?.data;
  if (!data || !next.data || data.length !== next.data.length) return next;
  for (let i = 0; i < data.length; i++) if (data[i] !== next.data[i]) return next;
  return { ...next, data };
}

/** How long "Updated just now" and a write that didn't finish stay. */
const NOTE_MS = 4000;

type Note = { text: string; tone: "quiet" | "working" } | null;

/**
 * Whether a task file's Changes compare it in the task's checkout. Never on the engine: its
 * comparison is a gateway's read (`readCheckoutDiff`).
 */
export function checkoutCompared(
  source: Pick<ReaderSource, "kind">,
  list: Pick<TaskFileList, "gitCheckout"> | null,
  connection: Pick<ConnectionState, "engine">,
): boolean {
  return source.kind === "task" && list?.gitCheckout === true && !connection.engine;
}

export function Reader({
  bridge,
  source,
  visible = true,
  revision,
  bot,
  transcript,
  list,
  mayHaveChanged = 0,
  now,
  initialView,
  focusStep,
  backLabel,
  onBack,
  onShowInChat,
  onShowRequest,
  announce,
  headingRef,
  heading,
  dated,
  wide = false,
  onWide = () => {},
  creature = null,
  sentToCompare,
}: {
  bridge: ClawtrateBridge;
  source: ReaderSource;
  visible?: boolean;
  /** A reader outside Library can hear of changes without a task file list. */
  revision?: string;
  bot: string;
  transcript: Transcript | undefined;
  list: TaskFileList | null;
  /** Moves each time the file may have changed with nothing here naming it: it is read again. */
  mayHaveChanged?: number;
  now: number;
  initialView: View | null;
  focusStep: StepRef | null;
  backLabel: string;
  onBack: () => void;
  /** Null while the chat draws no steps, with Show commands off (#3888). */
  onShowInChat: ((step: StepRef) => void) | null;
  /** Goes to the request before the change, by its item's id. */
  onShowRequest?: ((itemId: string) => void) | undefined;
  announce: (text: string) => void;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  /** What the head calls it where that isn't the file's name. */
  heading?: string;
  /** What its head says of when it was last written, where that is more than the time. */
  dated?: (at: number) => string;
  /** The pane has the whole window, which a PDF's reading view asks for. */
  wide?: boolean;
  /** `asked` when a question about the file was just sent from the reading view. */
  onWide?: (wide: boolean, asked?: boolean) => void;
  /** The bot's creature, for the reading view's title pill. */
  creature?: ReactNode;
  /** The chat's copies it can be compared with, on the engine; absent where it can't be compared. */
  sentToCompare?: SentToCompare | undefined;
}) {
  // While it is open, the docked pane is at its reading width (#1370).
  useReading();
  const engine = bridge.getState().connection.engine === true;
  // On the engine a changed file outside the bot's folder is never read. It is listed by its name
  // alone, which one in the folder may share.
  const outside = engine && source.kind === "task" && source.folder === null;
  const worksOn = source.kind === "task" ? source.worksOn : undefined;
  const listed = list?.files.find(
    (file) =>
      file.path === source.path &&
      file.worksOn === worksOn &&
      (!outside || file.workspacePath === null),
  );
  const name = source.name ?? (engine ? listed?.name : undefined) ?? nameOf(source.path);
  /** The file's name in the head, which names its preview: "<name>, region". */
  const nameId = `reader-name-${useId()}`;
  const [shown, setShown] = useState<Shown | null>(null);
  const [markdown, setMarkdown] = useState<MarkdownPreview | null>(null);
  const [outcome, setOutcome] = useState<FileRead | null>(null);
  const [loading, setLoading] = useState(!outside);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);
  const shownRef = useRef<Shown | null>(null);
  useEffect(() => {
    shownRef.current = shown;
  }, [shown]);
  const generation = useRef(0);
  // The engine the file was last read from, which a save of the whole file is held to.
  const readOn = useRef(shownStamp(bridge.getState().connection));
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // A preview that goes while it has focus (a PDF that fails after it was drawn): focus to Back.
  useFocusAfterLoss(bodyRef, () => backOf(headingRef.current));

  /** Read the file again; `then` hears whether its bytes changed. */
  // The reader is keyed by its file: the source it was opened with is the one it reads.
  const sourceRef = useRef(source);
  const load = useCallback(
    (then?: (changed: boolean | null) => void) => {
      generation.current += 1;
      const mine = generation.current;
      readOn.current = shownStamp(bridge.getState().connection);
      setLoading(true);
      const source = sourceRef.current;
      const command =
        source.kind === "task"
          ? ({ type: "readTaskFile", key: source.key, path: source.path } as const)
          : ({
              type: "readWorkspaceFile",
              botId: source.botId,
              path: source.path,
              size: source.size,
              key: source.key,
            } as const);
      bridge
        .invoke(command)
        .then((read) => collect(bridge, read))
        .catch((error: unknown): FileRead => ({
          status: "failed",
          message: error instanceof Error ? error.message : String(error),
        }))
        .then(async (result) => {
          if (mine !== generation.current) return;
          const before = shownRef.current;
          const fresh = isShown(result) && (!before || before.hash !== result.hash);
          // A Markdown file's Preview is parsed off the page's thread before the file shows; while
          // it is, the reader shows what it shows while the file loads.
          const preview =
            fresh && result.kind === "text" && isMarkdown(source.name ?? nameOf(source.path))
              ? await readMarkdownPreview(result.text ?? "", () => mine === generation.current)
              : null;
          if (mine !== generation.current) return;
          setLoading(false);
          if (isShown(result)) {
            const changed = before ? before.hash !== result.hash : null;
            if (!before || changed) {
              setShown(result);
              setMarkdown(preview);
            }
            setOutcome(null);
            setLoadedAt(Date.now());
            then?.(changed);
          } else {
            // Content loaded before stays under a failure or a missing file.
            if (result.status === "cannot-show") {
              setOutcome((previous) => refreshedFile(previous, result));
              setShown(null);
            } else setOutcome(result);
            then?.(null);
          }
        });
    },
    [bridge],
  );

  // The engine lists the time the task touched a file. Another task can replace it without
  // moving that time, so check the open file itself when Library returns.
  const shouldRead = !outside && (!engine || visible);
  const listedMissing = engine && !outside && listed?.missing === true;
  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (live && shouldRead) load();
    });
    return () => {
      live = false;
      generation.current += 1;
    };
  }, [load, shouldRead, revision, listedMissing]);

  // While a file tool writes this path: say so; when its result lands, read it again.
  const path = source.path;
  const marks = useMemo(
    () => (transcript && source.kind === "task" ? fileMarks(transcript) : new Map()),
    [transcript, source.kind],
  );
  const writing = marks.get(path) === "writing";
  const wasWriting = useRef(writing);
  useEffect(() => {
    if (shouldRead && wasWriting.current && !writing) {
      const last = transcript ? fileSteps(transcript, path).at(-1) : undefined;
      const failed = last?.status === "failed";
      load((changed) => {
        if (changed) {
          setNote({ text: "Updated just now", tone: "quiet" });
          announce(`${name} updated`);
        } else if (failed && changed === false) {
          setNote({ text: `${bot}'s write didn't finish. The file is as it was.`, tone: "quiet" });
        }
      });
    }
    wasWriting.current = writing;
  }, [writing, transcript, path, load, announce, name, bot, shouldRead]);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [note]);

  // Where it sits in the bot's workspace; never an absolute path (#1442). On the engine, only
  // from the engine's names: the row that opened it, or the task's list.
  const folder = !engine
    ? shownFolder(path, listed?.workspacePath ?? null)
    : source.folder !== undefined
      ? source.folder
      : listed
        ? listed.workspacePath === null
          ? null
          : folderOf(listed.workspacePath)
        : "";
  const readAgain = () =>
    load((changed) => {
      if (changed) {
        setNote({ text: "Updated just now", tone: "quiet" });
        announce(`${name} updated`);
      }
    });
  // A newer modified time in the list (a command changed it): read it again.
  const listedAt = listed?.updatedAt ?? null;
  // A file nothing here draws still has its bytes, when the reader sent them: read again too.
  const held = (outcome as Unshown | null)?.data ? (outcome as Unshown) : null;
  const loadedFor = shown?.facts.updatedAt ?? held?.facts.updatedAt ?? null;
  useEffect(() => {
    if (shouldRead && listedAt !== null && loadedFor !== null && listedAt > loadedFor && !writing) {
      queueMicrotask(readAgain);
    }
    // Only a newer time in the list asks again.
  }, [listedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const seenChange = useRef(mayHaveChanged);
  useEffect(() => {
    if (!shouldRead || seenChange.current === mayHaveChanged) return;
    const timer = setTimeout(() => {
      seenChange.current = mayHaveChanged;
      readAgain();
    }, REFETCH_AFTER_MS);
    return () => clearTimeout(timer);
  }, [mayHaveChanged, shouldRead]); // eslint-disable-line react-hooks/exhaustive-deps

  const changes = useMemo(
    () => (transcript && source.kind === "task" ? fileChanges(transcript, path) : []),
    [transcript, source.kind, path],
  );
  const checkout = checkoutCompared(source, list, bridge.getState().connection);
  const sourceStep = transcript && source.kind === "task" ? fileSource(transcript, path) : null;

  const kind = shown?.kind ?? null;
  const kindPhase = useMemo(() => drawnKind(name, shown), [name, shown]);
  // A drawing this device couldn't draw is its text, under the line that says so.
  const [undrawn, setUndrawn] = useState<typeof kindPhase>(null);
  const failed = undrawn !== null && undrawn === kindPhase;
  const drawn = failed ? null : kindPhase;
  const page = useFilesBeside(
    bridge,
    source,
    engine && drawn?.body === "html" ? drawn.text : null,
    loadedAt,
  );
  const why = useMemo(
    () => (failed ? ARTIFACT_WORDS.pictureNotDrawn : drawn ? null : sourceWhy(name, shown)),
    [failed, drawn, name, shown],
  );
  // A PDF the reader sent whole is drawn by the viewer a handed-over PDF is, until it can't be:
  // then it is the file nothing here draws, with Save, as before.
  const pdf = useMemo(() => drawnPdf(name, held), [name, held]);
  const [undrawnPdf, setUndrawnPdf] = useState<typeof pdf>(null);
  const pdfShown = pdf !== null && undrawnPdf !== pdf ? pdf : null;
  // An Office file it sent whole is drawn the same way, with Save there while it is read.
  const office = useOffice(name, held);
  const wholeShown = pdfShown ?? office.shown;
  // Its zoom: Fit width until the person chooses another, and the scale it draws at; its page
  // field and zoom in the head when the viewer is wide enough, else in the bar under its pages.
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [scale, setScale] = useState(1);
  const [pdfPlace, setPdfPlace] = useState<"head" | "row">("head");
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // Why a Markdown file shows only its source: nested past the bound, or not parsed.
  const markdownWhy = markdown && "why" in markdown ? markdown.why : null;
  const views: View[] = [];
  if (kind === "text") {
    if ((isMarkdown(name) && !markdownWhy) || hasPreview(drawn)) views.push("preview");
    views.push("source");
    if (changes.length > 0 || checkout) views.push("changes");
  }
  // Where it was read last in this session, and in which view (F-634). The content of a file drawn
  // whole is its digest, as a handed-over one's is: its page and zoom are kept for that content only.
  const where = useFileWhere(bridge, source);
  const wholeVersion = useMemo(
    () => (wholeShown ? contentDigest(wholeShown.data) : null),
    [wholeShown],
  );
  const pdfVersion = pdfShown ? wholeVersion : null;
  const keptRange = useKeptRange(where, shown?.hash ?? wholeVersion);
  const [view, setView] = useReadPlace(
    where,
    null,
    initialView,
    shown?.hash ?? wholeVersion,
    bodyRef,
  );
  // A PDF reopens at the zoom it was read at, for the same content, as a handed-over one does:
  // set as its content arrives, in the same render, so no page is drawn at another zoom first.
  const [zoomOf, setZoomOf] = useState<string | null>(null);
  if (where && pdfVersion !== null && zoomOf !== pdfVersion) {
    const reopened = reopenedZoom(keptZoom(where, pdfVersion));
    setZoomOf(pdfVersion);
    setZoom(reopened);
    if (reopened !== "fit") setScale(reopened);
  }
  useEffect(() => {
    if (!where || pdfVersion === null || zoomOf !== pdfVersion) return;
    keepZoom(where, pdfVersion, { kind: "pdf", zoom });
  }, [where, pdfVersion, zoomOf, zoom]);
  const current: View | null = view && views.includes(view) ? view : (views[0] ?? null);
  // End the old search before drawing new content. Otherwise Find scrolls back to its match
  // after the reader has returned to the start.
  const version = engine && source.kind === "workspace" ? (shown?.hash ?? wholeVersion) : null;
  const [searchVersion, setSearchVersion] = useState(version);
  const resetFind = searchVersion !== version;
  if (resetFind) setSearchVersion(version);
  const compare = useWorkspaceCompare({
    bridge,
    botId: source.botId,
    taskKey: source.key,
    path,
    name,
    shown,
    sent: sentToCompare,
    bodyRef,
  });
  const comparing = compare.view !== null;
  const tools = useReaderTools({
    // Find can search a line comparison, but not a page of changed rows.
    scope:
      resetFind || compare.table
        ? null
        : kindScope(drawn ?? office.shown, shown, office.shown ? "preview" : current, name),
    pdf: !resetFind && pdfShown !== null,
    view: current ?? "",
    drawn: wholeShown ?? shown,
    bodyRef: comparing ? compare.rootRef : bodyRef,
    headingRef,
  });
  // A PDF or an Office file has the whole window as a handed-over one does, also while a new
  // version of it is read. A selection in a PDF is quoted in the message field of the chat the
  // Library is open beside.
  const hasPdf = pdfShown !== null;
  const hasWhole = wholeShown !== null || office.reading;
  const whole = wide && hasWhole;
  const gatewayId = where?.gateway.gatewayId ?? null;
  const taskKey = source.key;
  const asks = useMemo(() => ({ gatewayId, taskKey: taskKey ?? "" }), [gatewayId, taskKey]);
  const fileKey = `library:${where?.fileKey ?? path}`;
  const heldType = held?.facts.mimeType ?? null;
  const asked = useMemo(
    (): ReadingFile | null =>
      wholeShown && {
        key: fileKey,
        name,
        type: hasPdf ? "application/pdf" : (heldType ?? "application/octet-stream"),
        data: wholeShown.data,
      },
    [wholeShown, hasPdf, heldType, fileKey, name],
  );
  const readingView = useReadingView({
    bridge,
    wide: whole,
    onWide,
    rootRef,
    bodyRef,
    place: taskKey === null ? null : asks,
    file: asked,
    paged: hasPdf,
  });
  const { action: ask } = useAskAboutThis({
    bridge,
    bodyRef,
    title: name,
    place: asks,
    announce,
  });
  // The whole window ends when the file is closed, or is no longer drawn.
  const onWideRef = useRef(onWide);
  useEffect(() => {
    onWideRef.current = onWide;
  });
  useEffect(() => {
    if (hasWhole) return () => onWideRef.current(false);
  }, [hasWhole]);
  const { headRef, headWidth } = useHeadWidth();
  const pdfOpen = tools.pdf?.open ?? null;
  const pdfField = tools.pdf?.fieldRef ?? null;
  const pdfClose = tools.pdf?.onClose ?? null;
  const pdfZoom = useMemo<PdfZoom>(
    () => ({
      zoom,
      onZoom: setZoom,
      onScale: setScale,
      slot,
      find:
        pdfOpen !== null && pdfField && pdfClose
          ? { open: pdfOpen, fieldRef: pdfField, onClose: pdfClose }
          : null,
      onPlace: setPdfPlace,
      reading: readingView.pages,
      onPage: readingView.onPage,
      // The page it was read at, for the same content.
      place: where && wholeVersion !== null ? { where, version: wholeVersion } : null,
    }),
    [
      zoom,
      slot,
      pdfOpen,
      pdfField,
      pdfClose,
      where,
      wholeVersion,
      readingView.pages,
      readingView.onPage,
    ],
  );

  const opened = compare.opened ?? shown;
  const facts = opened?.facts ?? (outcome && "facts" in outcome ? outcome.facts : null);
  const text = opened?.text ?? null;
  // A Markdown file's clean form for Copy, built off the page's thread once it is open.
  const copyForm = useCopyForm(isMarkdown(name) ? text : null);

  const { copied, copy: copyNow } = useCopied();
  const copy = async () => {
    if (text === null) return;
    // A Markdown file in Preview: its clean form beside its text, so a paste keeps its form, when
    // it is ready; the press never waits for it.
    const html = isMarkdown(name) && current === "preview" ? copyForm(text) : null;
    const result = await copyNow(text, html);
    if (result === "copied") {
      setActionNote(null);
      announce(`Copied ${name}`);
    } else {
      const body = comparing ? null : bodyRef.current?.querySelector(".code-view, .reader-preview");
      if (body) selectContents(body);
      const said = body ? "Couldn't copy. The text is selected." : "Couldn't copy.";
      setActionNote(said);
      announce(said);
    }
  };
  const bytes = opened?.data ?? held?.data ?? null;
  // A file too large to show is saved by the host from where it is, as it is now, where it can.
  const tooLarge =
    engine && outcome?.status === "cannot-show" && outcome.limit.code === "text-too-large"
      ? outcome.limit
      : null;
  const savesWhole = tooLarge?.savable === true && bridge.saveWorkFile !== undefined;
  const save = async () => {
    if (!bytes && !savesWhole) return;
    const { path } = source;
    const result = bytes
      ? await downloadBytes(bridge, name, bytes)
      : await saveWorkFile(bridge, {
          file:
            source.kind === "task"
              ? { kind: "task", key: source.key, path }
              : { kind: "workspace", botId: source.botId, path },
          name,
          stamp: await screenStamp(bridge, readOn.current),
        });
    if (!result) return;
    setActionNote(
      result.ok
        ? null
        : `${result.announcement} ${"detail" in result ? (result.detail ?? "") : ""}`,
    );
    announce(result.announcement);
  };

  // A PDF's head is a handed-over PDF's: what the room doesn't hold folds into More.
  const pdfControls = headPdfControls(pdfPlace);
  const pdfActions: HeadItem[] = pdfShown
    ? [
        ...(pdfControls.includes("page") ? [headItems.page(setSlot)] : []),
        ...(pdfControls.includes("zoom") ? [headItems.zoom(pdfZoom, scale)] : []),
        ...(tools.find ? [headItems.find(tools)] : []),
        headItems.save(name, () => void save()),
      ]
    : [];

  return (
    <div
      ref={rootRef}
      className={pdfShown || whole ? "reader artifact-reader" : "reader"}
      tabIndex={whole ? -1 : undefined}
      data-body={pdfShown || whole ? wholeShown?.body : undefined}
      data-testid="file-reader"
      onKeyDown={(event) => {
        // A PDF's zoom keys, from anywhere in the reader, as for a PDF handed over: ⌘ or Ctrl with
        // +, - and 0.
        const key = pdfShown ? zoomKey(event) : null;
        if (key) {
          event.preventDefault();
          setZoom((now) => zoomAfter(now, scale, key));
          return;
        }
        if (tools.onKeyDown(event)) return;
        // Select-all takes the file's own text, as in one handed over: in a PDF, and in the whole
        // window.
        if ((pdfShown || whole) && selectAllKey(event) && !editable(event.target)) {
          event.preventDefault();
          selectPageText(bodyRef.current);
          return;
        }
        readingView.onEscape(event);
      }}
    >
      {whole && (
        <ReadingBar
          creature={creature}
          bot={bot}
          title={name}
          pill={null}
          slot={pdfShown || (office.shown?.pptx?.slides.length ?? 0) > 1 ? setSlot : null}
          find={tools.find}
          zoom={pdfShown ? <ZoomGroup zoom={pdfZoom} scale={scale} /> : null}
          download={<SaveButton name={name} onSave={() => void save()} />}
          onClose={() => onWide(false)}
        />
      )}
      {!whole && (
        <>
          <div className="files-head" ref={headRef}>
            <button
              type="button"
              className="icon-button"
              data-variant="quiet"
              aria-label={backLabel}
              title={`${backLabel} (${shortcutKeys("⌘[")})`}
              onClick={onBack}
            >
              <BackIcon />
            </button>
            <h3 id={nameId} tabIndex={-1} ref={headingRef} title={name}>
              {heading ?? name}
            </h3>
            {pdfShown ? (
              <>
                <HeadActions actions={pdfActions} width={headWidth} />
                <WideButton wide={whole} onWide={onWide} />
              </>
            ) : (
              <>
                {tools.button}
                {compare.button}
                {(bytes || savesWhole) && <SaveButton name={name} onSave={() => void save()} />}
                {office.shown && <WideButton wide={whole} onWide={onWide} />}
              </>
            )}
            {text ? (
              <button
                type="button"
                className="icon-button"
                data-variant="quiet"
                aria-label={`Copy the text of ${name}`}
                title="Copy"
                onClick={() => void copy()}
              >
                <CopyFace copied={copied}>
                  <CopyIcon />
                </CopyFace>
              </button>
            ) : null}
          </div>
          <p className="reader-meta">
            {[
              folder || null,
              formatSize(facts?.size ?? null) || null,
              facts?.updatedAt
                ? (dated?.(facts.updatedAt) ?? stampTime(facts.updatedAt, now))
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {source.kind === "task" && (
            <SourceLine step={sourceStep} bot={bot} onShowInChat={onShowInChat} />
          )}
        </>
      )}
      {actionNote && (
        <p className="files-alert" role="status">
          {actionNote}
        </p>
      )}
      {writing && (
        <p className="reader-banner" data-testid="reader-writing">
          <span className="glyph" data-state="working" aria-hidden="true" />
          {bot} is writing this file. It updates when the write finishes.
        </p>
      )}
      {note && (
        <p className="reader-banner" data-testid="reader-note">
          {note.text}
        </p>
      )}
      {views.length > 1 && current && !comparing && (
        <div className="seg reader-views" role="tablist" aria-label="View">
          {views.map((each) => (
            <button
              key={each}
              type="button"
              role="tab"
              aria-selected={current === each}
              tabIndex={current === each ? 0 : -1}
              onClick={() => setView(each)}
              onKeyDown={(event) => {
                const at = views.indexOf(each);
                const next =
                  event.key === "ArrowRight"
                    ? views[(at + 1) % views.length]
                    : event.key === "ArrowLeft"
                      ? views[(at - 1 + views.length) % views.length]
                      : null;
                if (!next) return;
                event.preventDefault();
                setView(next);
                (
                  event.currentTarget.parentElement?.querySelector(
                    `[data-view="${next}"]`,
                  ) as HTMLElement | null
                )?.focus();
              }}
              data-view={each}
            >
              {each === "preview" ? "Preview" : each === "source" ? "Source" : "Changes"}
            </button>
          ))}
        </div>
      )}
      {tools.bar}
      <Outcome
        outcome={
          wholeShown || office.reading
            ? null
            : listedMissing && outcome?.status === "failed" && shown
              ? { status: "missing", facts: shown.facts }
              : outcome
        }
        why={office.why}
        name={name}
        bot={bot}
        loadedAt={loadedAt}
        hasContent={shown !== null}
        onRetry={() => load()}
        sourceStep={sourceStep}
        onShowInChat={onShowInChat}
        facts={facts}
        folder={folder}
        engine={engine}
        onSave={bytes || savesWhole ? () => void save() : null}
        whole={
          tooLarge && !savesWhole
            ? wholeFileSentence(bot, machineName(bridge.getState().connection))
            : null
        }
      />
      {outside && (
        <OutsideFile
          bridge={bridge}
          name={name}
          bot={bot}
          path={path}
          updatedAt={listed?.updatedAt ?? null}
          worksOn={source.worksOn}
          botId={source.botId}
        />
      )}
      {((loading && !shown && !outcome) || office.reading) && (
        <div className="files-loading" aria-busy="true" aria-label={`Opening ${name}`}>
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      )}
      {wholeShown && (
        <div
          className="reader-body"
          ref={bodyRef}
          tabIndex={0}
          role="region"
          // Named by the file's name in the head; the reading view draws no head, so its own.
          {...(whole ? { "aria-label": name } : { "aria-labelledby": nameId })}
        >
          {/* Keyed by its content: a new version of the file, read while it is open, is a new viewer
              that keeps its place for that version, as a file opened afresh does. */}
          <KeptRange.Provider value={keptRange}>
            <ArtifactBodyView
              key={wholeVersion}
              phase={wholeShown}
              name={name}
              view="preview"
              wrap={false}
              onCannotDraw={() => setUndrawnPdf(pdfShown)}
              pdfZoom={pdfZoom}
            />
          </KeptRange.Provider>
        </div>
      )}
      {pdfShown && taskKey !== null && ask}
      {/* The conversation's own composer floats here, over the reading view. */}
      {whole && <div className="reading-composer" ref={readingView.composerSlot} />}
      {shown && (
        <div
          className="reader-body"
          ref={bodyRef}
          hidden={comparing}
          tabIndex={0}
          role="region"
          aria-labelledby={nameId}
        >
          {current === "source" && shown.encoding && (
            <p className="reader-why artifact-cut">{ARTIFACT_WORDS.encoding(shown.encoding)}</p>
          )}
          {current === "changes" && source.kind === "task" ? (
            <ChangesView
              bridge={bridge}
              engine={engine}
              taskKey={source.key}
              path={path}
              name={name}
              changes={changes}
              checkout={checkout}
              focusStep={focusStep}
              onShowInChat={onShowInChat}
              transcript={transcript}
              onShowRequest={onShowRequest}
              now={now}
            />
          ) : drawn && (current === "preview" || drawn.sourceOnly) ? (
            <KeptRange.Provider value={keptRange}>
              <WorkspaceKind
                key={shown.hash}
                phase={current === "preview" && page !== null ? { ...drawn, text: page } : drawn}
                name={name}
                view={current}
                wrap={tools.wrap}
                onCannotDraw={() => setUndrawn(drawn)}
              />
            </KeptRange.Provider>
          ) : kind === "text" && markdownWhy ? (
            <>
              <p className="reader-why artifact-cut" data-testid="artifact-source-only">
                {markdownWhy === "too-deep"
                  ? ARTIFACT_WORDS.markdownNesting
                  : ARTIFACT_WORDS.markdownFailed}
              </p>
              <CodeView text={shown.text ?? ""} wrap={tools.wrap} />
            </>
          ) : kind === "text" && current === "preview" ? (
            <div className="reader-preview">
              <Markdown
                text={shown.text ?? ""}
                tree={markdown && "tree" in markdown ? markdown.tree : undefined}
              />
            </div>
          ) : kind === "text" ? (
            <>
              {why !== null && (
                <p className="reader-why artifact-cut" data-testid="artifact-source-only">
                  {why}
                </p>
              )}
              <CodeView text={shown.text ?? ""} wrap={tools.wrap} />
            </>
          ) : (
            <MediaView
              key={shown.hash}
              shown={shown}
              name={name}
              from={engine ? machineName(bridge.getState().connection) : "the gateway"}
            />
          )}
        </div>
      )}
      {compare.view}
    </div>
  );
}

/**
 * On the engine, a changed file that is never read: one outside the bot's folder, or one on another
 * computer. That one says where it is by what the app knows now: the computers, which it may not be
 * told of, and where the bot works.
 */
function OutsideFile({
  bridge,
  name,
  bot,
  path,
  updatedAt,
  worksOn,
  botId,
}: {
  bridge: ClawtrateBridge;
  name: string;
  bot: string;
  path: string;
  updatedAt: number | null;
  worksOn: string | undefined;
  botId: string | undefined;
}) {
  const { bots, workMachines } = bridge.getState();
  const now = { name: bot, worksOn: bots.find((each) => each.id === botId)?.worksOn };
  return (
    <div className="reader-cannot" data-testid="reader-cannot">
      <FactsBlock
        facts={{ name, path, size: null, updatedAt, mimeType: null }}
        folder={worksOn === undefined ? null : undefined}
      />
      <p className="reader-why">
        {worksOn === undefined
          ? outsideSentence(name, bot)
          : elsewhereSentence({ name, worksOn }, now, workMachines)}
      </p>
    </div>
  );
}

function SourceLine({
  step,
  bot,
  onShowInChat,
}: {
  step: FileSource | null;
  bot: string;
  onShowInChat: ((step: StepRef) => void) | null;
}) {
  if (!step)
    return (
      <p className="reader-source" data-none="true">
        No source in this task
      </p>
    );
  const verb =
    step.action === "read"
      ? "Read"
      : step.action === "write"
        ? "Written"
        : step.action === "edit"
          ? "Edited"
          : "Patched";
  return (
    <p className="reader-source">
      <span>
        {verb} by {bot}
        {step.at ? ` at ${clockTime(step.at)}` : ""}
      </span>
      {onShowInChat && (
        <button type="button" className="button" data-size="sm" onClick={() => onShowInChat(step)}>
          Show in chat
        </button>
      )}
    </p>
  );
}

function Outcome({
  outcome,
  why,
  name,
  bot,
  loadedAt,
  hasContent,
  onRetry,
  sourceStep,
  onShowInChat,
  facts,
  folder,
  engine,
  onSave,
  whole,
}: {
  outcome: FileRead | null;
  /** Why a file it sent whole can't be shown (`useOffice`); null when it is only its kind. */
  why: string | null;
  name: string;
  bot: string;
  loadedAt: number | null;
  hasContent: boolean;
  onRetry: () => void;
  sourceStep: FileSource | null;
  onShowInChat: ((step: StepRef) => void) | null;
  facts: {
    name: string;
    path: string;
    size: number | null;
    updatedAt: number | null;
    mimeType: string | null;
  } | null;
  /** Its folder in the workspace (`shownFolder`): "" at the root, null outside it. */
  folder: string | null;
  /** The limits' sentences name a gateway's readers: the engine has its own. */
  engine: boolean;
  /** Saves the bytes the reader sent, when it sent them, or the whole file by where it is. */
  onSave: (() => void) | null;
  /** Where the whole of a file too large to show is, when it can't be saved from here. */
  whole: string | null;
}) {
  if (!outcome) return null;
  if (outcome.status === "failed") {
    return (
      <div className="files-alert" role="alert" data-testid="reader-failed">
        <span>
          {ARTIFACT_WORDS.failed(name)} {outcome.message}
        </span>
        {outcome.retryable !== false && (
          <button type="button" className="button" onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
    );
  }
  if (outcome.status === "missing") {
    return (
      <div className="files-alert" data-tone="quiet" data-testid="reader-missing">
        <span>
          This file no longer exists.
          {hasContent && loadedAt ? ` Showing what was loaded at ${clockTime(loadedAt)}.` : ""}
        </span>
      </div>
    );
  }
  if (outcome.status !== "cannot-show") return null;
  const { mimeType } = facts ?? outcome.facts;
  const tooLarge = outcome.limit.code === "text-too-large";
  return (
    <div className="reader-cannot" data-testid="reader-cannot">
      <FactsBlock facts={facts ?? outcome.facts} folder={folder} />
      <p className="reader-why">
        {onSave && !tooLarge
          ? (why ??
            (isPreviewedPicture(name, mimeType)
              ? ARTIFACT_WORDS.pictureNotDrawn
              : kindOf(name, mimeType) === "pdf"
                ? ARTIFACT_WORDS.pdfNotShown
                : ARTIFACT_WORDS.noPreview))
          : engine
            ? [engineLimitSentence(name, outcome.limit), whole].filter(Boolean).join(" ")
            : limitSentence(name, outcome.limit, bot)}
      </p>
      {onSave && (
        <p className="reader-why">
          <button type="button" className="button" data-variant="default" onClick={onSave}>
            Save
          </button>
        </p>
      )}
      {sourceStep && onShowInChat && (
        <p className="reader-why">
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => onShowInChat(sourceStep)}
          >
            Show in chat
          </button>
        </p>
      )}
    </div>
  );
}

function FactsBlock({
  facts,
  folder,
}: {
  facts: {
    name: string;
    path: string;
    size: number | null;
    updatedAt: number | null;
    mimeType: string | null;
  };
  /** As `Outcome`'s; undefined where it isn't known, for a file on another computer: no row. */
  folder: string | null | undefined;
}) {
  const rows: Array<[string, ReactNode]> = [
    ["Name", facts.name],
    ["Size", facts.size === null ? "Not reported" : formatSize(facts.size)],
    ["Modified", facts.updatedAt ? stampTime(facts.updatedAt) : "Not reported"],
  ];
  if (facts.mimeType) rows.push(["Type", typeWords(facts.name, facts.mimeType)]);
  if (folder !== undefined)
    rows.push([
      "Folder",
      folder === null ? "Outside the workspace" : folder || "The task's folder",
    ]);
  return (
    <dl className="facts reader-facts">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd title={typeof value === "string" ? value : undefined}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Code with line numbers. Lines scroll sideways; they wrap only when asked. With `lines`, each
 * line is drawn in its coloured pieces (`highlight.ts`), which join back to that line's text.
 */
export function CodeView({
  text,
  wrap,
  lines: pieces,
}: {
  text: string;
  wrap: boolean;
  lines?: Line[] | undefined;
}) {
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  const viewRef = useExactCopy(text);
  return (
    <pre
      ref={viewRef}
      className="code-view"
      data-wrap={wrap}
      data-highlighted={pieces ? true : undefined}
    >
      {lines.map((line, index) => (
        <span className="code-line" key={index}>
          <span className="ln" aria-hidden="true">
            {index + 1}
          </span>
          <span className="lc">
            {pieces?.[index]?.length
              ? pieces[index].map((piece, at) =>
                  piece.classes.length ? (
                    <span key={at} className={piece.classes.join(" ")}>
                      {piece.text}
                    </span>
                  ) : (
                    piece.text
                  ),
                )
              : line || " "}
          </span>
          {"\n"}
        </span>
      ))}
    </pre>
  );
}

function MediaView({ shown, name, from }: { shown: Shown; name: string; from: string }) {
  // A data: address: the pages' policies admit it for pictures and media, and it needs no revoking.
  const url = useMemo(() => `data:${shown.mimeType};base64,${toBase64(shown.data)}`, [shown]);
  // The reader sent it; this device could not draw or play it. Save still keeps it.
  const [broken, setBroken] = useState(false);
  if (broken)
    return (
      <p className="reader-why" data-testid="reader-unrendered">
        {shown.kind === "image" && isPreviewedPicture(name, shown.mimeType)
          ? ARTIFACT_WORDS.pictureNotDrawn
          : `${name} arrived from ${from}, but this device can't ${
              shown.kind === "image"
                ? "display this picture"
                : `play this ${shown.kind === "audio" ? "recording" : "video"}`
            }. It is ${shown.mimeType}, ${formatSize(shown.bytes)}; Save gives the file as it is.`}
      </p>
    );
  const fail = () => setBroken(true);
  if (shown.kind === "image")
    return (
      <div className="reader-image">
        <img src={url} alt={name} onError={fail} />
      </div>
    );
  if (shown.kind === "audio")
    return <audio className="reader-audio" controls src={url} aria-label={name} onError={fail} />;
  return <video className="reader-video" controls src={url} aria-label={name} onError={fail} />;
}

/** A unified patch, signs in the gutter so colour is never the only cue. */
export function PatchView({ hunks }: { hunks: Hunk[] }) {
  return (
    <div className="diff">
      {hunks.map((hunk, h) => (
        <div key={h}>
          <p className="diff-hunk">
            Lines {hunk.newStart}–{Math.max(hunk.newStart, hunk.newEnd)}
          </p>
          {hunk.lines.map((line, i) => (
            <div className="diff-line" data-kind={line.kind} key={i}>
              <span className="ln" aria-hidden="true">
                {line.oldLine ?? ""}
              </span>
              <span className="ln" aria-hidden="true">
                {line.newLine ?? ""}
              </span>
              <span className="sign" aria-hidden="true">
                {line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}
              </span>
              <span className="lc">
                <span className="visually-hidden">
                  {line.kind === "add" ? "added: " : line.kind === "del" ? "removed: " : ""}
                </span>
                {line.text || " "}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

type StepChange = {
  source: FileSource;
  hunks: Hunk[] | null;
  state: "loading" | "ready" | "too-large" | "unavailable";
  reason?: string;
};

/**
 * A change of the file as its step's raw record shows it. The engine keeps no patch for a file
 * change, so there one with none is its row alone; a gateway tool's result carries one, so there
 * its absence is said.
 */
export function stepChange(source: FileSource, read: StepRead | null, engine: boolean): StepChange {
  if (!read || (read.status !== "available" && read.status !== "cut-by-gateway"))
    return {
      source,
      hunks: null,
      state: "unavailable",
      reason: read && "reason" in read ? read.reason : "This step is not in this task any more.",
    };
  const { patch, diff, tooLarge } = stepPatch(read.raw);
  // The live result's patch, or the numbered diff the gateway's history keeps.
  const hunks = patch ? parsePatch(patch) : diff ? parseNumberedDiff(diff) : null;
  if (hunks) return { source, hunks, state: "ready" };
  if (engine && read.status === "available" && !tooLarge)
    return { source, hunks: null, state: "ready" };
  return {
    source,
    hunks: null,
    state: tooLarge ? "too-large" : "unavailable",
    reason: "The tool's result carries no patch.",
  };
}

/** A change by its run and step: another run can use the same step id. */
const changeId = (source: StepRef) => runStepKey(source.runId, source.stepId);
const changeIds = (changes: FileSource[]) => changes.map(changeId).join("\n");

const actionTitle = (source: FileSource, name: string) =>
  source.action === "write"
    ? `Wrote ${name}`
    : source.action === "edit"
      ? `Edited ${name}`
      : `Patched ${name}`;

const TIME_ONLY = "Only the time of this change was recorded.";

type ChangesProps = {
  bridge: ClawtrateBridge;
  engine: boolean;
  taskKey: string;
  path: string;
  name: string;
  changes: FileSource[];
  checkout: boolean;
  focusStep: StepRef | null;
  onShowInChat: ((step: StepRef) => void) | null;
  /** The task's messages and calls, in the order the engine recorded. */
  transcript?: Transcript | undefined;
  onShowRequest?: ((itemId: string) => void) | undefined;
  now: number;
};

/** A different task or file can reuse every run and call ID. Leave its reads behind too. */
export function ChangesView(props: ChangesProps) {
  const key = JSON.stringify([props.taskKey, props.path, changeIds(props.changes)]);
  return <ChangesList key={key} {...props} />;
}

function ChangesList({
  bridge,
  engine,
  taskKey,
  path,
  name,
  changes,
  checkout,
  focusStep,
  onShowInChat,
  transcript,
  onShowRequest,
  now,
}: ChangesProps) {
  const [steps, setSteps] = useState<StepChange[]>(() =>
    changes.map((source) => ({ source, hunks: null, state: "loading" })),
  );
  const ids = changeIds(changes);
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const source of changes) {
        let next: StepChange;
        try {
          const read = await bridge.invoke({
            type: "readStepRaw",
            key: taskKey,
            stepId: source.stepId,
            runId: source.runId,
          });
          next = stepChange(source, read, engine);
        } catch (error) {
          next = {
            source,
            hunks: null,
            state: "unavailable",
            reason: error instanceof Error ? error.message : String(error),
          };
        }
        if (!live) return;
        setSteps((previous) =>
          previous.map((each) => (changeId(each.source) === changeId(source) ? next : each)),
        );
      }
    })();
    return () => {
      live = false;
    };
    // The step ids say when the list of changes is a different one.
  }, [bridge, engine, taskKey, ids]); // eslint-disable-line react-hooks/exhaustive-deps

  const [diff, setDiff] = useState<
    CheckoutDiff | { status: "loading" } | { status: "failed"; message: string } | null
  >(checkout ? { status: "loading" } : null);
  useEffect(() => {
    if (!checkout) return;
    let live = true;
    bridge.invoke({ type: "readCheckoutDiff", key: taskKey, path }).then(
      (answer) => live && setDiff(answer),
      (error: unknown) =>
        live &&
        setDiff({
          status: "failed",
          message: error instanceof Error ? error.message : String(error),
        }),
    );
    return () => {
      live = false;
    };
  }, [bridge, taskKey, path, checkout]);

  const focused = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusStep || focused.current) return;
    const block = listRef.current?.querySelector<HTMLElement>(
      `[data-step="${CSS.escape(changeId(focusStep))}"]`,
    );
    if (block) {
      focused.current = true;
      block.scrollIntoView({ block: "nearest" });
    }
  }, [focusStep, steps]);

  const requestPrefix = useId();
  const requests = useMemo(
    () => (engine ? changes.map((source) => changeRequest(transcript, taskKey, source)) : []),
    [engine, changes, transcript, taskKey],
  );
  const both = steps.length > 0 && checkout;
  // The engine keeps when a file changed, not what it held before. A difference is never worked out
  // from the file as it is now. Said once every change is read: for all of them, or on its own row.
  const timeOnly = (change: StepChange) => engine && change.state === "ready" && !change.hunks;
  const allTimeOnly = steps.every(timeOnly);
  const allRead = steps.every((change) => change.state !== "loading");
  return (
    <div className="changes" ref={listRef} data-testid="changes">
      {steps.length > 0 && (
        <>
          {both && <h4 className="change-group">This task's changes</h4>}
          <p className="change-summary">
            {steps.length} {steps.length === 1 ? "change" : "changes"} in this task
          </p>
          {allTimeOnly && (
            <p className="change-note">
              {steps.length === 1 ? TIME_ONLY : "Only the times of these changes were recorded."}
            </p>
          )}
          {steps.map((change, index) => {
            const counts = change.hunks ? patchCounts(change.hunks) : null;
            const head = actionTitle(change.source, name);
            const request = requests[index];
            const asked = request?.itemId ?? null;
            const description = request ? `${requestPrefix}-request-${index}` : undefined;
            return (
              <section
                className="change"
                key={changeId(change.source)}
                data-step={changeId(change.source)}
                aria-label={head}
                aria-describedby={description}
              >
                <p className="change-head">
                  <strong>{head}</strong>
                  {change.source.at && <span>{stampTime(change.source.at, now)}</span>}
                  {counts && (
                    <span className="change-count">
                      +{counts.added} −{counts.removed}
                    </span>
                  )}
                  {onShowInChat && (
                    <button
                      type="button"
                      className="button"
                      data-size="sm"
                      aria-describedby={description}
                      onClick={() => onShowInChat(change.source)}
                    >
                      Show in chat
                    </button>
                  )}
                  {onShowRequest && asked !== null && (
                    <button
                      type="button"
                      className="button"
                      data-size="sm"
                      aria-describedby={description}
                      onClick={() => onShowRequest(asked)}
                    >
                      Show request
                    </button>
                  )}
                </p>
                {request && (
                  <p className="change-note" id={description}>
                    {request.words}
                  </p>
                )}
                {change.source.created && <p className="change-note">Created in this task</p>}
                {change.state === "loading" && <div className="skeleton-row" aria-busy="true" />}
                {change.state === "too-large" && (
                  <p className="change-note">This change is too large for the gateway to send.</p>
                )}
                {change.state === "unavailable" && <p className="change-note">{change.reason}</p>}
                {allRead && timeOnly(change) && !allTimeOnly && (
                  <p className="change-note">{TIME_ONLY}</p>
                )}
                {change.hunks && <PatchView hunks={change.hunks} />}
              </section>
            );
          })}
        </>
      )}
      {checkout && diff && (
        <section className="change" aria-label="In the checkout">
          {both && <h4 className="change-group">In the checkout</h4>}
          <CheckoutBlock diff={diff} />
        </section>
      )}
    </div>
  );
}

function CheckoutBlock({
  diff,
}: {
  diff: CheckoutDiff | { status: "loading" } | { status: "failed"; message: string };
}) {
  if (diff.status === "loading") return <div className="skeleton-row" aria-busy="true" />;
  if (diff.status === "failed")
    return <p className="change-note">Couldn't read the checkout's comparison. {diff.message}</p>;
  if (diff.status === "unavailable")
    return (
      <p className="change-note">
        {diff.reason === "not_git"
          ? "This task's folder isn't a git checkout."
          : "The gateway can't compare this checkout now."}
      </p>
    );
  const base = diff.baseRef === "HEAD" || diff.baseRef === null ? "the last commit" : diff.baseRef;
  if (!diff.file)
    return (
      <>
        <p className="change-head" data-testid="checkout-label">
          <strong>Compared with {base}</strong>
        </p>
        <p className="change-note">No changes to this file in the checkout.</p>
      </>
    );
  const hunks = diff.file.patch ? parsePatch(diff.file.patch) : [];
  return (
    <>
      <p className="change-head" data-testid="checkout-label">
        <strong>
          Compared with {base} · +{diff.file.additions} −{diff.file.deletions}
        </strong>
      </p>
      <p className="change-note">
        In this checkout. This can include changes made before this task.
      </p>
      {diff.file.truncated && (
        <p className="change-note">
          This change is too large for the gateway to send. +{diff.file.additions} −
          {diff.file.deletions}.
        </p>
      )}
      {diff.file.cutByClient && (
        <p className="change-note">
          This patch is longer than Clawtrate's limit for one answer here, so it isn't shown.
        </p>
      )}
      {diff.file.binary && (
        <p className="change-note">A binary file: there are no lines to compare.</p>
      )}
      {hunks.length > 0 && <PatchView hunks={hunks} />}
    </>
  );
}

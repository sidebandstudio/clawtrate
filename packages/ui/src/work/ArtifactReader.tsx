// A file a bot handed over, open in the Work pane (work-pane.md, section 13;
// #1370): its head and facts at once, "Sent by … · Show in chat", then a body
// made on this device from the bytes the gateway sent, or one sentence saying
// why there is none. The bytes are read through the host, from the gateway
// that drew the file's row and the task it belongs to; an answer that comes
// after the pane moved on is dropped. Save keeps the bytes as they came,
// and Copy copies the text as it came, whatever the body draws.

import {
  isTooLargeToSave,
  MAX_DRAWN_PAGE_BYTES,
  MAX_MARKDOWN_NESTING,
  pictureTypeOf,
  type ChatFile,
  type ClawtrateBridge,
} from "@clawtrate/core";
import {
  Component,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { selectContents } from "../clipboard.ts";
import { CopyFace, useCopied } from "../copied.tsx";
import { stampTime } from "../format.ts";
import { OpenablePicture, type PicturePlace } from "../PictureViewer.tsx";
import { reopenedView } from "../zoom.ts";
import { BackIcon, CompareIcon, CopyIcon, DownloadIcon, MoreIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import type { Root as MarkdownRoot } from "mdast";
import { Markdown } from "../Markdown.tsx";
import { Menu, type MenuEntry } from "../Menu.tsx";
import { screenStamp } from "../stamp.ts";
import { isMac, shortcutKeys } from "../shortcut-keys.ts";
import {
  ARTIFACT_WORDS,
  bodyOf,
  bytesAddress,
  contentDigest,
  delimiterOf,
  isPreviewedPicture,
  kindOf,
  languageOf,
  nestingOf,
  previewOf,
  playedType,
  textOf,
  typeWords,
} from "./artifact.ts";
import type { ArtifactBody, Kind, Preview } from "./artifact.ts";
import { collectBytes } from "./content.ts";
import { backOf, useFocusAfterLoss } from "./open-focus.ts";
import { useCopyForm } from "./copy-form.ts";
import { parseOffThread, readMarkdownPhase } from "./markdown-preview.ts";
import { downloadBytes, saveHandedFile, type DownloadOutcome } from "./download.ts";
import { useAskAboutThis } from "./ask-about-this.tsx";
import { editable, ReadingBar, selectAllKey, selectPageText, stepKey } from "./ReadingBar.tsx";
import { currentRow, type ReaderPlace } from "./reader-steps.ts";
import type { Step } from "./ReaderSteps.tsx";
import { AskCells, KeptRange } from "./cells-quote.ts";
import { CITED_WORDS, markGone } from "./cited-place.ts";
import { whenNotSelecting } from "./selection-hold.ts";
import { formatSize } from "./files-format.ts";
import type { Line } from "./highlight.ts";
import { formatJson } from "./json.ts";
import { DocxBody, readDocxOffThread, readDocxPhase } from "./docx/DocxBody.tsx";
import { readXlsxOffThread, readXlsxPhase, XlsxBody } from "./xlsx/XlsxBody.tsx";
import { PptxBody, readPptxOffThread, readPptxPhase } from "./pptx/PptxBody.tsx";
import type { Deck } from "./pptx/pptx.ts";
import type { Workbook } from "./xlsx/xlsx.ts";
import type { DocxDocument } from "./docx/docx.ts";
import { DOCX_WORDS } from "./docx/words.ts";
import { PPTX_WORDS } from "./pptx/words.ts";
import { XLSX_WORDS } from "./xlsx/words.ts";
import { foldHead } from "./head-fold.ts";
import { MediaPlayer, type MediaPlace } from "./MediaPlayer.tsx";
import { PageFrame, usePreparedPage } from "./PageFrame.tsx";
import { PdfPages, ZoomGroup, type PdfZoom } from "./PdfPages.tsx";
import { useReading } from "./reading.ts";
import {
  headPdfControls,
  reopenedZoom,
  zoomAfter,
  zoomIn,
  zoomKey,
  zoomOut,
  zoomWords,
  type Zoom,
} from "./pdf-view.ts";
import { CodeView } from "./Reader.tsx";
import { findScope } from "./reader-find.ts";
import { FIND_NAME, useReaderTools, type ReaderTools } from "./ReaderFind.tsx";
import { COMPARE_WORDS, ReaderCompare } from "./ReaderCompare.tsx";
import type { Handed } from "./reader-steps.ts";
import { tableOf, type Table } from "./table.ts";
import { namedOpening, TableView } from "./TableView.tsx";
import { artifactWhere, useReadPlace } from "./useReadPlace.ts";
import {
  keepCells,
  keepPlayed,
  keepZoom,
  keptCells,
  keptPlayed,
  keptZoom,
  type ShownAs,
} from "./read-places.ts";

import { useReadingView, WideButton, type ReadingFile } from "./reading-view.tsx";
import type { ArtifactRequest } from "./artifact-request.ts";
export { artifactBelongs, type ArtifactRequest } from "./artifact-request.ts";

/** The pane's scroll, as the reading place keeps it (`useReadPlace.ts`). */
export const paneScroller = (body: HTMLElement) => body.closest<HTMLElement>(".work-sections");

/** The pane scrolled back to where the file was read, and focus on its text. */
export function readBack(body: HTMLElement | null, top: number) {
  const scroller = body && paneScroller(body);
  if (scroller) scroller.scrollTop = top;
  body?.focus({ preventScroll: true });
}

/** Where an opened file is: what the pane shows for it. */
export type ArtifactPhase =
  | { status: "loading" }
  /** `gone`: its content is no longer kept, so there is nothing to try again (#3864). */
  | { status: "failed"; message: string; gone?: true }
  | { status: "unsupported" }
  | { status: "not-handed-over" }
  /** `url` is null when the address carries a sign-in: then it is never a link. */
  | { status: "elsewhere"; url: string | null; host: string }
  | { status: "too-large"; size: number | null }
  | {
      status: "content";
      mimeType: string | null;
      data: Uint8Array;
      body: ArtifactBody;
      /** The whole text, for a body that shows text (what Copy gives); null otherwise. */
      text: string | null;
      encoding?: string;
      /** The part of the text the pane draws, and what it leaves out; null with no text. */
      preview: Preview | null;
      /**
       * Markdown nested deeper than `MAX_MARKDOWN_NESTING`, or JSON deeper than `MAX_JSON_NESTING`:
       * shown as its source, never rendered or laid out.
       */
      sourceOnly: boolean;
      /** A table file's rows, even when an empty file shows as code. */
      table: Table | null;
      /** JSON laid out from the preview's text, cut at the same bounds; null for any other body. */
      layout: Preview | null;
      /** A Word document's tree, once read (F-650). */
      docx?: DocxDocument;
      /** A spreadsheet's workbook, once read (F-651). */
      xlsx?: Workbook;
      /** A presentation's deck, once read (F-652). */
      pptx?: Deck;
      /** A Markdown file's Preview, parsed off the page's thread; null: it couldn't be (#1632). */
      markdown?: MarkdownRoot | null;
      /** Why a file with no preview has none, when it isn't just its kind. */
      why?: string;
    };

/** What the pane shows before anything is read: some files are known not to open. */
export function firstPhase(file: ChatFile): ArtifactPhase {
  if (file.artifactId === null) return { status: "not-handed-over" };
  if (isTooLargeToSave(file.sizeBytes)) return { status: "too-large", size: file.sizeBytes };
  return { status: "loading" };
}

/**
 * `firstPhase`, but a host that saves a file by its ids is asked for one too large to show too. It
 * finds the file then, so Save still works once the file's message is no longer loaded (#6565).
 */
const openingPhase = (bridge: ClawtrateBridge, file: ChatFile): ArtifactPhase => {
  const first = firstPhase(file);
  return first.status === "too-large" && bridge.saveHanded ? { status: "loading" } : first;
};

const TEXT_BODIES = new Set<ArtifactBody>(["markdown", "html", "code", "table", "json", "svg"]);

/** Bodies with a preview and, beside it, Source: the text as it came. */
const VIEWED_BODIES = new Set<ArtifactBody>(["markdown", "html", "table", "json", "svg"]);

/** Whether the pane offers Preview and Source for this content. */
export const hasViews = (content: Extract<ArtifactPhase, { status: "content" }>): boolean =>
  content.mimeType !== "application/vnd.clawtrate.page" &&
  VIEWED_BODIES.has(content.body) &&
  !content.sourceOnly &&
  content.markdown !== null;

// The reader may show an empty table as code, or recognise text only after reading its bytes.
export function comparisonOf(content: Extract<ArtifactPhase, { status: "content" }>) {
  if (content.table) return "table";
  return content.body === "markdown" || content.body === "code" ? "text" : null;
}

/** The phase a read's bytes give: the body they make, and their text when it is shown. */
export function contentPhase(
  file: Pick<ChatFile, "name" | "mimeType">,
  mimeType: string | null,
  data: Uint8Array,
): ArtifactPhase {
  const type = mimeType || file.mimeType;
  let body = bodyOf(file.name, type, data);
  const decoded = TEXT_BODIES.has(body)
    ? textOf(data, body === "table" || body === "code" ? "text" : undefined)
    : null;
  const text = decoded?.text ?? null;
  const preview = text === null ? null : previewOf(text);
  // Keep line endings inside quoted fields exact, without parsing past the preview limit.
  const table =
    body === "table" && preview
      ? tableOf(preview.cut ? preview.text : text!, delimiterOf(file.name, type, preview))
      : null;
  // An empty table has nothing to draw: its text shows.
  if (table?.rows.length === 0) body = "code";
  const json = body === "json" && preview ? formatJson(preview) : null;
  // JSON that doesn't parse shows as text, and nothing says it is broken.
  if (body === "json" && json === null) body = "code";
  return {
    status: "content",
    mimeType: type,
    data,
    body,
    text,
    ...(decoded?.encoding && { encoding: decoded.encoding }),
    preview,
    // Counted before anything is rendered: past the bound, the renderer never sees the text.
    sourceOnly:
      (body === "markdown" && preview !== null && nestingOf(preview.text) > MAX_MARKDOWN_NESTING) ||
      json?.status === "too-deep",
    table,
    layout: json?.status === "formatted" ? json.preview : null,
    // An Office file whose bytes are no zip, a PDF whose bytes don't start as one, or a damaged
    // picture of a previewed kind, says so in its own words instead of blaming its kind.
    ...(body === "none"
      ? unreadableWhy(file.name, type, kindOf(file.name, type), kindOf(file.name, null))
      : body === "code"
        ? sourceWhy(kindOf(file.name, type), preview)
        : {}),
  };
}

/**
 * How many rows the table file has, the heading one of them: none when it is empty, which
 * shows as its text. Null for any other file, and for one of which only the start was read.
 */
export function rowsOf(content: Extract<ArtifactPhase, { status: "content" }>): number | null {
  return content.preview?.cut === null ? (content.table?.totalRows ?? null) : null;
}

/** The sentence over a source that stands where its kind has a preview: a drawing or long JSON. */
function sourceWhy(kind: Kind, preview: Preview | null): { why?: string } {
  if (kind === "svg") return { why: ARTIFACT_WORDS.pictureNotDrawn };
  if (kind === "json" && preview?.cut) return { why: ARTIFACT_WORDS.jsonCut(preview.cut) };
  return {};
}

/** What shows once this device couldn't draw `now`: a drawing's own text, or why there is nothing. */
export function undrawnPhase(now: ArtifactPhase): ArtifactPhase {
  if (now.status !== "content") return now;
  if (now.body === "svg") return { ...now, body: "code", why: ARTIFACT_WORDS.pictureNotDrawn };
  return {
    ...now,
    body: "none",
    text: null,
    preview: null,
    sourceOnly: false,
    table: null,
    layout: null,
    ...(now.body === "picture" ? { why: ARTIFACT_WORDS.pictureNotDrawn } : {}),
    ...(now.body === "pdf" ? { why: ARTIFACT_WORDS.pdfNotShown } : {}),
  };
}

/**
 * The sentence an unreadable file gives when its kind ordinarily previews, by its kind or name;
 * none for a kind that never previews.
 */
function unreadableWhy(
  name: string,
  mimeType: string | null,
  kind: Kind,
  named: Kind,
): { why: string } | Record<string, never> {
  if (kind === "deck") return { why: PPTX_WORDS.unreadable };
  for (const candidate of [kind, named]) {
    if (candidate === "word") return { why: DOCX_WORDS.unreadable };
    if (candidate === "sheet") return { why: XLSX_WORDS.unreadable };
  }
  if (isPreviewedPicture(name, mimeType)) return { why: ARTIFACT_WORDS.pictureNotDrawn };
  if (kind === "pdf") return { why: ARTIFACT_WORDS.pdfNotShown };
  return {};
}

/**
 * Requests whose named place was used: each opens there once, never again when kept open. A reader
 * drawn again before its file was read hasn't used it (#4223).
 */
const placed = new WeakSet<ArtifactRequest>();

/**
 * An Office file's phase once read off the page's thread, as `readDocxPhase` says; null for a file
 * of another kind. A file opened from Files is read the same way (`WorkspaceKind.tsx`).
 */
export const readOffice = (
  phase: Extract<ArtifactPhase, { status: "content" }>,
  current: () => boolean,
): ReturnType<typeof readDocxPhase> | null =>
  phase.body === "docx"
    ? readDocxPhase(phase, readDocxOffThread, current)
    : phase.body === "xlsx"
      ? readXlsxPhase(phase, readXlsxOffThread, current)
      : phase.body === "pptx"
        ? readPptxPhase(phase, readPptxOffThread, current)
        : null;

/**
 * Read the file through the host, with the stamp of the gateway that drew its row: the host
 * refuses it once that gateway is gone, and drops an answer a reconnect or a switch crossed.
 */
export async function readArtifact(
  bridge: ClawtrateBridge,
  request: ArtifactRequest,
  current: () => boolean = () => true,
): Promise<ArtifactPhase | null> {
  const { file } = request;
  if (file.artifactId === null) return { status: "not-handed-over" };
  try {
    const stamp = await screenStamp(bridge, request.shown);
    if (!current()) return null;
    const read = await bridge.invoke({
      type: "readChatFile",
      key: request.taskKey,
      artifactId: file.artifactId,
      stamp,
    });
    // Only the engine's answer that the file isn't there makes it gone (#3880), and it is gone
    // for the preview that took this one's place too.
    if (read.status === "failed" && read.gone) markGone(file);
    if (read.status !== "content" && !current()) return null;
    switch (read.status) {
      case "too-large":
        return { status: "too-large", size: file.sizeBytes };
      case "unsupported":
        return { status: "unsupported" };
      case "elsewhere":
        return { status: "elsewhere", url: read.url, host: read.host };
      case "failed":
        return { status: "failed", message: read.message, ...(read.gone ? { gone: true } : {}) };
    }
    const data = await collectBytes(bridge, read.transfer, read.bytes, current);
    if (data === null || !current()) return null;
    if (!(data instanceof Uint8Array)) return { status: "failed", message: data.message };
    const phase = contentPhase(file, read.mimeType || null, data);
    if (phase.status !== "content") return phase;
    return (
      readOffice(phase, current) ??
      (phase.body === "markdown" && !phase.sourceOnly && phase.preview !== null
        ? readMarkdownPhase(phase, parseOffThread, current)
        : phase)
    );
  } catch (error) {
    if (!current()) return null;
    return { status: "failed", message: error instanceof Error ? error.message : String(error) };
  }
}

export function ArtifactReader({
  bridge,
  request,
  bot,
  sender,
  backLabel,
  onBack,
  onShowInChat,
  announce,
  headingRef,
  wide,
  onWide,
  steps,
  others,
  creature = null,
  stepper = null,
  alone = false,
}: {
  /** The bot's creature, for the reading view's title pill. */
  creature?: ReactNode;
  /** Where the file stands among the task's files, and the step: the reading view's menu and keys. */
  stepper?: { place: ReaderPlace; onStep: (step: Step) => void } | null;
  bridge: ClawtrateBridge;
  request: ArtifactRequest;
  /** The conversation's bot: who a question about the file goes to. */
  bot: string;
  /** Who sent the file, for its facts; null when that isn't known. */
  sender: string | null;
  backLabel: string;
  onBack: () => void;
  onShowInChat: (rowId: string) => void;
  announce: (text: string) => void;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  wide: boolean;
  /** `asked` when a question about the file was just sent from the reading view. */
  onWide: (wide: boolean, asked?: boolean) => void;
  steps?: ReactNode;
  /** The other files handed over in this task, to compare this one with (F-638). */
  others?: (kind: "table" | "text") => readonly Handed[];
  /**
   * Opened away from the conversation it was handed over in: nothing here goes to that chat, asks
   * about the file or gives it the whole window.
   */
  alone?: boolean;
}) {
  // While it is open, the docked pane is at its reading width (#1370).
  useReading();
  const { file } = request;
  const [phase, setPhase] = useState<ArtifactPhase>(() => openingPhase(bridge, file));
  const generation = useRef(0);
  const requestRef = useRef(request);
  const load = useCallback(() => {
    const request = requestRef.current;
    if (openingPhase(bridge, request.file).status !== "loading") return;
    generation.current += 1;
    const mine = generation.current;
    setPhase({ status: "loading" });
    void readArtifact(bridge, request, () => mine === generation.current).then((next) => {
      if (next && mine === generation.current) setPhase(next);
    });
  }, [bridge]);
  // The reader is keyed by its request: it reads once mounted, and nothing after it leaves.
  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (live) load();
    });
    return () => {
      live = false;
      generation.current += 1;
    };
  }, [load]);

  const [actionNote, setActionNote] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // A preview that goes while it has focus (a file that fails after it was drawn): focus to Back,
  // or to the reader itself in the reading view, which has no head.
  useFocusAfterLoss(bodyRef, () => backOf(headingRef.current) ?? (wide ? rootRef.current : null));
  const content = phase.status === "content" ? phase : null;
  // A Markdown file's clean form for Copy, built off the page's thread once it is open.
  const copyForm = useCopyForm(content?.body === "markdown" ? content.text : null);
  // A PDF's zoom: Fit width until the person chooses another, and the scale it draws at.
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [scale, setScale] = useState(1);
  // Where the PDF's page field and zoom stand: in the head, or in the bar under the pages.
  const [pdfPlace, setPdfPlace] = useState<"head" | "row">("head");
  // Where the page indicator goes when the head has room for it (`PdfPages` puts it there).
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // The content's own digest, so a changed file of the same length doesn't take its place (F-634).
  const version = useMemo(() => (content ? contentDigest(content.data) : null), [content]);
  // A PDF reopens at the zoom it was read at, for the same content (F-634): set as its content
  // arrives, in the same render, so no page is drawn at another zoom first; and kept as it
  // changes. `zoomOf` is the content the zoom was set for, so another file's is never kept for it.
  const zoomWhere = useMemo(() => artifactWhere(request), [request]);
  const [zoomOf, setZoomOf] = useState<string | null>(null);
  const isPdf = content?.body === "pdf";
  if (isPdf && version !== null && zoomOf !== version) {
    const reopened = reopenedZoom(keptZoom(zoomWhere, version));
    setZoomOf(version);
    setZoom(reopened);
    // A share is the scale drawn, so the zoom says it from the first; Fit's waits for the width.
    if (reopened !== "fit") setScale(reopened);
  }
  useEffect(() => {
    if (!isPdf || version === null || zoomOf !== version) return;
    keepZoom(zoomWhere, version, { kind: "pdf", zoom });
  }, [isPdf, version, zoomWhere, zoomOf, zoom]);
  // The pane's picture opens at the view it was read at, for the same content, and keeps each.
  const picturePlace = useMemo((): PicturePlace | undefined => {
    if (version === null) return undefined;
    const kept = keptZoom(zoomWhere, version);
    return {
      initial: kept?.kind === "picture" ? reopenedView(kept.view) : null,
      onView: (view) => keepZoom(zoomWhere, version, { kind: "picture", view }),
    };
  }, [version, zoomWhere]);
  // A recording or video opens where it was paused or closed, for the same content.
  const mediaPlace = useMemo((): MediaPlace | undefined => {
    if (version === null) return undefined;
    return {
      at: keptPlayed(zoomWhere, version),
      onPlayed: (seconds) => keepPlayed(zoomWhere, version, seconds),
    };
  }, [version, zoomWhere]);
  // The place an answer named (#3880), for this opening only: the table or the pages drawn first
  // take it, and a table drawn again, or the file opened again, is where the person left it.
  const [openAt] = useState(() => (request.at && !placed.has(request) ? request.at : null));
  // A PDF takes it once its pages are there, any other file once it is read.
  const readWhole = content !== null && !isPdf;
  useEffect(() => {
    if (request.at && readWhole) placed.add(request);
  }, [request, readWhole]);
  const pending = useRef(openAt);
  const [noPage, setNoPage] = useState(false);
  // Where it was read last in this session, and in which view (F-634).
  const [view, setView] = useReadPlace<"preview" | "source">(
    artifactWhere(request),
    "preview",
    null,
    version,
    bodyRef,
  );
  // "Compare with…" (F-638): the comparison takes the body's place while it shows; the file's own
  // body stays drawn underneath, hidden, and the pane goes back to where it was read on Close.
  const [comparing, setComparing] = useState(false);
  const compareRef = useRef<HTMLDivElement>(null);
  const visibleBody = comparing ? compareRef : bodyRef;
  const readAt = useRef<number | null>(null);
  const kind = content?.preview && comparisonOf(content);
  const choices = kind && others ? others(kind) : [];
  const startCompare = () => {
    const body = bodyRef.current;
    const scroller = body && paneScroller(body);
    if (!comparing) readAt.current = scroller?.scrollTop ?? null;
    setComparing(false);
    queueMicrotask(() => setComparing(true));
  };
  const closeCompare = () => setComparing(false);
  useLayoutEffect(() => {
    if (comparing || readAt.current === null) return;
    readBack(bodyRef.current, readAt.current);
    readAt.current = null;
  }, [comparing]);
  // Find can search a line comparison, but not a page of changed rows.
  const tools = useReaderTools({
    scope: comparing && kind === "table" ? null : findScope(content, view, file.name),
    pdf: content?.body === "pdf",
    view,
    drawn: content,
    bodyRef: visibleBody,
    headingRef,
  });
  // The reading view: the conversation's own composer floats over the file and asks about it.
  const { taskKey, openedOn } = request;
  const place = useMemo(
    () => ({ gatewayId: openedOn.gatewayId, taskKey }),
    [openedOn.gatewayId, taskKey],
  );
  const asked = useMemo(
    (): ReadingFile | null =>
      content && {
        key: `${file.messageId ?? ""}:${file.artifactId ?? ""}:${file.name}`,
        name: file.name,
        type: file.mimeType ?? "application/octet-stream",
        data: content.data,
      },
    [content, file],
  );
  const whole = useReadingView({
    bridge,
    wide,
    onWide,
    rootRef,
    bodyRef: visibleBody,
    place,
    file: asked,
    paged: isPdf,
  });
  const pdfOpen = tools.pdf?.open ?? null;
  const pdfField = tools.pdf?.fieldRef ?? null;
  const pdfClose = tools.pdf?.onClose ?? null;
  const pdfZoom = useMemo<PdfZoom>(
    () => ({
      zoom,
      onZoom: setZoom,
      onScale: setScale,
      slot,
      place:
        version !== null
          ? {
              where: artifactWhere(request),
              version,
              start: {
                page: () => {
                  const at = pending.current;
                  return at && "page" in at ? at.page : null;
                },
                took: () => {
                  pending.current = null;
                  placed.add(request);
                },
                none: () => setNoPage(true),
              },
            }
          : null,
      find:
        pdfOpen !== null && pdfField && pdfClose
          ? { open: pdfOpen, fieldRef: pdfField, onClose: pdfClose }
          : null,
      reading: whole.pages,
      onPage: whole.onPage,
      onPlace: setPdfPlace,
    }),
    [zoom, slot, version, request, pdfOpen, pdfField, pdfClose, whole.pages, whole.onPage],
  );
  // A selection here is quoted in the message field of the task the file belongs to.
  // Asking keeps the person with the file (#3864): in the whole window the conversation's own
  // composer floats over the file, and the passage waits in it there.
  const asking = useAskAboutThis({ bridge, bodyRef, title: file.name, place, announce });
  const { action: ask, ask: askQuote } = alone ? { action: null, ask: null } : asking;

  const { copied, copy: copyNow } = useCopied();
  const copy = async () => {
    if (content?.text == null) return;
    // A Markdown file in Preview: its clean form beside its text, so a paste keeps its form, when
    // it is ready; the press never waits for it. Not while a comparison shows in its place.
    const html =
      content.body === "markdown" && hasViews(content) && view === "preview" && !comparing
        ? copyForm(content.text)
        : null;
    const result = await copyNow(content.text, html);
    if (result === "copied") {
      setActionNote(null);
      announce(`Copied ${file.name}`);
    } else {
      const body = bodyRef.current?.querySelector(".code-view, .reader-preview");
      if (body) selectContents(body);
      // Formatted JSON can be cut even when its source fits. Check the view selected now.
      const selected = body?.closest("[data-laid-out]") ? content.layout : content.preview;
      const said = !body
        ? "Couldn't copy."
        : selected?.cut
          ? "Couldn't copy. Only the preview is selected. Save to get the whole file."
          : "Couldn't copy. The text is selected.";
      setActionNote(said);
      announce(said);
    }
  };
  // A file too large to read here is saved by the host from its ids, where the host can.
  const savesByIds =
    phase.status === "too-large" && file.artifactId !== null && bridge.saveHanded !== undefined;
  const download = async () => {
    const fileId = file.artifactId;
    let result: DownloadOutcome | null;
    if (content) result = await downloadBytes(bridge, file.name, content.data);
    else if (savesByIds && fileId !== null) {
      try {
        const stamp = await screenStamp(bridge, request.shown);
        result = await saveHandedFile(bridge, {
          taskId: request.taskKey,
          fileId,
          name: file.name,
          stamp,
        });
      } catch (error) {
        const announcement = `Couldn't save ${file.name}.`;
        result = {
          ok: false,
          announcement,
          detail: error instanceof Error ? error.message : String(error),
        };
      }
    } else return;
    if (!result) return;
    setActionNote(
      result.ok
        ? null
        : `${result.announcement} ${"detail" in result ? (result.detail ?? "") : ""}`,
    );
    announce(result.announcement);
  };

  // A table's selected cells are quoted the same way (`AskCells`).
  const cells = useMemo(
    () => (askQuote ? { title: file.name, ask: askQuote } : null),
    [askQuote, file.name],
  );
  // And kept with the file's place as they change, for this content (#3864): the file opens again,
  // or in the whole window, with the same cells selected, each sheet its own. Read as a table is
  // drawn, so a table drawn again (Source, then Preview, or another sheet and back) finds them.
  // Opened at a row an answer named (#3880), the first table drawn takes it instead.
  // The order and filter of each table outlive one drawing of it too, but not the file's closing.
  const [shownAs] = useState(() => new Map<string | null, ShownAs>());
  const keptRange = useMemo(
    () =>
      version === null
        ? null
        : {
            shownAs: (sheet: string | null) => shownAs.get(sheet) ?? null,
            showAs: (sheet: string | null, now: ShownAs) => void shownAs.set(sheet, now),
            kept: (sheet: string | null) => keptCells(zoomWhere, version, sheet),
            keep: (sheet: string | null, kept: Parameters<typeof keepCells>[3]) =>
              keepCells(zoomWhere, version, sheet, kept),
            at: (sheet: string | null) => {
              const at = pending.current;
              return sheet === null && at && "row" in at ? at.row : null;
            },
            took: () => {
              pending.current = null;
            },
          },
    [version, zoomWhere, shownAs],
  );
  // A row or a page the file doesn't have, said plainly; a row past the part of a table shown may
  // be in the file, and the reader already says only part is shown.
  const table = content?.body === "table" ? content.table : null;
  const rowCount = content && rowsOf(content);
  const noRow = openAt !== null && "row" in openAt && rowCount !== null && openAt.row > rowCount;
  // A row the table shows is in the table's view; one it doesn't leaves the view as it was.
  const rowShown =
    openAt !== null &&
    "row" in openAt &&
    table !== null &&
    namedOpening(openAt.row, table.rows.length - 1, table.columns) !== null;
  useLayoutEffect(() => {
    if (rowShown) setView("preview");
  }, [rowShown, setView]);
  const placeNote =
    openAt !== null && (noRow || (noPage && "page" in openAt))
      ? CITED_WORDS.noPlace(file.name, openAt)
      : null;
  const saidPlace = useRef<string | null>(null);
  useEffect(() => {
    if (!placeNote || saidPlace.current === placeNote) return;
    saidPlace.current = placeNote;
    announce(placeNote);
  }, [placeNote, announce]);
  return (
    <AskCells.Provider value={cells}>
      <KeptRange.Provider value={keptRange}>
        <div
          ref={rootRef}
          className="reader artifact-reader"
          tabIndex={wide ? -1 : undefined}
          data-testid="artifact-reader"
          data-state={phase.status}
          data-body={content?.body}
          data-zoom={content?.body === "pdf" ? zoomWords(zoom, scale) : undefined}
          onKeyDown={(event) => {
            // A PDF's zoom keys, from anywhere in the reader: ⌘ or Ctrl with +, - and 0.
            const key = content?.body === "pdf" ? zoomKey(event) : null;
            if (key) {
              event.preventDefault();
              setZoom((now) => zoomAfter(now, scale, key));
              return;
            }
            if (tools.onKeyDown(event)) return;
            // Select-all takes the file's text, never the words around it (rule 7): in the reading
            // view, and in a PDF beside the chat.
            if (
              (wide || content?.body === "pdf") &&
              selectAllKey(event) &&
              !editable(event.target)
            ) {
              event.preventDefault();
              selectPageText(visibleBody.current);
              return;
            }
            // The reading view's own keys: the previous and next file.
            if (wide) {
              const step = stepKey(event);
              const off =
                step &&
                stepper &&
                (step === "previous" ? stepper.place.previous : stepper.place.next) === null;
              if (step && stepper && !off) {
                event.preventDefault();
                stepper.onStep(step);
                return;
              }
            }
            whole.onEscape(event);
          }}
        >
          <ArtifactView
            file={file}
            bot={bot}
            sender={sender}
            sentAt={request.sentAt}
            phase={phase}
            view={view}
            onView={setView}
            wide={wide}
            backLabel={backLabel}
            actionNote={actionNote}
            placeNote={placeNote}
            headingRef={headingRef}
            bodyRef={bodyRef}
            onBack={onBack}
            onWide={onWide}
            onDownload={() => void download()}
            savesByIds={savesByIds}
            onCopy={() => void copy()}
            copied={copied}
            onRetry={load}
            pdfZoom={pdfZoom}
            {...(picturePlace ? { picturePlace } : {})}
            {...(mediaPlace ? { mediaPlace } : {})}
            pdfScale={scale}
            pdfPlace={pdfPlace}
            onPdfSlot={setSlot}
            onShowInChat={() =>
              onShowInChat(currentRow(request.taskKey, request.file, request.rowId))
            }
            alone={alone}
            tools={tools}
            steps={steps}
            reading={wide ? { creature, steps: stepper, onClose: () => onWide(false) } : null}
            composerSlot={whole.composerSlot}
            {...(choices.length ? { onCompare: startCompare } : {})}
            compare={
              comparing && content?.preview ? (
                <ReaderCompare
                  bridge={bridge}
                  request={request}
                  content={content}
                  others={choices}
                  rootRef={compareRef}
                  onClose={closeCompare}
                />
              ) : null
            }
            onCannotDraw={() => setPhase(undrawnPhase)}
          />
          {ask}
        </div>
      </KeptRange.Provider>
    </AskCells.Provider>
  );
}

/** The pane's view of a handed-over file in one phase: drawn from its props alone. */
export function ArtifactView({
  reading = null,
  composerSlot,
  file,
  bot,
  sender,
  sentAt,
  phase,
  view,
  onView,
  wide,
  backLabel,
  actionNote,
  placeNote = null,
  headingRef,
  bodyRef,
  onBack,
  onWide,
  onDownload,
  savesByIds = false,
  onCopy,
  copied = false,
  onRetry,
  onShowInChat,
  onCannotDraw,
  pdfZoom,
  picturePlace,
  mediaPlace,
  pdfScale = 1,
  pdfPlace = "head",
  onPdfSlot,
  tools,
  steps,
  onCompare,
  compare = null,
  alone = false,
}: {
  /** The reading view (the file in the whole window): its bar replaces the head. */
  reading?: {
    creature: ReactNode;
    steps: { place: ReaderPlace; onStep: (step: Step) => void } | null;
    onClose: () => void;
  } | null;
  /** Where the conversation's composer floats in the reading view. */
  composerSlot?: (node: HTMLElement | null) => void;
  file: ChatFile;
  bot: string;
  sender: string | null;
  sentAt: number | null;
  phase: ArtifactPhase;
  view: "preview" | "source";
  onView: (view: "preview" | "source") => void;
  wide: boolean;
  backLabel: string;
  actionNote: string | null;
  /** The row or page an answer named that the file doesn't have (#3880). */
  placeNote?: string | null;
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  bodyRef?: React.RefObject<HTMLDivElement | null>;
  onBack: () => void;
  onWide: (wide: boolean) => void;
  onDownload: () => void;
  /** A file too large to read here that the host saves by its ids: Save shows without content. */
  savesByIds?: boolean;
  onCopy: () => void;
  /** Copy has just copied: its check shows. */
  copied?: boolean;
  onRetry: () => void;
  onShowInChat: () => void;
  onCannotDraw: () => void;
  /** A PDF's zoom, which the head's zoom group shows and sets. */
  pdfZoom?: PdfZoom;
  /** Where the pane's picture was read last, to open at again (F-634). */
  picturePlace?: PicturePlace;
  /** Where a recording or video was paused or closed, to open at again (F-634). */
  mediaPlace?: MediaPlace;
  /** The scale a PDF draws at now. */
  pdfScale?: number;
  /** Where the PDF's page field and zoom stand: the head holds them only when they stand there. */
  pdfPlace?: "head" | "row";
  /** The head's place for a PDF's page indicator. */
  onPdfSlot?: (slot: HTMLElement | null) => void;
  /** Find and Wrap lines, where the file open has text to find (`ReaderFind.tsx`). */
  tools?: ReaderTools;
  steps?: ReactNode;
  /** Opens "Compare with…", where the file open can be compared (F-638). */
  onCompare?: () => void;
  /** The comparison, in the body's place while it shows. */
  compare?: ReactNode;
  /** Away from its conversation (`ArtifactReader`): no way to that chat or the whole window. */
  alone?: boolean;
}) {
  const name = file.name;
  const factsId = `artifact-facts-${useId()}`;
  /** The file's name in the head, which names its preview: "<name>, region". */
  const nameId = `artifact-name-${useId()}`;
  const content = phase.status === "content" ? phase : null;
  const { headRef, headWidth } = useHeadWidth();
  const pdf = content?.body === "pdf" && pdfZoom ? pdfZoom : null;
  // In a narrow viewer a PDF's page field and zoom stand in the bar under its pages, where they
  // act: the head holds neither, and neither is folded into More.
  const pdfControls = headPdfControls(pdfPlace);
  // A deck's slide field takes the PDF's page field's place in the head, and folds as it does.
  const paged =
    (pdf && pdfControls.includes("page")) ||
    (!pdf && pdfZoom && (content?.pptx?.slides.length ?? 0) > 1);
  const headActions: HeadItem[] = [];
  if (paged && onPdfSlot) headActions.push(headItems.page(onPdfSlot));
  if (tools?.outline)
    headActions.push({
      id: "outline",
      width: 36,
      node: tools.outline,
      entries: [{ kind: "item", label: "Outline", onSelect: tools.startOutline }],
    });
  if (tools?.find) headActions.push(headItems.find(tools));
  if (onCompare)
    headActions.push({
      id: "compare",
      width: 36,
      node: (
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label={COMPARE_WORDS.actionLabel(name)}
          title={COMPARE_WORDS.action}
          onClick={onCompare}
          data-testid="reader-compare"
        >
          <CompareIcon />
        </button>
      ),
      entries: [{ kind: "item", label: COMPARE_WORDS.action, onSelect: onCompare }],
    });
  if (content || savesByIds) headActions.push(headItems.save(name, onDownload));
  if (content?.text)
    headActions.push({
      id: "copy",
      width: 36,
      node: (
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label={`Copy the text of ${name}`}
          title="Copy"
          onClick={onCopy}
        >
          <CopyFace copied={copied}>
            <CopyIcon />
          </CopyFace>
        </button>
      ),
      entries: [{ kind: "item", label: "Copy text", onSelect: onCopy }],
    });
  if (pdf && pdfControls.includes("zoom")) headActions.push(headItems.zoom(pdf, pdfScale));
  const downloadButton = (content || savesByIds) && <SaveButton name={name} onSave={onDownload} />;
  const top = reading ? (
    <ReadingBar
      creature={reading.creature}
      bot={bot}
      title={name}
      pill={{
        facts: factRows(factsOf(file, phase), sentAt, undefined, sender),
        onShowInChat,
        steps: reading.steps,
      }}
      slot={(pdf || paged) && onPdfSlot ? onPdfSlot : null}
      find={tools?.find ?? null}
      zoom={pdf ? <ZoomGroup zoom={pdf} scale={pdfScale} /> : null}
      download={downloadButton}
      onClose={reading.onClose}
    />
  ) : null;
  return (
    <>
      {top}
      {!reading && (
        <>
          <div className="files-head" ref={headRef}>
            <button
              type="button"
              className="icon-button"
              data-variant="quiet"
              aria-label={backLabel}
              // An exchange's file takes no key of its own back: only a Mac's ⌘[ steps back there.
              title={alone && !isMac() ? backLabel : `${backLabel} (${shortcutKeys("⌘[")})`}
              onClick={onBack}
            >
              <BackIcon />
            </button>
            <h3 id={nameId} tabIndex={-1} ref={headingRef} title={name}>
              {name}
            </h3>
            <InfoTip id={factsId} about={name} describes={false} />
            <HeadActions actions={headActions} width={headWidth} />
            {/* A file with nothing to show has only its facts: the whole window adds nothing. */}
            {!alone &&
              (phase.status === "loading" ||
                (phase.status === "failed" && !phase.gone) ||
                (content && content.body !== "none")) && <WideButton wide={wide} onWide={onWide} />}
          </div>
          {/* Its facts, one press away: what it is, its size, who sent it and when. */}
          <InfoCard id={factsId} block>
            <ArtifactFacts file={factsOf(file, phase)} sentAt={sentAt} sender={sender} />
          </InfoCard>
          {!alone && (
            <div className="reader-source-row">
              <p className="reader-source">
                <button type="button" className="button" data-size="sm" onClick={onShowInChat}>
                  Show in chat
                </button>
              </p>
              {steps}
            </div>
          )}
        </>
      )}
      {actionNote && (
        <p className="files-alert" role="status">
          {actionNote}
        </p>
      )}
      {content && hasViews(content) && compare === null && (
        <div className="seg reader-views" role="tablist" aria-label="View">
          {(["preview", "source"] as const).map((each) => (
            <button
              key={each}
              type="button"
              role="tab"
              aria-selected={view === each}
              tabIndex={view === each ? 0 : -1}
              data-view={each}
              onClick={() => onView(each)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                event.preventDefault();
                const next = each === "preview" ? "source" : "preview";
                onView(next);
                (
                  event.currentTarget.parentElement?.querySelector(
                    `[data-view="${next}"]`,
                  ) as HTMLElement | null
                )?.focus();
              }}
            >
              {each === "preview" ? "Preview" : "Source"}
            </button>
          ))}
        </div>
      )}
      {tools?.bar}
      {placeNote && (
        // Said aloud by the reader as the file opens; here it stays in sight, over the file.
        <p className="reader-why artifact-cut" data-testid="cited-no-place">
          {placeNote}
        </p>
      )}
      <ArtifactState
        file={file}
        sentAt={sentAt}
        phase={phase}
        onRetry={onRetry}
        onDownload={onDownload}
        savesByIds={savesByIds}
      />
      {content && content.body !== "none" && (
        <div
          className="reader-body"
          ref={bodyRef}
          hidden={compare !== null}
          tabIndex={0}
          role="region"
          // Named by the file's name in the head; the reading view draws no head, so its own.
          {...(reading ? { "aria-label": name } : { "aria-labelledby": nameId })}
        >
          <ArtifactBodyView
            phase={content}
            name={name}
            view={view}
            wrap={tools?.wrap ?? false}
            onCannotDraw={onCannotDraw}
            {...(pdfZoom ? { pdfZoom } : {})}
            {...(picturePlace ? { picturePlace } : {})}
            {...(mediaPlace ? { mediaPlace } : {})}
          />
        </div>
      )}
      {compare}
      {/* The conversation's own composer floats here, over the view (rule 6). */}
      {reading && <div className="reading-composer" ref={composerSlot} />}
    </>
  );
}

/** The line or block for every phase that has no body to show. */
function ArtifactState({
  file,
  sentAt,
  phase,
  onRetry,
  onDownload,
  savesByIds,
}: {
  file: ChatFile;
  sentAt: number | null;
  phase: ArtifactPhase;
  onRetry: () => void;
  onDownload: () => void;
  /** The host saves a file too large to read here by its ids: its line says to save it. */
  savesByIds: boolean;
}) {
  const name = file.name;
  const facts = <ArtifactFacts file={factsOf(file, phase)} sentAt={sentAt} />;
  switch (phase.status) {
    case "loading":
      return (
        <p className="files-loading artifact-loading" aria-busy="true" role="status">
          {ARTIFACT_WORDS.loading(name)}
        </p>
      );
    case "failed":
      return (
        <div className="files-alert" role="alert" data-testid="artifact-failed">
          <span>
            {ARTIFACT_WORDS.failed(name)} {phase.message}
          </span>
          {!phase.gone && (
            <button type="button" className="button" onClick={onRetry}>
              Try again
            </button>
          )}
        </div>
      );
    case "unsupported":
    case "not-handed-over":
    case "too-large":
      return (
        <div className="reader-cannot" data-testid="artifact-cannot">
          {facts}
          <p className="reader-why">
            {phase.status === "unsupported"
              ? ARTIFACT_WORDS.unsupported
              : phase.status === "not-handed-over"
                ? ARTIFACT_WORDS.notHandedOver
                : ARTIFACT_WORDS.tooLarge(name, phase.size, savesByIds)}
          </p>
        </div>
      );
    case "elsewhere":
      return (
        <div className="reader-cannot" data-testid="artifact-cannot">
          <ArtifactFacts file={file} sentAt={sentAt} from={phase.host} />
          {phase.url === null ? (
            // A sign-in in the address: its host as text, never a link.
            <p className="reader-why">{ARTIFACT_WORDS.elsewhereNoLink(phase.host)}</p>
          ) : (
            <>
              <p className="reader-why">{ARTIFACT_WORDS.elsewhere(phase.host)}</p>
              {/* The person chooses: the system browser opens it. Its title names the host only. */}
              <p className="reader-why">
                <a
                  className="button"
                  data-variant="default"
                  href={phase.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  title={`Opens ${phase.host} in your browser`}
                >
                  Open in your browser
                </a>
              </p>
            </>
          )}
        </div>
      );
    case "content":
      if (phase.body !== "none") return null;
      return (
        <div className="reader-cannot" data-testid="artifact-cannot">
          {facts}
          <p className="reader-why">{phase.why ?? ARTIFACT_WORDS.noPreview}</p>
          <p className="reader-why">
            <button type="button" className="button" data-variant="default" onClick={onDownload}>
              Save
            </button>
          </p>
        </div>
      );
  }
}

/**
 * The file as its facts name it: once its bytes are read, with the type they came as, so the
 * facts' Type says what the body was drawn from (the message's type until then).
 */
export const factsOf = (file: ChatFile, phase: ArtifactPhase): ChatFile =>
  phase.status === "content" && phase.mimeType ? { ...file, mimeType: phase.mimeType } : file;

/** Name, Type, Size and Sent, as the facts block of Details draws them. */
/** A file's facts, label and value: what its "i" says, and the reading view's pill menu. */
function factRows(
  file: ChatFile,
  sentAt: number | null,
  from?: string,
  sender?: string | null,
): Array<[string, string]> {
  const rows: Array<[string, string]> = [
    ["Name", file.name],
    [
      "Type",
      from
        ? `${typeWords(file.name, file.mimeType)} · from ${from}`
        : typeWords(file.name, file.mimeType),
    ],
    ["Size", file.sizeBytes === null ? "Not reported" : formatSize(file.sizeBytes)],
  ];
  if (sender)
    rows.push(["Sent", sentAt === null ? `By ${sender}` : `By ${sender}, ${stampTime(sentAt)}`]);
  else if (sentAt !== null) rows.push(["Sent", stampTime(sentAt)]);
  return rows;
}

function ArtifactFacts({
  file,
  sentAt,
  from,
  sender,
}: {
  file: ChatFile;
  sentAt: number | null;
  from?: string;
  /** Who sent it, beside when: in the head's "i". */
  sender?: string | null;
}) {
  const rows = factRows(file, sentAt, from, sender);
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

/** One action of the reader's head: its width inline, and its items in "More" when it folds. */
export type HeadItem = { id: string; width: number; node: ReactNode; entries: MenuEntry[] };

/** Save, in the head and in the reading view's bar. */
export const SaveButton = ({ name, onSave }: { name: string; onSave: () => void }) => (
  <button
    type="button"
    className="icon-button"
    data-variant="quiet"
    aria-label={`Save ${name}`}
    title="Save"
    onClick={onSave}
  >
    <DownloadIcon />
  </button>
);

/** The head's actions a handed-over file and a PDF opened from the Library both have. */
export const headItems = {
  /** Where the viewer puts its page field, or a deck its slide field. */
  page: (slot: (node: HTMLElement | null) => void): HeadItem => ({
    id: "page",
    width: 96,
    node: <span className="pdf-where-slot" ref={slot} />,
    entries: [],
  }),
  find: (tools: ReaderTools): HeadItem => ({
    id: "find",
    width: 36,
    node: tools.find,
    entries: [{ kind: "item", label: FIND_NAME, onSelect: tools.start }],
  }),
  save: (name: string, onSave: () => void): HeadItem => ({
    id: "download",
    width: 36,
    node: <SaveButton name={name} onSave={onSave} />,
    entries: [{ kind: "item", label: "Save", onSelect: onSave }],
  }),
  zoom: (pdf: PdfZoom, scale: number): HeadItem => {
    const out = zoomOut(scale);
    const into = zoomIn(scale);
    return {
      id: "zoom",
      width: 124,
      node: <ZoomGroup zoom={pdf} scale={scale} />,
      entries: [
        {
          kind: "item",
          label: "Zoom out",
          disabled: out === null,
          onSelect: () => out !== null && pdf.onZoom(out),
        },
        { kind: "item", label: "Fit width", onSelect: () => pdf.onZoom("fit") },
        {
          kind: "item",
          label: "Zoom in",
          disabled: into === null,
          onSelect: () => into !== null && pdf.onZoom(into),
        },
      ],
    };
  },
};

/** The head's width, so its actions fold into More as room runs out (`head-fold.ts`). */
export function useHeadWidth() {
  const [headWidth, setHeadWidth] = useState<number | null>(null);
  const observed = useRef<ResizeObserver | null>(null);
  const headRef = useCallback((head: HTMLDivElement | null) => {
    observed.current?.disconnect();
    observed.current = null;
    if (!head) return;
    const observer = new ResizeObserver(([entry]) =>
      setHeadWidth(Math.round(entry?.contentRect.width ?? head.clientWidth)),
    );
    observer.observe(head);
    observed.current = observer;
  }, []);
  return { headRef, headWidth };
}

/**
 * The head's actions: those the room holds, in their order, and the rest in one "More" menu, by
 * the fold rule (`foldHead`): least used first, a PDF's page field and zoom last.
 */
export function HeadActions({ actions, width }: { actions: HeadItem[]; width: number | null }) {
  const [open, setOpen] = useState<HTMLButtonElement | null>(null);
  // The menu opens under the row below the head ("Show in chat" and the file stepper), covering
  // neither: its top, from the More button's.
  const [menuTop, setMenuTop] = useState<number | null>(null);
  const fold =
    width === null
      ? { shown: actions.map((each) => each.id), folded: [] as string[] }
      : foldHead(actions, width);
  const folded = actions.filter((each) => fold.folded.includes(each.id));
  const entries = folded.flatMap(({ id, entries }) =>
    entries.map((entry, part) => ({ id, part, entry })),
  );
  // Menu reuses its rows by position. Keep the action as other rows move in or out above it.
  const [item, setItem] = useState<{ id: string; part: number; index: number } | null>(null);
  const next = item
    ? entries.findIndex(({ id, part }) => id === item.id && part === item.part)
    : -1;
  if (open && entries.length === 0) setOpen(null);

  // When a resize removes the focused control, follow its action into the row or back to More.
  const leaving = useRef<{ group: HTMLElement; head: Element; id: string; part: number } | null>(
    null,
  );
  const follow = (action?: string) => (group: HTMLSpanElement | null) => {
    if (!group) return;
    return () => {
      const at = document.activeElement;
      const head = group.parentElement;
      if (!at || !head || !group.contains(at)) return;
      const id = action ?? item?.id ?? entries[0]?.id;
      if (id) leaving.current = { group, head, id, part: action ? 0 : (item?.part ?? 0) };
    };
  };
  useLayoutEffect(() => {
    const was = leaving.current;
    leaving.current = null;
    if (!was) return;
    if (was.group.isConnected) {
      // More is still there, but the chosen item now has its own button.
      if (open?.parentElement !== was.group || !item || next >= 0) return;
      if (!was.group.contains(document.activeElement)) return;
      setOpen(null);
    } else if (document.activeElement !== document.body) return;
    const inline = was.head.querySelectorAll<HTMLButtonElement>(
      `[data-head-action="${was.id}"] button`,
    );
    const button = inline[was.part];
    if (button && !button.disabled) button.focus();
    else was.head.querySelector<HTMLElement>(".reader-more > button")?.focus();
  });

  const choose = (entry: MenuEntry) =>
    entry.kind === "item"
      ? {
          ...entry,
          onSelect: () => {
            open?.focus();
            setOpen(null);
            entry.onSelect();
          },
        }
      : entry;
  return (
    <>
      {actions
        .filter((each) => fold.shown.includes(each.id))
        .map((each) => (
          <span
            key={each.id}
            data-head-action={each.id}
            style={{ display: "contents" }}
            ref={follow(each.id)}
          >
            {each.node}
          </span>
        ))}
      {entries.length > 0 && (
        <span
          className="reader-more"
          ref={follow()}
          onFocus={({ currentTarget, target }) => {
            const index = [...currentTarget.querySelectorAll('[role="menuitem"]')].indexOf(target);
            const row = entries[index];
            setItem(row ? { id: row.id, part: row.part, index } : null);
          }}
        >
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label="More actions"
            title="More"
            aria-haspopup="menu"
            aria-expanded={open !== null}
            data-testid="reader-more"
            onClick={(event) => {
              const from = event.currentTarget;
              const row = from
                .closest(".files-head")
                ?.parentElement?.querySelector(":scope > .reader-source-row");
              const start = from.parentElement!.getBoundingClientRect().top;
              // Once that row has scrolled away under the held head, under the button.
              const under = row ? row.getBoundingClientRect().bottom - start + 4 : null;
              setMenuTop(under !== null && under > from.offsetHeight ? under : null);
              setItem(null);
              setOpen((now) => (now ? null : from));
            }}
          >
            <MoreIcon />
          </button>
          {open && (
            <Menu
              label="More actions"
              className="reader-more-menu"
              {...(menuTop === null ? {} : { style: { top: menuTop } })}
              {...(next >= 0 && next !== item?.index ? { focusAt: next } : {})}
              entries={entries.map(({ entry }) => choose(entry))}
              trigger={open}
              onClose={(refocus) => {
                if (refocus) open.focus();
                setOpen(null);
              }}
            />
          )}
        </span>
      )}
    </>
  );
}

export function ArtifactBodyView({
  phase,
  name,
  view,
  wrap,
  onCannotDraw,
  pdfZoom,
  picturePlace,
  mediaPlace,
}: {
  phase: Extract<ArtifactPhase, { status: "content" }>;
  name: string;
  view: "preview" | "source";
  wrap: boolean;
  onCannotDraw: () => void;
  pdfZoom?: PdfZoom;
  /** Where the pane's picture was read last, to open at again (F-634). */
  picturePlace?: PicturePlace;
  /** Where a recording or video was paused or closed, to open at again (F-634). */
  mediaPlace?: MediaPlace;
}) {
  const { body, data, mimeType } = phase;
  // JSON's preview is its layout; every other text shows the preview of the text as it came.
  const laidOut = body === "json" && view === "preview" && phase.layout !== null;
  // Only the preview is drawn; the whole text stays for Copy and the bytes for Save.
  const text = (laidOut ? phase.layout?.text : phase.preview?.text) ?? null;
  const cut = (laidOut ? phase.layout?.cut : phase.preview?.cut) ?? null;
  const language =
    body === "markdown"
      ? "markdown"
      : body === "json"
        ? "json"
        : body === "svg"
          ? "xml"
          : body === "table"
            ? null
            : languageOf(name, mimeType);
  // The highlighter and its grammars load with the first file shown as code; plain until then.
  const [coloured, setColoured] = useState<{ text: string; lines: Line[] } | null>(null);
  // A table's and an SVG's preview draw no code: nothing to colour for them.
  const shownAsCode =
    text !== null && !((body === "table" || body === "svg") && view === "preview");
  useEffect(() => {
    if (!shownAsCode || text === null) return;
    let live = true;
    let cancel = () => {};
    void import("./highlight.ts").then(({ highlightLines }) => {
      if (!live) return;
      const coloured = { text, lines: highlightLines(text, language) };
      // Never under a live selection: it would lose the text it is in (`whenNotSelecting`). Drawn
      // at once when allowed, so no selection can be made between the check and the drawing.
      cancel = whenNotSelecting(() => flushSync(() => setColoured(coloured)));
    });
    return () => {
      live = false;
      cancel();
    };
  }, [shownAsCode, text, language]);
  const lines = coloured?.text === text ? coloured.lines : undefined;
  const url = useMemo(
    () =>
      body === "picture"
        ? // Drawn as the type its bytes are, which may not be the type it came as.
          bytesAddress(pictureTypeOf(data) ?? mimeType, data)
        : body === "audio" || body === "video"
          ? bytesAddress(playedType(body, mimeType, data), data)
          : body === "svg"
            ? bytesAddress("image/svg+xml", data)
            : null,
    [body, mimeType, data],
  );
  const note = cut && (
    <p className="reader-why artifact-cut" data-testid="artifact-cut">
      {ARTIFACT_WORDS.textCut(cut)}
    </p>
  );
  const encoding = phase.encoding && (
    <p className="reader-why artifact-cut">{ARTIFACT_WORDS.encoding(phase.encoding)}</p>
  );
  const source = (
    <>
      {encoding}
      {note}
      <CodeView text={text ?? ""} wrap={wrap} lines={lines} />
    </>
  );
  switch (body) {
    case "pdf":
      return (
        <PdfPages
          data={data}
          name={name}
          onFail={onCannotDraw}
          {...(pdfZoom ? { zoom: pdfZoom } : {})}
        />
      );
    case "markdown":
      return (
        <>
          {note}
          {phase.sourceOnly || phase.markdown === null ? (
            <>
              <p className="reader-why artifact-cut" data-testid="artifact-source-only">
                {phase.sourceOnly ? ARTIFACT_WORDS.markdownNesting : ARTIFACT_WORDS.markdownFailed}
              </p>
              <CodeView text={text ?? ""} wrap={wrap} lines={lines} />
            </>
          ) : view === "preview" ? (
            // Whatever the renderer throws ends here, with the source shown.
            <MarkdownBoundary source={<CodeView text={text ?? ""} wrap={wrap} lines={lines} />}>
              <div className="reader-preview">
                <Markdown text={text ?? ""} tree={phase.markdown} />
              </div>
            </MarkdownBoundary>
          ) : (
            <CodeView text={text ?? ""} wrap={wrap} lines={lines} />
          )}
        </>
      );
    case "html":
      // One live instance belongs to its conversation. In Files, expose the
      // original and its existing Show in chat action without starting over.
      if (mimeType === "application/vnd.clawtrate.page")
        return (
          <>
            <p className="reader-why">
              This page runs in the conversation. Choose Show in chat to use it.
            </p>
            {source}
          </>
        );
      return view === "preview" ? (
        // The whole page, not the cut preview: a page over what a frame draws isn't drawn.
        <ArtifactPage text={phase.text ?? ""} name={name} bytes={data.length} />
      ) : (
        source
      );
    case "json":
      return phase.sourceOnly ? (
        <>
          {note}
          <p className="reader-why artifact-cut" data-testid="artifact-source-only">
            {ARTIFACT_WORDS.jsonNesting}
          </p>
          <CodeView text={text ?? ""} wrap={wrap} lines={lines} />
        </>
      ) : laidOut ? (
        // Its rows are the layout's, not the file's lines: a quote from it names no lines.
        <div data-laid-out="">{source}</div>
      ) : (
        source
      );
    case "table":
      return view === "preview" && phase.table ? (
        <>
          {encoding}
          {ARTIFACT_WORDS.tableCut(phase.table, phase.preview?.cut ?? null) !== null && (
            <p className="reader-why artifact-cut" data-testid="artifact-cut">
              {ARTIFACT_WORDS.tableCut(phase.table, phase.preview?.cut ?? null)}
            </p>
          )}
          <TableView
            table={phase.table}
            name={name}
            text={phase.text}
            textKind={delimiterOf(name, phase.mimeType) === "\t" ? "TSV" : "CSV"}
            partial={phase.preview?.cut != null || phase.table.totalRows > phase.table.rows.length}
          />
        </>
      ) : (
        source
      );
    case "svg":
      // Drawn only as a picture from the bytes held here: its scripts never run and it loads nothing.
      return view === "preview" ? (
        <div className="reader-image reader-svg">
          <OpenablePicture url={url!} alt={name} onError={onCannotDraw} />
        </div>
      ) : (
        source
      );
    case "code":
      return (
        <>
          {phase.why !== undefined && (
            <p className="reader-why artifact-cut" data-testid="artifact-source-only">
              {phase.why}
            </p>
          )}
          {source}
        </>
      );
    case "picture":
      return (
        <div className="reader-image">
          <OpenablePicture
            url={url!}
            alt={name}
            name={name}
            onError={onCannotDraw}
            inPane
            {...(picturePlace ? { place: picturePlace } : {})}
          />
        </div>
      );
    case "pptx":
      return phase.pptx ? (
        <PptxBody
          // A deck of its own for each file read: its place and the slide it is on are that file's.
          key={pdfZoom?.place ? `${pdfZoom.place.where.fileKey}:${pdfZoom.place.version}` : name}
          deck={phase.pptx}
          name={name}
          slot={pdfZoom?.slot ?? null}
          place={pdfZoom?.place ?? null}
        />
      ) : null;
    case "xlsx":
      return phase.xlsx ? <XlsxBody workbook={phase.xlsx} name={name} /> : null;
    case "docx":
      return phase.docx ? <DocxBody doc={phase.docx} drawn={String(phase.data.length)} /> : null;
    case "audio":
    case "video":
      return (
        <MediaPlayer
          kind={body}
          url={url!}
          name={name}
          onError={onCannotDraw}
          {...(mediaPlace ? { place: mediaPlace } : {})}
        />
      );
    case "none":
      return null;
  }
}

/**
 * A page a bot handed over, drawn in its fence (`PageFrame`, docs/design/work-pane.md, "Drawing a
 * bot's HTML"), with the one line behind its "i" that its scripts are not run. A page over
 * `MAX_DRAWN_PAGE_BYTES` is not drawn: Source still shows it.
 */
export function ArtifactPage({ text, name, bytes }: { text: string; name: string; bytes: number }) {
  const tooLarge = bytes > MAX_DRAWN_PAGE_BYTES;
  // Whatever goes wrong in making it ready ends here, as a line: Source still shows it.
  const prepared = usePreparedPage(tooLarge ? null : text);
  if (tooLarge) return <p className="reader-why">{ARTIFACT_WORDS.pageTooLarge(name, bytes)}</p>;
  if (prepared?.status !== "ready")
    return (
      <p className="reader-why" data-testid="artifact-page-not-drawn">
        {prepared?.status === "too-much-work"
          ? ARTIFACT_WORDS.pageTooMuchWork
          : ARTIFACT_WORDS.noPreview}{" "}
        Source shows it as code.
      </p>
    );
  return (
    <div className="artifact-page" data-testid="artifact-page">
      <p className="artifact-page-about">
        <InfoTip id="artifact-page-scripts" about="this page" describes={false} />
      </p>
      <InfoCard id="artifact-page-scripts">{ARTIFACT_WORDS.html}</InfoCard>
      <div className="artifact-page-stage">
        <PageFrame srcdoc={prepared.srcdoc} title={`Page: ${name}`} />
      </div>
    </div>
  );
}

/** A handed-over Markdown file's preview: if the renderer throws, its source, inside the reader. */
export class MarkdownBoundary extends Component<
  { children: ReactNode; source: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <>
        <p className="reader-why artifact-cut" data-testid="artifact-source-only">
          {ARTIFACT_WORDS.markdownFailed}
        </p>
        {this.props.source}
      </>
    );
  }
}

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ChatFile } from "@clawtrate/core";
import { HandedNote, useHandedText } from "../HandedPreview.tsx";
import { CloseIcon, DownloadIcon, EditIcon, ExpandIcon, EyeIcon, RefreshIcon } from "../icons.tsx";
import { useLiveFrame } from "./live-frame.ts";
import { useOnScreen } from "./PageFrame.tsx";
import { forgetPageValues, keepPageValues, pageResult, pageValues } from "./page-values.ts";
import {
  addEdit,
  clearEdits,
  markEditsShown,
  PAGE_EDIT_WORDS,
  removeEdit,
  usePageEdits,
  type PagePart,
} from "./page-edits.ts";
import { PageEditsBar, PageMarks, type Box } from "./PageEdits.tsx";

/** What the frame reports while the host marks: the part under the pointer, the one pressed, and where pinned ones are. */
type MarkReport =
  | { hover: Box | null }
  | { pointed: PagePart & { box: Box } }
  | { pinned: Map<number, Box> };

const isBox = (value: unknown): value is Box =>
  Array.isArray(value) && value.length === 4 && value.every(Number.isFinite);
const KINDS = new Set(["heading", "figure", "row", "part"]);

type PageRuntime = { frame: string; worker: string };
let cachedRuntime: PageRuntime | null = null;
let runtimePromise: Promise<PageRuntime> | null = null;
/** The page runtime's chunk, loaded once; a load that failed is forgotten, so the next one tries again. */
function loadPageRuntime(): Promise<PageRuntime> {
  if (cachedRuntime) return Promise.resolve(cachedRuntime);
  return (runtimePromise ??= import("./page-runtime.ts").then(
    (mod) => {
      cachedRuntime = mod.pageRuntime;
      return cachedRuntime;
    },
    (error: unknown) => {
      runtimePromise = null;
      throw error;
    },
  ));
}

export const interactivePage = (file: ChatFile) =>
  file.mimeType === "application/vnd.clawtrate.page" && file.artifactId !== null;

// The iframe receives a constant, hash-checked shell. Never interpolate page
// bytes into srcdoc. Source goes through postMessage to its private worker. `result` names the
// result whose values the page starts with and keeps (page-values.ts); without it, it keeps none.
// While `marking`, the person's pointer and keys go to marking, not to the page (`onMark`).
export function PageSurface({
  source,
  title,
  result,
  marking = false,
  pins,
  onClose,
  onHeight,
  onMark,
}: {
  source: string;
  title: string;
  result?: string;
  marking?: boolean;
  pins?: readonly number[];
  onClose: () => void;
  onHeight: (height: number) => void;
  onMark?: (report: MarkReport) => void;
}) {
  const element = useRef<HTMLIFrameElement>(null);
  const [error, setError] = useState("");
  const [runtime, setRuntime] = useState<PageRuntime | null>(() => cachedRuntime);
  // Each Try again: a runtime that didn't load is loaded again.
  const [attempt, setAttempt] = useState(0);
  const close = useEffectEvent(onClose);
  // The result's values live as long as this frame: removed, it takes them along, and the page
  // met again starts over (page-values.ts).
  useEffect(
    () => () => {
      if (result !== undefined) forgetPageValues(result);
    },
    [result],
  );
  const mark = useEffectEvent((report: MarkReport) => onMark?.(report));
  const marks = useRef({ marking, pins: pins ?? [] });
  marks.current = { marking, pins: pins ?? [] };
  const pinKey = (pins ?? []).join(",");
  // Marking and the pinned parts go to the frame as they change, and again whenever it opens.
  useEffect(() => {
    element.current?.contentWindow?.postMessage(
      { openPage: true, mark: marking, pins: [...marks.current.pins] },
      "*",
    );
  }, [marking, pinKey]);
  useEffect(() => {
    if (runtime !== null) return;
    let alive = true;
    void loadPageRuntime().then(
      (loaded) => {
        if (alive) setRuntime(loaded);
      },
      () => {
        if (alive) setError("The page didn’t start.");
      },
    );
    return () => {
      alive = false;
    };
  }, [runtime, attempt]);
  useLayoutEffect(() => {
    const frame = element.current;
    if (!frame || !runtime) return;
    let started = false;
    const root = document.documentElement;
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    function open() {
      const styles = getComputedStyle(root);
      const color = (name: string) => styles.getPropertyValue(name).trim();
      frame?.contentWindow?.postMessage(
        {
          openPage: true,
          ...(started
            ? {}
            : {
                source,
                runtime: runtime!.worker,
                kept: result === undefined ? [] : pageValues(result),
              }),
          dark: styles.colorScheme === "dark",
          theme: {
            "--background": color("--bg"),
            "--foreground": color("--text"),
            "--muted-foreground": color("--text-muted"),
            "--primary": color("--accent"),
          },
        },
        "*",
      );
      started = true;
      frame?.contentWindow?.postMessage(
        { openPage: true, mark: marks.current.marking, pins: [...marks.current.pins] },
        "*",
      );
    }
    const timeout = setTimeout(() => {
      onHeight(96);
      setError("The page didn’t start.");
    }, 10000);
    function receive(event: MessageEvent) {
      const data = event.data;
      if (!frame?.contentWindow || event.source !== frame.contentWindow || !data?.clawtratePage)
        return;
      if (data.listening) {
        started = false;
        open();
        return;
      }
      if (data.escape) {
        close();
        return;
      }
      if ("kept" in data) {
        if (result !== undefined) keepPageValues(result, data.kept);
        return;
      }
      if ("hover" in data) {
        mark({ hover: isBox(data.hover) ? data.hover : null });
        return;
      }
      if (data.pointed) {
        const { id, kind, label, box } = data.pointed;
        if (Number.isSafeInteger(id) && KINDS.has(kind) && typeof label === "string" && isBox(box))
          mark({ pointed: { id, kind, label, box } });
        return;
      }
      if (Array.isArray(data.pinned)) {
        const pinned = new Map<number, Box>();
        for (const entry of data.pinned.slice(0, 50))
          if (Array.isArray(entry) && Number.isSafeInteger(entry[0]) && isBox(entry.slice(1)))
            pinned.set(entry[0], entry.slice(1) as Box);
        mark({ pinned });
        return;
      }
      if (data.error) {
        clearTimeout(timeout);
        onHeight(96);
        setError("This page stopped working.");
      } else if (Number.isFinite(data.height)) {
        clearTimeout(timeout);
        onHeight(Math.min(16000, Math.max(80, Math.ceil(data.height))));
      }
    }
    const theme = new MutationObserver(() => {
      if (started) open();
    });
    theme.observe(root, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    const update = () => {
      if (started) open();
    };
    scheme.addEventListener("change", update);
    window.addEventListener("message", receive);
    return () => {
      clearTimeout(timeout);
      theme.disconnect();
      scheme.removeEventListener("change", update);
      window.removeEventListener("message", receive);
    };
  }, [source, result, onHeight, error, runtime]);
  if (error)
    return (
      <p className="handed-note" role="status">
        {error}{" "}
        <button
          type="button"
          className="button"
          onClick={() => {
            setError("");
            setAttempt((count) => count + 1);
          }}
        >
          Try again
        </button>
      </p>
    );
  if (!runtime) return null;
  return (
    <iframe
      ref={element}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      title={title}
      srcDoc={runtime.frame}
    />
  );
}

interface PageTools {
  onStop?: () => void;
  onSave?: () => void;
  saving?: boolean;
  note?: string | null;
}

export function InteractivePage({
  taskKey,
  file,
  ...tools
}: { taskKey: string; file: ChatFile } & PageTools) {
  const [visible, watch] = useOnScreen<HTMLDivElement>();
  const [expanded, setExpanded] = useState(false);
  const [read, retry] = useHandedText(taskKey, file, visible || expanded);
  // Use the same initial viewport as preview_page for full-height layouts.
  // Pages with natural height shrink or grow to fit after the first paint.
  const [height, setHeight] = useState(720);
  const [revision, restart] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const expand = useRef<HTMLButtonElement>(null);
  const title = file.name.replace(/\.html?$/i, "");
  const result = file.artifactId === null ? undefined : pageResult(taskKey, file.artifactId);
  const live = useLiveFrame((visible || expanded) && read.status === "shown", expanded, true);
  const inline = useRef<HTMLDivElement>(null);
  const [host] = useState(() =>
    typeof document === "undefined" ? null : document.createElement("div"),
  );
  // Marking edits: only on a page a bot published here.
  const version = file.artifactId;
  const editable = markEditsShown() && version !== null && !tools.onStop;
  const [marking, setMarking] = useState(false);
  const [hover, setHover] = useState<Box | null>(null);
  const [draft, setDraft] = useState<{ part: PagePart; box: Box } | null>(null);
  const [pinned, setPinned] = useState<ReadonlyMap<number, Box>>(new Map());
  const edits = usePageEdits(version ?? "");
  const markOff = () => {
    setMarking(false);
    setHover(null);
    setDraft(null);
  };
  // The conversation must keep its keyboard shortcuts when this is inline.
  // Move the existing frame to the top layer only on Expand, as for reply visuals.
  useLayoutEffect(() => {
    const modal = dialog.current;
    const target = expanded ? modal : inline.current;
    if (!host || !target || !modal) return;
    const closing = modal.open && !expanded;
    if (expanded && !modal.open) modal.showModal();
    if (host.parentNode !== target) {
      if (host.isConnected && target.moveBefore) target.moveBefore(host, null);
      else target.appendChild(host);
    }
    if (closing) modal.close();
    if (expanded) modal.scrollTop = 0;
    if (expanded || closing) expand.current?.focus({ preventScroll: true });
  }, [expanded, host]);
  if (expanded && read.status !== "shown") setExpanded(false);
  const pins = edits.flatMap((edit, at) => {
    const box = pinned.get(edit.part.id);
    return box ? [{ n: at + 1, part: edit.part, box }] : [];
  });
  return (
    <div
      ref={watch}
      className="interactive-page"
      data-testid="interactive-page"
      style={expanded ? { height: height + 40 } : undefined}
    >
      <div ref={inline} className="interactive-sheet" role="group" aria-label={title} />
      <dialog
        ref={dialog}
        aria-label={title}
        className="interactive-sheet"
        onCancel={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setExpanded(false);
        }}
        onKeyDown={(event) => event.stopPropagation()}
      />
      {host &&
        createPortal(
          <>
            <div className="interactive-tools">
              <span className="interactive-title">{title}</span>
              <span className="interactive-status" role="status">
                {tools.note}
              </span>
              {tools.onStop && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Return to static preview"
                  title="Return to static preview"
                  onClick={tools.onStop}
                >
                  <EyeIcon aria-hidden="true" />
                </button>
              )}
              {tools.onSave && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={"Save " + file.name}
                  title="Save HTML"
                  aria-disabled={tools.saving}
                  onClick={tools.onSave}
                >
                  <DownloadIcon aria-hidden="true" />
                </button>
              )}
              {editable && live && read.status === "shown" && (
                <button
                  type="button"
                  className="icon-button"
                  aria-pressed={marking}
                  aria-label={marking ? PAGE_EDIT_WORDS.done : PAGE_EDIT_WORDS.mark}
                  title={marking ? PAGE_EDIT_WORDS.done : PAGE_EDIT_WORDS.mark}
                  onClick={() => (marking ? markOff() : setMarking(true))}
                >
                  <EditIcon aria-hidden="true" />
                </button>
              )}
              {live && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Restart page"
                  title="Restart page"
                  onClick={() => {
                    if (result !== undefined) forgetPageValues(result);
                    restart((n) => n + 1);
                  }}
                >
                  <RefreshIcon aria-hidden="true" />
                </button>
              )}
              <button
                ref={expand}
                type="button"
                className="icon-button"
                disabled={read.status !== "shown"}
                aria-label={expanded ? "Close expanded page" : "Expand page"}
                title={expanded ? "Close" : "Expand"}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? <CloseIcon aria-hidden="true" /> : <ExpandIcon aria-hidden="true" />}
              </button>
            </div>
            {read.status === "shown" || read.status === "waiting" || read.status === "loading" ? (
              <div className="interactive-content" style={{ height }}>
                {live && read.status === "shown" ? (
                  <>
                    <PageSurface
                      key={revision}
                      title={title}
                      source={read.text}
                      {...(result === undefined ? {} : { result })}
                      marking={marking}
                      pins={edits.map((edit) => edit.part.id)}
                      onClose={() => (marking ? markOff() : setExpanded(false))}
                      onHeight={setHeight}
                      onMark={(report) => {
                        if ("hover" in report) setHover(report.hover);
                        else if ("pinned" in report) setPinned(report.pinned);
                        else {
                          setHover(null);
                          setDraft({ part: report.pointed, box: report.pointed.box });
                        }
                      }}
                    />
                    {editable && (marking || pins.length > 0 || draft) && (
                      <PageMarks
                        hover={marking ? hover : null}
                        pins={pins}
                        draft={draft}
                        onAdd={(text) => {
                          if (version !== null && draft) addEdit(version, draft.part, text);
                          setDraft(null);
                        }}
                        onCancel={() => setDraft(null)}
                      />
                    )}
                  </>
                ) : (
                  <span className="interactive-wait">
                    {read.status === "shown" ? "Expand to use this page." : "Loading page…"}
                  </span>
                )}
              </div>
            ) : (
              <HandedNote name={file.name} read={read} kind="page" onRetry={retry} />
            )}
            {editable &&
              live &&
              read.status === "shown" &&
              version !== null &&
              (marking || edits.length > 0) && (
                <PageEditsBar
                  marking={marking}
                  edits={edits}
                  onRemove={(at) => removeEdit(version, at)}
                  onRemoveAll={() => clearEdits(version)}
                />
              )}
          </>,
          host,
        )}
    </div>
  );
}

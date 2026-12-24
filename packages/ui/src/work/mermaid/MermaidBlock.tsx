// A fenced `mermaid` block in rendered Markdown (F-639): drawn by the app's own reader in a worker
// of its own, never on the page's thread, and shown as a picture through an `<img>` from a
// `data:` address, so nothing in it can run or load. The page never waits on the worker: it is
// ended at its deadline, and a block of a kind the app doesn't draw, one that doesn't read, takes
// too long or passes a bound shows its source with one sentence saying which. Loaded only when a
// document has a diagram.

import {
  MAX_MERMAID_DIAGRAMS,
  MAX_MERMAID_READ_MS,
  MAX_MERMAID_SOURCE_CHARS,
  MAX_MERMAID_SVG_CHARS,
  toBase64,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronIcon, ExpandIcon } from "../../icons.tsx";
import { PictureViewer } from "../../PictureViewer.tsx";
import { ReplyCodeBlock } from "../CodeBlock.tsx";
import { readInWorker, type OfficeWorker } from "../docx/worker.ts";
import type { DiagramAnswer } from "./diagram.ts";
import { fitScale, offersLarger } from "./fit.ts";
import { checkedPie, usePieInspect } from "./PieInspect.tsx";
import type { PieData } from "./pie.ts";
import type { Colours } from "./svg.ts";
import { MERMAID_WORDS } from "./words.ts";
import "./mermaid.css";

const newWorker = (): OfficeWorker<DiagramAnswer> =>
  new Worker(new URL("./mermaid-worker.ts", import.meta.url), { type: "module", name: "diagram" });

/** How long a block's source must stay the same before it is drawn: a message still arriving. */
const SETTLE_MS = 300;

/** The app's colour tokens a diagram is drawn in. */
const TOKENS: Record<keyof Colours, string> = {
  ground: "--bg-bubble",
  text: "--text",
  line: "--text-muted",
  box: "--bg-inset",
  outline: "--text-muted",
  note: "--bg-inset",
  noteLine: "--accent-line",
  accent: "--accent",
  onAccent: "--bg",
  chart1: "--chart-1",
  chart2: "--chart-2",
  chart3: "--chart-3",
  chart4: "--chart-4",
  chart5: "--chart-5",
  chart6: "--chart-6",
  chart7: "--chart-7",
  chart8: "--chart-8",
};

/** The app's colours as `rgb()` values, read through a probe that uses each token. */
function readColours(): Colours {
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.append(probe);
  const out = {} as Colours;
  for (const [key, token] of Object.entries(TOKENS) as Array<[keyof Colours, string]>) {
    probe.style.color = `var(${token})`;
    out[key] = getComputedStyle(probe).color;
  }
  probe.remove();
  return out;
}

/** The app's colours now, read again when the theme changes, light or dark. */
function useColours(): string {
  const [colours, setColours] = useState(() => JSON.stringify(readColours()));
  useEffect(() => {
    const again = () => setColours(JSON.stringify(readColours()));
    const observer = new MutationObserver(again);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    const scheme = window.matchMedia?.("(prefers-color-scheme: dark)");
    scheme?.addEventListener("change", again);
    return () => {
      observer.disconnect();
      scheme?.removeEventListener("change", again);
    };
  }, []);
  return colours;
}

/** How many diagrams are drawn at once, over the whole window: the rest wait their turn. */
const AT_ONCE = 4;
let running = 0;
const queued: Array<() => void> = [];

/** `read` in its turn, so a diagram's deadline is never spent waiting for the others. */
async function inTurn<T>(wanted: () => boolean, read: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((go) => queued.push(go));
  else running += 1;
  try {
    if (!wanted()) throw new Error("not wanted");
    return await read();
  } finally {
    const next = queued.shift();
    if (next) next();
    else running -= 1;
  }
}

type Drawn =
  | {
      status: "drawn";
      url: string;
      width: number;
      height: number;
      label: string;
      /** A pie chart's slices, read by keyboard; nothing for the other kinds. */
      pie: PieData | null;
    }
  | { status: "refused"; why: string };

/** What a read in the worker comes to: a picture, or the sentence for why there is none. */
export async function drawInWorker(
  source: string,
  colours: string,
  wanted: () => boolean,
  make: () => OfficeWorker<DiagramAnswer> = newWorker,
): Promise<Drawn> {
  const request = new TextEncoder().encode(
    JSON.stringify({ source, colours: JSON.parse(colours) }),
  );
  let answer: DiagramAnswer;
  try {
    answer = await inTurn(wanted, () => readInWorker(request, wanted, make, MAX_MERMAID_READ_MS));
  } catch (error) {
    const why = error instanceof Error ? error.message : "";
    return {
      status: "refused",
      why: why === "deadline" ? MERMAID_WORDS.why.deadline : MERMAID_WORDS.why.failed,
    };
  }
  if (!answer.drawn)
    return {
      status: "refused",
      why:
        answer.why === "kind"
          ? MERMAID_WORDS.why.kind
          : answer.why === "bound"
            ? MERMAID_WORDS.why.bound
            : answer.why === "layout"
              ? MERMAID_WORDS.why.layout
              : MERMAID_WORDS.why.parse(answer.line),
    };
  // What the worker handed over is bounded as a whole, here too: one string, at most so long.
  if (
    typeof answer.svg !== "string" ||
    answer.svg.length > MAX_MERMAID_SVG_CHARS ||
    !answer.svg.startsWith("<svg ")
  )
    return { status: "refused", why: MERMAID_WORDS.why.bound };
  // A pie's slices only as a pie's are: else the picture is refused with them.
  const pie = answer.pie === undefined ? null : checkedPie(answer.pie, answer.width, answer.height);
  if (answer.pie !== undefined && pie === null)
    return { status: "refused", why: MERMAID_WORDS.why.bound };
  // Its own picture, as it was made: a picture only, which an `<img>` never runs or loads from.
  const url = `data:image/svg+xml;base64,${toBase64(new TextEncoder().encode(answer.svg))}`;
  return {
    status: "drawn",
    url,
    width: answer.width,
    height: answer.height,
    label: answer.label,
    pie,
  };
}

/**
 * Why a block is refused before any worker starts, if it is: past the document's diagrams (its
 * place among them, from 0), or past a diagram's length.
 */
export const refusedEarly = (source: string, index: number): string | null =>
  index >= MAX_MERMAID_DIAGRAMS
    ? MERMAID_WORDS.why.many
    : source.length > MAX_MERMAID_SOURCE_CHARS
      ? MERMAID_WORDS.why.bound
      : null;

/** The width beside the text a diagram has to be drawn in, followed as the pane or window moves. */
function useRoom(): [(node: HTMLElement | null) => void, number | null] {
  const [room, setRoom] = useState<number | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!node || typeof ResizeObserver === "undefined") return;
    observer.current = new ResizeObserver((entries) => {
      const width = entries.at(-1)?.contentRect.width;
      if (width !== undefined) setRoom(width);
    });
    observer.current.observe(node);
  }, []);
  return [ref, room];
}

/** A figure's room now, as its ResizeObserver reports it: the width of its content box. */
function roomNow(figure: Element): number {
  const style = getComputedStyle(figure);
  return (
    figure.getBoundingClientRect().width -
    parseFloat(style.paddingLeft) -
    parseFloat(style.paddingRight) -
    parseFloat(style.borderLeftWidth) -
    parseFloat(style.borderRightWidth)
  );
}

/**
 * A diagram's block: its picture, whole, with its source behind "Source" and, when it is drawn
 * small, a named "Open larger"; or its source and why.
 */
export default function MermaidBlock({ source, index }: { source: string; index: number }) {
  const colours = useColours();
  const early = refusedEarly(source, index);
  const [drawn, setDrawn] = useState<{ key: string; result: Drawn } | null>(null);
  const key = `${colours}\n${source}`;
  useEffect(() => {
    if (early !== null) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void drawInWorker(source, colours, () => live).then((result) => {
        if (live) setDrawn({ key, result });
      });
    }, SETTLE_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [early, source, colours, key]);
  // The picture open in the viewer, until Close: a redraw (a message still arriving, the theme
  // changing) neither closes, reopens nor remounts it, so its zoom stays, and it shows the new
  // picture once that is drawn (#1592).
  // Close gives focus back to what opened it: the picture, or Open larger while the figure's room,
  // measured now, still offers it (a resize its observer hasn't reported yet can be about to take
  // it away). Closed while the block is being drawn again, when neither is there, it gives focus
  // back once they are, unless the drawing is refused or, in the meantime, focus moves or the
  // page is pressed.
  const [shown, setShown] = useState<{ url: string; label: string } | null>(null);
  const picture = useRef<HTMLButtonElement>(null);
  const larger = useRef<HTMLButtonElement>(null);
  const openedBy = useRef<"picture" | "larger">("picture");
  const opener = useCallback((width: number) => {
    const named = larger.current;
    const figure = named?.closest("figure");
    return openedBy.current === "larger" && figure && offersLarger(fitScale(width, roomNow(figure)))
      ? named
      : picture.current;
  }, []);
  /** While Close waits for the block to be drawn again: what ends the wait. */
  const waiting = useRef<(() => void) | null>(null);
  const stopWaiting = useCallback(() => {
    waiting.current?.();
    waiting.current = null;
  }, []);
  useEffect(() => stopWaiting, [stopWaiting]);
  const waitForDrawing = () => {
    document.addEventListener("focusin", stopWaiting, true);
    document.addEventListener("pointerdown", stopWaiting, true);
    waiting.current = () => {
      document.removeEventListener("focusin", stopWaiting, true);
      document.removeEventListener("pointerdown", stopWaiting, true);
    };
  };
  const [measured, room] = useRoom();
  const result = early === null && drawn?.key === key ? drawn.result : null;
  if (shown && result?.status === "drawn" && shown.url !== result.url)
    setShown({ url: result.url, label: result.label });
  /** Being drawn: no answer from the worker yet for the block's source and colours. */
  const drawing = early === null && result === null;
  useEffect(() => {
    if (!waiting.current || drawing) return;
    stopWaiting();
    if (result?.status === "drawn" && document.activeElement === document.body)
      opener(result.width)?.focus();
  }, [drawing, result, opener, stopWaiting]);
  const viewer = shown && (
    <PictureViewer
      url={shown.url}
      alt={shown.label}
      onClose={() => {
        setShown(null);
        const by = result?.status === "drawn" ? opener(result.width) : null;
        if (by) by.focus();
        else if (drawing) waitForDrawing();
      }}
    />
  );
  const open = (by: "picture" | "larger") => {
    if (result?.status !== "drawn") return;
    openedBy.current = by;
    setShown({ url: result.url, label: result.label });
  };
  // A pie's slices, read by keyboard on its picture: the arrow keys, Home and End go through
  // them, Escape lets go, and Enter, as on any diagram, opens it larger.
  const drawnNow = result?.status === "drawn" ? result : null;
  const inspect = usePieInspect(drawnNow?.pie ?? null, drawnNow?.width ?? 0, drawnNow?.height ?? 0);

  // The viewer is always the block's second child, whatever its first is, so a redraw keeps it.
  let body;
  if (early !== null) body = <Refused why={early} source={source} />;
  else if (result === null)
    body = (
      <p className="md-diagram-drawing" role="status">
        {MERMAID_WORDS.drawing}
      </p>
    );
  else if (result.status === "refused") body = <Refused why={result.why} source={source} />;
  else
    body = (
      <figure className="md-diagram" ref={measured}>
        <button
          type="button"
          className="md-diagram-open"
          ref={picture}
          aria-haspopup="dialog"
          title={MERMAID_WORDS.openLarger}
          style={{ width: result.width }}
          onClick={() => open("picture")}
          {...inspect.button}
        >
          {/* Its drawn size before it decodes: a picture growing then would move what is under it
              between frames, where a press lands on the picture instead (#3144). */}
          <img src={result.url} alt={result.label} width={result.width} height={result.height} />
          {inspect.mark}
        </button>
        {inspect.values}
        <div className="md-diagram-actions">
          <details className="md-diagram-source event-details">
            <summary>
              <ChevronIcon className="chevron" />
              {MERMAID_WORDS.source}
            </summary>
            <ReplyCodeBlock text={source} language="mermaid" />
          </details>
          {room !== null && offersLarger(fitScale(result.width, room)) && (
            <button
              type="button"
              className="md-diagram-larger"
              ref={larger}
              aria-haspopup="dialog"
              aria-label={MERMAID_WORDS.openLargerName(result.label)}
              onClick={() => open("larger")}
            >
              <ExpandIcon />
              {MERMAID_WORDS.openLarger}
            </button>
          )}
        </div>
      </figure>
    );
  return (
    <>
      {body}
      {viewer}
    </>
  );
}

function Refused({ why, source }: { why: string; source: string }) {
  return (
    <div className="md-diagram-refused">
      <p className="md-diagram-why">{why}</p>
      <ReplyCodeBlock text={source} language="mermaid" />
    </div>
  );
}

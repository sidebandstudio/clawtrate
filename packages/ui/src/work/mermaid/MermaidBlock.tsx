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
import { useEffect, useRef, useState } from "react";
import { PictureViewer } from "../../PictureViewer.tsx";
import { ReplyCodeBlock } from "../CodeBlock.tsx";
import { readInWorker, type OfficeWorker } from "../docx/worker.ts";
import type { DiagramAnswer } from "./diagram.ts";
import { checkedPie, usePieInspect } from "./PieInspect.tsx";
import type { PieData } from "./pie.ts";
import type { Colours } from "./svg.ts";
import { MERMAID_WORDS } from "./words.ts";
import "./mermaid.css";

const newWorker = (): OfficeWorker<DiagramAnswer> =>
  new Worker(new URL("./mermaid-worker.ts", import.meta.url), { type: "module", name: "diagram" });

/** How long a block's source must stay the same before it is drawn: a message still arriving. */
const SETTLE_MS = 300;

/**
 * The least a picture is shrunk to fit beside the text, so its words stay readable: a wider one
 * keeps this size and its block scrolls sideways.
 */
const LEAST_SCALE = 0.6;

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
    answer = await readInWorker(request, wanted, make, MAX_MERMAID_READ_MS);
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

/** A diagram's block: its picture, its source behind "Source", or its source and why. */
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
  // The picture open in the viewer, kept as it was opened until Close: a redraw (a message still
  // arriving, the theme changing) neither closes nor reopens it.
  const [shown, setShown] = useState<{ url: string; label: string } | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const viewer = shown && (
    <PictureViewer
      url={shown.url}
      alt={shown.label}
      onClose={() => {
        setShown(null);
        opener.current?.focus();
      }}
    />
  );

  // A pie's slices, read by keyboard on its picture.
  const pictured = early === null && drawn?.key === key ? drawn.result : null;
  const inspect = usePieInspect(
    pictured?.status === "drawn" ? pictured.pie : null,
    pictured?.status === "drawn" ? pictured.width : 0,
    pictured?.status === "drawn" ? pictured.height : 0,
  );

  if (early !== null) return <Refused why={early} source={source} />;
  const result = drawn?.key === key ? drawn.result : null;
  if (result === null)
    return (
      <>
        <p className="md-diagram-drawing" role="status">
          {MERMAID_WORDS.drawing}
        </p>
        {viewer}
      </>
    );
  if (result.status === "refused")
    return (
      <>
        <Refused why={result.why} source={source} />
        {viewer}
      </>
    );
  return (
    <figure className="md-diagram">
      <button
        type="button"
        className="md-diagram-open"
        ref={opener}
        aria-haspopup="dialog"
        title={MERMAID_WORDS.openLarger}
        style={{ width: result.width, minWidth: Math.round(result.width * LEAST_SCALE) }}
        onClick={() => setShown({ url: result.url, label: result.label })}
        {...inspect.button}
      >
        <img src={result.url} alt={result.label} />
        {inspect.mark}
      </button>
      {inspect.values}
      <details className="md-diagram-source">
        <summary>{MERMAID_WORDS.source}</summary>
        <ReplyCodeBlock text={source} language="mermaid" />
      </details>
      {viewer}
    </figure>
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

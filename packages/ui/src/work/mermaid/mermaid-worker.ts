// The worker a diagram is drawn in (F-639), off the page's thread: one source, one answer, then
// the page ends it, or ends it at its deadline. It has no access to the page, the bridge or the
// gateway; it measures its labels on a canvas of its own, in the font the picture is drawn in.

import { drawDiagram } from "./diagram.ts";
import { FONT_FAMILY, FONT_SIZE } from "./svg.ts";

const scope = globalThis as unknown as {
  addEventListener(type: "message", listener: (event: MessageEvent<Uint8Array>) => void): void;
  postMessage(message: unknown): void;
};

const context = new OffscreenCanvas(1, 1).getContext("2d");
const bold = new OffscreenCanvas(1, 1).getContext("2d");
if (context) context.font = `${FONT_SIZE}px ${FONT_FAMILY}`;
if (bold) bold.font = `bold ${FONT_SIZE}px ${FONT_FAMILY}`;
// Without a canvas, a width from the number of characters: wider than most text, never narrower.
const measure = (text: string, heavy = false) => {
  const on = heavy ? bold : context;
  return on ? Math.ceil(on.measureText(text).width) : Math.ceil(text.length * FONT_SIZE * 0.66);
};

scope.addEventListener("message", (event) => {
  try {
    const { source, colours } = JSON.parse(new TextDecoder().decode(event.data)) as {
      source: unknown;
      colours: unknown;
    };
    if (typeof source !== "string") throw new Error("no source");
    const doc = drawDiagram(source, (colours ?? {}) as Record<string, unknown>, measure);
    scope.postMessage({ ok: true, doc });
  } catch {
    scope.postMessage({ ok: false });
  }
});

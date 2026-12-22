// Scripted Studio replies. The tests supply their own name and two palettes.
export const interfaceDesign = {
  change: "ui",
  inspiration: "A quiet inlet at dusk",
  scene: "harbor",
  style: {
    font: "rounded",
    density: "regular",
    shape: "round",
    composer: "floating",
    rail: "stripe",
    finish: "glass",
    depth: "balanced",
  },
  layout: {
    frame: "wings",
    shot: "close",
    effect: "none",
    aura: "none",
    motion: "still",
    emblem: "none",
    heading: "sans",
    trim: "quiet",
    composer: "plain",
    leftFocus: 16,
    rightFocus: 84,
    heightFocus: 40,
  },
} as const;

export const fullDesign = {
  ...interfaceDesign,
  change: "both",
  art: {
    top: "#15243f",
    bottom: "#e79f69",
    layers: [
      "stars #f4ead5 88 0 0 1200 320 120",
      "glow #ffba68 49 944 303 220 220",
      "disc #ffe0a0 100 944 303 64 64",
      "fill #524765 #323a59 100 M0 240 L252 350 384 293 595 453 910 391 1200 230 V800 H0 Z",
      "fill #cd8e7b #172541 100 M0 438 H1200 V800 H0 Z",
      "ripples #ffeabb 70 860 439 133 226 64",
      "birds #1b2841 100 100 149 230 100 9",
      "fill #202f43 #111c34 100 M0 475 Q130 470 391 599 L744 800 H0 Z",
      "pines #1b2a40 100 0 216 205 309 27",
    ],
  },
};

// In tests about the session or store, supply just the fields requested by
// the scripted question. Colour-only replies and refusals pass through.
export function scriptedAnswer(schema: unknown, end: { answer: unknown } | { refused: string }) {
  const shape = schema as { properties?: { change?: { enum: string[] }; imageBrief?: unknown } };
  if (shape?.properties?.imageBrief) return end;
  const changes = shape?.properties?.change?.enum;
  if (!changes || !("answer" in end) || !end.answer || typeof end.answer !== "object") return end;
  const extra = changes.includes("both") ? fullDesign : interfaceDesign;
  return { answer: { ...extra, ...end.answer } };
}

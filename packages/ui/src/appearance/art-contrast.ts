import type { Mode } from "./colour.ts";
import type { Look } from "./theme-settings.ts";

export const ART_CONTRAST = ["original", "quiet", "opaque"] as const;
export type ArtContrast = (typeof ART_CONTRAST)[number];

export function artStrength(look: Look | undefined, step: ArtContrast) {
  if (step !== "original" || look?.depth === "quiet") return 0.45;
  return look?.depth === "vivid" ? 1 : 0.87;
}

function artHaze(look: Look | undefined, step: ArtContrast) {
  if (step !== "original" || look?.depth === "quiet") return 0.095;
  return look?.depth === "vivid" ? 0.36 : 0.23;
}

/** How much of the picture shows through a framed scene at most: a side crop over the faint
 * picture behind it, both from the same image. */
export function framedCover(look: Look | undefined, step: ArtContrast) {
  return 1 - (1 - artStrength(look, step)) * (1 - artHaze(look, step));
}

/** Both appearances must pass the same step. The caller measures the artwork once. */
export function chooseArtContrast(
  failingMode: (step: ArtContrast) => Mode | undefined,
): ArtContrast {
  let mode: Mode | undefined;
  for (const step of ART_CONTRAST) {
    mode = failingMode(step);
    if (!mode) return step;
  }
  throw new Error(
    `The ${mode} theme still has unreadable text after contrast adjustment. Your theme is unchanged.`,
  );
}

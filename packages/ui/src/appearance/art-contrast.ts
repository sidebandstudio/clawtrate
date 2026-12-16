import type { Mode } from "./colour.ts";
import type { Look } from "./theme-settings.ts";

export const ART_CONTRAST = ["original", "quiet", "opaque"] as const;
export type ArtContrast = (typeof ART_CONTRAST)[number];

export function artStrength(look: Look | undefined, step: ArtContrast) {
  if (step !== "original" || look?.depth === "quiet") return 0.45;
  return look?.depth === "vivid" ? 1 : 0.87;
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

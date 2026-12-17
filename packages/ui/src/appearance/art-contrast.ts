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

/**
 * The most of a picture a framing shows behind a surface. The save knows the framing; the frame
 * then redraws with the chat's width, shape and emptiness, so this covers each of those. In a
 * conversation, side crops show the picture over its faint middle (the haze, or a wide shot's
 * 0.31), and Full shows it once at 0.74; a narrow chat (0.47) shows less. An empty chat has no
 * replies: behind its message box the picture (0.85) overlaps a blurred copy of itself (0.64), and
 * `emptyChat` counts that too. `adorned` counts light and weather drawn over all of it.
 */
export function sceneCover(
  look: Look | undefined,
  step: ArtContrast,
  framing: "sides" | "full",
  emptyChat: boolean,
  adorned = false,
) {
  const strength = artStrength(look, step);
  const middle = Math.max(artHaze(look, step), 0.31 * strength);
  let conversation = framing === "full" ? 0.74 * strength : 1 - (1 - middle) * (1 - strength);
  let empty = 1 - (1 - 0.64 * strength) * (1 - 0.85 * strength);
  if (adorned) {
    // Light and weather sit in each side at the wallpaper's strength, still drawn when Full, a
    // narrow chat (0.47) or an empty chat hides the side crops, over whatever lies beneath.
    const beneath = framing === "full" ? 0.74 * strength : Math.max(middle, 0.47 * strength);
    conversation = 1 - (1 - beneath) * (1 - strength);
    empty = 1 - (1 - empty) * (1 - strength);
  }
  return emptyChat ? Math.max(conversation, empty) : conversation;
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

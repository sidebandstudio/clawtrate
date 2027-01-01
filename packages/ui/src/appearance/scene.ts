import { chooseArtContrast, ON_RED_TINT, sceneCover, type ArtContrast } from "./art-contrast.ts";
import type { Look } from "./theme-settings.ts";
import { contrastOf, hexOf, mix, rgbOf, type Mode } from "./colour.ts";
import { drawArt } from "./draw-art.ts";
import { drawLandscape, landscape } from "./landscape.ts";
import { framingOf, type Framing } from "./layout.ts";
import { cachedBound, fills, rememberBound, sceneKey } from "./scene-cache.ts";
import { themeColors } from "./theme-overrides.ts";
import { DEFAULT_THEME_ID, type Theme } from "./themes.ts";

// A colour file or hand-edited palette without a scene stays plain. Studio
// designs can select a subject from the name until they supply one explicitly.
export const hasScene = (theme: Theme) =>
  !theme.saved || !!(theme.art || theme.scene || theme.designed || theme.look || theme.layout);

/** A picture, drawing or scene of the theme's own; a colors-only theme has none to show or guess. */
export const ownPicture = (theme: Theme) => !!theme.wallpaper || hasScene(theme);

export const DRAW_FAILURE =
  "Studio couldn’t render this wallpaper. Your theme is unchanged. Try a simpler scene or turn Extended theme off.";

// The default theme gets these directly from tokens.css, without setting inline properties.
const defaults = {
  dark: [
    "#101112",
    "#1f2022",
    "#1c1d1f",
    "#f3f3f2",
    "#b4b6b9",
    "#9d9fa2",
    "#3ee6c1",
    "#f0b45a",
    "#ff8a80",
  ],
  light: [
    "#ffffff",
    "#f0f0ee",
    "#ffffff",
    "#111213",
    "#55575b",
    "#606266",
    "#0a6e5c",
    "#935600",
    "#b3261e",
  ],
} as const;

export function wallpaperColours(theme: Theme, mode: Mode) {
  if (theme.id === DEFAULT_THEME_ID) return defaults[mode];
  const tokens = themeColors(theme[mode], mode, "accent");
  return [
    "--bg-pane",
    "--bg-bubble",
    "--bg-raised",
    "--text",
    "--text-muted",
    "--text-faint",
    "--accent",
    "--warn",
    "--danger",
  ].map((key) => tokens[key]!) as [string, string, string, ...string[]];
}

// Bound every crop, including pixels between samples after scaling. Taking each channel's
// worst value separately can overestimate glare but never understates it. The edge gradient
// can only mix the result back toward the pane.
function worstPixel(pixels: Uint8ClampedArray, mode: Mode, pane: string) {
  let { r, g, b } = rgbOf(pane);
  if (mode === "dark") {
    for (let i = 0; i < pixels.length; i += 4) {
      r = Math.max(r, pixels[i]!);
      g = Math.max(g, pixels[i + 1]!);
      b = Math.max(b, pixels[i + 2]!);
    }
  } else {
    for (let i = 0; i < pixels.length; i += 4) {
      r = Math.min(r, pixels[i]!);
      g = Math.min(g, pixels[i + 1]!);
      b = Math.min(b, pixels[i + 2]!);
    }
  }
  return hexOf({ r, g, b });
}

type Colours = readonly [string, string, string, ...string[]];

export function wallpaperContrast(
  pixels: Uint8ClampedArray,
  mode: Mode,
  colours: Colours,
  look?: Look,
  framing: Framing | null = null,
) {
  return checkBound(worstPixel(pixels, mode, colours[0]), mode, colours, look, framing);
}

// A framed scene has no wash over it: check it at the most of it its framing can show.
function checkBound(
  bound: string,
  mode: Mode,
  [pane, bubble, composer, ...inks]: Colours,
  look: Look | undefined,
  framing: Framing | null,
) {
  let ratio = 0;
  let tint = 0;
  try {
    const step = chooseArtContrast((trial) => {
      tint = framing
        ? 1 - sceneCover(look, trial, framing, true)
        : fills.pane[trial === "original" ? (look?.depth ?? "balanced") : "quiet"];
      const art = mix(bound, pane, tint);
      // Replies sit only in a conversation, never over an empty chat's picture. Light and
      // weather are never behind text: they are drawn only beside the column and the header.
      const behind = (emptyChat: boolean) =>
        mix(bound, pane, 1 - sceneCover(look, trial, framing!, emptyChat));
      const surfaces =
        trial === "opaque" || look?.finish === "solid"
          ? [pane, bubble, composer]
          : look?.finish === "paper"
            ? [pane, mix(bubble, inks[3] ?? bubble, fills.paper), composer]
            : framing
              ? [
                  pane,
                  mix(behind(false), bubble, fills.bubble),
                  mix(behind(true), composer, fills.composer),
                ]
              : [pane, mix(art, bubble, fills.bubble), mix(art, composer, fills.composer)];
      ratio = Math.min(
        ...surfaces.flatMap((surface) =>
          // The sixth is `--danger` (`wallpaperColours`).
          inks.map((ink, i) => contrastOf(ink, surface) * (i === 5 ? ON_RED_TINT : 1)),
        ),
      );
      return ratio >= 4.5 ? undefined : mode;
    });
    return { step, tint, solid: step === "opaque" || look?.finish === "solid", ratio };
  } catch (error) {
    return { line: error instanceof Error ? error.message : DRAW_FAILURE };
  }
}

export type Picture = {
  canvas: HTMLCanvasElement;
  bound: string;
  step: ArtContrast;
  tint: number;
  solid: boolean;
  ratio: number;
};
/** Adjust checks trial fills against the same drawing without reading pixels again. */
export function previewScene(
  picture: Picture,
  theme: Theme,
  mode: Mode,
  look: Look,
  framing: Framing | null,
) {
  return checkBound(picture.bound, mode, wallpaperColours(theme, mode), look, framing);
}

const last: Partial<Record<Mode, { key: string; picture: Picture }>> = {};

// Studio checks both palettes synchronously. A drawing has fixed colours, so the second
// check can use the same pixels. Never hold a full image between tasks or share a
// canvas between the two sides of a fade.
let drawing: { art: string; image: ImageData } | undefined;

// Validation of a known image needs no canvas. The visible side is still drawn
// once after the conversation paints, and reused through resizes.
export function checkScene(theme: Theme, mode: Mode) {
  if (theme.wallpaper || !hasScene(theme)) return;
  const colours = wallpaperColours(theme, mode);
  const key = sceneKey(theme, mode, colours);
  if (last[mode]?.key === key) return;
  const bound = cachedBound(key);
  if (bound) return checkBound(bound, mode, colours, theme.look, framingOf(theme.layout)).line;
  const result = paint(theme, mode, colours, key, true);
  return "line" in result ? result.line : undefined;
}

export function renderWallpaper(theme: Theme, mode: Mode): Picture | { line: string } {
  const colours = wallpaperColours(theme, mode);
  const key = sceneKey(theme, mode, colours);
  const cached = last[mode];
  if (cached?.key === key) return cached.picture;
  return paint(theme, mode, colours, key, false);
}

function paint(
  theme: Theme,
  mode: Mode,
  colours: Colours,
  key: string,
  checking: boolean,
): Picture | { line: string } {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1800;
    canvas.height = 1200;
    const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
    if (!ctx) return { line: DRAW_FAILURE };
    const art = checking && theme.art ? JSON.stringify(theme.art) : undefined;
    const shared = drawing && art === drawing.art ? drawing.image : undefined;
    if (shared) ctx.putImageData(shared, 0, 0);
    else if (theme.art) drawArt(ctx, theme.art);
    else drawLandscape(ctx, landscape(theme, mode));
    const known = checking ? undefined : cachedBound(key);
    let bound = known;
    let image = shared;
    if (!bound) {
      image ??= ctx.getImageData(0, 0, canvas.width, canvas.height);
      bound = worstPixel(image.data, mode, colours[0]);
    }
    if (ctx.isContextLost?.()) return { line: DRAW_FAILURE };
    const check = checkBound(bound, mode, colours, theme.look, framingOf(theme.layout));
    if (check.line !== undefined) return { line: check.line };
    if (art && image && !shared) {
      drawing = { art, image };
      queueMicrotask(() => {
        drawing = undefined;
      });
    }
    if (!known) rememberBound(key, bound);
    const picture = { canvas, bound, ...check };
    last[mode] = { key, picture };
    return picture;
  } catch {
    return { line: DRAW_FAILURE };
  }
}

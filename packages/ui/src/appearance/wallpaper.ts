import { artStrength, chooseArtContrast, type ArtContrast } from "./art-contrast.ts";
import { contrastOf, luminanceOf, rgbOf, type Rgb, type Mode } from "./colour.ts";
import {
  drawPicture,
  encodeWallpaper,
  readPicture,
  UNREADABLE,
  WALLPAPER_EDGE,
  WALLPAPER_LIMIT,
} from "./designer/picture.ts";
import { themeTokens } from "./paint.ts";
import { FILE_LIMIT, readThemeFile, themeFileText, THEME_FILE_LINES } from "./theme-file.ts";
import type { Theme } from "./themes.ts";
import { getPicture, pictureId, putPicture } from "./wallpaper-storage.ts";

export const BUNDLE_LIMIT = 1_200_000;
const PHOTO_PIXELS = 2400 * 2400;
const TOO_LARGE = "Choose a theme file smaller than 1.2 MB.";
export const RENDER_ERROR =
  "Studio couldn't render this wallpaper. Your theme is unchanged. Try another picture.";

type Paint = Pick<Theme, "light" | "dark" | "look">;
export function photoFile(value: unknown) {
  if (typeof value !== "string" || value.length > WALLPAPER_LIMIT) throw new Error(UNREADABLE);
  const header = /^data:(image\/(?:png|jpeg));base64,/.exec(value);
  if (!header) throw new Error(UNREADABLE);
  const content = value.slice(header[0].length);
  if (content.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(content)) throw new Error(UNREADABLE);
  const bytes = Uint8Array.from(atob(content), (char) => char.charCodeAt(0));
  return new Blob([bytes], { type: header[1]! });
}

// Use actual composited pixels. Taking each channel's extreme independently would
// turn a picture of separate red, green and blue dots into a white highlight.
const linear = Array.from({ length: 256 }, (_, i) => luminanceOf({ r: i, g: i, b: i }));

function surface(bg: Rgb, bed: Rgb, through: number, opacity: number, dark: boolean) {
  // Cache each channel's blend by alpha and byte. Most images use a single alpha.
  const rows: Float64Array[] = [];
  function row(alpha: number) {
    const values = new Float64Array(3 * 256);
    const channel = (ink: number, base: number, byte: number) =>
      linear[
        Math.round(
          ink + (Math.round(base + (byte - base) * (opacity / 255) * alpha) - ink) * through,
        )
      ]!;
    for (let p = 0; p < 256; p++) {
      values[p] = 0.2126 * channel(bed.r, bg.r, p);
      values[p + 256] = 0.7152 * channel(bed.g, bg.g, p);
      values[p + 512] = 0.0722 * channel(bed.b, bg.b, p);
    }
    return values;
  }
  return { dark, rows, row, worst: luminanceOf(bed) };
}

function appearance(theme: Paint, mode: Mode) {
  const t = themeTokens(theme[mode], mode, "accent");
  const bg = rgbOf(t["--bg-pane"]!);
  const level = luminanceOf(bg);
  const dark = mode === "dark";
  if (!Number.isFinite(level) || (dark ? level > 0.16 : level < 0.56))
    throw new Error(`Studio couldn’t resolve the ${mode} background. Your theme is unchanged.`);
  const solid = [
    ["--accent-on", "--accent"],
    ["--text-inverse", "--bg-inverse"],
    ["--bubble-user-text", "--bubble-user"],
  ] as const;
  const solidReadable = solid.every(([fg, bed]) => contrastOf(t[fg]!, t[bed]!) >= 4.5);
  const inks = ["--text", "--text-muted", "--text-faint", "--accent", "--warn", "--danger"].map(
    (role) => luminanceOf(t[role]!),
  );
  const faintest = dark ? Math.min(...inks) : Math.max(...inks);
  // Widest populated chat for the bubble, empty chat for the composer.
  const surfaces = (
    [
      ["--bg-bubble", 0.06, 0.74],
      ["--bg-raised", 0.02, 0.85],
    ] as const
  ).map(([key, through, opacity]) => {
    const bed = rgbOf(t[key]!);
    const measure = (step: ArtContrast) =>
      surface(bg, bed, through, opacity * artStrength(theme.look, step), dark);
    const original = measure("original");
    const quiet = theme.look?.depth === "quiet" ? original : measure("quiet");
    return { original, quiet, opaque: { worst: luminanceOf(bed) } };
  });
  function readable(step: ArtContrast) {
    return (
      solidReadable &&
      surfaces.every((s) => {
        const { worst } = s[step];
        return (
          (dark ? (faintest + 0.05) / (worst + 0.05) : (worst + 0.05) / (faintest + 0.05)) >= 4.5
        );
      })
    );
  }
  return { mode, surfaces, readable };
}

/** One pass over the entire image, including pixels hidden by today's crop.
 * Keep the actual worst luminance for each strength, surface and appearance. */
export function checkPixelsOverTheme(theme: Paint, pixels: Uint8ClampedArray) {
  const modes = [appearance(theme, "light"), appearance(theme, "dark")];
  const samples = [
    ...new Set(modes.flatMap((m) => m.surfaces.flatMap((s) => [s.original, s.quiet]))),
  ];
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i]!,
      g = pixels[i + 1]! + 256,
      b = pixels[i + 2]! + 512,
      alpha = pixels[i + 3]!;
    for (const sample of samples) {
      const values = (sample.rows[alpha] ??= sample.row(alpha));
      const lum = values[r]! + values[g]! + values[b]!;
      sample.worst = sample.dark ? Math.max(sample.worst, lum) : Math.min(sample.worst, lum);
    }
  }
  return chooseArtContrast((step) => modes.find((m) => !m.readable(step))?.mode);
}

async function checkDrawing(url: string, theme: Paint) {
  const pixels = await readPicture(
    photoFile(url),
    (image) => {
      if (Math.max(image.width, image.height) > WALLPAPER_EDGE) throw new Error(UNREADABLE);
      const canvas = drawPicture(image, WALLPAPER_EDGE);
      const data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
      canvas.width = canvas.height = 1;
      return data;
    },
    PHOTO_PIXELS,
  ).catch(() => {
    throw new Error(RENDER_ERROR);
  });
  return checkPixelsOverTheme(theme, pixels);
}

export async function saveWallpaper(url: string, theme: Paint, beforeWrite?: () => void) {
  const wallpaperContrast = await checkDrawing(url, theme);
  beforeWrite?.();
  return { wallpaper: await putPicture(url), wallpaperContrast };
}

/** Storage is untrusted too. Never pass a missing, changed or unreadable asset to an image. */
export async function loadWallpaper(id: string, theme: Paint) {
  const url = await getPicture(id).catch(() => undefined);
  if (typeof url !== "string" || url.length > WALLPAPER_LIMIT || pictureId(url) !== id)
    throw new Error(RENDER_ERROR);
  return { url, wallpaperContrast: await checkDrawing(url, theme) };
}

export async function exportTheme(theme: Theme, mode: "light" | "dark") {
  const text = themeFileText(theme, mode);
  if (!theme.wallpaper) return text;
  const { url: photo } = await loadWallpaper(theme.wallpaper, theme);
  return JSON.stringify({ ...JSON.parse(text), photo }, null, 2) + "\n";
}

/** Separate the picture before giving the existing bounded colour reader its part of the file. */
export async function unpackTheme(
  text: string,
): Promise<{ text: string; picture?: Awaited<ReturnType<typeof saveWallpaper>> }> {
  const size = new TextEncoder().encode(text).length;
  if (size > BUNDLE_LIMIT) throw new Error(TOO_LARGE);
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    /* The colour reader supplies its usual error. */
  }
  if (!file || typeof file !== "object" || !Object.hasOwn(file, "photo")) {
    if (size > FILE_LIMIT) throw new Error(THEME_FILE_LINES.tooLarge);
    return { text };
  }
  if (Object.hasOwn(file, "art")) throw new Error(THEME_FILE_LINES.notTheme);
  const { photo, ...rest } = file as Record<string, unknown>;
  const colors = JSON.stringify(rest);
  const theme = readThemeFile(colors);
  if (!theme.ok) throw new Error(theme.line);
  const url = await readPicture(photoFile(photo), encodeWallpaper, PHOTO_PIXELS);
  return { text: colors, picture: await saveWallpaper(url, theme) };
}

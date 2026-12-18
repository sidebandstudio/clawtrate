import { artStrength, chooseArtContrast, sceneCover, type ArtContrast } from "./art-contrast.ts";
import { contrastOf, mix, luminanceOf, rgbOf, type Rgb, type Mode } from "./colour.ts";
import {
  drawPicture,
  encodeWallpaper,
  readPicture,
  UNREADABLE,
  WALLPAPER_EDGE,
  WALLPAPER_LIMIT,
} from "./designer/picture.ts";
import { themeColors } from "./theme-overrides.ts";
import { FILE_LIMIT, readThemeFile, themeFileText, THEME_FILE_LINES } from "./theme-file.ts";
import { DEFAULT_LOOK, LOOK, type Look } from "./theme-settings.ts";
import type { Theme } from "./themes.ts";
import { getPicture, pictureId, putPicture } from "./wallpaper-storage.ts";
import { adorned, framingOf, WEATHER_COLOURS, type Framing } from "./layout.ts";

export const BUNDLE_LIMIT = 1_200_000;
const PHOTO_PIXELS = 2400 * 2400;
const TOO_LARGE = "Choose a theme file smaller than 1.2 MB.";
export const RENDER_ERROR =
  "Studio couldn't render this wallpaper. Your theme is unchanged. Try another picture.";

type Paint = Pick<Theme, "light" | "dark" | "look" | "layout">;
export function photoFile(value: unknown) {
  if (typeof value !== "string" || value.length > WALLPAPER_LIMIT) throw new Error(UNREADABLE);
  // A theme file's photo may be a still GIF or WebP too: the picture's own bytes decide (#3411).
  const header = /^data:(image\/(?:png|jpeg|gif|webp));base64,/.exec(value);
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

// An empty chat shows the picture at 0.85 behind its message box; replies only ever see less.
const EMPTY_CHAT = 0.85;
// How much of the picture shows under a surface: a cover picture at its usual opacity, or, with a
// layout, the most of it the frame can show (several crops of it can overlap).
const shown = (
  look: Look | undefined,
  step: ArtContrast,
  framing: Framing | null,
  opacity: number,
  adorn = false,
) =>
  framing
    ? sceneCover(look, step, framing, opacity === EMPTY_CHAT, adorn)
    : opacity * artStrength(look, step);

function appearance(theme: Paint, mode: Mode, preview: boolean) {
  const t = themeColors(theme[mode], mode, "accent");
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
      ["--bg-raised", 0.02, EMPTY_CHAT],
    ] as const
  ).map(([key, through, opacity]) => {
    const bed = rgbOf(t[key]!);
    // A live preview can pick any of the three strengths, framed or not. Measure each
    // distinct blend in the same pass. Normal loads only need the current and quiet levels.
    const levels = new Map<number, ReturnType<typeof surface>>();
    const covers = preview
      ? LOOK.depth.flatMap((depth) =>
          ([null, "sides", "full"] as const).flatMap((framing) =>
            [false, true].map((adorn) =>
              shown({ ...DEFAULT_LOOK, depth }, "original", framing, opacity, adorn),
            ),
          ),
        )
      : (["original", "quiet"] as const).flatMap((step) =>
          [false, adorned(theme.layout)].map((adorn) =>
            shown(theme.look, step, framingOf(theme.layout), opacity, adorn),
          ),
        );
    for (const cover of new Set(covers)) levels.set(cover, surface(bg, bed, through, cover, dark));
    const opaque = luminanceOf(bed);
    const paper =
      key === "--bg-bubble" ? luminanceOf(rgbOf(mix(t[key]!, t["--accent"]!, 0.05))) : opaque;
    return { levels, opaque, paper, opacity };
  });
  // Light and weather are drawn over the picture: their colours count at their own layer's cover.
  const lights = [...WEATHER_COLOURS, t["--accent"]!].map(rgbOf);
  function withLights(picture: number, level: ReturnType<typeof surface>) {
    const row = (level.rows[255] ??= level.row(255));
    const lums = lights.map(({ r, g, b }) => row[r]! + row[g + 256]! + row[b + 512]!);
    return dark ? Math.max(picture, ...lums) : Math.min(picture, ...lums);
  }
  function readable(
    step: ArtContrast,
    look: Look | undefined,
    framing: Framing | null,
    adorn: boolean,
  ) {
    return (
      solidReadable &&
      surfaces.every((s) => {
        const picture = s.levels.get(shown(look, step, framing, s.opacity))!.worst;
        const worst =
          step === "opaque" || look?.finish === "solid"
            ? s.opaque
            : look?.finish === "paper"
              ? s.paper
              : framing && adorn
                ? withLights(picture, s.levels.get(shown(look, step, framing, s.opacity, true))!)
                : picture;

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
function measurePicture(theme: Paint, pixels: Uint8ClampedArray, preview: boolean) {
  const modes = [appearance(theme, "light", preview), appearance(theme, "dark", preview)];
  const samples = modes.flatMap((m) => m.surfaces.flatMap((s) => [...s.levels.values()]));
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
  return (look: Look | undefined, framing: Framing | null, adorn: boolean) =>
    chooseArtContrast((step) => modes.find((m) => !m.readable(step, look, framing, adorn))?.mode);
}

export function checkPixelsOverTheme(theme: Paint, pixels: Uint8ClampedArray) {
  return measurePicture(theme, pixels, false)(
    theme.look,
    framingOf(theme.layout),
    adorned(theme.layout),
  );
}

async function drawWallpaper(url: string) {
  return readPicture(
    photoFile(url),
    (image) => {
      if (Math.max(image.width, image.height) > WALLPAPER_EDGE) throw new Error(UNREADABLE);
      const canvas = drawPicture(image, WALLPAPER_EDGE);
      const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
      return { canvas, pixels };
    },
    PHOTO_PIXELS,
  ).catch(() => {
    throw new Error(RENDER_ERROR);
  });
}

async function checkDrawing(url: string, theme: Paint) {
  const { canvas, pixels } = await drawWallpaper(url);
  canvas.width = canvas.height = 1;
  return checkPixelsOverTheme(theme, pixels);
}

export async function saveWallpaper(url: string, theme: Paint, beforeWrite?: () => void) {
  const wallpaperContrast = await checkDrawing(url, theme);
  beforeWrite?.();
  return { wallpaper: await putPicture(url), wallpaperContrast };
}

/** Storage is untrusted too. Never pass a missing, changed or unreadable asset to an image. */
async function storedPicture(id: string) {
  const url = await getPicture(id).catch(() => undefined);
  if (typeof url !== "string" || url.length > WALLPAPER_LIMIT || pictureId(url) !== id)
    throw new Error(RENDER_ERROR);
  return url;
}

/** Previews have no text surfaces from the chat. Check the asset and its decoded
 * bounds, then keep only a small copy for the card. */
export async function previewPhoto(id: string, small: boolean) {
  const url = await storedPicture(id);
  return readPicture(
    photoFile(url),
    (image) => {
      if (Math.max(image.width, image.height) > WALLPAPER_EDGE) throw new Error(UNREADABLE);
      return small ? drawPicture(image, 256).toDataURL("image/png") : url;
    },
    PHOTO_PIXELS,
  );
}

export async function previewWallpaper(id: string, theme: Paint) {
  const { canvas, pixels } = await drawWallpaper(await storedPicture(id));
  return { canvas, contrast: measurePicture(theme, pixels, true) };
}

export async function loadWallpaper(id: string, theme: Paint) {
  const url = await storedPicture(id);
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

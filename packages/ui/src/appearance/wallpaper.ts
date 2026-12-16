import { contrastOf, luminanceOf, rgbOf } from "./colour.ts";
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
  "Studio couldn’t render this wallpaper. Your theme is unchanged. Try a simpler scene or turn Extended theme off.";

type Paint = Pick<Theme, "light" | "dark" | "look">;
export const strengthOf = (theme: Paint) =>
  theme.look?.depth === "vivid" ? 1 : theme.look?.depth === "quiet" ? 0.45 : 0.87;

function photoFile(value: unknown) {
  if (typeof value !== "string" || value.length > WALLPAPER_LIMIT) throw new Error(UNREADABLE);
  const header = /^data:(image\/(?:png|jpeg));base64,/.exec(value);
  if (!header) throw new Error(UNREADABLE);
  const content = value.slice(header[0].length);
  if (content.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(content)) throw new Error(UNREADABLE);
  const bytes = Uint8Array.from(atob(content), (char) => char.charCodeAt(0));
  return new Blob([bytes], { type: header[1]! });
}

// A table avoids raising three channels to a power for every pixel on both surfaces.
const linear = Array.from({ length: 256 }, (_, i) => luminanceOf({ r: i, g: i, b: i }));

/** The header and captions have opaque beds. The bubble and composer let through 6% and 2%
 * of the scrimmed picture. Check the whole image, including areas hidden by today's crop. */
export function checkPixelsOverTheme(theme: Paint, pixels: Uint8ClampedArray) {
  for (const mode of ["light", "dark"] as const) {
    const t = themeTokens(theme[mode], mode, "accent");
    const bg = rgbOf(t["--bg-pane"]!);
    const level = luminanceOf(bg);
    const dark = mode === "dark";
    if (!Number.isFinite(level) || (dark ? level > 0.16 : level < 0.56))
      throw new Error(`Studio couldn’t resolve the ${mode} background. Your theme is unchanged.`);
    const unreadable = () => {
      throw new Error(
        `The ${mode} theme still has unreadable text after contrast adjustment. Your theme is unchanged.`,
      );
    };
    for (const [fg, bed] of [
      ["--accent-on", "--accent"],
      ["--text-inverse", "--bg-inverse"],
      ["--bubble-user-text", "--bubble-user"],
    ] as const)
      if (!(contrastOf(t[fg]!, t[bed]!) >= 4.5)) unreadable();
    // The widest populated chat has the strongest image behind messages.
    // An empty chat uses opaque text surfaces and a slightly brighter image behind the composer.
    const strength = strengthOf(theme) / 255;
    for (const [key, through] of [
      ["--bg-bubble", 0.06],
      ["--bg-raised", 0.02],
    ] as const) {
      const opacity = strength * (key === "--bg-bubble" ? 0.74 : 0.85);
      const bed = rgbOf(t[key]!);
      const channel = (ink: number, base: number, pixel: number, alpha: number) =>
        linear[Math.round(ink + (Math.round(base + (pixel - base) * alpha) - ink) * through)]!;
      let worst = luminanceOf(bed);
      for (let i = 0; i < pixels.length; i += 4) {
        const a = opacity * pixels[i + 3]!;
        const lum =
          0.2126 * channel(bed.r, bg.r, pixels[i]!, a) +
          0.7152 * channel(bed.g, bg.g, pixels[i + 1]!, a) +
          0.0722 * channel(bed.b, bg.b, pixels[i + 2]!, a);
        worst = dark ? Math.max(worst, lum) : Math.min(worst, lum);
      }
      for (const role of [
        "--text",
        "--text-muted",
        "--text-faint",
        "--accent",
        "--warn",
        "--danger",
      ]) {
        const ink = luminanceOf(t[role]!);
        const ratio = dark ? (ink + 0.05) / (worst + 0.05) : (worst + 0.05) / (ink + 0.05);
        if (!(ratio >= 4.5)) unreadable();
      }
    }
  }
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
  checkPixelsOverTheme(theme, pixels);
}

export async function saveWallpaper(url: string, theme: Paint) {
  await checkDrawing(url, theme);
  return putPicture(url);
}

/** Storage is untrusted too. Never pass a missing, changed or unreadable asset to an image. */
export async function loadWallpaper(id: string, theme: Paint) {
  const url = await getPicture(id).catch(() => undefined);
  if (typeof url !== "string" || url.length > WALLPAPER_LIMIT || pictureId(url) !== id)
    throw new Error(RENDER_ERROR);
  await checkDrawing(url, theme);
  return url;
}

export async function exportTheme(theme: Theme, mode: "light" | "dark") {
  const text = themeFileText(theme, mode);
  if (!theme.wallpaper) return text;
  const photo = await loadWallpaper(theme.wallpaper, theme);
  return JSON.stringify({ ...JSON.parse(text), photo }, null, 2) + "\n";
}

/** Separate the picture before giving the existing bounded colour reader its part of the file. */
export async function unpackTheme(text: string): Promise<{ text: string; wallpaper?: string }> {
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
  return { text: colors, wallpaper: await saveWallpaper(url, theme) };
}

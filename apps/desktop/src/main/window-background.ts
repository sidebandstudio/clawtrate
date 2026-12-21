// The window's own background, drawn before the page: the chosen theme's, as the page last said
// it was, so a light or coloured theme never opens on a dark frame. Kept in the data folder beside
// the window's bounds; the default theme's dark when there is none.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

/** The default theme's dark background (packages/ui/src/styles/tokens.css). */
export const DEFAULT_WINDOW_BACKGROUND = "#101112";

/** A background the page sent: an opaque `#rrggbb` colour, lower-cased, or null for anything else. */
export function windowBackgroundOf(raw: unknown): string | null {
  return typeof raw === "string" && /^#[0-9a-f]{6}$/i.test(raw) ? raw.toLowerCase() : null;
}

export function readWindowBackground(path: string): string {
  try {
    // Windows lacks O_NOFOLLOW. Reject links up front and check that the handle still
    // points to the same file before reading its colour.
    const entry = process.platform === "win32" ? lstatSync(path, { bigint: true }) : null;
    if (entry && !entry.isFile()) return DEFAULT_WINDOW_BACKGROUND;
    const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const bytes = Buffer.alloc(64);
      const info = fstatSync(file, { bigint: true });
      if (entry && (info.dev !== entry.dev || info.ino !== entry.ino))
        return DEFAULT_WINDOW_BACKGROUND;
      if (!info.isFile() || info.size > bytes.length) return DEFAULT_WINDOW_BACKGROUND;
      const length = readSync(file, bytes);
      return (
        windowBackgroundOf(bytes.toString("utf8", 0, length).trim()) ?? DEFAULT_WINDOW_BACKGROUND
      );
    } finally {
      closeSync(file);
    }
  } catch {
    return DEFAULT_WINDOW_BACKGROUND;
  }
}

export function writeWindowBackground(path: string, color: string): void {
  const temp = path + ".next";
  try {
    rmSync(temp, { force: true });
    writeFileSync(temp, color, { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } catch {
    // Not kept: the next launch opens on the default, and the page still draws the theme.
  }
}

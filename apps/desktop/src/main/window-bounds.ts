import type { BrowserWindow, Rectangle, Screen } from "electron";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

function readBounds(path: string): Rectangle | null {
  try {
    const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const bytes = Buffer.alloc(1024);
      const info = fstatSync(file);
      if (!info.isFile() || info.size > bytes.length) return null;
      const length = readSync(file, bytes);
      const { x, y, width, height } = JSON.parse(bytes.toString("utf8", 0, length)) as Rectangle;
      if (![x, y, width, height].every(Number.isSafeInteger) || width <= 0 || height <= 0)
        return null;
      return { x, y, width, height };
    } finally {
      closeSync(file);
    }
  } catch {
    return null;
  }
}

export function windowBounds(
  path: string,
  screen: Pick<Screen, "getAllDisplays" | "getPrimaryDisplay">,
) {
  let saved = readBounds(path);
  const minimum = { minWidth: 900, minHeight: 560 };
  if (!saved) {
    const first = { width: 1320, height: 840 };
    // Electron opens a window that is given no place on the primary display.
    const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
    if (width >= first.width && height >= first.height) return { ...first, ...minimum };
    // Centred there, then fitted as a saved window is.
    saved = {
      x: x + Math.round((width - first.width) / 2),
      y: y + Math.round((height - first.height) / 2),
      ...first,
    };
  }

  // Find the work area nearest the window's centre, even if its display is gone.
  const cx = saved.x + saved.width / 2;
  const cy = saved.y + saved.height / 2;
  const distance = ({ x, y, width, height }: Rectangle) =>
    Math.hypot(Math.max(x - cx, 0, cx - x - width), Math.max(y - cy, 0, cy - y - height));
  const area = screen
    .getAllDisplays()
    .map((display) => display.workArea)
    .reduce((a, b) => (distance(a) <= distance(b) ? a : b));
  const width = Math.min(area.width, Math.max(minimum.minWidth, saved.width));
  const height = Math.min(area.height, Math.max(minimum.minHeight, saved.height));
  return {
    x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)),
    width,
    height,
    minWidth: Math.min(minimum.minWidth, width),
    minHeight: Math.min(minimum.minHeight, height),
  };
}

export function rememberWindowBounds(win: BrowserWindow, path: string): void {
  let timer: NodeJS.Timeout | undefined;
  let pending: Rectangle | undefined;
  function save() {
    if (!pending) return;
    // A quit need not leave time for an asynchronous write to finish.
    const temp = path + ".next";
    try {
      rmSync(temp, { force: true });
      writeFileSync(temp, JSON.stringify(pending), { flag: "wx", mode: 0o600 });
      renameSync(temp, path);
      pending = undefined;
    } catch {
      // An unwritable preference must never prevent closing the window.
    }
  }
  function changed() {
    if (!win.isNormal()) return;
    pending = win.getBounds();
    clearTimeout(timer);
    timer = setTimeout(save, 250);
  }
  win.on("move", changed);
  win.on("resize", changed);
  win.on("close", () => {
    clearTimeout(timer);
    if (win.isNormal()) pending = win.getBounds();
    save();
  });
}

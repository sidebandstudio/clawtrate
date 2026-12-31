// What the app's own window shows while its page is slow to come (#8771): the window at its place and
// in its color with the logo in its middle, and after a while one line below it. Views of the window
// itself, not a page: on a busy computer a page of their own would wait as long as the app's.
import { readFileSync } from "node:fs";
import { type BrowserWindow, ImageView, nativeImage, View } from "electron";
import { OPENING_LINES } from "./opening-lines.ts";
import { captionColors, DARK_TEXT } from "./window-frame.ts";

/** The longest a person waits for the window. An ordinary start has its page by then. */
export const OPENING_MS = 3_000;
/** From then on it says why it takes long. */
export const OPENING_LINE_MS = 10_000;

const LOGO = 64;
const GAP = 24;

/** Resolves once the page has drawn something of its own. */
export const FIRST_CONTENT = `new Promise((done) => {
  const root = document.getElementById("root");
  const seen = new MutationObserver(() => look());
  const look = () => {
    if (root && !root.childElementCount) return;
    seen.disconnect();
    requestAnimationFrame(() => setTimeout(done));
  };
  if (root) seen.observe(root, { childList: true });
  look();
})`;

export interface OpeningParts {
  /** How long the person has waited already. */
  waited: number;
  /** The logo, a PNG. */
  logo: string;
  /** The window's own background, a `#rrggbb` color. */
  background: string;
  platform: NodeJS.Platform;
  /** Whether it is the chats that take long, as after an update, and not the page (#5901). */
  chats: () => boolean;
  /** Puts the window on the screen, unless it was put away or the app is going. */
  show: () => void;
}

export interface Opening {
  /** Whether the logo stands. */
  up(): boolean;
  /** The person opened Clawtrate again: the logo comes to the front if it stands. */
  front(): void;
  /** The page is there, or the window goes: nothing comes up any more. True when the logo stood. */
  over(): boolean;
  /** The start failed and asks: nothing stands in the way of the question. */
  hold(): void;
  /** It is tried again, and the wait begins anew. */
  again(): void;
}

const picture = (png: Buffer) => nativeImage.createFromBuffer(png, { scaleFactor: 2 });

/** Follows the page of `win`, which isn't shown yet, from now on. */
export function openingWindow(win: BrowserWindow, parts: OpeningParts): Opening {
  const theme = captionColors(parts.background)?.symbolColor === DARK_TEXT ? "light" : "dark";
  let cover: View | null = null;
  let placed: { view: ImageView; width: number; height: number; below: number }[] = [];
  let timers: ReturnType<typeof setTimeout>[] = [];
  let over = false;

  const away = () => {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
    placed = [];
    const was = cover;
    cover = null;
    if (!was || win.isDestroyed()) return;
    win.removeListener("resize", place);
    win.contentView.removeChildView(was);
    win.accessibleTitle = "";
  };
  const place = () => {
    if (!cover || win.isDestroyed()) return;
    const { width, height } = win.getContentBounds();
    cover.setBounds({ x: 0, y: 0, width, height });
    const top = Math.round((height - LOGO) / 2);
    for (const { view, below, ...size } of placed)
      view.setBounds({ x: Math.round((width - size.width) / 2), y: top + below, ...size });
  };
  const add = (png: Buffer, width: number, height: number, below: number) => {
    const view = new ImageView();
    view.setImage(picture(png));
    placed.push({ view, width, height, below });
    cover!.addChildView(view);
    place();
  };
  /** What only speaks of the opening never ends it. */
  const trying = (step: () => void) => () => {
    if (over || win.isDestroyed()) return;
    try {
      step();
    } catch (error) {
      console.warn(`[opening] ${error instanceof Error ? error.message : String(error)}`);
      away();
    }
  };
  const raise = trying(() => {
    cover = new View();
    cover.setBackgroundColor(parts.background);
    // Gives it a layer of its own, without which it would be drawn below the page.
    cover.setBackgroundBlur(0);
    const size = { width: LOGO * 2, height: LOGO * 2 };
    const logo = nativeImage.createFromBuffer(readFileSync(parts.logo)).resize(size).toPNG();
    add(logo, LOGO, LOGO, 0);
    win.contentView.addChildView(cover);
    win.on("resize", place);
    parts.show();
  });
  const say = trying(() => {
    if (!cover) return;
    const { platform } = parts;
    const computer = platform === "darwin" || platform === "win32" ? platform : "other";
    const line = OPENING_LINES[parts.chats() ? "chats" : computer];
    add(Buffer.from(line[theme], "base64"), line.width, line.height, LOGO + GAP);
    // VoiceOver reads the window's name; a picture has none.
    win.accessibleTitle = line.text;
  });
  const wait = (waited: number) => {
    timers = [
      setTimeout(raise, Math.max(0, OPENING_MS - waited)),
      setTimeout(say, Math.max(0, OPENING_LINE_MS - waited)),
    ];
  };
  wait(parts.waited);
  win.once("closed", () => {
    over = true;
    away();
  });
  return {
    up: () => cover !== null,
    front() {
      if (cover && !win.isDestroyed()) win.show();
    },
    over() {
      const stood = cover !== null;
      over = true;
      away();
      return stood;
    },
    hold() {
      const stood = cover !== null;
      away();
      if (stood && !win.isDestroyed()) win.hide();
    },
    again() {
      if (!over && timers.length === 0) wait(0);
    },
  };
}

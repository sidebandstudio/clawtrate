// What the app's window shows until its page is there (#8771), in a stand-in for Electron's window
// and views and by the test's own clock.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { OPENING_LINES } from "../src/main/opening-lines.ts";
import { openingWindow, type OpeningParts } from "../src/main/opening-window.ts";

type Box = { x: number; y: number; width: number; height: number };
type FakeView = { children: FakeView[]; box?: Box; color?: string; picture?: string };

const views = vi.hoisted(() => ({ broken: false }));

vi.mock("electron", () => {
  class View {
    children: unknown[] = [];
    box?: Box;
    color?: string;
    picture?: string;
    addChildView(view: unknown) {
      this.children.push(view);
    }
    removeChildView(view: unknown) {
      this.children = this.children.filter((each) => each !== view);
    }
    setBounds(box: Box) {
      this.box = box;
    }
    setBackgroundColor(color: string) {
      this.color = color;
    }
    setBackgroundBlur() {}
    setImage(image: { png: Buffer }) {
      if (views.broken) throw new Error("no picture");
      this.picture = image.png.toString("base64");
    }
  }
  const createFromBuffer = (png: Buffer) => ({ png, resize: () => ({ toPNG: () => png }) });
  return { View, ImageView: View, nativeImage: { createFromBuffer } };
});

beforeEach(() => {
  views.broken = false;
});

/** A window whose page isn't there, followed from now. */
function opened(parts: Partial<OpeningParts> = {}, content = { width: 1320, height: 840 }) {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const logo = join(tempDir("opening-window-"), "icon.png");
  writeFileSync(logo, "the logo");
  const heard = new Map<string, () => void>();
  const contentView = {
    children: [] as FakeView[],
    addChildView: (view: FakeView) => void contentView.children.push(view),
    removeChildView: (view: FakeView) =>
      void (contentView.children = contentView.children.filter((each) => each !== view)),
  };
  const win = {
    contentView,
    accessibleTitle: "",
    isDestroyed: () => false,
    getContentBounds: () => ({ x: 0, y: 0, ...content }),
    on: (name: string, listener: () => void) => heard.set(name, listener),
    once: (name: string, listener: () => void) => heard.set(name, listener),
    removeListener: (name: string) => heard.delete(name),
    show: vi.fn(),
    hide: vi.fn(),
  };
  const show = vi.fn();
  const opening = openingWindow(win as unknown as BrowserWindow, {
    waited: 0,
    logo,
    background: "#101112",
    platform: "darwin",
    chats: () => false,
    show,
    ...parts,
  });
  /** The logo, and the line when there is one. */
  const seen = () => contentView.children[0]?.children ?? [];
  return { opening, win, show, seen, heard, content, cover: () => contentView.children[0] };
}

it("#8771: after three seconds the logo stands in the middle of the window, and nothing else", () => {
  const { show, seen, cover } = opened();
  vi.advanceTimersByTime(2_999);
  expect([show.mock.calls.length, seen()]).toEqual([0, []]);
  vi.advanceTimersByTime(1);
  expect(show).toHaveBeenCalledOnce();
  expect(cover()).toMatchObject({
    color: "#101112",
    box: { x: 0, y: 0, width: 1320, height: 840 },
  });
  expect(seen().map(({ box }) => box)).toEqual([{ x: 628, y: 388, width: 64, height: 64 }]);
  vi.advanceTimersByTime(6_999);
  expect(seen()).toHaveLength(1);
});

it.each([
  ["darwin", "This Mac is busy. Clawtrate is still opening."],
  ["win32", "This PC is busy. Clawtrate is still opening."],
  ["linux", "This computer is busy. Clawtrate is still opening."],
] as const)("#8771: after ten seconds, on %s, one line says %j", (platform, line) => {
  const { win, show, seen } = opened({ platform });
  vi.advanceTimersByTime(10_000);
  expect(win.accessibleTitle).toBe(line);
  const [logo, below] = seen().map(({ box }) => box!);
  expect(logo, "the logo stays where it was").toEqual({ x: 628, y: 388, width: 64, height: 64 });
  expect(below!.y).toBe(476);
  expect(Math.abs(below!.x * 2 + below!.width - 1320)).toBeLessThanOrEqual(1);
  // It doesn't come forward for it.
  expect(show).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(600_000);
  expect(seen()).toHaveLength(2);
});

it("#8771: chats that take long, as after an update, aren't put down to a busy computer", () => {
  const { win } = opened({ chats: () => true });
  vi.advanceTimersByTime(10_000);
  expect(win.accessibleTitle).toBe(
    "Getting your chats ready. This can take a few minutes after an update. Your chats are safe. Please keep Clawtrate open.",
  );
});

it.each([
  ["#101112", "dark"],
  ["#ffffff", "light"],
] as const)("#8771: on %s the line is the one for a %s window", (background, theme) => {
  const { seen } = opened({ background });
  vi.advanceTimersByTime(10_000);
  expect(seen()[1]!.picture).toBe(OPENING_LINES.darwin[theme]);
});

it.each([
  [1, false],
  [4, true],
  [12, true],
])(
  "#8771: a page that is there after %i s: the logo stood %s, and nothing stays",
  (seconds, stood) => {
    const { opening, win, show, cover } = opened();
    vi.advanceTimersByTime(seconds * 1_000);
    expect([opening.up(), opening.over()]).toEqual([stood, stood]);
    vi.advanceTimersByTime(60_000);
    expect(cover()).toBeUndefined();
    expect(win.accessibleTitle).toBe("");
    expect(show).toHaveBeenCalledTimes(stood ? 1 : 0);
  },
);

it("#8771: the time the app itself took to be ready counts", () => {
  const { show, seen } = opened({ waited: 2_500 });
  vi.advanceTimersByTime(500);
  expect(show).toHaveBeenCalledOnce();
  const late = opened({ waited: 14_000 });
  vi.advanceTimersByTime(0);
  expect([seen().length, late.seen().length]).toEqual([1, 2]);
});

it("#8771: the logo and the line keep to the middle as the window changes its size", () => {
  const { heard, seen, content, cover } = opened();
  vi.advanceTimersByTime(10_000);
  Object.assign(content, { width: 900, height: 560 });
  heard.get("resize")!();
  expect(cover()!.box).toEqual({ x: 0, y: 0, width: 900, height: 560 });
  expect(seen().map(({ box }) => box!.y)).toEqual([248, 336]);
  expect(seen()[0]!.box!.x).toBe(418);
});

it("#8771: the window goes before a failed start asks, and comes again when a second try takes long", () => {
  const { opening, win, show, cover } = opened();
  vi.advanceTimersByTime(3_000);
  opening.hold();
  expect(win.hide).toHaveBeenCalledOnce();
  // While the question stands, however long.
  vi.advanceTimersByTime(60_000);
  expect([cover(), show.mock.calls.length]).toEqual([undefined, 1]);
  opening.again();
  vi.advanceTimersByTime(2_999);
  expect(show).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1);
  expect(show).toHaveBeenCalledTimes(2);
  // One that failed at once had nothing to hide.
  const quick = opened();
  quick.opening.hold();
  expect(quick.win.hide).not.toHaveBeenCalled();
});

it("#8771: opened again, the logo comes to the front, and never before it is there", () => {
  const { opening, win } = opened();
  opening.front();
  expect(win.show).not.toHaveBeenCalled();
  vi.advanceTimersByTime(3_000);
  opening.front();
  expect(win.show).toHaveBeenCalledOnce();
});

it("#8771: a logo that can't be drawn shows nothing, and the page comes as ever", () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => warned.mockRestore());
  views.broken = true;
  const { opening, show, cover } = opened();
  expect(() => vi.advanceTimersByTime(20_000)).not.toThrow();
  expect(warned).toHaveBeenCalledOnce();
  expect([cover(), show.mock.calls.length, opening.over()]).toEqual([undefined, 0, false]);
});

it("#8771: a window that is closed meanwhile gets nothing more", () => {
  const { heard, show } = opened();
  heard.get("closed")!();
  vi.advanceTimersByTime(60_000);
  expect(show).not.toHaveBeenCalled();
});

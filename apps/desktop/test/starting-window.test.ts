// The small window while a start takes long (#5901), in a stand-in for Electron's.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  CHANGING_START_MS,
  SHOWN_MS,
  SLOW_START_MS,
  slowStart,
  STARTING_TEXT,
  STARTING_TITLE,
  startingOptions,
  startingPage,
  STEP_LINES,
} from "../src/main/starting-window.ts";

/** A start followed from now, `age` after the app's process began, with every window it opened. */
function followed(hasRecord = true, age?: number) {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const icon = join(tempDir("starting-window-"), "icon.png");
  writeFileSync(icon, "a picture");
  const windows: {
    heard: Map<string, (event?: unknown) => void>;
    shows: number;
    /** Shown with the keyboard left where it was. */
    quiet: number;
    gone: boolean;
    /** The line it was last moved to, by name. */
    line: string | undefined;
  }[] = [];
  let ending = false;
  let inFront = true;
  const open = () => {
    const heard = new Map<string, (event?: unknown) => void>();
    const one: (typeof windows)[number] = {
      ...{ heard, shows: 0, quiet: 0, gone: false },
      line: undefined,
    };
    windows.push(one);
    const hear = (name: string, listener: () => void) => heard.set(name, listener);
    return {
      on: hear,
      once: hear,
      show: () => void (one.shows += 1),
      showInactive: () => void (one.quiet += 1),
      isVisible: () => one.shows + one.quiet > 0,
      isDestroyed: () => one.gone,
      destroy: () => void (one.gone = true),
      loadURL: (url: string) => ((one.line = url.split("#")[1]), Promise.resolve()),
    } as unknown as BrowserWindow;
  };
  return {
    slow: slowStart(
      open,
      icon,
      () => ending,
      hasRecord,
      () => inFront,
      age,
    ),
    windows,
    /** The windows that stand now. */
    standing: () => windows.filter((each) => !each.gone).length,
    end: () => void (ending = true),
    /** The person is in Clawtrate, or in another app. */
    goTo: (app: "Clawtrate" | "another") => void (inFront = app === "Clawtrate"),
  };
}

describe("the small window while a start takes long", () => {
  it("#5901: it says what goes on, that the chats are safe, and to keep the app open", () => {
    const page = startingPage(Buffer.from("a picture"));
    const body = page.slice(page.indexOf("<body>"));
    const said = [...body.matchAll(/<p>([^<]*)<\/p>/gu)].map(([, text]) => text);
    expect(said).toEqual([STARTING_TITLE, STARTING_TEXT]);
    expect(page).not.toMatch(/<script|<button|<link|https?:|url\(|animation|transition/iu);
    expect(startingOptions(true)).toMatchObject({ frame: false, show: false, center: true });
    // VoiceOver reads the title as the window comes up.
    expect(startingOptions(true).title).toBe(STARTING_TITLE);
  });

  it("#5901: a start that is through in time shows none, a longer one does until it is", () => {
    const quick = followed();
    quick.slow.opened();
    vi.advanceTimersByTime(SLOW_START_MS - 1);
    quick.slow.through(null);
    vi.advanceTimersByTime(SLOW_START_MS);
    expect(quick.windows).toHaveLength(0);

    const long = followed();
    long.slow.opened();
    vi.advanceTimersByTime(SLOW_START_MS);
    expect(long.standing()).toBe(1);
    expect(long.slow.shown()).toBe(true);
    // The app's own window has yet to show.
    const heard = new Map<string, () => void>();
    const once = (name: string, listener: () => void) => heard.set(name, listener);
    long.slow.through({ once, isDestroyed: () => false } as unknown as BrowserWindow);
    expect(long.standing()).toBe(1);
    heard.get("show")!();
    expect(long.standing()).toBe(0);
    expect(long.slow.shown()).toBe(false);
    // Nothing brings it back.
    long.slow.opened();
    expect(long.windows).toHaveLength(1);
  });

  it("#7265: the page has a line for each step, and shows only the one its address names", () => {
    const page = startingPage(Buffer.from("a picture"));
    const lines = [...page.matchAll(/<span id="(\w+)">([^<]*)<\/span>/gu)].map(([, id, line]) => [
      id,
      line,
    ]);
    expect(lines).toEqual([
      ["copying", "Making a copy of your chats"],
      ["updating", "Updating your chats"],
      ["checking", "Checking that your chats open"],
    ]);
    expect(Object.fromEntries(lines)).toEqual(STEP_LINES);
    expect(page).toContain(".now span:not(:target) { display: none; }");
  });

  it("#7265: a start that changes the record shows it after a second, with the step it is at", () => {
    const { slow, windows, standing } = followed();
    slow.opened();
    slow.step("copying");
    vi.advanceTimersByTime(CHANGING_START_MS - 1);
    expect(standing()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(windows.map(({ line }) => line)).toEqual(["copying"]);
    slow.step("updating");
    expect(windows[0]!.line).toBe("updating");
    slow.step("checking");
    expect(windows[0]!.line).toBe("checking");
    // Over: no line stays, and the window does.
    slow.step(null);
    expect(windows[0]!.line).toBe("");
    vi.advanceTimersByTime(SLOW_START_MS);
    expect(standing()).toBe(1);
    expect(windows).toHaveLength(1);
  });

  it("#7265: one that begins to change it later shows it at once, and one that never does has no line", () => {
    const late = followed();
    late.slow.opened();
    vi.advanceTimersByTime(CHANGING_START_MS + 1);
    expect(late.standing()).toBe(0);
    late.slow.step("copying");
    expect(late.windows[0]!.line).toBe("copying");

    const plain = followed();
    plain.slow.opened();
    vi.advanceTimersByTime(SLOW_START_MS);
    expect(plain.windows[0]!.line).toBe("");
  });

  it("#7265: the second counts from when the app's process began, and the window still waits for the engine's word", () => {
    const part = followed(true, 400);
    part.slow.opened();
    part.slow.step("copying");
    vi.advanceTimersByTime(CHANGING_START_MS - 401);
    expect(part.standing()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(part.windows.map(({ line }) => line)).toEqual(["copying"]);

    // Over before it is followed: it comes with the engine's word, and not without.
    const over = followed(true, 2_100);
    over.slow.opened();
    vi.advanceTimersByTime(500);
    expect(over.standing()).toBe(0);
    over.slow.step("copying");
    expect(over.windows.map(({ line }) => line)).toEqual(["copying"]);
  });

  it("#7265: a start that never says a step shows none sooner, however long its process has run", () => {
    const { slow, standing } = followed(true, SLOW_START_MS * 10);
    slow.opened();
    vi.advanceTimersByTime(SLOW_START_MS - 1);
    expect(standing()).toBe(0);
    slow.through(null);
    vi.advanceTimersByTime(SLOW_START_MS);
    expect(standing()).toBe(0);
  });

  it("#7265: a time that can't be right holds it back a second at most, and a second try waits anew", async () => {
    const before = followed(true, -60_000);
    before.slow.opened();
    before.slow.step("copying");
    vi.advanceTimersByTime(CHANGING_START_MS);
    expect(before.standing()).toBe(1);

    const { slow, standing } = followed(true, 9_000);
    slow.opened();
    await expect(slow.during(() => Promise.reject(new Error("No.")))).rejects.toThrow("No.");
    void slow.during(() => new Promise(() => {}));
    slow.step("copying");
    vi.advanceTimersByTime(CHANGING_START_MS - 1);
    expect(standing()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(standing()).toBe(1);
  });

  it("#7265: it stands a second at least from when it is up, if the record was changed; any other start waits for nothing", async () => {
    const { slow, windows } = followed();
    slow.opened();
    slow.step("checking");
    vi.advanceTimersByTime(CHANGING_START_MS);
    // It takes a while to draw: that is no part of its second.
    vi.advanceTimersByTime(SHOWN_MS - 100);
    windows[0]!.heard.get("ready-to-show")!();
    let seen = false;
    const wait = slow.seen().then(() => (seen = true));
    vi.advanceTimersByTime(SHOWN_MS - 1);
    await Promise.resolve();
    expect(seen).toBe(false);
    vi.advanceTimersByTime(1);
    await wait;

    const plain = followed();
    plain.slow.opened();
    vi.advanceTimersByTime(SLOW_START_MS);
    plain.windows[0]!.heard.get("ready-to-show")!();
    await plain.slow.seen();
    expect(plain.standing()).toBe(1);
  });

  it("#7265: one that isn't up yet as the app's own window can show never comes up", async () => {
    const { slow, windows, standing } = followed();
    slow.opened();
    slow.step("checking");
    vi.advanceTimersByTime(CHANGING_START_MS);
    expect(standing()).toBe(1);
    await slow.seen();
    expect(standing()).toBe(0);
    vi.advanceTimersByTime(SLOW_START_MS);
    slow.opened();
    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatchObject({ shows: 0, quiet: 0 });
  });

  it("#7265: once up it takes the keyboard from another app only when Clawtrate is opened, never by itself", () => {
    const { slow, windows, goTo } = followed();
    slow.opened();
    slow.step("copying");
    goTo("another");
    vi.advanceTimersByTime(CHANGING_START_MS);
    windows[0]!.heard.get("ready-to-show")!();
    slow.step("updating");
    vi.advanceTimersByTime(SLOW_START_MS);
    expect(windows[0]).toMatchObject({ shows: 0, quiet: 1 });
    slow.opened();
    expect(windows[0]).toMatchObject({ shows: 1, quiet: 1 });
  });

  it("#5901: a first start, with no chats to get ready, shows none however long it takes", () => {
    const { slow, windows } = followed(false);
    slow.opened();
    vi.advanceTimersByTime(SLOW_START_MS * 10);
    slow.opened();
    expect(windows).toHaveLength(0);
    expect(slow.shown()).toBe(false);
    slow.through(null);
  });

  it("#5901: opening Clawtrate again brings the same window to the front", () => {
    const { slow, windows } = followed();
    slow.opened();
    vi.advanceTimersByTime(SLOW_START_MS);
    // Not before it has something to show.
    slow.opened();
    expect(windows[0]!.shows).toBe(0);
    windows[0]!.heard.get("ready-to-show")!();
    slow.opened();
    expect(windows[0]!.shows).toBe(2);
    expect(windows).toHaveLength(1);
  });

  it("#5901: it leaves the keyboard with another app that is in front, and takes it once Clawtrate is opened again", () => {
    const { slow, windows, goTo } = followed();
    slow.opened();
    // The person goes on writing elsewhere while it loads.
    vi.advanceTimersByTime(SLOW_START_MS);
    goTo("another");
    windows[0]!.heard.get("ready-to-show")!();
    expect(windows[0]).toMatchObject({ shows: 0, quiet: 1 });
    goTo("Clawtrate");
    slow.opened();
    expect(windows[0]).toMatchObject({ shows: 1, quiet: 1 });
  });

  it("#5901: a start at login shows it only once the person opens Clawtrate", () => {
    const { slow, windows } = followed();
    vi.advanceTimersByTime(SLOW_START_MS * 10);
    expect(windows).toHaveLength(0);
    slow.opened();
    expect(windows).toHaveLength(1);
  });

  it("#5901: it goes before a failed start says why, and comes again when a second try takes long", async () => {
    const { slow, standing } = followed();
    slow.opened();
    vi.advanceTimersByTime(SLOW_START_MS);
    const failed = slow.during(() => Promise.reject(new Error("taken")));
    await expect(failed).rejects.toThrow("taken");
    expect(standing()).toBe(0);
    // While the question stands, however long.
    vi.advanceTimersByTime(SLOW_START_MS * 10);
    expect(standing()).toBe(0);
    let started!: () => void;
    const again = slow.during(() => new Promise<void>((resolve) => (started = resolve)));
    vi.advanceTimersByTime(SLOW_START_MS - 1);
    expect(standing()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(standing()).toBe(1);
    started();
    await again;
    // Until Clawtrate's own window is up.
    expect(standing()).toBe(1);
  });

  it("#5901: a window that can't be filled goes, and doesn't end the start", () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warned.mockRestore());
    const win = { on() {}, once() {}, destroy: vi.fn() };
    const none = join(tempDir("starting-window-"), "none.png");
    const slow = slowStart(
      () => win as unknown as BrowserWindow,
      none,
      () => false,
      true,
      () => true,
    );
    slow.opened();
    expect(() => vi.advanceTimersByTime(SLOW_START_MS)).not.toThrow();
    expect(warned).toHaveBeenCalledOnce();
    expect(win.destroy).toHaveBeenCalledOnce();
    slow.through(null);
  });

  it("#5901: none opens once the app is quitting", () => {
    const { slow, windows, end } = followed();
    slow.opened();
    end();
    vi.advanceTimersByTime(SLOW_START_MS);
    expect(windows).toHaveLength(0);
  });
});

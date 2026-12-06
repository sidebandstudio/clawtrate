// The packaged walk's last phase (`FIRST_RUN_THIS_MAC=1`, first-run.yml's this-mac job): after the
// first bot replied, the packaged app gives that bot this Mac, as a person would, and the runner
// shows what it can of it. Clawtrate's window is moved to the left half and a test window
// (e2e-packaged/computer/test-window.swift) sits on the right half, recording what reaches it.
//
// - The Computer row says Not set up; its press and Continue pair the node with the gateway the
//   app set up, and the row says Awake with the runner's own grants.
// - A scripted bot's click and typing land in the test window (`#computer`).
// - During a drag held across turns (`#computer-hold`), the real pill window is up: it is absent
//   from the picture the bot was sent, the bot's press on it is refused, and a real click on its
//   Stop ends the use: the button is let go.
// - The helper killed during a held drag takes the pill down, and the button is let go.
// - Quitting the app during a held drag lets go of the button.
//
// Each step says on the job's log when it starts and how it ended. A failed step records, as the
// walk's own steps do, its fixed outcome, what it was waiting for, the window's last heading, the
// row's state word and a picture where the walk's rules allow one, else why none was kept; and
// what the app's set-up said in its output meanwhile, in its fixed words only (`THIS_MAC_NOTES`:
// the permissions as the helper and the app read them, whether the app's own pairing waits, the
// node's setup code, its socket and the gateway's answer). An error's own words stay on the
// runner. this-mac.json carries the same, with the fixed check names and booleans. The bot's
// image and the desktop pictures stay on the runner. The two macOS prompts can't be seen here: the
// runner grants its job's processes both permissions itself.

import { execFile } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { isThisMacNote } from "../../packages/core/src/this-mac.ts";
import { COMPUTER_TEXT } from "../../tools/dev-gateway/src/scenarios.ts";
import {
  COMPUTER_TURN_PATH,
  type ComputerTurn,
} from "../../tools/dev-gateway/src/fake-provider.ts";

const run = promisify(execFile);

/** What the walk lends this phase. */
export type ThisMacDriver = {
  appPid: number;
  /** The packaged app's bundle, the one the walk started. */
  appPath: string;
  /**
   * How this Mac is set up: through first run's offer ("Set up" in it), or through the Computer
   * row's press after the offer was skipped. Both ways are each a run of the job's matrix.
   */
  way: "offer" | "row";
  /** First run offered this Mac once its first bot was made. */
  offered: boolean;
  /** The scripted provider's address, whose last-image route says what the model was sent. */
  providerUrl: string;
  testWindowLog: string;
  testWindowPid: number;
  raw: string;
  press(name: string): Promise<void>;
  read(): Promise<{ role: string; text: string }[]>;
  focus(): Promise<void>;
  /** Focuses the composer ("Message …"). */
  compose(): Promise<void>;
  /** What the composer holds now, or null when there is none to read. */
  composerValue(): Promise<string | null>;
  type(text: string): Promise<void>;
  enter(): Promise<void>;
  conversation(): Promise<string>;
  alive(): boolean;
  /**
   * Captures Clawtrate's window under the walk's rules: null when the picture is published, else
   * the walk's fixed reason it was kept back.
   */
  capture(file: string): Promise<string | null>;
  /** The app's own output so far (stays on the runner). */
  appOutput(): string;
  /** The walk's fixed outcome for an error the walk threw, else null. */
  outcomeOf(error: unknown): string | null;
  /** Keeps an error's own words on the runner. */
  privately(label: string, error: unknown): void;
};

export type ThisMacFinding = { check: string; ok: boolean };
export type ThisMacStep = {
  step: string;
  status: "passed" | "failed";
  seconds: number;
  outcome: string | null;
  waitingFor: string | null;
  lastHeading: string | null;
  rowSays: string | null;
  screenshot: string | null;
  /** Why no picture was kept, in the walk's fixed words, for a failed step without one. */
  pictureWithheld: string | null;
  /** What the app's set-up said during the step, in the set-up's own words only (`isThisMacNote`). */
  appSaid: string[];
  /** What the conversation showed after the step's message, in fixed terms (`conversationFacts`). */
  conversationShowed: ConversationFacts | null;
  /** What the scripted model was sent in the latest `#computer` turn (fake-provider.ts). */
  modelSaw: ComputerTurn | null;
  /** The test window's events during the step, by kind. */
  testWindowSaw: Record<string, number> | null;
  /**
   * What the window showed at the failure, from the same read as `rowSays`: the composer, a sheet
   * or dialog, the Work pane's toggle ("Hide work panel"), the pane as a drawer over the
   * conversation ("Close work panel"), and its elements' roles by count (roles only).
   */
  screenShowed: {
    composer: boolean;
    sheet: boolean;
    workPane: boolean;
    workDrawer: boolean;
    roles: Record<string, number>;
  } | null;
  /** The app's windows as the window server has them (`windowFacts`), for a picture withheld. */
  windowsShowed: WindowFacts | null;
};

export type WindowFacts = {
  appAlive: boolean;
  /** The app in front: Clawtrate, the test window, System Settings or another app. */
  frontmost: "Clawtrate" | "the test window" | "System Settings" | "another app" | null;
  /** The app's own windows on screen (its main window, and the pill while a bot uses this Mac). */
  appWindows: number;
  /** Its main window (the largest), in points, wholly on the screen or not. */
  mainWindow: { width: number; height: number; onScreen: boolean } | null;
  /** The windows in front of it that overlap it, by whose. */
  coveredBy: ("the test window" | "another app")[];
  /** The pill is up: the app's 300 by 40 panel, above every ordinary window. */
  pillUp: boolean;
};
export type ThisMacResult = {
  steps: ThisMacStep[];
  checks: ThisMacFinding[];
  /** Where "place the windows" left both windows, and the points the bot was given. */
  geometry?: Geometry | null;
  /**
   * How Clawtrate came to the front each time the phase sent keys: it already was, System
   * Events brought it, or LaunchServices did.
   */
  broughtForward?: ("already in front" | "System Events" | "LaunchServices")[];
};

/**
 * In points, from the top left of the main screen, as the window server gives them; recorded as
 * far as "place the windows" got, a failure's included.
 */
export type Geometry = {
  screen: Screen;
  /** The part of the screen no menu bar or Dock covers. */
  visible: Box | null;
  /** The space asked between the windows and from the edges. */
  gap: number;
  app: Box | null;
  /** The test window as the workflow opened it. */
  testWindowOpened: Box | null;
  /** Where it went: beside the app's window (to its right), or below it. */
  arrangement: "beside" | "below" | null;
  testWindow: Box | null;
  /** The bot's two points in the test window, in thousandths of the screen. */
  points: number[];
};

/** A step that did not see what it waited for; its words are fixed here. */
class Missed extends Error {
  readonly waitingFor: string;
  constructor(waitingFor: string) {
    super(`waited for ${waitingFor}`);
    this.waitingFor = waitingFor;
  }
}

/** The row's state words (packages/ui/src/work/ThisMacRow.tsx), as its button names them. */
const ROW_WORDS = [
  "not set up",
  "setting up",
  "needs screen recording",
  "needs accessibility",
  "needs full control",
  "couldn't set up",
  "awake",
  "working",
];
export const rowWordOf = (elements: { role: string; text: string }[]) =>
  elements
    .filter(({ role }) => role === "AXButton")
    .map(({ text }) => text.slice(text.lastIndexOf(", ") + 2))
    .find((word) => ROW_WORDS.includes(word)) ?? null;

/** The set-up's notes in the app's output after `from` (its client logs them, `[core] this-mac: …`). */
export function appNotes(output: string, from = 0): string[] {
  return [...output.slice(from).matchAll(/^\[core\] this-mac: (.+)$/gm)]
    .map(([, words]) => words!)
    .filter(isThisMacNote)
    .slice(-30);
}

/** The scenario's last words (tools/dev-gateway/src/scenarios.ts, `computer`): its run ended. */
const RUN_ENDED =
  /Used the computer: \d+ calls|Held and let go|The computer refused|The screenshot had no size|Name the points/;

/** Whether the elements show the conversation's composer ("Message …"). */
const composerIn = (elements: { role: string; text: string }[]) =>
  elements.some(({ role, text }) => /^AXText(?:Area|Field)$/.test(role) && /^Message /.test(text));

/** The window server's account of the app's windows, in fixed terms only. */
export function windowFacts(
  list: { pid: number; layer: number; bounds: Box }[],
  ids: { app: number; testWindow: number; frontmost: number | null; settings: boolean },
  screen: Screen,
  appAlive: boolean,
): WindowFacts {
  const normal = list.filter(({ layer }) => layer === 0);
  const own = normal.filter(({ pid }) => pid === ids.app);
  const main = own.reduce<(typeof own)[number] | null>(
    (big, w) =>
      !big || w.bounds.Width * w.bounds.Height > big.bounds.Width * big.bounds.Height ? w : big,
    null,
  );
  const overlaps = (a: Box, b: Box) =>
    a.X < b.X + b.Width && b.X < a.X + a.Width && a.Y < b.Y + b.Height && b.Y < a.Y + a.Height;
  // The window server lists windows front to back.
  const before = main ? normal.slice(0, normal.indexOf(main)) : [];
  const whose = (pid: number) => (pid === ids.testWindow ? "the test window" : "another app");
  return {
    appAlive,
    frontmost:
      ids.frontmost === null
        ? null
        : ids.frontmost === ids.app
          ? "Clawtrate"
          : ids.frontmost === ids.testWindow
            ? "the test window"
            : ids.settings
              ? "System Settings"
              : "another app",
    appWindows: own.length,
    pillUp: list.some(
      ({ pid, bounds }) => pid === ids.app && bounds.Width === 300 && bounds.Height === 40,
    ),
    mainWindow: main
      ? {
          width: Math.round(main.bounds.Width),
          height: Math.round(main.bounds.Height),
          onScreen:
            main.bounds.X >= 0 &&
            main.bounds.Y >= 0 &&
            main.bounds.X + main.bounds.Width <= screen.width &&
            main.bounds.Y + main.bounds.Height <= screen.height,
        }
      : null,
    coveredBy: [
      ...new Set(
        before
          .filter((w) => w.pid !== ids.app && overlaps(w.bounds, main!.bounds))
          .map((w) => whose(w.pid)),
      ),
    ],
  };
}

/**
 * The bundle LaunchServices has this process registered as, or null: `open` on that bundle then
 * brings this very process forward. A process it doesn't know would be started again.
 */
async function registeredBundle(pid: number): Promise<string | null> {
  const { stdout } = await run("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    `ObjC.import("AppKit"); const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${Math.trunc(pid)}); a.isNil() || a.bundleURL.isNil() ? "" : ObjC.unwrap(a.bundleURL.path)`,
  ]);
  return stdout.trim() || null;
}

/** The frontmost process's pid, and whether it is System Settings. */
async function frontmost(): Promise<{ pid: number | null; settings: boolean }> {
  // The workspace's frontmost application, as the system defines the app in front. System
  // Events' process list named the test window while Clawtrate's window was key and its
  // composer focused; the window server's list only gives frames and their order.
  const { stdout } = await run("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    'ObjC.import("AppKit"); const a = $.NSWorkspace.sharedWorkspace.frontmostApplication; a.isNil() ? "" : `${a.processIdentifier} ${a.bundleIdentifier.isNil() ? "" : ObjC.unwrap(a.bundleIdentifier)}`',
  ]);
  const [pid, bundle] = stdout.trim().split(" ");
  return { pid: Number(pid) || null, settings: bundle === "com.apple.systempreferences" };
}

/** The app is in front, its main window wholly on the screen, and no other window over it. */
export async function shownWhole(appPid: number): Promise<boolean> {
  const [list, front, screen] = await Promise.all([windows(), frontmost(), screenSize()]);
  const facts = windowFacts(
    list,
    { app: appPid, testWindow: -1, frontmost: front.pid, settings: front.settings },
    screen,
    true,
  );
  return (
    facts.frontmost === "Clawtrate" &&
    facts.mainWindow?.onScreen === true &&
    facts.coveredBy.length === 0
  );
}

/** The headings the walk knows; any other is recorded only as one it doesn't. */
export const KNOWN_HEADINGS: readonly RegExp[] = [
  /^Make your first bot$/,
  /^Set up your first bot$/,
  /^Connect an account$/,
  /^Where does OpenClaw run\?$/,
  /^Clawtrate didn't find OpenClaw here$/,
  /^Set up OpenClaw on this computer\?$/,
  /^Setting up OpenClaw/,
  /^Send a message to start$/,
  /^Settings$/,
  /^Gateway$/,
];

/** A failed step's last heading in fixed words: a known one as it reads, else that it was another. */
export function headingWords(text: string | null): string | null {
  if (text === null) return null;
  if (/^Where .+ works$/.test(text)) return "Where the bot works";
  return KNOWN_HEADINGS.some((known) => known.test(text)) ? text : "another heading";
}

export type ConversationFacts = {
  /** The step's own message is in the conversation. */
  messageShown: boolean;
  /**
   * The app's own step for the computer after it ("Using the computer", "Used the computer"),
   * while it is shown: once the run ends its cards fold under its run line (`runLine`).
   */
  computerStep: "using" | "used" | null;
  /** The run's line after it ("Worked for 3s · 5 actions · 4 failed"): its counts. */
  runLine: { actions: number; failed: number } | null;
  /** How the scripted run ended after it, by its last words, or null while it hasn't. */
  runEnded: "used" | "refused" | "no screenshot size" | "asked for the points" | null;
};

/** What the conversation's text shows after `message`, in fixed terms only. */
export function conversationFacts(text: string, message: string): ConversationFacts {
  const at = text.lastIndexOf(message);
  const after = at < 0 ? "" : text.slice(at + message.length);
  const ended = RUN_ENDED.exec(after)?.[0] ?? "";
  const actions = /\bWorked for [^\n]*?(\d+) actions?\b/.exec(after);
  return {
    messageShown: at >= 0,
    runLine: actions
      ? {
          actions: Number(actions[1]),
          failed: Number(/^[^\n]*?(\d+) failed\b/.exec(after.slice(actions.index))?.[1] ?? 0),
        }
      : null,
    computerStep: /Using the computer/.test(after)
      ? "using"
      : /Used the computer(?!: \d+ calls)/.test(after)
        ? "used"
        : null,
    runEnded: /^(Used the computer|Held)/.test(ended)
      ? "used"
      : ended.startsWith("The computer refused")
        ? "refused"
        : ended.startsWith("The screenshot")
          ? "no screenshot size"
          : ended.startsWith("Name the points")
            ? "asked for the points"
            : null,
  };
}

const ANSWERS: ComputerTurn["lastAnswer"][] = [
  "a tool call",
  "used",
  "refused",
  "asked for the points",
  "no screenshot size",
  "other",
];
/** The scripted model's record, only as its fixed terms: anything else is not kept. */
export function modelSawOf(turn: unknown): ComputerTurn | null {
  const t = turn as Partial<ComputerTurn> | null;
  if (
    !t ||
    !Number.isInteger(t.requests) ||
    typeof t.computerOffered !== "boolean" ||
    !Array.isArray(t.results) ||
    !t.results.every(
      (code) => typeof code === "string" && /^(answered|[A-Z][A-Z0-9_]{2,60})$/.test(code),
    ) ||
    !ANSWERS.includes(t.lastAnswer!)
  )
    return null;
  return {
    requests: t.requests!,
    computerOffered: t.computerOffered,
    results: t.results.slice(-20),
    lastAnswer: t.lastAnswer!,
  };
}

const WINDOW_KINDS = ["ready", "click", "drag", "up", "text", "key-up", "scroll"];

/** Where the workflow opens the test window, in thousandths of the screen: moved from there. */
export const TEST_WINDOW = [620, 300, 940, 560] as const;

/** Space kept between the two windows, and inside the test window's edges, in points. */
const GAP = 16;

/** Whether two boxes share any point. */
export const overlaps = (a: Box, b: Box) =>
  a.X < b.X + b.Width && b.X < a.X + a.Width && a.Y < b.Y + b.Height && b.Y < a.Y + a.Height;

/** The test window's size: what a click, a drag and a typed word need, and no more. */
export const TEST_SIZE = { Width: 320, Height: 160 };
/** The least it may be for that. */
const LEAST = { Width: 160, Height: 80 };

/**
 * Where the test window goes, in the visible part of the screen, apart from the app's window: in
 * the free strip to its right when that is wide enough, else in the one below it; null if
 * neither is. Its size is `TEST_SIZE`, or the strip's where that is smaller.
 */
export function placeFor(
  app: Box,
  visible: Box,
): { arrangement: "beside" | "below"; box: Box } | null {
  const top = visible.Y + GAP;
  const strips = [
    {
      arrangement: "beside" as const,
      X: app.X + app.Width + GAP,
      Y: Math.max(app.Y, top),
      Width: visible.X + visible.Width - (app.X + app.Width) - 2 * GAP,
      Height: visible.Y + visible.Height - Math.max(app.Y, top) - GAP,
    },
    {
      arrangement: "below" as const,
      X: visible.X + GAP,
      Y: app.Y + app.Height + GAP,
      Width: visible.Width - 2 * GAP,
      Height: visible.Y + visible.Height - (app.Y + app.Height) - 2 * GAP,
    },
  ];
  const strip = strips.find((s) => s.Width >= LEAST.Width && s.Height >= LEAST.Height);
  return strip
    ? {
        arrangement: strip.arrangement,
        box: {
          X: strip.X,
          Y: strip.Y,
          Width: Math.min(strip.Width, TEST_SIZE.Width),
          Height: Math.min(strip.Height, TEST_SIZE.Height),
        },
      }
    : null;
}

/** The part two boxes share, or null. */
export function within(a: Box, b: Box): Box | null {
  const X = Math.max(a.X, b.X);
  const Y = Math.max(a.Y, b.Y);
  const Width = Math.min(a.X + a.Width, b.X + b.Width) - X;
  const Height = Math.min(a.Y + a.Height, b.Y + b.Height) - Y;
  return Width > 0 && Height > 0 ? { X, Y, Width, Height } : null;
}

/**
 * The bot's two points, in thousandths of the screen: inside the test window, away from its edges,
 * and off every window of the app, once rounded as the scenario rounds them; null if there are none.
 * Give it the test window's part in the visible area: the borderless test window keeps its own
 * size, and may reach under the Dock.
 */
export function pointsIn(test: Box, appWindows: Box[], screen: Screen): number[] | null {
  const at = (fx: number, fy: number) => [
    Math.round(((test.X + test.Width * fx) / screen.width) * 1000),
    Math.round(((test.Y + test.Height * fy) / screen.height) * 1000),
  ];
  const points = [...at(0.3, 0.5), ...at(0.7, 0.6)];
  const fits = (mx: number, my: number) => {
    const x = (mx / 1000) * screen.width;
    const y = (my / 1000) * screen.height;
    const dot = { X: x - 2, Y: y - 2, Width: 4, Height: 4 };
    return (
      x >= test.X + 4 &&
      x <= test.X + test.Width - 4 &&
      y >= test.Y + 4 &&
      y <= test.Y + test.Height - 4 &&
      !appWindows.some((box) => overlaps(box, dot))
    );
  };
  return fits(points[0]!, points[1]!) && fits(points[2]!, points[3]!) ? points : null;
}

/**
 * A message for the scripted `computer` scenarios, which read every number after their marker
 * (tools/dev-gateway/src/scenarios.ts): the marker, one space, then the points in thousandths
 * joined by commas. Typed as spaces between them, a space reached the composer early on the
 * hosted Mac and macOS made the two in a row a period ("#computer. 700 400 860480").
 */
export const computerMessage = (marker: "#computer" | "#computer-hold", points: number[]) =>
  `${marker} ${points.join(",")}`;

type Screen = { width: number; height: number };
type Box = { X: number; Y: number; Width: number; Height: number };

async function windows(): Promise<{ pid: number; layer: number; bounds: Box }[]> {
  const { stdout } = await run("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    join(import.meta.dirname, "window-server.js"),
  ]);
  return JSON.parse(stdout) as { pid: number; layer: number; bounds: Box }[];
}

/** The main screen's part no menu bar or Dock covers, from its top left as windows are placed. */
async function visibleArea(): Promise<Box> {
  const { stdout } = await run("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    'ObjC.import("AppKit"); const s = $.NSScreen.mainScreen; const f = s.frame; const v = s.visibleFrame; JSON.stringify({ X: v.origin.x - f.origin.x, Y: f.size.height - (v.origin.y - f.origin.y) - v.size.height, Width: v.size.width, Height: v.size.height })',
  ]);
  return JSON.parse(stdout) as Box;
}

async function screenSize(): Promise<Screen> {
  const { stdout } = await run("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    'ObjC.import("AppKit"); const f = $.NSScreen.mainScreen.frame; JSON.stringify({ width: f.size.width, height: f.size.height })',
  ]);
  return JSON.parse(stdout) as Screen;
}

/** The test window's lines since `from`. */
function windowLog(path: string, from = 0): { kind: string; text?: string }[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .slice(from)
    .map((line) => JSON.parse(line) as { kind: string; text?: string });
}

/** Pixels in a BMP that `sips` wrote, as rows of [r, g, b], top first. */
function bmpPixels(bytes: Buffer): {
  width: number;
  height: number;
  at(x: number, y: number): number[];
} {
  const offset = bytes.readUInt32LE(10);
  const width = bytes.readInt32LE(18);
  const signed = bytes.readInt32LE(22);
  const height = Math.abs(signed);
  const bytesPer = bytes.readUInt16LE(28) / 8;
  const stride = Math.ceil((width * bytesPer) / 4) * 4;
  return {
    width,
    height,
    at: (x, y) => {
      const row = signed > 0 ? height - 1 - y : y;
      const i = offset + row * stride + x * bytesPer;
      return [bytes[i + 2]!, bytes[i + 1]!, bytes[i]!];
    },
  };
}

/** How many pixels of the pill's red Stop are in a box of an image file, scaled to its size. */
async function redIn(file: string, box: Box, screen: Screen, dir: string): Promise<number> {
  const bmp = join(dir, `${file.split("/").at(-1)}.bmp`);
  await run("/usr/bin/sips", ["-s", "format", "bmp", file, "--out", bmp]);
  const image = bmpPixels(readFileSync(bmp));
  const sx = image.width / screen.width;
  const sy = image.height / screen.height;
  let red = 0;
  for (let y = Math.floor(box.Y * sy); y < Math.min(image.height, (box.Y + box.Height) * sy); y++)
    for (let x = Math.floor(box.X * sx); x < Math.min(image.width, (box.X + box.Width) * sx); x++) {
      const [r, g, b] = image.at(x, y);
      if (r! > 170 && g! < 120 && b! < 120) red += 1;
    }
  return red;
}

export async function thisMacPhase(d: ThisMacDriver): Promise<ThisMacResult> {
  const checks: ThisMacFinding[] = [];
  const steps: ThisMacStep[] = [];
  const note = (check: string, ok: boolean) => {
    checks.push({ check, ok });
    console.log(`this-mac: ${ok ? "ok  " : "FAIL"} ${check}`);
    return ok;
  };
  /** A check the step cannot go on without. */
  const need = (check: string, ok: boolean, waitingFor: string) => {
    if (!note(check, ok)) throw new Missed(waitingFor);
  };
  const until = async (ready: () => boolean | Promise<boolean>, seconds: number) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500))
      if (await ready()) return true;
    return false;
  };
  /** The `#computer` message the running step sent, for what came after it. */
  let sentNow: string | null = null;
  /** What the phase is doing with the driver, in its own words, for an action that fails. */
  let acting: string | null = null;
  const act = async <T>(said: string, action: () => Promise<T>): Promise<T> => {
    acting = said;
    const done = await action();
    acting = null;
    return done;
  };
  const press = (name: string, said = `"${name}"`) =>
    act(`the press of ${said}`, () => d.press(name));
  /**
   * Clawtrate in front, as the window server says, before any key goes: macOS brings an app to the
   * front after it is asked, not as it is asked, and a bot's click leaves the test window in front.
   */
  const inFront = async (seconds: number) =>
    until(async () => (await frontmost().catch(() => null))?.pid === d.appPid, seconds);
  const broughtForward: NonNullable<ThisMacResult["broughtForward"]> = [];
  const toFront = async () => {
    if (await inFront(0.1)) return void broughtForward.push("already in front");
    // System Events first; macOS may not let it take the front from the app a bot clicked.
    await act("bringing Clawtrate to the front", () => d.focus());
    if (await inFront(1)) return void broughtForward.push("System Events");
    // LaunchServices, as the Dock does: `open` on the bundle this very process is registered as
    // brings it forward and starts nothing, since that bundle is running. Never on a bundle it
    // has this process under another name, or none: that would start a second app.
    const bundle = await registeredBundle(d.appPid).catch(() => null);
    const ours = bundle !== null && realpathSync(bundle) === realpathSync(d.appPath) && d.alive();
    need("Clawtrate is running as its own bundle", ours, "Clawtrate as its own bundle");
    for (let tries = 0; tries < 5; tries++) {
      await act("bringing Clawtrate to the front through LaunchServices", () =>
        run("/usr/bin/open", [d.appPath]),
      );
      if (await inFront(2)) return void broughtForward.push("LaunchServices");
    }
    need("Clawtrate is in front before keys are sent", false, "Clawtrate in front");
  };
  /** One step, logged as it starts and ends; the phase stops at the first that fails. */
  const step = async (name: string, body: () => Promise<void>) => {
    const at = Date.now();
    const said = d.appOutput().length;
    const logged = windowLog(d.testWindowLog).length;
    const seconds = () => Math.round((Date.now() - at) / 100) / 10;
    console.log(`this-mac: start ${name}`);
    sentNow = null;
    acting = null;
    try {
      await body();
    } catch (error) {
      d.privately(`this-mac ${name}`, error);
      const seen = d.alive() ? await d.read().catch(() => []) : [];
      const file = `this-mac-${String(steps.length + 1).padStart(2, "0")}.png`;
      // Clawtrate brought forward first, so the picture shows it whole if the rules allow one.
      if (d.alive()) await d.focus().catch(() => {});
      const withheld = d.alive()
        ? await d.capture(file).catch(() => "capture-failed")
        : "app-stopped";
      const failed: ThisMacStep = {
        step: name,
        status: "failed",
        seconds: seconds(),
        outcome: error instanceof Missed ? "missed" : (d.outcomeOf(error) ?? "error"),
        waitingFor: error instanceof Missed ? error.waitingFor : acting,
        lastHeading: headingWords(
          seen.findLast(({ role, text }) => role === "AXHeading" && text && !/^\d+$/.test(text))
            ?.text ?? null,
        ),
        rowSays: rowWordOf(seen),
        screenshot: withheld === null ? file : null,
        pictureWithheld: withheld,
        appSaid: appNotes(d.appOutput(), said),
        conversationShowed: sentNow
          ? conversationFacts(await d.conversation().catch(() => ""), sentNow)
          : null,
        modelSaw: sentNow
          ? await fetch(`${d.providerUrl}${COMPUTER_TURN_PATH}`, {
              signal: AbortSignal.timeout(3000),
            })
              .then(async (answer) => modelSawOf(((await answer.json()) as { turn: unknown }).turn))
              .catch(() => null)
          : null,
        testWindowSaw: Object.fromEntries(
          WINDOW_KINDS.map(
            (kind) =>
              [
                kind,
                windowLog(d.testWindowLog, logged).filter((e) => e.kind === kind).length,
              ] as const,
          ).filter(([, count]) => count > 0),
        ),
        screenShowed: d.alive()
          ? {
              composer: composerIn(seen),
              sheet: seen.some(({ role }) => role === "AXSheet" || role === "AXDialog"),
              workPane: seen.some(({ text }) => text === "Hide work panel"),
              workDrawer: seen.some(({ text }) => text === "Close work panel"),
              roles: seen.reduce<Record<string, number>>((count, { role }) => {
                if (/^AX[A-Za-z]{1,40}$/.test(role)) count[role] = (count[role] ?? 0) + 1;
                return count;
              }, {}),
            }
          : null,
        windowsShowed: await Promise.all([windows(), frontmost().catch(() => null)])
          .then(([list, front]) =>
            windowFacts(
              list,
              {
                app: d.appPid,
                testWindow: d.testWindowPid,
                frontmost: front?.pid ?? null,
                settings: front?.settings ?? false,
              },
              screen,
              d.alive(),
            ),
          )
          .catch(() => null),
      };
      steps.push(failed);
      const { step: _, status: __, ...detail } = failed;
      console.log(`this-mac: failed ${name} ${JSON.stringify(detail)}`);
      throw new Missed(name);
    }
    steps.push({
      step: name,
      status: "passed",
      seconds: seconds(),
      outcome: null,
      waitingFor: null,
      lastHeading: null,
      rowSays: null,
      screenshot: null,
      pictureWithheld: null,
      // A step that passed says what the set-up said during it too.
      appSaid: appNotes(d.appOutput(), said),
      conversationShowed: null,
      modelSaw: null,
      testWindowSaw: null,
      screenShowed: null,
      windowsShowed: null,
    });
    console.log(`this-mac: passed ${name} (${seconds()} s)`);
  };
  /**
   * Whether the message shows in the window as typed: from the window's own read, which takes a
   * moment where the conversation's dump, child by child, takes many seconds on a long one.
   */
  const typedAsSent = async (message: string) =>
    need(
      "the message was sent as typed",
      (await until(
        async () =>
          (await d.read()).some(({ role, text }) => role === "AXStaticText" && text === message),
        10,
      )) ||
        // Once, the conversation's own dump, should the window read it in pieces.
        conversationFacts(await d.conversation().catch(() => ""), message).messageShown,
      "the message as typed",
    );
  const send = async (message: string, checkNow = true) => {
    sentNow = message;
    await toFront();
    // The driver's compose finds nothing silently: typing would go wherever focus is.
    need("the conversation's composer is there", composerIn(await d.read()), "the composer");
    await act("focusing the composer", () => d.compose());
    // The marker and its one space, then the rest: no run of keys for macOS to reorder across it.
    const space = message.indexOf(" ") + 1;
    await act("typing the message", () => d.type(message.slice(0, space)));
    await act("typing the message", () => d.type(message.slice(space)));
    await act("sending the message", () => d.enter());
    if (checkNow) await typedAsSent(message);
  };
  /** The conversation after the step's own message: an earlier run's words never count. */
  const afterSent = async () => {
    const text = await d.conversation().catch(() => "");
    const at = sentNow === null ? -1 : text.lastIndexOf(sentNow);
    return at < 0 ? "" : text.slice(at + sentNow!.length);
  };
  const reply = async (pattern: RegExp, seconds: number) =>
    until(async () => pattern.test(await afterSent()), seconds);
  const pillOf = async () =>
    (await windows()).find(
      (w) => w.pid === d.appPid && w.bounds.Width === 300 && w.bounds.Height === 40,
    )?.bounds ?? null;
  /** A key to Clawtrate: the front app read and the key sent in one script, nothing between. */
  const keyToClawtrate = (said: string, key: string) =>
    act(said, async () => {
      const { stdout } = await run("/usr/bin/osascript", [
        "-l",
        "JavaScript",
        "-e",
        `ObjC.import("AppKit"); const front = $.NSWorkspace.sharedWorkspace.frontmostApplication; if (front.isNil() || front.processIdentifier !== ${Math.trunc(d.appPid)}) "not in front"; else { Application("System Events").keystroke("${key}", { using: "command down" }); "sent" }`,
      ]);
      return stdout.trim();
    });
  /** A new task for the bot (Command-T), its conversation empty and its composer there. */
  const newTask = async (label: string) => {
    await toFront();
    need(
      `${label}: Command-T went to Clawtrate in front`,
      (await keyToClawtrate("opening a new task", "t")) === "sent",
      "Clawtrate in front",
    );
    need(
      `${label}: a new task opens, its conversation empty and its composer there`,
      await until(async () => {
        const seen = await d.read().catch(() => []);
        return composerIn(seen) && !seen.some(({ text }) => text.startsWith("#computer"));
      }, 30),
      "the new task",
    );
  };
  /** A finished run's own line under its message: "Worked for …" or "Stopped after …". */
  const RUN_LINE = /\b(?:Worked for|Stopped after) \d+s\b/;
  /** The run is over, however it ended: its line, or the scenario's last words (refused too). */
  const runOver = (text: string) => RUN_LINE.test(text) || RUN_ENDED.test(text);
  /**
   * A drag held across turns: the pill is up during it, `act` runs, and the button is let go. Each
   * starts from a task of its own and ends once its bot's run has (`last`: the app is gone), so no
   * step inherits another's frames, history, held button or a run still going. With `readAfter`,
   * the message is checked as typed once the button is let go, so nothing but `act` takes the
   * hold's 20 seconds.
   */
  const held = async (
    label: string,
    act: (pill: Box) => Promise<void>,
    { readAfter = false, last = false } = {},
  ) => {
    await newTask(label);
    const from = windowLog(d.testWindowLog).length;
    const message = computerMessage("#computer-hold", geometry!.points);
    // The hold lasts 20 seconds: the pill is looked for at once, then the message is checked,
    // before the step's own action (Stop, the helper's end, the app's quit).
    const out = d.appOutput().length;
    await send(message, false);
    // DIAGNOSTIC (#1895, to be removed): when the pill, the notes and the test window's events
    // first show, in ms after the message was sent.
    const t0 = Date.now();
    const timeline: Record<string, number> = {};
    const pillIds = new Set<number>();
    let sampledPill: Box | null = null;
    let sampling = true;
    const sampler = (async () => {
      while (sampling && Date.now() - t0 < 90_000) {
        const list = (await windows()) as unknown as { pid: number; bounds: Box; id: number }[];
        const at = Date.now() - t0;
        const found = list.find(
          (w) => w.pid === d.appPid && w.bounds.Width === 300 && w.bounds.Height === 40,
        );
        if (found) {
          timeline["pill seen"] ??= at;
          pillIds.add(found.id);
          sampledPill = found.bounds;
        } else if (timeline["pill seen"] !== undefined) timeline["pill not seen again"] ??= at;
        for (const e of windowLog(d.testWindowLog, from)) timeline[`window ${e.kind}`] ??= at;
        for (const note of appNotes(d.appOutput(), out)) timeline[note] ??= at;
        for (const [line] of d
          .appOutput()
          .slice(out)
          .matchAll(/^\[pill\] (?:made|loaded|ready|shown)$/gm))
          timeline[line] ??= at;
        await sleep(50);
      }
    })();
    need(
      `${label}: the bot's drag reached the test window`,
      await until(() => windowLog(d.testWindowLog, from).some((e) => e.kind === "drag"), 90),
      "the drag in the test window",
    );
    const firstRead = await pillOf();
    timeline["check's first read"] = Date.now() - t0;
    await until(() => timeline["pill seen"] !== undefined, 15);
    sampling = false;
    await sampler;
    console.log(
      `this-mac: timing ${label} ${JSON.stringify({ firstReadFound: firstRead !== null, pillWindows: pillIds.size, timeline: Object.entries(timeline).sort(([, a], [, b]) => a - b) })}`,
    );
    const pill = firstRead ?? (sampledPill as Box | null);
    need(
      `${label}: the drag is still held when the pill is looked for`,
      !windowLog(d.testWindowLog, from).some((e) => e.kind === "up"),
      "the drag still held",
    );
    need(`${label}: the pill is up during the held drag`, pill !== null, "the pill window");
    if (!readAfter) await typedAsSent(message);
    await act(pill!);
    need(
      `${label}: the button is let go`,
      await until(() => windowLog(d.testWindowLog, from).some((e) => e.kind === "up"), 30),
      "the button's release in the test window",
    );
    if (readAfter) await typedAsSent(message);
    if (!last)
      need(
        `${label}: the bot's run ends`,
        await until(async () => runOver(await afterSent()), 60),
        "the bot's run to end",
      );
    return pill!;
  };

  let screen: Screen = { width: 0, height: 0 };
  let shown: Box | null = null;
  let geometry: Geometry | null = null;
  /** The app's own windows and the test window's, as the window server has them now. */
  const frames = async () => {
    const list = (await windows()).filter(({ layer }) => layer === 0);
    return {
      app: list.filter(({ pid }) => pid === d.appPid).map(({ bounds }) => bounds),
      test: list.find(({ pid }) => pid === d.testWindowPid)?.bounds ?? null,
    };
  };
  const largest = (boxes: Box[]) =>
    boxes.reduce<Box | null>(
      (big, b) => (!big || b.Width * b.Height > big.Width * big.Height ? b : big),
      null,
    );
  try {
    // Clawtrate on the left, the test window beside it with no overlap, both as the window server
    // has them: the app keeps a width of its own (its window's minimum), so it is read, not assumed.
    await step("place the windows", async () => {
      screen = await screenSize();
      const visible = await visibleArea().catch(() => null);
      const area = visible ?? { X: 0, Y: 25, Width: screen.width, Height: screen.height - 25 };
      geometry = {
        screen,
        visible,
        gap: GAP,
        app: null,
        testWindowOpened: null,
        arrangement: null,
        testWindow: null,
        points: [],
      };
      // Clawtrate's window to the visible area's top left, at half of it: it keeps its own
      // minimum (900 by 560), so what it took is read, not assumed.
      await run("/usr/bin/osascript", [
        "-e",
        `tell application "System Events" to tell (first process whose unix id is ${d.appPid})
          set position of front window to {${Math.round(area.X)}, ${Math.round(area.Y)}}
          set size of front window to {${Math.round(area.Width / 2)}, ${Math.round(area.Height / 2)}}
        end tell`,
      ]);
      const before = await frames();
      const app = largest(before.app);
      geometry.app = app;
      geometry.testWindowOpened = before.test;
      need("Clawtrate's window is on the screen", app !== null, "Clawtrate's window");
      need("the test window is on the screen", before.test !== null, "the test window");
      const place = placeFor(app!, area);
      geometry.arrangement = place?.arrangement ?? null;
      need(
        "there is room for the test window beside or below Clawtrate's",
        place !== null,
        "room beside or below Clawtrate's window",
      );
      await run("/usr/bin/osascript", [
        "-e",
        `tell application "System Events" to tell (first process whose unix id is ${d.testWindowPid})
          set position of window 1 to {${Math.round(place!.box.X)}, ${Math.round(place!.box.Y)}}
          set size of window 1 to {${Math.round(place!.box.Width)}, ${Math.round(place!.box.Height)}}
        end tell`,
      ]).catch((error: unknown) => d.privately("this-mac moving the test window", error));
      const after = await frames();
      const test = after.test;
      geometry.app = largest(after.app);
      geometry.testWindow = test;
      need(
        "the test window is beside or below Clawtrate's, apart from it",
        test !== null &&
          test.X >= 0 &&
          test.X + test.Width <= screen.width &&
          !after.app.some((box) => overlaps(box, test)),
        "the test window apart from Clawtrate's",
      );
      const inView = within(test!, area);
      const points = inView ? pointsIn(inView, after.app, screen) : null;
      geometry.points = points ?? [];
      need(
        "a point in the test window off Clawtrate's windows",
        points !== null,
        "points in the test window",
      );
    });

    // The Work pane's Computer tab, the pane opened first when it is closed.
    const row = async () =>
      (await d.read()).find(({ role, text }) => role === "AXButton" && /, not set up$/.test(text));
    await step("open the Computer tab", async () => {
      // A new person meets first run's offer of this Mac once the first bot is made.
      need("first run offered this Mac after the first bot", d.offered, "first run's offer");
      if (!(await d.read()).some(({ text }) => text === "Hide work panel"))
        await press("Show work panel");
      // The pane's tabs are tabs to Accessibility (AXRadioButton): pressed once one is there.
      need(
        "the Work pane's Computer tab is there",
        await until(
          async () =>
            (await d.read()).some(
              ({ role, text }) => role === "AXRadioButton" && /^Computer(?:,|$)/.test(text),
            ),
          10,
        ),
        "the Computer tab",
      );
      await press("Computer");
      if (d.way === "row")
        need(
          "the Computer row says Not set up after the offer was skipped",
          await until(async () => !!(await row()), 30),
          "the row saying Not set up",
        );
    });

    // Set up by first run's offer, its "Set up" pressed then; else by the row's press and
    // Continue. Either pairs the node with the gateway the app set up: Awake.
    await step("set this Mac up", async () => {
      if (d.way === "row") {
        await press((await row())!.text, "the row");
        await press("Continue");
      }
      need(
        d.way === "offer"
          ? "the offer's Set up pairs the node and the row says Awake"
          : "the row's press pairs the node and the row says Awake",
        // The row's button is named "<name>, awake" (ThisMacRow.tsx): its word is read from there.
        await until(async () => rowWordOf(await d.read()) === "awake", 90),
        "the row saying Awake",
      );
    });

    // Back to the conversation. Below the Work pane's docking width (layout.ts, DOCK_FROM) the pane
    // is a drawer over it, and what is behind is inert, the composer included: closed, as a person
    // would, with its own Close.
    await step("back to the conversation", async () => {
      if (!composerIn(await d.read())) await press("Close work panel");
      need(
        "the conversation's composer is back",
        await until(async () => composerIn(await d.read()), 10),
        "the composer",
      );
    });

    // A click and typing land in the test window.
    await step("a bot clicks and types", async () => {
      const from = windowLog(d.testWindowLog).length;
      await send(computerMessage("#computer", geometry!.points));
      need("the bot's run ends", await reply(RUN_ENDED, 120), "the bot's reply");
      need(
        "the bot's run used the computer",
        conversationFacts(await d.conversation().catch(() => ""), sentNow!).runEnded === "used",
        "a run that used the computer",
      );
      const used = windowLog(d.testWindowLog, from);
      need(
        "the bot's click landed in the test window",
        used.some((e) => e.kind === "click"),
        "the click in the test window",
      );
      need(
        "the bot's typing landed in the test window",
        used
          .filter((e) => e.kind === "text")
          .map((e) => e.text)
          .join("") === COMPUTER_TEXT,
        "the typing in the test window",
      );
    });

    // A press on Clawtrate's own window, on purpose: the helper's guard refuses it, a rule the walk
    // holds. Its middle, in thousandths of the screen, as the bot is given points.
    await step("a bot's press on Clawtrate's own window", async () => {
      const app = geometry!.app!;
      const middle = [
        Math.round(((app.X + app.Width / 2) / screen.width) * 1000),
        Math.round(((app.Y + app.Height / 2) / screen.height) * 1000),
      ];
      const said = d.appOutput().length;
      const from = windowLog(d.testWindowLog).length;
      await send(computerMessage("#computer", [...middle, ...middle]));
      need("the bot's run ends", await reply(RUN_ENDED, 120), "the bot's reply");
      need(
        "the click on Clawtrate's own window is refused by its window guard",
        appNotes(d.appOutput(), said).includes(
          "the node refused computer.act left_click: COMPUTER_REFUSED, the point is on Clawtrate's own window",
        ),
        "the window guard's refusal",
      );
      // Clawtrate stayed in front, so the bot's typing is refused too: it would go into
      // Clawtrate's own composer, which sends as the person.
      need(
        "the bot's typing is refused while Clawtrate is in front",
        appNotes(d.appOutput(), said).includes(
          "the node refused computer.act type: COMPUTER_REFUSED, Clawtrate is in front for typing",
        ),
        "the typing guard's refusal",
      );
      const held = await d.composerValue().catch(() => null);
      need("Clawtrate's composer is empty after the bot's run", held === "", "an empty composer");
      need(
        "nothing the bot typed is in Clawtrate's window",
        !(held ?? "").includes(COMPUTER_TEXT) &&
          !(await d.read()).some(({ text }) => text.includes(COMPUTER_TEXT)),
        "Clawtrate's window without the bot's words",
      );
      need(
        "and nothing reached the test window",
        windowLog(d.testWindowLog, from).every((e) => e.kind !== "click" && e.kind !== "text"),
        "nothing in the test window",
      );
    });

    // During a held drag: the pill is up, absent from the bot's picture, and its Stop ends the use.
    await step("Stop on the pill during a held drag", async () => {
      shown = await held("Stop", async (pill) => {
        // What the model was sent with the pill up: the wait's own screenshot comes after it.
        await sleep(4000);
        const shot = join(d.raw, "this-mac-desktop.png");
        await run("/usr/sbin/screencapture", ["-x", shot]);
        const answer = (await (await fetch(`${d.providerUrl}/scripted/last-image`)).json()) as {
          image: string | null;
        };
        const seen = join(d.raw, "this-mac-bot-saw.jpg");
        if (answer.image) writeFileSync(seen, Buffer.from(answer.image.split(",")[1]!, "base64"));
        need(
          "the pill is on the screen",
          (await redIn(shot, pill, screen, d.raw)) > 50,
          "the pill's red Stop on the screen",
        );
        need(
          "the pill is absent from the picture the bot was sent",
          answer.image !== null && (await redIn(seen, pill, screen, d.raw)) === 0,
          "a picture without the pill",
        );
        // A real click on the pill's Stop, near its right end.
        await act("clicking the pill's Stop", () =>
          run("/usr/bin/osascript", [
            "-e",
            `tell application "System Events" to click at {${Math.round(pill.X + pill.Width - 30)}, ${Math.round(pill.Y + pill.Height / 2)}}`,
          ]),
        );
        need(
          "Stop takes the pill down",
          await until(async () => (await pillOf()) === null, 10),
          "the pill to go",
        );
      });
    });

    // The bot's own press on the pill is refused: the pill is one of Clawtrate's windows. Its run
    // takes the computer with a screenshot, which brings the pill up where it was during the drag
    // (the window server's place for it), then clicks its middle.
    await step("the bot's press on the pill", async () => {
      const pill = shown!;
      const middle = [
        Math.round(((pill.X + pill.Width / 2) / screen.width) * 1000),
        Math.round(((pill.Y + pill.Height / 2) / screen.height) * 1000),
      ];
      const from = windowLog(d.testWindowLog).length;
      await send(computerMessage("#computer", [...middle, ...middle]));
      need(
        "the bot's press on the pill is refused",
        await reply(/that point is on Clawtrate's own window/, 120),
        "the refusal in the bot's reply",
      );
      need(
        "and nothing reached the test window",
        windowLog(d.testWindowLog, from).every((e) => e.kind !== "click" && e.kind !== "text"),
        "nothing in the test window",
      );
    });

    // The Dock brings the conversation back while a bot uses this Mac: with the main window
    // closed and the pill up, Clawtrate activated as the Dock does it (LaunchServices, the bundle
    // this very process is) opens its main window again, and the bot's use goes on.
    //
    // While the drag is held, only what the hold is for is done, from the window server's own
    // lists: the window's reads (the message as typed, the conversation back) come once the button
    // is let go.
    await step("the Dock brings the window back during a held drag", async () => {
      const from = windowLog(d.testWindowLog).length;
      const mainWindow = async () => largest((await frames()).app);
      await held(
        "the Dock",
        async () => {
          await toFront();
          need(
            "Command-W went to Clawtrate in front",
            (await keyToClawtrate("closing the main window", "w")) === "sent",
            "Clawtrate in front",
          );
          need(
            "the main window is closed while the pill is up",
            await until(async () => (await mainWindow()) === null && (await pillOf()) !== null, 10),
            "the main window closed",
          );
          const bundle = await registeredBundle(d.appPid).catch(() => null);
          need(
            "Clawtrate is running as its own bundle",
            bundle !== null && realpathSync(bundle) === realpathSync(d.appPath),
            "Clawtrate as its own bundle",
          );
          await act("activating Clawtrate as the Dock does", () =>
            run("/usr/bin/open", [d.appPath]),
          );
          need(
            "the Dock brings the main window back while the pill is up",
            await until(async () => (await mainWindow()) !== null, 20),
            "the main window back",
          );
          need(
            "and the bot's use goes on",
            (await pillOf()) !== null &&
              !windowLog(d.testWindowLog, from).some((e) => e.kind === "up"),
            "the use going on",
          );
          // Back where "place the windows" put it, so the later steps' points stay off it.
          const { app } = geometry!;
          await act("placing the main window again", () =>
            run("/usr/bin/osascript", [
              "-e",
              `tell application "System Events" to tell (first process whose unix id is ${d.appPid})
                repeat with candidate in windows
                  if (item 1 of (size of candidate as list)) > 400 then
                    set position of candidate to {${Math.round(app!.X)}, ${Math.round(app!.Y)}}
                    set size of candidate to {${Math.round(app!.Width)}, ${Math.round(app!.Height)}}
                  end if
                end repeat
              end tell`,
            ]),
          );
          const placed = await frames();
          need(
            "the main window is back where it was, apart from the test window",
            placed.test !== null && !placed.app.some((box) => overlaps(box, placed.test!)),
            "the main window apart from the test window",
          );
        },
        { readAfter: true },
      );
      need(
        "the reopened window shows the conversation, its composer there",
        await until(async () => composerIn(await d.read()), 20),
        "the conversation back",
      );
    });

    // The helper ended during a held drag takes the pill down, and the button is let go.
    await step("the helper ends during a held drag", async () => {
      await held("the helper ends", async () => {
        const { stdout } = await run("/bin/ps", ["-axo", "pid=,ppid=,comm="]);
        const helper = stdout
          .split("\n")
          .map((line) => line.trim().split(/\s+/))
          .find(
            ([, ppid, comm]) =>
              Number(ppid) === d.appPid && comm?.endsWith("/Contents/Helpers/ClawtrateComputer"),
          );
        need("the app's helper is found among its own children", !!helper, "the app's helper");
        // The app's own child, by the pid ps gave for that exact path under this app: nothing else.
        process.kill(Number(helper![0]), "SIGKILL");
        need(
          "the helper's end takes the pill down",
          await until(async () => (await pillOf()) === null, 10),
          "the pill to go",
        );
      });
    });

    // Quitting during a held drag lets go of the button.
    await step("quit during a held drag", async () => {
      await held(
        "quitting",
        async () => {
          await toFront();
          // The front app read and the keys sent in one script: nothing can come between.
          const sent = await act("pressing Command-Q", async () => {
            const { stdout } = await run("/usr/bin/osascript", [
              "-l",
              "JavaScript",
              "-e",
              `ObjC.import("AppKit"); const front = $.NSWorkspace.sharedWorkspace.frontmostApplication; if (front.isNil() || front.processIdentifier !== ${Math.trunc(d.appPid)}) "not in front"; else { Application("System Events").keystroke("q", { using: "command down" }); "sent" }`,
            ]);
            return stdout.trim();
          });
          need("Command-Q went to Clawtrate in front", sent === "sent", "Clawtrate in front");
          need("the app quits", await until(() => !d.alive(), 30), "the app to quit");
        },
        { last: true },
      );
    });
  } catch (error) {
    if (!(error instanceof Missed)) throw error;
  }
  console.log(`this-mac: geometry ${JSON.stringify(geometry)}`);
  return { steps, checks, geometry, broughtForward };
}

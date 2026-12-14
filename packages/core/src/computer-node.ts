// This computer as a bot's computer: Clawtrate pairs itself with the gateway as a node of its own
// (a key of its own, apart from its operator's) that declares the `computer` and `screen`
// capabilities, and answers OpenClaw's `screen.snapshot` and `computer.act` (Computer Use contract
// version 2) with a screenshot of this computer and input into it. The native part, `Hands`, only
// captures, lists windows and posts events (its source, `computer.swift`, left the app in #2509);
// everything a bot may or may not do is decided here:
//
// - nothing is accepted while the screen is locked or its state is unknown;
// - input whose point lands on one of Clawtrate's own windows is refused, and so is typing while
//   Clawtrate is the app in front; Clawtrate's windows are left out of every screenshot;
// - one execution uses the computer at a time, and any other is told it is busy;
// - a missing permission is answered with its code and reported to the host;
// - `stop` ends the current use at once: the event under way is the last, everything held is
//   released, and that execution is refused from then on.
//
// The execution ownership, the coordinate and frame checks, the input sequences and the modifier
// words are ported from OpenClaw v2026.10.6 (src/plugins/computer-use-registration.ts and the macOS
// app's ComputerScreenActionExecutor.swift and ScreenSnapshotService.swift), under its licence:
//
//   MIT License
//
//   Copyright (c) 2026 OpenClaw Foundation
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.

import {
  GatewayBrowserDeviceAuthLifecycle,
  GatewayProtocolClient,
  type EventFrame,
  type GatewayBrowserDeviceAuthPlan,
  type GatewayProtocolSocketHandlers,
} from "@openclaw/gateway-client/browser";
import { PROTOCOL_VERSION } from "@openclaw/gateway-protocol/version";
import { fromBase64, randomId } from "./bytes.ts";
import type { DeviceSigner, KeyValueStore, WebSocketFactory } from "./host.ts";

// The contract ----------------------------------------------------------------------------------

export const COMPUTER_CAPS = ["computer", "screen"] as const;
export const COMPUTER_COMMANDS = ["computer.act", "screen.snapshot"] as const;
/** Every action this computer does: the contract's version 1 set, screen only. */
export const COMPUTER_ACTIONS = [
  "screenshot",
  "left_click",
  "right_click",
  "middle_click",
  "double_click",
  "triple_click",
  "mouse_move",
  "left_click_drag",
  "left_mouse_down",
  "left_mouse_up",
  "scroll",
  "type",
  "key",
  "hold_key",
  "wait",
] as const;

/** The `computerUse` a node connect declares: what this computer can do and nothing more. */
export function computerDescriptor(generation: string) {
  return {
    contractVersion: 2 as const,
    provider: { id: "clawtrate-mac", label: "Clawtrate", generation },
    actions: [...COMPUTER_ACTIONS],
    targets: ["screen"],
    deliveryModes: ["foreground"],
    observations: ["image"],
    features: { recording: false, agentCursor: false, multiDisplay: false },
  };
}

/** A refusal in the node's own words: `code` is the gateway's, `message` starts with ours. */
export class ComputerRefusal extends Error {
  readonly code: "INVALID_REQUEST" | "UNAVAILABLE";
  constructor(code: "INVALID_REQUEST" | "UNAVAILABLE", message: string) {
    super(message);
    this.code = code;
  }
}
const invalid = (words: string) => new ComputerRefusal("INVALID_REQUEST", words);
const unavailable = (words: string) => new ComputerRefusal("UNAVAILABLE", words);

export const REFUSALS = {
  locked: () =>
    unavailable("COMPUTER_DESKTOP_LOCKED: unlock this Mac through its normal login screen"),
  unknown: () =>
    unavailable("COMPUTER_DESKTOP_UNKNOWN: the Mac could not verify its logged-in desktop session"),
  busy: () => unavailable("COMPUTER_HOST_BUSY: another provider execution owns this computer"),
  stopped: () =>
    unavailable("COMPUTER_EXECUTION_CLOSED: the person at this Mac stopped this use of it"),
  screen: () =>
    unavailable("SCREEN_RECORDING_REQUIRED: grant Screen Recording permission to Clawtrate"),
  accessibility: () =>
    unavailable("ACCESSIBILITY_REQUIRED: grant Accessibility permission to Clawtrate"),
  postEvent: () =>
    unavailable(
      "POST_EVENT_REQUIRED: macOS denied Event Posting access; re-grant Clawtrate under System Settings → Privacy & Security → Accessibility",
    ),
  ownWindow: () => unavailable("COMPUTER_REFUSED: that point is on Clawtrate's own window"),
  ownFocus: () =>
    unavailable(
      "COMPUTER_REFUSED: Clawtrate is the app in front; click the app to type into first",
    ),
  unchecked: () =>
    unavailable("COMPUTER_REFUSED: this Mac could not check that the input would miss Clawtrate"),
  noPill: () =>
    unavailable(
      "COMPUTER_REFUSED: this Mac could not show the person its Stop, so it sent no input",
    ),
};

const EXECUTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
/** Fields every act may carry, then each action's own (the contract's closed objects). */
const COMMON = ["action", "executionId", "screenIndex", "refWidth"];
const REFERENCES = ["windowRef", "elementRef", "observationId", "deliveryMode"];
const POINTER = "displayFrameId x y";
const FIELDS: Record<string, string> = {
  left_click: `${POINTER} modifiers`,
  right_click: `${POINTER} modifiers`,
  middle_click: `${POINTER} modifiers`,
  double_click: `${POINTER} modifiers`,
  triple_click: `${POINTER} modifiers`,
  mouse_move: `${POINTER} modifiers`,
  left_click_drag: `${POINTER} fromX fromY durationMs`,
  left_mouse_down: `${POINTER} modifiers`,
  left_mouse_up: `${POINTER} modifiers`,
  scroll: `${POINTER} modifiers scrollDirection scrollAmount`,
  type: "text",
  key: "keys",
  hold_key: "keys durationMs",
};
const NUMBERS = new Set(["x", "y", "fromX", "fromY"]);
const COUNTS = new Set(["screenIndex", "refWidth", "durationMs", "scrollAmount"]);

export type ActParams = {
  action: string;
  executionId?: string;
  screenIndex?: number;
  refWidth?: number;
  displayFrameId?: string;
  x?: number;
  y?: number;
  fromX?: number;
  fromY?: number;
  durationMs?: number;
  modifiers?: string;
  scrollDirection?: "up" | "down" | "left" | "right";
  scrollAmount?: number;
  text?: string;
  keys?: string;
};

function record(paramsJSON: string | null | undefined): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(paramsJSON ?? "{}");
  } catch {
    throw invalid("COMPUTER_INVALID_REQUEST: params must be valid JSON");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw invalid("COMPUTER_INVALID_REQUEST: invalid params");
  return value as Record<string, unknown>;
}

function checkTypes(value: Record<string, unknown>): void {
  for (const [key, field] of Object.entries(value)) {
    const ok = NUMBERS.has(key)
      ? typeof field === "number" && Number.isFinite(field) && field >= 0
      : COUNTS.has(key)
        ? Number.isSafeInteger(field) &&
          (field as number) >= (key === "refWidth" || key === "scrollAmount" ? 1 : 0)
        : key === "quality"
          ? typeof field === "number" && Number.isFinite(field)
          : key === "scrollDirection"
            ? ["up", "down", "left", "right"].includes(field as string)
            : key === "format"
              ? field === "jpeg" || field === "png"
              : key === "maxWidth"
                ? Number.isSafeInteger(field) && (field as number) >= 1
                : typeof field === "string";
    if (!ok) throw invalid(`COMPUTER_INVALID_REQUEST: invalid ${key}`);
  }
  if (value.executionId !== undefined && !EXECUTION_ID.test(value.executionId as string))
    throw invalid("COMPUTER_INVALID_REQUEST: executionId is required");
}

/** `computer.act`'s params, refused unless they are the contract's and an action this computer does. */
export function parseAct(paramsJSON: string | null | undefined): ActParams {
  const value = record(paramsJSON);
  const action = value.action;
  if (typeof action !== "string") throw invalid("COMPUTER_INVALID_REQUEST: invalid params");
  const own = FIELDS[action];
  if (!own) throw invalid(`COMPUTER_UNSUPPORTED_ACTION: ${action.slice(0, 64)}`);
  const allowed = new Set([...COMMON, ...REFERENCES, ...own.split(" ")]);
  for (const key of Object.keys(value))
    if (!allowed.has(key)) throw invalid("COMPUTER_INVALID_REQUEST: invalid params");
  checkTypes(value);
  // Windows, elements and background delivery are not declared: never guessed onto the screen.
  if (
    REFERENCES.some(
      (key) => key in value && !(key === "deliveryMode" && value[key] === "foreground"),
    )
  )
    throw invalid("COMPUTER_INVALID_REQUEST: this computer acts on the screen only");
  return value as ActParams;
}

export type SnapshotParams = {
  executionId?: string;
  screenIndex?: number;
  maxWidth?: number;
  quality?: number;
  format?: "jpeg" | "png";
};

export function parseSnapshot(paramsJSON: string | null | undefined): SnapshotParams {
  const value = record(paramsJSON);
  const allowed = new Set(["executionId", "screenIndex", "maxWidth", "quality", "format"]);
  for (const key of Object.keys(value))
    if (!allowed.has(key)) throw invalid("INVALID_REQUEST: invalid screen snapshot params");
  checkTypes(value);
  return value as SnapshotParams;
}

// Geometry --------------------------------------------------------------------------------------

/** A display as the helper reports it: its global bounds in points and its capture source size. */
export type Display = {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
};

/**
 * The screenshot's size for a reference width: the source's, its longest edge fitted within
 * `refWidth`, as OpenClaw's own Mac provider sizes it and its image sanitizer delivers it (a
 * picture within `refWidth` on both axes, which never exceeds the sanitizer's limit, goes to the
 * model unchanged). Coordinates are mapped against this same size.
 */
export function capturedSize(
  display: Display,
  refWidth: number,
): { width: number; height: number } {
  const longest = Math.max(display.sourceWidth, display.sourceHeight);
  if (longest <= refWidth) return { width: display.sourceWidth, height: display.sourceHeight };
  const scale = refWidth / longest;
  return {
    width: Math.max(1, Math.round(display.sourceWidth * scale)),
    height: Math.max(1, Math.round(display.sourceHeight * scale)),
  };
}

/** Binds a screenshot to the display's identity, geometry and reference width. */
export function frameId(display: Display, refWidth: number): string {
  const d = display;
  return `d${d.id}:${d.x},${d.y},${d.width}x${d.height}:${d.sourceWidth}x${d.sourceHeight}:r${refWidth}`;
}

function validGeometry(d: Display): boolean {
  return d.width > 0 && d.height > 0 && d.sourceWidth > 0 && d.sourceHeight > 0;
}

/** Slightly past the edge still lands on the last row or column (OpenClaw's epsilon). */
const EDGE = 2;

/** A screenshot pixel as a global point on its display, refused well outside it. */
export function toGlobal(
  display: Display,
  refWidth: number,
  x: number,
  y: number,
): { x: number; y: number } {
  const size = capturedSize(display, refWidth);
  const gx = display.x + (x * display.width) / size.width;
  const gy = display.y + (y * display.height) / size.height;
  if (
    gx < display.x - EDGE ||
    gx > display.x + display.width + EDGE ||
    gy < display.y - EDGE ||
    gy > display.y + display.height + EDGE
  )
    throw invalid("INVALID_REQUEST: coordinate is outside the captured screen");
  const inside = (value: number, origin: number, extent: number) =>
    Math.min(Math.max(value, origin), origin + extent - 1);
  return { x: inside(gx, display.x, display.width), y: inside(gy, display.y, display.height) };
}

// Keys ------------------------------------------------------------------------------------------

/** CGEventFlags. */
export const FLAGS = {
  shift: 0x20000,
  control: 0x40000,
  option: 0x80000,
  command: 0x100000,
  fn: 0x800000,
};

/** "cmd+shift" into CGEventFlags; an unknown word is refused, never dropped. */
export function parseModifiers(raw: string | undefined): number {
  if (!raw) return 0;
  let flags = 0;
  for (const piece of raw.split(/[+, ]/u).filter(Boolean)) {
    const word = piece.toLowerCase();
    const flag = ["cmd", "command", "meta", "super", "win", "windows"].includes(word)
      ? FLAGS.command
      : word === "shift"
        ? FLAGS.shift
        : ["ctrl", "control"].includes(word)
          ? FLAGS.control
          : ["alt", "opt", "option"].includes(word)
            ? FLAGS.option
            : ["fn", "function"].includes(word)
              ? FLAGS.fn
              : null;
    if (flag === null)
      throw invalid(`INVALID_REQUEST: unsupported modifier '${word.slice(0, 32)}'`);
    flags |= flag;
  }
  return flags;
}

/** macOS virtual key codes (ANSI layout). */
const KEY_CODES: Record<string, number> = {
  a: 0x00,
  s: 0x01,
  d: 0x02,
  f: 0x03,
  h: 0x04,
  g: 0x05,
  z: 0x06,
  x: 0x07,
  c: 0x08,
  v: 0x09,
  b: 0x0b,
  q: 0x0c,
  w: 0x0d,
  e: 0x0e,
  r: 0x0f,
  y: 0x10,
  t: 0x11,
  "1": 0x12,
  "2": 0x13,
  "3": 0x14,
  "4": 0x15,
  "6": 0x16,
  "5": 0x17,
  "=": 0x18,
  "9": 0x19,
  "7": 0x1a,
  "-": 0x1b,
  "8": 0x1c,
  "0": 0x1d,
  "]": 0x1e,
  o: 0x1f,
  u: 0x20,
  "[": 0x21,
  i: 0x22,
  p: 0x23,
  l: 0x25,
  j: 0x26,
  "'": 0x27,
  k: 0x28,
  ";": 0x29,
  "\\": 0x2a,
  ",": 0x2b,
  "/": 0x2c,
  n: 0x2d,
  m: 0x2e,
  ".": 0x2f,
  "`": 0x32,
  return: 0x24,
  enter: 0x24,
  tab: 0x30,
  space: 0x31,
  backspace: 0x33,
  delete: 0x33,
  escape: 0x35,
  esc: 0x35,
  forwarddelete: 0x75,
  home: 0x73,
  end: 0x77,
  pageup: 0x74,
  pagedown: 0x79,
  left: 0x7b,
  right: 0x7c,
  down: 0x7d,
  up: 0x7e,
  f1: 0x7a,
  f2: 0x78,
  f3: 0x63,
  f4: 0x76,
  f5: 0x60,
  f6: 0x61,
  f7: 0x62,
  f8: 0x64,
  f9: 0x65,
  f10: 0x6d,
  f11: 0x67,
  f12: 0x6f,
  shift: 0x38,
  control: 0x3b,
  option: 0x3a,
  command: 0x37,
  fn: 0x3f,
  capslock: 0x39,
};
const KEY_ALIASES: Record<string, string> = {
  arrowleft: "left",
  arrowright: "right",
  arrowup: "up",
  arrowdown: "down",
  page_up: "pageup",
  page_down: "pagedown",
  kp_enter: "enter",
  minus: "-",
  equal: "=",
  period: ".",
  comma: ",",
  slash: "/",
  semicolon: ";",
  backslash: "\\",
  grave: "`",
  ctrl: "control",
  alt: "option",
  opt: "option",
  cmd: "command",
  meta: "command",
  super: "command",
};

/** One combo, "cmd+shift+t" or "Return": its key and modifiers. */
function parseCombo(combo: string): { key: number; flags: number } {
  const parts = combo.split("+");
  const last = parts.pop()!.toLowerCase();
  const name = KEY_ALIASES[last] ?? last;
  const key = KEY_CODES[name];
  if (key === undefined || parts.some((part) => !part))
    throw invalid(`INVALID_REQUEST: unsupported key '${combo.slice(0, 32)}'`);
  // A modifier pressed as the key carries its own flag, as a held Shift does.
  const own = ["shift", "control", "option", "command", "fn"].includes(name)
    ? parseModifiers(name)
    : 0;
  return { key, flags: parseModifiers(parts.join("+")) | own };
}

/** `keys`: one combo or several separated by spaces, pressed in turn. */
export function parseKeys(raw: string | undefined): { key: number; flags: number }[] {
  const combos = (raw ?? "").trim().split(/\s+/u).filter(Boolean);
  if (!combos.length) throw invalid("INVALID_REQUEST: keys are required for this action");
  return combos.map(parseCombo);
}

// The events the helper posts -------------------------------------------------------------------

export type HandEvent =
  | { type: "move" | "drag"; x: number; y: number; flags?: number; delayMs?: number }
  | {
      type: "down" | "up";
      x: number;
      y: number;
      button?: "left" | "right" | "middle";
      clicks?: number;
      flags?: number;
      delayMs?: number;
    }
  | { type: "scroll"; dx: number; dy: number; flags?: number; delayMs?: number }
  | { type: "keydown" | "keyup"; key: number; flags?: number; delayMs?: number }
  | { type: "text"; text: string; up?: boolean; delayMs?: number };

/** What refused one event, just before it would have been posted. */
export type HandRefusal =
  | "stopped"
  | "locked"
  | "unknown"
  | "own-window"
  | "own-focus"
  /** A window or focus lookup failed, so whether the event would reach Clawtrate is not known. */
  | "unchecked";

/** The native part: never anything a bot asks for directly, only what this module decided. */
export type Hands = {
  status(): Promise<{
    screen: boolean;
    accessibility: boolean;
    postEvent: boolean;
    desktop: "unlocked" | "locked" | "unknown";
  }>;
  displays(): Promise<Display[]>;
  /** Refused ("locked" or "unknown") unless the screen is unlocked when it starts. */
  capture(request: {
    display: number;
    width: number;
    height: number;
    format: "jpeg" | "png";
    quality: number;
    exclude: number[];
  }): Promise<{ base64: string }>;
  cursor(): Promise<{ x: number; y: number }>;
  /**
   * One event, posted only if just before it the use is not stopped, the screen is unlocked and
   * the event cannot land on an excluded process: the window under its point, or the app in front
   * for a key or character going down.
   */
  post(
    event: HandEvent,
    guard: { use: string; exclude: number[] },
  ): Promise<{ refused: HandRefusal | null }>;
  /** Lets go: events that release only, posted whatever else is true. */
  release(events: HandEvent[]): Promise<void>;
  /** Answered at once: the use's posts are refused from then on, whatever is queued. */
  stop(use: string): Promise<void>;
  /** Calls `gone` when the native part ends by itself (not closed on purpose); returns the unsubscribe. */
  onGone?(gone: () => void): () => void;
};

/** The release that undoes a press, or null for an event that presses nothing. */
function releaseOf(event: HandEvent): { key: string; up: HandEvent } | null {
  if (event.type === "down")
    return {
      key: `b:${event.button ?? "left"}`,
      up: {
        type: "up",
        x: event.x,
        y: event.y,
        button: event.button ?? "left",
        flags: event.flags ?? 0,
      },
    };
  if (event.type === "keydown")
    return { key: `k:${event.key}`, up: { type: "keyup", key: event.key, flags: 0 } };
  if (event.type === "text" && !event.up)
    return { key: `t:${event.text}`, up: { type: "text", text: event.text, up: true } };
  return null;
}

/** The press an event lets go of, by the same key `releaseOf` gives it. */
function releasedBy(event: HandEvent): string | null {
  if (event.type === "up") return `b:${event.button ?? "left"}`;
  if (event.type === "keyup") return `k:${event.key}`;
  if (event.type === "text" && event.up) return `t:${event.text}`;
  return null;
}

// Input sequences, as OpenClaw's executor builds them ------------------------------------------

const CLICK_GAP_MS = 12;
const DRAG_MS = 400;
const DRAG_STEPS = 24;
const MAX_SCROLL_TICKS = 100;
const MAX_HOLD_MS = 10_000;
const LINES_PER_TICK = 5;

function clickEvents(
  at: { x: number; y: number },
  button: "left" | "right" | "middle",
  count: number,
  flags: number,
): HandEvent[] {
  const events: HandEvent[] = [];
  for (let click = 1; click <= count; click++) {
    events.push({ type: "down", ...at, button, clicks: click, flags });
    events.push({ type: "up", ...at, button, clicks: click, flags, delayMs: CLICK_GAP_MS });
  }
  return events;
}

function textEvents(text: string): HandEvent[] {
  const events: HandEvent[] = [];
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
    text,
  )) {
    if (segment === "\n" || segment === "\t") {
      const key = segment === "\n" ? KEY_CODES.return! : KEY_CODES.tab!;
      events.push({ type: "keydown", key, delayMs: 1 }, { type: "keyup", key });
    } else {
      events.push(
        { type: "text", text: segment, delayMs: 1 },
        { type: "text", text: segment, up: true },
      );
    }
  }
  return events;
}

// The computer ----------------------------------------------------------------------------------

/** Who is using this computer now: the pill shows it while it is set. */
export type ComputerUse = { executionId: string; sessionKey: string | null };
export type MissingPermission = "screen" | "accessibility" | null;

export type ThisComputerOptions = {
  hands: Hands;
  /** This app's processes whose windows are never seen, clicked or typed into. */
  ownPids: () => number[];
  /**
   * For a use, what it returns is true once the pill is on the screen, false if the pill closed
   * first: the use's input waits for it, so the person sees who acts before anything lands.
   */
  onUse?: (use: ComputerUse | null) => Promise<boolean> | void;
  /**
   * Each call of the current use, after its first: what ties it to a task may be known by now. A
   * pill it puts up in place of the last, the input waits for the same way.
   */
  onCall?: (use: ComputerUse) => Promise<boolean> | void;
  onPermission?: (missing: MissingPermission) => void;
  /** An execution with no request for this long is closed, so a run that ended never holds it. */
  idleMs?: number;
  now?: () => number;
};

export const IDLE_MS = 120_000;
/**
 * The stopped uses remembered, refused from then on (`COMPUTER_OWNERS.stopped`): far more than
 * one Mac's uses whose runs can still call, since each use holds the whole computer.
 */
export const MAX_STOPPED_USES = 64;
/** What one use can hold at once: three buttons, a key and a character (`COMPUTER_OWNERS.held`). */
export const MAX_HELD = 8;

const HAND_REFUSALS: Record<HandRefusal, () => ComputerRefusal> = {
  stopped: REFUSALS.stopped,
  locked: REFUSALS.locked,
  unknown: REFUSALS.unknown,
  "own-window": REFUSALS.ownWindow,
  "own-focus": REFUSALS.ownFocus,
  unchecked: REFUSALS.unchecked,
};

export class ThisComputer {
  private owner: ComputerUse | null = null;
  /** A use's ending under way: the computer is free only once it has finished. */
  private ending: Promise<void> | null = null;
  /** Uses a person stopped, oldest first, at most `MAX_STOPPED_USES`. */
  private readonly stopped = new Set<string>();
  /** What the current use has pressed and not let go, as the events that let go: recorded before the press is posted. */
  private readonly held = new Map<string, HandEvent>();
  /** The current use's acts, one at a time. */
  private acting: Promise<unknown> = Promise.resolve();
  /** Wakes a wait between events when the use ends. */
  private wake: (() => void) | null = null;
  /** The current use's pill: true once it is on the screen, false if it closed first (`onUse`). */
  private pillUp: Promise<boolean> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly options: ThisComputerOptions;

  constructor(options: ThisComputerOptions) {
    this.options = options;
  }

  get use(): ComputerUse | null {
    return this.owner ? { ...this.owner } : null;
  }

  /** `screen.snapshot`. Without an execution it is a one-off, still refused while another holds the computer. */
  async snapshot(paramsJSON: string | null | undefined, sessionKey: string | null) {
    const params = parseSnapshot(paramsJSON);
    this.admit(params.executionId, sessionKey);
    const status = await this.ready();
    if (!status.screen) throw REFUSALS.screen();
    const { display, index } = await this.display(params.screenIndex);
    const format = params.format ?? "jpeg";
    const maxWidth = params.maxWidth ?? (format === "png" ? 900 : 1600);
    const frame = frameId(display, maxWidth);
    const size = capturedSize(display, maxWidth);
    this.assertCurrent(params.executionId);
    let base64: string;
    try {
      ({ base64 } = await this.options.hands.capture({
        display: display.id,
        ...size,
        format,
        quality: Math.min(1, Math.max(0.05, params.quality ?? 0.72)),
        exclude: this.options.ownPids(),
      }));
    } catch (error) {
      const words = error instanceof Error ? error.message : "";
      if (words === "locked") throw REFUSALS.locked();
      if (words === "unknown") throw REFUSALS.unknown();
      throw unavailable("UNAVAILABLE: screen snapshot failed");
    }
    // Geometry is part of the coordinate contract: a display that changed during capture has no frame.
    const { display: after } = await this.display(index);
    if (frameId(after, maxWidth) !== frame)
      throw unavailable("UNAVAILABLE: display changed during screen capture");
    this.assertCurrent(params.executionId);
    return {
      format,
      base64,
      displayFrameId: frame,
      screenIndex: index,
      ...size,
      capturedAtMs: (this.options.now ?? Date.now)(),
    };
  }

  /** `computer.act`, and the tool's `__close_execution`. */
  async act(paramsJSON: string | null | undefined, sessionKey: string | null) {
    const raw = record(paramsJSON);
    if (raw.executionId === undefined || !EXECUTION_ID.test(String(raw.executionId)))
      throw invalid("COMPUTER_INVALID_REQUEST: executionId is required");
    if (raw.action === "__close_execution") {
      await this.close(String(raw.executionId));
      return { ok: true };
    }
    const params = parseAct(paramsJSON);
    const use = params.executionId!;
    this.admit(use, sessionKey);
    // One act of the use at a time; each starts only once the one before it has finished.
    const run = this.acting.then(() => this.perform(params, use));
    this.acting = run.catch(() => {});
    await run;
    return { ok: true };
  }

  /** Ends the current use at once and refuses its execution from then on; returns its task's key. */
  async stop(): Promise<string | null> {
    const owner = this.owner;
    if (!owner) return null;
    this.stopped.delete(owner.executionId);
    this.stopped.add(owner.executionId);
    for (const old of this.stopped) {
      if (this.stopped.size <= MAX_STOPPED_USES) break;
      this.stopped.delete(old);
    }
    await this.end(owner.executionId);
    return owner.sessionKey;
  }

  /** Ends an execution's use, releasing what it holds; for an execution not holding the computer, nothing. */
  async close(executionId?: string): Promise<void> {
    if (!this.owner || (executionId !== undefined && this.owner.executionId !== executionId))
      return;
    await this.end(this.owner.executionId);
  }

  /**
   * The one way a use ends (Stop, close, idle, the gateway's connection dropping, the app
   * quitting): the helper refuses its posts from then on, the act under way settles, what is held
   * is let go, and only then is the computer free.
   */
  private end(executionId: string): Promise<void> {
    if (this.ending) return this.ending;
    if (this.owner?.executionId !== executionId) return Promise.resolve();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.ending = (async () => {
      await this.options.hands.stop(executionId).catch(() => {});
      this.wake?.();
      await this.acting;
      await this.letGo();
    })().finally(() => {
      this.owner = null;
      this.pillUp = null;
      this.ending = null;
      this.options.onUse?.(null);
    });
    return this.ending;
  }

  /** Lets go of everything recorded as held, on a fresh helper if the last one has gone. */
  private async letGo(): Promise<void> {
    const events = [...this.held.values()];
    this.held.clear();
    if (!events.length) return;
    try {
      await this.options.hands.release(events);
    } catch {
      await this.options.hands.release(events).catch(() => {});
    }
  }

  private async perform(params: ActParams, use: string): Promise<void> {
    this.assertCurrent(use);
    const status = await this.ready();
    if (!status.screen) throw REFUSALS.screen();
    if (!status.accessibility) throw REFUSALS.accessibility();
    if (!status.postEvent) throw REFUSALS.postEvent();
    const events = await this.events(params);
    // Last before the first post, with no await after the check: the input waits for the current
    // pill, and a pill put up in place of another, during any wait above or this one, is waited
    // for in its turn. Only the current one's showing lets the input through.
    let pill = this.pillUp;
    while (pill) {
      const shown = await this.until(pill);
      this.assertCurrent(use);
      if (pill === this.pillUp) {
        if (!shown) throw REFUSALS.noPill();
        break;
      }
      pill = this.pillUp;
    }
    try {
      for (const event of events) {
        this.assertCurrent(use);
        const press = releaseOf(event);
        // What is about to be held is recorded before it is posted, so every ending lets it go.
        if (press) this.held.set(press.key, press.up);
        let refused: HandRefusal | null;
        try {
          ({ refused } = await this.options.hands.post(event, {
            use,
            exclude: this.options.ownPids(),
          }));
        } catch {
          throw unavailable("UNAVAILABLE: computer helper failed");
        }
        if (refused) {
          if (press) this.held.delete(press.key);
          throw HAND_REFUSALS[refused]();
        }
        const released = releasedBy(event);
        if (released) this.held.delete(released);
        // A held button lets go where the pointer last went: a point that passed the guard.
        if ("x" in event)
          for (const [key, up] of this.held)
            if (up.type === "up") this.held.set(key, { ...up, x: event.x, y: event.y });
        if (event.delayMs) await this.pause(event.delayMs);
      }
    } catch (error) {
      // A refusal, an error or a Stop part way: nothing this act pressed stays down.
      await this.letGo();
      throw error;
    }
  }

  /** What `work` gives, or false once the use's ending cuts the wait short. */
  private until(work: Promise<boolean>): Promise<boolean> {
    return new Promise((resolve) => {
      this.wake = () => resolve(false);
      void work.then(resolve, () => resolve(false));
    });
  }

  /** A wait between events that a use's ending cuts short. */
  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.wake = done;
    });
  }

  private admit(executionId: string | undefined, sessionKey: string | null): void {
    if (executionId && this.stopped.has(executionId)) throw REFUSALS.stopped();
    if (this.owner && this.owner.executionId !== executionId) throw REFUSALS.busy();
    if (!executionId) return;
    const fresh = !this.owner;
    this.owner = { executionId, sessionKey: this.owner?.sessionKey ?? sessionKey };
    const pillUp = fresh ? this.options.onUse?.(this.use) : this.options.onCall?.(this.use!);
    this.pillUp = pillUp ?? this.pillUp;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.close(executionId), this.options.idleMs ?? IDLE_MS);
  }

  /** The execution is still the computer's: a Stop or an ending in between ends it here. */
  private assertCurrent(executionId: string | undefined): void {
    if (executionId && this.stopped.has(executionId)) throw REFUSALS.stopped();
    if (this.ending && executionId !== undefined) throw REFUSALS.stopped();
    if (this.owner && executionId !== undefined && this.owner.executionId !== executionId)
      throw REFUSALS.busy();
  }

  private async ready() {
    const status = await this.options.hands.status();
    if (status.desktop === "locked") throw REFUSALS.locked();
    if (status.desktop !== "unlocked") throw REFUSALS.unknown();
    this.options.onPermission?.(
      !status.screen ? "screen" : !status.accessibility ? "accessibility" : null,
    );
    return status;
  }

  private async display(
    screenIndex: number | undefined,
  ): Promise<{ display: Display; index: number }> {
    const displays = (await this.options.hands.displays()).toSorted((a, b) => a.id - b.id);
    if (!displays.length)
      throw invalid("INVALID_REQUEST: no displays available for screen snapshot");
    const index = screenIndex ?? 0;
    const display = displays[index];
    if (!display) throw invalid(`INVALID_REQUEST: invalid screen index ${index}`);
    if (!validGeometry(display))
      throw invalid("INVALID_REQUEST: no displays available for screen snapshot");
    return { display, index };
  }

  /** The pointer, refused unless it is on the selected display (OpenClaw's validatedCurrentCursorPoint). */
  private async cursorOn(display: Display): Promise<{ x: number; y: number }> {
    const at = await this.options.hands.cursor();
    if (
      at.x < display.x ||
      at.x >= display.x + display.width ||
      at.y < display.y ||
      at.y >= display.y + display.height
    )
      throw invalid("INVALID_REQUEST: the pointer is not on the selected screen");
    return at;
  }

  /** A left button held between a `left_mouse_down` and its `left_mouse_up`. */
  private heldButton(): { flags: number } | undefined {
    const up = this.held.get("b:left");
    return up?.type === "up" ? { flags: up.flags ?? 0 } : undefined;
  }

  private async events(params: ActParams): Promise<HandEvent[]> {
    const flags =
      params.action === "type" || params.action.endsWith("key")
        ? 0
        : parseModifiers(params.modifiers);
    const pointer = ["type", "key", "hold_key"].includes(params.action)
      ? null
      : await this.display(params.screenIndex);
    const usesPoints = [params.x, params.y, params.fromX, params.fromY].some(
      (v) => v !== undefined,
    );
    if (pointer && usesPoints) {
      if (!params.refWidth) throw invalid("INVALID_REQUEST: refWidth must be a positive integer");
      if (!params.displayFrameId) throw invalid("INVALID_REQUEST: displayFrameId is required");
      if (params.displayFrameId !== frameId(pointer.display, params.refWidth))
        throw invalid(
          "INVALID_REQUEST: display identity, geometry, or reference scale changed since the screenshot",
        );
    }
    const point = (x: number | undefined, y: number | undefined) => {
      if (x === undefined && y === undefined) return null;
      if (x === undefined || y === undefined)
        throw invalid("INVALID_REQUEST: coordinate is required for this action");
      return toGlobal(pointer!.display, params.refWidth!, x, y);
    };
    const required = () => {
      const at = point(params.x, params.y);
      if (!at) throw invalid("INVALID_REQUEST: coordinate is required for this action");
      return at;
    };
    const held = this.heldButton();
    if (
      held &&
      ["left_click", "double_click", "triple_click", "left_click_drag", "left_mouse_down"].includes(
        params.action,
      )
    )
      throw invalid("INVALID_REQUEST: left button is already held by a split drag");
    switch (params.action) {
      case "left_click":
      case "right_click":
      case "middle_click":
      case "double_click":
      case "triple_click": {
        const button =
          params.action === "right_click"
            ? "right"
            : params.action === "middle_click"
              ? "middle"
              : "left";
        const count =
          params.action === "triple_click" ? 3 : params.action === "double_click" ? 2 : 1;
        return clickEvents(required(), button, count, flags);
      }
      case "mouse_move":
        return [
          held
            ? { type: "drag", ...required(), flags: held.flags }
            : { type: "move", ...required(), flags },
        ];
      case "left_click_drag": {
        const to = required();
        const from = point(params.fromX, params.fromY) ?? to;
        const steps = Array.from({ length: DRAG_STEPS }, (_, i): HandEvent => {
          const t = (i + 1) / DRAG_STEPS;
          return {
            type: "drag",
            x: from.x + (to.x - from.x) * t,
            y: from.y + (to.y - from.y) * t,
            flags,
            delayMs: Math.round((params.durationMs ?? DRAG_MS) / DRAG_STEPS),
          };
        });
        return [
          { type: "down", ...from, button: "left", flags },
          ...steps,
          { type: "up", ...to, button: "left", flags },
        ];
      }
      case "left_mouse_down":
      case "left_mouse_up": {
        if (params.action === "left_mouse_up" && !held)
          throw invalid("INVALID_REQUEST: left button is not held by computer control");
        const at =
          point(params.x, params.y) ??
          (params.action === "left_mouse_down"
            ? await this.cursorOn(pointer!.display)
            : await this.options.hands.cursor());
        const type = params.action === "left_mouse_down" ? "down" : "up";
        return [{ type, ...at, button: "left", flags: flags | (held?.flags ?? 0) }];
      }
      case "scroll": {
        if (!params.scrollDirection)
          throw invalid("INVALID_REQUEST: scrollDirection is required for scroll");
        const lines = Math.min(MAX_SCROLL_TICKS, params.scrollAmount ?? 3) * LINES_PER_TICK;
        const dy =
          params.scrollDirection === "up" ? lines : params.scrollDirection === "down" ? -lines : 0;
        const dx =
          params.scrollDirection === "left"
            ? lines
            : params.scrollDirection === "right"
              ? -lines
              : 0;
        const at = point(params.x, params.y);
        // Without a point it scrolls where the pointer is, which must be on the selected display.
        if (!at) await this.cursorOn(pointer!.display);
        return [
          ...(at ? [{ type: "move" as const, ...at }] : []),
          { type: "scroll", dx, dy, flags },
        ];
      }
      case "type":
        if (!params.text) throw invalid("INVALID_REQUEST: text is required for this action");
        return textEvents(params.text);
      case "key":
        return parseKeys(params.keys).flatMap(({ key, flags }): HandEvent[] => [
          { type: "keydown", key, flags },
          { type: "keyup", key, flags },
        ]);
      default: {
        const hold = Math.min(MAX_HOLD_MS, params.durationMs ?? 1000);
        return parseKeys(params.keys).flatMap(({ key, flags }): HandEvent[] => [
          { type: "keydown", key, flags, delayMs: hold },
          { type: "keyup", key, flags },
        ]);
      }
    }
  }
}

// The node --------------------------------------------------------------------------------------

/** The bootstrap token in a `device.pair.setupCode` code, or null. */
export function setupCodeToken(code: string): string | null {
  try {
    const standard = code
      .trim()
      .replace(/^oc-pair:\/\//iu, "")
      .replace(/-/gu, "+")
      .replace(/_/gu, "/");
    const bytes = fromBase64(standard.padEnd(Math.ceil(standard.length / 4) * 4, "="));
    if (!bytes) return null;
    // The same UTF-8 decoding setup-code.ts uses: malformed bytes are refused.
    const escaped = Array.from(bytes, (byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");
    const payload = JSON.parse(decodeURIComponent(escaped)) as { bootstrapToken?: unknown };
    const token = payload.bootstrapToken;
    return typeof token === "string" && /^[A-Za-z0-9_-]{32,128}$/u.test(token) ? token : null;
  } catch {
    return null;
  }
}

export type ComputerNodeOptions = {
  /** The gateway on this computer, as the operator connection reached it. */
  url: string;
  /** The host's sockets for that address: local connect's proved ones where it has them. */
  createSocket: WebSocketFactory;
  /** The node's own key and token store, kept apart from the operator's. */
  signer: DeviceSigner;
  storage: KeyValueStore;
  displayName: string;
  version: string;
  computer: ThisComputer;
  generation: string;
  /** A node-only setup code for a first pairing; never asked when a node token is saved. */
  setupCode?: string;
  /**
   * The node's connection, as it goes: its socket open, a connect it could not make (its key not
   * read or kept), the gateway's answer to its pairing (its hello, or a refusal that waits for an
   * owner's approval or is final), and its close, with who closed it, the code and whether its
   * connect had been sent.
   */
  onState?: (
    state:
      | "socket-open"
      | "connect-unmade"
      | "connected"
      | "pairing-waits"
      | "pairing-refused"
      | "closed",
    closed?: NodeClose,
  ) => void;
  /**
   * Each call the gateway sends the node, with its act's action name: as it arrives (`null`), and
   * as it is answered (`"answered"`) or refused, with the refusal's own code (`COMPUTER_REFUSED`,
   * …) and its fixed kind (`REFUSAL_KINDS`), never its words.
   */
  onInvoke?: (call: InvokedCall, answer: null | "answered" | NodeRefusal) => void;
};

export type InvokedCommand = "screen.snapshot" | "computer.act" | "another command";
/** A call as the node names it: its command, and an act's action ("another action" if unknown). */
export type InvokedCall = { command: InvokedCommand; action: string | null };
export type NodeRefusal = { code: string; kind: RefusalKind };

/** Every kind of refusal the node gives, in fixed words: its own, the helper's, a bad request. */
export const REFUSAL_KINDS = [
  "the desktop is locked",
  "the desktop session could not be verified",
  "another use holds the computer",
  "the person stopped the use",
  "Screen Recording is missing",
  "Accessibility is missing",
  "posting events is missing",
  "the point is on Clawtrate's own window",
  "Clawtrate is in front for typing",
  "the point could not be checked against Clawtrate's windows",
  "the pill with Stop did not show",
  "a point off the captured screen",
  "the pointer off the selected screen",
  "an invalid request",
  "the action failed",
] as const;
export type RefusalKind = (typeof REFUSAL_KINDS)[number];

const KIND_OF: Record<keyof typeof REFUSALS, RefusalKind> = {
  locked: "the desktop is locked",
  unknown: "the desktop session could not be verified",
  busy: "another use holds the computer",
  stopped: "the person stopped the use",
  screen: "Screen Recording is missing",
  accessibility: "Accessibility is missing",
  postEvent: "posting events is missing",
  ownWindow: "the point is on Clawtrate's own window",
  ownFocus: "Clawtrate is in front for typing",
  unchecked: "the point could not be checked against Clawtrate's windows",
  noPill: "the pill with Stop did not show",
};
const KIND_BY_MESSAGE = new Map<string, RefusalKind>([
  ...Object.entries(REFUSALS).map(
    ([key, make]) => [make().message, KIND_OF[key as keyof typeof REFUSALS]] as const,
  ),
  ["INVALID_REQUEST: coordinate is outside the captured screen", "a point off the captured screen"],
  [
    "INVALID_REQUEST: the pointer is not on the selected screen",
    "the pointer off the selected screen",
  ],
]);

/** A refusal's own code (the word its text starts with, else its kind) and its fixed kind. */
export function refusalOf(refusal: ComputerRefusal): NodeRefusal {
  return {
    code: /^([A-Z][A-Z_]{2,40}):/.exec(refusal.message)?.[1] ?? refusal.code,
    kind:
      KIND_BY_MESSAGE.get(refusal.message) ??
      (refusal.code === "INVALID_REQUEST" ? "an invalid request" : "the action failed"),
  };
}

/** An act's action name, when it is one this node knows; else "another action". */
function actionOf(paramsJSON: string | null): string {
  try {
    const action = (JSON.parse(paramsJSON ?? "") as { action?: unknown }).action;
    return typeof action === "string" && Object.hasOwn(FIELDS, action) ? action : "another action";
  } catch {
    return "another action";
  }
}

/** A close of the node's socket: which side closed it, its code, and whether the connect went. */
export type NodeClose = { by: "the node" | "the gateway"; code: number; connectSent: boolean };

/** The gateway's code for a refused connect: its details' own, else the frame's. */
function refusalCode(error: unknown): unknown {
  const { details, gatewayCode } = (error ?? {}) as { details?: unknown; gatewayCode?: unknown };
  const code = details && typeof details === "object" ? (details as { code?: unknown }).code : null;
  return typeof code === "string" ? code : gatewayCode;
}

const nodeTokenKey = (url: string, deviceId: string) =>
  `deviceToken:${encodeURIComponent(url)}:${deviceId}:node`;

/** Connects this computer as a node and answers the gateway's calls until stopped. */
export function startComputerNode(options: ComputerNodeOptions): { stop(): void } {
  let bootstrapToken = options.setupCode ? setupCodeToken(options.setupCode) : null;
  const lifecycle = new GatewayBrowserDeviceAuthLifecycle({
    loadIdentity: async () => ({
      ...(await options.signer.loadIdentity()),
      sign: (p) => options.signer.sign(p),
    }),
    tokenStore: {
      load: async ({ deviceId }) => {
        const saved = await options.storage.get(nodeTokenKey(options.url, deviceId));
        return saved ? (JSON.parse(saved) as { token: string; scopes: string[] }) : null;
      },
      store: ({ deviceId, token, scopes }) =>
        options.storage.set(nodeTokenKey(options.url, deviceId), JSON.stringify({ token, scopes })),
      clear: ({ deviceId }) => options.storage.delete(nodeTokenKey(options.url, deviceId)),
    },
  });
  const client = {
    id: "node-host",
    displayName: options.displayName,
    version: options.version,
    platform: "macos",
    deviceFamily: "Mac",
    mode: "node",
  } as const;
  /** Counts the connections: an answer goes back only on the one its request came on. */
  let connection = 0;
  /** The current socket as the node knows it: the code it closed it with, its connect sent. */
  let mine: { closedWith: number | null; connectSent: boolean } = {
    closedWith: null,
    connectSent: false,
  };
  const answer = async (frame: Record<string, unknown>) => {
    const asked = connection;
    const id = String(frame.id);
    const nodeId = String(frame.nodeId);
    const sessionKey = typeof frame.sessionKey === "string" ? frame.sessionKey : null;
    const paramsJSON = typeof frame.paramsJSON === "string" ? frame.paramsJSON : null;
    const command: InvokedCommand =
      frame.command === "screen.snapshot" || frame.command === "computer.act"
        ? frame.command
        : "another command";
    const invoked: InvokedCall = {
      command,
      action: command === "computer.act" ? actionOf(paramsJSON) : null,
    };
    options.onInvoke?.(invoked, null);
    let result: Record<string, unknown>;
    try {
      const payload =
        frame.command === "screen.snapshot"
          ? await options.computer.snapshot(paramsJSON, sessionKey)
          : frame.command === "computer.act"
            ? await options.computer.act(paramsJSON, sessionKey)
            : (() => {
                throw invalid("INVALID_REQUEST: unknown command");
              })();
      result = { ok: true, payloadJSON: JSON.stringify(payload) };
      options.onInvoke?.(invoked, "answered");
    } catch (error) {
      const refusal =
        error instanceof ComputerRefusal
          ? error
          : unavailable("UNAVAILABLE: computer action failed");
      result = { ok: false, error: { code: refusal.code, message: refusal.message } };
      options.onInvoke?.(invoked, refusalOf(refusal));
    }
    // A request's connection that closed took the request with it: its answer is dropped.
    if (asked !== connection) return;
    await protocol.request("node.invoke.result", { id, nodeId, ...result }).catch(() => {});
  };
  const connectParamsOf = (plan: GatewayBrowserDeviceAuthPlan) => ({
    minProtocol: PROTOCOL_VERSION,
    maxProtocol: PROTOCOL_VERSION,
    client: { ...client, instanceId: plan.identity?.deviceId },
    role: "node",
    scopes: [],
    caps: [...COMPUTER_CAPS],
    commands: [...COMPUTER_COMMANDS],
    computerUse: computerDescriptor(options.generation),
    ...(plan.device ? { device: plan.device } : {}),
    ...(plan.auth ? { auth: plan.auth } : {}),
  });
  const protocol = new GatewayProtocolClient<GatewayBrowserDeviceAuthPlan>({
    createSocket: (handlers: GatewayProtocolSocketHandlers) => {
      const socket = options.createSocket(options.url);
      const own: typeof mine = { closedWith: null, connectSent: false };
      mine = own;
      socket.onopen = () => {
        options.onState?.("socket-open");
        handlers.open();
      };
      socket.onmessage = (event) => handlers.message(String(event.data));
      socket.onclose = (event) => handlers.close(event.code, event.reason);
      socket.onerror = () => handlers.error(new Error("socket error"));
      return {
        isOpen: () => socket.readyState === 1,
        send: (d) => socket.send(d),
        close: (c, r) => {
          own.closedWith ??= c ?? 1000;
          socket.close(c, r);
        },
      };
    },
    createRequestId: randomId,
    buildConnectPlan: ({ nonce, challengeTs }) =>
      lifecycle.buildPlan({
        client,
        role: "node",
        defaultScopes: [],
        ...(bootstrapToken ? { bootstrapToken, preferBootstrapToken: true } : {}),
        nonce,
        challengeTs: challengeTs ?? null,
      }),
    buildConnectParams: (plan) => {
      mine.connectSent = true;
      return connectParamsOf(plan);
    },
    onConnectPlanError: () => {
      options.onState?.("connect-unmade");
      return { closeCode: 1008, closeReason: "connect failed" };
    },
    onConnectHello: async (hello, { plan }) => {
      await lifecycle.acceptHello(hello, plan);
      // The code is used once; the node's own token is what reconnects.
      bootstrapToken = null;
    },
    onHello: () => options.onState?.("connected"),
    onConnectFailure: async (error, { plan }) => {
      // A refused node is not retried: a new pairing is the person's to start.
      await lifecycle.clearStoredToken(plan).catch(() => {});
      bootstrapToken = null;
      options.onState?.(
        refusalCode(error) === "PAIRING_REQUIRED" ? "pairing-waits" : "pairing-refused",
      );
      return { closeCode: 1008, closeReason: "connect refused", stop: true };
    },
    resolveClose: () => ({ retry: true, notify: true }),
    onClose: ({ code }) => {
      connection += 1;
      void options.computer.close();
      options.onState?.("closed", {
        by: mine.closedWith === null ? "the gateway" : "the node",
        code: mine.closedWith ?? code,
        connectSent: mine.connectSent,
      });
    },
    onEvent: (event: EventFrame) => {
      if (
        event.event === "node.invoke.request" &&
        event.payload &&
        typeof event.payload === "object"
      )
        void answer(event.payload as Record<string, unknown>);
    },
    handshake: { mode: "require-challenge", timeoutMs: 10_000 },
    reconnect: { initialMs: 1_000, multiplier: 2, maxMs: 30_000 },
  });
  protocol.start();
  return {
    stop: () => {
      protocol.stop();
      void options.computer.close();
    },
  };
}

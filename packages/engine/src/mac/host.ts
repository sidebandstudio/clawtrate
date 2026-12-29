import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  characters,
  macTime,
  pause,
  type ComputerAction,
  type ComputerHost,
  type ComputerResult,
  type Point,
  type Typed,
} from "../computer.ts";
import { macPipe, screenPreview } from "./preview.ts";
import { CaptureConfirmationRequired, startDriver, type Driver } from "./driver.ts";
import {
  keyboardOf,
  outsideClawtrate,
  type HeldKeyboard,
  type Landing,
  type OutsideClawtrate,
} from "./own-window.ts";
import { inputUse, personWatch, type MacMenu, type ReadInputUse } from "./person.ts";

const target = { kind: "desktop", display_id: "primary" };
// The keyboard can take a moment to move after a shortcut or a Return. Look again until it has.
const FOCUS_MS = 1000;
const FOCUS_STEP_MS = 50;
const AFTER_RETURN_MS = 150;
// The most the driver types between two of those looks.
const PIECE = 16;
// Say how far a long text got before the engine gives up on the answer.
const TYPE_MS = 25000;
// A controlling device still has to hear the answer before its picture expires.
const REPLY_MS = 200;
type Availability =
  | "failed"
  | "dialog"
  | "ready"
  | "locked"
  | "display"
  | "accessibility"
  | "recording";
type Picture = {
  width: number;
  height: number;
  screenWidth: number;
  screenHeight: number;
  scale: number;
  /** One pixel of the picture in screen points, as the driver works it out. */
  across: number;
  down: number;
  /** When it was asked for: anything later may not be in it. */
  at: number;
  /** While the item was open, the picture may show its menu over the intended target. */
  menu: boolean;
};
type Input = Exclude<ComputerAction, { action: "check" | "quiet" | "screenshot" | "settings" }>;

function input(action: Input): [string, Record<string, unknown>] {
  switch (action.action) {
    case "key":
      return ["press_key", { key: action.key, modifiers: action.modifiers }];
    case "type":
      return ["type_text", { text: action.text }];
    case "move":
      return ["move_cursor", { x: action.x, y: action.y }];
    case "drag":
      return ["drag", { from_x: action.x, from_y: action.y, to_x: action.to.x, to_y: action.to.y }];
    case "scroll":
      return [
        "scroll",
        {
          x: action.x,
          y: action.y,
          direction: action.direction,
          by: "line",
          amount: action.amount,
        },
      ];
    default:
      return [
        "click",
        {
          x: action.x,
          y: action.y,
          button: action.action === "right_click" ? "right" : "left",
          count: action.action === "double_click" ? 2 : 1,
        },
      ];
  }
}

const inside = (p: Point, frame: Picture) =>
  p.x >= 0 && p.y >= 0 && p.x < frame.width && p.y < frame.height;
const size = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;

/** macOS takes these two before any app does. They always work, so a bot can reach another app. */
const systemShortcut = (action: Input) =>
  action.action === "key" &&
  (action.key === "space" || action.key === "tab") &&
  action.modifiers.length === 1 &&
  action.modifiers[0] === "cmd";

/** Every place this input would land. Moving the pointer presses nothing. */
function landings(action: Input, picture: Picture | undefined): Landing[] {
  if (action.action === "move" || systemShortcut(action)) return [];
  if (!("x" in action)) return ["keyboard"];
  const points: Point[] = action.action === "drag" ? [action, action.to] : [action];
  return points.map(({ x, y }) => ({ x: x * picture!.across, y: y * picture!.down }));
}

const lineBreak = (text: string) => text === "\r" || text === "\n";

/** The driver presses Return for a line break. Each goes alone, and the rest in short pieces. */
function pieces(text: string): string[] {
  const all: string[] = [];
  let piece: string[] = [];
  const cut = () => {
    if (piece.length > 0) all.push(piece.join(""));
    piece = [];
  };
  for (const character of characters(text)) {
    const points = [...character];
    if (
      lineBreak(character) ||
      piece.length + points.length > PIECE ||
      // The driver drops some closing tags from the end of what it is given.
      (character === ">" && /<\/[\w:]+$/.test(piece.join("")))
    )
      cut();
    // No emoji is this long. A longer run of marks can't hold off the next look.
    while (points.length > PIECE) all.push(points.splice(0, PIECE).join(""));
    piece.push(...points);
    if (lineBreak(character)) cut();
  }
  cut();
  return all;
}

/** What to say when typing stops after `sent`. Nothing if no piece had been sent. */
function typedOf(text: string, sent: string, sending: boolean): Typed | undefined {
  if (!sent && !sending) return;
  let count = 0;
  let length = 0;
  for (const character of characters(text)) {
    if (length + character.length > sent.length) break;
    length += character.length;
    count++;
  }
  return { count, ...((sending || length < sent.length) && { unsure: true as const }) };
}

export function macComputer(
  check: (botInput?: boolean) => Promise<Availability>,
  outside: OutsideClawtrate,
  start: (signal: AbortSignal) => Promise<Driver>,
  open?: (permission: "recording" | "accessibility") => Promise<void>,
  viewer = false,
  keyboard?: ReturnType<typeof keyboardOf>,
  /** A bot waits while the person uses the keyboard or mouse. Without it nothing waits. */
  use?: ReadInputUse,
  menu?: MacMenu,
): ComputerHost {
  const person = use && personWatch(use, menu);
  function menuHold(): ComputerResult | undefined {
    const hold = menu?.hold();
    if (!hold) return;
    return hold === "open" ? { status: "person", menu: "open" } : { status: "person" };
  }
  let driver: Driver | undefined;
  let picture: Picture | undefined;
  let active: AbortController | undefined;
  /** Until each driver closed here is gone. */
  let leaving: Promise<unknown> | undefined;
  // Set by a run's first action, even one that fails. A driver can start again within the run, so
  // only the end of the run clears it.
  let begun = false;
  function close() {
    active?.abort();
    const gone = driver?.gone;
    driver?.close();
    driver = picture = undefined;
    if (!gone) return;
    const all: Promise<void> = Promise.all([leaving, gone]).then(() => {
      if (leaving === all) leaving = undefined;
    });
    leaving = all;
  }
  return {
    close() {
      begun = false;
      close();
    },
    async perform(action, signal, until): Promise<ComputerResult> {
      // An answer after a stop says that nothing more goes in: whoever stopped it waits for one.
      if (leaving) await leaving;
      if (active || signal.aborted) return { status: "failed" };
      active = new AbortController();
      const stop = AbortSignal.any([signal, active.signal]);
      signal.addEventListener("abort", close, { once: true });
      const started = macTime();
      let done = "";
      let sending = false;
      let opening: AbortSignal | undefined;
      const partly = (result: ComputerResult): ComputerResult => {
        const typed = action.action === "type" && typedOf(action.text, done, sending);
        return typed ? { ...result, typed } : result;
      };
      try {
        const botInput =
          !viewer &&
          action.action !== "check" &&
          action.action !== "settings" &&
          action.action !== "quiet" &&
          action.action !== "screenshot";
        const status = await check(botInput);
        stop.throwIfAborted();
        if (action.action === "settings") {
          if (status === action.permission) await open?.(status);
          return { status };
        }
        if (status !== "ready") close();
        if (action.action === "check" || status !== "ready") return { status };
        if (action.action === "quiet") {
          const quiet = !person || (await person.quiet(stop));
          stop.throwIfAborted();
          if (!quiet) return { status: "person" };
          return (
            menuHold() ?? {
              status: !picture || picture.menu || person?.since(picture.at) ? "stale" : "ready",
            }
          );
        }
        stop.throwIfAborted();
        const takeBack = !begun && action.action === "screenshot" ? keyboard?.held() : undefined;
        begun = true;
        const session = driver ?? (await start(stop));
        if (stop.aborted) {
          session.close();
          return { status: "failed" };
        }
        driver = session;
        if ("x" in action || (viewer && action.action !== "screenshot")) {
          if (
            !picture ||
            ("x" in action && !inside(action, picture)) ||
            (action.action === "drag" && !inside(action.to, picture))
          )
            return { status: "stale" };
          const { details } = await session.call("get_screen_size", {}, stop);
          if (
            details.width !== picture.screenWidth ||
            details.height !== picture.screenHeight ||
            details.scale_factor !== picture.scale
          )
            return { status: "stale" };
        }
        // Starting the driver or checking geometry can span a lock, revocation or new dialog.
        // Check focus again at the last await before sending bot input.
        const now = await check(botInput);
        stop.throwIfAborted();
        if (now !== "ready") {
          close();
          return { status: now };
        }
        if (action.action === "screenshot") {
          await person?.looked(stop);
          const at = macTime();
          const before = menu?.signal;
          // The driver binds the capped PNG to the session and maps its pixels back on Retina.
          const { details, png } = await session.call(
            "get_desktop_state",
            { max_image_dimension: 1440 },
            stop,
          );
          const {
            screenshot_width: width,
            screenshot_height: height,
            screen_width: screenWidth,
            screen_height: screenHeight,
            scale_factor: scale,
            screenshot_original_width: fullWidth = width,
            screenshot_original_height: fullHeight = height,
          } = details;
          if (
            !png ||
            !size(width) ||
            !size(height) ||
            !size(screenWidth) ||
            !size(screenHeight) ||
            !size(fullWidth) ||
            !size(fullHeight) ||
            typeof scale !== "number" ||
            scale <= 0 ||
            Math.max(width, height) > 1440
          )
            throw new Error("Invalid screen geometry.");
          const after = await check();
          stop.throwIfAborted();
          if (after !== "ready") {
            close();
            return { status: after };
          }
          picture = {
            width,
            height,
            screenWidth,
            screenHeight,
            scale,
            across: fullWidth / width / scale,
            down: fullHeight / height / scale,
            at,
            menu: before?.aborted === true,
          };
          // The person may be writing in Clawtrate. Only the driver in front has the keyboard taken
          // back from it, never an app the person or the bot has gone to.
          if (
            takeBack &&
            (await keyboard!.taken(stop).catch(() => false)) &&
            !stop.aborted &&
            !menu?.signal.aborted
          )
            takeBack();
          return { status: "picture", width, height, png };
        }
        const recheck = async (): Promise<ComputerResult | undefined> => {
          const now = await check(botInput);
          stop.throwIfAborted();
          if (now === "ready") return;
          close();
          return { status: now };
        };
        // Clawtrate's own windows are only for the person. Asking where this would land is the last
        // thing awaited before each piece of input, right after whether the person is using the Mac.
        const refusal = async (where: Landing[]): Promise<ComputerResult | undefined> => {
          const end = Math.min(macTime() + FOCUS_MS, (until ?? Infinity) - REPLY_MS);
          let checked = true;
          for (;;) {
            if (await person?.busy(stop)) return { status: "person" };
            const held = menuHold();
            if (held) return held;
            let clear = true;
            for (const each of where) clear &&= await outside(each, stop).catch(() => false);
            stop.throwIfAborted();
            if (!clear) {
              if (where[0] !== "keyboard") return { status: "own-window" };
              if (macTime() >= end) return (await recheck()) ?? { status: "own-window" };
              await pause(FOCUS_STEP_MS, stop);
              checked = false;
            } else if (checked) {
              // A busy event loop can defer the abort timer until after these checks.
              return until !== undefined && macTime() >= until ? { status: "stale" } : undefined;
            } else {
              // Time has passed. Repeat the other checks, then ask once more.
              const lost = await recheck();
              if (lost) return lost;
              checked = true;
            }
          }
        };
        const parts: Input[] =
          action.action === "type"
            ? pieces(action.text).map((text) => ({ ...action, text }))
            : [action];
        let confirmed = true;
        for (const [index, part] of parts.entries()) {
          if (index > 0) {
            if (macTime() - started > TYPE_MS) return partly({ status: "sent" });
            if (lineBreak(done.at(-1)!)) await pause(AFTER_RETURN_MS, stop);
            const lost = await recheck();
            if (lost) return partly(lost);
          } else if (part.action === "type" && person && person.settling() > 0) {
            await pause(person.settling(), stop);
            const lost = await recheck();
            if (lost) return lost;
          }
          const refused = await refusal(landings(part, picture));
          if (refused) return partly(refused);
          // The menu may have opened while the helper was checking the landing.
          const held = menuHold();
          if (held) return partly(held);
          if (picture?.menu) return partly({ status: "stale" });
          const [name, args] = input(part);
          sending = true;
          person?.sending(part);
          opening = menu?.signal;
          opening?.addEventListener("abort", close, { once: true });
          let reply: Awaited<ReturnType<Driver["call"]>>;
          try {
            reply = await session.call(name, { ...args, target }, stop);
          } finally {
            opening?.removeEventListener("abort", close);
          }
          stop.throwIfAborted();
          opening = undefined;
          const { details } = reply;
          const meanwhile = await person?.sent(stop);
          if (
            details.effect !== "confirmed" &&
            details.effect !== "unverifiable" &&
            details.effect !== "partial"
          )
            return partly({ status: "failed" });
          // Some of this piece may never have arrived, so it doesn't count as typed for sure.
          if (meanwhile === "dropped" && part.action === "type")
            return partly({ status: "person" });
          sending = false;
          confirmed &&= details.effect === "confirmed";
          if (part.action === "type") done += part.text;
          // The rest would mix with what the person types. After the last piece only the next waits.
          if (meanwhile && index < parts.length - 1) return partly({ status: "person" });
        }
        return { status: confirmed ? "confirmed" : "sent" };
      } catch (error) {
        close();
        if (sending) person?.over();
        if (opening?.aborted && !signal.aborted) {
          await leaving;
          return partly({ status: "person", menu: "interrupted" });
        }
        if (error instanceof CaptureConfirmationRequired) return { status: "confirmation" };
        return partly({ status: "failed" });
      } finally {
        signal.removeEventListener("abort", close);
        active = undefined;
      }
    },
  };
}

/** Started fresh each time: an old process can keep an earlier denial. It never asks macOS for access. */
async function screenState(helpers: string): Promise<string> {
  const { stdout } = await promisify(execFile)(join(helpers, "ClawtrateConsole"), [], {
    timeout: 2000,
  });
  return stdout.trim();
}

/** Which of the two Mac permissions the app has, for its own Settings. One it can't tell is left out. */
export async function macPermissions(
  helpers: string,
  accessible: () => boolean,
): Promise<{ recording?: boolean; accessibility: boolean }> {
  const state = await screenState(helpers).catch(() => "failed");
  return {
    ...((state === "ready" || state === "recording") && { recording: state === "ready" }),
    accessibility: accessible(),
  };
}

/**
 * At a person's press alone: the page in System Settings for one of them. macOS lists an app there
 * only once it has asked, so for one not given the signed helper asks first and opens the page.
 * One given already, or a helper that can't ask, opens the page as it is.
 */
export async function openPermission(
  helpers: string,
  permission: "recording" | "accessibility",
  accessible: () => boolean,
  open: (url: string) => Promise<void>,
): Promise<void> {
  if ((await macPermissions(helpers, accessible))[permission] === false) {
    const helper = macPipe({ paired: join(helpers, "ClawtrateConsole") }, "check");
    const said = await helper.read(permission === "recording" ? "r" : "a");
    helper.close();
    if (said === "accessibility" || said === "recording") return;
  }
  await open(
    "x-apple.systempreferences:com.apple.preference.security?" +
      (permission === "recording" ? "Privacy_ScreenCapture" : "Privacy_Accessibility"),
  );
}

/** The desktop's driver and preview share the app's Mac permissions. */
export function appComputer(
  appId: string,
  helpers: string,
  accessible: () => boolean,
  open: (url: string) => Promise<void>,
  userStopped?: () => void,
  held?: HeldKeyboard,
  menu?: MacMenu,
): ComputerHost {
  const preview = screenPreview(join(helpers, "ClawtrateConsole"), userStopped);
  const helper = macPipe(join(helpers, "ClawtrateConsole"), "input");
  const host = macComputer(
    async () => {
      const state = await screenState(helpers);
      if (state === "locked" || state === "display") return state;
      if (state !== "ready" && state !== "recording") return "locked";
      return accessible() ? state : "accessibility";
    },
    outsideClawtrate(helper),
    (signal) => startDriver(join(helpers, "cua-driver"), signal, { appId }),
    (permission) => openPermission(helpers, permission, accessible, open),
    false,
    keyboardOf(held, helper),
    inputUse(helper),
    menu,
  );
  return {
    perform: host.perform,
    preview: preview.read,
    close() {
      preview.close();
      helper.close();
      host.close();
    },
  };
}

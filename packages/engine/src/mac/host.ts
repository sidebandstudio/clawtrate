import { join } from "node:path";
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
import {
  CaptureConfirmationRequired,
  NotInFront,
  screenState,
  startDriver,
  type Driver,
} from "./driver.ts";
import {
  askLast,
  keyboardOf,
  outsideClawtrate,
  sameReceiver,
  seenIn,
  type AskLast,
  type FrontWindows,
  type HeldKeyboard,
  type Landing,
  type OutsideClawtrate,
} from "./own-window.ts";
import { inputUse, personWatch, type InputUse, type ReadInputUse } from "./person.ts";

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
// System Settings can be too slow to answer while it loads a page. Ask it again until it has.
const SETTINGS_MS = 2000;
const SETTINGS_STEP_MS = 100;
type Availability =
  | "failed"
  | "slow"
  | "check-timeout"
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
};
/** What a bot goes by until it looks again. */
type Look = {
  /** When the picture was asked for: anything later may not be in it. */
  at: number;
  /** The windows there right before the picture and still right after it. Undefined if never asked. */
  windows: FrontWindows | undefined;
  /** Somebody used the Mac since. It stays so until the next look, whatever can still be told. */
  used?: true;
};
/**
 * So many actions held up because it can't be told what is in front, with none sent in between, and
 * the bot stops using the Mac for its turn. A picture that works out doesn't start it anew.
 */
const UNTOLD = 2;
/** How often it is asked again after a press while windows still move, as when it brought one forward. */
const SETTLES = 10;
/** How often it is asked where the keyboard is while the driver types a piece. */
const FOLLOW_MS = 20;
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
  check: (botInput?: boolean, stop?: AbortSignal, initial?: boolean) => Promise<Availability>,
  outside: OutsideClawtrate,
  start: (signal: AbortSignal) => Promise<Driver>,
  open?: (permission: "recording" | "accessibility") => Promise<void>,
  viewer = false,
  keyboard?: ReturnType<typeof keyboardOf>,
  /** A bot waits while the person uses the keyboard or mouse. Without it nothing waits. */
  use?: ReadInputUse,
  /** A bot looks again once another window is where its input goes. Without it that goes unseen. */
  last?: AskLast,
): ComputerHost & { displayChanged(): void } {
  /** What the last question before an input said of the Mac's use, for the watch to take in. */
  let said: InputUse | undefined;
  const person = use && personWatch(async (signal) => said ?? (await use(signal)));
  /** Where the last answer said a press would go: for each point the window that gets it. */
  let aim:
    | {
        points: Point[];
        windows: FrontWindows["windows"];
        before: FrontWindows["windows"];
      }
    | undefined;
  let untold = 0;
  const giveUp = () => (++untold >= UNTOLD ? "capture-failed" : "stale");
  let displayRevision = 0;
  let driver: Driver | undefined;
  let picture: Picture | undefined;
  // Kept when only the driver ends: what it goes by is no newer for that.
  let look: Look | undefined;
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
  // Either the sharing stream or the keyboard watch can see a new main display first.
  function displayChanged() {
    displayRevision++;
    look = undefined;
    close();
  }
  /** Whether anybody used the Mac since the bot's look, or it has none. */
  function used(): boolean {
    if (look && person?.since(look.at)) look.used = true;
    return !look || look.used === true;
  }
  async function askNow(stop: AbortSignal, points: readonly Point[] = []) {
    const answer = await last!(points, stop).catch(() => undefined);
    stop.throwIfAborted();
    const before = look?.windows?.display;
    const now = typeof answer === "object" && answer.windows.display;
    if (before && now && before !== now) {
      displayChanged();
      stop.throwIfAborted();
    }
    return answer;
  }
  /**
   * The last question before an input, answered as one: has anybody used the Mac since the bot's look,
   * and is what this goes to what the bot saw there? Undefined if it may go in. No answer is never a
   * yes, and one missing now is not the same as one missing at the look.
   */
  async function changed(where: Landing[], stop: AbortSignal) {
    aim = undefined;
    if (!last) return;
    if (!look?.windows) return "stale";
    const points = where.filter((each) => each !== "keyboard");
    const asked = macTime();
    const answer = await askNow(stop, points);
    stop.throwIfAborted();
    if (!answer) return giveUp();
    if (answer === "old") return answer;
    if (answer === "moving") return "stale";
    if (answer.use) {
      // The watch counts back from now. The answer is from when it was asked: on its way for a while,
      // it would make the bot's own last key look like one after it.
      said = { ...answer.use, idle: answer.use.idle + (macTime() - asked) };
      const busy = await person?.busy(stop).finally(() => (said = undefined));
      const since = used();
      if (busy) return "person";
      if (since) return "stale";
    }
    const { windows } = look;
    if (where.includes("keyboard")) {
      if (!answer.windows.told) return giveUp();
      // It has come into the picture since.
      if (!windows.told) return "stale";
    }
    if (windows.keys !== answer.windows.keys) return "stale";
    for (const [i, point] of points.entries())
      if (!sameReceiver(windows, answer.windows, point, answer.hits[i]!)) return "stale";
    if (points.length > 0) {
      // Each was just found to be in the picture, so none is missing.
      const before = answer.windows.windows;
      const under = answer.hits.map((hit) => before.find(({ id }) => id === hit)!);
      aim = { points, windows: under, before };
    }
    untold = 0;
  }
  /**
   * After a press: whether the window moved, closed or was covered. The press itself can do any
   * of those things. A menu can open or close with a press, so only ordinary windows count.
   */
  async function missed(stop: AbortSignal): Promise<boolean> {
    if (!aim) return false;
    const { points, windows, before } = aim;
    let answer = await askNow(stop, points);
    for (let again = 0; answer === "moving" && again < SETTLES; again++) {
      await pause(FOCUS_STEP_MS, stop);
      answer = await askNow(stop, points);
    }
    if (!answer || typeof answer === "string") return true;
    const now = answer.windows.windows;
    if (windows.some(({ id, ordinary }) => ordinary && !now.some((each) => each.id === id)))
      return true;
    // Dragging a window away can reveal one that was already underneath. A new window over
    // the start, or a different one there while the original stayed put, is another matter.
    if (points.length === 2 && windows[0]!.ordinary) {
      const start = now.find(({ id }) => id === answer.hits[0]);
      if (!start) return true;
      if (start.ordinary && start.id !== windows[0]!.id) {
        if (now.some(({ at }) => at === windows[0]!.at)) return true;
        if (!before.some(({ at, holds }) => at === start.at && holds(points[0]!))) return true;
      }
    }
    // Where a click went, or the end of a drag. The window it was for can have come along with it.
    if (!windows.at(-1)!.ordinary) return false;
    const there = now.find(({ id }) => id === answer.hits.at(-1));
    if (!there) return true;
    if (!there.ordinary) return false;
    if (points.length === 1) return there.at !== windows[0]!.at;
    return !windows.some(({ id }) => id === there.id);
  }
  /** After a piece of text: whether it surely went where the bot saw the keyboard. */
  async function strayed(stop: AbortSignal) {
    if (!last) return;
    const answer = await askNow(stop);
    if (!answer) return giveUp();
    if (answer === "old") return answer;
    return answer !== "moving" && look?.windows?.keys === answer.windows.keys ? undefined : "stale";
  }
  /** While the driver types a piece: whether the keyboard was elsewhere at any time it was asked. */
  function follow(stop: AbortSignal) {
    const typed = new AbortController();
    const until = AbortSignal.any([stop, typed.signal]);
    let moved = false;
    const left = (async () => {
      for (;;) {
        await pause(FOLLOW_MS, until);
        const astray = await strayed(stop);
        if (astray === "stale") {
          // A moving window can precede the answer naming the new display. Keep watching.
          moved = true;
        } else if (astray) return astray;
      }
    })().catch(() => (moved ? ("stale" as const) : undefined));
    return () => {
      typed.abort();
      return left;
    };
  }
  return {
    displayChanged,
    close() {
      begun = false;
      look = undefined;
      untold = 0;
      close();
    },
    async perform(action, signal, until): Promise<ComputerResult> {
      // An answer after a stop says that nothing more goes in: whoever stopped it waits for one.
      if (leaving) await leaving;
      if (active || signal.aborted) return { status: "failed" };
      const display = displayRevision;
      active = new AbortController();
      const stop = AbortSignal.any([signal, active.signal]);
      signal.addEventListener("abort", close, { once: true });
      const started = macTime();
      let done = "";
      let sending = false;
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
        const status = await check(botInput, stop, true);
        stop.throwIfAborted();
        if (action.action === "settings") {
          if (status === action.permission) await open?.(status);
          return { status };
        }
        if (status !== "ready") close();
        if (action.action === "check" || status !== "ready") return { status };
        if (action.action === "quiet") {
          const busy = await person?.busy(stop);
          stop.throwIfAborted();
          if (busy) return { status: "person" };
          return { status: !picture || used() ? "stale" : "ready" };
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
          stop.throwIfAborted();
          if (
            details.width !== picture.screenWidth ||
            details.height !== picture.screenHeight ||
            details.scale_factor !== picture.scale
          )
            return { status: "stale" };
        }
        // Starting the driver or checking geometry can span a lock, revocation or new dialog.
        // Check focus again at the last await before sending bot input.
        const now = await check(botInput, stop);
        stop.throwIfAborted();
        if (now !== "ready") {
          close();
          return { status: now };
        }
        if (action.action === "screenshot") {
          let at = 0;
          let windows: FrontWindows | undefined;
          // The one before counts no more, also if this one doesn't work out.
          if (last) look = undefined;
          let shot: Awaited<ReturnType<Driver["call"]>>;
          for (let again = false; ; again = true) {
            await person?.looked(stop);
            stop.throwIfAborted();
            // From before the picture: what a person does while it is taken may not be in it.
            at = macTime();
            const before = last && (await askNow(stop));
            stop.throwIfAborted();
            // The driver binds the capped PNG to the session and maps its pixels back on Retina.
            shot = await session.call("get_desktop_state", { max_image_dimension: 1440 }, stop);
            stop.throwIfAborted();
            const then = last && (await askNow(stop));
            stop.throwIfAborted();
            if (!last) break;
            if (before === "old" || then === "old") return { status: "old" };
            // No picture without its windows: the bot would go by one that nothing can be checked against.
            if (!before || !then) return { status: giveUp() };
            if (before !== "moving" && then !== "moving")
              windows = seenIn(before.windows, then.windows);
            if (windows) break;
            // A window came, went or moved meanwhile: which one the picture shows can't be known.
            if (again) return { status: "stale" };
          }
          const { details, png } = shot;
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
          const after = await check(false, stop);
          stop.throwIfAborted();
          if (after !== "ready") {
            close();
            return { status: after };
          }
          // The stream can report a new display while the keyboard check is pending.
          if (takeBack && (await keyboard!.taken(stop).catch(() => false)) && !stop.aborted)
            takeBack();
          stop.throwIfAborted();
          picture = {
            width,
            height,
            screenWidth,
            screenHeight,
            scale,
            across: fullWidth / width / scale,
            down: fullHeight / height / scale,
          };
          look = { at, windows };
          return { status: "picture", width, height, png };
        }
        const recheck = async (): Promise<ComputerResult | undefined> => {
          const now = await check(botInput, stop);
          stop.throwIfAborted();
          if (now === "ready") return;
          close();
          return { status: now };
        };
        // Clawtrate's own windows are only for the person. Asking where this would land comes right
        // after whether the person is using the Mac, before each piece of input. What anybody did since
        // the bot's look, or another window where this goes, whoever brought it there, means that the
        // bot looks again first. That is the last thing awaited, so a window that came forward during
        // the other questions counts too.
        const refusal = async (where: Landing[]): Promise<ComputerResult | undefined> => {
          const end = Math.min(macTime() + FOCUS_MS, (until ?? Infinity) - REPLY_MS);
          let checked = true;
          for (;;) {
            const busy = await person?.busy(stop);
            const stale = last && used();
            if (busy) return { status: "person" };
            if (stale) return { status: "stale" };
            let clear = true;
            for (const each of where) clear &&= await outside(each, stop).catch(() => false);
            stop.throwIfAborted();
            if (!clear) {
              if (where[0] !== "keyboard") return { status: "own-window" };
              if (macTime() >= end) return (await recheck()) ?? { status: "own-window" };
              await pause(FOCUS_STEP_MS, stop);
              checked = false;
            } else if (checked) {
              const other = await changed(where, stop);
              if (other) return { status: other };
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
          stop.throwIfAborted();
          const [name, args] = input(part);
          sending = true;
          person?.sending(part);
          const followed = last && part.action === "type" ? follow(stop) : undefined;
          const { details } = await session
            .call(name, { ...args, target }, stop)
            .catch((error: unknown) => {
              void followed?.();
              throw error;
            });
          const left = await followed?.();
          stop.throwIfAborted();
          const meanwhile = await person?.sent(stop);
          stop.throwIfAborted();
          // Kept with the look as it is seen, whatever the times say or a later question can't.
          if (look && (meanwhile || used())) look.used = true;
          if (
            details.effect !== "confirmed" &&
            details.effect !== "unverifiable" &&
            details.effect !== "partial"
          )
            return partly({ status: "failed" });
          const elsewhere = await missed(stop);
          stop.throwIfAborted();
          if (elsewhere) {
            if (look) look.used = true;
            return { status: "elsewhere" };
          }
          // Some of this piece may never have arrived, so it doesn't count as typed for sure.
          if (meanwhile === "dropped" && part.action === "type")
            return partly({ status: "person" });
          // Nor does it unless the same window was in front all along.
          const astray = part.action === "type" && (left ?? (await strayed(stop)));
          stop.throwIfAborted();
          if (astray) return partly({ status: meanwhile ? "person" : astray });
          // The driver says how many characters of it went in. The rest of the piece isn't sure.
          if (part.action === "type" && details.effect === "partial") {
            const some = Number(details.delivered_chars);
            done += [...part.text]
              .slice(0, Number.isInteger(some) ? Math.max(0, some) : 0)
              .join("");
            return partly({ status: "stale" });
          }
          sending = false;
          confirmed &&= details.effect === "confirmed";
          if (part.action === "type") done += part.text;
          // The rest would mix with what the person types. After the last piece only the next waits.
          if (meanwhile && index < parts.length - 1) return partly({ status: "person" });
        }
        return { status: confirmed ? "confirmed" : "sent" };
      } catch (error) {
        if (error instanceof NotInFront && !stop.aborted) {
          // The driver refused this piece before sending it. Earlier pieces still count.
          sending = false;
          return partly({ status: "behind" });
        }
        close();
        if (sending) person?.over();
        // A piece in flight is uncertain. The bot must check the field before typing again.
        // Other inputs have no partial result and must never be reported as unsent.
        if (
          display !== displayRevision &&
          !signal.aborted &&
          (!sending || action.action === "type")
        )
          return partly({ status: "stale" });
        if (error instanceof CaptureConfirmationRequired) return { status: "confirmation" };
        return partly({ status: "failed" });
      } finally {
        signal.removeEventListener("abort", close);
        active = undefined;
      }
    },
  };
}

/** Which of the two Mac permissions the app has, for its own Settings. A timed-out read is unknown. */
export async function macPermissions(
  helpers: string,
  accessible: () => boolean,
): Promise<{ recording?: boolean | null; accessibility: boolean }> {
  const state = await screenState(helpers);
  return {
    ...(state === "check-timeout" && { recording: null }),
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
  const given = (await macPermissions(helpers, accessible))[permission];
  if (given === undefined || given === null) return;
  return showPermission(helpers, permission, given, open);
}

// A press on the bot's card already checked this grant in perform. Use that answer
// immediately, without a second read whose timeout could leave the old card up.
async function showPermission(
  helpers: string,
  permission: "recording" | "accessibility",
  given: boolean,
  open: (url: string) => Promise<void>,
): Promise<void> {
  if (!given) {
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
): ComputerHost {
  const preview = screenPreview(join(helpers, "ClawtrateConsole"), userStopped);
  const helper = macPipe(join(helpers, "ClawtrateConsole"), "input");
  const host = macComputer(
    async (botInput, stop, initial) => {
      const state = await screenState(helpers, stop, initial === true);
      if (state === "locked" || state === "display" || state === "check-timeout") return state;
      if (state !== "ready" && state !== "recording") return "failed";
      if (!accessible()) return "accessibility";
      if (!botInput || state !== "ready") return state;
      // A prompt or a sheet in System Settings is only the person's, whether or not the bot saw it.
      const end = macTime() + SETTINGS_MS;
      let answer = await helper.read("i");
      while ((answer === "settings" || answer === "nobody") && macTime() < end) {
        await pause(SETTINGS_STEP_MS, stop!);
        answer = await helper.read("i");
      }
      if (answer === "clear") return state;
      if (answer === "dialog") return answer;
      if (answer === "settings") return "slow";
      // A stray line must never answer the next question.
      helper.close();
      return "failed";
    },
    outsideClawtrate(helper),
    (signal) => startDriver(join(helpers, "cua-driver"), signal, { appId }),
    (permission) => showPermission(helpers, permission, false, open),
    false,
    keyboardOf(held, helper),
    inputUse(helper),
    askLast(helper),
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

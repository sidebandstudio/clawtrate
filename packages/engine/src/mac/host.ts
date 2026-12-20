import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  macTime,
  type ComputerAction,
  type ComputerHost,
  type ComputerResult,
  type Point,
} from "../computer.ts";
import { screenPreview } from "./preview.ts";
import { CaptureConfirmationRequired, startDriver, type Driver } from "./driver.ts";

const target = { kind: "desktop", display_id: "primary" };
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
};

function input(
  action: Exclude<ComputerAction, { action: "check" | "screenshot" | "settings" }>,
): [string, Record<string, unknown>] {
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

export function macComputer(
  check: (botInput?: boolean) => Promise<Availability>,
  start: (signal: AbortSignal) => Promise<Driver>,
  open?: (permission: "recording" | "accessibility") => Promise<void>,
  viewer = false,
): ComputerHost {
  let driver: Driver | undefined;
  let picture: Picture | undefined;
  let active: AbortController | undefined;
  function close() {
    active?.abort();
    driver?.close();
    driver = picture = undefined;
  }
  return {
    close,
    async perform(action, signal, until): Promise<ComputerResult> {
      if (active || signal.aborted) return { status: "failed" };
      active = new AbortController();
      const stop = AbortSignal.any([signal, active.signal]);
      signal.addEventListener("abort", close, { once: true });
      try {
        const botInput =
          !viewer &&
          action.action !== "check" &&
          action.action !== "settings" &&
          action.action !== "screenshot";
        const status = await check(botInput);
        stop.throwIfAborted();
        if (action.action === "settings") {
          if (status === action.permission) await open?.(status);
          return { status };
        }
        if (status !== "ready") close();
        if (action.action === "check" || status !== "ready") return { status };
        stop.throwIfAborted();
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
          } = details;
          if (
            !png ||
            !size(width) ||
            !size(height) ||
            !size(screenWidth) ||
            !size(screenHeight) ||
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
          picture = { width, height, screenWidth, screenHeight, scale };
          return { status: "picture", width, height, png };
        }
        // A busy event loop can defer the abort timer until after these checks.
        if (until !== undefined && macTime() >= until) return { status: "stale" };
        const [name, args] = input(action);
        const { details } = await session.call(name, { ...args, target }, stop);
        if (details.effect === "confirmed") return { status: "confirmed" };
        if (details.effect === "unverifiable" || details.effect === "partial")
          return { status: "sent" };
        return { status: "failed" };
      } catch (error) {
        close();
        if (error instanceof CaptureConfirmationRequired) return { status: "confirmation" };
        return { status: "failed" };
      } finally {
        signal.removeEventListener("abort", close);
        active = undefined;
      }
    },
  };
}

/** The desktop's driver and preview share the app's Mac permissions. */
export function appComputer(
  appId: string,
  helpers: string,
  accessible: () => boolean,
  open: (url: string) => Promise<void>,
  userStopped?: () => void,
): ComputerHost {
  const preview = screenPreview(join(helpers, "ClawtrateConsole"), userStopped);
  const host = macComputer(
    async () => {
      const { stdout } = await promisify(execFile)(join(helpers, "ClawtrateConsole"), [], {
        timeout: 2000,
      });
      const state = stdout.trim();
      if (state === "locked" || state === "display") return state;
      if (state !== "ready" && state !== "recording") return "locked";
      return accessible() ? state : "accessibility";
    },
    (signal) => startDriver(join(helpers, "cua-driver"), signal, { appId }),
    (permission) => {
      const pane = permission === "recording" ? "Privacy_ScreenCapture" : "Privacy_Accessibility";
      return open(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
    },
  );
  return {
    perform: host.perform,
    preview: preview.read,
    close() {
      preview.close();
      host.close();
    },
  };
}

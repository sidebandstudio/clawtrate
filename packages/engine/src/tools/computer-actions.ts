import { z } from "zod";
import type { ComputerAction, Point } from "../computer.ts";
import { refuse } from "./tool.ts";

const pixel = z.number().int().min(0).max(16383).optional();
export const input = {
  action: z.enum([
    "screenshot",
    "click",
    "double_click",
    "right_click",
    "move",
    "drag",
    "scroll",
    "key",
    "type",
  ]),
  x: pixel,
  y: pixel,
  to_x: pixel,
  to_y: pixel,
  direction: z.enum(["up", "down", "left", "right"]).optional(),
  amount: z.number().int().min(1).max(100).optional(),
  keys: z.string().min(1).max(80).optional(),
  text: z.string().min(1).max(4096).optional(),
};

/**
 * All a bot on View only may do. Anything not here is refused to it, an action added later among
 * them (`bots/mac-level.ts`).
 */
export const VIEW_ONLY_ACTIONS: ReadonlySet<string> = new Set(["screenshot"]);

const modifiers = new Map([
  ["cmd", "cmd"],
  ["command", "cmd"],
  ["meta", "cmd"],
  ["shift", "shift"],
  ["ctrl", "ctrl"],
  ["control", "ctrl"],
  ["alt", "alt"],
  ["option", "alt"],
]);
const keys =
  /^(?:[a-z]|f(?:[1-9]|1[0-2])|enter|tab|escape|space|backspace|delete|home|end|pageup|pagedown|up|down|left|right)$/;

function point(x?: number, y?: number): Point {
  if (x === undefined || y === undefined)
    return refuse("Give both coordinates from the screenshot.");
  return { x, y };
}

export function actionOf(args: z.infer<z.ZodObject<typeof input>>): ComputerAction {
  const { action, x, y, to_x, to_y, text, direction, amount } = args;
  switch (action) {
    case "screenshot":
      return { action };
    case "type":
      return { action, text: text ?? refuse("Give the text to type.") };
    case "key": {
      const parts =
        args.keys
          ?.toLowerCase()
          .split("+")
          .map((part) => part.trim()) ?? [];
      const last = parts.pop();
      const key = last === "return" ? "enter" : last === "esc" ? "escape" : last;
      if (!key || !keys.test(key))
        return refuse("Give a key or shortcut. Use type for characters.");
      return {
        action,
        key,
        modifiers: parts.map((part) => modifiers.get(part) ?? refuse("Unknown modifier.")),
      };
    }
    case "scroll":
      return {
        action,
        ...point(x, y),
        direction: direction ?? refuse("Give a scroll direction."),
        amount: amount ?? 3,
      };
    case "drag":
      return { action, ...point(x, y), to: point(to_x, to_y) };
    default:
      return { action, ...point(x, y) };
  }
}

// A live view sends positions relative to the displayed picture, without its letterbox.
const fraction = z.number().min(0).lt(1).optional();
const gesture = z.strictObject({
  ...input,
  x: fraction,
  y: fraction,
  to_x: fraction,
  to_y: fraction,
  text: z.string().min(1).max(32).optional(),
});

export function viewerAction(value: unknown, size: { width: number; height: number }) {
  const parsed = gesture.safeParse(value);
  if (!parsed.success || parsed.data.action === "screenshot") return;
  const args = parsed.data;
  for (const name of ["x", "y", "to_x", "to_y"] as const) {
    const part = args[name];
    if (part !== undefined)
      args[name] = Math.floor(part * (name.endsWith("x") ? size.width : size.height));
  }
  try {
    return actionOf(args);
  } catch {
    return;
  }
}

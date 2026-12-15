import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ComputerAction, ComputerHost, ComputerResult, Point } from "../computer.ts";
import { defineTool, refuse, type Tool, type ToolContext } from "./tool.ts";

const pixel = z.number().int().min(0).max(16383).optional();
const input = {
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

function actionOf(args: z.infer<z.ZodObject<typeof input>>): ComputerAction {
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

const stopped = "Computer use stopped.";
const unavailable = "This Mac couldn't carry out that action.";
function resultOf(result: ComputerResult) {
  switch (result.status) {
    case "picture":
      return { text: `Screenshot, ${result.width} by ${result.height} pixels.`, png: result.png };
    case "sent":
      return "Input sent. Check the result with a screenshot.";
    case "confirmed":
      return "Done.";
    case "stale":
      return refuse("Take a fresh screenshot before using those coordinates.");
    case "locked":
      return refuse("This Mac is locked.");
    case "display":
      return refuse("This Mac has no available display.");
    case "accessibility":
      return refuse("Clawtrate needs Accessibility access on this Mac.");
    case "recording":
      return refuse("Clawtrate needs Screen Recording access on this Mac.");
    default:
      return refuse(unavailable);
  }
}

async function allowed(context: ToolContext, turnId: string, name: string) {
  const requestId = `computer-${randomUUID()}`;
  const answer = await context.awaitAnswer(
    turnId,
    requestId,
    () =>
      context.commit("turn.request", {
        turnId,
        requestId,
        kind: "approval",
        status: "open",
        prompt: `${name} wants to use this Mac`,
        options: [{ id: "task", label: "Allow for this task" }],
      }).events.length > 0,
  );
  return answer !== undefined && "optionId" in answer && answer.optionId === "task";
}

/** A single turn owns the display. A second call cannot queue input behind a pending approval. */
export function computerTool(host: ComputerHost | null) {
  let owner: { taskId: string; turnId: string; stop: AbortController; busy: boolean } | undefined;
  const tasks = new Set<string>();
  const close = () => {
    owner?.stop.abort();
    owner = undefined;
    host?.close();
  };
  const tool: Tool = defineTool({
    name: "computer",
    description:
      "See and use this Mac. Take a screenshot first. Use pixels from the latest screenshot for x,y " +
      "and drag to to_x,to_y. Scroll by lines. Give keys like cmd+space or enter, or text to type. " +
      "Clawtrate asks for access. If the Mac is locked or unavailable, stop, say why in one line, " +
      "and do not retry or ask anyone to unlock it.",
    input,
    async run(args, context) {
      const action = actionOf(args);
      const { record, taskId, botId } = context;
      const turn = record.snapshot(taskId, 1).turns.find((t) => t.status === "running");
      if (!turn || turn.stopRequested || context.signal.aborted) return refuse(stopped);
      const bot = record.shell().bots.find((b) => b.id === botId);
      if (!bot || turn.worksOn !== undefined) return refuse("This bot can't use this Mac.");
      if (!host) return refuse(`Open Clawtrate on this Mac to let ${bot.name} use it.`);
      const run = (owner ??= { taskId, turnId: turn.id, stop: new AbortController(), busy: false });
      if (run.turnId !== turn.id || run.busy) return refuse("This Mac is already in use.");
      if (run.stop.signal.aborted) return refuse(stopped);
      run.busy = true;
      const signal = AbortSignal.any([context.signal, run.stop.signal]);
      try {
        if (!tasks.has(taskId)) {
          const state = await host.perform({ action: "check" }, signal);
          if (
            state.status === "locked" ||
            state.status === "display" ||
            state.status === "failed"
          ) {
            run.stop.abort();
            return resultOf(state);
          }
          if (signal.aborted || !(await allowed(context, turn.id, bot.name)) || signal.aborted) {
            run.stop.abort();
            return refuse(stopped);
          }
          tasks.add(taskId);
        }
        const result = await host.perform(action, signal);
        if (signal.aborted) return refuse(stopped);
        if (result.status === "locked" || result.status === "display") run.stop.abort();
        return resultOf(result);
      } finally {
        run.busy = false;
      }
    },
  });
  return {
    tool,
    close,
    end(taskId: string | null, turnId?: unknown) {
      if (turnId === undefined && taskId) tasks.delete(taskId);
      if (owner && owner.taskId === taskId && (turnId === undefined || turnId === owner.turnId))
        close();
    },
  };
}

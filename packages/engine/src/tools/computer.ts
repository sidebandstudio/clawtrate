import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Payload } from "../types.ts";
import type { DirectCall } from "../server.ts";
import type { DirectRequest } from "../bots/work.ts";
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

function openCard(
  context: ToolContext,
  request: { turnId: string; requestId: string },
  signal: AbortSignal,
) {
  const settle = (status: "answered" | "dismissed") =>
    context.commit("turn.request", { ...request, status });
  const dismiss = () => settle("dismissed");
  signal.addEventListener("abort", dismiss, { once: true });
  return {
    open: () =>
      !signal.aborted &&
      context.commit("turn.request", { ...request, status: "open" }).events.length > 0,
    finish(granted?: boolean) {
      signal.removeEventListener("abort", dismiss);
      if (granted !== undefined && !signal.aborted) settle(granted ? "answered" : "dismissed");
    },
  };
}

async function ask(context: ToolContext, turnId: string, name: string, signal: AbortSignal) {
  const request = {
    turnId,
    requestId: `computer-${randomUUID()}`,
    kind: "approval",
    action: { kind: "access", computer: "consent" },
    prompt: `${name} wants to use this Mac`,
    options: [
      { id: "allow_once", label: "Allow for this task" },
      { id: "always_allow", label: "Always allow" },
    ],
  };
  const card = openCard(context, request, signal);
  const answer = await context
    .awaitAnswer(turnId, request.requestId, card.open, signal)
    .finally(() => card.finish());
  if (signal.aborted || !answer) return false;
  if (!("optionId" in answer) || !["allow_once", "always_allow"].includes(answer.optionId))
    return false;
  return (
    context.commit("computer.permission", {
      botId: context.botId,
      on: true,
      ...(answer.optionId === "allow_once" && { taskId: context.taskId }),
    }).events.length > 0
  );
}

type Permission = "accessibility" | "recording";
type Waiting = { turnId: string; requestId: string; open: boolean };

/** A single turn owns the display. A second call cannot queue input behind a pending approval. */
export function computerTool(host: ComputerHost | null) {
  let owner:
    | {
        botId: string;
        taskId: string;
        turnId: string;
        stop: AbortController;
        busy: boolean;
        needsPicture: boolean;
      }
    | undefined;
  let waiting: Waiting | undefined;
  // This belongs to the person, not to a run. A different bot or a new turn must also wait.
  let held: AbortController | undefined;
  let dispatch: Promise<ComputerResult> | undefined;
  const control: DirectCall = async ({ take }) => {
    if (typeof take !== "boolean") return { refused: "Choose who has control." };
    if (take) {
      held ??= new AbortController();
      if (owner) owner.needsPicture = true;
      // An atomic action already sent to the Mac must settle before we acknowledge takeover.
      await dispatch?.catch(() => undefined);
    } else {
      held?.abort();
      held = undefined;
    }
    return { value: held !== undefined };
  };

  function view(record: ToolContext["record"]): DirectCall {
    return async ({ taskId, full }, signal) => {
      if (
        !host?.preview ||
        typeof taskId !== "string" ||
        typeof full !== "boolean" ||
        signal.aborted
      )
        return { refused: "This view is unavailable." };
      const local = () =>
        record.view((state) => {
          const task = state.task(taskId);
          const bot = task && state.bot(task.botId);
          return bot?.status === "ready" && bot.worksOn === null;
        });
      if (!local()) return { refused: "This task isn't on this Mac." };
      const frame = await host.preview(full);
      if (signal.aborted || !local()) return { refused: "This view has ended." };
      const run = owner;
      const working =
        run?.taskId === taskId &&
        !run.stop.signal.aborted &&
        record.view((state) => state.canUseMac(run.botId, taskId));
      return {
        value: { ...frame, working, control: held !== undefined && dispatch === undefined },
      };
    };
  }

  // Keep the request open while System Settings is in front. Only the Mac can settle it.
  async function waitForGrant(
    context: ToolContext,
    turnId: string,
    permission: Permission,
    signal: AbortSignal,
  ) {
    const requestId = `computer-settings-${randomUUID()}`;
    const request = {
      turnId,
      requestId,
      kind: "approval",
      action: { kind: "access", computer: permission },
      prompt:
        permission === "accessibility"
          ? "Allow Accessibility for Clawtrate"
          : "Allow Screen Recording for Clawtrate",
      options: [{ id: "allow_once", label: "Open System Settings" }],
    };
    const card = openCard(context, request, signal);
    const pending: Waiting = { turnId, requestId, open: false };
    waiting = pending;
    let state: ComputerResult = { status: permission };
    try {
      if (!card.open()) return refuse(stopped);
      while (state.status === permission) {
        await sleep(750, undefined, { signal }).catch(() => undefined);
        if (signal.aborted || !host) return refuse(stopped);
        const action: ComputerAction = pending.open
          ? { action: "settings", permission }
          : { action: "check" };
        pending.open = false;
        state = await host.perform(action, signal);
      }
      return state;
    } finally {
      if (waiting === pending) waiting = undefined;
      const granted =
        state.status === "ready" ||
        (permission === "accessibility" && state.status === "recording");
      card.finish(granted);
    }
  }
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
      const run = (owner ??= {
        botId,
        taskId,
        turnId: turn.id,
        stop: new AbortController(),
        busy: false,
        needsPicture: held !== undefined,
      });
      if (run.turnId !== turn.id || run.busy) return refuse("This Mac is already in use.");
      if (run.stop.signal.aborted) return refuse(stopped);
      run.busy = true;
      const signal = AbortSignal.any([context.signal, run.stop.signal]);
      try {
        const allowed = () => record.view((state) => state.canUseMac(botId, taskId));
        if (!allowed()) {
          const state = await host.perform({ action: "check" }, signal);
          if (
            state.status === "locked" ||
            state.status === "display" ||
            state.status === "failed"
          ) {
            run.stop.abort();
            return resultOf(state);
          }
          if (
            signal.aborted ||
            !(await ask(context, turn.id, bot.name, signal)) ||
            signal.aborted
          ) {
            run.stop.abort();
            return refuse(stopped);
          }
        }
        let result: ComputerResult = { status: "ready" };
        while (!signal.aborted && allowed()) {
          if (result.status === "ready") {
            if (held) {
              const resume = AbortSignal.any([signal, held.signal]);
              await new Promise<void>((resolve) =>
                resume.addEventListener("abort", () => resolve(), { once: true }),
              );
              continue;
            }
            // Never play a queued click or keystroke into a window the person may have changed.
            if (run.needsPicture && action.action !== "screenshot")
              return refuse("Control returned. Take a fresh screenshot before continuing.");
            const sent = (dispatch = host.perform(action, signal));
            try {
              result = await sent;
              if (result.status === "picture" && !held) run.needsPicture = false;
            } finally {
              if (dispatch === sent) dispatch = undefined;
            }
          }
          if (result.status !== "accessibility" && result.status !== "recording") break;
          result = await waitForGrant(context, turn.id, result.status, signal);
        }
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
    callers(
      commit: ToolContext["commit"],
      record: ToolContext["record"],
    ): Record<string, DirectRequest | DirectCall> {
      return {
        "computer.view": view(record),
        "computer.control": control,
        "computer.set"({ botId, on }: Payload) {
          const { receipt } = commit("computer.permission", { botId, on });
          return receipt.status === "refused"
            ? { refused: receipt.error ?? stopped }
            : { value: null };
        },
        "computer.settings"({ turnId, requestId }: Payload) {
          if (!waiting || waiting.turnId !== turnId || waiting.requestId !== requestId)
            return { refused: "This request has ended." };
          waiting.open = true;
          return { value: null };
        },
      };
    },
    revoke(botId: unknown) {
      if (owner && owner.botId === botId) {
        owner.stop.abort();
        host?.close();
      }
    },
    skip(requestId: unknown) {
      if (waiting && waiting.requestId === requestId) owner?.stop.abort();
    },
    end(taskId: string | null, turnId?: unknown) {
      if (owner && owner.taskId === taskId && (turnId === undefined || turnId === owner.turnId))
        close();
    },
  };
}

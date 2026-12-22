import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Payload } from "../types.ts";
import type { DirectCall } from "../server.ts";
import type { DirectRequest } from "../bots/work.ts";
import { input, actionOf } from "./computer-actions.ts";
import { computerActivity } from "./computer-activity.ts";
import { computerView } from "./computer-view.ts";
import {
  characters,
  inspectInstallation,
  type ComputerAction,
  type ComputerHost,
  type ComputerResult,
} from "../computer.ts";
import { defineTool, refuse, ToolRefusal, type Tool, type ToolContext } from "./tool.ts";
import { startedByOwn } from "./written.ts";

const stopped = "Computer use stopped.";
const noHost = "Computer use is unavailable on this Mac.";
/** The engine on a Mac with no host for the screen: the background service, as Add a computer runs it. */
const background =
  "This Mac's engine runs in the background, where computer use isn't available. " +
  "System Settings and restarting Clawtrate won't change that.";
const unavailable = "This Mac couldn't carry out that action.";
/** Which copy of Clawtrate is in the way. The bot passes it on to the person. Never a path. */
export const COPY_REFUSALS = {
  copies:
    "There is more than one copy of Clawtrate on this Mac. The other one may be in Downloads, or " +
    "on a disk image that is still open. Keep only the one in Applications, then ask again.",
  outside:
    "Clawtrate has to be in the Applications folder before a bot can use this Mac. Move it " +
    "there, open it, then ask again.",
};

/** The session guide and the tool listing must give the same fallback rule. */
export const COMPUTER_RULES =
  "To use a Mac desktop or app, try the computer tool first. Use AppleScript or JXA from the " +
  "shell only if computer is unavailable or cannot do the job. Never use a fallback to bypass " +
  "a permission, a refusal, Stop or Take control. If the Mac is locked, has no display or has " +
  "no one signed in, stop and say why in one line. Do not retry or ask anyone to unlock it. " +
  "If screen capture fails or needs confirmation, stop and tell the person why in one line. " +
  "Do not retry or use a script or another tool to get around it. " +
  "Only the person answers Mac permission dialogs. Never answer one yourself. " +
  "Before you click something that sends, posts, buys, deletes, or changes an account or a " +
  "setting for the person, ask them with ask_question, unless they already asked for exactly " +
  "that. " +
  "If computer says this Mac's engine runs in the background, tell the person that plainly in " +
  "one line, and don't send them to permissions, System Settings or a restart: none of them " +
  "changes it. " +
  "If computer says where Clawtrate has to be, or that there is more than one copy of it, tell the " +
  "person that in its own words. Never delete, move or open a copy yourself.";

/** Said first when typing stopped part-way, so the bot types nothing twice. */
function typedSoFar(action: ComputerAction, { typed }: ComputerResult) {
  if (action.action !== "type" || !typed) return "";
  if (typed.count === 0)
    return (
      "Part of the text may have been typed already. " +
      "Look at it with a screenshot before you type again. "
    );
  const all = characters(action.text);
  const ending = all.slice(Math.max(0, typed.count - 10), typed.count).join("");
  return (
    `Typed the first ${typed.count} of ${all.length} characters, ending in ` +
    `${JSON.stringify(ending)}, then stopped. Don't type that part again. ` +
    (typed.unsure ? "The next few characters may have been typed too. " : "")
  );
}

function resultOf(result: ComputerResult, typed = "") {
  const refuse = (reason: string): never => {
    throw new ToolRefusal(typed + reason);
  };
  switch (result.status) {
    case "picture":
      return { text: `Screenshot, ${result.width} by ${result.height} pixels.`, png: result.png };
    case "sent":
      if (typed) return typed + "Type the rest next.";
      return "Input sent. Check the result with a screenshot.";
    case "confirmed":
      return "Done.";
    case "stale":
      return refuse("Take a fresh screenshot before using those coordinates.");
    case "locked":
      return refuse("This Mac is locked.");
    case "display":
      return refuse("This Mac has no available display.");
    case "copies":
    case "outside":
      return refuse(COPY_REFUSALS[result.status]);
    case "own-window":
      return refuse(
        "Clawtrate's own window is only for the person. Press cmd+space to open another app.",
      );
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

async function ask(
  context: ToolContext,
  turnId: string,
  name: string,
  signal: AbortSignal,
  app: "installed" | "first" | "again" | undefined,
) {
  const request = {
    turnId,
    requestId: `computer-${randomUUID()}`,
    kind: "approval",
    action: {
      kind: "access",
      computer: "consent",
      ...(app && { macAccess: "checking" }),
      ...((app === "first" || app === "again") && { installClawtrate: true }),
      ...(app === "again" && { reinstallFor: name }),
    },
    prompt: `${name} wants to use this Mac`,
    options:
      app === "again"
        ? [
            { id: "allow_once", label: "Allow" },
            { id: "decline", label: "Stop" },
          ]
        : [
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
  return { optionId: answer.optionId, requestId: request.requestId };
}

function grant(context: ToolContext, optionId: string) {
  return (
    context.commit("computer.permission", {
      botId: context.botId,
      on: true,
      ...(optionId === "allow_once" && { taskId: context.taskId }),
    }).events.length > 0
  );
}

async function inspect(
  installation: NonNullable<ComputerHost["installation"]>,
  signal: AbortSignal,
  stop: AbortController,
) {
  const status = await inspectInstallation(installation, signal);
  if (signal.aborted) return refuse(stopped);
  if (status === "ready" || status === "missing") return status;
  stop.abort();
  if (status === "locked") return refuse("This Mac is locked.");
  if (status === "display") return refuse("This Mac has no available display.");
  if (status === "copies" || status === "outside") return refuse(COPY_REFUSALS[status]);
  return refuse(noHost);
}

async function confirmApp(
  installation: NonNullable<ComputerHost["installation"]>,
  offeredInstall: boolean,
  signal: AbortSignal,
  stop: AbortController,
) {
  // Recheck after any wait. The Mac may have locked, the app may have changed,
  // or a viewer may have used the previous launch while the card was open.
  if ((await inspect(installation, signal, stop)) === "ready") return;
  if (!offeredInstall || !installation.install) {
    stop.abort();
    return refuse(noHost);
  }
  try {
    await installation.install(signal);
  } catch {
    if (signal.aborted) return refuse(stopped);
    stop.abort();
    return refuse(noHost);
  }
  if ((await inspect(installation, signal, stop)) !== "ready") {
    stop.abort();
    return refuse(noHost);
  }
}

type Permission = "accessibility" | "recording";
type Waiting = { turnId: string; requestId: string; open: boolean };

/**
 * Whether the run may use the Mac now. A run that a message from the bot itself started asks in its
 * task even while that is allowed (`asks`), and the owner's yes there holds for the rest of the run.
 * "Always allow" covers it as any other.
 */
const mayUse = (
  { record }: Pick<ToolContext, "record">,
  run: { botId: string; taskId: string; asks: boolean },
): boolean =>
  record.view(
    (state) =>
      state.canUseMac(run.botId, run.taskId) &&
      (!run.asks || state.bot(run.botId)?.canUseMac === true),
  );

/** A single turn owns the display. A second call cannot queue input behind a pending approval. */
export function computerTool(host: ComputerHost | null) {
  let owner:
    | {
        botId: string;
        taskId: string;
        turnId: string;
        /** The bot's own message started it, and the owner has said no yes in it yet (`mayUse`). */
        asks: boolean;
        stop: AbortController;
        busy: boolean;
        inspected?: true;
        needsPicture: "control" | "setup" | undefined;
        stopReason?: string;
      }
    | undefined;
  let waiting: Waiting | undefined;
  let dispatch: Promise<ComputerResult> | undefined;
  const activity = computerActivity(host, () => {
    // Cancel the bot before releasing the pause. A local Stop is never a handback.
    owner?.stop.abort();
    view.stop();
    host?.closePreview?.();
    host?.close();
  });
  const view = computerView(
    host,
    () => {
      if (owner) owner.needsPicture = "control";
      return dispatch;
    },
    activity,
  );

  // Keep the request open while System Settings is in front. Only the Mac can settle it.
  async function waitForGrant(
    context: ToolContext,
    turnId: string,
    permission: Permission,
    signal: AbortSignal,
  ): Promise<ComputerResult> {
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
  const endRun = () => {
    owner?.stop.abort();
    owner = undefined;
    host?.close();
  };
  const tool: Tool = defineTool({
    name: "computer",
    ownCard: true,
    description:
      COMPUTER_RULES +
      " Clawtrate asks for access. Take a screenshot first. Use pixels from the latest screenshot " +
      "for x,y and drag to to_x,to_y. Scroll by lines. Give keys like cmd+space or enter, or text to type.",
    input,
    async run(args, context) {
      const action = actionOf(args);
      const { record, taskId, botId } = context;
      const turn = record.snapshot(taskId, 1).turns.find((t) => t.status === "running");
      if (!turn || turn.stopRequested || context.signal.aborted) return refuse(stopped);
      const bot = record.view((state) => state.bot(botId));
      if (!bot || turn.worksOn !== undefined) return refuse("This bot can't use this Mac.");
      if (!host) return refuse(background);
      if (view.stopped(taskId, turn.id)) return refuse(stopped);
      if (!owner) {
        const stop = new AbortController();
        if (activity)
          stop.signal.addEventListener("abort", () => activity.bot(undefined), { once: true });
        owner = {
          botId,
          taskId,
          turnId: turn.id,
          asks: record.view((state) => startedByOwn(state, turn)),
          stop,
          busy: false,
          needsPicture: view.held() ? "control" : undefined,
        };
      }
      const run = owner;
      if (run.turnId !== turn.id) return refuse("This Mac is already in use.");
      if (run.stopReason) return run.stopReason;
      if (run.stop.signal.aborted) return refuse(stopped);
      if (run.busy) return refuse("This Mac is already in use.");
      run.busy = true;
      const signal = AbortSignal.any([context.signal, run.stop.signal]);
      try {
        const allowed = () => mayUse(context, run);
        let missing: Permission | undefined;
        let result: ComputerResult = { status: "ready" };
        const installation = !run.inspected ? host.installation : undefined;
        const missingApp =
          installation && (await inspect(installation, signal, run.stop)) === "missing";
        if (missingApp || !allowed()) {
          // An installed app may already be reporting a missing Mac grant. A check on
          // a closed link uses the passive probe and cannot launch the desktop.
          const state =
            !installation || (!missingApp && host.prepareCapture)
              ? await host.perform({ action: "check" }, signal)
              : undefined;
          if (signal.aborted) return refuse(stopped);
          if (
            state?.status === "locked" ||
            state?.status === "display" ||
            state?.status === "copies" ||
            state?.status === "outside" ||
            state?.status === "failed"
          ) {
            run.stop.abort();
            return resultOf(state);
          }
          const app = missingApp
            ? bot.canUseMac
              ? "again"
              : "first"
            : installation
              ? "installed"
              : undefined;
          const answer = await ask(context, turn.id, bot.name, signal, app);
          if (!answer || signal.aborted) {
            run.stop.abort();
            return refuse(stopped);
          }
          if (installation) {
            let verified = false;
            try {
              await confirmApp(installation, !!missingApp, signal, run.stop);
              verified = !signal.aborted;
            } finally {
              // Settle the card and the grant together, even when verification failed.
              const result = context.commit("computer.confirm", {
                turnId: turn.id,
                requestId: answer.requestId,
                verified,
              });
              if (!result.events.some((event) => event.kind === "request.changed"))
                run.stop.abort();
            }
            // A sleeping app can only report its presence. Focus may have changed
            // during consent even if we could not observe the earlier Mac permission.
            run.needsPicture = "setup";
          }
          if (signal.aborted || (!installation && !grant(context, answer.optionId))) {
            run.stop.abort();
            return refuse(stopped);
          }
          run.asks = false;
          // A Mac grant can change while the bot's own consent card is still open.
          if (
            host.prepareCapture &&
            (state?.status === "accessibility" || state?.status === "recording")
          ) {
            missing = state.status;
          }
        }
        run.inspected = true;
        if (activity && !signal.aborted && allowed()) {
          view.start();
          activity.bot(bot.name);
        }
        // Only the active app can confirm the grant and take the discarded setup frame.
        if (missing && !signal.aborted && allowed())
          result = await host.perform({ action: "check" }, signal);
        while (!signal.aborted && allowed()) {
          if (result.status === "ready") {
            const held = view.held();
            if (held) {
              const resume = AbortSignal.any([signal, held]);
              await new Promise<void>((resolve) =>
                resume.addEventListener("abort", () => resolve(), { once: true }),
              );
              continue;
            }
            // Either grant can change focus. Only a newly granted Screen Recording
            // permission needs the discarded setup frame, which cannot authorize input.
            if (missing && host.prepareCapture) run.needsPicture = "setup";
            const prepare = missing === "recording" ? host.prepareCapture?.bind(host) : undefined;
            missing = undefined;
            if (!prepare && run.needsPicture && action.action !== "screenshot") {
              if (run.needsPicture === "setup") return "Take a fresh screenshot before continuing.";
              return refuse("Control returned. Take a fresh screenshot before continuing.");
            }
            const sent: Promise<ComputerResult> = (dispatch = prepare
              ? prepare(signal)
              : host.perform(action, signal));
            try {
              result = await sent;
              if (result.status === "picture" && !view.held()) run.needsPicture = undefined;
            } finally {
              if (dispatch === sent) dispatch = undefined;
            }
            if (prepare) {
              if (result.status === "ready") continue;
              break;
            }
          }
          // Asking again after a grant would type the first part twice.
          if (result.typed) break;
          if (result.status !== "accessibility" && result.status !== "recording") break;
          missing = result.status;
          result = await waitForGrant(context, turn.id, missing, signal);
        }
        if (signal.aborted) return refuse(stopped);
        const typed = typedSoFar(action, result);
        if (
          result.status === "capture-failed" ||
          result.status === "confirmation" ||
          result.status === "dialog"
        ) {
          run.stopReason = {
            "capture-failed": "Clawtrate couldn't capture this Mac's screen.",
            confirmation: "Screen capture needs confirmation on this Mac.",
            dialog: "A person needs to answer the dialog on this Mac.",
          }[result.status];
          run.stop.abort();
          host.close();
          return typed + run.stopReason;
        }
        if (result.status === "locked" || result.status === "display") run.stop.abort();
        return resultOf(result, typed);
      } catch (error) {
        if (signal.aborted && !(error instanceof ToolRefusal)) return refuse(stopped);
        throw error;
      } finally {
        run.busy = false;
      }
    },
  });
  return {
    tool,
    close() {
      activity?.clear();
      view.stop();
      host?.closePreview?.();
      endRun();
    },
    callers(
      commit: ToolContext["commit"],
      record: ToolContext["record"],
    ): Record<string, DirectRequest | DirectCall> {
      return {
        ...(host?.preview &&
          view.callers(record, (taskId) => {
            const run = owner;
            return run?.taskId === taskId && !run.stop.signal.aborted && mayUse({ record }, run);
          })),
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
      view.end(taskId, turnId);
      if (owner && owner.taskId === taskId && (turnId === undefined || turnId === owner.turnId))
        endRun();
    },
  };
}

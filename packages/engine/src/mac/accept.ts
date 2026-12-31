import type { Duplex } from "node:stream";
import {
  FRAME_MS,
  macTime,
  type ComputerHost,
  type ComputerPreview,
  type ComputerResult,
  type ComputerSession,
} from "../computer.ts";
import {
  KNOWS_BEHIND_FROM,
  KNOWS_OLD_FROM,
  KNOWS_PERSON_FROM,
  KNOWS_RELEASE_FROM,
  KNOWS_STOP_FROM,
  lane,
  readChannel,
  request,
  send,
  type Lane,
  type Operation,
  type Request,
} from "./channel.ts";
import { windowlessComputer } from "./session.ts";

const failed = { status: "failed" } as const;

/**
 * Which copy is in the way, or that there is none, is the engine's own answer. The app never sends it.
 * Only the app's own engine hears that System Settings is slow.
 */
const sendable = (result: ComputerPreview | ComputerResult) =>
  result.status === "copies" ||
  result.status === "outside" ||
  result.status === "absent" ||
  result.status === "unopened" ||
  result.status === "slow"
    ? failed
    : result;

/**
 * The answer in words the engine that asked knows. Without `person` its bot has to look again. Without
 * `elsewhere` it hears that it was sent and to check it, and the next input waits for a look.
 */
function known(result: ReturnType<typeof sendable>, id: number) {
  if (result.status === "old" && id < KNOWS_OLD_FROM) return failed;
  if (result.status === "behind" && id < KNOWS_BEHIND_FROM) return failed;
  if (result.status === "elsewhere" && id < KNOWS_BEHIND_FROM) return { status: "sent" as const };
  return result.status === "person" && id < KNOWS_PERSON_FROM
    ? { ...result, status: "stale" as const }
    : result;
}

/** The installed app owns one private connection until Stop, EOF or a protocol error. */
export function acceptComputer(
  socket: Duplex,
  create: (userStopped: () => void) => ComputerHost,
  show: NonNullable<ComputerHost["activity"]>,
  ended: () => void,
) {
  const host = windowlessComputer(create, show);
  const busy = new Map<Lane, AbortController>();
  let control: ComputerSession | undefined;
  let releasing: Promise<boolean> | undefined;
  let actor: "bot" | "controlling" | "watching" | undefined;
  let last = 0;
  let closed = false;
  let typing: AbortController | undefined;
  let stopping: NodeJS.Timeout | undefined;
  const timer = setTimeout(stop, 10000).unref();

  function cancel(key: Lane) {
    const current = busy.get(key);
    busy.delete(key);
    current?.abort();
  }

  function stop() {
    if (closed) return;
    closed = true;
    clearTimeout(stopping);
    clearTimeout(timer);
    // Invalidate the local driver and menu before the engine sees the disconnect.
    try {
      host.activity!(null);
    } finally {
      for (const key of busy.keys()) cancel(key);
      socket.destroy();
      ended();
    }
  }

  async function perform(message: Operation, signal: AbortSignal) {
    // A cancelled input need not have answered. Close and the next request arrive in order.
    // Also protect a bind or a bot resuming directly from an older engine.
    if (releasing && message.op !== "mini" && message.op !== "full") {
      const previous = releasing;
      const released = await previous;
      if (signal.aborted || releasing !== previous) return failed;
      if (!released) return failed;
      releasing = undefined;
      if (message.op === "release") return { status: "confirmed" as const };
    }
    switch (message.op) {
      case "release":
        return failed;
      case "full":
      case "mini":
        return host.preview?.(message.op === "full") ?? failed;
      case "setup":
        if (actor !== "bot" || control) return failed;
        return host.prepareCapture?.(signal) ?? failed;
      case "bot":
        if (message.action.action !== "check" && (actor !== "bot" || control)) return failed;
        return host.perform(message.action, signal);
      case "bind": {
        if (control || busy.has("bot")) return failed;
        const lease = host.controller?.();
        if (!lease) return failed;
        control = lease;
        const result = await lease.perform({ action: "screenshot" }, signal);
        if (control !== lease) return failed;
        if (result.status !== "picture") {
          control = undefined;
          lease.close();
          return result;
        }
        // A viewer binds the driver's geometry. Its image comes from the preview only.
        return { ...result, png: "" };
      }
      case "input": {
        const left = message.until - macTime();
        if (!control || actor !== "controlling" || left <= 0 || left > FRAME_MS) return failed;
        return control.perform(
          message.action,
          AbortSignal.any([signal, AbortSignal.timeout(left)]),
          message.until,
        );
      }
    }
  }

  function menuStop() {
    if (!typing || typing !== busy.get("bot")) return stop();
    // The Mac has already stopped the driver. Reject all further activity,
    // but let the engine know to wait for this one answer before disconnecting.
    stopping = setTimeout(stop, 250);
    cancel("bot");
    send(socket, { stopped: true });
  }

  function receive(message: Request) {
    if (closed || stopping) return;
    if (message.op === "show") {
      clearTimeout(timer);
      actor = message.actor.kind;
      host.activity!({ ...message.actor, stop: menuStop });
      return;
    }
    if (!actor) return stop();
    if (message.op === "close") {
      if (message.target === "preview") {
        cancel("full");
        cancel("mini");
        host.closePreview?.();
      } else if (message.target === "control") {
        cancel("control");
        if (control) {
          control.close();
          releasing = control.released
            ? Promise.resolve(control.released()).catch(() => false)
            : undefined;
          control = undefined;
        }
      } else {
        cancel("bot");
        host.close();
      }
      return;
    }
    const key = lane(message.op);
    if (message.id <= last || busy.has(key)) return stop();
    last = message.id;
    const active = new AbortController();
    busy.set(key, active);
    if (message.id >= KNOWS_STOP_FROM && message.op === "bot" && message.action.action === "type")
      typing = active;
    void perform(message, active.signal)
      .then((result) => {
        if (closed || (stopping && active !== typing)) return;
        if (busy.get(key) === active) busy.delete(key);
        else if (active === typing)
          result = "typed" in result ? { ...failed, typed: result.typed } : failed;
        else return;
        send(socket, {
          id: message.id,
          result: known(sendable(result), message.id),
          ...(message.op === "bind" &&
            control?.released &&
            message.id >= KNOWS_RELEASE_FROM && { canRelease: true as const }),
        });
      })
      .catch(stop);
  }

  readChannel(socket, request, receive, stop);
  // The engine must not write until the app has the verified descriptor.
  send(socket, { version: 1 });
  return stop;
}

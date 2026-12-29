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
  KNOWS_PERSON_FROM,
  KNOWS_MENU_FROM,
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

/** Which copy is in the way or too old, or that there is none, is the engine's own answer. The app never sends it. */
const sendable = (result: ComputerPreview | ComputerResult) =>
  result.status === "copies" ||
  result.status === "outside" ||
  result.status === "absent" ||
  result.status === "old" ||
  result.status === "unopened"
    ? failed
    : result;

/** The installed app owns one private connection until Stop, EOF or a protocol error. */
export function acceptComputer(
  socket: Duplex,
  create: (userStopped: () => void, waits: () => boolean) => ComputerHost,
  show: NonNullable<ComputerHost["activity"]>,
  ended: () => void,
) {
  let waits = false;
  const host = windowlessComputer((stopped) => create(stopped, () => waits), show);
  const busy = new Map<Lane, AbortController>();
  let control: ComputerSession | undefined;
  let actor: "bot" | "controlling" | "watching" | undefined;
  let last = 0;
  let closed = false;
  const timer = setTimeout(stop, 10000).unref();

  function cancel(key: Lane) {
    const current = busy.get(key);
    busy.delete(key);
    current?.abort();
  }

  function stop() {
    if (closed) return;
    closed = true;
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
    switch (message.op) {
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

  function receive(message: Request) {
    if (closed) return;
    if (message.op === "show") {
      clearTimeout(timer);
      actor = message.actor.kind;
      host.activity!({ ...message.actor, stop });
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
        control?.close();
        control = undefined;
      } else {
        cancel("bot");
        host.close();
      }
      return;
    }
    const key = lane(message.op);
    if (message.id <= last || busy.has(key)) return stop();
    waits = message.id >= KNOWS_PERSON_FROM;
    last = message.id;
    const active = new AbortController();
    busy.set(key, active);
    void perform(message, active.signal)
      .then((result) => {
        if (closed || busy.get(key) !== active) return;
        busy.delete(key);
        // Older engines reject unknown fields. Never invite one to repeat an interrupted input.
        if (message.id < KNOWS_MENU_FROM && result.status === "person") {
          const status =
            message.id >= KNOWS_PERSON_FROM && result.menu !== "interrupted" ? "person" : "failed";
          send(socket, { id: message.id, result: { status, typed: result.typed } });
        } else send(socket, { id: message.id, result: sendable(result) });
      })
      .catch(stop);
  }

  readChannel(socket, request, receive, stop);
  // The engine must not write until the app has the verified descriptor.
  send(socket, { version: 1 });
  return stop;
}

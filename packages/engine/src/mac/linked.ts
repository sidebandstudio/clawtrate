import type { Duplex } from "node:stream";
import type {
  ComputerAction,
  ComputerActivity,
  ComputerHost,
  ComputerPreview,
  ComputerResult,
  ComputerSession,
} from "../computer.ts";
import {
  KNOWS_RELEASE_FROM,
  lane,
  readChannel,
  response,
  send,
  show,
  type Lane,
  type Response,
} from "./channel.ts";

const failed = { status: "failed" } as const;
const unopened = { status: "unopened" } as const;
type Result = ComputerPreview | ComputerResult;
type Command =
  | { op: "mini" | "full" | "bind" | "setup" | "release" }
  | { op: "bot"; action: ComputerAction }
  | {
      op: "input";
      action: Exclude<ComputerAction, { action: "check" | "quiet" | "settings" | "screenshot" }>;
      until: number;
    };
type Pending = {
  id: number;
  command: Command;
  promise: Promise<Result>;
  finish: (result: Result) => void;
};

function session(
  first: ComputerActivity,
  open: (signal: AbortSignal) => Duplex,
  lost: (reason?: "stopped") => void,
) {
  let actor = first;
  let ready = false;
  let heard = false;
  let canRelease = false;
  let last = KNOWS_RELEASE_FROM - 1;
  const lifetime = new AbortController();
  const socket = open(lifetime.signal);
  const pending = new Map<Lane, Pending>();
  const timeout = setTimeout(lost, 15000).unref();

  let stopping = false;
  function end(result?: ComputerResult) {
    clearTimeout(timeout);
    const work = pending.get("bot");
    if (!result && ready && work?.command.op === "bot" && work.command.action.action === "type") {
      // The session is retired. Stop the driver now, then listen only for this count.
      stopping = true;
      for (const other of pending.values()) if (other !== work) other.finish(failed);
      send(socket, { op: "close", target: "bot" });
      const deadline = setTimeout(() => work.finish(failed), 250);
      void work.promise.then(() => {
        clearTimeout(deadline);
        end(failed);
      });
      return;
    }
    lifetime.abort();
    socket.destroy();
    for (const work of pending.values()) work.finish(result ?? failed);
  }

  function receive(message: Response) {
    if (lifetime.signal.aborted) return;
    if ("version" in message) {
      if (ready) return lost();
      clearTimeout(timeout);
      ready = true;
      send(socket, show(actor));
      for (const { id, command } of pending.values()) send(socket, { id, ...command });
      return;
    }
    if ("stopped" in message) return lost("stopped");
    if (!ready || message.id < KNOWS_RELEASE_FROM || message.id > last) return lost();
    for (const work of pending.values()) {
      if (work.id !== message.id) continue;
      const { result } = message;
      if (work.command.op === "bind") canRelease = message.canRelease === true;
      if (stopping) work.finish("typed" in result ? { ...failed, typed: result.typed } : failed);
      else work.finish(result);
      return;
    }
    // A cancellation can cross the final reply. IDs are never reused on this connection.
  }

  function close(target: "bot" | "control" | "preview") {
    if (stopping) return;
    if (target === "preview") {
      pending.get("full")?.finish(failed);
      pending.get("mini")?.finish(failed);
    } else pending.get(target)?.finish(failed);
    if (ready) send(socket, { op: "close", target });
  }

  function ask(command: Command, signal?: AbortSignal): Promise<Result> {
    if (signal?.aborted || lifetime.signal.aborted) return Promise.resolve(failed);
    const key = lane(command.op);
    const other = pending.get(key);
    if (other) return key === "full" || key === "mini" ? other.promise : Promise.resolve(failed);
    if (command.op === "release" && !canRelease) return Promise.resolve(failed);
    if (command.op === "input" && !ready) return Promise.resolve(failed);
    const id = ++last;
    const { promise, resolve } = Promise.withResolvers<Result>();
    const timer = setTimeout(lost, 45000).unref();
    const cancel = () => close(key === "control" ? "control" : "bot");
    signal?.addEventListener("abort", cancel, { once: true });
    pending.set(key, {
      id,
      command,
      promise,
      finish(result) {
        pending.delete(key);
        signal?.removeEventListener("abort", cancel);
        clearTimeout(timer);
        resolve(result);
      },
    });
    if (ready) send(socket, { id, ...command });
    return promise;
  }

  socket.once("data", () => (heard = true));
  readChannel(socket, response, receive, lost);
  return {
    stop: first.stop,
    heard: () => heard,
    end,
    close,
    ask,
    update(next: ComputerActivity) {
      actor = next;
      if (ready) send(socket, show(actor));
    },
  };
}

function actionResult(result: Result): ComputerResult {
  return result.status === "frame" ? failed : result;
}

/** One connection per activity, shared by the bot and its viewers. Only a new
 * activity can open another connection after Stop, a timeout or a lost app. */
export function linkedComputer(
  probe: (signal: AbortSignal) => Promise<ComputerResult>,
  open: (signal: AbortSignal) => Duplex,
): ComputerHost {
  let current: ReturnType<typeof session> | undefined;
  let control: ComputerSession | undefined;
  const retired = new WeakSet<() => void>();

  function end(result?: ComputerResult) {
    const active = current;
    if (!active) return;
    current = control = undefined;
    retired.add(active.stop);
    active.end(result);
  }

  return {
    activity(actor) {
      if (actor && retired.has(actor.stop)) return;
      if (actor?.stop !== current?.stop) end();
      if (!actor) return;
      if (current) return current.update(actor);
      const lost = (reason?: "stopped") => {
        if (current?.stop !== actor.stop) return;
        end(reason === "stopped" ? undefined : current.heard() ? failed : unopened);
        actor.stop();
      };
      try {
        current = session(actor, open, lost);
      } catch {
        retired.add(actor.stop);
        actor.stop();
      }
    },
    async perform(action, signal) {
      if (signal.aborted) return failed;
      if (!current) return action.action === "check" ? probe(signal) : failed;
      return actionResult(await current.ask({ op: "bot", action }, signal));
    },
    close: () => current?.close("bot"),
    async prepareCapture(signal) {
      const result = await current?.ask({ op: "setup" }, signal);
      switch (result?.status) {
        case "ready":
        case "accessibility":
        case "recording":
        case "locked":
        case "display":
          return { status: result.status };
        default:
          return { status: "capture-failed" };
      }
    },
    async preview(full) {
      const result = await current?.ask({ op: full ? "full" : "mini" });
      switch (result?.status) {
        case "frame":
          return result;
        case "locked":
        case "display":
        case "recording":
          return { status: result.status };
        default:
          return failed;
      }
    },
    closePreview: () => current?.close("preview"),
    controller() {
      control?.close();
      const active = current;
      const lease: ComputerSession = {
        async perform(action, signal, until) {
          if (!active || control !== lease) return failed;
          const command: Command | undefined =
            action.action === "screenshot"
              ? { op: "bind" }
              : until !== undefined &&
                  action.action !== "settings" &&
                  action.action !== "check" &&
                  action.action !== "quiet"
                ? { op: "input", action, until }
                : undefined;
          if (!command) return failed;
          return actionResult(await active.ask(command, signal));
        },
        async released() {
          // Neither a new session nor an older app can vouch for this controller.
          if (!active || current !== active) return false;
          const result = await active.ask({ op: "release" });
          return current === active && result.status === "confirmed";
        },
        close() {
          if (control !== lease) return;
          control = undefined;
          active?.close("control");
        },
      };
      control = lease;
      return lease;
    },
  };
}

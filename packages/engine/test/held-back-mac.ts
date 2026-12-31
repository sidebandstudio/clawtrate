import { EventEmitter } from "node:events";
import {
  computerOnPort,
  serveComputer,
  type ComputerReply,
  type ComputerRequest,
} from "../../../apps/desktop/src/engine/computer.ts";
import type { ComputerHost } from "../src/computer.ts";
import { windowlessComputer } from "../src/mac/session.ts";
import { linkedComputer } from "../src/mac/linked.ts";
import { macSocket } from "./mac-session.ts";

/**
 * The two ways an engine reaches a Mac: another process's app over its stream (`linked`), and its
 * own app over their private port (`this Mac`). From `hold` until `release`, nothing the engine
 * sends arrives, and all of it then does, in order. `hold` resolves once something is held.
 */
export function heldBackMac(way: "linked" | "this Mac", host: ComputerHost) {
  let held: (() => void)[] | undefined;
  let first = () => {};
  const pass = (send: () => void) => {
    if (!held) return send();
    held.push(send);
    first();
  };
  const gate = {
    hold() {
      held ??= [];
      return new Promise<void>((resolve) => (first = resolve));
    },
    release() {
      const waiting = held ?? [];
      held = undefined;
      for (const send of waiting) send();
    },
  };
  if (way === "linked") {
    const mac = linkedComputer(
      async () => ({ status: "ready" }),
      () => {
        const socket = macSocket(host);
        const write = socket.write.bind(socket) as (text: string) => boolean;
        socket.write = ((text: string) => {
          pass(() => void write(text));
          return true;
        }) as never;
        return socket;
      },
    );
    return { mac, ...gate };
  }
  const deliver = (to: EventEmitter, data: unknown) =>
    setImmediate(() => to.emit("message", { data }));
  const app = Object.assign(new EventEmitter(), {
    postMessage: (reply: ComputerReply) => void deliver(engine, reply),
  });
  const engine: EventEmitter & { postMessage(request: ComputerRequest): void } = Object.assign(
    new EventEmitter(),
    { postMessage: (request: ComputerRequest) => pass(() => void deliver(app, request)) },
  );
  serveComputer(
    app,
    windowlessComputer(
      () => host,
      (actor) => host.activity?.(actor),
    ),
  );
  return { mac: computerOnPort(engine, true), ...gate };
}

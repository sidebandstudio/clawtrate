// React Native's WebSocket uses system trust. An engine with a pin always uses a separate
// native connection and gets no hello until that connection verifies the engine key.

import type { WebSocketLike } from "@clawtrate/core";
import { PIN_PATTERN } from "@clawtrate/engine-client";

export type WebSocketConstructor = new (url: string) => WebSocketLike;

type SocketEvent = { id: string; kind: "open" | "message" | "closed" | "failed"; data?: string };

export type PinnedSockets = {
  addListener(name: "setupSocket", receive: (event: SocketEvent) => void): { remove(): void };
  openPinnedSocket(id: string, url: string, pin: string): Promise<void>;
  sendSetupSocket(id: string, data: string): Promise<void>;
  closeSetupSocket(id: string): Promise<void>;
};

export function createSocketFactory(
  Socket: WebSocketConstructor,
  pinned?: { native: PinnedSockets; newId(): string },
) {
  return (url: string, pin?: string): WebSocketLike => {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
    if (pin !== undefined) {
      if (
        scheme !== "wss" ||
        !PIN_PATTERN.test(pin) ||
        typeof pinned?.native.openPinnedSocket !== "function"
      ) {
        throw new Error("The engine's key cannot be checked.");
      }
      return pinnedSocket(pinned.native, pinned.newId(), url, pin);
    }
    if (scheme !== "ws" && scheme !== "wss") {
      throw new Error(`A gateway is reached over ws: or wss:, not ${scheme ?? "this address"}.`);
    }
    return new Socket(url);
  };
}

function pinnedSocket(native: PinnedSockets, id: string, url: string, pin: string): WebSocketLike {
  let state = 0;
  const close = async () => native.closeSetupSocket(id);
  const send = async (data: string) => native.sendSetupSocket(id, data);
  const open = async () => native.openPinnedSocket(id, url, pin);
  const finish = (failed: boolean) => {
    if (state === 3) return;
    state = 3;
    listener.remove();
    if (failed) socket.onerror?.({});
    socket.onclose?.({ code: failed ? 1006 : 1000, reason: "" });
  };
  const failed = () => {
    if (state < 2) void close().catch(() => {});
    finish(true);
  };
  const socket: WebSocketLike = {
    get readyState() {
      return state;
    },
    onopen: null,
    onclose: null,
    onmessage: null,
    onerror: null,
    send(data) {
      if (state !== 1) throw new Error("The socket is not open.");
      void send(data).catch(failed);
    },
    close() {
      if (state >= 2) return;
      state = 2;
      void close().then(() => finish(false), failed);
    },
  };
  const listener = native.addListener("setupSocket", (event) => {
    if (event.id !== id || state >= 2) return;
    if (event.kind === "open" && state === 0) {
      state = 1;
      socket.onopen?.({});
    } else if (event.kind === "message" && state === 1 && typeof event.data === "string") {
      socket.onmessage?.({ data: event.data });
    } else if (event.kind === "failed" || event.kind === "closed") {
      finish(event.kind === "failed");
    }
  });
  // The native call schedules a connection. Only its verified open event may unlock writes.
  void open().catch(failed);
  return socket;
}

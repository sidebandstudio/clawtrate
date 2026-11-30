import type { WebSocketFactory, WebSocketLike } from "@clawtrate/core";

type SocketEvent =
  | { id: string; kind: "open" | "closed" | "failed" }
  | { id: string; kind: "message"; data: string };

export type NativeSetupSocket = {
  addListener(name: "setupSocket", listener: (event: SocketEvent) => void): { remove(): void };
  openSetupSocket(id: string, url: string): Promise<void>;
  sendSetupSocket(id: string, data: string): Promise<void>;
  closeSetupSocket(id: string): Promise<void>;
};

/** Core sees an open socket only after the native, nonredirecting TLS upgrade. */
export function createSetupSocketFactory(native: NativeSetupSocket): WebSocketFactory {
  let last = 0;
  return (url) => {
    if (!url.startsWith("wss://")) throw new Error("Setup needs an encrypted socket.");
    const id = String(++last);
    let state = 0;
    const socket: WebSocketLike = {
      get readyState() {
        return state;
      },
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send(data) {
        if (state !== 1) throw new Error("The setup socket is closed.");
        void native.sendSetupSocket(id, data).catch(() => {
          finish(true);
          stopNative();
        });
      },
      close() {
        if (state === 3) return;
        finish(false);
        stopNative();
      },
    };
    const finish = (failed: boolean) => {
      if (state === 3) return;
      state = 3;
      subscription.remove();
      if (failed) socket.onerror?.({});
      socket.onclose?.({ code: failed ? 1006 : 1000, reason: "" });
    };
    const subscription = native.addListener("setupSocket", (event) => {
      if (event.id !== id || state === 3) return;
      switch (event.kind) {
        case "open":
          if (state === 0) {
            state = 1;
            socket.onopen?.({});
          }
          break;
        case "message":
          if (state === 1) socket.onmessage?.({ data: event.data });
          break;
        case "closed":
        case "failed":
          finish(event.kind === "failed");
          break;
      }
    });
    const started = native.openSetupSocket(id, url);
    const stopNative = () => {
      void started.then(() => native.closeSetupSocket(id)).catch(() => {});
    };
    void started.catch(() => finish(true));
    return socket;
  };
}

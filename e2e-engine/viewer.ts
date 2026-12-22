// Another viewer of the web host, kept open across commands: a second window that opens a task and
// acts in it, as a screen does, while the page under test watches. (seed.ts sends one command a
// socket; a task a viewer acts in must stay open in that viewer.)

import {
  applyStatePatch,
  bridgeError,
  type BridgeServerMessage,
  type ClawtrateState,
} from "../packages/core/src/index.ts";

export type Viewer = {
  /** The host's state as this viewer last had it. */
  state: () => ClawtrateState;
  /** One bridge command, as a screen sends it; its answer. */
  call: <T = unknown>(command: object) => Promise<T>;
  close: () => void;
};

/** A viewer of the host at `url` (its startup link), once its engine client is connected. */
export function openViewer(url: string): Promise<Viewer> {
  const { host, search } = new URL(url);
  const socket = new WebSocket(`ws://${host}/bridge${search}`);
  const waiting = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (e: Error) => void }
  >();
  let latest: ClawtrateState | null = null;
  let next = 0;
  return new Promise<Viewer>((ready, failed) => {
    socket.onerror = () => failed(new Error("the host's bridge refused the socket"));
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data)) as BridgeServerMessage;
      if (message.type !== "result") {
        const first = latest === null || latest.connection.status !== "connected";
        if (message.type === "patch") {
          if (latest === null) return;
          latest = applyStatePatch(latest, message.patch);
        } else {
          latest = message.state;
        }
        if (first && latest.connection.status === "connected") ready(viewer);
        return;
      }
      const waiter = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.ok) waiter?.resolve(message.value);
      else {
        // With the fields the host gave it, as a window's bridge throws it (`remote-bridge.ts`).
        const { error, taskId, linkState, unanswered, taskMade, kind } = message;
        waiter?.reject(bridgeError(error, taskId, linkState, unanswered, taskMade, kind));
      }
    };
    const viewer: Viewer = {
      state: () => latest!,
      call: <T>(command: object) =>
        new Promise<T>((resolve, reject) => {
          const id = `viewer-${++next}`;
          waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
          socket.send(JSON.stringify({ type: "command", id, command }));
        }),
      close: () => socket.close(),
    };
  });
}

/** The gateway stamp a screen sends with a command, as this viewer's state has it. */
export const stampOf = (viewer: Viewer) => ({
  gatewayId: viewer.state().connection.gatewayId,
  target: viewer.state().connection.target,
});

/** The bot `botId`'s main task, opened in `viewer`; its key. */
export async function openMain(viewer: Viewer, botId: string): Promise<string> {
  const { key } = await viewer.call<{ key: string }>({ type: "newMainTask", botId });
  await viewer.call({ type: "openSession", key });
  return key;
}

/** A message sent into the task `key`, which `viewer` holds open, as the composer sends one. */
export const sendFrom = (viewer: Viewer, key: string, text: string) =>
  viewer.call<{ messageId: string }>({
    type: "sendMessage",
    key,
    text,
    mode: "auto",
    attachmentIds: [],
  });

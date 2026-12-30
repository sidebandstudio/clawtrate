import { noDesktopUpdates } from "./no-desktop-updates.ts";
// The renderer's side of a bridge that runs over a socket to a host process:
// the web preview host. It is transport-agnostic (any WebSocket-like object),
// so the same code runs in a browser and in tests. It keeps the last state on
// screen while the host is unreachable, restores this viewer's open tasks after
// every reconnect, and refuses a command too large for one bridge frame before
// it reaches the socket.

import type { AttachmentInfo } from "./attachments.ts";
import {
  bridgeError,
  type BridgeClientMessage,
  type BridgeCommand,
  type BridgeResultFor,
  type BridgeServerMessage,
  type ClawtrateBridge,
  type HostInfo,
} from "./bridge.ts";
import { utf8Length } from "./encoding.ts";
import type { WebSocketLike } from "./host.ts";
import { instructionsTooLong } from "./instructions.ts";
import { applyStatePatch } from "./state-patch.ts";
import { ASK_IMAGE_CHARS, type ClawtrateState } from "./types.ts";

/** The largest frame a renderer may send over the bridge socket, in UTF-8 bytes. The host enforces the same. */
export const MAX_BRIDGE_FRAME_BYTES = 64 * 1024;

/** Preview images and saved page values have their own limits. */
export const MAX_IMAGE_FRAME_BYTES = MAX_BRIDGE_FRAME_BYTES + ASK_IMAGE_CHARS;
export function bridgeFrameLimit(command: BridgeCommand): number {
  if (command.type === "savePageAsApp")
    return MAX_BRIDGE_FRAME_BYTES + utf8Length(JSON.stringify(command.values));
  if (command.type === "setAppValues")
    return MAX_BRIDGE_FRAME_BYTES + utf8Length(JSON.stringify([command.was, command.set]));
  if (command.type !== "askAgent" || !command.images) return MAX_BRIDGE_FRAME_BYTES;
  return (
    MAX_BRIDGE_FRAME_BYTES +
    Math.min(
      ASK_IMAGE_CHARS,
      command.images.reduce((n, image) => n + image.length, 0),
    )
  );
}

export class BridgeFrameTooLargeError extends Error {
  readonly bytes: number;
  readonly limit: number;

  constructor(bytes: number, commandType?: BridgeCommand["type"]) {
    super(
      commandType === "writeBotInstruction"
        ? instructionsTooLong(bytes, MAX_BRIDGE_FRAME_BYTES)
        : "This is too long to send. Shorten the message.",
    );
    this.name = "BridgeFrameTooLargeError";
    this.bytes = bytes;
    this.limit = MAX_BRIDGE_FRAME_BYTES;
  }
}

/**
 * A command's answer lost with the socket: the host may have carried the command out, so what it
 * did isn't known. Any other refusal came from the host itself, or the command was never sent.
 */
export class HostReplyLost extends Error {
  constructor() {
    super("Lost the preview host");
    this.name = "HostReplyLost";
  }
}

/** Encode a bridge message, refusing one the host would reject for its size. */
export function encodeBridgeFrame(message: BridgeClientMessage): string {
  const text = JSON.stringify(message);
  const bytes = utf8Length(text);
  if (
    bytes >
    (message.type === "command" ? bridgeFrameLimit(message.command) : MAX_BRIDGE_FRAME_BYTES)
  )
    throw new BridgeFrameTooLargeError(
      bytes,
      message.type === "command" ? message.command.type : undefined,
    );
  return text;
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  /** The host answered with a refusal (not a lost socket). */
  refused?: (error: string) => void;
};

export type RemoteBridgeOptions = {
  /** Open a new socket to the host's bridge endpoint. */
  open: () => WebSocketLike;
  /** Hand a file to the host on its own path. */
  attach: (file: { name: string; type: string; data: ArrayBuffer }) => Promise<AttachmentInfo>;
  /** The host ended this viewer's access after admitting it, as when a session expires: only a new sign-in brings it back. */
  accessEnded?: () => void;
  now?: () => number;
};

/** Close code the host uses when the access token is missing or wrong. */
export const ACCESS_REFUSED_CLOSE_CODE = 4401;

export function createRemoteBridge(options: RemoteBridgeOptions): Promise<ClawtrateBridge> {
  const listeners = new Set<(state: ClawtrateState) => void>();
  const pending = new Map<string, Pending>();
  // The tasks this viewer has open, each mapped to the generation of the latest open command for
  // it. The host forgets them with the socket; they are restored after each hello. The generation
  // lets a late refusal tell its own open from a newer one that re-added the task.
  const wanted = new Map<string, number>();
  const reopenRefusals = new Set<(key: string, error: string) => void>();
  const now = options.now ?? (() => Date.now());
  let state: ClawtrateState | null = null;
  let socket: WebSocketLike | null = null;
  let counter = 0;
  let generation = 0;
  let retryMs = 500;

  const emit = (next: ClawtrateState) => {
    state = next;
    for (const listener of listeners) listener(next);
  };

  const write = (command: BridgeCommand, waiter: Pending | null) => {
    const id = String((counter += 1));
    const frame = encodeBridgeFrame({ type: "command", id, command });
    if (waiter) pending.set(id, waiter);
    socket!.send(frame);
  };

  return new Promise((resolveBridge, rejectBridge) => {
    let info: HostInfo | null = null;

    const open = () => {
      const current = options.open();
      socket = current;
      current.onmessage = (event) => {
        let message: BridgeServerMessage;
        try {
          message = JSON.parse(String(event.data)) as BridgeServerMessage;
        } catch {
          return;
        }
        if (message.type === "hello") {
          retryMs = 500;
          const first = info === null;
          info = message.info;
          emit(message.state);
          // A new socket is a new viewer to the host: open this viewer's tasks again.
          // One the host refuses now is not asked for again, unless a newer open has
          // re-added the task in the meantime, and the view is told why.
          if (!first)
            for (const key of wanted.keys()) {
              const mine = (generation += 1);
              wanted.set(key, mine);
              write(
                { type: "openSession", key },
                {
                  resolve: () => {},
                  reject: () => {},
                  refused: (error) => {
                    if (wanted.get(key) !== mine) return;
                    wanted.delete(key);
                    for (const listener of reopenRefusals) listener(key, error);
                  },
                },
              );
            }
          if (first) resolveBridge(bridge(message.info));
        } else if (message.type === "state") {
          emit(message.state);
        } else if (message.type === "patch") {
          if (state) emit(applyStatePatch(state, message.patch));
        } else {
          const waiter = pending.get(message.id);
          pending.delete(message.id);
          if (message.ok) waiter?.resolve(message.value);
          else {
            waiter?.refused?.(message.error);
            const { error, taskId, linkState, unanswered, taskMade, kind, files, weekLimit } =
              message;
            waiter?.reject(
              bridgeError(error, taskId, linkState, unanswered, taskMade, kind, files, weekLimit),
            );
          }
        }
      };
      current.onerror = () => {};
      current.onclose = (event) => {
        if (socket !== current) return;
        socket = null;
        for (const waiter of pending.values()) waiter.reject(new HostReplyLost());
        pending.clear();
        if (event.code === ACCESS_REFUSED_CLOSE_CODE) {
          // Before its first hello too: the page may have loaded just before its session ended.
          if (options.accessEnded) options.accessEnded();
          else if (info === null)
            rejectBridge(new Error("This preview needs the access link printed by the host."));
          return;
        }
        if (state) {
          // Keep the last state on screen and say the host link is down.
          emit({
            ...state,
            connection: {
              ...state.connection,
              status: "reconnecting",
              retryAt: now() + retryMs,
              // The gateway's restart notice is timed by the host; without the host it can't end.
              restart: null,
              error: { code: "HOST_UNREACHABLE", message: "Lost the preview host", hint: null },
            },
          });
        }
        setTimeout(open, retryMs);
        retryMs = Math.min(retryMs * 2, 10_000);
      };
    };

    const call = (command: BridgeCommand) =>
      new Promise<unknown>((resolve, reject) => {
        // Interest is recorded even while the host is unreachable, so the next hello restores it.
        // Each fresh open takes a new generation; a late refusal of an earlier open for the same
        // task then leaves this newer hold in place.
        const mine = command.type === "openSession" ? (generation += 1) : 0;
        if (command.type === "openSession") wanted.set(command.key, mine);
        if (command.type === "closeSession") wanted.delete(command.key);
        if (!socket || socket.readyState !== 1) {
          reject(new Error("Not connected to the preview host"));
          return;
        }
        // An open the host refuses (a viewer holds at most `MAX_VIEWER_OPEN_TASKS`) is not restored
        // later, unless a newer open re-added the task; one whose socket was lost is restored.
        const refused = () => {
          if (command.type === "openSession" && wanted.get(command.key) === mine)
            wanted.delete(command.key);
        };
        try {
          write(command, { resolve, reject, refused });
        } catch (error) {
          refused();
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });

    const bridge = (hostInfo: HostInfo): ClawtrateBridge => ({
      desktopUpdates: noDesktopUpdates,
      info: hostInfo,
      getState: () => state!,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async send(command) {
        await call(command);
      },
      invoke: (command) => call(command) as Promise<BridgeResultFor<typeof command>>,
      attach: (file) => options.attach(file),
      onReopenRefused(listener) {
        reopenRefusals.add(listener);
        return () => reopenRefusals.delete(listener);
      },
    });

    open();
  });
}

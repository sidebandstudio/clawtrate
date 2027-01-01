// The app's connections to an engine on this computer. The engine `serve` runs in the person's own
// folder says on its control socket (`@clawtrate/engine/control`) which engine it is and where it
// listens. A connection to this computer's own address opens only while that is the engine the app
// was paired with. Any other address is dialled as it is.

import { loopbackHost } from "@clawtrate/core";
import { askControlWithin } from "@clawtrate/engine/control";
import type { EngineSocket } from "@clawtrate/engine-client";
import { lstatSync } from "node:fs";
import type { LookupFunction } from "node:net";
import { WebSocket } from "ws";
import { isHeldBack } from "./held-back.ts";
import { keyedSocket, keyUrl, pinnedSocket } from "./key-way.ts";
import type { Dial } from "./other-computer.ts";

/** How long the control socket has for its answer, which an engine makes at once. */
export const LOOK_MS = 2_000;

/** `WebSocket.CONNECTING` and `WebSocket.CLOSED` everywhere. */
const CONNECTING = 0;
const CLOSED = 3;

/**
 * Whether a connection to `url` ends at this computer: any spelling of its own address, and any
 * connection that isn't encrypted, since the app makes those only to this computer.
 */
export function reachesThisComputer(url: string): boolean {
  const { protocol, hostname } = new URL(url);
  return protocol !== "wss:" || loopbackHost(hostname);
}

/** An engine open to apps, as its control socket says it; `start`: this start's own id. */
type OpenEngine = { engineId: string; port: number; start: string | undefined };

/** Whether `home` is a real folder of this user's that no other user may write to, as an engine keeps it. */
export function isEngineFolder(home: string): boolean {
  const folder = lstatSync(home, { throwIfNoEntry: false });
  return (
    folder?.isDirectory() === true &&
    folder.uid === process.getuid?.() &&
    (folder.mode & 0o022) === 0
  );
}

/** The engine open to apps in `home`, or null when there is none or that can't be told now. */
async function openEngineIn(
  home: string,
  platform: NodeJS.Platform,
  waitMs: number,
): Promise<OpenEngine | null> {
  try {
    if (!isEngineFolder(home)) return null;
    const answer = await askControlWithin(home, { request: "status" }, platform, waitMs);
    if (!answer.ok) return null;
    const { engineId, port, start } = answer;
    if (typeof engineId !== "string" || typeof port !== "number") return null;
    return { engineId, port, start: typeof start === "string" ? start : undefined };
  } catch {
    return null;
  }
}

/** Whether this app runs on an engine's own computer; undefined when that can't be told now. */
export type RunsHere = (engineId: string, url?: string) => Promise<boolean | undefined>;

/**
 * Where this app runs, for an engine that let it in, by the engine in this computer's own folder
 * (`home`). `url`: the address it was dialled at through `dialSameComputer`; left out over SSH, where
 * the address is only the forward's. Here: at this computer's own address, or when that folder's
 * engine is this one. On another computer: when there is no such folder, or its engine is another.
 * A folder whose engine doesn't say which it is, as one that is stopped, may hold this one.
 */
export function runsBeside(options: {
  home: string;
  platform?: NodeJS.Platform;
  lookMs?: number;
}): RunsHere {
  const { home, platform = process.platform, lookMs = LOOK_MS } = options;
  return async (engineId, url) => {
    if (url !== undefined && reachesThisComputer(url)) return true;
    try {
      if (lstatSync(home, { throwIfNoEntry: false }) === undefined) return false;
    } catch {
      return undefined;
    }
    const found = await openEngineIn(home, platform, lookMs);
    return found === null ? undefined : found.engineId === engineId;
  };
}

/**
 * A socket that opens only at the engine `look` finds. It looks before it dials and again once
 * connected, and closes unless both find the same start of the same engine. Until it opens it
 * carries nothing either way: an engine says nothing before its client does.
 */
function checkedSocket(
  look: () => Promise<OpenEngine | null>,
  dial: () => EngineSocket,
): EngineSocket {
  let under: EngineSocket | null = null;
  let opened = false;
  let closed = false;
  const socket: EngineSocket = {
    get readyState() {
      if (closed) return CLOSED;
      return opened ? under!.readyState : CONNECTING;
    },
    send(data) {
      if (opened) under!.send(data);
    },
    close(code) {
      if (opened) return under!.close(code);
      under?.close();
      end();
    },
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  function end() {
    if (closed) return;
    closed = true;
    socket.onclose?.(undefined as never);
  }
  const begin = async () => {
    const found = await look();
    if (closed) return;
    if (found === null) return end();
    under = dial();
    under.onerror = () => {};
    under.onclose = () => end();
    under.onmessage = (event) => {
      if (opened) socket.onmessage?.(event);
    };
    under.onopen = async () => {
      const again = await look();
      if (closed) return;
      if (again?.engineId !== found.engineId || again.start !== found.start) return socket.close();
      opened = true;
      socket.onopen?.(undefined as never);
    };
  };
  void begin().catch(end);
  return socket;
}

/**
 * Opens a socket to a `url`; `host`: the `Host` it says, when that may not be the address dialled.
 * `ws` hands `lookup` on to the connection, which its types don't say.
 */
const socketBy =
  (lookup?: LookupFunction) =>
  (url: string, host?: string): EngineSocket =>
    new WebSocket(url, {
      ...(host !== undefined && { headers: { host } }),
      ...(lookup && { lookup }),
    }) as unknown as EngineSocket;

/**
 * Dials engines for `withOtherComputer`. `home`: the folder of this computer's own background
 * engine. A computer saved without its engine's id is that engine by its port; so is a setup code's.
 * An engine at any other address first shows its key, the code's or else the one kept, where there
 * is one. One paired on the local network (`lan`) shows it by the connection itself, to `openPinned`,
 * and only there is the certificate left to that check. This computer's own is known by its control
 * socket. `lookup`: how the name of another computer is looked up, for the app, whose quit may not
 * wait for one.
 */
export function dialSameComputer(options: {
  home: string;
  lookup?: LookupFunction;
  open?: (url: string, host?: string) => EngineSocket;
  openPinned?: typeof pinnedSocket;
  heldBack?: (failed: { address: string; code: string | undefined; afterMs: number }) => boolean;
  platform?: NodeJS.Platform;
  lookMs?: number;
}): Dial {
  const {
    home,
    lookup,
    open = socketBy(lookup),
    platform = process.platform,
    lookMs = LOOK_MS,
  } = options;
  const { openPinned = pinnedSocket } = options;
  const { heldBack = (failed) => isHeldBack(failed, platform) } = options;
  return (url, kept, key, found) => {
    if (!reachesThisComputer(url)) {
      if (kept?.lan !== undefined) {
        const since = performance.now();
        const { hostname } = new URL(url);
        return openPinned(
          url,
          kept.lan.pin,
          () => found?.("other"),
          (code) => {
            const afterMs = performance.now() - since;
            if (heldBack({ address: hostname, code, afterMs })) found?.("held-back");
          },
          lookup,
        );
      }
      const its = key ?? kept?.key;
      return its === undefined ? open(url) : keyedSocket(open(keyUrl(url)), its, found);
    }
    const address = new URL(url);
    const { host, port, protocol } = address;
    const wanted = Number(port || (protocol === "wss:" ? 443 : 80));
    const look = async () => {
      const found = await openEngineIn(home, platform, lookMs);
      if (found?.port !== wanted) return null;
      return kept?.engineId === undefined || kept.engineId === found.engineId ? found : null;
    };
    // `serve` listens on this one address, and lets a session in only by the `Host` it is for.
    address.hostname = "127.0.0.1";
    return checkedSocket(look, () =>
      key === undefined
        ? open(address.href, host)
        : keyedSocket(open(keyUrl(address.href), host), key),
    );
  };
}

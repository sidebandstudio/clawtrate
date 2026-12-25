// The ways to a computer paired by a code for the same Wi-Fi: its addresses there and its own name,
// as its engine last said them. Each is only another way to the one key kept with it, which every
// connection shows before anything is said (`pinnedSocket`): none is a reason to take another key.

import type { KeyFound } from "@clawtrate/core";
import { savedEngineUrl, type EngineClient, type EngineSocket } from "@clawtrate/engine-client";
import { isPrivateIpv4 } from "@clawtrate/engine/lan-addresses";

/** What is kept of a computer reached on the local network, beside the address that last worked. */
export type LanWays = {
  /** Its engine's key, which decides on every connection there. */
  pin: string;
  /** Its other addresses, then its own name, each with its port, in the order they are tried. */
  hosts: string[];
};

/**
 * What stood in the way of a connection: the engine showed another key, or none; or macOS held this
 * app back from the local network (`isHeldBack`); null for nothing said.
 */
export type Missed = KeyFound | "held-back" | null;

/** How many of its addresses are kept: a computer has one or two there. */
const MAX_ADDRESSES = 4;
/** How long each way has before the next is tried. The last has as long as an engine has to show its key. */
export const WAY_MS = 3_000;
/** How soon a join that macOS held back tries again: it may be asking the person meanwhile. */
export const HELD_AGAIN_MS = 1_000;

/** Its own name there, which no other kind of name is looked up for. */
const isLocalName = (name: string) => /\.local$/i.test(name);
const CONNECTING = 0;
const CLOSED = 3;

/**
 * The other ways `lan`, a welcome's, names beside `host`. Null when it says nothing usable, or names
 * another key than `pin`: then what is kept stays as it is.
 */
export function waysIn(lan: EngineClient["lan"], pin: string, host: string): string[] | null {
  if (lan === undefined || lan.pin !== pin) return null;
  const addresses = lan.addresses.filter(isPrivateIpv4).slice(0, MAX_ADDRESSES);
  const named = lan.name !== undefined && isLocalName(lan.name) ? [lan.name] : [];
  const hosts = [...addresses, ...named]
    .map((each) => `${each}:${lan.port}`)
    .filter((each) => savedEngineUrl(each, false) !== null);
  return hosts.length === 0 ? null : hosts.filter((each) => each !== host);
}

/**
 * One socket over the first of `hosts` whose engine shows its key, tried one after another. Until it
 * opens it carries nothing. `reached`: told that host as it opens. `missed`: told what stood in the
 * way once all were tried: another key first, then that macOS held one back. `again`: where it did,
 * all are tried again until it is closed.
 */
export function lanSocket(options: {
  hosts: readonly string[];
  open: (host: string, found: (what: Missed) => void) => EngineSocket;
  reached?: (host: string) => void;
  missed?: (what: Missed) => void;
  again?: boolean;
}): EngineSocket {
  const { hosts, open, reached, missed, again = false } = options;
  let under: EngineSocket | null = null;
  let opened = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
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
      leave(under);
      end();
    },
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  const end = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    socket.onclose?.(undefined as never);
  };
  /** Lets go of a way that isn't the one: nothing of it is heard any more. */
  const leave = (way: EngineSocket | null) => {
    if (way === null) return;
    way.onopen = way.onclose = way.onmessage = null;
    way.onerror = () => {};
    way.close();
  };
  const round = () => {
    /** What each way found, by its place in `hosts`. */
    const found: Missed[] = hosts.map(() => null);
    const over = () => {
      const heldBack = found.includes("held-back");
      missed?.(found.find((each) => each === "other") ?? (heldBack ? "held-back" : null));
      if (closed) return;
      if (again && heldBack) timer = setTimeout(round, HELD_AGAIN_MS);
      else end();
    };
    const from = (at: number) => {
      const host = hosts[at];
      if (closed) return;
      if (host === undefined) return over();
      const way = open(host, (what) => (found[at] = what ?? found[at]!));
      under = way;
      const next = () => {
        clearTimeout(timer);
        if (under !== way || opened) return;
        under = null;
        leave(way);
        from(at + 1);
      };
      way.onerror = () => {};
      way.onclose = next;
      way.onopen = () => {
        clearTimeout(timer);
        opened = true;
        way.onclose = end;
        way.onmessage = (event) => socket.onmessage?.(event);
        reached?.(host);
        socket.onopen?.(undefined as never);
      };
      if (at < hosts.length - 1) timer = setTimeout(next, WAY_MS);
    };
    from(0);
  };
  // The client puts its handlers on once it has the socket.
  queueMicrotask(() => {
    if (!closed) round();
  });
  return socket;
}

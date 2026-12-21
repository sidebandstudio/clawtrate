// No server runs in the desktop. A seven-character marker invites it to ask the
// signed module for one private stream. Seeing a name never authorizes computer use.
import { closeSync, lstatSync, opendirSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { Socket } from "node:net";
import type { Duplex } from "node:stream";

type Stop = () => void;
export type AttachComputer = (socket: Duplex, ended: Stop) => Stop | null;

type NativeLink = {
  directory(): string | null;
  accept(name: string): Promise<number | null>;
};

type Offers = {
  /** A partial listing cannot establish which invitations predate Stop. */
  names(): string[] | null;
  claim(name: string): Promise<Duplex | null>;
  watch(changed: Stop, failed: Stop): Stop;
};

// A Mac directory watch can miss a marker at startup and block the UI on close.
// Take a stamp before the first scan. A running app reads just the stamp each
// second, well inside the eight-second invitation. Stop and lock never wait on it.
function watchOffers(root: string, changed: Stop, failed: Stop) {
  let previous = lstatSync(root, { bigint: true });
  if (!previous.isDirectory()) throw new Error("The Mac connection is unavailable.");
  let closed = false;
  let timer: NodeJS.Timeout;
  async function check() {
    try {
      const now = await lstat(root, { bigint: true });
      if (closed) return;
      if (!now.isDirectory() || now.dev !== previous.dev || now.ino !== previous.ino)
        return failed();
      if (now.mtimeNs !== previous.mtimeNs || now.ctimeNs !== previous.ctimeNs) changed();
      previous = now;
      if (!closed) timer = setTimeout(check, 1000).unref();
    } catch {
      if (!closed) failed();
    }
  }
  timer = setTimeout(check, 1000).unref();
  return () => {
    closed = true;
    clearTimeout(timer);
  };
}

export function desktopOffers(link: NativeLink): Offers | null {
  const root = link.directory();
  if (!root) return null;
  return {
    names() {
      const before = lstatSync(root, { bigint: true });
      const dir = opendirSync(root);
      const names: string[] = [];
      try {
        // Each offer needs just one folder and one marker. Bound work on the main thread.
        for (let i = 0; i < 64; ++i) {
          const entry = dir.readSync();
          if (!entry) break;
          if (entry.isFile() && /^r[0-9a-zA-Z]{6}$/.test(entry.name)) names.push(entry.name);
        }
        if (dir.readSync()) return null;
        const after = lstatSync(root, { bigint: true });
        if (
          before.ino !== after.ino ||
          before.dev !== after.dev ||
          before.mtimeNs !== after.mtimeNs ||
          before.ctimeNs !== after.ctimeNs
        )
          return null;
        return names;
      } finally {
        dir.closeSync();
      }
    },
    async claim(name) {
      const fd = await link.accept(name);
      if (fd === null) return null;
      try {
        return new Socket({ fd, readable: true, writable: true });
      } catch {
        closeSync(fd);
        return null;
      }
    },
    watch(changed, failed) {
      return watchOffers(root, changed, failed);
    },
  };
}

/** Watch before scanning. On startup, a pending invitation may be left over from
 * a different process that stopped using this Mac a moment ago. */
export function computerInbox(
  offers: Offers,
  attach: AttachComputer,
  idle: Stop,
  invitation: string | null = null,
) {
  let closed = false;
  let paused = false;
  let current: { stop: Stop } | undefined;
  let unwatch: Stop | undefined;
  let retry: NodeJS.Timeout | undefined;
  let watchId = 0;
  let first = true;
  let seen: Set<string> | null = new Set();
  let generation = 0;
  let pending = 0;
  let deferred = false;

  function snapshot() {
    deferred = false;
    const names = offers.names();
    // After an incomplete scan the first complete listing is a new baseline.
    // No name in it can be proved to have arrived since Stop or unlock.
    if (names === null) ++generation;
    seen = names && new Set(names);
  }

  function begin(socket: Duplex) {
    // Invalidate all other outstanding claims, including one that finishes after Stop.
    ++generation;
    let stop: Stop | null = null;
    const session = {
      stop() {
        try {
          stop?.();
        } finally {
          end();
        }
      },
    };
    current = session;
    function end() {
      if (current !== session) return;
      current = undefined;
      socket.destroy();
      // The watcher may report a marker created during this session after Stop.
      // Remember it before returning control, even if its event has not arrived.
      if (unwatch) {
        try {
          snapshot();
        } catch {
          lost();
          return;
        }
      }
      idle();
    }
    try {
      stop = attach(socket, end);
      if (!stop) end();
    } catch {
      end();
    }
  }

  async function claim(name: string, turn: number) {
    ++pending;
    try {
      const socket = await offers.claim(name);
      if (!socket) return;
      if (closed || paused || current || generation !== turn) {
        socket.destroy();
        return;
      }

      begin(socket);
    } catch {
      // A missing, expired or unverified offer is never retried.
    } finally {
      --pending;
      if (deferred && !current && !paused && !closed) changed();
    }
  }

  function changed() {
    if (!unwatch) return;
    try {
      const startup = first;
      first = false;
      const before = seen;
      snapshot();
      if (!before || !seen || paused || current) return;
      // Never queue a second session behind a running one. A new turn needs a new marker.
      for (const name of seen) {
        if (before.has(name)) continue;
        // A launch selects exactly one marker in the first listing, once.
        // Even an incomplete listing consumes it. Later arrivals stand on their own.
        if (startup ? name !== invitation : name === invitation) continue;
        if (pending < 2) void claim(name, generation);
        else {
          // Re-read the directory when a lookup finishes. Never retain the
          // invitation itself, which could expire or cross a pause meanwhile.
          seen.delete(name);
          deferred = true;
        }
      }
    } catch {
      lost();
    }
  }

  function pause() {
    clearTimeout(retry);
    paused = true;
    first = false;
    ++generation;
    current?.stop();
  }

  function detach() {
    ++watchId;
    ++generation;
    first = false;
    deferred = false;
    seen = null;
    const stop = unwatch;
    unwatch = undefined;
    stop?.();
    const wasActive = !!current;
    current?.stop();
    if (!wasActive) idle();
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(retry);
    detach();
  }

  // A visible app may stay open all day without a power event. Re-establish
  // the watch, never a session. Keep the same two slots for any late claims.
  function lost() {
    detach();
    if (!closed && !paused) retry = setTimeout(recover, 1000).unref();
  }

  function recover(source?: Offers) {
    if (closed || unwatch) return;
    if (source) offers = source;
    if (paused) return;
    clearTimeout(retry);
    const id = ++watchId;
    const failed = () => {
      if (watchId === id) lost();
    };
    try {
      const stop = offers.watch(() => {
        if (watchId === id) changed();
      }, failed);
      if (watchId !== id) return stop();
      unwatch = stop;
      changed();
    } catch {
      failed();
    }
  }

  recover();
  return {
    pause,
    resume() {
      if (!paused || closed) return;
      changed(); // Discard markers left by an engine while the Mac was inaccessible.
      paused = false;
      if (!unwatch) recover();
    },
    recover,
    close,
  };
}

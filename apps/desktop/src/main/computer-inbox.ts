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
  names(): string[];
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
      const dir = opendirSync(root);
      const names: string[] = [];
      try {
        // Each offer needs just one folder and one marker. Bound work on the main thread.
        for (let i = 0; i < 64; ++i) {
          const entry = dir.readSync();
          if (!entry) break;
          if (entry.isFile() && /^r[0-9a-zA-Z]{6}$/.test(entry.name)) names.push(entry.name);
        }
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

/** Watch before scanning so a cold launch and an already running app accept the same offer. */
export function computerInbox(offers: Offers, attach: AttachComputer, idle: Stop) {
  let closed = false;
  let paused = false;
  let current: { stop: Stop } | undefined;
  let unwatch: Stop | undefined;
  let seen = new Set<string>();
  let generation = 0;
  let pending = 0;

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
      if (!closed) {
        try {
          seen = new Set(offers.names());
        } catch {
          close();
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
    }
  }

  function changed() {
    if (closed) return;
    try {
      const before = seen;
      seen = new Set(offers.names());
      if (paused || current) return;
      // Never queue a second session behind a running one. A new turn needs a new marker.
      for (const name of seen) {
        if (pending >= 2) return;
        if (!before.has(name)) void claim(name, generation);
      }
    } catch {
      close();
    }
  }

  function pause() {
    paused = true;
    ++generation;
    current?.stop();
  }

  function close() {
    if (closed) return;
    closed = true;
    seen.clear();
    unwatch?.();
    const wasActive = !!current;
    pause();
    if (!wasActive) idle();
  }

  try {
    unwatch = offers.watch(changed, close);
    if (closed) unwatch();
    else changed();
  } catch {
    close();
  }

  return {
    pause,
    resume() {
      if (!paused || closed) return;
      changed(); // Discard markers left by an engine while the Mac was inaccessible.
      paused = false;
    },
    close,
  };
}

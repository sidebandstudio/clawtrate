// The engine on the local network, turned on by a person: a TLS listener (`wss://`) on the
// computer's private addresses, on a port of its own kept in the record, with the engine's own key,
// which a device pins at pairing. The loopback listener is not touched. What comes in is let in by the
// server's own checks, as a device only.
import { createServer as createHttpsServer, type Server } from "node:https";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { DirectCall } from "../server.ts";
import type { TurnClock } from "../turns/runner.ts";
import { LAN_NO_ADDRESS, lanPortTaken, type ShellLan } from "../wire/frames.ts";
import { LAN_ADDRESS_LOOK_MS, privateAddresses } from "./addresses.ts";
import { BONJOUR_TYPE, bonjourName, type Bonjour, type BonjourPublished } from "./bonjour.ts";
import { KEY_GONE, KEY_UNREADABLE } from "../key-words.ts";
import { LAN_NOT_ON_WINDOWS, type EngineKey, type LanMaterial } from "./key.ts";
import { LAN_NAME_LOOK_MS, macLocalName } from "./name.ts";

/**
 * The host a code or a device session for the local network carries, whichever address it came in
 * by: never a name or an address, so no other way in answers to it.
 */
export const LAN_HOST = "(local network)";

export const LAN_NOT_AVAILABLE = { refused: "This engine does not listen on the local network." };
export const LAN_FAILED = "The engine could not listen on the local network.";
/** Said once a publish on Bonjour fails: the engine still listens. */
export const LAN_BONJOUR_FAILED_LINE = "The engine could not be published on Bonjour.";

/** The local network's port is taken: it does not move, since a device points at it. */
export { LAN_NO_ADDRESS, lanPortTaken };
export const LAN_BAD_PORT = "The port is a number from 1024 to 65535.";
/** How long a peer may take over its TLS handshake and its request: the server's hello deadline. */
export const LAN_HANDSHAKE_MS = 10_000;
export const LAN_TURNED_OFF = "The local network was turned off meanwhile.";
/** `lan.on` with another port while it listens. */
export const lanListensOn = (port: number): string =>
  `The engine already listens on the local network on port ${port}; turn it off first to choose another.`;

const CLOSING = { refused: "The engine is closing." };

/**
 * The port the local network is first tried on, kept after: fixed, beside `serve`'s 4790, and below
 * every system's range of ports handed out at random (macOS from 49152, Linux from 32768), so no
 * outgoing connection holds it by chance and a firewall rule can name it.
 */
export const DEFAULT_LAN_PORT = 4791;
/** The listener's open connections at most, the ones still in their TLS handshake included. */
export const MAX_LAN_CONNECTIONS = 64;
/** How long a close waits for Bonjour's publish or withdrawal; it goes on after. */
export const BONJOUR_WAIT_MS = 5_000;

/** What a device that came in over the local network is told in its `welcome`. */
export interface LanShown {
  port: number;
  pin: string;
  addresses: string[];
  /** The computer's own name there (`name.ts`), which holds when its address changes. */
  name?: string;
}

/** What the record keeps of the local network: whether it is on, and its port once it had one. */
export interface LanKept {
  lanKept(): { on: boolean; port: number | undefined };
  keepLan(on: boolean, port?: number): void;
}

/**
 * What lets an engine listen on the local network: given only by a person's own launch of the
 * engine. Tests give a stand-in Bonjour, their own addresses and loopback to listen on.
 */
export interface LanSetUp {
  /**
   * Publishes the engine while it listens. No launch gives it: no app looks for an engine this way
   * yet, and for a published one macOS asks the person about the local network.
   */
  bonjour?: Bonjour;
  /** The computer's private IPv4 addresses now; by default read from its interfaces. */
  addresses?: () => string[];
  /** The computer's own name on the local network now; by default read on a Mac, and none elsewhere. */
  localName?: () => Promise<string | undefined>;
  /** Where the listener binds: every IPv4 address by default. */
  bindHost?: string;
  /** The port tried the first time, `DEFAULT_LAN_PORT` by default; 0 lets the system pick. */
  firstPort?: number;
  platform?: NodeJS.Platform;
}

/** What the server hands the listener: its own checks for an upgrade, and the sockets it let in. */
export interface LanDoor {
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** The listener has stopped: every socket that came in by it is closed. */
  closed(): void;
}

export interface Lan {
  /** The server's door; called once, before `start`. */
  attach(door: LanDoor): void;
  /** At a start, and once there is a new key: listens when on, with the engine's key. */
  start(): Promise<void>;
  /** The `Host` headers answered: each address, the computer's own name and the Bonjour name, with the port. */
  hosts(): string[];
  /** While it listens: the port, the pin, the addresses and the computer's own name there. */
  shown(): LanShown | undefined;
  /** `full` for the owner and a device on the local network; any other gets `on` and `listening`. */
  shell(full: boolean): ShellLan;
  subscribe(listener: () => void): () => void;
  /**
   * Turns it off at once, as `sharing.off` and `lan.off` do: a turn on under way is let go, and the
   * withdrawal from Bonjour goes on in the background.
   */
  off(): void;
  /** While another program holds the kept port, tries it once more: the port, if it is still held. */
  retry(): Promise<number | undefined>;
  readonly callers: Readonly<Record<string, DirectCall>>;
  close(): Promise<void>;
}

export interface LanOptions {
  setUp: LanSetUp;
  key: EngineKey;
  record: LanKept;
  engineId: string;
  clock: TurnClock;
  log?: (line: string) => void;
}

interface Listening {
  server: Server;
  port: number;
  material: LanMaterial;
  /** Settles once the publish on Bonjour has ended, with what was published or nothing. */
  published: Promise<BonjourPublished | undefined>;
  hostname: string | undefined;
  cancelLook: () => void;
}

/** A port a person may give the local network: 1024 and up, so it never needs the system's own rights. */
const validPort = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1024 && value <= 65_535;

export function createLan(options: LanOptions): Lan {
  const { setUp, key, record, engineId, clock, log } = options;
  const platform = setUp.platform ?? process.platform;
  const readAddresses = setUp.addresses ?? (() => privateAddresses());
  const readName =
    setUp.localName ?? (platform === "darwin" ? macLocalName : () => Promise.resolve(undefined));
  const bindHost = setUp.bindHost ?? "0.0.0.0";
  const firstPort = setUp.firstPort ?? DEFAULT_LAN_PORT;
  const closing = new AbortController();
  const listeners = new Set<() => void>();
  let door: LanDoor | undefined;
  let listening: Listening | undefined;
  let reason: ShellLan["reason"];
  let addresses: string[] = [];
  /** The computer's own name there, as last read, and when that was asked for. */
  let localName: string | undefined;
  let namedAt = Number.NEGATIVE_INFINITY;
  /** One turn on at a time. */
  let queue: Promise<unknown> = Promise.resolve();
  /** Moves at each turn off: a turn on begun before it lets go of what it made. */
  let epoch = 0;
  /** Withdrawals from Bonjour still going on, which a close waits for. */
  const withdrawing = new Set<Promise<void>>();
  /** A kept port another program holds, tried again on the address timer. */
  let cancelRetry: (() => void) | undefined;

  const shell = (full: boolean): ShellLan => {
    const { on, port } = record.lanKept();
    if (!full) return { on, listening: listening !== undefined };
    return {
      on,
      listening: listening !== undefined,
      ...(port === undefined ? {} : { port }),
      addresses: listening === undefined ? [] : [...addresses],
      ...(on && listening === undefined && reason !== undefined && { reason }),
    };
  };
  let lastShown = "";
  const changed = (): void => {
    if (closing.signal.aborted) return;
    let now: string;
    try {
      now = JSON.stringify(shell(true));
    } catch {
      return; // The record was closed: there is nothing more to tell.
    }
    if (now === lastShown) return;
    lastShown = now;
    for (const listener of [...listeners]) listener();
  };

  /** `work`, waited for `ms` at most of the computer's own time: the network's, not the engine's. */
  const within = async (work: Promise<unknown>, ms: number): Promise<void> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
      timer.unref();
    });
    await Promise.race([work, late]);
    clearTimeout(timer);
  };

  /** The addresses read now; the shell is told when they changed. */
  const look = (): string[] => {
    let found: string[];
    try {
      found = readAddresses();
    } catch {
      found = [];
    }
    if (JSON.stringify(found) !== JSON.stringify(addresses)) {
      addresses = found;
      changed();
    }
    return addresses;
  };
  /** The computer's own name, read again every `LAN_NAME_LOOK_MS` at most; it never rejects. */
  const lookName = async (): Promise<void> => {
    if (clock.now() - namedAt < LAN_NAME_LOOK_MS) return;
    namedAt = clock.now();
    try {
      localName = await readName();
    } catch {
      // It couldn't be read: the last one stands.
    }
  };
  const lookAgain = (): (() => void) => {
    let cancel = clock.after(LAN_ADDRESS_LOOK_MS, function again() {
      look();
      void lookName();
      cancel = clock.after(LAN_ADDRESS_LOOK_MS, again);
    });
    return () => cancel();
  };

  /** Listens on `port` with `material`; `taken` when another program holds the port. */
  const listen = (material: LanMaterial, port: number) =>
    new Promise<Server | "taken" | "failed">((resolve) => {
      const server = createHttpsServer(
        {
          key: material.key,
          cert: material.cert,
          minVersion: "TLSv1.3",
          // A peer that does not finish its handshake or its request in that time gives its place up.
          handshakeTimeout: LAN_HANDSHAKE_MS,
        },
        // Nothing but the socket is served here.
        (_request, response) => void response.writeHead(404, { Connection: "close" }).end(),
      );
      // Past it, a connection is closed as it comes: a peer can't hold every socket of the process.
      server.maxConnections = MAX_LAN_CONNECTIONS;
      server.headersTimeout = LAN_HANDSHAKE_MS;
      server.requestTimeout = LAN_HANDSHAKE_MS;
      // Only a connection to one of the computer's private addresses now; any other is cut.
      server.on("connection", (socket: Duplex & { localAddress?: string }) => {
        const local = (socket.localAddress ?? "").replace(/^::ffff:/i, "");
        if (!look().includes(local)) socket.destroy();
      });
      server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
        socket.on("error", () => socket.destroy());
        try {
          if (door === undefined || closing.signal.aborted) socket.destroy();
          else door.upgrade(request, socket, head);
        } catch {
          socket.destroy();
        }
      });
      server.on("tlsClientError", (_error, socket) => socket.destroy());
      server.once("error", (error: NodeJS.ErrnoException) =>
        resolve(error.code === "EADDRINUSE" ? "taken" : "failed"),
      );
      server.listen(port, bindHost, () => {
        server.removeAllListeners("error");
        server.on("error", () => {});
        resolve(server);
      });
    });

  const publish = async (port: number): Promise<BonjourPublished | undefined> =>
    setUp.bonjour
      ?.publish({ name: bonjourName(engineId), type: BONJOUR_TYPE, port, txt: { engineId } })
      .then(
        async (published) => {
          // A listener that stopped meanwhile is withdrawn as soon as it is published.
          if (listening?.port !== port) {
            await published.end().catch(() => {});
            return undefined;
          }
          listening.hostname = published.hostname();
          return published;
        },
        () => {
          log?.(LAN_BONJOUR_FAILED_LINE);
          return undefined;
        },
      );

  /** Listens with `material` on `port`; the reason when it can't. */
  const open = async (
    material: LanMaterial,
    port: number,
  ): Promise<"taken" | "failed" | number> => {
    // Before a device can come by it, or ask for it.
    await lookName();
    const server = await listen(material, port);
    if (typeof server === "string") return server;
    const address = server.address();
    if (address === null || typeof address === "string") {
      server.close();
      return "failed";
    }
    look();
    listening = {
      server,
      port: address.port,
      material,
      published: Promise.resolve(undefined),
      hostname: undefined,
      cancelLook: lookAgain(),
    };
    listening.published = publish(address.port);
    reason = undefined;
    return address.port;
  };

  /**
   * Stops listening and closes what came in by it, at once; what it resolves is the withdrawal
   * from Bonjour and the listener's close, which go on after.
   */
  const stop = (): Promise<void> => {
    const held = listening;
    if (held === undefined) return Promise.resolve();
    listening = undefined;
    addresses = [];
    held.cancelLook();
    const stopped = new Promise<void>((resolve) => held.server.close(() => resolve()));
    held.server.closeAllConnections();
    door?.closed();
    const withdrawn = held.published.then((published) => published?.end()).catch(() => {});
    const done = Promise.all([withdrawn, stopped]).then(() => {});
    withdrawing.add(done);
    void done.then(() => withdrawing.delete(done));
    return done;
  };

  const inTurn = <T>(work: () => Promise<T>): Promise<T | typeof CLOSING> => {
    const turn = (): Promise<T | typeof CLOSING> =>
      closing.signal.aborted ? Promise.resolve(CLOSING) : work();
    const next = queue.then(turn, turn);
    queue = next.catch(() => {});
    return next;
  };

  const shown = (): LanShown | undefined =>
    listening === undefined
      ? undefined
      : {
          port: listening.port,
          pin: listening.material.pin,
          addresses: [...addresses],
          ...(localName !== undefined && { name: localName }),
        };

  /** Why it doesn't listen with no key to show: `refused`, as the shell says it. */
  const keyReason = (refused: string): ShellLan["reason"] =>
    refused === KEY_GONE
      ? "no-certificate"
      : refused === KEY_UNREADABLE
        ? "key-unreadable"
        : "failed";
  /** Left on, and stopped by its key alone. */
  const waitsForKey = (): boolean => reason === "no-certificate" || reason === "key-unreadable";

  /** The engine's key, for a start; the shell says when there is none to listen with. */
  const kept = (): LanMaterial | { refused: string } => {
    const material = key.now();
    if ("refused" in material) reason = keyReason(material.refused);
    return material;
  };

  /** The kept port, tried again on the address timer while another program holds it. */
  const retryLater = (): void => {
    cancelRetry?.();
    cancelRetry = clock.after(LAN_ADDRESS_LOOK_MS, () => void tryAgain());
  };

  let trying: Promise<boolean> | undefined;
  /**
   * One try of the kept port. Asked for while one is under way, it is that one. It never rejects:
   * false when it couldn't be tried, as when the record can't be read, and it is tried again later.
   * `needed` is asked once its turn comes: an ask before it may have tried the port already.
   */
  const tryAgain = (needed = () => true): Promise<boolean> => {
    if (trying !== undefined) return trying;
    cancelRetry?.();
    cancelRetry = undefined;
    const mine = epoch;
    trying = inTurn(async () => {
      const { on, port } = record.lanKept();
      if (mine !== epoch || !on || listening !== undefined || port === undefined) return;
      if (!needed()) return;
      const material = kept();
      if ("refused" in material) return changed();
      const opened = await open(material, port);
      // Turned off while it opened: what it opened goes.
      if (mine !== epoch) return void (typeof opened === "string" ? undefined : stop());
      if (typeof opened === "string") reason = opened === "taken" ? "port-taken" : "failed";
      if (opened === "taken") retryLater();
      changed();
    })
      .then(
        () => true,
        () => {
          if (mine === epoch && !closing.signal.aborted) retryLater();
          return false;
        },
      )
      .finally(() => (trying = undefined));
    return trying;
  };
  // Whatever needed the key, a code for another way in say: the port waited for it too.
  key.onRead(() => {
    if (waitsForKey()) void tryAgain(waitsForKey);
  });

  /** `mine`: the turns off so far when it was asked for; one after it lets go of what it made. */
  const turnOn = async (payload: Record<string, unknown>, mine: number) => {
    if (Object.keys(payload).some((name) => name !== "port")) return { refused: LAN_BAD_PORT };
    if (payload.port !== undefined && !validPort(payload.port)) return { refused: LAN_BAD_PORT };
    if (platform === "win32") return { refused: LAN_NOT_ON_WINDOWS };
    if (mine !== epoch) return { refused: LAN_TURNED_OFF };
    const before = record.lanKept();
    const port = payload.port ?? before.port ?? firstPort;
    if (listening !== undefined) {
      return payload.port === undefined || payload.port === listening.port
        ? { value: shown()! }
        : { refused: lanListensOn(listening.port) };
    }
    /** Left on before, and still not listening: the shell says why now, not why at the start. */
    const stillNot = (why: ShellLan["reason"]): void => {
      if (mine !== epoch || !before.on) return;
      reason = why;
      if (why === "port-taken") retryLater();
      changed();
    };
    const material = key.now();
    if ("refused" in material) {
      stillNot(keyReason(material.refused));
      return material;
    }
    const opened = await open(material, port);
    if (typeof opened === "string") {
      // Another port than the one it keeps says nothing of that one.
      if (port === before.port) stillNot(opened === "taken" ? "port-taken" : "failed");
      return { refused: opened === "taken" ? lanPortTaken(port) : LAN_FAILED };
    }
    // Turned off while it opened: what it opened goes.
    if (mine !== epoch) {
      void stop();
      return { refused: LAN_TURNED_OFF };
    }
    cancelRetry?.();
    cancelRetry = undefined;
    record.keepLan(true, opened);
    changed();
    return { value: shown()! };
  };

  const off = (): void => {
    epoch += 1;
    cancelRetry?.();
    cancelRetry = undefined;
    void stop();
    reason = undefined;
    try {
      record.keepLan(false);
    } catch {
      // The record was closed first: the next start finds what it last held.
    }
    changed();
  };

  return {
    attach(given) {
      door = given;
    },
    async start() {
      lastShown = JSON.stringify(shell(true));
      const { on, port } = record.lanKept();
      if (!on || platform === "win32") return;
      // In turn, so a `lan.on` that comes meanwhile waits for it.
      const mine = epoch;
      await inTurn(async () => {
        if (mine !== epoch || listening !== undefined) return;
        const material = kept();
        if (!("refused" in material)) {
          const opened = await open(material, port ?? firstPort);
          // Turned off while it opened: what it opened goes.
          if (mine !== epoch) return void (typeof opened === "string" ? undefined : stop());
          if (typeof opened === "string") {
            reason = opened === "taken" ? "port-taken" : "failed";
            log?.(opened === "taken" && port !== undefined ? lanPortTaken(port) : LAN_FAILED);
            if (opened === "taken") retryLater();
          }
        }
        changed();
      });
    },
    hosts() {
      if (listening === undefined) return [];
      const { port, hostname } = listening;
      const names = [...look(), localName, hostname && `${hostname}.local`];
      return names.flatMap((name) => (name ? [`${name}:${port}`.toLowerCase()] : []));
    },
    shown,
    shell,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    off,
    async retry() {
      // One under way is waited for, also when it is the key it waited for till now.
      if (reason !== "port-taken" && trying === undefined) return undefined;
      if (!(await tryAgain()) || reason !== "port-taken") return undefined;
      try {
        return record.lanKept().port;
      } catch {
        return undefined;
      }
    },
    callers: {
      async "lan.on"(payload) {
        try {
          const mine = epoch;
          const answer = await inTurn(() => turnOn(payload, mine));
          return closing.signal.aborted ? CLOSING : answer;
        } catch {
          return closing.signal.aborted ? CLOSING : { refused: LAN_FAILED };
        }
      },
      async "lan.off"() {
        if (closing.signal.aborted) return CLOSING;
        off();
        return { value: { on: false } };
      },
    },
    async close() {
      closing.abort();
      cancelRetry?.();
      await queue;
      void stop();
      await within(Promise.all([...withdrawing]), BONJOUR_WAIT_MS);
      await within(
        Promise.resolve(setUp.bonjour?.close()).catch(() => {}),
        BONJOUR_WAIT_MS,
      );
    },
  };
}

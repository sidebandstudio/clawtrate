// The engine on the local network, turned on by a person: a TLS listener (`wss://`) on the
// computer's private addresses, on a port of its own kept in the record, with the engine's own key,
// which a device pins at pairing; and the engine on Bonjour while it listens. The loopback listener
// is not touched. What comes in is let in by the server's own checks, as a device only.
import { createServer as createHttpsServer, type Server } from "node:https";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { DirectCall } from "../server.ts";
import type { TurnClock } from "../turns/runner.ts";
import type { ShellLan } from "../wire/frames.ts";
import { LAN_ADDRESS_LOOK_MS, privateAddresses } from "./addresses.ts";
import { BONJOUR_TYPE, bonjourName, type Bonjour, type BonjourPublished } from "./bonjour.ts";
import { LAN_NOT_ON_WINDOWS, makeLanMaterial, readLanMaterial, type LanMaterial } from "./key.ts";

/**
 * The host a code or a device session for the local network carries, whichever address it came in
 * by: never a name or an address, so no other way in answers to it.
 */
export const LAN_HOST = "(local network)";

export const LAN_NOT_AVAILABLE = { refused: "This engine does not listen on the local network." };
export const LAN_NO_ADDRESS = "This computer has no address on the local network now.";
export const LAN_FAILED = "The engine could not listen on the local network.";
/** Said at a start that finds no key and certificate to listen with: `lan.on` makes them again. */
export const LAN_NO_CERT_LINE =
  "The engine's certificate for the local network is missing; it listens there again once the local network is turned on.";
/** Said once a publish on Bonjour fails: the engine still listens. */
export const LAN_BONJOUR_FAILED_LINE = "The engine could not be published on Bonjour.";

/** The local network's port is taken: it does not move, since a device points at it. */
export const lanPortTaken = (port: number): string =>
  `Port ${port} is in use by another program; the engine keeps its local network port for its devices.`;

const CLOSING = { refused: "The engine is closing." };

/** How long a turn off or a close waits for Bonjour's publish or withdrawal; it goes on after. */
export const BONJOUR_WAIT_MS = 5_000;

/** What a device that came in over the local network is told in its `welcome`. */
export interface LanShown {
  port: number;
  pin: string;
  addresses: string[];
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
  /** Where `openssl` is, looked for only when a certificate must be made; undefined for none. */
  openssl(): string | undefined;
  bonjour: Bonjour;
  /** The computer's private IPv4 addresses now; by default read from its interfaces. */
  addresses?: () => string[];
  /** Where the listener binds: every IPv4 address by default. */
  bindHost?: string;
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
  /** At a start: listens again when on, with the key and certificate kept. Never runs `openssl`. */
  start(): Promise<void>;
  /** The `Host` headers answered: each address and the Bonjour name, with the port. */
  hosts(): string[];
  /** While it listens: the port, the pin and the addresses. */
  shown(): LanShown | undefined;
  shell(): ShellLan;
  subscribe(listener: () => void): () => void;
  /** Turns it off: `sharing.off` does. */
  off(): Promise<void>;
  readonly callers: Readonly<Record<string, DirectCall>>;
  close(): Promise<void>;
}

export interface LanOptions {
  setUp: LanSetUp;
  home: string;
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

export function createLan(options: LanOptions): Lan {
  const { setUp, home, record, engineId, clock, log } = options;
  const platform = setUp.platform ?? process.platform;
  const readAddresses = setUp.addresses ?? (() => privateAddresses());
  const bindHost = setUp.bindHost ?? "0.0.0.0";
  const closing = new AbortController();
  const listeners = new Set<() => void>();
  let door: LanDoor | undefined;
  let listening: Listening | undefined;
  let reason: ShellLan["reason"];
  let addresses: string[] = [];
  /** One turn on or off at a time. */
  let queue: Promise<unknown> = Promise.resolve();

  const shell = (): ShellLan => {
    const { on, port } = record.lanKept();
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
      now = JSON.stringify(shell());
    } catch {
      return; // The record was closed: there is nothing more to tell.
    }
    if (now === lastShown) return;
    lastShown = now;
    for (const listener of [...listeners]) listener();
  };

  /** `work`, waited for `ms` at most. */
  const within = async (work: Promise<unknown>, ms: number): Promise<void> => {
    let cancel = (): void => {};
    const late = new Promise<void>((resolve) => (cancel = clock.after(ms, resolve)));
    await Promise.race([work, late]);
    cancel();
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
  const lookAgain = (): (() => void) => {
    let cancel = clock.after(LAN_ADDRESS_LOOK_MS, function again() {
      look();
      cancel = clock.after(LAN_ADDRESS_LOOK_MS, again);
    });
    return () => cancel();
  };

  /** Listens on `port` with `material`; `taken` when another program holds the port. */
  const listen = (material: LanMaterial, port: number) =>
    new Promise<Server | "taken" | "failed">((resolve) => {
      const server = createHttpsServer(
        { key: material.key, cert: material.cert, minVersion: "TLSv1.3" },
        // Nothing but the socket is served here.
        (_request, response) => void response.writeHead(404, { Connection: "close" }).end(),
      );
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

  const publish = (port: number): Promise<BonjourPublished | undefined> =>
    setUp.bonjour
      .publish({ name: bonjourName(engineId), type: BONJOUR_TYPE, port, txt: { engineId } })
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

  /** Listens with `material` on the kept port, or one the system picks; the reason when it can't. */
  const open = async (material: LanMaterial): Promise<"taken" | "failed" | number> => {
    const kept = record.lanKept().port;
    const server = await listen(material, kept ?? 0);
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

  /** Stops listening, closes what came in by it and withdraws the publish. */
  const stop = async (): Promise<void> => {
    const held = listening;
    if (held === undefined) return;
    listening = undefined;
    addresses = [];
    held.cancelLook();
    const stopped = new Promise<void>((resolve) => held.server.close(() => resolve()));
    held.server.closeAllConnections();
    door?.closed();
    await within(
      held.published.then((published) => published?.end()).catch(() => {}),
      BONJOUR_WAIT_MS,
    );
    await stopped;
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
      : { port: listening.port, pin: listening.material.pin, addresses: [...addresses] };

  const turnOn = async (): Promise<{ value: LanShown } | { refused: string }> => {
    if (platform === "win32") return { refused: LAN_NOT_ON_WINDOWS };
    if (listening !== undefined) return { value: shown()! };
    const material = await makeLanMaterial({
      home,
      openssl: () => setUp.openssl(),
      signal: closing.signal,
    });
    if ("refused" in material) return material;
    if (closing.signal.aborted) return CLOSING;
    const opened = await open(material);
    if (opened === "taken") {
      const port = record.lanKept().port;
      return { refused: port === undefined ? LAN_FAILED : lanPortTaken(port) };
    }
    if (opened === "failed") return { refused: LAN_FAILED };
    record.keepLan(true, opened);
    changed();
    return { value: shown()! };
  };

  const turnOff = async (): Promise<void> => {
    await stop();
    reason = undefined;
    try {
      record.keepLan(false);
    } catch {
      // The record was closed first: the next start finds what it last held.
    }
    changed();
  };

  const call =
    (work: () => Promise<{ value: unknown } | { refused: string }>): DirectCall =>
    async () => {
      try {
        const answer = await inTurn(work);
        return closing.signal.aborted ? CLOSING : answer;
      } catch {
        return closing.signal.aborted ? CLOSING : { refused: LAN_FAILED };
      }
    };

  return {
    attach(given) {
      door = given;
    },
    async start() {
      lastShown = JSON.stringify(shell());
      const { on, port } = record.lanKept();
      if (!on || platform === "win32") return;
      // In turn, so a `lan.on` that comes meanwhile waits for it.
      await inTurn(async () => {
        const material = readLanMaterial(home);
        if (material === undefined) {
          reason = "no-certificate";
          log?.(LAN_NO_CERT_LINE);
        } else {
          const opened = await open(material);
          if (typeof opened === "string") {
            reason = opened === "taken" ? "port-taken" : "failed";
            log?.(opened === "taken" && port !== undefined ? lanPortTaken(port) : LAN_FAILED);
          }
        }
        changed();
      });
    },
    hosts() {
      if (listening === undefined) return [];
      const { port, hostname } = listening;
      const names = [...look(), ...(hostname === undefined ? [] : [`${hostname}.local`])];
      return names.map((name) => `${name}:${port}`.toLowerCase());
    },
    shown,
    shell,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async off() {
      await inTurn(turnOff);
    },
    callers: {
      "lan.on": call(turnOn),
      "lan.off": call(async () => {
        await turnOff();
        return { value: { on: false } };
      }),
    },
    async close() {
      closing.abort();
      await queue;
      await stop();
      await within(
        setUp.bonjour.close().catch(() => {}),
        BONJOUR_WAIT_MS,
      );
    },
  };
}

// The service on Node: each room an object over one SQLite file, engines' sockets through `ws`.
// Closing it and starting it again over the same file is a restart: memory goes, the file stays.
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { WebSocketServer, type WebSocket } from "ws";
import { createSeal } from "../src/crypto.ts";
import {
  Awake,
  createHandler,
  createInstallationRoom,
  DAY_REQUESTS,
  DayMeter,
  DayRoom,
  EngineRoom,
  engineIdOf,
  ListenerRoom,
  type DayPort,
  type InstallationRoom,
  type Kept,
  type ListenerPort,
  type Parts,
  type RoomHost,
  type RoomSocket,
  type Settings,
} from "../src/handler.ts";
import { LISTENER_PATH } from "../src/listener/protocol.ts";

export interface NodeHost {
  port: number;
  listener: ListenerPort;
  /** One engine's room, as another room reaches it. */
  engine: Parts["engine"];
  /** The ids of what the engines that are there are at work on. */
  running(): string[];
  /** How many lines to engines are open here. */
  lines(): number;
  /** Every request still running, and all work begun by one that was answered. */
  settled(): Promise<void>;
  /** Runs what each room planned for a time that has come. */
  tick(): Promise<void>;
  /** How many bytes of request bodies the service has taken so far. */
  taken(): number;
  /** Rows read and written so far, counted as Cloudflare counts those of a room's store. */
  rows(): { read: number; written: number };
  /** Requests to the rooms so far, counted the same way. */
  requests(): number;
  /** Requests to the service itself so far. */
  asked(): number;
  /** Everybody's count of the day. What it costs itself is in none of the three above. */
  day: DayPort;
  /** Everything kept, as text, for a test to search. */
  everything(): string;
  /** The same without the count of the day, which comes in at its own times and names nobody. */
  inRooms(): string;
  /** Names of calls between rooms that don't get through, for a test to fill. */
  lost: Set<string>;
  /** Names of those that get through, and whose answer is lost on the way back. */
  unanswered: Set<string>;
  close(): Promise<void>;
}

export async function startNodeHost(options: {
  database: string;
  settings: Omit<Settings, "origin"> & { origin: string };
  sealKey: string;
  fetch: typeof fetch;
  now: () => number;
  log: (line: string) => void;
  /** As in `Parts`, read at each press. */
  pressMs?: () => number | undefined;
  protocol?: () => number | undefined;
}): Promise<NodeHost> {
  const { settings, now, log } = options;
  const db = new DatabaseSync(options.database);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON");
  db.exec(
    "CREATE TABLE IF NOT EXISTS kept (room TEXT, key TEXT, value TEXT NOT NULL, PRIMARY KEY (room, key))",
  );
  // A real host wakes a room at its time also after a restart.
  db.exec("CREATE TABLE IF NOT EXISTS wakes (room TEXT PRIMARY KEY, time INTEGER NOT NULL)");
  const wake = db.prepare("INSERT OR REPLACE INTO wakes (room, time) VALUES (?, ?)");
  const woken = db.prepare("DELETE FROM wakes WHERE room = ?");
  const due = db.prepare("SELECT room FROM wakes WHERE time <= ? ORDER BY rowid");
  const get = db.prepare("SELECT value FROM kept WHERE room = ? AND key = ?");
  const put = db.prepare("INSERT OR REPLACE INTO kept (room, key, value) VALUES (?, ?, ?)");
  const drop = db.prepare("DELETE FROM kept WHERE room = ? AND key = ?");
  const list = db.prepare(
    "SELECT key, value FROM kept WHERE room = ? AND substr(key, 1, ?) = ? ORDER BY key",
  );
  const keeping = (query: string) =>
    (db.prepare(query).all() as object[]).map((row) => JSON.stringify(row)).join("\n");
  let closed = false;
  // A list costs each row it finds. A deleted row and an alarm count as written.
  const rows = { read: 0, written: 0 };
  let requests = 0;
  let asked = 0;
  /** Twenty messages of a socket count as one request. */
  const FRAME = 1 / 20;
  const kept = (room: string, cost = rows): Kept => {
    // A host that has stopped changes nothing any more.
    const open = <T>(work: () => T): T => {
      if (closed) throw new Error("The host has stopped.");
      return work();
    };
    return {
      get: <T>(key: string) =>
        open(() => {
          cost.read += 1;
          const row = get.get(room, key) as { value: string } | undefined;
          return row && (JSON.parse(row.value) as T);
        }),
      put: (key, value) =>
        open(() => {
          // The Worker looks whether the store knows its room before each.
          cost.read += 1;
          cost.written += 1;
          put.run(room, key, JSON.stringify(value));
        }),
      delete: (key) =>
        open(() => {
          cost.written += 1;
          drop.run(room, key);
        }),
      list: <T>(prefix: string) =>
        open(() => {
          const found = list.all(room, prefix.length, prefix) as { key: string; value: string }[];
          cost.read += Math.max(1, found.length);
          return found.map(({ key, value }): [string, T] => [key, JSON.parse(value) as T]);
        }),
      wakeAt: (time) =>
        open(() => {
          cost.written += 1;
          wake.run(room, time);
        }),
    };
  };
  const working = new Set<Promise<unknown>>();
  const day = new DayRoom(DAY_REQUESTS, now, kept("day", { read: 0, written: 0 }));
  // Begins at nothing, so that a few requests never fill a part and write the day's count here too.
  // Where it begins by chance is `everybody.test.ts`'s.
  const meter = new DayMeter(DAY_REQUESTS, now, day, () => 0);
  const tell = () => {
    const report = closed ? null : meter.report();
    if (!report) return;
    const told = report.finally(() => working.delete(told));
    working.add(told);
  };
  /**
   * Each room's own, by its name. By the real clock: a test moves `now` on by days in no time, and a
   * room that is still at work then wasn't awake for them.
   */
  const awakes = new Map<string, Awake>();
  const awake = (room: string): Awake => {
    const found =
      awakes.get(room) ?? new Awake(Date.now, (seconds) => meter.count("awake", seconds));
    awakes.set(room, found);
    return found;
  };
  const host = (room: string): RoomHost => ({
    kept: meter.counted(kept(room)),
    after: (ms, then) => awake(room).after(ms, then),
    background(work) {
      const done = awake(room)
        .during(() => work)
        .catch(() => closed || log("Work failed."))
        .finally(() => {
          tell();
          working.delete(done);
        });
      working.add(done);
    },
  });

  const engines = new Map<string, { room: EngineRoom; sockets: Set<RoomSocket> }>();
  const installations = new Map<string, InstallationRoom>();
  const engine = (id: string) => {
    let found = engines.get(id);
    if (!found) {
      const sockets = new Set<RoomSocket>();
      const own = { ...host(`engine ${id}`), sockets: () => [...sockets] };
      found = { room: new EngineRoom(id, parts, own), sockets };
      engines.set(id, found);
    }
    return found;
  };
  const installation = (id: string) => {
    let found = installations.get(id);
    if (!found) {
      found = createInstallationRoom(id, parts, host(`installation ${id}`));
      installations.set(id, found);
    }
    return found;
  };
  const lost = new Set<string>();
  const unanswered = new Set<string>();
  // Rooms are far apart on a real host: what they hand each other is a copy.
  const far = <T extends object>(room: () => T): T =>
    new Proxy({} as T, {
      get:
        (_, name) =>
        async (...given: unknown[]) => {
          if (closed) throw new Error("The host has stopped.");
          if (lost.has(String(name))) throw new Error("The room can't be reached.");
          requests += 1;
          meter.count("rooms");
          const target = room() as Record<string | symbol, (...args: unknown[]) => unknown>;
          const answer = await target[name]!(...structuredClone(given));
          if (unanswered.has(String(name))) throw new Error("The room's answer was lost.");
          return structuredClone(answer);
        },
    });
  const parts: Parts = {
    settings,
    seal: createSeal(options.sealKey),
    fetch: options.fetch,
    now,
    log,
    engine: (id) => far(() => engine(id).room),
    installation: (id) => far(() => installation(id)),
    listener: {
      call(call) {
        requests += 1;
        meter.count("rooms");
        return listener.room.call(structuredClone(call));
      },
      file(given, body) {
        requests += 1;
        meter.count("rooms");
        return listener.room.file(given, body);
      },
    },
    day: meter,
    get pressMs() {
      return options.pressMs?.();
    },
    get protocol() {
      return options.protocol?.();
    },
  };
  const listening = new Set<RoomSocket>();
  const listener = {
    room: new ListenerRoom(parts, { ...host("listener"), sockets: () => [...listening] }),
    sockets: listening,
  };
  const handler = createHandler(parts);
  let taken = 0;

  const server = createServer((request, response) => {
    asked += 1;
    meter.count("worker");
    const given = toRequest(request, settings.origin, (size) => (taken += size));
    const work = handler(given, request.socket.remoteAddress ?? "")
      .then(async (answer) => {
        // Node cuts a connection whose request was answered unread, and the answer with it.
        if (given.body && !given.bodyUsed)
          await given.body.pipeTo(new WritableStream()).catch(() => {});
        response.writeHead(answer.status, Object.fromEntries(answer.headers));
        if (answer.body) await pipeline(Readable.fromWeb(answer.body as never), response);
        else response.end();
      })
      .catch(() => response.destroy())
      .finally(() => {
        tell();
        working.delete(work);
      });
    working.add(work);
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on("upgrade", (request, socket, head) => {
    const { pathname } = new URL(request.url ?? "/", settings.origin);
    const listens = pathname === LISTENER_PATH && settings.discord?.listenerKey !== undefined;
    const id = engineIdOf(pathname);
    if (!id && !listens) return socket.destroy();
    asked += 1;
    requests += 1;
    meter.count("worker");
    meter.count("rooms");
    sockets.handleUpgrade(request, socket, head, (made) => {
      const own = listens ? listener : engine(id!);
      const one = roomSocket(made);
      own.sockets.add(one);
      made.on("error", () => {});
      made.on("close", () => {
        if (!closed) own.room.closed(one);
        own.sockets.delete(one);
      });
      made.on("message", (data, binary) => {
        requests += FRAME;
        meter.count("rooms", FRAME);
        const work = own.room
          .message(one, binary ? data : data.toString())
          .catch(() => {})
          .finally(() => {
            tell();
            working.delete(work);
          });
        working.add(work);
      });
      own.room.opened(one);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    listener: parts.listener,
    engine: parts.engine,
    running: () =>
      [...engines.values()].flatMap(({ sockets }) =>
        [...sockets].flatMap(({ state }) => (state?.runs ?? []).map(({ eventId }) => eventId)),
      ),
    lines: () => [...engines.values()].reduce((all, { sockets }) => all + sockets.size, 0),
    port: (server.address() as AddressInfo).port,
    async settled() {
      while (working.size > 0) await Promise.allSettled(working);
    },
    async tick() {
      for (const { room } of due.all(now()) as { room: string }[]) {
        woken.run(room);
        requests += 1;
        meter.count("rooms");
        const [kind, id] = room.split(" ") as [string, string];
        if (kind === "listener") await listener.room.wake();
        else await (kind === "engine" ? engine(id).room : installation(id)).wake();
      }
    },
    taken: () => taken,
    rows: () => ({ ...rows }),
    requests: () => requests,
    asked: () => asked,
    day,
    lost,
    unanswered,
    everything: () => keeping("SELECT * FROM kept"),
    inRooms: () => keeping("SELECT * FROM kept WHERE room <> 'day'"),
    async close() {
      if (closed) return;
      closed = true;
      for (const one of sockets.clients) one.terminate();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      db.close();
    },
  };
}

function roomSocket(made: WebSocket): RoomSocket {
  return {
    state: null,
    send(data) {
      if (made.readyState !== made.OPEN) throw new Error("closed");
      made.send(data);
    },
    close: (code, reason) => made.close(code, reason),
  };
}

function toRequest(
  request: IncomingMessage,
  origin: string,
  took: (size: number) => void,
): Request {
  const bodied = request.method !== "GET" && request.method !== "HEAD";
  // One piece each time the service asks for one, so that what it took is known to the byte.
  const pieces = bodied ? request[Symbol.asyncIterator]() : null;
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(out) {
        const { done, value } = await pieces!.next();
        if (done) return out.close();
        took((value as Uint8Array).byteLength);
        out.enqueue(value as Uint8Array);
      },
      async cancel() {
        await pieces!.return?.();
      },
    },
    { highWaterMark: 0 },
  );
  return new Request(new URL(request.url ?? "/", origin), {
    method: request.method ?? "GET",
    headers: Object.entries(request.headers).flatMap(([name, value]) =>
      typeof value === "string" ? [[name, value] as [string, string]] : [],
    ),
    ...(bodied && { body, duplex: "half" }),
  });
}

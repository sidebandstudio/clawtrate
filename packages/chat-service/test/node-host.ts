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
  createHandler,
  createInstallationRoom,
  DAY_REQUESTS,
  DayMeter,
  DayRoom,
  EngineRoom,
  engineIdOf,
  type DayPort,
  type InstallationRoom,
  type Kept,
  type Parts,
  type RoomHost,
  type RoomSocket,
  type Settings,
} from "../src/handler.ts";

export interface NodeHost {
  port: number;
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
  close(): Promise<void>;
}

export async function startNodeHost(options: {
  database: string;
  settings: Omit<Settings, "origin"> & { origin: string };
  sealKey: string;
  fetch: typeof fetch;
  now: () => number;
  log: (line: string) => void;
}): Promise<NodeHost> {
  const { settings, now, log } = options;
  const db = new DatabaseSync(options.database);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON");
  db.exec(
    "CREATE TABLE IF NOT EXISTS kept (room TEXT, key TEXT, value TEXT NOT NULL, PRIMARY KEY (room, key))",
  );
  const get = db.prepare("SELECT value FROM kept WHERE room = ? AND key = ?");
  const put = db.prepare("INSERT OR REPLACE INTO kept (room, key, value) VALUES (?, ?, ?)");
  const drop = db.prepare("DELETE FROM kept WHERE room = ? AND key = ?");
  const list = db.prepare(
    "SELECT key, value FROM kept WHERE room = ? AND substr(key, 1, ?) = ? ORDER BY key",
  );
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
      wakeAt: (time) => {
        cost.written += 1;
        wakes.set(room, time);
      },
    };
  };
  const wakes = new Map<string, number>();
  const working = new Set<Promise<unknown>>();
  const day = new DayRoom(DAY_REQUESTS, now, kept("day", { read: 0, written: 0 }));
  const meter = new DayMeter(DAY_REQUESTS, now, day);
  const tell = () => {
    const report = closed ? null : meter.report();
    if (!report) return;
    const told = report.finally(() => working.delete(told));
    working.add(told);
  };
  const host = (room: string): RoomHost => ({
    kept: meter.counted(kept(room)),
    background(work) {
      const done = work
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
  // Rooms are far apart on a real host: what they hand each other is a copy.
  const far = <T extends object>(room: () => T): T =>
    new Proxy({} as T, {
      get:
        (_, name) =>
        async (...given: unknown[]) => {
          if (closed) throw new Error("The host has stopped.");
          requests += 1;
          meter.count("rooms");
          const target = room() as Record<string | symbol, (...args: unknown[]) => unknown>;
          return structuredClone(await target[name]!(...structuredClone(given)));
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
    day: meter,
  };
  const handler = createHandler(parts);
  let taken = 0;

  const server = createServer((request, response) => {
    asked += 1;
    meter.count("worker");
    const work = handler(
      toRequest(request, settings.origin, (size) => (taken += size)),
      request.socket.remoteAddress ?? "",
    )
      .then(async (answer) => {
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
    const id = engineIdOf(new URL(request.url ?? "/", settings.origin).pathname);
    if (!id) return socket.destroy();
    asked += 1;
    requests += 1;
    meter.count("worker");
    meter.count("rooms");
    sockets.handleUpgrade(request, socket, head, (made) => {
      const own = engine(id);
      const one = roomSocket(made);
      own.sockets.add(one);
      made.on("error", () => {});
      made.on("close", () => own.sockets.delete(one));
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
    port: (server.address() as AddressInfo).port,
    async settled() {
      while (working.size > 0) await Promise.allSettled(working);
    },
    async tick() {
      for (const [room, time] of [...wakes]) {
        if (time > now()) continue;
        wakes.delete(room);
        requests += 1;
        meter.count("rooms");
        const [kind, id] = room.split(" ") as [string, string];
        await (kind === "engine" ? engine(id).room : installation(id)).wake();
      }
    },
    taken: () => taken,
    rows: () => ({ ...rows }),
    requests: () => requests,
    asked: () => asked,
    day,
    everything: () =>
      (db.prepare("SELECT * FROM kept").all() as object[])
        .map((row) => JSON.stringify(row))
        .join("\n"),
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
    send(text) {
      if (made.readyState !== made.OPEN) throw new Error("closed");
      made.send(text);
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

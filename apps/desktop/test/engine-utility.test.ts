// The engine's own process (`src/engine/utility.ts`), in this process: fake ports in place of
// Electron's, a real engine in a temporary home and a scripted agent.
import { ScriptedAgent } from "@clawtrate/agents";
import { FILE_NOT_REMOVED_LINE, PUSH_FAILED_LINE, SCHEMA_VERSION } from "@clawtrate/engine";
import { ENGINE_VERSION } from "@clawtrate/engine/version";
import { createEngineClient, type EngineClient } from "@clawtrate/engine-client";
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type * as NodeFs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { createServer, type Server } from "node:net";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  CLOSED_MS,
  markOpened,
  openedFor,
  ATTEMPT_FILE,
  HOME_LOCK,
  openForStart,
  readAttempt,
  writeAttempt,
} from "../../../packages/engine/src/record-switch.ts";
import { NO_SPACE_LINE } from "../../../packages/engine/src/record-copy.ts";
import { openDatabase } from "../../../packages/engine/src/schema.ts";
import {
  BEFORE_LAST_MIGRATION,
  FIRST_WRITE,
  noRoomAt,
  noRoomToMigrate,
} from "../../../packages/engine/test/helpers.ts";
import { EARLY_GOOGLE_FILE } from "../../../packages/engine/src/connections/mac.ts";
import { ENGINE_PROTOCOL } from "../../../packages/engine/src/wire/frames.ts";
import { EARLY_BUILD, googleFrom } from "../../../packages/engine/test/google-module.ts";
import { connect } from "../../../packages/engine/test/socket.ts";
import {
  correct,
  fileNotRemovedTo,
  SentError,
  serveEngine,
  type EngineFileNotRemoved,
  type EnginePortTaken,
  type EngineReady,
  type MainPort,
  type ParentPort,
} from "../src/engine/utility.ts";

const agents = () => new Map([["codex", new ScriptedAgent({ turns: [] })]]);
const secret = () => randomBytes(32).toString("base64url");

type Sent = EngineReady | EnginePortTaken | EngineFileNotRemoved;

/** The main process's end of the channel, as the engine sees it. */
class FakeMainPort extends EventEmitter implements MainPort {
  readonly sent: Sent[] = [];
  started = false;
  postMessage(message: Sent) {
    this.sent.push(message);
    this.emit("sent", message);
  }
  start() {
    this.started = true;
  }
  ready(): Promise<EngineReady> {
    return this.answer() as Promise<EngineReady>;
  }
  /** The first answer it was sent: where the engine listens, or why it didn't start. */
  answer(): Promise<EngineReady | EnginePortTaken> {
    const answer = (message: Sent) => message.type !== "file-not-removed";
    const sent = this.sent.find(answer) as EngineReady | EnginePortTaken | undefined;
    if (sent !== undefined) return Promise.resolve(sent);
    return new Promise((resolve) => {
      const check = (message: Sent) => {
        if (!answer(message)) return;
        this.off("sent", check);
        resolve(message as EngineReady | EnginePortTaken);
      };
      this.on("sent", check);
    });
  }
}

/** Starts `serveEngine` on fake ports and hands it `start`, as the main process does. */
function serve(
  start: object,
  machine: Parameters<typeof serveEngine>[3] = () => ({}),
  main: FakeMainPort = new FakeMainPort(),
) {
  const parent = new EventEmitter();
  const closed = serveEngine(parent as unknown as ParentPort, agents, () => ({}), machine);
  parent.emit("message", { data: start, ports: [main] });
  return { main, closed };
}

/** A client on the engine at `port`, once it is let in or refused. */
async function clientOn(port: number, credential: string): Promise<EngineClient> {
  const client = createEngineClient({ credential, open: (url) => new WebSocket(url) });
  onTestFinished(() => client.stop());
  await client.connect({ url: `ws://127.0.0.1:${port}/ws` });
  await new Promise<void>((resolve) => {
    const check = () => {
      if (!["connected", "error"].includes(client.state.connection.status)) return;
      stop();
      resolve();
    };
    const stop = client.store.subscribe(check);
    check();
  });
  return client;
}

/** Whether anything still answers on `port`. */
const answers = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    socket.once("open", () => {
      socket.terminate();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

const home = () => join(tempDir("engine-utility-"), "home");

/** A home whose engine kept its port, as it does once a tunnel entry is on record, and that port. */
async function homeWithKeptPort() {
  const where = home();
  mkdirSync(where, { recursive: true });
  const added = { httpsPort: 443, target: "http://127.0.0.1:1", confirmed: true, writtenAt: 0 };
  writeFileSync(join(where, "tunnel.json"), JSON.stringify({ added: [added] }));
  const { main, closed } = serve({ home: where, secret: secret() });
  const { port } = await main.ready();
  main.emit("close");
  await closed;
  return { where, port };
}

/** Such a home, and another program of the test's on its port until `free` or the test's end. */
async function homeWithHeldPort() {
  for (let round = 1; ; round += 1) {
    const { where, port } = await homeWithKeptPort();
    const holder = await listenOn(port);
    if (holder !== undefined) {
      const free = () => new Promise<void>((resolve) => holder.close(() => resolve()));
      onTestFinished(free);
      return { where, port, free };
    }
    // A test running beside this one took the port as the engine let it go, and won't free it
    // when told: start over on another port. Five in a row is the engine keeping them.
    if (round === 5)
      throw new Error(`Port ${port} stayed taken after its engine closed, five in a row.`);
  }
}

/** A server on `port`, or undefined when another program has it. */
function listenOn(port: number) {
  const server = createServer();
  return new Promise<Server | undefined>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) =>
      error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
    );
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

describe("the engine's process", () => {
  it("starts on the secret it is sent, says where it listens, and lets in only that secret", async () => {
    const owner = secret();
    const { main, closed } = serve({ home: home(), secret: owner });
    const ready = await main.ready();
    expect(main.started).toBe(true);
    expect(ready).toEqual({
      type: "ready",
      port: expect.any(Number),
      engineId: expect.any(String),
      // #8386: what an update's own is compared with.
      schema: SCHEMA_VERSION,
    });
    expect(main.sent).toEqual([ready]);

    const owned = await clientOn(ready.port, owner);
    expect(owned.state.connection.status).toBe("connected");
    const other = await clientOn(ready.port, secret());
    expect(other.state.connection).toMatchObject({
      status: "error",
      error: { code: "AUTH_TOKEN_MISMATCH" },
    });
    main.emit("message", { data: { type: "stop" } });
    await closed;
  });

  it("closes the engine on a stop, and on the close of the main process's port", async () => {
    for (const end of [
      (main: FakeMainPort) => main.emit("message", { data: { type: "stop" } }),
      (main: FakeMainPort) => main.emit("close"),
    ]) {
      const where = home();
      const { main, closed } = serve({ home: where, secret: secret() });
      const { port } = await main.ready();
      expect(await answers(port)).toBe(true);
      end(main);
      await closed;
      expect(await answers(port)).toBe(false);
      // Nothing holds its home: another engine starts in it.
      const again = serve({ home: where, secret: secret() });
      await again.main.ready();
      again.main.emit("close");
      await again.closed;
    }
  });

  it("closes what it started when the stop comes while it starts", async () => {
    const where = home();
    const { main, closed } = serve({ home: where, secret: secret() });
    main.emit("message", { data: { type: "stop" } });
    await closed;
    // It never said it listened, and its home is free.
    expect(main.sent).toEqual([]);
    const again = serve({ home: where, secret: secret() });
    await again.main.ready();
    again.main.emit("close");
    await again.closed;
  });

  it("listens again on the port it is given, and elsewhere when that is taken", async () => {
    for (let round = 1; ; round += 1) {
      const first = serve({ home: home(), secret: secret() });
      const { port } = await first.main.ready();
      // Taken by the first engine: the second listens elsewhere.
      const second = serve({ home: home(), secret: secret(), port });
      expect((await second.main.ready()).port).not.toBe(port);
      first.main.emit("close");
      await first.closed;
      second.main.emit("close");
      await second.closed;
      // Free again: the next one is back on it.
      const third = serve({ home: home(), secret: secret(), port });
      const back = (await third.main.ready()).port;
      third.main.emit("close");
      await third.closed;
      if (back !== port) {
        // Free, the engine passed it by. Taken, a test running beside this one took it as the first
        // engine let it go: start over on another port.
        const probe = await listenOn(port);
        if (probe !== undefined) await new Promise<void>((resolve) => probe.close(() => resolve()));
        else if (round < 5) continue;
        else throw new Error(`Port ${port} stayed taken after its engine closed, five in a row.`);
      }
      expect(back).toBe(port);
      return;
    }
  });

  it("says when the port it kept is taken, tries nowhere else, and ends on the main process's stop", async () => {
    const { where, port } = await homeWithHeldPort();
    // Asked for no port, and for the port it had before a restart: the same answer.
    for (const start of [{}, { port }]) {
      const { main, closed } = serve({ home: where, secret: secret(), ...start });
      expect(await main.answer()).toEqual({ type: "failed", code: "PORT_TAKEN", port });
      let ended = false;
      void closed.catch(() => (ended = true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(ended).toBe(false);
      main.emit("message", { data: { type: "stop" } });
      await expect(closed).rejects.toMatchObject({ code: "PORT_TAKEN", port });
      expect(main.sent).toHaveLength(1);
    }
  });

  it("#9301: sends why it couldn't start for any other reason, and ends on the main process's stop", async () => {
    const where = home();
    const first = serve({ home: where, secret: secret() });
    await first.main.ready();
    const { main, closed } = serve({ home: where, secret: secret() }, () => ({ homeWaitMs: 0 }));
    const message = `Another engine is running in ${where}.`;
    // An end with nothing sent fails here at once.
    expect(await Promise.race([main.answer(), closed])).toEqual({
      type: "failed",
      code: "ERROR",
      message,
      reason: "Another Clawtrate is still using them.",
    });
    main.emit("message", { data: { type: "stop" } });
    await expect(closed).rejects.toThrow(SentError);
    first.main.emit("close");
    await first.closed;
  });

  it.skipIf(process.platform === "win32")(
    "#9571: names the folder it isn't allowed to change, and its own file it isn't allowed to open",
    async () => {
      const where = home();
      const above = dirname(where);
      onTestFinished(() => chmodSync(above, 0o700));
      chmodSync(above, 0o500);
      const folder = serve({ home: where, secret: secret() });
      expect(await folder.main.answer()).toMatchObject({
        code: "ERROR",
        reason: `Clawtrate isn't allowed to open or change ${where}.`,
      });
      folder.main.emit("message", { data: { type: "stop" } });
      await expect(folder.closed).rejects.toThrow(SentError);

      chmodSync(above, 0o700);
      mkdirSync(where);
      writeFileSync(join(where, HOME_LOCK), "", { mode: 0o000 });
      const file = serve({ home: where, secret: secret() });
      expect(await file.main.answer()).toMatchObject({
        code: "ERROR",
        reason: `Clawtrate isn't allowed to open or change a file in ${where}.`,
      });
      file.main.emit("message", { data: { type: "stop" } });
      await expect(file.closed).rejects.toThrow(SentError);
    },
  );

  it("#9571: says that its record is damaged, and leaves the file as it is", async () => {
    const where = home();
    mkdirSync(where);
    const record = join(where, "record.sqlite");
    const broken = "no database ".repeat(1000);
    writeFileSync(record, broken);
    const { main, closed } = serve({ home: where, secret: secret() });
    expect(await main.answer()).toEqual({
      type: "failed",
      code: "ERROR",
      message: expect.any(String),
      damaged: true,
    });
    main.emit("message", { data: { type: "stop" } });
    await expect(closed).rejects.toThrow(SentError);
    expect(readFileSync(record, "utf8")).toBe(broken);
  });

  it("#9571: gives no reason for a failure it has no words for", async () => {
    const where = home();
    writeFileSync(where, "");
    const { main, closed } = serve({ home: where, secret: secret() });
    expect(await main.answer()).toEqual({
      type: "failed",
      code: "ERROR",
      message: `${where} is not a folder.`,
    });
    main.emit("message", { data: { type: "stop" } });
    await expect(closed).rejects.toThrow(SentError);
  });

  it("#9305: ends at once on a stop while it waits for another engine to let go of the home", async () => {
    const where = home();
    const first = serve({ home: where, secret: secret() });
    await first.main.ready();
    // Its clock never moves, so only the stop can end the wait.
    const { main, closed } = serve({ home: where, secret: secret() }, () => ({
      clock: handClock(),
    }));
    const wait = new Promise((resolve) => setTimeout(resolve, 100, "waiting"));
    expect(await Promise.race([main.answer(), closed, wait])).toBe("waiting");
    main.emit("message", { data: { type: "stop" } });
    await expect(closed).rejects.toThrow("The engine was stopped before it opened.");
    expect(main.sent).toEqual([]);
    first.main.emit("close");
    await first.closed;
  });

  it("gives the engine the tunnel starter it is given", async () => {
    const run = vi.fn(async () => ({ found: false }) as const);
    const owner = secret();
    const { main, closed } = serve({ home: home(), secret: owner }, () => ({
      tunnel: { platform: "darwin", run },
    }));
    const { port } = await main.ready();
    // A client that follows the shell has the engine look at the tunnel program: the fake's.
    await clientOn(port, owner);
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    main.emit("close");
    await closed;
  });

  it("#4249: offers a build's early Google client only when the engine's own home asks for it", async () => {
    const where = home();
    for (const groups of [[], ["calendar"]]) {
      const owner = secret();
      const { main, closed } = serve({ home: where, secret: owner }, (_reaches, _env, at) =>
        googleFrom(EARLY_BUILD, at),
      );
      const peer = await connect((await main.ready()).port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: owner });
      expect((await peer.next()).google).toEqual({ groups, disconnect: true });
      main.emit("close");
      await closed;
      writeFileSync(join(where, EARLY_GOOGLE_FILE), "");
    }
  });

  it("refuses a start without its home, its secret or the main process's port", async () => {
    for (const [data, ports] of [
      [{ secret: secret() }, [new FakeMainPort()]],
      [{ home: home() }, [new FakeMainPort()]],
      [{ home: home(), secret: secret() }, []],
    ] as const) {
      const parent = new EventEmitter();
      const closed = serveEngine(parent as unknown as ParentPort, agents, () => ({}));
      parent.emit("message", { data, ports });
      await expect(closed).rejects.toThrow("The engine was started without its start.");
    }
  });
});

describe("#7237: the environment of the engine's programs", () => {
  it("#7237: it is waited for with the engine's home, and the start is told once the engine is up", async () => {
    const parent = new EventEmitter();
    const main = new FakeMainPort();
    const at = home();
    const asked: string[] = [];
    let up = 0;
    const given = Promise.withResolvers<Record<string, string>>();
    const closed = serveEngine(
      parent as unknown as ParentPort,
      agents,
      (where) => (asked.push(where), given.promise),
      () => ({}),
      () => (up += 1),
    );
    parent.emit("message", { data: { home: at, secret: secret() }, ports: [main] });
    expect(asked).toEqual([at]);
    expect(existsSync(at)).toBe(false);
    given.resolve({});
    await main.ready();
    expect(up).toBe(1);
    main.emit("close");
    await closed;
  });

  it("#7237: a correction is made in the one object the engine holds", () => {
    const env = { PATH: "/a", JAVA_HOME: "/gone" };
    correct(env, { PATH: "/b:/a", HOME: "/home" });
    expect(env).toEqual({ PATH: "/b:/a", HOME: "/home" });
  });
});

/** `node:fs` as a module object: a function set on it reaches the engine's own imports. */
const fs = createRequire(import.meta.url)("node:fs") as typeof NodeFs;

/**
 * While `codes` names a path, the system refuses to remove it with that code, in words that name
 * the path, as the system's do. Windows' `unlink` says `EBUSY` for a file another program holds
 * open and `ENOENT` for one gone. Taking a path out of `codes` lets it go.
 */
function refuseRemoving(codes: Record<string, string>): void {
  const { rmSync, unlinkSync } = fs;
  const refusing =
    <T extends (at: NodeFs.PathLike, ...rest: never[]) => void>(name: string, real: T) =>
    (at: NodeFs.PathLike, ...rest: never[]): void => {
      const path = String(at);
      const code = Object.hasOwn(codes, path) ? codes[path] : undefined;
      if (code === undefined) return real(at, ...rest);
      const words = `${code}: refused, ${name} '${path}'`;
      throw Object.assign(new Error(words), { code, syscall: name, path });
    };
  fs.rmSync = refusing("rm", rmSync) as typeof rmSync;
  fs.unlinkSync = refusing("unlink", unlinkSync) as typeof unlinkSync;
  syncBuiltinESMExports();
  onTestFinished(() => {
    fs.rmSync = rmSync;
    fs.unlinkSync = unlinkSync;
    syncBuiltinESMExports();
  });
}

/** Each line the process says on its console until the test ends, with the method that said it. */
function consoleLines(): string[] {
  const said: string[] = [];
  for (const method of ["error", "warn", "log", "info", "debug"] as const) {
    const spy = vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      said.push(`${method}: ${args.map(String).join(" ")}`);
    });
    onTestFinished(() => spy.mockRestore());
  }
  return said;
}

/** A home an engine has started in once, its path marked as a person's folder names can be. */
async function startedHome(): Promise<string> {
  const where = join(tempDir("engine-utility-"), "home of 7f3a canary");
  const once = serve({ home: where, secret: secret() });
  await once.main.ready();
  once.main.emit("close");
  await once.closed;
  return where;
}

/** A stored file no task holds in `where`, as a task deleted before a restart leaves it. */
function stored(where: string, word: string): string {
  const bytes = `made-up ${word}\n`;
  const path = join(where, "files", createHash("sha256").update(bytes).digest("hex"));
  mkdirSync(join(where, "files"), { recursive: true });
  writeFileSync(path, bytes);
  return path;
}

const NOT_REMOVED: EngineFileNotRemoved = { type: "file-not-removed" };

describe("a stored file a sweep can't remove", () => {
  it("is sent to the main process as its type alone, once each sweep and before it listens, until it goes", async () => {
    // The app's engine tells the main process, and nothing on its own standard error. The system's
    // words for each refusal name the path, which carries a mark.
    const where = await startedHome();
    const [refused, alsoRefused, busy, gone, free] = ["one", "two", "busy", "gone", "free"].map(
      (word) => stored(where, word),
    ) as [string, string, string, string, string];
    const windows = process.platform === "win32";
    // On Windows, a file another program holds open and one gone are no failure.
    const codes: Record<string, string> = windows
      ? { [refused]: "EPERM", [alsoRefused]: "EACCES", [busy]: "EBUSY", [gone]: "ENOENT" }
      : { [refused]: "EACCES", [alsoRefused]: "EPERM" };
    refuseRemoving(codes);
    const said = consoleLines();
    /** What one start, stopped once it listens, sent the main process. */
    const start = async (): Promise<Sent[]> => {
      const { main, closed } = serve({ home: where, secret: secret() });
      await main.ready();
      main.emit("message", { data: { type: "stop" } });
      await closed;
      return main.sent;
    };
    const ready = {
      type: "ready",
      port: expect.any(Number),
      engineId: expect.any(String),
      schema: SCHEMA_VERSION,
    };

    // Each start sweeps once, before it listens: one message for both refusals, and the sweep goes
    // on past them.
    const first = await start();
    expect(first).toEqual([NOT_REMOVED, ready]);
    expect([refused, alsoRefused, free].map(existsSync)).toEqual([true, true, false]);
    const second = await start();
    expect(second).toEqual([NOT_REMOVED, ready]);
    for (const message of [...first, ...second]) {
      for (const word of [where, "canary", "refused", "EPERM", "EACCES", "EBUSY", "ENOENT"])
        expect(JSON.stringify(message)).not.toContain(word);
    }
    if (windows) {
      // The refusals end; the file held open stays, untold.
      delete codes[refused];
      delete codes[alsoRefused];
      expect(await start()).toEqual([ready]);
      expect([refused, alsoRefused, busy].map(existsSync)).toEqual([false, false, true]);
    }
    // Once the system lets every one go, the next start's sweep removes them and says nothing.
    for (const path of Object.keys(codes)) delete codes[path];
    expect(await start()).toEqual([ready]);
    expect(readdirSync(join(where, "files"))).toEqual([]);
    expect(said).toEqual([]);
  }, 60_000);

  it("sends no other line of the engine's log, and a port that throws leaves the engine up", async () => {
    const sent: Sent[] = [];
    const log = fileNotRemovedTo({ postMessage: (message) => void sent.push(message) });
    for (const line of [
      "home of 7f3a canary",
      `${FILE_NOT_REMOVED_LINE} home of 7f3a canary`,
      `[engine] ${FILE_NOT_REMOVED_LINE}`,
      FILE_NOT_REMOVED_LINE.toUpperCase(),
      PUSH_FAILED_LINE,
      "",
    ])
      log(line);
    expect(sent).toEqual([]);
    log(FILE_NOT_REMOVED_LINE);
    expect(sent).toEqual([NOT_REMOVED]);

    // A port that throws as it is told, as a closed one may: the engine still starts, and its sweep
    // goes on past the refusal.
    class ThrowingPort extends FakeMainPort {
      override postMessage(message: Sent) {
        if (message.type === "file-not-removed") throw new Error("closed: home of 7f3a canary");
        super.postMessage(message);
      }
    }
    const where = await startedHome();
    const [refused, free] = [stored(where, "one"), stored(where, "free")];
    refuseRemoving({ [refused]: "EPERM" });
    const said = consoleLines();
    const { main, closed } = serve(
      { home: where, secret: secret() },
      () => ({}),
      new ThrowingPort(),
    );
    await main.ready();
    expect([refused, free].map(existsSync)).toEqual([true, false]);
    main.emit("close");
    await closed;
    expect(main.sent).toEqual([
      {
        type: "ready",
        port: expect.any(Number),
        engineId: expect.any(String),
        schema: SCHEMA_VERSION,
      },
    ]);
    expect(said).toEqual([]);
  }, 60_000);
});

/** A clock that moves only when told, for an engine's closed stretch. */
function handClock() {
  let time = 0;
  const timers = new Set<{ at: number; fn: () => void }>();
  return {
    now: () => time,
    after(ms: number, fn: () => void) {
      const timer = { at: time + ms, fn };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
    advance(ms: number) {
      time += ms;
      for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
        if (timer.at > time) continue;
        timers.delete(timer);
        timer.fn();
      }
    },
  };
}

/** Each table's columns and each index of the record at `path`. */
function shapeOf(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const names = (type: string) =>
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = ? ORDER BY name")
        .all(type)
        .map((row) => String(row.name));
    return {
      tables: Object.fromEntries(
        names("table").map((table) => [
          table,
          db
            .prepare(`PRAGMA table_info("${table}")`)
            .all()
            .map((column) => `${column.name} ${column.type}`),
        ]),
      ),
      indexes: names("index"),
    };
  } finally {
    db.close();
  }
}

/**
 * `where`'s record as the release before the last migration left it: the next start migrates it.
 * It is held to that: a copy migrated by the last migration alone has exactly a new record's shape.
 */
function fromBefore(where: string): void {
  const record = join(where, "record.sqlite");
  const db = new DatabaseSync(record);
  db.exec(`${BEFORE_LAST_MIGRATION} UPDATE meta SET value = '${SCHEMA_VERSION - 1}' WHERE key = 'schema_version';
    UPDATE meta SET value = '${SCHEMA_VERSION - 1}' WHERE key = 'opened_for_schema';`);
  db.close();
  const dir = tempDir("engine-utility-shape-");
  const copy = join(dir, "before.sqlite");
  copyFileSync(record, copy);
  openDatabase(copy).close();
  const fresh = join(dir, "new.sqlite");
  openDatabase(fresh).close();
  expect(shapeOf(copy)).toEqual(shapeOf(fresh));
}

/** Moves `clock` a second at a time until `main` is answered; how far it moved. */
async function movedUntilAnswered(main: FakeMainPort, clock: ReturnType<typeof handClock>) {
  let moved = 0;
  for (;;) {
    if (main.sent.some((message) => message.type !== "file-not-removed")) return moved;
    if (moved > 120_000) throw new Error("Never answered.");
    clock.advance(1000);
    moved += 1000;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("the app's own engine after an app update that changes its record", () => {
  it("says it listens only once it has stayed closed five seconds on its clock, then lets the app in", async () => {
    const where = home();
    const first = serve({ home: where, secret: secret() });
    await first.main.ready();
    first.main.emit("close");
    await first.closed;
    fromBefore(where);
    const clock = handClock();
    const key = secret();
    const { main, closed } = serve({ home: where, secret: key }, () => ({ clock }));
    expect(await movedUntilAnswered(main, clock)).toBeGreaterThanOrEqual(CLOSED_MS);
    const { port } = await main.ready();
    const client = await clientOn(port, key);
    expect(client.state.connection.status).toBe("connected");
    main.emit("close");
    await closed;
  });

  it("#5640: sends that the record couldn't be put back when its copy is gone, and opens at the next start", async () => {
    const where = home();
    const first = serve({ home: where, secret: secret() });
    await first.main.ready();
    first.main.emit("close");
    await first.closed;
    fromBefore(where);
    // Its starts killed while closed, the copy removed by both its names since.
    for (let now = 1; now <= 3; now += 1) {
      const opened = openForStart(where, { version: ENGINE_VERSION, now });
      opened.db.close();
      opened.lock.release();
    }
    const { copy, copyLink } = readAttempt(where)!;
    for (const name of [copy, copyLink!]) rmSync(join(where, name));
    const held = serve({ home: where, secret: secret() }, () => ({ clock: handClock() }));
    expect(await held.main.answer()).toEqual({
      type: "failed",
      code: "HELD",
      why: "failing",
      failures: 3,
      copyGone: true,
    });
    held.main.emit("message", { data: { type: "stop" } });
    await expect(held.closed).rejects.toMatchObject({ code: "ENGINE_HELD", copyGone: true });
    const clock = handClock();
    const again = serve({ home: where, secret: secret() }, () => ({ clock }));
    expect(await movedUntilAnswered(again.main, clock)).toBeGreaterThanOrEqual(CLOSED_MS);
    await again.main.ready();
    again.main.emit("close");
    await again.closed;
  });

  it("#7167: a newer record already opened stays intact and only the reason reaches the app", async () => {
    const where = home();
    mkdirSync(where);
    const record = join(where, "record.sqlite");
    const db = openDatabase(record);
    db.exec(`UPDATE meta SET value = '${SCHEMA_VERSION + 1}' WHERE key = 'schema_version';
      INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence)
        VALUES ('task', 'bot', 'A question', 'open', 1, 1, 1);
      INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
        VALUES ('message', 'task', 'user', 'Keep this message', 'sent', 1, 1);`);
    const snapshot = (record: DatabaseSync) =>
      ["meta", "tasks", "messages"].map((table) =>
        record.prepare(`SELECT * FROM ${table} ORDER BY 1`).all(),
      );
    markOpened(db, SCHEMA_VERSION + 1);
    const before = snapshot(db);
    db.close();
    const { main, closed } = serve({ home: where, secret: secret() });
    const answer = await Promise.race([main.answer(), closed.catch(() => "closed")]);
    main.emit("message", { data: { type: "stop" } });
    await expect(closed).rejects.toMatchObject({ name: "RecordTooNewError" });
    const after = new DatabaseSync(record, { readOnly: true });
    try {
      expect(openedFor(after)).toBe(SCHEMA_VERSION + 1);
      expect(snapshot(after)).toEqual(before);
    } finally {
      after.close();
    }
    expect(answer).toEqual({ type: "failed", code: "HELD", why: "too-new" });
  });

  it("#5907: sends both that there was no room and that the copy is gone", async () => {
    const where = home();
    const first = serve({ home: where, secret: secret() });
    await first.main.ready();
    first.main.emit("close");
    await first.closed;
    fromBefore(where);
    for (let now = 1; now <= 3; now += 1) {
      const opened = openForStart(where, { version: ENGINE_VERSION, now });
      opened.db.close();
      opened.lock.release();
    }
    // The last had no room to put the record back, and its copy was removed since.
    const attempt = readAttempt(where)!;
    writeAttempt(where, { ...attempt, reason: NO_SPACE_LINE });
    for (const name of [attempt.copy, attempt.copyLink!]) rmSync(join(where, name));
    const held = serve({ home: where, secret: secret() }, () => ({ clock: handClock() }));
    expect(await held.main.answer()).toEqual({
      type: "failed",
      code: "HELD",
      why: "failing",
      failures: 3,
      reason: "Not enough space to update your chats",
      copyGone: true,
    });
    held.main.emit("message", { data: { type: "stop" } });
    await expect(held.closed).rejects.toMatchObject({ code: "ENGINE_HELD", copyGone: true });
  });

  it("#5907: sends that there is no room, by its code alone, at each start until there is, then opens", async () => {
    const where = home();
    const first = serve({ home: where, secret: secret() });
    await first.main.ready();
    first.main.emit("close");
    await first.closed;
    fromBefore(where);
    const free = noRoomToMigrate();
    // Three that fail, and the one that holds after them.
    for (const code of ["NO_SPACE", "NO_SPACE", "NO_SPACE", "ENGINE_HELD"]) {
      const { main, closed } = serve({ home: where, secret: secret() }, () => ({
        clock: handClock(),
      }));
      expect(await main.answer()).toEqual({ type: "failed", code: "HELD", why: "no-space" });
      main.emit("message", { data: { type: "stop" } });
      await expect(closed).rejects.toMatchObject({ code });
    }
    free();
    const clock = handClock();
    const again = serve({ home: where, secret: secret() }, () => ({ clock }));
    expect(await movedUntilAnswered(again.main, clock)).toBeGreaterThanOrEqual(CLOSED_MS);
    await again.main.ready();
    again.main.emit("close");
    await again.closed;
  });

  it("#8836: sends that the disk is full at a start with no update, the first or a later one, and opens at the next with room", async () => {
    const where = home();
    let engineId: string | undefined;
    for (const start of ["the first", "a later one"]) {
      const free = noRoomAt(FIRST_WRITE);
      for (let press = 1; press <= 2; press += 1) {
        const full = serve({ home: where, secret: secret() });
        // An end with nothing sent fails here at once.
        expect(await Promise.race([full.main.answer(), full.closed]), start).toEqual({
          ...{ type: "failed", code: "HELD", why: "blocked", failures: 0 },
          ...{ reason: "The disk is full.", record: true, diskFull: true },
        });
        full.main.emit("message", { data: { type: "stop" } });
        await expect(full.closed).rejects.toMatchObject({ code: "ENGINE_HELD", why: "blocked" });
      }
      free();
      const again = serve({ home: where, secret: secret() });
      const ready = await again.main.ready();
      expect(ready.engineId).toBe((engineId ??= ready.engineId));
      again.main.emit("close");
      await again.closed;
    }
  });

  it("#5672: sends which file keeps it closed, and opens at the next start once it is let go", async () => {
    const where = home();
    const first = serve({ home: where, secret: secret() });
    await first.main.ready();
    first.main.emit("close");
    await first.closed;
    fromBefore(where);
    const note = join(where, ATTEMPT_FILE);
    const { readFileSync } = fs;
    const free = () => {
      fs.readFileSync = readFileSync;
      syncBuiltinESMExports();
    };
    onTestFinished(free);
    fs.readFileSync = ((...args: Parameters<typeof readFileSync>) => {
      if (args[0] !== note) return readFileSync(...args);
      throw Object.assign(new Error("held"), { code: "EBUSY", syscall: "open", path: note });
    }) as typeof readFileSync;
    syncBuiltinESMExports();
    const held = serve({ home: where, secret: secret() });
    // An end with nothing sent fails here at once.
    expect(await Promise.race([held.main.answer(), held.closed])).toMatchObject({
      code: "HELD",
      why: "blocked",
      reason: `Another program is using ${note}.`,
    });
    held.main.emit("message", { data: { type: "stop" } });
    await expect(held.closed).rejects.toMatchObject({ code: "ENGINE_HELD", why: "blocked" });
    free();
    const clock = handClock();
    const again = serve({ home: where, secret: secret() }, () => ({ clock }));
    expect(await movedUntilAnswered(again.main, clock)).toBeGreaterThanOrEqual(CLOSED_MS);
    await again.main.ready();
    again.main.emit("close");
    await again.closed;
  });

  it("#8820: sends that another program has the record, with no update under way, and opens the same record once it lets go", async () => {
    const where = home();
    const first = serve({ home: where, secret: secret() });
    const { engineId } = await first.main.ready();
    first.main.emit("close");
    await first.closed;
    const record = join(where, "record.sqlite");
    const other = new DatabaseSync(record);
    onTestFinished(() => void (other.isOpen && other.close()));
    other.exec("BEGIN EXCLUSIVE");
    for (let press = 1; press <= 2; press += 1) {
      const held = serve({ home: where, secret: secret() });
      // An end with nothing sent fails here at once.
      expect(await Promise.race([held.main.answer(), held.closed])).toEqual({
        ...{ type: "failed", code: "HELD", why: "blocked", failures: 0 },
        ...{ reason: `Another program is using ${record}.`, record: true },
      });
      held.main.emit("message", { data: { type: "stop" } });
      await expect(held.closed).rejects.toMatchObject({ code: "ENGINE_HELD", why: "blocked" });
    }
    other.exec("ROLLBACK");
    other.close();
    const again = serve({ home: where, secret: secret() });
    expect((await again.main.ready()).engineId).toBe(engineId);
    again.main.emit("close");
    await again.closed;
  });

  it("ends held by its code when its start keeps failing, never says it listens, and tries again at the next start", async () => {
    const { where, port, free } = await homeWithHeldPort();
    fromBefore(where);
    for (let failure = 1; failure <= 3; failure += 1) {
      const { main, closed } = serve({ home: where, secret: secret() }, () => ({
        clock: handClock(),
      }));
      expect(await main.answer()).toEqual({ type: "failed", code: "PORT_TAKEN", port });
      main.emit("message", { data: { type: "stop" } });
      await expect(closed).rejects.toMatchObject({ code: "PORT_TAKEN" });
    }
    const held = serve({ home: where, secret: secret() }, () => ({ clock: handClock() }));
    // Its fields alone: how many starts failed, and the last one's reason.
    expect(await held.main.answer()).toEqual({
      type: "failed",
      code: "HELD",
      why: "failing",
      failures: 3,
      reason: `Port ${port} is in use by another program; the engine keeps its port for its devices.`,
    });
    expect(held.main.sent).toHaveLength(1);
    held.main.emit("message", { data: { type: "stop" } });
    await expect(held.closed).rejects.toMatchObject({ code: "ENGINE_HELD", why: "failing" });
    await free();
    // The cause gone, the app's Try again starts it again: it tries again, and opens.
    const clock = handClock();
    const again = serve({ home: where, secret: secret() }, () => ({ clock }));
    expect(await movedUntilAnswered(again.main, clock)).toBeGreaterThanOrEqual(CLOSED_MS);
    expect((await again.main.ready()).port).toBe(port);
    again.main.emit("close");
    await again.closed;
  });
});

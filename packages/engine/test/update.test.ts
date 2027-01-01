// `update` with a made-up release only: a key pair made here, a feed signed with it, packages built
// here around a stand-in `node` (a shell script that answers `--version --json`), all handed in
// through a fetch stand-in. Nothing is fetched from anywhere; the service's programs and
// `codesign` are stand-ins; only `tar` is the system's own.
import { execFileSync, spawn } from "node:child_process";
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";
import { once } from "node:events";
import fs, {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Writable } from "node:stream";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { serveProgramRoot } from "../src/bin.ts";
import { mayRunWork } from "../src/activation.ts";
import { NoEngineError, type ControlAnswer } from "../src/control.ts";
import { Refusal, refusalJson, refusalOf } from "../src/refusal.ts";
import { openDatabase, SCHEMA_VERSION } from "../src/schema.ts";
import {
  ATTEMPT_FILE,
  BACK_FILE,
  backFromNewer,
  clearAttempt,
  HOME_LOCK,
  markOpened,
  NewerVersionError,
  openedFor,
  openForStart,
  readAttempt,
  readBack,
  readSwitch,
  retireAtCommit,
  retireSwitch,
  takeHomeLock,
  writeBack,
  writeSwitch,
  type HomeLock,
  type Opened,
} from "../src/record-switch.ts";
import {
  runBounded,
  runService,
  SERVICE_COMMAND_MS,
  SYSTEMD_UNIT,
  type ServiceOptions,
  type ServiceRun,
  type ServiceStarter,
} from "../src/service.ts";
import {
  MAX_PACKAGE_BYTES,
  unpackedMatches,
  type TarEntry,
  readableDate,
  processStartedAt,
  runUpdate,
  swapLink,
  switchSeam,
  teamRequirement,
  UPDATE_FEED,
  UPDATE_LOCK,
  UPDATE_WAITS,
  type UpdateFetch,
  type UpdateOptions,
  type UpdateRun,
} from "../src/update.ts";
import { LAST_UPDATE_FILE, readLastUpdate } from "../src/last-update.ts";
import { outcomeOf } from "../src/update-calls.ts";
import { lastUpdateOf } from "../src/update-status.ts";
import { UPDATE_KEYS } from "../src/update-keys.ts";
import { openRecord } from "../src/record.ts";
import {
  copyName,
  KEPT_MS,
  keptUntil,
  roomFor,
  restoreSeam,
  SWITCH_FILE,
  WRITTEN_FILE,
} from "../src/record-copy.ts";
import { BEFORE_LAST_MIGRATION, createTask, othersKept, sendMessage, taskIdOf } from "./helpers.ts";

const FEED = "https://feed.example/engine/feed.json";
/** The feed and its signature in one file, asked for first; a server without it answers 404. */
const SIGNED = "https://feed.example/engine/feed.signed";
const PACKAGE = "https://files.example/engine/package.tar.gz";
const SYSTEM = "linux-x64";
/** The team the stand-in `codesign` says signed every Node program. */
const SIGNED_BY = "ZYXWV98765";

const keyPair = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { pem: publicKey.export({ type: "spki", format: "pem" }).toString(), privateKey };
};
const KEY = keyPair();
const OTHER = keyPair();
const SPARE = keyPair();

const signature = (bytes: Buffer, key: KeyObject = KEY.privateKey): Buffer =>
  Buffer.from(`${sign(null, bytes, key).toString("base64")}\n`);

/**
 * A stand-in Node program: it answers `--version --json` with `version` and the record schema it
 * reads, or with nothing.
 */
const standInNode = (version: string | null, schema = 1): string =>
  version === null
    ? "#!/bin/sh\nexec sleep 30\n"
    : `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify({ version, protocol: 1, schema, team: null })}'\n`;

interface Item {
  name: string;
  type?: "0" | "5" | "2" | "x" | "L";
  body?: string;
  link?: string;
  mode?: number;
  /** The 8 bytes of magic and version: POSIX ustar's unless given. */
  magic?: string;
  prefix?: string;
}

const GNU = "ustar  \0";

/** A gzipped ustar archive of `items`, written here byte by byte. */
function tarOf(items: readonly Item[]): Buffer {
  const blocks: Buffer[] = [];
  for (const item of items) {
    const body = Buffer.from(item.body ?? "");
    const header = Buffer.alloc(512);
    const number = (value: number, at: number, width: number) =>
      header.write(`${value.toString(8).padStart(width - 1, "0")}\0`, at, "latin1");
    header.write(item.name, 0, 100, "utf8");
    number(item.mode ?? (item.type === "5" ? 0o755 : 0o644), 100, 8);
    number(0, 108, 8);
    number(0, 116, 8);
    number(body.length, 124, 12);
    number(0, 136, 12);
    header.write("        ", 148, "latin1");
    header.write(item.type ?? "0", 156, "latin1");
    header.write(item.link ?? "", 157, 100, "utf8");
    header.write(item.magic ?? "ustar\0" + "00", 257, "latin1");
    header.write(item.prefix ?? "", 345, 155, "utf8");
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

/** One pax record, its length counting itself. */
const paxRecord = (key: string, value: string): string => {
  const rest = ` ${key}=${value}\n`;
  let length = rest.length + 1;
  while (`${length}${rest}`.length !== length) length += 1;
  return `${length}${rest}`;
};

const topOf = (version: string, system = SYSTEM) => `clawtrate-engine-${version}-${system}`;

/** A package's entries: what a release holds, the stand-in Node answering `answers`. */
function packageItems(
  version: string,
  answers: string | null = version,
  system = SYSTEM,
  schema = 1,
) {
  const top = topOf(version, system);
  return [
    { name: `${top}/`, type: "5" },
    { name: `${top}/bin/`, type: "5" },
    {
      name: `${top}/bin/clawtrate-engine`,
      body: '#!/bin/sh\nexec "$(dirname "$0")/../lib/node" "$(dirname "$0")/../lib/engine.mjs" "$@"\n',
      mode: 0o755,
    },
    { name: `${top}/lib/`, type: "5" },
    { name: `${top}/lib/node`, body: standInNode(answers, schema), mode: 0o755 },
    { name: `${top}/lib/engine.mjs`, body: "// a stand-in engine\n" },
    { name: `${top}/manifest.json`, body: JSON.stringify({ version }) },
    { name: `${top}/LICENSES/`, type: "5" },
  ] satisfies Item[];
}

const packages = new Map<string, Buffer>();

/** A release package made by the system's own `tar`, as a publisher's would be. */
function systemPackage(version: string, system = SYSTEM, schema = 1): Buffer {
  const top = topOf(version, system);
  const key = `${top}/${schema}`;
  const saved = packages.get(key);
  if (saved) return Buffer.from(saved);

  const work = tempDir("update-package-");
  for (const item of packageItems(version, version, system, schema)) {
    const path = join(work, item.name);
    if (item.type === "5") mkdirSync(path, { recursive: true });
    else {
      writeFileSync(path, item.body ?? "");
      chmodSync(path, item.mode ?? 0o644);
    }
  }
  // A name past 100 characters: the archive carries it in a long-name header of its kind.
  writeFileSync(
    join(work, top, "LICENSES", `${"a-licence-with-a-long-name-".repeat(5)}.txt`),
    "MIT",
  );
  const out = join(work, "package.tar.gz");
  execFileSync("tar", ["-czf", out, "-C", work, top], {
    env: { PATH: "/usr/bin:/bin", COPYFILE_DISABLE: "1" },
  });
  const archive = readFileSync(out);
  packages.set(key, archive);
  return Buffer.from(archive);
}

interface FeedChange {
  version?: string;
  format?: unknown;
  file?: Record<string, unknown>;
  files?: unknown;
}

/** A feed for `archive`, as JSON bytes with no line break inside. */
function feedFor(archive: Buffer, change: FeedChange = {}): Buffer {
  const file = {
    url: PACKAGE,
    size: archive.length,
    sha256: createHash("sha256").update(archive).digest("hex"),
    ...change.file,
  };
  return Buffer.from(
    JSON.stringify({
      format: change.format ?? 1,
      version: change.version ?? "2.0.0",
      releaseDate: "2026-12-01T00:00:00Z",
      files: change.files ?? { [SYSTEM]: file, "darwin-arm64": file },
    }),
  );
}

/** A packaged layout at `<root>/<version>` for each version, `current` at the first. */
function layout(versions: readonly string[]) {
  const root = join(realpathSync(tempDir("update-")), "program");
  for (const version of versions) {
    mkdirSync(join(root, version, "lib"), { recursive: true });
    mkdirSync(join(root, version, "bin"));
    writeFileSync(join(root, version, "lib", "node"), standInNode(version, SCHEMA_VERSION), {
      mode: 0o755,
    });
    writeFileSync(join(root, version, "lib", "engine.mjs"), "");
  }
  symlinkSync(versions[0]!, join(root, "current"));
  return root;
}

/** What is directly in `folder`, but for what an update leaves about itself (#5167). */
const names = (folder: string): string[] =>
  readdirSync(folder)
    .filter((name) => name !== LAST_UPDATE_FILE)
    .sort();

/** Every path under `root`, with a link's target, so a change anywhere shows. */
function tree(root: string, under = ""): string[] {
  return names(join(root, under)).flatMap((name) => {
    const path = join(under, name);
    const found = lstatSync(join(root, path));
    if (found.isSymbolicLink()) return [`${path} -> ${readlinkSync(join(root, path))}`];
    if (found.isDirectory()) return [`${path}/`, ...tree(root, path)];
    return [`${path} ${readFileSync(join(root, path), "utf8").length}`];
  });
}

type Body = Buffer | string | (() => Response | Promise<Response>);

interface Stand {
  root: string;
  unitFolder: string;
  home: string;
  /** What each address answers; a missing one is a 404. */
  bodies: Map<string, Body>;
  fetched: string[];
  ran: { command: string[]; env: Readonly<Record<string, string>> }[];
  /** The service programs asked for, in order. */
  service: string[][];
  /** The version the service's engine answers on; undefined when none answers. */
  engine: string | undefined;
  /** Whether an engine started on a new version comes up. */
  up: (version: string) => boolean;
  /**
   * With a record in the home, the schema each version named reads: an engine started on it opens
   * the record as that version would, and holds it while it runs. The one that reads
   * `SCHEMA_VERSION` opens it with the engine's own `openDatabase`, so it migrates it for real;
   * another refuses a record newer than it reads, as `RecordTooNewError` does.
   */
  reads: Map<string, number>;
  /** The record held by the engine running now, and the home's lock it holds. */
  held: DatabaseSync | undefined;
  lock: HomeLock | undefined;
  /** What the engine on `version` does with its record once open, before it comes up or not. */
  onOpen: (db: DatabaseSync, version: string) => void;
  /** The versions that refused the record as newer than they read, in order. */
  refusedNewer: string[];
  /**
   * Whether the engine says, as engines do since, its start's id and that its start finished; an
   * engine from before says neither.
   */
  marks: boolean;
  /** The engines started so far: each start's id. */
  starts: number;
  /**
   * How many answers the engine on a version gives before it ends and the system starts it again;
   * undefined for one that runs on.
   */
  lives: (version: string) => number | undefined;
  /** The answers the engine running now has given. */
  answered: number;
  /** The time the update sees: it moves only when the update waits. */
  now: number;
  /** The version held closed, and the schema it holds the record at. */
  heldOn: { version: string; schema: number } | undefined;
  /** The version still closed after its migration, not committed. */
  settling: string | undefined;
  /** Whether a version stays closed past what the update waits. */
  slow: (version: string) => boolean;
  /** Whether one still closed commits just as a restart reaches it. */
  commitsLate: boolean;
  /** Whether the run that asked for `command` is killed right after the service manager took it. */
  killedAfter: ((command: readonly string[]) => boolean) | undefined;
  /** Whether the run was killed; resolves `killed` when it is. */
  dead: boolean;
  died: () => void;
  killed: Promise<void>;
  /** Readies the stand for the run after a killed one: its lock is a dead run's, taken over. */
  revive: () => void;
  printed: () => string;
  /** The service's programs: recorded, and a restart starts the engine on `current`. */
  starter: ServiceStarter;
  options: (argv?: readonly string[], change?: Partial<UpdateOptions>) => UpdateOptions;
  /** `update` with `argv`; its refusal's reason, or undefined. */
  update: (
    argv?: readonly string[],
    change?: Partial<UpdateOptions>,
  ) => Promise<string | undefined>;
}

function stand(
  versions: readonly string[] = ["1.0.0"],
  platform: NodeJS.Platform = "linux",
): Stand {
  const root = layout(versions);
  const chunks: string[] = [];
  const s: Stand = {
    root,
    unitFolder: join(root, "..", "units"),
    home: join(root, "..", "engine home"),
    bodies: new Map(),
    fetched: [],
    ran: [],
    service: [],
    engine: versions[0],
    up: () => true,
    reads: new Map(),
    held: undefined,
    lock: undefined,
    onOpen: () => {},
    refusedNewer: [],
    marks: false,
    starts: 0,
    lives: () => undefined,
    answered: 0,
    now: 0,
    heldOn: undefined,
    settling: undefined,
    slow: () => false,
    commitsLate: false,
    killedAfter: undefined,
    dead: false,
    died: () => {},
    killed: Promise.resolve(),
    revive: () => {
      s.dead = false;
      s.killedAfter = undefined;
      rmSync(join(root, UPDATE_LOCK), { force: true });
    },
    printed: () => chunks.join(""),
    options: (argv = [], change = {}) => {
      const running = change.version ?? versions[0]!;
      const fetch: UpdateFetch = (url) => {
        s.fetched.push(url);
        const body = s.bodies.get(url);
        if (body === undefined) return Promise.resolve(new Response(null, { status: 404 }));
        return Promise.resolve(typeof body === "function" ? body() : new Response(body));
      };
      const run: UpdateRun = (command, options) => {
        s.ran.push({ command: [...command], env: options.env });
        if (command[0] === "codesign") {
          const signed = command[4] === teamRequirement(SIGNED_BY);
          return Promise.resolve({ code: signed ? 0 : 3, stdout: "", stderr: "" });
        }
        return runBounded(command, options);
      };
      return {
        argv,
        platform,
        arch: platform === "darwin" ? "arm64" : "x64",
        euid: 501,
        node: join(root, running, "lib", "node"),
        entry: join(root, running, "lib", "engine.mjs"),
        version: running,
        schema: s.reads.get(running) ?? SCHEMA_VERSION,
        team: undefined,
        feed: FEED,
        keys: [KEY.pem],
        fetch,
        run,
        service: { unitFolder: s.unitFolder, uid: 501, starter: s.starter },
        ask: (home) => {
          if (s.dead) return new Promise<ControlAnswer>(() => {});
          if (home === s.home && s.engine === undefined && s.heldOn !== undefined) {
            const { version, schema } = s.heldOn;
            return Promise.resolve({
              ok: false,
              reason: "held",
              service: true,
              version,
              schema,
            } as ControlAnswer);
          }
          if (home === s.home && s.engine === undefined && s.settling !== undefined) {
            const version = s.settling;
            return Promise.resolve({ ok: false, reason: "settling", version } as ControlAnswer);
          }
          if (home !== s.home || s.engine === undefined) {
            return Promise.reject(new NoEngineError("no socket"));
          }
          const lives = s.lives(s.engine);
          if (lives !== undefined && s.answered >= lives) {
            // It ended, and the system started it again.
            s.engine = engineOn(s, readlinkSync(join(root, "current")));
            if (s.engine === undefined) return Promise.reject(new NoEngineError("no socket"));
          }
          s.answered += 1;
          const marks = s.marks ? { start: `start-${s.starts}`, running: true } : {};
          return Promise.resolve({ ok: true, version: s.engine, ...marks } as ControlAnswer);
        },
        stdout: new Writable({
          write(chunk: Buffer, _encoding, done) {
            chunks.push(chunk.toString("utf8"));
            done();
          },
        }),
        // `up` and `settle` pass on the stand's clock. The version answer is a real program's,
        // so it keeps the command's own wait, which no busy machine comes near.
        waits: { up: 200, settle: 2000 },
        clock: {
          now: () => s.now,
          sleep: (ms) =>
            s.dead ? new Promise<void>(() => {}) : ((s.now += ms), Promise.resolve()),
        },
        ...change,
      };
    },
    update: (argv, change) =>
      runUpdate(s.options(argv, change)).then(
        () => undefined,
        (error: unknown) => {
          if (!(error instanceof Refusal)) throw error;
          return refusalOf(error);
        },
      ),
    starter: (command) => {
      s.service.push([...command]);
      // A stop ends the engine, and lets go of its record. One still closed that commits just as
      // the stop comes commits first.
      const stops =
        command[1] === "bootout" ||
        command[1] === "kickstart" ||
        command.includes("restart") ||
        (command[1] === "--user" && command[2] === "stop");
      if (stops && s.settling !== undefined && s.commitsLate) commit(s, s.held!, s.settling);
      if (stops) {
        s.held?.close();
        s.held = undefined;
        s.lock?.release();
        s.lock = undefined;
        s.engine = undefined;
        s.heldOn = undefined;
        s.settling = undefined;
      }
      // A restart starts the engine on the version `current` names, if it comes up.
      if (command.includes("restart") || command[1] === "bootstrap" || command[1] === "kickstart") {
        s.engine = engineOn(s, readlinkSync(join(root, "current")));
      }
      // The run that asked is killed: it never hears back, and does nothing more.
      if (s.dead) return new Promise<ServiceRun>(() => {});
      if (s.killedAfter?.(command) === true) {
        s.dead = true;
        s.died();
        return new Promise<ServiceRun>(() => {});
      }
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    },
  };
  s.killed = new Promise<void>((resolve) => (s.died = resolve));
  return s;
}

/**
 * Starts the stand-in engine on `version`: the version it runs, or undefined when it does not come
 * up. With a schema in `s.reads` for it and a record in the home, it opens the record first.
 */
function engineOn(s: Stand, version: string): string | undefined {
  s.held?.close();
  s.held = undefined;
  s.lock?.release();
  s.lock = undefined;
  s.heldOn = undefined;
  s.settling = undefined;
  s.starts += 1;
  s.answered = 0;
  const reads = s.reads.get(version);
  const path = join(s.home, "record.sqlite");
  if (reads === undefined || !existsSync(path)) return s.up(version) ? version : undefined;
  let db: DatabaseSync;
  if (reads < SCHEMA_VERSION) {
    // A version before the last migration, run as one of this build: the record too new for it
    // is put back, or answered by pointing `current` at the version that opened it, as
    // `backFromNewer` decides; otherwise refused.
    try {
      const peek = new DatabaseSync(path, { timeout: 0 });
      peek.exec("PRAGMA locking_mode = EXCLUSIVE");
      const found = Number(
        peek.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value,
      );
      peek.close();
      s.lock = takeHomeLock(s.home);
      if (found > reads)
        backFromNewer(s.home, { version, now: s.now, reads, root: s.root }, s.lock);
      db = new DatabaseSync(path, { timeout: 0 });
      db.exec("PRAGMA locking_mode = EXCLUSIVE");
      // Held from here, as the engine holds it.
      db.exec("BEGIN IMMEDIATE; COMMIT");
      const pending = readSwitch(s.home);
      if (pending?.from === version) retireSwitch(s.home, pending);
    } catch (error) {
      s.lock?.release();
      s.lock = undefined;
      if (error instanceof NewerVersionError) {
        // It ends, and its service starts the version `current` names now.
        return engineOn(s, readlinkSync(join(s.root, "current")));
      }
      s.refusedNewer.push(version);
      return undefined;
    }
  } else {
    // This build's own start decision: copy, migrate, closed until it commits; or held.
    let opened: Opened;
    try {
      opened = openForStart(s.home, { version, now: s.now, root: s.root });
    } catch {
      return undefined;
    }
    s.lock = opened.lock;
    if (opened.mode === "held") {
      s.held = opened.db;
      s.heldOn = { version, schema: opened.schema };
      return undefined;
    }
    db = opened.db;
    s.onOpen(db, version);
    // One that does not come up fails after its migration, before it commits, by a crash it
    // can't catch: its record stays migrated and unmarked.
    if (!s.up(version)) {
      db.close();
      s.lock?.release();
      s.lock = undefined;
      return undefined;
    }
    if (opened.mode === "closed") {
      if (s.slow(version)) {
        // Still closed when the update looks: it commits only when it is restarted.
        s.held = db;
        s.settling = version;
        return undefined;
      }
      commit(s, db, version);
    }
    s.held = db;
    return version;
  }
  s.onOpen(db, version);
  if (!s.up(version)) {
    db.close();
    s.lock?.release();
    s.lock = undefined;
    return undefined;
  }
  s.held = db;
  return version;
}

/** Stops the engine running now, and lets go of its record and home. */
function stopEngine(s: Stand): void {
  s.held?.close();
  s.held = undefined;
  s.lock?.release();
  s.lock = undefined;
  s.engine = undefined;
}

/** What an engine of this build does at the end of its closed stretch. */
function commit(s: Stand, db: DatabaseSync, version: string): void {
  markOpened(db, SCHEMA_VERSION);
  clearAttempt(s.home);
  retireAtCommit(s.home, version, s.root);
}

/** `service install`, as a person runs it from the version that `change` names. */
const serviceInstall = (
  s: Stand,
  change: Pick<ServiceOptions, "node" | "entry" | "version"> & Partial<ServiceOptions>,
) =>
  runService({
    argv: ["install", "--home", s.home],
    platform: "linux",
    personHome: join(s.root, ".."),
    path: "/usr/bin:/bin",
    env: {},
    unitFolder: s.unitFolder,
    uid: 501,
    euid: 501,
    user: "person",
    // Set up as a person would have; the watch after starting it is service.test.ts's to check.
    watchMs: 0,
    starter: (command) =>
      command[2] === "show"
        ? Promise.resolve({
            code: 0,
            stdout: "LoadState=loaded\nActiveState=active\nUnitFileState=enabled\n",
            stderr: "",
          })
        : s.starter(command),
    ask: () => Promise.reject(new NoEngineError("no socket")),
    stdout: new Writable({ write: (_chunk, _encoding, done) => done() }),
    ...change,
  });

/** Installs the service from the layout's running version, as a person would have. */
async function installService(s: Stand, platform: "linux" | "darwin" = "linux") {
  const { node, entry, version } = s.options();
  await serviceInstall(s, { platform, node, entry, version, starter: s.starter });
  s.service.length = 0;
}

/** `feed` and its signature in one file, as the site writes it. */
const inOne = (feed: Buffer, signed = signature(feed)): Buffer =>
  Buffer.concat([Buffer.from(`${signed.toString().trimEnd()}\n`), feed]);
/** `file` with the byte at `at` another one. */
function changed(file: Buffer, at: number): Buffer {
  const other = Buffer.from(file);
  const place = at < 0 ? other.length + at : at;
  other[place] = other[place] === 0x41 ? 0x42 : 0x41;
  return other;
}
/** One file with a rightly signed feed of `size` bytes. */
const signedPast = (feed: Buffer, size: number): Buffer =>
  inOne(Buffer.concat([feed, Buffer.alloc(size - feed.length, 0x20)]));

/** Serves `archive` as the package, with a feed for it signed by the test's key. */
function serve(s: Stand, archive: Buffer, change: FeedChange = {}) {
  const feed = feedFor(archive, change);
  s.bodies.set(FEED, feed);
  s.bodies.set(`${FEED}.sig`, signature(feed));
  s.bodies.set(PACKAGE, archive);
  return feed;
}

/**
 * What makes a run of `update` meet a `service install`, run by `version`, before each question to
 * the engine and before and after each step of the service; and what each of those said.
 */
function withInstalls(s: Stand, version: string) {
  const { ask: answer, node, entry } = s.options([], { version });
  const said: string[] = [];
  const ask = async (home: string): Promise<ControlAnswer> => {
    const given = await answer(home);
    return given.ok ? given : { ...given, service: true };
  };
  const install = () =>
    serviceInstall(s, { node, entry, version, ask }).then(
      () => void said.push("ran"),
      (error: unknown) => void said.push(refusalOf(error as Error)),
    );
  const change: Pick<UpdateOptions, "ask" | "service"> = {
    ask: async (home) => {
      await install();
      return ask(home);
    },
    service: {
      unitFolder: s.unitFolder,
      uid: 501,
      starter: async (command) => {
        await install();
        const ran = await s.starter(command);
        await install();
        return ran;
      },
    },
  };
  return { said, change };
}

const restarts = (s: Stand) => s.service.filter((command) => command.includes("restart")).length;

/** Has the system fail `method` at `path`, from its `nth` call there on, until what it gives is called. */
function failAt(method: "statSync" | "readFileSync" | "readlinkSync", path: string, nth = 1) {
  const real = fs[method] as (...args: unknown[]) => unknown;
  let met = 0;
  const free = () => {
    Object.assign(fs, { [method]: real });
    syncBuiltinESMExports();
    return met >= nth;
  };
  onTestFinished(() => void free());
  Object.assign(fs, {
    [method]: (...args: unknown[]) => {
      if (args[0] === path && (met += 1) >= nth)
        throw Object.assign(new Error("EBUSY: open"), { code: "EBUSY", syscall: "open", path });
      return real(...args);
    },
  });
  syncBuiltinESMExports();
  return free;
}

describe("a look that fails during an update", () => {
  it("#8670: keeps the version before when what `previous` names can't be told as it tidies", async () => {
    const s = stand();
    await installService(s);
    serve(s, systemPackage("2.0.0"));
    const free = failAt("statSync", join(s.root, "previous"));
    expect(await s.update(["--json"])).toBeUndefined();
    expect(free()).toBe(true);
    expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
    expect(await s.update(["--back", "--json"], { version: "2.0.0" })).toBeUndefined();
    expect(s.engine).toBe("1.0.0");
  });

  it("#8670: changes nothing while the version `previous` names can't be read", async () => {
    const s = stand(["1.0.0", "0.9.0"]);
    symlinkSync("0.9.0", join(s.root, "previous"));
    await installService(s);
    serve(s, systemPackage("2.0.0"));
    s.up = (version) => version !== "2.0.0";
    const free = failAt("readlinkSync", join(s.root, "previous"));
    expect(await s.update(["--json"])).toBe("failed");
    expect(free()).toBe(true);
    expect(readlinkSync(join(s.root, "previous"))).toBe("0.9.0");
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    expect(names(s.root)).toContain("0.9.0");
    expect(restarts(s)).toBe(0);
  });

  for (const file of [SWITCH_FILE, BACK_FILE]) {
    it(`#8670: an unfinished update whose ${file} can't be read is never taken for none`, async () => {
      const s = stand(["1.0.0", "0.9.0", "0.8.0"]);
      await installService(s);
      mkdirSync(s.home, { recursive: true });
      const pending = { from: "0.8.0", to: "0.9.0", kept: undefined, home: s.home, schema: BEFORE };
      if (file === SWITCH_FILE) writeSwitch(pending);
      else writeBack(pending);
      serve(s, systemPackage("2.0.0"));
      const free = failAt("readFileSync", join(s.home, file));
      expect(await s.update(["--json"])).toBe("failed");
      expect(free()).toBe(true);
      expect(names(s.root)).toEqual(["0.8.0", "0.9.0", "1.0.0", "current"]);
      expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
      expect(restarts(s)).toBe(0);
    });
  }

  it("#8670: finishes no update while the version it came from can't be looked at", async () => {
    // Killed between the two links that send it back, 1.0.0 committed: `previous` names it too.
    const s = stand(["1.0.0", "0.9.0"]);
    symlinkSync("1.0.0", join(s.root, "previous"));
    await installService(s);
    mkdirSync(s.home, { recursive: true });
    const pending = { from: "0.9.0", to: "1.0.0", kept: undefined, home: s.home, schema: BEFORE };
    writeBack(pending);
    serve(s, systemPackage("2.0.0"));
    const free = failAt("statSync", join(s.root, "0.9.0"));
    expect(await s.update(["--json"])).toBe("failed");
    expect(free()).toBe(true);
    expect(readBack(s.home)).toMatchObject({ from: "0.9.0", to: "1.0.0" });
    expect(names(s.root)).toEqual(["0.9.0", "1.0.0", "current", "previous"]);
    expect(restarts(s)).toBe(0);
  });

  it("#8670: going back refuses while a running engine gives no answer about a record the version before may not read", async () => {
    const s = stand(["1.0.0", "0.9.0"]);
    symlinkSync("0.9.0", join(s.root, "previous"));
    writeFileSync(join(s.root, "0.9.0", "lib", "node"), standInNode("0.9.0", BEFORE));
    await installService(s);
    const ask = () => Promise.reject(new Error("No answer came."));
    await expect(runUpdate(s.options(["--back"], { ask }))).rejects.toThrow(
      new Refusal(
        "The engine's record couldn't be checked, so nothing is changed. Try again in a minute.",
        "failed",
      ),
    );
    expect(restarts(s)).toBe(0);
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
  });

  for (const state of ["gives no answer", "isn't running, its record damaged", "is starting"]) {
    it(`#8670: going back to a version that reads the same record never waits for an engine that ${state}`, async () => {
      const s = stand(["1.0.0", "0.9.0"]);
      symlinkSync("0.9.0", join(s.root, "previous"));
      await installService(s);
      const path = seedRecord(s.home);
      if (state !== "gives no answer") s.engine = undefined;
      if (state === "isn't running, its record damaged")
        writeFileSync(path, "No record. ".repeat(1000));
      if (state === "is starting") {
        const lock = takeHomeLock(s.home);
        onTestFinished(() => lock.release());
      }
      const { ask } = s.options();
      let first = state === "gives no answer";
      const once = (home: string) => {
        if (!first) return ask(home);
        first = false;
        return Promise.reject(new Error("No answer came."));
      };
      expect(await s.update(["--back", "--json"], { ask: once })).toBeUndefined();
      expect(readlinkSync(join(s.root, "current"))).toBe("0.9.0");
      expect(restarts(s)).toBe(1);
      expect(s.engine).toBe("0.9.0");
    });
  }

  for (const [state, said] of [
    ["one the version before reads", undefined],
    ["one changed for this version", "record-newer"],
    ["one that can't be read", "failed"],
    ["one whose schema is no number", "failed"],
    ["one whose schema is below none", "failed"],
    ["one another program holds", "failed"],
    ["not there", undefined],
  ] as const) {
    it(`#8670: going back with no engine running decides by the record: ${state}`, async () => {
      const s = stand(["1.0.0", "0.9.0"]);
      symlinkSync("0.9.0", join(s.root, "previous"));
      writeFileSync(join(s.root, "0.9.0", "lib", "node"), standInNode("0.9.0", BEFORE));
      await installService(s);
      s.engine = undefined;
      const path = seedRecord(s.home);
      if (said === "record-newer") openDatabase(path).close();
      if (state === "one that can't be read") writeFileSync(path, "No record. ".repeat(1000));
      if (state.startsWith("one whose schema")) {
        const db = new DatabaseSync(path);
        const schema = state.endsWith("number") ? "not-a-schema" : "-1";
        db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(schema);
        db.close();
      }
      if (state === "not there") rmSync(path);
      if (state === "one another program holds") {
        const other = new DatabaseSync(path);
        onTestFinished(() => void (other.isOpen && other.close()));
        other.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
      }
      expect(await s.update(["--back", "--json"])).toBe(said);
      expect(readlinkSync(join(s.root, "current"))).toBe(said === undefined ? "0.9.0" : "1.0.0");
      expect(restarts(s)).toBe(said === undefined ? 1 : 0);
      expect(readSwitch(s.home)).toBeUndefined();
    });
  }
});

describe("#8908: a start while the engine goes back", () => {
  /**
   * 2.0.0 in use, its update's change of the record not made yet, and 1.0.0, which reads only the
   * record as it is, kept from before. 2.0.0 isn't running, or holds the record closed.
   */
  async function unchanged(held: boolean) {
    const s = stand(["2.0.0", "1.0.0"]);
    symlinkSync("1.0.0", join(s.root, "previous"));
    s.reads.set("1.0.0", BEFORE);
    s.reads.set("2.0.0", SCHEMA_VERSION);
    writeFileSync(join(s.root, "1.0.0", "lib", "node"), standInNode("1.0.0", BEFORE));
    await installService(s);
    const path = seedRecord(s.home);
    const before = rowsAt(path);
    s.engine = undefined;
    onTestFinished(() => stopEngine(s));
    if (held) {
      s.lock = takeHomeLock(s.home);
      s.heldOn = { version: "2.0.0", schema: BEFORE };
    }
    return { s, path, before };
  }
  /** The service manager starts 2.0.0 again, the one before it ended. */
  const startsAgain = (s: Stand) => void (s.engine = engineOn(s, "2.0.0"));
  /** `update --back` with 2.0.0 started again right before the links move, or before the restart. */
  const goingBack = (
    s: Stand,
    when: "links" | "restart",
    start: () => void = () => startsAgain(s),
  ) => {
    let met = false;
    const startOnce = () => {
      if (!met) start();
      met = true;
    };
    return s.update(["--back", "--json"], {
      critical: (on) => void (on && when === "links" && startOnce()),
      service: {
        unitFolder: s.unitFolder,
        uid: 501,
        starter: (command) => {
          if (command.includes("restart") && when === "restart") startOnce();
          return s.starter(command);
        },
      },
    });
  };

  for (const held of [false, true])
    for (const when of ["links", "restart"] as const)
      it(`#8908: it never changes the record, and the engine goes back: ${held ? "held closed" : "not running"}, right before the ${when === "links" ? "links move" : "restart"}`, async () => {
        const { s, path, before } = await unchanged(held);
        expect(await goingBack(s, when)).toBeUndefined();
        expect(s.engine).toBe("1.0.0");
        expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
        expect(restarts(s)).toBe(1);
        expect(readSwitch(s.home)).toBeUndefined();
        stopEngine(s);
        expect(rowsAt(path)).toEqual(before);
        // Nothing holds a later start off.
        expect(await s.update(["--back", "--json"], { version: "1.0.0" })).toBeUndefined();
        expect(s.engine).toBe("2.0.0");
      });

  for (const comesUp of [true, false])
    it(`#8908: a record changed right after the engine said it holds it closed refuses, and nothing is switched: 2.0.0 then ${comesUp ? "runs" : "ends"}`, async () => {
      const { s, path } = await unchanged(true);
      s.up = (version) => comesUp || version !== "2.0.0";
      const { ask } = s.options();
      let asked = 0;
      const changedSince = async (home: string) => {
        const said = await ask(home);
        if ((asked += 1) === 1) startsAgain(s);
        return said;
      };
      expect(await s.update(["--back", "--json"], { ask: changedSince })).toBe("record-newer");
      expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
      expect(restarts(s)).toBe(0);
      expect(readSwitch(s.home)).toBeUndefined();
      expect(s.engine).toBe(comesUp ? "2.0.0" : undefined);
      stopEngine(s);
      expect(schemaAt(path)).toBe(SCHEMA_VERSION);
    });

  it("#8908: an engine that holds the record closed and is then too busy to say so: the refusal claims no change, and the next try goes back", async () => {
    const { s, path, before } = await unchanged(true);
    const { ask } = s.options();
    let asked = 0;
    const busy = (home: string): Promise<ControlAnswer> =>
      (asked += 1) === 1 ? ask(home) : Promise.resolve({ ok: false, reason: "busy" });
    await expect(runUpdate(s.options(["--back", "--json"], { ask: busy }))).rejects.toThrow(
      new Refusal(
        "The engine's record couldn't be checked, so nothing is changed. Try again in a minute.",
        "failed",
      ),
    );
    expect(asked).toBe(2);
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    expect(restarts(s)).toBe(0);
    expect(readSwitch(s.home)).toBeUndefined();
    expect(await s.update(["--back", "--json"])).toBeUndefined();
    expect(s.engine).toBe("1.0.0");
    stopEngine(s);
    expect(rowsAt(path)).toEqual(before);
  });

  it("#8908: an engine that has changed the record by the second question, and still starts, says so", async () => {
    const { s } = await unchanged(true);
    const { ask } = s.options();
    let asked = 0;
    const settling = (home: string): Promise<ControlAnswer> =>
      (asked += 1) === 1 ? ask(home) : Promise.resolve({ ok: false, reason: "settling" });
    expect(await s.update(["--back", "--json"], { ask: settling })).toBe("record-newer");
    expect(asked).toBe(2);
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    expect(restarts(s)).toBe(0);
  });

  for (const held of [false, true])
    it(`#8908: a refusal lets the next start in: ${held ? "held closed" : "not running"}`, async () => {
      const { s, path } = await unchanged(held);
      // An install begins right after the record was looked at.
      const install = () => mkdirSync(join(s.root, ".install-lock"));
      expect(await goingBack(s, "links", install)).toBe("busy");
      expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
      stopEngine(s);
      startsAgain(s);
      expect(s.engine).toBe("2.0.0");
      stopEngine(s);
      expect(schemaAt(path)).toBe(SCHEMA_VERSION);
    });

  for (const [when, current] of [
    ["before the links move", "2.0.0"],
    ["once they have moved", "1.0.0"],
  ] as const)
    it(`#8908: a run killed ${when} leaves no lock, and the version in use starts`, async () => {
      const { s, path, before } = await unchanged(false);
      const child = spawn(
        process.execPath,
        [
          ...["--input-type=module", "--eval"],
          `const { takeHomeLock, RETURN_LOCK } = await import(process.argv[1]);
const locks = [takeHomeLock(process.argv[2], RETURN_LOCK), takeHomeLock(process.argv[2])];
process.stdout.write("held");
setInterval(() => locks, 1000);`,
          ...[new URL("../src/record-switch.ts", import.meta.url).href, s.home],
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      onTestFinished(() => void child.kill("SIGKILL"));
      await once(child.stdout, "data");
      // As that run left it: its switch written, and `current` at either version.
      const pending = { from: "2.0.0", to: "1.0.0", kept: "1.0.0", home: s.home };
      writeSwitch({ ...pending, schema: SCHEMA_VERSION, migrates: false });
      swapLink(s.root, "current", current);
      startsAgain(s);
      expect(s.engine).toBeUndefined();
      expect(rowsAt(path)).toEqual(before);
      const closed = once(child, "close");
      child.kill("SIGKILL");
      await closed;
      s.engine = engineOn(s, current);
      expect(s.engine).toBe(current);
      stopEngine(s);
      expect(schemaAt(path)).toBe(current === "2.0.0" ? SCHEMA_VERSION : BEFORE);
    });

  it("#8908: a start that has nothing left to change in the record isn't ended", async () => {
    const { s, path } = await unchanged(false);
    startsAgain(s);
    stopEngine(s);
    expect(schemaAt(path)).toBe(SCHEMA_VERSION);
    const pending = { from: "2.0.0", to: "1.0.0", kept: "1.0.0", home: s.home };
    writeSwitch({ ...pending, schema: SCHEMA_VERSION, migrates: false });
    swapLink(s.root, "current", "1.0.0");
    startsAgain(s);
    expect(s.engine).toBe("2.0.0");
  });

  it("#8908: an engine that knows neither lock can still change the record, and 2.0.0 then runs on it", async () => {
    const { s, path, before } = await unchanged(false);
    expect(await goingBack(s, "links", () => openDatabase(path).close())).toBe("rolled-back");
    expect(s.engine).toBe("2.0.0");
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    stopEngine(s);
    expect(rowsAt(path).bots).toEqual(before.bots);
  });
});

describe("update", () => {
  it("brings a packaged engine to the newest release, keeps the one before, and removes older ones", async () => {
    const s = stand(["1.0.0", "0.9.0"]);
    await installService(s);
    serve(s, systemPackage("2.0.0"));
    expect(await s.update(["--json"])).toBeUndefined();
    expect(JSON.parse(s.printed())).toEqual({ updated: true, from: "1.0.0", to: "2.0.0" });
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    expect(readlinkSync(join(s.root, "previous"))).toBe("1.0.0");
    // 0.9.0 is gone; nothing of the download is left.
    expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
    expect(readFileSync(join(s.root, "2.0.0", "manifest.json"), "utf8")).toBe(
      '{"version":"2.0.0"}',
    );
    // The version's folder is closed, as an install over SSH makes it.
    expect(lstatSync(join(s.root, "2.0.0")).mode & 0o777).toBe(0o700);
    // The feed, its signature, then the package, in that order and nothing else.
    expect(s.fetched).toEqual([SIGNED, FEED, `${FEED}.sig`, PACKAGE]);
    expect(restarts(s)).toBe(1);
    expect(s.engine).toBe("2.0.0");
    // The new version's own answer, with nothing of the caller's environment; no codesign on Linux.
    const asked = s.ran.find((each) => each.command.includes("--version"))!;
    expect(asked.command.slice(-2)).toEqual(["--version", "--json"]);
    expect(asked.env).toEqual({});
    expect(s.ran.map((each) => each.command[0])).not.toContain("codesign");
    expect(s.ran.find((each) => each.command[0] === "tar")!.env).toEqual({ PATH: "/usr/bin:/bin" });
  });

  for (const [duration, unloaded, result] of [
    [90_001, false, undefined],
    [99_999, true, undefined],
    [100_001, false, "rolled-back"],
    ["failed", false, "rolled-back"],
  ] as const) {
    it(`#5915: a Linux update waits for systemd and goes back on timeout or failure (${duration})`, async () => {
      const s = stand();
      const start = s.starter;
      const installed: number[] = [];
      s.starter = (command, deadline = SERVICE_COMMAND_MS) => {
        if (command[2] === "restart") installed.push(deadline);
        return start(command);
      };
      await installService(s);
      expect(installed).toEqual([SERVICE_COMMAND_MS]);
      serve(s, systemPackage("2.0.0"));
      const attempts: string[] = [];
      s.starter = async (command, deadline = SERVICE_COMMAND_MS) => {
        if (command[2] !== "restart") {
          expect(deadline).toBe(SERVICE_COMMAND_MS);
          if (unloaded && command[2] === "reset-failed" && s.service.length === 0) {
            return { code: 1, stdout: "", stderr: "Unit not loaded" };
          }
          return start(command);
        }
        const version = readlinkSync(join(s.root, "current"));
        attempts.push(version);
        const elapsed = version === "1.0.0" ? 90_001 : duration;
        if (elapsed === "failed") return { code: 1, stdout: "", stderr: "Job failed" };
        s.now += Math.min(elapsed, deadline);
        if (elapsed >= deadline) return { code: null, stdout: "", stderr: "Timed out" };
        return start(command);
      };
      expect(await s.update(["--json"])).toBe(result);
      expect(attempts).toEqual(result === undefined ? ["2.0.0"] : ["2.0.0", "1.0.0"]);
      expect(s.engine).toBe(result === undefined ? "2.0.0" : "1.0.0");
      expect(readlinkSync(join(s.root, "current"))).toBe(s.engine);
    });
  }

  it("with --home, restarts the service only when it runs that home", async () => {
    const s = stand();
    await installService(s);
    mkdirSync(s.home, { recursive: true });
    const other = join(s.root, "..", "other home");
    mkdirSync(other);
    serve(s, systemPackage("2.0.0"));
    expect(await s.update(["--json", "--home", other])).toBeUndefined();
    expect(JSON.parse(s.printed())).toEqual({ updated: true, from: "1.0.0", to: "2.0.0" });
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    // The service's engine, whose turns were never asked about, keeps running.
    expect(restarts(s)).toBe(0);
    expect(s.engine).toBe("1.0.0");

    const t = stand();
    await installService(t);
    mkdirSync(t.home, { recursive: true });
    serve(t, systemPackage("2.0.0"));
    expect(await t.update(["--json", "--home", t.home])).toBeUndefined();
    expect(restarts(t)).toBe(1);
    expect(t.engine).toBe("2.0.0");
  });

  it("says each step to a person", async () => {
    const s = stand();
    serve(s, systemPackage("2.0.0"));
    expect(await s.update()).toBeUndefined();
    expect(s.printed()).toBe(
      [
        // The test's feed is not the release's, so the engine says where its updates come from.
        "This engine takes its updates from feed.example.",
        "Found version 2.0.0; this engine runs 1.0.0.",
        "Downloaded 2.0.0.",
        "Checked 2.0.0: its package is the signed one, and it says it is 2.0.0.",
        "2.0.0 is now in use; an engine running now stays on 1.0.0 until it starts again.",
        "",
      ].join("\n"),
    );
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
  });

  it("follows a redirect to https only", async () => {
    const s = stand();
    const archive = tarOf(packageItems("2.0.0"));
    const feed = serve(s, archive);
    const mirror = "https://mirror.example/feed.json";
    s.bodies.set(FEED, () => new Response(null, { status: 302, headers: { location: mirror } }));
    s.bodies.set(mirror, feed);
    expect(await s.update(["--json"])).toBeUndefined();
    expect(s.fetched).toEqual([SIGNED, FEED, mirror, `${FEED}.sig`, PACKAGE]);

    const t = stand();
    serve(t, archive);
    t.bodies.set(
      FEED,
      () => new Response(null, { status: 302, headers: { location: "http://feed.example/x" } }),
    );
    expect(await t.update(["--json"])).toBe("no-feed");
    expect(t.fetched).toEqual([SIGNED, FEED]);
  });

  it("#5683: reads the feed and its signature from one file, so two of different releases beside it change nothing", async () => {
    const s = stand();
    const feed = serve(s, systemPackage("2.0.0"));
    s.bodies.set(SIGNED, inOne(feed));
    // As the site's cache can hold them for some minutes: the new feed, the signature before it.
    s.bodies.set(`${FEED}.sig`, signature(Buffer.from("the feed before")));
    expect(await s.update(["--json"])).toBeUndefined();
    expect(JSON.parse(s.printed())).toEqual({ updated: true, from: "1.0.0", to: "2.0.0" });
    expect(s.fetched).toEqual([SIGNED, PACKAGE]);
  });

  it("#5683: a feed at another name has no such file beside it, and none is asked for", async () => {
    const s = stand();
    const other = "https://feed.example/engine/latest.json";
    const feed = serve(s, systemPackage("2.0.0"));
    s.bodies.set(other, feed);
    s.bodies.set(`${other}.sig`, signature(feed));
    expect(await s.update(["--json"], { feed: other })).toBeUndefined();
    expect(s.fetched).toEqual([other, `${other}.sig`, PACKAGE]);
  });

  it("#5683: takes a feed of the largest size from the one file", async () => {
    const s = stand();
    s.bodies.set(SIGNED, signedPast(serve(s, systemPackage("2.0.0")), 16 * 1024));
    expect(await s.update(["--json"])).toBeUndefined();
    expect(s.fetched).toEqual([SIGNED, PACKAGE]);
  });

  it("#5683: a redirect to an address with no such file leads to the two as well", async () => {
    const s = stand();
    serve(s, systemPackage("2.0.0"));
    const moved = "https://mirror.example/feed.signed";
    s.bodies.set(SIGNED, () => new Response(null, { status: 302, headers: { location: moved } }));
    expect(await s.update(["--json"])).toBeUndefined();
    expect(s.fetched).toEqual([SIGNED, moved, FEED, `${FEED}.sig`, PACKAGE]);
  });

  describe("#5683: the one file is refused, and the two beside it, though right, are never read", () => {
    const line = (feed: Buffer) => signature(feed).toString().trimEnd();
    it.each<[string, (feed: Buffer) => Body, string]>([
      [
        "signed by another key",
        (feed) => inOne(feed, signature(feed, OTHER.privateKey)),
        "bad-signature",
      ],
      ["with one byte of the feed changed", (feed) => changed(inOne(feed), -2), "bad-signature"],
      [
        "with one byte of the signature changed",
        (feed) => changed(inOne(feed), 3),
        "bad-signature",
      ],
      ["with an empty line before the feed", (feed) => `${line(feed)}\n\n${feed}`, "bad-signature"],
      [
        "with an empty line before the signature",
        (feed) => `\n${line(feed)}\n${feed}`,
        "bad-signature",
      ],
      ["with a space after the signature", (feed) => `${line(feed)} \n${feed}`, "bad-signature"],
      ["cut in the feed", (feed) => inOne(feed).subarray(0, 200), "bad-signature"],
      ["cut in the signature", (feed) => inOne(feed).subarray(0, 50), "bad-signature"],
      ["with no line break at all", (feed) => `${line(feed)}${feed}`, "bad-signature"],
      ["that is empty", () => "", "bad-signature"],
      ["with a feed past its bound", (feed) => signedPast(feed, 16 * 1024 + 1), "no-feed"],
      ["past both bounds", (feed) => signedPast(feed, 17 * 1024), "no-feed"],
      ["the server fails to give", () => () => new Response(null, { status: 503 }), "no-feed"],
      ["the server refuses", () => () => new Response(null, { status: 403 }), "no-feed"],
      [
        "the server says is gone for good",
        () => () => new Response(null, { status: 410 }),
        "no-feed",
      ],
      ["that never comes", () => () => Promise.reject(new Error("reset")), "no-feed"],
      [
        "sent on to plain http",
        () => () =>
          new Response(null, { status: 302, headers: { location: "http://feed.example/x" } }),
        "no-feed",
      ],
    ])("%s", async (_which, body, reason) => {
      const s = stand();
      s.bodies.set(SIGNED, body(serve(s, systemPackage("2.0.0"))));
      const before = tree(s.root);
      expect(await s.update(["--json"])).toBe(reason);
      expect(s.fetched).toEqual([SIGNED]);
      expect(s.printed()).toBe("");
      expect(tree(s.root)).toEqual(before);
    });
  });

  it("takes a package in GNU's format", async () => {
    const s = stand();
    serve(s, tarOf(packageItems("2.0.0").map((item) => ({ ...item, magic: GNU }))));
    expect(await s.update(["--json"])).toBeUndefined();
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
  });

  it("answers that it is current when the feed's version is its own, and changes nothing", async () => {
    const s = stand();
    serve(s, tarOf(packageItems("1.0.0")), { version: "1.0.0" });
    const before = tree(s.root);
    expect(await s.update(["--json"])).toBeUndefined();
    expect(JSON.parse(s.printed())).toEqual({ updated: false, current: "1.0.0" });
    expect(tree(s.root)).toEqual(before);
    expect(s.fetched).toEqual([SIGNED, FEED, `${FEED}.sig`]);
  });

  describe("--check", () => {
    it("answers the newer version, having fetched only the feed and changed nothing", async () => {
      const s = stand();
      await installService(s);
      serve(s, systemPackage("2.0.0"));
      const before = tree(s.root);
      expect(await s.update(["--check", "--json"])).toBeUndefined();
      expect(JSON.parse(s.printed())).toEqual({ available: "2.0.0", current: "1.0.0" });
      expect(tree(s.root)).toEqual(before);
      expect(s.fetched).toEqual([SIGNED, FEED, `${FEED}.sig`]);
      expect(s.service).toEqual([]);
    });

    it("says it to a person, and answers current when the feed's version is its own", async () => {
      const s = stand();
      serve(s, systemPackage("2.0.0"));
      expect(await s.update(["--check"])).toBeUndefined();
      expect(s.printed()).toBe(
        [
          "This engine takes its updates from feed.example.",
          "Version 2.0.0 is available; this engine runs 1.0.0.",
          "",
        ].join("\n"),
      );
      const t = stand();
      serve(t, tarOf(packageItems("1.0.0")), { version: "1.0.0" });
      expect(await t.update(["--check", "--json"])).toBeUndefined();
      expect(JSON.parse(t.printed())).toEqual({ updated: false, current: "1.0.0" });
    });

    it("neither waits on nor disturbs an update that holds the root", async () => {
      const s = stand();
      serve(s, systemPackage("2.0.0"));
      writeFileSync(join(s.root, UPDATE_LOCK), `${process.pid}\n`);
      mkdirSync(join(s.root, ".update-running"));
      const before = tree(s.root);
      expect(await s.update(["--check", "--json"])).toBeUndefined();
      expect(JSON.parse(s.printed())).toEqual({ available: "2.0.0", current: "1.0.0" });
      expect(tree(s.root)).toEqual(before);
    });

    it("refuses as the update would, and with --back", async () => {
      const s = stand();
      const feed = serve(s, systemPackage("2.0.0"));
      s.bodies.set(`${FEED}.sig`, signature(feed, OTHER.privateKey));
      expect(await s.update(["--check", "--json"])).toBe("bad-signature");
      const t = stand(["3.0.0"]);
      serve(t, systemPackage("2.0.0"));
      expect(await t.update(["--check", "--json"])).toBe("not-newer");
      expect(await t.update(["--check", "--json"], { version: "source" })).toBe("not-packaged");
      expect(await t.update(["--check", "--back", "--json"])).toBe("usage");
    });
  });

  describe("refuses, writing nothing outside its own folder, which is gone after", () => {
    const good = tarOf(packageItems("2.0.0"));
    const top = topOf("2.0.0");
    const withItem = (item: Item) => tarOf([...packageItems("2.0.0"), item]);
    const withItems = (items: Item[]) => tarOf([...packageItems("2.0.0"), ...items]);
    const outside = tempDir("update-outside-");
    /** Each cause, what it serves, and its refusal. */
    const cases: [string, (s: Stand) => void, string, Partial<UpdateOptions>?][] = [
      [
        "a wrong signature",
        (s) => {
          serve(s, good);
          s.bodies.set(`${FEED}.sig`, signature(Buffer.from("another feed")));
        },
        "bad-signature",
      ],
      [
        "a signature by a key not on the list",
        (s) => {
          const feed = serve(s, good);
          s.bodies.set(`${FEED}.sig`, signature(feed, OTHER.privateKey));
        },
        "bad-signature",
      ],
      [
        "a feed changed by one byte after signing",
        (s) => {
          const feed = serve(s, good);
          const changed = Buffer.from(feed);
          changed[changed.indexOf("2.0.0") + 4] = "1".charCodeAt(0);
          s.bodies.set(FEED, changed);
        },
        "bad-signature",
      ],
      [
        "a signature file with extra bytes",
        (s) => {
          const feed = serve(s, good);
          s.bodies.set(`${FEED}.sig`, Buffer.concat([signature(feed), Buffer.from("AAAA\n")]));
        },
        "bad-signature",
      ],
      [
        "a signature file with two line breaks",
        (s) => {
          const feed = serve(s, good);
          s.bodies.set(`${FEED}.sig`, Buffer.concat([signature(feed), Buffer.from("\n")]));
        },
        "bad-signature",
      ],
      [
        "a missing signature",
        (s) => void (serve(s, good), s.bodies.delete(`${FEED}.sig`)),
        "no-feed",
      ],
      [
        "a feed past its bound",
        (s) => {
          const feed = Buffer.concat([serve(s, good), Buffer.alloc(16 * 1024, 0x20)]);
          s.bodies.set(FEED, feed);
          s.bodies.set(`${FEED}.sig`, signature(feed));
        },
        "no-feed",
      ],
      ["a valid old feed replayed", (s) => void serve(s, good, { version: "0.9.0" }), "not-newer"],
      [
        "a version the same by its order but not by its name",
        (s) => void serve(s, good, { version: "1.0.0+again" }),
        "not-newer",
      ],
      ["a feed of another format", (s) => void serve(s, good, { format: 2 }), "bad-feed"],
      [
        "a feed whose version is not one",
        (s) => void serve(s, good, { version: "../2" }),
        "bad-feed",
      ],
      [
        "no entry for this system",
        (s) => void serve(s, good, { files: { "darwin-arm64": {} } }),
        "no-file",
      ],
      [
        "an http address",
        (s) => void serve(s, good, { file: { url: "http://files.example/p.tar.gz" } }),
        "bad-feed",
      ],
      [
        "a size too large",
        (s) => void serve(s, good, { file: { size: MAX_PACKAGE_BYTES + 1 } }),
        "bad-feed",
      ],
      [
        "a size that is not whole",
        (s) => void serve(s, good, { file: { size: 10.5 } }),
        "bad-feed",
      ],
      [
        "a hash that is not one",
        (s) => void serve(s, good, { file: { sha256: "ab" } }),
        "bad-feed",
      ],
      [
        "a wrong hash",
        (s) => void serve(s, good, { file: { sha256: "0".repeat(64) } }),
        "bad-download",
      ],
      [
        "a download shorter than the feed's size",
        (s) => void (serve(s, good), s.bodies.set(PACKAGE, good.subarray(0, good.length - 1))),
        "bad-download",
      ],
      [
        "an archive with a path that climbs out",
        (s) => void serve(s, withItem({ name: `${top}/../../escaped`, body: "x" })),
        "bad-package",
      ],
      [
        "an archive with an absolute path",
        (s) => void serve(s, withItem({ name: join(outside, "escaped"), body: "x" })),
        "bad-package",
      ],
      [
        "an archive with a link pointing out",
        (s) => void serve(s, withItem({ name: `${top}/lib/out`, type: "2", link: "../../.." })),
        "bad-package",
      ],
      [
        "an archive with a link to an absolute path",
        (s) => void serve(s, withItem({ name: `${top}/lib/out`, type: "2", link: outside })),
        "bad-package",
      ],
      [
        "an archive whose pax header names a path outside",
        (s) =>
          void serve(
            s,
            tarOf([
              ...packageItems("2.0.0"),
              { name: "PaxHeader", type: "x", body: paxRecord("path", "../escaped") },
              { name: `${top}/harmless`, body: "x" },
            ]),
          ),
        "bad-package",
      ],
      [
        "an archive with a GNU long name, then a pax path, for one entry",
        (s) =>
          void serve(
            s,
            withItems([
              { name: "././@LongLink", type: "L", body: `${top}/lib/long\0`, magic: GNU },
              { name: "PaxHeader", type: "x", body: paxRecord("path", `${top}/lib/other`) },
              { name: `${top}/lib/x`, body: "x" },
            ]),
          ),
        "bad-package",
      ],
      [
        "an archive with a pax path, then a GNU long name, for one entry",
        (s) =>
          void serve(
            s,
            withItems([
              { name: "PaxHeader", type: "x", body: paxRecord("path", `${top}/lib/other`) },
              { name: "././@LongLink", type: "L", body: `${top}/lib/long\0`, magic: GNU },
              { name: `${top}/lib/x`, body: "x" },
            ]),
          ),
        "bad-package",
      ],
      [
        "an archive with the magic `ustar 00` and a prefix",
        (s) =>
          void serve(
            s,
            withItem({ name: "escaped", prefix: `${top}/lib`, magic: "ustar 00", body: "x" }),
          ),
        "bad-package",
      ],
      [
        "an archive with a GNU header that carries a prefix",
        (s) =>
          void serve(s, withItem({ name: `${top}/lib/x`, prefix: "y", magic: GNU, body: "x" })),
        "bad-package",
      ],
      [
        "an archive with a set-user-id file",
        (s) => void serve(s, withItem({ name: `${top}/lib/x`, body: "x", mode: 0o4755 })),
        "bad-package",
      ],
      [
        "an archive with a set-group-id file",
        (s) => void serve(s, withItem({ name: `${top}/lib/x`, body: "x", mode: 0o2755 })),
        "bad-package",
      ],
      [
        "an archive with a file writable by others",
        (s) => void serve(s, withItem({ name: `${top}/lib/x`, body: "x", mode: 0o646 })),
        "bad-package",
      ],
      [
        "an archive with two names that differ only in Unicode form",
        (s) =>
          void serve(
            s,
            withItems([
              { name: `${top}/LICENSES/caf\u00e9`, body: "x" },
              { name: `${top}/LICENSES/cafe\u0301`, body: "y" },
            ]),
          ),
        "bad-package",
      ],
      [
        "an archive with an entry beside its folder",
        (s) => void serve(s, withItem({ name: "beside", body: "x" })),
        "bad-package",
      ],
      [
        "an archive with a missing file",
        (s) =>
          void serve(
            s,
            tarOf(packageItems("2.0.0").filter((item) => !item.name.endsWith("engine.mjs"))),
          ),
        "bad-package",
      ],
      [
        "an archive that is not gzip",
        (s) => void serve(s, Buffer.from("not an archive at all")),
        "bad-package",
      ],
      [
        "a new version that answers another version",
        (s) => void serve(s, tarOf(packageItems("2.0.0", "2.0.1"))),
        "bad-package",
      ],
      [
        "a refused package holding a folder its owner can't write in",
        (s) =>
          void serve(
            s,
            tarOf([
              ...packageItems("2.0.0", "2.0.1"),
              { name: `${top}/LICENSES/kept/`, type: "5", mode: 0o555 },
              { name: `${top}/LICENSES/kept/MIT`, body: "x", mode: 0o444 },
            ]),
          ),
        "bad-package",
      ],
      [
        "a new version that never answers",
        (s) => void serve(s, tarOf(packageItems("2.0.0", null))),
        "bad-package",
        { waits: { version: 300 } },
      ],
    ];
    for (const [cause, set, reason, change] of cases) {
      it(`for ${cause}`, async () => {
        const s = stand();
        set(s);
        const before = tree(s.root);
        expect(await s.update(["--json"], change)).toBe(reason);
        // The command prints the refusal's word (`bin.ts`); before it, nothing was said.
        expect(s.printed()).toBe("");
        expect(tree(s.root)).toEqual(before);
        expect(readdirSync(outside)).toEqual([]);
        expect(s.service).toEqual([]);
        // Nothing after the signature is read from a feed that did not pass it.
        if (reason === "bad-signature") expect(s.fetched).toEqual([SIGNED, FEED, `${FEED}.sig`]);
        // An archive's listing is read, and refused, before `tar` sees it.
        const listed = ["climbs", "absolute", "pointing", "pax", "beside", "missing", "magic"];
        if ([...listed, "GNU", "set-", "writable", "Unicode"].some((w) => cause.includes(w))) {
          expect(s.ran).toEqual([]);
        }
      });
    }

    it("for a hard link, a device or a name given twice", async () => {
      for (const item of [
        { name: `${top}/lib/hard`, type: "1", link: `${top}/lib/node` },
        { name: `${top}/lib/fifo`, type: "6" },
        { name: `${top}/lib/NODE`, body: "x" },
      ] as const) {
        const s = stand();
        serve(s, tarOf([...packageItems("2.0.0"), item as unknown as Item]));
        const before = tree(s.root);
        expect(await s.update(["--json"])).toBe("bad-package");
        expect(tree(s.root)).toEqual(before);
        expect(s.ran).toEqual([]);
      }
    });

    it("for a download longer than the feed's size, stopped the moment more arrives", async () => {
      const s = stand();
      serve(s, good);
      let pulled = 0;
      let cancelled = false;
      s.bodies.set(
        PACKAGE,
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              pull(controller) {
                pulled += 1;
                controller.enqueue(new Uint8Array(good.length));
                if (pulled === 1000) controller.close();
              },
              cancel() {
                cancelled = true;
              },
            }),
          ),
      );
      const before = tree(s.root);
      expect(await s.update(["--json"])).toBe("bad-download");
      expect(tree(s.root)).toEqual(before);
      expect(cancelled).toBe(true);
      expect(pulled).toBeLessThan(5);
    });
  });

  describe("on macOS", () => {
    const mac = topOf("2.0.0", "darwin-arm64");

    it("checks the new Node program is signed by the build's team", async () => {
      const s = stand(["1.0.0"], "darwin");
      serve(s, systemPackage("2.0.0", "darwin-arm64"));
      expect(await s.update(["--json"], { team: SIGNED_BY })).toBeUndefined();
      const asked = s.ran.filter((each) => each.command[0] === "codesign");
      expect(asked.map((each) => each.command)).toEqual([
        [
          "codesign",
          "--verify",
          "--strict",
          "-R",
          teamRequirement(SIGNED_BY),
          expect.stringMatching(new RegExp(`/unpacked/${mac}/lib/node$`)),
        ],
      ]);
      expect(asked[0]!.env).toEqual({ PATH: "/usr/bin:/bin" });
    });

    it("refuses a Node program another team signed", async () => {
      const s = stand(["1.0.0"], "darwin");
      serve(s, systemPackage("2.0.0", "darwin-arm64"));
      const before = tree(s.root);
      expect(await s.update(["--json"], { team: "ABCDE12345" })).toBe("bad-package");
      expect(tree(s.root)).toEqual(before);
      // Refused before the new version is run.
      expect(s.ran.some((each) => each.command.includes("--version"))).toBe(false);
    });

    it("skips the check in a build with no team, and says so", async () => {
      const s = stand(["1.0.0"], "darwin");
      serve(s, systemPackage("2.0.0", "darwin-arm64"));
      expect(await s.update(["--json"])).toBeUndefined();
      expect(s.ran.map((each) => each.command[0])).not.toContain("codesign");
      expect(JSON.parse(s.printed())).toEqual({
        updated: true,
        from: "1.0.0",
        to: "2.0.0",
        teamChecked: false,
      });
      const t = stand(["1.0.0"], "darwin");
      serve(t, systemPackage("2.0.0", "darwin-arm64"));
      expect(await t.update()).toBeUndefined();
      expect(t.printed().split("\n")).toContain(
        "This build has no signing team, so the package's own signature was not checked.",
      );
    });

    it("says a check made in --json, and nothing of it on Linux", async () => {
      const s = stand(["1.0.0"], "darwin");
      serve(s, systemPackage("2.0.0", "darwin-arm64"));
      expect(await s.update(["--json"], { team: SIGNED_BY })).toBeUndefined();
      expect(JSON.parse(s.printed())).toMatchObject({ updated: true, teamChecked: true });
      const linux = stand();
      serve(linux, systemPackage("2.0.0"));
      expect(await linux.update(["--json"])).toBeUndefined();
      expect(JSON.parse(linux.printed())).not.toHaveProperty("teamChecked");
    });

    it("comes up on the new version when launchd is still stopping the old one as bootout returns", async () => {
      const s = stand(["1.0.0"], "darwin");
      // launchd as it is: `bootout` returns while the job still stops, for two looks here, and
      // loading it again before it is gone fails.
      const engine = s.starter;
      let loaded = false;
      let stopping = 0;
      const answer = (code: number, said = ""): Promise<ServiceRun> =>
        Promise.resolve({ code, stdout: code === 0 ? said : "", stderr: code === 0 ? "" : said });
      s.starter = (command) => {
        if (command[1] === "print") {
          s.service.push([...command]);
          if (stopping > 0) stopping -= 1;
          else if (!loaded) return answer(113, "Could not find service\n");
          return answer(0, "\tstate = running\n\tlast exit code = 0\n");
        }
        if (command[1] === "bootout") {
          s.service.push([...command]);
          if (!loaded) return answer(3, "Boot-out failed: 3: No such process\n");
          loaded = false;
          stopping = 2;
          s.engine = undefined;
          return answer(0);
        }
        if (command[1] === "bootstrap" && (loaded || stopping > 0)) {
          s.service.push([...command]);
          return answer(5, "Bootstrap failed: 5: Input/output error\n");
        }
        if (command[1] === "bootstrap") loaded = true;
        return engine(command);
      };
      await installService(s, "darwin");
      serve(s, systemPackage("2.0.0", "darwin-arm64"));
      expect(
        await s.update(["--json"], { service: { ...s.options().service, stopWaitMs: 5_000 } }),
      ).toBeUndefined();
      expect(JSON.parse(s.printed())).toMatchObject({ updated: true, from: "1.0.0", to: "2.0.0" });
      expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
      expect(s.engine).toBe("2.0.0");
      const target = "gui/501/dev.clawtrate.engine";
      // One step launchd carries out itself: nothing waits on the old job to be gone.
      expect(s.service).toEqual([["launchctl", "kickstart", "-k", target]]);
    });

    it("requires a Developer ID Application certificate of the team", () => {
      expect(teamRequirement("ABCDE12345")).toBe(
        // The two markers' last parts, written apart: together they read as an address.
        `=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.${"2.6"}] and certificate leaf[field.1.2.840.113635.100.6.${"1.13"}] and certificate leaf[subject.OU] = "ABCDE12345"`,
      );
    });
  });

  describe("one at a time", () => {
    it("answers busy to a second run while the first holds the root", async () => {
      const s = stand();
      const feed = serve(s, systemPackage("2.0.0"));
      let open = (): void => undefined;
      const gate = new Promise<void>((resolve) => (open = resolve));
      // The first run's feed waits on the gate.
      s.bodies.set(
        FEED,
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              async pull(controller) {
                await gate;
                controller.enqueue(feed);
                controller.close();
              },
            }),
          ),
      );
      const first = s.update(["--json"]);
      await expect.poll(() => s.fetched.length).toBe(2);
      // Its pid, and when its process started.
      expect(readFileSync(join(s.root, UPDATE_LOCK), "utf8")).toBe(
        `${process.pid} ${processStartedAt(process.pid)}\n`,
      );
      await expect(runUpdate(s.options(["--json"]))).rejects.toThrow(
        new Refusal("Another update of this engine is running; nothing is changed.", "busy"),
      );
      expect(s.fetched).toEqual([SIGNED, FEED]);
      open();
      expect(await first).toBeUndefined();
      expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
      expect(existsSync(join(s.root, UPDATE_LOCK))).toBe(false);
    });

    it("takes over a lock whose run is gone, and keeps one whose run is there", async () => {
      // A pid that was this test's own child's, now ended.
      const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
      await new Promise((resolve) => child.once("close", resolve));
      const hour = Date.now() / 1000 - 2 * 3600;
      const started = processStartedAt(process.pid, "UTC")!;
      expect(Number.isFinite(started)).toBe(true);
      const locks: [string, number | undefined, string | undefined][] = [
        ["a pid that is gone", undefined, `${child.pid}\n`],
        ["not a pid", undefined, "garbage"],
        ["older than any run, its pid there", hour, `${process.pid}\n`],
        ["its pid there", undefined, `${process.pid}\n`],
        // A pid given since to another process, which started at another time: a killed run's.
        [
          "its pid another process's now",
          started / 1000 - 10,
          `${process.pid} ${started - 3_600_000}\n`,
        ],
        ["its pid and its start there", undefined, `${process.pid} ${started}\n`],
      ];
      for (const [what, mtime, said] of locks) {
        const s = stand();
        serve(s, tarOf(packageItems("1.0.0")), { version: "1.0.0" });
        const lock = join(s.root, UPDATE_LOCK);
        writeFileSync(lock, said!);
        if (mtime !== undefined) utimesSync(lock, mtime, mtime);
        const held = what === "its pid there" || what === "its pid and its start there";
        expect(await s.update(["--json"]), what).toBe(held ? "busy" : undefined);
        expect(existsSync(lock), what).toBe(held);
        expect(s.fetched, what).toEqual(held ? [] : [SIGNED, FEED, `${FEED}.sig`]);
        expect(
          readdirSync(s.root).filter((name) => name.startsWith(".update-")),
          what,
        ).toEqual([]);
      }
    });
  });

  describe("tidying", () => {
    it("removes an older version holding a folder its owner can't write in", async () => {
      const s = stand(["1.0.0", "0.9.0"]);
      const kept = join(s.root, "0.9.0", "LICENSES");
      mkdirSync(kept);
      writeFileSync(join(kept, "MIT"), "x");
      chmodSync(kept, 0o500);
      chmodSync(join(s.root, "0.9.0"), 0o500);
      serve(s, systemPackage("2.0.0"));
      expect(await s.update(["--json"])).toBeUndefined();
      expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
    });

    it("removes what earlier runs left in the root at the start of a run, following no link", async () => {
      const s = stand();
      const outside = tempDir("update-outside-");
      writeFileSync(join(outside, "theirs"), "x");
      const left = join(s.root, ".update-a1b2c3");
      mkdirSync(join(left, "unpacked", "kept"), { recursive: true });
      chmodSync(join(left, "unpacked", "kept"), 0o500);
      chmodSync(join(left, "unpacked"), 0o500);
      symlinkSync("1.0.0", join(s.root, ".current-0a1b2c3d4e5f"));
      symlinkSync("1.0.0", join(s.root, ".previous-0a1b2c3d4e5f"));
      symlinkSync(outside, join(s.root, ".update-link"));
      // Other names, and the same names deeper down, are not an earlier run's.
      mkdirSync(join(s.root, ".other"));
      mkdirSync(join(s.root, "1.0.0", ".update-mine"));
      serve(s, tarOf(packageItems("1.0.0")), { version: "1.0.0" });
      expect(await s.update(["--json"])).toBeUndefined();
      expect(names(s.root)).toEqual([".other", "1.0.0", "current"]);
      expect(existsSync(join(s.root, "1.0.0", ".update-mine"))).toBe(true);
      expect(readdirSync(outside)).toEqual(["theirs"]);
    });

    it.runIf(process.platform === "darwin")(
      "never changes an update's answer, and is tried again at the next run",
      async () => {
        const s = stand(["1.0.0", "0.9.0"]);
        await installService(s);
        // A file nobody may remove until its flag is taken off: the older version stays.
        const fixed = join(s.root, "0.9.0", "lib", "node");
        execFileSync("chflags", ["uchg", fixed]);
        try {
          serve(s, systemPackage("2.0.0"));
          expect(await s.update(["--json"])).toBeUndefined();
          expect(JSON.parse(s.printed())).toEqual({ updated: true, from: "1.0.0", to: "2.0.0" });
          expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
          expect(readdirSync(s.root).filter((name) => name.startsWith(".update-"))).toEqual([]);
          expect(existsSync(join(s.root, "0.9.0"))).toBe(true);
        } finally {
          execFileSync("chflags", ["nouchg", fixed]);
        }
        serve(s, tarOf(packageItems("2.0.0")));
        expect(await s.update(["--json"], { version: "2.0.0" })).toBeUndefined();
        expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
      },
    );
  });

  describe("the swap", () => {
    it("never leaves a moment with no current", async () => {
      const root = layout(["1.0.0", "2.0.0"]);
      const link = join(root, "current");
      // Another process reads the link as fast as it can while this one swaps it.
      const reader = spawn(
        process.execPath,
        [
          "-e",
          // Missing is ENOENT from either look. A read of the link's text that races the rename
          // can fail otherwise on macOS (EINVAL, seen there): the link is there all the same.
          `const fs = require("node:fs"); let read = 0, missing = 0; const end = Date.now() + 1500;
           while (Date.now() < end) {
             try { if (fs.lstatSync(process.argv[1]).isSymbolicLink()) read++; else missing++; } catch { missing++; }
             try { fs.readlinkSync(process.argv[1]); } catch (error) { if (error.code === "ENOENT") missing++; }
           }
           process.stdout.write(JSON.stringify({ read, missing }));`,
          link,
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      let said = "";
      reader.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
      const ended = new Promise((resolve) => reader.once("close", resolve));
      let swaps = 0;
      let done = false;
      void ended.then(() => (done = true));
      while (!done) {
        swapLink(root, "current", swaps % 2 === 0 ? "2.0.0" : "1.0.0");
        swaps += 1;
        if (swaps % 20 === 0) await new Promise((resolve) => setImmediate(resolve));
      }
      const { read, missing } = JSON.parse(said) as { read: number; missing: number };
      expect(missing).toBe(0);
      expect(read).toBeGreaterThan(0);
      expect(swaps).toBeGreaterThan(100);
      expect(names(root)).toEqual(["1.0.0", "2.0.0", "current"]);
    });

    it("after a crash between the move and the swap, runs on and takes the folder left", async () => {
      // As a crash leaves it: the new version's folder there, `current` still at the old one.
      const s = stand();
      mkdirSync(join(s.root, "2.0.0", "lib"), { recursive: true });
      writeFileSync(join(s.root, "2.0.0", "lib", "node"), "half of something");
      expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
      serve(s, systemPackage("2.0.0"));
      expect(await s.update(["--json"])).toBeUndefined();
      expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
      expect(readFileSync(join(s.root, "2.0.0", "lib", "node"), "utf8")).toBe(standInNode("2.0.0"));
    });
  });

  it("#4124: while it goes on, service install from the new version never starts the engine once more", async () => {
    const s = stand();
    // Its engine says which start it is, and the update waits for one start to hold.
    s.marks = true;
    await installService(s);
    const file = join(s.unitFolder, SYSTEMD_UNIT);
    const unit = readFileSync(file, "utf8");
    serve(s, systemPackage("2.0.0"));
    const { said, change } = withInstalls(s, "2.0.0");
    expect(await s.update(["--json"], change)).toBeUndefined();
    expect(s.engine).toBe("2.0.0");
    expect(restarts(s)).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(unit);
    // Refused until the new version answers; then there is nothing left for it to do.
    expect(said[0]).toBe("busy");
    expect(new Set(said)).toEqual(new Set(["busy", "ran"]));
  });

  describe("going back", () => {
    it("happens by itself when the new version's engine does not come up", async () => {
      const s = stand();
      await installService(s);
      s.up = (version) => version === "1.0.0";
      serve(s, systemPackage("2.0.0"));
      expect(await s.update(["--json"])).toBe("rolled-back");
      expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
      expect(existsSync(join(s.root, "previous"))).toBe(false);
      // Restarted on the new version, then on the old; the new folder is not kept.
      expect(restarts(s)).toBe(2);
      expect(s.engine).toBe("1.0.0");
      expect(names(s.root)).toEqual(["1.0.0", "current"]);
    });

    it("says so to a person, naming only the version that ran", async () => {
      const s = stand();
      await installService(s);
      s.up = (version) => version === "1.0.0";
      serve(s, systemPackage("2.0.0"));
      await expect(runUpdate(s.options())).rejects.toThrow(
        new Refusal(
          "The new version did not come up, so the engine is back on 1.0.0, the version it ran before.",
          "rolled-back",
        ),
      );
    });

    it("is not-running when the version that ran does not come up again either", async () => {
      const s = stand();
      await installService(s);
      s.up = () => false;
      serve(s, systemPackage("2.0.0"));
      await expect(runUpdate(s.options())).rejects.toThrow(
        new Refusal(
          "The new version did not come up, and neither did 1.0.0 when the engine went back to it: the engine is not running. To start it: clawtrate-engine service install",
          "not-running",
        ),
      );
      expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
      expect(restarts(s)).toBe(2);
      expect(s.engine).toBeUndefined();
      // #5167: `status` never says that it went through.
      expect(lastUpdateOf(s.root, s.home)).toMatchObject({ result: "unfinished", to: "2.0.0" });
    });

    it("#4124: says how to start it with the launcher's whole path, where it is there", async () => {
      const s = stand();
      await installService(s);
      s.up = () => false;
      serve(s, systemPackage("2.0.0"));
      const program = "~/.local/bin/clawtrate-engine";
      await expect(runUpdate(s.options([], { program }))).rejects.toThrow(
        `To start it: ${program} service install`,
      );
    });

    it("#4124: says how to see why an earlier update isn't finished with the whole path too", async () => {
      const s = stand();
      await installService(s);
      mkdirSync(s.home, { recursive: true });
      // A switch between two versions `current` is on neither of: this run can't finish it.
      writeSwitch({ from: "0.8.0", to: "0.9.0", kept: undefined, home: s.home, schema: BEFORE });
      const program = "~/.local/bin/clawtrate-engine";
      await expect(runUpdate(s.options([], { program }))).rejects.toThrow(
        `An earlier update of this engine is not finished; nothing is changed. To see why: ${program} status`,
      );
    });

    it("by --back says its own sentences when the version kept does not come up", async () => {
      for (const ranAgain of [true, false]) {
        const s = stand();
        await installService(s);
        serve(s, systemPackage("2.0.0"));
        expect(await s.update(["--json"])).toBeUndefined();
        s.up = (version) => ranAgain && version === "2.0.0";
        const reason = ranAgain ? "rolled-back" : "not-running";
        const line = ranAgain
          ? "1.0.0, the version kept from before, did not come up, so the engine is back on 2.0.0, the version it ran before."
          : "1.0.0, the version kept from before, did not come up, and neither did 2.0.0 when the engine went back to it: the engine is not running. To start it: clawtrate-engine service install";
        await expect(runUpdate(s.options(["--back"], { version: "2.0.0" }))).rejects.toThrow(
          new Refusal(line, reason),
        );
        expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
        expect(readlinkSync(join(s.root, "previous"))).toBe("1.0.0");
        expect(s.engine).toBe(ranAgain ? "2.0.0" : undefined);
      }
    });

    it("by --back, to the version kept, fetching nothing", async () => {
      const s = stand();
      await installService(s);
      serve(s, systemPackage("2.0.0"));
      expect(await s.update(["--json"])).toBeUndefined();
      s.service.length = 0;
      s.fetched.length = 0;
      const printed = s.printed().length;
      expect(await s.update(["--back", "--json"], { version: "2.0.0" })).toBeUndefined();
      expect(JSON.parse(s.printed().slice(printed))).toEqual({
        back: true,
        from: "2.0.0",
        to: "1.0.0",
      });
      expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
      expect(readlinkSync(join(s.root, "previous"))).toBe("2.0.0");
      expect(s.fetched).toEqual([]);
      expect(restarts(s)).toBe(1);
      expect(s.engine).toBe("1.0.0");
    });

    it("#4124: while it goes on, service install never starts the version it leaves, nor the other one again", async () => {
      for (const version of ["1.0.0", "2.0.0"]) {
        const s = stand();
        await installService(s);
        serve(s, systemPackage("2.0.0"));
        expect(await s.update(["--json"])).toBeUndefined();
        const file = join(s.unitFolder, SYSTEMD_UNIT);
        const unit = readFileSync(file, "utf8");
        // The new version stays closed, which `service install` tries again at any other time.
        s.engine = undefined;
        s.heldOn = { version: "2.0.0", schema: 1 };
        s.service.length = 0;
        const { said, change } = withInstalls(s, version);
        const back = s.update(["--back", "--json"], { version: "2.0.0", ...change });
        expect(await back).toBeUndefined();
        expect(s.engine).toBe("1.0.0");
        expect(restarts(s)).toBe(1);
        expect(readFileSync(file, "utf8")).toBe(unit);
        // Refused while the version it leaves was still closed; the one it went to may be looked at.
        expect(said[0]).toBe("busy");
        expect(new Set(said)).toEqual(new Set(version === "1.0.0" ? ["busy", "ran"] : ["busy"]));
      }
    });

    it("refuses no-previous with no version kept", async () => {
      const s = stand();
      const before = tree(s.root);
      expect(await s.update(["--back", "--json"])).toBe("no-previous");
      expect(tree(s.root)).toEqual(before);
      // A previous link that names the version in use, or a folder without its files.
      symlinkSync("1.0.0", join(s.root, "previous"));
      expect(await s.update(["--back", "--json"])).toBe("no-previous");
      mkdirSync(join(s.root, "0.9.0"));
      swapLink(s.root, "previous", "0.9.0");
      expect(await s.update(["--back", "--json"])).toBe("no-previous");
      expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
      expect(s.fetched).toEqual([]);
    });
  });

  describe("outside a packaged layout", () => {
    it("refuses, and fetches nothing", async () => {
      const s = stand();
      serve(s, systemPackage("2.0.0"));
      const checkout = "/made/up/person/clawtrate/packages/engine/src/bin.ts";
      const cases: Partial<UpdateOptions>[] = [
        { node: process.execPath, entry: checkout, version: "source" },
        { entry: "/made/up/person/engine/dist/engine.mjs", version: "unversioned" },
        // A layout's own files, from a build with no version.
        { version: "unversioned" },
        // A version that is not the one `current` names.
        { node: join(s.root, "1.0.0", "lib", "node"), version: "1.0.1" },
      ];
      for (const change of cases) {
        expect(await s.update(["--json"], change)).toBe("not-packaged");
        expect(await s.update(["--back", "--json"], change)).toBe("not-packaged");
      }
      expect(s.fetched).toEqual([]);
    });
  });

  it("refuses root and arguments it does not take before anything is fetched", async () => {
    const s = stand();
    serve(s, systemPackage("2.0.0"));
    expect(await s.update(["--json"], { euid: 0 })).toBe("root");
    for (const argv of [["--feed", FEED], ["now"], ["--key", KEY.pem]]) {
      expect(await s.update(argv)).toBe("usage");
    }
    expect(s.fetched).toEqual([]);
  });
});

describe("the keys", () => {
  it("are exactly the release's key and its spare, in that order, in a module of their own", async () => {
    expect(UPDATE_KEYS).toEqual([
      "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAI0uuwTIWBmSsmnOkEr2n29q10RrY+6lIOAnZJ27TqSM=\n-----END PUBLIC KEY-----\n",
      "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA/fa1k3czkiu2V5u0Wyr+N0u9uvOa97Z8OYRMaErDxI0=\n-----END PUBLIC KEY-----\n",
    ]);
    for (const pem of UPDATE_KEYS) {
      expect(createPublicKey(pem).asymmetricKeyType).toBe("ed25519");
    }
    expect(Object.keys(await import("../src/update-keys.ts"))).toEqual(["UPDATE_KEYS"]);
    expect(UPDATE_KEYS).not.toContain(KEY.pem);
    expect(UPDATE_FEED).toBe("https://clawtrate.dev/updates/engine/feed.json");
  });

  const keys = [KEY.pem, SPARE.pem];

  it.each([
    ["first", KEY],
    ["second", SPARE],
  ])("#9003: with two listed, a feed signed by the %s is taken", async (_which, by) => {
    const s = stand();
    const feed = serve(s, systemPackage("2.0.0"));
    s.bodies.set(`${FEED}.sig`, signature(feed, by.privateKey));
    expect(await s.update(["--json"], { keys })).toBeUndefined();
    expect(JSON.parse(s.printed())).toEqual({ updated: true, from: "1.0.0", to: "2.0.0" });
  });

  it("#9003: with two listed, a feed signed by a key not on the list is refused", async () => {
    const s = stand();
    const feed = serve(s, systemPackage("2.0.0"));
    s.bodies.set(`${FEED}.sig`, signature(feed, OTHER.privateKey));
    expect(await s.update(["--json"], { keys })).toBe("bad-signature");
    expect(s.fetched).not.toContain(PACKAGE);
  });
});

describe("the unpacked tree", () => {
  const entry = (name: string, type = "0", link = "", mode = 0o644): TarEntry => ({
    name,
    type,
    link,
    mode,
  });
  /** A tree as `tar` might leave it: the package's folder, its two files and a link. */
  function unpacked() {
    const into = tempDir("update-tree-");
    mkdirSync(join(into, "top", "lib"), { recursive: true });
    writeFileSync(join(into, "top", "lib", "node"), "");
    writeFileSync(join(into, "top", "lib", "engine.mjs"), "");
    symlinkSync("lib/node", join(into, "top", "node"));
    // No folder is listed: `tar` makes the ones its entries need.
    const entries = [
      entry("top/lib/node"),
      entry("top/lib/engine.mjs"),
      entry("top/node", "2", "lib/node"),
    ];
    return { into, entries };
  }

  it("matches the listing it was unpacked from", () => {
    const { into, entries } = unpacked();
    expect(unpackedMatches(into, entries)).toBe(true);
  });

  it("does not match with an entry the listing did not name", () => {
    const { into, entries } = unpacked();
    writeFileSync(join(into, "top", "lib", "unlisted"), "");
    expect(unpackedMatches(into, entries)).toBe(false);
    const beside = unpacked();
    mkdirSync(join(beside.into, "beside"));
    expect(unpackedMatches(beside.into, beside.entries)).toBe(false);
  });

  it("does not match with another kind, another link target or a listed entry missing", () => {
    const kind = unpacked();
    expect(unpackedMatches(kind.into, [...kind.entries.slice(0, 2), entry("top/node")])).toBe(
      false,
    );
    const target = unpacked();
    const elsewhere = [...target.entries.slice(0, 2), entry("top/node", "2", "lib/engine.mjs")];
    expect(unpackedMatches(target.into, elsewhere)).toBe(false);
    const missing = unpacked();
    expect(unpackedMatches(missing.into, [...missing.entries, entry("top/lib/gone")])).toBe(false);
  });

  it("does not match with a set-user-id file or one writable by others", () => {
    // Set-group-id is not made here: macOS drops it for a group its user is not in. The listing's
    // own check refuses it.
    for (const mode of [0o4755, 0o666]) {
      const { into, entries } = unpacked();
      chmodSync(join(into, "top", "lib", "node"), mode);
      expect(unpackedMatches(into, entries), mode.toString(8)).toBe(false);
    }
  });
});

/** Every row of every table, each table's sorted, so two records compare by what they hold. */
function rowsOf(db: DatabaseSync): Record<string, string[]> {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => String(row.name));
  return Object.fromEntries(
    tables.map((table) => [
      table,
      db
        .prepare(`SELECT * FROM "${table}"`)
        .all()
        .map((row) => JSON.stringify(row))
        .sort(),
    ]),
  );
}

/** The record at `path`'s rows, opened and closed again. */
function rowsAt(path: string): Record<string, string[]> {
  const db = new DatabaseSync(path);
  try {
    return rowsOf(db);
  } finally {
    db.close();
  }
}

const schemaAt = (path: string): number =>
  Number(
    rowsAt(path)
      .meta?.find((row) => row.includes('"schema_version"'))
      ?.match(/"value":"(\d+)"/)?.[1],
  );

/** The schema before the last migration: the one a record from the release before has. */
const BEFORE = SCHEMA_VERSION - 1;

/**
 * A home whose record is from the release before the last migration, with a bot, a task, two
 * messages and two paired devices in it, as that release's engine left it.
 */
function seedRecord(home: string): string {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const path = join(home, "record.sqlite");
  // With the permissions the engine gives its record.
  writeFileSync(path, "", { mode: 0o600 });
  const db = openDatabase(path);
  db.exec(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
     VALUES ('bot-1', 'Bot', 'null', 'codex', 'full', 0, 'ready')`,
  );
  for (const id of ["phone-1", "phone-2"]) {
    db.prepare(
      `INSERT INTO devices (id, name, scopes_json, token_hash, created_at, last_seen_at)
       VALUES (?, ?, '["manage"]', ?, 0, 0)`,
    ).run(id, id, `hash-${id}`);
  }
  db.close();
  const record = openRecord(path, {
    newId: (() => {
      let next = 0;
      return () => `id-${++next}`;
    })(),
  });
  const taskId = taskIdOf(createTask(record));
  sendMessage(record, taskId, "send-1");
  sendMessage(record, taskId, "send-2", 3000);
  record.close();
  const lower = new DatabaseSync(path);
  lower.exec(
    `${BEFORE_LAST_MIGRATION} UPDATE meta SET value = '${BEFORE}' WHERE key = 'schema_version';`,
  );
  lower.close();
  return path;
}

/**
 * A layout on 1.0.0, which reads the record from before the last migration, with its service
 * installed and its engine running on that record; the feed offers 2.0.0, whose schema is `schema`.
 */
async function migrating(schema = SCHEMA_VERSION, platform: "linux" | "darwin" = "linux") {
  const s = stand(["1.0.0"], platform);
  s.reads.set("1.0.0", BEFORE);
  s.reads.set("2.0.0", schema);
  // 1.0.0's own program says the schema it reads, as `--back` asks it.
  writeFileSync(join(s.root, "1.0.0", "lib", "node"), standInNode("1.0.0", BEFORE));
  const path = seedRecord(s.home);
  const before = rowsAt(path);
  await installService(s, platform);
  s.engine = engineOn(s, "1.0.0");
  onTestFinished(() => s.held?.close());
  serve(s, systemPackage("2.0.0", platform === "darwin" ? "darwin-arm64" : SYSTEM, schema));
  return { s, path, before };
}

/** What the engine running now holds, read through its own connection. */
const heldRows = (s: Stand) => rowsOf(s.held!);

/**
 * The files in the home but the running engine's own write-ahead and shared-memory files, and the
 * list of the files the update wrote.
 */
const homeFiles = (s: Stand) =>
  readdirSync(s.home)
    .filter(
      (name) =>
        !["bots", "record.sqlite-wal", "record.sqlite-shm", WRITTEN_FILE, HOME_LOCK].includes(
          name,
        ) && !name.startsWith(".record-copy-id-"),
    )
    .sort();

/** What an app or a bot is answered for `update`, by what its program prints. */
const told = (s: Stand, change: Partial<UpdateOptions> = {}) =>
  runUpdate(s.options(["--json"], change)).then(
    () => outcomeOf(s.printed()),
    (error: unknown) => outcomeOf(refusalJson(error)),
  );

describe("#5164: an update that doesn't go through says what was the matter", () => {
  const FULL = Object.assign(new Error("ENOSPC: no space left on device, write"), {
    ...{ code: "ENOSPC", syscall: "write" },
  });
  const failed = (reason: string) => ({ result: "failed", reason });

  for (const [when, name] of [
    ["the package is downloaded", "package.tar.gz"],
    ["it is decompressed", "package.tar"],
  ] as const)
    it(`a disk that fills up while ${when} is a full disk, and nothing is changed`, async () => {
      const s = stand();
      serve(s, systemPackage("2.0.0"));
      const before = tree(s.root);
      onTestFinished(() => (switchSeam.beforeWrite = undefined));
      switchSeam.beforeWrite = (file) => {
        if (file.endsWith(`/${name}`)) throw FULL;
      };
      expect(await told(s)).toEqual(failed("disk-full"));
      expect(tree(s.root)).toEqual(before);
      expect([s.engine, s.service]).toEqual(["1.0.0", []]);
      // Any other error in the same place is the download's or the package's, as before.
      switchSeam.beforeWrite = (file) => {
        if (file.endsWith(`/${name}`)) throw new Error("another");
      };
      const other = name === "package.tar" ? "bad-package" : "bad-download";
      expect(await told(s)).toEqual(failed(other));
      switchSeam.beforeWrite = undefined;
      expect(await told(s)).toMatchObject({ result: "updated" });
    });

  it("unpacking that fails is a full disk only where less was free than the package holds", async () => {
    const s = stand();
    const archive = systemPackage("2.0.0");
    serve(s, archive);
    const holds = gunzipSync(archive).length;
    const before = tree(s.root);
    const { run } = s.options();
    /** `tar` as it ends on a full disk: it says only that it failed. */
    const stops: UpdateRun = (command, options) =>
      command[0] === "tar"
        ? Promise.resolve({ code: 1, stdout: "", stderr: "" })
        : run(command, options);
    expect(await told(s, { run: stops, free: () => holds - 1 })).toEqual(failed("disk-full"));
    // A broken package on a nearly full disk that still had the room for it.
    expect(await told(s, { run: stops, free: () => holds })).toEqual(failed("bad-package"));
    const unsaid = () => {
      throw new Error("The system does not say.");
    };
    expect(await told(s, { run: stops, free: unsaid })).toEqual(failed("bad-package"));
    expect(tree(s.root)).toEqual(before);
    // One that unpacks whole all the same is used, whatever the system said was free.
    expect(await told(s, { free: () => 0 })).toMatchObject({ result: "updated" });
  });

  it("a full disk at any other file is that too, a file that can't be changed is told as that, and an error that is no file's is neither", async () => {
    for (const [error, reason] of [
      [FULL, "disk-full"],
      [Object.assign(new Error("over"), { code: "EDQUOT", syscall: "write" }), "disk-full"],
      [Object.assign(new Error("no"), { code: "EACCES", syscall: "rename" }), "failed"],
      [Object.assign(new Error("no"), { code: "ENOENT", syscall: "spawn tar" }), "unexpected"],
      [new TypeError("A fault of the program's own."), "unexpected"],
    ] as const) {
      const s = stand();
      serve(s, systemPackage("2.0.0"));
      expect(await told(s, { run: () => Promise.reject(error) }), error.message).toEqual(
        failed(reason),
      );
      expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    }
  });

  it("the terminal says what to do about a full disk and an error that is no file's", async () => {
    for (const [error, line] of [
      [
        FULL,
        "There is not enough free space on this computer for the update. Make some room, then run this again.",
      ],
      [
        new Error("A fault of the program's own."),
        "Something went wrong, and the update was not finished. Run this again in a minute.",
      ],
    ] as const) {
      const s = stand();
      serve(s, systemPackage("2.0.0"));
      const options = s.options([], { run: () => Promise.reject(error) });
      await expect(runUpdate(options)).rejects.toThrow(line);
    }
  });
});

describe("#5167: what an update leaves about how it ended", () => {
  const at = expect.any(Number);
  const MOVED = { from: "1.0.0", to: "2.0.0" };
  const said = (s: Stand) => lastUpdateOf(s.root, s.home);
  /** With its service, and 2.0.0 offered. */
  async function offered() {
    const s = stand();
    await installService(s);
    serve(s, systemPackage("2.0.0"));
    return s;
  }
  /** The run is killed once it has asked for something it never gets; its lock is left. */
  const killedAt = (s: Stand, change: (reached: () => void) => Partial<UpdateOptions>) =>
    new Promise<void>((resolve) => void s.update(["--home", s.home, "--json"], change(resolve)));
  const inDownload = (s: Stand) => (reached: () => void) => {
    const { fetch } = s.options();
    const stops: UpdateFetch = (url, init) =>
      url === PACKAGE ? (reached(), new Promise(() => {})) : fetch(url, init);
    return { fetch: stops };
  };
  const inRestart = (s: Stand) => (reached: () => void) => ({
    service: {
      ...{ unitFolder: s.unitFolder, uid: 501 },
      starter: () => (reached(), new Promise<ServiceRun>(() => {})),
    },
  });

  it("#5167: one that went through, with its versions and times and nothing else, for the person alone", async () => {
    const s = await offered();
    const before = Date.now();
    expect(said(s)).toBeUndefined();
    expect(await s.update(["--home", s.home, "--json"])).toBeUndefined();
    expect(said(s)).toEqual({ result: "updated", ...MOVED, begunAt: at, endedAt: at });
    const { begunAt, endedAt } = said(s)!;
    expect(begunAt).toBeGreaterThanOrEqual(before);
    expect(endedAt).toBeGreaterThanOrEqual(begunAt!);
    const file = join(s.root, LAST_UPDATE_FILE);
    expect(lstatSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ...said(s), home: s.home });
    expect(readdirSync(s.root).filter((name) => name.startsWith("."))).toEqual([]);
  });

  it("#5167: one with no service to restart is installed, and going back is told as that", async () => {
    const s = stand();
    serve(s, systemPackage("2.0.0"));
    await s.update(["--json"]);
    expect(said(s)).toMatchObject({ result: "installed", ...MOVED });
    await s.update(["--back", "--json"], { version: "2.0.0" });
    expect(said(s)).toMatchObject({ result: "back", from: "2.0.0", to: "1.0.0", endedAt: at });
  });

  it("#5167: each reason it didn't go through for, and the step it was at", async () => {
    const feedOf = (change: FeedChange) => (s: Stand) =>
      void serve(s, systemPackage("2.0.0"), change);
    const fails = (error: Error): Partial<UpdateOptions> => ({ run: () => Promise.reject(error) });
    const error = (code: string, syscall: string) =>
      Object.assign(new Error(code), { code, syscall });
    const cases: [string, string, ((s: Stand) => void) | undefined, Partial<UpdateOptions>?][] = [
      ["no-feed", "look", (s) => s.bodies.clear()],
      ["bad-signature", "look", (s) => s.bodies.set(`${FEED}.sig`, Buffer.from("no"))],
      [
        ...(["bad-feed", "look"] as const),
        (s) => {
          s.bodies.set(FEED, Buffer.from("{}"));
          s.bodies.set(`${FEED}.sig`, signature(Buffer.from("{}")));
        },
      ],
      ["no-file", "look", undefined, { arch: "riscv64" }],
      ["not-newer", "look", feedOf({ version: "0.9.0" })],
      ["bad-download", "download", (s) => s.bodies.delete(PACKAGE)],
      ["bad-package", "check", (s) => serve(s, Buffer.from("no package"))],
      ["busy", "look", (s) => mkdirSync(join(s.root, ".install-lock"))],
      ["disk-full", "check", undefined, fails(error("ENOSPC", "write"))],
      ["failed", "check", undefined, fails(error("EACCES", "rename"))],
      ["unexpected", "check", undefined, fails(new TypeError("A fault of its own."))],
    ];
    for (const [reason, step, arrange, change] of cases) {
      const s = await offered();
      arrange?.(s);
      expect(await s.update(["--home", s.home, "--json"], change), reason).toBe(reason);
      expect(said(s), reason).toEqual({
        ...{ result: "failed", reason, step, from: "1.0.0", begunAt: at, endedAt: at },
        ...(step !== "look" && { to: "2.0.0" }),
      });
      expect(JSON.stringify(readLastUpdate(s.root))).not.toMatch(/EACCES|ENOSPC|fault|https/u);
    }
    const { s } = await migrating();
    const { needed } = roomFor(s.home);
    expect(await s.update(["--json"], { free: () => needed - 5 })).toBe("no-room");
    expect(said(s)).toMatchObject({ result: "failed", reason: "no-room", step: "check" });
    expect(said(s)!.missing).toBeGreaterThan(0);
  });

  it("#5167: one whose new version didn't start is told by the version it went back to", async () => {
    const s = await offered();
    s.up = (version) => version === "1.0.0";
    expect(await s.update(["--home", s.home, "--json"])).toBe("rolled-back");
    expect(said(s)).toEqual({ result: "rolled-back", ...MOVED, begunAt: at, endedAt: at });
  });

  it("#5167: one that goes on is running, and once its program is gone it was cut off", async () => {
    const s = await offered();
    await killedAt(s, inDownload(s));
    // The lock names this process, which lives.
    expect(said(s)).toEqual({ result: "running", ...MOVED, begunAt: at });
    // Another home of the same program is told that one runs, and nothing of it.
    expect(lastUpdateOf(s.root, join(s.root, ".."))).toEqual({ result: "running" });
    // Nor is what an earlier run left, cut off, taken for this one's before it has left its own.
    const file = join(s.root, LAST_UPDATE_FILE);
    const own = readFileSync(file, "utf8");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(own), begunAt: 1 }));
    expect(said(s)).toEqual({ result: "running" });
    writeFileSync(file, own);
    // Only looked at: a gone run's lock is left where it is.
    writeFileSync(join(s.root, UPDATE_LOCK), "1\n");
    expect(said(s)).toEqual({ result: "cut-off", ...MOVED, begunAt: at });
    expect(readFileSync(join(s.root, UPDATE_LOCK), "utf8")).toBe("1\n");
    // The next one takes its place.
    expect(await s.update(["--home", s.home, "--json"])).toBeUndefined();
    expect(said(s)).toMatchObject({ result: "updated", ...MOVED });
  });

  it("#5711: a running update keeps its lock and its details across time zones", async ({
    skip,
  }) => {
    onTestFinished(() => void vi.unstubAllEnvs());
    vi.stubEnv("TZ", "America/New_York");
    const offset = new Date().getTimezoneOffset();
    const s = await offered();
    await killedAt(s, inDownload(s));
    for (const zone of ["UTC", "Asia/Kathmandu"]) {
      vi.stubEnv("TZ", zone);
      if (new Date().getTimezoneOffset() === offset) skip("The worker ignores changes to TZ");
      expect(await s.update(["--home", s.home, "--json"])).toBe("busy");
      expect(said(s)).toEqual({ result: "running", ...MOVED, begunAt: at });
    }
  });

  it("#5711: an older updater with a shifted start time still holds work until it decides", async () => {
    const s = await offered();
    await killedAt(s, inRestart(s));
    const started = processStartedAt(process.pid, "UTC")!;
    const lock = join(s.root, UPDATE_LOCK);
    for (const offset of [5 * 60, -345]) {
      writeFileSync(lock, `${process.pid} ${started + offset * 60_000}\n`);
      expect(mayRunWork(s.home, MOVED.to, s.root)).toBe(false);
      expect(existsSync(lock)).toBe(true);
      expect(readSwitch(s.home)?.to).toBe(MOVED.to);
      expect(said(s)).toEqual({ result: "running", ...MOVED, begunAt: at });
    }
  });

  it("#5167: one stopped in its switch is unfinished, also with nothing left of its start, until a run finishes or undoes it", async () => {
    for (const comesUp of [true, false]) {
      const s = await offered();
      await killedAt(s, inRestart(s));
      s.revive();
      const { begunAt } = readLastUpdate(s.root)!;
      expect(said(s)).toEqual({ result: "unfinished", ...MOVED, begunAt });
      // As an older version left it.
      const file = join(s.root, LAST_UPDATE_FILE);
      const kept = readFileSync(file);
      rmSync(file);
      expect(said(s)).toEqual({ result: "unfinished", ...MOVED, begunAt: at });
      writeFileSync(file, kept);
      s.up = (version) => comesUp || version === "1.0.0";
      await s.update(["--home", s.home, "--json"]);
      const result = comesUp ? "updated" : "rolled-back";
      expect(said(s)).toEqual({ result, ...MOVED, begunAt, endedAt: at });
    }
  });

  it("#5167: one killed after its restart, whose engine took over by itself, went through", async () => {
    const { s } = await migrating();
    s.killedAfter = (command) => command.includes("restart");
    void s.update(["--json"]);
    await s.killed;
    s.revive();
    expect(readSwitch(s.home)).toBeUndefined();
    expect(said(s)).toEqual({ result: "updated", ...MOVED, begunAt: at });
  });

  it("#5167: nothing is said once an install put a version in use, the same one too, or of another home's", async () => {
    const s = await offered();
    await s.update(["--home", s.home, "--json"]);
    expect(lastUpdateOf(s.root, join(s.root, ".."))).toBeUndefined();
    // As the install script leaves it: `current` alone, made anew.
    await new Promise((resolve) => setTimeout(resolve, 5));
    swapLink(s.root, "current", "2.0.0");
    expect(said(s)).toBeUndefined();
    swapLink(s.root, "current", "1.0.0");
    expect(said(s)).toBeUndefined();
  });

  it("#5167: a check, a refused going back and a second run leave it, and finding nothing newer ends a failed one", async () => {
    const s = await offered();
    s.bodies.delete(PACKAGE);
    await s.update(["--home", s.home, "--json"]);
    const failed = said(s);
    expect(failed).toMatchObject({ reason: "bad-download" });
    await s.update(["--check", "--json"]);
    expect(await s.update(["--back", "--json"])).toBe("no-previous");
    expect(said(s)).toEqual(failed);
    writeFileSync(join(s.root, UPDATE_LOCK), `${process.pid}\n`);
    expect(await s.update(["--home", s.home, "--json"])).toBe("busy");
    expect(said(s)).toEqual({ result: "running" });
    s.revive();
    expect(said(s)).toEqual(failed);
    serve(s, systemPackage("1.0.0"), { version: "1.0.0" });
    await s.update(["--home", s.home, "--json"]);
    expect(said(s)).toBeUndefined();
    // One that went through stays the last.
    serve(s, systemPackage("2.0.0"));
    await s.update(["--home", s.home, "--json"]);
    const through = said(s);
    await s.update(["--home", s.home, "--json"], { version: "2.0.0" });
    expect([through?.result, said(s)]).toEqual(["updated", through]);
  });

  it("#5167: an update goes through, or is refused, just the same where nothing can be left", async () => {
    for (const comesUp of [true, false]) {
      const s = await offered();
      // Neither written over nor removed.
      mkdirSync(join(s.root, LAST_UPDATE_FILE, "theirs"), { recursive: true });
      s.up = (version) => comesUp || version === "1.0.0";
      expect(await s.update(["--home", s.home, "--json"])).toBe(
        comesUp ? undefined : "rolled-back",
      );
      expect(s.engine).toBe(comesUp ? "2.0.0" : "1.0.0");
      expect(said(s)).toBeUndefined();
      expect(readdirSync(s.root).filter((name) => name.startsWith("."))).toEqual([]);
    }
  });

  it.skipIf(process.getuid?.() === 0)(
    "#5167: with a program folder it can't write to, an update is refused as before, and nothing is said",
    async () => {
      const s = await offered();
      chmodSync(s.root, 0o500);
      onTestFinished(() => chmodSync(s.root, 0o700));
      expect(await s.update(["--home", s.home, "--json"])).toBe("failed");
      expect(said(s)).toBeUndefined();
      expect([s.engine, s.service, s.fetched]).toEqual(["1.0.0", [], []]);
    },
  );
});

describe("an update that migrates the record", () => {
  it("50 to 51 failing before it opens: the old engine runs again on the record as it was", async () => {
    const { s, before } = await migrating();
    s.up = (version) => version === "1.0.0";
    expect(await s.update(["--json"])).toBe("rolled-back");
    // 2.0.0 copied the record, migrated it and ended before it committed; 1.0.0 put the copy back
    // at its own start.
    expect(s.engine).toBe("1.0.0");
    expect(s.refusedNewer).toEqual([]);
    expect(heldRows(s)).toEqual(before);
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    expect(existsSync(join(s.root, "previous"))).toBe(false);
    // 1.0.0 runs on a record it reads, so 2.0.0's folder goes, and the switch is retired.
    expect(names(s.root)).toEqual(["1.0.0", "current"]);
    expect(existsSync(join(s.home, SWITCH_FILE))).toBe(false);
    const [aside, ...more] = homeFiles(s).filter((name) => name.startsWith("record.after-"));
    expect(more).toEqual([]);
    expect(aside).toMatch(new RegExp(`^record\\.after-schema-${SCHEMA_VERSION}\\.until-`));
    // 7 days from the restore, which came once the update had waited for 2.0.0.
    expect(keptUntil(aside!)).toBeGreaterThan(KEPT_MS);
    expect(keptUntil(aside!)).toBeLessThanOrEqual(s.now + KEPT_MS);
    // Never stopped: one restart onto 2.0.0, and one back.
    expect(s.service.filter((command) => command.includes("stop"))).toEqual([]);
    expect(restarts(s)).toBe(2);
  });

  it("says to a person that the record was put back, and where the one 2.0.0 changed is", async () => {
    const { s } = await migrating();
    s.up = (version) => version === "1.0.0";
    const said = await runUpdate(s.options()).then(
      () => "",
      (error: Error) => error.message,
    );
    const [aside] = homeFiles(s).filter((name) => name.startsWith("record.after-"));
    expect(said).toBe(
      `2.0.0 could not start, so the engine is back on 1.0.0, the version it ran before. Its record was put back. The record 2.0.0 changed is kept in ${s.home} as ${aside} until ${readableDate(keptUntil(aside!)!)}.`,
    );
  });

  it("50 to 51 coming up: runs migrated and marked, with the one copy it made from before", async () => {
    const { s, path, before } = await migrating();
    expect(await s.update(["--json"])).toBeUndefined();
    expect(JSON.parse(s.printed())).toEqual({ updated: true, from: "1.0.0", to: "2.0.0" });
    expect(s.engine).toBe("2.0.0");
    expect(openedFor(s.held!)).toBe(SCHEMA_VERSION);
    s.held?.close();
    s.held = undefined;
    expect(schemaAt(path)).toBe(SCHEMA_VERSION);
    const [name, ...others] = homeFiles(s);
    expect(others).toEqual(["record.sqlite"]);
    expect(name).toBe(copyName(BEFORE, KEPT_MS));
    expect(rowsAt(join(s.home, name!))).toEqual(before);
    expect(lstatSync(join(s.home, name!)).mode & 0o777).toBe(0o600);
    expect(existsSync(join(s.home, SWITCH_FILE))).toBe(false);
  });

  it("51 to 51 is as before: no switch, nothing copied or put back", async () => {
    for (const comesUp of [true, false]) {
      const s = stand();
      s.reads.set("1.0.0", SCHEMA_VERSION);
      s.reads.set("2.0.0", SCHEMA_VERSION);
      seedRecord(s.home);
      await installService(s);
      s.engine = engineOn(s, "1.0.0");
      onTestFinished(() => s.held?.close());
      const before = heldRows(s);
      // 1.0.0's own first start migrated the record from before and kept a copy.
      const files = homeFiles(s);
      serve(s, systemPackage("2.0.0", SYSTEM, SCHEMA_VERSION));
      s.up = (version) => comesUp || version === "1.0.0";
      expect(await s.update(["--json"])).toBe(comesUp ? undefined : "rolled-back");
      expect(s.engine).toBe(comesUp ? "2.0.0" : "1.0.0");
      expect(restarts(s)).toBe(comesUp ? 1 : 2);
      // An update without a migration that comes up removes it; one that does not leaves it.
      expect(homeFiles(s)).toEqual(comesUp ? ["record.sqlite"] : files);
      expect(heldRows(s)).toEqual(before);
    }
  });

  it("#5164: says how much room is missing for the copy, and no other word has a number", async () => {
    const { s } = await migrating();
    const free = 1024 * 1024;
    const { needed } = roomFor(s.home);
    expect(await told(s, { free: () => free })).toEqual({
      ...{ result: "failed", reason: "no-room", missing: needed - free },
      // #8386: with both figures, as the disk gave them.
      room: { needed, free },
    });
    expect(await told(s, { free: () => needed - 1 })).toMatchObject({ missing: 1 });
    s.bodies.delete(FEED);
    expect(await told(s)).toEqual({ result: "failed", reason: "no-feed" });
  });

  it("without room for the copy, refuses before anything is switched or restarted", async () => {
    const { s, before } = await migrating();
    const tree0 = tree(s.root);
    const free = () => 1024 * 1024;
    expect(await s.update(["--json"], { free })).toBe("no-room");
    expect(s.service).toEqual([]);
    expect(s.engine).toBe("1.0.0");
    expect(tree(s.root)).toEqual(tree0);
    expect(heldRows(s)).toEqual(before);
    expect(homeFiles(s)).toEqual(["record.sqlite"]);
    expect(existsSync(join(s.home, SWITCH_FILE))).toBe(false);
    await expect(runUpdate(s.options([], { free }))).rejects.toThrow(
      /^2\.0\.0 changes the engine's record, and there is not room to keep a copy of it first: \d+ MB needed, 1 MB free\. Nothing is changed\.$/,
    );
  });

  it("when the new version can't make its copy, it holds the record closed and the old one runs it again as it was", async () => {
    const { s, before } = await migrating();
    // Something of another's where the copy goes: the copy fails, and nothing is migrated.
    const blocked = copyName(BEFORE, KEPT_MS);
    mkdirSync(join(s.home, blocked, "theirs"), { recursive: true });
    expect(await s.update(["--json"])).toBe("rolled-back");
    expect(s.engine).toBe("1.0.0");
    expect(heldRows(s)).toEqual(before);
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    expect(homeFiles(s)).toEqual([blocked, "record.sqlite"]);
    expect(readdirSync(join(s.home, blocked))).toEqual(["theirs"]);
    expect(existsSync(join(s.home, SWITCH_FILE))).toBe(false);
  });
});

describe("an engine judged running", () => {
  it("only once it has answered from one finished start for the whole settling", async () => {
    const s = stand();
    s.marks = true;
    await installService(s);
    const started = s.starts;
    serve(s, systemPackage("2.0.0"));
    let asked = 0;
    const options = s.options(["--json"]);
    const ask = options.ask;
    expect(
      await runUpdate({ ...options, ask: (home) => ((asked += 1), ask(home)) }).then(
        () => undefined,
      ),
    ).toBeUndefined();
    expect(JSON.parse(s.printed())).toEqual({ updated: true, from: "1.0.0", to: "2.0.0" });
    // One before the restart, which says no turn runs; then the first answer, and one every half
    // second for the 2 s the test's settling lasts.
    expect(asked).toBe(1 + 1 + 2000 / 500);
    expect(s.now).toBe(2000);
    expect(s.starts).toBe(started + 1);
  });

  it("rolls back a new version that answers once, then ends and is started again, and again", async () => {
    const s = stand();
    s.marks = true;
    await installService(s);
    s.lives = (version) => (version === "2.0.0" ? 1 : undefined);
    serve(s, systemPackage("2.0.0"));
    expect(await s.update(["--json"])).toBe("rolled-back");
    expect(s.engine).toBe("1.0.0");
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    expect(names(s.root)).toEqual(["1.0.0", "current"]);
  });

  it("never rolls back one that migrated and opened to apps, though it then ends again and again", async () => {
    const { s, path } = await migrating();
    s.marks = true;
    s.lives = (version) => (version === "2.0.0" ? 1 : undefined);
    expect(await s.update(["--json"])).toBeUndefined();
    expect(JSON.parse(s.printed())).toEqual({ updated: true, from: "1.0.0", to: "2.0.0" });
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    s.held?.close();
    s.held = undefined;
    expect(schemaAt(path)).toBe(SCHEMA_VERSION);
  });

  it("rolls back one that answers but whose start never finishes", async () => {
    const s = stand();
    await installService(s);
    serve(s, systemPackage("2.0.0"));
    const options = s.options(["--json"]);
    const ask = options.ask;
    const unfinished: UpdateOptions["ask"] = (home) =>
      ask(home).then((answer) =>
        answer.ok && answer.version === "2.0.0"
          ? { ...answer, start: "start-1", running: false }
          : answer,
      );
    await expect(runUpdate({ ...options, ask: unfinished })).rejects.toThrow(
      expect.objectContaining({ reason: "rolled-back" }),
    );
    expect(s.engine).toBe("1.0.0");
  });
});

describe("after an update that migrated the record", () => {
  it("--back refuses record-newer, changing nothing, and says what a person can do", async () => {
    const { s, path } = await migrating();
    expect(await s.update(["--json"])).toBeUndefined();
    s.service.length = 0;
    const tree0 = tree(s.root);
    const files = homeFiles(s);
    expect(await s.update(["--back", "--json"], { version: "2.0.0" })).toBe("record-newer");
    expect(s.service).toEqual([]);
    expect(s.engine).toBe("2.0.0");
    expect(tree(s.root)).toEqual(tree0);
    expect(homeFiles(s)).toEqual(files);
    const copy = copyName(BEFORE, KEPT_MS);
    await expect(runUpdate(s.options(["--back"], { version: "2.0.0" }))).rejects.toThrow(
      new Refusal(
        `Can't go back to 1.0.0: the update changed the engine's record, and 1.0.0 can't read it now. Nothing is changed; the engine stays on 2.0.0. To move off 2.0.0, update when a newer version is out. A copy of the record from before the update is kept in ${s.home} as ${copy} until ${readableDate(KEPT_MS)}.`,
        "record-newer",
      ),
    );
    s.held?.close();
    s.held = undefined;
    expect(schemaAt(path)).toBe(SCHEMA_VERSION);
  });

  it("goes on 2.0.0 again when the old version does not come back, keeping both versions and the switch", async () => {
    const { s } = await migrating();
    s.up = () => false;
    expect(await s.update(["--json"])).toBe("not-running");
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    expect(readlinkSync(join(s.root, "previous"))).toBe("1.0.0");
    expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
    // 1.0.0 put its record back, verified, before it failed: that switch is over.
    expect(readSwitch(s.home)).toBeUndefined();
    expect(lastUpdateOf(s.root, s.home)).toMatchObject({ result: "unfinished", to: "2.0.0" });
  });

  it("never lets the old version put back a copy that is not its switch's, and keeps 2.0.0 and the switch", async () => {
    const { s, path } = await migrating();
    s.up = (version) => version === "1.0.0";
    // The copy 2.0.0 made is gone by the time it is needed.
    s.onOpen = (_db, version) => {
      if (version === "2.0.0") removeCopiesForTest(s.home);
    };
    expect(await s.update(["--json"])).toBe("not-running");
    expect(s.refusedNewer).toContain("1.0.0");
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
    expect(readSwitch(s.home)).toMatchObject({ from: "1.0.0", to: "2.0.0" });
    expect(lastUpdateOf(s.root, s.home)).toMatchObject({ result: "unfinished", to: "2.0.0" });
    s.held?.close();
    s.held = undefined;
    expect(schemaAt(path)).toBe(SCHEMA_VERSION);
  });

  it("#5673: goes back when only the copy's visible name was removed", async () => {
    const { s, before } = await migrating();
    s.up = (version) => version === "1.0.0";
    s.onOpen = (_db, version) => {
      if (version === "2.0.0") rmSync(join(s.home, readAttempt(s.home)!.copy));
    };
    expect(await s.update(["--json"])).toBe("rolled-back");
    expect(s.engine).toBe("1.0.0");
    expect(heldRows(s)).toEqual(before);
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    expect(readSwitch(s.home)).toBeUndefined();
  });

  it("when 2.0.0 commits just as the update gives up on it, never puts it back: current goes to 2.0.0", async () => {
    const { s, path } = await migrating();
    // Still closed when the update has waited all it waits; it commits just before the restart
    // that sends the engine back takes effect.
    s.slow = (version) => version === "2.0.0";
    s.commitsLate = true;
    expect(await s.update(["--json"])).toBeUndefined();
    expect(JSON.parse(s.printed())).toEqual({ updated: true, from: "1.0.0", to: "2.0.0" });
    expect(s.engine).toBe("2.0.0");
    expect(homeFiles(s).filter((name) => name.startsWith("record.after-"))).toEqual([]);
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
    s.held?.close();
    s.held = undefined;
    expect(schemaAt(path)).toBe(SCHEMA_VERSION);
  });

  it("a second update after one that committed copies the record as it is then", async () => {
    const { s } = await migrating();
    expect(await s.update(["--json"])).toBeUndefined();
    // 3.0.0 reads the same schema: nothing is copied, and the copy kept goes once it is up.
    s.reads.set("3.0.0", SCHEMA_VERSION);
    serve(s, systemPackage("3.0.0", SYSTEM, SCHEMA_VERSION), { version: "3.0.0" });
    expect(await s.update(["--json"], { version: "2.0.0" })).toBeUndefined();
    expect(s.engine).toBe("3.0.0");
    expect(homeFiles(s)).toEqual(["record.sqlite"]);
  });
});

describe("#5907: an update waits as long as the new version's one start goes on", () => {
  const MINUTE = 60_000;
  const UPTO = UPDATE_WAITS.up / MINUTE;

  /**
   * 1.0.0 with its record, and 2.0.0 offered, which answers nothing after its restart but what
   * `says` gives, until it commits `commitsAt` minutes later. `pid`: the process the service
   * manager names then, by its minutes; `null` while none runs, undefined where it says none.
   */
  async function long(
    platform: "linux" | "darwin",
    {
      commitsAt = Infinity,
      pid = () => 200,
      says = () => undefined,
      look = () => {},
    }: {
      commitsAt?: number;
      pid?: (minutes: number) => number | null | undefined;
      says?: (minutes: number) => ControlAnswer | undefined;
      look?: (minutes: number, s: Stand) => void;
    } = {},
  ) {
    const { s, before } = await migrating(SCHEMA_VERSION, platform);
    s.slow = (version) => version === "2.0.0";
    /** When each restart was, by the stand's clock. */
    const at: number[] = [];
    const minutes = () => (s.now - at[0]!) / MINUTE;
    /** How the service's own program says it. */
    const named = (id: number | null | undefined) =>
      platform === "linux"
        ? `LoadState=loaded\nActiveState=${id === null ? "activating" : "active"}\nUnitFileState=enabled\n${id === undefined ? "" : `MainPID=${id ?? 0}\n`}`
        : `gui/501/dev.clawtrate.engine = {\n\tactive count = 1\n\tstate = ${id === null ? "spawn scheduled" : "running"}\n${id ? `\tpid = ${id}\n` : ""}\tlast exit code = 0\n}\n`;
    const engine = s.starter;
    s.starter = (command) => {
      if (command[2] === "show" || command[1] === "print") {
        const id = at.length === 0 ? 100 : at.length === 1 ? pid(minutes()) : 300;
        return Promise.resolve({ code: 0, stdout: named(id), stderr: "" });
      }
      if (command.includes("restart") || command[1] === "kickstart") at.push(s.now);
      return engine(command);
    };
    const { ask } = s.options();
    const update = () =>
      s.update(["--json"], {
        // The update's own waits, on the stand's clock.
        waits: {},
        ask: (home, waiting) => {
          if (at.length === 1 && s.settling !== undefined) {
            look(minutes(), s);
            if (minutes() < commitsAt) {
              const said = says(minutes());
              return said === undefined
                ? Promise.reject(new NoEngineError("no socket"))
                : Promise.resolve(said);
            }
            commit(s, s.held!, s.settling);
            s.engine = s.settling;
            s.settling = undefined;
          }
          return ask(home, waiting);
        },
      });
    /** How many minutes after its restart 2.0.0 was given up on. */
    const gaveUpAfter = () => (at[1]! - at[0]!) / MINUTE;
    return { s, before, update, minutes, gaveUpAfter };
  }
  /** The engine runs on 1.0.0 again, its record as it was. */
  const back = ({ s, before }: { s: Stand; before: unknown }) => {
    expect(s.engine).toBe("1.0.0");
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    expect(heldRows(s)).toEqual(before);
  };
  const settling = {
    ok: false,
    reason: "settling",
    version: "2.0.0",
    start: "start-2",
  } as ControlAnswer;

  for (const platform of ["linux", "darwin"] as const) {
    it(`#5907: a start that goes on is waited for past the minute, and the update goes through, on ${platform}`, async () => {
      for (const commitsAt of [0.5, UPTO + 1, 12, 19]) {
        const t = await long(platform, { commitsAt });
        expect(await t.update()).toBeUndefined();
        expect(t.s.engine).toBe("2.0.0");
        expect(t.minutes()).toBeGreaterThanOrEqual(commitsAt);
        expect(t.minutes()).toBeLessThan(commitsAt + 0.1);
        expect(openedFor(t.s.held!)).toBe(SCHEMA_VERSION);
      }
    });

    it(`#5907: once that start has ended, the engine goes back, also when the system began it again, on ${platform}`, async () => {
      for (const after of [null, 201]) {
        // Within the minute the wait is what it was: another start may still come up in it.
        for (const [endsAt, upTo] of [
          [0.2, UPTO],
          [5, 5],
        ] as const) {
          const t = await long(platform, { pid: (now) => (now < endsAt ? 200 : after) });
          expect(await t.update()).toBe("rolled-back");
          expect(t.gaveUpAfter()).toBeGreaterThanOrEqual(upTo);
          expect(t.gaveUpAfter()).toBeLessThan(upTo + 0.1);
          back(t);
        }
      }
    });

    it(`#5907: where the system doesn't name the process, a minute is what a start has, and the service's log says so, on ${platform}`, async () => {
      const t = await long(platform, { pid: () => undefined });
      const log = join(t.s.home, "service.log");
      writeFileSync(log, "before\n");
      expect(await t.update()).toBe("rolled-back");
      expect(t.gaveUpAfter()).toBe(UPTO);
      expect(readFileSync(log, "utf8")).toBe(
        "before\nThe update could not read the engine's process from the service manager, so each start has 60 seconds to come up.\n",
      );
      back(t);
    });
  }

  it("#5907: a start that comes up after another one ended counts within the minute", async () => {
    const t = await long("linux", { commitsAt: 0.8, pid: (now) => (now < 0.3 ? 200 : 201) });
    expect(await t.update()).toBeUndefined();
    expect(t.s.engine).toBe("2.0.0");
  });

  it("#5907: a start that never answers has 20 minutes, and one that answered a minute from then", async () => {
    const silent = await long("linux");
    expect(await silent.update()).toBe("rolled-back");
    expect(silent.gaveUpAfter()).toBeGreaterThanOrEqual(20);
    expect(silent.gaveUpAfter()).toBeLessThan(20.1);
    back(silent);

    for (const answers of [settling, { ok: true, version: "2.0.0", running: false } as const]) {
      const t = await long("linux", { says: (now) => (now >= 7 ? answers : undefined) });
      expect(await t.update()).toBe("rolled-back");
      expect(t.gaveUpAfter()).toBeGreaterThanOrEqual(7 + UPTO);
      expect(t.gaveUpAfter()).toBeLessThan(7 + UPTO + 0.1);
      back(t);
    }
  });

  it("#5907: one that holds its record closed after a long start is sent back at once", async () => {
    const held = { ok: false, reason: "held", version: "2.0.0" } as ControlAnswer;
    const t = await long("linux", { says: (now) => (now >= 6 ? held : undefined) });
    expect(await t.update()).toBe("rolled-back");
    expect(t.gaveUpAfter()).toBeGreaterThanOrEqual(6);
    expect(t.gaveUpAfter()).toBeLessThan(6.1);
    back(t);
  });

  it("#5907: past the minute, two looks without a word of the process don't end the wait, and three in a row do", async () => {
    // Every two seconds one look, from five minutes on.
    const without = (looks: number) => (now: number) =>
      now >= 5 && now < 5 + (looks * 2 - 1) / 60 ? undefined : 200;
    const goesOn = await long("linux", { commitsAt: 8, pid: without(2) });
    expect(await goesOn.update()).toBeUndefined();
    const ends = await long("linux", { commitsAt: 8, pid: without(3) });
    expect(await ends.update()).toBe("rolled-back");
    expect(ends.gaveUpAfter()).toBeLessThan(5.2);
  });

  it("#5907: a computer asleep during the wait has not waited, and both of the update's locks stay new", async () => {
    let asleep = false;
    const ages: number[] = [];
    const t = await long("linux", {
      commitsAt: 3 * 60,
      look: (now, s) => {
        const locks = [UPDATE_LOCK, ".install-lock"].map((name) => join(s.root, name));
        if (now >= 3 && !asleep) {
          asleep = true;
          // Nearly three hours: the clock has moved on, and the locks are as old.
          s.now += 170 * MINUTE;
          const then = new Date(Date.now() - 170 * MINUTE);
          for (const lock of locks) utimesSync(lock, then, then);
        } else if (now >= 175)
          ages.push(...locks.map((lock) => Date.now() - statSync(lock).mtimeMs));
      },
    });
    expect(await t.update()).toBeUndefined();
    expect(t.s.engine).toBe("2.0.0");
    expect(ages.length).toBeGreaterThan(0);
    expect(Math.max(...ages)).toBeLessThan(MINUTE);
  });

  it("#5907: an update killed in its long wait is no longer said to run, though it left its lock and no end", async () => {
    const results: unknown[] = [];
    const t = await long("linux", {
      commitsAt: 9,
      look: (now, s) => {
        if (now < 8 || results.length > 0) return;
        const lock = join(s.root, UPDATE_LOCK);
        const own = readFileSync(lock, "utf8");
        results.push(lastUpdateOf(s.root, s.home)?.result);
        // As a killed run leaves it: the lock names a program that is gone.
        writeFileSync(lock, "1\n");
        results.push(lastUpdateOf(s.root, s.home)?.result);
        writeFileSync(lock, own);
      },
    });
    expect(await t.update()).toBeUndefined();
    expect(results).toEqual(["running", "unfinished"]);
  });

  it("#5907: going back waits as long for the version before, which copies the record again", async () => {
    const t = await long("linux", { pid: () => null });
    const { ask } = t.s.options();
    let backAt: number | undefined;
    const answer = await t.s.update(["--json"], {
      waits: {},
      ask: (home, waiting) => {
        if (t.s.engine === "1.0.0" && restarts(t.s) === 2) {
          backAt ??= t.s.now;
          if (t.s.now < backAt + 9 * MINUTE) return Promise.reject(new NoEngineError("no socket"));
        }
        // 2.0.0 never answers, as it has ended.
        return t.s.settling === undefined
          ? ask(home, waiting)
          : Promise.reject(new NoEngineError(""));
      },
    });
    expect(answer).toBe("rolled-back");
    expect(t.s.now - backAt!).toBeGreaterThanOrEqual(9 * MINUTE);
    back(t);
  });
});

/** Removes the copies in `home` by both their names, as something other than the update might. */
function removeCopiesForTest(home: string): void {
  for (const name of readdirSync(home)) {
    if (/^(?:record\.before-schema|\.record-copy-id)-/.test(name)) rmSync(join(home, name));
  }
}

describe("an update that migrates, killed part-way", () => {
  /** The next run is the program `current` names, and the feed offers nothing newer. */
  function nextRun(s: Stand) {
    const version = readlinkSync(join(s.root, "current"));
    serve(s, tarOf(packageItems(version)), { version });
    return version;
  }

  it("right after its one restart: the service manager starts 2.0.0 all the same", async () => {
    for (const platform of ["linux", "darwin"] as const) {
      const { s } = await migrating(SCHEMA_VERSION, platform);
      if (platform === "darwin") launchd(s);
      s.killedAfter = (command) => command.includes("restart") || command[1] === "kickstart";
      void s.update(["--json"]);
      await s.killed;
      expect(s.engine).toBe("2.0.0");
      expect(openedFor(s.held!)).toBe(SCHEMA_VERSION);
      // It committed by itself, and retired its switch.
      expect(existsSync(join(s.home, SWITCH_FILE))).toBe(false);
      expect(s.service.filter((command) => command.includes("bootout"))).toEqual([]);
    }
  });

  it("after pointing current, before its restart: the next run restarts onto 2.0.0", async () => {
    const { s } = await migrating();
    writeSwitch({ from: "1.0.0", to: "2.0.0", kept: undefined, home: s.home, schema: BEFORE });
    mkdirSync(join(s.root, "2.0.0", "lib"), { recursive: true });
    writeFileSync(join(s.root, "2.0.0", "lib", "node"), standInNode("2.0.0", SCHEMA_VERSION), {
      mode: 0o755,
    });
    writeFileSync(join(s.root, "2.0.0", "lib", "engine.mjs"), "");
    swapLink(s.root, "previous", "1.0.0");
    swapLink(s.root, "current", "2.0.0");
    // 1.0.0 still runs, on its own record.
    expect(s.engine).toBe("1.0.0");
    const version = nextRun(s);
    expect(await s.update(["--json"], { version })).toBeUndefined();
    expect(s.engine).toBe("2.0.0");
    expect(openedFor(s.held!)).toBe(SCHEMA_VERSION);
    expect(existsSync(join(s.home, SWITCH_FILE))).toBe(false);
  });

  /** A crash after migration, and the update that requested that start killed as well. */
  async function interrupted() {
    const { s, before } = await migrating();
    s.up = (version) => version === "1.0.0";
    s.killedAfter = (command) => command.includes("restart");
    void s.update(["--json"]);
    await s.killed;
    s.revive();
    expect(s.engine).toBeUndefined();
    const version = nextRun(s);
    const path = join(s.home, "record.sqlite");
    expect(schemaAt(path)).toBe(SCHEMA_VERSION);
    return { s, path, before, resume: () => s.update(["--json"], { version }) };
  }

  for (const platform of ["darwin", "linux"] as const) {
    it(`#7462: Go back after an interrupted update could not copy the chats on ${platform}`, async () => {
      const { s, before } = await migrating(SCHEMA_VERSION, platform);
      if (platform === "darwin") launchd(s);
      const blocked = join(s.home, copyName(BEFORE, KEPT_MS));
      mkdirSync(blocked);
      s.killedAfter = (command) => command.includes("restart") || command[1] === "kickstart";
      void s.update(["--json"]);
      await s.killed;
      s.revive();
      expect(s.heldOn).toEqual({ version: "2.0.0", schema: BEFORE });
      expect(() => takeHomeLock(s.home)).toThrow();
      expect(heldRows(s)).toEqual(before);
      // A service that dies after answering could be launched again before current moves.
      // No second migration may start, even after the held process lets go.
      switchSeam.betweenLinks = () => {
        expect(s.heldOn?.schema).toBe(BEFORE);
        if (platform === "darwin") return;
        stopEngine(s);
        s.heldOn = undefined;
        rmdirSync(blocked);
        expect(() =>
          openForStart(s.home, { version: "2.0.0", root: s.root, now: s.now }),
        ).toThrow();
      };
      onTestFinished(() => (switchSeam.betweenLinks = undefined));
      // The app asks for JSON. A person in Terminal asks for the sentence.
      const app = platform === "darwin";
      const args = app ? ["--back", "--json"] : ["--back"];
      expect(await s.update(args, { version: "2.0.0" })).toBeUndefined();
      if (app) expect(JSON.parse(s.printed())).toEqual({ back: true, from: "2.0.0", to: "1.0.0" });
      else expect(s.printed()).toContain("Now running 1.0.0");
      expect(s.engine).toBe("1.0.0");
      expect(heldRows(s)).toEqual(before);
      expect(readSwitch(s.home)).toBeUndefined();
      expect(readBack(s.home)).toBeUndefined();
    });
  }

  it("#7462: the next update puts the chats back before the old engine can start", async () => {
    const { s, path, before, resume } = await interrupted();
    const seen: unknown[] = [];
    const start = s.starter;
    const entry = realpathSync(join(s.root, "current", "lib", "engine.mjs"));
    const node = realpathSync(join(s.root, "current", "lib", "node"));
    let delayed: unknown;
    s.starter = (command) => {
      if (command.includes("restart")) {
        // Node resolved the entry before rollback. The service checks its folder afterwards.
        const version = "2.0.0";
        const root = serveProgramRoot(node, entry, version);
        try {
          const opened = openForStart(s.home, { version, now: s.now, ...(root && { root }) });
          opened.db.close();
          opened.lock.release();
        } catch (error) {
          delayed = error;
        }
      }
      return start(command);
    };
    switchSeam.betweenLinks = () => {
      seen.push(rowsAt(path), readAttempt(s.home));
      expect(() => takeHomeLock(s.home)).toThrow();
    };
    onTestFinished(() => (switchSeam.betweenLinks = undefined));
    expect(await resume()).toBe("rolled-back");
    expect(delayed).toEqual(new Error("The engine has returned to its previous version."));
    expect(seen).toEqual([before, undefined]);
    expect(s.engine).toBe("1.0.0");
    expect(heldRows(s)).toEqual(before);
    expect(readSwitch(s.home)).toBeUndefined();
  });

  it.each(["beforeReplace", "afterReplace"] as const)(
    "#7462: interrupted at %s, the next update still finds one whole record",
    async (at) => {
      const { s, path, before, resume } = await interrupted();
      const migrated = rowsAt(path);
      const starts = s.starts;
      const pending = readSwitch(s.home);
      restoreSeam[at] = () => {
        throw new Error("interrupted");
      };
      onTestFinished(() => (restoreSeam[at] = undefined));
      expect(await resume()).toBe("not-running");
      expect(s.starts).toBe(starts);
      expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
      expect(readlinkSync(join(s.root, "previous"))).toBe("1.0.0");
      expect(readSwitch(s.home)).toEqual(pending);
      expect(readBack(s.home)).toBeUndefined();
      expect(rowsAt(path)).toEqual(at === "beforeReplace" ? migrated : before);
      restoreSeam[at] = undefined;
      expect(await resume()).toBe("rolled-back");
      expect(heldRows(s)).toEqual(before);
    },
  );

  it("#7462: a busy checkpoint keeps the newest changes in place until the update can finish", async () => {
    const { s, path, resume, before } = await interrupted();
    const starts = s.starts;
    const migrated = rowsAt(path);
    const attempt = readAttempt(s.home);
    const { prepare } = DatabaseSync.prototype;
    const busy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (!sql.includes("wal_checkpoint")) return prepare.call(this, sql);
      return { get: () => ({ busy: 1, log: 4, checkpointed: 0 }) } as never;
    });
    try {
      expect(await resume()).toBe("not-running");
    } finally {
      busy.mockRestore();
    }
    expect(s.starts).toBe(starts);
    expect(readAttempt(s.home)).toEqual(attempt);
    expect(rowsAt(path)).toEqual(migrated);
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    expect(await resume()).toBe("rolled-back");
    expect(heldRows(s)).toEqual(before);
  });

  it.each(["busy", "missing copy", "opened"] as const)(
    "#7462: with the record %s the interrupted update leaves both versions and never starts the older one",
    async (why) => {
      const { s, path, resume } = await interrupted();
      if (why === "missing copy") removeCopiesForTest(s.home);
      if (why === "opened") {
        const db = new DatabaseSync(path);
        markOpened(db, SCHEMA_VERSION);
        db.close();
      }
      const saved = rowsAt(path);
      const starts = s.starts;
      const pending = readSwitch(s.home);
      const lock = why === "busy" ? takeHomeLock(s.home) : undefined;
      try {
        expect(await resume()).toBe("not-running");
      } finally {
        lock?.release();
      }
      expect(s.starts).toBe(starts);
      expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
      expect(readlinkSync(join(s.root, "previous"))).toBe("1.0.0");
      expect(readSwitch(s.home)).toEqual(pending);
      expect(readBack(s.home)).toBeUndefined();
      expect(rowsAt(path)).toEqual(saved);
    },
  );

  it("after pointing current back, before the restart, and its restore failing once: still a way back", async () => {
    const { s, before } = await migrating();
    s.up = (version) => version === "1.0.0";
    s.killedAfter = (command) => command.includes("restart");
    void s.update(["--json"]);
    await s.killed;
    s.revive();
    // As a run killed after pointing back leaves it: current at 1.0.0, nothing restarted.
    swapLink(s.root, "current", "1.0.0");
    rmSync(join(s.root, "previous"));
    // 1.0.0's first start can't read the copy, so its restore fails before anything moves.
    const copy = join(s.home, copyName(BEFORE, KEPT_MS));
    chmodSync(copy, 0o000);
    s.engine = engineOn(s, "1.0.0");
    expect(s.engine).toBeUndefined();
    // The switch, the copy and the version that reads the record are all still there.
    expect(readSwitch(s.home)).toMatchObject({ from: "1.0.0", to: "2.0.0" });
    expect(existsSync(copy)).toBe(true);
    expect(existsSync(join(s.root, "2.0.0"))).toBe(true);
    chmodSync(copy, 0o600);
    const version = nextRun(s);
    await s.update(["--json"], { version });
    expect(s.engine).toBe("1.0.0");
    expect(heldRows(s)).toEqual(before);
    expect(existsSync(join(s.home, SWITCH_FILE))).toBe(false);
  });
});

describe("an update ended after it put the new version in use, before the restart, asked of the engine that still runs", () => {
  /** Its run ends as it asks for the restart: 1.0.0 runs on, and nothing is left to download. */
  async function cutOff(s: Stand) {
    await new Promise<void>((resolve) => {
      const starter: Stand["starter"] = () => (resolve(), new Promise(() => {}));
      const service = { unitFolder: s.unitFolder, uid: 501, starter };
      void s.update(["--home", s.home, "--json"], { service });
    });
    s.revive();
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    expect(readSwitch(s.home)).toMatchObject({ from: "1.0.0", to: "2.0.0" });
    expect([s.engine, restarts(s)]).toEqual(["1.0.0", 0]);
    s.bodies.clear();
    s.fetched.length = 0;
  }
  async function ended() {
    const s = stand();
    await installService(s);
    serve(s, systemPackage("2.0.0"));
    await cutOff(s);
    return s;
  }

  it("#5119: the check offers the version already installed, and Update finishes it, with nothing fetched", async () => {
    const s = await ended();
    const before = tree(s.root);
    expect(await s.update(["--check", "--json"])).toBeUndefined();
    expect(outcomeOf(s.printed())).toEqual({
      result: "available",
      current: "1.0.0",
      newest: "2.0.0",
    });
    expect([tree(s.root), s.service]).toEqual([before, []]);
    expect(await s.update(["--home", s.home, "--json"])).toBeUndefined();
    expect(outcomeOf(s.printed())).toEqual({ result: "updated", from: "1.0.0", to: "2.0.0" });
    expect([s.engine, restarts(s)]).toEqual(["2.0.0", 1]);
    expect(readSwitch(s.home)).toBeUndefined();
    expect(readlinkSync(join(s.root, "previous"))).toBe("1.0.0");
    expect(s.fetched).toEqual([]);
  });

  it("#5119: when the new version doesn't come up, Update puts the engine back on the one before", async () => {
    const s = await ended();
    s.up = (version) => version === "1.0.0";
    expect(await s.update(["--home", s.home, "--json"])).toBe("rolled-back");
    expect([s.engine, restarts(s)]).toEqual(["1.0.0", 2]);
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    expect(readSwitch(s.home)).toBeUndefined();
  });

  it("#5119: one that changes the record is finished too, or leaves the record as it was", async () => {
    for (const comesUp of [true, false]) {
      const { s, before } = await migrating();
      s.up = (version) => comesUp || version === "1.0.0";
      await cutOff(s);
      expect(await s.update(["--home", s.home, "--json"])).toBe(
        comesUp ? undefined : "rolled-back",
      );
      expect(s.engine).toBe(comesUp ? "2.0.0" : "1.0.0");
      if (comesUp) expect(openedFor(s.held!)).toBe(SCHEMA_VERSION);
      else expect(heldRows(s)).toEqual(before);
      expect(existsSync(join(s.home, SWITCH_FILE))).toBe(false);
      expect(s.fetched).toEqual([]);
    }
  });

  it("#5119: Update waits for the bots at work before it restarts the engine, and not with now", async () => {
    for (const now of [false, true]) {
      const s = await ended();
      const ask = s.options().ask;
      /** The restarts and whether an install could begin, at each ask while 1.0.0 runs. */
      const seen: [number, boolean][] = [];
      const working: UpdateOptions["ask"] = async (home) => {
        const answer = await ask(home);
        if (!answer.ok || answer.version !== "1.0.0") return answer;
        seen.push([restarts(s), !existsSync(join(s.root, ".install-lock"))]);
        return { ...answer, turnsRunning: seen.length <= 3 };
      };
      const argv = ["--home", s.home, "--json", ...(now ? ["--now"] : [])];
      expect(await s.update(argv, { ask: working })).toBeUndefined();
      // The last ask of each is the finishing one's, which holds the installs off.
      const waited = Array.from({ length: now ? 0 : 4 }, () => [0, true]);
      expect(seen).toEqual([...waited, [0, false]]);
      expect([s.engine, restarts(s)]).toEqual(["2.0.0", 1]);
    }
  });

  it("#5119: a version an install put in use during that wait stays in use, and nothing restarts", async () => {
    const s = await ended();
    const ask = s.options().ask;
    cpSync(join(s.root, "2.0.0"), join(s.root, "3.0.0"), { recursive: true });
    const installs: UpdateOptions["ask"] = (home) => {
      swapLink(s.root, "current", "3.0.0");
      return ask(home);
    };
    expect(await s.update(["--home", s.home, "--json"], { ask: installs })).toBe("busy");
    expect(readlinkSync(join(s.root, "current"))).toBe("3.0.0");
    expect([s.engine, restarts(s)]).toEqual(["1.0.0", 0]);
  });

  it("#5144: such an end is told as cut off, and a file that can't be changed is still told as that", async () => {
    const s = await ended();
    expect(outcomeOf(s.printed())).toEqual({ result: "failed", reason: "cut-off" });
    const t = stand();
    await installService(t);
    serve(t, systemPackage("2.0.0"));
    // Something of another's where `previous` goes: that link can't be changed.
    mkdirSync(join(t.root, "previous", "theirs"), { recursive: true });
    const refused = await t.update(["--home", t.home, "--json"]);
    // As the program writes a refusal.
    expect(outcomeOf(`${t.printed()}{"refused":"${refused}"}\n`)).toEqual({
      result: "failed",
      reason: "failed",
    });
  });

  it("#5119: with no update to finish, both say that version runs at the engine's next start", async () => {
    // As an install leaves it, and as `update --back` does when it is ended there.
    for (const [from, to] of [
      ["1.0.0", "2.0.0"],
      ["2.0.0", "1.0.0"],
    ] as const) {
      const s = stand([from, to]);
      await installService(s);
      const back = { from, to, kept: undefined, home: s.home, schema: SCHEMA_VERSION };
      if (to === "1.0.0") writeSwitch(back);
      swapLink(s.root, "current", to);
      for (const argv of [["--check"], ["--home", s.home]]) {
        expect(await s.update([...argv, "--json"])).toBeUndefined();
        expect(outcomeOf(s.printed())).toEqual({ result: "updated", from, to });
      }
      expect(await s.update(["--back", "--json"])).toBe("busy");
      expect([s.engine, s.service, s.fetched]).toEqual([from, [], []]);
    }
  });

  it("#5119: an engine whose link names no version of a release is still not one from a release", async () => {
    const s = stand();
    mkdirSync(join(s.root, "2.0.0"));
    mkdirSync(join(s.root, "mine", "lib"), { recursive: true });
    for (const name of ["2.0.0", "mine", "gone"]) {
      swapLink(s.root, "current", name);
      expect(await s.update(["--check", "--json"])).toBe("not-packaged");
      expect(await s.update(["--json"])).toBe("not-packaged");
    }
    expect(s.fetched).toEqual([]);
  });
});

describe("putting the record back", () => {
  it("keeps devices removed and machines ended since, and moves the events' counter on", async () => {
    const { s } = await migrating();
    s.up = (version) => version === "1.0.0";
    // 2.0.0 migrates, and its start checks remove a device, pair another, end a machine and write
    // three events before it fails.
    s.onOpen = (db, version) => {
      if (version !== "2.0.0") return;
      db.exec(`DELETE FROM devices WHERE id = 'phone-2';
        INSERT INTO devices (id, name, scopes_json, token_hash, created_at, last_seen_at)
          VALUES ('phone-3', 'phone-3', '[]', 'hash-phone-3', 0, 0);
        INSERT INTO machines_ended (token_hash, id) VALUES ('hash-box', 'box-1');
        UPDATE sqlite_sequence SET seq = seq + 3 WHERE name = 'events';`);
    };
    const head = (db: DatabaseSync) =>
      Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'events'").get()?.seq);
    const headBefore = head(s.held!);
    expect(await s.update(["--json"])).toBe("rolled-back");
    const db = s.held!;
    expect(
      db
        .prepare("SELECT id FROM devices ORDER BY id")
        .all()
        .map((row) => row.id),
    ).toEqual(["phone-1"]);
    expect(
      db
        .prepare("SELECT id FROM machines_ended")
        .all()
        .map((row) => row.id),
    ).toEqual(["box-1"]);
    expect(head(db)).toBe(headBefore + 3);
  });
});

describe("the copy's date", () => {
  /** A day these tests' update runs on. */
  const MADE = Date.UTC(2026, 11, 16, 9, 15);

  it("is said to a person after an update that migrated: where the copy is and until when", async () => {
    const { s } = await migrating();
    s.now = MADE;
    expect(await s.update()).toBeUndefined();
    const name = copyName(BEFORE, MADE + KEPT_MS);
    expect(homeFiles(s)).toContain(name);
    expect(s.printed().trimEnd().split("\n").slice(-2)).toEqual([
      "Now running 2.0.0.",
      `A copy of the record from before the update is kept in ${s.home} as ${name} until ${readableDate(MADE + KEPT_MS)}.`,
    ]);
  });

  it("is when an update run removes the copy, if the engine has not already", async () => {
    const { s } = await migrating();
    s.now = MADE;
    expect(await s.update(["--json"])).toBeUndefined();
    const copies = () => homeFiles(s).filter((each) => each.startsWith("record.before-"));
    expect(copies()).toHaveLength(1);
    serve(s, tarOf(packageItems("2.0.0")), { version: "2.0.0" });
    // The engine stopped: one that runs holds the home, and removes the copy itself.
    stopEngine(s);
    s.now = MADE + KEPT_MS - 1;
    expect(await s.update(["--json"], { version: "2.0.0" })).toBeUndefined();
    expect(copies()).toHaveLength(1);
    s.now = MADE + KEPT_MS;
    expect(await s.update(["--json"], { version: "2.0.0" })).toBeUndefined();
    expect(copies()).toEqual([]);
    expect(homeFiles(s)).toEqual(["record.sqlite"]);
  });

  it("#5659: never makes an update run remove the copy a start not finished still needs", async () => {
    const { s } = await migrating();
    // 2.0.0 put in use with no switch, as an install does, copies and migrates the record, and
    // ends before it opens.
    s.now = MADE;
    cpSync(join(s.root, "1.0.0"), join(s.root, "2.0.0"), { recursive: true });
    swapLink(s.root, "current", "2.0.0");
    s.up = () => false;
    s.engine = engineOn(s, "2.0.0");
    const { copy, copyLink } = readAttempt(s.home)!;
    const others = othersKept(s.home, MADE + KEPT_MS);
    serve(s, tarOf(packageItems("2.0.0")), { version: "2.0.0" });
    const there = (names: string[]) => names.filter((name) => existsSync(join(s.home, name)));
    s.now = MADE + 60 * KEPT_MS;
    expect(await s.update(["--json"], { version: "2.0.0" })).toBeUndefined();
    expect(there([copy, copyLink!])).toEqual([copy, copyLink]);
    expect(there(others)).toEqual([]);
    // It opens at last, and is stopped: the next run takes the copy.
    s.up = () => true;
    s.engine = engineOn(s, "2.0.0");
    expect(s.engine).toBe("2.0.0");
    stopEngine(s);
    expect(await s.update(["--json"], { version: "2.0.0" })).toBeUndefined();
    expect(there([copy, copyLink!])).toEqual([]);
  });
});

describe("what --back says of the copy it can't go back to", () => {
  const MADE = Date.UTC(2026, 11, 16, 9, 15);
  const DATE = MADE + KEPT_MS;
  const until = readableDate(DATE);
  /** 2.0.0 put in use, its start copied and migrated the record at MADE, and ended before it opened. */
  async function unfinished() {
    const { s } = await migrating();
    s.now = MADE;
    cpSync(join(s.root, "1.0.0"), join(s.root, "2.0.0"), { recursive: true });
    swapLink(s.root, "current", "2.0.0");
    swapLink(s.root, "previous", "1.0.0");
    s.up = () => false;
    s.engine = engineOn(s, "2.0.0");
    return s;
  }
  async function finished() {
    const { s } = await migrating();
    s.now = MADE;
    expect(await s.update(["--json"])).toBeUndefined();
    return s;
  }
  /** Each state, how it is made, and what is said before the date and once it has passed. */
  const states: [string, () => Promise<Stand>, string, string | undefined][] = [
    ["a finished update", finished, ` until ${until}.`, undefined],
    [
      "a finished update that left a note nobody can read",
      async () => {
        const s = await finished();
        writeFileSync(join(s.home, ATTEMPT_FILE), "{");
        return s;
      },
      ` until ${until}.`,
      undefined,
    ],
    [
      "an update not finished",
      unfinished,
      `. It stays until this update finishes, and at least until ${until}.`,
      ". It stays until this update finishes.",
    ],
    [
      "an update whose engine is held closed",
      async () => {
        const s = await unfinished();
        s.heldOn = { version: "2.0.0", schema: SCHEMA_VERSION };
        s.lock = takeHomeLock(s.home);
        onTestFinished(() => s.lock?.release());
        return s;
      },
      `. It stays until this update finishes, and at least until ${until}.`,
      ". It stays until this update finishes.",
    ],
  ];
  for (const [state, make, before, after] of states) {
    it(`#5659: says how long it stays, by the clock: ${state}`, async () => {
      const s = await make();
      const name = copyName(BEFORE, DATE);
      const said = async (now: number) => {
        s.now = now;
        const error = await runUpdate(s.options(["--back"], { version: "2.0.0" })).catch(
          (refused: unknown) => refused,
        );
        expect(existsSync(join(s.home, name))).toBe(true);
        return (error as Refusal).message;
      };
      const refused =
        "Can't go back to 1.0.0: the update changed the engine's record, and 1.0.0 can't read it now. Nothing is changed; the engine stays on 2.0.0. To move off 2.0.0, update when a newer version is out.";
      const copy = ` A copy of the record from before the update is kept in ${s.home} as ${name}`;
      expect(await said(DATE - 1)).toBe(`${refused}${copy}${before}`);
      const passed = after === undefined ? refused : `${refused}${copy}${after}`;
      for (const now of [DATE, DATE + 60 * KEPT_MS]) expect(await said(now)).toBe(passed);
    });
  }
});

/** launchd as it is: `print` says a job not loaded is not there, `bootout` of one fails. */
function launchd(s: Stand) {
  const engine = s.starter;
  let loaded = true;
  s.starter = (command) => {
    if (command[1] === "print") {
      s.service.push([...command]);
      return Promise.resolve(
        loaded
          ? { code: 0, stdout: "\tstate = running\n", stderr: "" }
          : { code: 113, stdout: "", stderr: "Could not find service\n" },
      );
    }
    if (command[1] === "kickstart" && !loaded) {
      s.service.push([...command]);
      return Promise.resolve({ code: 113, stdout: "", stderr: "Could not find service\n" });
    }
    if (command[1] === "bootout") {
      if (!loaded) {
        s.service.push([...command]);
        return Promise.resolve({ code: 3, stdout: "", stderr: "Boot-out failed\n" });
      }
      loaded = false;
    }
    if (command[1] === "bootstrap") loaded = true;
    return engine(command);
  };
}

describe("a swap that fails", () => {
  for (const platform of ["linux", "darwin"] as const) {
    it(`leaves the engine running as it was and nothing pending, on ${platform}`, async () => {
      const { s, before } = await migrating(SCHEMA_VERSION, platform);
      if (platform === "darwin") launchd(s);
      const started = s.starts;
      // Something of another's where `previous` goes: the swap of that link fails.
      mkdirSync(join(s.root, "previous", "theirs"), { recursive: true });
      expect(await s.update(["--json"])).toBe("failed");
      expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
      expect(readdirSync(join(s.root, "previous"))).toEqual(["theirs"]);
      // Never restarted: the same start of 1.0.0 runs on.
      expect(s.engine).toBe("1.0.0");
      expect(s.starts).toBe(started);
      expect(heldRows(s)).toEqual(before);
      expect(existsSync(join(s.home, SWITCH_FILE))).toBe(false);
    });
  }
});

describe("a late commit with the run killed at its second restart", () => {
  for (const platform of ["linux", "darwin"] as const) {
    it(`keeps the version that reads the record linked, and the next run removes nothing, on ${platform}`, async () => {
      const { s, path } = await migrating(SCHEMA_VERSION, platform);
      if (platform === "darwin") launchd(s);
      // 2.0.0 is still closed when the update has waited all it waits, and commits just as the
      // restart that sends the engine back reaches it; the run is killed right after that restart.
      s.slow = (version) => version === "2.0.0";
      s.commitsLate = true;
      let restartsSeen = 0;
      s.killedAfter = (command) =>
        (command.includes("restart") || command[1] === "kickstart") && ++restartsSeen === 2;
      void s.update(["--json"]);
      await s.killed;
      // 1.0.0 found the record opened by 2.0.0, with the switch kept for it, and pointed current
      // there: 2.0.0 runs, and both versions are linked.
      expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
      expect(readlinkSync(join(s.root, "previous"))).toBe("1.0.0");
      expect(s.engine).toBe("2.0.0");
      expect(s.refusedNewer).toEqual([]);
      expect(openedFor(s.held!)).toBe(SCHEMA_VERSION);
      s.revive();
      // The next run, the program `current` names: nothing to finish, and nothing removed.
      serve(s, tarOf(packageItems("2.0.0")), { version: "2.0.0" });
      expect(await s.update(["--json"], { version: "2.0.0" })).toBeUndefined();
      expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
      expect(await s.update(["--back", "--json"], { version: "2.0.0" })).toBe("record-newer");
      expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
      s.held?.close();
      s.held = undefined;
      expect(schemaAt(path)).toBe(SCHEMA_VERSION);
    });
  }

  it("while the old version's restore still fails, the next run keeps every version and lets no other update start", async () => {
    const { s } = await migrating();
    s.up = (version) => version === "1.0.0";
    s.killedAfter = (command) => command.includes("restart");
    void s.update(["--json"]);
    await s.killed;
    s.revive();
    // As a run killed after pointing back leaves it, with 2.0.0 linked as previous.
    swapLink(s.root, "current", "1.0.0");
    swapLink(s.root, "previous", "2.0.0");
    // 1.0.0 can't read the copy, so its restore fails, again and again.
    chmodSync(join(s.home, copyName(BEFORE, KEPT_MS)), 0o000);
    onTestFinished(() => chmodSync(join(s.home, copyName(BEFORE, KEPT_MS)), 0o600));
    serve(s, tarOf(packageItems("1.0.0")), { version: "1.0.0" });
    expect(await s.update(["--json"], { version: "1.0.0" })).toBe("not-running");
    expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
    expect(readSwitch(s.home)).toMatchObject({ from: "1.0.0", to: "2.0.0" });
    expect(await s.update(["--back", "--json"], { version: "1.0.0" })).toBe("not-running");
    expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
  });
});

describe("a commit just before the update gives up on it, with `current` still at the new version", () => {
  /** The stand's own answers, but none from 2.0.0 reaches this run: it gives up on 2.0.0. */
  const deaf = (s: Stand): UpdateOptions["ask"] => {
    const ask = s.options().ask;
    return (home) =>
      s.engine === "2.0.0" ? Promise.reject(new NoEngineError("no socket")) : ask(home);
  };
  /** The feed, and every address, answering 503: nothing of the network is there. */
  const noNetwork = (s: Stand) => {
    s.bodies.clear();
    s.bodies.set(FEED, () => new Response(null, { status: 503 }));
  };

  for (const platform of ["linux", "darwin"] as const) {
    it(`sends the engine on to it again, and it runs with no network, the run killed at its second restart, on ${platform}`, async () => {
      const { s, path } = await migrating(SCHEMA_VERSION, platform);
      if (platform === "darwin") launchd(s);
      let restartsSeen = 0;
      s.killedAfter = (command) =>
        (command.includes("restart") || command[1] === "kickstart") && ++restartsSeen === 2;
      // 2.0.0 commits on its first start, and retires the switch, current naming it.
      void s.update(["--json"], { ask: deaf(s) });
      await s.killed;
      // 1.0.0 found the record opened by 2.0.0 and pointed current at it again: 2.0.0 runs it.
      expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
      expect(readlinkSync(join(s.root, "previous"))).toBe("1.0.0");
      expect(s.engine).toBe("2.0.0");
      expect(s.refusedNewer).toEqual([]);
      expect(openedFor(s.held!)).toBe(SCHEMA_VERSION);
      s.revive();
      noNetwork(s);
      expect(await s.update(["--json"], { version: "2.0.0" })).toBe("no-feed");
      expect(s.engine).toBe("2.0.0");
      expect(readSwitch(s.home)).toBeUndefined();
      expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
      s.held?.close();
      s.held = undefined;
      expect(schemaAt(path)).toBe(SCHEMA_VERSION);
    });

    it(`killed between the links that send it back: the version that reads the record stays linked and runs, on ${platform}`, async () => {
      const { s, path } = await migrating(SCHEMA_VERSION, platform);
      if (platform === "darwin") launchd(s);
      // The run ends there: nothing after it is done.
      switchSeam.betweenLinks = () => {
        s.dead = true;
        s.died();
        throw new Error("killed");
      };
      onTestFinished(() => (switchSeam.betweenLinks = undefined));
      void s.update(["--json"], { ask: deaf(s) });
      await s.killed;
      // One link moved, the run gone: the system starts the service again on what `current` names.
      s.engine = engineOn(s, readlinkSync(join(s.root, "current")));
      expect(s.engine).toBe("2.0.0");
      expect(s.refusedNewer).toEqual([]);
      s.revive();
      noNetwork(s);
      const version = readlinkSync(join(s.root, "current"));
      expect(await s.update(["--json"], { version })).toBe("no-feed");
      expect(s.engine).toBe("2.0.0");
      expect(readSwitch(s.home)).toBeUndefined();
      expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
      expect(readlinkSync(join(s.root, "previous"))).toBe("1.0.0");
      expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
      s.held?.close();
      s.held = undefined;
      expect(schemaAt(path)).toBe(SCHEMA_VERSION);
    });
  }
});

describe("an update never leaves the engine down", () => {
  it("restarts in one step, never booting the service out, coming up or going back, on macOS", async () => {
    for (const comesUp of [true, false]) {
      const s = stand(["1.0.0"], "darwin");
      await installService(s, "darwin");
      launchd(s);
      s.service.length = 0;
      s.up = (version) => comesUp || version === "1.0.0";
      serve(s, systemPackage("2.0.0", "darwin-arm64"));
      expect(await s.update(["--json"])).toBe(comesUp ? undefined : "rolled-back");
      expect(s.engine).toBe(comesUp ? "2.0.0" : "1.0.0");
      const target = "gui/501/dev.clawtrate.engine";
      const kickstart = ["launchctl", "kickstart", "-k", target];
      expect(s.service).toEqual(comesUp ? [kickstart] : [kickstart, kickstart]);
    }
  });

  it("killed right after the restart of an update that does not migrate: the next run finishes it, or undoes it", async () => {
    for (const comesUp of [true, false]) {
      const s = stand();
      await installService(s);
      s.up = (version) => comesUp || version === "1.0.0";
      serve(s, systemPackage("2.0.0"));
      s.killedAfter = (command) => command.includes("restart");
      void s.update(["--json"]);
      await s.killed;
      s.revive();
      // The switch is kept for the next run, which is the program `current` names.
      expect(readSwitch(s.home)).toMatchObject({ from: "1.0.0", to: "2.0.0", migrates: false });
      serve(s, tarOf(packageItems("2.0.0")), { version: "2.0.0" });
      const outcome = await s.update(["--json"], { version: "2.0.0" });
      expect(outcome).toBe(comesUp ? undefined : "rolled-back");
      expect(s.engine).toBe(comesUp ? "2.0.0" : "1.0.0");
      expect(readlinkSync(join(s.root, "current"))).toBe(comesUp ? "2.0.0" : "1.0.0");
      expect(readSwitch(s.home)).toBeUndefined();
    }
  });

  it("ignores a closed terminal and Ctrl-C for the whole switch, from before its first restart to its end", async () => {
    for (const comesUp of [true, false]) {
      const s = stand();
      await installService(s);
      s.up = (version) => comesUp || version === "1.0.0";
      serve(s, systemPackage("2.0.0"));
      const told: [boolean, number][] = [];
      await s.update(["--json"], { critical: (on) => told.push([on, s.service.length]) });
      expect(told).toEqual([
        [true, 0],
        [false, s.service.length],
      ]);
      expect(s.service.length).toBeGreaterThan(0);
    }
  });
});

describe("the restart and the bots' turns", () => {
  /** The stand's engine, which says on 1.0.0 whether a turn runs as `busy` says, each time asked. */
  const working = (s: Stand, busy: () => boolean): UpdateOptions["ask"] => {
    const ask = s.options().ask;
    return async (home) => {
      const answer = await ask(home);
      return answer.ok && answer.version === "1.0.0" ? { ...answer, turnsRunning: busy() } : answer;
    };
  };

  /**
   * The stand's engine on 1.0.0, answering each ask in turn as `said` says, a turn running or no
   * answer, then that none runs; `meanwhile` is told the number of each ask before it is answered.
   */
  const saying = (
    s: Stand,
    said: readonly ("busy" | "none")[],
    meanwhile: (asked: number) => void = () => {},
  ) => {
    let asked = 0;
    const ask = working(s, () => said[asked - 1] === "busy");
    return {
      ask: (async (home) => {
        if (s.engine === "1.0.0") {
          meanwhile(asked);
          asked += 1;
          if (said[asked - 1] === "none") throw new NoEngineError("no answer");
        }
        return ask(home);
      }) satisfies UpdateOptions["ask"],
      asked: () => asked,
    };
  };

  it("#2888: an update waits for the bots to finish their turns before it restarts the engine", async () => {
    const s = stand();
    await installService(s);
    serve(s, systemPackage("2.0.0"));
    // The restarts made by each time it was asked: a turn runs for the first three.
    const seen: number[] = [];
    const ask = working(s, () => seen.push(restarts(s)) <= 3);
    expect(await s.update([], { ask })).toBeUndefined();
    expect(seen).toEqual([0, 0, 0, 0]);
    expect(restarts(s)).toBe(1);
    expect(s.engine).toBe("2.0.0");
    expect(s.printed()).toContain(
      "Bots are working, so the restart waits up to 10 minutes for them to finish. To restart at once, press Ctrl-C and run clawtrate-engine update --now.\n",
    );
    expect(s.printed()).not.toContain("still working");
  });

  it("#4704: each ask of the wait says it is waiting, and an engine from before that is asked as before", async () => {
    const s = stand();
    await installService(s);
    serve(s, systemPackage("2.0.0"));
    let turns = 2;
    const busy = working(s, () => turns-- > 0);
    const marks: (true | undefined)[] = [];
    const ask: UpdateOptions["ask"] = (home, waiting) => {
      if (s.engine === "1.0.0") marks.push(waiting);
      return busy(home);
    };
    expect(await s.update([], { ask })).toBeUndefined();
    expect(marks).toEqual([true, true, true]);
    expect(s.engine).toBe("2.0.0");

    const t = stand();
    await installService(t);
    serve(t, systemPackage("2.0.0"));
    let older = 2;
    const plain = working(t, () => older-- > 0);
    const asked: (true | undefined)[] = [];
    const before: UpdateOptions["ask"] = async (home, waiting) => {
      if (t.engine !== "1.0.0") return plain(home);
      asked.push(waiting);
      return waiting ? { ok: false, reason: "unknown request" } : plain(home);
    };
    expect(await t.update([], { ask: before })).toBeUndefined();
    expect(asked).toEqual([true, undefined, true, undefined, true, undefined]);
    expect(t.printed()).toContain("Bots are working, so the restart waits");
    expect(t.engine).toBe("2.0.0");
  });

  it("#2888: an update restarts after 10 minutes with turns still running, and at once with --now", async () => {
    const s = stand();
    await installService(s);
    serve(s, systemPackage("2.0.0"));
    const asked: number[] = [];
    const ask = working(s, () => asked.push(s.now) > 0);
    expect(await s.update([], { ask })).toBeUndefined();
    expect(asked.at(-1)).toBeGreaterThanOrEqual(UPDATE_WAITS.turns);
    expect(restarts(s)).toBe(1);
    expect(s.engine).toBe("2.0.0");
    expect(s.printed()).toContain(
      "Bots are still working after 10 minutes, so the restart stops their turns.\n",
    );

    const t = stand();
    await installService(t);
    serve(t, systemPackage("2.0.0"));
    let looked = false;
    const busy = working(t, () => (looked = true));
    expect(await t.update(["--now", "--json"], { ask: busy })).toBeUndefined();
    expect(looked).toBe(false);
    expect(restarts(t)).toBe(1);
    expect(t.engine).toBe("2.0.0");
  });

  it("#2888: one or two missed answers do not end the wait for turns, and three in a row do", async () => {
    const cases: [readonly ("busy" | "none")[], number][] = [
      [["busy", "none", "none", "busy"], 5],
      [["busy", "none", "none", "none", "busy"], 4],
    ];
    for (const [said, asks] of cases) {
      const s = stand();
      await installService(s);
      serve(s, systemPackage("2.0.0"));
      const engine = saying(s, said);
      expect(await s.update([], { ask: engine.ask })).toBeUndefined();
      expect(engine.asked()).toBe(asks);
      expect(restarts(s)).toBe(1);
      expect(s.engine).toBe("2.0.0");
    }
  });

  it("#2888: a computer asleep during the wait has not waited, and the update's lock is fresh after it", async () => {
    const s = stand();
    await installService(s);
    serve(s, systemPackage("2.0.0"));
    const lock = join(s.root, UPDATE_LOCK);
    const engine = saying(s, ["busy", "busy", "busy", "busy"], (asked) => {
      if (asked !== 1) return;
      // Asleep for two hours: the clock has moved on, and the lock is as old.
      s.now += 2 * 60 * 60_000;
      const then = new Date(Date.now() - 2 * 60 * 60_000);
      utimesSync(lock, then, then);
    });
    const ages: number[] = [];
    const critical = (on: boolean) => void (on && ages.push(Date.now() - statSync(lock).mtimeMs));
    expect(await s.update([], { ask: engine.ask, critical })).toBeUndefined();
    expect(engine.asked()).toBe(5);
    expect(s.printed()).not.toContain("still working");
    expect(ages).toHaveLength(1);
    expect(ages[0]).toBeLessThan(60_000);
  });
});

describe("a switch an update left, with another version put in use since", () => {
  /**
   * Puts 3.0.0, which reads `reads`, in use and starts it, as a machines install and its service
   * restart do: `current` names it, `previous` and the home's notes are left as they were.
   */
  function thirdInUse(s: Stand, reads = SCHEMA_VERSION): void {
    // Once 30 minutes old, the install lock the killed update left is the install's to take over.
    rmSync(join(s.root, ".install-lock"), { recursive: true, force: true });
    mkdirSync(join(s.root, "3.0.0", "lib"), { recursive: true });
    mkdirSync(join(s.root, "3.0.0", "bin"), { recursive: true });
    writeFileSync(join(s.root, "3.0.0", "lib", "node"), standInNode("3.0.0", reads), {
      mode: 0o755,
    });
    writeFileSync(join(s.root, "3.0.0", "lib", "engine.mjs"), "");
    s.reads.set("3.0.0", reads);
    swapLink(s.root, "current", "3.0.0");
    s.marks = true;
    s.engine = engineOn(s, "3.0.0");
    expect(s.engine).toBe("3.0.0");
    expect(openedFor(s.held!)).toBe(SCHEMA_VERSION);
  }

  /** The feed offers `version`, which reads the record as it is. */
  function offer(s: Stand, version: string): void {
    s.reads.set(version, SCHEMA_VERSION);
    serve(s, systemPackage(version, SYSTEM, SCHEMA_VERSION), { version });
  }

  /** The notes an update keeps in the home, by the pair each names. */
  const notes = (s: Stand) => ({
    switch: readSwitch(s.home) && [readSwitch(s.home)!.from, readSwitch(s.home)!.to],
    back: readBack(s.home) && [readBack(s.home)!.from, readBack(s.home)!.to],
  });

  /**
   * An update 1.0.0 to 2.0.0 killed after its restart, 2.0.0 having migrated the record (to
   * `schema`, or not at all for `BEFORE`) and ended before it committed; then 3.0.0 in use.
   */
  async function leftBehind(schema = SCHEMA_VERSION) {
    const { s, path } = await migrating(schema);
    s.up = (version) => version !== "2.0.0";
    s.killedAfter = (command) => command.includes("restart");
    void s.update(["--json"]);
    await s.killed;
    s.revive();
    expect(s.engine).toBeUndefined();
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    expect(readSwitch(s.home)).toMatchObject({ from: "1.0.0", to: "2.0.0" });
    thirdInUse(s);
    return { s, path };
  }

  /**
   * An update 1.0.0 to 2.0.0 whose 2.0.0 committed just as the run gave up on it, the run killed
   * between the two links that send it back: the switch and its note of going back both there.
   * With `restarted`, the system then started 2.0.0 again, which retired the switch: the note alone.
   * Then 3.0.0 in use.
   */
  async function sentBack(restarted: boolean) {
    const { s, path } = await migrating();
    const ask = s.options().ask;
    const deaf: UpdateOptions["ask"] = (home) =>
      s.engine === "2.0.0" ? Promise.reject(new NoEngineError("no socket")) : ask(home);
    switchSeam.betweenLinks = () => {
      s.dead = true;
      s.died();
      throw new Error("killed");
    };
    onTestFinished(() => (switchSeam.betweenLinks = undefined));
    void s.update(["--json"], { ask: deaf });
    await s.killed;
    switchSeam.betweenLinks = undefined;
    s.revive();
    expect(readBack(s.home)).toMatchObject({ from: "1.0.0", to: "2.0.0" });
    expect(readSwitch(s.home)).toMatchObject({ from: "1.0.0", to: "2.0.0" });
    if (restarted) {
      s.engine = engineOn(s, readlinkSync(join(s.root, "current")));
      expect(s.engine).toBe("2.0.0");
      expect(readSwitch(s.home)).toBeUndefined();
    }
    thirdInUse(s);
    return { s, path };
  }

  const cases = [
    [
      "SWITCH, the update's new version uncommitted, 3.0.0 reading the same schema",
      () => leftBehind(),
    ],
    [
      "SWITCH of an update that did not migrate, 3.0.0 migrating to a newer schema than both",
      () => leftBehind(BEFORE),
    ],
    ["SWITCH and BACK, the update's new version committed", () => sentBack(false)],
    ["BACK alone, the update's new version committed", () => sentBack(true)],
  ] as const;

  for (const [state, made] of cases) {
    it(`#312: ${state}: update ends it once 3.0.0 answers committed, and goes on to 4.0.0`, async () => {
      const { s, path } = await made();
      expect(notes(s).switch ?? notes(s).back).toEqual(["1.0.0", "2.0.0"]);
      offer(s, "4.0.0");
      s.service.length = 0;
      expect(await s.update(["--json"], { version: "3.0.0" })).toBeUndefined();
      expect(JSON.parse(s.printed().trim().split("\n").at(-1)!)).toEqual({
        updated: true,
        from: "3.0.0",
        to: "4.0.0",
      });
      expect(notes(s)).toEqual({ switch: undefined, back: undefined });
      expect(s.engine).toBe("4.0.0");
      expect(restarts(s)).toBe(1);
      expect(readlinkSync(join(s.root, "current"))).toBe("4.0.0");
      expect(readlinkSync(join(s.root, "previous"))).toBe("3.0.0");
      expect(names(s.root)).toEqual(["3.0.0", "4.0.0", "current", "previous"]);
      s.held?.close();
      s.held = undefined;
      expect(schemaAt(path)).toBe(SCHEMA_VERSION);
    });
  }

  it("#312: says to a person that the update left behind is over, and keeps the copy from before it until it expires", async () => {
    const { s } = await leftBehind();
    const copy = join(s.home, copyName(BEFORE, KEPT_MS));
    expect(existsSync(copy)).toBe(true);
    offer(s, "3.0.0");
    const tree0 = tree(s.root);
    s.service.length = 0;
    expect(await s.update([], { version: "3.0.0" })).toBeUndefined();
    expect(s.printed()).toContain(
      "An update to 2.0.0 that did not finish is over: 3.0.0 was put in use since, and is running.",
    );
    expect(s.printed()).toContain("This engine is on 3.0.0, the newest version.");
    expect(notes(s)).toEqual({ switch: undefined, back: undefined });
    expect(s.service).toEqual([]);
    expect(s.engine).toBe("3.0.0");
    expect(existsSync(copy)).toBe(true);
    // Neither 3.0.0 nor `previous` moved; 2.0.0, which neither names, is tidied away.
    expect(tree0).toContain("2.0.0/");
    expect(tree(s.root)).toEqual(tree0.filter((line) => !line.startsWith("2.0.0")));
    expect(readlinkSync(join(s.root, "previous"))).toBe("1.0.0");
  });

  it("#312: --back after it refuses record-newer when the version kept from before can't read the record", async () => {
    const { s } = await leftBehind();
    s.service.length = 0;
    expect(await s.update(["--back", "--json"], { version: "3.0.0" })).toBe("record-newer");
    expect(notes(s)).toEqual({ switch: undefined, back: undefined });
    expect(s.service).toEqual([]);
    expect(s.engine).toBe("3.0.0");
    expect(readlinkSync(join(s.root, "current"))).toBe("3.0.0");
  });

  it("#312: --back after it goes back to the version kept from before when that one reads the record", async () => {
    const { s } = await sentBack(false);
    expect(readlinkSync(join(s.root, "previous"))).toBe("2.0.0");
    expect(await s.update(["--back", "--json"], { version: "3.0.0" })).toBeUndefined();
    expect(JSON.parse(s.printed().trim().split("\n").at(-1)!)).toEqual({
      back: true,
      from: "3.0.0",
      to: "2.0.0",
    });
    expect(s.engine).toBe("2.0.0");
    expect(notes(s)).toEqual({ switch: undefined, back: undefined });
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    expect(readlinkSync(join(s.root, "previous"))).toBe("3.0.0");
  });

  it("#312: an older version put in use again after it refuses the newer record, and moves no link", async () => {
    const { s, path } = await sentBack(false);
    offer(s, "3.0.0");
    expect(await s.update(["--json"], { version: "3.0.0" })).toBeUndefined();
    expect(notes(s)).toEqual({ switch: undefined, back: undefined });
    // An app at 1.0.0 sets the computer up again: no note sends the engine on to 2.0.0.
    s.refusedNewer.length = 0;
    swapLink(s.root, "current", "1.0.0");
    s.engine = engineOn(s, "1.0.0");
    expect(s.engine).toBeUndefined();
    expect(s.refusedNewer).toEqual(["1.0.0"]);
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    expect(schemaAt(path)).toBe(SCHEMA_VERSION);
    // 3.0.0 put in use once more opens the record as it left it.
    swapLink(s.root, "current", "3.0.0");
    s.engine = engineOn(s, "3.0.0");
    expect(s.engine).toBe("3.0.0");
    expect(openedFor(s.held!)).toBe(SCHEMA_VERSION);
  });

  /** A refusal that leaves everything as it was: links, folders, notes, copies and the engine. */
  async function refusedAsBefore(
    s: Stand,
    change: Partial<UpdateOptions> = {},
    argv: readonly string[] = ["--json"],
  ) {
    offer(s, "4.0.0");
    const tree0 = tree(s.root);
    const files = homeFiles(s);
    const notes0 = notes(s);
    const engine = s.engine;
    s.service.length = 0;
    s.fetched.length = 0;
    expect(await s.update(argv, { version: "3.0.0", ...change })).toBe("not-running");
    expect(s.service).toEqual([]);
    expect(s.fetched).toEqual([]);
    expect(s.engine).toBe(engine);
    expect(notes(s)).toEqual(notes0);
    expect(homeFiles(s)).toEqual(files);
    return tree0;
  }

  /** Stops the engine running now, as an engine that ended does. */
  const down = (s: Stand) => {
    s.held?.close();
    s.held = undefined;
    s.lock?.release();
    s.lock = undefined;
    s.engine = undefined;
  };

  for (const [state, made] of cases) {
    it(`#312: ${state}: update and --back still refuse while no engine answers`, async () => {
      const { s } = await made();
      down(s);
      const tree0 = await refusedAsBefore(s);
      expect(tree(s.root)).toEqual(tree0);
      expect(await refusedAsBefore(s, {}, ["--back", "--json"])).toEqual(tree0);
    });
  }

  it("#312: still refuses while 3.0.0 holds the record closed, or is still settling", async () => {
    const { s } = await leftBehind();
    down(s);
    s.heldOn = { version: "3.0.0", schema: SCHEMA_VERSION };
    let tree0 = await refusedAsBefore(s);
    expect(tree(s.root)).toEqual(tree0);
    s.heldOn = undefined;
    s.settling = "3.0.0";
    tree0 = await refusedAsBefore(s);
    expect(tree(s.root)).toEqual(tree0);
  });

  it("#312: still refuses an answer from another version, or one that does not say its start finished", async () => {
    const { s } = await leftBehind();
    const other: UpdateOptions["ask"] = () =>
      Promise.resolve({
        ok: true,
        version: "2.0.0",
        start: "start-x",
        running: true,
      } as ControlAnswer);
    let tree0 = await refusedAsBefore(s, { ask: other });
    expect(tree(s.root)).toEqual(tree0);
    const unfinished: UpdateOptions["ask"] = () =>
      Promise.resolve({
        ok: true,
        version: "3.0.0",
        start: "start-x",
        running: false,
      } as ControlAnswer);
    tree0 = await refusedAsBefore(s, { ask: unfinished });
    expect(tree(s.root)).toEqual(tree0);
    // An engine from before starts said whether they had finished: a process running is not a commit.
    s.marks = false;
    tree0 = await refusedAsBefore(s);
    expect(tree(s.root)).toEqual(tree0);
  });

  it("#312: still refuses when an install points current elsewhere while it asks, and keeps a switch that changed", async () => {
    const { s } = await leftBehind();
    const ask = s.options().ask;
    // An app at 1.0.0 sets the computer up again just as the engine answers.
    const reAdded: UpdateOptions["ask"] = (home) => {
      swapLink(s.root, "current", "1.0.0");
      return ask(home);
    };
    offer(s, "4.0.0");
    s.service.length = 0;
    expect(await s.update(["--json"], { version: "3.0.0", ask: reAdded })).toBe("not-running");
    expect(s.service).toEqual([]);
    expect(notes(s)).toEqual({ switch: ["1.0.0", "2.0.0"], back: undefined });
    expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "3.0.0", "current", "previous"]);
    swapLink(s.root, "current", "3.0.0");
    // Another switch written while it asks is never removed for the one it read.
    const rewritten: UpdateOptions["ask"] = (home) => {
      writeSwitch({
        from: "2.0.0",
        to: "3.0.0",
        kept: "1.0.0",
        home: s.home,
        schema: SCHEMA_VERSION,
      });
      return ask(home);
    };
    expect(await s.update(["--json"], { version: "3.0.0", ask: rewritten })).toBe("not-running");
    expect(notes(s)).toEqual({ switch: ["2.0.0", "3.0.0"], back: undefined });
    expect(names(s.root)).toEqual(["1.0.0", "2.0.0", "3.0.0", "current", "previous"]);
  });
});

describe("an install that adds this computer again while an update runs", () => {
  const INSTALLED_MEANWHILE =
    "Another version of this engine was installed while this update ran; it stays in use, and nothing more is changed.";

  /**
   * What adding this computer again from an app does to `<root>`, as `INSTALL_SCRIPT` in
   * `@clawtrate/machines` does: under its lock, a folder only one run can make, it puts `version`
   * in place and points `current` at it, and its service install then starts it.
   */
  function install(s: Stand, version: string): "installed" | "busy" {
    const lock = join(s.root, ".install-lock");
    try {
      mkdirSync(lock);
    } catch {
      return "busy";
    }
    mkdirSync(join(s.root, version, "lib"), { recursive: true });
    mkdirSync(join(s.root, version, "bin"));
    writeFileSync(join(s.root, version, "lib", "node"), standInNode(version, SCHEMA_VERSION), {
      mode: 0o755,
    });
    writeFileSync(join(s.root, version, "lib", "engine.mjs"), "");
    swapLink(s.root, "current", version);
    rmdirSync(lock);
    s.engine = version;
    return "installed";
  }

  /** 1.0.0 in use with 0.9.0 kept before it, its service installed, and 2.0.0 offered. */
  async function onFirst() {
    const s = stand(["1.0.0", "0.9.0"]);
    symlinkSync("0.9.0", join(s.root, "previous"));
    await installService(s);
    const archive = systemPackage("2.0.0");
    serve(s, archive);
    return { s, archive };
  }

  /** The install's 3.0.0 runs, kept on disk, with `previous` as it was and nothing restarted. */
  function installKept(s: Stand) {
    expect(readlinkSync(join(s.root, "current"))).toBe("3.0.0");
    expect(readlinkSync(join(s.root, "previous"))).toBe("0.9.0");
    expect(existsSync(join(s.root, "3.0.0", "lib", "node"))).toBe(true);
    expect(s.engine).toBe("3.0.0");
    expect(restarts(s)).toBe(0);
    expect(readSwitch(s.home)).toBeUndefined();
    expect(existsSync(join(s.root, ".install-lock"))).toBe(false);
  }

  it("#5069: one that lands during the download stays in use, and the update stops before it switches", async () => {
    const { s, archive } = await onFirst();
    let installed: string | undefined;
    s.bodies.set(PACKAGE, () => {
      installed = install(s, "3.0.0");
      return new Response(archive);
    });
    await expect(runUpdate(s.options())).rejects.toThrow(new Refusal(INSTALLED_MEANWHILE, "busy"));
    expect(installed).toBe("installed");
    installKept(s);
  });

  it("#5069: one that lands during the wait for bots stays in use, and the update stops before it switches", async () => {
    const { s } = await onFirst();
    const ask = s.options().ask;
    let installed: string | undefined;
    // A turn runs on 1.0.0 until the install starts 3.0.0, which runs none.
    const working: UpdateOptions["ask"] = async (home, waiting) => {
      const answer = await ask(home);
      if (waiting !== true || !answer.ok || answer.version !== "1.0.0") return answer;
      installed ??= install(s, "3.0.0");
      return { ...answer, turnsRunning: true };
    };
    await expect(runUpdate(s.options([], { ask: working }))).rejects.toThrow(
      new Refusal(INSTALLED_MEANWHILE, "busy"),
    );
    expect(installed).toBe("installed");
    expect(s.printed()).toContain("Bots are working");
    installKept(s);
  });

  it("#5069: one still under way when the update would switch stops the update, which changes nothing", async () => {
    const { s } = await onFirst();
    const lock = join(s.root, ".install-lock");
    const ask = s.options().ask;
    const underWay: UpdateOptions["ask"] = (home, waiting) => {
      if (waiting === true) mkdirSync(lock, { recursive: true });
      return ask(home);
    };
    await expect(runUpdate(s.options([], { ask: underWay }))).rejects.toThrow(
      new Refusal("An install of this engine is running; nothing is changed.", "busy"),
    );
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    expect(readlinkSync(join(s.root, "previous"))).toBe("0.9.0");
    expect(restarts(s)).toBe(0);
    expect(readSwitch(s.home)).toBeUndefined();
    expect(existsSync(lock)).toBe(true);
  });

  it("#5069: one that comes while the update switches is refused, and a lock a gone install left is taken over", async () => {
    const { s } = await onFirst();
    const lock = join(s.root, ".install-lock");
    mkdirSync(lock);
    const stale = new Date(Date.now() - 31 * 60_000);
    utimesSync(lock, stale, stale);
    const tried: string[] = [];
    const starter = s.starter;
    s.starter = (command) => {
      tried.push(install(s, "3.0.0"));
      return starter(command);
    };
    expect(await s.update()).toBeUndefined();
    expect(tried.length).toBeGreaterThan(0);
    expect(tried.every((result) => result === "busy")).toBe(true);
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    expect(readlinkSync(join(s.root, "previous"))).toBe("1.0.0");
    expect(s.engine).toBe("2.0.0");
    expect(existsSync(lock)).toBe(false);
  });

  it("#5069: an update killed while it switches keeps installs out only until the next update run", async () => {
    const { s } = await onFirst();
    s.killedAfter = (command) => command.includes("restart");
    void s.update();
    await s.killed;
    const lock = join(s.root, ".install-lock");
    expect(install(s, "3.0.0")).toBe("busy");
    s.revive();
    expect(await s.update([], { version: "2.0.0" })).toBeUndefined();
    expect(existsSync(lock)).toBe(false);
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
  });

  it("#5069: one that comes while a run waits for the version a killed update left is turned away as busy", async () => {
    const { s } = await onFirst();
    s.up = (version) => version !== "2.0.0";
    s.killedAfter = (command) => command.includes("restart");
    void s.update();
    await s.killed;
    s.revive();
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    const ask = s.options().ask;
    let tried: string | undefined;
    const waiting: UpdateOptions["ask"] = (home) => {
      tried ??= install(s, "3.0.0");
      return ask(home);
    };
    expect(await s.update([], { version: "2.0.0", ask: waiting })).toBe("rolled-back");
    expect(tried).toBe("busy");
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    expect(readlinkSync(join(s.root, "previous"))).toBe("0.9.0");
    expect(existsSync(join(s.root, "3.0.0"))).toBe(false);
    expect(existsSync(join(s.root, ".install-lock"))).toBe(false);
  });

  it("#5069: one put in use just before a run takes the lock stays in use, and its folder stays", async () => {
    const { s } = await onFirst();
    switchSeam.beforeInstallLock = () => void install(s, "3.0.0");
    onTestFinished(() => (switchSeam.beforeInstallLock = undefined));
    await expect(runUpdate(s.options())).rejects.toThrow(
      new Refusal(
        "Another version of this engine is in use now than the one this update started from; nothing more is changed. To look for a newer version: clawtrate-engine update",
        "busy",
      ),
    );
    expect(s.fetched).toEqual([]);
    installKept(s);
  });
});

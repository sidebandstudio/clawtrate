// `update` with a made-up release only: a key pair made here, a feed signed with it, packages built
// here around a stand-in `node` (a shell script that answers `--version --json`), all handed in
// through a fetch stand-in. Nothing is fetched from anywhere; the service's programs and
// `codesign` are stand-ins; only `tar` is the system's own.
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Writable } from "node:stream";
import { gzipSync } from "node:zlib";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { NoEngineError, type ControlAnswer } from "../src/control.ts";
import { Refusal, refusalOf } from "../src/refusal.ts";
import { openDatabase, SCHEMA_VERSION } from "../src/schema.ts";
import { runBounded, runService, type ServiceRun } from "../src/service.ts";
import {
  MAX_PACKAGE_BYTES,
  unpackedMatches,
  type TarEntry,
  readableDate,
  runUpdate,
  swapLink,
  teamRequirement,
  UPDATE_FEED,
  UPDATE_LOCK,
  type UpdateFetch,
  type UpdateOptions,
  type UpdateRun,
} from "../src/update.ts";
import { UPDATE_KEYS } from "../src/update-keys.ts";
import { openRecord } from "../src/record.ts";
import {
  copyName,
  copyRecord,
  KEPT_MS,
  keptUntil,
  restoreRecord,
  schemaOf,
  SWITCH_FILE,
  WRITTEN_FILE,
} from "../src/record-copy.ts";
import { BEFORE_QUOTES, createTask, sendMessage, taskIdOf } from "./helpers.ts";

const FEED = "https://feed.example/engine/feed.json";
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

/** A release package made by the system's own `tar`, as a publisher's would be. */
function systemPackage(version: string, system = SYSTEM, schema = 1): Buffer {
  const work = tempDir("update-package-");
  const top = topOf(version, system);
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
  return readFileSync(out);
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

/** Every path under `root`, with a link's target, so a change anywhere shows. */
function tree(root: string, under = ""): string[] {
  return readdirSync(join(root, under))
    .sort()
    .flatMap((name) => {
      const path = join(under, name);
      const found = lstatSync(join(root, path));
      if (found.isSymbolicLink()) return [`${path} -> ${readlinkSync(join(root, path))}`];
      if (found.isDirectory()) return [`${path}/`, ...tree(root, path)];
      return [`${path} ${readFileSync(join(root, path), "utf8").length}`];
    });
}

type Body = Buffer | (() => Response);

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
  /** The record held by the engine running now. */
  held: DatabaseSync | undefined;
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
  printed: () => string;
  /** The service's programs: recorded, and a restart starts the engine on `current`. */
  starter: (command: readonly string[]) => Promise<ServiceRun>;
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
    onOpen: () => {},
    refusedNewer: [],
    marks: false,
    starts: 0,
    lives: () => undefined,
    answered: 0,
    now: 0,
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
        waits: { up: 200, settle: 2000, version: 2000 },
        clock: {
          now: () => s.now,
          sleep: (ms) => ((s.now += ms), Promise.resolve()),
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
      // A stop ends the engine, and lets go of its record.
      if (command[1] === "bootout" || (command[1] === "--user" && command[2] === "stop")) {
        s.held?.close();
        s.held = undefined;
        s.engine = undefined;
      }
      // A restart starts the engine on the version `current` names, if it comes up.
      if (command.includes("restart") || command[1] === "bootstrap") {
        s.engine = engineOn(s, readlinkSync(join(root, "current")));
      }
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    },
  };
  return s;
}

/**
 * Starts the stand-in engine on `version`: the version it runs, or undefined when it does not come
 * up. With a schema in `s.reads` for it and a record in the home, it opens the record first.
 */
function engineOn(s: Stand, version: string): string | undefined {
  s.held?.close();
  s.held = undefined;
  s.starts += 1;
  s.answered = 0;
  const reads = s.reads.get(version);
  const path = join(s.home, "record.sqlite");
  if (reads === undefined || !existsSync(path)) return s.up(version) ? version : undefined;
  let db: DatabaseSync;
  try {
    if (reads === SCHEMA_VERSION) db = openDatabase(path, { exclusive: true });
    else {
      db = new DatabaseSync(path, { timeout: 0 });
      db.exec("PRAGMA locking_mode = EXCLUSIVE");
      const found = Number(
        db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value,
      );
      if (found > reads) {
        db.close();
        s.refusedNewer.push(version);
        return undefined;
      }
      // Held from here, as the engine holds it.
      db.exec("BEGIN IMMEDIATE; COMMIT");
    }
  } catch {
    return undefined;
  }
  s.onOpen(db, version);
  // One that does not come up fails after its record was opened, its migration committed.
  if (!s.up(version)) {
    db.close();
    return undefined;
  }
  s.held = db;
  return version;
}

/** Installs the service from the layout's running version, as a person would have. */
async function installService(s: Stand, platform: "linux" | "darwin" = "linux") {
  const options = s.options();
  await runService({
    argv: ["install", "--home", s.home],
    platform,
    personHome: join(s.root, ".."),
    node: options.node,
    entry: options.entry,
    version: options.version,
    path: "/usr/bin:/bin",
    env: {},
    unitFolder: s.unitFolder,
    uid: 501,
    euid: 501,
    user: "person",
    starter: s.starter,
    ask: () => Promise.reject(new NoEngineError("no socket")),
    stdout: new Writable({ write: (_chunk, _encoding, done) => done() }),
  });
  s.service.length = 0;
}

/** Serves `archive` as the package, with a feed for it signed by the test's key. */
function serve(s: Stand, archive: Buffer, change: FeedChange = {}) {
  const feed = feedFor(archive, change);
  s.bodies.set(FEED, feed);
  s.bodies.set(`${FEED}.sig`, signature(feed));
  s.bodies.set(PACKAGE, archive);
  return feed;
}

const restarts = (s: Stand) => s.service.filter((command) => command.includes("restart")).length;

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
    expect(readdirSync(s.root).sort()).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
    expect(readFileSync(join(s.root, "2.0.0", "manifest.json"), "utf8")).toBe(
      '{"version":"2.0.0"}',
    );
    // The version's folder is closed, as an install over SSH makes it.
    expect(lstatSync(join(s.root, "2.0.0")).mode & 0o777).toBe(0o700);
    // The feed, its signature, then the package, in that order and nothing else.
    expect(s.fetched).toEqual([FEED, `${FEED}.sig`, PACKAGE]);
    expect(restarts(s)).toBe(1);
    expect(s.engine).toBe("2.0.0");
    // The new version's own answer, with nothing of the caller's environment; no codesign on Linux.
    const asked = s.ran.find((each) => each.command.includes("--version"))!;
    expect(asked.command.slice(-2)).toEqual(["--version", "--json"]);
    expect(asked.env).toEqual({});
    expect(s.ran.map((each) => each.command[0])).not.toContain("codesign");
    expect(s.ran.find((each) => each.command[0] === "tar")!.env).toEqual({ PATH: "/usr/bin:/bin" });
  });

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
    expect(s.fetched).toEqual([FEED, mirror, `${FEED}.sig`, PACKAGE]);

    const t = stand();
    serve(t, archive);
    t.bodies.set(
      FEED,
      () => new Response(null, { status: 302, headers: { location: "http://feed.example/x" } }),
    );
    expect(await t.update(["--json"])).toBe("no-feed");
    expect(t.fetched).toEqual([FEED]);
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
    expect(s.fetched).toEqual([FEED, `${FEED}.sig`]);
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
      expect(s.fetched).toEqual([FEED, `${FEED}.sig`]);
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
        if (reason === "bad-signature") expect(s.fetched).toEqual([FEED, `${FEED}.sig`]);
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
      expect(s.service).toEqual([
        ["launchctl", "bootout", target],
        ["launchctl", "print", target],
        ["launchctl", "print", target],
        ["launchctl", "print", target],
        ["launchctl", "bootstrap", "gui/501", join(s.unitFolder, "dev.clawtrate.engine.plist")],
      ]);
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
      await expect.poll(() => s.fetched.length).toBe(1);
      expect(readFileSync(join(s.root, UPDATE_LOCK), "utf8")).toBe(`${process.pid}\n`);
      await expect(runUpdate(s.options(["--json"]))).rejects.toThrow(
        new Refusal("Another update of this engine is running; nothing is changed.", "busy"),
      );
      expect(s.fetched).toEqual([FEED]);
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
      const locks: [string, number | undefined, string | undefined][] = [
        ["a pid that is gone", undefined, `${child.pid}\n`],
        ["not a pid", undefined, "garbage"],
        ["older than any run, its pid there", hour, `${process.pid}\n`],
        ["its pid there", undefined, `${process.pid}\n`],
      ];
      for (const [what, mtime, said] of locks) {
        const s = stand();
        serve(s, tarOf(packageItems("1.0.0")), { version: "1.0.0" });
        const lock = join(s.root, UPDATE_LOCK);
        writeFileSync(lock, said!);
        if (mtime !== undefined) utimesSync(lock, mtime, mtime);
        const held = what === "its pid there";
        expect(await s.update(["--json"]), what).toBe(held ? "busy" : undefined);
        expect(existsSync(lock), what).toBe(held);
        expect(s.fetched.length, what).toBe(held ? 0 : 2);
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
      expect(readdirSync(s.root).sort()).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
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
      expect(readdirSync(s.root).sort()).toEqual([".other", "1.0.0", "current"]);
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
        expect(readdirSync(s.root).sort()).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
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
      expect(readdirSync(root).sort()).toEqual(["1.0.0", "2.0.0", "current"]);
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
      expect(readdirSync(s.root).sort()).toEqual(["1.0.0", "current"]);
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
  it("are exactly the release's one key, in a module of its own", async () => {
    expect(UPDATE_KEYS).toEqual([
      "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAI0uuwTIWBmSsmnOkEr2n29q10RrY+6lIOAnZJ27TqSM=\n-----END PUBLIC KEY-----\n",
    ]);
    expect(Object.keys(await import("../src/update-keys.ts"))).toEqual(["UPDATE_KEYS"]);
    expect(UPDATE_KEYS).not.toContain(KEY.pem);
    expect(UPDATE_FEED).toBe("https://clawtrate.dev/updates/engine/feed.json");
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
  lower.exec(`${BEFORE_QUOTES} UPDATE meta SET value = '${BEFORE}' WHERE key = 'schema_version';`);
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
      (name) => !["bots", "record.sqlite-wal", "record.sqlite-shm", WRITTEN_FILE].includes(name),
    )
    .sort();

describe("an update that migrates the record", () => {
  it("50 to 51 failing after its migration: the old engine runs again on the record as it was", async () => {
    const { s, before } = await migrating();
    s.up = (version) => version === "1.0.0";
    expect(await s.update(["--json"])).toBe("rolled-back");
    // 2.0.0 opened the record and migrated it, then did not come up; 1.0.0 runs on the copy.
    expect(s.engine).toBe("1.0.0");
    expect(s.refusedNewer).toEqual([]);
    expect(heldRows(s)).toEqual(before);
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    expect(existsSync(join(s.root, "previous"))).toBe(false);
    // 1.0.0 runs on a record it reads, so 2.0.0's folder goes.
    expect(readdirSync(s.root).sort()).toEqual(["1.0.0", "current"]);
    // The record 2.0.0 migrated is kept beside it, whole, never removed.
    const [aside, ...more] = homeFiles(s).filter((name) => name.startsWith("record.after-"));
    expect(more).toEqual([]);
    expect(aside).toMatch(new RegExp(`^record\\.after-schema-${SCHEMA_VERSION}\\.until-`));
    // It goes 7 days after the restore, which came once the update had waited for 2.0.0.
    expect(keptUntil(aside!)).toBeGreaterThan(KEPT_MS);
    expect(keptUntil(aside!)).toBeLessThanOrEqual(s.now + KEPT_MS);
    expect(schemaAt(join(s.home, aside!))).toBe(SCHEMA_VERSION);
    expect(lstatSync(join(s.home, aside!)).mode & 0o777).toBe(0o600);
    // Stopped before the copy, then started on 2.0.0, stopped, and started on 1.0.0.
    const asked = s.service.filter(
      (command) => command.includes("stop") || command.includes("restart"),
    );
    expect(asked.map((command) => command.at(-2))).toEqual(["stop", "restart", "stop", "restart"]);
  });

  it("says to a person that the record is as it was before the update", async () => {
    const { s } = await migrating();
    s.up = (version) => version === "1.0.0";
    const said = await runUpdate(s.options()).then(
      () => "",
      (error: Error) => error.message,
    );
    const [aside] = homeFiles(s).filter((name) => name.startsWith("record.after-"));
    expect(said).toBe(
      `The new version did not come up, so the engine is back on 1.0.0, the version it ran before. Its record is as it was before the update, and the record 2.0.0 changed is kept in ${s.home} as ${aside} until ${readableDate(keptUntil(aside!)!)}.`,
    );
  });

  it("50 to 51 coming up: runs migrated, and keeps the one copy from before", async () => {
    const { s, path, before } = await migrating();
    expect(await s.update(["--json"])).toBeUndefined();
    expect(JSON.parse(s.printed())).toEqual({ updated: true, from: "1.0.0", to: "2.0.0" });
    expect(s.engine).toBe("2.0.0");
    s.held?.close();
    s.held = undefined;
    expect(schemaAt(path)).toBe(SCHEMA_VERSION);
    const [name, ...others] = homeFiles(s);
    expect(others).toEqual(["record.sqlite"]);
    expect(name).toMatch(
      new RegExp(`^record\\.before-schema-${BEFORE}\\.until-\\d{8}T\\d{6}\\.\\d{3}Z\\.sqlite$`),
    );
    const copy = join(s.home, name!);
    expect(rowsAt(copy)).toEqual(before);
    expect(lstatSync(copy).mode & 0o777).toBe(0o600);
  });

  it("51 to 51 is as before: nothing stops first, nothing is copied or put back", async () => {
    for (const comesUp of [true, false]) {
      const s = stand();
      s.reads.set("1.0.0", SCHEMA_VERSION);
      s.reads.set("2.0.0", SCHEMA_VERSION);
      const path = seedRecord(s.home);
      await installService(s);
      s.engine = engineOn(s, "1.0.0");
      onTestFinished(() => s.held?.close());
      const before = heldRows(s);
      serve(s, systemPackage("2.0.0", SYSTEM, SCHEMA_VERSION));
      s.up = (version) => comesUp || version === "1.0.0";
      expect(await s.update(["--json"])).toBe(comesUp ? undefined : "rolled-back");
      expect(s.engine).toBe(comesUp ? "2.0.0" : "1.0.0");
      expect(s.service.some((command) => command.includes("stop"))).toBe(false);
      expect(restarts(s)).toBe(comesUp ? 1 : 2);
      expect(homeFiles(s)).toEqual(["record.sqlite"]);
      expect(heldRows(s)).toEqual(before);
      expect(path).toBe(join(s.home, "record.sqlite"));
    }
  });

  it("without room for the copy, refuses before anything stops or is switched", async () => {
    const { s, before } = await migrating();
    const tree0 = tree(s.root);
    const free = () => 1024 * 1024;
    expect(await s.update(["--json"], { free })).toBe("no-room");
    // The engine was never stopped: it answered the app that asked, and runs on as it was.
    expect(s.service).toEqual([]);
    expect(s.engine).toBe("1.0.0");
    expect(tree(s.root)).toEqual(tree0);
    expect(heldRows(s)).toEqual(before);
    expect(homeFiles(s)).toEqual(["record.sqlite"]);
    await expect(runUpdate(s.options([], { free }))).rejects.toThrow(
      /^2\.0\.0 changes the engine's record, and there is not room to keep a copy of it first: \d+ MB needed, 1 MB free\. Nothing is changed\.$/,
    );
  });

  it("when the copy can't be written, starts the engine again as it was and switches nothing", async () => {
    const { s, before } = await migrating();
    const tree0 = tree(s.root);
    // Something of another's where the copy goes: the rename onto it fails.
    // The update's clock is at 0 when it copies.
    const blocked = copyName(BEFORE, KEPT_MS);
    mkdirSync(join(s.home, blocked, "theirs"), { recursive: true });
    expect(await s.update(["--json"])).toBe("no-copy");
    expect(s.engine).toBe("1.0.0");
    expect(tree(s.root)).toEqual(tree0);
    expect(heldRows(s)).toEqual(before);
    expect(homeFiles(s)).toEqual([blocked, "record.sqlite"]);
    expect(readdirSync(join(s.home, blocked))).toEqual(["theirs"]);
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
    // The first answer, then one every half second for the 2 s the test's settling lasts.
    expect(asked).toBe(1 + 2000 / 500);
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
    expect(readdirSync(s.root).sort()).toEqual(["1.0.0", "current"]);
  });

  it("rolls back one that migrated, then crashes after each answer, onto the record as it was", async () => {
    const { s, before } = await migrating();
    s.marks = true;
    s.lives = (version) => (version === "2.0.0" ? 1 : undefined);
    expect(await s.update(["--json"])).toBe("rolled-back");
    expect(s.engine).toBe("1.0.0");
    expect(s.refusedNewer).toEqual([]);
    expect(heldRows(s)).toEqual(before);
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
  it("--back refuses record-newer, changing nothing, and puts no copy back", async () => {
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
    await expect(runUpdate(s.options(["--back"], { version: "2.0.0" }))).rejects.toThrow(
      new Refusal(
        `1.0.0, the version kept from before, reads the engine's record only up to schema ${BEFORE}, and the update brought it to schema ${SCHEMA_VERSION}, so 1.0.0 could not open it. Nothing is changed; the engine stays on 2.0.0.`,
        "record-newer",
      ),
    );
    s.held?.close();
    s.held = undefined;
    expect(schemaAt(path)).toBe(SCHEMA_VERSION);
  });

  it("keeps the new version while the old one does not come up on the record put back", async () => {
    const { s, path, before } = await migrating();
    s.up = () => false;
    expect(await s.update(["--json"])).toBe("not-running");
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    // Not known to run on a record it reads: the version that reads the newer one stays.
    expect(readlinkSync(join(s.root, "previous"))).toBe("2.0.0");
    expect(readdirSync(s.root).sort()).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
    expect(rowsAt(path)).toEqual(before);
  });

  it("stays on the new version when the record it migrated can't be put back", async () => {
    const { s, path } = await migrating();
    s.up = (version) => version === "1.0.0";
    // The copy is gone by the time it is needed.
    s.onOpen = (_db, version) => {
      if (version === "2.0.0") removeCopiesForTest(s.home);
    };
    await expect(runUpdate(s.options())).rejects.toThrow(
      new Refusal(
        "The new version did not come up, and the record it changed could not be put back as it was, so the engine stays on 2.0.0, the version that reads it; it is not running. Nothing was removed.",
        "not-running",
      ),
    );
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    expect(readlinkSync(join(s.root, "previous"))).toBe("1.0.0");
    expect(readdirSync(s.root).sort()).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
    // 1.0.0 was never started on a record it can't open.
    expect(s.refusedNewer).toEqual([]);
    expect(schemaAt(path)).toBe(SCHEMA_VERSION);
  });
});

/** Removes the copies in `home`, as something other than the update might. */
function removeCopiesForTest(home: string): void {
  for (const name of readdirSync(home)) {
    if (name.startsWith("record.before-schema-")) rmSync(join(home, name));
  }
}

describe("an update that migrates, killed part-way", () => {
  /**
   * As a run leaves it when killed once it has stopped the service and copied the record: the
   * switch written down, the copy made, the engine stopped. With `switched`, it was killed after
   * `current` moved to 2.0.0 too, and with `started`, after 2.0.0 started on the record as well.
   */
  async function killed(
    stage: "copied" | "switched" | "started" | "put back",
    up: (version: string) => boolean = () => true,
  ) {
    const m = await migrating();
    const { s } = m;
    s.up = up;
    await s.starter(["systemctl", "--user", "stop", "clawtrate-engine.service"]);
    const copy = copyRecord(s.home, s.now);
    const pending = { from: "1.0.0", to: "2.0.0", home: s.home, schema: BEFORE, copy };
    writeFileSync(join(s.home, SWITCH_FILE), JSON.stringify(pending));
    if (stage !== "copied") {
      mkdirSync(join(s.root, "2.0.0", "lib"), { recursive: true });
      writeFileSync(join(s.root, "2.0.0", "lib", "node"), standInNode("2.0.0", SCHEMA_VERSION), {
        mode: 0o755,
      });
      writeFileSync(join(s.root, "2.0.0", "lib", "engine.mjs"), "");
      swapLink(s.root, "previous", "1.0.0");
      swapLink(s.root, "current", "2.0.0");
    }
    if (stage === "started" || stage === "put back") s.engine = engineOn(s, "2.0.0");
    if (stage === "put back") {
      s.held?.close();
      s.held = undefined;
      s.engine = undefined;
      restoreRecord(s.home, copy.name, SCHEMA_VERSION, 1);
    }
    // The next run is the program `current` names, and the feed offers nothing newer.
    const version = stage === "copied" ? "1.0.0" : "2.0.0";
    serve(s, tarOf(packageItems(version)), { version });
    return { ...m, version };
  }

  it("between the copy and the switch: the next run starts the engine again as it was", async () => {
    const { s, before, version } = await killed("copied");
    expect(s.engine).toBeUndefined();
    expect(await s.update(["--json"], { version })).toBeUndefined();
    expect(JSON.parse(s.printed())).toEqual({ updated: false, current: "1.0.0" });
    expect(s.engine).toBe("1.0.0");
    expect(heldRows(s)).toEqual(before);
    expect(existsSync(join(s.home, SWITCH_FILE))).toBe(false);
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
  });

  it("between the switch and the start, 2.0.0 failing: the next run rolls back onto the record as it was", async () => {
    const { s, before, version } = await killed("switched");
    s.up = (each) => each === "1.0.0";
    expect(await s.update(["--json"], { version })).toBe("rolled-back");
    expect(s.engine).toBe("1.0.0");
    expect(s.refusedNewer).toEqual([]);
    expect(heldRows(s)).toEqual(before);
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
    expect(existsSync(join(s.home, SWITCH_FILE))).toBe(false);
  });

  it("after 2.0.0 started and migrated the record, failing: the next run puts the record back", async () => {
    const { s, before, version } = await killed("started", (each) => each === "1.0.0");
    // 2.0.0 opened the record and migrated it before it failed.
    expect(s.engine).toBeUndefined();
    expect(await s.update(["--json"], { version })).toBe("rolled-back");
    expect(s.engine).toBe("1.0.0");
    expect(heldRows(s)).toEqual(before);
    expect(homeFiles(s).filter((name) => name.startsWith("record.after-"))).toHaveLength(1);
  });

  it("after 2.0.0 started and runs: the next run leaves it running on the migrated record", async () => {
    const { s, version } = await killed("started");
    expect(s.engine).toBe("2.0.0");
    expect(await s.update(["--json"], { version })).toBeUndefined();
    expect(JSON.parse(s.printed())).toEqual({ updated: false, current: "2.0.0" });
    expect(s.engine).toBe("2.0.0");
    expect(schemaOf(s.held!)).toBe(SCHEMA_VERSION);
    expect(readlinkSync(join(s.root, "current"))).toBe("2.0.0");
    expect(existsSync(join(s.home, SWITCH_FILE))).toBe(false);
  });

  it("after the record was put back, before going back: the next run goes back, never migrating it again", async () => {
    const { s, before, version } = await killed("put back");
    s.up = (each) => each === "1.0.0";
    expect(await s.update(["--json"], { version })).toBe("rolled-back");
    expect(s.engine).toBe("1.0.0");
    expect(s.refusedNewer).toEqual([]);
    expect(heldRows(s)).toEqual(before);
    expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
  });
});

describe("putting the record back", () => {
  it("keeps devices removed and machines ended since, moves the events' counter on, and says what is not back", async () => {
    const { s } = await migrating();
    s.up = (version) => version === "1.0.0";
    // 2.0.0 migrates, then, before it fails, a device is removed, another paired, a machine
    // ended, and three events written.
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
    const said = await runUpdate(s.options()).then(
      () => "",
      (error: Error) => error.message,
    );
    const [aside] = homeFiles(s).filter((name) => name.startsWith("record.after-"));
    expect(said).toBe(
      `The new version did not come up, so the engine is back on 1.0.0, the version it ran before. Its record is as it was before the update; 3 changes made on 2.0.0 are not in it, and the record 2.0.0 changed is kept in ${s.home} as ${aside} until ${readableDate(keptUntil(aside!)!)}.`,
    );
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

describe("the copy kept", () => {
  it("after a rollback that put the record back, a second update migrates it again and keeps one copy", async () => {
    const { s, path, before } = await migrating();
    s.up = (version) => version === "1.0.0";
    expect(await s.update(["--json"])).toBe("rolled-back");
    s.up = () => true;
    serve(s, systemPackage("2.0.0", SYSTEM, SCHEMA_VERSION));
    expect(await s.update(["--json"])).toBeUndefined();
    expect(s.engine).toBe("2.0.0");
    expect(schemaOf(s.held!)).toBe(SCHEMA_VERSION);
    const kept = homeFiles(s).filter((name) => name.startsWith("record.before-"));
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(new RegExp(`^record\\.before-schema-${BEFORE}\\.until-`));
    expect(rowsAt(join(s.home, kept[0]!))).toEqual(before);
    // The record the first try migrated stays set aside.
    expect(homeFiles(s).filter((name) => name.startsWith("record.after-"))).toHaveLength(1);
    expect(path).toBe(join(s.home, "record.sqlite"));
  });

  it("is one at most, and goes once an update without a migration has come up", async () => {
    const { s } = await migrating();
    expect(await s.update(["--json"])).toBeUndefined();
    expect(homeFiles(s).filter((name) => name.startsWith("record.before-"))).toHaveLength(1);
    // 3.0.0 reads the same schema as 2.0.0: nothing is copied, and the copy kept goes.
    s.reads.set("3.0.0", SCHEMA_VERSION);
    serve(s, systemPackage("3.0.0", SYSTEM, SCHEMA_VERSION), { version: "3.0.0" });
    expect(await s.update(["--json"], { version: "2.0.0" })).toBeUndefined();
    expect(s.engine).toBe("3.0.0");
    expect(homeFiles(s)).toEqual(["record.sqlite"]);
  });
});

describe("the copy's date", () => {
  /** A day these tests' update runs on. */
  const MADE = Date.UTC(2026, 11, 16, 9, 15);

  it("is said to a person after an update that migrated: where the copy is and until when", async () => {
    const { s } = await migrating();
    s.now = MADE;
    expect(await s.update()).toBeUndefined();
    const [name] = homeFiles(s).filter((each) => each.startsWith("record.before-"));
    // Made as the update copied, before it waited for 2.0.0.
    expect(keptUntil(name!)).toBe(MADE + KEPT_MS);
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
    s.now = MADE + KEPT_MS - 1;
    expect(await s.update(["--json"], { version: "2.0.0" })).toBeUndefined();
    expect(copies()).toHaveLength(1);
    s.now = MADE + KEPT_MS;
    expect(await s.update(["--json"], { version: "2.0.0" })).toBeUndefined();
    expect(copies()).toEqual([]);
    expect(homeFiles(s)).toEqual(["record.sqlite"]);
  });
});

describe("a swap that fails once the service has stopped for the copy", () => {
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

  for (const platform of ["linux", "darwin"] as const) {
    it(`starts the engine again as it was and keeps nothing pending, on ${platform}`, async () => {
      const { s, before } = await migrating(SCHEMA_VERSION, platform);
      if (platform === "darwin") launchd(s);
      // Something of another's where `previous` goes: the swap of that link fails.
      mkdirSync(join(s.root, "previous", "theirs"), { recursive: true });
      expect(await s.update(["--json"])).toBe("failed");
      expect(readlinkSync(join(s.root, "current"))).toBe("1.0.0");
      expect(readdirSync(join(s.root, "previous"))).toEqual(["theirs"]);
      expect(s.engine).toBe("1.0.0");
      expect(heldRows(s)).toEqual(before);
      // Nothing was switched, so nothing is left to finish.
      expect(existsSync(join(s.home, SWITCH_FILE))).toBe(false);
      expect(readdirSync(s.root).sort()).toEqual(["1.0.0", "current", "previous"]);
    });
  }
});

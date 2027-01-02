// The package's scripts themselves, run with `sh -c` on this computer in a scratch home. The `PATH`
// holds only links to the standard tools the scripts name and stand-ins made here: no real `curl`
// or `wget` is on it, so nothing can reach the network.
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROGRAM, readLines } from "../src/look.ts";
import {
  ENGINE_KEY_SCRIPT,
  CHECKED_PAIR,
  CHECKED_TUNNEL_OFF,
  CHECKED_UNINSTALL,
  CHECKED_REMOVE,
  REMOVAL_STATUS_SCRIPT,
  UNVERIFIED,
  UNSETTLED,
  INSTALL_LOCK_STALE_MINUTES,
  INSTALL_SCRIPT,
  REMOVE_SCRIPT,
  SCRIPTS,
  scriptCommand,
  TUNNEL_RECORD,
  TUNNEL_RECORD_LIMIT,
  VERSION_ANSWER_LIMIT,
} from "../src/scripts.ts";
import { ENGINE_ID } from "./fixtures.ts";

const TOOLS = [
  "sh",
  "id",
  "uname",
  "mkdir",
  "rmdir",
  "find",
  "mktemp",
  "head",
  "wc",
  "cat",
  "shasum",
  "sha256sum",
  "tar",
  "gzip",
  "ls",
  "readlink",
  "rm",
  "mv",
  "ln",
  "sleep",
  "grep",
  "tr",
];
const TARGET = "darwin-arm64";

/** Where each tool is on this computer, found once; one a system lacks is left out. */
const toolPaths = new Map(
  TOOLS.flatMap((tool) => {
    try {
      return [
        [tool, execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim()],
      ] as const;
    } catch {
      return [];
    }
  }),
);

interface Scratch {
  root: string;
  home: string;
  bin: string;
}

/** A scratch home and a `PATH` folder of links to the standard tools, but `without`. */
function scratch(without: readonly string[] = []): Scratch {
  const root = tempDir("machines-");
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  for (const [tool, path] of toolPaths)
    if (!without.includes(tool)) symlinkSync(path, join(bin, tool));
  return { root, home, bin };
}

function standIn(bin: string, name: string, body: string): void {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

/**
 * A tarball as a release makes one, with a stand-in program that answers `answers` as its version,
 * or whose file is `program` instead.
 */
function makePackage(
  at: string,
  version: string,
  options: { top?: string; answers?: string; program?: string } = {},
) {
  const top = options.top ?? `clawtrate-engine-${version}-${TARGET}`;
  const source = join(at, `source-${version}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(source, top, "bin"), { recursive: true });
  mkdirSync(join(source, top, "lib"));
  const said = JSON.stringify({
    version: options.answers ?? version,
    protocol: 3,
    schema: 30,
    team: null,
  });
  writeFileSync(
    join(source, top, "bin", "clawtrate-engine"),
    options.program ??
      `#!/bin/sh\nif [ "$1" = --version ]; then echo '${said}'; else echo ran; fi\n`,
  );
  chmodSync(join(source, top, "bin", "clawtrate-engine"), 0o755);
  writeFileSync(join(source, top, "lib", "node"), "a stand-in for Node.js\n");
  writeFileSync(join(source, top, "lib", "engine.mjs"), "// a stand-in for the engine\n");
  const file = join(at, `${top}-${version}.tar.gz`);
  execFileSync("tar", ["-czf", file, "-C", source, top]);
  const bytes = readFileSync(file);
  return { file, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** A stand-in `curl` (or `wget`) that writes `file` to standard output and exits with `code`. */
const downloader = (s: Scratch, file: string, code = 0, name = "curl") =>
  standIn(s.bin, name, `cat '${file}'\nexit ${code}`);

function run(s: Scratch, script: string, args: readonly string[]) {
  // Bounded, so a script that never ends fails the test rather than holding it.
  const stdout = execFileSync("/bin/sh", ["-c", scriptCommand(script, args)], {
    env: { HOME: s.home, PATH: s.bin },
    encoding: "utf8",
    timeout: 30_000,
  });
  return readLines(stdout);
}

function installFrom(
  s: Scratch,
  version: string,
  pkg: { size: number; sha256: string },
  home = s.home,
) {
  return run(s, INSTALL_SCRIPT, [
    version,
    "https://downloads.example/engine.tar.gz",
    String(pkg.size),
    pkg.sha256,
    TARGET,
    home,
  ]);
}

/** The bytes of every file under `path`, links not followed. */
function bytesUnder(path: string): number {
  const found = lstatSync(path);
  if (!found.isDirectory()) return found.isFile() ? found.size : 0;
  return readdirSync(path).reduce((sum, name) => sum + bytesUnder(join(path, name)), 0);
}

const program = (s: Scratch) => join(s.home, ".clawtrate-engine", "program");
/** What the program folder holds besides its versions and `current`: never a temporary folder. */
const leftovers = (s: Scratch) =>
  existsSync(program(s)) ? readdirSync(program(s)).filter((name) => name.startsWith(".")) : [];

describe("the install script", () => {
  it("installs a good package: current names it, ~/.local/bin leads to it, nothing is left", () => {
    const s = scratch();
    const pkg = makePackage(s.root, "1.2.3");
    downloader(s, pkg.file);
    const said = installFrom(s, "1.2.3", pkg);
    expect(said?.get("result")).toBe("installed");
    expect(readlinkSync(join(program(s), "current"))).toBe("1.2.3");
    const link = join(s.home, ".local", "bin", "clawtrate-engine");
    expect(readlinkSync(link)).toBe(join(program(s), "current", "bin", "clawtrate-engine"));
    expect(execFileSync(link, ["--version", "--json"], { encoding: "utf8" })).toContain('"1.2.3"');
    expect(leftovers(s)).toEqual([]);
    // Nothing outside the scratch home: the root holds what the test made, and the home only this.
    expect(readdirSync(s.home).sort()).toEqual([".clawtrate-engine", ".local"]);
    expect(readdirSync(join(s.home, ".clawtrate-engine"))).toEqual(["program"]);
    // The folders other programs share have their usual mode; the engine's own stay closed.
    const mode = (...path: string[]) => lstatSync(join(s.home, ...path)).mode & 0o777;
    expect([mode(".local"), mode(".local", "bin")]).toEqual([0o755, 0o755]);
    expect([
      mode(".clawtrate-engine"),
      mode(".clawtrate-engine", "program"),
      mode(".clawtrate-engine", "program", "1.2.3"),
    ]).toEqual([0o700, 0o700, 0o700]);
  });

  it("uses wget when there is no curl", () => {
    const s = scratch();
    const pkg = makePackage(s.root, "1.2.3");
    downloader(s, pkg.file, 0, "wget");
    expect(installFrom(s, "1.2.3", pkg)?.get("result")).toBe("installed");
  });

  it("says checksum-mismatch for a wrong size either way, or a wrong hash, and installs nothing", () => {
    const s = scratch();
    const pkg = makePackage(s.root, "1.2.3");
    downloader(s, pkg.file);
    for (const wrong of [
      { ...pkg, size: pkg.size - 1 },
      { ...pkg, size: pkg.size + 1 },
      { ...pkg, sha256: "0".repeat(64) },
    ]) {
      expect(installFrom(s, "1.2.3", wrong)?.get("result")).toBe("checksum-mismatch");
      expect(leftovers(s)).toEqual([]);
      expect(existsSync(join(program(s), "current"))).toBe(false);
    }
  });

  it("says no-download for a download that fails, and with no download tool", () => {
    const failing = scratch();
    const pkg = makePackage(failing.root, "1.2.3");
    downloader(failing, pkg.file, 7);
    expect(installFrom(failing, "1.2.3", pkg)?.get("result")).toBe("no-download");
    expect(leftovers(failing)).toEqual([]);
    const none = scratch();
    expect(installFrom(none, "1.2.3", pkg)?.get("result")).toBe("no-download");
    expect(leftovers(none)).toEqual([]);
  });

  it("installs nothing with no hash tool", () => {
    const s = scratch(["shasum", "sha256sum"]);
    const pkg = makePackage(s.root, "1.2.3");
    downloader(s, pkg.file);
    const said = installFrom(s, "1.2.3", pkg);
    expect([said?.get("result"), said?.get("at")]).toEqual(["install-failed", "no-hash-tool"]);
    expect(leftovers(s)).toEqual([]);
  });

  it("refuses the wrong top folder, a program that answers another version, and one that can't start", () => {
    for (const [options, at] of [
      [{ top: "something-else" }, "contents"],
      [{ answers: "9.9.9" }, "version"],
      // Its interpreter is not there: the system cannot start it (127).
      [{ program: "#!/no/such/interpreter\n" }, "start"],
      // It starts and fails at once, as a program missing a library does.
      [
        { program: "#!/bin/sh\necho 'error while loading shared libraries' >&2\nexit 1\n" },
        "start",
      ],
      // It runs and says nothing that is a version: that is the version check's own.
      [{ program: "#!/bin/sh\necho nothing\n" }, "version"],
      // It prints without end: its answer is cut, and it is ended by its own output.
      [{ program: "#!/bin/sh\nexec /usr/bin/yes\n" }, "start"],
    ] as const) {
      const s = scratch();
      const pkg = makePackage(s.root, "1.2.3", options);
      downloader(s, pkg.file);
      const said = installFrom(s, "1.2.3", pkg);
      expect([said?.get("result"), said?.get("at")]).toEqual(["install-failed", at]);
      expect(leftovers(s)).toEqual([]);
      expect(readdirSync(program(s))).toEqual([]);
      expect(bytesUnder(s.home)).toBeLessThan(VERSION_ANSWER_LIMIT * 2);
    }
  });

  it("runs only in the look's home", () => {
    const s = scratch();
    const pkg = makePackage(s.root, "1.2.3");
    downloader(s, pkg.file);
    const said = installFrom(s, "1.2.3", pkg, join(s.root, "elsewhere"));
    expect([said?.get("result"), said?.get("at")]).toEqual(["install-failed", "home"]);
    expect(existsSync(program(s))).toBe(false);
  });

  it("installs the same version again, and over an older one: the old folder stays, current moves", () => {
    const s = scratch();
    const older = makePackage(s.root, "1.2.3");
    downloader(s, older.file);
    expect(installFrom(s, "1.2.3", older)?.get("result")).toBe("installed");
    expect(installFrom(s, "1.2.3", older)?.get("result")).toBe("installed");
    expect(readlinkSync(join(program(s), "current"))).toBe("1.2.3");
    const newer = makePackage(s.root, "1.3.0");
    downloader(s, newer.file);
    expect(installFrom(s, "1.3.0", newer)?.get("result")).toBe("installed");
    // `current` is a link to a folder: the new link replaced it, and was not moved into it.
    expect(readlinkSync(join(program(s), "current"))).toBe("1.3.0");
    expect(readdirSync(program(s)).sort()).toEqual(["1.2.3", "1.3.0", "current"]);
    expect(readdirSync(join(program(s), "1.2.3"))).toEqual(["bin", "lib"]);
    expect(leftovers(s)).toEqual([]);
  });

  it("leaves a ~/.local/bin file that is not a link, and says so", () => {
    const s = scratch();
    const pkg = makePackage(s.root, "1.2.3");
    downloader(s, pkg.file);
    mkdirSync(join(s.home, ".local", "bin"), { recursive: true });
    writeFileSync(join(s.home, ".local", "bin", "clawtrate-engine"), "someone else's\n");
    const said = installFrom(s, "1.2.3", pkg);
    expect([said?.get("result"), said?.get("at")]).toEqual(["install-failed", "bin-link"]);
    expect(readFileSync(join(s.home, ".local", "bin", "clawtrate-engine"), "utf8")).toBe(
      "someone else's\n",
    );
  });
});

describe("the install script's own safety", () => {
  const installArgsFor = (s: Scratch, version: string, pkg: { size: number; sha256: string }) =>
    scriptCommand(INSTALL_SCRIPT, [
      version,
      "https://downloads.example/engine.tar.gz",
      String(pkg.size),
      pkg.sha256,
      TARGET,
      s.home,
    ]);

  it("refuses a current that is a real folder before anything is downloaded", () => {
    const s = scratch();
    const pkg = makePackage(s.root, "1.2.3");
    standIn(s.bin, "curl", `: > '${join(s.root, "downloaded")}'\ncat '${pkg.file}'`);
    mkdirSync(join(program(s), "current"), { recursive: true });
    const said = installFrom(s, "1.2.3", pkg);
    expect([said?.get("result"), said?.get("at")]).toEqual(["install-failed", "current"]);
    expect(existsSync(join(s.root, "downloaded"))).toBe(false);
    expect(readdirSync(join(program(s), "current"))).toEqual([]);
    expect(leftovers(s)).toEqual([]);
  });

  it("replaces a version current names that is no longer whole: a second install repairs it", () => {
    const s = scratch();
    const pkg = makePackage(s.root, "1.2.3");
    downloader(s, pkg.file);
    expect(installFrom(s, "1.2.3", pkg)?.get("result")).toBe("installed");
    rmSync(join(program(s), "1.2.3", "lib", "node"));
    expect(installFrom(s, "1.2.3", pkg)?.get("result")).toBe("installed");
    expect(readFileSync(join(program(s), "1.2.3", "lib", "node"), "utf8")).toBe(
      "a stand-in for Node.js\n",
    );
    expect(readlinkSync(join(program(s), "current"))).toBe("1.2.3");
    expect(leftovers(s)).toEqual([]);
  });

  it("lets one install run at a time: a second at once is busy, and the first is whole", async () => {
    const s = scratch();
    const pkg = makePackage(s.root, "1.2.3");
    // The first run's download waits, inside its lock, until the test opens the gate: so the
    // second run comes while the first holds the lock, however slow the computer is.
    const gate = join(s.root, "gate");
    standIn(s.bin, "curl", `while [ ! -e '${gate}' ]; do sleep 0.05; done\ncat '${pkg.file}'`);
    const env = { HOME: s.home, PATH: s.bin };
    const start = () =>
      promisify(execFile)("/bin/sh", ["-c", installArgsFor(s, "1.2.3", pkg)], {
        env,
        encoding: "utf8",
      });
    const said = ({ stdout }: { stdout: string }) => {
      const lines = readLines(stdout);
      return `${lines?.get("result")}:${lines?.get("at") ?? ""}`;
    };
    const first = start();
    const lock = join(program(s), ".install-lock");
    for (let tries = 0; !existsSync(lock); tries += 1) {
      if (tries > 600) throw new Error("the first run never took the lock");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(said(await start())).toBe("install-failed:busy");
    writeFileSync(gate, "");
    expect(said(await first)).toBe("installed:");
    expect(readlinkSync(join(program(s), "current"))).toBe("1.2.3");
    expect(leftovers(s)).toEqual([]);
  });

  it("takes over a stale lock, and leaves a live one to its run", () => {
    const s = scratch();
    const pkg = makePackage(s.root, "1.2.3");
    downloader(s, pkg.file);
    const lock = join(program(s), ".install-lock");
    mkdirSync(lock, { recursive: true });
    const said = installFrom(s, "1.2.3", pkg);
    expect([said?.get("result"), said?.get("at")]).toEqual(["install-failed", "busy"]);
    expect(existsSync(lock)).toBe(true);
    const stale = new Date(Date.now() - (INSTALL_LOCK_STALE_MINUTES + 5) * 60_000);
    utimesSync(lock, stale, stale);
    expect(installFrom(s, "1.2.3", pkg)?.get("result")).toBe("installed");
    expect(leftovers(s)).toEqual([]);
  });
});

describe("an install lock that can't be made", () => {
  it("#9543: is busy only for a lock that is there and not a gone run's, and folder where the program folder can't be written to", () => {
    const s = scratch();
    const pkg = makePackage(s.root, "1.2.3");
    downloader(s, pkg.file);
    const lock = join(program(s), ".install-lock");
    mkdirSync(program(s), { recursive: true });
    onTestFinished(() => chmodSync(program(s), 0o700));
    const at = () => {
      chmodSync(program(s), 0o500);
      const said = installFrom(s, "1.2.3", pkg);
      chmodSync(program(s), 0o700);
      return [said?.get("result"), said?.get("at")];
    };
    expect(at()).toEqual(["install-failed", "folder"]);
    mkdirSync(lock);
    expect(at()).toEqual(["install-failed", "busy"]);
    const stale = new Date(Date.now() - (INSTALL_LOCK_STALE_MINUTES + 5) * 60_000);
    utimesSync(lock, stale, stale);
    expect(at()).toEqual(["install-failed", "folder"]);
  });

  it("#9543: is space when the disk has no room for the program folder, the lock or the temporary folder, and busy for a lock there all the same", () => {
    const pkg = makePackage(tempDir("package-"), "1.2.3");
    /** What an install says where `tool` fails on a path that ends as `path` does. */
    const without = (tool: "mkdir" | "mktemp", path: string, why: string, locked = false) => {
      const s = scratch([tool]);
      downloader(s, pkg.file);
      if (locked) mkdirSync(join(program(s), ".install-lock"), { recursive: true });
      standIn(
        s.bin,
        tool,
        `case "$*" in *${path}) echo "${tool}: $*: ${why}" >&2; exit 1;; esac\nexec '${toolPaths.get(tool)}' "$@"`,
      );
      const said = installFrom(s, "1.2.3", pkg);
      if (!locked) expect(leftovers(s)).toEqual([]);
      return `${said?.get("result")}:${said?.get("at")}`;
    };
    const full = "No space left on device";
    const other = "Input/output error";
    expect(without("mkdir", "/program", full)).toBe("install-failed:space");
    expect(without("mkdir", "/program", other)).toBe("install-failed:folder");
    expect(without("mkdir", "/.install-lock", full)).toBe("install-failed:space");
    expect(without("mkdir", "/.install-lock", other)).toBe("install-failed:folder");
    expect(without("mkdir", "/.install-lock", full, true)).toBe("install-failed:busy");
    expect(without("mktemp", "/.install-XXXXXX", full)).toBe("install-failed:space");
    expect(without("mktemp", "/.install-XXXXXX", other)).toBe("install-failed:temp");
  });
});

describe("a full disk", () => {
  it("is space when the download can't be written, or tar says so", () => {
    const writing = scratch(["head"]);
    const pkg = makePackage(writing.root, "1.2.3");
    downloader(writing, pkg.file);
    standIn(writing.bin, "head", "cat > /dev/null\nexit 1");
    const said = installFrom(writing, "1.2.3", pkg);
    expect([said?.get("result"), said?.get("at")]).toEqual(["install-failed", "space"]);
    expect(leftovers(writing)).toEqual([]);

    for (const [line, at] of [
      ["tar: clawtrate-engine/lib/node: Cannot write: No space left on device", "space"],
      ["tar: Error is not recoverable: exiting now", "unpack"],
    ] as const) {
      const unpacking = scratch(["tar"]);
      downloader(unpacking, pkg.file);
      standIn(unpacking.bin, "tar", `echo '${line}' >&2\nexit 2`);
      const failed = installFrom(unpacking, "1.2.3", pkg);
      expect([failed?.get("result"), failed?.get("at")]).toEqual(["install-failed", at]);
      expect(leftovers(unpacking)).toEqual([]);
    }
  });
});

/** A scratch home whose `uname` says Linux and whose `id` says user `sam`, id 1000. */
function linuxScratch(): Scratch {
  const s = scratch(["uname", "id"]);
  standIn(s.bin, "uname", "echo Linux");
  standIn(s.bin, "id", 'case "$1" in -u) echo 1000;; -un) echo sam;; *) exit 1;; esac');
  return s;
}

describe("identifying a stopped installation over SSH", () => {
  const saved = "0b7c4f2e-9a1d-4c3b-8e5f-6a7b8c9d0e1f";
  const other = "12345678-9abc-def0-1234-56789abcdef0";

  function stopped() {
    const s = scratch();
    const home = join(s.home, ".clawtrate-engine");
    const current = join(program(s), "current");
    mkdirSync(join(current, "bin"), { recursive: true });
    mkdirSync(join(current, "lib"));
    symlinkSync(process.execPath, join(current, "lib", "node"));
    standIn(
      join(current, "bin"),
      "clawtrate-engine",
      [
        `if [ "$1" = status ]; then echo '{"running":false}'; exit 1; fi`,
        'echo "$*" >> "$HOME/changed"',
      ].join("\n"),
    );
    const file = join(home, "record.sqlite");
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)");
    db.prepare("INSERT INTO meta VALUES (?, ?)").run("engine_id", saved);
    db.close();
    const call = (script: string, ...args: string[]) =>
      spawnSync("/bin/sh", ["-c", scriptCommand(script, args)], {
        env: { HOME: s.home, PATH: s.bin },
        encoding: "utf8",
        timeout: 30_000,
      });
    return { home, file, call, changed: join(s.home, "changed"), folder: program(s) };
  }

  it("#7862: an old stopped program is recognised without starting it or writing SQLite files", () => {
    const { home, file, call, changed } = stopped();
    const before = readFileSync(file);
    const read = call(REMOVAL_STATUS_SCRIPT);
    expect(JSON.parse(read.stdout)).toEqual({ running: false, engineId: saved });
    expect(readdirSync(home).sort()).toEqual(["program", "record.sqlite"]);
    expect(readFileSync(file)).toEqual(before);
    expect(existsSync(changed)).toBe(false);
    expect(call(CHECKED_UNINSTALL, saved, "stopped").status).toBe(0);
    expect(readFileSync(changed, "utf8")).toBe("service uninstall --json\n");
  });

  it("#7862: each command checks the computer that actually receives it after the name changes", () => {
    const { call, changed, folder } = stopped();
    for (const step of [CHECKED_PAIR, CHECKED_TUNNEL_OFF, CHECKED_UNINSTALL, CHECKED_REMOVE]) {
      expect(call(step, other, "stopped").status).toBe(UNVERIFIED);
    }
    expect(existsSync(changed)).toBe(false);
    expect(existsSync(folder)).toBe(true);
  });

  it("#7862: a missing, linked or unsettled record cannot authorise an uninstall", () => {
    const { call, file, changed } = stopped();
    writeFileSync(file + "-wal", "unsettled");
    expect(call(REMOVAL_STATUS_SCRIPT).status).toBe(UNSETTLED);
    expect(call(CHECKED_UNINSTALL, saved, "stopped").status).toBe(UNVERIFIED);
    rmSync(file + "-wal");
    writeFileSync(file + ".copy", readFileSync(file));
    rmSync(file);
    expect(call(CHECKED_UNINSTALL, saved, "stopped").status).toBe(UNVERIFIED);
    symlinkSync(file + ".copy", file);
    expect(call(CHECKED_UNINSTALL, saved, "stopped").status).toBe(UNVERIFIED);
    expect(existsSync(changed)).toBe(false);
  });
});

describe("the remove script", () => {
  it("removes the program and its link, and leaves the bots' data", () => {
    const s = scratch();
    const pkg = makePackage(s.root, "1.2.3");
    downloader(s, pkg.file);
    installFrom(s, "1.2.3", pkg);
    mkdirSync(join(s.home, ".clawtrate-engine", "bots", "helper"), { recursive: true });
    writeFileSync(join(s.home, ".clawtrate-engine", "record.sqlite"), "kept");
    expect(run(s, REMOVE_SCRIPT, [])?.get("result")).toBe("removed");
    expect(readdirSync(join(s.home, ".clawtrate-engine")).sort()).toEqual([
      "bots",
      "record.sqlite",
    ]);
    expect(existsSync(join(s.home, ".local", "bin", "clawtrate-engine"))).toBe(false);
    // Removing again finds nothing to remove.
    expect(run(s, REMOVE_SCRIPT, [])?.get("result")).toBe("removed");
  });

  it("reads no lingering on a Mac", () => {
    const s = scratch(["uname"]);
    standIn(s.bin, "uname", "echo Darwin");
    const said = run(s, REMOVE_SCRIPT, []);
    expect(said?.get("result")).toBe("removed");
    expect([said?.has("linger"), said?.has("user")]).toEqual([false, false]);
  });

  it("reads lingering on Linux by its property alone: on, off, or unknown for anything else", () => {
    for (const [answer, linger] of [
      ["echo Linger=yes", "on"],
      ["echo Linger=no", "off"],
      ["echo Linger=maybe", "unknown"],
      ["echo Failed to get user: No such user >&2; exit 1", "unknown"],
    ] as const) {
      const s = linuxScratch();
      standIn(s.bin, "loginctl", `printf "%s " "$@" > '${join(s.root, "asked")}'\n${answer}`);
      const said = run(s, REMOVE_SCRIPT, []);
      expect([said?.get("result"), said?.get("linger")], answer).toEqual(["removed", linger]);
      expect(said?.get("user")).toBe("sam");
      expect(readFileSync(join(s.root, "asked"), "utf8")).toBe(
        "show-user --property=Linger -- 1000 ",
      );
    }
    // No `loginctl` at all: unknown.
    const none = linuxScratch();
    expect(run(none, REMOVE_SCRIPT, [])?.get("linger")).toBe("unknown");
  });

  it("#5139: reads the engine's Tailscale record as one line, and never one that is a link", () => {
    const s = scratch();
    const engineHome = join(s.home, ".clawtrate-engine");
    const recordPath = join(engineHome, TUNNEL_RECORD);
    mkdirSync(engineHome);
    // None there: nothing said.
    expect(run(s, REMOVE_SCRIPT, [])?.has("tunnel")).toBe(false);
    // Its line breaks would be lines of the script's own: they are spaces.
    writeFileSync(recordPath, '{"added":\n[]}\nresult=7:removed\nlinger=2:on\n');
    const said = run(s, REMOVE_SCRIPT, []);
    expect(said?.get("tunnel")).toBe('{"added": []} result=7:removed linger=2:on ');
    expect(said?.get("linger")).not.toBe("on");
    expect(readFileSync(recordPath, "utf8")).toContain("result=7:removed");
    // A long one is read one byte past the limit, for the package to refuse.
    writeFileSync(recordPath, "x".repeat(TUNNEL_RECORD_LIMIT * 2));
    expect(run(s, REMOVE_SCRIPT, [])?.get("tunnel")).toHaveLength(TUNNEL_RECORD_LIMIT + 1);
    // A link is not read, as the engine reads none.
    const elsewhere = join(s.root, "elsewhere.json");
    writeFileSync(elsewhere, '{"added":[]}');
    rmSync(recordPath);
    symlinkSync(elsewhere, recordPath);
    expect(run(s, REMOVE_SCRIPT, [])?.has("tunnel")).toBe(false);
  });

  it("leaves a ~/.local/bin link that points elsewhere", () => {
    const s = scratch();
    mkdirSync(join(s.home, ".local", "bin"), { recursive: true });
    symlinkSync("/elsewhere/clawtrate-engine", join(s.home, ".local", "bin", "clawtrate-engine"));
    expect(run(s, REMOVE_SCRIPT, [])?.get("result")).toBe("removed");
    expect(readlinkSync(join(s.home, ".local", "bin", "clawtrate-engine"))).toBe(
      "/elsewhere/clawtrate-engine",
    );
  });
});

describe("the scripts", () => {
  it("are each one line with no single quote, so any shell hands them to sh whole", () => {
    for (const script of SCRIPTS) {
      expect(script).not.toMatch(/['\n\r!]/);
      expect(script).not.toContain("\\\\");
    }
  });

  it("#7445: renewal names the kept engine and passes no output back over SSH", () => {
    const s = scratch();
    const at = dirname(join(s.home, ENGINE_PROGRAM));
    mkdirSync(at, { recursive: true });
    const asked = join(s.root, "asked");
    const program = (code: number) =>
      standIn(
        at,
        "clawtrate-engine",
        `echo "$@" >"${asked}"; echo "Code: MADEUPCODEABCDEFGHIJ"; echo "why" >&2; exit ${code}`,
      );
    for (const code of [0, 1]) {
      program(code);
      const { status, stdout, stderr } = spawnSync(
        "/bin/sh",
        ["-c", scriptCommand(ENGINE_KEY_SCRIPT, [ENGINE_ID])],
        { env: { HOME: s.home, PATH: s.bin }, encoding: "utf8", timeout: 30_000 },
      );
      expect({ status, stdout, stderr }).toEqual({ status: code, stdout: "", stderr: "why\n" });
      expect(readFileSync(asked, "utf8")).toBe(`pair --renew-for ${ENGINE_ID}\n`);
    }
  });

  it("#5582: each that runs the engine's program ends with 127 where there is none, in macOS's sh too", () => {
    const s = scratch();
    const runs = /exec (?="\$HOME\/)/;
    const those = SCRIPTS.filter((script) => runs.test(script));
    expect(those.length).toBeGreaterThan(5);
    for (const script of those)
      // As given, and as macOS's `sh` goes on from an `exec` that found nothing: with 126.
      for (const each of [script, script.replace(runs, "exit 126; $&")]) {
        const { status } = spawnSync("/bin/sh", ["-c", scriptCommand(each, [])], {
          env: { HOME: s.home, PATH: s.bin },
          timeout: 30_000,
        });
        expect(status, each).toBe(127);
      }
  });
});

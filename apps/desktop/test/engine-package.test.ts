// `pnpm engine:package` with no network and no vault: the runner (git, pnpm, fleet, security,
// codesign, ditto, notarytool, patchelf) and the fetcher are stand-ins, so these checks show what
// the script does with their answers and what reaches the output folder. The Node.js binaries,
// libatomic and the Ubuntu packages are small hand-built stand-ins with the real layouts.
import { spawnSync } from "node:child_process";
import type * as ChildProcess from "node:child_process";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  verify,
  type KeyObject,
} from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { isMainThread } from "node:worker_threads";
import { zstdCompressSync } from "node:zlib";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { releaseConnections } from "../packaging/connections.ts";
import { buildEnvironment } from "../packaging/release-beta.ts";
import { LINK_FILE, LINK_IDENTIFIER } from "../packaging/computer-link.ts";
import { Stopping } from "../packaging/engine-stop.ts";
import * as enginePackaging from "../packaging/engine-package.ts";
import * as computerProof from "../packaging/computer-proof.ts";
import * as engineBuild from "../../../packages/engine/scripts/build.ts";
import { SCHEMA_VERSION } from "../../../packages/engine/src/schema.ts";
import { UPDATE_KEYS } from "../../../packages/engine/src/update-keys.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  EM_AARCH64,
  EM_X86_64,
  LC_BUILD_VERSION,
  machOMinos,
  readElf,
} from "../packaging/engine-binary.ts";
import {
  cacheFolder,
  debDownload,
  debFile,
  ENGINE_BUILT,
  FEED_FILE,
  GPL3,
  holdMacFloor,
  LAUNCHER,
  LIBATOMIC_FILE,
  libatomicFiles,
  NOTICES,
  nodeDownload,
  packageComputerEngine,
  packageEngine,
  parseOptions,
  PATCHELF_MISSING,
  patchelfMismatch,
  SIGNATURE_FILE,
  SUMS_FILE,
  TEAM_SCRIPT,
  type Deps,
  type Fetch,
} from "../packaging/engine-package.ts";
import {
  ENGINE_LIBATOMIC,
  ENGINE_NODE_VERSION,
  ENGINE_PATCHELF_VERSION,
  isLinuxTarget,
  LIBATOMIC_COPYRIGHT_PATH,
  LIBATOMIC_PATH,
  nodeTarball,
  type EngineTarget,
  type LibatomicPins,
  type LinuxTarget,
} from "../packaging/engine-pins.ts";
import {
  FEED_KEY_NAME,
  FEED_PUBLIC_KEYS,
  NODE_IDENTIFIER,
  signFeed,
} from "../packaging/engine-sign.ts";
import {
  gzipFixed,
  readAr,
  readTar,
  readTarGz,
  writeTar,
  type ReadEntry,
} from "../packaging/engine-tar.ts";
import { CHAT_SERVICE, PUSH_SENDER_URL } from "../packaging/beta-files.ts";
import { engineDefines, enginePackage } from "../packaging/update-defines.ts";
import {
  engineFiles,
  packEngine,
  SECRET_NAMES,
  SECURITY,
  Stop,
  takeReleaseLock,
  XCRUN,
  type Run,
  type RunResult,
} from "../packaging/release-beta.ts";
import type * as Haptics from "../packaging/haptics.ts";
import { answered, holdsValue, SETTING_NAMES, SETTINGS } from "./fixtures/launches.ts";

// Every program is the real one, but in a test that answers them (`answered`).
vi.mock("node:child_process", async (original) =>
  (await import("./fixtures/launches.ts")).watched(await original<typeof ChildProcess>()),
);
vi.mock("../packaging/haptics.ts", async (original) => ({
  ...(await original<typeof Haptics>()),
  nodeHeaders: () => "/headers",
}));

const VERSION = "0.1.1-beta.20261209.1";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const TEAM = "ABCDE12345";
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * A 64-bit little-endian ELF file with one segment and a dynamic section, as a linker lays one
 * out: the given NEEDED libraries and RUNPATH, then `tail`, which makes each file its own.
 */
function elf(options: {
  machine: number;
  needed?: string[];
  runpath?: string | null;
  tail?: string;
}): Buffer {
  const needed = options.needed ?? [];
  const names = [...needed, ...(options.runpath ? [options.runpath] : [])];
  const offsets: bigint[] = [];
  let next = 1;
  for (const name of names) {
    offsets.push(BigInt(next));
    next += Buffer.byteLength(name) + 1;
  }
  const strings = Buffer.from(`\0${names.map((name) => `${name}\0`).join("")}`);
  const tags: Array<[bigint, bigint]> = needed.map((_, i) => [1n, offsets[i]!]);
  if (options.runpath) tags.push([29n, offsets.at(-1)!]);
  const base = 0x400000n;
  const dynamic = 64 + 2 * 56;
  const strtab = dynamic + (tags.length + 3) * 16;
  tags.push([5n, base + BigInt(strtab)], [10n, BigInt(strings.length)], [0n, 0n]);
  const tail = Buffer.from(options.tail ?? "");
  const total = BigInt(strtab + strings.length + tail.length);
  const out = Buffer.alloc(strtab);
  out.write("\x7fELF", 0, "latin1");
  out.set([2, 1, 1], 4);
  out.writeUInt16LE(3, 16);
  out.writeUInt16LE(options.machine, 18);
  out.writeUInt32LE(1, 20);
  out.writeBigUInt64LE(64n, 32);
  out.writeUInt16LE(64, 52);
  out.writeUInt16LE(56, 54);
  out.writeUInt16LE(2, 56);
  // PT_LOAD over the whole file, then PT_DYNAMIC.
  out.writeUInt32LE(1, 64);
  out.writeBigUInt64LE(base, 80);
  out.writeBigUInt64LE(total, 96);
  out.writeBigUInt64LE(total, 104);
  out.writeUInt32LE(2, 120);
  out.writeBigUInt64LE(BigInt(dynamic), 128);
  out.writeBigUInt64LE(base + BigInt(dynamic), 136);
  out.writeBigUInt64LE(BigInt(tags.length * 16), 152);
  tags.forEach(([tag, value], i) => {
    out.writeBigInt64LE(tag, dynamic + i * 16);
    out.writeBigUInt64LE(value, dynamic + i * 16 + 8);
  });
  return Buffer.concat([out, strings, tail]);
}

/** A thin 64-bit Mach-O header with one LC_BUILD_VERSION for macOS `major.minor`, then `tail`. */
function machO(major: number, minor: number, tail = "", patch = 0): Buffer {
  const out = Buffer.alloc(32 + 24);
  out.writeUInt32LE(0xfeedfacf, 0);
  out.writeUInt32LE(0x0100000c, 4);
  out.writeUInt32LE(2, 12);
  out.writeUInt32LE(1, 16);
  out.writeUInt32LE(24, 20);
  out.writeUInt32LE(LC_BUILD_VERSION, 32);
  out.writeUInt32LE(24, 36);
  out.writeUInt32LE(1, 40);
  out.writeUInt32LE((major << 16) | (minor << 8) | patch, 44);
  out.writeUInt32LE(26 << 16, 48);
  return Buffer.concat([out, Buffer.from(tail)]);
}

const MACHINE: Record<LinuxTarget, number> = { "linux-x64": EM_X86_64, "linux-arm64": EM_AARCH64 };

/** The Linux Node.js: needs libatomic, with the RUNPATH patchelf gave it, if any. */
const linuxNode = (target: LinuxTarget, runpath: string | null = null) =>
  elf({
    machine: MACHINE[target],
    needed: ["libatomic.so.1", "libstdc++.so.6", "libc.so.6"],
    runpath,
    tail: `node for ${target}\n`,
  });

/** Each target's Node.js as nodejs.org ships it: Mach-O at macOS 13.5, or ELF. */
const nodeBinary = (target: EngineTarget) =>
  isLinuxTarget(target) ? linuxNode(target) : machO(13, 5, `node for ${target}\n`);

/** A Node.js tarball as nodejs.org lays one out, with a stand-in binary. */
function fakeNode(target: EngineTarget, binary = nodeBinary(target)): Buffer {
  const top = `node-v${ENGINE_NODE_VERSION}-${target}`;
  return gzipFixed(
    writeTar(
      [
        { path: `${top}/`, mode: 0o755 },
        { path: `${top}/bin/`, mode: 0o755 },
        { path: `${top}/bin/node`, mode: 0o755, data: binary },
        { path: `${top}/bin/npm`, mode: 0o755, data: Buffer.from("npm\n") },
        { path: `${top}/LICENSE`, mode: 0o644, data: Buffer.from("Node.js licence\n") },
        { path: `${top}/README.md`, mode: 0o644, data: Buffer.from("readme\n") },
      ],
      1_700_000_000,
    ),
  );
}

const TARGETS: EngineTarget[] = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"];
const NODES = new Map(TARGETS.map((target) => [target, fakeNode(target)]));
const PINS = Object.fromEntries(
  TARGETS.map((target) => [target, sha256(NODES.get(target)!)]),
) as Record<EngineTarget, string>;

/** An `ar` archive of `members`, as a Debian package is one. */
function ar(members: Array<[string, Uint8Array]>): Buffer {
  const parts: Uint8Array[] = [Buffer.from("!<arch>\n")];
  for (const [name, data] of members) {
    const fields = [name.padEnd(16), "0".padEnd(12), "0".padEnd(6), "0".padEnd(6)];
    parts.push(
      Buffer.from(`${fields.join("")}${"100644".padEnd(8)}${String(data.length).padEnd(10)}\`\n`),
    );
    parts.push(data);
    if (data.length % 2) parts.push(Buffer.from("\n"));
  }
  return Buffer.concat(parts);
}

function checksum(block: Buffer): void {
  block.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
}

/** A tarball as dpkg-deb lays one out, with `./` paths: files, then symbolic links. */
function debTar(files: Record<string, Uint8Array | string>, links: Record<string, string>): Buffer {
  const time = 1_647_686_192;
  const plain = writeTar(
    Object.entries(files).map(([path, data]) => ({
      path: `./${path}`,
      mode: 0o644,
      data: Buffer.from(data),
    })),
    time,
  );
  const linked = Object.entries(links).map(([path, to]) => {
    const block = Buffer.from(
      writeTar([{ path: `./${path}`, mode: 0o777, data: Buffer.alloc(0) }], time).subarray(0, 512),
    );
    block.write("2", 156);
    block.write(to, 157);
    checksum(block);
    return block;
  });
  return Buffer.concat([plain.subarray(0, plain.length - 1024), ...linked, Buffer.alloc(1024)]);
}

/** A Debian package whose `member` holds `files` and `links`. */
const deb = (
  files: Record<string, Uint8Array | string>,
  links: Record<string, string> = {},
  member = "data.tar.zst",
) =>
  ar([
    ["debian-binary", Buffer.from("2.0\n")],
    ["control.tar.zst", zstdCompressSync(writeTar([], 0))],
    [member, zstdCompressSync(debTar(files, links))],
  ]);

const LINUX: LinuxTarget[] = ["linux-x64", "linux-arm64"];
const libatomic = (target: LinuxTarget, machine = MACHINE[target]) =>
  elf({ machine, needed: ["libc.so.6"], tail: `libatomic for ${target}\n` });
const COPYRIGHT = "libatomic: GPL-3.0 with the GCC Runtime Library Exception 3.1\n";

/** libatomic1 as Ubuntu lays it out: the versioned file, and the soname linked to it. */
const libraryDeb = (target: LinuxTarget, library = libatomic(target)) =>
  deb(
    { [`${dirname(LIBATOMIC_PATH[target])}/libatomic.so.1.2.0`]: library },
    {
      [LIBATOMIC_PATH[target]]: "libatomic.so.1.2.0",
      "usr/share/doc/libatomic1": "gcc-12-base",
    },
  );
const licenseDeb = () =>
  deb({
    "usr/share/doc/gcc-12-base/TODO.Debian": "todo\n",
    [LIBATOMIC_COPYRIGHT_PATH]: COPYRIGHT,
  });

const DEBS = new Map(
  LINUX.flatMap((target) => [
    [ENGINE_LIBATOMIC[target].library.url, libraryDeb(target)],
    [ENGINE_LIBATOMIC[target].license.url, licenseDeb()],
  ]),
);
const LIBATOMIC_PINS = Object.fromEntries(
  LINUX.map((target) => {
    const { library, license } = ENGINE_LIBATOMIC[target];
    return [
      target,
      {
        library: { url: library.url, sha256: sha256(DEBS.get(library.url)!) },
        license: { url: license.url, sha256: sha256(DEBS.get(license.url)!) },
      },
    ];
  }),
) as Record<LinuxTarget, LibatomicPins>;
const DEB_NAMES = [...DEBS.keys()].map((url) => basename(url));

const ok = (stdout = "", stderr = ""): RunResult => ({ status: 0, stdout, stderr });
const failed = (stderr = ""): RunResult => ({ status: 1, stdout: "", stderr });

/** Ten capital letters or digits, different every time. */
const keyId = () =>
  [...randomBytes(10)].map((byte) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[byte % 36]).join("");

interface WorldOptions {
  secrets?: boolean;
  notary?: string;
  platform?: NodeJS.Platform;
  /** The team the keychain's Developer ID belongs to. */
  identityTeam?: string;
  /** What the built engine says of its team: what it was built with, by default. */
  reportTeam?: (built: string | undefined) => { team?: string | null };
  /** What the built engine says of its record schema: the source's own, by default. */
  reportSchema?: { schema?: unknown };
  /** What the built engine holds of the channel service: what it was given, by default. */
  chat?: readonly string[];
  /** Runs while notarytool "waits". */
  duringNotary?: () => void;
  /** Missing, or there but changing nothing. */
  patchelf?: "missing" | "inert";
  /** What `patchelf --version` prints: the pinned version, by default. */
  patchelfSays?: string;
}

/** The tools and the vault a run reaches, as stand-ins that record each call. */
function world(options: WorldOptions = {}) {
  const root = tempDir("engine-root-");
  const state = tempDir("engine-state-");
  const cache = join(tempDir("engine-cache-"), "node");
  mkdirSync(join(root, dirname(NOTICES)), { recursive: true });
  writeFileSync(join(root, NOTICES), "Third-party notices\n");
  mkdirSync(join(root, dirname(GPL3)), { recursive: true });
  writeFileSync(join(root, GPL3), "GNU GPL version 3\n");
  mkdirSync(join(root, dirname(TEAM_SCRIPT)), { recursive: true });
  writeFileSync(join(root, TEAM_SCRIPT), `#!/bin/sh\nCLAWTRATE_TEAM_ID="${TEAM}"\n`);
  const feedKeys = generateKeyPairSync("ed25519");
  const p8 = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" });
  // Every value its own, so a search for one finds only where that one went.
  const vault: Record<string, string> = {
    APPLE_CLAWTRATE_DEVELOPER_ID_P12_BASE64: randomBytes(48).toString("base64"),
    APPLE_CLAWTRATE_DEVELOPER_ID_P12_PASSWORD: `pw-${randomBytes(18).toString("base64url")}`,
    APPLE_CLAWTRATE_NOTARY_API_KEY_P8: String(p8),
    APPLE_CLAWTRATE_NOTARY_API_KEY_ID: keyId(),
    APPLE_CLAWTRATE_NOTARY_ISSUER_ID: randomUUID(),
    [FEED_KEY_NAME]: String(feedKeys.privateKey.export({ format: "pem", type: "pkcs8" })),
  };
  const calls: Array<{ command: string; args: string[]; env?: NodeJS.ProcessEnv | undefined }> = [];
  let searchList = ["/keychains/login.keychain-db"];
  const original = [...searchList];
  const notarized = new Map<string, Buffer>();
  const fetched: string[] = [];
  const exits: number[] = [];
  const runner: Run = (command, args, opts = {}) => {
    calls.push({ command, args, env: opts.env });
    if (command === "git") {
      if (args[0] === "rev-parse") return ok(`${COMMIT}\n`);
      if (args[0] === "show") return ok("1765000000\n");
      if (args[0] === "status") return ok("");
    }
    if (command === "pnpm" && args[0] === "engine:build") {
      const file = join(root, ENGINE_BUILT);
      mkdirSync(dirname(file), { recursive: true });
      const chat =
        options.chat ?? Object.keys(CHAT_SERVICE).flatMap((name) => opts.env?.[name] ?? []);
      const built = {
        version: opts.env?.CLAWTRATE_ENGINE_VERSION,
        team: opts.env?.CLAWTRATE_ENGINE_TEAM_ID,
        computerLink: opts.env?.CLAWTRATE_ENGINE_TEAM_ID && 1,
        ...(chat.length > 0 && { chat }),
      };
      writeFileSync(file, `// engine ${JSON.stringify(built)}\n`);
      return ok();
    }
    if (command === process.execPath && args[1] === "--version") {
      const built = JSON.parse(readFileSync(args[0]!, "utf8").slice("// engine ".length)) as {
        version: string;
        team?: string;
        feed?: string;
        computerLink?: number;
      };
      const team = options.reportTeam?.(built.team) ?? { team: built.team ?? null };
      return ok(
        JSON.stringify({
          version: built.version,
          protocol: 1,
          ...(options.reportSchema ?? { schema: SCHEMA_VERSION }),
          ...team,
          feed: built.feed,
          computerLink: built.computerLink,
        }),
      );
    }
    if (command === "fleet") {
      const value = options.secrets === false ? undefined : vault[args[2]!];
      return value === undefined ? failed("no such secret") : ok(`${value}\n`);
    }
    if (command === SECURITY) {
      if (args[0] === "-i") return ok();
      if (args[0] === "show-keychain-info") return ok("", "lock-on-sleep timeout=3600s");
      if (args[0] === "find-identity")
        return ok(
          `  1) ${"A".repeat(40)} "Developer ID Application: Sideband Test (${options.identityTeam ?? TEAM})"\n     1 valid identities found\n`,
        );
      if (args[0] === "list-keychains" && args.includes("-s")) {
        searchList = args.slice(args.indexOf("-s") + 1);
        return ok();
      }
      if (args[0] === "list-keychains")
        return ok(searchList.map((path) => `    "${path}"`).join("\n"));
    }
    if (command === XCRUN && args[1] === "store-credentials") return ok();
    if (command === XCRUN && args[1] === "submit") {
      options.duringNotary?.();
      return ok(JSON.stringify({ status: options.notary ?? "Accepted", id: "1" }));
    }
    if (command === "/usr/bin/ditto") {
      const folder = args.at(-2)!;
      expect(tree(folder)).toEqual(
        TARGETS.filter((target) => !isLinuxTarget(target))
          .flatMap((target, i) => [
            target,
            join(target, "node"),
            join(target, LINK_FILE),
            ...(i === 0 ? [join(target, "connections.node")] : []),
          ])
          .sort(),
      );
      for (const path of tree(folder)) {
        const file = join(folder, path);
        if (statSync(file).isFile()) notarized.set(path, readFileSync(file));
      }
      return ok();
    }
    if (command === "patchelf") {
      if (options.patchelf === "missing")
        return { status: null, stdout: "", stderr: "", error: "ENOENT" };
      if (args[0] === "--version")
        return ok(options.patchelfSays ?? `patchelf ${ENGINE_PATCHELF_VERSION}\n`);
      if (args[0] === "--set-rpath") {
        // As the real one: the file's dynamic section gains the RUNPATH.
        const file = args[2]!;
        const target = basename(dirname(file)) as LinuxTarget;
        if (options.patchelf !== "inert") writeFileSync(file, linuxNode(target, args[1]!));
        return ok();
      }
    }
    if (command === "/usr/bin/codesign") {
      const file = args.at(-1)!;
      const link = basename(file) === LINK_FILE;
      const keychain = basename(file) === "connections.node";
      const identifier = keychain
        ? "dev.clawtrate.engine.connections"
        : link
          ? LINK_IDENTIFIER
          : NODE_IDENTIFIER;
      if (!link && !keychain) expect(basename(file)).toBe("node");
      if (args.includes("--sign")) {
        expect(args[args.indexOf("--identifier") + 1]).toBe(identifier);
        expect(args).toEqual(expect.arrayContaining(["--options", "runtime", "--timestamp"]));
        expect(args.includes("--entitlements")).toBe(!link && !keychain);
        // The signature changes the file, as codesign's does.
        writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from("signed\n")]));
        return ok();
      }
      if (args.includes("--verify")) {
        expect(args).toEqual(expect.arrayContaining(["--strict", "--all-architectures"]));
        return ok();
      }
      if ((link || keychain) && args.includes("--entitlements")) return ok();
      if (args.includes("--entitlements"))
        return ok(
          "<plist><dict><key>com.apple.security.cs.allow-jit</key><true/><key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/></dict></plist>",
        );
      if (args.includes("--display"))
        return ok(
          "",
          [
            `Executable=${file}`,
            `Identifier=${identifier}`,
            "CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+7 location=embedded",
            `Authority=Developer ID Application: Sideband Test (${TEAM})`,
            `TeamIdentifier=${TEAM}`,
          ].join("\n"),
        );
    }
    throw new Error(`unexpected call: ${command} ${args.join(" ")}`);
  };
  const fetch: Fetch = async (url) => {
    fetched.push(url);
    if (DEBS.has(url)) return DEBS.get(url)!;
    const target = TARGETS.find((name) => url.endsWith(nodeTarball(name)))!;
    return NODES.get(target)!;
  };
  const deps: Deps = {
    buildConnections: async (file) => writeFileSync(file, "native\n", { mode: 0o755 }),
    runner,
    buildLink: vi.fn((file: string, target: EngineTarget, team: string | null, digest: string) => {
      const binary = machO(12, 0, `${target} ${team} ${digest}\n`);
      if (target === "darwin-x64") binary.writeUInt32LE(0x01000007, 4);
      writeFileSync(file, binary, { mode: 0o755 });
    }),
    fetch,
    platform: options.platform ?? "darwin",
    now: () => new Date("2026-12-09T12:00:00Z"),
    env: { SOURCE_DATE_EPOCH: "1765280000" },
    connections: {},
    root,
    state,
    feedPublicKeys: [String(feedKeys.publicKey.export({ format: "pem", type: "spki" }))],
    pins: PINS,
    libatomic: LIBATOMIC_PINS,
    cache,
    exit: (code) => void exits.push(code),
  };
  return {
    root,
    state,
    cache,
    deps,
    calls,
    notarized,
    vault,
    fetched,
    exits,
    feedPublicKey: feedKeys.publicKey,
    searchList: () => searchList,
    original,
  };
}

const outOf = (root: string) => join(root, ".release/engine", VERSION);

function archive(root: string, target: EngineTarget) {
  const top = `clawtrate-engine-${VERSION}-${target}`;
  const entries = readTarGz(readFileSync(join(outOf(root), `${top}.tar.gz`)));
  return new Map(
    entries.filter((e) => e.type === "0").map((e) => [e.path.slice(top.length + 1), e.data]),
  );
}

function expectNotarized(w: ReturnType<typeof world>) {
  expect(NODE_IDENTIFIER).toBe("dev.clawtrate.engine.node");
  expect(LINK_IDENTIFIER).toBe("dev.clawtrate.engine.computer-link");
  expect(w.notarized.size).toBe(5);
  const firstMac = TARGETS.find((target) => !isLinuxTarget(target))!;
  const connections = w.notarized.get(join(firstMac, "connections.node"));
  expect(connections?.includes("signed\n")).toBe(true);
  for (const target of TARGETS.filter((t) => !isLinuxTarget(t))) {
    const files = archive(w.root, target);
    expect(files.get("lib/connections.node")).toEqual(connections);
    for (const name of ["node", LINK_FILE]) {
      const copy = w.notarized.get(join(target, name));
      expect(copy?.includes("signed\n")).toBe(true);
      expect(files.get(`lib/${name}`)).toEqual(copy);
    }
  }
}

/** Everything under `dir`, as relative paths. */
function tree(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
}

/** What `update` refuses in a tarball's listing, one line each; none for a good one. */
function listingProblems(entries: readonly ReadEntry[], top: string): string[] {
  const problems: string[] = [];
  if (entries.length >= 10_000) problems.push(`${entries.length} entries`);
  const tops = new Set(entries.map((entry) => entry.path.split("/")[0]));
  if (tops.size !== 1 || !tops.has(top)) problems.push(`top folders ${[...tops].join(", ")}`);
  const seen = new Map<string, string>();
  for (const { path, type } of entries) {
    // Only files and folders: no symbolic (2) or hard (1) link, device, FIFO or other kind.
    if (type !== "0" && type !== "5") problems.push(`${path} is of type ${type}`);
    if (path.startsWith("/")) problems.push(`${path} is absolute`);
    if (path.split("/").includes("..")) problems.push(`${path} holds ..`);
    const folded = path.replace(/\/$/, "").toLowerCase();
    const other = seen.get(folded);
    if (other !== undefined) problems.push(`${path} and ${other} differ only in case`);
    seen.set(folded, path);
  }
  return problems;
}

describe("the launcher", () => {
  it("runs the Node.js and engine beside its real folder", () => {
    expect(LAUNCHER.startsWith("#!/bin/sh\n")).toBe(true);
    expect(LAUNCHER).toContain('link=$(readlink "$self")');
    expect(LAUNCHER).toContain('dir=$(CDPATH= cd -P -- "$(dirname -- "$self")" && pwd -P)');
    expect(LAUNCHER.trimEnd().split("\n").at(-1)).toBe(
      'exec "$dir/../lib/node" "$dir/../lib/engine.mjs" "$@"',
    );
  });

  it.skipIf(process.platform === "win32")("follows a link to a link inside a linked folder", () => {
    const home = tempDir("engine-launcher-");
    const real = join(home, "program", `clawtrate-engine-${VERSION}-linux-x64`);
    mkdirSync(join(real, "bin"), { recursive: true });
    mkdirSync(join(real, "lib"));
    writeFileSync(join(real, "bin/clawtrate-engine"), LAUNCHER, { mode: 0o755 });
    // A stand-in Node.js that says what it was asked to run.
    writeFileSync(join(real, "lib/node"), '#!/bin/sh\nprintf "%s|" "$@"\n', { mode: 0o755 });
    writeFileSync(join(real, "lib/engine.mjs"), "");
    symlinkSync(`clawtrate-engine-${VERSION}-linux-x64`, join(home, "program/current"));
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    symlinkSync(
      "../../program/current/bin/clawtrate-engine",
      join(home, ".local/bin/clawtrate-engine"),
    );
    symlinkSync(".local/bin/clawtrate-engine", join(home, "engine"));
    const result = spawnSync("./engine", ["--version", "--json", "a b"], {
      cwd: home,
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", CDPATH: "/" },
    });
    expect(result.stderr).toBe("");
    const realBin = spawnSync("pwd", ["-P"], { cwd: join(real, "bin"), encoding: "utf8" });
    expect(result.stdout).toBe(`${realBin.stdout.trim()}/../lib/engine.mjs|--version|--json|a b|`);
  });
});

describe("the Node.js download", () => {
  it("refuses a tarball whose SHA-256 is not the pinned one, and caches nothing", async () => {
    const cache = join(tempDir("engine-cache-"), "node");
    const other = { ...PINS, "linux-x64": "0".repeat(64) };
    const got = nodeDownload("linux-x64", cache, async () => NODES.get("linux-x64")!, other);
    await expect(got).rejects.toThrow(Stop);
    await expect(got).rejects.toThrow(
      `${nodeTarball("linux-x64")} from nodejs.org does not have the SHA-256 that engine-pins.ts pins.`,
    );
    expect(tree(cache)).toEqual([]);
  });

  it("keeps a matching download in a private folder and drops a cached copy that no longer matches", async () => {
    const cache = join(tempDir("engine-cache-"), "node");
    let downloads = 0;
    const get: Fetch = async () => (downloads++, NODES.get("linux-arm64")!);
    await nodeDownload("linux-arm64", cache, get, PINS);
    await nodeDownload("linux-arm64", cache, get, PINS);
    expect(downloads).toBe(1);
    expect(statSync(cache).mode & 0o777).toBe(0o700);
    expect(statSync(join(cache, nodeTarball("linux-arm64"))).mode & 0o777).toBe(0o600);
    writeFileSync(join(cache, nodeTarball("linux-arm64")), "damaged");
    expect(sha256(await nodeDownload("linux-arm64", cache, get, PINS))).toBe(PINS["linux-arm64"]);
    expect(downloads).toBe(2);
    expect(tree(cache)).toEqual([nodeTarball("linux-arm64")]);
  });

  it("does not follow a link planted at the partial file's name", async () => {
    const cache = join(tempDir("engine-cache-"), "node");
    mkdirSync(cache, { mode: 0o700 });
    const elsewhere = join(tempDir("engine-elsewhere-"), "kept.txt");
    writeFileSync(elsewhere, "kept\n");
    const partial = `${join(cache, nodeTarball("linux-x64"))}.${process.pid}.partial`;
    symlinkSync(elsewhere, partial);
    await expect(
      nodeDownload("linux-x64", cache, async () => NODES.get("linux-x64")!, PINS),
    ).rejects.toThrow(`${partial} is already there. Remove it and run again.`);
    expect(readFileSync(elsewhere, "utf8")).toBe("kept\n");
    expect(lstatSync(partial).isSymbolicLink()).toBe(true);
    expect(existsSync(join(cache, nodeTarball("linux-x64")))).toBe(false);
  });

  it("caches in this user's cache folder, never one beside the output", () => {
    expect(cacheFolder("darwin", { XDG_CACHE_HOME: "/xdg" }, "/people/me")).toBe(
      "/people/me/Library/Caches/clawtrate-engine-package/node",
    );
    expect(cacheFolder("linux", {}, "/people/me")).toBe(
      "/people/me/.cache/clawtrate-engine-package/node",
    );
    expect(cacheFolder("linux", { XDG_CACHE_HOME: "/xdg" }, "/people/me")).toBe(
      "/xdg/clawtrate-engine-package/node",
    );
    // The XDG folder must be absolute; a relative one is ignored.
    expect(cacheFolder("linux", { XDG_CACHE_HOME: "rel" }, "/people/me")).toBe(
      "/people/me/.cache/clawtrate-engine-package/node",
    );
  });
});

it.each(["signed", "unsigned"])(
  "#3348: the %s Mac build has only three executables on both architectures",
  async (kind) => {
    const w = world({ platform: "darwin" });
    const flags = kind === "unsigned" ? ["--unsigned"] : [];
    const options = parseOptions(["--version", VERSION, ...flags], w.root);
    await packageEngine(options, w.deps);
    for (const target of TARGETS.filter((name) => !isLinuxTarget(name))) {
      const top = `clawtrate-engine-${VERSION}-${target}`;
      const entries = readTarGz(readFileSync(join(options.out, `${top}.tar.gz`)));
      const paths = entries.map(({ path }) => path);
      expect(paths.filter((path) => /\.app(?:\/|$)/i.test(path))).toEqual([]);
      const programs = entries.filter(({ type, mode }) => type === "0" && (mode & 0o111) !== 0);
      expect(programs.map(({ path }) => path)).toEqual([
        `${top}/bin/clawtrate-engine`,
        `${top}/lib/ClawtrateLink`,
        `${top}/lib/node`,
      ]);
      const files = archive(w.root, target);
      expect([...files.keys()].filter((name) => name.startsWith("lib/"))).toEqual([
        "lib/ClawtrateLink",
        ...(kind === "signed" ? ["lib/connections.node"] : []),
        "lib/engine.mjs",
        "lib/node",
      ]);
      const digest = sha256(files.get("lib/engine.mjs")!);
      const team = kind === "signed" ? TEAM : null;
      expect(w.deps.buildLink).toHaveBeenCalledWith(expect.any(String), target, team, digest);
      expect(files.get("lib/ClawtrateLink")!.includes(`${target} ${team} ${digest}`)).toBe(true);
    }
    expect(w.deps.buildLink).toHaveBeenCalledTimes(2);
    for (const target of TARGETS.filter(isLinuxTarget))
      expect([...archive(w.root, target).keys()].filter((name) => name.startsWith("lib/"))).toEqual(
        ["lib/engine.mjs", LIBATOMIC_FILE, "lib/node"],
      );
  },
);

describe("#3348: Mac package boundaries", () => {
  it("leaves both Linux tarballs identical across hosts and runs no Apple tools for Linux", async () => {
    const mac = world(),
      linux = world({ platform: "linux" });
    for (const w of [mac, linux]) {
      await packageEngine(
        parseOptions(
          ["--version", VERSION, "--unsigned", "--targets", "linux-arm64,linux-x64"],
          w.root,
        ),
        w.deps,
      );
      expect(w.deps.buildLink).not.toHaveBeenCalled();
      expect(
        w.calls.some(({ command }) =>
          [XCRUN, SECURITY, "/usr/bin/codesign", "/usr/bin/ditto"].includes(command),
        ),
      ).toBe(false);
    }
    for (const target of TARGETS.filter(isLinuxTarget)) {
      const file = `clawtrate-engine-${VERSION}-${target}.tar.gz`;
      expect(readFileSync(join(outOf(mac.root), file))).toEqual(
        readFileSync(join(outOf(linux.root), file)),
      );
    }
  });

  it.each([
    ["compile", "compile stopped"],
    ["missing", "Expected an executable"],
    ["cpu", "does not match the darwin-arm64 engine"],
    ["engine", "does not match the darwin-arm64 engine"],
    ["changed", "changed during packaging"],
  ])("stops signed and unsigned Mac builds on a link failure (%s)", async (failure, reason) => {
    for (const kind of ["signed", "unsigned"]) {
      const w = world();
      const build = w.deps.buildLink;
      let first = "";
      w.deps.buildLink = (file, target, team, digest) => {
        if (failure === "compile") throw new Error("compile stopped");
        if (failure === "missing") return;
        build(
          file,
          failure === "cpu" ? "darwin-x64" : target,
          team,
          failure === "engine" ? "0".repeat(64) : digest,
        );
        if (failure === "changed" && first) writeFileSync(first, "replaced");
        first = file;
      };
      const options = parseOptions(
        ["--version", VERSION, ...(kind === "unsigned" ? ["--unsigned"] : [])],
        w.root,
      );
      await expect(packageEngine(options, w.deps), kind).rejects.toThrow(reason);
      expect(existsSync(options.out)).toBe(false);
      expect(w.calls.some((c) => c.command === XCRUN && c.args[1] === "submit")).toBe(false);
    }
  });

  it.each([
    ["identity", "is not signed as dev.clawtrate.engine.computer-link"],
    ["team", "is not signed by team"],
    ["runtime", "is not signed with the hardened runtime"],
    ["entitlements", "must have no entitlements"],
    ["notary copy", "changed during packaging"],
    ["verified file", "changed during packaging"],
  ])("rejects the wrong %s before writing an archive", async (failure, message) => {
    const w = world();
    const { runner } = w.deps;
    w.deps.runner = (command, args, opts) => {
      const result = runner(command, args, opts);
      if (command === "/usr/bin/ditto" && failure === "notary copy")
        writeFileSync(join(args.at(-2)!, "darwin-x64", LINK_FILE), "replaced");
      const file = args.at(-1)!;
      if (
        command === "/usr/bin/codesign" &&
        basename(file) === LINK_FILE &&
        args[0] === "--display"
      ) {
        if (failure === "verified file" && args.includes("--entitlements"))
          writeFileSync(file, "replaced");
        if (failure === "entitlements" && args.includes("--entitlements"))
          return ok("<plist><dict><key>keychain-access-groups</key><dict/></dict></plist>");
        if (failure === "identity")
          return ok("", result.stderr.replace(LINK_IDENTIFIER, NODE_IDENTIFIER));
        if (failure === "team") return ok("", result.stderr.replaceAll(TEAM, "AAAAA11111"));
        if (failure === "runtime") return ok("", result.stderr.replace("(runtime)", "(none)"));
      }
      return result;
    };
    await expect(
      packageEngine(parseOptions(["--version", VERSION], w.root), w.deps),
    ).rejects.toThrow(message);
    expect(existsSync(outOf(w.root))).toBe(false);
  });
});

describe("an unsigned package", () => {
  it("packs the private copy it checked even if another build replaces the checkout's engine", async () => {
    const w = world();
    const options = parseOptions(
      ["--version", VERSION, "--unsigned", "--targets", "darwin-arm64"],
      w.root,
    );
    const { runner } = w.deps;
    let checked = "";
    w.deps.runner = (command, args, opts) => {
      const result = runner(command, args, opts);
      if (command === process.execPath && args[1] === "--version") {
        checked = args[0]!;
        writeFileSync(join(w.root, ENGINE_BUILT), "// another build");
      }
      return result;
    };
    await packageEngine(options, w.deps);
    const top = `clawtrate-engine-${VERSION}-darwin-arm64`;
    const entries = readTarGz(readFileSync(join(options.out, `${top}.tar.gz`)));
    expect(entries.find((entry) => entry.path === `${top}/lib/engine.mjs`)!.data.toString()).toBe(
      `// engine {"version":"${VERSION}"}\n`,
    );
    expect(basename(dirname(checked))).toMatch(/^\.engine-package-/);
    expect(existsSync(checked)).toBe(false);
  });

  it("is byte-identical across two builds, with each entry's name and mode", async () => {
    const first = world({ platform: "linux" });
    const second = world({ platform: "linux" });
    const options = (root: string) => parseOptions(["--version", VERSION, "--unsigned"], root);
    const written = await packageEngine(options(first.root), first.deps);
    // Another day, another folder: the same bytes.
    second.deps.now = () => new Date("2027-01-01T00:00:00Z");
    await packageEngine(options(second.root), second.deps);
    for (const w of [first, second]) {
      expect(w.deps.buildLink).not.toHaveBeenCalled();
      expect(
        w.calls.some(({ command }) =>
          [XCRUN, SECURITY, "/usr/bin/codesign", "/usr/bin/ditto"].includes(command),
        ),
      ).toBe(false);
    }
    expect(written).toEqual(
      [
        ...TARGETS.map((target) => `clawtrate-engine-${VERSION}-${target}.tar.gz`),
        SUMS_FILE,
        FEED_FILE,
      ].sort(),
    );
    expect(tree(outOf(first.root))).toEqual(written);
    for (const target of TARGETS) {
      const name = `clawtrate-engine-${VERSION}-${target}.tar.gz`;
      const bytes = readFileSync(join(outOf(first.root), name));
      expect(sha256(bytes)).toBe(sha256(readFileSync(join(outOf(second.root), name))));
      // gzip: no time in the header, Unix as its system.
      expect([...bytes.subarray(4, 8)]).toEqual([0, 0, 0, 0]);
      expect(bytes[9]).toBe(3);
      const top = `clawtrate-engine-${VERSION}-${target}`;
      const entries = readTarGz(bytes);
      const linux = isLinuxTarget(target);
      // Linux carries libatomic, its copyright file and the GPL it names, as plain files; macOS
      // none of them.
      expect(entries.map((entry) => [entry.path, entry.type, entry.mode.toString(8)])).toEqual([
        [`${top}/`, "5", "755"],
        [`${top}/LICENSES/`, "5", "755"],
        ...(linux ? [[`${top}/LICENSES/GPL-3`, "0", "644"]] : []),
        [`${top}/LICENSES/THIRD-PARTY-NOTICES.txt`, "0", "644"],
        ...(linux ? [[`${top}/LICENSES/libatomic-copyright`, "0", "644"]] : []),
        [`${top}/LICENSES/node-LICENSE`, "0", "644"],
        [`${top}/bin/`, "5", "755"],
        [`${top}/bin/clawtrate-engine`, "0", "755"],
        [`${top}/lib/`, "5", "755"],
        [`${top}/lib/engine.mjs`, "0", "644"],
        ...(linux ? [[`${top}/${LIBATOMIC_FILE}`, "0", "644"]] : []),
        [`${top}/lib/node`, "0", "755"],
        [`${top}/manifest.json`, "0", "644"],
      ]);
      for (const entry of entries) {
        expect([entry.uid, entry.gid, entry.uname, entry.gname]).toEqual([0, 0, "", ""]);
        expect(entry.mtime).toBe(1765280000);
      }
      const file = (path: string) => entries.find((entry) => entry.path === `${top}/${path}`)!.data;
      expect(file("bin/clawtrate-engine").toString()).toBe(LAUNCHER);
      // The Linux Node.js with RUNPATH $ORIGIN; the macOS one as nodejs.org ships it.
      expect(file("lib/node")).toEqual(
        isLinuxTarget(target) ? linuxNode(target, "$ORIGIN") : nodeBinary(target),
      );
      if (isLinuxTarget(target)) {
        expect(file(LIBATOMIC_FILE)).toEqual(libatomic(target));
        expect(file("LICENSES/libatomic-copyright").toString()).toBe(COPYRIGHT);
        expect(file("LICENSES/GPL-3").toString()).toBe("GNU GPL version 3\n");
      }
      expect(file("LICENSES/node-LICENSE").toString()).toBe("Node.js licence\n");
      expect(file("LICENSES/THIRD-PARTY-NOTICES.txt").toString()).toBe("Third-party notices\n");
      expect(JSON.parse(file("manifest.json").toString())).toEqual({
        version: VERSION,
        commit: COMMIT,
        node: ENGINE_NODE_VERSION,
        target,
        // Linux records the patchelf that set Node.js's RUNPATH; macOS used none.
        ...(linux ? { patchelf: ENGINE_PATCHELF_VERSION } : {}),
      });
    }
    // Built once, with the version and no team; no secret read, nothing signed.
    const tools = first.calls.map((call) => call.command);
    const builds = first.calls.filter((call) => call.command === "pnpm");
    expect(builds).toHaveLength(1);
    expect(builds[0]!.env!.CLAWTRATE_ENGINE_VERSION).toBe(VERSION);
    expect(builds[0]!.env).not.toHaveProperty("CLAWTRATE_ENGINE_TEAM_ID");
    expect(tools).not.toContain("fleet");
    expect(tools).not.toContain("/usr/bin/codesign");
    // patchelf set RUNPATH $ORIGIN on each Linux Node.js, and touched no macOS one.
    const patched = first.calls.filter(
      (call) => call.command === "patchelf" && call.args[0] === "--set-rpath",
    );
    expect(patched.map((call) => [call.args[1], basename(dirname(call.args[2]!))])).toEqual(
      LINUX.map((target) => ["$ORIGIN", target]),
    );
    // The downloads are in the user's cache, and the work folder is gone.
    expect(readdirSync(dirname(outOf(first.root)))).toEqual([VERSION]);
    expect(tree(first.cache)).toEqual(
      [...TARGETS.map((target) => nodeTarball(target)), ...DEB_NAMES].sort(),
    );
  });

  it("writes tarballs that update's listing rules accept", async () => {
    const { root, deps } = world({ platform: "linux" });
    await packageEngine(parseOptions(["--version", VERSION, "--unsigned"], root), deps);
    for (const target of TARGETS) {
      const top = `clawtrate-engine-${VERSION}-${target}`;
      const entries = readTarGz(readFileSync(join(outOf(root), `${top}.tar.gz`)));
      expect(listingProblems(entries, top), target).toEqual([]);
    }
    // The check itself finds each kind of problem.
    const entry = (path: string, type = "0") => ({ path, type }) as ReadEntry;
    expect(
      listingProblems(
        [
          entry("t/"),
          entry("t/a", "2"),
          entry("t/b", "1"),
          entry("/t/c"),
          entry("t/../d"),
          entry("t/E"),
          entry("t/e"),
          entry("u/f"),
        ],
        "t",
      ),
    ).toEqual([
      "top folders t, , u",
      "t/a is of type 2",
      "t/b is of type 1",
      "/t/c is absolute",
      "t/../d holds ..",
      "t/e and t/E differ only in case",
    ]);
  });

  it("leaves the team unset even when the environment names one", async () => {
    const w = world({ platform: "linux" });
    w.deps.env = { ...w.deps.env, CLAWTRATE_ENGINE_TEAM_ID: TEAM };
    await packageEngine(parseOptions(["--version", VERSION, "--unsigned"], w.root), w.deps);
    const build = w.calls.find((call) => call.command === "pnpm")!;
    expect(build.env).not.toHaveProperty("CLAWTRATE_ENGINE_TEAM_ID");
  });

  it.each([{ team: TEAM }, {}, { team: "" }])(
    "refuses an unsigned engine whose team is not null exactly (%j)",
    async (said) => {
      const w = world({ platform: "linux", reportTeam: () => said });
      await expect(
        packageEngine(parseOptions(["--version", VERSION, "--unsigned"], w.root), w.deps),
      ).rejects.toThrow("The built engine does not say its team is null.");
      expect(existsSync(outOf(w.root))).toBe(false);
    },
  );

  it.each([{}, { schema: SCHEMA_VERSION - 1 }, { schema: String(SCHEMA_VERSION) }])(
    "#8386: refuses an engine that doesn't say its own record schema (%j), and writes nothing",
    async (said) => {
      const w = world({ platform: "linux", reportSchema: said });
      await expect(
        packageEngine(parseOptions(["--version", VERSION, "--unsigned"], w.root), w.deps),
      ).rejects.toThrow(`The built engine does not say its record schema is ${SCHEMA_VERSION}.`);
      expect(existsSync(outOf(w.root))).toBe(false);
    },
  );

  it("refuses an engine that doesn't have apps off when CLAWTRATE_APPS asks for that, and writes nothing", async () => {
    const w = world({ platform: "linux" });
    w.deps.env = { ...w.deps.env, CLAWTRATE_APPS: "off" };
    await expect(
      packageEngine(parseOptions(["--version", VERSION, "--unsigned"], w.root), w.deps),
    ).rejects.toThrow("does not have apps on or off as CLAWTRATE_APPS asks");
    // The bundler was given the setting; what it built just didn't have it.
    expect(w.calls.find(({ command }) => command === "pnpm")?.env).toMatchObject({
      CLAWTRATE_APPS: "off",
    });
    expect(existsSync(outOf(w.root))).toBe(false);
  });

  it("writes the feed and the sums under the engine's own names", async () => {
    const { root, deps } = world({ platform: "linux" });
    await packageEngine(
      parseOptions(
        ["--version", VERSION, "--unsigned", "--targets", "linux-x64,darwin-arm64"],
        root,
      ),
      deps,
    );
    expect(deps.buildLink).not.toHaveBeenCalled();
    expect(
      [...archive(root, "darwin-arm64").keys()].filter((name) => name.startsWith("lib/")),
    ).toEqual(["lib/engine.mjs", "lib/node"]);
    expect(
      [...archive(root, "linux-x64").keys()].filter((name) => name.startsWith("lib/")),
    ).toEqual(["lib/engine.mjs", LIBATOMIC_FILE, "lib/node"]);
    const out = outOf(root);
    const feed = JSON.parse(readFileSync(join(out, FEED_FILE), "utf8"));
    const tarball = (target: EngineTarget) =>
      readFileSync(join(out, `clawtrate-engine-${VERSION}-${target}.tar.gz`));
    expect(feed).toEqual({
      format: 1,
      version: VERSION,
      releaseDate: "2026-12-09T12:00:00.000Z",
      files: Object.fromEntries(
        (["darwin-arm64", "linux-x64"] as const).map((target) => [
          target,
          {
            url: `https://github.com/sidebandstudio/clawtrate/releases/download/v${VERSION}/clawtrate-engine-${VERSION}-${target}.tar.gz`,
            size: tarball(target).length,
            sha256: sha256(tarball(target)),
          },
        ]),
      ),
    });
    expect(readFileSync(join(out, SUMS_FILE), "utf8")).toBe(
      (["darwin-arm64", "linux-x64"] as const)
        .map(
          (target) => `${sha256(tarball(target))}  clawtrate-engine-${VERSION}-${target}.tar.gz\n`,
        )
        .join(""),
    );
    // The desktop beta's own names on the same release stay its own.
    for (const name of ["feed.json", "SHA256SUMS", SIGNATURE_FILE])
      expect(existsSync(join(out, name)), name).toBe(false);
  });

  it("#438: packages a three-numbered version, which the app's build takes as its engine package", async () => {
    const { root, deps } = world({ platform: "linux" });
    await packageEngine(parseOptions(["--version", "0.2.0", "--unsigned"], root), deps);
    const path = join(root, ".release/engine", "0.2.0", FEED_FILE);
    const text = readFileSync(path, "utf8");
    // The check the app's build makes of the staged feed (update-defines.ts).
    const pkg = enginePackage(path, text, "0.2.0");
    expect(pkg.version).toBe("0.2.0");
    for (const target of TARGETS)
      expect(pkg.files[target].url).toBe(
        `https://github.com/sidebandstudio/clawtrate/releases/download/v0.2.0/clawtrate-engine-0.2.0-${target}.tar.gz`,
      );
    // What the main bundle carries, and what the release names beside the app's files.
    const defined = engineDefines({
      CLAWTRATE_ENGINE_VERSION: "0.2.0",
      CLAWTRATE_ENGINE_FEED: path,
    });
    expect(defined.__CLAWTRATE_ENGINE_VERSION__).toBe('"0.2.0"');
    expect(JSON.parse(JSON.parse(defined.__CLAWTRATE_ENGINE_PACKAGE__!))).toEqual(pkg);
    expect(engineFiles("0.2.0").slice(0, 4)).toEqual(
      TARGETS.map((target) => `clawtrate-engine-0.2.0-${target}.tar.gz`),
    );
    expect(() => enginePackage(path, text, "0.2.1")).toThrow("is not for version 0.2.1");
  });
});

describe("the feed's signature", () => {
  it("is the base64 of an Ed25519 signature over the exact bytes, and must verify", () => {
    const keys = generateKeyPairSync("ed25519");
    const feed = Buffer.from('{"format":1}\n');
    const publicPem = String(keys.publicKey.export({ format: "pem", type: "spki" }));
    const sig = signFeed(feed, keys.privateKey, [publicPem]);
    expect(sig.endsWith("\n")).toBe(true);
    expect(verify(null, feed, keys.publicKey, Buffer.from(sig.trim(), "base64"))).toBe(true);
    expect(
      verify(
        null,
        Buffer.from('{"format":1} \n'),
        keys.publicKey,
        Buffer.from(sig.trim(), "base64"),
      ),
    ).toBe(false);
    // A key that is not the engine's pinned one is refused.
    expect(() => signFeed(feed, keys.privateKey)).toThrow(
      "The feed's signature does not verify against the engine's public key.",
    );
  });

  it("is checked against every key the engine's update-keys.ts lists", () => {
    expect(FEED_PUBLIC_KEYS).toEqual(UPDATE_KEYS);
  });

  it("still signs with a listed key once a newer one is listed beside it", () => {
    const pem = (key: KeyObject) => String(key.export({ format: "pem", type: "spki" }));
    const old = generateKeyPairSync("ed25519");
    const next = generateKeyPairSync("ed25519");
    const feed = Buffer.from('{"format":1}\n');
    expect(() =>
      signFeed(feed, old.privateKey, [pem(old.publicKey), pem(next.publicKey)]),
    ).not.toThrow();
    expect(() => signFeed(feed, old.privateKey, [pem(next.publicKey)])).toThrow(
      "does not verify against the engine's public key",
    );
  });
});

describe("the private Mac package", () => {
  const origin = "https://trial.test";
  const line = Buffer.from(
    JSON.stringify({
      format: 1,
      mode: "computer-use-proof",
      kind: "engine-darwin",
      commit: COMMIT,
      version: VERSION,
      origin,
    }) + "\n",
  );

  function trial() {
    const w = world();
    const env = {
      ...w.deps.env,
      CLAWTRATE_MAC_COMPUTER_PROOF: "1",
      CLAWTRATE_MAC_PROOF_ORIGIN: origin,
      CLAWTRATE_ENGINE_FEED_URL: origin + "/engine/feed.json",
      CLAWTRATE_ENGINE_VERSION: VERSION,
      CLAWTRATE_COMMIT: COMMIT,
    };
    const session = {
      signing: { keychain: "/held/release.keychain-db", identity: "B".repeat(40), teamId: TEAM },
      folder: tempDir("trial-session-"),
      stopping: new Stopping(w.deps.exit),
      submit: vi.fn(async (args: string[]) => w.deps.runner(XCRUN, args)),
    };
    const out = tempDir("trial-output-");
    return { w, env, out, session, deps: { ...w.deps, env } };
  }

  function selection() {
    return vi
      .spyOn(computerProof, "readComputerProof")
      .mockImplementation(async (build, env) => computerProof.checkComputerProof(build, env, line));
  }

  function bundle(overrides: Record<string, unknown> = {}) {
    return vi
      .spyOn(engineBuild, "buildEngine")
      .mockImplementation(async (dir, version, team, feed) => {
        mkdirSync(dir);
        const file = join(dir, "engine.mjs");
        writeFileSync(
          file,
          "// engine " +
            JSON.stringify({
              version,
              team,
              feed,
              computerLink: 1,
              ...overrides,
            }),
        );
        return file;
      });
  }

  it("#3348: only the selected two Mac packages use the private feed and verified link", async () => {
    const { w, deps, session, out, env } = trial();
    using read = selection();
    using build = bundle();
    const written = await packageComputerEngine(out, deps, session);
    expect(read).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledOnce();
    const selected: computerProof.ComputerProof = await read.mock.results[0]!.value;
    expect(build).toHaveBeenCalledWith(
      expect.any(String),
      VERSION,
      TEAM,
      env.CLAWTRATE_ENGINE_FEED_URL,
      undefined,
      selected,
    );
    expect(session.submit).toHaveBeenCalledOnce();
    expect(w.calls.some(({ command }) => command === "pnpm" || command === SECURITY)).toBe(false);
    expect(w.notarized.size).toBe(5);
    const connections = w.notarized.get(join(computerProof.MAC_TARGETS[0], "connections.node"));
    expect(connections?.includes("signed\n")).toBe(true);
    expect(w.deps.buildLink).toHaveBeenCalledTimes(2);
    const text = readFileSync(join(out, FEED_FILE), "utf8");
    const signature = readFileSync(join(out, SIGNATURE_FILE), "utf8");
    expect(verify(null, Buffer.from(text), w.feedPublicKey, Buffer.from(signature, "base64"))).toBe(
      true,
    );
    expect(text).not.toMatch(/github|clawtrate\.dev/);
    const manifest = enginePackage("engine-feed.json", text, VERSION, selected);
    expect(Object.keys(manifest.files).sort()).toEqual(computerProof.MAC_TARGETS);
    expect(written).toEqual(
      [
        SIGNATURE_FILE,
        FEED_FILE,
        SUMS_FILE,
        ...Object.values(selected.engine).map((url) => basename(url)),
      ].sort(),
    );
    for (const target of computerProof.MAC_TARGETS) {
      const name = basename(selected.engine[target]);
      const bytes = readFileSync(join(out, name));
      expect(manifest.files[target]).toEqual({
        url: selected.engine[target],
        size: bytes.length,
        sha256: sha256(bytes),
      });
      const leaves = new Map(readTarGz(bytes).map((entry) => [entry.path, entry.data]));
      const lib = name.slice(0, -".tar.gz".length) + "/lib/";
      expect(leaves.get(lib + "connections.node")).toEqual(connections);
      for (const file of ["node", LINK_FILE]) {
        const signed = w.notarized.get(join(target, file));
        expect(signed).toBeDefined();
        expect(leaves.get(lib + file)).toEqual(signed);
      }
      expect(w.deps.buildLink).toHaveBeenCalledWith(
        expect.any(String),
        target,
        TEAM,
        sha256(leaves.get(lib + "engine.mjs")!),
        selected,
      );
    }
  });

  it("#3348: an ordinary package cannot inherit a selection or use its files", async () => {
    const { w, deps, session, out } = trial();
    using read = selection();
    const options = parseOptions(["--version", VERSION], w.root);
    await expect(packageEngine(options, deps, session)).rejects.toThrow("cannot inherit");
    await expect(packageComputerEngine(options.out, deps, session)).rejects.toThrow("own output");
    expect(read).not.toHaveBeenCalled();
    session.signing.teamId = "ZZZZZ99999";
    await expect(packageComputerEngine(out, deps, session)).rejects.toThrow("does not match");
    expect(w.calls.every(({ command }) => command === "git")).toBe(true);
    expect(tree(out)).toEqual([]);
  });

  it("#3348: a trial never stages the engine inside its checkout through an alias", async () => {
    const { w, deps, session, out } = trial();
    using read = selection();
    using build = bundle();
    const alias = join(out, "source");
    symlinkSync(w.root, alias, "junction");
    await expect(packageComputerEngine(join(alias, "trial"), deps, session)).rejects.toThrow(
      "own output",
    );
    expect(existsSync(join(w.root, "trial"))).toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
  });

  it("#3348: the trial leaves a replacement engine output folder untouched", async () => {
    const { deps, session, out } = trial();
    using read = selection();
    using build = bundle();
    const submit = session.submit.getMockImplementation()!;
    session.submit.mockImplementation(async (args) => {
      const result = await submit(args);
      renameSync(out, join(session.folder, "original"));
      mkdirSync(out);
      return result;
    });
    await expect(packageComputerEngine(out, deps, session)).rejects.toThrow("own output");
    expect(read).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledOnce();
    expect(tree(out)).toEqual([]);
  });

  it("#3348: a trial creates a missing engine folder only while it is still absent", async () => {
    for (const compete of [false, true]) {
      const { deps, session, out } = trial();
      using build = bundle();
      const target = join(out, "engine");
      using read = vi
        .spyOn(computerProof, "readComputerProof")
        .mockImplementation(async (kind, env) => {
          expect(existsSync(target)).toBe(false);
          if (compete) mkdirSync(target);
          return computerProof.checkComputerProof(kind, env, line);
        });
      const run = packageComputerEngine(target, deps, session);
      if (compete) {
        await expect(run).rejects.toThrow("own output");
        expect(tree(target)).toEqual([]);
        expect(build).not.toHaveBeenCalled();
      } else {
        await expect(run).resolves.toContain(FEED_FILE);
        expect(existsSync(join(target, FEED_FILE))).toBe(true);
      }
      expect(read).toHaveBeenCalledOnce();
    }
  });

  it("#3348: a mismatched engine or changed checkout stops a trial before signing", async () => {
    for (const invalid of [
      { feed: "https://other.test/engine/feed.json" },
      { computerLink: 0 },
      {},
    ]) {
      const { w, deps, session, out } = trial();
      using read = selection();
      using build = bundle(invalid);
      const runner = deps.runner;
      if (!Object.keys(invalid).length) {
        deps.runner = (command, args, options) => {
          if (command === "git" && args[0] === "status" && build.mock.calls.length)
            return ok(" M file");
          return runner(command, args, options);
        };
      }
      await expect(packageComputerEngine(out, deps, session)).rejects.toThrow(
        /computer connection|does not match/,
      );
      expect(read).toHaveBeenCalledOnce();
      expect(build).toHaveBeenCalledOnce();
      expect(session.submit).not.toHaveBeenCalled();
      expect(w.calls.some(({ args }) => args.includes("--sign"))).toBe(false);
      expect(tree(out)).toEqual([]);
    }
  });
});

describe("a signed package", () => {
  it.each(Object.entries(CHAT_SERVICE))(
    "#9306: an engine built without %s ends the release, and no package is made",
    async (name, value) => {
      const given = Object.values(CHAT_SERVICE);
      const w = world({ chat: given.filter((each) => each !== value) });
      const deps = { ...w.deps, env: { ...w.deps.env, ...CHAT_SERVICE } };
      await expect(
        packageEngine(parseOptions(["--version", VERSION], w.root), deps),
      ).rejects.toThrow(`The built engine is not built with ${name}.`);
      expect(existsSync(outOf(w.root))).toBe(false);
    },
  );

  /** A release's own packaging of the engine, in the shell `env`; `chat`: what its build then holds. */
  const packed = async (env: NodeJS.ProcessEnv, chat?: readonly string[]) => {
    const w = world(chat && { chat });
    const deps = { ...w.deps, env: { ...w.deps.env, ...env } };
    using _ = vi.spyOn(enginePackaging, "DEPS").mockReturnValue(deps);
    const session = {
      signing: { keychain: "/held/k.keychain-db", identity: "B".repeat(40), teamId: TEAM },
      folder: tempDir("engine-session-"),
      submit: vi.fn(async (args: string[]) => w.deps.runner(XCRUN, args)),
      stopping: new Stopping(w.deps.exit),
    };
    await packEngine(w.deps.runner, VERSION, outOf(w.root), session, SETTINGS);
    return w.calls.find((call) => call.args[0] === "engine:build")!.env!;
  };

  it("#4187: a release builds its engine with neither chat value, also when the shell has them", async () => {
    for (const env of [CHAT_SERVICE, { CLAWTRATE_ENGINE_CHAT_URL: "https://chat.example" }]) {
      const given = await packed(env);
      expect(given.CLAWTRATE_ENGINE_PUSH_URL).toBe(PUSH_SENDER_URL);
      for (const name of Object.keys(CHAT_SERVICE)) expect(given).not.toHaveProperty(name);
    }
  });

  it("#4187: a packaged engine that holds the chat values ends the release", async () => {
    await expect(packed({}, Object.values(CHAT_SERVICE))).rejects.toThrow(
      "The packaged engine is built with Slack and Discord.",
    );
    for (const value of Object.values(CHAT_SERVICE))
      await expect(packed({}, [value])).rejects.toThrow("only one of the chat values");
  });

  it("signs with a release's own lock and keychain when given them, taking neither again", async () => {
    const w = world();
    // The release holds the lock: a second take by this run would refuse.
    const release = takeReleaseLock(w.state);
    const folder = tempDir("engine-session-");
    const signing = {
      keychain: "/held/release.keychain-db",
      identity: "B".repeat(40),
      teamId: TEAM,
    };
    try {
      using deps = vi.spyOn(enginePackaging, "DEPS").mockReturnValue(w.deps);
      const stopping = new Stopping(w.deps.exit);
      const install = vi.spyOn(stopping, "install");
      const out = outOf(w.root);
      const submit = vi.fn(async (args: string[]) => w.deps.runner(XCRUN, args));
      const session = { signing, folder, submit, stopping };
      expect(await packEngine(w.deps.runner, VERSION, out, session, SETTINGS)).toEqual({
        team: TEAM,
      });
      expect(install).toHaveBeenCalledOnce();
      expect(submit).toHaveBeenCalledOnce();
      expect(readdirSync(out).sort()).toEqual(engineFiles(VERSION).sort());
      // With the sign-in settings the release took out of its environment.
      expect(deps.mock.calls).toEqual([[SETTINGS]]);
    } finally {
      release();
    }
    // No keychain made, no search list touched, and of the vault only the feed's key read.
    expect(w.calls.filter((call) => call.command === SECURITY)).toEqual([]);
    expect(w.searchList()).toEqual(w.original);
    expect(w.calls.filter((call) => call.command === "fleet").map((call) => call.args[2])).toEqual([
      FEED_KEY_NAME,
    ]);
    const signs = w.calls.filter(
      (call) => call.command === "/usr/bin/codesign" && call.args.includes("--sign"),
    );
    expect(signs).toHaveLength(5);
    expectNotarized(w);
    for (const call of signs)
      expect(call.args).toEqual(
        expect.arrayContaining(["--sign", signing.identity, "--keychain", signing.keychain]),
      );
    const submit = w.calls.find((call) => call.command === XCRUN && call.args[1] === "submit")!;
    expect(submit.args[2]).toBe(join(folder, "engine-mac.zip"));
    expect(submit.args).toEqual(expect.arrayContaining(["--keychain", signing.keychain]));
    expect(readdirSync(w.state).filter((name) => name.startsWith("clawtrate-signing-"))).toEqual(
      [],
    );
  });

  it("refuses a given keychain of another team than the pinned one", async () => {
    const w = world();
    const signing = {
      keychain: "/held/release.keychain-db",
      identity: "B".repeat(40),
      teamId: "ZZZZZ99999",
    };
    await expect(
      packageEngine(parseOptions(["--version", VERSION], w.root), w.deps, {
        signing,
        folder: tempDir("engine-session-"),
        stopping: new Stopping(w.deps.exit),
        submit: async (args) => w.deps.runner(XCRUN, args),
      }),
    ).rejects.toThrow(`The Developer ID is team ZZZZZ99999, not the pinned team ${TEAM}.`);
    expect(existsSync(outOf(w.root))).toBe(false);
  });

  it("signs and notarizes the Mac programs for the pinned team and signs the feed", async () => {
    const w = world();
    const written = await packageEngine(parseOptions(["--version", VERSION], w.root), w.deps);
    expect(written).toContain(SIGNATURE_FILE);
    const out = outOf(w.root);
    const feed = readFileSync(join(out, FEED_FILE));
    const sig = Buffer.from(readFileSync(join(out, SIGNATURE_FILE), "utf8").trim(), "base64");
    expect(verify(null, feed, w.feedPublicKey, sig)).toBe(true);
    expect(Object.keys(JSON.parse(String(feed)).files)).toEqual([...TARGETS].sort());

    const build = w.calls.find((call) => call.command === "pnpm")!;
    expect(build.env!.CLAWTRATE_ENGINE_TEAM_ID).toBe(TEAM);
    const signs = w.calls.filter(
      (call) => call.command === "/usr/bin/codesign" && call.args.includes("--sign"),
    );
    expect(signs).toHaveLength(5);
    expectNotarized(w);
    for (const call of signs) {
      expect(call.args).toEqual(expect.arrayContaining(["--options", "runtime", "--timestamp"]));
      if (basename(call.args.at(-1)!) !== "node") {
        expect(call.args).not.toContain("--entitlements");
        continue;
      }
      const plist = call.args[call.args.indexOf("--entitlements") + 1]!;
      const text = readFileSync(plist, "utf8");
      expect(text).toContain("<key>com.apple.security.cs.allow-jit</key>");
      expect(text).toContain("<key>com.apple.security.cs.allow-unsigned-executable-memory</key>");
    }
    const submits = w.calls.filter((call) => call.command === XCRUN && call.args[1] === "submit");
    expect(submits).toHaveLength(1);
    expect(submits[0]!.args).toEqual(expect.arrayContaining(["--wait"]));
    // The signed Node.js is the one shipped, for macOS only.
    for (const target of TARGETS) {
      const top = `clawtrate-engine-${VERSION}-${target}`;
      const node = readTarGz(readFileSync(join(out, `${top}.tar.gz`))).find(
        (entry) => entry.path === `${top}/lib/node`,
      )!;
      expect(node.data).toEqual(
        isLinuxTarget(target)
          ? linuxNode(target, "$ORIGIN")
          : Buffer.concat([nodeBinary(target), Buffer.from("signed\n")]),
      );
    }
    // Nothing here makes a tag or reaches GitHub.
    expect(w.calls.filter((call) => call.command === "gh")).toEqual([]);
    expect(
      w.calls.filter((call) => call.command === "git").map((call) => call.args[0]),
    ).not.toContain("tag");
    // The search list is back, the signing folder and the lock are gone.
    expect(w.searchList()).toEqual(w.original);
    expect(tree(w.state).filter((name) => name.startsWith("clawtrate-signing-"))).toEqual([]);
    expect(tree(join(w.state, "locks"))).toEqual([]);
  });

  it("#3633: packages disable sign-in by default and carry only the selected public release settings", () => {
    expect(JSON.parse(releaseConnections({}))).toEqual({ clientId: "", groups: [] });
    expect(
      JSON.parse(
        releaseConnections({
          CLAWTRATE_GOOGLE_CLIENT_ID: "desktop",
          CLAWTRATE_GOOGLE_GROUPS: "mail",
        }),
      ),
    ).toEqual({ clientId: "", groups: [] });
    const clientId = randomUUID();
    const config = releaseConnections({
      CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID: clientId,
      CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET: "made-up-secret",
      CLAWTRATE_RELEASE_GOOGLE_GROUPS: " calendar,unrecognized ",
      OTHER: "ignored",
    });
    expect(JSON.parse(config)).toEqual({
      clientId,
      clientSecret: "made-up-secret",
      groups: ["calendar"],
    });
  });

  it("#4249: without an early client id a package's settings text is as it was, whatever its early groups", () => {
    const own = {
      CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID: "test-desktop-client",
      CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET: "made-up-secret",
      CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail,calendar",
    };
    for (const early of [
      {},
      { CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID: " " },
      { CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS: "mail" },
    ]) {
      expect(releaseConnections(early)).toBe('{"clientId":"","groups":[]}');
      expect(releaseConnections({ ...own, ...early })).toBe(
        '{"clientId":"test-desktop-client","clientSecret":"made-up-secret","groups":["mail","calendar"]}',
      );
    }
  });

  it("#4249: a Mac engine isn't packaged with a client id or its client secret alone, and the refusal names the missing variable and no value", async () => {
    for (const early of ["", "EARLY_"]) {
      const id = `CLAWTRATE_RELEASE_GOOGLE_${early}CLIENT_ID`;
      const secret = `CLAWTRATE_RELEASE_GOOGLE_${early}CLIENT_SECRET`;
      for (const [given, missing] of [
        [id, secret],
        [secret, id],
      ] as const) {
        const refusal = `${missing} is missing: ${given} is set, and Google sign-in needs both.`;
        expect(() => releaseConnections({ [given]: "made-up-value", [missing]: " " })).toThrow(
          new Error(refusal),
        );
        const w = world();
        w.deps.connections = { [given]: "made-up-value" };
        await expect(
          packageEngine(parseOptions(["--version", VERSION], w.root), w.deps),
        ).rejects.toThrow(new Error(refusal));
        expect(w.calls).toEqual([]);
      }
    }
  });

  it("#4249: a signed Mac engine isn't packaged for a client with no group it knows, and the refusal names the variable and no value", async () => {
    for (const early of ["", "EARLY_"])
      for (const groups of [undefined, "gmail"]) {
        const name = `CLAWTRATE_RELEASE_GOOGLE_${early}`;
        const w = world();
        w.deps.connections = {
          [`${name}CLIENT_ID`]: "made-up-value",
          [`${name}CLIENT_SECRET`]: "made-up-value",
          [`${name}GROUPS`]: groups,
        };
        await expect(
          packageEngine(parseOptions(["--version", VERSION], w.root), w.deps),
        ).rejects.toThrow(
          new Error(
            `${name}GROUPS names no group: ${name}CLIENT_ID is set, and Google sign-in needs mail, calendar or both.`,
          ),
        );
        expect(w.calls).toEqual([]);
      }
  });

  it("#3679: the release's app build compiles the same sign-in settings as this engine", async () => {
    // Made-up public settings, given to the release as the maintainer would.
    const settings = {
      CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID: "test-desktop-client",
      CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET: "made-up-secret",
      CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail,calendar",
      CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID: "early-client",
      CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET: "made-up-early",
      CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS: "calendar",
    };
    const w = world();
    let engineEnv: NodeJS.ProcessEnv | undefined;
    w.deps.connections = settings;
    w.deps.buildConnections = async (file, env) => {
      engineEnv = env;
      writeFileSync(file, "native\n", { mode: 0o755 });
    };
    await packageEngine(parseOptions(["--version", VERSION], w.root), w.deps);
    // The engine's bundler gets none of them.
    const bundler = w.calls.find((call) => call.args[0] === "engine:build");
    expect(bundler?.env).toBeDefined();
    expect(Object.keys(bundler!.env!).filter((name) => name in settings)).toEqual([]);
    const engine = releaseConnections(engineEnv!);
    expect(JSON.parse(engine)).toEqual({
      clientId: "test-desktop-client",
      clientSecret: "made-up-secret",
      groups: ["mail", "calendar"],
      early: { clientId: "early-client", clientSecret: "made-up-early", groups: ["calendar"] },
    });
    const app = buildEnvironment(
      { PATH: "/usr/bin", ...settings },
      { keychain: "/private/k/release.keychain-db", identity: "0".repeat(40), teamId: TEAM },
      1_790_000_000,
    );
    expect(releaseConnections(app)).toBe(engine);
  });

  it.each([
    ["is written", 0],
    ["fails in the compiler", 1],
  ])(
    "#4249: of every program the engine's packaging starts, only the compiler sees the sign-in settings, when the package %s",
    async (_, code) => {
      for (const [name, value] of Object.entries(SETTINGS)) vi.stubEnv(name, value);
      vi.stubEnv("SOURCE_DATE_EPOCH", "1765280000");
      onTestFinished(() => void vi.unstubAllEnvs());
      const printed: string[] = [];
      for (const stream of ["log", "error"] as const) {
        const spy = vi.spyOn(console, stream);
        spy.mockImplementation((text) => void printed.push(String(text)));
        onTestFinished(() => spy.mockRestore());
      }
      const w = world();
      // The real tools' own steps, as the command has them, each program answered below.
      const { runner, buildLink, buildConnections, env, connections } = enginePackaging.DEPS();
      const deps = { ...w.deps, runner, buildLink, buildConnections, env, connections };
      const seen = answered((command, args, options) => {
        // The run reads its own start time, for the lock.
        if (command === "ps") return undefined;
        if (command === "/usr/bin/nm") return ok("_SecCodeCheckValidity (from Security)\n");
        if (command !== XCRUN || (args[0] !== "clang" && args[0] !== "lipo"))
          return w.deps.runner(command, args, options);
        const file = args.at(-1)!;
        const digest = /-DENGINE_DIGEST="(\w+)"/.exec(args.join(" "))?.[1];
        const target = args.includes("arm64") ? "darwin-arm64" : "darwin-x64";
        if (digest) w.deps.buildLink(file, target, TEAM, digest);
        else if (code !== 0) return failed("no");
        else writeFileSync(file, "native\n", { mode: 0o755 });
        return ok();
      });
      const ended = await enginePackaging.main(["--version", VERSION], deps);
      expect(ended, printed.join("\n")).toBe(code);
      // In its input, once for each slice. The groups are looked for in its environment alone.
      const compiler = {
        tool: "xcrun clang",
        sees: SETTING_NAMES.filter((name) => !name.endsWith("GROUPS")),
      };
      expect(seen.filter(({ sees }) => sees.length > 0)).toEqual(
        code === 0 ? [compiler, compiler] : [compiler],
      );
      const tools = ["git status", "pnpm engine:build", "xcrun clang", "nm -arch"];
      if (code === 0) tools.push("ps -o", "xcrun lipo", "xcrun notarytool", "codesign --force");
      expect(seen.map(({ tool }) => tool)).toEqual(expect.arrayContaining(tools));
      expect(holdsValue(printed.join("\n"))).toBe(false);
    },
  );

  it("#3633: ships the signed keychain module in both Mac engines alone", async () => {
    const w = world();
    await packageEngine(parseOptions(["--version", VERSION], w.root), w.deps);
    for (const target of TARGETS) {
      const top = `clawtrate-engine-${VERSION}-${target}`;
      const item = readTarGz(readFileSync(join(outOf(w.root), `${top}.tar.gz`))).find(
        (entry) => entry.path === `${top}/lib/connections.node`,
      );
      expect(item?.data.toString()).toBe(isLinuxTarget(target) ? undefined : "native\nsigned\n");
    }
  });

  it("gives no vault value to any tool's arguments or environment", async () => {
    const w = world();
    await packageEngine(parseOptions(["--version", VERSION], w.root), w.deps);
    const read = w.calls.filter((call) => call.command === "fleet").map((call) => call.args[2]);
    expect(read).toEqual([...SECRET_NAMES, FEED_KEY_NAME]);
    const seen = w.calls.map((call) => ({
      call: `${call.command} ${call.args.slice(0, 2).join(" ")}`,
      text: [
        call.command,
        ...call.args,
        ...Object.entries(call.env ?? {}).flatMap(([name, value]) => [name, value ?? ""]),
      ].join("\0"),
    }));
    const leaks: string[] = [];
    for (const [name, value] of Object.entries(w.vault)) {
      const lines = value.split(/\r?\n/).filter((line) => line.trim().length > 0);
      const needles = [
        value,
        Buffer.from(value).toString("base64"),
        ...(lines.length > 1 ? lines : []),
      ];
      for (const { call, text } of seen)
        for (const needle of needles)
          if (text.includes(needle)) leaks.push(`${name} reached ${call}`);
    }
    expect(leaks).toEqual([]);
  });

  it("builds nothing when the Developer ID is not the pinned team", async () => {
    const w = world({ identityTeam: "ZZZZZ99999" });
    await expect(
      packageEngine(parseOptions(["--version", VERSION], w.root), w.deps),
    ).rejects.toThrow(`The Developer ID is team ZZZZZ99999, not the pinned team ${TEAM}.`);
    expect(existsSync(outOf(w.root))).toBe(false);
    expect(w.searchList()).toEqual(w.original);
  });

  it("refuses an engine that does not say the team it was built with", async () => {
    const w = world({ reportTeam: () => ({ team: null }) });
    await expect(
      packageEngine(parseOptions(["--version", VERSION], w.root), w.deps),
    ).rejects.toThrow(`The built engine does not say its team is ${TEAM}.`);
    // An engine from before `update`, which says no team at all, is no signed release either.
    const old = world({ reportTeam: () => ({}) });
    await expect(
      packageEngine(parseOptions(["--version", VERSION], old.root), old.deps),
    ).rejects.toThrow(`The built engine does not say its team is ${TEAM}.`);
  });

  it("refuses a signed feed that would not list all four targets", async () => {
    const w = world();
    await expect(
      packageEngine(
        parseOptions(["--version", VERSION, "--targets", "darwin-arm64,darwin-x64"], w.root),
        w.deps,
      ),
    ).rejects.toThrow(
      "A signed feed lists all four targets: leave out --targets, or pass --unsigned.",
    );
    expect(w.calls).toEqual([]);
  });

  it("writes nothing once a SIGTERM comes while notarytool waits", async () => {
    const listeners = process.listenerCount("SIGTERM");
    const w = world({
      // Delivered while the tool blocks, as a real signal is: its handler can only run later.
      duringNotary: () =>
        isMainThread ? process.kill(process.pid, "SIGTERM") : process.emit("SIGTERM", "SIGTERM"),
    });
    await expect(
      packageEngine(parseOptions(["--version", VERSION], w.root), w.deps),
    ).rejects.toThrow("Stopped by SIGTERM. Nothing was written.");
    expect(w.exits).toEqual([130]);
    expect(readdirSync(dirname(outOf(w.root)))).toEqual([]);
    // Nothing was verified or signed after the stop.
    const afterNotary = w.calls.slice(
      w.calls.findIndex((call) => call.command === XCRUN && call.args[1] === "submit") + 1,
    );
    expect(afterNotary.filter((call) => call.command === "/usr/bin/codesign")).toEqual([]);
    expect(w.searchList()).toEqual(w.original);
    expect(tree(w.state).filter((name) => name.startsWith("clawtrate-signing-"))).toEqual([]);
    expect(tree(join(w.state, "locks"))).toEqual([]);
    expect(process.listenerCount("SIGTERM")).toBe(listeners);
  });

  it("leaves nothing written when a secret is missing", async () => {
    const w = world({ secrets: false });
    await expect(
      packageEngine(parseOptions(["--version", VERSION], w.root), w.deps),
    ).rejects.toThrow(
      `The vault has no value for ${SECRET_NAMES.join(", ")}. Nothing was written.`,
    );
    expect(existsSync(join(w.root, ".release"))).toBe(false);
    expect(w.calls.map((call) => call.command)).not.toContain("pnpm");
    expect(w.fetched).toEqual([]);
  });

  it("leaves nothing written when only the feed key is missing", async () => {
    const w = world();
    const runner = w.deps.runner;
    w.deps.runner = (command, args, opts) =>
      command === "fleet" && args[2] === FEED_KEY_NAME ? failed() : runner(command, args, opts);
    await expect(
      packageEngine(parseOptions(["--version", VERSION], w.root), w.deps),
    ).rejects.toThrow(`The vault has no value for ${FEED_KEY_NAME}. Nothing was written.`);
    expect(existsSync(join(w.root, ".release"))).toBe(false);
  });

  it("leaves no tarball or feed when Apple does not accept the Node.js", async () => {
    const w = world({ notary: "Invalid" });
    await expect(
      packageEngine(parseOptions(["--version", VERSION], w.root), w.deps),
    ).rejects.toThrow("Apple's notary service did not accept the engine's Mac programs (Invalid).");
    expect(readdirSync(dirname(outOf(w.root)))).toEqual([]);
    expect(w.searchList()).toEqual(w.original);
    expect(tree(join(w.state, "locks"))).toEqual([]);
  });

  it("is refused off macOS before anything is read or written", async () => {
    const w = world({ platform: "linux" });
    await expect(
      packageEngine(parseOptions(["--version", VERSION], w.root), w.deps),
    ).rejects.toThrow(
      "A signed engine release is made on macOS. Pass --unsigned to package it here.",
    );
    expect(w.calls).toEqual([]);
    expect(existsSync(join(w.root, ".release"))).toBe(false);
  });
});

describe("libatomic for Linux", () => {
  const x64 = ENGINE_LIBATOMIC["linux-x64"];

  it("refuses a package whose SHA-256 is not the pinned one, and caches nothing", async () => {
    const cache = join(tempDir("engine-cache-"), "node");
    const got = debDownload({ url: x64.library.url, sha256: "0".repeat(64) }, cache, async () =>
      DEBS.get(x64.library.url)!,
    );
    await expect(got).rejects.toThrow(Stop);
    await expect(got).rejects.toThrow(
      `libatomic1_12-20220319-1ubuntu1_amd64.deb from archive.ubuntu.com does not have the SHA-256 that engine-pins.ts pins.`,
    );
    expect(tree(cache)).toEqual([]);
    // A match is kept as Node.js's tarballs are: a private folder, a file only its owner reads.
    const pin = LIBATOMIC_PINS["linux-x64"].library;
    await debDownload(pin, cache, async () => DEBS.get(pin.url)!);
    expect(statSync(cache).mode & 0o777).toBe(0o700);
    expect(statSync(join(cache, basename(pin.url))).mode & 0o777).toBe(0o600);
  });

  it("pins Ubuntu 22.04's packages for each architecture, over https", () => {
    for (const target of LINUX) {
      const arch = target === "linux-x64" ? "amd64" : "arm64";
      const host =
        target === "linux-x64" ? "archive.ubuntu.com/ubuntu" : "ports.ubuntu.com/ubuntu-ports";
      const { library, license } = ENGINE_LIBATOMIC[target];
      expect(library.url).toBe(
        `https://${host}/pool/main/g/gcc-12/libatomic1_12-20220319-1ubuntu1_${arch}.deb`,
      );
      expect(license.url).toBe(
        `https://${host}/pool/main/g/gcc-12/gcc-12-base_12-20220319-1ubuntu1_${arch}.deb`,
      );
      for (const { sha256: pin } of [library, license]) expect(pin).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("takes exactly libatomic.so.1 through ar, zstd and tar, following its link inside the package", () => {
    const library = DEBS.get(x64.library.url)!;
    expect(readAr(library).map((member) => member.name)).toEqual([
      "debian-binary",
      "control.tar.zst",
      "data.tar.zst",
    ]);
    const files = libatomicFiles(
      "linux-x64",
      library,
      DEBS.get(x64.license.url)!,
      LIBATOMIC_PINS["linux-x64"],
    );
    expect(files.library).toEqual(libatomic("linux-x64"));
    expect(files.copyright.toString()).toBe(COPYRIGHT);
    // The arm64 package's own folder, and its own library.
    const arm = ENGINE_LIBATOMIC["linux-arm64"];
    expect(
      libatomicFiles("linux-arm64", DEBS.get(arm.library.url)!, DEBS.get(arm.license.url)!).library,
    ).toEqual(libatomic("linux-arm64"));
  });

  it.each(["K", "x", "g"])("refuses a long link target in a %s tar header", (type) => {
    const target = "a".repeat(101);
    const data = type === "K" ? `${target}\0` : `12 uid=1000\n115 linkpath=${target}\n`;
    const tar = debTar({ header: data }, { link: target.slice(0, 100) });
    tar.write(type, 156);
    checksum(tar.subarray(0, 512));
    expect(() => readTar(tar)).toThrow("The tarball has an extended link target.");
  });

  it("refuses a link that leaves the package, other kinds of entry, and what is no package", () => {
    const path = LIBATOMIC_PATH["linux-x64"];
    const name = "test.deb";
    for (const to of ["../../../../etc/shadow", "/usr/lib/x86_64-linux-gnu/libatomic.so.1.2.0"])
      expect(() => debFile(deb({ "etc/shadow": "secret" }, { [path]: to }), path, name)).toThrow(
        `${name}'s ${path} links outside the package.`,
      );
    expect(() => debFile(deb({}, { [path]: "libatomic.so.1.2.0" }), path, name)).toThrow(
      `${name} has no ${dirname(path)}/libatomic.so.1.2.0.`,
    );
    expect(() => debFile(deb({}, { [path]: "libatomic.so.1" }), path, name)).toThrow(
      `${name}'s ${path} goes through too many links.`,
    );
    expect(() => debFile(deb({ [path]: "x" }, {}, "data.tar.xz"), path, name)).toThrow(
      `${name} has no data.tar.zst.`,
    );
    expect(() => debFile(Buffer.from("not an archive"), path, name)).toThrow(
      `${name} is not a Debian package: it does not start as an ar archive.`,
    );
    expect(() => debFile(ar([["data.tar.zst", Buffer.from("plain")]]), path, name)).toThrow(
      `${name}'s data.tar.zst is not a zstd-compressed tarball.`,
    );
  });

  it("refuses a libatomic for another machine or word size", () => {
    const license = DEBS.get(x64.license.url)!;
    const arm = libraryDeb("linux-x64", libatomic("linux-x64", EM_AARCH64));
    expect(() => libatomicFiles("linux-x64", arm, license)).toThrow(
      `linux-x64: libatomic.so.1 is for ELF machine ${EM_AARCH64}, not ${EM_X86_64}.`,
    );
    const bits32 = libatomic("linux-x64");
    bits32[4] = 1;
    expect(() => libatomicFiles("linux-x64", libraryDeb("linux-x64", bits32), license)).toThrow(
      "linux-x64: libatomic.so.1 is not a 64-bit little-endian ELF file.",
    );
    expect(() =>
      libatomicFiles("linux-x64", libraryDeb("linux-x64", Buffer.from("text")), license),
    ).toThrow("linux-x64: libatomic.so.1 is not an ELF file.");
  });

  it("reads NEEDED and RUNPATH from the dynamic section, and none from a file without one", () => {
    expect(readElf(linuxNode("linux-arm64", "$ORIGIN"))).toEqual({
      machine: EM_AARCH64,
      needed: ["libatomic.so.1", "libstdc++.so.6", "libc.so.6"],
      runpath: "$ORIGIN",
    });
    expect(readElf(linuxNode("linux-x64")).runpath).toBeNull();
  });

  it("refuses ELF program headers that end past the file", () => {
    const truncated = linuxNode("linux-x64").subarray(0, 64 + 2 * 56 - 1);
    expect(() => readElf(truncated)).toThrow("has program headers outside the file");
  });

  it("refuses an ELF dynamic section that ends past the file", () => {
    const file = linuxNode("linux-x64");
    file.writeBigUInt64LE(BigInt(file.length), 152); // PT_DYNAMIC p_filesz
    expect(() => readElf(file)).toThrow("has a dynamic section outside the file");
  });

  it("refuses ELF strings that extend beyond the load segment", () => {
    const file = elf({ machine: EM_X86_64, needed: ["libc.so.6"] });
    file.writeBigUInt64LE(BigInt(file.length - 1), 96); // PT_LOAD p_filesz
    expect(() => readElf(file)).toThrow("has its dynamic strings outside every segment");
  });

  it("refuses ELF strings inside the load segment but past the file", () => {
    const file = elf({ machine: EM_X86_64, needed: ["libc.so.6"] });
    expect(() => readElf(file.subarray(0, -1))).toThrow("has its dynamic strings outside the file");
  });

  it.each([0n, 1n])("refuses an ELF string offset of DT_STRSZ + %s", (extra) => {
    const file = elf({ machine: EM_X86_64, needed: ["libc.so.6"] });
    const dynamic = 64 + 2 * 56;
    const size = file.readBigUInt64LE(dynamic + 2 * 16 + 8);
    file.writeBigUInt64LE(size + extra, dynamic + 8);
    expect(() => readElf(file)).toThrow("has a dynamic string outside its string table");
  });

  it("stops in one sentence, before building, when patchelf is missing", async () => {
    const w = world({ platform: "linux", patchelf: "missing" });
    await expect(
      packageEngine(parseOptions(["--version", VERSION, "--unsigned"], w.root), w.deps),
    ).rejects.toThrow(PATCHELF_MISSING);
    expect(PATCHELF_MISSING).toBe(
      `Install patchelf ${ENGINE_PATCHELF_VERSION} to package the Linux engine (brew install patchelf, or see docs/development/releases.md).`,
    );
    expect(w.calls.map((call) => call.command)).not.toContain("pnpm");
    expect(existsSync(outOf(w.root))).toBe(false);
    // macOS alone needs no patchelf.
    const mac = world({ platform: "linux", patchelf: "missing" });
    await packageEngine(
      parseOptions(
        ["--version", VERSION, "--unsigned", "--targets", "darwin-arm64,darwin-x64"],
        mac.root,
      ),
      mac.deps,
    );
    expect(mac.calls.map((call) => call.command)).not.toContain("patchelf");
    expect(mac.fetched.filter((url) => url.endsWith(".deb"))).toEqual([]);
  });

  it("stops in one sentence, before building, when patchelf is not the pinned version", async () => {
    expect(ENGINE_PATCHELF_VERSION).toBe("0.19.3");
    const cases: Array<[says: string, found: string]> = [
      ["patchelf 0.18.0\n", "0.18.0"],
      ["patchelf 0.19.4\n", "0.19.4"],
      ["patchelf 0.19.3\n…", "of an unknown version"],
      ["foo-patchelf 0.19.3", "of an unknown version"],
      ["patchelf\n", "of an unknown version"],
    ];
    for (const [says, found] of cases) {
      const w = world({ platform: "linux", patchelfSays: says });
      const sentence = `patchelf ${found} is installed, but the Linux engine is packaged with patchelf 0.19.3 exactly (see docs/development/releases.md).`;
      expect(patchelfMismatch(found)).toBe(sentence);
      await expect(
        packageEngine(
          parseOptions(["--version", VERSION, "--unsigned", "--targets", "linux-arm64"], w.root),
          w.deps,
        ),
      ).rejects.toThrow(sentence);
      expect(w.calls.map((call) => call.command)).not.toContain("pnpm");
      expect(w.calls.filter((call) => call.args[0] === "--set-rpath")).toEqual([]);
      expect(existsSync(outOf(w.root))).toBe(false);
    }
  });

  it("stops when Node.js's RUNPATH is unset after patchelf", async () => {
    const w = world({ platform: "linux", patchelf: "inert" });
    await expect(
      packageEngine(
        parseOptions(["--version", VERSION, "--unsigned", "--targets", "linux-x64"], w.root),
        w.deps,
      ),
    ).rejects.toThrow("linux-x64: Node.js's RUNPATH is unset after patchelf, not $ORIGIN.");
    expect(existsSync(outOf(w.root))).toBe(false);
  });
});

describe("the macOS floor", () => {
  it("takes a Node.js at macOS 13.5 and stops one at 14.0, naming the target, its minos and the floor", () => {
    expect(machOMinos(machO(13, 5))).toEqual({ major: 13, minor: 5, patch: 0 });
    expect(holdMacFloor("darwin-arm64", machO(13, 5))).toBe("13.5");
    expect(holdMacFloor("darwin-x64", machO(12, 0))).toBe("12.0");
    expect(() => holdMacFloor("darwin-arm64", machO(14, 0))).toThrow(
      `darwin-arm64: Node.js ${ENGINE_NODE_VERSION} needs macOS 14.0 (its minos), newer than the floor of macOS 13.5 that MACOS_OLDEST sets.`,
    );
    expect(() => holdMacFloor("darwin-x64", machO(13, 6))).toThrow("needs macOS 13.6");
    // 13.5 is 13.5.0, so a patch release of it is above the floor.
    expect(() => holdMacFloor("darwin-arm64", machO(13, 5, "", 1))).toThrow("needs macOS 13.5.1");
  });

  it("refuses a fat file, a file that is not Mach-O, and one with no LC_BUILD_VERSION", () => {
    const fat = Buffer.alloc(64);
    fat.writeUInt32BE(0xcafebabe, 0);
    expect(() => holdMacFloor("darwin-arm64", fat)).toThrow(
      "darwin-arm64: Node.js is a fat Mach-O file, not a thin one.",
    );
    expect(() => holdMacFloor("darwin-x64", linuxNode("linux-x64"))).toThrow(
      "darwin-x64: Node.js is not a thin 64-bit little-endian Mach-O file.",
    );
    const none = machO(13, 5);
    none.writeUInt32LE(0x19, 32);
    expect(() => holdMacFloor("darwin-arm64", none)).toThrow(
      "darwin-arm64: Node.js has no LC_BUILD_VERSION load command.",
    );
    const past = machO(13, 5);
    past.writeUInt32LE(4096, 20);
    expect(() => machOMinos(past)).toThrow("has load commands outside the file");
  });

  it("stops the package build when a macOS Node.js is above the floor", async () => {
    const w = world({ platform: "linux" });
    const newer = fakeNode("darwin-arm64", machO(14, 0, "node\n"));
    w.deps.pins = { ...w.deps.pins, "darwin-arm64": sha256(newer) };
    const fetch = w.deps.fetch;
    w.deps.fetch = async (url) => (url.endsWith(nodeTarball("darwin-arm64")) ? newer : fetch(url));
    await expect(
      packageEngine(parseOptions(["--version", VERSION, "--unsigned"], w.root), w.deps),
    ).rejects.toThrow("darwin-arm64: Node.js 26.15.0 needs macOS 14.0");
    expect(existsSync(outOf(w.root))).toBe(false);
  });
});

describe("the work folder", () => {
  it("is cleared at the start when a run that ended left it, and kept while its run lives", async () => {
    const w = world({ platform: "linux" });
    const parent = dirname(outOf(w.root));
    const leftover = (name: string, pid?: number) => {
      mkdirSync(join(parent, name), { recursive: true });
      writeFileSync(join(parent, name, "marker"), "");
      if (pid !== undefined) writeFileSync(join(parent, name, "pid"), String(pid));
    };
    const ended = spawnSync(process.execPath, ["-e", ""]).pid;
    leftover(".engine-package-ended1", ended);
    leftover(".engine-package-living", process.ppid);
    leftover(".engine-package-nopid0");
    await packageEngine(parseOptions(["--version", VERSION, "--unsigned"], w.root), w.deps);
    expect(readdirSync(parent).sort()).toEqual(
      [".engine-package-living", ".engine-package-nopid0", VERSION].sort(),
    );
  });
});

describe("the command line", () => {
  it("takes the version, the targets, the output folder and --unsigned", () => {
    const root = "/repo";
    expect(parseOptions(["--version", VERSION], root)).toEqual({
      version: VERSION,
      targets: TARGETS,
      out: `/repo/.release/engine/${VERSION}`,
      unsigned: false,
    });
    expect(
      parseOptions(
        ["--version", "1.2.3", "--targets", "linux-x64", "--out", "/tmp/x", "--unsigned"],
        root,
      ),
    ).toEqual({ version: "1.2.3", targets: ["linux-x64"], out: "/tmp/x", unsigned: true });
  });

  it("refuses what it can't use, in one sentence", () => {
    const refused = (argv: string[]) => () => parseOptions(argv, "/repo");
    expect(refused([])).toThrow("Name the release with --version <version>.");
    expect(refused(["--version", "v1"])).toThrow("v1 is not a version.");
    expect(refused(["--version", "1.2.3", "--targets", "win-x64"])).toThrow(
      "win-x64 is not one of the targets: darwin-arm64, darwin-x64, linux-x64, linux-arm64.",
    );
    expect(refused(["--version", "1.2.3", "--out", "/repo/apps/out"])).toThrow(
      "Put --out under .release/ or outside the repository, not at /repo/apps/out.",
    );
  });

  it("refuses an output folder that already holds files", async () => {
    const { root, deps } = world({ platform: "linux" });
    mkdirSync(outOf(root), { recursive: true });
    writeFileSync(join(outOf(root), "old.tar.gz"), "old");
    await expect(
      packageEngine(parseOptions(["--version", VERSION, "--unsigned"], root), deps),
    ).rejects.toThrow("already holds files");
    expect(tree(outOf(root))).toEqual(["old.tar.gz"]);
  });
});

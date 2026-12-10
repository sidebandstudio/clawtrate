// `pnpm engine:package` with no network and no vault: the runner (git, pnpm, fleet, security,
// codesign, ditto, notarytool) and the fetcher are stand-ins, so these checks show what the
// script does with their answers and what reaches the output folder.
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, verify } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isMainThread } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { UPDATE_KEYS } from "../../../packages/engine/src/update-keys.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  cacheFolder,
  ENGINE_BUILT,
  FEED_FILE,
  LAUNCHER,
  NOTICES,
  nodeDownload,
  packageEngine,
  parseOptions,
  SIGNATURE_FILE,
  SUMS_FILE,
  TEAM_SCRIPT,
  type Deps,
  type Fetch,
} from "../packaging/engine-package.ts";
import { ENGINE_NODE_VERSION, nodeTarball, type EngineTarget } from "../packaging/engine-pins.ts";
import {
  FEED_KEY_NAME,
  FEED_PUBLIC_KEYS,
  NODE_IDENTIFIER,
  signFeed,
} from "../packaging/engine-sign.ts";
import { gzipFixed, readTarGz, writeTar, type ReadEntry } from "../packaging/engine-tar.ts";
import {
  SECRET_NAMES,
  SECURITY,
  Stop,
  takeReleaseLock,
  XCRUN,
  type Run,
  type RunResult,
} from "../packaging/release-beta.ts";

const VERSION = "0.1.1-beta.20261209.1";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const TEAM = "ABCDE12345";
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A Node.js tarball as nodejs.org lays one out, with a stand-in binary. */
function fakeNode(target: EngineTarget): Buffer {
  const top = `node-v${ENGINE_NODE_VERSION}-${target}`;
  return gzipFixed(
    writeTar(
      [
        { path: `${top}/`, mode: 0o755 },
        { path: `${top}/bin/`, mode: 0o755 },
        { path: `${top}/bin/node`, mode: 0o755, data: Buffer.from(`node for ${target}\n`) },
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
  /** Runs while notarytool "waits". */
  duringNotary?: () => void;
}

/** The tools and the vault a run reaches, as stand-ins that record each call. */
function world(options: WorldOptions = {}) {
  const root = tempDir("engine-root-");
  const state = tempDir("engine-state-");
  const cache = join(tempDir("engine-cache-"), "node");
  mkdirSync(join(root, dirname(NOTICES)), { recursive: true });
  writeFileSync(join(root, NOTICES), "Third-party notices\n");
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
      const built = {
        version: opts.env?.CLAWTRATE_ENGINE_VERSION,
        team: opts.env?.CLAWTRATE_ENGINE_TEAM_ID,
      };
      writeFileSync(file, `// engine ${JSON.stringify(built)}\n`);
      return ok();
    }
    if (command === process.execPath && args[1] === "--version") {
      const built = JSON.parse(readFileSync(args[0]!, "utf8").slice("// engine ".length)) as {
        version: string;
        team?: string;
      };
      const team = options.reportTeam?.(built.team) ?? { team: built.team ?? null };
      return ok(JSON.stringify({ version: built.version, protocol: 1, schema: 28, ...team }));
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
    if (command === "/usr/bin/ditto") return ok();
    if (command === "/usr/bin/codesign") {
      const file = args.at(-1)!;
      if (args.includes("--sign")) {
        // The signature changes the file, as codesign's does.
        writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from("signed\n")]));
        return ok();
      }
      if (args.includes("--verify")) return ok();
      if (args.includes("--entitlements"))
        return ok(
          "<plist><dict><key>com.apple.security.cs.allow-jit</key><true/><key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/></dict></plist>",
        );
      if (args.includes("--display"))
        return ok(
          "",
          [
            `Executable=${file}`,
            `Identifier=${NODE_IDENTIFIER}`,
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
    const target = TARGETS.find((name) => url.endsWith(nodeTarball(name)))!;
    return NODES.get(target)!;
  };
  const deps: Deps = {
    runner,
    fetch,
    platform: options.platform ?? "darwin",
    now: () => new Date("2026-12-09T12:00:00Z"),
    env: { SOURCE_DATE_EPOCH: "1765280000" },
    root,
    state,
    feedPublicKeys: [String(feedKeys.publicKey.export({ format: "pem", type: "spki" }))],
    pins: PINS,
    cache,
    exit: (code) => void exits.push(code),
  };
  return {
    root,
    state,
    cache,
    deps,
    calls,
    vault,
    fetched,
    exits,
    feedPublicKey: feedKeys.publicKey,
    searchList: () => searchList,
    original,
  };
}

const outOf = (root: string) => join(root, ".release/engine", VERSION);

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

describe("an unsigned package", () => {
  it("is byte-identical across two builds, with each entry's name and mode", async () => {
    const first = world({ platform: "linux" });
    const second = world({ platform: "linux" });
    const options = (root: string) => parseOptions(["--version", VERSION, "--unsigned"], root);
    const written = await packageEngine(options(first.root), first.deps);
    // Another day, another folder: the same bytes.
    second.deps.now = () => new Date("2027-01-01T00:00:00Z");
    await packageEngine(options(second.root), second.deps);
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
      expect(entries.map((entry) => [entry.path, entry.mode.toString(8)])).toEqual([
        [`${top}/`, "755"],
        [`${top}/LICENSES/`, "755"],
        [`${top}/LICENSES/THIRD-PARTY-NOTICES.txt`, "644"],
        [`${top}/LICENSES/node-LICENSE`, "644"],
        [`${top}/bin/`, "755"],
        [`${top}/bin/clawtrate-engine`, "755"],
        [`${top}/lib/`, "755"],
        [`${top}/lib/engine.mjs`, "644"],
        [`${top}/lib/node`, "755"],
        [`${top}/manifest.json`, "644"],
      ]);
      for (const entry of entries) {
        expect([entry.uid, entry.gid, entry.uname, entry.gname]).toEqual([0, 0, "", ""]);
        expect(entry.mtime).toBe(1765280000);
      }
      const file = (path: string) => entries.find((entry) => entry.path === `${top}/${path}`)!.data;
      expect(file("bin/clawtrate-engine").toString()).toBe(LAUNCHER);
      expect(file("lib/node").toString()).toBe(`node for ${target}\n`);
      expect(file("LICENSES/node-LICENSE").toString()).toBe("Node.js licence\n");
      expect(file("LICENSES/THIRD-PARTY-NOTICES.txt").toString()).toBe("Third-party notices\n");
      expect(JSON.parse(file("manifest.json").toString())).toEqual({
        version: VERSION,
        commit: COMMIT,
        node: ENGINE_NODE_VERSION,
        target,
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
    // The downloads are in the user's cache, and the work folder is gone.
    expect(readdirSync(dirname(outOf(first.root)))).toEqual([VERSION]);
    expect(tree(first.cache)).toEqual(TARGETS.map((target) => nodeTarball(target)).sort());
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

  it("writes the feed and the sums under the engine's own names", async () => {
    const { root, deps } = world({ platform: "linux" });
    await packageEngine(
      parseOptions(
        ["--version", VERSION, "--unsigned", "--targets", "linux-x64,darwin-arm64"],
        root,
      ),
      deps,
    );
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
    const pem = (key: ReturnType<typeof generateKeyPairSync>["publicKey"]) =>
      String(key.export({ format: "pem", type: "spki" }));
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

describe("a signed package", () => {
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
      const written = await packageEngine(parseOptions(["--version", VERSION], w.root), w.deps, {
        signing,
        folder,
      });
      expect(written).toContain(SIGNATURE_FILE);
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
    expect(signs).toHaveLength(2);
    for (const call of signs)
      expect(call.args).toEqual(
        expect.arrayContaining(["--sign", signing.identity, "--keychain", signing.keychain]),
      );
    const submit = w.calls.find((call) => call.command === XCRUN && call.args[1] === "submit")!;
    expect(submit.args[2]).toBe(join(folder, "engine-node.zip"));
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
      }),
    ).rejects.toThrow(`The Developer ID is team ZZZZZ99999, not the pinned team ${TEAM}.`);
    expect(existsSync(outOf(w.root))).toBe(false);
  });

  it("signs and notarizes the macOS Node.js, builds for the pinned team, and signs the feed", async () => {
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
    expect(signs).toHaveLength(2);
    for (const call of signs) {
      expect(call.args).toEqual(expect.arrayContaining(["--options", "runtime", "--timestamp"]));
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
      expect(node.data.toString()).toBe(
        `node for ${target}\n${target.startsWith("darwin") ? "signed\n" : ""}`,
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
    ).rejects.toThrow("Apple's notary service did not accept the engine's Node.js (Invalid).");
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

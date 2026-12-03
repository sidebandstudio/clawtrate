// The development gateway runs a pinned OpenClaw, never the one on PATH (#597): which program it
// picks, which Node runs it, and what it refuses.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, parse, relative, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NODE_VERSION,
  OPENCLAW_VERSION,
  nodeArchive,
  nodeTar,
  openclawProgram,
  openclawReady,
  programVersion,
  removeLeftovers,
  setupEnv,
  setupOpenclaw,
  stagingFor,
  supportsNode,
} from "../src/pinned.ts";

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "clawtrate-pinned-"));
  dirs.push(dir);
  return dir;
};

/** An installed OpenClaw package of `version`, with its program linked from a bin folder. */
function installed(version: string, name = "openclaw"): string {
  const root = temp();
  const pkg = join(root, "lib/node_modules/openclaw");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name, version }));
  writeFileSync(join(pkg, "openclaw.mjs"), "");
  mkdirSync(join(root, "bin"));
  symlinkSync(join(pkg, "openclaw.mjs"), join(root, "bin/openclaw"));
  return join(root, "bin/openclaw");
}

/** A tool folder set up as `pnpm dev-gateway setup` leaves it. */
function setUp(withNode: boolean): string {
  const dir = temp();
  const pkg = join(dir, `openclaw-${OPENCLAW_VERSION}`, "node_modules/openclaw");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "openclaw.mjs"), "");
  if (withNode) {
    mkdirSync(join(dir, `node-${NODE_VERSION}`, "bin"), { recursive: true });
    writeFileSync(join(dir, `node-${NODE_VERSION}`, "bin/node"), "");
  }
  return dir;
}

describe("the development gateway's OpenClaw (#597)", () => {
  it("knows the Node versions the pinned OpenClaw runs on", () => {
    for (const ok of ["24.22.1", "v24.30.0", "26.12.1", "26.13.0", "27.0.0"])
      expect(supportsNode(ok), ok).toBe(true);
    for (const no of ["24.22.0", "22.20.0", "25.1.0", "26.0.0", "26.12.0"])
      expect(supportsNode(no), no).toBe(false);
  });

  it("runs OPENCLAW_BIN only when it is a listed version, and says why it refuses another", () => {
    const pinned = installed(OPENCLAW_VERSION);
    expect(programVersion(pinned)).toBe(OPENCLAW_VERSION);
    expect(openclawProgram({ OPENCLAW_BIN: pinned }, temp())).toEqual({
      command: pinned,
      args: [],
      version: OPENCLAW_VERSION,
    });
    for (const version of ["2026.11.10", "2026.11.11", "2026.11.12", "2026.11.13", "2026.12.1"]) {
      const bin = installed(version);
      expect(openclawProgram({ OPENCLAW_BIN: bin }, temp())).toEqual({
        command: bin,
        args: [],
        version,
      });
    }
    expect(() => openclawProgram({ OPENCLAW_BIN: installed("2026.10.33") }, temp())).toThrow(
      "OPENCLAW_BIN is OpenClaw 2026.10.33; the development gateway runs only 2026.10.6 or 2026.11.10 or 2026.11.11 or 2026.11.12 or 2026.11.13 or 2026.12.1.",
    );
    expect(() => openclawProgram({ OPENCLAW_BIN: installed("1.0.0", "other") }, temp())).toThrow(
      /OPENCLAW_BIN is OpenClaw of a version this tool cannot read/,
    );
    expect(() => openclawProgram({ OPENCLAW_BIN: join(temp(), "missing") }, temp())).toThrow(
      /cannot read/,
    );
  });

  it("without OPENCLAW_BIN, runs its own copy and never another, and asks for setup when it has none", () => {
    const empty = temp();
    expect(() => openclawProgram({}, empty, "26.12.1", "/node")).toThrow(
      `OpenClaw ${OPENCLAW_VERSION} is not set up for the development gateway. Run \`pnpm dev-gateway setup\`.`,
    );
    expect(openclawReady({}, empty)).toBe(false);
    const dir = setUp(true);
    const entry = join(dir, `openclaw-${OPENCLAW_VERSION}`, "node_modules/openclaw/openclaw.mjs");
    // On a Node it supports, that Node runs it.
    expect(openclawProgram({}, dir, "26.12.1", process.execPath)).toEqual({
      command: process.execPath,
      args: [entry],
      version: OPENCLAW_VERSION,
    });
    // On one it doesn't, the Node the setup installed beside it.
    expect(openclawProgram({}, dir, "26.0.0", process.execPath, "linux")).toEqual({
      command: join(dir, `node-${NODE_VERSION}`, "bin/node"),
      args: [entry],
      version: OPENCLAW_VERSION,
    });
    // OPENCLAW_NODE names another, which must exist.
    expect(
      openclawProgram({ OPENCLAW_NODE: process.execPath }, setUp(false), "26.0.0", "/x").command,
    ).toBe(process.execPath);
    expect(() =>
      openclawProgram({ OPENCLAW_NODE: "/no/node" }, setUp(false), "26.0.0", "/x"),
    ).toThrow(/not set up/);
    expect(() => openclawProgram({}, setUp(false), "26.0.0", process.execPath)).toThrow(
      /not set up/,
    );
  });

  it("runs a relative OPENCLAW_BIN or OPENCLAW_NODE as the absolute path it was checked as", () => {
    // OpenClaw runs from the instance's state folder, so a relative path is resolved first.
    const pinned = installed(OPENCLAW_VERSION);
    const bin = relative(process.cwd(), pinned);
    expect(bin.startsWith("/")).toBe(false);
    expect(openclawProgram({ OPENCLAW_BIN: bin }, temp())).toEqual({
      command: pinned,
      args: [],
      version: OPENCLAW_VERSION,
    });
    const node = relative(process.cwd(), process.execPath);
    const dir = setUp(false);
    expect(openclawProgram({ OPENCLAW_NODE: node }, dir, "26.0.0", "/x")).toEqual({
      command: process.execPath,
      args: [join(dir, `openclaw-${OPENCLAW_VERSION}`, "node_modules/openclaw/openclaw.mjs")],
      version: OPENCLAW_VERSION,
    });
  });

  it("does not set up a Node of its own when OPENCLAW_NODE names one that is missing", async () => {
    await expect(
      setupOpenclaw(
        join(realpathSync(temp()), "tool"),
        { OPENCLAW_NODE: "/no/such/node" },
        () => {},
      ),
    ).rejects.toThrow(`OPENCLAW_NODE names ${resolve("/no/such/node")}, which does not exist.`);
  });

  it.skipIf(process.platform !== "win32")(
    "rejects a standalone Windows Node without bundled npm before staging OpenClaw",
    async () => {
      const root = realpathSync(temp());
      const node = join(root, "node.exe");
      copyFileSync(process.execPath, node);
      const dir = join(root, "tool");
      const cli = join(root, "node_modules", "npm", "bin", "npm-cli.js");
      const install = () => setupOpenclaw(dir, { OPENCLAW_NODE: node }, () => {});
      await expect(install()).rejects.toThrow(`No npm CLI file at ${cli}. Set OPENCLAW_NODE`);
      expect(readdirSync(dir)).toEqual(["setup.lock"]);
      mkdirSync(cli, { recursive: true });
      await expect(install()).rejects.toThrow("Set OPENCLAW_NODE to node.exe from a full Node.js");
      expect(readdirSync(dir)).toEqual(["setup.lock"]);
    },
  );

  it("gives npm and the install scripts no token or key from the caller's shell", () => {
    // A home folder of the test's own; the repository names no real one.
    const home = temp();
    const env = setupEnv(
      {
        PATH: "/usr/bin:/bin",
        HOME: home,
        LANG: "en_US.UTF-8",
        HTTPS_PROXY: "http://proxy.test:3128",
        npm_config_registry: "https://registry.test/",
        npm_config_cache: join(home, ".npm"),
        GH_TOKEN: "ghp_secret",
        GITHUB_TOKEN: "ghs_secret",
        ANTHROPIC_API_KEY: "sk-ant-secret",
        OPENAI_API_KEY: "sk-secret",
        AWS_SECRET_ACCESS_KEY: "secret",
        NPM_TOKEN: "npm_secret",
        npm_config__authToken: "npm_secret",
        OPENCLAW_GATEWAY_TOKEN: "secret",
      },
      "/tool/node/bin",
    );
    expect(env).toEqual({
      // `;` on Windows, where a `:` would join the Node's folder to the next one.
      PATH: `/tool/node/bin${delimiter}/usr/bin:/bin`,
      HOME: home,
      LANG: "en_US.UTF-8",
      HTTPS_PROXY: "http://proxy.test:3128",
      npm_config_registry: "https://registry.test/",
      npm_config_cache: join(home, ".npm"),
    });
    expect(JSON.stringify(env)).not.toMatch(/secret/);
  });

  it("stages each run in a folder of its own, and the next setup removes what a killed one left", async () => {
    const dir = join(realpathSync(temp()), "tool");
    mkdirSync(dir);
    const first = stagingFor(dir, `openclaw-${OPENCLAW_VERSION}`);
    const second = stagingFor(dir, `openclaw-${OPENCLAW_VERSION}`);
    expect(first).not.toBe(second);
    // What killed runs left: a staging folder of today's form and one of the old, fixed form.
    mkdirSync(first);
    writeFileSync(join(first, "half-written"), "");
    mkdirSync(join(dir, `node-${NODE_VERSION}.partial`));
    removeLeftovers(dir);
    expect(readdirSync(dir)).toEqual([]);
    // A setup with both already in place installs nothing, and clears the leftovers first.
    const ready = realpathSync(setUp(true));
    mkdirSync(stagingFor(ready, `openclaw-${OPENCLAW_VERSION}`));
    mkdirSync(stagingFor(ready, "npm"));
    await setupOpenclaw(ready, { OPENCLAW_NODE: process.execPath }, () => {});
    expect(readdirSync(ready).filter((name) => name.includes(".partial"))).toEqual([]);
    expect(existsSync(join(ready, `openclaw-${OPENCLAW_VERSION}`))).toBe(true);
  });

  it("downloads Node only for a computer whose archive it knows", () => {
    expect(nodeArchive("darwin", "arm64").name).toBe(`node-v${NODE_VERSION}-darwin-arm64`);
    expect(nodeArchive("linux", "x64").sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(nodeArchive("linux", "x64").file).toBe(`node-v${NODE_VERSION}-linux-x64.tar.gz`);
    // Node calls Windows `win`, and publishes a .zip for it, not a .tar.gz.
    expect(nodeArchive("win32", "x64")).toEqual({
      name: `node-v${NODE_VERSION}-win-x64`,
      file: `node-v${NODE_VERSION}-win-x64.zip`,
      sha256: "d2046d28c2c3dcd211ac5145c0bf30e2047ef9dfb306693c8c6e2eccd8b95fa5",
    });
    expect(nodeArchive("win32", "arm64").file).toBe(`node-v${NODE_VERSION}-win-arm64.zip`);
    expect(() => nodeArchive("win32", "ia32")).toThrow(/set OPENCLAW_NODE/);
    expect(() => nodeArchive("freebsd", "x64")).toThrow(/set OPENCLAW_NODE/);
  });

  it.skipIf(process.platform !== "win32")(
    "extracts a zip with Windows tar despite decoys in SystemRoot and on PATH",
    () => {
      const root = temp();
      const spoofedRoot = join(root, "fake-windows");
      const fakeSystem = join(spoofedRoot, "System32");
      mkdirSync(fakeSystem, { recursive: true });
      for (const folder of [root, fakeSystem]) writeFileSync(join(folder, "tar.exe"), "decoy");
      vi.stubEnv("SystemRoot", spoofedRoot);
      vi.stubEnv("PATH", root);
      const tar = nodeTar();
      writeFileSync(join(root, "hello"), "zip entry");
      mkdirSync(join(root, "out"));
      for (const args of [
        ["-acf", "fixture.zip", "hello"],
        ["-xzf", "fixture.zip", "-C", "out"],
      ]) {
        const result = spawnSync(tar, args, { cwd: root, encoding: "utf8" });
        expect(result.status, result.error?.message ?? result.stderr).toBe(0);
      }
      expect(readFileSync(join(root, "out", "hello"), "utf8")).toBe("zip entry");
    },
  );

  it.skipIf(process.platform !== "win32")(
    "uses the reported Windows system directory and refuses to fall back when tar is missing",
    () => {
      const system = temp();
      const tar = join(system, "tar.exe");
      const report = process.report as typeof process.report & { excludeNetwork: boolean };
      const flags = [report.excludeEnv, report.excludeNetwork];
      const getReport = vi.spyOn(report, "getReport").mockImplementation(() => {
        expect(report.excludeEnv).toBe(true);
        expect(report.excludeNetwork).toBe(true);
        return { sharedObjects: [join(system, "KERNEL32.DLL")] };
      });
      writeFileSync(tar, "placeholder");
      expect(nodeTar()).toBe(tar);
      rmSync(tar);
      expect(() => nodeTar()).toThrow("needs tar.exe in the Windows system directory");
      expect(getReport).toHaveBeenCalledTimes(2);
      expect([report.excludeEnv, report.excludeNetwork]).toEqual(flags);
    },
  );

  it("runs the Node it set up from where that platform's archive puts it", () => {
    const dir = setUp(false);
    const unix = join(dir, `node-${NODE_VERSION}`, "bin", "node");
    const windows = join(dir, `node-${NODE_VERSION}`, "node.exe");
    mkdirSync(join(dir, `node-${NODE_VERSION}`, "bin"), { recursive: true });
    writeFileSync(windows, "");
    // Windows' archive has node.exe at the top; only Windows looks there.
    expect(openclawProgram({}, dir, "26.0.0", "/x", "win32").command).toBe(windows);
    expect(() => openclawProgram({}, dir, "26.0.0", "/x", "linux")).toThrow(/not set up/);
    writeFileSync(unix, "");
    rmSync(windows);
    expect(openclawProgram({}, dir, "26.0.0", "/x", "darwin").command).toBe(unix);
    expect(() => openclawProgram({}, dir, "26.0.0", "/x", "win32")).toThrow(/not set up/);
  });

  it("installs OpenClaw with npm on the Node it runs on, with nothing secret, and leaves no staging folder", async () => {
    const home = temp();
    // A stand-in `openclaw` whose install script reports the Node it ran on and what it was given.
    const source = join(home, "source");
    mkdirSync(join(source, "package"), { recursive: true });
    const manifest = {
      name: "openclaw",
      version: OPENCLAW_VERSION,
      scripts: { postinstall: "node report.cjs" },
    };
    writeFileSync(join(source, "package", "package.json"), JSON.stringify(manifest));
    writeFileSync(join(source, "package", "openclaw.mjs"), "");
    writeFileSync(
      join(source, "package", "report.cjs"),
      `const { existsSync, writeFileSync } = require("node:fs");
const { homedir, tmpdir } = require("node:os");
const { join } = require("node:path");
const env = process.env;
writeFileSync(join(__dirname, "report.json"), JSON.stringify({
  node: process.execPath, home: homedir(), temp: tmpdir(), keys: Object.keys(env),
  homePaths: [env.HOME, env.USERPROFILE, env.HOMEDRIVE + env.HOMEPATH],
  tempPaths: [env.TEMP, env.TMP, env.TMPDIR],
  cache: env.npm_config_cache, cacheExists: existsSync(env.npm_config_cache),
  userConfig: env.npm_config_userconfig, globalConfig: env.npm_config_globalconfig,
}));
`,
    );
    const packed = spawnSync(nodeTar(), ["-czf", "openclaw.tgz", "package"], { cwd: source });
    expect(packed.status).toBe(0);
    const tarball = join(source, "openclaw.tgz");
    const integrity = `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`;
    // A registry of it on loopback, in a process of its own: setup waits for npm synchronously.
    writeFileSync(
      join(home, "registry.mjs"),
      `import { readFileSync } from "node:fs";
import { createServer } from "node:http";
const manifest = ${JSON.stringify(manifest)};
const server = createServer((request, response) => {
  if (request.headers.authorization) return response.writeHead(403).end("Fixture auth leaked");
  const tarball = "http://127.0.0.1:" + server.address().port + "/openclaw.tgz";
  const dist = { tarball, integrity: ${JSON.stringify(integrity)} };
  if (request.url === "/openclaw")
    response.end(JSON.stringify({ name: "openclaw", versions: { [manifest.version]: { ...manifest, dist } } }));
  else if (request.url === "/openclaw.tgz") response.end(readFileSync(${JSON.stringify(tarball)}));
  else response.writeHead(404).end("{}");
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
`,
    );
    const registry = spawn(process.execPath, [join(home, "registry.mjs")], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      const port = await new Promise<string>((done) =>
        registry.stdout.once("data", (data) => done(String(data).trim())),
      );
      const dir = join(realpathSync(temp()), "tool");
      const env = {
        PATH: process.env.PATH,
        HOME: home,
        USERPROFILE: home,
        TMPDIR: tmpdir(),
        OPENCLAW_NODE: process.execPath,
        npm_config_registry: `http://127.0.0.1:${port}/`,
        GH_TOKEN: "ghp_secret",
        NODE_OPTIONS: `--require ${join(home, "missing.cjs")}`,
        NODE_V8_COVERAGE: join(home, "coverage"),
      };
      if (process.platform === "win32") {
        const profile = join(home, "profile");
        const parentTemp = join(home, "parent-temp");
        const userConfig = join(home, "parent-user.npmrc");
        const globalConfig = join(home, "parent-global.npmrc");
        mkdirSync(profile);
        mkdirSync(parentTemp);
        const sentinel = `//127.0.0.1:${port}/:_authToken=fixture-only\nscript-shell=missing-shell.exe\n`;
        for (const file of [
          join(home, ".npmrc"),
          join(profile, ".npmrc"),
          userConfig,
          globalConfig,
        ])
          writeFileSync(file, sentinel);
        const parent = {
          ...env,
          USERPROFILE: profile,
          HOMEDRIVE: parse(profile).root.slice(0, -1),
          HOMEPATH: profile.slice(parse(profile).root.length - 1),
          TMPDIR: parentTemp,
          TEMP: parentTemp,
          TMP: parentTemp,
          APPDATA: profile,
          LOCALAPPDATA: profile,
          npm_config_userconfig: userConfig,
          npm_config_globalconfig: globalConfig,
        };
        const module = new URL("../src/pinned.ts", import.meta.url).href;
        const script = `import { setupOpenclaw } from ${JSON.stringify(module)};
await setupOpenclaw(${JSON.stringify(dir)}, {
  ...process.env,
  NODE_OPTIONS: ${JSON.stringify(env.NODE_OPTIONS)},
  NODE_V8_COVERAGE: ${JSON.stringify(env.NODE_V8_COVERAGE)},
});`;
        const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
          cwd: home,
          env: { ...parent, NODE_OPTIONS: undefined, NODE_V8_COVERAGE: undefined },
          encoding: "utf8",
          timeout: 30_000,
        });
        expect(result.status, result.error?.message ?? result.stderr).toBe(0);
        expect(readdirSync(profile)).toEqual([".npmrc"]);
        expect(readdirSync(parentTemp)).toEqual([]);
      } else {
        await setupOpenclaw(dir, { ...env, npm_config_cache: join(home, "npm-cache") }, () => {});
      }
      const pkg = join(dir, `openclaw-${OPENCLAW_VERSION}`, "node_modules", "openclaw");
      expect(existsSync(join(pkg, "openclaw.mjs"))).toBe(true);
      expect(readdirSync(dir).sort()).toEqual([`openclaw-${OPENCLAW_VERSION}`, "setup.lock"]);
      const report = JSON.parse(readFileSync(join(pkg, "report.json"), "utf8")) as {
        node: string;
        home: string;
        temp: string;
        homePaths: string[];
        tempPaths: string[];
        cache: string;
        cacheExists: boolean;
        userConfig: string;
        globalConfig: string;
        keys: string[];
      };
      expect(realpathSync(report.node)).toBe(realpathSync(process.execPath));
      if (process.platform === "win32") {
        const scratch = dirname(report.home);
        expect(dirname(scratch)).toBe(dir);
        expect(report.home).toBe(join(scratch, "home"));
        expect(report.homePaths).toEqual(Array<string>(3).fill(report.home));
        expect(report.temp).toBe(join(scratch, "temp"));
        expect(report.tempPaths).toEqual(Array<string>(3).fill(report.temp));
        expect(report.cache).toBe(join(scratch, "cache"));
        expect(report.cacheExists).toBe(true);
        expect(report.userConfig).toBe(join(scratch, "user.npmrc"));
        expect(report.globalConfig).toBe(join(scratch, "global.npmrc"));
      } else {
        expect(report.home).toBe(home);
      }
      const keys = report.keys.map((key) => key.toUpperCase());
      for (const key of ["GH_TOKEN", "NODE_OPTIONS", "NODE_V8_COVERAGE"])
        expect(keys).not.toContain(key);
      expect(existsSync(join(home, "coverage"))).toBe(false);
    } finally {
      registry.kill();
    }
  }, 60_000);
});

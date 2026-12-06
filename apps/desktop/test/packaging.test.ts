// The packaging configuration: what is shipped, and that signing is chosen by
// the environment alone.
import { FuseV1Options } from "@electron/fuses";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import {
  APP_ID,
  builderConfig,
  computerBuild,
  fuses,
  macSigningRequested,
} from "../packaging/config.ts";
import { fuseMismatches } from "../packaging/fuse-check.ts";

const APP = join(import.meta.dirname, "..");
// The marker Electron embeds before the version and fuse bytes in an executable.
const FUSE_SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";

describe("packaging configuration", () => {
  it("names the app and ships only the bundled main, preload, renderer and carried plugins", () => {
    const config = builderConfig({}, "45.3.2");
    expect(config.appId).toBe(APP_ID);
    expect(APP_ID).toBe("dev.clawtrate.desktop");
    expect(config.productName).toBe("Clawtrate");
    expect(config.files).toEqual([
      "package.json",
      "out/main/**",
      "out/preload/**",
      "out/renderer/**",
      "resources/icon.png",
      "out/plugins/plugins.json",
      "!**/node_modules/**",
    ]);
    expect(config.extraResources).toEqual([
      { from: "out/plugins", to: "plugins", filter: ["*.tgz"] },
    ]);
    expect(JSON.stringify(config)).not.toMatch(/fixture|out\/web/);
  });

  it("has the Windows uninstaller remove the copy of the installer kept for an updater", () => {
    const include = builderConfig({}, "45.3.2").nsis?.include;
    expect(include).toBe("packaging/installer.nsh");
    const script = readFileSync(join(APP, include!), "utf8");
    expect(script).toContain('Delete "$LOCALAPPDATA\\${APP_INSTALLER_STORE_FILE}"');
    expect(script).toContain('RMDir "$LOCALAPPDATA\\${CLAWTRATE_UPDATER_DIR}"');
  });

  it("validates an output override before packaging on either platform", () => {
    const output = (path: string) =>
      builderConfig({ CLAWTRATE_PACKAGE_OUTPUT: path }, "45.3.2").directories?.output;
    expect(output("  ")).toBe("dist");
    expect(output(APP)).toBe(APP);
    expect(() => output("custom-dist")).toThrow("must be an absolute path");
  });

  // The first case loads the pinned electron-builder, hundreds of modules: about 0.5 s idle and
  // several seconds when a full run shares a busy machine.
  it.each(["1.2.0", "1.2.0-beta.20261104.10"])(
    "emits the full signed setup version and setup-only marker for %s",
    (version) => {
      const config = builderConfig({}, "45.3.2");
      const include = readFileSync(join(APP, config.nsis!.include!), "utf8");
      expect(include).toMatch(
        /!ifndef BUILD_UNINSTALLER\s+VIAddVersionKey \/LANG=1033 "OriginalFilename" "ClawtrateSetup.exe"\s+!endif/,
      );
      const require = createRequire(import.meta.url);
      require("electron-builder");
      const builderRequire = createRequire(require.resolve("electron-builder"));
      // Ask the pinned packager for the actual NSIS version-resource commands.
      // No installer is built or run.
      const { NsisTarget } = builderRequire("app-builder-lib/out/targets/nsis/NsisTarget.js") as {
        NsisTarget: { prototype: { computeVersionKey(): string[] } };
      };
      const fields = NsisTarget.prototype.computeVersionKey.call({
        options: config.nsis,
        packager: {
          platformSpecificBuildOptions: {},
          appInfo: {
            productName: config.productName,
            version,
            buildVersion: version,
            description: "Fixture",
            copyright: "Fixture",
          },
        },
      });
      expect(fields).toContain('/LANG=1033 ProductName "Clawtrate"');
      expect(fields).toContain(`/LANG=1033 ProductVersion "${version}"`);
    },
    30_000,
  );

  it("builds into a folder git ignores and publishes nothing", () => {
    const config = builderConfig({}, "45.3.2");
    expect(config.directories?.output).toBe("dist");
    expect(readFileSync(join(APP, "../../.gitignore"), "utf8")).toMatch(/^dist\/$/m);
    expect(config.publish).toBeNull();
  });

  it("ships the window icon the main process loads on Windows and Linux", () => {
    const main = readFileSync(join(APP, "src/main/index.ts"), "utf8");
    expect(main).toContain('icon: join(RESOURCES, "icon.png")');
    expect(main).toContain('const RESOURCES = join(APP_ROOT, "resources");');
    expect(builderConfig({}, "45.3.2").files).toContain("resources/icon.png");
    const manifest = JSON.parse(
      readFileSync(join(APP, "../../assets/brand/generated.json"), "utf8"),
    ) as { outputs: string[] };
    expect(manifest.outputs).toContain("apps/desktop/resources/icon.png");
  });

  it("uses the icons generated from the logo", () => {
    const config = builderConfig({}, "45.3.2");
    const manifest = JSON.parse(
      readFileSync(join(APP, "../../assets/brand/generated.json"), "utf8"),
    ) as { outputs: string[] };
    expect(manifest.outputs).toContain(`apps/desktop/${config.mac?.icon}`);
    expect(manifest.outputs).toContain(`apps/desktop/${config.win?.icon}`);
  });

  it("builds a disk image and a zip for both Mac architectures and an x64 Windows installer", () => {
    const config = builderConfig({}, "45.3.2");
    expect(config.mac?.target).toEqual([
      { target: "dmg", arch: ["arm64", "x64"] },
      { target: "zip", arch: ["arm64", "x64"] },
    ]);
    expect(config.win?.target).toEqual([{ target: "nsis", arch: ["x64"] }]);
  });

  it("signs Windows files with SHA-256 alone, whether or not a certificate is given", () => {
    // electron-builder's own choice of signing passes for a file, from the win options.
    const from = (base: string, name: string) => createRequire(base).resolve(name);
    const builder = from(join(APP, "package.json"), "electron-builder");
    const lib = from(builder, "app-builder-lib");
    const { resolveSigningHashAlgorithms } = createRequire(lib)(
      join(lib, "../codeSign/windowsSignToolManager.js"),
    ) as { resolveSigningHashAlgorithms: (file: string, configured: unknown) => string[] };
    expect(resolveSigningHashAlgorithms("Clawtrate.exe", undefined)).toEqual(["sha1", "sha256"]);
    for (const env of [{}, { WIN_CSC_LINK: "cert.pfx", WIN_CSC_KEY_PASSWORD: "" }]) {
      const options = builderConfig(env, "45.3.2").win?.signtoolOptions;
      expect(options).toEqual({ signingHashAlgorithms: ["sha256"] });
      expect(resolveSigningHashAlgorithms("Clawtrate.exe", options?.signingHashAlgorithms)).toEqual(
        ["sha256"],
      );
    }
  });

  it("without signing variables, never looks for an identity and never notarizes", () => {
    expect(macSigningRequested({})).toBe(false);
    expect(macSigningRequested({ CSC_LINK: " " })).toBe(false);
    const mac = builderConfig({}, "45.3.2").mac!;
    expect(mac.identity).toBeNull();
    expect(mac.notarize).toBe(false);
  });

  it("signs when a certificate is given, and notarizes only with complete credentials, with no code change", () => {
    for (const env of [{ CSC_LINK: "cert.p12" }, { CSC_NAME: "Some Developer (TEAMID)" }]) {
      expect(macSigningRequested(env)).toBe(true);
      const mac = builderConfig(env, "45.3.2").mac!;
      expect("identity" in mac).toBe(false);
      expect(mac.hardenedRuntime).toBe(true);
      expect(mac.notarize).toBe(false);
      const notarized = builderConfig({ ...env, APPLE_KEYCHAIN_PROFILE: "profile" }, "45.3.2").mac!;
      expect(notarized.notarize).toBe(true);
    }
    // Credentials without a certificate notarize nothing.
    expect(builderConfig({ APPLE_KEYCHAIN_PROFILE: "profile" }, "45.3.2").mac!.notarize).toBe(
      false,
    );
  });

  it("turns off Node's own entry points in the shipped binary", () => {
    for (const platform of ["darwin", "win32"]) {
      const config = fuses(platform) as Record<number, unknown>;
      expect(config[FuseV1Options.RunAsNode]).toBe(false);
      expect(config[FuseV1Options.EnableNodeOptionsEnvironmentVariable]).toBe(false);
      expect(config[FuseV1Options.EnableNodeCliInspectArguments]).toBe(false);
    }
  });

  it("reads a binary's fuses and names those packaging did not set as it asks", async () => {
    // A binary as small as the reader needs: the sentinel, wire version 1, its
    // length and one character per fuse, "1" on and "0" off.
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-fuses-"));
    const binary = (wire: string) => {
      const path = join(dir, `${wire}.exe`);
      writeFileSync(
        path,
        Buffer.concat([
          Buffer.from("MZ"),
          Buffer.from(FUSE_SENTINEL),
          Buffer.from([1, wire.length]),
          Buffer.from(wire),
        ]),
      );
      return path;
    };
    try {
      // As packaging flips them: Node's entry points off, archive only and its integrity on.
      expect(await fuseMismatches(binary("00001101"), "win32")).toEqual([]);
      // Electron's defaults, as a binary nobody flipped has them.
      expect(await fuseMismatches(binary("10110001"), "win32")).toEqual([
        "RunAsNode",
        "EnableNodeOptionsEnvironmentVariable",
        "EnableNodeCliInspectArguments",
        "EnableEmbeddedAsarIntegrityValidation",
        "OnlyLoadAppFromAsar",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads the Windows executable even under a path shaped like a Mac bundle", async () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-fuses-"));
    try {
      const install = join(dir, "Clawtrate test.app", "Contents", "MacOS");
      mkdirSync(install, { recursive: true });
      const binary = join(install, "Clawtrate.exe");
      writeFileSync(
        binary,
        Buffer.concat([
          Buffer.alloc(4 * 1024 * 1024 - 8),
          Buffer.from(FUSE_SENTINEL),
          Buffer.from([1, 8]),
          Buffer.from("00001101"),
        ]),
      );
      expect(await fuseMismatches(binary, "win32")).toEqual([]);
      writeFileSync(binary, Buffer.concat([Buffer.from(FUSE_SENTINEL), Buffer.from([1, 8])]));
      await expect(fuseMismatches(binary, "win32")).rejects.toThrow("fuse wire is truncated");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads the app only from its archive, checked against its hash, on macOS and Windows", () => {
    for (const platform of ["darwin", "win32"]) {
      const config = fuses(platform) as Record<number, unknown>;
      expect(config[FuseV1Options.OnlyLoadAppFromAsar]).toBe(true);
      expect(config[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(true);
    }
  });
});

it("manual NSIS setup leaves app-close handling to the stock template", () => {
  const include = readFileSync(join(APP, builderConfig({}, "45.3.2").nsis!.include!), "utf8");
  expect(include).not.toMatch(
    /customCheckAppRunning|getProcessInfo\.nsh|CLAWTRATE_EXITED_INSTALL_DIR/,
  );
});

describe("the computer helper", () => {
  it("is built for shipping with fixed arguments that never define the proof-only flag", () => {
    for (const arch of ["arm64", "x86_64"] as const) {
      const args = computerBuild("/out/ClawtrateComputer", arch);
      expect(args.some((arg) => arg.startsWith("-D"))).toBe(false);
      expect(args).toContain(`${arch}-apple-macos13.0`);
    }
  });

  it("is asked for its proof-only build in the helper and the two hosted proofs only", () => {
    const root = join(APP, "..", "..");
    const files = execFileSync("git", ["grep", "-l", "CLAWTRATE_COMPUTER_PROOF"], {
      cwd: root,
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      .filter((file) => file !== "apps/desktop/test/packaging.test.ts");
    expect(files.sort()).toEqual([
      ".github/workflows/computer.yml",
      ".github/workflows/first-run.yml",
      "apps/desktop/packaging/mac/computer.swift",
    ]);
  });

  it("serves the app whose id the packaging gives it", () => {
    const source = readFileSync(join(APP, "packaging", "mac", "computer.swift"), "utf8");
    expect(source).toContain(`let appIdentifier = "${APP_ID}"`);
  });

  it("refuses a pointer event by the element under it too, and lets go ahead of queued work", () => {
    const source = readFileSync(join(APP, "packaging", "mac", "computer.swift"), "utf8");
    const point = /func pointRefusal\([\s\S]*?\n}\n/.exec(source)?.[0] ?? "";
    // A window that lets the mouse through can't hide one of the app's under it.
    expect(point).toContain("windowRefusal(point, exclude: exclude)");
    expect(point).toContain('guard let owner = elementOwner(point) else { return "unchecked" }');
    expect(point).toContain('exclude.contains(owner) ? "own-window" : nil');
    const refusal = /func refusal\([\s\S]*?\n}\n/.exec(source)?.[0] ?? "";
    expect(refusal.match(/pointRefusal\(point, exclude: exclude\)/g)).toHaveLength(2);
    expect(refusal).not.toContain("windowRefusal");
    // The release is answered on the reading thread, before anything queued behind it.
    const reader = /Thread\.detachNewThread \{[\s\S]*?\n}\n/.exec(source)?.[0] ?? "";
    expect(reader.indexOf('"release"')).toBeGreaterThan(-1);
    expect(reader.indexOf("try release(request)")).toBeLessThan(
      reader.indexOf("queue.yield(request)"),
    );
  });

  it("takes a screenshot of other processes' windows only, as listed before the frame", () => {
    const source = readFileSync(join(APP, "packaging", "mac", "computer.swift"), "utf8");
    const capture = /func capture\([\s\S]*?\n}\n/.exec(source)?.[0] ?? "";
    // Built from what may be in it: a window of the app's shown after the list is in none.
    expect(capture).toContain("SCContentFilter(display: display, including: shown)");
    expect(capture).not.toContain("excludingApplications");
    expect(capture).toMatch(/return !exclude\.contains\(Int\(owner\.processID\)\)/);
    // A window whose owner can't be told could be the app's: it is left out.
    expect(capture).toContain("guard let owner = window.owningApplication else { return false }");
  });

  it("lets a key go only where its press went, never across the machine", () => {
    const source = readFileSync(join(APP, "packaging", "mac", "computer.swift"), "utf8");
    const release = /func release\([\s\S]*?\n}\n/.exec(source)?.[0] ?? "";
    expect(release).toMatch(
      /if type == "keyup" \|\| type == "text" \{[^}]*if let pid = keyTargets\.take\(keyName\(event\)\) \{ made\.postToPid\(pid\) \}\s*\} else \{\s*made\.post\(tap: \.cghidEventTap\)/,
    );
    expect(release.match(/\.post\(tap: \.cghidEventTap\)/g)).toHaveLength(1);
  });

  it("sends a key only to the process it checked, asked of Accessibility for each event", () => {
    const source = readFileSync(join(APP, "packaging", "mac", "computer.swift"), "utf8");
    const code = source
      .split("\n")
      .filter((line) => !/^\s*\/\//.test(line))
      .join("\n");
    // The helper runs no main run loop, so NSWorkspace's frontmost app keeps its first reading: a
    // bot typed into Clawtrate's own window while it named another app (the packaged walk).
    expect(code).not.toContain("frontmostApplication");
    const post = /func post\([\s\S]*?\n}\n/.exec(code)?.[0] ?? "";
    // A press goes to the process it was checked for, and only that one: posted to its pid.
    expect(post).toMatch(
      /guard let target = keyTarget\(\) else \{ return \["refused": "unchecked"\] \}\s*if exclude\.contains\(target\) \{ return \["refused": "own-focus"\] \}\s*pid = pid_t\(target\)/,
    );
    // Stop wins over a read in flight: looked at again after the read, before the key is posted.
    const keys = post.slice(post.indexOf("keyTarget()"));
    expect(keys.indexOf("stoppedUses.contains(use)")).toBeGreaterThan(-1);
    expect(keys.indexOf("stoppedUses.contains(use)")).toBeLessThan(
      keys.indexOf("made.postToPid(pid)"),
    );
    // No key or character reaches the global stream from a post: only pointer events do.
    expect(post.match(/\.post\(tap: \.cghidEventTap\)/g)).toHaveLength(1);
    expect(post.lastIndexOf("made.post(tap: .cghidEventTap)")).toBeGreaterThan(
      post.lastIndexOf("made.postToPid(pid)"),
    );
    const target = /func keyTarget\(\)[\s\S]*?\n}\n/.exec(code)?.[0] ?? "";
    expect(target).toContain("AXUIElementCreateSystemWide()");
    expect(target).toContain("kAXFocusedApplicationAttribute");
    // A reading it cannot make is no answer: the guard refuses then.
    expect(target).toMatch(/else \{ return nil \}/);
  });
});

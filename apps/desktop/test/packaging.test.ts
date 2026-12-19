// The packaging configuration: what is shipped, and that signing is chosen by
// the environment alone.
import { FuseV1Options } from "@electron/fuses";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AfterPackContext } from "electron-builder";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_ID,
  builderConfig,
  fuses,
  macSigningRequested,
  type Env,
} from "../packaging/config.ts";
import { buildEnergySaver } from "../packaging/energy-saver.ts";
import { fuseMismatches } from "../packaging/fuse-check.ts";

// Exercise the configured hook on any host without running compilers, downloads or codesign.
vi.mock("../packaging/energy-saver.ts", () => ({ buildEnergySaver: vi.fn() }));
vi.mock("../packaging/haptics.ts", () => ({ buildHaptics: vi.fn() }));
vi.mock("../packaging/speech.ts", () => ({
  buildSpeech: vi.fn(),
  SPEECH_FILE: "speech",
  USAGE_STRINGS: {},
}));
vi.mock("../packaging/computer-link.ts", () => ({ buildLinkModule: vi.fn(), LINK_MODULE: "link" }));
vi.mock(import("../packaging/mac-sign.ts"), async (load) => ({
  ...(await load()),
  signAdHoc: vi.fn(),
}));
vi.mock("../packaging/computer.ts", () => ({ stageComputer: vi.fn() }));

const APP = join(import.meta.dirname, "..");
// The marker Electron embeds before the version and fuse bytes in an executable.
const FUSE_SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";

describe("the Energy Saver helper", () => {
  const appOutDir = join(tmpdir(), "App & Helpers");

  async function runHook(electronPlatformName: string, env: Env = {}) {
    const { afterPack } = builderConfig(env, "45.3.2");
    if (typeof afterPack !== "function") throw new Error("Expected an afterPack hook");
    const addElectronFuses = vi.fn();
    const context = { electronPlatformName, appOutDir, packager: { addElectronFuses } };
    await afterPack(context as unknown as AfterPackContext);
    expect(addElectronFuses).toHaveBeenCalledWith(context, fuses(electronPlatformName));
  }

  beforeEach(() => {
    vi.mocked(buildEnergySaver).mockReset();
  });

  it.each(["unsigned", "signed"])(
    "#312: stages the helper beside Clawtrate.exe in %s Windows builds",
    async (signing) => {
      const env =
        signing === "signed" ? { WIN_CSC_LINK: "fixture.pfx", WIN_CSC_KEY_PASSWORD: "" } : {};
      await runHook("win32", env);
      expect(buildEnergySaver).toHaveBeenCalledExactlyOnceWith(appOutDir);
    },
  );

  it("#312: a helper build failure stops Windows packaging before signing", async () => {
    vi.mocked(buildEnergySaver).mockRejectedValueOnce(new Error("compiler failed"));
    await expect(runHook("win32")).rejects.toThrow("compiler failed");
  });

  it("#312: other platforms never build the Windows helper", async () => {
    await runHook("darwin");
    await runHook("linux");
    expect(buildEnergySaver).not.toHaveBeenCalled();
  });
});

describe("packaging configuration", () => {
  it("names the app and ships only the bundled main, preload and renderer", () => {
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
      "!**/node_modules/**",
    ]);
    expect(config.extraResources).toBeUndefined();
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
    const hostArch = process.arch === "arm64" ? "arm64" : "x64";
    expect(builderConfig({ CLAWTRATE_PACKAGE_HOST_ONLY: "1" }, "45.3.2").mac?.target).toEqual([
      { target: "dmg", arch: [hostArch] },
      { target: "zip", arch: [hostArch] },
    ]);
    // Signed builds always package both Mac architectures.
    expect(
      builderConfig({ CLAWTRATE_PACKAGE_HOST_ONLY: "1", CSC_LINK: "cert.p12" }, "45.3.2").mac
        ?.target,
    ).toEqual([
      { target: "dmg", arch: ["arm64", "x64"] },
      { target: "zip", arch: ["arm64", "x64"] },
    ]);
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

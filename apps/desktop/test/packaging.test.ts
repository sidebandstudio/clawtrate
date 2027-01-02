// The packaging configuration: what is shipped, and that signing is chosen by
// the environment alone.
import { FuseV1Options } from "@electron/fuses";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_ID, builderConfig, fuses, macSigningRequested } from "../packaging/config.ts";
import { fuseMismatches } from "../packaging/fuse-check.ts";

const APP = join(import.meta.dirname, "..");
// The marker Electron embeds before the version and fuse bytes in an executable.
const FUSE_SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";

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

  it("#103: registers Clawtrate's links on macOS and Windows, opening the app with the command it reads", () => {
    const config = builderConfig({}, "45.3.2");
    expect(config.mac?.protocols).toEqual([{ name: "Clawtrate link", schemes: ["clawtrate"] }]);
    const script = readFileSync(join(APP, config.nsis!.include!), "utf8");
    const command = String.raw`'"$appExe" -- "%1"'`;
    expect(script).toMatch(/!macro customInstall[\s\S]*!macroend/);
    expect(script).toContain(String.raw`"Software\Classes\clawtrate" "URL Protocol" ""`);
    expect(script).toContain(
      String.raw`"Software\Classes\clawtrate\shell\open\command" "" ` + command,
    );
    // The uninstaller removes the key only while it still opens this install's app.
    expect(script).toMatch(
      /\$clawtrateLinkCommand == '"\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}" -- "%1"'\s+DeleteRegKey SHELL_CONTEXT "Software\\Classes\\clawtrate"/,
    );
  });

  it("#103: an install for every user removes the account's link key only while it opens the per-user copy that install removed", () => {
    // What the installer stands on, in the pinned app-builder-lib's templates. Windows runs the
    // switch itself in e2e-updates/windows-links-install-modes.spec.ts.
    const require = createRequire(join(APP, "package.json"));
    const builderRequire = createRequire(require.resolve("electron-builder"));
    const nsis = (name: string) =>
      readFileSync(
        join(builderRequire.resolve("app-builder-lib/package.json"), "../templates/nsis", name),
        "utf8",
      );
    // customInit runs once the install mode is known from the registry, before any install section.
    expect(nsis("installer.nsi")).toMatch(
      /!insertmacro initMultiUser\s+!ifmacrodef customInit\s+!insertmacro customInit/,
    );
    // An install for every user removes this account's install, then runs customInstall.
    const section = nsis("installSection.nsh");
    expect(section).toMatch(
      /\$\{if\} \$installMode == "all"\s+!insertmacro uninstallOldVersion HKEY_CURRENT_USER\s+!insertmacro handleUninstallResult HKEY_CURRENT_USER/,
    );
    expect(section.indexOf("uninstallOldVersion HKEY_CURRENT_USER")).toBeLessThan(
      section.indexOf("!insertmacro customInstall"),
    );
    // Its uninstaller runs as an update, and an uninstall removes the install's own key.
    const util = nsis("include/installUtil.nsh");
    expect(util).toMatch(/\$rootKey == "HKEY_CURRENT_USER"\s+StrCpy \$0 "\/currentuser"/);
    expect(util).toContain('StrCpy $0 "$0 --updated"');
    expect(nsis("uninstaller.nsh")).toContain(
      'DeleteRegKey SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}"',
    );

    const script = readFileSync(join(APP, "packaging/installer.nsh"), "utf8");
    const macro = (name: string) =>
      new RegExp(`!macro ${name}\\n([\\s\\S]*?)!macroend`).exec(script)?.[1] ?? "";
    expect(macro("customInit")).toBe(
      '  ReadRegStr $clawtratePerUserDir HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation\n',
    );
    // Only for every user, only once this account's install is gone with its app, and only the
    // key that opens that app with the command this installer writes.
    const install = macro("customInstall");
    expect(install).toContain(
      [
        '  ${if} $installMode == "all"',
        '  ${andIf} $clawtratePerUserDir != ""',
        "    ${if} $clawtratePerUserDir == $INSTDIR",
        '    ${orIfNot} ${FileExists} "$clawtratePerUserDir\\${APP_EXECUTABLE_FILENAME}"',
        '      ReadRegStr $clawtratePerUserLink HKCU "Software\\Classes\\clawtrate\\shell\\open\\command" ""',
        `      \${if} $clawtratePerUserLink == '"$clawtratePerUserDir\\\${APP_EXECUTABLE_FILENAME}" -- "%1"'`,
        '        DeleteRegKey HKCU "Software\\Classes\\clawtrate"',
        "      ${endif}",
      ].join("\n"),
    );
    expect(install.match(/DeleteRegKey/g)).toHaveLength(1);
    expect(script.match(/DeleteRegKey HKCU/g)).toHaveLength(1);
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
    for (const platform of ["darwin", "win32", "linux"]) {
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
      await expect(fuseMismatches(binary, "win32")).rejects.toThrow("fuse wire cut short");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("#6985: reads a Linux executable's fuses from the ELF program itself, and refuses a script in its place", async () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-fuses-"));
    const elf = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
    const wire = (fuses: string) =>
      Buffer.concat([
        Buffer.from(FUSE_SENTINEL),
        Buffer.from([1, fuses.length]),
        Buffer.from(fuses),
      ]);
    try {
      const binary = join(dir, "clawtrate");
      // As packaging flips them on Linux, past the first part the reader takes: Node's entry
      // points off, and the app loaded only from its archive, unchecked by hash.
      writeFileSync(binary, Buffer.concat([elf, Buffer.alloc(4 * 1024 * 1024), wire("00000101")]));
      expect(await fuseMismatches(binary, "linux")).toEqual([]);
      // Electron's defaults, as a binary nobody flipped has them.
      writeFileSync(binary, Buffer.concat([elf, wire("10110001")]));
      expect(await fuseMismatches(binary, "linux")).toEqual([
        "RunAsNode",
        "EnableNodeOptionsEnvironmentVariable",
        "EnableNodeCliInspectArguments",
        "OnlyLoadAppFromAsar",
      ]);
      // A script that starts the app is not the app, whatever it holds.
      writeFileSync(binary, Buffer.concat([Buffer.from("#!/bin/sh\n"), wire("00000101")]));
      await expect(fuseMismatches(binary, "linux")).rejects.toThrow("not an ELF file");
      writeFileSync(binary, Buffer.concat([elf, Buffer.from(FUSE_SENTINEL), Buffer.from([1, 8])]));
      await expect(fuseMismatches(binary, "linux")).rejects.toThrow(
        "The Linux executable has its fuse wire cut short",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("#6985: packages the Linux app on Linux alone, and builds the launch check's app only into an absolute folder", () => {
    const usage = "usage: node packaging/build.ts linux [--check <absolute folder>]";
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [join(APP, "packaging/build.ts"), "linux", ...args], {
        encoding: "utf8",
        env: { PATH: process.env.PATH },
      });
    // Each of these stops before anything is read or built.
    if (process.platform !== "linux") {
      const bare = run();
      expect(bare.stderr).toContain("The Linux app is packaged on Linux.");
      expect(bare.status).toBe(1);
      return;
    }
    for (const args of [["--check"], ["--check", "out"], ["--deb"]]) {
      const refused = run(...args);
      expect(refused.stderr, args.join(" ")).toContain(usage);
      expect(refused.status, args.join(" ")).toBe(2);
    }
  }, 30_000);

  it("loads the app only from its archive, checked against its hash, on macOS and Windows", () => {
    for (const platform of ["darwin", "win32"]) {
      const config = fuses(platform) as Record<number, unknown>;
      expect(config[FuseV1Options.OnlyLoadAppFromAsar]).toBe(true);
      expect(config[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(true);
    }
  });
});

// The electron-builder configuration for the packaged desktop app.
//
// It is a function of the environment so that signing can be turned on later
// without a code change: with no signing variables the macOS app is ad-hoc
// signed and not notarized, and the Windows installer is not signed. See
// docs/development/packaging.md for the variables.

import { FuseV1Options, FuseVersion, type FuseV1Config } from "@electron/fuses";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AfterPackContext, Configuration } from "electron-builder";
import { CHAT_LINK_SCHEME } from "../../../packages/core/src/chat-link.ts";
import { requireOrdinaryBuild } from "../../../packages/engine/scripts/computer-build.ts";
import { COMPUTER_USE } from "../../../packages/engine/src/computer.ts";
import { stageComputer } from "./computer.ts";
import { buildConnections, connectionVariableProblem } from "./connections.ts";
import { buildLinkModule, LINK_MODULE } from "./computer-link.ts";
import { checkDesktopTrial, type ComputerProof } from "./computer-proof.ts";
import { buildModules, MODULE_FILES } from "./haptics.ts";
import { APP_ID, PRODUCT_NAME } from "../src/main/identity.ts";
import { APP_ENTITLEMENTS, electronBuilderSign, signAdHoc, signDeveloperId } from "./mac-sign.ts";
import { packageOutput } from "./output.ts";
import { linkTeam, macSigningRequested, notarizeWith, signingPlan, type Env } from "./signing.ts";
import { buildSpeech, SPEECH_FILE, USAGE_STRINGS } from "./speech.ts";
import { writeInstalledFiles } from "./installed-files.ts";
import { ENGINE_LAUNCHER } from "../src/host/engine-launcher.ts";
import { buildLauncher } from "./engine-launcher.ts";

export { APP_ID, macSigningRequested, PRODUCT_NAME, type Env };

/**
 * Electron fuses, flipped in the binary at package time. The packaged app has
 * no use for Node's own entry points, so they are off. Loading only from the
 * app archive, checked against its hash, is turned on for macOS and Windows:
 * electron-builder writes the hash into Info.plist on macOS and into the
 * executable's resources on Windows. docs/decisions.md says how both fuses
 * were shown to work on Windows. Electron 45 checks the archive's hash on
 * macOS and Windows only, so on Linux the app loads only from its archive and
 * the hash check stays off, as Electron ships it.
 */
export function fuses(platform: string): FuseV1Config {
  return {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    ...(platform === "darwin" || platform === "win32"
      ? {
          [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
          [FuseV1Options.OnlyLoadAppFromAsar]: true,
        }
      : platform === "linux"
        ? {
            [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: false,
            [FuseV1Options.OnlyLoadAppFromAsar]: true,
          }
        : {}),
  };
}

/** Flip the fuses, then, on an unsigned macOS build, sign ad hoc so the app runs on Apple silicon. */
export function afterPack(env: Env, proof?: ComputerProof) {
  return async (context: AfterPackContext): Promise<void> => {
    const platform = context.electronPlatformName;
    if (!proof) requireOrdinaryBuild(env);
    if (proof) {
      checkDesktopTrial(proof, env);
      if (platform !== "darwin" || !COMPUTER_USE)
        throw new Error("The private trial needs the Mac computer host.");
    }
    const problem = platform === "darwin" && connectionVariableProblem(env);
    if (problem) throw new Error(problem);
    await context.packager.addElectronFuses(context, fuses(platform));
    if (platform === "win32") writeInstalledFiles(context.appOutDir);
    // Built before the app is signed, so its signature covers the modules and the helpers too.
    if (platform === "darwin") {
      const helpers = join(context.appOutDir, PRODUCT_NAME + ".app", "Contents", "Helpers");
      buildModules(helpers);
      await buildConnections(join(helpers, "connections.node"), env);
      buildSpeech(helpers);
      buildLauncher(helpers);
      // The release passes the team it pinned for this engine. Other builds have no trusted peer.
      const team = linkTeam(env);
      buildLinkModule(helpers, team, proof);
      if (COMPUTER_USE) stageComputer(helpers, team, proof);
    }
    if (platform === "darwin" && macSigningRequested(env)) {
      const helpers = join(context.appOutDir, PRODUCT_NAME + ".app", "Contents", "Helpers");
      mkdirSync(helpers, { recursive: true });
      execFileSync("/usr/bin/xcrun", [
        "clang",
        "-fobjc-arc",
        "-Wall",
        "-Werror",
        "-O2",
        "-arch",
        "arm64",
        "-arch",
        "x86_64",
        "-mmacosx-version-min=12.0",
        "-framework",
        "Foundation",
        "-framework",
        "Security",
        "-larchive.2",
        join(import.meta.dirname, "mac", "inspect-archive.m"),
        "-o",
        join(helpers, "ClawtrateUpdateInspection"),
      ]);
    }
    if (platform === "darwin" && !macSigningRequested(env))
      // Every file put in Helpers above; an unsigned build has no update inspection helper.
      signAdHoc(join(context.appOutDir, `${PRODUCT_NAME}.app`), [
        ...MODULE_FILES,
        "connections.node",
        SPEECH_FILE,
        ENGINE_LAUNCHER,
        LINK_MODULE,
        ...(COMPUTER_USE ? ["ClawtrateConsole", "cua-driver"] : []),
      ]);
  };
}

/** Whether this unsigned build packages only the host Mac architecture (used by pull-request CI). */
export function macHostOnlyRequested(env: Env): boolean {
  return !macSigningRequested(env) && env.CLAWTRATE_PACKAGE_HOST_ONLY === "1";
}

/** What macOS shows as it asks whether the app may connect to a computer on the local network. */
export const LAN_USAGE = {
  NSLocalNetworkUsageDescription: "Clawtrate connects to your other computers on this network.",
} as const;

/**
 * Whether this unsigned Windows build uses fast 7z compression instead of maximum level-9
 * compression (used by pull-request CI; signed and main-branch builds keep the default).
 */
export function winFastCompressionRequested(env: Env): boolean {
  return signingPlan(env).windows === "unsigned" && env.CLAWTRATE_PACKAGE_FAST === "1";
}

/** What dpkg runs once it has removed the package's files (postrm), relative to apps/desktop. */
export const LINUX_AFTER_REMOVE = "packaging/linux/after-remove.sh";

/**
 * What the Debian packages install, and under which names (docs/decisions.md, Packaging on
 * Linux): the package and its program are `clawtrate`, in /opt/Clawtrate, and the menu entry is
 * clawtrate.desktop, the name Electron gives the window (`desktopName` in package.json).
 */
export const LINUX = {
  package: "clawtrate",
  folder: `/opt/${PRODUCT_NAME}`,
  executable: "clawtrate",
  desktopFile: "clawtrate.desktop",
  /** What the menu entry runs: a link comes after `--`, as `linkArgument` in links.ts reads it. */
  exec: `/opt/${PRODUCT_NAME}/clawtrate -- %u`,
  /** The X11 class name Electron gives the window, `xprop WM_CLASS`'s first string. */
  wmClass: "clawtrate",
  category: "Utility",
  /** The Debian section. */
  section: "utils",
  synopsis: "Run your own bots on the agent programs you already have",
  /** No address: the project names no public contact one yet. */
  maintainer: "Clawtrate contributors",
  license: "MIT",
  /** electron-builder's defaults, then ALSA and GBM, which Electron links and nothing above brings. */
  depends: [
    "libgtk-3-0",
    "libnotify4",
    "libnss3",
    "libxss1",
    "libxtst6",
    "xdg-utils",
    "libatspi2.0-0",
    "libuuid1",
    "libsecret-1-0",
    "libasound2t64 | libasound2",
    "libgbm1",
  ],
  /** gzip: every dpkg and Node.js read it. fpm 1.17.0 makes zstd at a negative level (bigger). */
  compression: "gz",
  architectures: ["amd64", "arm64"],
} as const;

export function builderConfig(
  env: Env,
  electronVersion: string,
  proof?: ComputerProof,
): Configuration {
  if (proof) checkDesktopTrial(proof, env);
  else requireOrdinaryBuild(env);
  const signMac = macSigningRequested(env);
  const macArches: ("arm64" | "x64")[] = macHostOnlyRequested(env)
    ? [process.arch === "arm64" ? "arm64" : "x64"]
    : ["arm64", "x64"];
  return {
    appId: APP_ID,
    productName: PRODUCT_NAME,
    electronVersion,
    ...(proof && { extraMetadata: { version: proof.version } }),
    // apps/desktop/dist, or a beta release's own folder (output.ts).
    directories: { output: packageOutput(env).label, buildResources: "resources" },
    // The main process, preload and renderer are bundled by electron-vite and
    // need no node_modules. Nothing else is shipped: not the web preview's or
    // the fixture mode's builds, and no source. resources/icon.png, generated
    // from the logo, is the window icon on Windows and Linux (the main process
    // reads it from the archive); macOS takes its icon from the bundle, and shows
    // this one while Clawtrate moves to Applications.
    files: [
      "package.json",
      "out/main/**",
      "out/preload/**",
      "out/renderer/**",
      "resources/icon.png",
      "!**/node_modules/**",
    ],
    asar: true,
    npmRebuild: false,
    // Releasing is the owner's: nothing is uploaded and no update feed is written.
    publish: null,
    afterPack: afterPack(env, proof),
    artifactName: "${productName}-${version}-${os}-${arch}.${ext}",
    mac: {
      category: "public.app-category.productivity",
      icon: "resources/icon.icns",
      target: [
        ...(proof ? [] : [{ target: "dmg", arch: macArches }]),
        { target: "zip", arch: macArches },
      ],
      // null skips electron-builder's signing and its keychain lookup; the
      // afterPack hook signs ad hoc instead. Unset, it signs with CSC_LINK or
      // CSC_NAME, and notarizes only when a complete set of APPLE_* variables
      // is present (packaging/signing.ts). Its signing gives the speech helper
      // its own entitlements (mac-sign.ts).
      ...(signMac
        ? { sign: (options) => signDeveloperId(options, electronBuilderSign()) }
        : { identity: null }),
      hardenedRuntime: true,
      // The app's alone: nested code keeps electron-builder's default entitlements.
      entitlements: APP_ENTITLEMENTS,
      // What macOS shows when the speech helper asks for the microphone and speech recognition.
      extendInfo: {
        ...USAGE_STRINGS,
        ...LAN_USAGE,
        ...(linkTeam(env) && { ClawtrateComputerLink: "1" }),
      },
      notarize: signMac && notarizeWith(env) !== null,
      // A trial shares the regular app's identifier and could take its links.
      ...(!proof && { protocols: [{ name: "Clawtrate link", schemes: [CHAT_LINK_SCHEME] }] }),
    },
    dmg: { writeUpdateInfo: false },
    win: {
      icon: "resources/icon.ico",
      target: [{ target: "nsis", arch: ["x64"] }],
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      differentialPackage: false,
      // The installer registers Clawtrate's links; the uninstaller removes them, the copy of the
      // installer kept for an updater, and from the install folder only what was installed.
      include: "packaging/installer.nsh",
    },
    // Debian packages for x64 and arm64, both built on an x64 Linux computer. packaging/deb-check.ts
    // reads each one back. The launch check's build (`build.ts linux --check`) takes only the
    // unpacked app for this computer's architecture.
    linux: {
      executableName: LINUX.executable,
      icon: "resources/icon.png",
      category: LINUX.category,
      synopsis: LINUX.synopsis,
      // A link opens the app with the link after `--`; with none, `%u` is left out.
      executableArgs: ["--", "%u"],
      mimeTypes: [`x-scheme-handler/${CHAT_LINK_SCHEME}`],
      target: [{ target: "deb", arch: ["x64", "arm64"] }],
    },
    deb: {
      packageName: LINUX.package,
      artifactName: `${LINUX.package}_\${version}_\${arch}.\${ext}`,
      maintainer: LINUX.maintainer,
      packageCategory: LINUX.section,
      depends: [...LINUX.depends],
      // electron-builder recommends a tray library; the app has no tray item on Linux.
      recommends: [],
      priority: "optional",
      compression: LINUX.compression,
      // electron-builder's own after-install; an after-remove of ours (packaging/linux).
      afterRemove: LINUX_AFTER_REMOVE,
      // electron-builder takes the license from package.json, which names none.
      fpm: ["--license", LINUX.license],
    },
  };
}

// Packages the built desktop app (`electron-vite build` output in out/) with
// electron-builder.
//
//   node packaging/build.ts mac   # Clawtrate.app, a .dmg and a .zip for arm64 and x64
//   node packaging/build.ts win   # an NSIS installer for x64; run it on Windows
//   node packaging/build.ts linux # a Debian package for x64 and one for arm64; run it on Linux
//   node packaging/build.ts mac --check <absolute folder>
//                                 # for `pnpm check:packaged`: an ad hoc signed app for this
//                                 # Mac's architecture, under a fresh check bundle id
//   node packaging/build.ts linux --check <absolute folder>
//                                 # for `pnpm check:packaged`: the unpacked app for this
//                                 # computer's architecture; run it on Linux
//
// Output goes to apps/desktop/dist, which git ignores, or for --check to the
// folder named. Nothing is published.
// Clawtrate's signing plan, preflight and signature-kind lines omit input values.
// electron-builder's output passes through and can include those values.
// Keep signed-build logs private.

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join } from "node:path";
import { build, Platform } from "electron-builder";
import { requireOrdinaryBuild } from "../../../packages/engine/scripts/computer-build.ts";
import { appsAskedOff } from "../../../packages/engine/src/apps/on.ts";
import { LOGO_PATH, MANIFEST_PATH, sha256 } from "../../../tools/brand/src/make-icons.ts";
import { appsProblem } from "./app-scripts.ts";
import {
  APP_ID,
  builderConfig,
  LINUX,
  macHostOnlyRequested,
  PRODUCT_NAME,
  winFastCompressionRequested,
} from "./config.ts";
import { checkDeb, debName } from "./deb-check.ts";
import { checkLinkModule, LINK_MODULE } from "./computer-link.ts";
import {
  checkDesktopTrial,
  readComputerProof,
  trialCommit,
  type ComputerProof,
} from "./computer-proof.ts";
import { bundleTrial, checkDesktopArtifact, trialOutput } from "./computer-desktop.ts";
import { takeConnections } from "./connections.ts";
import { checkHaptics, checkNotices } from "./haptics.ts";
import { checkInstalledFiles } from "./installed-files.ts";
import { checkMicrophone } from "./mac-sign.ts";
import { OUTPUT_VARIABLE, packageOutput } from "./output.ts";
import { checkMacSignature, signingPlan, signingProblems, signingSummary } from "./signing.ts";
import { checkLauncher } from "./engine-launcher.ts";
import { checkSpeech } from "./speech.ts";
import { requireUnsignedEnvironment } from "./unsigned-environment.ts";

const APP_DIR = join(import.meta.dirname, "..");

const ROOT = join(APP_DIR, "../..");

/** Direct entry for the isolated worker. Only its existing signed Mac session
 * supplies a request and a private output. Never accept a CLI flag here. */
export async function packageComputerDesktop(env: NodeJS.ProcessEnv) {
  if (env !== process.env || process.platform !== "darwin" || process.cwd() !== APP_DIR)
    throw new Error("The private trial needs its dedicated Mac desktop process.");
  const given = takeConnections(env);
  const checkOutput = trialOutput(ROOT, env);
  const { run } = await import("./release-beta.ts");
  const { pinnedTeam } = await import("./engine-package.ts");
  const proof = await readComputerProof(
    {
      kind: "desktop",
      platform: process.platform,
      commit: trialCommit(run, ROOT),
      team: pinnedTeam(ROOT),
    },
    env,
  );
  await bundleTrial(proof, APP_DIR);
  trialCommit(run, ROOT, proof.commit);
  checkOutput();
  await packageDesktop("mac", proof, given);
  trialCommit(run, ROOT, proof.commit);
  checkDesktopTrial(proof, env);
}

/**
 * Packages the app for `target`. `given`: the environment as it was with the sign-in settings,
 * which only the step that compiles them gets, and no tool started here.
 */
export async function packageDesktop(
  target: "mac" | "win" | "linux",
  proof?: ComputerProof,
  given = takeConnections(process.env),
) {
  if (target === "mac" && process.platform !== "darwin") {
    console.error("The macOS app is packaged on macOS.");
    process.exit(1);
  }
  if (target === "win" && process.platform !== "win32") {
    console.error("The Windows installer is packaged on Windows.");
    process.exit(1);
  }
  if (target === "linux" && process.platform !== "linux") {
    console.error("The Linux app is packaged on Linux.");
    process.exit(1);
  }
  // On Linux a bare `linux` builds the Debian packages and `linux --check <folder>` the launch
  // check's unpacked app. The arguments are checked before anything is read, so a wrong command
  // says so even before a build.
  const [, , , mode, output] = process.argv;
  if (
    target === "linux" &&
    mode !== undefined &&
    (mode !== "--check" || !output || !isAbsolute(output))
  ) {
    console.error("usage: node packaging/build.ts linux [--check <absolute folder>]");
    process.exit(2);
  }

  // The icons come from the logo through `pnpm brand:icons`; refuse stale ones.
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as { sourceSha256: string };
  if (manifest.sourceSha256 !== sha256(LOGO_PATH)) {
    console.error("The icons are older than assets/brand/logo.png. Run `pnpm brand:icons` first.");
    process.exit(1);
  }
  for (const file of ["out/main/index.js", "out/preload/index.cjs", "out/renderer/index.html"]) {
    if (!existsSync(join(APP_DIR, file))) {
      console.error(`${file} is missing. Run \`electron-vite build\` first.`);
      process.exit(1);
    }
  }

  // Signing runs only with the owner's identities in the environment; a partial
  // set stops here, before anything is built, naming the variables only. The Linux
  // app is not signed, and its check build refuses those variables below.
  const problems = target === "linux" ? [] : signingProblems(process.env, target);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`Signing variables: ${problem}.`);
    process.exit(1);
  }
  const plan = signingPlan(process.env);
  if (target === "linux") console.log("Signing plan: none. The Linux app is not signed.");
  else console.log(signingSummary(plan, target));

  // The exact Electron the app is developed and tested with.
  const require = createRequire(join(APP_DIR, "package.json"));
  const electronVersion = (require("electron/package.json") as { version: string }).version;

  const platform =
    target === "mac" ? Platform.MAC : target === "win" ? Platform.WINDOWS : Platform.LINUX;
  const check = !proof && target !== "win" && process.argv[3] === "--check";
  if (check) {
    requireUnsignedEnvironment(process.env);
    if (!process.argv[4] || !isAbsolute(process.argv[4])) {
      console.error(`usage: node packaging/build.ts ${target} --check <absolute folder>`);
      process.exit(2);
    }
  }
  const env = check ? { ...given, [OUTPUT_VARIABLE]: process.argv[4] } : given;
  if (
    target === "win" &&
    winFastCompressionRequested(env) &&
    process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL == null
  ) {
    process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL = "1";
  }
  if (target === "linux") {
    // fpm keeps each file's own mode, and a checkout made under umask 002 has group-writable
    // files: GNU tar, which fpm runs, takes this from the environment. fpm dates the changelog it
    // writes in the computer's own time zone, which the package has no need to tell.
    process.env.TAR_OPTIONS = "--mode=go-w";
    process.env.TZ = "UTC";
  }
  const config = builderConfig(env, electronVersion, proof);
  const artifacts = await build({
    projectDir: APP_DIR,
    targets: platform.createTarget(check ? "dir" : undefined),
    // A Mac check build carries an identifier of its own, so the preferences macOS keeps
    // by bundle id are never those of a Clawtrate someone uses. Linux keeps nothing by it.
    config:
      check && target === "mac"
        ? { ...config, appId: `${APP_ID}.check.${randomBytes(8).toString("hex")}` }
        : config,
    publish: "never",
  });
  for (const artifact of artifacts) console.log(artifact);

  /** The bundle was made before this, so it may not be the one `CLAWTRATE_APPS` asks for now. */
  const requireApps = (archive: string, app: string) => {
    const problem = appsProblem(archive, env.CLAWTRATE_APPS);
    if (problem) throw new Error(`${app}: ${problem}. Bundle it again with the same setting.`);
    console.log(`Apps are ${appsAskedOff(env.CLAWTRATE_APPS) ? "off" : "on"} in ${app}.`);
  };
  if (target === "win") {
    const output = packageOutput(env, APP_DIR);
    checkInstalledFiles(join(output.path, "win-unpacked"));
    requireApps(
      join(output.path, "win-unpacked", "resources", "app.asar"),
      `${output.label}/win-unpacked`,
    );
  }

  // Each Debian package, read back: what it installs, where, and for which processor. A check
  // build makes only the unpacked app for this computer's architecture, and no package.
  if (target === "linux") {
    const output = packageOutput(env, APP_DIR);
    const host = process.arch === "arm64" ? "linux-arm64-unpacked" : "linux-unpacked";
    for (const folder of check ? [host] : ["linux-unpacked", "linux-arm64-unpacked"])
      requireApps(join(output.path, folder, "resources", "app.asar"), `${output.label}/${folder}`);
    for (const arch of check ? [] : LINUX.architectures) {
      const name = debName(arch);
      const problems = checkDeb(readFileSync(join(output.path, name)), arch);
      for (const problem of problems) console.error(`${output.label}/${name}: ${problem}`);
      if (problems.length) process.exitCode = 1;
      else console.log(`${output.label}/${name} installs what it should, for ${arch}.`);
    }
  }

  // What the macOS apps' signatures are, read back from the bundles. electron-builder
  // skips signing in a pull request's CI run even with an identity set.
  if (target === "mac") {
    const output = packageOutput(env, APP_DIR);
    const folders: ("mac-arm64" | "mac")[] =
      check || macHostOnlyRequested(env)
        ? [process.arch === "arm64" ? "mac-arm64" : "mac"]
        : ["mac-arm64", "mac"];
    for (const folder of folders) {
      const app = join(output.path, folder, `${PRODUCT_NAME}.app`);
      requireApps(join(app, "Contents/Resources/app.asar"), `${output.label}/${folder}`);
      const shown = spawnSync("codesign", ["--display", "--verbose=2", app], { encoding: "utf8" });
      const { kind, matches } = checkMacSignature(plan.mac, shown);
      console.log(`Signature of ${output.label}/${folder}/${PRODUCT_NAME}.app: ${kind}.`);
      if (!matches) {
        console.error("The signature is not the one the signing variables asked for.");
        if (proof) throw new Error("The private Mac build has the wrong signature.");
        process.exitCode = 1;
      }
      // The trackpad feedback module, as signed into the app: it loads and answers.
      checkHaptics(app);
      console.log(`The trackpad feedback module of ${output.label}/${folder} loads.`);
      checkNotices(app);
      console.log(`The notification module of ${output.label}/${folder} loads.`);
      const module = join(app, "Contents", "Helpers", LINK_MODULE);
      execFileSync("codesign", ["--verify", "--strict", "--all-architectures", module]);
      checkLinkModule(app);
      console.log(`The computer connection module of ${output.label}/${folder} loads.`);
      // The microphone, on the app and its speech helper alone; the helper and the usage strings.
      checkMicrophone(app, plan.mac);
      checkSpeech(app);
      checkLauncher(app);
      if (proof) {
        const { run } = await import("./release-beta.ts");
        checkDesktopArtifact(proof, app, folder, output.path, run);
      }
      console.log(
        `The speech helper of ${output.label}/${folder} is signed and answers its probe.`,
      );
    }
  }
}

if (import.meta.main) {
  requireOrdinaryBuild(process.env);
  const target = process.argv[2];
  if (target !== "mac" && target !== "win" && target !== "linux") {
    console.error("usage: node packaging/build.ts mac|win|linux");
    process.exit(2);
  }
  await packageDesktop(target);
}

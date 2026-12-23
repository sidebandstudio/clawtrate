// The isolated worker starts one process in apps/desktop. The signed Mac trial
// reuses the release's three entry points, with a private address in main only.
import { extractFile, uncache } from "@electron/asar";
import { lstatSync } from "node:fs";
import { basename, join } from "node:path";
import { computerDefines } from "../../../packages/engine/scripts/computer-build.ts";
import {
  checkDesktopTrial,
  trialFolder,
  TRIAL_ZIP_LIMIT,
  type ComputerProof,
} from "./computer-proof.ts";
import { OUTPUT_VARIABLE } from "./output.ts";
import type { Run } from "./release-beta.ts";
import { engineDefines, updateDefines } from "./update-defines.ts";

function refuse(): never {
  throw new Error("The private Mac desktop build does not match its selection.");
}

export function trialOutput(root: string, env: NodeJS.ProcessEnv) {
  const path = env[OUTPUT_VARIABLE];
  const folder = trialFolder(root, path, "desktop");
  return () => {
    if (env[OUTPUT_VARIABLE] !== path) return refuse();
    folder.check();
  };
}

export async function trialEntries(
  proof: ComputerProof,
  env: NodeJS.ProcessEnv,
  root: string,
  read?: (file: string) => string,
) {
  const define = {
    ...updateDefines(env, new Date(), proof),
    ...engineDefines(env, read, proof),
    ...computerDefines(proof.team),
    __CLAWTRATE_ENGINE_FEED__: JSON.stringify(proof.origin + "/engine/feed.json"),
    __CLAWTRATE_OFFER_UNRELEASED__: "false",
  };
  const { MainConfigFactory, PreloadConfigFactory, RendererConfigFactory } =
    await import("electron-vite");
  const { desktopEntries } = await import("./desktop-vite.ts");
  const { main, preload, renderer } = await desktopEntries();
  if (!main || !preload || !renderer) return refuse();
  main.define = { ...main.define, ...define };
  // Call the same factories as electron-vite build without loading an ordinary
  // config file, exporting the selection or asking a subprocess to read it again.
  const options = { mode: "production", configFile: false, envFile: false } as const;
  return [
    await new MainConfigFactory(main, options, { root }).build(),
    await new PreloadConfigFactory(preload, options, { root }).build(),
    await new RendererConfigFactory(renderer, options, { root }).build(),
  ] as const;
}

export async function bundleTrial(proof: ComputerProof, root: string) {
  process.env.NODE_ENV = "production";
  process.env.NODE_ENV_ELECTRON_VITE = "production";
  const { build } = await import("vite");
  for (const entry of await trialEntries(proof, process.env, root)) {
    checkDesktopTrial(proof, process.env);
    await build(entry);
  }
  checkDesktopTrial(proof, process.env);
}

/** Check the native version and the one Electron will report independently. */
export function checkDesktopArtifact(
  proof: ComputerProof,
  app: string,
  folder: "mac-arm64" | "mac",
  output: string,
  run: Run,
) {
  const plist = join(app, "Contents", "Info.plist");
  const read = (name: string) => {
    const result = run("/usr/bin/plutil", ["-extract", name, "raw", "-o", "-", plist]);
    if (result.status !== 0) return refuse();
    return result.stdout.trimEnd();
  };
  if (
    proof.kind !== "desktop" ||
    read("CFBundleShortVersionString") !== proof.version ||
    read("ClawtrateComputerLink") !== "1"
  )
    return refuse();

  const archive = join(app, "Contents", "Resources", "app.asar");
  try {
    const pkg = JSON.parse(extractFile(archive, "package.json").toString("utf8")) as {
      version?: unknown;
    };
    if (pkg.version !== proof.version) return refuse();
  } finally {
    uncache(archive);
  }
  const zip = basename(proof.desktop[folder === "mac" ? "mac-x64" : folder]);
  const file = lstatSync(join(output, zip));
  if (!file.isFile() || file.size < 1 || file.size > TRIAL_ZIP_LIMIT) return refuse();
}

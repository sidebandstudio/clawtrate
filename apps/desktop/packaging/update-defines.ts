// The build fixes each track’s optional address, the build’s own release date and its commit.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { requireOrdinaryBuild } from "../../../packages/engine/scripts/computer-build.ts";
import { httpsAddressProblem } from "../../../packages/engine/src/address.ts";
import { chatDefines } from "../../../packages/engine/src/chat/service-config.ts";
import { TEAM_ID_PATTERN, VERSION_PATTERN } from "../../../packages/engine/src/version.ts";
import { buildAddressProblem } from "../src/main/update/address.ts";
import type {
  EnginePackage,
  EnginePackageFile,
  MacEnginePackage,
} from "../src/main/engine-package.ts";

import { LINUX_BETA_FEED_URL, REPOSITORY, WINDOWS_BETA_FEED_URL } from "./beta-files.ts";
import { checkDesktopTrial, MAC_TARGETS, type ComputerProof } from "./computer-proof.ts";
import { ENGINE_TARGETS } from "./engine-pins.ts";
import { macSigningRequested, windowsSigningRequested } from "./signing.ts";

export type Env = Record<string, string | undefined>;

export function updateDefines(env: Env, now: Date, proof?: ComputerProof): Record<string, string> {
  if (proof) checkDesktopTrial(proof, env);
  else requireOrdinaryBuild(env);
  function feed(key: string) {
    const address = env[key]?.trim() || null;
    if (address) {
      const problem = buildAddressProblem(address);
      if (problem) throw new Error(`${key} ${problem}.`);
    }
    return address;
  }
  const address = feed("CLAWTRATE_UPDATE_FEED_URL");
  const nightly = feed("CLAWTRATE_NIGHTLY_UPDATE_FEED_URL");
  // With a Stable feed as well, a three-number Windows or Linux beta would run on Stable.
  for (const [system, beta] of [
    ["Windows", WINDOWS_BETA_FEED_URL],
    ["Linux", LINUX_BETA_FEED_URL],
  ])
    if (nightly === beta && address)
      throw new Error(
        `A ${system} beta reads ${beta} alone. Leave CLAWTRATE_UPDATE_FEED_URL unset.`,
      );
  return {
    __CLAWTRATE_SIGNED_MAC__: JSON.stringify(macSigningRequested(env)),
    __CLAWTRATE_SIGNED_WINDOWS__: JSON.stringify(windowsSigningRequested(env)),
    __CLAWTRATE_NIGHTLY_UPDATE_FEED__: JSON.stringify(nightly),
    __CLAWTRATE_UPDATE_FEED__: JSON.stringify(address),
    __CLAWTRATE_RELEASE_DATE__: JSON.stringify(releaseDate(env, now)),
    __CLAWTRATE_COMMIT__: JSON.stringify(buildCommit(env)),
  };
}

/** The largest engine-feed.json the engine reads (packages/engine/src/update.ts, MAX_FEED_BYTES). */
export const ENGINE_FEED_LIMIT = 16 * 1024;
/**
 * The largest tarball the engine's update and the app's install take (MAX_PACKAGE_BYTES there,
 * PACKAGE_SIZE_LIMIT in packages/machines).
 */
export const ENGINE_PACKAGE_LIMIT = 256 * 1024 * 1024;

/**
 * The engine the app bundles, and the engine package its release ships beside it. The bundled
 * engine's version and team are CLAWTRATE_ENGINE_VERSION and CLAWTRATE_ENGINE_TEAM_ID: with no
 * version the engine says it runs from source, and with no team it checks none. It sends its
 * notifications to CLAWTRATE_ENGINE_PUSH_URL; with none, it sends none. The package is
 * the staged engine-feed.json that CLAWTRATE_ENGINE_FEED names, as JSON text the main bundle
 * carries whole (src/main/engine-package.ts), or null with none; a feed that is not this release's
 * four tarballs stops the build. The private Mac trial checks only the two Darwin packages.
 */
export function engineDefines(
  env: Env,
  read: (path: string) => string = (path) => readFileSync(path, "utf8"),
  proof?: ComputerProof,
): Record<string, string> {
  if (proof) checkDesktopTrial(proof, env);
  else requireOrdinaryBuild(env);
  const version = env.CLAWTRATE_ENGINE_VERSION?.trim() || undefined;
  const team = env.CLAWTRATE_ENGINE_TEAM_ID?.trim() || "";
  if (version !== undefined && !VERSION_PATTERN.test(version))
    throw new Error(`CLAWTRATE_ENGINE_VERSION is not a version: ${JSON.stringify(version)}.`);
  if (team && !TEAM_ID_PATTERN.test(team))
    throw new Error(`CLAWTRATE_ENGINE_TEAM_ID is not a team identifier: ${JSON.stringify(team)}.`);
  const push = env.CLAWTRATE_ENGINE_PUSH_URL?.trim() || undefined;
  const pushProblem = push === undefined ? undefined : httpsAddressProblem(push);
  if (pushProblem !== undefined)
    throw new Error(`CLAWTRATE_ENGINE_PUSH_URL ${pushProblem}: ${JSON.stringify(push)}.`);
  const feed = env.CLAWTRATE_ENGINE_FEED?.trim() || undefined;
  const pkg = feed === undefined ? null : enginePackage(feed, read(feed), version, proof);
  return {
    ...(version === undefined ? {} : { __CLAWTRATE_ENGINE_VERSION__: JSON.stringify(version) }),
    ...chatDefines(
      env.CLAWTRATE_ENGINE_CHAT_URL?.trim() || undefined,
      env.CLAWTRATE_ENGINE_DISCORD_KEY?.trim() || undefined,
    ),
    __CLAWTRATE_ENGINE_TEAM_ID__: JSON.stringify(team),
    __CLAWTRATE_ENGINE_PUSH__: JSON.stringify(push ?? ""),
    __CLAWTRATE_ENGINE_PACKAGE__: pkg === null ? "null" : JSON.stringify(JSON.stringify(pkg)),
  };
}

/**
 * The package an engine feed describes: its version and, for each required target, the
 * tarball's address on that version's release, its size and its SHA-256. Throws naming the
 * first thing that is not so, or a version other than the build's.
 */
export function enginePackage(
  path: string,
  text: string,
  version: string | undefined,
): EnginePackage;
export function enginePackage(
  path: string,
  text: string,
  version: string | undefined,
  proof: ComputerProof | undefined,
): MacEnginePackage;
export function enginePackage(
  path: string,
  text: string,
  version: string | undefined,
  proof?: ComputerProof,
): MacEnginePackage {
  const refuse = (why: string): never => {
    if (proof) throw new Error("The private Mac trial has an invalid engine feed.");
    throw new Error(`CLAWTRATE_ENGINE_FEED (${path}) ${why}.`);
  };
  if (proof && proof.version !== version) refuse("does not match the trial version");
  if (Buffer.byteLength(text) > ENGINE_FEED_LIMIT) refuse("is too large");
  let feed: { format?: unknown; version?: unknown; files?: unknown };
  try {
    feed = JSON.parse(text) as typeof feed;
  } catch {
    return refuse("is not JSON");
  }
  if (version === undefined) refuse("needs CLAWTRATE_ENGINE_VERSION");
  if (feed?.format !== 1) refuse("is not format 1");
  if (feed.version !== version) refuse(`is not for version ${version}`);
  const files = feed.files;
  if (typeof files !== "object" || files === null || Array.isArray(files))
    return refuse("lists no files");
  const targets = proof ? MAC_TARGETS : ENGINE_TARGETS;
  if (
    Object.keys(files).length !== targets.length ||
    targets.some((target) => !Object.hasOwn(files, target))
  )
    refuse(`must list exactly ${targets.join(", ")}`);
  const checked: Partial<Record<(typeof ENGINE_TARGETS)[number], EnginePackageFile>> = {};
  for (const target of targets) {
    const file = (files as Record<string, { url?: unknown; size?: unknown; sha256?: unknown }>)[
      target
    ]!;
    const url = proof
      ? proof.engine[target as keyof ComputerProof["engine"]]
      : `https://github.com/${REPOSITORY}/releases/download/v${version}/clawtrate-engine-${version}-${target}.tar.gz`;
    if (file?.url !== url) refuse(`must give ${target}'s address as ${url}`);
    if (
      !Number.isSafeInteger(file.size) ||
      (file.size as number) <= 0 ||
      (file.size as number) > ENGINE_PACKAGE_LIMIT
    )
      refuse(`must give ${target}'s size as a whole number from 1 to ${ENGINE_PACKAGE_LIMIT}`);
    if (typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256))
      refuse(`must give ${target}'s SHA-256 as 64 lower-case hex digits`);
    checked[target] = { url, size: file.size as number, sha256: file.sha256 as string };
  }
  return { version: version!, files: checked as MacEnginePackage["files"] };
}

/** The commit the build is made from, CLAWTRATE_COMMIT when it is a full one, for support. */
export function buildCommit(env: Env): string | null {
  const commit = env.CLAWTRATE_COMMIT?.trim().toLowerCase();
  return commit && /^[0-9a-f]{40}$/.test(commit) ? commit : null;
}

/**
 * The build's environment with its commit: CLAWTRATE_COMMIT when it names a
 * full one, and otherwise this checkout's, so an empty or unusable value never
 * hides it.
 */
export function withCommit(env: Env, cwd: string): Env {
  return { ...env, CLAWTRATE_COMMIT: buildCommit(env) ?? checkoutCommit(cwd) };
}

/** This checkout's commit, or nothing outside a git checkout, where git's complaint stays quiet. */
export function checkoutCommit(cwd: string): string | undefined {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

/** SOURCE_DATE_EPOCH (whole seconds) when set, otherwise `now`, as an ISO time. */
export function releaseDate(env: Env, now: Date): string {
  const epoch = env.SOURCE_DATE_EPOCH?.trim();
  if (!epoch) return now.toISOString();
  if (!/^\d{1,11}$/.test(epoch)) throw new Error("SOURCE_DATE_EPOCH must be whole seconds.");
  return new Date(Number(epoch) * 1000).toISOString();
}

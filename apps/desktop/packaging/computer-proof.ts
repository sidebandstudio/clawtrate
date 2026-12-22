// Private Mac trial. The isolated worker owns the signing session and chooses the exact
// checkout and origin. A build request conveys intent only, never signing authority.
import { fstatSync, lstatSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { Socket } from "node:net";
import { basename, dirname, isAbsolute, join, normalize, posix, relative, sep } from "node:path";
import { PROOF_FLAG, PROOF_ORIGIN } from "../../../packages/engine/scripts/computer-build.ts";
import { TEAM_ID_PATTERN } from "../../../packages/engine/src/version.ts";
import { checkFeedAddress } from "../src/main/update/address.ts";
import { parseFeed } from "../src/main/update/feed.ts";
import { parseVersion } from "../src/main/update/version.ts";
import type { FeedDocument } from "./feed.ts";
import type { Run } from "./release-beta.ts";
import { signingPlan, signingProblems, type Env } from "./signing.ts";

export const MAC_TARGETS = ["darwin-arm64", "darwin-x64"] as const;
// Keep the updater's limit without pulling its file and network code into the build.
export const TRIAL_ZIP_LIMIT = 512 * 1024 * 1024;
export type ComputerBuild = {
  platform: NodeJS.Platform;
  commit: string;
  team: string;
} & ({ kind: "engine-darwin"; sessionTeam: string } | { kind: "desktop" });

export type ComputerProof = Readonly<{
  kind: ComputerBuild["kind"];
  commit: string;
  team: string;
  version: string;
  origin: string;
  engineFile: string | undefined;
  engine: Readonly<Record<(typeof MAC_TARGETS)[number], string>>;
  desktop: Readonly<Record<"mac-arm64" | "mac-x64", string>>;
}>;

function refused(): never {
  throw new Error("The private Mac computer use trial does not match this build.");
}

function badOutput(): never {
  throw new Error("The private Mac trial needs its own output folder.");
}

// The worker owns the parent. Pin both directories across async work. In particular,
// an alias outside the checkout must not send a package back into the source tree.
export function trialFolder(root: string, path: string | undefined, kind: ComputerProof["kind"]) {
  if (
    !path ||
    path.trim() !== path ||
    !isAbsolute(path) ||
    normalize(path) !== path ||
    path.endsWith(sep) ||
    !relative(root, path).startsWith(".." + sep)
  )
    return badOutput();
  const requested = path;
  const parent = realpathSync(dirname(requested));
  const output = join(parent, basename(requested));
  if (!relative(realpathSync(root), output).startsWith(".." + sep)) return badOutput();

  function directory(file: string) {
    const dir = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!dir) return undefined;
    if (
      !dir.isDirectory() ||
      (process.getuid && dir.uid !== BigInt(process.getuid())) ||
      (process.platform !== "win32" && (dir.mode & 0o022n) !== 0n)
    )
      return badOutput();
    return [dir.dev, dir.ino, dir.birthtimeNs].join("/");
  }

  const owner = directory(parent);
  let leaf = directory(output);
  if (!owner || (!leaf && kind !== "engine-darwin")) return badOutput();
  function check() {
    if (
      realpathSync(dirname(requested)) !== parent ||
      directory(parent) !== owner ||
      directory(output) !== leaf ||
      (leaf && readdirSync(output).length)
    )
      return badOutput();
  }
  check();
  return {
    output,
    check,
    reserve() {
      check();
      if (!leaf) {
        // Only after receiving the engine worker's request. Never take over a
        // competing folder that appeared after the selection.
        mkdirSync(output, { mode: 0o700 });
        leaf = directory(output);
        if (!leaf) return badOutput();
        check();
      }
    },
  };
}

/** Check the private worker's actual source before reading its selection and again
 * before accepting its output. A failed git command is never a clean checkout. */
export function trialCommit(run: Run, root: string, expected?: string): string {
  const status = run("git", ["status", "--porcelain"], { cwd: root });
  const head = run("git", ["rev-parse", "HEAD"], { cwd: root });
  const id = head.stdout.trim();
  if (
    status.status !== 0 ||
    status.stdout.trim() ||
    head.status !== 0 ||
    !/^[a-f0-9]{40}$/.test(id) ||
    (expected !== undefined && expected !== id)
  )
    return refused();
  return id;
}

function signedDesktop(env: Env, team: string): boolean {
  const plan = signingPlan(env);
  return (
    env.CLAWTRATE_ENGINE_TEAM_ID === team &&
    plan.mac === "developer-id" &&
    plan.notarize !== null &&
    signingProblems(env, "mac").length === 0
  );
}

function privateOrigin(value: string | undefined): string {
  if (!value || !/^https:\/\/[a-z0-9.-]{1,253}$/.test(value)) return refused();
  const checked = checkFeedAddress(value);
  if (!checked.ok || checked.url.origin !== value) return refused();
  const host = checked.url.hostname;
  const labels = host.split(".");
  if (
    labels.length < 2 ||
    labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    /^\d+$/.test(labels.at(-1)!) ||
    ["localhost", "clawtrate.dev", "github.com", "githubusercontent.com", "github.io"].some(
      (name) => host === name || host.endsWith("." + name),
    )
  )
    return refused();
  return value;
}

/** Check the worker's compact, single-line request against the actual checkout and signing path. */
export function checkComputerProof(build: ComputerBuild, env: Env, request: Buffer): ComputerProof {
  const { kind, commit, team } = build;
  const version = env.CLAWTRATE_ENGINE_VERSION;
  const origin = privateOrigin(env[PROOF_ORIGIN]);
  if (
    build.platform !== "darwin" ||
    !TEAM_ID_PATTERN.test(team) ||
    !/^[0-9a-f]{40}$/.test(commit) ||
    /^0+$/.test(commit) ||
    commit !== env.CLAWTRATE_COMMIT ||
    !version ||
    parseVersion(version)?.length !== 5 ||
    env[PROOF_FLAG] !== "1" ||
    (env.CLAWTRATE_ENGINE_TEAM_ID !== undefined && env.CLAWTRATE_ENGINE_TEAM_ID !== team) ||
    env.CLAWTRATE_UPDATE_FEED_URL !== undefined ||
    env.CLAWTRATE_ENGINE_FEED_URL !== origin + "/engine/feed.json"
  )
    return refused();
  const macFeed = env.CLAWTRATE_NIGHTLY_UPDATE_FEED_URL;
  const engineFile = env.CLAWTRATE_ENGINE_FEED;
  if (macFeed !== undefined && macFeed !== origin + "/mac/feed.json") return refused();
  if (
    engineFile !== undefined &&
    (!posix.isAbsolute(engineFile) ||
      posix.normalize(engineFile) !== engineFile ||
      posix.basename(engineFile) !== "engine-feed.json" ||
      [...engineFile].some((c) => c < " " || c === "\\"))
  )
    return refused();
  if (kind === "desktop") {
    if (!macFeed || !engineFile || !signedDesktop(env, team)) return refused();
  } else if (kind !== "engine-darwin" || build.sessionTeam !== team) return refused();
  const expected = { format: 1, mode: "computer-use-proof", kind, commit, version, origin };
  if (!request.equals(Buffer.from(JSON.stringify(expected) + "\n"))) return refused();

  const folder = origin + "/artifacts/" + version + "/";
  return Object.freeze({
    kind,
    commit,
    team,
    version,
    origin,
    engineFile,
    engine: Object.freeze({
      "darwin-arm64": folder + "clawtrate-engine-" + version + "-darwin-arm64.tar.gz",
      "darwin-x64": folder + "clawtrate-engine-" + version + "-darwin-x64.tar.gz",
    }),
    desktop: Object.freeze({
      "mac-arm64": folder + "Clawtrate-" + version + "-mac-arm64.zip",
      "mac-x64": folder + "Clawtrate-" + version + "-mac-x64.zip",
    }),
  });
}

/** Do not let the desktop pick up a different feed or build after preflight. */
export function checkDesktopTrial(proof: ComputerProof, env: Env): void {
  if (
    proof.kind !== "desktop" ||
    env[PROOF_FLAG] !== "1" ||
    env[PROOF_ORIGIN] !== proof.origin ||
    env.CLAWTRATE_COMMIT !== proof.commit ||
    !signedDesktop(env, proof.team) ||
    env.CLAWTRATE_ENGINE_VERSION !== proof.version ||
    env.CLAWTRATE_ENGINE_FEED !== proof.engineFile ||
    env.CLAWTRATE_ENGINE_FEED_URL !== proof.origin + "/engine/feed.json" ||
    env.CLAWTRATE_NIGHTLY_UPDATE_FEED_URL !== proof.origin + "/mac/feed.json" ||
    env.CLAWTRATE_UPDATE_FEED_URL !== undefined
  )
    refused();
}

/** The updater normally accepts release assets too. A trial must stay on its own origin. */
export function checkComputerDesktopFeed(proof: ComputerProof, text: string): void {
  const address = proof.origin + "/mac/feed.json";
  if (
    proof.kind !== "desktop" ||
    Buffer.byteLength(text) > 64 * 1024 ||
    !parseFeed(text, new URL(address), null, undefined, "nightly").ok
  )
    refused();
  // The updater accepts alternate spellings of a URL. Here the final addresses must
  // be exactly those chosen before packaging, including the app's own update feed.
  const feed = JSON.parse(text) as FeedDocument & { buildFeed?: unknown };
  if (
    feed.version !== proof.version ||
    feed.buildFeed !== address ||
    Object.keys(feed.files).length !== 2
  )
    refused();
  for (const target of ["mac-arm64", "mac-x64"] as const) {
    const entry = feed.files[target];
    if (
      !entry ||
      entry.url !== proof.desktop[target] ||
      entry.size > TRIAL_ZIP_LIMIT ||
      Buffer.from(entry.sha512, "base64").toString("base64") !== entry.sha512
    )
      refused();
  }
}

// One pipe per build process. Require EOF so a second request cannot hide after the first line.
let used = false;
export async function readComputerProof(build: ComputerBuild, env: Env): Promise<ComputerProof> {
  if (used) return refused();
  used = true;
  let pipe: Socket;
  try {
    if (!fstatSync(3).isFIFO()) return refused();
    pipe = new Socket({ fd: 3, readable: true, writable: false });
  } catch {
    return refused();
  }
  const timeout = setTimeout(() => pipe.destroy(new Error("No end of request.")), 5000);
  try {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of pipe) {
      size += part.length;
      if (size > 1024) return refused();
      parts.push(part);
    }
    return checkComputerProof(build, env, Buffer.concat(parts));
  } catch {
    return refused();
  } finally {
    clearTimeout(timeout);
    pipe.destroy();
  }
}

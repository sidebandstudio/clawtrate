// The Windows beta workflow's checks (.github/workflows/windows-beta.yml): which published beta it
// builds, what the built installer is, and the one result record a run leaves. It publishes
// nothing; docs/development/releases.md, "The Windows beta build", has the flow.
//
//   node apps/desktop/packaging/windows-beta.ts select <tag> <commit> <release.json> <folder>
//   node apps/desktop/packaging/windows-beta.ts installer <candidate folder> <version> <commit>
//   node apps/desktop/packaging/windows-beta.ts record <out.json>
//
// `select` takes GitHub's release row for <tag>, the commit the tag points at, and the release's
// feed.json, latest-mac.json, engine-feed.json and engine-feed.json.sig in <folder>. It refuses
// unless the tag is a published beta with a three-number version and its Mac files, and each file
// is the one GitHub's digest names. It prints the build's inputs as `name=value` lines.
// `installer` checks the candidate build's installer and its receipt against the version, the
// commit and the one Beta feed the build may read, and prints the installer's name, size and
// digests. `record` writes the result record from the run's environment.

import { createHash, createPublicKey, verify } from "node:crypto";
import { appendFileSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UPDATE_KEYS } from "../../../packages/engine/src/update-keys.ts";
import { parseReleaseDate } from "../src/main/update/feed.ts";
import { parseVersion } from "../src/main/update/version.ts";
import { BETA_FEED_URL, checkBetaFiles, REPOSITORY } from "./beta-files.ts";
import { feedFingerprint } from "./candidate-addresses.ts";
import { artifactName, sha512Base64 } from "./feed.ts";
import { WINDOWS_BETA_FEED_URL } from "./windows-feed.ts";

export const WORKFLOW = ".github/workflows/windows-beta.yml";
/** The release files `select` reads. */
export const SELECT_FILES = [
  "feed.json",
  "latest-mac.json",
  "engine-feed.json",
  "engine-feed.json.sig",
] as const;
/** The trial's outcomes, each of which must pass before a version goes public. */
export const OUTCOMES = [
  "idle-upgrade",
  "busy-upgrade",
  "changed-installer-refused",
  "bad-signature-refused",
  "older-version-refused",
] as const;
export type Outcome = (typeof OUTCOMES)[number];
export type OutcomeResult = "passed" | "failed" | "not-run";

interface ReleaseAsset {
  name: string;
  digest?: string | null;
  state?: string;
}
interface ReleaseRow {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  target_commitish?: string;
  assets: ReleaseAsset[];
}

export interface Selected {
  version: string;
  commit: string;
  /** The Mac beta's release date, in whole seconds, for the build's SOURCE_DATE_EPOCH. */
  epoch: string;
  team: string;
}

const COMMIT = /^[0-9a-f]{40}$/;

/** The build's inputs, once the tag is a published three-number beta with its Mac files. */
export function selectRelease(options: {
  tag: string;
  commit: string;
  release: ReleaseRow;
  files: Record<(typeof SELECT_FILES)[number], Buffer>;
  keys?: readonly string[];
}): Selected {
  const { tag, commit, release, files } = options;
  const refuse = (why: string): never => {
    throw new Error(`${tag} ${why}, so no Windows beta is built from it.`);
  };
  const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
  if (!version || parseVersion(version)?.length !== 3) refuse("is not a three-number beta tag");
  if (release.tag_name !== tag) refuse(`is not the release's tag (${release.tag_name})`);
  if (release.draft || !release.prerelease) refuse("is not a published prerelease");
  if (!COMMIT.test(commit)) refuse("does not name a full commit");
  if (release.target_commitish !== commit)
    refuse(`was released from ${release.target_commitish ?? "no commit"}, not ${commit}`);
  for (const name of SELECT_FILES) {
    const asset = release.assets.find((each) => each.name === name);
    const digest = `sha256:${createHash("sha256").update(files[name]).digest("hex")}`;
    if (!asset || asset.state !== "uploaded" || asset.digest !== digest)
      refuse(`does not carry ${name} as GitHub's digest names it`);
  }
  const text = (name: (typeof SELECT_FILES)[number]) =>
    new TextDecoder("utf-8", { fatal: true }).decode(files[name]);
  let checked: ReturnType<typeof checkBetaFiles>;
  try {
    checked = checkBetaFiles(tag, text("feed.json"), text("latest-mac.json"));
  } catch (error) {
    return refuse(`has Mac files that do not check out: ${(error as Error).message}`);
  }
  const feed = JSON.parse(checked.feed) as { releaseDate: string; buildFeed?: string };
  if (feed.buildFeed !== BETA_FEED_URL)
    refuse(`does not record a build that reads ${BETA_FEED_URL}`);
  const date = parseReleaseDate(feed.releaseDate);
  if (!date) refuse("has no release date");
  const signature = Buffer.from(text("engine-feed.json.sig").replace(/\n$/, ""), "base64");
  const keys = options.keys ?? UPDATE_KEYS;
  if (!keys.some((key) => verify(null, files["engine-feed.json"], createPublicKey(key), signature)))
    refuse("has an engine feed no release key signed");
  if ((JSON.parse(text("engine-feed.json")) as { version?: unknown }).version !== version)
    refuse("has an engine feed for another version");
  const team = (JSON.parse(checked.latest) as { teamIdentifier: string }).teamIdentifier;
  return { version: version!, commit, epoch: String(Math.floor(Date.parse(date!) / 1000)), team };
}

export interface InstallerFacts {
  name: string;
  size: number;
  sha256: string;
  sha512: string;
}

/**
 * The installer candidate-build.ts left in `dir`, checked: the only installer there, with its
 * receipt naming this commit, its SHA-512, and the Windows Beta feed as the only feed the build reads.
 */
export function installerFacts(dir: string, version: string, commit: string): InstallerFacts {
  const name = artifactName(version, "win-x64");
  const installers = readdirSync(dir).filter((file) => file.toLowerCase().endsWith(".exe"));
  if (installers.join() !== name) throw new Error(`Expected ${name} alone in ${dir}.`);
  const path = join(dir, name);
  const receipt = JSON.parse(readFileSync(join(dir, "win-x64.json"), "utf8")) as {
    commit?: string;
    name?: string;
    sha512?: string;
    feedAddresses?: { stable: string | null; nightly: string | null };
  };
  const sha512 = sha512Base64(path);
  if (receipt.commit !== commit) throw new Error(`The installer was built from ${receipt.commit}.`);
  if (receipt.name !== name || receipt.sha512 !== sha512)
    throw new Error("The build's receipt names another installer.");
  const feeds = receipt.feedAddresses;
  if (feeds?.stable !== null || feeds.nightly !== feedFingerprint(WINDOWS_BETA_FEED_URL))
    throw new Error(`The installer must read ${WINDOWS_BETA_FEED_URL} alone.`);
  return {
    name,
    size: statSync(path).size,
    sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
    sha512,
  };
}

export interface ResultRecord {
  format: 1;
  workflow: typeof WORKFLOW;
  repository: string;
  tag: string;
  commit: string;
  candidate: string;
  predecessor: string | null;
  run: { id: number; attempt: number; url: string };
  jobs: Array<{ name: string; id: number; url: string; conclusion: string | null }>;
  artifacts: Array<{ name: string; id: number; digest: string }>;
  installer: InstallerFacts;
  attestation: { id: string; url: string };
  outcomes: Record<Outcome, OutcomeResult>;
  /** `passed` only when the build and every outcome passed. */
  verdict: "passed" | "failed" | "incomplete";
}

const SHA256_HEX = /^[0-9a-f]{64}$/;
const DIGEST = /^(?:sha256:)?[0-9a-f]{64}$/;

/** The record, checked whole: nothing missing, substituted or contradictory. */
export function resultRecord(
  input: Omit<ResultRecord, "format" | "workflow" | "verdict">,
): ResultRecord {
  const problem = (why: string): never => {
    throw new Error(`The result record ${why}.`);
  };
  const tagVersion = /^v(\d+\.\d+\.\d+)$/.exec(input.tag)?.[1];
  if (!tagVersion || tagVersion !== input.candidate) problem("names another version than its tag");
  if (!COMMIT.test(input.commit)) problem("has no full commit");
  if (input.predecessor !== null && parseVersion(input.predecessor)?.length !== 3)
    problem("names a predecessor that is not a three-number beta");
  if (!Number.isSafeInteger(input.run.id) || !Number.isSafeInteger(input.run.attempt))
    problem("has no run and attempt");
  if (!input.jobs.length || input.jobs.some((job) => !Number.isSafeInteger(job.id)))
    problem("has no job IDs");
  const installer = input.installer;
  if (installer.name !== artifactName(input.candidate, "win-x64"))
    problem("names another installer than its version's");
  if (
    !Number.isSafeInteger(installer.size) ||
    installer.size <= 0 ||
    !SHA256_HEX.test(installer.sha256)
  )
    problem("has no installer size and SHA-256");
  if (
    !input.artifacts.length ||
    input.artifacts.some((each) => !Number.isSafeInteger(each.id) || !DIGEST.test(each.digest))
  )
    problem("has no artifact IDs and digests");
  if (new Set(input.artifacts.map((each) => each.name)).size !== input.artifacts.length)
    problem("names one artifact twice");
  if (
    !input.attestation.id ||
    !input.attestation.url.startsWith(`https://github.com/${input.repository}/attestations/`)
  )
    problem("has no attestation of the installer");
  const keys = Object.keys(input.outcomes).sort();
  if (keys.join() !== [...OUTCOMES].sort().join())
    problem(`must give exactly ${OUTCOMES.join(", ")}`);
  const results = OUTCOMES.map((name) => input.outcomes[name]);
  if (results.some((result) => !["passed", "failed", "not-run"].includes(result)))
    problem("gives an outcome that is not passed, failed or not-run");
  const built = input.jobs.every((job) => job.conclusion === "success" || job.conclusion === null);
  const verdict =
    !built || results.includes("failed")
      ? "failed"
      : results.every((result) => result === "passed")
        ? "passed"
        : "incomplete";
  return { format: 1, workflow: WORKFLOW, ...input, verdict };
}

function lines(values: Record<string, string | number>): string {
  return Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");
}

export function main(argv: readonly string[], env: NodeJS.ProcessEnv): number {
  const [command, ...args] = argv;
  const output = (text: string) => {
    process.stdout.write(text);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, text);
  };
  if (command === "select" && args.length === 4) {
    const [tag, commit, releasePath, folder] = args as [string, string, string, string];
    const files = Object.fromEntries(
      SELECT_FILES.map((name) => [name, readFileSync(join(folder, name))]),
    ) as Record<(typeof SELECT_FILES)[number], Buffer>;
    const release = JSON.parse(readFileSync(releasePath, "utf8")) as ReleaseRow;
    output(lines({ ...selectRelease({ tag, commit, release, files }) }));
    return 0;
  }
  if (command === "installer" && args.length === 3) {
    const [dir, version, commit] = args as [string, string, string];
    output(lines({ ...installerFacts(dir, version, commit) }));
    return 0;
  }
  if (command === "record" && args.length === 1) {
    const json = (name: string) => JSON.parse(env[name] ?? "null") as unknown;
    const record = resultRecord({
      repository: env.GITHUB_REPOSITORY ?? REPOSITORY,
      tag: env.TAG ?? "",
      commit: env.COMMIT ?? "",
      candidate: env.VERSION ?? "",
      predecessor: env.PREDECESSOR || null,
      run: {
        id: Number(env.GITHUB_RUN_ID),
        attempt: Number(env.GITHUB_RUN_ATTEMPT),
        url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
      },
      jobs: json("JOBS") as ResultRecord["jobs"],
      artifacts: json("ARTIFACTS") as ResultRecord["artifacts"],
      installer: {
        name: env.INSTALLER_NAME ?? "",
        size: Number(env.INSTALLER_SIZE),
        sha256: env.INSTALLER_SHA256 ?? "",
        sha512: env.INSTALLER_SHA512 ?? "",
      },
      attestation: { id: env.ATTESTATION_ID ?? "", url: env.ATTESTATION_URL ?? "" },
      outcomes: (json("OUTCOMES") ??
        Object.fromEntries(OUTCOMES.map((name) => [name, "not-run"]))) as ResultRecord["outcomes"],
    });
    writeFileSync(args[0]!, JSON.stringify(record, null, 2) + "\n");
    console.log(`The Windows beta result for ${record.candidate} is ${record.verdict}.`);
    return 0;
  }
  console.error(
    "usage: windows-beta.ts select <tag> <commit> <release.json> <folder>\n" +
      "       windows-beta.ts installer <candidate folder> <version> <commit>\n" +
      "       windows-beta.ts record <out.json>",
  );
  return 2;
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2), process.env);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

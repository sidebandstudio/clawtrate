// The Windows beta workflow's checks (.github/workflows/windows-beta.yml): which published beta it
// builds, what the built installer is, and the one result record a run leaves. It publishes
// nothing; docs/development/releases.md, "The Windows beta build", has the flow.
//
//   node apps/desktop/packaging/windows-beta.ts tag <tag>
//   node apps/desktop/packaging/windows-beta.ts commit <tag> <ref.json> [<tag object.json>...]
//   node apps/desktop/packaging/windows-beta.ts select <tag> <commit> <release.json> <folder>
//   node apps/desktop/packaging/windows-beta.ts apps <version> <engine-feed.json> <linux-x64 package>
//   node apps/desktop/packaging/windows-beta.ts sender <version> <app.asar>
//   node apps/desktop/packaging/windows-beta.ts chat <version> <app.asar> <address> <Discord key>
//   node apps/desktop/packaging/windows-beta.ts installer <candidate folder> <version> <commit>
//   node apps/desktop/packaging/windows-beta.ts record <out.json>
//
// `tag` refuses anything but a three-number beta tag, before any request names it. `commit` takes
// GitHub's answer for `git/ref/tags/<tag>` and, for an annotated tag, each tag object it points
// through, and prints the commit the tag ref peels to: a branch of the same name never answers.
// `select` takes GitHub's release row for <tag>, the commit the tag points at, and the release's
// feed.json, latest-mac.json, engine-feed.json and engine-feed.json.sig in <folder>. It refuses
// unless the tag is a published beta with a three-number version and its Mac files, and each file
// is the one GitHub's digest names. It prints the build's inputs as `name=value` lines.
// `apps` takes the beta's Linux engine package, which must be the one the engine feed names, and
// prints whether that engine has apps and what it was given of the channel service, as text it
// reads from it: nothing in the package is run.
// `sender` refuses a packaged app whose engine doesn't fall back to `PUSH_SENDER_URL` for its
// notifications, as text it reads from the app's own archive. It needs nothing installed.
// `chat` refuses one whose engine doesn't hold the channel service's address and key it was to have.
// `installer` checks the candidate build's installer and its receipt against the version, the
// commit and the one Beta feed the build may read, and prints the installer's name, size and
// digests. `record` writes the result record from the run's environment, naming each result by the
// job and attempt that produced it, so a rerun of some jobs still names the ones it kept.

import { createHash, createPublicKey, verify } from "node:crypto";
import { appendFileSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { APPS_OFF_TEXT } from "../../../packages/engine/src/apps/on.ts";
import { UPDATE_KEYS } from "../../../packages/engine/src/update-keys.ts";
import { parseReleaseDate } from "../src/main/update/feed.ts";
import { parseVersion } from "../src/main/update/version.ts";
import {
  BETA_FEED_URL,
  CHAT_SERVICE,
  checkBetaFiles,
  PUSH_SENDER_URL,
  REPOSITORY,
} from "./beta-files.ts";
import { feedFingerprint } from "./candidate-addresses.ts";
import { readTarGz } from "./engine-tar.ts";
import { holdsLiteral } from "./literal.ts";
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
/**
 * GitHub's release row. Its display title, `name`, is cosmetic and never read: the tag, the
 * published state, the commit and the release's own files decide.
 */
interface ReleaseRow {
  tag_name: string;
  name?: string | null;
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
  /** Where the app's own engine sends its notifications: this checkout's, whatever the beta's is. */
  push: string;
}

const COMMIT = /^[0-9a-f]{40}$/;

/** The version a three-number beta tag names, or a refusal before anything is asked about it. */
export function tagVersion(tag: string): string {
  const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
  if (!version || parseVersion(version)?.length !== 3)
    throw new Error(`${tag} is not a three-number beta tag, so no Windows beta is built from it.`);
  return version;
}

interface GitObject {
  type: string;
  sha: string;
}

/**
 * The commit `refs/tags/<tag>` peels to, from GitHub's `git/ref/tags/<tag>` answer and, for an
 * annotated tag, the tag objects it points through, in order. A ref of any other name, such as a
 * branch of the same name, is refused, and so is a tag object for another tag.
 */
export function tagCommit(
  tag: string,
  ref: { ref?: string; object?: GitObject },
  tagObjects: ReadonlyArray<{ tag?: string; sha?: string; object?: GitObject }> = [],
): string {
  const refuse = (why: string): never => {
    throw new Error(`${tag} ${why}, so no Windows beta is built from it.`);
  };
  if (ref.ref !== `refs/tags/${tag}`) refuse(`is not a tag ref (${ref.ref ?? "none"})`);
  let object = ref.object;
  for (const each of tagObjects) {
    if (object?.type !== "tag") refuse("points through more tag objects than it has");
    if (each.sha !== object!.sha || each.tag !== tag) refuse("points through another tag object");
    object = each.object;
  }
  if (object?.type !== "commit" || !COMMIT.test(object.sha)) refuse("does not peel to a commit");
  return object!.sha;
}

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
  const version = tagVersion(tag);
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
  return {
    version,
    commit,
    epoch: String(Math.floor(Date.parse(date!) / 1000)),
    team,
    push: PUSH_SENDER_URL,
  };
}

/** The beta's built engine, from its Linux package. Refuses one `feed` doesn't name by its digest. */
function builtEngine(version: string, feed: Buffer, archive: Buffer): Buffer {
  const named = JSON.parse(feed.toString("utf8")) as {
    version?: unknown;
    files?: Record<string, { sha256?: unknown } | undefined>;
  };
  const digest = createHash("sha256").update(archive).digest("hex");
  if (named.version !== version || named.files?.["linux-x64"]?.sha256 !== digest)
    throw new Error(`The Linux engine package is not the one ${version}'s engine feed names.`);
  const path = `clawtrate-engine-${version}-linux-x64/lib/engine.mjs`;
  const engine = readTarGz(archive).find((entry) => entry.path === path);
  if (!engine) throw new Error(`The Linux engine package has no ${path}.`);
  return Buffer.from(engine.data);
}

/**
 * Whether the beta's engine has apps: `off` when its built file carries the words only a build
 * without them does.
 */
export const engineApps = (version: string, feed: Buffer, archive: Buffer): "on" | "off" =>
  builtEngine(version, feed, archive).includes(APPS_OFF_TEXT) ? "off" : "on";

/**
 * What the beta's engine was given of the channel service: both values, or neither in a beta from
 * before releases had them, whose Windows app then offers Slack and Discord no more than its Mac one.
 */
export function engineChat(
  version: string,
  feed: Buffer,
  archive: Buffer,
): { chat: string; discord: string } {
  const engine = builtEngine(version, feed, archive).toString("utf8");
  const [chat, discord] = Object.values(CHAT_SERVICE).map((value) =>
    holdsLiteral(engine, value) ? value : "",
  ) as [string, string];
  if (!chat !== !discord)
    throw new Error(`The Linux engine package of ${version} has only one of the chat values.`);
  return { chat, discord };
}

interface AsarEntry {
  files?: Record<string, AsarEntry>;
  size?: number;
  offset?: string;
}

/**
 * The scripts of the app's main process and of its engine by their paths, from the bytes of its
 * app.asar: what `appScripts` (app-scripts.ts) reads with a package that the workflow's own
 * checkout, where nothing is installed, doesn't have. The archive is a header, JSON after four
 * lengths, and then each file's bytes at its offset.
 */
export function mainScripts(archive: Buffer): Map<string, string> {
  const start = 8 + archive.readUInt32LE(4);
  const header = archive.toString("utf8", 16, 16 + archive.readUInt32LE(12));
  const scripts = new Map<string, string>();
  const walk = (folder: AsarEntry | undefined, path: string) => {
    for (const [name, entry] of Object.entries(folder?.files ?? {})) {
      if (entry.files) walk(entry, `${path}/${name}`);
      else if (name.endsWith(".js") && entry.offset !== undefined) {
        const at = start + Number(entry.offset);
        scripts.set(`${path}/${name}`, archive.toString("utf8", at, at + entry.size!));
      }
    }
  };
  walk((JSON.parse(header) as AsarEntry).files?.out?.files?.main, "out/main");
  return scripts;
}

const ENGINE_ENTRY = "out/main/engine.js";

/** The text of the engine's entry and of each script it imports, directly or through another. */
function engineScripts(scripts: ReadonlyMap<string, string>): string[] {
  const found = new Set([ENGINE_ENTRY]);
  for (const path of found)
    for (const [, , name] of scripts
      .get(path)!
      .matchAll(/\b(?:from|import) ?\(?(["'`])(\.[^"'`]+)\1/g)) {
      const imported = posix.join(posix.dirname(path), name!);
      if (scripts.has(imported)) found.add(imported);
    }
  return [...found].map((path) => scripts.get(path)!);
}

/** Where the engine's code reads the setting that names its notifications' address. */
const PUSH_READ = /\.CLAWTRATE_ENGINE_PUSH_URL\b/g;
/**
 * `pushUrlFrom` (packages/engine/src/devices/push.ts) as the bundler writes it: the setting's
 * value, else what the build was given, a quoted address or `void 0` for none, and that as the
 * address it answers with.
 */
const PUSH_SETTING =
  /\bfunction [\w$]+\(([\w$]+)\)\{let ([\w$]+)=\1\.CLAWTRATE_ENGINE_PUSH_URL\?\.trim\(\)\|\|void 0,([\w$]+)=\2\?\?(?:void 0|(["'`])([^"'`\\$]+)\4);return \3===void 0\?\{\}:[\w$]+\(\3\)===void 0\?\{url:\3\}:/;

/**
 * The app's own engine must send its notifications to `PUSH_SENDER_URL` when nothing else is set.
 * The address anywhere else, such as in a link or another setting, isn't enough, and code this
 * doesn't recognise is refused. It is read as text: nothing in the app is run.
 */
export function requireSender(version: string, archive: Buffer): void {
  const refuse = (why: string): never => {
    throw new Error(
      `The Windows app of ${version} ${why}, so it may not notify an iPhone. ` +
        "A beta before 0.2.254 can't be built any more: its code doesn't take the address.",
    );
  };
  const scripts = mainScripts(archive);
  if (!scripts.has(ENGINE_ENTRY)) refuse(`has no ${ENGINE_ENTRY}`);
  const engine = engineScripts(scripts);
  const reads = engine.flatMap((text) => text.match(PUSH_READ) ?? []);
  const setting = engine.map((text) => PUSH_SETTING.exec(text)).find((match) => match !== null);
  if (reads.length !== 1 || !setting)
    return refuse("has an engine whose notification setting this check doesn't recognise");
  const built = setting[5];
  if (built !== PUSH_SENDER_URL)
    refuse(
      `has an engine built to notify through ${built ?? "no address"}, not ${PUSH_SENDER_URL}`,
    );
}

/** The app's own engine must hold what its build was `given` of the channel service. */
export function requireChat(version: string, archive: Buffer, given: readonly string[]): void {
  const engine = engineScripts(mainScripts(archive));
  for (const value of given.filter(Boolean))
    if (!engine.some((text) => holdsLiteral(text, value)))
      throw new Error(`The Windows app of ${version} has an engine built without ${value}.`);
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

/** The jobs whose results the record names, by their names in the workflow. */
export const JOBS = {
  select: "Check the published beta",
  build: "Build the installer",
  installed: "Check the installed app",
  attest: "Attest the installer",
} as const;

export interface JobRef {
  name: string;
  id: number;
  /** The run attempt the job ran in: an earlier one when a rerun kept its result. */
  attempt: number;
  url: string;
  conclusion: string | null;
}

export interface ArtifactRef {
  name: string;
  id: number;
  digest: string;
  /** The job that uploaded it, and that job's attempt. */
  job: string;
  attempt: number;
}

/** What the installed app said of itself, once the exact installer had installed it. */
export interface InstalledFacts {
  version: string;
  engineVersion: string;
  track: string;
  feedHost: string;
}

/** GitHub's jobs of each attempt of the run, by attempt number: each attempt lists only its own. */
export type AttemptJobs = Record<
  string,
  ReadonlyArray<{ name: string; id: number; html_url: string; conclusion: string | null }>
>;

/**
 * Each of `names`, from the attempt that produced its result. `produced` gives that attempt for a
 * job that left a result (its own output, kept when a rerun skipped it). A job that left none,
 * because it failed or never ran, is named from the newest attempt that lists it.
 */
export function producingJobs(
  names: readonly string[],
  attempts: AttemptJobs,
  produced: Readonly<Record<string, number | undefined>>,
): JobRef[] {
  const numbers = Object.keys(attempts)
    .map(Number)
    .filter(Number.isSafeInteger)
    .sort((x, y) => y - x);
  return names.map((name) => {
    const from = produced[name];
    const attempt =
      from !== undefined && Number.isSafeInteger(from) && from > 0
        ? from
        : numbers.find((each) => attempts[each]!.some((job) => job.name === name));
    const job =
      attempt === undefined ? undefined : attempts[attempt]?.find((each) => each.name === name);
    if (attempt === undefined || !job)
      throw new Error(`The run lists no ${name} job${from ? ` in attempt ${from}` : ""}.`);
    return { name, id: job.id, attempt, url: job.html_url, conclusion: job.conclusion };
  });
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
  jobs: JobRef[];
  artifacts: ArtifactRef[];
  installer: InstallerFacts;
  installed: InstalledFacts | null;
  attestation: { id: string; url: string };
  outcomes: Record<Outcome, OutcomeResult>;
  /** `passed` only when the build and every outcome passed. */
  verdict: "passed" | "failed" | "incomplete";
}

const SHA256_HEX = /^[0-9a-f]{64}$/;
const DIGEST = /^(?:sha256:)?[0-9a-f]{64}$/;
const WINDOWS_FEED_HOST = new URL(WINDOWS_BETA_FEED_URL).hostname;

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
  const attemptOf = (job: { attempt: number }) =>
    Number.isSafeInteger(job.attempt) && job.attempt > 0 && job.attempt <= input.run.attempt;
  if (
    !input.jobs.length ||
    input.jobs.some((job) => !Number.isSafeInteger(job.id) || !attemptOf(job))
  )
    problem("has no job IDs");
  if (new Set(input.jobs.map((job) => job.name)).size !== input.jobs.length)
    problem("names one job twice");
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
  for (const each of input.artifacts) {
    const job = input.jobs.find((job) => job.name === each.job);
    if (!job || job.attempt !== each.attempt)
      problem(`names ${each.name} from a job or attempt it does not list`);
  }
  if (
    input.installed &&
    (input.installed.version !== input.candidate ||
      input.installed.engineVersion !== input.candidate ||
      input.installed.track !== "nightly" ||
      input.installed.feedHost !== WINDOWS_FEED_HOST)
  )
    problem("says the installed app is not this Beta version with the same engine");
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
  const built = input.installed !== null && input.jobs.every((job) => job.conclusion === "success");
  const verdict =
    !built || results.includes("failed")
      ? "failed"
      : results.every((result) => result === "passed")
        ? "passed"
        : "incomplete";
  return { format: 1, workflow: WORKFLOW, ...input, verdict };
}

/**
 * The record's artifacts against GitHub's own rows for them: each by its ID, with the same name
 * and digest, uploaded by this run. A rerun's artifact of the same name is another ID.
 */
export function checkArtifacts(
  artifacts: readonly ArtifactRef[],
  rows: ReadonlyArray<{ id: number; name: string; digest: string | null; run: number }>,
  run: number,
): void {
  for (const each of artifacts) {
    const row = rows.find((row) => row.id === each.id);
    const digest = row?.digest?.replace(/^sha256:/, "");
    if (
      !row ||
      row.name !== each.name ||
      row.run !== run ||
      digest !== each.digest.replace(/^sha256:/, "")
    )
      throw new Error(
        `GitHub does not hold ${each.name} as ${each.id} with that digest from this run.`,
      );
  }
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
  if (command === "tag" && args.length === 1) {
    output(lines({ version: tagVersion(args[0]!) }));
    return 0;
  }
  if (command === "commit" && args.length >= 2) {
    const [tag, refPath, ...objectPaths] = args as [string, string, ...string[]];
    const read = (path: string) => JSON.parse(readFileSync(path, "utf8")) as never;
    output(lines({ commit: tagCommit(tag, read(refPath), objectPaths.map(read)) }));
    return 0;
  }
  if (command === "select" && args.length === 4) {
    const [tag, commit, releasePath, folder] = args as [string, string, string, string];
    const files = Object.fromEntries(
      SELECT_FILES.map((name) => [name, readFileSync(join(folder, name))]),
    ) as Record<(typeof SELECT_FILES)[number], Buffer>;
    const release = JSON.parse(readFileSync(releasePath, "utf8")) as ReleaseRow;
    output(lines({ ...selectRelease({ tag, commit, release, files }) }));
    return 0;
  }
  if (command === "apps" && args.length === 3) {
    const [version, ...paths] = args as [string, string, string];
    const [feed, archive] = paths.map((path) => readFileSync(path)) as [Buffer, Buffer];
    output(
      lines({
        apps: engineApps(version, feed, archive),
        ...engineChat(version, feed, archive),
      }),
    );
    return 0;
  }
  if (command === "sender" && args.length === 2) {
    requireSender(args[0]!, readFileSync(args[1]!));
    console.log(`The app's engine falls back to ${PUSH_SENDER_URL} for its notifications.`);
    return 0;
  }
  if (command === "chat" && args.length === 4) {
    const [version, archive, ...given] = args as [string, string, string, string];
    requireChat(version, readFileSync(archive), given);
    return 0;
  }
  if (command === "installer" && args.length === 3) {
    const [dir, version, commit] = args as [string, string, string];
    output(lines({ ...installerFacts(dir, version, commit) }));
    return 0;
  }
  if (command === "record" && args.length === 1) {
    const json = (name: string) => JSON.parse(env[name] || "null") as unknown;
    const run = Number(env.GITHUB_RUN_ID);
    const artifacts = json("ARTIFACTS") as ArtifactRef[];
    checkArtifacts(artifacts, json("ARTIFACT_ROWS") as Parameters<typeof checkArtifacts>[1], run);
    const input = {
      repository: env.GITHUB_REPOSITORY ?? REPOSITORY,
      tag: env.TAG ?? "",
      commit: env.COMMIT ?? "",
      candidate: env.VERSION ?? "",
      predecessor: env.PREDECESSOR || null,
      run: {
        id: run,
        attempt: Number(env.GITHUB_RUN_ATTEMPT),
        url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
      },
      jobs: producingJobs(
        Object.values(JOBS),
        json("JOBS_BY_ATTEMPT") as AttemptJobs,
        json("PRODUCED") as Record<string, number | undefined>,
      ),
      artifacts,
      installer: {
        name: env.INSTALLER_NAME ?? "",
        size: Number(env.INSTALLER_SIZE),
        sha256: env.INSTALLER_SHA256 ?? "",
        sha512: env.INSTALLER_SHA512 ?? "",
      },
      installed: json("INSTALLED") as InstalledFacts | null,
      attestation: { id: env.ATTESTATION_ID ?? "", url: env.ATTESTATION_URL ?? "" },
      outcomes: (json("OUTCOMES") ??
        Object.fromEntries(OUTCOMES.map((name) => [name, "not-run"]))) as ResultRecord["outcomes"],
    };
    // Failed builds can leave no file, and failed installation checks skip attestation.
    // Never pass a partial result through the successful build's validation as a candidate.
    const record = input.jobs.every((job) => job.conclusion === "success")
      ? resultRecord(input)
      : {
          ...input,
          format: 1,
          workflow: WORKFLOW,
          verdict: "failed",
          installer: artifacts.length ? input.installer : null,
          attestation: input.attestation.id ? input.attestation : null,
        };
    writeFileSync(args[0]!, JSON.stringify(record, null, 2) + "\n");
    console.log(`The Windows beta result for ${record.candidate} is ${record.verdict}.`);
    return 0;
  }
  console.error(
    "usage: windows-beta.ts tag <tag>\n" +
      "       windows-beta.ts commit <tag> <ref.json> [<tag object.json>...]\n" +
      "       windows-beta.ts select <tag> <commit> <release.json> <folder>\n" +
      "       windows-beta.ts apps <version> <engine-feed.json> <linux-x64 package>\n" +
      "       windows-beta.ts sender <version> <app.asar>\n" +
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

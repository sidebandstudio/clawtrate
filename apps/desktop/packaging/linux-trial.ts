// The Linux upgrade trial's staging feeds and result record (.github/workflows/linux-beta-trial.yml).
// The trial runs the real installed app, which reads only the Linux Beta feed's compiled address and
// takes only a feed a release key signed. On the trial's discarded runner that address leads to a
// local server, and the feeds it serves there are these: written here from the exact packages,
// signed by the release service with the release key, away from GitHub, and checked again by the
// trial. Each names its packages in a staging folder of its own on the feed's host, a folder the
// live site never serves. A Linux build installs nothing itself, so the trial installs the new
// package with apt, as a person does.
//
//   node apps/desktop/packaging/linux-trial.ts tag <tag>
//   node apps/desktop/packaging/linux-trial.ts feeds <out dir> --candidate <deb> --candidate <deb> --candidate-version <v>
//     --predecessor <deb> --predecessor <deb> --predecessor-version <v> --release-date <ISO time>
//   node apps/desktop/packaging/linux-trial.ts bundle <dir>
//   node apps/desktop/packaging/linux-trial.ts unbundle <out dir>
//   node apps/desktop/packaging/linux-trial.ts check <dir> --candidate <deb> --candidate <deb> --candidate-version <v>
//     --predecessor <deb> --predecessor <deb> --predecessor-version <v> [--key <public key PEM file>]
//   node apps/desktop/packaging/linux-trial.ts build <linux-beta-result.json> <run> <attempt>
//   node apps/desktop/packaging/linux-trial.ts record <out.json>
//
// `tag` checks a predecessor's tag before any request names it. `feeds` writes the two unsigned
// feeds, `<name>.json`. The release service signs each into `<name>.json.sig` with
// `linux-feed.ts sign`. `bundle` prints the two feeds and signatures as one base64 text, the
// trial's `feeds` input; `unbundle` writes them back from the `FEEDS` variable. `check` refuses
// unless each feed is signed by a release key (or the --key given), the app would take it from the
// Linux Beta feed's address, and it names its staging folder, its version and both its packages'
// sizes and SHA-512s. `build` checks the Linux beta build's result record and prints what the trial
// takes from it. `record` writes the trial's result record from the run's environment: each case's
// outcome on each processor from its newest attempt, with the job and artifact that gave it, and a
// verdict that is `passed` only when all of them passed. The site reads the record again before it
// serves that beta (trial-record.ts). Nothing here signs, uploads or publishes.

import { createPublicKey } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isNewer, parseVersion } from "../src/main/update/version.ts";
import { sha512Base64 } from "./feed.ts";
import {
  checkLinuxFeed,
  LINUX_ARCHITECTURES,
  LINUX_BETA_FEED_URL,
  linuxPackageName,
  makeLinuxFeed,
  packageArchitecture,
  type LinuxArchitecture,
} from "./linux-feed.ts";
import { TRIAL_RECORD_FORMAT, TRIALS } from "./trial-record.ts";
import {
  producingJobs,
  type AttemptJobs,
  type JobRef,
  type OutcomeResult,
} from "./windows-beta.ts";

/** The Linux beta build's workflow, whose result record names the packages tried. */
export const BUILD_WORKFLOW = ".github/workflows/linux-beta.yml";
export const TRIAL_WORKFLOW = TRIALS.linux.workflow;
export const TRIAL_RECORD_NAME = TRIALS.linux.record;

/**
 * The trial's cases, each run on a runner of each processor: the predecessor is offered the
 * candidate, and apt installs it with the bots, tasks and messages kept; the predecessor refuses a
 * feed its signature does not cover; the installed candidate is offered the predecessor and offers
 * nothing.
 */
export const LINUX_CASES = ["upgrade", "bad-signature-refused", "older-version-refused"] as const;
export type LinuxCase = (typeof LINUX_CASES)[number];
/** One case on one processor, as the record names its outcome: `upgrade-amd64`. */
export type LinuxRun = `${LinuxCase}-${LinuxArchitecture}`;
export const LINUX_RUNS: readonly LinuxRun[] = LINUX_CASES.flatMap((name) =>
  LINUX_ARCHITECTURES.map((arch) => `${name}-${arch}` as const),
);

/** The job that checks the trial's builds and feeds, and the name of each case's job. */
export const INPUTS_JOB = "Check the trial's builds and feeds";
export const caseJob = (name: LinuxCase, arch: LinuxArchitecture) =>
  `Run the ${name} case (${arch})`;
export const caseArtifact = (name: LinuxCase, arch: LinuxArchitecture, attempt: number) =>
  `linux-trial-${name}-${arch}-${attempt}`;
const splitRun = (run: LinuxRun) => {
  const at = run.lastIndexOf("-");
  return [run.slice(0, at) as LinuxCase, run.slice(at + 1) as LinuxArchitecture] as const;
};

/** The staging folders' parent, on the feed's host: the live site never serves it. */
export const STAGING_FOLDER = new URL("/linux-trial/", LINUX_BETA_FEED_URL).href;

/** The trial's staging feeds, and which build's packages each names. */
export const STAGING_FEEDS = {
  /** The candidate, offered to the predecessor; with a byte its signature does not cover, refused. */
  candidate: "candidate",
  /** The predecessor, offered to the installed candidate: an older genuine build. */
  "older-version": "predecessor",
} as const;
export type StagingFeed = keyof typeof STAGING_FEEDS;
export const STAGING_NAMES = Object.keys(STAGING_FEEDS) as StagingFeed[];

/** A build the trial takes: its two packages, a file for each processor, and its version. */
export interface TrialBuild {
  packages: readonly string[];
  version: string;
}
export interface TrialBuilds {
  candidate: TrialBuild;
  predecessor: TrialBuild;
}

/** A three-number beta's tag, `v<version>`, and its version. */
export function tagVersion(tag: string): string {
  const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
  if (!version || parseVersion(version)?.length !== 3)
    throw new Error(`${tag} is not a three-number beta tag, so the Linux trial does not take it.`);
  return version;
}

/** The address a staging feed names for a package. */
export function stagingAddress(
  name: StagingFeed,
  version: string,
  arch: LinuxArchitecture,
): string {
  return new URL(`${name}/${linuxPackageName(version, arch)}`, STAGING_FOLDER).href;
}

function checkVersions(builds: TrialBuilds): void {
  const candidate = parseVersion(builds.candidate.version);
  const predecessor = parseVersion(builds.predecessor.version);
  if (!candidate || !predecessor || candidate.length !== 3 || predecessor.length !== 3)
    throw new Error("The trial's candidate and predecessor are three-number betas.");
  if (!isNewer(candidate, predecessor))
    throw new Error(
      `The candidate ${builds.candidate.version} is not newer than the predecessor ${builds.predecessor.version}.`,
    );
}

/** A build's package for each processor, by its file name; throws unless there is one of each. */
export function packagesByArch(build: TrialBuild): Record<LinuxArchitecture, string> {
  const found: Partial<Record<LinuxArchitecture, string>> = {};
  for (const path of build.packages) {
    const arch = packageArchitecture(path, build.version);
    if (!arch || found[arch])
      throw new Error(`The packages of ${build.version} must be one of each of amd64 and arm64.`);
    found[arch] = path;
  }
  if (!LINUX_ARCHITECTURES.every((arch) => found[arch]))
    throw new Error(`The packages of ${build.version} must be one of each of amd64 and arm64.`);
  return found as Record<LinuxArchitecture, string>;
}

/** The two unsigned staging feeds' texts, by name. Their bytes are what gets signed. */
export function stagingFeeds(
  builds: TrialBuilds,
  releaseDate: string,
): Record<StagingFeed, string> {
  checkVersions(builds);
  return Object.fromEntries(
    STAGING_NAMES.map((name) => {
      const build = builds[STAGING_FEEDS[name]];
      packagesByArch(build);
      return [
        name,
        makeLinuxFeed({
          packages: build.packages,
          version: build.version,
          releaseDate,
          folder: new URL(`${name}/`, STAGING_FOLDER).href,
        }),
      ];
    }),
  ) as Record<StagingFeed, string>;
}

export type Signed = Record<StagingFeed, { feed: Buffer; signature: Buffer }>;

/** One base64 text holding the two feeds and their signatures, for the trial's input. */
export function bundle(signed: Signed): string {
  const files = Object.fromEntries(
    STAGING_NAMES.map((name) => [
      name,
      {
        feed: signed[name].feed.toString("base64"),
        signature: signed[name].signature.toString("base64"),
      },
    ]),
  );
  return Buffer.from(JSON.stringify({ format: 1, platform: "linux", feeds: files })).toString(
    "base64",
  );
}

/** The feeds and signatures `bundle` holds: exactly the two, each with both files. */
export function unbundle(text: string): Signed {
  let raw: {
    format?: unknown;
    platform?: unknown;
    feeds?: Record<string, { feed?: unknown; signature?: unknown }>;
  };
  try {
    raw = JSON.parse(Buffer.from(text.trim(), "base64").toString("utf8")) as typeof raw;
  } catch {
    throw new Error("The trial's feeds are not a bundle this tool wrote.");
  }
  const names = Object.keys(raw?.feeds ?? {}).sort();
  if (raw?.format !== 1 || raw.platform !== "linux")
    throw new Error("The trial's feeds are not a Linux bundle this tool wrote.");
  if (names.join() !== [...STAGING_NAMES].sort().join())
    throw new Error(`The trial's feeds must be exactly ${STAGING_NAMES.join(", ")}.`);
  return Object.fromEntries(
    STAGING_NAMES.map((name) => {
      const { feed, signature } = raw.feeds![name]!;
      if (typeof feed !== "string" || typeof signature !== "string")
        throw new Error(`The trial's ${name} feed has no feed or no signature.`);
      return [
        name,
        { feed: Buffer.from(feed, "base64"), signature: Buffer.from(signature, "base64") },
      ];
    }),
  ) as Signed;
}

/**
 * Checks each signed staging feed as the app reads it from the Linux Beta feed's address, signed by
 * `keys` (the release keys by default), naming its own staging folder, its build's version and
 * both its packages' sizes and SHA-512s. Throws naming the first that is not so.
 */
export function checkStagingFeeds(
  signed: Signed,
  builds: TrialBuilds,
  keys?: readonly string[],
): void {
  checkVersions(builds);
  for (const name of STAGING_NAMES) {
    const build = builds[STAGING_FEEDS[name]];
    try {
      const packages = packagesByArch(build);
      checkLinuxFeed({
        ...signed[name],
        ...(keys && { keys }),
        feedUrl: LINUX_BETA_FEED_URL,
        version: build.version,
        packages: Object.fromEntries(
          LINUX_ARCHITECTURES.map((arch) => [
            arch,
            { size: statSync(packages[arch]).size, sha512: sha512Base64(packages[arch]) },
          ]),
        ),
        urls: Object.fromEntries(
          LINUX_ARCHITECTURES.map((arch) => [arch, stagingAddress(name, build.version, arch)]),
        ) as Record<LinuxArchitecture, string>,
      });
    } catch (error) {
      throw new Error(`The ${name} staging feed: ${(error as Error).message}`, { cause: error });
    }
  }
}

/** A package as the Linux beta build's record names it. */
export interface PackageFacts {
  arch: LinuxArchitecture;
  name: string;
  size: number;
  sha256: string;
  sha512: string;
}

/** What the trial reads of the Linux beta build's result record (linux-beta.yml). */
export interface BuildRecord {
  format: number;
  workflow: string;
  tag: string;
  commit: string;
  candidate: string;
  run: { id: number; attempt: number };
  artifacts: ReadonlyArray<{ name: string; id: number; digest: string }>;
  packages: readonly PackageFacts[] | null;
  verdict: string;
}

/** What the trial takes from the build run's record: that build alone, built and checked. */
export interface Candidate {
  tag: string;
  version: string;
  commit: string;
  packages: PackageFacts[];
  artifact: { name: string; id: number; digest: string };
  build: { run: number; attempt: number };
}

const SHA256_HEX = /^[0-9a-f]{64}$/;
const SHA512_BASE64 = /^[A-Za-z0-9+/]{86}==$/;

/**
 * The candidate, from the Linux beta build's result record for `run` and `attempt`: the build, both
 * installed apps' checks and the attestation all passed, and it names one package for each
 * processor, as the Linux packaging names them.
 */
export function candidateFrom(record: BuildRecord, run: number, attempt: number): Candidate {
  const refuse = (why: string): never => {
    throw new Error(`The build's record ${why}, so the trial does not take it.`);
  };
  if (record.format !== 1 || record.workflow !== BUILD_WORKFLOW)
    refuse("is not a Linux beta build's");
  if (record.run?.id !== run || record.run.attempt !== attempt)
    refuse(`is not run ${run}'s attempt ${attempt}`);
  if (record.verdict !== "passed") refuse(`says ${record.verdict}, not passed`);
  if (tagVersion(record.tag) !== record.candidate) refuse("names another version than its tag");
  const artifact = record.artifacts?.[0];
  if (!artifact || record.artifacts.length !== 1 || !artifact.name.startsWith("linux-packages-"))
    refuse("does not name its one packages artifact");
  const packages = record.packages ?? [];
  if (
    packages.length !== LINUX_ARCHITECTURES.length ||
    LINUX_ARCHITECTURES.some(
      (arch, at) =>
        packages[at]?.arch !== arch ||
        packages[at].name !== linuxPackageName(record.candidate, arch) ||
        !Number.isSafeInteger(packages[at].size) ||
        packages[at].size <= 0 ||
        !SHA256_HEX.test(packages[at].sha256) ||
        !SHA512_BASE64.test(packages[at].sha512),
    )
  )
    refuse("does not name one package for each of amd64 and arm64");
  return {
    tag: record.tag,
    version: record.candidate,
    commit: record.commit,
    packages: packages.map(({ arch, name, size, sha256, sha512 }) => ({
      arch,
      name,
      size,
      sha256,
      sha512,
    })),
    artifact: { name: artifact!.name, id: artifact!.id, digest: artifact!.digest },
    build: { run, attempt },
  };
}

/** One case's result on one processor, as its job left it in its artifact. */
export interface CaseResult {
  case: LinuxRun;
  outcome: OutcomeResult;
  job: JobRef | null;
  artifact: { name: string; id: number; digest: string } | null;
}

/**
 * Each case's outcome on each processor from the newest attempt that ran it: the artifact by its
 * ID, the case it says it is, and the job of that attempt that ran it, whose conclusion must agree.
 * A case with no artifact did not run. `read` gives an artifact's case file by its ID.
 */
export function caseResults(
  attempts: AttemptJobs,
  rows: ReadonlyArray<{ id: number; name: string; digest: string | null; run: number }>,
  run: number,
  attempt: number,
  read: (id: number) => { case?: unknown; arch?: unknown; outcome?: unknown },
): CaseResult[] {
  return LINUX_RUNS.map((each) => {
    const [name, arch] = splitRun(each);
    const jobName = caseJob(name, arch);
    for (let at = attempt; at >= 1; at -= 1) {
      const row = rows.find((one) => one.name === caseArtifact(name, arch, at) && one.run === run);
      if (!row) {
        // A rerun may fail before the upload. Only a case left untouched keeps its old result.
        if (!attempts[at]?.some((job) => job.name === jobName)) continue;
        const job = producingJobs([jobName], attempts, { [jobName]: at })[0]!;
        return { case: each, outcome: "not-run", job, artifact: null };
      }
      const said = read(row.id);
      const outcome = said.outcome === "passed" ? "passed" : "failed";
      if (said.case !== name || said.arch !== arch)
        throw new Error(`${row.name} holds another case's result.`);
      const job = producingJobs([jobName], attempts, { [jobName]: at })[0]!;
      if ((job.conclusion === "success") !== (outcome === "passed"))
        throw new Error(
          `${row.name} says ${String(said.outcome)}, but its job ended ${job.conclusion}.`,
        );
      return {
        case: each,
        outcome,
        job,
        artifact: { name: row.name, id: row.id, digest: row.digest ?? "" },
      };
    }
    return { case: each, outcome: "not-run", job: null, artifact: null };
  });
}

export interface TrialRecord {
  format: typeof TRIAL_RECORD_FORMAT;
  workflow: typeof TRIAL_WORKFLOW;
  platform: "linux";
  repository: string;
  run: { id: number; attempt: number; url: string };
  candidate: Candidate;
  predecessor: {
    tag: string;
    version: string;
    source: string;
    packages: Array<{ arch: LinuxArchitecture; name: string; size: number; sha256: string }>;
  };
  feeds: Record<StagingFeed, string>;
  inputs: JobRef;
  cases: CaseResult[];
  outcomes: Record<LinuxRun, OutcomeResult>;
  /** `passed` only when the builds and feeds checked out and every case passed on each processor. */
  verdict: "passed" | "failed";
}

export function trialRecord(
  input: Omit<TrialRecord, "format" | "workflow" | "platform" | "outcomes" | "verdict">,
): TrialRecord {
  if (!isNewer(parseVersion(input.candidate.version)!, parseVersion(input.predecessor.version)!))
    throw new Error("The trial record's candidate is not newer than its predecessor.");
  const outcomes = Object.fromEntries(
    input.cases.map((each) => [each.case, each.outcome]),
  ) as Record<LinuxRun, OutcomeResult>;
  const passed =
    input.inputs.conclusion === "success" &&
    LINUX_RUNS.every((each) => outcomes[each] === "passed");
  return {
    format: TRIAL_RECORD_FORMAT,
    workflow: TRIAL_WORKFLOW,
    platform: "linux",
    ...input,
    outcomes,
    verdict: passed ? "passed" : "failed",
  };
}

export function main(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  print: (text: string) => void,
): number {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      candidate: { type: "string", multiple: true },
      "candidate-version": { type: "string" },
      predecessor: { type: "string", multiple: true },
      "predecessor-version": { type: "string" },
      "release-date": { type: "string" },
      key: { type: "string" },
    },
  });
  const builds = (): TrialBuilds => {
    const { candidate, predecessor } = values;
    const candidateVersion = values["candidate-version"];
    const predecessorVersion = values["predecessor-version"];
    if (!candidate?.length || !candidateVersion || !predecessor?.length || !predecessorVersion)
      throw new Error(
        "--candidate, --candidate-version, --predecessor and --predecessor-version are required.",
      );
    return {
      candidate: { packages: candidate, version: candidateVersion },
      predecessor: { packages: predecessor, version: predecessorVersion },
    };
  };
  const dir = positionals[0];
  const read = (): Signed =>
    Object.fromEntries(
      STAGING_NAMES.map((name) => [
        name,
        {
          feed: readFileSync(join(dir!, `${name}.json`)),
          signature: readFileSync(join(dir!, `${name}.json.sig`)),
        },
      ]),
    ) as Signed;
  if (command === "tag" && positionals.length === 1) {
    print(`version=${tagVersion(positionals[0]!)}\n`);
    return 0;
  }
  if (command === "feeds" && dir && positionals.length === 1 && values["release-date"]) {
    const feeds = stagingFeeds(builds(), values["release-date"]);
    mkdirSync(dir, { recursive: true });
    for (const name of STAGING_NAMES) writeFileSync(join(dir, `${name}.json`), feeds[name]);
    print(`Wrote ${STAGING_NAMES.map((name) => `${name}.json`).join(", ")} to sign.\n`);
    return 0;
  }
  if (command === "bundle" && dir && positionals.length === 1) {
    print(bundle(read()) + "\n");
    return 0;
  }
  if (command === "unbundle" && dir && positionals.length === 1) {
    const signed = unbundle(env.FEEDS ?? "");
    mkdirSync(dir, { recursive: true });
    for (const name of STAGING_NAMES) {
      writeFileSync(join(dir, `${name}.json`), signed[name].feed);
      writeFileSync(join(dir, `${name}.json.sig`), signed[name].signature);
    }
    return 0;
  }
  if (command === "build" && positionals.length === 3) {
    const [path, run, attempt] = positionals as [string, string, string];
    const candidate = candidateFrom(
      JSON.parse(readFileSync(path, "utf8")) as BuildRecord,
      Number(run),
      Number(attempt),
    );
    const text = `candidate=${JSON.stringify(candidate)}\nversion=${candidate.version}\nartifact-id=${candidate.artifact.id}\n`;
    print(text);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, text);
    return 0;
  }
  if (command === "record" && dir && positionals.length === 1) {
    const json = (name: string) => JSON.parse(env[name] || "null") as unknown;
    const run = Number(env.GITHUB_RUN_ID);
    const attempt = Number(env.GITHUB_RUN_ATTEMPT);
    const attempts = json("JOBS_BY_ATTEMPT") as AttemptJobs;
    const cases = caseResults(
      attempts,
      json("ARTIFACT_ROWS") as Parameters<typeof caseResults>[1],
      run,
      attempt,
      (id) =>
        JSON.parse(
          readFileSync(join(env.CASES_DIR ?? ".", String(id), "result.json"), "utf8"),
        ) as never,
    );
    const record = trialRecord({
      repository: env.GITHUB_REPOSITORY ?? "",
      run: {
        id: run,
        attempt,
        url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${run}`,
      },
      candidate: json("CANDIDATE") as Candidate,
      predecessor: json("PREDECESSOR") as TrialRecord["predecessor"],
      feeds: json("FEED_DIGESTS") as TrialRecord["feeds"],
      inputs: producingJobs([INPUTS_JOB], attempts, {
        [INPUTS_JOB]: Number(env.INPUTS_ATTEMPT) || undefined,
      })[0]!,
      cases,
    });
    writeFileSync(dir, JSON.stringify(record, null, 2) + "\n");
    print(
      `The Linux upgrade trial of ${record.candidate.version} from ${record.predecessor.version} ${record.verdict}.\n`,
    );
    return record.verdict === "passed" ? 0 : 1;
  }
  if (command === "check" && dir && positionals.length === 1) {
    const keys = values.key
      ? [
          createPublicKey(readFileSync(values.key, "utf8"))
            .export({ type: "spki", format: "pem" })
            .toString(),
        ]
      : undefined;
    checkStagingFeeds(read(), builds(), keys);
    print(`The ${STAGING_NAMES.join(" and ")} staging feeds are signed and name their packages.\n`);
    return 0;
  }
  console.error(
    "usage: linux-trial.ts tag <tag>\n" +
      "       linux-trial.ts feeds <out dir> --candidate <deb> --candidate <deb> --candidate-version <v> --predecessor <deb> --predecessor <deb> --predecessor-version <v> --release-date <ISO>\n" +
      "       linux-trial.ts bundle <dir>\n" +
      "       linux-trial.ts unbundle <out dir>   (reads FEEDS)\n" +
      "       linux-trial.ts check <dir> --candidate <deb> --candidate <deb> --candidate-version <v> --predecessor <deb> --predecessor <deb> --predecessor-version <v> [--key <public key PEM>]\n" +
      "       linux-trial.ts build <linux-beta-result.json> <run> <attempt>\n" +
      "       linux-trial.ts record <out.json>",
  );
  return 2;
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2), process.env, (text) =>
      process.stdout.write(text),
    );
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

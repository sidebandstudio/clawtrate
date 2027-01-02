// The Windows upgrade trial's staging feeds (.github/workflows/windows-beta-trial.yml). The trial
// runs the real installed app, which reads only the Windows Beta feed's compiled address and takes
// only a feed a release key signed. On the trial's disposable runner that address leads to a local
// server, and the feeds it serves there are these: written here from the exact installers, signed
// by the release service with the release key, away from GitHub, and checked again by the trial.
// Each names its installer in a staging folder of its own on the feed's host, a folder the live
// site never serves.
//
//   node apps/desktop/packaging/windows-trial.ts feeds <out dir> --candidate <exe> --candidate-version <v>
//     --predecessor <exe> --predecessor-version <v> --release-date <ISO time>
//   node apps/desktop/packaging/windows-trial.ts bundle <dir>
//   node apps/desktop/packaging/windows-trial.ts unbundle <out dir>
//   node apps/desktop/packaging/windows-trial.ts check <dir> --candidate <exe> --candidate-version <v>
//     --predecessor <exe> --predecessor-version <v> [--key <public key PEM file>]
//   node apps/desktop/packaging/windows-trial.ts build <windows-beta-result.json> <run> <attempt>
//   node apps/desktop/packaging/windows-trial.ts record <out.json>
//
// `feeds` writes the three unsigned feeds, `<name>.json`. The release service signs each into
// `<name>.json.sig` with `windows-feed.ts sign`. `bundle` prints the three feeds and signatures as
// one base64 text, the trial's `feeds` input; `unbundle` writes them back from the `FEEDS`
// variable. `check` refuses unless each feed is signed by a release key (or the --key given), the
// app would take it from the Windows Beta feed's address, and it names its staging folder, its
// version and its installer's size and SHA-512. `build` checks the build run's result record and
// prints what the trial takes from it. `record` writes the trial's result record from the run's
// environment: each case's outcome from its newest attempt, with the job and artifact that gave
// it, a verdict that is `passed` only when all five passed, and whether the trial proved the one
// feed file the site serves. The site reads the record again before it serves that beta
// (trial-record.ts). Nothing here signs, uploads or publishes.

import { createPublicKey } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isNewer, parseVersion } from "../src/main/update/version.ts";
import { artifactName, sha512Base64 } from "./feed.ts";
import { TRIAL_RECORD_FORMAT, TRIAL_WORKFLOW } from "./trial-record.ts";
import { checkWindowsFeed, makeWindowsFeed, WINDOWS_BETA_FEED_URL } from "./windows-feed.ts";
import {
  OUTCOMES,
  producingJobs,
  tagVersion,
  WORKFLOW as BUILD_WORKFLOW,
  type AttemptJobs,
  type InstallerFacts,
  type JobRef,
  type Outcome,
  type OutcomeResult,
  type ResultRecord,
} from "./windows-beta.ts";

/** The job that checks the trial's builds and feeds, and the name of each case's job. */
export const INPUTS_JOB = "Check the trial's builds and feeds";
export const caseJob = (name: Outcome) => `Run the ${name} case`;
export const caseArtifact = (name: Outcome, attempt: number) => `windows-trial-${name}-${attempt}`;

/** The staging folders' parent, on the feed's host: the live site never serves it. */
export const STAGING_FOLDER = new URL("/windows-trial/", WINDOWS_BETA_FEED_URL).href;

/** The trial's staging feeds, and which installer each names. */
export const STAGING_FEEDS = {
  /** The candidate, offered to the predecessor in the idle and busy upgrades. */
  candidate: "candidate",
  /** The candidate's size and SHA-512 again, where the trial serves other bytes of that size. */
  "changed-installer": "candidate",
  /** The predecessor, offered to the installed candidate: an older genuine build. */
  "older-version": "predecessor",
} as const;
export type StagingFeed = keyof typeof STAGING_FEEDS;
export const STAGING_NAMES = Object.keys(STAGING_FEEDS) as StagingFeed[];

export interface TrialBuilds {
  candidate: { installer: string; version: string };
  predecessor: { installer: string; version: string };
}

/** The address a staging feed names for its installer. */
export function stagingAddress(name: StagingFeed, version: string): string {
  return new URL(`${name}/${artifactName(version, "win-x64")}`, STAGING_FOLDER).href;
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

/** The three unsigned staging feeds' texts, by name. Their bytes are what gets signed. */
export function stagingFeeds(
  builds: TrialBuilds,
  releaseDate: string,
): Record<StagingFeed, string> {
  checkVersions(builds);
  return Object.fromEntries(
    STAGING_NAMES.map((name) => {
      const build = builds[STAGING_FEEDS[name]];
      return [
        name,
        makeWindowsFeed({
          installer: build.installer,
          version: build.version,
          releaseDate,
          folder: new URL(`${name}/`, STAGING_FOLDER).href,
        }),
      ];
    }),
  ) as Record<StagingFeed, string>;
}

export type Signed = Record<StagingFeed, { feed: Buffer; signature: Buffer }>;

/** One base64 text holding the three feeds and their signatures, for the trial's input. */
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
  return Buffer.from(JSON.stringify({ format: 1, feeds: files })).toString("base64");
}

/** The feeds and signatures `bundle` holds: exactly the three, each with both files. */
export function unbundle(text: string): Signed {
  let raw: { format?: unknown; feeds?: Record<string, { feed?: unknown; signature?: unknown }> };
  try {
    raw = JSON.parse(Buffer.from(text.trim(), "base64").toString("utf8")) as typeof raw;
  } catch {
    throw new Error("The trial's feeds are not a bundle this tool wrote.");
  }
  const names = Object.keys(raw.feeds ?? {}).sort();
  if (raw.format !== 1 || names.join() !== [...STAGING_NAMES].sort().join())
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
 * Checks each signed staging feed as the app reads it from the Windows Beta feed's address, signed
 * by `keys` (the release keys by default), naming its own staging folder, its build's version and
 * that installer's size and SHA-512. Throws naming the first that is not so.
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
      checkWindowsFeed({
        ...signed[name],
        ...(keys && { keys }),
        feedUrl: WINDOWS_BETA_FEED_URL,
        version: build.version,
        installer: { size: statSync(build.installer).size, sha512: sha512Base64(build.installer) },
        url: stagingAddress(name, build.version),
      });
    } catch (error) {
      throw new Error(`The ${name} staging feed: ${(error as Error).message}`, { cause: error });
    }
  }
}

/** What the trial takes from the build run's record: that build alone, built and checked. */
export interface Candidate {
  tag: string;
  version: string;
  commit: string;
  installer: InstallerFacts;
  artifact: { name: string; id: number; digest: string };
  build: { run: number; attempt: number };
}

/**
 * The candidate, from the Windows beta build's result record for `run` and `attempt`: the build,
 * the installed app's check and the attestation all succeeded, and nothing in it is a trial's.
 */
export function candidateFrom(record: ResultRecord, run: number, attempt: number): Candidate {
  const refuse = (why: string): never => {
    throw new Error(`The build's record ${why}, so the trial does not take it.`);
  };
  if (record.format !== 1 || record.workflow !== BUILD_WORKFLOW)
    refuse("is not a Windows beta build's");
  if (record.run.id !== run || record.run.attempt !== attempt)
    refuse(`is not run ${run}'s attempt ${attempt}`);
  if (record.verdict !== "incomplete" || !record.installed)
    refuse(`says ${record.verdict}, not a build whose installed app checked out`);
  if (tagVersion(record.tag) !== record.candidate) refuse("names another version than its tag");
  const artifact = record.artifacts.find((each) => each.name.startsWith("windows-installer-"));
  if (!artifact || record.artifacts.length !== 1)
    refuse("does not name its one installer artifact");
  return {
    tag: record.tag,
    version: record.candidate,
    commit: record.commit,
    installer: record.installer,
    artifact: { name: artifact!.name, id: artifact!.id, digest: artifact!.digest },
    build: { run, attempt },
  };
}

/**
 * The cases whose server has the one file, `feed.signed`, as the site does. The first three show that
 * the predecessor reads it, the last that the candidate does. `busy-upgrade` goes without it
 * (e2e-packaged/windows-beta/staging.ts, `TWO_FILES_CASE`).
 */
export const ONE_FILE_CASES = [
  "idle-upgrade",
  "changed-installer-refused",
  "bad-signature-refused",
  "older-version-refused",
] as const satisfies readonly Outcome[];

/** One case's result as its job left it in its artifact. */
export interface CaseResult {
  case: Outcome;
  outcome: OutcomeResult;
  job: JobRef | null;
  artifact: { name: string; id: number; digest: string } | null;
  /** The version whose app read the feed, and whether it read the one file; null when it said neither. */
  feedRead: { version: string | null; provesOneFile: boolean } | null;
}

/** What a case's file says its app read of the feed. A file from before `feedRead` says nothing. */
function feedReadOf(said: unknown): CaseResult["feedRead"] {
  if (typeof said !== "object" || said === null) return null;
  const { version, provesOneFile } = said as { version?: unknown; provesOneFile?: unknown };
  return {
    version: typeof version === "string" ? version : null,
    provesOneFile: provesOneFile === true,
  };
}

/**
 * Each case's outcome from the newest attempt that ran it: the artifact by its ID,
 * the case it says it is, and the job of that attempt that ran it, whose conclusion must agree.
 * A case with no artifact did not run. `read` gives an artifact's case file by its ID.
 */
export function caseResults(
  attempts: AttemptJobs,
  rows: ReadonlyArray<{ id: number; name: string; digest: string | null; run: number }>,
  run: number,
  attempt: number,
  read: (id: number) => { case?: unknown; outcome?: unknown; feedRead?: unknown },
): CaseResult[] {
  return OUTCOMES.map((name) => {
    for (let at = attempt; at >= 1; at -= 1) {
      const row = rows.find((each) => each.name === caseArtifact(name, at) && each.run === run);
      if (!row) {
        // A rerun may fail before the upload. Only a case left untouched keeps its old result.
        if (!attempts[at]?.some((job) => job.name === caseJob(name))) continue;
        const job = producingJobs([caseJob(name)], attempts, { [caseJob(name)]: at })[0]!;
        return { case: name, outcome: "not-run", job, artifact: null, feedRead: null };
      }
      const said = read(row.id);
      const outcome = said.outcome === "passed" ? "passed" : "failed";
      if (said.case !== name) throw new Error(`${row.name} holds another case's result.`);
      const job = producingJobs([caseJob(name)], attempts, { [caseJob(name)]: at })[0]!;
      if ((job.conclusion === "success") !== (outcome === "passed"))
        throw new Error(
          `${row.name} says ${String(said.outcome)}, but its job ended ${job.conclusion}.`,
        );
      return {
        case: name,
        outcome,
        job,
        artifact: { name: row.name, id: row.id, digest: row.digest ?? "" },
        feedRead: feedReadOf(said.feedRead),
      };
    }
    return { case: name, outcome: "not-run", job: null, artifact: null, feedRead: null };
  });
}

export interface TrialRecord {
  format: typeof TRIAL_RECORD_FORMAT;
  workflow: typeof TRIAL_WORKFLOW;
  /** The platform tried. A record written before this field names none (trial-record.ts). */
  platform: "windows";
  repository: string;
  run: { id: number; attempt: number; url: string };
  candidate: Candidate;
  predecessor: {
    tag: string;
    version: string;
    source: string;
    installer: { name: string; size: number; sha256: string };
  };
  feeds: Record<StagingFeed, string>;
  inputs: JobRef;
  cases: CaseResult[];
  outcomes: Record<Outcome, OutcomeResult>;
  /** `passed` only when the builds and feeds checked out and all five cases passed. */
  verdict: "passed" | "failed";
  /**
   * Whether the trial proved the one feed file: each of `ONE_FILE_CASES` passed with an app that read
   * it. The verdict doesn't ask: a trial from an older build can pass without.
   */
  oneFeedFile: {
    proven: boolean;
    cases: Record<(typeof ONE_FILE_CASES)[number], { version: string | null; proven: boolean }>;
  };
}

export function trialRecord(
  input: Omit<
    TrialRecord,
    "format" | "workflow" | "platform" | "outcomes" | "verdict" | "oneFeedFile"
  >,
): TrialRecord {
  if (!isNewer(parseVersion(input.candidate.version)!, parseVersion(input.predecessor.version)!))
    throw new Error("The trial record's candidate is not newer than its predecessor.");
  const outcomes = Object.fromEntries(
    input.cases.map((each) => [each.case, each.outcome]),
  ) as Record<Outcome, OutcomeResult>;
  const passed =
    input.inputs.conclusion === "success" && OUTCOMES.every((name) => outcomes[name] === "passed");
  const proofs = ONE_FILE_CASES.map((name) => {
    const each = input.cases.find((result) => result.case === name);
    return [
      name,
      {
        version: each?.feedRead?.version ?? null,
        proven: each?.outcome === "passed" && each.feedRead?.provesOneFile === true,
      },
    ] as const;
  });
  return {
    format: TRIAL_RECORD_FORMAT,
    workflow: TRIAL_WORKFLOW,
    platform: "windows",
    ...input,
    outcomes,
    verdict: passed ? "passed" : "failed",
    oneFeedFile: {
      proven: proofs.every(([, proof]) => proof.proven),
      cases: Object.fromEntries(proofs) as TrialRecord["oneFeedFile"]["cases"],
    },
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
      candidate: { type: "string" },
      "candidate-version": { type: "string" },
      predecessor: { type: "string" },
      "predecessor-version": { type: "string" },
      "release-date": { type: "string" },
      key: { type: "string" },
    },
  });
  const builds = (): TrialBuilds => {
    const { candidate, predecessor } = values;
    const candidateVersion = values["candidate-version"];
    const predecessorVersion = values["predecessor-version"];
    if (!candidate || !candidateVersion || !predecessor || !predecessorVersion)
      throw new Error(
        "--candidate, --candidate-version, --predecessor and --predecessor-version are required.",
      );
    return {
      candidate: { installer: candidate, version: candidateVersion },
      predecessor: { installer: predecessor, version: predecessorVersion },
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
      JSON.parse(readFileSync(path, "utf8")) as ResultRecord,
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
      `The Windows upgrade trial of ${record.candidate.version} from ${record.predecessor.version} ${record.verdict}. ` +
        (record.oneFeedFile.proven
          ? "It proved the one feed file.\n"
          : "It did not prove the one feed file, so the site would pass this beta over.\n"),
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
    print(`The ${STAGING_NAMES.join(", ")} staging feeds are signed and name their installers.\n`);
    return 0;
  }
  console.error(
    "usage: windows-trial.ts feeds <out dir> --candidate <exe> --candidate-version <v> --predecessor <exe> --predecessor-version <v> --release-date <ISO>\n" +
      "       windows-trial.ts bundle <dir>\n" +
      "       windows-trial.ts unbundle <out dir>   (reads FEEDS)\n" +
      "       windows-trial.ts check <dir> --candidate <exe> --candidate-version <v> --predecessor <exe> --predecessor-version <v> [--key <public key PEM>]\n" +
      "       windows-trial.ts build <windows-beta-result.json> <run> <attempt>\n" +
      "       windows-trial.ts record <out.json>",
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

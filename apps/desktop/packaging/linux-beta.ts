// The Linux beta workflow's checks (.github/workflows/linux-beta.yml): which published beta it
// builds, what the built packages are, and the one result record a run leaves. It publishes
// nothing; docs/development/releases.md, "The Linux beta build", has the flow.
//
//   node apps/desktop/packaging/linux-beta.ts tag <tag>
//   node apps/desktop/packaging/linux-beta.ts commit <tag> <ref.json> [<tag object.json>...]
//   node apps/desktop/packaging/linux-beta.ts select <tag> <commit> <release.json> <folder> <package.json>
//   node apps/desktop/packaging/linux-beta.ts packages <output folder> <version>
//   node apps/desktop/packaging/linux-beta.ts record <out.json>
//
// `tag`, `commit` and `select` check a published beta as the Windows beta build does
// (windows-beta.ts). `select` also takes apps/desktop/package.json as the tag's commit has it, and
// refuses a commit with no `package:linux` script: a beta made before the Linux packaging has
// nothing to build its packages with. `packages` checks the .debs the build left in <output
// folder>: one for amd64 and one for arm64, each the `clawtrate` package at <version> named
// `clawtrate_<version>_<arch>.deb`, with the Linux Beta feed's address in its app archive and an
// engine that notifies an iPhone through the release's address, as windows-beta.ts `sender` reads it. It reads each with `dpkg-deb` and prints their
// architectures, names, sizes and digests as one line of JSON. `record` writes the result record
// from the run's environment, naming each result by the job and attempt that produced it, so a
// rerun of some jobs still names the ones it kept.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseVersion } from "../src/main/update/version.ts";
import { BETA_FOLDER, REPOSITORY } from "./beta-files.ts";
import {
  checkArtifacts,
  producingJobs,
  requireSender,
  SELECT_FILES,
  selectRelease,
  tagCommit,
  tagVersion,
  type ArtifactRef,
  type AttemptJobs,
  type JobRef,
  type ReleaseRow,
  type Selected,
} from "./windows-beta.ts";

export const WORKFLOW = ".github/workflows/linux-beta.yml";
/** Where a Linux beta reads its feed: the one feed its build is given. */
export const LINUX_BETA_FEED_URL = `https://clawtrate.dev/${BETA_FOLDER}/linux/feed.json`;
/** The script a commit packages the Linux app with, in apps/desktop/package.json. */
export const PACKAGING_SCRIPT = "package:linux";
/** The Debian package a beta installs as. */
export const PACKAGE = "clawtrate";
/** The architectures a Linux beta is built for, in the order the record gives them. */
export const ARCHITECTURES = ["amd64", "arm64"] as const;
export type Architecture = (typeof ARCHITECTURES)[number];
/** The app's archive in a package: it carries the main bundle, and the feed compiled into it. */
export const APP_ARCHIVE = "opt/Clawtrate/resources/app.asar";

const COMMIT = /^[0-9a-f]{40}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const SHA512_BASE64 = /^[A-Za-z0-9+/]{86}==$/;
const DIGEST = /^(?:sha256:)?[0-9a-f]{64}$/;
const LINUX_FEED_HOST = new URL(LINUX_BETA_FEED_URL).hostname;

/** A refusal's words: what is wrong with the beta, and that no Linux beta is built from it. */
const refused = (tag: string, why: string) => `${tag} ${why}, so no Linux beta is built from it.`;

/**
 * Refuses a commit whose apps/desktop/package.json, `manifest`, has no `package:linux` script:
 * a beta made before the Linux packaging has nothing to build its packages with.
 */
export function requireLinuxPackaging(tag: string, manifest: string): void {
  let scripts: unknown;
  try {
    scripts = (JSON.parse(manifest) as { scripts?: unknown } | null)?.scripts;
  } catch {
    throw new Error(refused(tag, "has an apps/desktop/package.json that is not JSON"));
  }
  const script =
    typeof scripts === "object" && scripts !== null && Object.hasOwn(scripts, PACKAGING_SCRIPT)
      ? (scripts as Record<string, unknown>)[PACKAGING_SCRIPT]
      : undefined;
  if (typeof script !== "string" || !script.trim())
    throw new Error(
      `${refused(tag, `was made from a commit with no ${PACKAGING_SCRIPT} script in apps/desktop/package.json`)} ` +
        "Choose a beta made from a commit that has one.",
    );
}

/**
 * The build's inputs, once the tag is a published three-number beta with its Mac files, as the
 * Windows beta build takes it, and its commit has the Linux packaging.
 */
export function selectLinuxRelease(
  options: Omit<Parameters<typeof selectRelease>[0], "system"> & { manifest: string },
): Selected {
  const { manifest, ...release } = options;
  const selected = selectRelease({ ...release, system: "Linux" });
  requireLinuxPackaging(options.tag, manifest);
  return selected;
}

/** What `packages` takes from a .deb: its control fields, and its app archive if it has one. */
export interface DebContents {
  fields: Readonly<Record<string, string>>;
  archive: Buffer | null;
}

/** The control fields `packages` checks. */
const FIELDS = ["Package", "Version", "Architecture"] as const;

/** `dpkg-deb --field`'s answer for several fields, one `Name: value` line each. */
export function parseFields(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = /^([A-Za-z0-9][A-Za-z0-9-]*):[ \t]*(.*?)[ \t]*$/.exec(line);
    if (match) fields[match[1]!] = match[2]!;
  }
  return fields;
}

/** A .deb as `dpkg-deb` reads it: its control fields, and the app archive among its files. */
export function readDeb(path: string): DebContents {
  const fields = parseFields(
    execFileSync("dpkg-deb", ["--field", path, ...FIELDS], { encoding: "utf8" }),
  );
  const dir = mkdtempSync(join(tmpdir(), "clawtrate-linux-beta-"));
  try {
    execFileSync("dpkg-deb", ["--extract", path, dir]);
    const archive = join(dir, APP_ARCHIVE);
    const file = lstatSync(archive, { throwIfNoEntry: false })?.isFile();
    return { fields, archive: file ? readFileSync(archive) : null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A built package: its architecture, file name, size and digests. */
export interface PackageFacts {
  arch: Architecture;
  name: string;
  size: number;
  sha256: string;
  /** Base64, as the update feeds give a file's SHA-512. */
  sha512: string;
}

/**
 * The one name a package of `version` for `arch` may have, `clawtrate_<version>_<arch>.deb`: the
 * name the packaging gives it (deb-check.ts) and the Linux beta's trial takes.
 */
export const packageName = (version: string, arch: string) => `${PACKAGE}_${version}_${arch}.deb`;

/**
 * The packages the build left in `dir`, checked: exactly one .deb for each architecture, by the
 * one name it may have, each the `clawtrate` package at `version`, whose app archive holds the
 * Linux Beta feed's address and an engine that falls back to the release's notification address.
 * A build given any other feed compiles another address in its place.
 */
export function packageFacts(dir: string, version: string, read = readDeb): PackageFacts[] {
  const refuse: (why: string) => never = (why) => {
    throw new Error(`The build's packages ${why}.`);
  };
  if (parseVersion(version)?.length !== 3)
    refuse(`can't be checked against ${version}, which is not a three-number beta`);
  const found = new Map<Architecture, PackageFacts>();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.name.endsWith(".deb")) continue;
    const { name } = entry;
    if (!entry.isFile()) refuse(`include ${name}, which is not a file`);
    const arch = ARCHITECTURES.find((each) => name === packageName(version, each));
    if (!arch)
      refuse(`include ${name}, which is not named ${packageName(version, "<architecture>")}`);
    const path = join(dir, name);
    const { fields, archive } = read(path);
    if (fields.Package !== PACKAGE)
      refuse(`include ${name}, which is ${fields.Package ?? "no package"}, not ${PACKAGE}`);
    if (fields.Version !== version)
      refuse(`include ${name}, at version ${fields.Version ?? "none"}, not ${version}`);
    if (fields.Architecture !== arch)
      refuse(`include ${name}, for ${fields.Architecture ?? "no architecture"}`);
    if (!archive) refuse(`include ${name}, which has no /${APP_ARCHIVE}`);
    if (!archive.includes(LINUX_BETA_FEED_URL))
      refuse(`include ${name}, whose app was not built to read ${LINUX_BETA_FEED_URL}`);
    requireSender(version, archive, "Linux");
    const bytes = readFileSync(path);
    found.set(arch, {
      arch,
      name,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      sha512: createHash("sha512").update(bytes).digest("base64"),
    });
  }
  const missing = ARCHITECTURES.filter((arch) => !found.has(arch));
  if (missing.length) refuse(`have none for ${missing.join(" or ")}`);
  return ARCHITECTURES.map((arch) => found.get(arch)!);
}

/** The jobs whose results the record names, by their names in the workflow. */
export const JOBS = {
  select: "Check the published beta",
  build: "Build the packages",
  amd64: "Check the installed app (amd64)",
  arm64: "Check the installed app (arm64)",
  attest: "Attest the packages",
} as const;

/** What the installed app said of itself, once the exact package had installed it. */
export interface InstalledFacts {
  version: string;
  engineVersion: string;
  track: string;
  feedHost: string;
  /** The commit the app says it was built from. */
  commit: string;
}

/** Whether the beta's own deb-check passed each package, or its commit has none. */
export type DebCheck = "passed" | "absent";

export interface ResultRecord {
  format: 1;
  workflow: typeof WORKFLOW;
  repository: string;
  tag: string;
  commit: string;
  candidate: string;
  run: { id: number; attempt: number; url: string };
  jobs: JobRef[];
  artifacts: ArtifactRef[];
  packages: PackageFacts[];
  debCheck: DebCheck;
  installed: Record<Architecture, InstalledFacts | null>;
  attestation: { id: string; url: string };
  /** `passed` only when every job succeeded and the app each package installed checked out. */
  verdict: "passed" | "failed";
}

/** The record, checked whole: nothing missing, substituted or contradictory. */
export function resultRecord(
  input: Omit<ResultRecord, "format" | "workflow" | "verdict">,
): ResultRecord {
  const problem: (why: string) => never = (why) => {
    throw new Error(`The result record ${why}.`);
  };
  const version = /^v(\d+\.\d+\.\d+)$/.exec(input.tag)?.[1];
  if (!version || version !== input.candidate) problem("names another version than its tag");
  if (!COMMIT.test(input.commit)) problem("has no full commit");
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
  if (
    input.packages.length !== ARCHITECTURES.length ||
    input.packages.some((each, index) => each.arch !== ARCHITECTURES[index])
  )
    problem(`must give one package for each of ${ARCHITECTURES.join(" and ")}, in that order`);
  for (const each of input.packages) {
    if (each.name !== packageName(input.candidate, each.arch))
      problem(`names ${each.name}, which is not a package of ${input.candidate}`);
    if (
      !Number.isSafeInteger(each.size) ||
      each.size <= 0 ||
      !SHA256_HEX.test(each.sha256) ||
      !SHA512_BASE64.test(each.sha512)
    )
      problem(`has no size and digests for ${each.name}`);
  }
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
  if (input.debCheck !== "passed" && input.debCheck !== "absent")
    problem("says neither that the beta's deb-check passed nor that its commit has none");
  for (const arch of ARCHITECTURES) {
    const said = input.installed[arch];
    if (
      said &&
      (said.version !== input.candidate ||
        said.engineVersion !== input.candidate ||
        said.track !== "nightly" ||
        said.feedHost !== LINUX_FEED_HOST ||
        said.commit !== input.commit)
    )
      problem(`says the app installed for ${arch} is not this Beta version with the same engine`);
  }
  if (
    !input.attestation.id ||
    !input.attestation.url.startsWith(`https://github.com/${input.repository}/attestations/`)
  )
    problem("has no attestation of the packages");
  const checked =
    ARCHITECTURES.every((arch) => input.installed[arch] !== null) &&
    input.jobs.every((job) => job.conclusion === "success");
  return { format: 1, workflow: WORKFLOW, ...input, verdict: checked ? "passed" : "failed" };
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
    output(lines({ version: tagVersion(args[0]!, "Linux") }));
    return 0;
  }
  if (command === "commit" && args.length >= 2) {
    const [tag, refPath, ...objectPaths] = args as [string, string, ...string[]];
    const read = (path: string) => JSON.parse(readFileSync(path, "utf8")) as never;
    output(lines({ commit: tagCommit(tag, read(refPath), objectPaths.map(read), "Linux") }));
    return 0;
  }
  if (command === "select" && args.length === 5) {
    const [tag, commit, releasePath, folder, manifestPath] = args as [
      string,
      string,
      string,
      string,
      string,
    ];
    const files = Object.fromEntries(
      SELECT_FILES.map((name) => [name, readFileSync(join(folder, name))]),
    ) as Record<(typeof SELECT_FILES)[number], Buffer>;
    const release = JSON.parse(readFileSync(releasePath, "utf8")) as ReleaseRow;
    const manifest = readFileSync(manifestPath, "utf8");
    output(lines({ ...selectLinuxRelease({ tag, commit, release, files, manifest }) }));
    return 0;
  }
  if (command === "packages" && args.length === 2) {
    output(lines({ packages: JSON.stringify(packageFacts(args[0]!, args[1]!)) }));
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
      packages: (json("PACKAGES") ?? []) as PackageFacts[],
      debCheck: (env.DEB_CHECK ?? "") as DebCheck,
      installed: {
        amd64: json("INSTALLED_AMD64") as InstalledFacts | null,
        arm64: json("INSTALLED_ARM64") as InstalledFacts | null,
      },
      attestation: { id: env.ATTESTATION_ID ?? "", url: env.ATTESTATION_URL ?? "" },
    };
    // A failed build can leave no package, and a failed installation check skips attestation.
    // Never pass a partial result through the successful build's checks.
    const record = input.jobs.every((job) => job.conclusion === "success")
      ? resultRecord(input)
      : {
          ...input,
          format: 1,
          workflow: WORKFLOW,
          verdict: "failed",
          packages: artifacts.length && input.packages.length ? input.packages : null,
          debCheck: input.debCheck || null,
          attestation: input.attestation.id ? input.attestation : null,
        };
    writeFileSync(args[0]!, JSON.stringify(record, null, 2) + "\n");
    console.log(`The Linux beta result for ${record.candidate} is ${record.verdict}.`);
    return 0;
  }
  console.error(
    "usage: linux-beta.ts tag <tag>\n" +
      "       linux-beta.ts commit <tag> <ref.json> [<tag object.json>...]\n" +
      "       linux-beta.ts select <tag> <commit> <release.json> <folder> <package.json>\n" +
      "       linux-beta.ts packages <output folder> <version>\n" +
      "       linux-beta.ts record <out.json>",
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

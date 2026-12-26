// What the site needs of a Windows beta's trial record (site-feed.ts): its name on the release, the
// few fields that decide whether that beta goes out, and GitHub's own proof that the trial workflow
// made the file, on main. windows-trial.ts writes the record, and the workflow's last job attests it.
// The Site workflow loads this file with nothing installed, so it loads no package.
//
// The proof is checked with `gh`, in three steps, so that "there is no proof" or "the proof fails" is
// never mistaken for "GitHub did not answer". The first two fetch: GitHub's proofs of these exact
// bytes, and the roots they are checked against. The third checks one against the other and needs no
// network. Only an answer known to mean no counts as one. Anything else is `NotReachable`: the site
// then deploys nothing and stays as it is.
//
// For a file nobody attested, GitHub answers 404, as it does when the token can't read the proofs or
// the repository isn't there. So "none" counts only once GitHub, asked the same way, has said that it
// holds a proof of the beta's installer, which its build attested (windows-beta.yml).

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPOSITORY } from "./beta-files.ts";

/** The workflow that tries a Windows beta. GitHub's proof of a record names this file. */
export const TRIAL_WORKFLOW = ".github/workflows/windows-beta-trial.yml";
/** The trial's record, as the workflow writes it and as the beta's release carries it. */
export const TRIAL_RECORD_NAME = "windows-beta-trial-result.json";
/** The record's format. The site keeps reading every format a beta it serves has. */
export const TRIAL_RECORD_FORMAT = 1;

/** The one ref whose copy of the workflow counts: a run from another branch proves nothing. */
const TRIAL_REF = "refs/heads/main";

/** A beta as its release holds it: what its trial record must name. */
export interface TriedBeta {
  tag: string;
  version: string;
  installer: { name: string; size: number; sha256: string };
}

const fields = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/**
 * Throws, saying why, unless `record` is a passed trial of exactly this beta and installer that also
 * proved the one feed file the site serves. It takes the record's own verdict and proof and never
 * works them out again from today's list of cases, so a later case doesn't fail an older record.
 */
export function checkTrialRecord(record: Buffer, beta: TriedBeta): void {
  let read: Record<string, unknown>;
  try {
    read = fields(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(record)));
  } catch {
    throw new Error("its trial record is not JSON");
  }
  if (
    read.format !== TRIAL_RECORD_FORMAT ||
    read.workflow !== TRIAL_WORKFLOW ||
    read.repository !== REPOSITORY
  )
    throw new Error("its trial record is not one the Windows upgrade trial writes");
  if (read.verdict !== "passed") throw new Error("its upgrade trial did not pass");
  const candidate = fields(read.candidate);
  if (candidate.tag !== beta.tag || candidate.version !== beta.version)
    throw new Error("its trial record is of another version");
  const installer = fields(candidate.installer);
  if (
    installer.name !== beta.installer.name ||
    installer.size !== beta.installer.size ||
    installer.sha256 !== beta.installer.sha256
  )
    throw new Error("its trial record is of another installer");
  if (fields(read.oneFeedFile).proven !== true)
    throw new Error("its trial did not prove that the app reads the one feed file");
}

/** GitHub gave no answer that can be trusted to mean yes or no. */
export class NotReachable extends Error {}

/** The trial run GitHub's proof names, or why the proof does not hold. */
export type Proof = { proven: true; run: string; commit: string } | { proven: false; why: string };
/**
 * Asks for the proof of a record's exact bytes. `installer` is the SHA-256 of the installer it names.
 * Throws when it can't be told.
 */
export type Prove = (record: Buffer, installer: string) => Promise<Proof>;

/** Where GitHub's API gives the proofs of a file, by its SHA-256. */
const proofsOf = (sha256: string) => `repos/${REPOSITORY}/attestations/sha256:${sha256}`;

/** One `gh` command, run in `cwd`. `status` is null when it did not start or did not end in time. */
export type Gh = (
  args: readonly string[],
  cwd: string,
) => { status: number | null; stdout: string; stderr: string };

const gh: Gh = (args, cwd) => {
  const ran = spawnSync("gh", args, {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    status: ran.error ? null : ran.status,
    stdout: ran.stdout ?? "",
    stderr: ran.error ? String(ran.error.message) : (ran.stderr ?? ""),
  };
};

/**
 * How `gh attestation verify` says that it read a proof, found its signature good and refuses what it
 * says: a fact in the certificate is another, or it is no build provenance.
 */
const REFUSED =
  /^(?:Error: )?(expected \S+ to be .+, got .*|no attestations found with predicate type.*)$/m;
/** How it says that the workflow is another, but also that it lacks a root to check the signature with. */
const NOT_VERIFIED = /^(?:Error: )?verifying with issuer .+$/m;

/** GitHub's proof that the trial workflow on main, on GitHub's own runner, made these exact bytes. */
export async function proveTrialRecord(
  record: Buffer,
  installer: string,
  run: Gh = gh,
): Promise<Proof> {
  const dir = mkdtempSync(join(tmpdir(), "clawtrate-trial-record-"));
  const cannotTell = (step: string, said: { stdout: string; stderr: string }): never => {
    const words = `${said.stderr}\n${said.stdout}`
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean);
    throw new NotReachable(`${step}: ${words?.slice(0, 300) ?? "gh said nothing"}`);
  };
  try {
    writeFileSync(join(dir, TRIAL_RECORD_NAME), record);
    const fetched = run(
      ["attestation", "download", TRIAL_RECORD_NAME, "--repo", REPOSITORY, "--limit", "100"],
      dir,
    );
    // gh names the file after the digest, with "-" for ":" on Windows.
    const digest = createHash("sha256").update(record).digest("hex");
    const proofs = readdirSync(dir).find((name) => name.endsWith(`${digest}.jsonl`));
    if (fetched.status !== 0 || !proofs) {
      // GitHub answers 404, or an empty list, which gh words so. The 404 must be this digest's own.
      const none =
        fetched.status === 0
          ? /^No attestations found for /m.test(`${fetched.stdout}\n${fetched.stderr}`)
          : fetched.status === 1 &&
            fetched.stderr.includes(
              `HTTP 404: Not Found (https://api.github.com/${proofsOf(digest)}?`,
            );
      if (!none) return cannotTell("GitHub's proofs could not be read", fetched);
      const control = run(["api", proofsOf(installer), "--jq", ".attestations | length"], dir);
      if (control.status !== 0 || !/^[1-9]\d*$/.test(control.stdout.trim()))
        return cannotTell(
          "GitHub gave no proof of the trial record, nor of the installer",
          control,
        );
      return { proven: false, why: "GitHub holds no proof that the trial made its record" };
    }
    const roots = run(["attestation", "trusted-root"], dir);
    if (roots.status !== 0 || !roots.stdout.trim())
      cannotTell("The roots of GitHub's proofs could not be read", roots);
    writeFileSync(join(dir, "trusted-root.jsonl"), roots.stdout);
    const verify = [
      "attestation",
      "verify",
      TRIAL_RECORD_NAME,
      "--repo",
      REPOSITORY,
      "--bundle",
      proofs,
      "--custom-trusted-root",
      "trusted-root.jsonl",
      "--format",
      "json",
    ];
    const checked = run(
      [
        ...verify,
        "--cert-identity",
        `https://github.com/${REPOSITORY}/${TRIAL_WORKFLOW}@${TRIAL_REF}`,
        "--source-ref",
        TRIAL_REF,
        "--deny-self-hosted-runners",
      ],
      dir,
    );
    if (checked.status === 1) {
      const why = "GitHub's proof of its trial record is not the trial's own on main";
      const refused = REFUSED.exec(checked.stderr);
      if (refused) return { proven: false, why: `${why} (gh: ${refused[1]!.trim()})` };
      // The same proof, whoever in this repository made it: good, so the workflow or its branch is another.
      if (NOT_VERIFIED.test(checked.stderr) && run(verify, dir).status === 0)
        return { proven: false, why };
    }
    if (checked.status !== 0) cannotTell("GitHub's proof could not be checked", checked);
    try {
      const [first] = JSON.parse(checked.stdout) as Array<{
        verificationResult: {
          signature: {
            certificate: { runInvocationURI: string; sourceRepositoryDigest: string };
          };
        };
      }>;
      const { runInvocationURI, sourceRepositoryDigest } =
        first!.verificationResult.signature.certificate;
      return { proven: true, run: runInvocationURI, commit: sourceRepositoryDigest };
    } catch {
      return cannotTell("gh's answer about GitHub's proof could not be read", {
        stdout: "",
        stderr: checked.stderr,
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

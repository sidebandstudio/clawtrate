// What the site asks of a Windows beta's trial record, and of GitHub's proof that the trial workflow
// made it. `gh` is a stand-in here. It answers in the words gh 2.107.0, the hosted runner's, and
// 2.108.0 gave: this repository's for a file nobody attested, and another public repository's for an
// attested one. No network.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkTrialRecord,
  NotReachable,
  proveTrialRecord,
  TRIAL_RECORD_NAME,
  type Gh,
} from "../packaging/trial-record.ts";

/** A record of format 1, kept as a beta's release holds it. A later change must still read it. */
const STORED = readFileSync(new URL("./fixtures/windows-trial-record-1.json", import.meta.url));
const BETA = {
  tag: "v0.3.1",
  version: "0.3.1",
  installer: { name: "Clawtrate-0.3.1-win-x64.exe", size: 113_811_505, sha256: "e".repeat(64) },
};

describe("a Windows beta's trial record", () => {
  it("#5499: the site takes a stored record of format 1 for its own beta and installer", () => {
    expect(() => checkTrialRecord(STORED, BETA)).not.toThrow();
  });

  it("#5499: the record's own proof decides, also when a later trial has more cases", () => {
    const record = JSON.parse(STORED.toString()) as { outcomes: object };
    const later = { ...record, outcomes: { ...record.outcomes, "a-sixth-case": "not-run" } };
    expect(() => checkTrialRecord(Buffer.from(JSON.stringify(later)), BETA)).not.toThrow();
  });

  it.each([
    ["is not JSON", () => "passed", "is not JSON"],
    ["is a list", () => "[]", "is not one the Windows upgrade trial writes"],
    ["is empty", () => "null", "is not one the Windows upgrade trial writes"],
    ["has another format", { format: 2 }, "is not one the Windows upgrade trial writes"],
    [
      "is a build's record",
      { workflow: ".github/workflows/windows-beta.yml" },
      "is not one the Windows upgrade trial writes",
    ],
    [
      "is another repository's",
      { repository: "someone/clawtrate" },
      "is not one the Windows upgrade trial writes",
    ],
    ["has no verdict", { verdict: undefined }, "its upgrade trial did not pass"],
    ["names no candidate", { candidate: undefined }, "is of another version"],
    [
      "has the beta's tag and another version",
      { candidate: { ...BETA, version: "0.3.0" } },
      "is of another version",
    ],
    ["says the proof in words", { oneFeedFile: { proven: "true" } }, "did not prove"],
  ] as Array<[string, object | (() => string), string]>)(
    "#5499: a record that %s is refused",
    (_name, change, why) => {
      const text =
        typeof change === "function"
          ? (change as () => string)()
          : JSON.stringify({ ...(JSON.parse(STORED.toString()) as object), ...change });
      expect(() => checkTrialRecord(Buffer.from(text), BETA)).toThrow(why);
    },
  );
});

describe("GitHub's proof of a trial record", () => {
  const RUN = "https://github.com/sidebandstudio/clawtrate/actions/runs/202/attempts/1";
  const COMMIT = "c".repeat(40);
  const digest = createHash("sha256").update(STORED).digest("hex");
  const INSTALLER = BETA.installer.sha256;
  type Answer = ReturnType<Gh>;
  const said = (status: number | null, stdout = "", stderr = ""): Answer => ({
    status,
    stdout,
    stderr,
  });
  const VERIFIED = JSON.stringify([
    {
      verificationResult: {
        signature: { certificate: { runInvocationURI: RUN, sourceRepositoryDigest: COMMIT } },
      },
    },
  ]);
  /** `gh` with a good answer to each step, unless `change` gives another. */
  function stand(
    change: {
      download?: Answer | undefined;
      control?: Answer | undefined;
      roots?: Answer | undefined;
      verify?: Answer | undefined;
      unnamed?: Answer | undefined;
    } = {},
  ) {
    const calls: string[][] = [];
    const dirs: string[] = [];
    const run: Gh = (args, cwd) => {
      calls.push([...args]);
      dirs.push(cwd);
      expect(readFileSync(join(cwd, TRIAL_RECORD_NAME)).equals(STORED)).toBe(true);
      if (args[1] === "download") {
        if (change.download) return change.download;
        writeFileSync(join(cwd, `sha256:${digest}.jsonl`), "{}\n");
        return said(0, "Wrote attestations to file");
      }
      if (args[0] === "api") return change.control ?? said(0, "1\n");
      if (args[1] === "trusted-root") return change.roots ?? said(0, "{}\n");
      expect(readFileSync(join(cwd, "trusted-root.jsonl"), "utf8")).toBe("{}\n");
      if (!args.includes("--cert-identity")) return change.unnamed ?? said(0, VERIFIED);
      return change.verify ?? said(0, VERIFIED);
    };
    return { run, calls, dirs };
  }

  it("#5499: takes only the trial workflow on main, on GitHub's runner, for the record's exact bytes", async () => {
    const { run, calls, dirs } = stand();
    expect(await proveTrialRecord(STORED, INSTALLER, "windows", run)).toEqual({
      proven: true,
      run: RUN,
      commit: COMMIT,
    });
    const repo = ["--repo", "sidebandstudio/clawtrate"];
    expect(calls).toEqual([
      ["attestation", "download", TRIAL_RECORD_NAME, ...repo, "--limit", "100"],
      ["attestation", "trusted-root"],
      [
        "attestation",
        "verify",
        TRIAL_RECORD_NAME,
        ...repo,
        "--bundle",
        `sha256:${digest}.jsonl`,
        "--custom-trusted-root",
        "trusted-root.jsonl",
        "--format",
        "json",
        "--cert-identity",
        "https://github.com/sidebandstudio/clawtrate/.github/workflows/windows-beta-trial.yml@refs/heads/main",
        "--source-ref",
        "refs/heads/main",
        "--deny-self-hosted-runners",
      ],
    ]);
    expect(existsSync(dirs[0]!)).toBe(false);
    // The workflow the identity names is there, and runs only by hand.
    const flow = readFileSync(
      new URL("../../../.github/workflows/windows-beta-trial.yml", import.meta.url),
      "utf8",
    );
    expect(flow).toMatch(/^on:\n {2}workflow_dispatch:$/m);
  });

  const PROOFS = "https://api.github.com/repos/sidebandstudio/clawtrate/attestations/sha256:";
  const missing = (sha256: string) =>
    said(
      1,
      "",
      `Failed to download the artifact's bundle(s): failed to fetch attestations: HTTP 404: Not Found (${PROOFS}${sha256}?per_page=100)\n`,
    );
  const NONE = missing(digest);
  /** What gh says of another workflow's proof, and as well of a good one when it lacks a root. */
  const NOT_VERIFIED = said(1, "", '\nError: verifying with issuer "sigstore.dev"\n');
  const EMPTY = said(0, `No attestations found for ${TRIAL_RECORD_NAME}\n`);
  const NOT_FOUND = said(1, '{"message":"Not Found","status":"404"}', "gh: Not Found (HTTP 404)\n");

  it("#5499: a record nobody attested is a no only after GitHub said it holds a proof of the installer", async () => {
    for (const download of [NONE, EMPTY]) {
      const { run, calls } = stand({ download });
      expect(await proveTrialRecord(STORED, INSTALLER, "windows", run)).toEqual({
        proven: false,
        why: "GitHub holds no proof that the trial made its record",
      });
      expect(calls.slice(1)).toEqual([
        [
          "api",
          `repos/sidebandstudio/clawtrate/attestations/sha256:${INSTALLER}`,
          "--jq",
          ".attestations | length",
        ],
      ]);
    }
    // A record with a proof needs no such question.
    const { run, calls } = stand();
    await proveTrialRecord(STORED, INSTALLER, "windows", run);
    expect(calls.map((args) => args[0])).not.toContain("api");
  });

  it.each([
    [
      "another workflow of this repository made the record, or the trial on another branch",
      { verify: NOT_VERIFIED },
      "not the trial's own on main",
    ],
    [
      "the proof names another branch",
      {
        verify: said(
          1,
          "",
          "\nError: expected SourceRepositoryRef to be refs/heads/main, got refs/heads/other\n",
        ),
      },
      "got refs/heads/other",
    ],
    [
      "it is no build provenance",
      {
        verify: said(
          1,
          "",
          "\nError: no attestations found with predicate type: https://slsa.dev/provenance/v1\n",
        ),
      },
      "not the trial's own on main",
    ],
  ])("#5499: there is no proof when %s", async (_name, change, why) => {
    const proof = await proveTrialRecord(STORED, INSTALLER, "windows", stand(change).run);
    expect(proof).toEqual({ proven: false, why: expect.stringContaining(why) as string });
  });

  const refused = "connect: connection refused";
  it.each([
    ["GitHub refuses the connection", { download: said(1, "", `failed to fetch: ${refused}`) }],
    ["GitHub answers 503", { download: said(1, "", "HTTP 503: Service Unavailable") }],
    [
      "GitHub answers 404 for the record and for the installer",
      { download: NONE, control: NOT_FOUND },
    ],
    [
      "GitHub lists no proof of the record and answers 404 for the installer",
      { download: EMPTY, control: NOT_FOUND },
    ],
    ["the installer has no proof either", { download: NONE, control: said(0, "0\n") }],
    [
      "GitHub goes away between the two questions",
      { download: NONE, control: said(1, "", "gh: Service Unavailable (HTTP 503)") },
    ],
    [
      "the answer about the installer is cut off",
      { download: NONE, control: said(null, "1\n", "spawnSync gh ETIMEDOUT") },
    ],
    ["the 404 is another file's", { download: missing("0".repeat(64)) }],
    ["gh is not signed in", { download: said(4, "", "please run:  gh auth login") }],
    ["gh is missing or too slow", { download: said(null, "", "spawnSync gh ETIMEDOUT") }],
    ["gh wrote no proofs and doesn't say there are none", { download: said(0) }],
    ["the roots can't be fetched", { roots: said(1, "", `tuf refresh failed: ${refused}`) }],
    ["the roots come back empty", { roots: said(0) }],
    ["the check is cut off", { verify: said(null, "", "spawnSync gh ETIMEDOUT") }],
    ["gh knows a flag no more", { verify: said(1, "", "unknown flag: --cert-identity") }],
    [
      "gh can't read the proofs",
      { verify: said(1, "", "\nError: bundle content could not be parsed: unexpected EOF\n") },
    ],
    [
      "gh has no root for the proof",
      {
        verify: said(
          1,
          "",
          '\nError: failed to choose verifier based on provided bundle issuer: no custom verifier found for issuer "sigstore.dev"\n',
        ),
      },
    ],
    [
      "the proof can't be verified for any workflow, as when a root is missing",
      { verify: NOT_VERIFIED, unnamed: NOT_VERIFIED },
    ],
    ["gh says nothing", { verify: said(1) }],
    ["a pass can't be read", { verify: said(0, "[]") }],
  ])("#5499: it can't be told, which is no answer, when %s", async (_name, change) => {
    const { run, dirs } = stand(change);
    await expect(proveTrialRecord(STORED, INSTALLER, "windows", run)).rejects.toThrow(NotReachable);
    expect(existsSync(dirs[0]!)).toBe(false);
  });

  it("#5499: the site's build can read GitHub's proofs and make none", () => {
    const raw = readFileSync(
      new URL("../../../.github/workflows/site.yml", import.meta.url),
      "utf8",
    );
    const { load } = createRequire(import.meta.url)("js-yaml") as { load(text: string): unknown };
    const { jobs } = load(raw) as {
      jobs: Record<string, { permissions?: Record<string, string> }>;
    };
    expect(jobs.build!.permissions).toEqual({ contents: "read", attestations: "read" });
    expect(jobs.deploy!.permissions).not.toHaveProperty("attestations");
  });
});

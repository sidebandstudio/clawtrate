// The Linux upgrade trial's tooling and workflow: the staging feeds the release service signs for
// the exact packages, the build record the candidate comes from, the result record the site reads,
// and the staging server's answers, read with the app's own reader. Keys and certificates are made
// here; nothing is installed and no app runs.

import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:https";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { signLinuxFeed } from "../packaging/linux-feed.ts";
import {
  BUILD_WORKFLOW,
  bundle,
  candidateFrom,
  caseArtifact,
  caseJob,
  caseResults,
  checkStagingFeeds,
  INPUTS_JOB,
  LINUX_CASES,
  LINUX_RUNS,
  main,
  STAGING_NAMES,
  stagingAddress,
  stagingFeeds,
  trialRecord,
  TRIAL_RECORD_NAME,
  TRIAL_WORKFLOW,
  unbundle,
  type BuildRecord,
  type Signed,
  type TrialBuilds,
} from "../packaging/linux-trial.ts";
import { checkTrialRecord, TRIALS } from "../packaging/trial-record.ts";
import { fileKeyFor, parseFeed } from "../src/main/update/feed.ts";
import { readSignedFeed, splitSignedFeed } from "../src/main/update/windows-feed.ts";
import {
  FEED,
  feedReadBy,
  ONE_FILE,
  staging,
  TWO_FILES,
  uncovered,
} from "../../../e2e-packaged/linux-beta/staging.ts";
import { runnerRefusal } from "../../../e2e-packaged/linux-beta/trial.ts";

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}
const release = keyPair();
const other = keyPair();
const CANDIDATE = "0.3.1";
const PREDECESSOR = "0.3.0";
const RELEASE_DATE = "2026-12-20T12:00:00.000Z";
const body = (version: string, arch: string) => `${arch} package of ${version} `.repeat(40);
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const sha512 = (text: string) => createHash("sha512").update(text).digest("base64");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clawtrate-linux-trial-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function debs(version: string, folder = dir) {
  return (["amd64", "arm64"] as const).map((arch) => {
    const path = join(folder, `clawtrate_${version}_${arch}.deb`);
    writeFileSync(path, body(version, arch));
    return path;
  });
}
function builds(): TrialBuilds {
  return {
    candidate: { packages: debs(CANDIDATE), version: CANDIDATE },
    predecessor: { packages: debs(PREDECESSOR), version: PREDECESSOR },
  };
}
function signed(given: TrialBuilds, key = release.privatePem): Signed {
  const feeds = stagingFeeds(given, RELEASE_DATE);
  return Object.fromEntries(
    STAGING_NAMES.map((name) => {
      const feed = Buffer.from(feeds[name]);
      return [name, { feed, signature: Buffer.from(signLinuxFeed(feed, key)) }];
    }),
  ) as Signed;
}

describe("the Linux trial's staging feeds", () => {
  it("#6985: name each build's packages in a staging folder the site never serves, and the app takes them from the Linux Beta feed's address", () => {
    const given = builds();
    const feeds = signed(given);
    for (const [name, version] of [
      ["candidate", CANDIDATE],
      ["older-version", PREDECESSOR],
    ] as const) {
      const files = (
        JSON.parse(feeds[name].feed.toString()) as { files: Record<string, { url: string }> }
      ).files;
      expect(files["linux-x64"]!.url).toBe(stagingAddress(name, version, "amd64"));
      expect(files["linux-arm64"]!.url).toBe(
        `https://clawtrate.dev/linux-trial/${name}/clawtrate_${version}_arm64.deb`,
      );
      for (const arch of ["x64", "arm64"]) {
        const key = fileKeyFor("linux", arch)!;
        const read = readSignedFeed(
          feeds[name].feed,
          feeds[name].signature,
          [release.publicPem],
          key,
        );
        expect(read.ok).toBe(true);
        expect(parseFeed(read.ok ? read.text : "", FEED, key, undefined, "nightly").ok).toBe(true);
      }
    }
    expect(() => checkStagingFeeds(feeds, given, [release.publicPem])).not.toThrow();
  });

  it("#6985: the bundle carries both feeds and their signatures through the workflow's input, and nothing else", () => {
    const feeds = signed(builds());
    const back = unbundle(bundle(feeds));
    for (const name of STAGING_NAMES) {
      expect(back[name].feed.equals(feeds[name].feed)).toBe(true);
      expect(back[name].signature.equals(feeds[name].signature)).toBe(true);
    }
    expect(() => unbundle("not a bundle")).toThrow("not a bundle this tool wrote");
    const windows = Buffer.from(JSON.stringify({ format: 1, feeds: {} })).toString("base64");
    expect(() => unbundle(windows)).toThrow("not a Linux bundle");
    const one = Buffer.from(
      JSON.stringify({ format: 1, platform: "linux", feeds: { candidate: {} } }),
    ).toString("base64");
    expect(() => unbundle(one)).toThrow("must be exactly candidate, older-version");
  });

  it("#6985: a check refuses feeds another key signed, swapped feeds, other packages and a candidate that isn't newer", () => {
    const given = builds();
    expect(() =>
      checkStagingFeeds(signed(given, other.privatePem), given, [release.publicPem]),
    ).toThrow("The candidate staging feed: The Linux feed is not signed by a key the app takes.");
    const feeds = signed(given);
    expect(() =>
      checkStagingFeeds(
        { candidate: feeds["older-version"], "older-version": feeds.candidate },
        given,
        [release.publicPem],
      ),
    ).toThrow("The candidate staging feed: The Linux feed is for 0.3.0, not 0.3.1.");
    writeFileSync(given.candidate.packages[1]!, "other bytes");
    expect(() => checkStagingFeeds(feeds, given, [release.publicPem])).toThrow(
      "does not name the arm64 package's size and SHA-512",
    );
    const backwards = { candidate: given.predecessor, predecessor: given.candidate };
    expect(() => stagingFeeds(backwards, RELEASE_DATE)).toThrow("is not newer than");
    expect(() =>
      stagingFeeds(
        { ...given, candidate: { ...given.candidate, packages: [given.candidate.packages[0]!] } },
        RELEASE_DATE,
      ),
    ).toThrow("must be one of each of amd64 and arm64");
  });

  it("#6985: the command line writes, bundles, unbundles and checks the feeds", () => {
    const given = builds();
    const out = join(dir, "feeds");
    const lines: string[] = [];
    const print = (text: string) => lines.push(text);
    const args = [
      "--candidate",
      given.candidate.packages[0]!,
      "--candidate",
      given.candidate.packages[1]!,
      "--candidate-version",
      CANDIDATE,
      "--predecessor",
      given.predecessor.packages[0]!,
      "--predecessor",
      given.predecessor.packages[1]!,
      "--predecessor-version",
      PREDECESSOR,
    ];
    expect(main(["feeds", out, ...args, "--release-date", RELEASE_DATE], {}, print)).toBe(0);
    for (const name of STAGING_NAMES)
      writeFileSync(
        join(out, `${name}.json.sig`),
        signLinuxFeed(readFileSync(join(out, `${name}.json`)), release.privatePem),
      );
    expect(main(["bundle", out], {}, print)).toBe(0);
    const back = join(dir, "back");
    expect(main(["unbundle", back], { FEEDS: lines.at(-1)! }, print)).toBe(0);
    const key = join(dir, "release.pub.pem");
    writeFileSync(key, release.publicPem);
    expect(main(["check", back, ...args, "--key", key], {}, print)).toBe(0);
    expect(lines.at(-1)).toBe(
      "The candidate and older-version staging feeds are signed and name their packages.\n",
    );
    // The release keys signed neither.
    expect(() => main(["check", back, ...args], {}, print)).toThrow("not signed");
    expect(main(["tag", "v0.3.0"], {}, print)).toBe(0);
    expect(lines.at(-1)).toBe("version=0.3.0\n");
    expect(() => main(["tag", "v0.3.0-beta.1"], {}, print)).toThrow("not a three-number beta tag");
  });
});

/** A Linux beta build's record, as linux-beta.yml writes it for a build that checked out. */
function buildRecord(change: Partial<BuildRecord> = {}): BuildRecord {
  return {
    format: 1,
    workflow: BUILD_WORKFLOW,
    tag: `v${CANDIDATE}`,
    commit: "a".repeat(40),
    candidate: CANDIDATE,
    run: { id: 101, attempt: 2 },
    artifacts: [
      { name: `linux-packages-${CANDIDATE}-2`, id: 7, digest: `sha256:${"b".repeat(64)}` },
    ],
    packages: (["amd64", "arm64"] as const).map((arch) => ({
      arch,
      name: `clawtrate_${CANDIDATE}_${arch}.deb`,
      size: body(CANDIDATE, arch).length,
      sha256: sha256(body(CANDIDATE, arch)),
      sha512: sha512(body(CANDIDATE, arch)),
    })),
    verdict: "passed",
    ...change,
  };
}

describe("the candidate from its Linux beta build", () => {
  it("#6985: takes a passed build's two packages, artifact and run", () => {
    const candidate = candidateFrom(buildRecord(), 101, 2);
    expect(candidate).toMatchObject({
      tag: `v${CANDIDATE}`,
      version: CANDIDATE,
      artifact: { id: 7 },
      build: { run: 101, attempt: 2 },
    });
    expect(candidate.packages.map((each) => each.name)).toEqual([
      "clawtrate_0.3.1_amd64.deb",
      "clawtrate_0.3.1_arm64.deb",
    ]);
  });

  it.each([
    [
      "another workflow's",
      { workflow: ".github/workflows/windows-beta.yml" },
      "not a Linux beta build's",
    ],
    ["another run's", { run: { id: 100, attempt: 2 } }, "is not run 101's attempt 2"],
    ["a failed build's", { verdict: "failed" }, "says failed, not passed"],
    ["one of another version than its tag", { candidate: "0.3.2" }, "another version than its tag"],
    ["one with no packages", { packages: null }, "one package for each of amd64 and arm64"],
    [
      "one with packages named otherwise",
      {
        packages: buildRecord().packages!.map((each) => ({
          ...each,
          name: `Clawtrate-${each.arch}.deb`,
        })),
      },
      "one package for each of amd64 and arm64",
    ],
    [
      "one with two artifacts",
      { artifacts: [...buildRecord().artifacts, ...buildRecord().artifacts] },
      "one packages artifact",
    ],
  ])("#6985: refuses %s record", (_name, change, why) => {
    expect(() => candidateFrom(buildRecord(change as Partial<BuildRecord>), 101, 2)).toThrow(why);
  });
});

describe("the Linux trial's result record", () => {
  const RUN = 303;
  const jobOf = (name: string, id: number, conclusion: string) => ({
    name,
    id,
    html_url: `https://github.com/sidebandstudio/clawtrate/actions/runs/${RUN}/job/${id}`,
    conclusion,
  });
  const attempts = (outcome: (run: string) => string = () => "success") => ({
    1: [
      jobOf(INPUTS_JOB, 1, "success"),
      ...LINUX_RUNS.map((each, at) => {
        const [name, arch] = [
          each.slice(0, each.lastIndexOf("-")),
          each.slice(each.lastIndexOf("-") + 1),
        ];
        return jobOf(caseJob(name as never, arch as never), 10 + at, outcome(each));
      }),
    ],
  });
  const rows = LINUX_RUNS.map((each, at) => {
    const cut = each.lastIndexOf("-");
    return {
      id: 100 + at,
      name: caseArtifact(each.slice(0, cut) as never, each.slice(cut + 1) as never, 1),
      digest: `sha256:${"c".repeat(64)}`,
      run: RUN,
    };
  });
  const said = (outcome: (run: string) => string) => (id: number) => {
    const each = LINUX_RUNS[id - 100]!;
    const cut = each.lastIndexOf("-");
    return { case: each.slice(0, cut), arch: each.slice(cut + 1), outcome: outcome(each) };
  };
  function record(cases: ReturnType<typeof caseResults>) {
    return trialRecord({
      repository: "sidebandstudio/clawtrate",
      run: {
        id: RUN,
        attempt: 1,
        url: `https://github.com/sidebandstudio/clawtrate/actions/runs/${RUN}`,
      },
      candidate: candidateFrom(buildRecord(), 101, 2),
      predecessor: {
        tag: `v${PREDECESSOR}`,
        version: PREDECESSOR,
        source: "release v0.3.0",
        packages: (["amd64", "arm64"] as const).map((arch) => ({
          arch,
          name: `clawtrate_${PREDECESSOR}_${arch}.deb`,
          size: 1,
          sha256: "d".repeat(64),
        })),
      },
      feeds: { candidate: "e".repeat(64), "older-version": "f".repeat(64) },
      inputs: {
        name: INPUTS_JOB,
        id: 1,
        attempt: 1,
        url: `https://github.com/sidebandstudio/clawtrate/actions/runs/${RUN}/job/1`,
        conclusion: "success",
      },
      cases,
    });
  }
  const beta = {
    platform: "linux" as const,
    tag: `v${CANDIDATE}`,
    version: CANDIDATE,
    packages: (["amd64", "arm64"] as const).map((arch) => ({
      arch,
      name: `clawtrate_${CANDIDATE}_${arch}.deb`,
      size: body(CANDIDATE, arch).length,
      sha256: sha256(body(CANDIDATE, arch)),
    })),
  };

  it("#6985: passes only when every case passed on both processors, and the site takes it for exactly those packages", () => {
    expect(LINUX_RUNS).toEqual([
      "upgrade-amd64",
      "upgrade-arm64",
      "bad-signature-refused-amd64",
      "bad-signature-refused-arm64",
      "older-version-refused-amd64",
      "older-version-refused-arm64",
    ]);
    const passed = record(
      caseResults(
        attempts(),
        rows,
        RUN,
        1,
        said(() => "passed"),
      ),
    );
    expect(passed).toMatchObject({
      workflow: TRIAL_WORKFLOW,
      platform: "linux",
      verdict: "passed",
    });
    const bytes = Buffer.from(JSON.stringify(passed));
    expect(() => checkTrialRecord(bytes, beta)).not.toThrow();
    // Not for other packages, and never as a Windows trial's.
    expect(() =>
      checkTrialRecord(bytes, { ...beta, packages: [beta.packages[1]!, beta.packages[0]!] }),
    ).toThrow("is of other packages");
    expect(() =>
      checkTrialRecord(bytes, {
        tag: beta.tag,
        version: CANDIDATE,
        installer: { name: "Clawtrate-0.3.1-win-x64.exe", size: 1, sha256: "0".repeat(64) },
      }),
    ).toThrow("not one the Windows upgrade trial writes");
    // One case on one processor fails: the trial fails.
    const failing = (run: string) => (run === "upgrade-arm64" ? "failed" : "passed");
    const failed = record(
      caseResults(
        attempts((run) => (failing(run) === "passed" ? "success" : "failure")),
        rows,
        RUN,
        1,
        said(failing),
      ),
    );
    expect(failed.verdict).toBe("failed");
    expect(failed.outcomes["upgrade-arm64"]).toBe("failed");
    expect(() => checkTrialRecord(Buffer.from(JSON.stringify(failed)), beta)).toThrow(
      "did not pass",
    );
    // A case that didn't run fails it too.
    expect(
      record(
        caseResults(
          attempts(),
          rows.slice(1),
          RUN,
          1,
          said(() => "passed"),
        ),
      ).verdict,
    ).toBe("failed");
  });

  it("#6985: a case file that disagrees with its job, or is another case's, stops the record", () => {
    expect(() =>
      caseResults(
        attempts(() => "failure"),
        rows,
        RUN,
        1,
        said(() => "passed"),
      ),
    ).toThrow("but its job ended failure");
    expect(() =>
      caseResults(attempts(), rows, RUN, 1, (id) => ({
        ...said(() => "passed")(id),
        arch: "amd64",
      })),
    ).toThrow("holds another case's result");
  });

  it("#6985: the command line writes the record from the run's environment and exits 1 for a failed trial", () => {
    const cases = join(dir, "cases");
    for (const row of rows) {
      execFileSync("mkdir", ["-p", join(cases, String(row.id))]);
      writeFileSync(
        join(cases, String(row.id), "result.json"),
        JSON.stringify(said(() => "passed")(row.id)),
      );
    }
    const env = {
      GITHUB_RUN_ID: String(RUN),
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_REPOSITORY: "sidebandstudio/clawtrate",
      GITHUB_SERVER_URL: "https://github.com",
      JOBS_BY_ATTEMPT: JSON.stringify(attempts()),
      ARTIFACT_ROWS: JSON.stringify(rows),
      CASES_DIR: cases,
      CANDIDATE: JSON.stringify(candidateFrom(buildRecord(), 101, 2)),
      PREDECESSOR: JSON.stringify({
        tag: "v0.3.0",
        version: PREDECESSOR,
        source: "release v0.3.0",
        packages: [],
      }),
      FEED_DIGESTS: JSON.stringify({ candidate: "e".repeat(64), "older-version": "f".repeat(64) }),
      INPUTS_ATTEMPT: "1",
    };
    const out = join(dir, TRIAL_RECORD_NAME);
    const lines: string[] = [];
    expect(main(["record", out], env, (text) => lines.push(text))).toBe(0);
    expect(lines).toEqual(["The Linux upgrade trial of 0.3.1 from 0.3.0 passed.\n"]);
    expect(() => checkTrialRecord(readFileSync(out), beta)).not.toThrow();
    writeFileSync(
      join(cases, "100", "result.json"),
      JSON.stringify({ ...said(() => "x")(100), outcome: "failed" }),
    );
    const failedJobs = attempts((run) => (run === "upgrade-amd64" ? "failure" : "success"));
    expect(
      main(["record", out], { ...env, JOBS_BY_ATTEMPT: JSON.stringify(failedJobs) }, () => {}),
    ).toBe(1);
    expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ verdict: "failed" });
  });
});

describe("the Linux trial workflow", () => {
  const raw = readFileSync(
    new URL("../../../.github/workflows/linux-beta-trial.yml", import.meta.url),
    "utf8",
  );
  interface Step {
    id?: string;
    name?: string;
    uses?: string;
    run?: string;
    env?: Record<string, string>;
    with?: Record<string, unknown>;
  }
  interface Job {
    name: string;
    "runs-on": string;
    needs?: string[] | string;
    if?: string;
    outputs?: Record<string, string>;
    permissions?: Record<string, string>;
    strategy?: {
      matrix: { case: string[]; arch: string[]; include: { arch: string; runner: string }[] };
    };
    steps: Step[];
  }
  const flow = (createRequire(import.meta.url)("js-yaml") as { load(text: string): unknown }).load(
    raw,
  ) as { on: object; permissions: object; env: Record<string, string>; jobs: Record<string, Job> };

  it("#6985: runs only by hand on hosted runners, publishes nothing and holds no key", () => {
    expect(Object.keys(flow.on)).toEqual(["workflow_dispatch"]);
    expect(flow.permissions).toEqual({ contents: "read" });
    expect(raw).not.toMatch(
      /gh release (create|upload|edit|delete)|--method (POST|PATCH|PUT|DELETE)|secrets\.|private\.pem|--key|linux-feed\.ts sign|--no-sandbox/,
    );
    for (const job of Object.values(flow.jobs)) {
      expect(["ubuntu-latest", "${{ matrix.runner }}"]).toContain(job["runs-on"]);
      expect(job.permissions?.contents ?? "read").toBe("read");
    }
  });

  it("#6985: tries only the Linux beta build's attested packages from main, and feeds the release keys signed for them", () => {
    expect(flow.env).toEqual({
      SIGNER_WORKFLOW: "${{ github.repository }}/.github/workflows/linux-beta.yml",
      SOURCE_REF: "refs/heads/main",
    });
    const script = readFileSync(
      new URL("../../../.github/scripts/linux-trial-build.sh", import.meta.url),
      "utf8",
    );
    expect(script).toContain('".github/workflows/linux-beta.yml" main workflow_dispatch "$repo"');
    expect(script.indexOf('.verdict == "passed"')).toBeGreaterThan(0);
    expect(script.indexOf('.verdict == "passed"')).toBeLessThan(script.indexOf("packages.zip"));
    expect(script).toContain(
      'gh attestation verify "$dir/$name" --repo "$repo" --signer-workflow "$SIGNER_WORKFLOW"',
    );
    expect(raw).toContain(
      'gh attestation verify "$dir/$name" --repo "$GITHUB_REPOSITORY" --signer-workflow "$SIGNER_WORKFLOW"',
    );
    const feeds = flow.jobs.inputs!.steps.find((step) =>
      step.name?.startsWith("Check the staging feeds"),
    );
    expect(feeds?.run).toMatch(/linux-trial\.ts check "\$RUNNER_TEMP\/inputs" \\\n/);
    expect(flow.jobs.inputs!.steps[2]!.name).toBe("Check the inputs before any request names them");
  });

  it("#6985: runs each case on an amd64 and an arm64 runner of its own, on exactly the inputs checked, and records each by attempt", () => {
    const trial = flow.jobs.trial!;
    expect(trial.strategy?.matrix.case).toEqual([...LINUX_CASES]);
    expect(trial.strategy?.matrix.arch).toEqual(["amd64", "arm64"]);
    expect(trial.strategy?.matrix.include).toEqual([
      { arch: "amd64", runner: "ubuntu-24.04" },
      { arch: "arm64", runner: "ubuntu-24.04-arm" },
    ]);
    expect(trial.permissions).toEqual({ contents: "read" });
    expect(trial.name).toBe(caseJob("${{ matrix.case }}" as never, "${{ matrix.arch }}" as never));
    expect(trial.steps.find((step) => step.name === "Run the case")?.run).toMatch(
      /^xvfb-run -a node e2e-packaged\/linux-beta\/trial\.ts --case "\$CASE" --arch "\$ARCH"/,
    );
    expect(
      trial.steps.find((step) => step.name === "Check the inputs are the ones checked")?.env,
    ).toEqual({
      SHA256: "${{ needs.inputs.outputs.inputs-sha256 }}",
    });
    expect(trial.steps.at(-1)?.with?.name).toBe(
      "linux-trial-${{ matrix.case }}-${{ matrix.arch }}-${{ github.run_attempt }}",
    );
    expect(trial.steps.at(-1)?.with?.path).toBe(
      "${{ runner.temp }}/trial/${{ matrix.case }}-${{ matrix.arch }}.json",
    );
    expect(flow.jobs.inputs!.name).toBe(INPUTS_JOB);
  });

  it("#6985: only a job that runs no code of the repository can attest, and only a passed record", () => {
    const { attest, record, ...others } = flow.jobs as Record<string, Job>;
    for (const job of [record!, ...Object.values(others)])
      for (const access of Object.values(job.permissions ?? {})) expect(access).toBe("read");
    expect(attest!.permissions).toEqual({ "id-token": "write", attestations: "write" });
    expect(attest!.needs).toBe("record");
    expect(attest!.if).toBeUndefined();
    expect(attest!.steps.map((step) => step.uses?.replace(/@.*/, "") ?? "run")).toEqual([
      "actions/download-artifact",
      "run",
      "actions/attest-build-provenance",
    ]);
    expect(attest!.steps[1]!.run).not.toMatch(/\b(node|pnpm|npm|npx|git|gh)\b/);
    const written = record!.steps.find((step) => step.id === "record")!.run!;
    expect(written.indexOf(`linux-trial.ts record ${TRIAL_RECORD_NAME}\n`)).toBeGreaterThan(0);
    expect(written.indexOf(`sha256sum ${TRIAL_RECORD_NAME}`)).toBeGreaterThan(
      written.indexOf("linux-trial.ts record"),
    );
    expect(record!.steps.find((step) => step.id === "upload")?.with?.name).toBe(
      "linux-beta-trial-result-${{ github.run_attempt }}",
    );
    expect(attest!.steps[2]!.with).toEqual({ "subject-path": "${{ env.SUBJECT }}" });
    // The site's check names this file and this record.
    expect(TRIALS.linux).toMatchObject({
      workflow: ".github/workflows/linux-beta-trial.yml",
      record: "linux-beta-trial-result.json",
    });
  });
});

describe("the Linux trial's runner and staging server", () => {
  const RUNNER = {
    GITHUB_ACTIONS: "true",
    RUNNER_ENVIRONMENT: "github-hosted",
    RUNNER_OS: "Linux",
    RUNNER_TEMP: "/runner/temp",
  };
  it("#6985: the trial changes nothing anywhere but a GitHub-hosted Linux runner of the processor named, in its own folders", () => {
    const paths = ["/runner/temp/inputs", "/runner/temp/trial"];
    expect(runnerRefusal("linux", "x64", "amd64", RUNNER, paths)).toBeNull();
    expect(runnerRefusal("linux", "arm64", "arm64", RUNNER, paths)).toBeNull();
    expect(runnerRefusal("darwin", "arm64", "arm64", RUNNER, paths)).toBe("not Linux");
    expect(runnerRefusal("linux", "x64", "arm64", RUNNER, paths)).toBe("not an arm64 computer");
    expect(runnerRefusal("linux", "x64", "amd64", { ...RUNNER, GITHUB_ACTIONS: "" }, paths)).toBe(
      "not GitHub Actions",
    );
    expect(
      runnerRefusal(
        "linux",
        "x64",
        "amd64",
        { ...RUNNER, RUNNER_ENVIRONMENT: "self-hosted" },
        paths,
      ),
    ).toBe("not a GitHub-hosted runner");
    expect(runnerRefusal("linux", "x64", "amd64", RUNNER, ["/var/tmp/trial"])).toBe(
      "its folders are not inside the runner's temporary folder",
    );
    expect(runnerRefusal("linux", "x64", "amd64", RUNNER, ["/runner/temp/../elsewhere"])).toBe(
      "its folders are not inside the runner's temporary folder",
    );
  });

  let certs: string;
  let server: Server;
  let port: number;
  const stage = staging();
  beforeAll(async () => {
    certs = mkdtempSync(join(tmpdir(), "clawtrate-linux-trial-certs-"));
    const file = (name: string) => join(certs, name);
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:P-256",
        "-nodes",
        "-keyout",
        file("key.pem"),
        "-out",
        file("cert.pem"),
        "-days",
        "1",
        "-subj",
        `/CN=${FEED.hostname}`,
        "-addext",
        `subjectAltName=DNS:${FEED.hostname}`,
      ],
      { stdio: "ignore" },
    );
    server = await stage.listen(
      { key: readFileSync(file("key.pem")), cert: readFileSync(file("cert.pem")) },
      0,
    );
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server?.close();
    rmSync(certs, { recursive: true, force: true });
  });
  /** A GET of `path` at the feed's host name, which the test resolves to the server itself. */
  const get = (path: string) =>
    new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
      const asked = request(
        {
          host: "127.0.0.1",
          port,
          path,
          servername: FEED.hostname,
          ca: readFileSync(join(certs, "cert.pem")),
        },
        (response) => {
          const parts: Buffer[] = [];
          response.on("data", (part: Buffer) => parts.push(part));
          response.on("end", () =>
            resolve({ status: response.statusCode!, body: Buffer.concat(parts) }),
          );
        },
      );
      asked.on("error", reject);
      asked.end();
    });

  it("#6985: serves a feed as the site does, which the app takes from the one file, and refuses once a byte is uncovered", async () => {
    const feeds = signed(builds());
    stage.serve(feeds.candidate);
    const one = await get(ONE_FILE);
    expect(one.status).toBe(200);
    const parts = splitSignedFeed(one.body);
    const key = fileKeyFor("linux", "x64")!;
    expect(readSignedFeed(parts.feed, parts.signature, [release.publicPem], key).ok).toBe(true);
    expect((await get(TWO_FILES[0]!)).body.equals(feeds.candidate.feed)).toBe(true);
    expect((await get(TWO_FILES[1]!)).body.equals(feeds.candidate.signature)).toBe(true);
    // No package is served: a Linux build asks for none.
    expect(
      (await get(new URL(stagingAddress("candidate", CANDIDATE, "amd64")).pathname)).status,
    ).toBe(404);
    expect(feedReadBy([ONE_FILE, "/updates/channel/beta/linux/whats-new.json"]).ok).toBe(true);
    expect(feedReadBy(stage.requests).ok).toBe(false);
    expect(feedReadBy([]).ok).toBe(false);

    stage.serve(uncovered(feeds.candidate));
    const spoiled = splitSignedFeed((await get(ONE_FILE)).body);
    expect(readSignedFeed(spoiled.feed, spoiled.signature, [release.publicPem], key)).toEqual({
      ok: false,
      cause: "feed-signature-refused",
    });
  });
});

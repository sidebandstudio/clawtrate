// The Windows upgrade trial's staging feeds: written from the exact installers, signed away from
// the trial (here with keys made for the test), carried as one input and checked as the app reads
// them. No real key and no network.

import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sha512Base64 } from "../packaging/feed.ts";
import { OUTCOMES, type Outcome, type ResultRecord } from "../packaging/windows-beta.ts";
import { signWindowsFeed, WINDOWS_BETA_FEED_URL } from "../packaging/windows-feed.ts";
import {
  bundle,
  candidateFrom,
  caseArtifact,
  caseJob,
  caseResults,
  checkStagingFeeds,
  INPUTS_JOB,
  trialRecord,
  type CaseResult,
  main,
  STAGING_FOLDER,
  STAGING_NAMES,
  stagingAddress,
  stagingFeeds,
  unbundle,
  type Signed,
  type TrialBuilds,
} from "../packaging/windows-trial.ts";

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}
const release = keyPair();
const other = keyPair();
const DATE = "2026-12-20T12:00:00.000Z";

let dir: string;
let builds: TrialBuilds;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clawtrate-windows-trial-"));
  const installer = (version: string, body: string) => {
    const path = join(dir, `Clawtrate-${version}-win-x64.exe`);
    writeFileSync(path, body.repeat(64));
    return path;
  };
  builds = {
    candidate: { installer: installer("0.3.1", "candidate "), version: "0.3.1" },
    predecessor: { installer: installer("0.3.0", "predecessor "), version: "0.3.0" },
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const signAll = (feeds: Record<string, string>, key = release.privatePem): Signed =>
  Object.fromEntries(
    STAGING_NAMES.map((name) => {
      const feed = Buffer.from(feeds[name]!);
      return [name, { feed, signature: Buffer.from(signWindowsFeed(feed, key)) }];
    }),
  ) as Signed;

describe("the trial's staging feeds", () => {
  it("#4005: writes the candidate, changed-installer and older-version feeds, each naming its own staging folder", () => {
    const feeds = stagingFeeds(builds, DATE);
    expect(Object.keys(feeds)).toEqual(["candidate", "changed-installer", "older-version"]);
    const read = (name: string) =>
      JSON.parse(feeds[name as keyof typeof feeds]) as { files: Record<string, unknown> } & Record<
        string,
        unknown
      >;
    const file = (path: string) => ({
      size: readFileSync(path).length,
      sha512: sha512Base64(path),
    });
    expect(read("candidate")).toMatchObject({
      product: "dev.clawtrate.desktop",
      platform: "win-x64",
      track: "nightly",
      version: "0.3.1",
      releaseDate: DATE,
      files: {
        "win-x64": {
          url: "https://clawtrate.dev/windows-trial/candidate/Clawtrate-0.3.1-win-x64.exe",
          ...file(builds.candidate.installer),
        },
      },
    });
    // The candidate's own size and digest, in a folder where the trial serves other bytes.
    expect(read("changed-installer").files["win-x64"]).toEqual({
      url: "https://clawtrate.dev/windows-trial/changed-installer/Clawtrate-0.3.1-win-x64.exe",
      ...file(builds.candidate.installer),
    });
    // An older genuine build: the predecessor, offered to the candidate.
    expect(read("older-version")).toMatchObject({
      version: "0.3.0",
      files: {
        "win-x64": {
          url: "https://clawtrate.dev/windows-trial/older-version/Clawtrate-0.3.0-win-x64.exe",
          ...file(builds.predecessor.installer),
        },
      },
    });
    // On the feed's own host, where the app takes a file from, in a folder the live site never serves.
    expect(new URL(STAGING_FOLDER).origin).toBe(new URL(WINDOWS_BETA_FEED_URL).origin);
    expect(stagingAddress("candidate", "0.3.1").startsWith(STAGING_FOLDER)).toBe(true);
  });

  it("#4005: refuses a candidate that is not newer than its predecessor", () => {
    const swapped = { candidate: builds.predecessor, predecessor: builds.candidate };
    expect(() => stagingFeeds(swapped, DATE)).toThrow("is not newer than the predecessor");
    const same = { ...builds, predecessor: { ...builds.candidate } };
    expect(() => stagingFeeds(same, DATE)).toThrow("is not newer than the predecessor");
    const dated = { ...builds, candidate: { ...builds.candidate, version: "0.3.1-beta.1" } };
    expect(() => stagingFeeds(dated, DATE)).toThrow("three-number betas");
  });

  it("#4005: carries the three signed feeds as one input and back, byte for byte", () => {
    const signed = signAll(stagingFeeds(builds, DATE));
    const back = unbundle(bundle(signed));
    for (const name of STAGING_NAMES) {
      expect(back[name].feed.equals(signed[name].feed)).toBe(true);
      expect(back[name].signature.equals(signed[name].signature)).toBe(true);
    }
    const two = Buffer.from(
      JSON.stringify({ format: 1, feeds: { candidate: { feed: "", signature: "" } } }),
    ).toString("base64");
    expect(() => unbundle(two)).toThrow(
      "must be exactly candidate, changed-installer, older-version",
    );
    expect(() => unbundle("not a bundle")).toThrow("not a bundle this tool wrote");
  });

  it("#4005: takes only feeds a release key signed for those exact installers in their staging folders", () => {
    const feeds = stagingFeeds(builds, DATE);
    expect(() => checkStagingFeeds(signAll(feeds), builds, [release.publicPem])).not.toThrow();
    // Signed with another key: the production keys are the default, and a key made here is not one.
    expect(() => checkStagingFeeds(signAll(feeds), builds)).toThrow(
      "The candidate staging feed: The Windows feed is not signed by a key the app takes.",
    );
    expect(() =>
      checkStagingFeeds(signAll(feeds, other.privatePem), builds, [release.publicPem]),
    ).toThrow("not signed by a key the app takes");
    // A feed for an installer the trial did not get.
    writeFileSync(builds.candidate.installer, "another build ".repeat(64));
    expect(() => checkStagingFeeds(signAll(feeds), builds, [release.publicPem])).toThrow(
      "does not name this installer's size and SHA-512",
    );
  });

  it("#4005: refuses a feed that names the release's address or another folder", () => {
    const feeds = stagingFeeds(builds, DATE);
    const moved = {
      ...feeds,
      "changed-installer": feeds["changed-installer"].replace("/changed-installer/", "/candidate/"),
    };
    expect(() => checkStagingFeeds(signAll(moved), builds, [release.publicPem])).toThrow(
      "The changed-installer staging feed: The Windows feed names https://clawtrate.dev/windows-trial/candidate/",
    );
  });

  it("#4005: writes, bundles, unbundles and checks from the command line", () => {
    const out = join(dir, "feeds");
    const printed: string[] = [];
    const args = [
      "--candidate",
      builds.candidate.installer,
      "--candidate-version",
      "0.3.1",
      "--predecessor",
      builds.predecessor.installer,
      "--predecessor-version",
      "0.3.0",
    ];
    expect(main(["feeds", out, ...args, "--release-date", DATE], {}, (t) => printed.push(t))).toBe(
      0,
    );
    for (const name of STAGING_NAMES) {
      const feed = readFileSync(join(out, `${name}.json`));
      writeFileSync(join(out, `${name}.json.sig`), signWindowsFeed(feed, release.privatePem));
    }
    expect(main(["bundle", out], {}, (t) => printed.push(t))).toBe(0);
    const input = printed.at(-1)!;
    const back = join(dir, "back");
    expect(main(["unbundle", back], { FEEDS: input }, () => {})).toBe(0);
    const key = join(dir, "release.pem");
    writeFileSync(key, release.publicPem);
    expect(main(["check", back, ...args, "--key", key], {}, (t) => printed.push(t))).toBe(0);
    expect(printed.at(-1)).toBe(
      "The candidate, changed-installer, older-version staging feeds are signed and name their installers.\n",
    );
  });
});

describe("the trial's result record", () => {
  const job = (name: string, id: number, conclusion = "success") => ({
    name,
    id,
    html_url: `https://github.com/x/actions/runs/202/job/${id}`,
    conclusion,
  });
  const record = (overrides: Partial<ResultRecord> = {}): ResultRecord => ({
    format: 1,
    workflow: ".github/workflows/windows-beta.yml",
    repository: "sidebandstudio/clawtrate",
    tag: "v0.3.1",
    commit: "a".repeat(40),
    candidate: "0.3.1",
    predecessor: null,
    run: { id: 101, attempt: 1, url: "https://github.com/x/actions/runs/101" },
    jobs: [],
    artifacts: [
      {
        name: "windows-installer-0.3.1-1",
        id: 77,
        digest: "sha256:" + "1".repeat(64),
        job: "Build the installer",
        attempt: 1,
      },
    ],
    installer: {
      name: "Clawtrate-0.3.1-win-x64.exe",
      size: 10,
      sha256: "e".repeat(64),
      sha512: "f",
    },
    installed: {
      version: "0.3.1",
      engineVersion: "0.3.1",
      track: "nightly",
      feedHost: "clawtrate.dev",
    },
    attestation: { id: "9", url: "https://github.com/sidebandstudio/clawtrate/attestations/9" },
    outcomes: Object.fromEntries(
      OUTCOMES.map((name) => [name, "not-run"]),
    ) as ResultRecord["outcomes"],
    verdict: "incomplete",
    ...overrides,
  });

  it("#4005: takes the candidate only from a build run's record whose installed app checked out", () => {
    expect(candidateFrom(record(), 101, 1)).toEqual({
      tag: "v0.3.1",
      version: "0.3.1",
      commit: "a".repeat(40),
      installer: record().installer,
      artifact: { name: "windows-installer-0.3.1-1", id: 77, digest: "sha256:" + "1".repeat(64) },
      build: { run: 101, attempt: 1 },
    });
    expect(() => candidateFrom(record(), 101, 2)).toThrow("is not run 101's attempt 2");
    expect(() => candidateFrom(record({ verdict: "failed" }), 101, 1)).toThrow("says failed");
    expect(() => candidateFrom(record({ installed: null }), 101, 1)).toThrow("says incomplete");
    expect(() =>
      candidateFrom(record({ workflow: ".github/workflows/other.yml" as never }), 101, 1),
    ).toThrow("is not a Windows beta build's");
  });

  const rows = (attempt: number, names: readonly Outcome[] = OUTCOMES) =>
    names.map((name) => ({
      id: attempt * 100 + OUTCOMES.indexOf(name),
      name: caseArtifact(name, attempt),
      digest: "sha256:" + String(OUTCOMES.indexOf(name)).repeat(64),
      run: 202,
    }));
  const attempts = (attempt: number, conclusion = (_name: string) => "success") => ({
    [String(attempt)]: OUTCOMES.map((name, index) =>
      job(caseJob(name), attempt * 10 + index, conclusion(name)),
    ),
  });
  const said = (outcome: (name: string) => string) => (id: number) => ({
    case: OUTCOMES[id % 100],
    outcome: outcome(OUTCOMES[id % 100]!),
  });
  const base = (cases: CaseResult[], inputs = "success") =>
    trialRecord({
      repository: "sidebandstudio/clawtrate",
      run: { id: 202, attempt: 1, url: "https://github.com/x/actions/runs/202" },
      candidate: candidateFrom(record(), 101, 1),
      predecessor: {
        tag: "v0.3.0",
        version: "0.3.0",
        source: "release v0.3.0",
        installer: { name: "Clawtrate-0.3.0-win-x64.exe", size: 9, sha256: "d".repeat(64) },
      },
      feeds: { candidate: "1", "changed-installer": "2", "older-version": "3" },
      inputs: { name: INPUTS_JOB, id: 1, attempt: 1, url: "u", conclusion: inputs },
      cases,
    });

  it("#4005: lists all five outcomes and passes only when all five passed", () => {
    const passed = caseResults(
      attempts(1),
      rows(1),
      202,
      1,
      said(() => "passed"),
    );
    const all = base(passed);
    expect(all.outcomes).toEqual(Object.fromEntries(OUTCOMES.map((name) => [name, "passed"])));
    expect(all.verdict).toBe("passed");
    expect(all.cases.map((each) => [each.case, each.job?.id, each.artifact?.id])).toEqual(
      OUTCOMES.map((name, index) => [name, 10 + index, 100 + index]),
    );
    // One case failed, one never ran, or the builds and feeds did not check out: failed.
    const busy = (name: string) => (name === "busy-upgrade" ? "failure" : "success");
    const one = caseResults(
      attempts(1, busy),
      rows(1),
      202,
      1,
      said((name) => (busy(name) === "success" ? "passed" : "failed")),
    );
    expect(base(one).verdict).toBe("failed");
    expect(base(one).outcomes["busy-upgrade"]).toBe("failed");
    const missing = caseResults(
      attempts(1),
      rows(1, OUTCOMES.slice(1)),
      202,
      1,
      said(() => "passed"),
    );
    expect(base(missing).outcomes["idle-upgrade"]).toBe("not-run");
    expect(base(missing).verdict).toBe("failed");
    expect(base(passed, "failure").verdict).toBe("failed");
  });

  it("#4005: a rerun with no result cannot reuse a previous pass", () => {
    const jobs = {
      ...attempts(1),
      "2": [job(caseJob("busy-upgrade"), 99, "failure")],
    };
    const cases = caseResults(
      jobs,
      rows(1),
      202,
      2,
      said(() => "passed"),
    );
    expect(base(cases).verdict).toBe("failed");
    expect(cases.find((each) => each.case === "busy-upgrade")).toMatchObject({
      outcome: "not-run",
      artifact: null,
      job: { id: 99, attempt: 2 },
    });
    expect(base(cases).outcomes["idle-upgrade"]).toBe("passed");
  });

  it("#4005: takes each case from its newest attempt, and refuses a result its job or artifact contradicts", () => {
    // Attempt 1 failed the busy upgrade; attempt 2 reran only that case, and it passed.
    const busy = (name: string) => (name === "busy-upgrade" ? "failure" : "success");
    const jobs = {
      ...attempts(1, busy),
      "2": [job(caseJob("busy-upgrade"), 99)],
    };
    const both = [
      ...rows(1),
      {
        id: 201,
        name: caseArtifact("busy-upgrade", 2),
        digest: "sha256:" + "9".repeat(64),
        run: 202,
      },
    ];
    const read = (id: number) =>
      id === 201
        ? { case: "busy-upgrade", outcome: "passed" }
        : {
            case: OUTCOMES[id % 100],
            outcome: busy(OUTCOMES[id % 100]!) === "success" ? "passed" : "failed",
          };
    const cases = caseResults(jobs, both, 202, 2, read);
    const busyCase = cases.find((each) => each.case === "busy-upgrade")!;
    expect(busyCase).toMatchObject({
      outcome: "passed",
      job: { id: 99, attempt: 2 },
      artifact: { id: 201 },
    });
    expect(cases.find((each) => each.case === "idle-upgrade")).toMatchObject({
      job: { attempt: 1 },
    });
    // A passed result from a job that failed, another case's file, or another run's artifact.
    expect(() =>
      caseResults(
        attempts(1, busy),
        rows(1),
        202,
        1,
        said(() => "passed"),
      ),
    ).toThrow("says passed, but its job ended failure");
    expect(() =>
      caseResults(attempts(1), rows(1), 202, 1, () => ({
        case: "idle-upgrade",
        outcome: "passed",
      })),
    ).toThrow("holds another case's result");
    const elsewhere = rows(1).map((row) => ({ ...row, run: 201 }));
    expect(
      base(
        caseResults(
          attempts(1),
          elsewhere,
          202,
          1,
          said(() => "passed"),
        ),
      ).verdict,
    ).toBe("failed");
  });
});

describe("the trial workflow", () => {
  const raw = readFileSync(
    new URL("../../../.github/workflows/windows-beta-trial.yml", import.meta.url),
    "utf8",
  );
  interface Step {
    name?: string;
    uses?: string;
    run?: string;
    with?: Record<string, unknown>;
  }
  interface Job {
    name: string;
    "runs-on": string;
    needs?: string[] | string;
    permissions?: Record<string, string>;
    strategy?: { matrix: { case: string[] } };
    steps: Step[];
  }
  const flow = (createRequire(import.meta.url)("js-yaml") as { load(text: string): unknown }).load(
    raw,
  ) as { on: object; permissions: object; env: Record<string, string>; jobs: Record<string, Job> };

  it("#4005: runs only by hand on hosted runners, publishes nothing and holds no key", () => {
    expect(Object.keys(flow.on)).toEqual(["workflow_dispatch"]);
    expect(flow.permissions).toEqual({ contents: "read" });
    expect(raw).not.toMatch(
      /gh release (create|upload|edit|delete)|--method (POST|PATCH|PUT|DELETE)|secrets\.|id-token|private\.pem|--key|windows-feed\.ts sign/,
    );
    for (const job of Object.values(flow.jobs)) {
      expect(["ubuntu-latest", "windows-2025"]).toContain(job["runs-on"]);
      expect(job.permissions?.contents ?? "read").toBe("read");
    }
  });

  it("#4005: tries only this workflow's attested builds from main, and feeds the release keys signed for them", () => {
    expect(flow.env).toEqual({
      SIGNER_WORKFLOW: "${{ github.repository }}/.github/workflows/windows-beta.yml",
      SOURCE_REF: "refs/heads/main",
    });
    const script = readFileSync(
      new URL("../../../.github/scripts/windows-trial-build.sh", import.meta.url),
      "utf8",
    );
    expect(script).toContain('".github/workflows/windows-beta.yml" main workflow_dispatch "$repo"');
    expect(script.indexOf('.verdict == "incomplete"')).toBeGreaterThan(0);
    expect(script.indexOf('.verdict == "incomplete"')).toBeLessThan(
      script.indexOf(".installer.name"),
    );
    expect(script).toContain(
      'gh attestation verify "$dir/$name" --repo "$repo" --signer-workflow "$SIGNER_WORKFLOW"',
    );
    expect(raw).toContain(
      'gh attestation verify "$dir/$name" --repo "$GITHUB_REPOSITORY" --signer-workflow "$SIGNER_WORKFLOW"',
    );
    // The feeds are checked against the release keys: the check names no key of its own.
    const feeds = flow.jobs.inputs!.steps.find((step) =>
      step.name?.startsWith("Check the staging feeds"),
    );
    expect(feeds?.run).toMatch(/windows-trial\.ts check "\$RUNNER_TEMP\/inputs" \\\n/);
    // The inputs are checked before any request names them.
    expect(flow.jobs.inputs!.steps[2]!.name).toBe("Check the inputs before any request names them");
  });

  it("#4005: runs each of the five cases on a runner of its own and records each by attempt", () => {
    const trial = flow.jobs.trial!;
    expect(trial.strategy?.matrix.case).toEqual([...OUTCOMES]);
    expect(trial.permissions).toEqual({ contents: "read" });
    expect(trial.steps.find((step) => step.name === "Run the case")?.run).toMatch(
      /^node e2e-packaged\/windows-beta\/trial\.ts --case /,
    );
    expect(trial.steps.at(-1)?.with?.name).toBe(
      "windows-trial-${{ matrix.case }}-${{ github.run_attempt }}",
    );
    expect(trial.name).toBe(caseJob("${{ matrix.case }}" as never));
    expect(flow.jobs.inputs!.name).toBe(INPUTS_JOB);
    expect(flow.jobs.record!.steps.at(-1)?.with?.name).toBe(
      "windows-beta-trial-result-${{ github.run_attempt }}",
    );
  });
});

// The Windows upgrade trial's staging feeds: written from the exact installers, signed away from
// the trial (here with keys made for the test), carried as one input and checked as the app reads
// them. No real key and no network.

import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPackage } from "@electron/asar";
import { minify, transformWithOxc } from "vite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ending,
  handedOver,
  identified,
  leftovers,
  parseMains,
  present,
  PRIVATE_FOLDER,
  privateFolders,
  runnerRefusal,
  same,
  stoppable,
  stopScript,
  type Ended,
  type Main,
} from "../../../e2e-packaged/windows-beta/app.ts";
import {
  followRestart,
  installerStart,
  lookScript,
  lookUntil,
  ordinaryProfile,
  parseLook,
  parseQuestions,
  pressScript,
  questionsScript,
  restartEndings,
  restartStates,
  row,
  runState,
  settled,
  summary,
  trialSwitches,
  walkWindow,
  withoutMarkers,
  type Asked,
  type Look,
  type Press,
  type Walk,
} from "../../../e2e-packaged/windows-beta/first-window.ts";
import {
  asksBeforeQuit,
  workingQuestion,
} from "../../../e2e-packaged/windows-beta/quit-question.ts";
import { feedReadBy, TWO_FILES_CASE } from "../../../e2e-packaged/windows-beta/staging.ts";
import { restartNoteOf } from "../../../packages/ui/src/live.ts";
import { sha512Base64 } from "../packaging/feed.ts";
import { OUTCOMES, type Outcome, type ResultRecord } from "../packaging/windows-beta.ts";
import { checkTrialRecord, TRIAL_RECORD_NAME, TRIAL_WORKFLOW } from "../packaging/trial-record.ts";
import { signWindowsFeed, WINDOWS_BETA_FEED_URL } from "../packaging/windows-feed.ts";
import {
  bundle,
  candidateFrom,
  caseArtifact,
  caseJob,
  caseResults,
  checkStagingFeeds,
  INPUTS_JOB,
  ONE_FILE_CASES,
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
  type TrialRecord,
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

  /** Each case's file as trial.ts writes it, where the predecessor runs `from` and all pass. */
  const reading = (from: string, spoil: (name: Outcome) => object = () => ({})) =>
    base(
      caseResults(attempts(1), rows(1), 202, 1, (id) => {
        const name = OUTCOMES[id % 100]!;
        const version = name === "older-version-refused" ? "0.3.1" : from;
        const one = "/updates/channel/beta/windows/feed.signed";
        const two = [one.replace("signed", "json"), one.replace("signed", "json.sig")];
        const read = version === "0.2.232" ? two : name === TWO_FILES_CASE ? [one, ...two] : [one];
        const { seen } = feedReadBy(name, version, read);
        return { case: name, outcome: "passed", feedRead: seen, ...spoil(name) };
      }),
    );

  it("#5499: the record says the one feed file is proven when both builds read it in every case that serves it", () => {
    expect([...ONE_FILE_CASES]).toEqual(OUTCOMES.filter((name) => name !== TWO_FILES_CASE));
    const all = reading("0.3.0");
    expect(all.verdict).toBe("passed");
    expect(all.oneFeedFile).toEqual({
      proven: true,
      cases: {
        "idle-upgrade": { version: "0.3.0", proven: true },
        "changed-installer-refused": { version: "0.3.0", proven: true },
        "bad-signature-refused": { version: "0.3.0", proven: true },
        "older-version-refused": { version: "0.3.1", proven: true },
      },
    });
    // The site takes the record as the trial writes it.
    const { tag, version, installer } = all.candidate;
    expect(() =>
      checkTrialRecord(Buffer.from(JSON.stringify(all)), { tag, version, installer }),
    ).not.toThrow();
  });

  it("#5499: a trial from an older build passes and proves nothing of the one feed file", () => {
    const old = reading("0.2.232");
    expect(old.verdict).toBe("passed");
    expect(old.oneFeedFile.proven).toBe(false);
    expect(old.oneFeedFile.cases["idle-upgrade"]).toEqual({ version: "0.2.232", proven: false });
    expect(old.oneFeedFile.cases["older-version-refused"].proven).toBe(true);
  });

  it.each(ONE_FILE_CASES)(
    "#5499: a %s case whose file does not say what its app read proves nothing",
    (missing) => {
      const record = reading("0.3.0", (name) => (name === missing ? { feedRead: undefined } : {}));
      expect(record.verdict).toBe("passed");
      expect(record.oneFeedFile.proven).toBe(false);
      expect(record.oneFeedFile.cases[missing]).toEqual({ version: null, proven: false });
    },
  );

  it("#5499: a case that failed proves nothing, also when its app read the one feed file", () => {
    const failed = reading("0.3.0", () => ({})).cases.map((each) =>
      each.case === "idle-upgrade" ? { ...each, outcome: "failed" as const } : each,
    );
    const { oneFeedFile } = base(failed);
    expect(oneFeedFile.proven).toBe(false);
    expect(oneFeedFile.cases["idle-upgrade"]).toEqual({ version: "0.3.0", proven: false });
  });

  it("#5499: writing the record of a failed trial ends with an error, so nothing attests it", () => {
    const write = (conclusion: string) => {
      const busy = (name: string) => (name === "busy-upgrade" ? conclusion : "success");
      for (const { id } of rows(1)) {
        const name = OUTCOMES[id % 100]!;
        mkdirSync(join(dir, String(id)), { recursive: true });
        writeFileSync(
          join(dir, String(id), "result.json"),
          JSON.stringify({ case: name, outcome: busy(name) === "success" ? "passed" : "failed" }),
        );
      }
      const { candidate, predecessor, feeds } = base([]);
      const [cases] = Object.values(attempts(1, busy));
      const out = join(dir, TRIAL_RECORD_NAME);
      const code = main(
        ["record", out],
        {
          GITHUB_REPOSITORY: "sidebandstudio/clawtrate",
          GITHUB_SERVER_URL: "https://github.com",
          GITHUB_RUN_ID: "202",
          GITHUB_RUN_ATTEMPT: "1",
          INPUTS_ATTEMPT: "1",
          CASES_DIR: dir,
          CANDIDATE: JSON.stringify(candidate),
          PREDECESSOR: JSON.stringify(predecessor),
          FEED_DIGESTS: JSON.stringify(feeds),
          JOBS_BY_ATTEMPT: JSON.stringify({ "1": [job(INPUTS_JOB, 1), ...cases!] }),
          ARTIFACT_ROWS: JSON.stringify(rows(1)),
        },
        () => {},
      );
      return { code, verdict: (JSON.parse(readFileSync(out, "utf8")) as TrialRecord).verdict };
    };
    expect(write("success")).toEqual({ code: 0, verdict: "passed" });
    expect(write("failure")).toEqual({ code: 1, verdict: "failed" });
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
      /gh release (create|upload|edit|delete)|--method (POST|PATCH|PUT|DELETE)|secrets\.|private\.pem|--key|windows-feed\.ts sign/,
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

  it("#5499: only a job that runs no code of the repository can attest, and only a passed record", () => {
    const { attest, record, ...others } = flow.jobs as Record<string, Job>;
    for (const job of [record!, ...Object.values(others)])
      for (const access of Object.values(job.permissions ?? {})) expect(access).toBe("read");
    expect(attest!.permissions).toEqual({
      "id-token": "write",
      attestations: "write",
    });
    // No condition of its own: it runs only when the record's job, which fails for a failed trial, passed.
    expect(attest!.needs).toBe("record");
    expect(attest!.if).toBeUndefined();
    expect(attest!.steps.map((step) => step.uses?.replace(/@.*/, "") ?? "run")).toEqual([
      "actions/download-artifact",
      "run",
      "actions/attest-build-provenance",
    ]);
    expect(attest!.steps[1]!.run).not.toMatch(/\b(node|pnpm|npm|npx|git|gh)\b/);
    // The exact bytes the record's job wrote, by the ID of the artifact it uploaded.
    expect(record!.outputs).toEqual({
      sha256: "${{ steps.record.outputs.sha256 }}",
      "artifact-id": "${{ steps.upload.outputs.artifact-id }}",
    });
    const written = record!.steps.find((step) => step.id === "record")!.run!;
    expect(written.indexOf(`windows-trial.ts record ${TRIAL_RECORD_NAME}\n`)).toBeGreaterThan(0);
    expect(written.indexOf(`sha256sum ${TRIAL_RECORD_NAME}`)).toBeGreaterThan(
      written.indexOf("windows-trial.ts record"),
    );
    expect(record!.steps.find((step) => step.id === "upload")?.with?.path).toBe(TRIAL_RECORD_NAME);
    expect(attest!.steps[0]!.with?.["artifact-ids"]).toBe(
      "${{ needs.record.outputs.artifact-id }}",
    );
    expect(attest!.steps[1]!.env).toEqual({ SHA256: "${{ needs.record.outputs.sha256 }}" });
    expect(attest!.steps[1]!.run).toContain(
      `test "$(sha256sum "$file" | cut -d' ' -f1)" = "$SHA256"`,
    );
    expect(attest!.steps[2]!.with).toEqual({ "subject-path": "${{ env.SUBJECT }}" });
    // The site's check names this file.
    expect(TRIAL_WORKFLOW).toBe(".github/workflows/windows-beta-trial.yml");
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

describe("the first window after the installer reopens the app", () => {
  const HELLO = "Hello from the scripted bot.";
  const VIEWS = {
    start: ["Close", "Fern, idle", "New bot"],
    bot: ["Close", "Fern, idle", "Fern's tasks", "Main", "Trial"],
    task: ["Close", "Fern, idle", "Fern's tasks", "Trial", "Say hello", HELLO],
  };
  type View = keyof typeof VIEWS;

  /**
   * A window as UI Automation reads it: the app's one window, answering, on the data folder, whose
   * bot opens to its tasks on a press and whose task opens to its messages. `over` changes what
   * each look sees; `views` what each view names.
   */
  function window(over: Partial<Look> = {}, views: Record<View, string[]> = VIEWS) {
    let view: View = "start";
    const presses: string[] = [];
    const look = async (press?: RegExp): Promise<Look> => {
      const names = views[view];
      const hit = press ? (names.find((name) => press.test(name)) ?? null) : null;
      if (press) presses.push(press.source);
      if (hit !== null) view = view === "start" ? "bot" : "task";
      return {
        windows: [{ className: "Chrome_WidgetWin_1", name: "Clawtrate" }],
        names,
        responding: true,
        held: true,
        pressed: hit,
        ...over,
      };
    };
    return { look, presses };
  }

  const walk = (look: Walk["look"], busy: Walk["busy"] = null) => {
    let clock = 0;
    return walkWindow({
      which: "the first window",
      look,
      bot: "Fern",
      task: "Trial",
      reply: HELLO,
      busy,
      limits: { show: 3, press: 2 },
      pause: 1,
      now: () => clock++,
      wait: async () => {},
    });
  };
  const failing = (seen: { what: string; ok: boolean }[]) =>
    seen.filter((each) => !each.ok).map((each) => each.what);

  it("#4005: passes a window on the upgrade's data folder that shows the bot, opens its task and answers", async () => {
    const { look, presses } = window();
    const seen = await walk(look);
    expect(seen.map((each) => [each.what, each.ok])).toEqual([
      ["the first window is the app's one window, answering", true],
      ["the first window is on the data folder the upgrade began with", true],
      ["the first window shows Fern, made before the update", true],
      ["the first window answers a press on Fern with its task Trial", true],
      ["the first window answers a press on Trial with its messages", true],
    ]);
    expect(presses).toEqual([row("Fern").source, row("Trial").source]);
  });

  it("#4005: fails when the first window is missing, and presses nothing", async () => {
    let looks = 0;
    const seen = await walk(async () => {
      looks += 1;
      throw new Error("Cannot find a process with the process identifier 4242.");
    });
    expect(failing(seen)).toEqual([
      "the first window is the app's one window, answering",
      "the first window is on the data folder the upgrade began with",
      "the first window shows Fern, made before the update",
    ]);
    // In fixed words: what PowerShell says can hold the script and its paths.
    expect(seen[0]!.seen).toEqual({ error: "the process is gone" });
    // It kept looking until its limit, then stopped: nothing was pressed.
    expect(looks).toBeGreaterThan(1);
    expect(seen).toHaveLength(3);
  });

  it("#4005: fails when the app has no window, an error dialog, another title or stops answering", async () => {
    const cases: [Partial<Look>, string][] = [
      [{ windows: [] }, "0 app windows are open, not one"],
      [
        {
          windows: [
            { className: "Chrome_WidgetWin_1", name: "Clawtrate" },
            { className: "#32770", name: "Error" },
          ],
        },
        "a dialog is open",
      ],
      // A message box it owns, which UI Automation puts under its window, and a dialog in the page.
      [{ dialogs: [{ kind: "window", name: "Clawtrate" }] }, "a dialog is open"],
      [{ dialogs: [{ kind: "page", name: "Something went wrong" }] }, "a dialog is open"],
      [
        { windows: [{ className: "Chrome_WidgetWin_1", name: "Clawtrate couldn't start" }] },
        "its window has another title",
      ],
      [{ responding: false }, "Windows says it is not responding"],
    ];
    for (const [over, fault] of cases) {
      const seen = await walk(window(over).look);
      expect(failing(seen)).toEqual([
        "the first window is the app's one window, answering",
        "the first window shows Fern, made before the update",
      ]);
      expect((seen[0]!.seen as { fault: string }).fault).toBe(fault);
    }
  });

  it("#4005: fails when the first window shows an empty data folder or another one", async () => {
    const empty = await walk(
      window({}, { ...VIEWS, start: ["Close", "Make your first bot", "New bot"] }).look,
    );
    expect(failing(empty)).toEqual(["the first window shows Fern, made before the update"]);
    expect(empty).toHaveLength(3);
    // Another app's data folder: the window may look right, but no app holds this one's.
    const elsewhere = await walk(window({ held: false }).look);
    expect(failing(elsewhere)).toEqual([
      "the first window is on the data folder the upgrade began with",
    ]);
    expect(elsewhere).toHaveLength(3);
  });

  it("#4005: fails a window that does not answer a press, or opens a task without its messages", async () => {
    const stuck = await walk(window({}, { ...VIEWS, bot: VIEWS.start }).look);
    expect(failing(stuck)).toEqual([
      "the first window answers a press on Fern with its task Trial",
    ]);
    const emptied = await walk(
      window({}, { ...VIEWS, task: ["Close", "Trial", "Say hello"] }).look,
    );
    expect(failing(emptied)).toEqual([
      "the first window answers a press on Trial with its messages",
    ]);
    // A dialog that opens after a press fails the step it opened in.
    let pressed = 0;
    const base = window();
    const dialog = await walk(async (press) => {
      const seen = await base.look(press);
      if (press) pressed += 1;
      return pressed < 1
        ? seen
        : { ...seen, windows: [...seen.windows, { className: "#32770", name: "Clawtrate" }] };
    });
    expect(failing(dialog)).toEqual([
      "the first window answers a press on Fern with its task Trial",
    ]);
  });

  it("#4005: a dialog the first window shows while it opens, or after a press, fails that step even once it has gone", async () => {
    /** `base`'s window, with `dialog` in the looks numbered `at`, counted from 0. */
    const flashing = (at: number[], dialog: Partial<Look>) => {
      const base = window();
      let looks = 0;
      return async (press?: RegExp) => {
        const seen = await base.look(press);
        return at.includes(looks++) ? { ...seen, ...dialog } : seen;
      };
    };
    // Each covers what the step waits for, so only a later, clean look shows it.
    const box = {
      windows: [
        { className: "Chrome_WidgetWin_1", name: "Clawtrate" },
        { className: "#32770", name: "Clawtrate couldn't start" },
      ],
      names: ["Clawtrate couldn't start", "OK"],
    };
    // A start that first asks for a first bot, as on an empty data folder, then shows the bot.
    const empty = {
      dialogs: [{ kind: "page", name: "Make your first bot" }],
      names: ["Close", "Make your first bot", "New bot"],
    };
    const owned = { dialogs: [{ kind: "window", name: "Clawtrate" }], names: ["Close"] };
    for (const dialog of [box, empty, owned]) {
      const opening = await walk(flashing([0], dialog));
      expect(failing(opening)).toEqual(["the first window is the app's one window, answering"]);
      // What was seen is the look with the dialog, not the clean one after it.
      expect((opening[0]!.seen as { fault: string }).fault).toBe("a dialog is open");
      expect(opening).toHaveLength(3);
    }
    // Look 0 is the first window, 1 the press on the bot, then its answers until one shows the task.
    const afterPress = await walk(flashing([2], box));
    expect(failing(afterPress)).toEqual([
      "the first window answers a press on Fern with its task Trial",
    ]);
    expect((afterPress.at(-1)!.seen as { fault: string }).fault).toBe("a dialog is open");
    // Look 2 shows the task, and 3 is the press on it, whose answer comes in look 4.
    const onPress = await walk(flashing([3], empty));
    expect(failing(onPress)).toEqual([
      "the first window answers a press on Trial with its messages",
    ]);
    // With no dialog in any look, the same window passes every step.
    expect(failing(await walk(flashing([], box)))).toEqual([]);
  });

  it("#4005: a step passes only on a real press, never because what it should show is already there", async () => {
    // Everything already shows, and nothing in the window can be pressed.
    const all = [...VIEWS.task, "Main"];
    const shown = await walk(window({ pressed: null }, { start: all, bot: all, task: all }).look);
    expect(failing(shown)).toEqual([
      "the first window answers a press on Fern with its task Trial",
    ]);
    expect(shown.at(-1)!.seen).toEqual({ error: "nothing it names could be pressed" });
    // The same window when its rows can be pressed: a reopened app may show its last task at once.
    const pressable = window({}, { start: all, bot: all, task: all });
    expect(failing(await walk(pressable.look))).toEqual([]);
    expect(pressable.presses).toEqual([row("Fern").source, row("Trial").source]);
    // A press the look says landed on something else.
    const elsewhere = await walk(window({ pressed: "New bot" }).look);
    expect(failing(elsewhere)).toEqual([
      "the first window answers a press on Fern with its task Trial",
    ]);
    // A press on the bot, then nothing to press for its task.
    const base = window();
    let presses = 0;
    const once = await walk(async (press) => {
      const seen = await base.look(press);
      if (press) presses += 1;
      return press && presses > 1 ? { ...seen, pressed: null } : seen;
    });
    expect(failing(once)).toEqual(["the first window answers a press on Trial with its messages"]);
  });

  it("#4005: a busy upgrade's first window fails on the run's own last words alone, or a run an agent took up again", async () => {
    const busy = { asked: "Please wait", states: restartStates("Fern") };
    // "Working on it." was in the task before the update: it says nothing of the restart.
    const stale = await walk(
      window({}, { ...VIEWS, task: [...VIEWS.task, "Please wait", "Working on it."] }).look,
      busy,
    );
    expect(failing(stale)).toEqual([
      "the first window shows the run that was going, with a state the engine gives it",
    ]);
    // On a person's own start the agents are real: a run picked up again would be real work.
    const resumed = await walk(
      window(
        {},
        {
          ...VIEWS,
          task: [
            ...VIEWS.task,
            "Please wait",
            "Fern picked up where it left off after the engine restarted.",
            "Fern stopped when Clawtrate restarted.",
          ],
        },
      ).look,
      busy,
    );
    expect(failing(resumed)).toEqual([
      "the first window shows the run that was going, with a state the engine gives it",
    ]);
    const stopped = await walk(
      window(
        {},
        {
          ...VIEWS,
          task: [...VIEWS.task, "Please wait", "Fern stopped when Clawtrate restarted."],
        },
      ).look,
      busy,
    );
    expect(failing(stopped)).toEqual([]);
    // An ending above the message whose run was going is an earlier run's.
    const earlier = await walk(
      window(
        {},
        {
          ...VIEWS,
          task: [
            ...VIEWS.task,
            "Fern couldn't continue after the engine restarted.",
            "Please wait",
            "Working on it.",
          ],
        },
      ).look,
      busy,
    );
    expect(failing(earlier)).toEqual([
      "the first window shows the run that was going, with a state the engine gives it",
    ]);
  });

  it("#4005: takes the restart's endings from the lines the interface draws", () => {
    const title = (outcome: string) =>
      restartNoteOf({ recovery: { outcome } } as never, "Fern")!.title;
    // An app from before #9527 had its own line for a run that was cut off part way.
    const before = "Fern couldn't continue after the engine restarted.";
    expect(title("unknown")).toBe(title("not-resumed"));
    expect(restartEndings("Fern")).toEqual([before, title("unknown")]);
    const states = restartStates("Fern");
    expect(states.test(title("unknown"))).toBe(true);
    expect(states.test(title("not-resumed"))).toBe(true);
    expect(states.test(title("resumed"))).toBe(false);
    expect(states.test("Working on it.")).toBe(false);
    expect(states.test("Ferny couldn't continue")).toBe(false);
    // The trial's own start reads the task's text the same way.
    expect(runState(`Say hello\n${before}`, "Fern")).toBe("unable-to-continue");
    expect(runState(`Working on it.\n${title("not-resumed")}`, "Fern")).toBe("stopped");
    expect(runState(`Working on it.\n${title("resumed")}`, "Fern")).toBe("resumed");
    expect(runState("Please wait\nWorking on it.", "Fern")).toBe("none");
    // A run with no recovery record, which an earlier engine's restart stop leaves, draws this line.
    const turn = readFileSync(
      new URL("../../../packages/ui/src/LiveTurn.tsx", import.meta.url),
      "utf8",
    );
    expect(turn).toContain("restart?.title ?? `${bot.name} stopped when Clawtrate restarted.`");
    // The trial's own start reads only what follows the message the run was for.
    const trial = readFileSync(
      new URL("../../../e2e-packaged/windows-beta/trial.ts", import.meta.url),
      "utf8",
    );
    expect(trial).toContain('const at = text.indexOf("Please wait");');
    expect(trial).toContain('at < 0 ? "none" : runState(text.slice(at), BOT)');
    // The first window's walk takes only those endings.
    expect(trial).toContain(
      'busy: busy ? { asked: "Please wait", states: restartStates(BOT) } : null',
    );
    // The run's message reached its agent before the update: the engine ends that run at the
    // restart, never carries it on in a start that isn't scripted.
    const upgrade = trial.slice(trial.indexOf("async function upgrade("));
    expect(upgrade.indexOf('getByText("Working on it.").waitFor')).toBeGreaterThan(0);
    expect(upgrade.indexOf('getByText("Working on it.").waitFor')).toBeLessThan(
      upgrade.indexOf('getByRole("button", { name: "Restart", exact: true })'),
    );
  });

  it("#4005: keeps paths, addresses, switches and long text out of a check's record", () => {
    const look: Look = {
      windows: [{ className: "#32770", name: "C:\\Users\\someone\\AppData failed" }],
      dialogs: [
        { kind: "page", name: "x".repeat(300) },
        { kind: "other", name: "" },
      ],
      names: [
        "Fern, idle",
        "C:\\Users\\someone\\.clawtrate-engine",
        "D:/a/_temp/trial",
        "someone@example.com",
        "Clawtrate.exe --user-data-dir=x",
        "https://example.com/x",
        ...Array.from({ length: 200 }, (_, index) => `Row ${index}`),
      ],
      responding: true,
      held: false,
      holders: [4242, 777],
      pressed: null,
    };
    const kept = summary(look) as {
      windows: { name: string }[];
      dialogs: { kind: string; name: string }[];
      names: string[];
      fault: string;
      holders: number;
    };
    expect(kept.windows[0]!.name).toBe("");
    expect(kept.dialogs[0]!.name).toHaveLength(80);
    expect(kept.dialogs[1]).toEqual({ kind: "other", name: "" });
    // How many held the lock, not which: another holder's ID is no business of the record.
    expect(kept.holders).toBe(2);
    expect(JSON.stringify(kept)).not.toContain("777");
    expect(kept.names.slice(0, 2)).toEqual(["Fern, idle", "Row 0"]);
    expect(kept.names).toHaveLength(60);
    expect(kept.fault).toBe("a dialog is open");
    expect(JSON.stringify(kept)).not.toMatch(/someone|_temp|--user|example/);
    // The trial's own checks keep no install location and no error's raw words.
    const trial = readFileSync(
      new URL("../../../e2e-packaged/windows-beta/trial.ts", import.meta.url),
      "utf8",
    );
    expect(trial.split("String(error)")).toHaveLength(2);
    expect(trial).toContain('kept(String(error).split("\\n")[0]!)');
    expect(trial.split("errorWords(error)")).toHaveLength(3);
    expect(trial).toContain(
      'check("the candidate installed in the same place", replaced.location === first.location);',
    );
    expect(trial).not.toMatch(/,\s*(?:first|installation\(\))\s*,?\s*\)/);
  });

  it("#4005: a busy upgrade's first window must show the message whose run was going, with its state", async () => {
    const busy = { asked: "Please wait", states: restartStates("Fern") };
    const going = [
      ...VIEWS.task,
      "Please wait",
      "Working on it.",
      "Fern couldn't continue after the engine restarted.",
    ];
    const shown = await walk(window({}, { ...VIEWS, task: going }).look, busy);
    expect(failing(shown)).toEqual([]);
    expect(shown.at(-1)!.what).toBe(
      "the first window shows the run that was going, with a state the engine gives it",
    );
    const lost = await walk(window().look, busy);
    expect(failing(lost)).toEqual(["the first window answers a press on Trial with its messages"]);
    const stateless = await walk(
      window({}, { ...VIEWS, task: [...VIEWS.task, "Please wait"] }).look,
      busy,
    );
    expect(failing(stateless)).toEqual([
      "the first window shows the run that was going, with a state the engine gives it",
    ]);
  });

  it("#4005: looks again through a moment the window does not answer, and not past its limit", async () => {
    const base = await window().look();
    const looks = (...responding: boolean[]) => {
      let at = 0;
      return async () => ({
        ...base,
        responding: responding[Math.min(at++, responding.length - 1)]!,
      });
    };
    let clock = 0;
    const pace = { pause: 1, now: () => clock++, wait: async () => {} };
    expect(settled(await lookUntil(looks(false, true), 10, settled, pace))).toBe(true);
    const stuck = await lookUntil(looks(false), 3, settled, pace);
    expect(settled(stuck)).toBe(false);
    expect(settled({ error: "gone" })).toBe(false);
    expect(settled({ ...base, held: false })).toBe(false);
  });

  it("#4005: reads only the reopened app's own windows, and its data folder's lock", () => {
    const script = lookScript(4242, "C:\\Users\\runner\\AppData\\Roaming\\O'Clawtrate");
    expect(script).toContain("$app = Get-Process -Id 4242");
    expect(script).toContain("PropertyCondition($ae::ProcessIdProperty, 4242)");
    expect(script).toContain("$ae::RootElement.FindAll($scope::Children, $own)");
    expect(script).toContain(
      "Join-Path 'C:\\Users\\runner\\AppData\\Roaming\\O''Clawtrate' 'lockfile'",
    );
    expect(script).toContain("$press = $null");
    expect(script).not.toMatch(/remote-debugging|DevTools|SetFocus|SendKeys/);
    // The lock file's holders, from the Restart Manager: this process and no other.
    expect(script).toContain("$holders = @([LockHolders]::Of($lock))");
    expect(script).toContain("$held = $holders.Count -eq 1 -and $holders[0] -eq 4242");
    expect(script).not.toMatch(/IO\.File\]::Open/);
    // The windows its window owns, read only when this process made them, and the dialogs in its
    // page, each looked for apart from the bounded walk, before it: a long page can't hide one.
    const owned = script.indexOf("$frame.FindAll($scope::Children, $window)");
    const inPage = script.indexOf("$frame.FindAll($scope::Descendants, $inPage)");
    const walked = script.indexOf("$all = $frame.FindAll($scope::Descendants, $own)");
    expect(owned).toBeGreaterThan(0);
    expect(inPage).toBeGreaterThan(owned);
    expect(walked).toBeGreaterThan(inPage);
    expect(script).toContain("[Windows.Automation.ControlType]::Window");
    expect(script).toContain(
      "if ($each.Current.ProcessId -eq 4242) { $kind = 'window'; $name = [string]$each.Current.Name }",
    );
    expect(script).toContain("$kind = 'other'");
    // A dialog in the page by the control type Chromium gives its role, not by a localized name,
    // and only an element with no window of its own, so an owned window isn't counted twice.
    expect(script).toContain(
      "$inPage = [Windows.Automation.AndCondition]::new([Windows.Automation.Condition[]]@($own, $window))",
    );
    expect(script).not.toContain("LocalizedControlType");
    expect(script).not.toContain("NotCondition");
    const handle = script.indexOf("if ([int]$each.Current.NativeWindowHandle -ne 0) { continue }");
    expect(handle).toBeGreaterThan(inPage);
    expect(handle).toBeLessThan(script.indexOf("$dialogs.Add([pscustomobject]@{ kind = 'page'"));
    expect(script.split("if ($dialogs.Count -ge 10) { break }")).toHaveLength(3);
    // The walk reads this process's elements alone, and at most 4000 of them.
    expect(script).not.toContain("TrueCondition");
    expect(script).toContain("[Math]::Min($all.Count, 4000)");
    // A press is Invoke, or Expand on a row that also opens a menu; a press that throws is none.
    const invoke = script.indexOf("$pattern.Invoke()");
    const expand = script.indexOf("$pattern.Expand()");
    expect(invoke).toBeGreaterThan(walked);
    expect(expand).toBeGreaterThan(invoke);
    expect(script).toContain(
      "$pattern.Current.ExpandCollapseState -ne [Windows.Automation.ExpandCollapseState]::Expanded",
    );
    expect(script.slice(invoke, script.indexOf("} catch {}", invoke))).toContain(
      "$pressed = $name",
    );
    expect(lookScript(4242, "C:\\p", row("Fern"))).toContain("$press = '^Fern(,|$)'");
  });

  it("#4005: takes PowerShell's one-item and empty lists as lists", () => {
    expect(
      parseLook(
        '{"windows":{"className":"Chrome_WidgetWin_1","name":"Clawtrate"},"names":"Fern","responding":true,"held":true,"pressed":null}',
      ),
    ).toEqual({
      windows: [{ className: "Chrome_WidgetWin_1", name: "Clawtrate" }],
      dialogs: [],
      names: ["Fern"],
      responding: true,
      held: true,
      holders: [],
      pressed: null,
    });
    // Windows PowerShell 5.1 can print a list it wrapped with its count.
    expect(
      parseLook(
        '{"windows":{"value":[{"className":"#32770","name":"Error"}],"Count":1},"dialogs":{"kind":"page","name":"Oops"},"names":{"value":["Fern","Trial"],"Count":2},"responding":true,"held":true,"holders":4242,"pressed":"Fern"}',
      ),
    ).toEqual({
      windows: [{ className: "#32770", name: "Error" }],
      dialogs: [{ kind: "page", name: "Oops" }],
      names: ["Fern", "Trial"],
      responding: true,
      held: true,
      holders: [4242],
      pressed: "Fern",
    });
    expect(parseLook('{"windows":[],"names":null,"responding":false,"held":false}')).toEqual({
      windows: [],
      dialogs: [],
      names: [],
      responding: false,
      held: false,
      holders: [],
      pressed: null,
    });
  });

  it("#4005: tells the installer's own start from one the trial drives, and starts as a person does", () => {
    const exe = '"C:\\Users\\runner\\AppData\\Local\\Programs\\clawtrate\\Clawtrate.exe"';
    expect(trialSwitches(`${exe} --updated`)).toEqual([]);
    expect(trialSwitches(exe)).toEqual([]);
    expect(trialSwitches(`${exe} --user-data-dir=C:\\p --remote-debugging-port=0`).sort()).toEqual([
      "remote-debugging-port",
      "user-data-dir",
    ]);
    expect(trialSwitches(`${exe} "--user-data-dir=C:\\a b"`)).toEqual(["user-data-dir"]);
    expect(trialSwitches(`${exe} --inspect-brk=9229`)).toEqual(["inspect-brk"]);
    // Windows takes a switch after -, / or --, in any case.
    expect(trialSwitches(`${exe} -remote-debugging-port=0`)).toEqual(["remote-debugging-port"]);
    expect(trialSwitches(`${exe} /inspect`)).toEqual(["inspect"]);
    expect(trialSwitches(`${exe} --USER-DATA-DIR=C:\\p`)).toEqual(["user-data-dir"]);
    expect(trialSwitches(`C:\\a/inspect\\Clawtrate.exe`)).toEqual([]);
    expect(
      withoutMarkers({
        CI: "true",
        ci: "1",
        VITEST: "",
        CLAWTRATE_AUTOMATED: "1",
        Path: "C:\\Windows",
        SystemRoot: "C:\\Windows",
        RUNNER_TEMP: "D:\\a\\_temp",
      }),
    ).toEqual({ Path: "C:\\Windows", SystemRoot: "C:\\Windows", RUNNER_TEMP: "D:\\a\\_temp" });
    expect(ordinaryProfile("C:\\Users\\runner\\AppData\\Roaming")).toBe(
      "C:\\Users\\runner\\AppData\\Roaming\\Clawtrate",
    );
    expect(["Fern", "Fern, working", "Fernando"].map((name) => row("Fern").test(name))).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("#4005: the upgrade cases read the window the installer opened before any start of the trial's own", () => {
    const trial = readFileSync(
      new URL("../../../e2e-packaged/windows-beta/trial.ts", import.meta.url),
      "utf8",
    );
    const between = (from: string, to: string) =>
      trial.slice(trial.indexOf(from), trial.indexOf(to));
    const upgrade = between("async function upgrade(", "async function refuse(");
    // The predecessor seeds the folder the installer's start keeps, and passes on no marker.
    expect(upgrade).toContain("open(first.location, profile, withoutMarkers(process.env))");
    const reopened = upgrade.indexOf('"the updated app reopened by itself"');
    const after = upgrade.indexOf("await afterReopen(");
    expect(reopened).toBeGreaterThan(0);
    expect(after).toBeGreaterThan(reopened);
    expect(after).toBeLessThan(upgrade.indexOf("open(replaced.location"));
    // Nothing between the reopen and that read starts the app or stops it.
    expect(upgrade.slice(reopened, after)).not.toMatch(
      /open\(|launch\(|startAsPerson\(|stop\w*\(|askToClose\(/,
    );
    const read = between("async function afterReopen(", "async function upgrade(");
    // Only a start positively the installer's is read and pressed.
    expect(read.indexOf("if (!theInstallers) return null;")).toBeGreaterThan(
      read.indexOf("installerStart(reopened.commandLine"),
    );
    expect(read.indexOf('await walk("the first window"')).toBeGreaterThan(
      read.indexOf("if (!theInstallers) return null;"),
    );
    expect(read.indexOf('await walk("the first window"')).toBeLessThan(
      read.indexOf("startAsPerson("),
    );
    // Nothing in a start that isn't scripted is sent or typed.
    expect(read).not.toMatch(/say\(|fill\(|press\("Enter"\)|send\(/);
    // It stops only by a process's ID and start time, never by a bare ID.
    expect(trial).not.toMatch(/stopPid|taskkill[^\n]*each\.pid/);
  });

  it("#4005: takes as the installer's start only the installed executable with --updated alone", () => {
    const exe = "C:\\Users\\runner\\AppData\\Local\\Programs\\clawtrate\\Clawtrate.exe";
    expect(installerStart(`"${exe}" --updated`, exe)).toBe(true);
    expect(installerStart(`${exe} --updated`, exe)).toBe(true);
    expect(installerStart(`"${exe.toUpperCase()}"  --updated `, exe)).toBe(true);
    for (const line of [
      "",
      "   ",
      `"${exe}"`,
      `"${exe}" --updated --remote-debugging-port=0`,
      `"${exe}" --updated -remote-debugging-port=0`,
      `"${exe}" --updated /inspect`,
      `"${exe}" --user-data-dir=C:\\p --updated`,
      `"${exe}" --UPDATED`,
      `"${exe}" "--updated"`,
      `"C:\\Other\\Clawtrate.exe" --updated`,
      `${exe}x --updated`,
      `"${exe}"--updated`,
    ])
      expect(installerStart(line, exe), line).toBe(false);
    expect(installerStart("--updated", "")).toBe(false);
  });

  it("#4005: a second open passes only when it started, ended by itself with 0 and left the first window alone", () => {
    const first: Main = { pid: 4242, started: "638700000000000000", commandLine: "" };
    const clean: Ended = { pid: 5151, code: 0, signal: null, failed: false };
    expect(handedOver(clean, [first], first)).toBe(true);
    for (const [ended, mains] of [
      [null, [first]],
      [{ ...clean, pid: undefined, failed: true, code: null }, [first]],
      // A start Node reports as failed, whatever else it says.
      [{ ...clean, failed: true }, [first]],
      [{ ...clean, pid: undefined }, [first]],
      [{ ...clean, pid: 0 }, [first]],
      [{ ...clean, pid: 4242 }, [first]],
      [{ ...clean, code: 1 }, [first]],
      [{ ...clean, code: -1 }, [first]],
      [{ ...clean, code: 3221225477 }, [first]],
      [{ ...clean, code: null, signal: "SIGTERM" }, [first]],
      [clean, []],
      [clean, [first, { ...first, pid: 5151 }]],
      // The first window's ID, now another process's.
      [clean, [{ ...first, started: "638700000000000001" }]],
      [clean, [{ ...first, started: "" }]],
    ] as [Ended | null, Main[]][])
      expect(handedOver(ended, mains, first), JSON.stringify([ended, mains])).toBe(false);
  });

  it("#4005: sees how a start of its own ended, or that it never started", async () => {
    const node = process.execPath;
    const ended = (args: string[], ms = 10_000) =>
      ending(
        spawn(node, args, { stdio: "ignore" }).on("error", () => {}),
        ms,
      );
    expect(await ended(["-e", "process.exit(0)"])).toMatchObject({
      code: 0,
      signal: null,
      failed: false,
    });
    expect((await ended(["-e", "process.exit(3)"]))!.code).toBe(3);
    const missing = spawn(join(dir, "no-such-program"), [], { stdio: "ignore" });
    missing.on("error", () => {});
    expect(await ending(missing, 10_000)).toEqual({
      pid: undefined,
      code: null,
      signal: null,
      failed: true,
    });
    const slow = spawn(node, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
    expect(await ending(slow, 200)).toBeNull();
    slow.kill();
    // One that ended before anyone asked.
    const quick = spawn(node, ["-e", "process.exit(0)"], { stdio: "ignore" });
    await new Promise((resolve) => quick.once("exit", resolve));
    expect((await ending(quick, 1000))!.code).toBe(0);
  });

  it("#4005: names a process by its ID and start time, and stops it only while it is still that one", () => {
    const main: Main = { pid: 4242, started: "638700000000000000", commandLine: "" };
    expect(identified(main)).toBe(true);
    expect(identified({ ...main, started: "" })).toBe(false);
    expect(same(main, { ...main })).toBe(true);
    expect(same(main, { ...main, started: "638700000000000001" })).toBe(false);
    expect(same({ ...main, started: "" }, { ...main, started: "" })).toBe(false);
    expect(
      parseMains(
        '[{"pid":4242,"started":"638700000000000000","commandLine":"x"},{"pid":0,"started":"1"},{"pid":"7"},null]',
      ),
    ).toEqual([main.pid].map((pid) => ({ ...main, pid, commandLine: "x" })));
    expect(parseMains('{"pid":7,"started":"","commandLine":null}')).toEqual([
      { pid: 7, started: "", commandLine: "" },
    ]);
    expect(parseMains("")).toEqual([]);
    const exe = "C:\\Programs\\O'Claw\\Clawtrate.exe";
    const script = stopScript(main, exe);
    // The handle first: from then on the ID can't name another process. Then who it is, then stop.
    const handle = script.indexOf("$null = $p.Handle");
    const who = script.indexOf("StartTime.ToUniversalTime().Ticks -ne 638700000000000000");
    expect(handle).toBeGreaterThan(0);
    expect(who).toBeGreaterThan(handle);
    expect(script).toContain("$p.Path -ne 'C:\\Programs\\O''Claw\\Clawtrate.exe'");
    expect(script.indexOf("taskkill.exe /PID 4242 /T /F")).toBeGreaterThan(who);
    expect(script).not.toMatch(/-Name|\/IM/);
    // An unknown start time matches no process.
    expect(stopScript({ ...main, started: "" }, exe)).toContain("Ticks -ne -1");
    // Asking it to close as a person does: the same checks first, then no force and no tree.
    const ask = stopScript(main, exe, true);
    expect(ask.slice(0, ask.indexOf("& taskkill"))).toBe(
      script.slice(0, script.indexOf("& taskkill")),
    );
    expect(ask).toContain("& taskkill.exe /PID 4242 | Out-Null");
    expect(ask).toContain("{ 'asked' } else { 'failed' }");
    expect(ask).not.toMatch(/\/F|\/T|'stopped'/);
  });

  it("#4005: stops a start of its own by its ID only until it has seen that start end", async () => {
    const node = process.execPath;
    const child = spawn(node, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
    expect(stoppable(child)).toBe(true);
    child.kill();
    await new Promise((resolve) => child.once("exit", resolve));
    expect(stoppable(child)).toBe(false);
    const quick = spawn(node, ["-e", "process.exit(0)"], { stdio: "ignore" });
    await new Promise((resolve) => quick.once("exit", resolve));
    expect(stoppable(quick)).toBe(false);
    const missing = spawn(join(dir, "no-such-program"), [], { stdio: "ignore" });
    await new Promise((resolve) => missing.once("error", resolve));
    expect(stoppable(missing)).toBe(false);
    // Every stop by a bare ID in the trial goes through that question; the rest hold a handle.
    const trial = readFileSync(
      new URL("../../../e2e-packaged/windows-beta/trial.ts", import.meta.url),
      "utf8",
    );
    const app = readFileSync(
      new URL("../../../e2e-packaged/windows-beta/app.ts", import.meta.url),
      "utf8",
    );
    for (const source of [trial, app]) {
      const before = source.split('spawnSync("taskkill.exe"').slice(0, -1);
      expect(before).toHaveLength(1);
      expect(before[0]!.trimEnd()).toMatch(/if \(stoppable\([\w.]+\)\)$/);
    }
    expect(trial).not.toMatch(/askToClose|\.\.\/windows\.ts/);
    expect(trial).toContain('const asked = stopOwned(location, main, true) === "asked";');
  });

  it("#4005: runs only on a GitHub-hosted Windows runner, in folders inside its temporary folder", () => {
    const env = {
      GITHUB_ACTIONS: "true",
      RUNNER_ENVIRONMENT: "github-hosted",
      RUNNER_OS: "Windows",
      RUNNER_TEMP: "D:\\a\\_temp",
    };
    const paths = ["D:\\a\\_temp\\download\\inputs", "D:\\a\\_temp\\trial"];
    expect(runnerRefusal("win32", env, paths)).toBeNull();
    expect(runnerRefusal("linux", env, paths)).toBe("not Windows");
    expect(runnerRefusal("win32", { ...env, GITHUB_ACTIONS: undefined }, paths)).toBe(
      "not GitHub Actions",
    );
    expect(runnerRefusal("win32", { ...env, RUNNER_ENVIRONMENT: "self-hosted" }, paths)).toBe(
      "not a GitHub-hosted runner",
    );
    expect(runnerRefusal("win32", { ...env, RUNNER_OS: "macOS" }, paths)).toBe(
      "not a Windows runner",
    );
    for (const temp of [undefined, "", "a\\_temp", "\\\\server\\share", "D:/a/_temp"])
      expect(runnerRefusal("win32", { ...env, RUNNER_TEMP: temp }, paths), temp).toBe(
        "the runner's temporary folder is not a drive path",
      );
    for (const path of [
      "trial",
      "D:\\a\\_temp",
      "D:\\a\\_temp\\..\\elsewhere",
      "D:\\a\\_temporary\\trial",
      "C:\\Users\\someone\\trial",
      "\\\\?\\D:\\a\\_temp\\trial",
      "D:\\a\\_temp/trial",
    ])
      expect(runnerRefusal("win32", env, [paths[0]!, path]), path).toBe(
        "its folders are not drive paths inside the runner's temporary folder",
      );
  });

  it("#4005: counts a link, a junction or a file in the way as something there", () => {
    const places = join(dir, "places");
    mkdirSync(places);
    // A link to nothing: a check that follows links would call it absent.
    symlinkSync(join(places, "nowhere"), join(places, "link"));
    writeFileSync(join(places, "file"), "");
    expect(present(join(places, "link"))).toBe(true);
    expect(present(join(places, "file"))).toBe(true);
    expect(present(join(places, "file", "under"))).toBe(true);
    expect(present(join(places, "none"))).toBe(false);
    const there = new Set(["D:\\held"]);
    expect(
      leftovers({ held: "D:\\held", free: "D:\\free", relative: "Clawtrate", blank: "" }, (path) =>
        there.has(path),
      ),
    ).toEqual(["held", "relative", "blank"]);
  });

  it("#4005: counts the private data folders an automated start leaves in each temporary folder", () => {
    // The name the app gives one (apps/desktop/src/setup/startup.ts).
    const startup = readFileSync(new URL("../src/setup/startup.ts", import.meta.url), "utf8");
    expect(startup).toContain(`mkdtempSync(join(tmpdir(), "${PRIVATE_FOLDER}"))`);
    const own = join(dir, "own-temp");
    const account = join(dir, "account-temp");
    mkdirSync(own);
    mkdirSync(account);
    writeFileSync(join(own, "clawtrate-other"), "");
    mkdirSync(join(own, "Clawtrate-refused-x"));
    expect(privateFolders([own, account])).toBe(0);
    // One in the account's folder, where a start the installer made may keep its temporary files.
    mkdirSync(join(account, `${PRIVATE_FOLDER}a1b2c3`));
    expect(privateFolders([own, account])).toBe(1);
    // A file or a link of that name counts too, and a folder named twice is counted once.
    writeFileSync(join(own, `${PRIVATE_FOLDER}file`), "");
    symlinkSync(join(own, "nowhere"), join(own, `${PRIVATE_FOLDER}link`));
    expect(privateFolders([own, account, own])).toBe(3);
    // A folder that can't be read fails the count rather than saying none.
    expect(() => privateFolders([own, join(dir, "no-such-folder")])).toThrow();
    // The trial counts in this run's temporary folder and the account's, from the account.
    const trial = readFileSync(
      new URL("../../../e2e-packaged/windows-beta/trial.ts", import.meta.url),
      "utf8",
    );
    expect(trial).toContain("[Environment]::GetEnvironmentVariable('TEMP', 'User')");
    expect(trial).toContain("[Environment]::GetEnvironmentVariable('TMP', 'User')");
    expect(trial).toContain("...list(account.temps).filter(");
    // Once before anything changes, after the first window, and after the later open.
    expect(trial.split("privateFolders(temps)")).toHaveLength(3);
    expect(trial.split("= privateFoldersNow();")).toHaveLength(3);
    expect(
      trial.indexOf('"no open as a person\'s own made a private data folder"'),
    ).toBeGreaterThan(trial.indexOf('await walk("the window of a later open"'));
  });

  it("#4005: changes nothing before it knows it is on a fresh GitHub-hosted Windows runner", () => {
    const trial = readFileSync(
      new URL("../../../e2e-packaged/windows-beta/trial.ts", import.meta.url),
      "utf8",
    );
    const refusal = trial.indexOf("runnerRefusal(process.platform, process.env, [inputs, out])");
    expect(refusal).toBeGreaterThan(0);
    expect(refusal).toBeLessThan(trial.indexOf("mkdirSync(out"));
    expect(refusal).toBeLessThan(trial.indexOf("readFileSync(join(inputs"));
    // The hosts file, the trusted roots and the server come only after `fresh` found nothing.
    expect(trial).toMatch(/const server = fresh\(\)\n {2}\? await stage\(\)/);
    const start = trial.indexOf("function fresh(");
    const fresh = trial.slice(start, trial.indexOf("\n}\n", start));
    expect(fresh).not.toMatch(/writeFileSync|appendFileSync|mkdirSync|install\(|launch\(|spawn/);
    for (const place of [
      "the account's ordinary data folder",
      "the background engine's folder",
      "the trial's own data folder",
      "an installation of Clawtrate",
      "a running Clawtrate",
      "a private data folder of an earlier start",
    ])
      expect(fresh).toContain(place);
    // The account's folders as the app finds them, from the account, not this process's variables.
    expect(fresh).toContain("[Environment]::GetFolderPath('ApplicationData')");
    expect(fresh).toContain("[Environment]::GetFolderPath('UserProfile')");
    expect(fresh).toContain("defaultServeHome(account.home)");
    expect(fresh).not.toMatch(/homedir\(\)|process\.env\.(APPDATA|USERPROFILE)/);
  });
});

describe("the question before a restart stops a working bot", () => {
  const STOP = "Quit and stop";
  const ASKS = "Fern is still working. Quit and stop it?";
  /** A task dialog of Electron's: its message is in the detail's place when it has no detail. */
  const box = (
    dialog: number,
    message: string,
    { buttons = [STOP, "Cancel"], detail = "", whole = true } = {},
  ): Asked => ({
    dialog,
    whole,
    texts: (detail
      ? [
          { id: "MainInstruction", text: message },
          { id: "ContentText", text: detail },
        ]
      : [{ id: "ContentText", text: message }]
    ).filter(({ text }) => text),
    buttons: buttons.map((name, index) => ({ id: 100 + index, name })),
    words: ["Clawtrate"],
  });
  const QUESTION = box(1, ASKS);
  const LOSS = "Quitting now will lose 1 unsent attachment.";
  const WORDS = `"${ASKS}" "Clawtrate", buttons "Quit and stop" "Cancel"`;
  const WORKING = "Fern was working, and Clawtrate 9.9.9";
  const IDLE = "nothing was running, and Clawtrate 9.9.9";
  const NOT_ASKED = `${WORKING} didn't ask before it restarted`;
  const OTHER = `Clawtrate 9.9.9 asked something other than "${ASKS}"`;
  const GONE = "Clawtrate 9.9.9's question went away before the trial answered it";
  const UNPRESSED = `"Quit and stop" in Clawtrate 9.9.9's question could not be pressed`;
  const PASSED = { what: `${WORKING} asked before it restarted`, ok: true, presses: [[1, 100]] };

  type Looks = (Asked[] | "fails" | "quits" | { quitting: Asked[] })[];

  /**
   * Follows a restart in which each look sees the next of `looks`, the last one again and again.
   * "quits" is an app that has quit by then, and `quitting` one that quits while that look reads
   * it. `press` is what each press gives. `times` is how long each look may take.
   */
  async function follow(
    looks: Looks,
    { asks = true, press = ["sent"] as (Press | "throws")[] } = {},
  ) {
    let at = 0;
    let clock = 0;
    let quit = false;
    const presses: [number, number][] = [];
    const times: number[] = [];
    const next = () => looks[Math.min(at, looks.length - 1)]!;
    const { what, ok } = await followRestart({
      version: "9.9.9",
      because: asks ? "Fern was working" : "nothing was running",
      question: asks ? workingQuestion("Fern") : null,
      look: async (ms) => {
        times.push(ms);
        const seen = next();
        at += 1;
        if (typeof seen === "string") throw new Error("the look failed");
        if (Array.isArray(seen)) return seen;
        quit = true;
        return seen.quitting;
      },
      press: async ({ dialog }, button) => {
        const did = press[Math.min(presses.length, press.length - 1)]!;
        presses.push([dialog, button]);
        if (did === "throws") throw new Error("the press failed");
        return did;
      },
      quit: () => quit,
      limits: { ask: 10, quit: 20 },
      now: () => clock,
      wait: async () => {
        clock += 1;
        quit ||= next() === "quits";
      },
    });
    return { what, ok, presses, times };
  }

  it("#8609: presses Quit and stop once when a bot works, also when the question comes late, and the restart goes on", async () => {
    expect(await follow([[QUESTION], [], "quits"])).toMatchObject(PASSED);
    expect(await follow([...Array<[]>(9).fill([]), [QUESTION], [], "quits"])).toMatchObject(PASSED);
    // An app that quits on the press, and looks that fail.
    expect(await follow([[QUESTION], "quits"])).toMatchObject(PASSED);
    expect(await follow(["fails", [QUESTION], "fails", "quits"])).toMatchObject(PASSED);
    // The buttons are found by name, whichever comes first.
    const turned = { ...QUESTION, buttons: QUESTION.buttons.toReversed() };
    expect(await follow([[turned], "quits"])).toMatchObject(PASSED);
    // The quit has its own time, from the answer on.
    expect(await follow([[QUESTION], ...Array<[]>(15).fill([]), "quits"])).toMatchObject(PASSED);
  });

  it("#8609: looks again at a question that is half drawn, and only at that one", async () => {
    const parts = [
      box(1, ""),
      box(1, "", { buttons: [] }),
      box(1, ASKS, { buttons: ["Cancel"] }),
      // A read that broke off can have missed a detail.
      box(1, ASKS, { whole: false }),
    ];
    for (const part of parts) {
      expect(await follow([[part], [QUESTION], [], "quits"])).toMatchObject(PASSED);
      expect(await follow([[part], [], "quits"])).toMatchObject({ what: GONE, presses: [] });
      expect(await follow([[part], "quits"])).toMatchObject({ what: GONE, presses: [] });
      const second = await follow([[part], [{ ...QUESTION, dialog: 2 }], "quits"]);
      expect(second).toMatchObject({ what: GONE, ok: false, presses: [] });
      const stays = await follow([[part]]);
      expect(stays).toMatchObject({ ok: false, presses: [] });
      expect(stays.what).toContain(OTHER);
      expect(stays.times).toHaveLength(5);
    }
  });

  it("#8609: fails with one line when a bot works and no question comes", async () => {
    const failed = { what: NOT_ASKED, ok: false, presses: [] };
    expect(await follow([[], "quits"])).toMatchObject(failed);
    expect(await follow([[]])).toMatchObject(failed);
    // Windows that can't be read say nothing of the question.
    expect(await follow(["fails"])).toMatchObject({
      ...failed,
      what: "the trial could not read what Clawtrate 9.9.9 asks",
    });
  });

  it("#8609: fails when a question comes though none may, says what it read, and presses nothing", async () => {
    expect(await follow([[], "quits"], { asks: false })).toMatchObject({
      what: `${IDLE} restarted without a question`,
      ok: true,
      presses: [],
    });
    const failed = { what: `${IDLE} asked all the same: ${WORDS}`, ok: false, presses: [] };
    expect(await follow([[QUESTION]], { asks: false })).toMatchObject(failed);
    // Also one that has gone, or whose app has quit, by the next look.
    expect(await follow([[QUESTION], [], "quits"], { asks: false })).toMatchObject(failed);
    expect(await follow([{ quitting: [QUESTION] }], { asks: false })).toMatchObject(failed);
    expect(await follow([[]], { asks: false })).toMatchObject({
      ...failed,
      what: "Clawtrate 9.9.9 didn't quit for the update within 0.02 seconds",
    });
  });

  it("#8609: ends at a question with other words or buttons, or a second dialog, also when the next look is fine", async () => {
    const others: [Asked[], string][] = [
      [[box(1, "Quit and lose changes on 1 page?")], '"Quit and lose changes on 1 page?"'],
      [[box(1, ASKS, { buttons: ["Quit"] })], 'buttons "Quit"'],
      [[box(1, ASKS, { buttons: [STOP, "Cancel", "Help"] })], '"Help"'],
      [[box(1, "Can't open C:\\Users\\someone")], '"words left out"'],
      // The right message with a detail under it, whole or with only the message drawn.
      [[box(1, ASKS, { detail: LOSS })], LOSS],
      [[{ ...QUESTION, texts: [{ id: "MainInstruction", text: ASKS }] }], ASKS],
      [[{ ...QUESTION, texts: [...QUESTION.texts, { id: "FootnoteText", text: LOSS }] }], LOSS],
      [[QUESTION, box(2, "Oops")], "; then "],
      [[box(2, "Oops"), QUESTION], "; then "],
      [[QUESTION, { ...QUESTION, dialog: 2 }], "; then "],
    ];
    const next: Looks[] = [[[QUESTION], "quits"], [[], "quits"], ["quits"]];
    for (const [asked, words] of others)
      for (const then of next) {
        const said = await follow([asked, ...then]);
        expect(said).toMatchObject({ ok: false, presses: [] });
        expect(said.what).toContain(OTHER);
        expect(said.what).toContain(words);
        expect(said.what).not.toContain("someone");
      }
    // The same window with other words by the next look, before a press reached it.
    const turned = await follow([[QUESTION], [box(1, ASKS, { detail: LOSS })], "quits"], {
      press: ["unsent"],
    });
    expect(turned).toMatchObject({ ok: false, presses: [[1, 100]] });
    expect(turned.what).toContain(LOSS);
  });

  it("#8609: fails when the question comes again after the answer", async () => {
    const again = `Clawtrate 9.9.9 asked again after "Quit and stop": ${WORDS}`;
    const second = { ...QUESTION, dialog: 2 };
    const failed = { what: again, ok: false, presses: [[1, 100]] };
    expect(await follow([[QUESTION], [], [second]])).toMatchObject(failed);
    expect(await follow([[QUESTION], [second], "quits"])).toMatchObject(failed);
    // Windows can give the second the first one's number.
    expect(await follow([[QUESTION], [], [QUESTION], "quits"])).toMatchObject(failed);
    // Also beside the first, which takes a moment to go.
    const both = await follow([[QUESTION], [QUESTION, second], "quits"]);
    expect(both).toMatchObject({ ok: false, presses: [[1, 100]] });
  });

  it("#8609: counts only a press the question took, and never presses it again after that", async () => {
    // It takes a moment to go.
    const slow = await follow([[QUESTION], [QUESTION], [QUESTION], [], "quits"]);
    expect(slow).toMatchObject(PASSED);
    expect(await follow([[QUESTION]])).toMatchObject({
      what: "Clawtrate 9.9.9 didn't quit for the update within 0.02 seconds",
      ok: false,
      presses: [[1, 100]],
    });
  });

  it("#8609: presses again only after a press that was never sent, and fails after one that may have reached the question", async () => {
    const ways: Looks[] = [[[], "quits"], ["quits"], [[{ ...QUESTION, dialog: 2 }]]];
    // Windows doesn't say that it was taken, or the call ended without an answer.
    for (const press of ["unclear", "throws", "" as string as Press] as const)
      for (const then of [...ways, [[QUESTION], [QUESTION], "quits"] as Looks])
        expect(await follow([[QUESTION], ...then], { press: [press, "sent"] })).toMatchObject({
          what: `it is uncertain whether "Quit and stop" in Clawtrate 9.9.9's question was pressed`,
          ok: false,
          presses: [[1, 100]],
        });
    const twice = [
      [1, 100],
      [1, 100],
    ];
    const tried = await follow([[QUESTION], [QUESTION], [QUESTION], "quits"], {
      press: ["unsent", "sent"],
    });
    expect(tried).toMatchObject({ ...PASSED, presses: twice });
    // One that was never sent answers nothing, however the question went.
    for (const then of ways) {
      const said = await follow([[QUESTION], [QUESTION], ...then], { press: ["unsent"] });
      expect(said).toMatchObject({ what: GONE, ok: false, presses: twice });
    }
    const never = await follow([[QUESTION]], { press: ["unsent"] });
    expect(never).toMatchObject({ what: UNPRESSED, ok: false });
  });

  it("#8609: presses nothing in an app that has quit, or in a question that went or changed since it was read", async () => {
    const quit = await follow([{ quitting: [QUESTION] }]);
    expect(quit).toMatchObject({ what: GONE, ok: false, presses: [] });
    const gone = await follow([[QUESTION], [], "quits"], { press: ["gone"] });
    expect(gone).toMatchObject({ what: GONE, ok: false });
    const changed = await follow([[QUESTION], [QUESTION], "quits"], { press: ["changed", "sent"] });
    expect(changed).toMatchObject({
      what: "Clawtrate 9.9.9's question changed before the trial answered it",
      ok: false,
      presses: [[1, 100]],
    });
  });

  it("#8609: a look takes no longer than is left, and an app that quits during the last one has quit", async () => {
    expect((await follow([[]])).times).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 1]);
    const last = (fails: number) =>
      follow([[QUESTION], ...Array<"fails">(fails).fill("fails"), "quits"]);
    expect(await last(20)).toMatchObject(PASSED);
    expect(await last(21)).toMatchObject({ ok: false, presses: [[1, 100]] });
    const asked = Array<"fails">(11).fill("fails");
    expect(await follow([...asked, "quits"])).toMatchObject({ what: NOT_ASKED, ok: false });
  });

  it("#8609: reads from the older version's own files whether it asks, and never guesses", async () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-trial-asks-"));
    const main = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
    const at = main.indexOf("async function showWindowsQuit(");
    const asks = main.slice(at, main.indexOf("\n}\n", at) + 3);
    /** The app's own function that asks, as a build writes it. */
    const built = async () => {
      const { code } = await transformWithOxc(`export ${asks}`, "asks.ts");
      return (await minify("asks.js", code)).code;
    };
    try {
      const installed = async (name: string, main: string) => {
        mkdirSync(join(dir, name, "app", "out", "main"), { recursive: true });
        writeFileSync(join(dir, name, "app", "out", "main", "index.js"), main);
        mkdirSync(join(dir, name, "resources"));
        await createPackage(join(dir, name, "app"), join(dir, name, "resources", "app.asar"));
        return join(dir, name);
      };
      const words = "let b=[`Keep working`,`Quit and stop`,`Cancel`];";
      expect(asksBeforeQuit(await installed("before", words))).toBe(false);
      expect(asksBeforeQuit(await installed("since", `${words}${await built()}`))).toBe(true);
      // Another dialog's use of the option says nothing of this question.
      for (const [name, other] of [
        ["off", "o={noLink:!1,signal:s}"],
        ["other", "o={noLink:!0,title:t}"],
      ] as const)
        expect(asksBeforeQuit(await installed(name, `${words}${other}`))).toBe(false);
      const unknown = await installed("unknown", await built());
      expect(() => asksBeforeQuit(unknown)).toThrow("no words for a quit");
      expect(() => asksBeforeQuit(join(dir, "nowhere"))).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The app's code has that option in the Windows question and nowhere else.
    expect(asks).toContain("noLink: true");
    const src = new URL("../src/", import.meta.url);
    const uses = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((path) => /\.tsx?$/.test(path))
      .flatMap(
        (path) =>
          readFileSync(new URL(path.replaceAll("\\", "/"), src), "utf8").match(/\bnoLink\b/g) ?? [],
      );
    expect(uses).toHaveLength(1);
  });

  it("#8609: takes the question's words from the app, and reads and presses only the predecessor's own dialog", () => {
    expect(workingQuestion("Fern")).toEqual({
      message: ASKS,
      detail: "",
      press: STOP,
      stay: "Cancel",
    });
    const asker = { pid: 4242, started: "638", exe: "C:\\It's\\Clawtrate.exe" };
    const look = questionsScript(asker);
    const press = pressScript(asker, QUESTION, 100);
    for (const script of [look, press]) {
      // Held open and named by its start and executable before anything of it is read.
      const held = script.indexOf("$null = $p.Handle");
      expect(held).toBeGreaterThan(script.indexOf("$p = Get-Process -Id 4242"));
      const named = script.indexOf(".Ticks -ne 638 -or");
      expect(named).toBeGreaterThan(held);
      expect(script).toContain("$p.Path -ne 'C:\\It''s\\Clawtrate.exe'");
      const reads = script.indexOf("PropertyCondition($ae::ProcessIdProperty, 4242)");
      expect(reads).toBeGreaterThan(named);
      expect(script).not.toMatch(/TrueCondition|SetForegroundWindow|SetFocus|SendKeys|Invoke\(/);
    }
    // A start that can't be named matches no process.
    expect(questionsScript({ ...asker, started: "" })).toContain(".Ticks -ne -1 -or");
    // The dialog is read again, and must say the same alone, right before the press.
    const again = press.indexOf("$whole = $true");
    const alone = press.indexOf("if ($questions.Count -ne 1 -or $one.dialog -ne 1) { 'changed'");
    const same = press.indexOf(
      `-cne 'ContentText=${ASKS}\n100=Quit and stop\n101=Cancel') { 'changed'; exit 0 }`,
    );
    const click = press.indexOf("[DialogPress]::Click([IntPtr]1, 4242, 100)");
    expect([again, alone, same, click].every((at) => at > 0)).toBe(true);
    expect([again, alone, same, click]).toEqual(
      [again, alone, same, click].toSorted((a, b) => a - b),
    );
    expect(press).toContain('if (!Open(dialog, process)) return "gone";');
    // Only what ends before the send says that nothing was sent.
    expect(press.indexOf("if (-not $one.whole) { 'unsent'; exit 0 }")).toBeLessThan(click);
    expect(press.match(/unsent/g)).toHaveLength(1);
    expect(press).toMatch(/SendMessageTimeout\(dialog, 0x0466.+\n\s+\? "sent" : "unclear";/);
    // PowerShell can print a list of one as that one.
    expect(
      parseQuestions(
        '{"questions":{"dialog":77,"whole":true,"texts":{"id":"ContentText","text":"Hello"},"buttons":{"id":100,"name":"Cancel"},"words":"Clawtrate"}}',
      ),
    ).toEqual([
      {
        dialog: 77,
        whole: true,
        texts: [{ id: "ContentText", text: "Hello" }],
        buttons: [{ id: 100, name: "Cancel" }],
        words: ["Clawtrate"],
      },
    ]);
    expect(parseQuestions('{"questions":[]}')).toEqual([]);
  });

  it("#8609: an upgrade must be asked only for a bot at work in a version that asks, and ends when that fails", () => {
    const trial = readFileSync(
      new URL("../../../e2e-packaged/windows-beta/trial.ts", import.meta.url),
      "utf8",
    );
    const upgrade = trial.slice(
      trial.indexOf("async function upgrade("),
      trial.indexOf("async function refuse("),
    );
    // Read while the older version's files are still there.
    const read = upgrade.indexOf("const asks = asksBeforeQuit(first.location)");
    expect(read).toBeGreaterThan(upgrade.indexOf("install(join(inputs"));
    expect(read).toBeLessThan(upgrade.indexOf("await open(first.location"));
    expect(upgrade).toContain("question: busy && asks ? workingQuestion(BOT) : null,");
    // Its process is named while it runs, and every read and press is bound to it and to the time left.
    const named = upgrade.indexOf("const asker = askerOf(first.location, main);");
    expect(named).toBeGreaterThan(upgrade.indexOf("await open(first.location"));
    expect(named).toBeLessThan(upgrade.indexOf('name: "Restart"'));
    expect(upgrade).toContain("powershellAsync(questionsScript(asker), ms)");
    expect(upgrade).toContain("powershellAsync(pressScript(asker, asked, button), ms)");
    expect(upgrade).toContain("quit: () => !stoppable(child),");
    const ends = upgrade.indexOf("if (!restarted.ok) return stop(opened.running);");
    expect(ends).toBeGreaterThan(upgrade.indexOf("check(restarted.what, restarted.ok"));
    expect(ends).toBeLessThan(upgrade.indexOf('"the installer to finish"'));
  });
});

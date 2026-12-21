// The Windows beta workflow: which published beta it builds, what it takes the installer to be,
// the result record it leaves, and the workflow's own guards. GitHub's answers are stand-ins and
// the keys are made here.

import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BETA_FEED_URL, makeLatestMac, releaseFolder } from "../packaging/beta-files.ts";
import { feedFingerprint } from "../packaging/candidate-addresses.ts";
import { sha512Base64 } from "../packaging/feed.ts";
import {
  installerFacts,
  OUTCOMES,
  resultRecord,
  SELECT_FILES,
  selectRelease,
  type ResultRecord,
} from "../packaging/windows-beta.ts";
import { WINDOWS_BETA_FEED_URL } from "../packaging/windows-feed.ts";

const VERSION = "0.2.160";
const TAG = `v${VERSION}`;
const COMMIT = "a".repeat(40);
const keys = generateKeyPairSync("ed25519");
const KEY = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
const other = generateKeyPairSync("ed25519");

function betaFiles(change: { feed?: Record<string, unknown>; engineVersion?: string } = {}) {
  const url = (key: string) => `${releaseFolder(TAG)}Clawtrate-${VERSION}-${key}.zip`;
  const sha = "b".repeat(64);
  const feed = JSON.stringify({
    format: 1,
    track: "nightly",
    version: VERSION,
    releaseDate: "2026-12-21T06:20:20.000Z",
    files: {
      "mac-arm64": { url: url("mac-arm64"), size: 100, sha512: "c".repeat(86) + "==" },
      "mac-x64": { url: url("mac-x64"), size: 100, sha512: "c".repeat(86) + "==" },
    },
    buildFeed: BETA_FEED_URL,
    ...change.feed,
  });
  const latest = JSON.stringify(
    makeLatestMac(VERSION, "TEAMID1234", {
      "mac-arm64": { url: url("mac-arm64"), sha256: sha },
      "mac-x64": { url: url("mac-x64"), sha256: sha },
      "win-x64": undefined,
    }),
  );
  const engine = Buffer.from(
    JSON.stringify({ format: 1, version: change.engineVersion ?? VERSION, files: {} }),
  );
  return {
    "feed.json": Buffer.from(feed),
    "latest-mac.json": Buffer.from(latest),
    "engine-feed.json": engine,
    "engine-feed.json.sig": Buffer.from(
      sign(null, engine, keys.privateKey).toString("base64") + "\n",
    ),
  };
}

function releaseRow(files: Record<string, Buffer>, extra: Record<string, unknown> = {}) {
  return {
    tag_name: TAG,
    draft: false,
    prerelease: true,
    target_commitish: COMMIT,
    assets: Object.entries(files).map(([name, body]) => ({
      name,
      state: "uploaded",
      digest: `sha256:${createHash("sha256").update(body).digest("hex")}`,
    })),
    ...extra,
  };
}

describe("which beta the Windows build takes", () => {
  it("#4005: builds from a published three-number beta's tag and commit, with its Mac date and team", () => {
    const files = betaFiles();
    expect(
      selectRelease({ tag: TAG, commit: COMMIT, release: releaseRow(files), files, keys: [KEY] }),
    ).toEqual({
      version: VERSION,
      commit: COMMIT,
      epoch: String(Date.parse("2026-12-21T06:20:20.000Z") / 1000),
      team: "TEAMID1234",
    });
    expect(SELECT_FILES).toEqual(Object.keys(files));
  });

  it.each([
    ["a draft", { draft: true }, "is not a published prerelease"],
    ["a full release", { prerelease: false }, "is not a published prerelease"],
    ["another commit", { target_commitish: "main" }, "was released from main"],
    ["another tag", { tag_name: "v0.2.161" }, "is not the release's tag"],
  ])("#4005: refuses %s", (_name, extra, message) => {
    const files = betaFiles();
    expect(() =>
      selectRelease({
        tag: TAG,
        commit: COMMIT,
        release: releaseRow(files, extra),
        files,
        keys: [KEY],
      }),
    ).toThrow(message);
  });

  it("#4005: refuses a dated tag, a changed file, an unsigned engine feed and a build for another feed", () => {
    const files = betaFiles();
    const select = (options: Partial<Parameters<typeof selectRelease>[0]>) => () =>
      selectRelease({
        tag: TAG,
        commit: COMMIT,
        release: releaseRow(files),
        files,
        keys: [KEY],
        ...options,
      });
    expect(select({ tag: "v0.1.1-beta.20261211.6" })).toThrow("not a three-number beta tag");
    expect(select({ commit: "HEAD" })).toThrow("does not name a full commit");
    expect(select({ files: { ...files, "feed.json": Buffer.from("{}") } })).toThrow(
      "does not carry feed.json as GitHub's digest names it",
    );
    expect(
      select({ keys: [other.publicKey.export({ type: "spki", format: "pem" }).toString()] }),
    ).toThrow("an engine feed no release key signed");
    const elsewhere = betaFiles({
      feed: { buildFeed: "https://clawtrate.dev/updates/beta/feed.json" },
    });
    expect(select({ files: elsewhere, release: releaseRow(elsewhere) })).toThrow(
      `does not record a build that reads ${BETA_FEED_URL}`,
    );
    const engine = betaFiles({ engineVersion: "0.2.159" });
    expect(select({ files: engine, release: releaseRow(engine) })).toThrow(
      "an engine feed for another version",
    );
  });
});

describe("the built installer", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "clawtrate-windows-beta-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function build(receipt: Record<string, unknown> = {}) {
    const name = `Clawtrate-${VERSION}-win-x64.exe`;
    writeFileSync(join(dir, name), "installer");
    writeFileSync(
      join(dir, "win-x64.json"),
      JSON.stringify({
        commit: COMMIT,
        name,
        sha512: sha512Base64(join(dir, name)),
        feedAddresses: { stable: null, nightly: feedFingerprint(WINDOWS_BETA_FEED_URL) },
        ...receipt,
      }),
    );
    return name;
  }

  it("#4005: is the one installer, from the beta's commit, reading the Windows Beta feed alone", () => {
    const name = build();
    expect(installerFacts(dir, VERSION, COMMIT)).toEqual({
      name,
      size: 9,
      sha256: createHash("sha256").update("installer").digest("hex"),
      sha512: createHash("sha512").update("installer").digest("base64"),
    });
  });

  it.each([
    ["another commit", { commit: "b".repeat(40) }, "was built from"],
    [
      "a Stable feed as well",
      { feedAddresses: { stable: "x", nightly: feedFingerprint(WINDOWS_BETA_FEED_URL) } },
      "alone",
    ],
    [
      "the Mac Beta feed",
      { feedAddresses: { stable: null, nightly: feedFingerprint(BETA_FEED_URL) } },
      "alone",
    ],
    ["another installer's digest", { sha512: "d".repeat(86) + "==" }, "names another installer"],
  ])("#4005: is refused when its receipt names %s", (_name, receipt, message) => {
    build(receipt);
    expect(() => installerFacts(dir, VERSION, COMMIT)).toThrow(message);
  });

  it("#4005: is refused beside another installer", () => {
    build();
    writeFileSync(join(dir, "Clawtrate-0.2.159-win-x64.exe"), "old");
    expect(() => installerFacts(dir, VERSION, COMMIT)).toThrow("alone in");
  });
});

describe("the result record", () => {
  const installer = {
    name: `Clawtrate-${VERSION}-win-x64.exe`,
    size: 1234,
    sha256: "e".repeat(64),
    sha512: "f".repeat(86) + "==",
  };
  const base: Parameters<typeof resultRecord>[0] = {
    repository: "sidebandstudio/clawtrate",
    tag: TAG,
    commit: COMMIT,
    candidate: VERSION,
    predecessor: null,
    run: {
      id: 101,
      attempt: 2,
      url: "https://github.com/sidebandstudio/clawtrate/actions/runs/101",
    },
    jobs: [
      {
        name: "Check the published beta",
        id: 1,
        url: "https://github.com/x/job/1",
        conclusion: "success",
      },
      {
        name: "Build and attest the installer",
        id: 2,
        url: "https://github.com/x/job/2",
        conclusion: "success",
      },
    ],
    artifacts: [
      { name: `windows-installer-${VERSION}`, id: 77, digest: "sha256:" + "1".repeat(64) },
    ],
    installer,
    attestation: { id: "9", url: "https://github.com/sidebandstudio/clawtrate/attestations/9" },
    outcomes: Object.fromEntries(
      OUTCOMES.map((name) => [name, "not-run"]),
    ) as ResultRecord["outcomes"],
  };

  it("#4005: names the versions, tag, commit, run, jobs, artifacts, installer and five outcomes", () => {
    const record = resultRecord(base);
    expect(record).toEqual({
      format: 1,
      workflow: ".github/workflows/windows-beta.yml",
      ...base,
      verdict: "incomplete",
    });
    expect(OUTCOMES).toEqual([
      "idle-upgrade",
      "busy-upgrade",
      "changed-installer-refused",
      "bad-signature-refused",
      "older-version-refused",
    ]);
  });

  it("#4005: passes only when every outcome passed and every job succeeded", () => {
    const all = (result: string) =>
      Object.fromEntries(OUTCOMES.map((name) => [name, result])) as ResultRecord["outcomes"];
    expect(resultRecord({ ...base, outcomes: all("passed") }).verdict).toBe("passed");
    expect(
      resultRecord({ ...base, outcomes: { ...all("passed"), "busy-upgrade": "failed" } }).verdict,
    ).toBe("failed");
    expect(
      resultRecord({
        ...base,
        outcomes: all("passed"),
        jobs: [{ ...base.jobs[0]!, conclusion: "failure" }],
      }).verdict,
    ).toBe("failed");
  });

  it.each([
    ["another version than its tag", { candidate: "0.2.159" }, "another version than its tag"],
    ["no artifact", { artifacts: [] }, "no artifact IDs"],
    [
      "one artifact twice",
      { artifacts: [base.artifacts[0]!, { ...base.artifacts[0]!, id: 78 }] },
      "names one artifact twice",
    ],
    [
      "another installer",
      { installer: { ...installer, name: "Clawtrate-0.2.159-win-x64.exe" } },
      "another installer",
    ],
    ["no attestation", { attestation: { id: "", url: "" } }, "no attestation"],
    ["a missing outcome", { outcomes: { "idle-upgrade": "passed" } }, "must give exactly"],
    ["no jobs", { jobs: [] }, "no job IDs"],
  ] as const)("#4005: is refused with %s", (_name, change, message) => {
    expect(() => resultRecord({ ...base, ...(change as object) })).toThrow(message);
  });
});

describe("the workflow", () => {
  const raw = readFileSync(
    new URL("../../../.github/workflows/windows-beta.yml", import.meta.url),
    "utf8",
  );
  interface Step {
    id?: string;
    name?: string;
    uses?: string;
    run?: string;
    with?: Record<string, unknown>;
  }
  interface Job {
    "runs-on": string;
    needs?: string[];
    env: Record<string, string>;
    permissions?: Record<string, string>;
    steps: Step[];
  }
  const yaml = createRequire(import.meta.url)("js-yaml") as {
    load: (text: string) => { on: object; permissions: object; jobs: Record<string, Job> };
  };
  const flow = yaml.load(raw);

  it("#4005: runs only by hand, reads the repository, and publishes nothing", () => {
    expect(Object.keys(flow.on)).toEqual(["workflow_dispatch"]);
    expect(flow.permissions).toEqual({ contents: "read" });
    for (const job of Object.values(flow.jobs))
      expect(job.permissions?.contents ?? "read").toBe("read");
    expect(raw).not.toMatch(
      /gh release (create|upload|edit|delete)|--method (POST|PATCH|PUT|DELETE)|secrets\./,
    );
    expect(raw).not.toMatch(/self-hosted/);
    for (const job of Object.values(flow.jobs))
      expect(["ubuntu-latest", "windows-2025"]).toContain(job["runs-on"]);
  });

  it("#4005: builds at the beta's commit with the Windows Beta feed alone and the engine's version", () => {
    const build = flow.jobs.build!;
    expect(build.env.CLAWTRATE_NIGHTLY_UPDATE_FEED_URL).toBe(WINDOWS_BETA_FEED_URL);
    expect(raw).not.toMatch(/^ *CLAWTRATE_UPDATE_FEED_URL:/m);
    expect(raw).toContain('test -z "${CLAWTRATE_UPDATE_FEED_URL:-}"');
    expect(build.env.CLAWTRATE_ENGINE_VERSION).toBe("${{ needs.select.outputs.version }}");
    const checkouts = build.steps.filter((step: Step) =>
      step.uses?.startsWith("actions/checkout@"),
    );
    const checkout = checkouts[0]!;
    expect(checkout.with?.ref).toBe("${{ needs.select.outputs.commit }}");
    // The workflow's own checks run from its own commit, beside the build, never instead of it.
    expect(checkouts[1]!.with).toEqual({ path: ".workflow", "persist-credentials": false });
    const installer = build.steps.find((step: Step) => step.id === "installer");
    expect(installer?.run).toMatch(
      /^node \.workflow\/apps\/desktop\/packaging\/windows-beta\.ts installer /,
    );
    const order = (id: string) =>
      build.steps.findIndex((step: Step) => step.id === id || step.name === id);
    expect(order("Build the installer")).toBeLessThan(build.steps.indexOf(checkouts[1]!));
  });

  it("#4005: attests the installer itself, never an archive holding it", () => {
    const attest = flow.jobs.build!.steps.find((step: Step) =>
      step.uses?.startsWith("actions/attest-build-provenance@"),
    );
    expect(attest?.with).toEqual({
      "subject-path": "candidate/${{ steps.installer.outputs.name }}",
    });
    expect(flow.jobs.build!.permissions).toEqual({
      contents: "read",
      "id-token": "write",
      attestations: "write",
    });
    const upload = flow.jobs.build!.steps.find((step: Step) => step.id === "upload");
    expect(upload?.with?.path).toBe(attest?.with?.["subject-path"]);
  });

  it("#4005: leaves one result record from the run", () => {
    const record = flow.jobs.record!;
    expect(record.needs).toEqual(["select", "build"]);
    const upload = record.steps.at(-1);
    expect(upload?.with).toMatchObject({
      name: "windows-beta-result",
      path: "windows-beta-result.json",
    });
    expect(raw.match(/name: windows-beta-result$/gm)).toHaveLength(1);
  });
});

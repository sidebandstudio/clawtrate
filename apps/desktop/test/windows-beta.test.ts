// The Windows beta workflow: which published beta it builds, what it takes the installer to be,
// the result record it leaves, and the workflow's own guards. GitHub's answers are stand-ins and
// the keys are made here.

import { createPackage } from "@electron/asar";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { appScripts } from "../packaging/app-scripts.ts";
import {
  BETA_FEED_URL,
  makeLatestMac,
  CHAT_SERVICE,
  PUSH_SENDER_URL,
  releaseFolder,
} from "../packaging/beta-files.ts";
import { feedFingerprint } from "../packaging/candidate-addresses.ts";
import { sha512Base64 } from "../packaging/feed.ts";
import { engineDefines } from "../packaging/update-defines.ts";
import {
  checkArtifacts,
  installerFacts,
  JOBS,
  main,
  mainScripts,
  OUTCOMES,
  engineApps,
  engineChat,
  producingJobs,
  resultRecord,
  SELECT_FILES,
  selectRelease,
  tagCommit,
  tagVersion,
  type ResultRecord,
} from "../packaging/windows-beta.ts";
import { WINDOWS_BETA_FEED_URL } from "../packaging/windows-feed.ts";
import { gzipFixed, writeTar } from "../packaging/engine-tar.ts";
import { APPS_OFF_TEXT } from "../../../packages/engine/src/apps/on.ts";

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
      push: PUSH_SENDER_URL,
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

  it("#4005: refuses anything but a three-number beta tag before asking GitHub about it", () => {
    expect(tagVersion(TAG)).toBe(VERSION);
    for (const tag of [
      "v0.1.1-beta.20261211.6",
      "v0.2.160.1",
      "v0.2.160abc",
      "0.2.160",
      "v0.2",
      "v0.2.160\n",
      "main",
    ])
      expect(() => tagVersion(tag)).toThrow("is not a three-number beta tag");
  });

  it("#4005: takes the commit only from the tag ref, peeled, never from a branch of the same name", () => {
    const commit = { type: "commit", sha: COMMIT };
    // A lightweight tag, and an annotated one through its tag object.
    expect(tagCommit(TAG, { ref: `refs/tags/${TAG}`, object: commit })).toBe(COMMIT);
    const annotated = { type: "tag", sha: "d".repeat(40) };
    expect(
      tagCommit(TAG, { ref: `refs/tags/${TAG}`, object: annotated }, [
        { tag: TAG, sha: annotated.sha, object: commit },
      ]),
    ).toBe(COMMIT);
    expect(() => tagCommit(TAG, { ref: `refs/heads/${TAG}`, object: commit })).toThrow(
      `is not a tag ref (refs/heads/${TAG})`,
    );
    expect(() =>
      tagCommit(TAG, { ref: `refs/tags/${TAG}`, object: annotated }, [
        { tag: "v0.2.159", sha: annotated.sha, object: commit },
      ]),
    ).toThrow("points through another tag object");
    expect(() => tagCommit(TAG, { ref: `refs/tags/${TAG}`, object: annotated })).toThrow(
      "does not peel to a commit",
    );
  });

  it("#4005: takes a renamed release title as cosmetic, and refuses release files for another version", () => {
    const files = betaFiles();
    const select =
      (release: object, given = files) =>
      () =>
        selectRelease({
          tag: TAG,
          commit: COMMIT,
          release: release as never,
          files: given,
          keys: [KEY],
        });
    expect(select(releaseRow(files, { name: "Clawtrate beta, renamed" }))()).toMatchObject({
      version: VERSION,
    });
    const feed = betaFiles({ feed: { version: "0.2.159" } });
    expect(select(releaseRow(feed, { name: TAG }), feed)).toThrow(
      "Mac files that do not check out",
    );
    const engine = betaFiles({ engineVersion: "0.2.161" });
    expect(select(releaseRow(engine, { name: TAG }), engine)).toThrow(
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
    jobs: Object.values(JOBS).map((name, index) => ({
      name,
      id: index + 1,
      attempt: 2,
      url: `https://github.com/x/job/${index + 1}`,
      conclusion: "success",
    })),
    artifacts: [
      {
        name: `windows-installer-${VERSION}-2`,
        id: 77,
        digest: "sha256:" + "1".repeat(64),
        job: JOBS.build,
        attempt: 2,
      },
    ],
    installer,
    installed: {
      version: VERSION,
      engineVersion: VERSION,
      track: "nightly",
      feedHost: "clawtrate.dev",
    },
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

  it("#4005: records a failed build even when no installer was uploaded or attested", () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-failed-build-"));
    const path = join(dir, "record.json");
    try {
      const jobs = base.jobs.map((job, index) => ({
        ...job,
        html_url: job.url,
        conclusion: ["success", "failure", "skipped", "skipped"][index],
      }));
      expect(
        main(["record", path], {
          GITHUB_REPOSITORY: base.repository,
          GITHUB_SERVER_URL: "https://github.com",
          GITHUB_RUN_ID: "101",
          GITHUB_RUN_ATTEMPT: "2",
          TAG,
          COMMIT,
          VERSION,
          ARTIFACTS: "[]",
          ARTIFACT_ROWS: "[]",
          JOBS_BY_ATTEMPT: JSON.stringify({ 2: jobs }),
          PRODUCED: "{}",
        }),
      ).toBe(0);
      const record = JSON.parse(readFileSync(path, "utf8"));
      expect(record).toMatchObject({
        verdict: "failed",
        candidate: VERSION,
        installer: null,
        attestation: null,
        artifacts: [],
        outcomes: base.outcomes,
      });
      expect(record.jobs[1]).toMatchObject({ name: JOBS.build, conclusion: "failure" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
        jobs: base.jobs.map((job, index) => (index ? job : { ...job, conclusion: "failure" })),
      }).verdict,
    ).toBe("failed");
    // An installer whose installed app was never checked attests to nothing.
    expect(resultRecord({ ...base, installed: null }).verdict).toBe("failed");
  });

  it("#4005: is refused when the installed app is not that Beta version with the same engine", () => {
    for (const installed of [
      { ...base.installed!, version: "0.2.159" },
      { ...base.installed!, engineVersion: "source" },
      { ...base.installed!, track: "stable" },
      { ...base.installed!, feedHost: "clawtrate.dev,clawtrate.dev" },
    ])
      expect(() => resultRecord({ ...base, installed })).toThrow(
        "the installed app is not this Beta version with the same engine",
      );
  });

  it("#4005: a record-only rerun names the build, check and attestation from the earlier attempt", () => {
    const job = (name: string, id: number, attempt: number, conclusion = "success") => ({
      name,
      id,
      html_url: `https://github.com/x/actions/runs/101/job/${id}`,
      conclusion,
      attempt,
    });
    // Attempt 1 built, checked and attested; its record job failed. Attempt 2 reran the record alone.
    const attempts = {
      "1": [
        job(JOBS.select, 11, 1),
        job(JOBS.build, 12, 1),
        job(JOBS.installed, 13, 1),
        job(JOBS.attest, 14, 1),
        job("Write the result record", 15, 1, "failure"),
      ],
      "2": [job("Write the result record", 25, 2)],
    };
    const produced = { [JOBS.select]: 1, [JOBS.build]: 1, [JOBS.installed]: 1, [JOBS.attest]: 1 };
    const jobs = producingJobs(Object.values(JOBS), attempts, produced);
    expect(jobs.map(({ name, id, attempt }) => [name, id, attempt])).toEqual([
      [JOBS.select, 11, 1],
      [JOBS.build, 12, 1],
      [JOBS.installed, 13, 1],
      [JOBS.attest, 14, 1],
    ]);
    const record = resultRecord({
      ...base,
      run: { ...base.run, attempt: 2 },
      jobs,
      artifacts: [{ ...base.artifacts[0]!, name: `windows-installer-${VERSION}-1`, attempt: 1 }],
    });
    expect(record.verdict).toBe("incomplete");
    // A result said to come from an attempt that does not list its job is refused.
    expect(() => producingJobs([JOBS.build], attempts, { [JOBS.build]: 2 })).toThrow(
      "lists no Build the installer job in attempt 2",
    );
    // A job that left no result is named from the newest attempt that ran it.
    const rerun = { ...attempts, "2": [...attempts["2"], job(JOBS.attest, 24, 2, "failure")] };
    expect(producingJobs([JOBS.attest], rerun, {})[0]).toMatchObject({ id: 24, attempt: 2 });
    // An artifact named from an attempt its job did not run in is refused.
    expect(() =>
      resultRecord({ ...base, artifacts: [{ ...base.artifacts[0]!, attempt: 1 }] }),
    ).toThrow("from a job or attempt it does not list");
  });

  it("#4005: checks GitHub holds each artifact by its ID, with that name and digest, from this run", () => {
    const artifact = base.artifacts[0]!;
    const row = { id: 77, name: artifact.name, digest: artifact.digest, run: 101 };
    expect(() => checkArtifacts([artifact], [row], 101)).not.toThrow();
    for (const changed of [
      { ...row, id: 78 },
      { ...row, name: `windows-installer-${VERSION}-1` },
      { ...row, digest: "sha256:" + "2".repeat(64) },
      { ...row, run: 100 },
    ])
      expect(() => checkArtifacts([artifact], [changed], 101)).toThrow(
        `GitHub does not hold ${artifact.name} as 77`,
      );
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

describe("whether the Windows build has apps", () => {
  const ROOT = `clawtrate-engine-${VERSION}-linux-x64`;
  const archiveOf = (engine: string, path = `${ROOT}/lib/engine.mjs`) =>
    gzipFixed(writeTar([{ path, mode: 0o644, data: Buffer.from(engine) }], 0));
  const feedOf = (archive: Buffer, version = VERSION) => {
    const sha256 = createHash("sha256").update(archive).digest("hex");
    return Buffer.from(JSON.stringify({ format: 1, version, files: { "linux-x64": { sha256 } } }));
  };

  it("is read from the beta's own Linux engine package, and nothing in it is run", () => {
    // Run, it would throw.
    const off = archiveOf(`throw new Error();\nconst OFF = "${APPS_OFF_TEXT}";\n`);
    expect(engineApps(VERSION, feedOf(off), off)).toBe("off");
    const on = archiveOf("throw new Error();\n");
    expect(engineApps(VERSION, feedOf(on), on)).toBe("on");
  });

  it("is refused from a package its engine feed doesn't name, or one with no engine in it", () => {
    const [on, other] = [archiveOf("1;"), archiveOf("2;")];
    for (const feed of [feedOf(other), feedOf(on, "0.2.161"), Buffer.from("{}")])
      expect(() => engineApps(VERSION, feed, on)).toThrow("is not the one 0.2.160's engine feed");
    const empty = archiveOf("1;", `${ROOT}/lib/other.mjs`);
    expect(() => engineApps(VERSION, feedOf(empty), empty)).toThrow("has no clawtrate-engine-");
  });
});

describe("whether the Windows build offers Slack and Discord", () => {
  const { CLAWTRATE_ENGINE_CHAT_URL: chat, CLAWTRATE_ENGINE_DISCORD_KEY: discord } = CHAT_SERVICE;
  const given = (engine: string) => {
    const path = `clawtrate-engine-${VERSION}-linux-x64/lib/engine.mjs`;
    const archive = gzipFixed(writeTar([{ path, mode: 0o644, data: Buffer.from(engine) }], 0));
    const sha256 = createHash("sha256").update(archive).digest("hex");
    const feed = { format: 1, version: VERSION, files: { "linux-x64": { sha256 } } };
    return engineChat(VERSION, Buffer.from(JSON.stringify(feed)), archive);
  };

  it("#9306: it is given what the same beta's engine has, so an older beta built again stays without", () => {
    expect(given(`const A = "${chat}", B = "${discord}";`)).toEqual({ chat, discord });
    expect(given(`throw new Error("${chat}/docs");`)).toEqual({ chat: "", discord: "" });
    for (const one of [chat, discord])
      expect(() => given(`const A = "${one}";`)).toThrow("has only one of the chat values");
  });

  it("#9306: a packaged app whose engine lacks the address or the key is refused", async () => {
    const check = async (engine: string, ...values: string[]) => {
      const dir = tempDir("clawtrate-windows-chat-");
      mkdirSync(join(dir, "app/out/main"), { recursive: true });
      writeFileSync(join(dir, "app/out/main/engine.js"), engine);
      writeFileSync(join(dir, "app/out/main/index.js"), `var a="${chat}",b="${discord}";`);
      await createPackage(join(dir, "app"), join(dir, "app.asar"));
      return main(["chat", VERSION, join(dir, "app.asar"), ...values], {});
    };
    expect(await check(`var a=\`${chat}\`,b=\`${discord}\`;`, chat, discord)).toBe(0);
    expect(await check("", "", "")).toBe(0);
    await expect(check(`var a="${chat}";`, chat, discord)).rejects.toThrow(`without ${discord}`);
    await expect(check(`var b="${discord}";`, chat, discord)).rejects.toThrow(`without ${chat}`);
  });

  it("#9306: only the two betas' builds are given the values, and there is one copy of each", () => {
    const files = (text: string) =>
      execFileSync("git", ["grep", "-lF", text, "--", ":!*.md", ":!*.test.ts", ":!site"], {
        cwd: join(import.meta.dirname, "../../.."),
        encoding: "utf8",
      })
        .trim()
        .split("\n");
    for (const value of [chat, discord])
      expect(files(value)).toEqual(["apps/desktop/packaging/beta-files.ts"]);
    expect(files("CLAWTRATE_ENGINE_DISCORD_KEY: ${{")).toEqual([
      ".github/workflows/windows-beta.yml",
    ]);
  });
});

describe("where the Windows app's engine sends its notifications", () => {
  const index = "out/main/index.js";
  const engine = "out/main/engine.js";
  const chunk = "out/main/chunks/src-CcgxIEME.js";
  /** An app.asar as the packager writes it, with `files`. */
  async function packed(files: Record<string, string>): Promise<string> {
    const dir = tempDir("clawtrate-windows-sender-");
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, "app", path, ".."), { recursive: true });
      writeFileSync(join(dir, "app", path), text);
    }
    await createPackage(join(dir, "app"), join(dir, "app.asar"));
    return join(dir, "app.asar");
  }
  const sender = (archive: string) => () => main(["sender", VERSION, archive], {});

  // Cut from real bundles: the engine's setting, and the channel service's beside it.
  const setting = (fallback: string) =>
    "GQe=`Notifications are off: CLAWTRATE_ENGINE_PUSH_URL is not an https address that can be used.`;" +
    `function KQe(e){let t=e.CLAWTRATE_ENGINE_PUSH_URL?.trim()||void 0,n=t??${fallback};` +
    "return n===void 0?{}:VQe(n)===void 0?{url:n}:t===void 0?{}:{unusable:!0}}";
  const quoted = `\`${PUSH_SENDER_URL}\``;
  const app = (text: string, more: Record<string, string> = {}) => ({
    [index]: 'import{t as e}from"./chunks/main.js";e();',
    [engine]:
      'import{join as e}from"node:path";import{a,c as o}from"./chunks/src-CcgxIEME.js";a(o);',
    [chunk]: `var UQe=1e3,${text}export{KQe as a};`,
    ...more,
  });

  it.each([
    ["today's bundle", setting(quoted)],
    [
      // The same shape with other names: these tags must still build.
      "0.2.254's bundle",
      `uze=1;function dze(e){let t=e.CLAWTRATE_ENGINE_PUSH_URL?.trim()||void 0,n=t??${quoted};return n===void 0?{}:oze(n)===void 0?{url:n}:t===void 0?{}:{unusable:!0}}`,
    ],
  ])("#8605: %s passes, whose engine falls back to the release's address", async (_name, text) => {
    // Text that takes more bytes than characters, before and in the scripts.
    const files = app(`/* “é” */${text}`);
    const archive = await packed({ "out/a.html": "<p>“page”</p>", ...files });
    expect(sender(archive)()).toBe(0);
    // Its scripts are read as @electron/asar reads them.
    const scripts = mainScripts(readFileSync(archive));
    expect(Object.fromEntries(scripts)).toEqual(files);
    expect(appScripts(archive).sort()).toEqual([...scripts.values()].sort());
  });

  const unknown = "has an engine whose notification setting this check doesn't recognise";
  const none = "has an engine built to notify through no address";
  const link = `var help=${quoted};`;
  it.each([
    ["no address", app(setting("void 0")), none],
    [
      "another address",
      app(setting("`https://push.example`")),
      "through https://push.example, not",
    ],
    ["a longer address", app(setting(`\`${PUSH_SENDER_URL}/x\``)), `${PUSH_SENDER_URL}/x, not`],
    [
      "the address as the channel service's alone",
      app(`${setting("void 0")}var Q=(e=>e||void 0)(${quoted}),Z=Q===void 0?void 0:{origin:Q};`),
      none,
    ],
    [
      "the address as a link in the main script alone",
      app(setting("void 0"), { [index]: link }),
      none,
    ],
    ["the address in a comment alone", app(`/*! ${quoted} */${setting("void 0")}`), none],
    // 0.2.253's: a name for what its build never gives.
    ["a fallback it can't read", app(`var LRe=void 0;${setting("LRe")}`), unknown],
    ["no such setting", app(link), unknown],
    [
      "the setting read twice",
      app(`${setting(quoted)}var u=z.CLAWTRATE_ENGINE_PUSH_URL;`),
      unknown,
    ],
    [
      "the setting in a script the engine doesn't import",
      app("", { "out/main/chunks/main.js": setting(quoted) }),
      unknown,
    ],
    ["no engine", { [index]: setting(quoted) }, `has no ${engine}`],
  ])("#8605: a packaged app is refused with %s", async (_name, files, why) => {
    const archive = await packed(files);
    expect(sender(archive)).toThrow(`The Windows app of ${VERSION} `);
    expect(sender(archive)).toThrow(why);
  });

  it("#8605: the engine's own source, bundled now, is in the form the check recognises", async () => {
    const { build } = await import("vite");
    const bundled = async (env: Record<string, string>) => {
      const { output } = (await build({
        configFile: false,
        logLevel: "silent",
        define: engineDefines(env),
        build: {
          ssr: join(import.meta.dirname, "../../../packages/engine/src/devices/push.ts"),
          minify: true,
          write: false,
        },
      })) as { output: { code: string }[] };
      return packed({ [engine]: output[0]!.code });
    };
    expect(sender(await bundled({ CLAWTRATE_ENGINE_PUSH_URL: PUSH_SENDER_URL }))()).toBe(0);
    expect(sender(await bundled({}))).toThrow(none);
  });

  it("#8605: only the two betas' builds are given the address, and there is one copy of it", () => {
    const root = join(import.meta.dirname, "../../..");
    /** `git grep` over the tracked files in `paths`, without the documents and the tests. */
    const grep = (how: string, text: string, ...paths: string[]) =>
      execFileSync(
        "git",
        ["grep", how, text, "--", ...paths, ":!*.md", ":!*.test.ts", ":!*.spec.ts"],
        { cwd: root, encoding: "utf8" },
      )
        .trim()
        .split("\n");
    // Each copy, by its file. The iPhone app registers with the same service, by its own setting.
    const { host } = new URL(PUSH_SENDER_URL);
    expect(grep("-oF", host)).toEqual([
      `.github/workflows/testflight.yml:${host}`,
      `apps/desktop/packaging/beta-files.ts:${host}`,
    ]);
    expect(grep("-lF", "PUSH_SENDER_URL")).toEqual([
      "apps/desktop/packaging/beta-files.ts",
      "apps/desktop/packaging/release-beta.ts",
      "apps/desktop/packaging/windows-beta.ts",
    ]);
    // No pull request, development or preview build sets it, and a build given none has none.
    expect(grep("-lF", "CLAWTRATE_ENGINE_PUSH_URL", ".github", "*package.json")).toEqual([
      ".github/workflows/windows-beta.yml",
    ]);
    expect(engineDefines({}).__CLAWTRATE_ENGINE_PUSH__).toBe('""');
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

  it("#9306: gives the build what the beta's engine has and checks the packaged one before the upload", () => {
    const { select, build } = flow.jobs as Record<string, Job & { outputs: object }>;
    expect(select!.outputs).toMatchObject({
      chat: "${{ steps.apps.outputs.chat }}",
      discord: "${{ steps.apps.outputs.discord }}",
    });
    expect(build!.env).toMatchObject({
      CLAWTRATE_ENGINE_CHAT_URL: "${{ needs.select.outputs.chat }}",
      CLAWTRATE_ENGINE_DISCORD_KEY: "${{ needs.select.outputs.discord }}",
    });
    const at = (what: string) => build!.steps.findIndex((step) => step.run?.includes(what));
    const check = at("windows-beta.ts chat");
    expect(build!.steps[check]!.run).toMatch(
      / "\$CLAWTRATE_ENGINE_CHAT_URL" "\$CLAWTRATE_ENGINE_DISCORD_KEY"$/,
    );
    expect(check).toBeGreaterThan(at("candidate-build.ts"));
    expect(check).toBeLessThan(build!.steps.findIndex((step) => step.id === "upload"));
  });

  it("#8605: gives the build the address and checks the packaged engine before the installer is uploaded", () => {
    const { select, build } = flow.jobs as Record<string, Job & { outputs: object }>;
    // The address is the workflow's own commit's: `select` never checks out the beta's.
    const checkouts = select!.steps.filter((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkouts.map((step) => step.with)).toEqual([{ "persist-credentials": false }]);
    expect(select!.outputs).toMatchObject({ push: "${{ steps.select.outputs.push }}" });
    expect(build!.env.CLAWTRATE_ENGINE_PUSH_URL).toBe("${{ needs.select.outputs.push }}");
    const at = (what: string) => build!.steps.findIndex((step) => step.run?.includes(what));
    const check = at("windows-beta.ts sender");
    // From the workflow's own commit: an older beta's has no such check.
    expect(build!.steps[check]).toEqual({
      name: "Check the packaged engine can send notifications",
      shell: "bash",
      run: 'node .workflow/apps/desktop/packaging/windows-beta.ts sender "$VERSION" apps/desktop/dist/win-unpacked/resources/app.asar',
    });
    expect(check).toBeGreaterThan(at("candidate-build.ts"));
    expect(check).toBeLessThan(build!.steps.findIndex((step) => step.id === "upload"));
  });

  it("#4005: checks the tag before any request names it, and reads its commit from the tag ref alone", () => {
    const steps = flow.jobs.select!.steps;
    const tag = steps.findIndex((step: Step) => step.name === "Check the tag");
    const asked = steps.findIndex((step: Step) => /\bgh (api|release)\b/.test(step.run ?? ""));
    expect(steps[tag]?.run).toBe('node apps/desktop/packaging/windows-beta.ts tag "$TAG"');
    expect(tag).toBeGreaterThanOrEqual(0);
    expect(tag).toBeLessThan(asked);
    expect(raw).toContain('gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$TAG"');
    expect(raw).not.toMatch(/commits\/\$TAG|git\/refs\//);
  });

  it("#4005: installs the exact installer and checks the installed app before anything attests it", () => {
    const { build, installed, attest } = flow.jobs as Record<string, Job>;
    // The build runs the beta's own code, so it can attest nothing.
    expect(build!.permissions).toEqual({ contents: "read" });
    expect(raw.match(/id-token: write/g)).toHaveLength(1);
    expect(installed!.needs).toEqual(["select", "build"]);
    expect(installed!.permissions).toEqual({ contents: "read" });
    const download = (job: Job) =>
      job.steps.find((step: Step) => step.uses?.startsWith("actions/download-artifact@"));
    expect(download(installed!)?.with?.["artifact-ids"]).toBe(
      "${{ needs.build.outputs.artifact-id }}",
    );
    expect(installed!.steps.at(-1)?.run).toMatch(
      /^node e2e-packaged\/windows-beta\/installed\.ts --installer /,
    );
    expect(attest!.needs).toEqual(["build", "installed"]);
    expect(attest!.permissions).toEqual({
      contents: "read",
      "id-token": "write",
      attestations: "write",
    });
    // No build code where the token can attest: no checkout, no package manager, no Node.
    expect(attest!.steps.map((step: Step) => step.uses?.replace(/@.*/, "") ?? "run")).toEqual([
      "actions/download-artifact",
      "run",
      "actions/attest-build-provenance",
    ]);
    expect(download(attest!)?.with?.["artifact-ids"]).toBe(
      "${{ needs.build.outputs.artifact-id }}",
    );
    expect(attest!.steps[1]!.run).toContain(
      'test "$(sha256sum "$file" | cut -d\' \' -f1)" = "$SHA256"',
    );
    expect(attest!.steps[2]!.with).toEqual({ "subject-path": "${{ env.SUBJECT }}" });
  });

  it("#4005: leaves one result record for each attempt, naming its artifacts by attempt", () => {
    const record = flow.jobs.record!;
    expect(record.needs).toEqual(["select", "build", "installed", "attest"]);
    const upload = record.steps.at(-1);
    expect(upload?.with).toMatchObject({
      name: "windows-beta-result-${{ github.run_attempt }}",
      path: "windows-beta-result.json",
    });
    for (const name of raw.matchAll(/^ +name: (windows-[\w-]+-\$\{\{.*)$/gm))
      expect(name[1]).toMatch(/\$\{\{ (github\.run_attempt|needs\.\w+\.outputs\.attempt) \}\}$/);
    expect(raw).toContain("/attempts/$attempt/jobs");
    expect(raw).toContain('if $id == "" then []');
  });
});

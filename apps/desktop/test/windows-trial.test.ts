// The Windows upgrade trial's staging feeds: written from the exact installers, signed away from
// the trial (here with keys made for the test), carried as one input and checked as the app reads
// them. No real key and no network.

import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  lookScript,
  lookUntil,
  ordinaryProfile,
  parseLook,
  row,
  settled,
  trialSwitches,
  walkWindow,
  withoutMarkers,
  type Look,
  type Walk,
} from "../../../e2e-packaged/windows-beta/first-window.ts";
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
    expect(seen[0]!.seen).toEqual({
      error: "Error: Cannot find a process with the process identifier 4242.",
    });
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
        'a dialog is open: "Error"',
      ],
      [
        { windows: [{ className: "Chrome_WidgetWin_1", name: "Clawtrate couldn't start" }] },
        'its window is titled "Clawtrate couldn\'t start"',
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

  it("#4005: a busy upgrade's first window must show the message whose run was going, with its state", async () => {
    const busy = { asked: "Please wait", states: /couldn't continue|Working on it\./ };
    const going = [...VIEWS.task, "Please wait", "Working on it."];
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
    expect(lookScript(4242, "C:\\p", row("Fern"))).toContain("$press = '^Fern(,|$)'");
  });

  it("#4005: takes PowerShell's one-item and empty lists as lists", () => {
    expect(
      parseLook(
        '{"windows":{"className":"Chrome_WidgetWin_1","name":"Clawtrate"},"names":"Fern","responding":true,"held":true,"pressed":null}',
      ),
    ).toEqual({
      windows: [{ className: "Chrome_WidgetWin_1", name: "Clawtrate" }],
      names: ["Fern"],
      responding: true,
      held: true,
      pressed: null,
    });
    // Windows PowerShell 5.1 can print a list it wrapped with its count.
    expect(
      parseLook(
        '{"windows":{"value":[{"className":"#32770","name":"Error"}],"Count":1},"names":{"value":["Fern","Trial"],"Count":2},"responding":true,"held":true,"pressed":"Fern"}',
      ),
    ).toEqual({
      windows: [{ className: "#32770", name: "Error" }],
      names: ["Fern", "Trial"],
      responding: true,
      held: true,
      pressed: "Fern",
    });
    expect(parseLook('{"windows":[],"names":null,"responding":false,"held":false}')).toEqual({
      windows: [],
      names: [],
      responding: false,
      held: false,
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
    expect(upgrade.slice(reopened, after)).not.toMatch(/open\(|launch\(|startAsPerson\(|stopPid\(/);
    const read = between("async function afterReopen(", "async function upgrade(");
    expect(read.indexOf('await walk("the first window"')).toBeGreaterThan(0);
    expect(read.indexOf('await walk("the first window"')).toBeLessThan(
      read.indexOf("startAsPerson("),
    );
  });
});

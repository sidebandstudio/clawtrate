// CI splits the iPhone Simulator checks across jobs by the lists in apps/mobile/simulator/jobs.ts
// (#415). A check in no list still runs, in the last job; one in two lists would run twice, and an
// entry that starts no check, or several, is a mistake.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  ENGINE_JOBS,
  FOLLOWS,
  JOBS,
  PAIRING,
  PR_CHECKS,
  SUITE,
  checkPattern,
  duoPattern,
  enginePattern,
  engineProblems,
  jobPattern,
  jobProblems,
  prPattern,
  prProblems,
  selectedTitles,
  startsOnItsOwn,
  unlisted,
  versionProblems,
} from "../apps/mobile/simulator/jobs.ts";
import { listVitest } from "./parity.ts";

const ROOT = join(import.meta.dirname, "..");
/** Collecting the one Simulator file takes seconds idle; leave room for a loaded machine. */
const LISTING = 240_000;

/** The checks a job's pattern selects, as Vitest matches it: against "<block> > <title>". */
const selected = (pattern: string, titles: readonly string[]) =>
  titles.filter((title) => new RegExp(pattern).test(`${SUITE} > ${title}`));

/** The Simulator checks' titles, listed once for the tests that need them. */
let listing: ReturnType<typeof listVitest> | undefined;
const listChecks = () => (listing ??= listVitest(ROOT, join(ROOT, "apps/mobile/simulator")));

describe("the iOS job lists", () => {
  it(
    "name each Simulator check at most once and nothing else, and the jobs run each check once",
    async () => {
      const checks = await listChecks();
      expect(checks.every((path) => path.length === 2 && path[0] === SUITE)).toBe(true);
      const titles = checks.map((path) => path[1]!);
      expect(titles.length).toBeGreaterThan(10);
      expect(jobProblems(titles)).toEqual([]);
      expect(engineProblems(titles)).toEqual([]);
      const pictures = selectedTitles(["--tagsFilter=bot-pictures"]);
      expect(pictures).toHaveLength(1);
      expect(pictures).toEqual(titles.filter((title) => title.startsWith("F-535:")));
      const profile = selectedTitles(["--tagsFilter=bot-profile"]);
      expect(profile).toHaveLength(1);
      expect(profile).toEqual(
        selectedTitles([`--testNamePattern=${checkPattern("F-037 F-038:", titles)}`]),
      );
      const ordinary = selectedTitles(["--tagsFilter=!bot-profile && !bot-pictures"]);
      expect([...ordinary, ...profile, ...pictures].sort()).toEqual([...titles].sort());
      const left = unlisted(titles);
      for (const prefix of ["F-230 F-389 F-390:", "F-230 F-507:"]) {
        expect(titles.some((title) => title.startsWith(prefix))).toBe(true);
        expect(left.some((title) => title.startsWith(prefix))).toBe(false);
      }
      // Not a failure: it runs in the last job of its kind until someone places it.
      if (left.length > 0)
        console.log(`In no list yet, so in the last iOS job of its kind: ${left.join("; ")}`);
      const runs = [
        ...JOBS.flatMap((_, i) => selected(jobPattern(i + 1), titles)),
        ...ENGINE_JOBS.flatMap((_, i) => selected(enginePattern(i + 1), titles)),
      ];
      expect([...runs].sort()).toEqual([...titles].sort());
      expect(unlisted(titles)).not.toContainEqual(expect.stringMatching(/^F-044 F-045:/));
      // The first two checks set the app up themselves, and the first after them doesn't.
      expect(titles.slice(0, 2).every((title) => startsOnItsOwn(title))).toBe(true);
      expect(startsOnItsOwn(titles[2]!)).toBe(false);
      // The second is the pairing check, which ends in the session the others start from.
      expect(titles.filter((title) => title.startsWith(PAIRING))).toEqual([titles[1]]);
    },
    LISTING,
  );

  it(
    "gives each setup-code check its own app launch and places it in one job",
    async () => {
      const titles = (await listChecks()).map((path) => path[1]!);
      const codeChecks = titles.filter((title) => title.startsWith("F-507"));
      expect(codeChecks).toHaveLength(3);
      for (const title of codeChecks) {
        expect(startsOnItsOwn(title)).toBe(true);
        expect(JOBS.flat().filter((entry) => title.startsWith(entry))).toHaveLength(1);
      }
    },
    LISTING,
  );

  it("runs the PDF preview check once, in an engine job", () => {
    const title = "on the engine: F-115: on iPhone, tapping a PDF opens the system preview";
    const jobs = JOBS.flatMap((_, i) =>
      selected(jobPattern(i + 1), [title]).length ? [i + 1] : [],
    );
    expect(jobs).toEqual([]);
    const engineJobs = ENGINE_JOBS.flatMap((_, i) =>
      selected(enginePattern(i + 1), [title]).length ? [i + 1] : [],
    );
    expect(engineJobs).toHaveLength(1);
    expect(startsOnItsOwn(title)).toBe(true);
  });

  it(
    "runs the folded checks only on Duo and lists the open checks on both kinds of job",
    async () => {
      const { stdout } = await promisify(execFile)(
        join(ROOT, "node_modules/.bin/vitest"),
        ["list", "--json", "--staticParse=false", "--root", join(ROOT, "apps/mobile/simulator")],
        { env: { ...process.env, CLAWTRATE_IOS_FORM: "duo" } },
      );
      const titles = (JSON.parse(stdout) as { name: string }[]).map(({ name }) =>
        name.slice(`${SUITE} > `.length),
      );
      const open = [
        expect.stringMatching(/^on the engine: F-666:/),
        expect.stringMatching(/^on the engine: F-667:/),
      ];
      const sample = expect.stringMatching(/^F-675:/);
      const firstRun = expect.stringMatching(/^F-684:/);
      const nameValue = expect.stringMatching(/^F-685:/);
      const lists = expect.stringMatching(/^F-686:/);
      const sentFiles = expect.stringMatching(/^on the engine: F-687:/);
      const frame = expect.stringMatching(/^F-678:/);
      expect(selected(duoPattern(), titles)).toEqual([
        expect.stringMatching(/^F-622 F-693:/),
        expect.stringMatching(/^on the engine: F-622 F-665:/),
        sample,
        firstRun,
        nameValue,
        lists,
        sentFiles,
        frame,
        ...open,
        expect.stringMatching(/^on the engine: F-622 F-668:/),
        expect.stringMatching(/^on the engine: F-622:/),
      ]);
      const phoneTitles = (await listChecks()).map((path) => path[1]!);
      expect(selected(duoPattern(), phoneTitles)).toEqual([
        sample,
        firstRun,
        nameValue,
        lists,
        sentFiles,
        frame,
        ...open,
      ]);
      const engineRuns = ENGINE_JOBS.flatMap((_, i) => selected(enginePattern(i + 1), phoneTitles));
      expect(engineRuns).toEqual(expect.arrayContaining(open));
      expect(engineRuns.filter((title) => title.startsWith("on the engine: F-665:"))).toHaveLength(
        1,
      );
    },
    LISTING,
  );

  it("are the ones CI's iOS workflow runs, one job each, and a pull request runs its short set", () => {
    const ios = readFileSync(join(ROOT, ".github/workflows/ios.yml"), "utf8");
    const job = ios.slice(ios.indexOf("\n  simulator:\n"), ios.indexOf("\n  report:\n"));
    // A pull request's run has one job, "pr"; every other run that names no check has one job per
    // numbered list, one per engine list but on the newest-OpenClaw nightly, and one for Duo.
    const numbered = JOBS.map((_, i) => i + 1).join(", ");
    const engine = ENGINE_JOBS.map((_, i) => `"engine-${i + 1}"`).join(", ");
    expect(job).toContain(
      `(github.event_name == 'pull_request' && '["pr"]' || (github.event.schedule == '0 6 * * *' && '[${numbered}, "duo"]' || '[${numbered}, ${engine}, "duo"]'))`,
    );
    expect(job).toContain("timeout-minutes: ${{ matrix.job == 'pr' && 120 || 180 }}");
    expect(job).toContain("CLAWTRATE_IOS_DEVICE_TYPE=iPhone Duo");
    expect(job).toContain("CLAWTRATE_IOS_RUNTIME=com.apple.CoreSimulator.SimRuntime.iOS-27-1");
    expect(job).toContain("fail-fast: false");
    expect(job).toContain("pattern=$(node apps/mobile/simulator/jobs.ts ${{ matrix.job }})");
    expect(job).toContain(
      'pnpm mobile:check --bail=1 --reporter=verbose --testNamePattern="$pattern"',
    );
    expect(ios).toContain("RESULT: ${{ needs.simulator.result }}");
  });

  it("run a check in no list in the last job, and in no other", () => {
    const titles = ["A: one", "B: two", "C: three", "new check", "D: four"];
    const jobs = [["A:"], ["B:", "D:"], ["C:"]];
    expect(jobProblems(titles, jobs, [], {})).toEqual([]);
    expect(unlisted(titles, jobs)).toEqual(["new check"]);
    expect(selected(jobPattern(1, jobs), titles)).toEqual(["A: one"]);
    expect(selected(jobPattern(2, jobs), titles)).toEqual(["B: two", "D: four"]);
    expect(selected(jobPattern(3, jobs), titles)).toEqual(["C: three", "new check"]);
    expect(() => jobPattern(4, jobs)).toThrow(/3 iOS jobs/);
    // A title's own pattern characters match only themselves.
    expect(selected(jobPattern(1, [["a (b)?"], []]), ["a (b)? c", "a b c"])).toEqual(["a (b)? c"]);
  });

  it("run the engine's checks in the engine jobs alone, one in no list in the last of them", () => {
    const titles = [
      "A: one",
      "on the engine: B: two",
      "new check",
      "on the engine: new",
      "on the engine: C: three",
    ];
    const jobs = [["A:"], []];
    const engine = [["on the engine: B:"], ["on the engine: C:"]];
    expect(engineProblems(titles, engine, jobs)).toEqual([]);
    expect(unlisted(titles, jobs, engine)).toEqual(["new check", "on the engine: new"]);
    expect(selected(jobPattern(1, jobs), titles)).toEqual(["A: one"]);
    expect(selected(jobPattern(2, jobs), titles)).toEqual(["new check"]);
    expect(selected(enginePattern(1, engine), titles)).toEqual(["on the engine: B: two"]);
    expect(selected(enginePattern(2, engine), titles)).toEqual([
      "on the engine: new",
      "on the engine: C: three",
    ]);
    expect(selected(enginePattern(1, [[]]), titles)).toEqual([
      "on the engine: B: two",
      "on the engine: new",
      "on the engine: C: three",
    ]);
    expect(() => enginePattern(3, engine)).toThrow(/2 engine jobs/);
  });

  it("find an engine entry that starts no check or several or isn't on the engine, a check in two engine jobs, and a gateway job that names one", () => {
    const titles = ["A: one", "on the engine: B: two", "on the engine: B: three"];
    expect(
      engineProblems(titles, [["on the engine: B: t"], ["on the engine: B: two"]], []),
    ).toEqual([
      `engine job 1 names "on the engine: B: t", which starts 2 checks`,
      `"on the engine: B: two…" is in both engine job 1 and engine job 2`,
    ]);
    expect(engineProblems(titles, [["Gone:", "A:"], []], [["on the engine: B: three"]])).toEqual([
      `engine job 1 names "Gone:", which starts no check`,
      `engine job 1 names "A:", which is not a check on the engine`,
      "engine job 2 names no checks",
      `job 1 names "on the engine: B: three", a check on the engine: list it in ENGINE_JOBS`,
    ]);
  });

  it("report an empty list, and still run each check in exactly one job", () => {
    const titles = ["A: one", "new check"];
    const jobs = [[], ["A:"]];
    expect(jobProblems(titles, jobs, [], {})).toEqual(["job 1 names no checks"]);
    const runs = jobs.flatMap((_, i) => selected(jobPattern(i + 1, jobs), titles));
    expect(runs.sort()).toEqual([...titles].sort());
    expect(selected(jobPattern(1, jobs), titles)).toEqual([]);
  });

  it("find a check in two lists, an entry that starts no check or several, and a pair kept apart", () => {
    const titles = ["A: one", "B: two", "on iPhone, x", "on iPhone, y"];
    expect(jobProblems(titles, [["A:"], ["A: o", "B:"]], [], {})).toEqual([
      `"A: one…" is in both job 1 and job 2`,
    ]);
    expect(jobProblems(titles, [["A:", "B:", "Gone:"]], [], {})).toEqual([
      `job 1 names "Gone:", which starts no check`,
    ]);
    expect(jobProblems(titles, [["on iPhone"]], ["Gone:"], {})).toEqual([
      `job 1 names "on iPhone", which starts 2 checks`,
      `OWN_START names "Gone:", which starts no check`,
    ]);
    expect(jobProblems(titles, [["A:"], ["B:"]], [], { "B:": "A:" })).toEqual([
      `"B:" starts where "A:" leaves the app: keep them in one job`,
    ]);
    expect(jobProblems(titles, [["B:", "A:"]], [], { "B:": "A:" })).toEqual([]);
    expect(jobProblems(titles, [["A:", "B:"]], [], { "A:": "B:" })).toEqual([
      `"A:" starts where "B:" leaves the app: keep them in one job`,
    ]);
  });
});

describe("the pull-request set", () => {
  it("holds at most 4 checks", () => {
    expect(
      PR_CHECKS.length,
      "Swap a check into PR_CHECKS for another, never add one on: a pull request's iOS job builds and runs these checks within 120 minutes on GitHub's runner",
    ).toBeLessThanOrEqual(4);
  });

  it(
    "names engine checks that set the app up themselves, each by exactly one title, and its pattern selects them alone",
    async () => {
      const titles = (await listChecks()).map((path) => path[1]!);
      expect(prProblems(titles)).toEqual([]);
      const chosen = selected(prPattern(), titles);
      expect(chosen).toHaveLength(PR_CHECKS.length);
      for (const entry of PR_CHECKS)
        expect(chosen.filter((title) => title.startsWith(entry))).toHaveLength(1);
      for (const title of chosen) {
        expect(title.startsWith("on the engine:"), title).toBe(true);
        expect(startsOnItsOwn(title), title).toBe(true);
      }
    },
    LISTING,
  );

  it("is what `jobs.ts pr` prints", async () => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("VITEST")),
    );
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(ROOT, "apps/mobile/simulator/jobs.ts"), "pr"],
      { cwd: ROOT, env, encoding: "utf8" },
    );
    expect(stdout).toBe(`${prPattern()}\n`);
  });

  it("refuses an entry that starts no check or several, one that isn't on the engine, and one for the Duo", () => {
    const titles = [
      "on the engine: a: one",
      "on the engine: b: two",
      "on the engine: b: three",
      "on the engine: c: paired",
      "F-1: on iPhone, x",
    ];
    const own = ["on the engine: a:", "on the engine: b:", "F-1:"];
    expect(prProblems(titles, ["on the engine: a:"], own, [])).toEqual([]);
    expect(selected(prPattern(["on the engine: a:"]), titles)).toEqual(["on the engine: a: one"]);
    expect(prProblems(titles, ["on the engine: gone:"], own, [])).toEqual([
      `PR_CHECKS names "on the engine: gone:", which starts no check`,
    ]);
    expect(prProblems(titles, ["on the engine: b:"], own, [])).toEqual([
      `PR_CHECKS names "on the engine: b:", which starts 2 checks`,
    ]);
    // A check not on the engine, and one on it that starts from a paired session.
    expect(prProblems(titles, ["F-1:", "on the engine: c:"], own, [])).toEqual([
      `PR_CHECKS names "F-1:", which is not a check on the engine`,
      `PR_CHECKS names "on the engine: c:", which is not a check on the engine`,
    ]);
    // A Duo check isn't listed on an iPhone at all.
    expect(prProblems(titles, ["F-9:"], own, ["F-9:"])).toEqual([
      `PR_CHECKS names "F-9:", which runs on the Duo alone`,
      `PR_CHECKS names "F-9:", which starts no check`,
    ]);
    expect(prProblems(titles, [], own, [])).toEqual(["PR_CHECKS names no checks"]);
    // A title's own pattern characters match only themselves.
    expect(selected(prPattern(["a (b)?"]), ["a (b)? c", "a b c"])).toEqual(["a (b)? c"]);
  });
});

describe("the pattern for one check, by the start of its title (#1198)", () => {
  it("selects the one check the start names, after the suite, and refuses a start that names none or several", () => {
    const titles = ["A: one", "A: two", "B: three", "x B: four"];
    expect(selected(checkPattern("B:", titles, {}), titles)).toEqual(["B: three"]);
    expect(selected(checkPattern("A: t", titles, {}), titles)).toEqual(["A: two"]);
    expect(checkPattern("B:", titles, {})).toBe(`^${SUITE} > (?:B:)`);
    expect(() => checkPattern("C:", titles, {})).toThrow(`"C:" starts no iOS check's title`);
    expect(() => checkPattern("A:", titles, {})).toThrow(
      `"A:" starts 2 iOS checks' titles: "A: one…", "A: two…"`,
    );
    expect(() => checkPattern("", titles, {})).toThrow(`"" starts 4 iOS checks' titles`);
  });

  it("matches a shell's or a regular expression's characters only as themselves", () => {
    const titles = [
      "a.b one",
      "axb two",
      "c (d)? three",
      "c d four",
      "e|f five",
      "e six",
      "f seven",
      '$(touch g) `id`; h\'s \\w* [i] {2} ^j > k "l" eight',
      "nine",
    ];
    expect(selected(checkPattern("a.b", titles, {}), titles)).toEqual(["a.b one"]);
    expect(selected(checkPattern("c (d)?", titles, {}), titles)).toEqual(["c (d)? three"]);
    expect(selected(checkPattern("e|f", titles, {}), titles)).toEqual(["e|f five"]);
    expect(selected(checkPattern("$(touch g)", titles, {}), titles)).toEqual([titles[7]]);
    expect(selected(checkPattern(titles[7]!, titles, {}), titles)).toEqual([titles[7]]);
    expect(checkPattern("e|f", titles, {})).toBe(`^${SUITE} > (?:e\\|f)`);
  });

  it("runs a check that starts where another leaves the app after that one", () => {
    const titles = ["A: welcome", "B: pairing", "C: other"];
    const follows = { "B:": "A:" };
    expect(selected(checkPattern("B: pa", titles, follows), titles)).toEqual([
      "A: welcome",
      "B: pairing",
    ]);
    expect(selected(checkPattern("A:", titles, follows), titles)).toEqual(["A: welcome"]);
    expect(selected(checkPattern("C:", titles, follows), titles)).toEqual(["C: other"]);
  });

  it(
    "picks each Simulator check by its title or its job list's entry, and the pairing check after the welcome",
    async () => {
      const titles = (await listChecks()).map((path) => path[1]!);
      const welcome = titles.find((title) => title.startsWith(FOLLOWS[PAIRING]!))!;
      for (const title of titles)
        expect(selected(checkPattern(title, titles), titles)).toEqual(
          title.startsWith(PAIRING) ? [welcome, title] : [title],
        );
      for (const entry of JOBS.flat())
        expect(selected(checkPattern(entry, titles), titles)).toHaveLength(
          entry === PAIRING ? 2 : 1,
        );
    },
    LISTING,
  );

  it(
    "is what `jobs.ts check` prints, and the command fails, saying why, for a start that names none or several",
    async () => {
      const titles = (await listChecks()).map((path) => path[1]!);
      // Outside this Vitest worker, as the workflow runs it.
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith("VITEST")),
      );
      const run = (start: string) =>
        promisify(execFile)(
          process.execPath,
          [join(ROOT, "apps/mobile/simulator/jobs.ts"), "check", start],
          { cwd: ROOT, env, encoding: "utf8" },
        ).then(
          ({ stdout }) => ({ code: 0, stdout, stderr: "" }),
          (error: { code: number; stdout: string; stderr: string }) => error,
        );
      const [one, none, several] = await Promise.all([
        run("F-519:"),
        run("Gone:"),
        run("F-043: on iPhone"),
      ]);
      expect(one).toMatchObject({ code: 0, stdout: `${checkPattern("F-519:", titles)}\n` });
      expect(none).toMatchObject({ code: 1, stdout: "" });
      expect(none.stderr).toContain(`"Gone:" starts no iOS check's title`);
      expect(several).toMatchObject({ code: 1, stdout: "" });
      expect(several.stderr).toContain(`"F-043: on iPhone" starts 2 iOS checks' titles`);
    },
    LISTING,
  );
});

describe("the list of checks whose behaviour depends on the OpenClaw version", () => {
  it(
    "names each one by exactly one check that a job's list names, and a row with no check by none",
    async () => {
      const titles = (await listChecks()).map((path) => path[1]!);
      expect(versionProblems(titles)).toEqual([]);
      expect(jobProblems(titles)).toEqual([]);
    },
    LISTING,
  );

  it("finds an unknown entry, one that starts several checks or none in a list, a duplicate, and a row that has a check", () => {
    const titles = ["F-1 F-2: one", "F-3: two", "on iPhone, x", "on iPhone, y", "F-4: unlisted"];
    const jobs = [
      ["F-1 F-2:", "F-3:"],
      ["on iPhone, x", "on iPhone, y"],
    ];
    const entry = (check: string) => ({ check, versions: "2026.11.10", why: "test" });
    const row = (id: string) => ({ check: null, row: id, versions: "2026.11.10", why: "test" });
    expect(versionProblems(titles, [entry("F-1 F-2:"), entry("F-3:"), row("F-5")], jobs)).toEqual(
      [],
    );
    expect(versionProblems(titles, [entry("Gone:")], jobs)).toEqual([
      `VERSION_SENSITIVE names "Gone:", which starts no check`,
    ]);
    expect(versionProblems(titles, [entry("on iPhone")], jobs)).toEqual([
      `VERSION_SENSITIVE names "on iPhone", which starts 2 checks`,
    ]);
    expect(versionProblems(titles, [entry("F-3:"), entry("F-3: tw")], jobs)).toEqual([
      `VERSION_SENSITIVE names "F-3: tw" twice`,
    ]);
    expect(versionProblems(titles, [entry("F-4:")], jobs)).toEqual([
      `VERSION_SENSITIVE names "F-4:", which no job's list names`,
    ]);
    // A row inside a title's ids has a check; one that only starts the same way doesn't.
    expect(versionProblems(titles, [row("F-2"), row("F-5"), row("F-5")], jobs)).toEqual([
      `VERSION_SENSITIVE says F-2 has no check, but "F-1 F-2: one…" is one: name it`,
      "VERSION_SENSITIVE names F-5 twice",
    ]);
    expect(versionProblems(["F-10: ten"], [row("F-1")], [["F-10:"]])).toEqual([]);
  });
});

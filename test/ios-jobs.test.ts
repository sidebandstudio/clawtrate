// CI splits the iPhone Simulator checks across jobs by the lists in apps/mobile/simulator/jobs.ts
// (#415). A check in no list still runs, in the last job; one in two lists would run twice, and an
// entry that starts no check, or several, is a mistake.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  DUO_CHECKS,
  DUO_JOBS,
  ENGINE_JOBS,
  PR_CHECKS,
  SUITE,
  checkPattern,
  duoPattern,
  enginePattern,
  prPattern,
} from "../apps/mobile/simulator/jobs.ts";

const ROOT = join(import.meta.dirname, "..");
/** Collecting the one Simulator file takes seconds idle; leave room for a loaded machine. */
const LISTING = 240_000;

/** The checks a job's pattern selects, as Vitest matches it: against "<block> > <title>". */
const selected = (pattern: string, titles: readonly string[]) =>
  titles.filter((title) => new RegExp(pattern).test(`${SUITE} > ${title}`));

/** The Simulator checks' titles, listed once for the tests that need them. */
let listing: Promise<string[][]> | undefined;
const listChecks = () =>
  (listing ??= promisify(execFile)(
    join(ROOT, "node_modules/.bin/vitest"),
    ["list", "--json", "--staticParse=false", "--root", join(ROOT, "apps/mobile/simulator")],
    { cwd: ROOT },
  ).then(({ stdout }) =>
    (JSON.parse(stdout) as { name: string }[]).map(({ name }) => name.split(" > ")),
  ));

describe("the iOS job lists", () => {
  it(
    "name each Simulator check at most once and nothing else, and the jobs run each check once",
    async () => {
      const checks = await listChecks();
      expect(checks.every((path) => path.length === 2 && path[0] === SUITE)).toBe(true);
      const titles = checks.map((path) => path[1]!);
      expect(titles.length).toBeGreaterThan(10);
      const listed = new Set<string>();
      for (const entries of ENGINE_JOBS) {
        expect(entries.length).toBeGreaterThan(0);
        for (const prefix of entries) {
          const matches = titles.filter((title) => title.startsWith(prefix));
          expect(matches, prefix).toHaveLength(1);
          expect(listed.has(matches[0]!), prefix).toBe(false);
          listed.add(matches[0]!);
        }
      }
      const runs = ENGINE_JOBS.flatMap((_, i) => selected(enginePattern(i + 1), titles));
      expect(runs.sort()).toEqual([...titles].sort());
    },
    LISTING,
  );

  it("runs the PDF preview check once, in an engine job", () => {
    const title = "on the engine: F-115: on iPhone, tapping a PDF opens the system preview";
    const engineJobs = ENGINE_JOBS.flatMap((_, i) =>
      selected(enginePattern(i + 1), [title]).length ? [i + 1] : [],
    );
    expect(engineJobs).toHaveLength(1);
  });

  it(
    "#4821: runs each folded check in one of the Duo's jobs, and lists the open checks on both kinds of job",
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
        expect.stringMatching(/^on the engine: #3602:/),
        expect.stringMatching(/^on the engine: F-666:/),
        expect.stringMatching(/^#3383:/),
        expect.stringMatching(/^on the engine: F-667:/),
        expect.stringMatching(/^on the engine: F-695 F-696:/),
        expect.stringMatching(/^#4632:/),
        expect.stringMatching(/^#5767:/),
        expect.stringMatching(/^#5813:/),
      ];
      const sample = expect.stringMatching(/^on the engine: F-675:/);
      const firstRun = expect.stringMatching(/^on the engine: F-684:/);
      const nameValue = expect.stringMatching(/^on the engine: F-685:/);
      const lists = expect.stringMatching(/^on the engine: F-686:/);
      const sentFiles = expect.stringMatching(/^on the engine: F-687:/);
      const frame = expect.stringMatching(/^on the engine: F-678:/);
      const settingsWidth = expect.stringMatching(/^#3823:/);
      const choices = expect.stringMatching(/^#3824: on the engine:/);
      expect(selected(duoPattern(), titles)).toEqual([
        expect.stringMatching(/^on the engine: F-622 F-693:/),
        expect.stringMatching(/^on the engine: F-622 F-665:/),
        expect.stringMatching(/^#3369: on the engine: open Duo/),
        expect.stringMatching(/^#6634:/),
        sample,
        firstRun,
        nameValue,
        lists,
        sentFiles,
        frame,
        ...open,
        expect.stringMatching(/^on the engine: F-622 F-668:/),
        expect.stringMatching(/^on the engine: F-622:/),
        settingsWidth,
        choices,
      ]);
      // Each Duo job's checks, and none in two or in no job, on either kind of device.
      const phoneTitles = (await listChecks()).map((path) => path[1]!);
      for (const each of [titles, phoneTitles]) {
        const jobs = DUO_JOBS.map((_, i) => selected(duoPattern(i + 1), each));
        for (const job of jobs) expect(job.length).toBeGreaterThan(0);
        expect(jobs.flat().sort()).toEqual(selected(duoPattern(), each).sort());
        expect(new Set(jobs.flat()).size).toBe(jobs.flat().length);
      }
      // Each entry names one check of the Duo's, so none is a leftover.
      for (const entry of DUO_CHECKS)
        expect(
          titles.filter((title) => title.startsWith(entry)),
          entry,
        ).toHaveLength(1);
      expect(() => duoPattern(0)).toThrow();
      expect(() => duoPattern(DUO_JOBS.length + 1)).toThrow();
      expect(selected(duoPattern(), phoneTitles)).toEqual([
        expect.stringMatching(/^#3369: on the engine: open Duo/),
        expect.stringMatching(/^#6634:/),
        sample,
        firstRun,
        nameValue,
        lists,
        sentFiles,
        frame,
        ...open,
        settingsWidth,
        choices,
      ]);
      const engineRuns = ENGINE_JOBS.flatMap((_, i) => selected(enginePattern(i + 1), phoneTitles));
      expect(engineRuns).toEqual(expect.arrayContaining([...open, settingsWidth]));
      expect(engineRuns.filter((title) => title.startsWith("on the engine: F-665:"))).toHaveLength(
        1,
      );
    },
    LISTING,
  );

  it("are the ones CI's iOS workflow runs, one job each, and a pull request runs its short set", () => {
    const ios = readFileSync(join(ROOT, ".github/workflows/ios.yml"), "utf8");
    const job = ios.slice(ios.indexOf("\n  simulator:\n"), ios.indexOf("\n  report:\n"));
    const all = ENGINE_JOBS.map((_, i) => '"engine-' + (i + 1) + '"');
    const duo = DUO_JOBS.map((_, i) => '"duo-' + (i + 1) + '"');
    expect(job).toContain(
      `(github.event_name == 'pull_request' && '["pr"]' || '[${[...all, ...duo].join(", ")}]')`,
    );
    expect(job).toContain("timeout-minutes: ${{ matrix.job == 'pr' && 120 || 180 }}");
    expect(job).toContain("CLAWTRATE_IOS_DEVICE_TYPE=iPhone Duo");
    expect(job).toContain("CLAWTRATE_IOS_RUNTIME=com.apple.CoreSimulator.SimRuntime.iOS-27-1");
    expect(job).toContain("CLAWTRATE_IOS_RUNTIME: com.apple.CoreSimulator.SimRuntime.iOS-27-2");
    expect(job).toContain("fail-fast: false");
    expect(job).toContain("pattern=$(node apps/mobile/simulator/jobs.ts ${{ matrix.job }})");
    expect(job).toContain(
      'pnpm mobile:check --bail="$FAILURES" --reporter=verbose --testNamePattern="$pattern"',
    );
    expect(ios).toContain("RESULT: ${{ needs.simulator.result }}");
  });

  it("#3707: new checks run only in the last job and title punctuation is literal", () => {
    const titles = ["a (b)? first", "a b second", "new check", "last"];
    const jobs = [["a (b)?"], ["a b"], ["last"]];
    expect(selected(enginePattern(1, jobs), titles)).toEqual([titles[0]]);
    expect(selected(enginePattern(2, jobs), titles)).toEqual([titles[1]]);
    expect(selected(enginePattern(3, jobs), titles)).toEqual(["new check", "last"]);
    expect(selected(enginePattern(1, [[]]), titles)).toEqual(titles);
    expect(() => enginePattern(0, jobs)).toThrow();
    expect(() => enginePattern(4, jobs)).toThrow();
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
    "names engine checks registered on a phone, each by exactly one title, and its pattern selects them alone",
    async () => {
      const titles = (await listChecks()).map((path) => path[1]!);
      const chosen = selected(prPattern(), titles);
      expect(chosen).toHaveLength(PR_CHECKS.length);
      for (const entry of PR_CHECKS)
        expect(chosen.filter((title) => title.startsWith(entry))).toHaveLength(1);
      for (const title of chosen) expect(title.startsWith("on the engine:"), title).toBe(true);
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

  it("#3707: an empty pull request set fails and title punctuation matches literally", () => {
    expect(() => prPattern([])).toThrow();
    expect(selected(prPattern(["a (b)?"]), ["a (b)? c", "a b c"])).toEqual(["a (b)? c"]);
  });
});

describe("the pattern for one check, by the start of its title (#1198)", () => {
  it("selects the one check the start names, after the suite, and refuses a start that names none or several", () => {
    const titles = ["A: one", "A: two", "B: three", "x B: four"];
    expect(selected(checkPattern("B:", titles), titles)).toEqual(["B: three"]);
    expect(selected(checkPattern("A: t", titles), titles)).toEqual(["A: two"]);
    expect(checkPattern("B:", titles)).toBe(`^${SUITE} > (?:B:)`);
    expect(() => checkPattern("C:", titles)).toThrow(`"C:" starts no iOS check's title`);
    expect(() => checkPattern("A:", titles)).toThrow(
      `"A:" starts 2 iOS checks' titles: "A: one…", "A: two…"`,
    );
    expect(() => checkPattern("", titles)).toThrow(`"" starts 4 iOS checks' titles`);
  });

  it("#2761: named iPhone checks share one job only when each names a different check for that build", () => {
    const titles = ["A: first", "A: next", "B. fast", "B1 fast", "on the engine: F-724: words"];
    expect(selected(checkPattern("B. + A: n", titles), titles)).toEqual(["A: next", "B. fast"]);
    expect(() => checkPattern("B. + Gone", titles)).toThrow('"Gone" starts no');
    expect(() => checkPattern("B. + A:", titles)).toThrow('"A:" starts 2');
    expect(() => checkPattern("B. + B. fast", titles)).toThrow("twice");
    expect(() => checkPattern("B. + ", titles)).toThrow();
    expect(() => checkPattern("B. + on the engine:", titles)).toThrow("F-724");
    expect(selected(checkPattern("on the engine: F-724", titles), titles)).toEqual([titles[4]]);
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
    expect(selected(checkPattern("a.b", titles), titles)).toEqual(["a.b one"]);
    expect(selected(checkPattern("c (d)?", titles), titles)).toEqual(["c (d)? three"]);
    expect(selected(checkPattern("e|f", titles), titles)).toEqual(["e|f five"]);
    expect(selected(checkPattern("$(touch g)", titles), titles)).toEqual([titles[7]]);
    expect(selected(checkPattern(titles[7]!, titles), titles)).toEqual([titles[7]]);
    expect(checkPattern("e|f", titles)).toBe(`^${SUITE} > (?:e\\|f)`);
  });

  it(
    "picks each Simulator check by its title or its job list's entry",
    async () => {
      const titles = (await listChecks()).map((path) => path[1]!);
      for (const title of titles)
        expect(selected(checkPattern(title, titles), titles)).toEqual([title]);
      for (const entry of ENGINE_JOBS.flat())
        expect(selected(checkPattern(entry, titles), titles)).toHaveLength(1);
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
        run("on the engine: F-648:"),
        run("Gone:"),
        run("on the engine: F-115:"),
      ]);
      expect(one).toMatchObject({
        code: 0,
        stdout: `${checkPattern("on the engine: F-648:", titles)}\n`,
      });
      expect(none).toMatchObject({ code: 1, stdout: "" });
      expect(none.stderr).toContain(`"Gone:" starts no iOS check's title`);
      expect(several).toMatchObject({ code: 1, stdout: "" });
      expect(several.stderr).toContain(`"on the engine: F-115:" starts 3 iOS checks' titles`);
    },
    LISTING,
  );
});

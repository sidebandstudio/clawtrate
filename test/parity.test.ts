import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkIds,
  isIosCheck,
  listPlaywright,
  listVitest,
  listVitestJson,
  parityProblems,
  parseTable,
  playwrightChecks,
  skipProblems,
  testFiles,
  vitestChecks,
  type CheckPath,
} from "./parity.ts";

const ROOT = join(import.meta.dirname, "..");
// Six listings in parallel (Vitest once at the root, the Simulator suite, and four Playwright
// configs). Collecting all ~250 Vitest files takes ~10 s idle and ~97 s at load ~110, so give
// it room for heavier queues without racing a real assertion failure.
const LISTING = 240_000;

describe("the parity table", () => {
  it(
    "has a check that runs for every row marked done, and every check names a real row",
    async () => {
      const rows = parseTable(readFileSync(join(ROOT, "docs/parity.md"), "utf8"));
      expect(rows.length).toBeGreaterThan(400);
      const configs = [
        "playwright.config.ts",
        "playwright.engine.config.ts",
        "playwright.visual.config.ts",
        "playwright.updates.config.ts",
      ];
      const [vitestJson, simulator, ...playwrightListings] = await Promise.all([
        listVitestJson(ROOT),
        listVitest(ROOT, join(ROOT, "apps/mobile/simulator")),
        ...configs.map((config) => listPlaywright(ROOT, join(ROOT, config))),
      ]);
      const listings = new Map(configs.map((config, i) => [config, playwrightListings[i]!]));
      const desktopUpdates = listings.get("playwright.updates.config.ts") ?? [];
      expect(desktopUpdates.length).toBeGreaterThan(0);
      for (const titlePath of desktopUpdates) expect(checkIds([titlePath])).toContain("F-231");
      expect(checkIds(listings.get("playwright.visual.config.ts") ?? [])).toContain("F-030");
      const desktop = [
        ...vitestChecks(vitestJson, (file) => !isIosCheck(file)),
        ...playwrightListings.flat(),
      ];
      // The iOS app's unit tests, and its Simulator checks (`pnpm mobile:check`).
      const ios = [...vitestChecks(vitestJson, isIosCheck), ...simulator];
      expect(desktop.length).toBeGreaterThan(400);
      expect(ios.length).toBeGreaterThan(5);
      expect(parityProblems(rows, new Set(checkIds(desktop)), new Set(checkIds(ios)))).toEqual([]);
      // No file that names a row skips any of its checks. The guard's own tests are exempt.
      const files = [
        "e2e",
        "e2e-engine",
        "e2e-updates",
        "visual",
        "test",
        "packages",
        "apps",
        "tools",
      ]
        .flatMap((dir) => testFiles(join(ROOT, dir)))
        .map((path) => relative(ROOT, path))
        .filter((path) => !path.startsWith("test/parity"));
      expect(files.length).toBeGreaterThan(20);
      expect(
        files.flatMap((path) => skipProblems(path, readFileSync(join(ROOT, path), "utf8"))),
      ).toEqual([]);
    },
    LISTING,
  );

  it("walks no generated native project or build output, and no link that a build left dangling", () => {
    mkdirSync(join(ROOT, "test-results"), { recursive: true });
    const root = mkdtempSync(join(ROOT, "test-results", "walk-"));
    try {
      for (const dir of [
        "apps/mobile/test",
        "apps/mobile/ios/Pods/Headers",
        "apps/mobile/build/x",
        "apps/desktop/test",
      ])
        mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, "apps/mobile/test/a.test.ts"), "");
      writeFileSync(join(root, "apps/desktop/test/b.test.ts"), "");
      writeFileSync(join(root, "apps/mobile/ios/Pods/c.test.ts"), "");
      writeFileSync(join(root, "apps/mobile/build/x/d.test.ts"), "");
      // A link to a file a build has not written yet, as Pods holds while it installs.
      symlinkSync(join(root, "missing"), join(root, "apps/mobile/ios/Pods/Headers/e.h"));
      symlinkSync(join(root, "missing"), join(root, "apps/desktop/test/f.test.ts"));
      expect(
        testFiles(join(root, "apps"))
          .map((path) => relative(root, path))
          .sort(),
      ).toEqual([
        join("apps", "desktop", "test", "b.test.ts"),
        join("apps", "mobile", "test", "a.test.ts"),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads ids, platforms and statuses from table rows", () => {
    const rows = parseTable(
      [
        "| id | area | platform | behavior | target | dependency | status |",
        "|---|---|---|---|---|---|---|",
        "| F-001 | Onboarding (§1) | both | a | b | c | desktop done |",
        "| F-012 | Sidebar (§2) | desktop | a | b | c | todo |",
        "| F-013 | Sidebar (§2) | desktop | a \\| b | retired: removed in #2; x | c \\| d | retired |",
      ].join("\n"),
    );
    expect(rows).toEqual([
      { id: "F-001", platform: "both", status: "desktop done", target: "b" },
      { id: "F-012", platform: "desktop", status: "todo", target: "b" },
      {
        id: "F-013",
        platform: "desktop",
        status: "retired",
        target: "retired: removed in #2; x",
      },
    ]);
  });

  it("reads the ids at the start of a check's title or a group's title only", () => {
    const checks: CheckPath[] = [
      ["F-013 F-015: pinned tiles"],
      ["F-002, F-003: pairing"],
      ["F-020: working", "the ring turns"],
      ["the rail", "F-471: main view"],
      ["shows F-099 in the middle"],
    ];
    expect(checkIds(checks)).toEqual(["F-013", "F-015", "F-002", "F-003", "F-020", "F-471"]);
  });

  it('reads the ids right after a leading "on the engine: ", and after no other words', () => {
    const checks: CheckPath[] = [
      ["on the engine: F-665 F-622: notices in view"],
      ["on the engine: F-058, F-095: replies"],
      ["on iPhone: F-001: a run"],
      ["On the engine: F-002: case"],
      ["on the engine F-003: no colon"],
      ["x on the engine: F-004: not leading"],
    ];
    expect(checkIds(checks)).toEqual(["F-665", "F-622", "F-058", "F-095"]);
    const engine = 'test("on the engine: F-005: a run", () => {\n  test.skip(true);\n});';
    expect(skipProblems("ios.test.ts", engine)).toEqual([
      "ios.test.ts:2: test.skip in a file whose checks name parity rows",
    ]);
    expect(
      skipProblems("x.test.ts", 'test("on iPhone: F-006: a run", () => { test.skip(true); });'),
    ).toEqual([]);
  });

  it("reads Vitest's and Playwright's listings, and leaves out what Playwright will skip", () => {
    expect(vitestChecks(JSON.stringify([{ name: "group > F-001: a", file: "x" }]))).toEqual([
      ["group", "F-001: a"],
    ]);
    const suite = {
      suites: [
        {
          title: "a.spec.ts",
          specs: [
            { title: "F-001: runs", tests: [{ expectedStatus: "passed" }] },
            { title: "F-002: skipped", tests: [{ expectedStatus: "skipped" }] },
          ],
          suites: [
            {
              title: "F-003: group",
              specs: [{ title: "x", tests: [{ expectedStatus: "passed" }] }],
            },
          ],
        },
      ],
    };
    expect(playwrightChecks(JSON.stringify(suite))).toEqual([
      ["F-001: runs"],
      ["F-003: group", "x"],
    ]);
  });

  it("fails a check that skips itself inside its body, unconditionally or on a condition, and names the file and line", () => {
    const source = [
      'import { test } from "@playwright/test";',
      'test("F-004: no proof", () => {',
      "  test.skip(true);",
      "});",
      'test("F-005: not here", ({ browserName }) => {',
      '  test.skip(browserName === "webkit", "not on WebKit");',
      "});",
    ].join("\n");
    expect(skipProblems("e2e/a.spec.ts", source)).toEqual([
      "e2e/a.spec.ts:3: test.skip in a file whose checks name parity rows",
      "e2e/a.spec.ts:6: test.skip in a file whose checks name parity rows",
    ]);
  });

  it("fails skip, fixme, todo and only as modifiers, and leaves files that name no row alone", () => {
    const lines = [
      'test.describe.only("F-001: group", () => {});',
      'it.todo("F-002: later");',
      'describe.skip("F-003: group", () => {});',
      'test.fixme("F-004: broken", () => {});',
      "test.describe.configure({ mode: 'serial' });",
    ];
    expect(skipProblems("visual/b.spec.ts", lines.join("\n"))).toEqual([
      "visual/b.spec.ts:1: test.describe.only in a file whose checks name parity rows",
      "visual/b.spec.ts:2: it.todo in a file whose checks name parity rows",
      "visual/b.spec.ts:3: describe.skip in a file whose checks name parity rows",
      "visual/b.spec.ts:4: test.fixme in a file whose checks name parity rows",
    ]);
    expect(skipProblems("x.test.ts", 'test("no row here", () => { test.skip(true); });')).toEqual(
      [],
    );
  });

  it("needs a desktop check and an iOS check for a both row that is done, and the platform's own for the rest", () => {
    const rows = [
      { id: "F-001", platform: "both", status: "done" },
      { id: "F-002", platform: "both", status: "done" },
      { id: "F-003", platform: "both", status: "done" },
      { id: "F-004", platform: "iOS", status: "done" },
      { id: "F-005", platform: "iOS", status: "done" },
      { id: "F-006", platform: "desktop", status: "done" },
      { id: "F-007", platform: "both", status: "desktop done" },
    ];
    const desktop = new Set(["F-001", "F-002", "F-005", "F-007"]);
    const ios = new Set(["F-001", "F-003", "F-004", "F-006"]);
    expect(parityProblems(rows, desktop, ios)).toEqual([
      "F-002: marked done, but no iOS check names it",
      "F-003: marked done, but no desktop check names it",
      "F-005: marked done, but no iOS check names it",
      "F-006: marked done, but no desktop check names it",
    ]);
    expect(isIosCheck("/repo/apps/mobile/simulator/pairing.test.ts")).toBe(true);
    expect(isIosCheck("apps\\mobile\\test\\host.test.ts")).toBe(true);
    expect(isIosCheck("/repo/apps/desktop/test/a.test.ts")).toBe(false);
    expect(
      vitestChecks(
        JSON.stringify([
          { name: "F-001: a", file: "/r/apps/mobile/test/a.test.ts" },
          { name: "F-002: b", file: "/r/packages/core/test/b.test.ts" },
        ]),
        isIosCheck,
      ),
    ).toEqual([["F-001: a"]]);
  });

  it("keeps a retired row only with its removal, what went away, and a live successor or a dated decision", () => {
    const rows = [
      { id: "F-001", platform: "both", status: "done", target: "same" },
      { id: "F-002", platform: "desktop", status: "done", target: "same" },
      { id: "F-003", platform: "both", status: "desktop done", target: "same" },
      { id: "F-004", platform: "both", status: "todo", target: "same" },
      { id: "F-005", platform: "iOS", status: "done", target: "same" },
      // Well formed: a successor on both platforms, one on the desktop, and a decision.
      {
        id: "F-010",
        platform: "both",
        status: "retired",
        target: "retired: removed in #10; the old chooser; successor F-001",
      },
      {
        id: "F-011",
        platform: "desktop",
        status: "retired",
        target: "retired: removed in #10; the address form; successor F-002",
      },
      {
        id: "F-012",
        platform: "iOS",
        status: "retired",
        target:
          "retired: removed in #10; the event line; no successor, decided by lead on 2026-12-13",
      },
      // Each of these breaks the rule once.
      { id: "F-020", platform: "desktop", status: "retired", target: "same" },
      {
        id: "F-021",
        platform: "desktop",
        status: "retired",
        target: "retired: removed in #10; itself; successor F-021",
      },
      {
        id: "F-022",
        platform: "desktop",
        status: "retired",
        target: "retired: removed in #10; a chain; successor F-010",
      },
      {
        id: "F-023",
        platform: "desktop",
        status: "retired",
        target: "retired: removed in #10; no check; successor F-004",
      },
      {
        id: "F-024",
        platform: "both",
        status: "retired",
        target: "retired: removed in #10; half done; successor F-003",
      },
      {
        id: "F-025",
        platform: "desktop",
        status: "retired",
        target: "retired: removed in #10; iOS only; successor F-005",
      },
      {
        id: "F-026",
        platform: "desktop",
        status: "retired",
        target: "retired: removed in #10;  ; successor F-002",
      },
      {
        id: "F-027",
        platform: "desktop",
        status: "retired",
        target: "retired: removed in #10; no date; no successor, decided by lead on 2026-13-40",
      },
      {
        id: "F-028",
        platform: "desktop",
        status: "retired",
        target:
          "retired: removed in #10; an unknown role; no successor, decided by the team on 2026-12-13",
      },
      {
        id: "F-029",
        platform: "desktop",
        status: "retired",
        target: "retired: removed in #10; a gap; successor F-099",
      },
      {
        id: "F-030",
        platform: "desktop",
        status: "retired",
        target: "retired: removed in #0; zero; successor F-002",
      },
      {
        id: "F-031",
        platform: "desktop",
        status: "retired",
        target: "retired: removed in #10; UI; successor F-002",
      },
    ];
    const desktop = new Set(["F-001", "F-002", "F-003"]);
    const ios = new Set(["F-001", "F-005"]);
    expect(parityProblems(rows, desktop, ios)).toEqual([
      'F-020: retired, but its target is not "retired: removed in #N; what went away; successor F-NNN" or "…; no successor, decided by lead or product desk on YYYY-MM-DD"',
      "F-021: retired, but names itself as its successor",
      "F-022: retired, but its successor F-010 is retired too",
      "F-023: retired, but its successor F-004 has no check (todo)",
      "F-024: retired, but its successor F-003 has no iOS check",
      "F-025: retired, but its successor F-005 has no desktop check",
      "F-026: retired, but says nothing of what went away",
      'F-027: retired, but "2026-13-40" is not a real date',
      'F-028: retired, but its target is not "retired: removed in #N; what went away; successor F-NNN" or "…; no successor, decided by lead or product desk on YYYY-MM-DD"',
      "F-029: retired, but its successor F-099 is not a row",
      'F-030: retired, but its target is not "retired: removed in #N; what went away; successor F-NNN" or "…; no successor, decided by lead or product desk on YYYY-MM-DD"',
    ]);
  });

  it("fails a done row without a check, a check for no row, and an unknown status", () => {
    const rows = [
      { id: "F-001", platform: "both", status: "desktop done" },
      { id: "F-002", platform: "desktop", status: "done" },
      { id: "F-003", platform: "desktop", status: "desktop done" },
      { id: "F-004", platform: "both", status: "finished" },
      { id: "F-005", platform: "both", status: "todo" },
    ];
    expect(parityProblems(rows, new Set(["F-001", "F-003", "F-999"]))).toEqual([
      "F-002: marked done, but no check that runs names it",
      'F-003: "desktop done" is only for rows whose platform is both',
      'F-004: unknown status "finished"',
      "F-999: a check names it, but the table has no such row",
    ]);
  });
});

// Each case below writes a Vitest file and a Playwright spec whose only mention
// of a row is a check that never runs, lists them with the real runners, and
// expects the row marked done to fail. The folder is inside the checkout so the
// specs can import the runners; test-results/ is ignored by git.
describe("the parity table does not count a check that never runs", () => {
  let dir: string;
  const ROWS = [
    { id: "F-001", platform: "desktop", status: "done" },
    { id: "F-004", platform: "desktop", status: "done" },
  ];

  beforeAll(() => {
    mkdirSync(join(ROOT, "test-results"), { recursive: true });
    dir = mkdtempSync(join(ROOT, "test-results", "parity-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function problemsFor(
    name: string,
    vitestBody: string,
    playwrightBody: string,
  ): Promise<string[]> {
    const folder = join(dir, name);
    mkdirSync(folder);
    writeFileSync(
      join(folder, "vitest.config.mjs"),
      'export default { test: { include: ["*.test.ts"] } };\n',
    );
    writeFileSync(
      join(folder, "a.test.ts"),
      `import { describe, it, test } from "vitest";\ntest("F-001: runs", () => {});\n${vitestBody}\n`,
    );
    writeFileSync(
      join(folder, "playwright.config.mjs"),
      "export default { testDir: '.', testMatch: '*.spec.ts' };\n",
    );
    writeFileSync(
      join(folder, "a.spec.ts"),
      `import { test } from "@playwright/test";\ntest("F-001: runs", () => {});\n${playwrightBody}\n`,
    );
    const [vitest, playwright] = await Promise.all([
      listVitest(ROOT, folder),
      listPlaywright(ROOT, join(folder, "playwright.config.mjs")),
    ]);
    // The check that runs is seen by both runners, so the listing works.
    expect(checkIds(vitest)).toEqual(["F-001"]);
    expect(checkIds(playwright)).toEqual(["F-001"]);
    return parityProblems(ROWS, new Set(checkIds([...vitest, ...playwright])));
  }

  const FAILS = ["F-004: marked done, but no check that runs names it"];

  it(
    "a skipped, fixme or todo check",
    async () => {
      expect(
        await problemsFor(
          "skipped",
          [
            'test.skip("F-004: no proof", () => {});',
            'it.todo("F-004: later");',
            'describe.skip("F-004: group", () => { test("x", () => {}); });',
          ].join("\n"),
          [
            'test.skip("F-004: no proof", () => {});',
            'test.fixme("F-004: broken", () => {});',
            'test.describe.skip("F-004: group", () => { test("x", () => {}); });',
          ].join("\n"),
        ),
      ).toEqual(FAILS);
    },
    LISTING,
  );

  it(
    "a check that is never reached",
    async () => {
      const body = [
        "// eslint-disable-next-line no-constant-condition",
        'if (false) test("F-004: no proof", () => {});',
        'function never() { test("F-004: no proof", () => {}); }',
        "void never;",
      ].join("\n");
      expect(await problemsFor("unreachable", body, body)).toEqual(FAILS);
    },
    LISTING,
  );

  it(
    "a check that is commented out",
    async () => {
      const body = [
        '// test("F-004: no proof", () => {});',
        '/* test("F-004: no proof", () => {}); */',
      ].join("\n");
      expect(await problemsFor("commented", body, body)).toEqual(FAILS);
    },
    LISTING,
  );
});

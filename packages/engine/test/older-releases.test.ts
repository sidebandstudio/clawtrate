// The released apps checked against this engine (older-clients.connected.ts), and this app checked
// against a released engine (older-engine.connected.ts), are named once, in
// older-releases.json, and everything that prepares and runs them reads that list: CI's one step,
// the script it calls and the test itself. Read from files alone, with no network, so `pnpm test`
// says when they part ways, and that the connected cases stay out of it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const releases = JSON.parse(read("packages/engine/test/older-releases.json")) as {
  tag?: string;
  /** A client pinned by its commit alone, named in place of a tag. */
  name?: string;
  commit: string;
  /** Checked only for the agent kinds it is sent: the connected test's agent cases. */
  kindsOnly?: true;
  asks?: true;
  /** Checked only for a task's rows: the connected test's last cases. */
  rowsOnly?: true;
  /** A release that keeps structured briefs, checked for those alone. */
  briefsOnly?: true;
}[];

describe("the released apps checked against this engine", () => {
  it("are pinned by tag and full commit, or a client named for its commit and checked for its rows alone", () => {
    expect(releases.length).toBeGreaterThan(0);
    for (const { tag, name, commit, rowsOnly } of releases) {
      expect(commit).toMatch(/^[0-9a-f]{40}$/);
      if (tag !== undefined) {
        expect(tag).toMatch(/^v\d+\.\d+\.\d+$/);
        expect(name).toBeUndefined();
      } else {
        expect(name).toBe(`${name?.split(" at ")[0]} at ${commit.slice(0, 8)}`);
        expect(name).toMatch(/^\w+ client at [0-9a-f]{8}$/);
        expect(rowsOnly).toBe(true);
      }
    }
    expect(new Set(releases.map((each) => each.commit)).size).toBe(releases.length);
  });

  it("are the ones the script prepares and the connected test reads", () => {
    expect(read("packages/engine/test/older-clients-prepare.sh")).toContain("older-releases.json");
    const connected = read("packages/engine/test/older-clients.connected.ts");
    expect(connected).toContain('new URL("./older-releases.json", import.meta.url)');
    expect(connected).not.toMatch(/\bfetch\b/);
  });

  it("run once in CI, which fails unless every connected case runs and passes", () => {
    const ci = read(".github/workflows/ci.yml");
    const step = /^  older-clients:\n((?: {4}.*\n)+)/m.exec(ci)?.[1] ?? "";
    expect(ci.match(/pnpm test:older-clients\b/g)).toHaveLength(1);
    expect(step).toContain(
      'bash packages/engine/test/older-clients-prepare.sh "$RUNNER_TEMP/older-clients"',
    );
    expect(step).toContain(
      'CLAWTRATE_OLDER_CLIENTS="$RUNNER_TEMP/older-clients" pnpm test:older-clients',
    );
    // Each group runs only against the releases that exercise that behaviour.
    const source = read("packages/engine/test/older-clients.connected.ts");
    const kinds = source.indexOf("describe.each(BEFORE_RETRIES)");
    const questions = source.indexOf("describe.each(DESIGNERS)");
    const rows = source.indexOf("describe.each(ROWS)");
    const cards = source.indexOf("describe.each(CARDS)");
    const all = source.indexOf("describe.each(PINNED)");
    expect(kinds).toBeGreaterThan(0);
    expect(questions).toBeGreaterThan(kinds);
    expect(rows).toBeGreaterThan(questions);
    expect(cards).toBeGreaterThan(rows);
    expect(all).toBeGreaterThan(cards);
    // The last ones are counted for every release, so no other group may stand among them.
    expect(source.slice(all)).not.toMatch(/describe\.each\((?!PINNED\))/);
    const count = (text: string) => text.match(/^(?: {2}| {4})it\(/gm)?.length ?? 0;
    const earlier = releases.filter((each) => !each.asks && !each.rowsOnly && !each.briefsOnly);
    const designers = releases.filter((each) => each.asks);
    const shown = releases.filter((each) => each.asks || each.rowsOnly);
    const carded = releases.filter((each) => each.asks || each.rowsOnly || each.briefsOnly);
    expect(designers.length).toBeGreaterThan(0);
    const expected =
      earlier.filter((each) => !each.kindsOnly).length * count(source.slice(0, kinds)) +
      earlier.length * count(source.slice(kinds, questions)) +
      designers.length * count(source.slice(questions, rows)) +
      shown.length * count(source.slice(rows, cards)) +
      carded.length * count(source.slice(cards, all)) +
      releases.length * count(source.slice(all)) +
      // This app's own client against a released engine, run once (`older-engine.connected.ts`).
      (read("packages/engine-client/test/older-engine.connected.ts").match(/^it\(/gm)?.length ?? 0);
    expect(expected).toBeGreaterThan(0);
    expect(step).toContain(
      `ran.numTotalTests !== ${expected} || ran.numPassedTests !== ${expected}`,
    );
    expect(step).toContain(`Expected ${expected} connected cases to pass.`);
  });

  it("are kept out of `pnpm test`, and run by their own command", () => {
    const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts["test:older-clients"]).toBe("vitest run -c vitest.older-clients.config.ts");
    expect(read("vitest.older-clients.config.ts")).toContain(
      '"packages/engine/test/older-clients.connected.ts"',
    );
    // The ordinary run takes `*.test.ts` files only.
    expect(read("vitest.config.ts")).toContain('"packages/*/test/**/*.test.ts"');
    expect("older-clients.connected.ts").not.toMatch(/\.test\.ts$/);
  });
});

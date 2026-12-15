// The released apps checked against this engine (older-clients.connected.ts) are named once, in
// older-releases.json, and everything that prepares and runs them reads that list: CI's one step,
// the script it calls and the test itself. Read from files alone, with no network, so `pnpm test`
// says when they part ways, and that the connected cases stay out of it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const releases = JSON.parse(read("packages/engine/test/older-releases.json")) as {
  tag: string;
  commit: string;
  /** Checked only for the agent kinds it is sent: the connected test's last case alone. */
  kindsOnly?: true;
}[];

describe("the released apps checked against this engine", () => {
  it("are pinned by tag and full commit", () => {
    expect(releases.length).toBeGreaterThan(0);
    for (const { tag, commit } of releases) {
      expect(tag).toMatch(/^v\d+\.\d+\.\d+$/);
      expect(commit).toMatch(/^[0-9a-f]{40}$/);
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
    const step = /- if: matrix\.shard == 1\n {8}run: \|\n((?: {10}.*\n)+)/.exec(ci)?.[1] ?? "";
    expect(step).toContain(
      'bash packages/engine/test/older-clients-prepare.sh "$RUNNER_TEMP/older-clients"',
    );
    expect(step).toContain(
      'CLAWTRATE_OLDER_CLIENTS="$RUNNER_TEMP/older-clients" pnpm test:older-clients',
    );
    // Each release's cases: the retry cases for every release but one checked only for the kinds
    // it is sent, and the kinds cases for every release.
    const source = read("packages/engine/test/older-clients.connected.ts");
    const split = source.indexOf("on an engine offering every agent it knows");
    expect(split).toBeGreaterThan(0);
    const count = (text: string) => text.match(/^ {4}it\(/gm)?.length ?? 0;
    const kindsOnly = releases.filter((each) => each.kindsOnly === true).length;
    const expected =
      (releases.length - kindsOnly) * count(source.slice(0, split)) +
      releases.length * count(source.slice(split));
    expect(expected).toBeGreaterThan(0);
    expect(step).toContain(
      `ran.numTotalTests !== ${expected} || ran.numPassedTests !== ${expected}`,
    );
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

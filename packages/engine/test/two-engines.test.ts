// The check of two engines joined over a cut connection (two-engines.connected.ts) runs in a
// workflow of its own, against releases pinned by commit. Read from files alone, with no network,
// so `pnpm test` says when they part ways, and that the check stays out of it.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

it("#2531: two engines are checked against releases pinned by tag and full commit, in a workflow that reads the repository and uses no secret", () => {
  const releases = JSON.parse(read("packages/engine/test/two-engines.json")) as {
    tag: string;
    commit: string;
  }[];
  expect(releases).toHaveLength(3);
  for (const { tag, commit } of releases) {
    expect(tag).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(commit).toMatch(/^[0-9a-f]{40}$/);
  }
  const workflow = read(".github/workflows/two-engines.yml");
  expect(workflow).toMatch(/^permissions:\n  contents: read\n\n/m);
  expect(workflow.match(/permissions:/g)).toHaveLength(1);
  expect(workflow).not.toMatch(/secrets\.|github\.token|GITHUB_TOKEN/);
  expect(workflow).toContain("persist-credentials: false");
  expect(workflow).toContain(
    'older-clients-prepare.sh "$RUNNER_TEMP/two-engines" "" packages/engine/test/two-engines.json',
  );
  expect(workflow).toContain("run: pnpm test:two-engines\n");
  const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
  expect(scripts["test:two-engines"]).toBe("vitest run -c vitest.two-engines.config.ts");
  expect(read("vitest.two-engines.config.ts")).toContain(
    '"packages/engine/test/two-engines.connected.ts"',
  );
});

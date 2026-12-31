import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};
const TEXT = readFileSync(join(ROOT, ".github/workflows/testflight.yml"), "utf8");
type Job = { environment?: string; steps: { uses?: string; run?: string }[] };
const { on, jobs } = yaml.load(TEXT) as { on: object; jobs: Record<string, Job> };

it("#6943: only the upload job reads the signing secrets, and it runs no repository code", () => {
  expect(Object.keys(on)).toEqual(["workflow_dispatch"]);
  const withSecrets = Object.entries(jobs).filter(
    ([, job]) => job.environment || JSON.stringify(job).includes("secrets."),
  );
  expect(withSecrets.map(([name]) => name)).toEqual(["upload"]);
  const { steps } = jobs.upload!;
  expect(steps.flatMap((step) => step.uses ?? [])).toEqual(["actions/download-artifact@v8"]);
  expect(steps.map((step) => step.run).join("\n")).not.toMatch(
    /\b(git|gh|node|npm|npx|pnpm|pod)\s/,
  );
  expect(TEXT).toContain("<key>testFlightInternalTestingOnly</key><true/>");
});

// The visual fixture's two picture modes (CLAWTRATE_VISUAL_PICTURES): unset and `capture` on a
// stand-in page with no browser.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const PLAYWRIGHT = join(ROOT, "node_modules/@playwright/test/cli.js");
mkdirSync(join(ROOT, "test-results"), { recursive: true });
// Inside the checkout, so the spec below resolves @playwright/test.
const dir = mkdtempSync(join(ROOT, "test-results", "visual-pictures-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

writeFileSync(
  join(dir, "playwright.config.ts"),
  `export default {
  testDir: ".",
  outputDir: "out",
  snapshotPathTemplate: "{testDir}/records/{arg}{ext}",
  expect: { timeout: 300 },
  reporter: "line",
};
`,
);
mkdirSync(join(dir, "records"));
writeFileSync(join(dir, "records", "shot.aria.yml"), '- paragraph: "Saved"\n');
writeFileSync(
  join(dir, "modes.spec.ts"),
  `import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "@playwright/test";
import { expect } from ${JSON.stringify(join(ROOT, "visual/fixture.ts"))};

/** A page that shows the words given and saves what it is asked to shoot. */
function standIn(words: string) {
  const shots: string[] = [];
  const region = {
    evaluate: async () => [],
    ariaSnapshot: async () => \`- paragraph: "\${words}"\`,
  };
  const page = {
    goto: async () => null,
    locator: () => region,
    evaluate: async () => [],
    screenshot: async ({ path }: { path: string }) => {
      shots.push(path);
      writeFileSync(path, "a picture");
    },
  };
  return { page, shots };
}

test("the same words", async ({}, info) => {
  const { page, shots } = standIn("Saved");
  await expect(page as never).toHaveScreenshot("shot.png");
  const picture = join(info.project.outputDir, "pictures", "shot.png");
  if (process.env.CLAWTRATE_VISUAL_PICTURES === "capture") {
    expect(shots).toEqual([picture]);
    expect(existsSync(picture)).toBe(true);
  } else expect(shots).toEqual([]);
});

test("a changed word", async () => {
  const { page, shots } = standIn("Sent");
  const error = await expect(page as never)
    .toHaveScreenshot("shot.png")
    .then(() => null, (error: Error) => error);
  // Without the diff's colours.
  const message = error?.message.replace(/\\u001b\\[[0-9;]*m/g, "");
  expect(message).toContain('- - paragraph: \\"Saved\\"');
  expect(message).toContain('+ - paragraph: \\"Sent\\"');
  expect(shots.length).toBe(process.env.CLAWTRATE_VISUAL_PICTURES === "capture" ? 1 : 0);
});
`,
);

/** The run's output, and whether it passed. */
const run = (pictures?: string) =>
  promisify(execFile)(
    process.execPath,
    [PLAYWRIGHT, "test", "-c", join(dir, "playwright.config.ts")],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        CI: "",
        CLAWTRATE_VISUAL_PICTURES: pictures ?? "",
        // Its compile cache goes with the folder.
        PLAYWRIGHT_TRANSFORM_CACHE_DIR: join(dir, "transform-cache"),
      },
    },
  ).then(
    ({ stdout }) => ({ passed: true, output: stdout }),
    (error: { stdout?: string; stderr?: string }) => ({
      passed: false,
      output: `${error.stdout ?? ""}${error.stderr ?? ""}`,
    }),
  );

describe("the visual fixture's pictures", () => {
  it("unset: takes no picture, needs no PNG and fails on a changed word", async () => {
    const { passed, output } = await run();
    expect(output).toMatch(/2 passed/);
    expect(passed, output).toBe(true);
  }, 60_000);

  it("capture: saves each picture by its name and compares none", async () => {
    const { passed, output } = await run("capture");
    expect(output).toMatch(/2 passed/);
    expect(passed, output).toBe(true);
    expect(existsSync(join(dir, "out", "pictures", "shot.png"))).toBe(true);
  }, 60_000);
});

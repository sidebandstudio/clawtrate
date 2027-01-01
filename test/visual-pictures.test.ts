// The visual fixture's two picture modes (CLAWTRATE_VISUAL_PICTURES): unset and `capture` on a
// stand-in page with no browser.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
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

if (process.env.CI) {
  test("several captures in one case", async () => {
    await expect(standIn("New").page as never).toHaveScreenshot("setup/new.png");
    await expect(standIn("Sent").page as never).toHaveScreenshot("shot.png");
    await expect(standIn("Saved").page as never).toHaveScreenshot("last.png");
  });
} else test("a changed word", async () => {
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
const run = (pictures?: string, ci = false, args: string[] = []) =>
  promisify(execFile)(
    join(ROOT, "node_modules/.bin/playwright"),
    ["test", "-c", join(dir, "playwright.config.ts"), ...args],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        CI: ci ? "true" : "",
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

  it("#6822: Pictures keeps missing and changed text, fails and takes the next shot", async () => {
    const records = join(dir, "records");
    const pictures = join(dir, "out", "pictures");
    writeFileSync(join(records, "last.aria.yml"), '- paragraph: "Saved"\n');

    const gate = await run(undefined, true);
    expect(gate.passed).toBe(false);
    expect(gate.output).toContain("No text snapshot");
    expect(gate.output).not.toContain("the scene's text matches");

    const { passed, output } = await run("capture", true);
    expect(passed).toBe(false);
    expect(output).toContain("No text snapshot");
    expect(output).toContain("the scene's text matches");
    expect(readFileSync(join(pictures, "setup/new-actual.aria.yml"), "utf8")).toBe(
      '- paragraph: "New"\n',
    );
    expect(readFileSync(join(pictures, "shot-actual.aria.yml"), "utf8")).toBe(
      '- paragraph: "Sent"\n',
    );
    expect(existsSync(join(pictures, "setup/new.png"))).toBe(true);
    expect(existsSync(join(pictures, "last.png"))).toBe(true);
    expect(existsSync(join(pictures, "last-actual.aria.yml"))).toBe(false);
    expect(existsSync(join(records, "setup-new.aria.yml"))).toBe(false);
    expect(readFileSync(join(records, "shot.aria.yml"), "utf8")).toBe('- paragraph: "Saved"\n');
  }, 60_000);

  it("#9085: an update records a card once its buttons work, and looks once where nothing changed", async () => {
    const records = join(dir, "records");
    const ready = '- button "Allow"\n';
    writeFileSync(join(records, "same.aria.yml"), ready);
    writeFileSync(join(records, "changed.aria.yml"), '- button "Send"\n');
    writeFileSync(
      join(dir, "update.spec.ts"),
      `import { test } from "@playwright/test";
import { expect } from ${JSON.stringify(join(ROOT, "visual/fixture.ts"))};

/** A page with a card whose button is disabled for its first 600 ms. */
function card() {
  let from = 0;
  let looks = 0;
  const region = {
    evaluate: async () => [],
    ariaSnapshot: async () => {
      looks++;
      from ||= Date.now();
      return Date.now() - from < 600 ? '- button "Allow" [disabled]' : '- button "Allow"';
    },
  };
  const page = { goto: async () => null, locator: () => region, evaluate: async () => [] };
  return { page, looks: () => looks };
}

for (const name of ["same", "changed", "added"])
  test(name, async () => {
    const { page, looks } = card();
    await expect(page as never).toHaveScreenshot(name + ".png");
    const before = looks();
    await expect(page as never).toHaveScreenshot(name + ".png");
    expect(looks() - before).toBe(1);
  });
`,
    );
    const { passed, output } = await run(undefined, false, [
      "update.spec.ts",
      "--update-snapshots=changed",
    ]);
    expect(passed, output).toBe(true);
    for (const name of ["same", "changed", "added"])
      expect(readFileSync(join(records, `${name}.aria.yml`), "utf8"), name).toBe(ready);
  }, 60_000);
});

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

it("#1649: every filled system button on iPhone is mainButton, whose label reads on the accent in dark", () => {
  const root = join(import.meta.dirname, "../src");
  const bare = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
    (file) =>
      /\.tsx?$/.test(file) &&
      file !== join("components", "ui.tsx") &&
      readFileSync(join(root, file), "utf8").includes('"borderedProminent"'),
  );
  expect(bare).toEqual([]);
});

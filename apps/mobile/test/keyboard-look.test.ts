// The app's light and dark follow the system's appearance, and so does a keyboard whose field
// leaves `keyboardAppearance` unset, even while it is up. A field that sets it keeps the look the
// keyboard opened with when the appearance changes: React Native doesn't reload a keyboard that
// is already up, so a dark keyboard stayed under a chat that had turned light.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

const SRC = join(import.meta.dirname, "../src");

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(join(dir, entry.name))
      : /\.tsx?$/.test(entry.name)
        ? [join(dir, entry.name)]
        : [],
  );

it("#5958: no text field sets its keyboard's look, so the keyboard changes with the app's light or dark", () => {
  const set = sources(SRC).flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, at) =>
        line.includes("keyboardAppearance") ? [`${relative(SRC, file)}:${at + 1}`] : [],
      ),
  );
  expect(set).toEqual([]);
});

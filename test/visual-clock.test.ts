// Every screen test runs on a clock it set itself. On the runner's clock a screen reads "Today" in
// one hour and "Yesterday" in the next, so the test passes or fails by the time of day.
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const FOLDER = new URL("../visual/", import.meta.url);
const SETS = /\.clock\.(setFixedTime|install)\(/;
/** Where a test, or a function that opens a page for one, begins. */
const BEGINS =
  /^\s*(test(\.beforeEach|\.only)?\(|(export )?(async )?function |(export )?const \w+ = (async )?\()/;
const NAMED = /^(?:export )?(?:(?:async )?function (\w+)|const (\w+) = (?:async )?\()/;
/** The comment right above that says why a test needs the real one, or where it was set. */
const SAYS = /^\s*\/\/ The page's (own )?clock:/;
/** The app's own page, as every fixture address names it. */
const APP = /\.goto\(\s*["`]\/\?/;

/** Each file of `visual/` in lines, by its name. */
const files = new Map(
  readdirSync(FOLDER)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => [file, readFileSync(new URL(file, FOLDER), "utf8").split("\n")]),
);

const setsClock = (text: string, setters: ReadonlySet<string>): boolean =>
  SETS.test(text) || [...text.matchAll(/\b(\w+)\(/g)].some(([, name]) => setters.has(name!));

/** The functions of these files that set a page's clock, themselves or by another of them. */
function clockSetters(sources: readonly (readonly string[])[]): Set<string> {
  const bodies = sources.flatMap((lines) =>
    lines.flatMap((line, at) => {
      const [, called, held] = NAMED.exec(line) ?? [];
      const name = called ?? held;
      if (name === undefined) return [];
      const end = lines.findIndex((each, index) => index > at && /^[})]/.test(each));
      return [{ name, body: lines.slice(at + 1, end).join("\n") }];
    }),
  );
  const setters = new Set<string>();
  for (let size = -1; size !== setters.size;) {
    size = setters.size;
    for (const { name, body } of bodies) if (setsClock(body, setters)) setters.add(name);
  }
  return setters;
}

const indent = (line: string): number => line.search(/\S/);

/** What runs before each test that begins at `from`: the hooks of the groups it is in. */
function hooksBefore(lines: readonly string[], from: number): string {
  let depth = indent(lines[from]!);
  const hooks: string[] = [];
  for (let at = from - 1; at >= 0; at--) {
    const here = indent(lines[at]!);
    if (here === -1 || here > depth) continue;
    depth = here;
    if (!/^\s*test\.beforeEach\(/.test(lines[at]!)) continue;
    const end = lines.findIndex((each, index) => index > at && indent(each) <= here);
    hooks.push(lines.slice(at, end).join("\n"));
  }
  return hooks.join("\n");
}

/** Each place that opens the app on the real clock and doesn't say why, as `file:line`. */
function onRealClock(all: ReadonlyMap<string, readonly string[]>): string[] {
  const helpers = [...all].filter(([file]) => !file.endsWith(".spec.ts")).map(([, lines]) => lines);
  return [...all].flatMap(([file, lines]) => {
    const setters = clockSetters([...helpers, lines]);
    return lines.flatMap((line, at) => {
      if (!line.includes(".goto(") || !APP.test(line + (lines[at + 1] ?? ""))) return [];
      const from = lines.findLastIndex((each, index) => index < at && BEGINS.test(each));
      const before = [hooksBefore(lines, from), ...lines.slice(from, at)].join("\n");
      if (setsClock(before, setters)) return [];
      const above = lines.findLastIndex((each, index) => index < at && !/^\s*\/\//.test(each));
      return lines.slice(above + 1, at).some((each) => SAYS.test(each))
        ? []
        : [`${file}:${at + 1}`];
    });
  });
}

it("#5276: every screen test sets the page's clock before it opens the app, or says why not", () => {
  expect(onRealClock(files)).toEqual([]);
});

it("#5276: a clock set in another test, or by a function of another file, doesn't count", () => {
  const opens = (...before: string[]) =>
    onRealClock(
      new Map([
        [
          "fixture.ts",
          ["export async function open(page) {", "  await page.clock.setFixedTime(NOW);", "}"],
        ],
        ["other.spec.ts", ["async function held(page) {", "  await page.clock.install();", "}"]],
        ["one.spec.ts", [...before, "  await page.goto(`/?scene=main`);", "});"]],
      ]),
    );
  const bare = "test('one', async ({ page }) => {";
  expect(opens(bare)).toEqual(["one.spec.ts:2"]);
  expect(opens(bare, "  await held(page);")).toEqual(["one.spec.ts:3"]);
  expect(opens(bare, "  await page.clock.install();", "});", bare)).toEqual(["one.spec.ts:5"]);
  expect(opens(bare, "  // Frames are measured here.")).toEqual(["one.spec.ts:3"]);
  for (const fine of [
    "  await page.clock.setFixedTime(NOW);",
    "  await open(page);",
    "  // The page's own clock: frames are measured as the browser draws them.",
  ])
    expect(opens(bare, fine)).toEqual([]);

  const group = (name: string, ...inside: string[]) => [
    `test.describe("${name}", () => {`,
    ...inside.map((line) => `  ${line}`),
  ];
  const hook = "test.beforeEach(({ page }) => page.clock.setFixedTime(NOW));";
  expect(opens(...group("one", hook, "", bare))).toEqual([]);
  expect(opens(hook, ...group("one", bare))).toEqual([]);
  expect(opens(...group("other", hook), "});", ...group("one", bare))).toEqual(["one.spec.ts:6"]);
});

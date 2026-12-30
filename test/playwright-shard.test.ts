import { join } from "node:path";
import { expect, test } from "vitest";
import { balance, shardConfig, specWeights } from "../tools/playwright-shard.ts";
import { ROOT, workingSpecs } from "./ci-gate.ts";

const specs = {
  visual: workingSpecs(ROOT, "visual"),
  "e2e-engine": workingSpecs(ROOT, "e2e-engine"),
};

for (const [suite, total] of [
  ["visual", 16],
  ["e2e-engine", 6],
] as const) {
  test(`#2761: a ${suite} spec runs alone only when its entire path matches`, () => {
    const file = specs[suite][0]!;
    const { testMatch } = shardConfig(suite, "1/1", file);
    expect(testMatch).toHaveLength(1);
    expect(testMatch![0]!.test(join(ROOT, file))).toBe(true);
    expect(testMatch![0]!.test(join(ROOT, file.replace(".", "x")))).toBe(false);
    expect(() => shardConfig(suite, "1/2", file)).toThrow();
    expect(() => shardConfig(suite, "1/1", `${suite}/.*.spec.ts`)).toThrow();
  });

  test(`#2761: the ${suite} jobs select each spec in the checkout exactly once`, () => {
    const files = specs[suite];
    const runs = Array.from({ length: total }, (_, i) => {
      const { testMatch } = shardConfig(suite, `${i + 1}/${total}`, "", "");
      const selected = files.filter((file) =>
        testMatch!.some((pattern) => pattern.test(join(ROOT, file))),
      );
      expect(selected.length).toBeGreaterThan(0);
      expect(selected).toHaveLength(testMatch!.length);
      return selected;
    });
    expect(runs.flat().sort()).toEqual(files.toSorted());
  });
}

test("#2761: only the remaining light jobs split the filtered tests", () => {
  const total = specs.visual.length + 1;
  expect(shardConfig("visual", `2/${total}`, "", "twins")).toEqual({
    shard: { current: 2, total },
  });
  expect(() => shardConfig("visual", `2/${total}`, "", "twinless")).toThrow();
  expect(shardConfig("visual", "2/5", "", "twinless").testMatch).toBeDefined();
  expect(shardConfig("e2e-engine", "2/5", "", "twins").testMatch).toBeDefined();
  const spec = specs.visual[0]!;
  expect(shardConfig("visual", "1/1", spec, "twins").testMatch).toHaveLength(1);
});

test("#2761: long files start on separate shards and equal durations ignore directory order", () => {
  const files = ["a", "b", "c", "d"];
  const seconds = (file: string) => (file === "c" ? 50 : 1);
  expect(balance(files, 2, seconds)).toEqual([["c"], ["a", "b", "d"]]);
  expect(balance(files.toReversed(), 2, seconds)).toEqual(balance(files, 2, seconds));
});

test("#2761: an invalid or empty shard fails before loading a browser", () => {
  for (const shard of ["", "1", "1/0", "0/6", "7/6", "2/6extra", "1/999999999"]) {
    expect(() => shardConfig("visual", shard, "", "")).toThrow();
  }
});

test("#7087: a new spec gets the middle measured time of the suite, independent of file size", () => {
  const files = ["a", "b", "c", "d", "new"];
  const weight = specWeights(files, { a: 1, b: 3, c: 5, d: 100, removed: 99 });
  expect(files.map(weight)).toEqual([1, 3, 5, 100, 4]);
  expect(specWeights(files, { a: 0, b: -1, c: NaN })("new")).toBe(1);
});

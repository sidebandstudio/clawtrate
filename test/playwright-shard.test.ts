import { join } from "node:path";
import { expect, test } from "vitest";
import { balance, shardConfig } from "../tools/playwright-shard.ts";
import { ROOT, tracked } from "./ci-gate.ts";

for (const [suite, total] of [
  ["visual", 16],
  ["e2e-engine", 6],
] as const) {
  test(`#2761: the ${suite} jobs select each tracked spec exactly once`, () => {
    const files = tracked(`${suite}/*.spec.ts`, `${suite}/**/*.spec.ts`);
    const runs = Array.from({ length: total }, (_, i) => {
      const { testMatch } = shardConfig(suite, `${i + 1}/${total}`);
      const selected = files.filter((file) =>
        testMatch!.some((pattern) => pattern.test(join(ROOT, file))),
      );
      expect(selected.length).toBeGreaterThan(0);
      expect(selected).toHaveLength(testMatch!.length);
      return selected;
    });
    expect(runs.flat().sort()).toEqual(files.sort());
  });
}

test("#2761: long files start on separate shards and equal durations ignore directory order", () => {
  const files = ["a", "b", "c", "d"];
  const seconds = (file: string) => (file === "c" ? 50 : 1);
  expect(balance(files, 2, seconds)).toEqual([["c"], ["a", "b", "d"]]);
  expect(balance(files.toReversed(), 2, seconds)).toEqual(balance(files, 2, seconds));
});

test("#2761: an invalid or empty shard fails before loading a browser", () => {
  for (const shard of ["", "1", "1/0", "0/6", "7/6", "2/6extra", "1/999999999"]) {
    expect(() => shardConfig("visual", shard)).toThrow();
  }
});

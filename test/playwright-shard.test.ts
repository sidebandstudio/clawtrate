import { join } from "node:path";
import { expect, test } from "vitest";
import { balance, shardConfig } from "../tools/playwright-shard.ts";
import { ROOT, tracked } from "./ci-gate.ts";

for (const [suite, total] of [
  ["visual", 16],
  ["e2e-engine", 6],
] as const) {
  test(`#2761: a ${suite} spec runs alone only when its entire path matches`, () => {
    const file = tracked(`${suite}/*.spec.ts`)[0]!;
    const { testMatch } = shardConfig(suite, "1/1", file);
    expect(testMatch).toHaveLength(1);
    expect(testMatch![0]!.test(join(ROOT, file))).toBe(true);
    expect(testMatch![0]!.test(join(ROOT, file.replace(".", "x")))).toBe(false);
    expect(() => shardConfig(suite, "1/2", file)).toThrow();
    expect(() => shardConfig(suite, "1/1", `${suite}/.*.spec.ts`)).toThrow();
  });

  test(`#2761: the ${suite} jobs select each tracked spec exactly once`, () => {
    const files = tracked(`${suite}/*.spec.ts`, `${suite}/**/*.spec.ts`);
    const runs = Array.from({ length: total }, (_, i) => {
      const { testMatch } = shardConfig(suite, `${i + 1}/${total}`, "", "");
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

test("#2761: only the remaining light jobs split the filtered tests", () => {
  const total = tracked("visual/*.spec.ts", "visual/**/*.spec.ts").length + 1;
  expect(shardConfig("visual", `2/${total}`, "", "twins")).toEqual({
    shard: { current: 2, total },
  });
  expect(() => shardConfig("visual", `2/${total}`, "", "twinless")).toThrow();
  expect(shardConfig("visual", "2/5", "", "twinless").testMatch).toBeDefined();
  expect(shardConfig("e2e-engine", "2/5", "", "twins").testMatch).toBeDefined();
  const spec = tracked("visual/*.spec.ts")[0]!;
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

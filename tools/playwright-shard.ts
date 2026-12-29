// Most jobs split whole files before Playwright loads the tests.
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
export type Suite = "visual" | "e2e-engine";

export function specFiles(suite: Suite) {
  return globSync("**/*.spec.ts", {
    cwd: join(ROOT, suite),
    exclude: ["baselines/**", "linux/**"],
  }).map((file) => suite + "/" + file.replaceAll("\\", "/"));
}

export function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (!sorted.length) return undefined;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export function specWeights(files: string[], times: Record<string, number>) {
  const measured = (file: string) => {
    const time = times[file];
    return time && Number.isFinite(time) && time > 0 ? time : undefined;
  };
  const fallback = median(files.map(measured).filter((time) => time !== undefined)) ?? 1;
  return (file: string) => measured(file) ?? fallback;
}

export function balance(files: string[], total: number, seconds: (path: string) => number) {
  if (!Number.isInteger(total) || total < 1 || total > files.length)
    throw new Error("Expected at least one test file per shard");
  // Use the path to break ties identically across machines and locales.
  const weighted = files.map((file) => ({ file, weight: seconds(file) }));
  weighted.sort((a, b) => b.weight - a.weight || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const loads = Array<number>(total).fill(0);
  const shards = Array.from({ length: total }, () => [] as string[]);
  for (const { file, weight } of weighted) {
    const lightest = loads.indexOf(Math.min(...loads));
    shards[lightest]!.push(file);
    loads[lightest] = loads[lightest]! + weight;
  }
  return shards;
}

export function shardConfig(
  suite: Suite,
  shard = process.env.CLAWTRATE_PLAYWRIGHT_SHARD,
  spec = process.env.CLAWTRATE_PLAYWRIGHT_SPEC,
  light = process.env.CLAWTRATE_VISUAL_LIGHT,
) {
  if (spec && shard !== "1/1") throw new Error("A single spec needs exactly one shard");
  if (shard === undefined) return {};
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard);
  if (!match || Number(match[1]) > Number(match[2]))
    throw new Error("Expected CLAWTRATE_PLAYWRIGHT_SHARD to be a shard like 2/6");
  const current = Number(match[1]);
  const total = Number(match[2]);
  // Light scenes can be a small part of a long file. The visual config
  // checks the test count after filtering, then Playwright splits the tests.
  if (suite === "visual" && !spec && light === "twins") return { shard: { current, total } };
  const dir = join(ROOT, suite);
  const files = specFiles(suite).filter((file) => !spec || file === spec);
  if (spec && !files.length) throw new Error(`Unknown ${suite} spec`);
  const times = JSON.parse(readFileSync(join(dir, "durations.json"), "utf8")) as Record<
    string,
    number
  >;
  const shards = balance(files, total, specWeights(files, times));
  const selected = shards[current - 1]!;
  // Playwright matches absolute paths. Treat punctuation in the path literally.
  return {
    testMatch: selected.map(
      (file) => new RegExp("^" + join(ROOT, file).replace(/[.*+?^$(){}|[\]\\]/g, "\\$&") + "$"),
    ),
  };
}

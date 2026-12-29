import { expect, test } from "vitest";
import { runTimes, stepTimes, steps, weights } from "../tools/refresh-browser-times.ts";

test("#7087: timing samples require every queue shard once and omit other light selections", () => {
  const visual = Array.from(
    { length: 16 },
    (_, i) =>
      `visual-linux (${i + 1})/10_Run pnpm visual --reporter=list,github (twinless ${i + 1}_16).txt`,
  );
  const engine = Array.from(
    { length: 6 },
    (_, i) => `e2e-engine (${i + 1})/9_Run pnpm e2eengine.txt`,
  );
  expect(steps([...visual, ...engine], "visual")).toEqual(visual);
  expect(steps([...visual, ...engine], "e2e-engine")).toEqual(engine);
  for (const mode of ["twins", "all"])
    expect(
      steps(
        visual.map((file) => file.replace("twinless", mode)),
        "visual",
      ),
    ).toEqual([]);
  expect(steps(visual.slice(1), "visual")).toEqual([]);
  expect(steps([...engine.slice(1), engine[1]!], "e2e-engine")).toEqual([]);
});

test("#7087: a spec weighs the median of its total worker seconds per run", () => {
  const file = "visual/a.visual.spec.ts";
  const line = (duration: string) =>
    `2026-01-01T00:00:00Z   ✓  1 [chromium] › ${file}:5:2 › a title (dark) (${duration})`;
  const log = [
    line("1.2s"),
    line("300ms"),
    line("1.1m"),
    "2026-01-01T00:00:01Z  3 passed (1.2m)",
  ].join("\n");
  const sample = stepTimes("visual", log);
  expect(sample.get(file)).toBe(67.5);
  expect(runTimes("visual", [log])).toEqual(sample);
  expect(runTimes("visual", [log + "\n2026-01-01T00:00:01Z  1 flaky"])).toBeUndefined();
  expect(() => runTimes("visual", [log, log])).toThrow("Spec on two runners");
  expect(() => stepTimes("visual", log.replace(line("1.2s"), ""))).toThrow();
  expect(() => stepTimes("e2e-engine", log)).toThrow();
  expect(() => stepTimes("visual", line("1.2s"))).toThrow();
  const other = new Map([
    [file, 9],
    ["retired.spec.ts", 1],
  ]);
  expect(weights([file, "new.spec.ts"], [sample, other, new Map([[file, 90]])])).toEqual({
    [file]: 67.5,
  });
  expect(() => weights(["new.spec.ts"], [other])).toThrow();
});

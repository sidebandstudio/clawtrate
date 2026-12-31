// The one rule for whether a run asked to be fast is (#6723), which the engine starts runs by and the
// message field says a cost by. The field's tests hold it against what a scripted agent was given.
import { expect, it } from "vitest";
import { runsFast } from "../src/turns/runs-fast.ts";

it.each<[string, Parameters<typeof runsFast>[0], boolean | undefined]>([
  ["a listed model that can", { listed: true, fast: true, speedOption: false }, true],
  ["a listed model that can't", { listed: true, fast: false, speedOption: true }, false],
  ["a model the list doesn't have", { listed: true, fast: undefined, speedOption: true }, false],
  [
    "none listed there, a program that can",
    { listed: false, fast: undefined, speedOption: true },
    true,
  ],
  ["none listed there, one that can't", { listed: false, fast: true, speedOption: false }, false],
  [
    "none listed there, and nothing said",
    { listed: false, fast: true, speedOption: undefined },
    undefined,
  ],
])("#6723: %s", (_, on, fast) => {
  expect(runsFast(on)).toBe(fast);
});

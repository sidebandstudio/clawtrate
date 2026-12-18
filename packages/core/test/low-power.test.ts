// Low Power Mode as the host sends it to the page (#3406): on only when it says exactly true, so
// anything else, a missing answer included, leaves motion playing.
import { expect, it } from "vitest";
import { lowPowerOf } from "../src/index.ts";

it("#3406: Low Power Mode from the host is on only for true", () => {
  expect(lowPowerOf(true)).toBe(true);
  for (const raw of [false, undefined, null, 1, "true", "on", {}])
    expect(lowPowerOf(raw)).toBe(false);
});

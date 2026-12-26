import { describe, expect, it } from "vitest";
import { bringTwoSkills, oneOfTwo } from "./import-skill-names.ts";

describe.runIf(process.platform === "win32")(
  "two skills whose names differ only in capitals",
  () => {
    it("#2112: on Windows the first comes over whole and the other is counted", async () => {
      const got = await bringTwoSkills();
      expect(got).toMatchObject(oneOfTwo(got.skill));
    });
  },
);

// Development instance names (src/host/instance.ts), and the run folder each keeps its engine's
// home in (devRunDir).
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { selectInstance, validateInstanceName } from "../src/host/instance.ts";
import { devRunDir } from "../src/host/runtime.ts";

const INSTANCE_ENV = "CLAWTRATE_DEV_INSTANCE";

describe("instance names", () => {
  it("accepts short lowercase names with inner hyphens", () => {
    for (const name of ["a", "alpha", "e2e-1a2b3c4d", "x-y-z", "a".repeat(24), "0"]) {
      expect(validateInstanceName(name)).toBe(name);
    }
  });

  it("rejects anything else before a path is built", () => {
    for (const name of [
      "",
      "Alpha",
      "ALPHA",
      "-a",
      "a-",
      "a_b",
      "a.b",
      "a b",
      " a",
      "a\n",
      "a/b",
      "../a",
      "..",
      ".",
      "~",
      "a".repeat(25),
      "é",
    ]) {
      expect(() => validateInstanceName(name), JSON.stringify(name)).toThrow(
        /refusing instance name/,
      );
      expect(() => devRunDir("/repo", name)).toThrow(/refusing instance name/);
    }
    expect(() => validateInstanceName(undefined)).toThrow(/not a string/);
  });

  it("is selected by --instance or the environment, never both disagreeing", () => {
    expect(selectInstance(undefined, {})).toBeNull();
    expect(selectInstance(undefined, { [INSTANCE_ENV]: "" })).toBeNull();
    expect(selectInstance("alpha", {})).toBe("alpha");
    expect(selectInstance(undefined, { [INSTANCE_ENV]: "beta" })).toBe("beta");
    expect(selectInstance("alpha", { [INSTANCE_ENV]: "alpha" })).toBe("alpha");
    expect(() => selectInstance("alpha", { [INSTANCE_ENV]: "beta" })).toThrow(/disagree/);
    expect(() => selectInstance(undefined, { [INSTANCE_ENV]: "Default" })).toThrow(/refusing/);
  });

  it("#3889: keeps each instance's run folder apart under the checkout's .run", () => {
    expect(devRunDir("/repo")).toBe(join("/repo", ".run"));
    expect(devRunDir("/repo", "alpha")).toBe(join("/repo", ".run", "instances", "alpha"));
  });
});

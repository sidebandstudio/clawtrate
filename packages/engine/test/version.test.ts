import { describe, expect, it } from "vitest";
import { buildEngine } from "../scripts/build.ts";
import { compareVersions, VERSION_PATTERN } from "../src/version.ts";

describe("the version order", () => {
  it("puts betas before their release, and their numbers by value", () => {
    const ordered = [
      "0.9.9",
      "1.4.0-alpha",
      "1.4.0-alpha.1",
      "1.4.0-beta",
      "1.4.0-beta.2",
      "1.4.0-beta.10",
      "1.4.0-beta.10.1",
      "1.4.0-beta.x",
      "1.4.0-rc.1",
      "1.4.0",
      "1.4.1",
      "1.10.0",
      "2.0.0",
      "10.0.0",
    ];
    for (const [i, a] of ordered.entries()) {
      expect(VERSION_PATTERN.test(a), a).toBe(true);
      for (const [j, b] of ordered.entries()) {
        expect(Math.sign(compareVersions(a, b)), `${a} against ${b}`).toBe(Math.sign(i - j));
      }
    }
  });

  it("does not compare a + part", () => {
    expect(compareVersions("1.4.0+build.1", "1.4.0+build.2")).toBe(0);
    expect(compareVersions("1.4.0-beta.1+one", "1.4.0-beta.1")).toBe(0);
    expect(compareVersions("1.4.0+build.9", "1.4.1")).toBeLessThan(0);
  });
});

describe("the build", () => {
  it("refuses a team identifier that is not ten capital letters and digits", async () => {
    for (const team of ["abcde12345", "ABCDE1234", "ABCDE12345X", 'ABCDE"1234']) {
      await expect(buildEngine("/nowhere", "1.0.0", team)).rejects.toThrow(
        "CLAWTRATE_ENGINE_TEAM_ID is not a team identifier",
      );
    }
  });
});

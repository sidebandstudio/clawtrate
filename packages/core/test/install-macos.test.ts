import { describe, expect, it } from "vitest";
import { INSTALL_MACOS_MINIMUM, macOSSetsUp } from "../src/setup.ts";

describe("the macOS setting OpenClaw up needs", () => {
  it("F-503: macOS 13.5 and later set OpenClaw up; 13.0 to 13.4 and an unreadable version don't", () => {
    expect(INSTALL_MACOS_MINIMUM).toBe("13.5");
    for (const version of ["13.5", "13.5.0", "13.6.9", "14.0.0", "15", "26.1"])
      expect(macOSSetsUp(version)).toBe(true);
    for (const version of ["13.0", "13.0.1", "13.4.1", "12.7.6", "", "13.x", "10.16.0.1"])
      expect(macOSSetsUp(version)).toBe(false);
  });
});

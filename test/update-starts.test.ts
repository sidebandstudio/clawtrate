// How the desktop update tests report an app that never starts (e2e-updates/starts.ts).
import { describe, expect, it } from "vitest";
import { STARTS, starts, within } from "../e2e-updates/starts.ts";
import { tempDir } from "./temp-dir.ts";

describe("an update test's app that doesn't start", () => {
  it("#2761: a stage that never ends says which one, and one that ends gives its value or its own error", async () => {
    const never = new Promise<never>(() => {});
    await expect(within("first window", never, 1)).rejects.toThrow(
      "the app's start stopped at: first window",
    );
    await expect(within("first window", Promise.resolve("page"))).resolves.toBe("page");
    await expect(within("first window", Promise.reject(new Error("closed")))).rejects.toThrow(
      "closed",
    );
  });

  it("#2761: once the first starts all fail the rest end at once with the reasons", () => {
    const folder = tempDir("update-starts-");
    // Each worker opens the folder for itself.
    for (let i = 0; i < STARTS; i++) {
      expect(() => starts(folder).check()).not.toThrow();
      starts(folder).failed(new Error("stopped at: first window\nApp output: long"));
    }
    expect(() => starts(folder).check()).toThrow(
      "Not run: the first 3 apps all failed to start.\nError: stopped at: first window",
    );
    expect(() => starts(folder).check()).not.toThrow("App output");
  });

  it("#2761: after one app starts, later failed starts stop nothing", () => {
    const folder = tempDir("update-starts-");
    starts(folder).ok();
    for (let i = 0; i < STARTS + 1; i++) starts(folder).failed(new Error("stopped"));
    expect(() => starts(folder).check()).not.toThrow();
  });
});

import { expect, it, vi } from "vitest";

it("#4124: two test processes are never given the same port, however many they ask for", async () => {
  // Each its own copy of the module, as two processes have, and both look in the same place first.
  const { freePort: one } = await import("./ports.ts");
  vi.resetModules();
  const { freePort: other } = await import("./ports.ts");
  expect(other).not.toBe(one);
  const given: number[] = [];
  // More than one hundred each, some asked for at once.
  for (let round = 0; round < 60; round += 1)
    given.push(...(await Promise.all([one(), other(), one(), other()])));
  expect(new Set(given).size).toBe(given.length);
});

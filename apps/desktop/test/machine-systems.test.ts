// The sentence behind the "i" of a machine Clawtrate can't run bots on names the systems the engine
// has a program for: each of the package's targets, the oldest macOS, and the oldest C library.
import { GLIBC_OLDEST, MACOS_OLDEST, TARGETS } from "@clawtrate/machines";
import { expect, it } from "vitest";
import { INSTALL_LOCK_STALE_MINUTES } from "../../../packages/machines/src/scripts.ts";
import { MACHINE_WORDS } from "../../../packages/ui/src/setup/machine-words.ts";

/** How the sentence names each target. */
const NAMED = {
  "darwin-arm64": "Macs with Apple silicon",
  "darwin-x64": "or Intel",
  "linux-x64": "64-bit Linux (Intel or AMD",
  "linux-arm64": "or Arm)",
} as const;

it("names each target the package has a program for, the oldest macOS and the oldest glibc", () => {
  expect([...TARGETS].sort()).toEqual(Object.keys(NAMED).sort());
  const sentence = MACHINE_WORDS.systems;
  for (const words of Object.values(NAMED)) expect(sentence).toContain(words);
  expect(sentence).toContain(
    `or Intel and macOS ${MACOS_OLDEST.major}.${MACOS_OLDEST.minor} or newer,`,
  );
  expect(sentence).toContain(`with glibc ${GLIBC_OLDEST.major}.${GLIBC_OLDEST.minor} or newer.`);
});

it("#9543: says of an install that still runs how long it can hold the next one back, as the package does", () => {
  expect(MACHINE_WORDS.installBusyLine).toContain(`up to ${INSTALL_LOCK_STALE_MINUTES} minutes.`);
});

import { defineConfig } from "vitest/config";

// Two engines joined over a road that is cut (two-engines.connected.ts): not part of `pnpm test`,
// as it needs a release's sources prepared first. See that file's header.
export default defineConfig({
  test: {
    include: ["packages/engine/test/two-engines.connected.ts"],
    globalSetup: ["test/run-temp.ts"],
  },
});

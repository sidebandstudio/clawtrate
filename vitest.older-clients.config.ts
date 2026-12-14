import { defineConfig } from "vitest/config";

// Released apps' own engine clients against this engine (older-clients.connected.ts): not part of
// `pnpm test`, as it needs each release's sources prepared first. See that file's header.
export default defineConfig({
  test: {
    include: ["packages/engine/test/older-clients.connected.ts"],
    globalSetup: ["test/run-temp.ts"],
    testTimeout: 120_000,
  },
});

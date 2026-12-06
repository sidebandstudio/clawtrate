// The hosted Set up job's own config (#1657): the one run that includes the hosted file.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/desktop/test/hosted/claude-code-set-up.hosted.ts"],
    fileParallelism: false,
  },
});

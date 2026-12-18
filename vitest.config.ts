import { configDefaults, defineConfig } from "vitest/config";

const extraExclude = (process.env.CLAWTRATE_TEST_EXCLUDE ?? "")
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);

export default defineConfig({
  test: {
    include: [
      "packages/*/test/**/*.test.ts",
      "tools/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.ts",
      "test/**/*.test.ts",
    ],
    exclude: [...configDefaults.exclude, ...extraExclude],
    // The run's own temporary folder, removed when it ends; tests that pass leave it empty.
    globalSetup: ["test/run-temp.ts"],
    // A test that drives a real server or a child process can pass the default five seconds on
    // a loaded runner. A hung test still fails; it only takes longer to say so.
    testTimeout: 15_000,
    // Reanimated and the gesture handler need the native UI runtime and don't load in Node. The
    // iPhone app's components animate and take touches with them, so every test that draws one
    // gets the stand-ins; a test can still mock them.
    alias: {
      "expo-haptics": new URL("apps/mobile/test/haptics.ts", import.meta.url).pathname,
      "expo-symbols": new URL("apps/mobile/test/symbols.ts", import.meta.url).pathname,
      "react-native-gesture-handler": new URL("apps/mobile/test/gesture-native.ts", import.meta.url)
        .pathname,
      "react-native-reanimated": new URL("apps/mobile/test/reanimated-native.ts", import.meta.url)
        .pathname,
      "react-native-worklets": new URL("apps/mobile/test/reanimated-native.ts", import.meta.url)
        .pathname,
    },
  },
});

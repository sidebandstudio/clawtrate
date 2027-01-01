import { configDefaults, defineConfig } from "vitest/config";

const extraExclude = (process.env.CLAWTRATE_TEST_EXCLUDE ?? "")
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);

// Only the CI unit job supplies these globs. An empty selection runs the full suite.
const unitFiles = process.env.GITHUB_ACTIONS === "true" && process.env.CLAWTRATE_UNIT_FILES;

// Times follow the computer's region, and the tests expect them as the US writes them. Each test
// process takes its region from here. Windows has no such setting.
if (!new Intl.DateTimeFormat().resolvedOptions().locale.startsWith("en-US"))
  process.env.LC_ALL = "en_US.UTF-8";

export default defineConfig({
  // React checks this before reporting updates that escaped act() in a renderer test.
  define: { IS_REACT_ACT_ENVIRONMENT: true },
  test: {
    include: unitFiles
      ? unitFiles.split(",")
      : [
          "packages/*/test/**/*.test.ts",
          "tools/*/test/**/*.test.ts",
          "apps/*/test/**/*.test.ts",
          "test/**/*.test.ts",
        ],
    exclude: [...configDefaults.exclude, ...extraExclude],
    // The run's own temporary folder, removed when it ends; tests that pass leave it empty.
    globalSetup: ["test/run-temp.ts"],
    // No test finds an instruction file above that folder, where the person's own may be.
    setupFiles: ["test/own-folders.ts"],
    // On a Mac, the records the tests open flush only to the drive's cache, as `openDatabase` says.
    env: { CLAWTRATE_TEST_NO_FULLFSYNC: "1" },
    // A test that drives a real server or a child process can pass the default five seconds on
    // a loaded runner. A hung test still fails; it only takes longer to say so.
    testTimeout: 15_000,
    // Reanimated, the gesture handler and SwiftUI views need the native UI runtime and don't load
    // in Node. The iPhone app's components draw, animate and take touches with them, so every test
    // that draws one gets the stand-ins; a test can still mock them.
    alias: {
      // Before the package's own entry, which would otherwise match the modifiers' path too.
      "@expo/ui/swift-ui/modifiers": new URL(
        "apps/mobile/test/expo-ui-modifiers.ts",
        import.meta.url,
      ).pathname,
      "@expo/ui/swift-ui": new URL("apps/mobile/test/expo-ui-native.ts", import.meta.url).pathname,
      "expo-crypto": new URL("apps/mobile/test/crypto.ts", import.meta.url).pathname,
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

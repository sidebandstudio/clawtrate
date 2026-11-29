import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/out/**",
      "**/.run/**",
      "playwright-report/**",
      "test-results/**",
      // Research prototypes, kept as reference material; not part of the build.
      "docs/research/**",
      // The design prototype: static browser pages, kept exactly as they render.
      "docs/design/prototype/**",
      // The website's copy of the avatar spec, generated like the prototype's (pnpm brand:creatures).
      "site/creatures.js",
      // Git-ignored local working folder; never part of the repository.
      ".orchestrator/**",
      // The iOS app's native project and build output: `expo prebuild` and `pnpm mobile:build` write them.
      "apps/mobile/ios/**",
      "apps/mobile/build/**",
      "apps/mobile/.expo/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
  {
    // Shared core must stay free of DOM and Node APIs so it can run in Expo.
    files: ["packages/core/src/**/*.ts"],
    ignores: ["packages/core/src/node/**"],
    languageOptions: { globals: {} },
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ group: ["node:*"], message: "core is shared; put Node code in src/node" }] },
      ],
      "no-restricted-globals": ["error", "window", "document", "process", "Buffer", "require"],
    },
  },
  {
    // The relay protocol runs in Workers, Node, Electron and Hermes, so it uses neither.
    files: ["packages/relay-protocol/src/**/*.ts"],
    languageOptions: { globals: {} },
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ group: ["node:*"], message: "the relay protocol runs outside Node too" }] },
      ],
      "no-restricted-globals": ["error", "window", "document", "process", "Buffer", "require"],
    },
  },
  {
    // The account protocol runs in Workers, Node, Electron and Hermes, and takes time and
    // randomness only as arguments.
    files: ["packages/account-protocol/src/**/*.ts"],
    languageOptions: { globals: {} },
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [{ group: ["node:*"], message: "the account protocol runs outside Node too" }],
        },
      ],
      "no-restricted-globals": [
        "error",
        "window",
        "document",
        "process",
        "Buffer",
        "require",
        "crypto",
        "performance",
        "globalThis",
      ],
      "no-restricted-properties": [
        "error",
        { object: "Math", property: "random", message: "randomness comes in as an argument" },
        { object: "Date", property: "now", message: "time comes in as an argument" },
        { property: "randomSecretKey", message: "randomness comes in as an argument" },
        { property: "keygen", message: "randomness comes in as an argument" },
        { property: "getRandomValues", message: "randomness comes in as an argument" },
      ],
      "no-restricted-syntax": [
        "error",
        { selector: "NewExpression[callee.name='Date']", message: "time comes in as an argument" },
      ],
    },
  },
  {
    // The account protocol's internals (its raw signers, secret accessors and HPKE) are reachable
    // only through its index; nothing outside the package may import its `src/` files.
    files: ["**/*.{ts,tsx,js,mjs,cjs}"],
    ignores: ["packages/account-protocol/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...[
          "ImportDeclaration",
          "ExportAllDeclaration",
          "ExportNamedDeclaration",
          "ImportExpression",
        ].map((node) => ({
          // Any spelling of the path: "/src", "//src", "/./src".
          selector: `${node}[source.value=/account-protocol(\\u002F+\\.?)*\\u002F+src/]`,
          message: "import @clawtrate/account-protocol, not its src/ files",
        })),
      ],
    },
  },
  {
    // Metro reads its config as CommonJS.
    files: ["apps/mobile/metro.config.js"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    // The iOS app: React Native, which has the WHATWG WebSocket and timers as globals.
    files: ["apps/mobile/src/**/*.{ts,tsx}", "apps/mobile/index.ts"],
    languageOptions: {
      globals: {
        WebSocket: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        console: "readonly",
      },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
    },
  },
  {
    files: ["packages/ui/**/*.{ts,tsx}", "apps/desktop/src/renderer/**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { "react-hooks": reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    // The website: one plain script for the browser.
    files: ["site/**/*.js"],
    languageOptions: { globals: { ...globals.browser } },
  },
);

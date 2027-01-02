// Which of ci.yml's jobs a run needs, and whether the run as a whole passed.
//
//   node .github/scripts/ci-plan.ts            in ci.yml's changes job: the plan, to $GITHUB_OUTPUT
//   pnpm ci:plan [base] [--committed]         this branch against the base (origin/main by default)
//                                              with local edits unless --committed is set
//   node .github/scripts/ci-plan.ts verdict    in ci.yml's check job: each job's result against the
//                                              plan, from $NEEDS (`toJSON(needs)`)
//
// A job is skipped only when it is unaffected or the queue already ran that full job on the
// exact commit. A path the plan does not recognise runs everything, and so does a diff
// that cannot be computed. test/ci-plan.test.ts and the gate tests beside it hold each list to
// what its job runs.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { branchDiff, browserFiles, changes, diffNames, unitFiles } from "./changed-files.ts";
import { QUEUE_JOBS, passedQueueRun } from "./queue-checks.ts";

/** ci.yml's jobs besides `changes` and `check`, each with the changes job's output that switches it. */
export const SWITCHES = {
  lint: "lint",
  typecheck: "typecheck",
  test: "test",
  "older-clients": "older",
  "e2e-engine": "e2e-engine",
  macos: "macos",
  "macos-pr": "macos",
  "macos-package": "macos-package",
  "macos-package-pr": "macos-package",
  "visual-linux": "visual",
  "engine-package": "engine",
  windows: "windows",
  "windows-engine": "windows",
  "windows-probe": "windows",
  "windows-package": "windows-package",
  "linux-package": "linux-package",
  "linux-package-install": "linux-package",
  "linux-launch": "linux-launch",
  keychain: "keychain",
} as const;

export type Switch = (typeof SWITCHES)[keyof typeof SWITCHES];
/** Each switch, and `code`: whether anything but documentation changed. */
export type Plan = Record<Switch | "code", boolean>;

/** Documentation and template files: only formatting checks them, unless a unit test reads them. */
const DOCS =
  /^(docs\/|[^/]+\.md$|LICENSE$|\.github\/ISSUE_TEMPLATE\/|\.github\/pull_request_template\.md$)/;

/** Documentation files read directly by unit tests (bounds, release runbook, credits). */
export const TESTED_DOCS = new Map([
  ["docs/decisions.md", "apps/desktop/test/documented-bounds.test.ts"],
  ["docs/development/packaging.md", "apps/desktop/test/candidate-runbook.test.ts"],
  ["docs/development/releases.md", "apps/desktop/test/candidate-runbook.test.ts"],
  ["README.md", "tools/credits/test/credits.test.ts"],
  ["CREDITS.md", "tools/credits/test/credits.test.ts"],
  ["THIRD_PARTY_NOTICES.md", "tools/credits/test/credits.test.ts"],
]);

/**
 * Everything at the top of the repository, as the plan knows it. A change anywhere else runs
 * every job: nothing here says what it can affect.
 */
export const KNOWN = [
  ".coderabbit.yaml",
  ".gitattributes",
  ".github",
  ".gitignore",
  ".npmrc",
  ".oxfmtrc.json",
  ".oxlintrc.json",
  "AGENTS.md",
  "CONTRIBUTING.md",
  "CREDITS.md",
  "LICENSE",
  "README.md",
  "SECURITY.md",
  "THIRD_PARTY_NOTICES.md",
  "apps",
  "assets",
  "docs",
  "e2e",
  "e2e-engine",
  "e2e-packaged",
  "e2e-updates",
  "package.json",
  "packages",
  "playwright.engine.config.ts",
  "playwright.packaged.config.ts",
  "playwright.updates.config.ts",
  "playwright.visual.config.ts",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "site",
  "test",
  "tools",
  "tsconfig.base.json",
  "tsconfig.json",
  "visual",
  "vitest.config.ts",
  "vitest.older-clients.config.ts",
  "vitest.two-engines.config.ts",
];

// The lists below are git pathspecs, read with :(glob).

/**
 * The packages' unit tests and their helpers. No app or engine ships them, so a folder in a
 * job's list leaves them out. A job that loads one names the file.
 */
export const PACKAGE_TESTS = "packages/*/test/**";

/** The engine and the packages only it uses. The screenshot fixture also loads their visual dependencies below. */
export const ENGINE_PACKAGE_PATHS = [
  "packages/engine/**",
  "packages/agents/**",
  "packages/import/**",
  "packages/machines/**",
];

// Every desktop package includes the engine. The updater tests build their own app.
export const DESKTOP_PACKAGE_PATHS = [
  ".github/workflows/ci.yml",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "apps/desktop/package.json",
  "apps/desktop/electron.vite.config.ts",
  "apps/desktop/src/main/**",
  "apps/desktop/src/title-row.ts",
  "apps/desktop/src/window-keys.ts",
  "apps/desktop/src/page-edits.ts",
  "apps/desktop/src/preload/**",
  "apps/desktop/src/renderer/**",
  "apps/desktop/src/setup/**",
  "apps/desktop/src/host/**",
  "apps/desktop/src/engine/**",
  "apps/desktop/packaging/**",
  "apps/desktop/resources/**",
  "tools/brand/src/make-icons.ts",
  "tools/brand/src/png.ts",
  "tools/credits/manual.json",
  "assets/brand/logo.png",
  "assets/brand/generated.json",
  "packages/ui/package.json",
  "packages/ui/src/styles/tokens.css",
  ...ENGINE_PACKAGE_PATHS,
];

// The Linux package job builds both Debian packages, which hold what the other installers do, and
// reads each back with packaging/deb-check.ts. Its install job checks each with the scripts in
// apps/desktop/packaging/linux. test/ci-linux-package-gate.test.ts checks the list against what the
// build reaches. deb-check.ts checks the menu entry against the link scheme in chat-link.ts.
export const LINUX_PACKAGE_PATHS = [...DESKTOP_PACKAGE_PATHS, "packages/core/src/chat-link.ts"];

// The Mac's package job also runs the launch check. The gate test follows what that loads.
export const MACOS_PACKAGE_PATHS = [
  ...DESKTOP_PACKAGE_PATHS,
  "playwright.packaged.config.ts",
  "e2e-packaged/*.ts",
  "e2e-packaged/first-run/computer.ts",
  "e2e/global-setup.ts",
  "e2e/pick-from.ts",
  "e2e/ports.ts",
  "e2e/processes.ts",
  "e2e/run-record.ts",
  "e2e/setup-sandbox.ts",
  "e2e-engine/bot-folder.ts",
  "e2e-engine/handed.ts",
];

// The Linux launch job runs the same launch check, on an app the check builds itself.
export const LINUX_LAUNCH_PATHS = [...MACOS_PACKAGE_PATHS];

const DESKTOP_TEST_PATHS = [
  "vitest.config.ts",
  "playwright.updates.config.ts",
  "apps/desktop/test/update/**",
  "test/own-folders.ts",
  "test/run-temp.ts",
  "test/temp-dir.ts",
  "e2e/ports.ts",
  "e2e-updates/**",
  "e2e-packaged/desktop-driver.ts",
  "e2e-packaged/windows.ts",
  // The update tests walk the first window on Windows with the upgrade trial's probe.
  "e2e-packaged/windows-beta/app.ts",
  "e2e-packaged/windows-beta/first-window.ts",
  "e2e-packaged/real-update/verdict.ts",
  // The update tests read these lines on the screen.
  "packages/ui/src/Updates.tsx",
  "packages/ui/src/update-restart.ts",
];

// The iPhone checks run Swift on macOS. Vitest cannot follow these file reads.
export const IPHONE_SWIFT_INPUTS = [
  "apps/mobile/config/briefs/Brief.swift",
  "apps/mobile/config/widgets/ShownWidget.swift",
  "apps/mobile/modules/clawtrate-fetch/ios/ClawtrateSetupSockets.swift",
  "apps/mobile/modules/clawtrate-layout/ios/VerticalBarInstallation.swift",
  "apps/mobile/modules/clawtrate-preview/ios/PictureBudget.swift",
  "apps/mobile/modules/clawtrate-preview/ios/ReadOnlyPDF.swift",
  "apps/mobile/test/fixtures/brief-names.swift",
  "apps/mobile/test/fixtures/brief-open.swift",
  "apps/mobile/test/fixtures/brief-vector.json",
  "apps/mobile/test/fixtures/engine-pin.swift",
  "apps/mobile/test/fixtures/pdf-form.swift",
  "apps/mobile/test/fixtures/picture-budget.swift",
  "apps/mobile/test/fixtures/vertical-bar.swift",
  "apps/mobile/test/fixtures/widget-privacy.swift",
  "apps/mobile/test/fixtures/widget-timeline.swift",
  "apps/mobile/test/fixtures/widget-working.swift",
];

// The gate tests walk each job's inputs separately, including shared helpers.
export const MACOS_PATHS = [
  ...DESKTOP_PACKAGE_PATHS,
  ...DESKTOP_TEST_PATHS,
  "apps/desktop/test/computer-link.test.ts",
  "apps/desktop/test/mac/**",
  "apps/mobile/test/swift.test.ts",
  ...IPHONE_SWIFT_INPUTS,
  "packages/engine/test/lan-certificate.test.ts",
];

// Windows diagnostics load the launch configuration and its setup. Only
// the installer job launches the packaged app and runs the launch specs.
const WINDOWS_SHARED = [
  ...DESKTOP_PACKAGE_PATHS,
  "playwright.packaged.config.ts",
  "tools/scripted-files.ts",
  "e2e/global-setup.ts",
  "e2e/processes.ts",
  "e2e/run-record.ts",
  "e2e/setup-sandbox.ts",
  "packages/ui/src/notify.ts",
  "packages/ui/src/appearance/ThemePanel.tsx",
  "packages/ui/src/appearance/theme-panel-place.ts",
  "packages/ui/src/appearance/theme-panel.css",
  "packages/ui/src/Menu.tsx",
  "packages/ui/src/settings/UpdatesPage.tsx",
  "packages/ui/src/TitleBar.tsx",
  "packages/ui/src/open-over-window.ts",
  "packages/ui/src/styles/titlebar.css",
  "packages/ui/src/work/MacDesktop.tsx",
  "packages/core/src/host.ts",
  "packages/core/src/notifications.ts",
];
export const WINDOWS_PACKAGE_PATHS = [
  ...WINDOWS_SHARED,
  "e2e/pick-from.ts",
  "e2e/ports.ts",
  "e2e-packaged/**",
  "e2e-engine/bot-folder.ts",
  "e2e-engine/handed.ts",
  "packages/core/test/sent-attachments-rows.ts",
];
export const WINDOWS_PATHS = [
  ...WINDOWS_SHARED,
  ...DESKTOP_TEST_PATHS,
  "e2e-packaged/global-setup.ts",
  "e2e-packaged/linux.ts",
  "e2e-packaged/overlay-diagnostics.ts",
  // The machine and the app that stream-forward.windows.test.ts connects.
  "apps/desktop/test/machines/engine-box.ts",
  "apps/desktop/test/machines/stream-pc.ts",
  "apps/desktop/test/tailscale-pairing.test.ts",
  "apps/desktop/test/engine-utility.test.ts",
  "apps/desktop/test/engine-process.test.ts",
  "apps/desktop/test/windows-secure-storage.test.ts",
  // The upgrade trial's first-window probe. DESKTOP_TEST_PATHS has the trial files it loads.
  "apps/desktop/test/windows-trial-native.test.ts",
  "test/windows.test.ts",
  "test/packaged-overlay-diagnostics.test.ts",
  "packages/agents/test/claude/harness.ts",
  "packages/agents/test/codex-folder.ts",
  "packages/agents/test/ordinary-file.ts",
  "packages/agents/test/recordings.ts",
  "packages/agents/test/windows-attachments.test.ts",
  "packages/agents/test/windows-installs.ts",
  // The stand-in Kiro that kiro-install.windows.test.ts starts by its path.
  "packages/agents/test/acp/fake-kiro.mjs",
  // The stand-in OpenCode that opencode.windows.test.ts starts by its path, and what it hears.
  "packages/agents/test/acp/fake-opencode.mjs",
  "packages/agents/test/acp/scripted.ts",
  "packages/engine/test/windows-attachments.test.ts",
  "packages/engine/test/tunnel-windows.test.ts",
  "packages/engine/test/tailscale-stand-in.ts",
  "packages/engine/test/tailscale-windows.ts",
  "packages/engine/test/import-skill-names.ts",
  "packages/engine-client/test/engine.ts",
  "packages/import/test/make-home.ts",
  "packages/import/test/openclaw-tables.ts",
  "test/says-where.ts",
  "packages/engine/test/changed-bots.ts",
  "packages/engine/test/files.test.ts",
  "packages/engine/test/held-open.ts",
  "packages/engine/test/held-start.test.ts",
  "packages/engine/test/held-start-kill.ts",
  "packages/engine/test/google-module.ts",
  "packages/engine/test/helpers.ts",
  "packages/engine/test/memory-home.ts",
  "packages/engine/test/ports.ts",
  "packages/engine/test/socket.ts",
  // The older records' check reads it by path.
  "packages/engine/test/fixtures/waited-handoff-74.json",
  "packages/import/test/make-home.ts",
  "packages/import/test/openclaw-tables.ts",
];

// The engine-package job runs on a pull request only when it changes one of ENGINE_PATHS: the
// packaging script and the files it imports, the engine and the workspace packages it bundles,
// the machines package whose macOS floor it holds Node.js to, the notices it ships, the install
// script whose team it reads, and the root files it installs from. test/ci-engine-gate.test.ts
// checks the list against the script's imports.
export const ENGINE_PATHS = [
  ".github/workflows/ci.yml",
  ".npmrc",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "apps/desktop/packaging/**",
  "apps/desktop/src/main/identity.ts",
  "apps/desktop/src/main/haptics.ts",
  "apps/desktop/src/main/notices.ts",
  "apps/desktop/src/main/engine-package.ts",
  "apps/desktop/src/main/update/**",
  "apps/desktop/src/host/engine-launcher.ts",
  "site/install.sh",
  "tools/credits/manual.json",
  // What the engine and the channel service say to each other.
  "packages/core/package.json",
  "packages/core/src/bytes.ts",
  "packages/core/src/chat-service.ts",
  ...ENGINE_PACKAGE_PATHS,
];

// A released client brings its own source. It uses the current install for
// dependencies and talks to the current engine through the connected tests.
export const OLDER_CLIENT_PATHS = [
  ...ENGINE_PACKAGE_PATHS,
  ".github/workflows/ci.yml",
  ".github/scripts/ci-plan.ts",
  ".github/scripts/changed-files.ts",
  ".github/scripts/queue-checks.ts",
  ".npmrc",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "packages/core/package.json",
  "packages/engine-client/package.json",
  "tsconfig.json",
  "tsconfig.base.json",
  "vitest.older-clients.config.ts",
  "test/run-temp.ts",
  "test/temp-dir.ts",
  "packages/engine/test/helpers.ts",
  "packages/engine/test/older-client.mjs",
  "packages/engine/test/older-clients-prepare.sh",
  "packages/engine/test/older-clients.connected.ts",
  "packages/engine/test/older-releases.json",
  "packages/engine/test/ports.ts",
  "packages/engine/test/socket.ts",
  // This app's client against a released engine brings this checkout's client.
  "packages/engine-client/test/older-engine.connected.ts",
  "packages/engine-client/src/**",
  "packages/core/src/**",
];

/** The iPhone app: ios.yml tests it. Nothing the desktop jobs run imports it. */
export const MOBILE_PATHS = ["apps/mobile/**"];

/**
 * The files of ENGINE_PACKAGE_PATHS that the screenshot tests' fixture loads (its engine wire, for
 * the engine's own words), with the manifests that resolve them. test/ci-plan.test.ts walks the
 * fixture's imports to hold this to what it reaches.
 */
export const VISUAL_ENGINE_PATHS = [
  "packages/engine/package.json",
  "packages/engine/src/wire/apps.ts",
  "packages/engine/src/wire/frames.ts",
  // The chat opens a bot's settings link with the engine's own labels and parser.
  "packages/engine/src/wire/setting-link.ts",
  // The Mac app shows a computer's name by the engine's own rule.
  "packages/engine/src/computer-name.ts",
  // Every screen names a subscription with the engine's own function.
  "packages/engine/src/wire/subscription-name.ts",
  // The message field says a run is fast by the rule the engine starts runs by.
  "packages/engine/src/turns/runs-fast.ts",
  // A run's row names what a bot used of a connected service by the engine's own rule.
  "packages/engine/src/wire/service-call.ts",
  // Adding a device says the engine's own two sentences about its key.
  "packages/engine/src/key-words.ts",
  // Paired devices asks whether one is the owner's in the engine's own words.
  "packages/engine/src/devices/mark-words.ts",
  // Updates says why there is no update in the engine's own words.
  "packages/engine/src/update-words.ts",
  // Removing one, and turning sharing off, say what a bot's card for it says.
  "packages/engine/src/devices/paired-words.ts",
  // Settings lists People only where this build lets people be managed.
  "packages/engine/src/devices/people-on.ts",
  // The delete dialog says what goes and what stays in the words a bot's card for it uses.
  "packages/engine/src/bots/delete-words.ts",
  // A bot's Rules page says of its Ask first list what the bot says when it adds to it.
  "packages/engine/src/bots/ask-words.ts",
  // The sidebar says why a change to the computers didn't work in the words of a bot's line for it.
  "packages/engine/src/computer-stop-words.ts",
  // Search and Find compare words by the engine's own rule, without case and accents.
  "packages/engine/src/fold.ts",
  // The memory page reads items with the engine's parser.
  "packages/engine/src/memory/items.ts",
  // The skill page splits and joins a skill's front matter with the engine's own code.
  "packages/engine/src/bots/skill-file.ts",
  // Knowledge uses the engine's filename rules when a person picks a file.
  "packages/engine/src/safe-file-name.ts",
  // The chat reads tags in replies as the engine does for Search and quotes.
  "packages/engine/src/reply-tags.ts",
  // The chat reads bold and italics as the engine does for Search and quotes.
  "packages/engine/src/gfm.ts",
  // The chat ends a bare web address where the engine does.
  "packages/engine/src/bare-addresses.ts",
  // VoiceOver hears a finished reply in the words the engine reads in it.
  "packages/engine/src/tasks/words.ts",
  // A question's card and its words elsewhere read its Markdown with the engine's own code.
  "packages/engine/src/question-words.ts",
  // The chat and engine recognize the same HTML and SVG replies.
  "packages/engine/src/reply-markup.ts",
  // The brief fixture works out a routine's next run as the engine does.
  "packages/engine/src/checkins/schedule.ts",
  // Routines says a schedule in the words a routine's approval card has.
  "packages/engine/src/checkins/schedule-words.ts",
  "packages/agents/src/schedule-words.ts",
  // The fixture builds the same page runtime as the desktop and web apps.
  "packages/engine/src/tools/page-runtime.ts",
  "packages/engine/pages/build.ts",
  "packages/engine/pages/app-base.css",
  "packages/engine/pages/app-controls.jsx",
  "packages/engine/pages/check-frame.js",
  "packages/engine/pages/check-host.js",
  "packages/engine/pages/check-page.js",
  "packages/engine/pages/display.js",
  "packages/engine/pages/worker.js",
  "packages/engine/pages/preview.js",
  "packages/engine/pages/react.js",
  "packages/agents/package.json",
  // The model picker shows the same price and privacy notes as OpenCode setup.
  "packages/agents/src/acp/opencode-free.ts",
  "packages/agents/src/text.ts",
  // The wire frames name a bot's rules with these types.
  "packages/agents/src/rules.ts",
  // Where your bots live's pictures list machines with the real grouping (found.ts).
  "packages/machines/src/found.ts",
  "packages/machines/src/checks.ts",
  "packages/machines/src/transport.ts",
];

/**
 * Other GitHub workflow files and repo metadata that neither `e2e-engine` nor `visual` runs or
 * loads. Changes to `ci.yml` itself still run every job.
 */
const OTHER_WORKFLOW_PATHS = [
  ".github/dependabot.yml",
  ".github/scripts/windows-trial-build.sh",
  ".github/workflows/background-update.yml",
  ".github/workflows/codeql.yml",
  ".github/workflows/engine-proofs.yml",
  ".github/workflows/engine-real-update.yml",
  ".github/workflows/first-run.yml",
  ".github/workflows/full-checks.yml",
  ".github/workflows/ios.yml",
  ".github/workflows/mark-proof.yml",
  ".github/workflows/pictures.yml",
  ".github/workflows/pr-size.yml",
  ".github/workflows/real-update.yml",
  ".github/workflows/release-candidate.yml",
  ".github/workflows/site.yml",
  ".github/workflows/stale-drafts.yml",
  ".github/workflows/testflight.yml",
  ".github/workflows/two-engines.yml",
  ".github/workflows/windows-beta-trial.yml",
  ".github/workflows/windows-beta.yml",
  ".coderabbit.yaml",
  ".gitattributes",
  ".gitignore",
  ".oxfmtrc.json",
  ".oxlintrc.json",
];

/** Non-TypeScript files that no tsconfig includes: typecheck skips them. */
export const NO_TYPECHECK_PATHS = [
  ...OTHER_WORKFLOW_PATHS,
  "site/**",
  "visual/baselines/**",
  "assets/**",
  ".npmrc",
];

// Neither browser suite loads the native builds or unit tests. Each suite's
// shared list names the test helpers it does load.
const NO_BROWSER_PATHS = [
  ...OTHER_WORKFLOW_PATHS,
  ".github/scripts/stale-drafts.mjs",
  ".github/scripts/test-keychain.ts",
  "apps/desktop/electron.vite.config.ts",
  "e2e-packaged/**",
  "e2e-updates/**",
  "test/**",
  "tools/credits/**",
  "tools/lint.ts",
  "tools/typecheck.ts",
  "tools/check-changed.ts",
  "packages/chat-service/**",
  "packages/push-sender/**",
  "apps/desktop/packaging/**",
  "apps/desktop/test/**",
  "playwright.packaged.config.ts",
  "playwright.updates.config.ts",
  "vitest.config.ts",
  "vitest.older-clients.config.ts",
  "vitest.two-engines.config.ts",
  PACKAGE_TESTS,
];

/** What the screenshot tests and their fixture draw, the first window's size, and a helper of theirs. */
export const VISUAL_SHARED_PATHS = [
  "apps/desktop/src/host/return-logo.ts",
  "apps/desktop/src/host/return-page.ts",
  "apps/desktop/src/main/window-bounds.ts",
  "e2e/pick-from.ts",
  "packages/core/test/big-picture-fixture.ts",
  "packages/core/test/guides-published.ts",
  "packages/core/test/sent-attachments-rows.ts",
  "packages/core/test/widget-samples.ts",
  "packages/ui/test/docx-fixtures.ts",
  "packages/ui/test/pptx-fixtures.ts",
  "packages/ui/test/studio-design.ts",
  "packages/ui/test/xlsx-fixtures.ts",
];

/**
 * Paths the screenshot tests and their fixture never reach: `test/ci-plan.test.ts` walks the
 * fixture's and specs' imports to prove none of these (outside `VISUAL_SHARED_PATHS`) is loaded.
 */
export const NO_VISUAL_PATHS = [
  ...NO_BROWSER_PATHS,
  ".github/scripts/warm-preview.ts",
  "apps/desktop/vite.web.config.ts",
  "apps/desktop/src/renderer/main.tsx",
  "apps/desktop/src/renderer/bridge-web.ts",
  "apps/desktop/src/renderer/bridge-desktop.ts",
  // The scene checks use the PNG reader, independently of the asset generators.
  "tools/brand/*",
  "tools/brand/src/make-*.ts",
  "tools/brand/src/strip-logo.ts",
  "tools/brand/test/**",
  "site/install.sh",
  "e2e/**",
  "e2e-engine/**",
  "apps/desktop/src/main/**",
  "apps/desktop/src/preload/**",
  "apps/desktop/src/setup/**",
  "apps/desktop/src/engine/**",
  "apps/desktop/src/host/**",
  "apps/desktop/src/web-host/**",
  "playwright.engine.config.ts",
];

// The web host does not launch Electron. Several specs exercise native
// commands directly, and the renderer imports menu and dictation types.
export const E2E_ENGINE_SHARED_PATHS = [
  "test/run-temp.ts",
  "test/temp-dir.ts",
  "apps/desktop/src/main/application-menu.ts",
  "apps/desktop/src/main/call-listen.ts",
  "apps/desktop/src/main/dictate.ts",
  "apps/desktop/src/main/google-commands.ts",
  "apps/desktop/src/main/machine-commands.ts",
  "apps/desktop/src/main/notification-settings.ts",
  "apps/desktop/src/main/notifications.ts",
  "apps/desktop/src/main/other-computer-commands.ts",
  "apps/desktop/src/main/paired-device-commands.ts",
  "apps/desktop/src/main/phone-wifi-commands.ts",
  "apps/desktop/src/main/speech-key-asks.ts",
  "apps/desktop/src/main/speech-request.ts",
  "apps/desktop/src/main/speech-services.ts",
  "apps/desktop/src/main/update/update-settings.ts",
  "packages/core/test/big-picture-fixture.ts",
  "packages/core/test/sent-attachments-rows.ts",
  "packages/engine/test/chat-service-stand-in.ts",
  "packages/engine/test/google-server.ts",
  "packages/engine/test/ports.ts",
  "packages/engine/test/socket.ts",
  "packages/engine/test/stand-in-mac.ts",
  "packages/import/test/hermes/hermes-tables.ts",
  "packages/import/test/hermes/make-hermes-home.ts",
  "packages/import/test/make-home.ts",
  "packages/import/test/openclaw-tables.ts",
  "packages/ui/test/docx-fixtures.ts",
  "packages/ui/test/studio-design.ts",
];

/**
 * Paths the engine end-to-end suite and web preview host never reach: `test/ci-plan.test.ts`
 * walks their imports to prove none of these (outside `E2E_ENGINE_SHARED_PATHS`) is loaded.
 */
export const NO_E2E_ENGINE_PATHS = [
  ...NO_BROWSER_PATHS,
  "apps/desktop/src/main/*.ts",
  "apps/desktop/src/main/update/*.ts",
  "tools/brand/**",
  "site/**",
  "visual/**",
  "playwright.visual.config.ts",
  "apps/desktop/src/fixture/**",
  "apps/desktop/vite.fixture.config.ts",
];

/** A git :(glob) pathspec as a test of one path: `**` crosses folders, `*` and `?` do not. */
export function globMatcher(glob: string): (path: string) => boolean {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]!;
    if (glob.startsWith("**/", i)) {
      source += "(?:.*/)?";
      i += 2;
    } else if (glob.startsWith("/**", i) && i + 3 === glob.length) {
      source += "/.*";
      i += 2;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  const pattern = new RegExp(`^${source}$`, "s");
  return (path) => pattern.test(path);
}

const anyOf = (globs: readonly string[]) => {
  const tests = globs.map(globMatcher);
  return (path: string) => tests.some((test) => test(path));
};

const isPackageTest = globMatcher(PACKAGE_TESTS);
const jobInputs = (globs: readonly string[]) => {
  const listed = anyOf(globs);
  return (path: string) => (isPackageTest(path) ? globs.includes(path) : listed(path));
};

const inMacos = jobInputs(MACOS_PATHS);
const inMacPackage = jobInputs(MACOS_PACKAGE_PATHS);
const windowsInput = jobInputs(WINDOWS_PATHS);
/** The Windows jobs run every test file with this name, whole. Adding one changes no list. */
const inWindows = (path: string) => path.endsWith(".windows.test.ts") || windowsInput(path);
const inWindowsPackage = jobInputs(WINDOWS_PACKAGE_PATHS);
const inLinuxPackage = jobInputs(LINUX_PACKAGE_PATHS);
const inLinuxLaunch = jobInputs(LINUX_LAUNCH_PATHS);
const inEngine = jobInputs(ENGINE_PATHS);
const inOlderClients = jobInputs(OLDER_CLIENT_PATHS);
const inMobile = anyOf(MOBILE_PATHS);
const inEnginePackages = anyOf(ENGINE_PACKAGE_PATHS);
const inVisualEngine = anyOf(VISUAL_ENGINE_PATHS);
const inNoTypecheck = anyOf(NO_TYPECHECK_PATHS);
const inNoVisual = anyOf(NO_VISUAL_PATHS);
const inNoE2eEngine = anyOf(NO_E2E_ENGINE_PATHS);
const knownPath = (file: string) => DOCS.test(file) || KNOWN.includes(file.split("/")[0]!);

const needsVisual = (file: string) =>
  VISUAL_SHARED_PATHS.includes(file) ||
  (!inMobile(file) && !inNoVisual(file) && (!inEnginePackages(file) || inVisualEngine(file)));

/** The website specs open the files on disk. An app or fixture edit keeps all shards. */
export function siteOnly(files: readonly string[] | null | undefined) {
  const visual = files?.filter((file) => !DOCS.test(file) && needsVisual(file));
  return !!visual?.length && visual.every((file) => file.startsWith("site/"));
}

export interface Run {
  /** GITHUB_EVENT_NAME. */
  event: string;
  /** Changed files on a pull request, merge group or push; null when the diff failed. */
  files?: readonly string[] | null | undefined;
  /** A run by hand's inputs. */
  inputs?: { keychain?: boolean; macos?: boolean; visual?: boolean };
  /** A draft pull request without the `full checks` label. */
  quick?: boolean;
}

const BROWSER_SOURCE = /^(?:visual|e2e-engine)\/[a-z0-9][a-z0-9.-]*\.ts$/;
const BROWSER_RECORD = /^visual\/baselines\/(?:linux|darwin)\/[a-z0-9][a-z0-9._-]*\.aria\.yml$/;
// Desktop specs are entry points too, but the platform jobs always run their whole suite.
// Their helpers also have callers in package tests.
const specOrHelper = (file: string) =>
  BROWSER_SOURCE.test(file) ||
  BROWSER_RECORD.test(file) ||
  /^e2e-(?:packaged|updates)\/[a-z0-9][a-z0-9.-]*\.spec\.ts$/.test(file);

// A single changed spec can run by itself. Renames, deletions, shared inputs
// and runs on main keep the full suite. Only simple paths reach job outputs.
export function browserSpec({ event, files }: Run, exists: (path: string) => boolean = existsSync) {
  if ((event !== "pull_request" && event !== "merge_group") || files?.length !== 1) return "";
  const file = files[0]!;
  return BROWSER_SOURCE.test(file) && file.endsWith(".spec.ts") && exists(file) ? file : "";
}

// A PR can leave out a light scene with a dark twin only if the recorded
// pair was updated together. An unchanged light record can otherwise go stale.
export function visualLight({ event, files }: Run, exists: (path: string) => boolean = existsSync) {
  if (!files?.length || (event !== "pull_request" && event !== "merge_group")) return "";
  const changed = new Set(files);
  for (const file of files) {
    if (!file.startsWith("visual/baselines/") || !file.endsWith(".aria.yml")) continue;
    const dark = file.replace(/\blight\b/g, "dark");
    if (dark !== file && (!changed.has(dark) || !exists(file))) return "";
    const light = file.replace(/\bdark\b/g, "light");
    if (light !== file && !changed.has(light) && exists(light)) return "";
  }
  return "twinless";
}

/** The remaining light scenes account for about a fifth of the full suite. */
export function visualShards(site: boolean, spec: string, light: string) {
  if (site || spec) return [1];
  const length = light === "twins" ? 5 : QUEUE_JOBS.visual.length;
  return Array.from({ length }, (_, i) => i + 1);
}

type Units = { shards: number[]; paths: string[]; exclude?: string[] };
const FULL_UNITS = { shards: [1, 2, 3, 4, 5, 6, 7, 8], paths: [] as string[] };

const CLIENT_TESTS = [
  "test/**/*.test.ts",
  "packages/ui/test/**/*.test.ts",
  "packages/engine-client/test/**/*.test.ts",
  "packages/engine/test/google.test.ts",
  "packages/engine/test/google-asks.test.ts",
  "packages/engine/test/google-tools.test.ts",
  "packages/engine/test/google-models.test.ts",
  "packages/engine/test/google-send.test.ts",
  "packages/engine/test/google-passed-on.test.ts",
  "packages/engine/test/retry-and-an-email.test.ts",
  "packages/engine/test/mail-restart.test.ts",
  "packages/engine/test/restart-review.test.ts",
  "packages/engine/test/turn-reads.test.ts",
  "packages/engine/test/chat.test.ts",
  "packages/engine/test/chat-work.test.ts",
  "packages/engine/test/chat-service-read.test.ts",
  "packages/engine/test/chat-service-work.test.ts",
  "packages/engine/test/mac-level.test.ts",
  "packages/engine/test/tools.test.ts",
  "tools/credits/test/**/*.test.ts",
  "tools/brand/test/**/*.test.ts",
];
const CLIENT_UNITS = {
  shards: [1, 2, 3, 4, 5],
  paths: [...CLIENT_TESTS, "apps/*/test/**/*.test.ts"],
};
const DESKTOP_UNITS = {
  shards: [1, 2, 3, 4],
  paths: [
    ...CLIENT_TESTS,
    "apps/desktop/test/**/*.test.ts",
    // These compare desktop files on disk with the phone's colours and words.
    "apps/mobile/test/design.test.ts",
    "apps/mobile/test/bot-files.test.ts",
    "apps/mobile/test/own-pictures.test.ts",
  ],
};

const HOME_GUARD = "apps/desktop/test/no-home-paths.test.ts";
const REPOSITORY_TESTS = ["test/**/*.test.ts", HOME_GUARD];
const PHONE_WORKSPACE_TESTS = [
  HOME_GUARD,
  "apps/mobile/test/**/*.test.ts",
  "packages/engine-client/test/link.test.ts",
  "packages/ui/test/appearance-paint.test.ts",
  "packages/ui/test/turn-error-row.test.ts",
  "packages/ui/test/who-answers.test.ts",
  "tools/credits/test/credits.test.ts",
];
// These checks start Playwright for Windows diagnostics or desktop scenes.
const DESKTOP_PLAYWRIGHT_TESTS = [
  "test/packaged-overlay-diagnostics.test.ts",
  "test/visual-light.test.ts",
  "test/visual-pictures.test.ts",
];
const PHONE_UNITS = {
  shards: [1, 2, 3],
  paths: [
    ...PHONE_WORKSPACE_TESTS,
    "test/**/*.test.ts",
    ...DESKTOP_PLAYWRIGHT_TESTS.map((file) => "!" + file),
  ],
};

const REMAINING_UNITS = {
  repository: { shards: [1, 2, 3, 4, 5, 6, 7], paths: [], exclude: REPOSITORY_TESTS },
  client: { shards: [1, 2, 3, 4], paths: [], exclude: CLIENT_UNITS.paths },
  desktop: { shards: [1, 2, 3, 4, 5], paths: [], exclude: DESKTOP_UNITS.paths },
  // Vitest cannot undo an exclusion. Include the desktop Playwright tests explicitly.
  phone: {
    shards: [1, 2, 3, 4, 5, 6],
    paths: [
      "packages/*/test/**/*.test.ts",
      "tools/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.ts",
      ...DESKTOP_PLAYWRIGHT_TESTS,
    ],
    exclude: PHONE_WORKSPACE_TESTS,
  },
};

function partialUnitJob(job: string): job is keyof typeof REMAINING_UNITS {
  return Object.hasOwn(REMAINING_UNITS, job);
}

// Only the unit job narrows here. Browser and packaging jobs keep their own inputs.
export const PHONE_TEST_PROJECTS = new Set([
  "apps/mobile/tsconfig.node.json",
  "apps/mobile/tsconfig.render.json",
]);
const PHONE_JOBS_TEST = "test/ios-jobs.test.ts";
const phoneInput = (file: string) =>
  /^apps\/mobile\/(src|test|simulator|scripts)\/.+\.[cm]?[jt]sx?$/.test(file) ||
  PHONE_TEST_PROJECTS.has(file) ||
  file === PHONE_JOBS_TEST ||
  file === "test/ci-ios-gate.test.ts" ||
  file === ".github/workflows/ios.yml";
const clientSource = (file: string) =>
  /^(?:packages\/ui|apps\/desktop)\/(?:src|test)\/.+\.(?:tsx?|css)$/.test(file) ||
  /^packages\/engine-client\/(?:src|test)\/.+\.ts$/.test(file);
// The phone imports shared UI logic, but no desktop components, styles or appearance code.
const desktopSource = (file: string) =>
  file.startsWith("apps/desktop/") ||
  file.startsWith("packages/ui/test/") ||
  file.startsWith("packages/ui/src/appearance/") ||
  /^packages\/ui\/src\/.+\.(?:tsx|css)$/.test(file);
const browserInput = (file: string) =>
  /^(?:visual|e2e-engine)\/.+\.spec\.ts$/.test(file) ||
  /^visual\/baselines\/.+\.aria\.yml$/.test(file);

// Keep the output small and literal. Commas separate Vitest patterns, and
// neither a glob nor a second line can be part of a selected path.
const UNIT_ENTRY =
  /^(?:(?:packages|apps|tools)\/[a-z0-9][a-z0-9-]*\/)?test\/(?:[a-z0-9][a-z0-9-]*\/)*[a-z0-9][a-z0-9._-]*\.test\.ts$/;
export const SIMULATOR_SUITE = "apps/mobile/simulator/ios.test.ts";
// Only the repository tests import these scripts. Shared test helpers and
// runner configuration still need the full suite.
const CHECK_SCRIPTS = new Set([
  ".github/scripts/changed-files.ts",
  ".github/scripts/ci-plan.ts",
  ".github/scripts/queue-checks.ts",
  "test/ci-gate.ts",
  "tools/check-changed.ts",
  "tools/lint.ts",
  "tools/typecheck.ts",
]);
const focusedUnits = (files: readonly string[]) =>
  files.length <= 8 &&
  files.every(
    (file) =>
      file === SIMULATOR_SUITE ||
      CHECK_SCRIPTS.has(file) ||
      file === "docs/development/testing.md" ||
      (file !== PHONE_JOBS_TEST && file.length <= 512 && UNIT_ENTRY.test(file)),
  );

export function unitJobs(run: Run, exists: (path: string) => boolean = existsSync): Units {
  const { event, files } = run;
  if (!files?.length || (event !== "pull_request" && event !== "merge_group")) return FULL_UNITS;

  // Test entries are never shared helpers. Keep the checks that read the
  // test tree, including the CI import guards and the title and privacy rules.
  if (focusedUnits(files)) {
    if (!files.every(exists)) return FULL_UNITS;
    const repository = files.some((file) => CHECK_SCRIPTS.has(file));
    const guards = repository
      ? REPOSITORY_TESTS
      : [
          "test/ci-*.test.ts",
          "test/addresses.test.ts",
          "test/lint-guardrails.test.ts",
          "test/no-machine-openclaw.test.ts",
          "test/parity.test.ts",
          "test/run-temp.test.ts",
          HOME_GUARD,
        ];
    const paths = new Set([...guards, "tools/credits/test/credits.test.ts"]);
    for (const file of files) {
      // The Linux job lists the Simulator suite. The iOS workflow runs it.
      const test = file === SIMULATOR_SUITE ? PHONE_JOBS_TEST : file;
      if (UNIT_ENTRY.test(test) && !(repository && test.startsWith("test/"))) paths.add(test);
    }
    return { shards: [1], paths: [...paths] };
  }

  // Shared helpers and records need the full browser suite. The unit tests
  // that can read them are the same ones that read a single spec.
  if (files.every((file) => specOrHelper(file) && exists(file)))
    return {
      shards: [1],
      paths: REPOSITORY_TESTS,
    };

  const sources = files.filter((file) => !browserInput(file) && !DOCS.test(file));
  if (sources.some(clientSource) && sources.every((file) => clientSource(file) || phoneInput(file)))
    return sources.every(desktopSource) ? DESKTOP_UNITS : CLIENT_UNITS;

  const paths = new Set<string>();
  let phone = false;
  for (const file of files) {
    const reader = TESTED_DOCS.get(file);
    if (reader) paths.add(reader);
    if (DOCS.test(file)) continue;
    if (!phoneInput(file)) return FULL_UNITS;
    phone = true;
  }

  // The home directory guard reads every tracked file, including documentation.
  paths.add(HOME_GUARD);
  if (!phone) return { shards: [1], paths: [...paths] };

  // Only the fixed selection can replace part of the unit run on main.
  if (paths.size === 1) return PHONE_UNITS;
  for (const path of PHONE_UNITS.paths) paths.add(path);
  return { shards: PHONE_UNITS.shards, paths: [...paths] };
}

/** Several different selections use a single job. Only one includes all
 * repository checks. Any extra workspace tests stay in the run on main. */
function unitScope(units: Units) {
  if (units === FULL_UNITS) return "all";
  if (units === CLIENT_UNITS) return "client";
  if (units === DESKTOP_UNITS) return "desktop";
  if (units === PHONE_UNITS) return "phone";
  if (units.exclude) return "remaining";
  if (
    units.shards.length === 1 &&
    !units.paths.some((path) => path.startsWith("!")) &&
    REPOSITORY_TESTS.every((path) => units.paths.includes(path))
  )
    return "repository";
  return "focused";
}

export interface Decision {
  plan: Plan;
  /** Why each switch is what it is, one line each. */
  why: Record<keyof Plan, string>;
  /** Main still needs the light scenes omitted by the queue on this commit. */
  remainingLight?: boolean;
  /** The queue ran a fixed unit selection. Main still runs everything else. */
  remainingUnits?: Units;
}

const OUTPUTS: (keyof Plan)[] = ["code", ...new Set(Object.values(SWITCHES))];

function every(on: boolean, why: string): Decision {
  const plan = {} as Plan;
  const reasons = {} as Decision["why"];
  for (const output of OUTPUTS) {
    plan[output] = on;
    reasons[output] = why;
  }
  // The Keychain check runs only when a run by hand asks for it.
  plan.keychain = false;
  reasons.keychain = "only a run by hand that asks for it";
  return { plan, why: reasons };
}

/** All a draft runs, until it is marked ready or gets the `full checks` label. */
const QUICK: readonly (keyof Plan)[] = ["code", "lint", "typecheck", "test"];

/** The jobs a run needs. Pure: the files and the event in, each job's switch out. */
export function plan(run: Run): Decision {
  if (run.quick) {
    const decided = plan({ ...run, quick: false });
    for (const output of OUTPUTS) {
      if (QUICK.includes(output) || !decided.plan[output]) continue;
      decided.plan[output] = false;
      decided.why[output] = "a draft runs only the quick jobs";
    }
    return decided;
  }
  if (run.event === "workflow_dispatch") {
    const inputs = run.inputs ?? {};
    // A run by hand for the Keychain check alone runs no other end-to-end or packaging job.
    const code = inputs.keychain !== true;
    const decided = every(code, code ? "a run by hand" : "a run by hand for the Keychain check");
    for (const output of ["lint", "typecheck", "test"] as const) {
      decided.plan[output] = true;
      decided.why[output] = "every run";
    }
    for (const job of ["macos", "macos-package"] as const) {
      decided.plan[job] = code && inputs.macos === true;
      decided.why[job] = `the run's macos input${code ? "" : ", and not the Keychain check alone"}`;
    }
    decided.plan.visual = code && inputs.visual !== false;
    decided.why.visual = `the run's visual input${code ? "" : ", and not the Keychain check alone"}`;
    decided.plan.keychain = inputs.keychain === true;
    decided.why.keychain = "the run's keychain input";
    return decided;
  }
  if (!["pull_request", "merge_group", "push"].includes(run.event))
    return every(true, `a ${run.event} run`);

  const files = run.files;
  if (files === null || files === undefined) return every(true, "the changed files are not known");
  const code = files.filter((file) => !DOCS.test(file));
  const unknown = code.find((file) => !knownPath(file));
  if (unknown !== undefined) return every(true, `${unknown}, which the plan does not know`);

  const decided = every(false, "no change it can be affected by");
  const set = (output: keyof Plan, file: string | undefined, why = file) => {
    decided.plan[output] = file !== undefined;
    if (file !== undefined) decided.why[output] = why!;
  };
  set("lint", "", "every change");
  set("code", code[0]);
  set(
    "typecheck",
    code.find((file) => !inNoTypecheck(file)),
  );
  set("test", code[0] ?? files.find((file) => TESTED_DOCS.has(file)));
  set("older", code.find(inOlderClients));
  set("macos", code.find(inMacos));
  set("macos-package", code.find(inMacPackage));
  set("engine", code.find(inEngine));
  // The engine's suite imports nothing of the iPhone app, fixture, visual tests, site, or packaging.
  set(
    "e2e-engine",
    code.find(
      (file) => !inMobile(file) && (!inNoE2eEngine(file) || E2E_ENGINE_SHARED_PATHS.includes(file)),
    ),
  );
  set("windows", code.find(inWindows));
  set("windows-package", code.find(inWindowsPackage));
  set("linux-package", code.find(inLinuxPackage));
  set("linux-launch", code.find(inLinuxLaunch));
  set("visual", code.find(needsVisual));
  return decided;
}

type Needs = Record<string, { result: string; outputs?: Record<string, string> }>;

/** The Mac jobs come in pairs with the same steps, and a run has one of each: a pull request's own
 * (`-pr`) starts only after the quick jobs and waits in line for a Mac. */
const TWINS: Record<string, string> = {
  macos: "macos-pr",
  "macos-pr": "macos",
  "macos-package": "macos-package-pr",
  "macos-package-pr": "macos-package",
};
const QUICK_JOBS = ["lint", "typecheck", "test"];

/**
 * Whether a run passed: the plan finished, and every job either succeeded or was skipped because
 * the plan said it was not needed. A failed or cancelled job fails it, and so does one skipped
 * that the plan wanted, one the plan does not know and one missing from `needs`. A Mac job may also
 * be skipped because the other job of its pair is this run's; that one's own line then decides.
 */
export function verdict(needs: Needs): { passed: boolean; lines: string[] } {
  const lines: string[] = [];
  let passed = true;
  const fail = (line: string) => {
    passed = false;
    lines.push(`FAIL ${line}`);
  };
  const changes = needs.changes;
  if (changes?.result !== "success") fail(`changes: ${changes?.result ?? "missing"}`);
  else lines.push("ok   changes: success");
  const stopped = QUICK_JOBS.map((job) => [job, needs[job]?.result ?? "missing"])
    .filter(([, result]) => result !== "success" && result !== "skipped")
    .map(([job, result]) => `${job}: ${result}`);
  for (const job of Object.keys(SWITCHES))
    if (!(job in needs)) fail(`${job}: not among the jobs check needs`);
  for (const [job, { result }] of Object.entries(needs)) {
    if (job === "changes") continue;
    const output = (SWITCHES as Record<string, Switch>)[job];
    if (output === undefined) {
      fail(`${job}: ${result}, a job the plan does not know`);
      continue;
    }
    const twin = TWINS[job];
    const decision = changes?.outputs?.[output];
    if (decision !== "true" && decision !== "false") {
      fail(`${job}: missing or invalid ${output} decision`);
      continue;
    }
    if (result === "success") lines.push(`ok   ${job}: success`);
    else if (result === "skipped" && changes?.result === "success" && decision === "false")
      lines.push(`ok   ${job}: skipped, not needed`);
    else if (result !== "skipped") fail(`${job}: ${result}`);
    else if (twin === undefined) fail(`${job}: skipped, though the plan needed it`);
    else if ((needs[twin]?.result ?? "skipped") !== "skipped")
      lines.push(`ok   ${job}: skipped, this run has ${twin}`);
    else if (job.endsWith("-pr") && stopped.length)
      fail(`${job}: did not start, because of ${stopped.join(", ")}`);
    else fail(`${job}: skipped, and so was ${twin}`);
  }
  return { passed, lines };
}

// The event's base can predate the merge GitHub actually checked out. Its
// first parent is the base only if the second is the submitted PR head.
function pullRequestBase(merge: string | undefined, head: string | undefined) {
  try {
    const commits = execFileSync("git", ["rev-list", "-1", "--parents", "HEAD"], {
      encoding: "utf8",
    })
      .trim()
      .split(" ");
    if (commits.length === 3 && commits[0] === merge && commits[2] === head) return commits[1];
  } catch {
    // An unverified checkout keeps every check.
  }
  return undefined;
}

/** A missing base or unreadable checkout always plans every job. */
function changed(read: () => string[]): string[] | null {
  try {
    return read();
  } catch {
    return null;
  }
}

function print(run: Run, inventory?: ReadonlySet<string>, decided = plan(run)) {
  const { files } = run;
  const exists = inventory && ((path: string) => inventory.has(path));
  const spec = browserSpec(run, exists);
  const units = decided.remainingUnits ?? unitJobs(run, exists);
  if (files)
    console.log(`${files.length} changed files:\n${files.map((f) => `  ${f}`).join("\n")}`);
  const width = Math.max(...OUTPUTS.map((name) => name.length));
  for (const output of OUTPUTS)
    console.log(
      `${output.padEnd(width)} ${decided.plan[output] ? "runs   " : "skipped"}  ${decided.why[output]}`,
    );
  if (decided.plan.test) {
    const scope = units.paths.join(", ") || "All tests";
    const except = units.exclude ? ` except ${units.exclude.join(", ")}` : "";
    console.log(`Unit jobs: ${units.shards.length}. ${scope}${except}`);
  }
  const site = siteOnly(files);
  const light = site || spec ? "" : decided.remainingLight ? "twins" : visualLight(run, exists);
  if (spec) console.log(`Browser checks: ${spec} only`);
  else if (site) console.log("Visual checks: website only");
  else if (light === "twins") console.log("Visual checks run the remaining light scenes");
  else if (decided.plan.visual)
    console.log(
      light ? "Visual checks omit light scenes with dark twins" : "Visual checks run both themes",
    );
  return { decided, units, site, spec, light };
}

const LINT_TOOL_FILES = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc"];

/** Only complete suites can replace a main job. For fixed filters,
 * main runs the other half. Assume even deleted test entries still exist. */
export function queueCandidates(
  { event, files }: Run,
  selected: Plan,
  exists: (path: string) => boolean = () => true,
) {
  if (event !== "push" || !files?.length || !files.every(knownPath)) return [];
  const queued = { event: "merge_group", files };
  const scope = unitScope(unitJobs(queued, () => true));
  const visual =
    selected.visual && !siteOnly(files) && !browserSpec(queued, () => true)
      ? visualLight(queued, exists) || "visual"
      : undefined;
  const jobs = Object.keys(QUEUE_JOBS) as (keyof typeof QUEUE_JOBS)[];
  return jobs.filter((job) => {
    if (partialUnitJob(job)) return selected.test && job === scope;
    if (job === "visual" || job === "twinless") return job === visual;
    if (!selected[job]) return false;
    if (job === "lint") return !files.some((file) => LINT_TOOL_FILES.includes(file));
    if (job === "test") return scope === "all";
    if (job === "e2e-engine") return !browserSpec(queued, () => true);
    return true;
  });
}

export function useQueueChecks(
  decided: Decision,
  wanted: ReturnType<typeof queueCandidates>,
  url: string,
) {
  for (const job of wanted) {
    if (partialUnitJob(job)) {
      decided.remainingUnits = REMAINING_UNITS[job];
      decided.why.test = `tests outside the ${job} selection in ${url}`;
    } else if (job === "twinless") {
      decided.remainingLight = true;
      decided.why.visual = `light scenes omitted from ${url}`;
    } else {
      decided.plan[job] = false;
      decided.why[job] = `passed on this commit in ${url}`;
    }
  }
}

/** Read the test and record paths from Git, even in the planner's sparse checkout. */
async function committedPlan(run: Run) {
  const files = run.files;
  let inventory: string[] | null = [];
  if (files?.length && focusedUnits(files))
    inventory = changed(() => unitFiles(process.cwd(), files));
  else if (
    files?.some((file) => file.startsWith("visual/baselines/")) ||
    (files?.length && files.every(specOrHelper))
  )
    inventory = changed(() => browserFiles(process.cwd()));
  if (inventory === null) return print({ ...run, files: null });
  const decided = plan(run);
  const present = new Set(inventory);
  const wanted = queueCandidates(run, decided.plan, (file) => present.has(file));
  if (wanted.length) {
    const checked = await passedQueueRun(process.env, wanted);
    if (checked) {
      const { url, jobs: verified } = checked;
      useQueueChecks(decided, verified, url);
      const summary = process.env.GITHUB_STEP_SUMMARY;
      if (summary) {
        const jobs = verified.flatMap((job) => [...QUEUE_JOBS[job]]);
        appendFileSync(
          summary,
          `These jobs passed on this commit in [the merge queue](${url}).\n\n${jobs.map((name) => "- " + name).join("\n")}\n`,
        );
      }
    }
  }
  return print(run, present, decided);
}

// These workflows decide for themselves. Only the local preview reads their
// path filters. The required check runs without installed dependencies.
export const PR_WORKFLOWS = {
  "ios.yml": "iOS Simulator",
  "first-run.yml": "Packaged first run",
  "engine-proofs.yml": "Engine proofs",
  "engine-real-update.yml": "Engine real update",
  "mark-proof.yml": "Mark proof",
  "two-engines.yml": "Two engines",
};

function workflowMatch(name: string, files: string[] | null, committed: boolean): string {
  if (!files) return "unknown";
  try {
    const path = `.github/workflows/${name}`;
    const text = committed
      ? execFileSync("git", ["show", `HEAD:${path}`], { encoding: "utf8", stdio: "pipe" })
      : readFileSync(path, "utf8");
    const require = createRequire(new URL("../../apps/desktop/package.json", import.meta.url));
    const paths: unknown = require("js-yaml").load(text)?.on?.pull_request?.paths;
    if (!Array.isArray(paths) || !paths.length) return "unknown";
    // The last matching pattern wins, including a positive rule after an exclusion.
    const rules = paths.reverse().map((pattern) => {
      if (typeof pattern !== "string" || !/^!?[a-zA-Z0-9_./*-]+$/.test(pattern))
        throw new Error("Unsupported path filter");
      return { matches: globMatcher(pattern.replace(/^!/, "")), include: !pattern.startsWith("!") };
    });
    const first = files.find((file) => rules.find((rule) => rule.matches(file))?.include);
    return first ? `matches   ${first}` : "no match";
  } catch {
    return "unknown";
  }
}

async function main(args: string[]): Promise<void> {
  const env = process.env;
  if (args[0] === "verdict") {
    const { passed, lines } = verdict(JSON.parse(env.NEEDS ?? "{}") as Needs);
    for (const line of lines) console.log(line);
    if (!passed) process.exitCode = 1;
    return;
  }
  if (env.GITHUB_ACTIONS !== "true") {
    const refs = args.filter((arg) => arg !== "--committed");
    if (refs.length > 1 || refs[0]?.startsWith("-"))
      throw new Error("Usage: pnpm ci:plan [base] [--committed]");
    const base = refs[0] ?? "origin/main";
    const committed = args.includes("--committed");
    const files = changed(() => {
      if (committed) return branchDiff(process.cwd(), base).files;
      const { files, deleted } = changes(process.cwd(), base);
      return [...files, ...deleted].sort();
    });
    const run = { event: "pull_request", files };
    if (committed) await committedPlan(run);
    else print(run);
    console.log("Separate pull request workflows (path filters for main)");
    for (const [name, label] of Object.entries(PR_WORKFLOWS))
      console.log(`${label.padEnd(20)} ${workflowMatch(name, files, committed)}`);
    return;
  }
  const event = env.GITHUB_EVENT_NAME ?? "";
  const prBase =
    event === "pull_request" ? pullRequestBase(env.GITHUB_SHA, env.PR_HEAD) : undefined;
  const committed = (base: string | undefined, head: string | undefined) =>
    base && head ? changed(() => diffNames(process.cwd(), base, head)) : null;
  const files =
    event === "pull_request"
      ? committed(prBase, "HEAD")
      : event === "merge_group"
        ? committed(env.MERGE_GROUP_BASE, env.MERGE_GROUP_HEAD)
        : event === "push"
          ? committed(env.PUSH_BASE, "HEAD")
          : undefined;
  const quick = env.QUICK === "true";
  const { decided, units, site, spec, light } = await committedPlan({
    event,
    files,
    quick,
    inputs: {
      keychain: env.KEYCHAIN_ONLY === "true",
      macos: env.MACOS_INPUT === "true",
      visual: env.VISUAL_INPUT !== "false",
    },
  });
  appendFileSync(
    env.GITHUB_OUTPUT!,
    `quick=${quick}\nsite-only=${site}\nbrowser-spec=${spec}\nvisual-light=${light}\n` +
      `visual-shards=${JSON.stringify(visualShards(site, spec, light))}\n` +
      `unit-scope=${unitScope(units)}\n` +
      `unit-shards=${JSON.stringify(units.shards)}\nunit-files=${units.paths.join(",")}\n` +
      `unit-exclude=${units.exclude?.join(",") ?? ""}\n`,
  );
  for (const output of OUTPUTS)
    appendFileSync(env.GITHUB_OUTPUT!, `${output}=${decided.plan[output]}\n`);
}

if (import.meta.main) await main(process.argv.slice(2));

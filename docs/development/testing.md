# Testing

All of these must pass before work is handed over.

```bash
pnpm check:changed  # fast branch check: oxlint, oxfmt, affected typechecks, and related tests
pnpm lint           # oxlint, oxfmt --check, and the machines transport guardrail
pnpm typecheck      # native tsgo across all workspace tsconfigs; later runs reuse node_modules/.cache/tsgo
pnpm test           # unit tests
pnpm e2e:engine     # end-to-end tests: the app on an engine of its own, with the scripted agent
pnpm visual         # the fixture mode's screens: their words, rule checks and behaviour (no Docker)
pnpm mobile:check   # on a Mac, after pnpm mobile:build: the iOS app in the Simulator (see ios.md)
```

Run `pnpm ci:plan` to see which jobs a pull request would run and why. The preview includes staged, unstaged and new files. Run `pnpm ci:plan --committed` to see only the changes committed on this branch. Both commands accept a base such as `main` in place of `origin/main`.

The last section checks the separate pull request workflows for the iPhone Simulator, packaged first run, engine proofs and engine update. It names the first changed file that matches each workflow's paths. `--committed` reads those rules from the commit too. An unreadable workflow or an unsupported pattern gives `unknown`. GitHub decides which workflows start.

Run `pnpm check:changed` while you work. It checks the branch against its merge base with `origin/main` and includes staged, unstaged and new files. Pass a different base as the first argument. It checks test names, locations, titles and skip rules before starting any tools. Put unit tests under the root or package `test/` folder and end their names in `.test.ts`. Engine and visual browser tests need `.spec.ts` for CI to collect them. A change confined to unit tests checks the TypeScript projects that include them. If none includes an edited package test, the command reports the file and stops. Vitest follows JavaScript and TypeScript imports. The command also checks files that tests read directly, including desktop build settings, UI stylesheets, workflows, release instructions, credits and site pages. For a helper that runs as a child process, add the tests that start it to [the file list](../../tools/check-changed.ts). Moving or removing a JavaScript or TypeScript file checks every project. For a move Git recognises or a deleted unit test, the command runs the related tests and repository guards if no unchanged file still names the module. Editing the iPhone test projects checks both projects and verifies that every test still has a project. Other changes to project or dependency settings and unrecognised removals run the full suite.

For a first pass while editing TypeScript in a workspace's `src/` folder, try `pnpm check:changed --direct`. It runs the tests that import each changed source directly, edited tests and the known file readers. It keeps the same lint, formatting and type checks. If any source lacks a direct test, it keeps the usual test discovery for the whole change. Preview the selection with `--direct --plan`.

Indirect imports can matter. Run `pnpm check:changed` before handing over the work. Repeating `--direct` with identical inputs reuses its last pass. Editing even one test makes it find the direct imports again. A direct pass never replaces the full related checks. CI and `--fresh` always use the usual discovery.

`pnpm check:changed` asks Playwright to list the edited visual, engine, packaged launch and desktop update specs once per suite. It checks each file for tests and catches duplicate names and focused cases without starting a browser or the app. Engine specs also run their recovery and bot name checks. Packaged launch specs run the sandbox checks. Run the spec itself to verify behavior, for example `pnpm visual visual/messages.visual.spec.ts`.

For an edit to the [Simulator suite](../../apps/mobile/simulator/ios.test.ts), `pnpm check:changed` checks the iPhone job lists and the workflow paths that cover its imports. It collects the phone and Duo tests without booting a Simulator. Changes to shared helpers still run related tests.

An unchanged local run reuses the last successful result. If you edit tests from that run or add an untracked unit test, it rechecks those files and their projects. Staging a new test, removing or renaming a test, or changing a source file runs the usual checks again. The checker saves input digests in `node_modules/.cache/check-changed` and checks the inputs again before saving it. Use `pnpm check:changed --fresh` to run the checks again. Use `pnpm check:changed --plan` to preview the local checks without changing the saved result. It also accepts `--fresh`. CI, runs with test exclusions and real-agent runs always run fresh.

None of these checks require OpenClaw or a real agent program. `test/no-machine-openclaw.test.ts` fails if a test or tool starts reaching a machine-wide OpenClaw install.

Each `pnpm test` run has a temporary folder of its own, `ctu-<pid>-<random>` in the system's temporary folder, which the tests and the programs they start get as `TMPDIR`, `TMP` and `TEMP` ([`test/run-temp.ts`](../../test/run-temp.ts)). The run removes it when it ends, and a run removes the folder a killed run left once it is a day old. When every test passed, anything left in it fails the run, with each entry's name and the files that name its prefix; jiti's and Node's caches are allowed. A run with a name filter (`-t`) that left a whole file unrun is not judged: that file's hooks never ran, so what it made while it was collected is still there. A test that needs a temporary folder can make it with `tempDir` from [`test/temp-dir.ts`](../../test/temp-dir.ts), which removes it when the test ends, pass or fail, or, for a folder made outside a test, when its file ends.

CI runs lint (`oxlint` and `oxfmt`), `tsgo` typecheck and the unit tests on Linux (up to eight shards with no OpenClaw or browser install), the engine end-to-end suite split across six Linux runners, every screenshot test in the Linux image split across sixteen runners ([below](#the-screenshot-tests)), Linux engine packaging on x64 and arm64, and on Windows Server 2025 two parallel jobs: `windows` (Windows unit tests and `pnpm test:desktop-updates`) and `windows-package` (unsigned `pnpm package:win`, silent install, Start menu shortcut check, `pnpm check:packaged` against the installed app, and silent uninstall that must leave nothing behind). On macOS 15, `macos` runs the native helpers' tests and `pnpm test:desktop-updates` in parallel with `macos-package` (unsigned `pnpm package:mac`). On a pull request, [`.github/scripts/ci-plan.ts`](../../.github/scripts/ci-plan.ts) skips jobs that none of the changed files can affect: documentation-only pull requests run `lint` alone (plus `test` when a file read by unit tests changed), changes outside the fixture UI and website skip `visual-linux`, changes outside the web host and engine skip `e2e-engine`, and non-TypeScript changes skip `typecheck`. [`test/ci-plan.test.ts`](../../test/ci-plan.test.ts) verifies those skip lists against the real import graphs.

Run `pnpm ci:plan` to see which tests a pull request or merge group selects. Documentation alone uses one unit job if tests read it. For up to eight unit test files in the repository or its workspaces, a single job runs those files and the checks for CI, privacy, test titles, temporary folders, lint rules and credits. Only simple file names qualify. If Git cannot find one of those tests after a deletion or rename, CI runs all eight jobs. The platform checks make their own decisions.

Small changes to the [check scripts](../../.github/scripts/ci-plan.ts) run every repository test in that job. The same eight-file limit includes any accompanying unit tests and edits to this guide. Changes to the shared temporary folder helpers or Vitest configuration keep the full suite. After a focused run in the queue, `main` runs all eight unit jobs.

A change to the Simulator test file alone uses one Linux job to list its checks and verify their assignment. The iOS workflow still runs the pull request checks on a Simulator. Changes to iPhone source or test helpers use three jobs, including edits to the phone's test projects and Simulator job list. These jobs keep the repository checks and readers of accompanying guides. They skip the two checks that start Playwright to inspect desktop scenes and pictures.

Desktop source, UI components, styles, appearance code and their test helpers use four unit jobs. They keep the iPhone checks that read desktop colours and wording. Shared UI logic, the engine client and edits to both apps use five jobs and test both apps. Browser specs, text records and guides can accompany either selection. Other shared code, configuration changes and unknown diffs keep all eight jobs.

Browser and packaging checks follow their own rules. The browser suites run for engine client source changes. They skip changes confined to its TypeScript tests and helpers.

Changes confined to browser specs, their TypeScript helpers and text records use one unit job. It keeps the repository, privacy and recovery checks. Shared helpers and records still run their full browser suite. Deleting or renaming a spec keeps its full suite and all eight unit jobs.

Edits confined to packaged launch or desktop update specs also use one unit job. A launch spec runs the Windows installer and launch checks. An update spec runs the update suite on both platforms with its own test app, so neither installer needs rebuilding. A change to a shared helper runs every job that reads it. Desktop test helpers keep all eight unit jobs.

A pull request or merge group that changes a single browser spec runs that spec in one browser job. A visual spec runs both themes. Use the path from `pnpm ci:plan` to repeat the run, for example `pnpm visual visual/memory.visual.spec.ts` or `pnpm e2e:engine e2e-engine/tasks.spec.ts`.

To rerun one browser job, set `CLAWTRATE_PLAYWRIGHT_SHARD` to its number and the total, for example `CLAWTRATE_PLAYWRIGHT_SHARD=2/6 pnpm e2e:engine` or `CLAWTRATE_PLAYWRIGHT_SHARD=4/16 pnpm visual`. Add `--list` to see the tests without opening a browser. Most jobs divide files by recorded run time. For the remaining light scenes on `main`, Playwright divides the matching tests evenly after filtering. To repeat the first of those jobs, run `CLAWTRATE_VISUAL_LIGHT=twins CLAWTRATE_PLAYWRIGHT_SHARD=1/5 pnpm visual`.

The `older-clients` job runs released clients against the current engine in parallel with the unit tests. It runs when the engine, connected tests, their dependencies or CI settings change. The daily run checks every release in the list.

On a Mac, run `pnpm test apps/mobile/test/swift.test.ts` to check PDF forms, picture budgets, the Duo hinge and notification previews. These checks use the system frameworks without a Simulator. The Mac job and `pnpm check:changed` include them when their sources or fixtures change.

On pull requests, in the merge queue and on pushes to `main`, [the plan](../../.github/scripts/ci-plan.ts) selects the Mac and Windows tests separately from each platform's installer. For example, a change to the iPhone Swift tests runs them on a Mac without packaging the Mac app. Changes to the desktop build or bundled engine still run both tests and installers. The [Mac](../../test/ci-macos-gate.test.ts) and [Windows](../../test/ci-windows-gate.test.ts) checks follow each job's imports and require every step to list its inputs. A manual run includes both Mac jobs when its `macos` input is on and the Linux screenshot tests unless its `visual` input is off.

The `check` job is the single required status check on `main`. It waits for every planned job and passes when each job succeeded or was skipped because `.github/scripts/ci-plan.ts` said it was not needed. It fails if `changes` failed or if any planned job failed, timed out or was cancelled.

The [merge queue](https://github.com/sidebandstudio/clawtrate/queue/main) runs `check` again on a temporary commit with the latest `main` and the changes ahead of yours. A branch behind `main` can enter the queue. Updating it just to catch up restarts CI. If an entry leaves the queue, check for conflicts and read the failed job on the queue commit before pushing a fix.

After a merge, the run on `main` links to the queue run that passed the Mac, Windows and Linux packaging checks, including the Windows installer artifact. It can also reuse the full unit and engine suites and the released-client checks. A first push to `main` can reuse lint when the queue restored the tools and ran the full command on that commit. Changes to the cache inputs and cache misses still run lint on `main` to save the tools for later runs. On `main`, the remaining unit tests run in five jobs after four desktop jobs, four after five shared client jobs, or six after three iPhone jobs. The last case includes both desktop scene checks. Changes that add guide readers to the iPhone jobs, smaller unit selections and single engine specs still get the full suite on `main`. The released clients run again if the queue lacks a successful step that prepared and checked them. When all sixteen visual jobs checked both themes on that exact commit, `main` reuses their results. If all sixteen left out light scenes with a dark twin, five jobs on `main` check the remaining scenes. Without proof of the run, `main` keeps its full selection.

Reuse requires the same commit and parent, a successful first attempt and a passing result for every expected job in the public Actions history. For the unit, engine and visual suites, each shard must also show that its test command succeeded. If the evidence is incomplete, the jobs run again. To repeat every check, rerun all jobs on the push.

When CI runs `pnpm typecheck`, it checks every project. Pull requests, the merge queue and the first run on `main` can reuse compiler data from a previous build with the same lockfile. Rerun the job on `main` for a clean typecheck. Scheduled and manual runs also start with an empty compiler cache.

`pnpm test:desktop-updates` runs the desktop update flow on macOS and Windows. It builds a temporary Electron app with a loopback feed, launches it with a fresh profile, and checks the renderer through the real preload and main process. It runs independently of packaging.

## Fixture mode and the visual tests

```bash
pnpm fixture   # builds the interface on fixed sample data and serves it on 127.0.0.1:5341 (CLAWTRATE_FIXTURE_PORT picks another)
pnpm visual    # text-record, legibility and behaviour tests against the fixture mode
```

For a website edit, run `CLAWTRATE_VISUAL_SITE_ONLY=true pnpm visual`. These checks open the pages on disk without building the desktop fixture. CI uses one visual runner when only the website affects the browser checks. A change to the desktop fixture or shared UI keeps the full run.

The fixture mode is the real interface fed a fixed state through the same bridge the hosts use. It needs no engine and makes no request of its own. Pick what it shows from the address: `?scene=` with `main`, `connect`, `connect-error`, `connecting`, `pairing`, `reconnecting`, `reconnecting-unloaded`, `offline`, `offline-long-address`, `catching-up`, `synced`, `sync-pending`, `sync-failed`, `refresh-failed`, `load-failed`, `loading`, `discovery-error`, `discovering`, `empty`, `partial`, `zero-tasks`, `task-states`, `protocol-mismatch`, `pairing-rejected`, `pairing-expired`, `connect-unreachable`, `disconnected` or `offline-unreachable`; `&bot=otto&task=agent:otto:disk-space` to open a task; `&panel=open`; `&theme=dark`; `&pins=clawtrate-main-bot,otto`, `&hidden=marlow` and `&sort=name` for the rail's arrangement; `&gatewaybot=on` shows the gateway's own bot, `main`; `&pictures=none` gives the bot that has a picture one of Clawtrate's own creatures, as the website's screenshots are taken; `&bubbles=neutral`; `&routines=on` shows routines. Add `&access=admin` to edit them. The [routines fixture](../../apps/desktop/src/fixture/routines.ts) lists the states and controls for saves, pauses, runs and deletions. `&search=on` gives every transcript row its message id, so a search result opens in place; [`apps/desktop/src/fixture/search.ts`](../../apps/desktop/src/fixture/search.ts) lists the search palette's conditions. It is a separate build, never part of the desktop app or the web preview.

For Settings → Updates, choose a [fixture update state](../../apps/desktop/src/fixture/updates.ts) with `?updates=offered`, for example. The fixture has two tracks unless `tracks=one`. Choose the running track with `buildTrack=nightly` (Beta), the selected track with `track=nightly`, or a failed selection with `save=failed`. Once a check has run, its Beta source lists what its builds add (F-554); `whatsNew=none` serves no lists. Without an update state, the fixture has no updater.

### The screenshot tests

The screenshot tests check each screen's words, names and states, exactly, against its `.aria.yml` record in `visual/baselines/linux/`, and run the rule checks in [`visual/fixture.ts`](../../visual/fixture.ts), whose `expect` the specs use. No picture is taken or compared: that is the gate, and CI's `visual-linux` job runs every spec that way directly on Ubuntu 24.04 with the pinned DejaVu fonts and [`fonts.conf`](../../visual/linux/fonts.conf), without building or starting Docker. The records are the same on every system, so `pnpm visual` checks them on any computer, with no Docker. A spec whose words differ by system is listed in `SYSTEM_RECORDS` in [`playwright.visual.config.ts`](../../playwright.visual.config.ts) and keeps its records in `visual/baselines/<platform>/`. Pull requests and merge groups normally skip light scenes that have a dark twin (`CLAWTRATE_VISUAL_LIGHT=twinless`). Changing just one record of a pair runs both themes so a stale record fails before merge. A missing diff, a manual run or a rerun on `main` checks both themes. Use `CLAWTRATE_VISUAL_LIGHT=twins pnpm visual` to repeat the light scenes left for `main`. `pnpm ci:plan` shows which mode the branch uses.

```bash
pnpm visual visual/memory.visual.spec.ts -g phone   # one spec, its phone tests only
pnpm visual:update visual/memory.visual.spec.ts     # write or refresh its text records; read them before you commit
CLAWTRATE_VISUAL_PICTURES=capture pnpm visual:linux visual/memory.visual.spec.ts  # its pictures, in test-results/visual/pictures/
```

For pictures of a pull request's screens, label it `pictures`: [`pictures.yml`](../../.github/workflows/pictures.yml) takes them for the spec files it changed and the records it changed, in the Linux image, as the run's `pictures` artifact, kept 7 days. Past 40 spec files, more than one run can finish, it takes only the spec files the pull request changed and those with a new scene, and says so in the run's summary. Run it by hand to name the spec files.

`pnpm visual:linux` runs the visual tests in a pinned Linux image ([`visual/linux/Dockerfile`](../../visual/linux/Dockerfile)), against `visual/baselines/linux/`, the way CI's `visual-linux` job does. It needs Docker. Its arguments go to `playwright test`. It sends the checkout's files to the container, installs Linux dependencies there, and writes results to `test-results/visual/` and new records to `visual/baselines/linux/`. With Colima, the checkout must be under your home folder, which is the only folder Colima shares by default. The first run pulls about 1 GB and builds the image in about a minute. After that, a single test takes about 15 seconds more than its own run time.

The image is Playwright's image for Ubuntu 24.04, by digest, which fixes Chromium, FreeType, HarfBuzz, fontconfig and Noto Color Emoji. The interface's own fonts, Figtree and JetBrains Mono, come from `@fontsource-variable` packages pinned in the lockfile and are served with the fixture, so every platform draws them from the same files. The image adds DejaVu Sans 2.37, checked by SHA-256, for the arrows and key symbols those two fonts lack (→ ↵ ⇧ ⌥ ⌘ ⌃), and [`fonts.conf`](../../visual/linux/fonts.conf) makes it the first fallback.

In CI a failed test runs once more. Each runner's summary on the run's page names every test that passed only on its retry; such a test still needs fixing. Whether the job passes or fails, its `visual-linux-results-<shard>` artifact holds what each failed check saw, `<name>-actual.aria.yml` among it. The required `check` job counts all selected runners as one job: it passes when every runner passed, or when the plan skipped them, as it does for a pull request that changes only documentation.

## End-to-end tests on the engine

`pnpm e2e:engine` builds the web preview once and runs the specs under `e2e-engine/` with up to three local workers. Each worker starts with its own host, temporary engine home and scripted agent. A run with a spec path, a shard or CI uses one worker by default. Use `pnpm e2e:engine --workers=1` to run the whole suite in order. Failed runs save traces and screenshots in `test-results/`.

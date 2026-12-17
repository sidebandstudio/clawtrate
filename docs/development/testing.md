# Testing

All of these must pass before work is handed over.

```bash
pnpm check:changed  # fast branch check: oxlint, oxfmt, affected typechecks, and related tests
pnpm lint           # oxlint, oxfmt --check, and the machines transport guardrail
pnpm typecheck      # native tsgo across all workspace tsconfigs
pnpm test           # unit tests
pnpm e2e:engine     # end-to-end tests: the app on an engine of its own, with the scripted agent
pnpm visual         # the fixture mode's screens: their words, rule checks and behaviour (no Docker)
pnpm mobile:check   # on a Mac, after pnpm mobile:build: the iOS app in the Simulator (see ios.md)
```

None of these checks require OpenClaw or a real agent program. `test/no-machine-openclaw.test.ts` fails if a test or tool starts reaching a machine-wide OpenClaw install.

Each `pnpm test` run has a temporary folder of its own, `ctu-<pid>-<random>` in the system's temporary folder, which the tests and the programs they start get as `TMPDIR`, `TMP` and `TEMP` ([`test/run-temp.ts`](../../test/run-temp.ts)). The run removes it when it ends, and a run removes the folder a killed run left once it is a day old. When every test passed, anything left in it fails the run, with each entry's name and the files that name its prefix; jiti's and Node's caches are allowed. A run with a name filter (`-t`) that left a whole file unrun is not judged: that file's hooks never ran, so what it made while it was collected is still there. A test that needs a temporary folder can make it with `tempDir` from [`test/temp-dir.ts`](../../test/temp-dir.ts), which removes it when the test ends, pass or fail, or, for a folder made outside a test, when its file ends.

CI runs lint (`oxlint` and `oxfmt`), `tsgo` typecheck and the unit tests on Linux (eight evenly balanced shards with no OpenClaw or browser install; shard 7 also runs `pnpm test:older-clients`), the engine end-to-end suite split across six Linux runners, every screenshot test in the Linux image split across sixteen runners ([below](#the-screenshot-tests)), Linux engine packaging on x64 and arm64, and on Windows Server 2025 two parallel jobs: `windows` (Windows unit tests and `pnpm test:desktop-updates`) and `windows-package` (unsigned `pnpm package:win`, silent install, Start menu shortcut check, `pnpm check:packaged` against the installed app, and silent uninstall that must leave nothing behind). On macOS 15, `macos` runs the native helpers' tests and `pnpm test:desktop-updates` in parallel with `macos-package` (unsigned `pnpm package:mac`). On a pull request, [`.github/scripts/ci-plan.ts`](../../.github/scripts/ci-plan.ts) skips jobs that none of the changed files can affect: documentation-only pull requests run `lint` alone (plus `test` when a file read by unit tests changed), changes outside the fixture UI skip `visual-linux`, changes outside the web host and engine skip `e2e-engine`, and non-TypeScript changes skip `typecheck`. [`test/ci-plan.test.ts`](../../test/ci-plan.test.ts) verifies those skip lists against the real import graphs.

The `macos` and `windows` jobs run on every push to `main`. On a pull request, `macos` runs only when the pull request changes a file in `MACOS_PATHS` in [`.github/scripts/ci-plan.ts`](../../.github/scripts/ci-plan.ts), and `windows` runs only when the pull request changes a file in `WINDOWS_PATHS`. [`test/ci-macos-gate.test.ts`](../../test/ci-macos-gate.test.ts) and [`test/ci-windows-gate.test.ts`](../../test/ci-windows-gate.test.ts) check each list against its job's steps, so a step added to either job fails its gate test until its files are listed. A run started by hand runs the `macos` job only when its `macos` input is on, and the Linux screenshot tests unless its `visual` input is off.

On Windows, `packages/engine/test/service-windows.test.ts` normally uses stand-ins for Task Scheduler and registers nothing. It runs the launcher in a temporary folder and tests the stop script against processes it starts. On every platform, F-766 disconnects the only client after the first message of a scripted turn. Only then does it release the agent to finish. The engine locks its SQLite record for the whole run, so the scripted process reads the task through the engine's own connection after the turn commits. The test checks the saved turn and both bot messages before reconnecting, then checks the same task over the socket.

The `windows` job sets `CLAWTRATE_WINDOWS_SERVICE_TESTS=1`. Leave it unset on your computer. These cases run only on disposable GitHub-hosted runners. They register real tasks, change the runner account's `NODE_OPTIONS` during the test and install the built service under its real name.

- When Task Scheduler gives the runner's task an elevated token, the production launcher must exit with 123 before Node starts. The scheduled lifecycle then uses a test launcher without the elevation check. The launcher and stop tests also use that stand-in when the runner's own token is elevated.
- A disposable standard account installs its own task, checks its status and removes it. Between status and removal, the account checks the installed launcher's bytes and runs it directly with a short Node program. The test checks the child's account, elevation, environment and exit. This account has no interactive session, so this case cannot verify startup at login.

The `check` job is the single required status check on `main`. It waits for every planned job and passes when each job succeeded or was skipped because `.github/scripts/ci-plan.ts` said it was not needed. It fails if `changes` failed or if any planned job failed, timed out or was cancelled.

`pnpm test:desktop-updates` runs the desktop update flow on macOS and Windows. It builds a temporary Electron app with a loopback feed, launches it with a fresh profile, and checks the renderer through the real preload and main process. It runs independently of packaging.

## Fixture mode and the visual tests

```bash
pnpm fixture   # builds the interface on fixed sample data and serves it on 127.0.0.1:5341 (CLAWTRATE_FIXTURE_PORT picks another)
pnpm visual    # text-record, legibility and behaviour tests against the fixture mode
```

The fixture mode is the real interface fed a fixed state through the same bridge the hosts use. It needs no engine and makes no request of its own. Pick what it shows from the address: `?scene=` with `main`, `connect`, `connect-error`, `connecting`, `pairing`, `reconnecting`, `reconnecting-unloaded`, `offline`, `offline-long-address`, `catching-up`, `synced`, `sync-pending`, `sync-failed`, `refresh-failed`, `load-failed`, `loading`, `discovery-error`, `discovering`, `empty`, `partial`, `zero-tasks`, `task-states`, `protocol-mismatch`, `pairing-rejected`, `pairing-expired`, `connect-unreachable`, `disconnected` or `offline-unreachable`; `&bot=otto&task=agent:otto:disk-space` to open a task; `&panel=open`; `&theme=dark`; `&pins=clawtrate-main-bot,otto`, `&hidden=marlow` and `&sort=name` for the rail's arrangement; `&gatewaybot=on` shows the gateway's own bot, `main`; `&pictures=none` gives the bot that has a picture one of Clawtrate's own creatures, as the website's screenshots are taken; `&bubbles=neutral`; `&routines=on` shows routines. Add `&access=admin` to edit them. The [routines fixture](../../apps/desktop/src/fixture/routines.ts) lists the states and controls for saves, pauses, runs and deletions. `&search=on` gives every transcript row its message id, so a search result opens in place; [`apps/desktop/src/fixture/search.ts`](../../apps/desktop/src/fixture/search.ts) lists the search palette's conditions. It is a separate build, never part of the desktop app or the web preview.

For Settings → Updates, choose a [fixture update state](../../apps/desktop/src/fixture/updates.ts) with `?updates=offered`, for example. The fixture has two tracks unless `tracks=one`. Choose the running track with `buildTrack=nightly` (Beta), the selected track with `track=nightly`, or a failed selection with `save=failed`. Once a check has run, its Beta source lists what its builds add (F-554); `whatsNew=none` serves no lists. Without an update state, the fixture has no updater.

### The screenshot tests

The screenshot tests check each screen's words, names and states, exactly, against its `.aria.yml` record in `visual/baselines/linux/`, and run the rule checks in [`visual/fixture.ts`](../../visual/fixture.ts), whose `expect` the specs use. No picture is taken or compared: that is the gate, and CI's `visual-linux` job runs every spec that way directly on Ubuntu 24.04 with the pinned DejaVu fonts and [`fonts.conf`](../../visual/linux/fonts.conf), without building or starting Docker. The records are the same on every system, so `pnpm visual` checks them on any computer, with no Docker. A spec whose words differ by system is listed in `SYSTEM_RECORDS` in [`playwright.visual.config.ts`](../../playwright.visual.config.ts) and keeps its records in `visual/baselines/<platform>/`. A pull request's run leaves out each light test whose dark twin exists (`CLAWTRATE_VISUAL_LIGHT=twinless`), since with pictures off it checks the same words; the push run after a merge on `main` and a run by hand run all of them.

```bash
pnpm visual visual/memory.visual.spec.ts -g phone   # one spec, its phone tests only
pnpm visual:update visual/memory.visual.spec.ts     # write or refresh its text records; read them before you commit
CLAWTRATE_VISUAL_PICTURES=capture pnpm visual:linux visual/memory.visual.spec.ts  # its pictures, in test-results/visual/pictures/
```

For pictures of a pull request's screens, label it `pictures`: [`pictures.yml`](../../.github/workflows/pictures.yml) takes them for the spec files it changed and the records it changed, in the Linux image, as the run's `pictures` artifact, kept 7 days. Past 40 spec files, more than one run can finish, it takes only the spec files the pull request changed and those with a new scene, and says so in the run's summary. Run it by hand to name the spec files.

`pnpm visual:linux` runs the visual tests in a pinned Linux image ([`visual/linux/Dockerfile`](../../visual/linux/Dockerfile)), against `visual/baselines/linux/`, the way CI's `visual-linux` job does. It needs Docker. Its arguments go to `playwright test`. It sends the checkout's files to the container, installs Linux dependencies there, and writes results to `test-results/visual/` and new records to `visual/baselines/linux/`. With Colima, the checkout must be under your home folder, which is the only folder Colima shares by default. The first run pulls about 1 GB and builds the image in about a minute. After that, a single test takes about 15 seconds more than its own run time.

The image is Playwright's image for Ubuntu 24.04, by digest, which fixes Chromium, FreeType, HarfBuzz, fontconfig and Noto Color Emoji. The interface's own fonts, Figtree and JetBrains Mono, come from `@fontsource-variable` packages pinned in the lockfile and are served with the fixture, so every platform draws them from the same files. The image adds DejaVu Sans 2.37, checked by SHA-256, for the arrows and key symbols those two fonts lack (→ ↵ ⇧ ⌥ ⌘ ⌃), and [`fonts.conf`](../../visual/linux/fonts.conf) makes it the first fallback.

In CI a failed test runs once more. Each runner's summary on the run's page names every test that passed only on its retry; such a test still needs fixing. Whether the job passes or fails, its `visual-linux-results-<shard>` artifact holds what each failed check saw, `<name>-actual.aria.yml` among it. The required `check` job counts the sixteen runners as one job: it passes when every runner passed, or when the plan skipped them, as it does for a pull request that changes only documentation.

## End-to-end tests on the engine

`pnpm e2e:engine` starts the web preview host on its own engine in a temporary home with the scripted agent and runs the specs under `e2e-engine/`. Traces and screenshots from failed runs go to `test-results/`.

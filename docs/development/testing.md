# Testing

[Contributing](../../CONTRIBUTING.md#checks) lists the commands to run before you hand over work. This page says what each one covers and what CI runs. The iPhone's Simulator checks are in [The iOS app](ios.md), and the engine's own tests in [the engine guide](../engine-v2.md#run-the-tests).

None of these checks require OpenClaw or a real agent program. `test/no-machine-openclaw.test.ts` fails if a test or tool starts reaching a machine-wide OpenClaw install.

## Check your branch

Run `pnpm check:changed` while you work. It compares the branch, with its staged, unstaged and new files, against its merge base with `origin/main`. Pass another base as the first argument. It checks test names, locations, titles and skip rules, then runs `oxlint`, `oxfmt`, the affected type checks and the related unit tests.

- Put unit tests under the root or a package's `test/` folder and end their names in `.test.ts`. Engine and visual browser tests need `.spec.ts` for CI to collect them.
- It follows JavaScript and TypeScript imports, and knows the files that tests read directly. For a helper that runs as a child process, add the tests that start it to [the file list](../../tools/check-changed.ts). A test that walks the source folders to enforce a rule goes in `RULE_TESTS` there, and runs after any change to code other than tests.
- Moving or removing a source file checks every project. Other changes to project or dependency settings run the full suite.
- If no TypeScript project includes an edited package test, the command reports the file and stops.
- It checks edited browser specs for duplicate names and focused cases, but doesn't run them. At the end it names visual and engine specs to run yourself: every one you edited, then up to six in all that past merges changed with the same files. That is a guess, so a spec it leaves out can still fail in CI.

`--plan` shows the commands without running them. An unchanged run reuses the last pass, and `--fresh` runs everything again. CI always runs fresh.

For a first pass on a workspace's `src/` folder, `pnpm check:changed --direct` runs only the tests that import each changed file directly. It leaves out the rule tests and the browser suggestions, and indirect imports can matter, so it never replaces the full command before you hand over.

`pnpm typecheck` reuses compiler data from its last run, which can miss an error that a new file causes in files that didn't change. CI checks every project from nothing. Delete `node_modules/.cache/tsgo` to do the same here.

## Unit tests

Each `pnpm test` run has a temporary folder of its own, `ctu-<pid>-<random>` in the system's temporary folder, which the tests and the programs they start get as `TMPDIR`, `TMP` and `TEMP` ([`test/run-temp.ts`](../../test/run-temp.ts)). The run removes it when it ends, and a run removes the folder a killed run left once it is a day old. On Linux the folder is in memory, in `/dev/shm`, when that has 2 GB free and the machine has 4 GB of free memory, so a slow disk doesn't hold up tests that flush a lot. If such a run is killed, its folder goes at once. A line at the start of the run says where the folder is, with the reason when it is on a disk, and one at the end how much `/dev/shm` held at most. Set `TMPDIR` to keep the folder on a disk. When every test passed, anything left in it fails the run, with each entry's name and the files that name its prefix; jiti's and Node's caches are allowed, and so are the two files a Windows PowerShell leaves that was stopped as it started. A run with a name filter (`-t`) that left a whole file unrun is not judged: that file's hooks never ran, so what it made while it was collected is still there. A test that needs a temporary folder can make it with `tempDir` from [`test/temp-dir.ts`](../../test/temp-dir.ts), which removes it when the test ends, pass or fail, or, for a folder made outside a test, when its file ends.

If a test fails to write a temporary file with `ENOSPC` on Linux, look where the line at the start of the run says its folder is. For a path under `/dev/shm`, start the tests again and watch the free space and free inodes there, in the checkout and in `/tmp`, from a second terminal in the checkout:

```bash
watch -n 1 'df -h /dev/shm . /tmp; df -i /dev/shm . /tmp'
```

Look while the tests run. Each test and the run remove their folders when they end, so afterwards `df` can show plenty of room. The line at the end of the run says how much space `/dev/shm` held at most, but not how many inodes, and it can miss a short peak.

If `/dev/shm` fills up and `/tmp` has room, use `TMPDIR=/tmp pnpm test`. The line at the start of the run then shows a path under `/tmp`.

A session looks for instruction files, such as `CLAUDE.md`, in its bot's folder and each one above, up to its home. So that a test doesn't read your own, [`test/own-folders.ts`](../../test/own-folders.ts) has the `node:fs` calls the app looks with find none above the run's temporary folder, and the test that looked fails with the paths. Give its session `OWN_HOME` from [`test/temp-dir.ts`](../../test/temp-dir.ts), or another home that holds the bot's folder. The guard doesn't see other `node:fs` calls, links that lead out of the temporary folder, or what a program the test starts reads.

A test that can run only on Windows goes in a file named `<what>.windows.test.ts`, with its cases under `describe.runIf(process.platform === "win32")` so they skip on Linux and macOS. The `windows-engine` job runs these files for the engine and `windows` runs the rest. Both jobs require every case in those files to pass, so a case that skips on Windows belongs in another file. [The Windows check](../../test/ci-windows-gate.test.ts) fails when a case that runs only on Windows is in a file that neither job runs.

On a Mac, run `pnpm test apps/mobile/test/swift.test.ts` to check PDF forms, picture budgets, the Duo hinge and notification previews. These checks use the system frameworks without a Simulator. The Mac job and `pnpm check:changed` include them when their sources or fixtures change.

## What CI runs

On a draft, the main CI workflow limits its plan to the applicable format, lint, type and unit checks. Other workflows have their own triggers. Mark the pull request ready or add the `full checks` label to run the complete CI plan for the change.

| Job                                      | What it runs                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `lint`, `typecheck`, `test`              | `pnpm lint`, `pnpm typecheck` and the unit tests on Linux, in up to eight shards.                                                                                                                                                                                                                                                                                                                                                          |
| `older-clients`                          | Released clients against the current engine, and the current client against the newest released engine. The daily run checks every release in the list.                                                                                                                                                                                                                                                                                    |
| `e2e-engine`                             | `pnpm e2e:engine` on six Linux runners.                                                                                                                                                                                                                                                                                                                                                                                                    |
| `visual-linux`                           | [The screenshot tests](#the-screenshot-tests) on sixteen Linux runners.                                                                                                                                                                                                                                                                                                                                                                    |
| `engine-package`                         | Linux engine packaging on x64 and arm64.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `macos`                                  | The native helpers' tests and `pnpm test:desktop-updates` on macOS 15.                                                                                                                                                                                                                                                                                                                                                                     |
| `macos-package`                          | An unsigned `pnpm package:mac`, then `pnpm check:packaged` on an app it builds itself.                                                                                                                                                                                                                                                                                                                                                     |
| `windows`, `windows-engine`              | On Windows Server 2025, the Windows unit tests and `pnpm test:desktop-updates`. The separate `windows-probe` job checks the first window’s probe.                                                                                                                                                                                                                                                                                          |
| `windows-package`                        | An unsigned `pnpm package:win`, a silent install, the Start menu shortcut, `pnpm check:packaged` against the installed app, and a silent uninstall that must leave nothing behind.                                                                                                                                                                                                                                                         |
| `linux-package`, `linux-package-install` | `pnpm package:linux` on x64 with each package read back, then each package on its own architecture: installed and purged in Ubuntu 22.04, Ubuntu 24.04 and Debian 12 containers, and on the runner, where AppArmor restricts user namespaces, installed, started on Xvfb with every page in Chromium's sandbox, given `clawtrate:` links through its menu entry with the app closed and open, and purged, which must leave nothing behind. |
| `linux-launch`                           | On Ubuntu 24.04 x64, `pnpm check:packaged` on an unpacked Linux app it builds itself, on an X server and a session bus of its own.                                                                                                                                                                                                                                                                                                         |

On a pull request the two Mac jobs are called `macos-pr` and `macos-package-pr`. They follow the quick checks and share [six queues](../decisions.md#continuous-integration) with Packaged first run and the proofs. A job can wait in its queue even if another queue is empty.

Packaged first run is a workflow of its own. It skips drafts, and the `full checks` label alone does not start it. Marking the pull request ready starts it, without a new commit, when the change touches one of the paths in [`first-run.yml`](../../.github/workflows/first-run.yml).

[`ci-plan.ts`](../../.github/scripts/ci-plan.ts) picks the jobs and unit tests a change can affect, and [`ci-plan.test.ts`](../../test/ci-plan.test.ts) checks its lists against the real import graphs. Documentation alone runs `lint`, plus the unit tests that read it. A change to one browser spec runs that spec alone. Anything the plan can't place runs every job.

Run `pnpm ci:plan` to preview job selection for a ready pull request, including your staged, unstaged and new files. `--committed` leaves those files out. A base such as `main` takes the place of `origin/main`. Check the current run on GitHub to see which jobs actually started. The last section of the plan covers the workflows with paths of their own, including the iPhone Simulator, the packaged first run, the engine proofs, the engine update, the mark proof and the two engines. `unknown` there means it couldn't read the workflow. GitHub decides which workflows start.

Run `node tools/refresh-browser-times.ts` with `gh` signed in and `unzip` installed to update both suites’ `durations.json` files from the last three complete runs of each suite in passing merge groups. It looks back up to 12 groups and skips suites with retries. New specs use their suite’s median time until measured.

To repeat one browser job, use the spec's path from `pnpm ci:plan`, or set `CLAWTRATE_PLAYWRIGHT_SHARD` to the job's number and the total:

```bash
pnpm e2e:engine e2e-engine/tasks.spec.ts
CLAWTRATE_PLAYWRIGHT_SHARD=2/6 pnpm e2e:engine
CLAWTRATE_PLAYWRIGHT_SHARD=4/16 pnpm visual   # add --list to see the tests without a browser
```

`check` is the one required status check on `main`. It passes when each planned job succeeded or was skipped because the plan said it was not needed. It fails if the plan failed, or if any planned job failed, timed out or was cancelled.

The [merge queue](https://github.com/sidebandstudio/clawtrate/queue/main) runs `check` again on a temporary commit with the latest `main` and the changes ahead of yours. If an entry leaves the queue, check for conflicts and read the failed job on the queue commit before you push a fix.

After a merge, the run on `main` reuses the jobs the queue already passed on that exact commit, and runs the rest, such as the light scenes a pull request left out. Reuse needs the same commit and parent, a successful first attempt and a passing result for every expected job, and proof that the full type check and each selected unit, engine and visual shard ran successfully. Where that evidence is incomplete, the jobs run again ([`queue-checks.ts`](../../.github/scripts/queue-checks.ts)). To repeat every check, rerun all jobs on the push.

The [two-engines workflow](../../.github/workflows/two-engines.yml) joins two engines on one Linux runner, each with its own home and user folder and the scripted agent, over a connection it closes, silences and opens again. It checks a run on the other computer, an approval, a cut connection, a Stop and a file sent from there, with both sides on the checkout and with either on the release pinned in [two-engines.json](../../packages/engine/test/two-engines.json). It runs when the code it covers changes, or by hand with `gh workflow run two-engines.yml`. It doesn't cover a real network, a Mac going to sleep, two operating systems, two clocks or the encrypted connection on a local network. To run it here, follow the first lines of [its test](../../packages/engine/test/two-engines.connected.ts).

`pnpm test:desktop-updates` runs the desktop update flow on macOS and Windows. It builds a temporary Electron app with a loopback feed, launches it with a fresh profile, and checks the renderer through the real preload and main process. It runs independently of packaging.

## The desktop checks on Linux

`pnpm check:packaged` runs on Linux too, on an X server and a session bus of its own. It refuses to start outside `xvfb-run` and `dbus-run-session`, and on your account's own session bus, where the app could reach your keyring. It reads the window with `xprop` and `xwininfo`, from the `x11-utils` package, and `xvfb-run` comes with `xvfb`.

Chromium needs user namespaces for its sandbox, or a `chrome-sandbox` helper that root owns with mode 4755. Where your account may make user namespaces, the check builds its own app in a temporary folder, as on a Mac:

```bash
dbus-run-session -- xvfb-run -a pnpm check:packaged
```

Ubuntu 24.04 lets only programs that AppArmor allows make them, and the check stops at the start, saying the app found no sandbox. Build the app into an empty folder of your own, give its helper to root, and name the app's folder, `linux-arm64-unpacked` on Arm:

```bash
cd apps/desktop && pnpm run build
node packaging/build.ts linux --check <absolute folder>
sudo chown root:root <absolute folder>/linux-unpacked/chrome-sandbox
sudo chmod 4755 <absolute folder>/linux-unpacked/chrome-sandbox
cd ../.. && CLAWTRATE_PACKAGED_APP=<absolute folder>/linux-unpacked dbus-run-session -- xvfb-run -a pnpm check:packaged
```

Never turn the sandbox off with `--no-sandbox`. CI's `linux-launch` job lets programs make user namespaces on its runner, which is discarded afterwards; don't change that setting on your own computer for a check.

On Linux the check covers the window's title and class as the X server has them, the page and its engine, a bot, a PDF, the menu shortcuts, a second launch and a chat link given to it, each renderer's sandbox as `/proc` shows it, the fuses, a quit by SIGTERM that leaves no process, and spelling that asks for no dictionary. The link test runs only against an app installed in `/opt/Clawtrate`. Only a real desktop shows the rest: bringing the window forward from another app, input methods, a keyring's prompts, removing a notification, the idle time and Wayland.

## Fixture mode and the visual tests

```bash
pnpm fixture   # builds the interface on fixed sample data and serves it on 127.0.0.1:5341 (CLAWTRATE_FIXTURE_PORT picks another)
pnpm visual    # text-record, legibility and behaviour tests against the fixture mode
```

Outside CI `pnpm visual` serves the fixture on a port of the checkout's own ([tools/fixture-port.ts](../../tools/fixture-port.ts)), so several checkouts can run it at once. `CLAWTRATE_FIXTURE_PORT` picks another.

For a website edit, run `CLAWTRATE_VISUAL_SITE_ONLY=true pnpm visual`. These checks open the pages on disk without building the desktop fixture. CI uses one visual runner when only the website affects the browser checks. A change to the desktop fixture or shared UI keeps the full run.

The fixture mode is the real interface fed a fixed state through the same bridge the hosts use. It needs no engine and makes no request of its own. Pick what it shows from the address: `?scene=` with a name from `SCENES` in [`bridge-fixture.ts`](../../apps/desktop/src/fixture/bridge-fixture.ts), such as `main`, `empty` or `offline`; `&bot=otto&task=agent:otto:disk-space` to open a task; `&panel=open`; `&theme=dark`; `&pins=clawtrate-main-bot,otto`, `&hidden=marlow` and `&sort=name` for the rail's arrangement; `&gatewaybot=on` shows the bot `main`, which is out of view otherwise; `&pictures=none` gives the bot that has a picture one of Clawtrate's own creatures, as the website's screenshots are taken; `&bubbles=neutral`; `&routines=on` shows routines. Add `&access=admin` to edit them. The [routines fixture](../../apps/desktop/src/fixture/routines.ts) lists the states and controls for saves, pauses, runs and deletions. `&search=on` gives every transcript row its message id, so a search result opens in place; [`apps/desktop/src/fixture/search.ts`](../../apps/desktop/src/fixture/search.ts) lists the search palette's conditions. It is a separate build, never part of the desktop app or the web preview.

`&mac=run` plays a bot's whole use of the Mac in the open chat on a made-up screen, `&mac=turn` also turns its picture round on the way, and `&motion=reduce` keeps either still. [`mac-view.ts`](../../apps/desktop/src/fixture/mac-view.ts) lists the single moments.

For Settings → Updates, choose a [fixture update state](../../apps/desktop/src/fixture/updates.ts) with `?updates=offered`, for example. The fixture has two tracks unless `tracks=one`. Choose the running track with `buildTrack=nightly` (Beta), the selected track with `track=nightly`, or a failed selection with `save=failed`. `place=hidden` shows a Mac copy that runs from macOS's hidden place, and `place=finder` one that only the person can move, and `place=arrived` one the person moved while it was open. With a Windows offer, use `place=all-users` for the installer link or `place=registration-failed` for Try again. Use `download=registration-failed` to make the check fail after a press of Download in the panel. Once a check has run, its Beta source lists what its builds add (F-554); `whatsNew=none` serves no lists. Without an update state, the fixture has no updater.

### The screenshot tests

The screenshot tests check each screen's words, names and states, exactly, against its `.aria.yml` record in `visual/baselines/linux/`, and run the rule checks in [`visual/fixture.ts`](../../visual/fixture.ts), whose `expect` the specs use. No picture is taken or compared: that is the gate, and CI's `visual-linux` job runs every spec that way directly on Ubuntu 24.04 with the pinned DejaVu fonts and [`fonts.conf`](../../visual/linux/fonts.conf), without building or starting Docker. The records are the same on every system, so `pnpm visual` checks them on any computer, with no Docker. A spec whose words differ by system is listed in `SYSTEM_RECORDS` in [`playwright.visual.config.ts`](../../playwright.visual.config.ts) and keeps its records in `visual/baselines/<platform>/`. Pull requests and merge groups normally skip light scenes that have a dark twin (`CLAWTRATE_VISUAL_LIGHT=twinless`). Changing just one record of a pair runs both themes so a stale record fails before merge. A missing diff, a manual run or a rerun on `main` checks both themes. Use `CLAWTRATE_VISUAL_LIGHT=twins pnpm visual` to repeat the light scenes left for `main`. `pnpm ci:plan` shows which mode the branch uses.

```bash
pnpm visual visual/memory.visual.spec.ts -g phone   # one spec, its phone tests only
pnpm visual:update visual/memory.visual.spec.ts     # write or refresh its text records; read them before you commit
CLAWTRATE_VISUAL_PICTURES=capture pnpm visual:linux visual/memory.visual.spec.ts  # its pictures, in test-results/visual/pictures/
```

For pictures of a pull request's screens, label it `pictures`: [`pictures.yml`](../../.github/workflows/pictures.yml) takes them for the spec files it changed and the records it changed, in the Linux image, as the run's `pictures` artifact, kept 7 days. Past 40 spec files, more than one run can finish, it takes only the spec files the pull request changed and those with a new scene, and says so in the run's summary. Run it by hand to name the spec files.

If a text record is missing or differs, Pictures saves the text it saw beside the PNG as `<name>-actual.aria.yml`. The job still fails and takes later pictures in the same case. Review the text before updating a record. The required visual check still stops the case at the mismatch.

`pnpm visual:linux` runs the visual tests in a pinned Linux image ([`visual/linux/Dockerfile`](../../visual/linux/Dockerfile)), against `visual/baselines/linux/`, the way CI's `visual-linux` job does. It needs Docker. Its arguments go to `playwright test`. It sends the checkout's files to the container, installs Linux dependencies there, and writes results to `test-results/visual/` and new records to `visual/baselines/linux/`. With Colima, the checkout must be under your home folder, which is the only folder Colima shares by default. The first run pulls about 1 GB and builds the image in about a minute. After that, a single test takes about 15 seconds more than its own run time.

The image is Playwright's image for Ubuntu 24.04, by digest, which fixes Chromium, FreeType, HarfBuzz, fontconfig and Noto Color Emoji. The interface's own fonts, Figtree and JetBrains Mono, come from `@fontsource-variable` packages pinned in the lockfile and are served with the fixture, so every platform draws them from the same files. The image adds DejaVu Sans 2.37, checked by SHA-256, for the arrows and key symbols those two fonts lack (→ ↵ ⇧ ⌥ ⌘ ⌃), and [`fonts.conf`](../../visual/linux/fonts.conf) makes it the first fallback.

In CI a failed test runs once more. Each runner's summary on the run's page names every test that passed only on its retry; such a test still needs fixing. Whether the job passes or fails, its `visual-linux-results-<shard>` artifact holds what each failed check saw, `<name>-actual.aria.yml` among it. The required `check` job counts all selected runners as one job: it passes when every runner passed, or when the plan skipped them, as it does for a pull request that changes only documentation.

### The docs page's pictures

The pictures of the app on [the docs page](../../site/docs/index.html) are scenes of the screenshot tests. The [Mac download page](../../site/download/mac/index.html) shows the first of them too. Retake one when its screen changes.

| Picture                                             | Scene                                         | Kept as                                      |
| --------------------------------------------------- | --------------------------------------------- | -------------------------------------------- |
| `site/shots/engine-launch-{dark,light}.webp`        | `bring-bots-over-first-run-{dark,light}-1440` | The welcome dialog, at twice its size        |
| `site/shots/engine-choose-{dark,light}.webp`        | `bring-bots-over-choose-{dark,light}-1440`    | The import dialog, at twice its size         |
| `site/docs/shots/computer-native-{dark,light}.webp` | `mac-view-dark-1440`                          | The whole window, 1440 by 900, in both files |

The full-screen view of a computer is dark in both themes, so its two files are the same picture.

```bash
CLAWTRATE_VISUAL_PICTURES=capture pnpm visual:linux visual/bring-bots-over.visual.spec.ts visual/mac-computer.visual.spec.ts
```

The scenes land in `test-results/visual/pictures/`, at their own size. For twice the size, set `deviceScaleFactor: 2` in `contextFor` and `scale: "device"` in `shoot`, both in [`visual/fixture.ts`](../../visual/fixture.ts), for that run only, and don't commit them. Crop to the dialog, save as WebP under the same name, and correct its `width`, `height` and `alt` wherever a page shows it.

## End-to-end tests on the engine

`pnpm e2e:engine` builds the web preview once and runs the specs under `e2e-engine/` with up to three local workers. Each worker starts with its own host, temporary engine home and scripted agent. A run with a spec path, a shard or CI uses one worker by default. Use `pnpm e2e:engine --workers=1` to run the whole suite in order. Failed runs save traces and screenshots in `test-results/`.

# The iOS app

`apps/mobile` is the iOS app (Expo SDK 58, React Native 0.88). It runs the same `packages/core` as the desktop app. Building and checking it needs a Mac with:

- Xcode 27 or later and an iOS Simulator runtime with an iPhone 17, 16, 17 Pro or 18 Pro. Neither `xcode-select` nor sudo is needed: the scripts use `DEVELOPER_DIR` when it is set, otherwise the Xcode `xcode-select` points at, otherwise the newest Xcode in `/Applications`. Xcode 26 does not compile Expo SDK 58.
- CocoaPods (1.17 was used).
- For the checks: a Java runtime, 17 or later, and Maestro. They were run with Temurin JRE 21.0.13 and Maestro 2.12.1, unpacked without sudo into `~/.local/share/temurin-jre-21.0.13` and `~/.local/share/maestro-2.12.1`, where the check finds them; elsewhere, set `JAVA_HOME` and `MAESTRO` (the `maestro` executable). Maestro 2.12.1 checks its servers for a newer version and can send an error report even with its analytics off, so the run keeps it on this machine: it sets `MAESTRO_CLI_NO_ANALYTICS=1`, `MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true` and `MAESTRO_DISABLE_UPDATE_CHECK=true`, and points `MAESTRO_API_URL` at a loopback port nothing listens on. To run Maestro by hand (`maestro hierarchy`, a flow under `apps/mobile/build/maestro`), set the same four first, for example `MAESTRO_API_URL=http://127.0.0.1:9`. The run also gives Maestro's runner ten minutes to start on the device (`MAESTRO_DRIVER_STARTUP_TIMEOUT`), which it can need on a loaded machine.
- The OpenClaw CLI, as for the desktop's end-to-end tests.

No Expo account, Apple account, team or signing identity is used.

```bash
pnpm mobile:build   # expo prebuild, pod install and a Release build for the Simulator, into apps/mobile/build
pnpm mobile:check   # the Simulator checks
CLAWTRATE_IOS_SHOTS=/some/folder pnpm mobile:check   # and a screenshot of each screen in light and dark
```

`apps/mobile/ios` is written by `expo prebuild` from `app.json` and is not committed. The build bundles the JavaScript into the app, so no Metro server runs. `pnpm mobile:check` creates a Simulator device of its own ("Clawtrate checks <run>"), boots it without opening the Simulator window, and installs the build. The checks and the device run in UTC and `en_US`, whatever your shell's `TZ`, `LANG` or `LC_ALL` say, so the times a check expects are the ones the app shows; the run stops before the install if the device doesn't take them. It then starts and seeds its own development gateway instance (`ios-<run>`), without the stand-in coding agent (`--no-coding-agent`, [dev-gateway.md](dev-gateway.md)), and drives the app through Maestro. It works over SSH with nobody at the screen. When it ends, also on failure or Ctrl-C, it stops the driver, shuts down and deletes its device and resets its instance, and says so if any of that fails. A subsequent run can clean a recorded device and instance. It records a unique device name before creation and adds the Simulator's identifier as soon as it has one. It uses the run id to identify its gateway instance. A run takes about 45 minutes on a busy machine: the gateway's seeding, a pairing request left to expire, and a ten-minute pause a timestamp check needs. CI splits the regular phone checks into six jobs, each with the checks `apps/mobile/simulator/jobs.ts` lists for it; the last job also runs any check no list names. A separate iPhone Duo job runs the F-622 checks on iOS 27.1. A run without the pairing check pairs first, as that check does. To run one job's checks here: `pnpm mobile:check --testNamePattern="$(node apps/mobile/simulator/jobs.ts 2)"`. `pnpm lint`, `pnpm typecheck` and `pnpm test` cover the app's code and its unit tests on any platform.

To run CI's iPhone checks on another OpenClaw version, start the workflow by hand on your branch: `gh workflow run ios.yml --ref <branch> -f openclaw=<version>`. [Simulator CI](../decisions.md#the-ios-app) says which version each kind of run uses, and [Which OpenClaw it runs](dev-gateway.md#which-openclaw-it-runs) lists the versions the development gateway runs. Each job's first check carries a notice such as "These checks ran on OpenClaw 2026.11.10: the gateway's hello and openclaw --version both say so". It is read from the gateway's own hello to a client of the check's own, which is unpaired afterwards ([`openclaw-version.ts`](../../apps/mobile/simulator/openclaw-version.ts)). When the two versions differ, or the gateway's can't be read, the notice is a warning, and no check fails because of it. `VERSION_SENSITIVE` in [`jobs.ts`](../../apps/mobile/simulator/jobs.ts) lists the checks that behave differently on another version: the start of each check's title as the job lists name it, the versions, and why. A parity row with no Simulator check yet is listed by its id. A check that isn't listed should pass the same on every version the development gateway runs.

To get a change's screenshots from CI, start the workflow by hand with `-f shots=true`: each Simulator job saves its checks' pictures, as `CLAWTRATE_IOS_SHOTS` does here, and uploads them as `ios-shots-<job>`, kept 3 days, also when a check fails. `-f check="F-519:"` runs only the check whose title starts with that, in one job, after the check it starts from if `FOLLOWS` in `jobs.ts` names one; a start that begins no title, or several, fails before anything is built. Add `-f duo=true` to run that check on the iPhone Duo, folded; a check whose title starts with F-622 always runs there.

The T3 Code sign-in check serves the stand-in over HTTPS on the runner's network address. The check runner passes `--ios-t3-proof-ca` to trust its throwaway certificate and `--ios-t3-proof-origin` to let the development gateway reach that fixture through its proxy. It installs the same CA on the owned Simulator. The check verifies that the phone's RPC completes the sign-in and that zero requests reach the gateway's HTTP callback.

The checks run on an iPhone 17 unless `CLAWTRATE_IOS_DEVICE_TYPE` (a device type's name or identifier) and `CLAWTRATE_IOS_RUNTIME` (a runtime identifier) choose another device. iPhone Duo needs Xcode 27.1 and its iOS 27.1 runtime, the first that has it. On an iPhone Duo, the checks written for it are registered too; on any other device they are not. Filter to them and the two checks that connect and pair:

```bash
DEVELOPER_DIR=/Applications/Xcode-27.1.0.app/Contents/Developer \
  CLAWTRATE_IOS_DEVICE_TYPE="iPhone Duo" \
  pnpm mobile:check -t "F-001 F-009|F-002 F-003|on iPhone Duo"
```

The iPhone Duo Simulator starts folded. The hosted check runs on the outer display. For a local run on the inner display, set `CLAWTRATE_IOS_FOLDCTL` to the absolute path of a locally built foldctl and select the iPhone Duo. The checks wait for the requested display and orientation before driving the app. With foldctl set, `node apps/mobile/simulator/jobs.ts duo` also selects the checks for hiding the list and switching to another bot's task.

Set `CLAWTRATE_IOS_SIM_USE` to the absolute path of [sim-use](https://github.com/lycorp-jp/sim-use) v0.16.1 or later to drive the chat menu on the inner display and scroll to the computer sign-in fields at AX5.

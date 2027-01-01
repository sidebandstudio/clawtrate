# The iOS app

`apps/mobile` is the iOS app (Expo SDK 58, React Native 0.88). It runs the same `packages/core` as the desktop app. Building and checking it needs a Mac with:

- Xcode 27 or later and an iOS Simulator runtime with an iPhone 17, 16, 17 Pro or 18 Pro. Neither `xcode-select` nor sudo is needed: the scripts use `DEVELOPER_DIR` when it is set, otherwise the Xcode `xcode-select` points at, otherwise the newest Xcode in `/Applications`. Xcode 26 does not compile Expo SDK 58.
- CocoaPods (1.17 was used).
- For the checks: a Java runtime, 17 or later, and Maestro. They were run with Temurin JRE 21.0.13 and Maestro 2.12.1, unpacked without sudo into `~/.local/share/temurin-jre-21.0.13` and `~/.local/share/maestro-2.12.1`, where the check finds them; elsewhere, set `JAVA_HOME` and `MAESTRO` (the `maestro` executable). Maestro 2.12.1 checks its servers for a newer version and can send an error report even with its analytics off, so the run keeps it on this machine: it sets `MAESTRO_CLI_NO_ANALYTICS=1`, `MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true` and `MAESTRO_DISABLE_UPDATE_CHECK=true`, and points `MAESTRO_API_URL` at a loopback port nothing listens on. To run Maestro by hand (`maestro hierarchy`, a flow under `apps/mobile/build/maestro`), set the same four first, for example `MAESTRO_API_URL=http://127.0.0.1:9`. The run also gives Maestro's runner ten minutes to start on the device (`MAESTRO_DRIVER_STARTUP_TIMEOUT`), which it can need on a loaded machine.

No Expo account, Apple account, team or signing identity is used.

```bash
pnpm mobile:build   # expo prebuild, pod install and a Release build for the Simulator, into apps/mobile/build
pnpm mobile:check   # the Simulator checks
CLAWTRATE_IOS_SHOTS=/some/folder pnpm mobile:check   # and a screenshot of each screen in light and dark
```

For changes that need the Simulator, mark the pull request ready or add the `full checks` label to a draft. Later pushes to the labeled draft also run the checks.

On a pull request, editing TypeScript files under `apps/mobile/test/` or the engine packages' `test/` folders alone skips the Simulator. The same goes for the phone's `tsconfig.node.json` and `tsconfig.render.json`. CI still checks types and runs unit tests. The Simulator has its own checks and fixtures in `apps/mobile/simulator/`. Editing those still starts it.

The Simulator starts the engine from source. Changes confined to its Mac driver, standalone build scripts, bundled notices or released-client tests run their own checks without building an iPhone app. A change to the engine code the Simulator uses still starts it.

## Live on a Simulator

```bash
pnpm mobile:dev --device "iPhone 17"   # a Simulator device's name, or its UDID
```

[`scripts/dev.ts`](../../apps/mobile/scripts/dev.ts) runs the app on that one device with its JavaScript served by Metro, so a change shows in seconds through Fast Refresh. It starts the checks' engine (`serveEngine`) on a scripted agent, in a temporary home, on loopback only, and makes the sample bots Fern, Basil, Juniper and Rowan. It makes a Debug build with the same prebuild and pod steps as `pnpm mobile:build`, and skips it when no native input changed since the last one: `app.json`, the config plugins, `modules/`, the icon, the app's `package.json`, `pnpm-lock.yaml`, the Xcode and `EXPO_PUBLIC_CLAWTRATE_BRIEFS`. It boots the device if it isn't booted, without opening the Simulator window, installs the build, starts Metro on port 8081 (or a free port, which it names, when 8081 is taken), and launches the app on the engine as its owner, as the checks do, so it opens on Home. Ctrl-C stops Metro and the engine and removes the engine's home. The app is on the engine only for that launch: opened again by hand, it asks to pair. Run the command again instead. It touches no other Simulator device, and a name more than one device has is refused: pass the UDID.

## How the build works

On a hosted runner, `pod install` retries an interrupted React Native or Hermes archive download up to twice. A stalled transfer stops after 30 seconds below 4 KiB/s. If the download still fails, the build stops before the Simulator checks.

`apps/mobile/ios` is written by `expo prebuild` from `app.json` and is not committed. The build bundles the JavaScript into the app, so no Metro server runs. `pnpm mobile:check` creates a Simulator device of its own ("Clawtrate checks <run>"), boots it without opening the Simulator window, and installs the build. The checks and the device run in UTC and `en_US`, whatever your shell's `TZ`, `LANG` or `LC_ALL` say, so the times a check expects are the ones the app shows; the run stops before the install if the device doesn't take them.

The runner starts a temporary [scripted engine](../../apps/mobile/simulator/engine-fixture.ts) and passes your filters straight to Vitest. It drives the app through Maestro, including over SSH. To see how long each Maestro flow takes as it finishes, run `pnpm mobile:check --reporter=verbose`. After success, failure or Ctrl-C it stops the driver, closes the engine and deletes its device. A later run can recover an interrupted one. The runner records a unique device name before creation and adds the Simulator identifier once it has one. Cleanup checks both.

Nightly and full manual runs split the phone checks across fifteen jobs. [`ENGINE_JOBS`](../../apps/mobile/simulator/jobs.ts) lists the checks for each. The last job also runs any new checks that have no entry yet. A pull request runs only `PR_CHECKS` from the same file, in one job. Two iPhone Duo jobs share `DUO_CHECKS` on iOS 27.1, each with its part of `DUO_JOBS`. A pull request's job ends at its first failure. The others go on and report the rest, until a third failure. To run one engine job's checks here: `pnpm mobile:check --testNamePattern="$(node apps/mobile/simulator/jobs.ts engine-2)"`. `pnpm lint`, `pnpm typecheck` and `pnpm test` cover the app's code and its unit tests on any platform.

To get a change's screenshots from CI, start the workflow by hand with `-f shots=true`: each Simulator job saves its checks' pictures, as `CLAWTRATE_IOS_SHOTS` does here, and uploads them as `ios-shots-<job>`, kept 3 days, also when a check fails.

Use `-f check="on the engine: F-648:"` to run one check. Join title prefixes with `+` to share one build and Simulator. For example, `-f check="on the engine: F-235: + on the engine: F-648:"` runs both checks in suite order. Each prefix must match exactly one check on that device. A repeated check or an ambiguous or missing prefix fails before the build. Add `-f duo=true` for the folded iPhone Duo. Run F-724 alone because it uses a different build.

`EXPO_PUBLIC_CLAWTRATE_BRIEFS=1` makes a build whose notifications can show a bot's own words. [`config/with-briefs.mjs`](../../apps/mobile/config/with-briefs.mjs) adds the Notification Service Extension `ClawtrateNotifications` (`dev.clawtrate.mobile.notifications`) and the keychain group `$(AppIdentifierPrefix)dev.clawtrate.mobile.briefs`, which the app and the extension share, and the app offers "Show what bots say" in Settings. A build for a device needs the extension signed first: a provisioning profile for its bundle id, and the keychain group in both targets' entitlements. Without the setting, the build has none of it. CI's iOS workflow sets it only for a run started by hand with `-f check="on the engine: F-724"`.

The checks run on an iPhone 17 unless `CLAWTRATE_IOS_DEVICE_TYPE` (a device type's name or identifier) and `CLAWTRATE_IOS_RUNTIME` (a runtime identifier) choose another device. iPhone Duo needs Xcode 27.1 and its iOS 27.1 runtime, the first that has it. On an iPhone Duo, the checks written for it are registered too; on any other device they are not. To run the checks of CI's Duo jobs here, select the Duo and its checks (`duo-1` or `duo-2` for one job's):

```bash
DEVELOPER_DIR=/Applications/Xcode-27.1.0.app/Contents/Developer \
  CLAWTRATE_IOS_DEVICE_TYPE="iPhone Duo" \
  pnpm mobile:check --testNamePattern="$(node apps/mobile/simulator/jobs.ts duo)"
```

That is the set `DUO_CHECKS` names, not every check the Duo registers. One more check is registered only on the Duo and is in no set: "on the engine: on iPhone Duo folded, the outer display keeps the phone's layout". It runs only when named, here with its title as the pattern, or in CI with `-f check=` and `-f duo=true`.

The iPhone Duo Simulator starts folded. The hosted check runs on the outer display. For a local run on the inner display, set `CLAWTRATE_IOS_FOLDCTL` to the absolute path of a locally built foldctl and select the iPhone Duo. The checks wait for the requested display and orientation before driving the app. Setting foldctl selects no other checks: `node apps/mobile/simulator/jobs.ts duo` selects the same set, and the checks that can unfold also drive the inner display.

The checks that unfold also need `CLAWTRATE_IOS_SIM_USE`, the absolute path of [sim-use](https://github.com/lycorp-jp/sim-use) v0.16.1 or later. Open, Maestro reads the inner display at an offset in the outer display's coordinates, so its taps miss and controls near the top read as hidden. Those checks read, tap and scroll the inner display through sim-use (`apps/mobile/simulator/duo-posture.ts`), by test id or label. sim-use also scrolls to the computer sign-in fields at AX5.

## A TestFlight build

A maintainer can make a build of `main` for the team's own testers: Actions → [TestFlight build](../../.github/workflows/testflight.yml) → Run workflow, or `gh workflow run testflight.yml`. Its version is the newest desktop beta's, and its build number rises with every run. The build is marked for internal testing only, so it can't be given to the public beta or the App Store. It has the notification extension above, so its notifications can show a bot's own words, and the widgets.

The archive is signed with the team's distribution certificate and one App Store profile for each of the app, its notification extension and its widgets, then uploaded with an App Store Connect team key. The key needs no Admin access. An admin of the Apple team adds these secrets to the repository's `testflight` environment, which only `main` can use:

- `ASC_KEY_P8`: the text of the key's `.p8` file
- `ASC_KEY_ID`: the key's ID
- `ASC_ISSUER_ID`: the issuer ID shown above the keys in App Store Connect
- `DIST_CERT_P12`: the certificate with its private key, exported as a `.p12` file, in base64
- `DIST_CERT_PASSWORD`: the password of that file
- `APP_PROFILE`: the App Store profile of `dev.clawtrate.mobile`, in base64
- `NOTIFICATIONS_PROFILE`: the App Store profile of `dev.clawtrate.mobile.notifications`, in base64
- `WIDGETS_PROFILE`: the App Store profile of `dev.clawtrate.mobile.widgets`, in base64. That app ID needs Push Notifications.

The certificate and the profiles last a year. A new certificate needs new profiles too. `base64 -i <file> | gh secret set <NAME> --env testflight` adds a file without showing it.

One job builds the app and holds no secret. A second one signs and uploads it, and runs no code from the repository or its packages.

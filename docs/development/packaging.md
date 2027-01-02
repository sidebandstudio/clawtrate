# Packaging the desktop app

```bash
pnpm package:mac      # on macOS: Clawtrate.app, a .dmg and a .zip for Apple silicon and Intel
pnpm package:win      # on Windows: an NSIS installer for x64
pnpm package:linux    # on Linux: a Debian package for x64 and one for arm64
pnpm check:packaged   # builds and launches a disposable macOS or Linux app, or launches the packaged Windows app
```

The output goes to `apps/desktop/dist`, which git ignores. Each command packages only on its own operating system. The icons come from `assets/brand/logo.png` through `pnpm brand:icons`; packaging refuses icons older than the logo. The owner publishes releases separately. Enabled macOS notarization submits the build to Apple.

Mac builds ship with [Google sign-in](../engine-v2.md#google-sign-in) off by default. To enable it, supply `CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID`, `CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET` and `CLAWTRATE_RELEASE_GOOGLE_GROUPS` to the Mac app and standalone Mac engine packaging commands. The first is a public desktop client id. The second is the value Google gives with it and calls a client secret. It is in every copy of the app, as [Google describes](https://developers.google.com/identity/protocols/oauth2#installed), and [protects nothing by itself](../engine-v2.md#google-sign-in). The third is a comma-separated list of permitted groups, `calendar` or `mail` or both. Packaging embeds these settings in the native module before signing. The engine ignores runtime environment variables. No id leaves sign-in off. Packaging refuses an id without its client secret, the other way round, or both without a recognized group, and names the variable to set. It never prints a value. The compiler reads the settings from its standard input, and what it writes on the way stays in a private folder beside the module, which is removed however the build ends, unless it is killed outright ([If a run is killed](releases.md#if-a-run-is-killed)). Each packaging command takes the settings out of its own environment before it starts any tool, and compiles them itself. Two steps run as programs of their own and are handed them in their environment, and each takes them out first too: a release's app build (`packaging/candidate-build.ts`) and the Mac app's packaging (`packaging/build.ts mac`), which a release's app build and `pnpm check:packaged` start directly with Node.js. No other tool packaging starts gets them, and they are never in a tool's arguments. The `pnpm` and the shell you start a packaging command from have what you gave them. `CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID`, `CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET` and `CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS` add the same three for people who test Google before it is offered. An engine uses them only when [its home asks for it](../engine-v2.md#google-sign-in). `pnpm release:beta` given those groups alone reads the early id and client secret from the vault and hands them only to the two steps that compile the module ([An early Google client](releases.md#an-early-google-client)). The other packaging commands never read the vault for them.

The Mac app carries the computer driver and a universal `ClawtrateLink.node` module in `Contents/Helpers`. Packaging verifies the module and loads it without starting a connection. A signed release loads it at startup and waits for its engine to ask for the Mac. An unsigned build leaves it unloaded.

On a Mac, `pnpm engine:package` builds a bare `lib/ClawtrateLink` beside Node for each Mac target. A missing or changed executable stops the build. An unsigned build on another operating system keeps the command-line package for Mac targets and needs no Apple tools. Linux packages keep their existing files. Only a build signed for the release team turns the connection on, since each end checks the other’s signature.

On macOS, `pnpm check:packaged` builds its own ad hoc signed app for the current architecture in a temporary folder, so `pnpm package:mac` is not needed first. Each build gets a fresh bundle identifier ending in `.check.<16 hex digits>`, so the preferences macOS keeps by bundle identifier are never those of a Clawtrate you use. The check refuses any other identifier before it touches preferences or starts the app, including a bundle `CLAWTRATE_PACKAGED_APP` names, so it refuses the app in `apps/desktop/dist`. It launches the app with a temporary home and data folder (`--user-data-dir`) on its own engine. It checks the window, its title, that the engine runs in its own utility process, that the binary's fuses are the ones packaging sets, that its renderer runs in the operating system's sandbox, that the page has no Node and stays on its own content, creates a bot and task, checks PDF rendering and menu shortcuts, checks spelling fetches no dictionary, and quits the app. When asked, it also checks Keychain storage on the engine (`e2e-packaged/engine-first-launch-keychain.spec.ts`): run `CLAWTRATE_CHECK_KEYCHAIN=1 CLAWTRATE_CHECK_KEYCHAIN_PATH=<keychain> pnpm check:packaged -g "opens its window from the packaged app|Keychain"` as a macOS test account (or in a virtual machine) whose default login keychain is that disposable one, from its desktop session. CI's `keychain` job (`.github/workflows/ci.yml`, run by hand with `gh workflow run ci.yml --ref <branch> -f keychain=true`, which skips the other end-to-end and packaging jobs) does this on a discarded macOS runner with a keychain it makes for the run. Apple's Python, which the command line tools install, must be present: the check uses it to ask the kernel whether the renderer is sandboxed.

## On Windows

Building the installer needs Node.js 26, pnpm 11 and git on x64 Windows, and no administrator rights. Clone with LF line endings, because `oxfmt` checks for them and Git for Windows converts to CRLF by default:

```bash
git clone -c core.autocrlf=false <repository URL>
pnpm install
pnpm package:win
```

`pnpm package:win` writes `apps/desktop/dist/Clawtrate-<version>-win-x64.exe`, the installer, and `apps/desktop/dist/win-unpacked`, the app it installs, which runs as it is. electron-builder downloads Electron into `%LOCALAPPDATA%\electron\Cache` and its NSIS and 7-Zip tools into `%LOCALAPPDATA%\electron-builder\Cache` (or `ELECTRON_BUILDER_CACHE`), about 175 MB together.

The release-candidate plan checks for Windows PE executable structure. Before upload, the Windows build job reads the PE header of `apps/desktop/dist/win-unpacked/Clawtrate.exe` and requires AMD64. The plan can carry that observation from the build record.

`pnpm check:packaged` then starts `win-unpacked\Clawtrate.exe` with a temporary profile, roaming and local AppData folders, and a temporary data folder; with `CLAWTRATE_PACKAGED_APP` set to the folder the installer installed into, it starts that app instead, as CI does. Run it from a terminal in your own desktop session, since it opens the app's window. It also moves the pointer, clicks and presses Enter for a few seconds, so leave the mouse and keyboard alone while it runs. Playwright needs no browser download for it. On Windows it checks that the window is titled Clawtrate, that Windows' caption buttons sit over the end of the title row, which leaves room for them and gives them its colour, the page comes from the app's archive and connects to its own engine, the page has no Node and stays on its own content, the bridge and the content security policy, that the executable's fuses are the ones packaging sets, that the renderers run at untrusted integrity (the sandbox), that a count sent through `setBadge` puts an overlay on its taskbar button and zero clears it, that a second launch hands over to the running app, that a copy started from a hidden PowerShell console keeps running with its engine after that console closes and its engine's Codex opens no console window, that a launch logging to standard error stays in its console and one whose copy can't start carries on there, and that the app closes when asked and leaves nothing running. The first run can spend half a minute in the sandbox test while PowerShell compiles the small helper that reads the processes' integrity levels.

## On Linux

`pnpm package:linux` builds on an x64 Linux computer and writes two Debian packages to `apps/desktop/dist`: `clawtrate_<version>_amd64.deb` and `clawtrate_<version>_arm64.deb`, with `linux-unpacked` and `linux-arm64-unpacked` beside them. electron-builder's `fpm` runs only on x64, so both packages are built there. Set `CLAWTRATE_PACKAGE_OUTPUT` to an absolute folder to write them elsewhere. The packages are not signed.

`node packaging/build.ts linux --check <absolute folder>`, run in `apps/desktop` on Linux after `pnpm run build`, builds no package: it writes the unpacked app for this computer's architecture to `linux-unpacked` in that folder, or `linux-arm64-unpacked` on Arm, with the program `clawtrate`. The launch check runs on it. `pnpm check:packaged` makes one itself in a temporary folder unless `CLAWTRATE_PACKAGED_APP` names one, such as an installed `/opt/Clawtrate`. [Testing](testing.md#the-desktop-checks-on-linux) says how to run it, and how to give the app a sandbox where Ubuntu restricts user namespaces.

Each package installs the app in `/opt/Clawtrate`, a `/usr/bin/clawtrate` link, the menu entry `clawtrate.desktop` and its icons. The menu entry runs `/opt/Clawtrate/clawtrate -- %u` and opens `clawtrate:` links. On Ubuntu 24.04 and later the package also installs an AppArmor profile that lets the app make the user namespaces Chromium's sandbox needs. [Packaging on Linux](../decisions.md#packaging-on-linux) says why.

The build reads each package back with [`packaging/deb-check.ts`](../../apps/desktop/packaging/deb-check.ts), without dpkg, and fails on any problem: the control fields, the scripts dpkg runs, every path it installs, the menu entry, the processor of each program and library, the app's fuses and its `desktopName`, and any file that turns Chromium's sandbox off. Run it on a package yourself with `node apps/desktop/packaging/deb-check.ts <file.deb>`.

The scripts in [`packaging/linux`](../../apps/desktop/packaging/linux) check an installed package as CI's `linux-package-install` job does. To try a package without installing it on your own computer, run it in a throwaway container:

```bash
docker run --rm --cap-add SYS_ADMIN -v "$PWD/apps/desktop/dist:/debs:ro" \
  -v "$PWD/apps/desktop/packaging/linux:/checks:ro" ubuntu:24.04 \
  /checks/container-check.sh /debs/clawtrate_<version>_amd64.deb --start
```

It installs the package with `apt-get`, checks what it installed and that every library is found, installs it again with `--reinstall`, starts the app on Xvfb as a user who is not root with a home of its own (`--start`), checks that its window opens and every page runs in Chromium's sandbox, opens `clawtrate:` links with `xdg-open` through the menu entry (`link-check.sh`), purges the package and checks that nothing is left. `--start` needs `--cap-add SYS_ADMIN`: in a container Chromium can make its user namespaces only with it. Without `--start` it needs nothing extra.

A reinstall runs dpkg's upgrade scripts but changes no file. To check a real upgrade, build a second package with a higher version and give the earlier one with `--from /debs/clawtrate_<earlier version>_amd64.deb`. The check then installs that one first, upgrades to the later one, and checks with `upgraded-check.sh` that the later version is installed and that nothing only the earlier version had is left. CI runs only the reinstall, since it builds one version.

`link-check.sh` opens a chat link with Clawtrate closed and checks that the menu entry started the app with the whole link after `--`. Then it starts the app with a DevTools port, opens a second chat link, and checks that the second copy ended and the open window's page got that link's values. Each link's words are new for each run. A chat link fills a draft and sends nothing.

## Signing and notarizing

Without signing variables the macOS app is signed ad hoc (no certificate, no keychain) and not notarized, and the Windows installer is not signed. To sign, set these in the environment of `pnpm package:mac` or `pnpm package:win`; no code changes.

macOS, signing with a Developer ID Application certificate, one of:

- `CSC_LINK` (the `.p12` file's path, or its base64) and `CSC_KEY_PASSWORD`;
- `CSC_NAME`, the name of an identity already in the keychain, without the `Developer ID Application:` prefix.

macOS, notarizing, which runs only when signing is on, one of:

- `APPLE_API_KEY` (path to the App Store Connect `.p8` key), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`;
- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`;
- `APPLE_KEYCHAIN_PROFILE` (a `notarytool store-credentials` profile), optionally with `APPLE_KEYCHAIN`.

Signing turns on the hardened runtime with electron-builder's default entitlements. The app also carries the microphone (`com.apple.security.device.audio-input`, in `packaging/mac/app.entitlements.plist`), and so does its speech helper, `Contents/Helpers/ClawtrateSpeech`, which carries nothing else (`packaging/mac-sign.ts`); every other piece of nested code keeps the defaults. An ad hoc build gives the app and the helper the same files and every other piece of nested code no entitlements, as before; it also signs, with none, the code Electron ships with no signature at all in its Intel build (two libraries in its framework and Squirrel's `ShipIt`), each before the framework that holds it. After each Mac build, `packaging/build.ts` checks that, the two usage strings in the app's Info.plist, and the helper itself: present, universal, signed, importing only the system's audio, speech and JSON libraries, and answering `--probe` with one line. Notarizing runs only with one complete set; a partial set (an `APPLE_ID` without its password, say), or notarizing credentials without a signing identity, stops packaging before electron-builder starts, naming the variables and never their values. So does a notarizing variable or `CSC_NAME` that is set but blank: electron-builder counts a value of spaces as given and would pick a different method than the build announced.

Windows: `WIN_CSC_LINK` (a `.pfx` file's path, or its base64) and `WIN_CSC_KEY_PASSWORD`. `CSC_LINK` and `CSC_KEY_PASSWORD` also work when the build runs on Windows: electron-builder takes `WIN_CSC_LINK` if it is set at all, even empty, and `CSC_LINK` otherwise, and the password the same way, each on its own.

For inline base64 use the `data:application/x-pkcs12;base64,` prefix so electron-builder treats the value as certificate data.

Windows, signed by a job after packaging: `CLAWTRATE_WINDOWS_SIGNING=after-packaging`, with no certificate variable. electron-builder leaves the files unsigned, and the app is built as a signed one, so Restart to Update stays closed in it as in a build signed with a certificate. Any other value, or the name in another letter case, stops the build, and so does the setting beside a certificate. No job signs after packaging yet, and `candidate-build.ts` refuses the setting on GitHub Actions. `candidate-build.ts` writes `windowsSigning` (`unsigned`, `certificate` or `after-packaging`) into the Windows receipt. The unsigned-only paths (`unsigned-environment.ts`, `candidate-build.ts --unsigned-only` and `check-unsigned.ts`) refuse the setting, and `check-unsigned.ts` also refuses a receipt that doesn't say `unsigned`.

A certificate and its password go together. A build given one without the other stops packaging before electron-builder starts, naming the missing variable; it never builds unsigned, or with an empty password, without saying so. For a certificate that has no password, set the password variable to an empty string (`CSC_KEY_PASSWORD=`). A certificate variable that is set but blank stops the build too, and so does a blank `WIN_` variable that would hide a generic one electron-builder would otherwise use.

Before electron-builder starts, Clawtrate prints the signing plan. On macOS it checks both app bundles after packaging. The build fails if it cannot read a bundle's signature or if the signature differs from the plan. Keep the entire output of a signed build private. Clawtrate's plan, preflight and signature-kind lines omit input values. The build passes through electron-builder's output, which can include identity names, hashes, paths and signing input values in errors.

### Checking a Mac voice

`ClawtrateSpeech --voice` checks whether the default voice is available without playing sound or asking for access. The helper uses the Mac’s installed Apple voices. It never requests a personal voice.

For one reply, the app starts `ClawtrateSpeech --speak` and writes one line of JSON containing `text`, `voice` (a name or null for the system voice) and `pace` (0.5 to 2). Keep the pipe open until the helper reports `done` or `failed`. Close it to interrupt the reply. Each `spoken` position counts UTF-16 units in the original text through the last word known to have finished. The text stays off the command line.

Run `pnpm exec vitest run apps/desktop/test/mac/speech-helper.test.ts` on a Mac to check both architectures and the conversation with a stand-in voice. The check records and plays no audio.

### Checking a recording

`ClawtrateSpeech --record` asks for the microphone alone. Each `sound` line is the next piece in base64: 16-bit samples, one channel, 16,000 a second. `stop` turns the microphone off, sends what is left and ends with `recorded`. Closing the input ends it with nothing more said. The Mac speech tests turn a tone made in the test, at several rates and channel counts, and never run this mode of the actual helper.

### Checking the languages

`ClawtrateSpeech --languages` prints the languages this Mac recognizes on the device and, as `own`, the one the person's first language is heard as. It asks for nothing. `--probe`, `--listen`, `--call-probe` and `--call-listen` take one of them as a second argument, as in `ClawtrateSpeech --probe de-DE`.

### Checking call listening

`ClawtrateSpeech --call-probe` makes the same permission-free check as `--probe`. A helper without call support refuses the new mode.

In `--call-listen`, `words` revises a caption. A pause requests a final result from the on-device recognizer. Only a nonempty `utterance` can start a bot turn. An empty one clears the caption. The next phrase starts fresh. Closing the input pipe stops capture and drops unfinished words. A stalled reader cannot keep the microphone on by filling the queue.

Before reading a reply aloud, send `pause` and wait for `paused`. The helper drops the current phrase and stops passing audio to recognition. After playback, `resume` creates a fresh request and reports `resumed`. Mute and Hang up close the listening helper entirely.

The Mac speech tests feed the session a clock and sample recognition events through a separate pipe. They never run the listening mode of the actual helper.

## The update feed

The build fixes the update sources in the Electron main process. Check fetches the selected feed. Download fetches the file named by that check. Leave both addresses unset to package without an update source.

- `CLAWTRATE_UPDATE_FEED_URL` supplies the Stable HTTPS feed.
- `CLAWTRATE_NIGHTLY_UPDATE_FEED_URL` supplies the Beta HTTPS feed independently of Stable. Each feed must serve its artifacts from its own origin, or name them at this repository's GitHub release downloads, without credentials.
- `SOURCE_DATE_EPOCH`: the build's own release date, in seconds; the time of the build without it. The engine’s age helper uses this date for a later required-update feature.

After packaging, `node packaging/feed.ts <https address of the folder>` in `apps/desktop` writes `dist/update-feed.json`, naming each artifact of this version in `dist` with its size and SHA-512. The generator sets the feed track from the package version, `X.Y.Z` for stable or `X.Y.Z-beta.YYYYMMDD.N` for beta, with a calendar year from 1000 to 9999 and a numeric run number N. Run it with the build's `SOURCE_DATE_EPOCH`. It uploads nothing. Before offering either track, follow the [owner procedure](releases.md#owner-procedure) and its in-place installation gate. The feed itself must be served directly over HTTPS, since the app follows no redirect for it. Each file must be on the feed's origin, including its port, with no redirect, or at this repository's GitHub release downloads, from which the app follows one redirect to GitHub's asset host and no other. `pnpm release:beta` makes a Mac beta's feed with this generator ([Beta for macOS](releases.md#beta-for-macos)). [docs/decisions.md](../decisions.md#updates-and-release-signing) has the format and what is checked before an install.

The installed updater trial must establish cache-only trust using the actual signing leaf. Signed Windows builds keep Restart unavailable pending the installed sharing and in-place upgrade trial.

## A package without apps

Set `CLAWTRATE_APPS=off` for a whole packaging run to leave [apps](../engine-v2.md#a-build-without-apps) out of it. `pnpm package:mac`, `pnpm package:win`, `pnpm engine:package` and `pnpm release:beta` all take it. Leave it unset, or set it to `on`, for a package with them. Any other value stops the build. So does an app or an engine package that was built the other way.

The [Windows beta](releases.md#the-windows-beta-build) needs nothing set: it reads the choice from the engine package of the beta it is built from.

To see it in a finished package:

- `pnpm package:mac` and `pnpm package:win` print `Apps are off in …` for each app they made.
- `lib/node lib/engine.mjs --version --json` in an unpacked engine package has `"apps":"off"`.
- `CLAWTRATE_APPS=off pnpm check:packaged` checks an app's own engine and its window. On a Mac it builds an app of its own for that and refuses any other. On Windows it checks the one `pnpm package:win` made.

## Private Mac computer use trials

Ordinary builds reject `CLAWTRATE_MAC_COMPUTER_PROOF` and `CLAWTRATE_MAC_PROOF_ORIGIN` even when empty. Leave both unset. They cannot enable computer use at runtime.

The [trial checks](../../apps/desktop/packaging/computer-proof.ts) require a separate one-use pipe for the engine and the desktop. Each request names the exact checkout, dated beta version and HTTPS origin. The signing session stays with the build worker. Both feeds must use that origin for both Mac architectures. Each desktop ZIP must fit the updater’s 512 MiB limit and each engine archive its 256 MiB limit. Public releases still require all four engine archives.

The isolated worker calls [`packageComputerEngine`](../../apps/desktop/packaging/engine-package.ts) in the process that holds the signing session. It calls [`packageComputerDesktop`](../../apps/desktop/packaging/build.ts) in a fresh process in `apps/desktop`. Each process reads one request on descriptor 3 through end of file. The desktop needs the verified engine feed and an absolute `CLAWTRATE_PACKAGE_OUTPUT` naming an empty folder outside the checkout. The versions in each app’s property list and packaged manifest must match the request. Both builds check the clean commit again before accepting their output. Neither entry publishes anything.

## Opening an unsigned build

An app you built yourself opens normally. One downloaded from elsewhere is quarantined, and macOS says it cannot verify it. Either open it once, then choose **Open Anyway** in System Settings → Privacy & Security, or remove the quarantine flag:

```bash
xattr -dr com.apple.quarantine /Applications/Clawtrate.app
```

## Logo and icons

The logo is `assets/brand/logo.png`. The desktop icons, the favicons and the mark inside the app are all generated from it:

```bash
pnpm brand:strip   # removes provenance and text metadata from the logo
pnpm brand:icons
```

To change the logo, replace that one file and run both commands. A unit test fails if the generated icons are older than the logo. The interface's accent color is taken from the mark and defined in `packages/ui/src/styles/tokens.css`.

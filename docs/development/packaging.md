# Packaging the desktop app

```bash
pnpm package:mac      # on macOS: Clawtrate.app, a .dmg and a .zip for Apple silicon and Intel
pnpm package:win      # on Windows: an NSIS installer for x64
pnpm check:packaged   # builds and launches a disposable macOS app, or launches the packaged Windows app
```

The output goes to `apps/desktop/dist`, which git ignores. Each command packages only on its own operating system. The icons come from `assets/brand/logo.png` through `pnpm brand:icons`; packaging refuses icons older than the logo. The owner publishes releases separately. Enabled macOS notarization submits the build to Apple. A packaged app does not offer the development gateway.

On macOS, `pnpm check:packaged` builds its own ad hoc signed app for the current architecture in a temporary folder, so `pnpm package:mac` is not needed first. Each build gets a fresh bundle identifier ending in `.check.<16 hex digits>`, so the preferences macOS keeps by bundle identifier are never those of a Clawtrate you use. The check refuses any other identifier before it touches preferences or starts the app, including a bundle `CLAWTRATE_PACKAGED_APP` names, so it refuses the app in `apps/desktop/dist`. It launches the app with a temporary home and data folder (`--user-data-dir`). It checks the window, its title and the connect screen, that the binary's fuses are the ones packaging sets, that its renderer runs in the operating system's sandbox, that the page has no Node and stays on its own content, then pairs with a new development gateway instance, shows the seeded bots and a transcript, checks the data folder is private, and quits the app. Last, on macOS, it starts an ad hoc signed copy of the app with only its version raised on the same data folder, as an update in place would, and checks that its device key and saved connection survived. Last, and only when asked, it checks the Keychain: run `CLAWTRATE_CHECK_KEYCHAIN=1 CLAWTRATE_CHECK_KEYCHAIN_PATH=<keychain> pnpm check:packaged` as a macOS test account (or in a virtual machine) whose default login keychain is that disposable one, from its desktop session. It refuses any other default keychain. It copies the pairing the run just made into a fresh data folder as an earlier build's clear-text files, and starts the app twice under a Keychain name of the run's own (`--clawtrate-keychain-check`, item with service "Clawtrate Check <16 hex> Safe Storage" and account "Clawtrate Check <16 hex> Key"). It requires that item to be absent first and present after the first start, which must move the files into `credentials.bin` with the same device id and leave no clear-text copy. The second start must read the record back and reconnect with the saved pairing and no approval. Neither app's log or data may hold a token or the key. It deletes the item from that keychain by its exact service and account, and checks it is gone. CI's `keychain` job (`.github/workflows/ci.yml`, run by hand with `gh workflow run ci.yml --ref <branch> -f keychain=true`, which skips the other end-to-end and packaging jobs) does this on a discarded macOS runner with a keychain it makes for the run. Its launches keep the account's own home (`HOME`, no `CFFIXED_USER_HOME`): under the run's home the Security framework finds no default keychain, and macOS stops the app with a "Keychain Not Found" dialog. The job sorts in byte order (`LC_ALL=C`), as the seeded listing expects. An ad hoc build relaunched shows that one binary reads its own record; an update across two Developer ID builds needs its own check. The automated launch waits at the first screen. The check enters the address of its own gateway and verifies that the same bots and task return using the saved pairing, with no token or second approval. It then removes its instances and temporary folders, and deletes the check identifier's preferences. Apple's Python, which the command line tools install, must be present: the check uses it to ask the kernel whether the renderer is sandboxed.

## On Windows

Building the installer needs Node.js 26, pnpm 11 and git on x64 Windows; it needs neither the OpenClaw CLI nor administrator rights. Clone with LF line endings, because Prettier checks for them and Git for Windows converts to CRLF by default:

```bash
git clone -c core.autocrlf=false <repository URL>
pnpm install
pnpm package:win
```

`pnpm package:win` writes `apps/desktop/dist/Clawtrate-<version>-win-x64.exe`, the installer, and `apps/desktop/dist/win-unpacked`, the app it installs, which runs as it is. electron-builder downloads Electron into `%LOCALAPPDATA%\electron\Cache` and its NSIS and 7-Zip tools into `%LOCALAPPDATA%\electron-builder\Cache` (or `ELECTRON_BUILDER_CACHE`), about 175 MB together.

The release-candidate plan checks for Windows PE executable structure. Before upload, the Windows build job reads the PE header of `apps/desktop/dist/win-unpacked/Clawtrate.exe` and requires AMD64. The plan can carry that observation from the build record.

`pnpm check:packaged` then starts `win-unpacked\Clawtrate.exe` with a temporary profile, roaming and local AppData folders, and a temporary data folder; with `CLAWTRATE_PACKAGED_APP` set to the folder the installer installed into, it starts that app instead, as CI does. Run it from a terminal in your own desktop session, since it opens the app's window; Playwright needs no browser download for it. On Windows it checks that the window is titled Clawtrate, the page comes from the app's archive and shows the connect screen, the page has no Node and stays on its own content, the bridge and the content security policy, that the executable's fuses are the ones packaging sets, that the renderers run at untrusted integrity (the sandbox), that a count sent through `setBadge` puts an overlay on its taskbar button and zero clears it, that a second launch hands over to the running app, and that the app closes when asked and leaves nothing running. The four tests that need a development gateway are reported as skipped: the development gateway controller does not run on Windows ([docs/decisions.md](../decisions.md#packaging) says why). Instead, `e2e-packaged/stand-in-pairing.spec.ts` starts a second copy of the app on a data folder of its own and pairs it with a gateway the test runs on loopback: it asks for read alone, opens on the stand-in's bot after the test approves it, shows the build under Settings → Updates, and after a restart connects with its saved pairing and no token. The first run can spend half a minute in the sandbox test while PowerShell compiles the small helper that reads the processes' integrity levels.

## Signing and notarizing

Without signing variables the macOS app is signed ad hoc (no certificate, no keychain) and not notarized, and the Windows installer is not signed. To sign, set these in the environment of `pnpm package:mac` or `pnpm package:win`; no code changes.

macOS, signing with a Developer ID Application certificate, one of:

- `CSC_LINK` (the `.p12` file's path, or its base64) and `CSC_KEY_PASSWORD`;
- `CSC_NAME`, the name of an identity already in the keychain, without the `Developer ID Application:` prefix.

macOS, notarizing, which runs only when signing is on, one of:

- `APPLE_API_KEY` (path to the App Store Connect `.p8` key), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`;
- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`;
- `APPLE_KEYCHAIN_PROFILE` (a `notarytool store-credentials` profile), optionally with `APPLE_KEYCHAIN`.

Signing turns on the hardened runtime with electron-builder's default entitlements. Notarizing runs only with one complete set; a partial set (an `APPLE_ID` without its password, say), or notarizing credentials without a signing identity, stops packaging before electron-builder starts, naming the variables and never their values. So does a notarizing variable or `CSC_NAME` that is set but blank: electron-builder counts a value of spaces as given and would pick a different method than the build announced.

Windows: `WIN_CSC_LINK` (a `.pfx` file's path, or its base64) and `WIN_CSC_KEY_PASSWORD`. A `.pfx` holds the signing key, so this takes only a certificate whose key can be exported, not one kept on a hardware token or in a cloud key store ([decisions.md](../decisions.md#updates-and-release-signing)). `CSC_LINK` and `CSC_KEY_PASSWORD` also work when the build runs on Windows: electron-builder takes `WIN_CSC_LINK` if it is set at all, even empty, and `CSC_LINK` otherwise, and the password the same way, each on its own.

For inline base64 use the `data:application/x-pkcs12;base64,` prefix so electron-builder treats the value as certificate data.

A certificate and its password go together. A build given one without the other stops packaging before electron-builder starts, naming the missing variable; it never builds unsigned, or with an empty password, without saying so. For a certificate that has no password, set the password variable to an empty string (`CSC_KEY_PASSWORD=`). A certificate variable that is set but blank stops the build too, and so does a blank `WIN_` variable that would hide a generic one electron-builder would otherwise use.

Before electron-builder starts, Clawtrate prints the signing plan. A Windows build that signs then reads which certificate it will sign with: of the certificates in the `.pfx`, the one that comes with its private key, as signtool takes it. It reads the variable as electron-builder does, as base64 data or a file's path, a relative one from `apps/desktop`, and stops on an https address, which electron-builder would download. `packaging/certificate.ps1` opens the `.pfx` in its own memory, so no certificate store or key container gets anything. A `.pfx` it cannot open, or one with no certificate or several with a private key, stops the build. After packaging it reads each signature back and prints a line such as `Signature of dist/win-unpacked/Clawtrate.exe: certificate.` On macOS it reads both app bundles. On Windows it reads `win-unpacked\Clawtrate.exe` and `Clawtrate-<version>-win-x64.exe`, and fails if the build made no such installer. It asks WinVerifyTrust (`packaging/authenticode.ps1`) about each signature embedded in the file, one at a time, and never takes a catalog signature for the file's own. It uses no network and checks no revocation. The configuration has electron-builder sign each file once, with SHA-256, in place of its default SHA-1 signature with a SHA-256 one nested in it. A file reads as `certificate` only when every embedded signature passes and names its digest algorithm, all have one signer, and one of them is SHA-256. A file signed both ways passes only when both signatures do. A signed build fails unless that signer is the certificate it read before building, so a good signature from any other certificate fails too. A signature passes when it verifies, or when its one fault is a root the machine does not trust, as with a test certificate. Any other result, such as an expired or distrusted certificate or a file changed after signing, reads as `invalid`. electron-builder signs the uninstaller too, but deletes its copy once the installer holds it, so the build cannot read that one. The build fails if it cannot read a signature or if the signature differs from the plan. Keep the entire output of a signed build private. Clawtrate's plan, preflight and signature-kind lines omit input values. The build passes through electron-builder's output, which can include identity names, hashes, paths and signing input values in errors.

Signing from a `.pfx` can leave copies of its private key on the machine. In CI on Windows Server 2025, electron-builder 26.18.1 signed four files with its default signtool, the one in its winCodeSign 2.6.0 download, from a `.pfx` whose key came from the Microsoft Software Key Storage Provider. Each signing left a copy of the key in the user's key folder, `%APPDATA%\Microsoft\Crypto\Keys`, and neither signtool nor electron-builder removed any of the four. Other setups were not tested. A key from another provider may leave its copies elsewhere under `%APPDATA%\Microsoft\Crypto`, and another signtool, such as one `SIGNTOOL_PATH` names, may leave more, fewer or none. Before electron-builder starts, a build that signs from a `.pfx` prints a `Signing note:` line saying that signtool can leave copies, with the count and the folder from that test. It doesn't delete them, since another copy of the same key may be one you keep in the store on purpose. Sign only under an account that is yours alone.

## The update feed

The build fixes the update sources in the Electron main process. Check fetches the selected feed. Download fetches the file named by that check. Leave both addresses unset to package without an update source.

- `CLAWTRATE_UPDATE_FEED_URL` supplies the Stable HTTPS feed.
- `CLAWTRATE_NIGHTLY_UPDATE_FEED_URL` supplies the Beta HTTPS feed independently of Stable. Each feed must serve its artifacts from its own origin, or name them at this repository's GitHub release downloads, without credentials.
- `SOURCE_DATE_EPOCH`: the build's own release date, in seconds; the time of the build without it. The engine’s age helper uses this date for a later required-update feature.

After packaging, `node packaging/feed.ts <https address of the folder>` in `apps/desktop` writes `dist/update-feed.json`, naming each artifact of this version in `dist` with its size and SHA-512. The generator sets the feed track from the package version, `X.Y.Z` for stable or `X.Y.Z-beta.YYYYMMDD.N` for beta, with a calendar year from 1000 to 9999 and a numeric run number N. Run it with the build's `SOURCE_DATE_EPOCH`. It uploads nothing. Before offering either track, follow the [owner procedure](releases.md#owner-procedure) and its in-place installation gate. The feed itself must be served directly over HTTPS, since the app follows no redirect for it. Each file must be on the feed's origin, including its port, with no redirect, or at this repository's GitHub release downloads, from which the app follows one redirect to GitHub's asset host and no other. `pnpm release:beta` makes a Mac beta's feed with this generator ([Beta for macOS](releases.md#beta-for-macos)). [docs/decisions.md](../decisions.md#updates-and-release-signing) has the format and what is checked before an install.

## The plugins the app carries

The app carries Clawtrate's voice plugin, `clawtrate-voice`, so it can later install it on a gateway on the same computer (issue #796). Nothing installs it yet. [`carried-plugins.json`](../../apps/desktop/packaging/carried-plugins.json) names the plugins carried; it names this one alone.

Before electron-builder runs, `packaging/build.ts` packs each of them from the checkout into `apps/desktop/out/plugins`: a tarball of exactly what the gateway loads and runs, the files the plugin's `package.json` `files` list names and a copy of that `package.json` without `private` (for the voice plugin: `index.js`, `openclaw.plugin.json`, `voice.md` and `package.json`). It holds no README and no `LICENSE`, so a change to either never makes a new version of the plugin. Beside it goes `plugins.json`, the list the app is built with. For each plugin it holds the package name, the exact `x.y.z` version, the plugin id, the tarball's `sha512-…` integrity and file name, and every capability group its manifest declares (`declared`, counted as each OpenClaw version `carried-plugins.json` names counts it for `plugins.inspect`; a manifest that names `hooks`, which OpenClaw doesn't report for a plugin that isn't a bundle, is refused). Kept apart from those: `grants`, the config the plugin's entry is given when it is enabled, and `sourceDigests`, the `runtime.sourceDigests` digest each OpenClaw version the development gateway runs reported when it loaded this packing. The list goes inside `app.asar`; the tarballs go outside it, in `Contents/Resources/plugins/` on macOS and `resources\plugins\` on Windows, because the gateway reads them with plain Node. `apps/desktop/src/main/carried-plugins.ts` says where the app finds each, in a development build and when packaged. In a development build, `node apps/desktop/packaging/carried-plugins.ts pack` writes the same folder.

`carried-plugins.json` names the OpenClaw versions every carried plugin needs a source digest for, and records each plugin's version, a digest of what that version packs to (the SHA-256 of the uncompressed tar), its grants and its source digests. Packing fails, and so does the build, when a plugin's files changed but its version didn't, when its version isn't the one recorded, and when one of those OpenClaw versions has no source digest. Each failure names the command that fixes it. After a carried plugin changes, these steps, in this order, make its new pin:

1. `node apps/desktop/packaging/carried-plugins.ts bump <plugin>` raises the patch number of its version (in `package.json` and its `PLUGIN_VERSION`), records the new packing and drops the old packing's source digests. From here until step 4, the build refuses to pack.
2. `node apps/desktop/packaging/carried-plugins.ts pack <a folder of your own> --unrecorded-digests` packs the new tarball without its source digests. This is the recording step's own command: it refuses the build's folder, and the build never packs this way (a test holds `build.ts` to `packCarried(BUILD_OUT)`).
3. Install that tarball on a development gateway of each OpenClaw version `carried-plugins.json` names, enable it, and read `runtime.sourceDigests[<plugin>]` from `plugins.setEnabled`'s answer. `plugins.install` runs `npm` for the tarball, and the development gateway's `PATH` has none ([What a gateway can run](dev-gateway.md#what-a-gateway-can-run-on-this-computer)): start the instance with `DEV_GATEWAY_STAND_INS` naming a folder of your own in the temporary folder that holds a link `npm` to the npm beside the gateway's Node.
4. For each version: `node apps/desktop/packaging/carried-plugins.ts source-digest <plugin> <OpenClaw version> <digest>`. Then `pack` (and the build) packs again.

A version added to `tools/dev-gateway/src/versions.ts` needs nothing here: until `carried-plugins.json` names it with a digest, Clawtrate installs nothing on a gateway of that version. The repository's `.gitattributes` checks the plugins' files out with LF line endings on every computer, so every checkout packs the recorded digest. `apps/desktop/test/carried-plugins.test.ts` runs the build's packing step on the checkout, so a pull request that would stop the build fails `check` first. Before staging a beta, `pnpm release:beta` checks each built Mac app carries them: the list in its `app.asar`, and each tarball it names in `Contents/Resources/plugins/` with the list's integrity.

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

The installed updater trial must establish cache-only trust using the actual signing leaf. Signed Windows builds keep Restart unavailable pending the installed sharing and in-place upgrade trial.

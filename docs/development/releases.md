# Desktop releases

A Mac beta is cut on the maintainer's Mac with `pnpm release:beta` and published as a GitHub prerelease, with its feed on the website. That is [Beta for macOS](#beta-for-macos). Stable builds and Windows builds go through [release candidates](#make-a-candidate) and the [owner procedure](#owner-procedure).

## Beta for macOS

The owner has authorized publishing Mac betas. The track reads "Beta" in the app and on the site. [Decisions](../decisions.md#the-beta-track) says why its code identifier is still `nightly`, and [where a beta's files live](../decisions.md#where-a-betas-files-live).

### Before the first beta

- **The vault** holds five values, read with `fleet secret get <NAME> --scope personal` at run time:
  - `APPLE_CLAWTRATE_DEVELOPER_ID_P12_BASE64`: the Developer ID Application certificate and its private key, exported from Keychain Access as a `.p12` and base64-encoded (`base64 -i cert.p12`);
  - `APPLE_CLAWTRATE_DEVELOPER_ID_P12_PASSWORD`: the password the `.p12` was exported with;
  - `APPLE_CLAWTRATE_NOTARY_API_KEY_P8`: an App Store Connect API key with the Developer role, the `.p8` file's text or its base64;
  - `APPLE_CLAWTRATE_NOTARY_API_KEY_ID`: that key's ten-character ID;
  - `APPLE_CLAWTRATE_NOTARY_ISSUER_ID`: the issuer ID shown above the keys in App Store Connect.

  For a beta that carries an early Google client it holds two more, read the same way: `GOOGLE_CLAWTRATE_EARLY_CLIENT_ID` and `GOOGLE_CLAWTRATE_EARLY_CLIENT_SECRET`. See [An early Google client](#an-early-google-client).

- **GitHub**: `gh` signed in as someone who may create releases in `sidebandstudio/clawtrate` and start its workflows: Contents and Actions write access. `gh auth login` gives both; a fine-grained token needs both, or `--publish` and `--withdraw` change the release and then cannot start the Site workflow. Pages is on, with GitHub Actions as its source and `clawtrate.dev` as its custom domain, so the Site workflow can deploy. The `github-pages` environment allows deployments from the `main` branch only, with no tag rule: a tag rule would let anyone who can push a `v*` tag deploy that tag's own copy of the workflow, which is weaker than requiring a merge to `main`. So a release event does not deploy the site; the release commands start the Site workflow on `main` themselves. That workflow is the site's only deploy. It deploys nothing until `site/index.html` is on `main` and a beta is published, while a `__CLAWTRATE_…__` template token is left, or while `site/install.sh` pins the placeholder `APPLE_CLAWTRATE_TEAM_ID` or another team than the beta's. Before the first beta, put the Developer ID team in `CLAWTRATE_TEAM_ID` in `site/install.sh`.
- **The Mac**: Xcode's command line tools (`codesign`, `spctl`, `xcrun stapler`, `notarytool`), Node 26 and pnpm, and Apple's Developer ID intermediate certificate (Xcode installs it; otherwise it is at [Apple's certificate authority](https://www.apple.com/certificateauthority/)).
- **patchelf, exactly the version `ENGINE_PATCHELF_VERSION` pins** in `apps/desktop/packaging/engine-pins.ts` (0.19.3). It sets each Linux Node.js's RUNPATH, and another version can write different bytes, so the engine's packaging refuses any other and records the version in each Linux package's `manifest.json`. CI installs that release's static build. On the Mac, `brew install patchelf` gives it while Homebrew's formula is at 0.19.3; `patchelf --version` says which you have. Homebrew keeps no older versions, so once it moves on, build the pinned release from its source tarball, checked by SHA-256 (written in two halves, as `engine-pins.ts` writes its pins), and put it ahead of Homebrew's on `PATH`:

  ```sh
  curl -fLO https://github.com/NixOS/patchelf/releases/download/0.19.3/patchelf-0.19.3.tar.gz
  echo "fac76a3c0b730e8d53ea1d10cd601532""2d78c9900af91736f2cca51d5837b612  patchelf-0.19.3.tar.gz" | shasum -a 256 -c -
  tar -xzf patchelf-0.19.3.tar.gz && cd patchelf-0.19.3
  ./configure --prefix="$HOME/.local" && make && make install
  ```

  Homebrew's 0.19.3 and one built this way write the same Node.js.

- **The app**: an update installs in place only from a Developer ID build that has the install step (#202) and the Restart screen (#204), both on `main`, so every beta has them.

### Cut a beta

Use a dedicated, clean checkout of `main` at the commit to release. Keep other builds in separate checkouts until preparation finishes. The candidate temporarily changes `apps/desktop/package.json`, and electron-vite writes to `apps/desktop/out/`.

```sh
git switch main && git pull --ff-only
pnpm install --frozen-lockfile
pnpm release:beta
```

The script keeps its state in one private folder per macOS user, `~/Library/Application Support/clawtrate-release` (mode 700). It finds that folder from your account, not from `TMPDIR` or `HOME`, so every shell and checkout you release from shares it.

First it takes the release lock there. It writes `locks/release-<pid>-<token>.lock`, a file of its own with its pid, its start time and a random token, then reads every other lock file:

- A run that is alive with the start time it recorded holds the lock, and this run refuses.
- A run whose pid no longer exists has ended. Its file is removed, and its leftovers are recovered next (see [If a run is killed](#if-a-run-is-killed)).
- Anything else is ambiguous: a file it cannot read, or a running pid that started at another time than its lock records. The run refuses and names the file rather than guess.

A run only ever removes its own lock file and those of runs that have certainly ended. If the vault lacks any of the five values, or one of the two for an early Google client this run asks for, the script names all the missing ones at once and stops before building. Otherwise it:

1. chooses the version, three numbers: the checked-in version's first two, `X.Y`, and one more than the highest last number any tag, draft or staged release of `X.Y` uses, compared as numbers, or `X.Y.0` when none does. So `0.2.0`, then `0.2.1`, and after `0.2.9`, `0.2.10`. The checked-in last number is not used; raise the middle number in `apps/desktop/package.json` by hand, and the last starts again at 0. Beta is the channel, shown beside the number, not part of it ([Moving betas to three numbers](../decisions.md#moving-betas-to-three-numbers)). It refuses a version that is not newer than every tag, and a dated version such as `0.1.1-beta.20261211.6` once a three-numbered tag newer than a dated one exists. It then creates `.release/beta/<version>/`, only if no one has, with this run's marker inside (`.clawtrate-release-run`, holding its pid and a random token). If the folder appears first, it stops and leaves it as it is;
2. makes a signing folder, `clawtrate-signing-XXXXXX`, in the state folder, and a keychain in it that locks itself after an hour unused and when the Mac sleeps. The certificate and its password go to `/usr/bin/security` on its standard input, one command at a time, each one's status checked. The notary key's path, id and issuer go to `/usr/bin/xcrun notarytool` on its standard input. No secret is ever in a command's arguments or environment. The certificate's file is deleted as soon as its import returns, and the key's file (`notary.p8`) as soon as `notarytool` has stored it, so neither exists when the build starts. If making that folder or recording the run in it fails, the run removes what it had reserved;
3. packages the engine for the same version, all four targets, signed, as `pnpm engine:package` does: with this run's lock and keychain, which it takes no second time, into `engine/` in the signing folder. The Ed25519 feed key comes from the vault too (`CLAWTRATE_ENGINE_FEED_ED25519_PRIVATE_KEY`). The build cannot start from a version folder that holds anything yet, so the engine's files wait there;
   For each Mac architecture, the build signs Node.js and the bare `ClawtrateLink` executable with the pinned team and hardened runtime. Only Node.js gets the two V8 entitlements. The build submits all four programs together for notarization and checks their signatures and bytes before packing them. The desktop app alone carries the computer driver.
4. builds and signs both apps with `candidate-build.ts`, the same build the release candidates use. On a Mac it starts the two steps of `pnpm package:mac` directly with Node.js. The build gets only ordinary variables (`PATH`, `HOME`, the locale and caches), the keychain, the identity's hash, the notary profile's name, the Beta feed address, the build date, and the engine's version, team and staged `engine-feed.json` (`CLAWTRATE_ENGINE_VERSION`, `CLAWTRATE_ENGINE_TEAM_ID` and `CLAWTRATE_ENGINE_FEED`), from which the app's main bundle gets the engine package it ships with. When they are set, it also gets the public Google sign-in settings, `CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID`, `CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET` and `CLAWTRATE_RELEASE_GOOGLE_GROUPS`, and the three for testing before it is offered, `CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID`, `CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET` and `CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS`, so the app's `connections.node` is built with the same settings as the engine's. An early client read from the vault reaches the build the same way.
   - electron-builder writes the beta's packaged artifacts into `build/` in the signing folder (`CLAWTRATE_PACKAGE_OUTPUT`). Ordinary `pnpm package:mac` writes its packaged artifacts to `apps/desktop/dist`.
   - For the build only, the keychain goes first on your keychain search list, with your other keychains after it in their order and your default keychain unchanged. electron-builder asks `codesign` for the identity by name with `--keychain`, and `codesign` finds no identity in a keychain that is not on the list. The list as it was is recorded in the signing folder first.
   - When the build ends, the run reads the list again before writing anything. If it is exactly what the run put there, the recorded list goes back. If it holds the run's keychain among other changes, made by you or another tool meanwhile, only the run's keychain comes off and those changes stay. If it is already the recorded list, nothing is written. If it cannot be read, or no longer holds the run's keychain, the run writes nothing. What it writes counts only once it reads back as written.
   - Apple notarizes each app, and the packager's own reading of each signature must be a certificate;
5. copies each zip into the private folder, unpacks the copy and checks the app in it: bundle id, version, architecture (`lipo`), `codesign --verify --deep --strict`, a Developer ID Application signature by the keychain's team, `spctl --assess --type execute` accepting it as notarized, and `xcrun stapler validate`. Every one of these tools must succeed and print what is expected. Should a ticket be missing, it staples the app, zips it again, unpacks that zip and checks it all again. Then it runs the update helper's ZIP preflight on the zip as it will be staged, built from `inspect-archive.m` by `packaging/mac/check-zip.m`, and stops, naming the zip and the check, on a zip that installed apps from beta `0.1.1-beta.20261122.4` on would refuse with `mac-archive`. Publishing runs the same check on the staged zips before it uploads anything. Last, it requires each app's main bundle to carry exactly the engine package of the staged `engine-feed.json`, and every architecture's slice of each app's `connections.node`, and of each Mac engine's `lib/connections.node`, to carry exactly the Google sign-in settings the release's own settings give, sign-in off when none is set. The engines are checked before the apps are built;
6. writes `.release/beta/<version>/` from those verified copies, then removes its marker. The folder holds:
   - the two zips;
   - `feed.json`, the Beta feed, naming each zip at its release download address with its size and SHA-512, and the schema this version keeps its record in (`record`);
   - `latest-mac.json`, the team and each architecture's version, address and SHA-256, for the site's install script;
   - the engine's four tarballs, `engine-feed.json`, its signature `engine-feed.json.sig` and `engine-SHA256SUMS`;
   - `notes.md`, which names the build's UTC date and its commit for support, since the version no longer carries the date;
   - `release.json`, the record of every file's size and hashes;
7. removes the signing folder, with the build output in it, and its lock file. It prints the files, their SHA-256, the SHA-256 of `release.json` and the command that publishes them, which includes that digest. Keep the digest somewhere outside the staging folder: publishing requires it, and it is what ties the staged files to the ones that passed the checks.

Only Apple's notary service receives anything.

A failed run first puts your search list back. Then it removes its build output and its own version's folder in `.release/beta/`, but that folder only while it still carries this run's marker and holds no `release.json`. A staged release is never removed, and a folder without the marker is left in place and named. If removing them fails, the list has already been put back.

The list may not read back as written, or the run may be unable to tell what to put back. Either way the run stops with the command or the reason, and keeps both the signing folder (with its `search-list.json`) and its lock file. The next run then recovers the list from them before anything else.

A failed build prints the path of its log, not the log: electron-builder's output can name the identity, its hash and the team. Keep that log and the script's output private.

### An early Google client

An engine uses an early Google client only when [its home asks for it](../engine-v2.md#google-sign-in). To cut a beta that carries one, set the groups alone, `calendar` or `mail` or both:

```sh
CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS=calendar pnpm release:beta
```

The script then reads the client id and its client secret from the vault, together with the signing values. Nothing needs them in the environment. It hands them only to the two steps that compile `connections.node`, the engine's and the app's, and checks that both modules carry them. The app's build gets them in its environment, as in step 4. No other command gets them. They are never in an argument or a log. When the run ends by itself, by Ctrl-C or by `kill`, the only files left that hold them are those modules. For a run killed outright, see [If a run is killed](#if-a-run-is-killed).

- Without the groups, or with blank ones, the vault isn't asked for the two.
- With the id and the client secret in the environment beside the groups, those are used and the vault isn't asked. One of them alone stops the run.
- Without a client beside them, groups that name anything but `calendar` and `mail` stop the run before it reads the vault.
- `--publish` and `--withdraw` never read them.

### If a run is killed

A normal exit, an error, Ctrl-C and `kill` (SIGTERM) put your keychain search list back by the rule above. Once that is verified, they remove the signing folder and the run's lock file. Ctrl-C and `kill` first stop the build and everything it started, a stalled notarization included, and wait for all of it to end.

A run killed outright (`kill -9`, a crash or a power cut) leaves its lock file and its `clawtrate-signing-XXXXXX` folder in `~/Library/Application Support/clawtrate-release`. What the folder holds depends on when the run was killed:

- during the certificate's import by `security`: possibly the certificate's file, readable by your user;
- while `notarytool` stores the key: possibly the key's file (`notary.p8`), readable by your user;
- at any later point: the keychain. Its password died with the run, but it stays unlocked, and usable by your user's processes, until it locks itself after an hour or when the Mac sleeps;
- also, while `connections.node` compiles, for the engine or the app, pieces of it, readable by your user. They hold the Google sign-in settings of that beta, the same that every copy of its app carries;
- also the build output, and `search-list.json`, your keychain search list from before the build.

If the release process was force-killed during the build, its detached build group can still be signing or notarizing. Before retrying or removing anything, confirm that the build and its workers have exited. The `pid` file identifies only the release process. If you cannot establish which workers belonged to that run, leave its files and keychain list in place. After a machine restart, those workers have exited.

The next `pnpm release:beta` does this before anything else:

- It removes the lock file of any run whose pid no longer exists. A lock file it cannot read, or one whose pid is running but started at another time, stops it, naming the file.
- It removes each signing folder whose recorded run (`pid` inside it) has ended, and refuses while that run is still going. Before removing a folder, it recovers the search list by the same rule as a run's own restore and says what it did. When it cannot tell what to put back, it writes nothing, keeps the folder and stops.
- It leaves alone, and names, a folder with no `pid`, which may be a run that is just starting.

A run whose restore could not be verified keeps its folder and its lock file on purpose, and printed the command or the reason.

To clean up yourself, recover the list before you remove the folder. Once the folder is gone, so is `search-list.json`, the only record of your list from before the build. Check the run first:

```sh
S="$(node -p 'require("node:os").userInfo().homedir')/Library/Application Support/clawtrate-release"
cat "$S"/clawtrate-signing-XXXXXX/pid          # the run's process id
ps -p <that pid> -o lstart=                    # no row: the run has ended
```

Keep other releases and tools that edit the keychain search list idle during manual recovery. The read and write are separate operations. Readback can verify the result but cannot detect an edit overwritten between them.

If the run ended before writing `search-list.json`, the command checks whether its keychain is on the current list. If it is absent, the ended run's folder can be removed without changing the list. If it is present, keep the folder for inspection. With a record, the command follows the same recovery rule as the release script.

```sh
/usr/bin/python3 -I - "$S"/clawtrate-signing-XXXXXX <<'PY'
import json, os, subprocess, sys
folder = sys.argv[1]
keychain = os.path.join(folder, "release.keychain-db")
names = {keychain, os.path.join(os.path.realpath(folder), "release.keychain-db")}
def read():
    out = subprocess.run(["/usr/bin/security", "list-keychains", "-d", "user"], capture_output=True, text=True, check=True).stdout
    lines = [line.strip() for line in out.splitlines() if line.strip()]
    if any(len(line) < 3 or line[0] != '"' or line[-1] != '"' or '"' in line[1:-1] for line in lines):
        sys.exit("Could not read the search list. Keep the folder.")
    return [line[1:-1] for line in lines]
now = read()
print("The list now:             ", now)
try:
    with open(os.path.join(folder, "search-list.json")) as saved:
        record = json.load(saved)
except FileNotFoundError:
    if names & set(now):
        sys.exit("No recovery record and the release keychain is listed. Keep the folder.")
    print("No recovery record. The release keychain is absent. No restore is needed.")
    sys.exit(0)
if not isinstance(record, list) or not all(isinstance(path, str) for path in record):
    sys.exit("Invalid recovery record. Keep the folder.")
print("Recorded before the build:", record)
if now == record:
    print("The list is already the recorded one: nothing to write.")
    sys.exit(0)
if not names & set(now):
    sys.exit("The list no longer holds this run's keychain and is not the recorded one: nothing written. Compare it with search-list.json yourself.")
installed = [keychain] + [path for path in record if path not in names]
target = record if [keychain if path in names else path for path in now] == installed else [path for path in now if path not in names]
subprocess.run(["/usr/bin/security", "list-keychains", "-d", "user", "-s", *target], check=True)
after = read()
print("Written:                  ", target)
print("Read back:                ", after)
sys.exit(0 if after == target else "The list does NOT read back as written: remove nothing, and check it.")
PY
```

If the command reports that no restore is needed, the list already matches the record, or the readback matches what it wrote, recovery is complete.

If the release preserved your edits but its readback failed, its keychain may already be absent and the list may differ from the original record. Check the current list against the target from the failed run's restore message, path by path and in order. If they match and the release keychain is absent, recovery is complete. If you cannot verify the target, keep the recovery files.

Once recovery is complete and the run and its workers have exited, remove that folder and its lock file:

```sh
rm -rf "$S"/clawtrate-signing-XXXXXX           # that folder only
cat "$S"/locks/release-<pid>-<token>.lock      # the pid and start time it recorded
rm "$S"/locks/release-<pid>-<token>.lock       # that file only, once that pid has ended
```

A failed run's version folder that it could not remove carries its marker, `.clawtrate-release-run`. A folder without it was not that run's, and the script leaves it and names it. If the certificate's or the key's file may have been copied, revoke it (the key in App Store Connect, the certificate in the developer account) and put a new one in the vault.

### Check it before publishing

The script has checked each app as it ships. Before publishing, read `notes.md` and `latest-mac.json`, and confirm that the version, the commit and the team are the ones you expect. To look yourself, unpack a zip with `ditto -x -k` into a new folder and run `spctl --assess --type execute --verbose=2` and `xcrun stapler validate` on the app. Opening it there starts a real app with your own data folder, so do that only on a Mac set aside for it.

### Publish it

```sh
pnpm release:beta --publish <version> <release.json sha256>
```

Use the command preparation printed. It publishes only what was prepared, and:

1. reads `release.json` once and refuses it unless its SHA-256 is the one given, before trusting anything in it. It then requires `.release/beta/<version>/` to hold exactly the two zips, `feed.json`, `latest-mac.json`, the engine's seven files, `notes.md` and `release.json`; `release.json` to name this version, its tag, a full commit, a team and exactly those eleven files; every file to have its recorded size and hashes; the feed and `latest-mac.json` to name those zips, each at its own canonical name, by size and digest, under this tag and team; the feed to say which schema this version keeps its record in, which one prepared before the script wrote that doesn't, so prepare it again; `engine-feed.json` to name this version's four tarballs by size and SHA-256; and `notes.md` to be the notes the record makes;
2. asks GitHub whether the commit is on `sidebandstudio/clawtrate`'s `main`, whatever this checkout's `origin` is, and refuses if it is not or GitHub cannot say; then requires the tag to be unused and the version to be newer than every tag, and refuses a dated version staged before the switch once a three-numbered beta is tagged;
3. reads the team from every earlier beta on GitHub, drafts included, and refuses another team or one it cannot read. Only a listing with no earlier beta counts as the first. Each earlier beta must still have exactly one uploaded `latest-mac.json`. The script remembers each one's asset id, GitHub's digest and team in `beta-signers.json` in the state folder, and reads from GitHub only a file whose id and digest it does not remember together, or one with no digest, every time. A file it reads must match GitHub's digest, or the release stops. A remembered team that isn't this beta's is read again before it stops the release. A memory it cannot use only means reading every file. It writes the memory anew once every earlier beta has passed;
4. reads both Beta feed addresses once and refuses, with nothing published, unless each already serves a Beta feed: `https://clawtrate.dev/updates/channel/beta/feed.json` any beta's, and the legacy `https://clawtrate.dev/updates/beta/feed.json` the same beta's, or the pinned beta's while `LEGACY_BETA_PIN` names one, as it names `0.1.1-beta.20261211.6`, the last dated beta. Before the first beta neither needs to. A beta built with this tooling reads only the first address, so the site must serve it before the beta is public. If it refuses, run `gh workflow run site.yml --repo sidebandstudio/clawtrate --ref main`, wait for the run to finish, and publish again;
5. creates the release `v<version>` as a draft prerelease titled "Clawtrate <version> Beta" with the zips, `feed.json`, `latest-mac.json`, the engine's files and, as text, the notes it checked. It requires the draft to hold exactly those files, fully uploaded, each with GitHub's SHA-256 digest of the prepared bytes, and those notes, and only then publishes it. A read of the draft that fails is made again, four reads in all, five seconds apart; nothing else is repeated, and a draft that doesn't match is refused the first time it is read. It reads the release back afterwards: it goes on only once GitHub lists it as public, and says so when the command failed but the release is public, or that the state is unconfirmed when it cannot read it;
6. downloads each public file and checks its size and SHA-512 against the record. If a download fails either check or stops early, the log gives the HTTP status when available and the number of bytes received. The script retries only that file up to three times over the next two minutes, with the same checks each time. If it still fails, the script stops before updating the feed. It never publishes the release again.
7. starts the Site workflow on `main` (`gh workflow run site.yml --ref main`), only once GitHub lists the release as public and every public file matches, and waits up to 15 minutes for `https://clawtrate.dev/updates/channel/beta/feed.json`, the address builds read, to serve the new feed, then up to 15 more for the legacy address `https://clawtrate.dev/updates/beta/feed.json`, which betas built before that folder read, to serve the same feed, or the pinned beta's while `LEGACY_BETA_PIN` names one. Pages can cache the old feed for up to ten minutes. If the workflow cannot be started, or the wait ends, the script says so: look at the Site workflow's run on `main`, start it there by hand if needed, and check the feed.

If GitHub refuses to start the workflow because the account's requests for the hour are used up, step 7 waits until GitHub takes requests again and repeats nothing else.

If the wait in step 7 ends, the release is public and the site is behind. Don't run `--publish` again: the tag exists, so it refuses. Look at the Site workflow's run on `main`. If it failed or didn't start, run `gh workflow run site.yml --repo sidebandstudio/clawtrate --ref main` and wait for it to finish. Then check that both addresses serve the new beta's feed, or the pinned beta's at the legacy address while it is pinned. If the Site workflow refuses the release, withdraw it (below).

A beta on the Beta track then finds it with Check for Updates in Settings → Updates and downloads it when the person chooses. Restart to Update installs it once the person confirms (#202 and #204, both on `main`). New installs come from the site: the download link, or the install script, which reads `latest-mac.json`.

### Withdraw a beta

```sh
pnpm release:beta --withdraw <version>
```

It makes the release a draft again and reads it back to report that GitHub lists it as a draft, or that the state is unconfirmed when it cannot read it. Once GitHub lists it as a draft, it starts the Site workflow on `main`, which deploys the feed and download page of the newest beta still published. A release changed by hand on GitHub, made a draft or deleted, changes nothing on the site until someone runs `gh workflow run site.yml --repo sidebandstudio/clawtrate --ref main`. The script first waits up to 15 minutes for the Site workflow's runs on `main` to finish, since a run that checked the release before it became a draft can still deploy its feed. It then waits up to 15 minutes, each request to the feed's own address with its own deadline and no redirect followed, and no answer that arrives after the wait counted, until the site serves the remaining beta's own `feed.json`, byte for byte by GitHub's digest of it, or, when GitHub lists no other published beta, answers that address with a 404. It then waits the same way for the legacy address to serve the same, or the pinned beta's `feed.json` while the legacy feed is pinned. It refuses to withdraw the pinned beta, a version GitHub doesn't list, and a release that isn't a prerelease, which is a Stable one, before it changes anything. It reports any other feed, the same version's included, a redirect, a failed connection, another status or a body that is not a feed, and exits 1.

Withdrawing the only published beta leaves the site as it was: with no beta to fill the download page from, the Site workflow deploys nothing, so the last deployment keeps serving the withdrawn feed and the script says so. Cut a fixed beta, or unpublish the Pages site in the repository's settings until there is one. GitHub's download addresses can keep answering from caches for a while; the signed trial is where to see how long. The app may still show the offer, and a cached download can still answer. Copies already downloaded stay on those Macs, and the engine never downgrades, so whoever installed the withdrawn beta needs a newer one: fix the problem and cut the next beta. Keep the draft as the record, and never reuse its version; the script counts drafts.

### The engine's update feed

The site also serves the engine's update feed at `https://clawtrate.dev/updates/engine/feed.json`, with its signature beside it at `feed.json.sig` and both in one file at `feed.signed`. An engine reads the one file: the site's cache keeps each file for up to ten minutes, so for that long after a release the two can come from two releases. The Site workflow takes them from the newest published beta that carries `engine-feed.json`, `engine-feed.json.sig` and the four engine tarballs. It refuses to deploy unless the signature over the feed's exact bytes verifies against a key in `packages/engine/src/update-keys.ts`, the feed is that release's version, and each tarball's address, size and SHA-256 are that release's, as GitHub lists them. It writes both files byte for byte, and `feed.signed` from them: the signature, one line break and the feed's exact bytes. With no beta that carries the engine, the site has no engine feed and deploys as before. The deploy job checks that beta is still published, as it does the Beta feeds' betas.

### The Windows feed

A Windows beta build reads its feed at `https://clawtrate.dev/updates/channel/beta/windows/feed.json`, with its signature beside it at `feed.json.sig` and both in one file at `feed.signed`. As with the engine's feed, the app reads the one file. The feed names one x64 installer, with its product, platform, track, version, address, length and SHA-512. The signature is one base64 Ed25519 signature over the feed's exact bytes, by a key in `packages/engine/src/update-keys.ts`, the same scheme as the engine's feed. A beta that ships for Windows carries four more files: the installer `Clawtrate-<version>-win-x64.exe`, `windows-feed.json`, `windows-feed.json.sig` and its upgrade trial's record, `windows-beta-trial-result.json`. `apps/desktop/packaging/windows-feed.ts` writes the feed for an installer, signs it with a key file, and checks a feed and its signature as the app would:

```sh
node apps/desktop/packaging/windows-feed.ts write Clawtrate-0.3.0-win-x64.exe 0.3.0 > windows-feed.json
node apps/desktop/packaging/windows-feed.ts check windows-feed.json windows-feed.json.sig --version 0.3.0 --installer Clawtrate-0.3.0-win-x64.exe
```

Only the release keys sign a feed the site serves, and only away from the hosted Windows build. The Site workflow serves the Windows files of the newest published beta whose four files all check out: GitHub's digest of each, the signature, the feed for that release's version, the installer's release address, size and SHA-512 against the bytes it serves, and the trial's record. A beta whose Windows files are missing or fail a check is passed over for the one before it, with its version and the reason in the log. A partial upload never stops a deploy. Neither does a file that GitHub lists and the release then says is not there: that beta is passed over too. With no such beta the site has no Windows feed, and the download page says there is no Windows installer. The deploy job checks that beta is still published, as it does the other feeds' betas. An installer replaced on the release after a deploy stays linked until the next deploy, and the app's updater refuses it.

The record must say that the trial passed, name that release's version and its installer by name, size and SHA-256, and say under `oneFeedFile` that the trial proved `feed.signed`. GitHub's provenance must say that `windows-beta-trial.yml` made exactly those bytes, on `main`, on a GitHub-hosted runner (`apps/desktop/packaging/trial-record.ts`). There is no exception for the first Windows beta.

After a trial passed, put its record on the beta's release and deploy the site. `<run>` is the trial's run and `<attempt>` the attempt that wrote the record. Do it within 90 days, while GitHub keeps the artifact:

```sh
gh run download <run> -n windows-beta-trial-result-<attempt> && gh release upload v0.3.0 windows-beta-trial-result.json
gh workflow run site.yml --ref main
```

When GitHub gives no clear answer in three tries about one of a Windows beta's four files, or about the provenance of its record, the Site workflow fails and says which. Nothing deploys, for the Mac or Windows, and the site stays as it was. Run it again with the second line above. That holds for a withdrawal too: the withdrawn beta stays on the site until a run passes. To take back a Windows beta alone, delete its record or its other Windows files from the release and run the Site workflow.

If a record says its trial passed but GitHub has a proof of neither the record nor the installer, every deploy stops until someone removes those files from the release.

These checks can't stop someone who can change `main`, and they can't see that a later trial of the same installer failed, so then the person who attaches the files has to leave them off.

### The Windows beta build

`.github/workflows/windows-beta.yml` builds the unsigned Windows x64 installer of a beta that is already published for the Mac. It runs only by hand, on GitHub-hosted runners, and publishes nothing:

```sh
gh workflow run windows-beta.yml -f tag=v0.3.0
```

The first job checks that the tag is a three-number beta tag before anything asks GitHub about it. It then reads the commit from the tag ref itself, `git/ref/tags/<tag>`, peeled through any tag object, so a branch of the same name never answers. `apps/desktop/packaging/windows-beta.ts select` checks the rest. The tag must be a published prerelease, released from that commit. Its `feed.json` and `latest-mac.json` must check out as the site checks them, its engine feed must be signed by a release key, and each file must match GitHub's digest. The release's display title is cosmetic and never read. Last, it reads the beta's Linux engine package, which must be the one the engine feed names, to see whether that engine [has apps](packaging.md#a-package-without-apps). Nothing in the package is run. The Windows build is made the same way, and the installed app is checked for it.

The build job checks out that commit on `windows-2025`. It builds with the Mac beta's release date, the engine's version, team and feed, and the Windows Beta feed as the only feed (`CLAWTRATE_NIGHTLY_UPDATE_FEED_URL`, with `CLAWTRATE_UPDATE_FEED_URL` unset). It also gives the app's own engine the address its notifications go through, `PUSH_SENDER_URL` from the workflow's own commit. It checks the installer is unsigned and that the build's receipt names that commit and that feed alone. Before it uploads the installer, it reads the packaged app and stops unless the engine there falls back to that address for its notifications (`requireSender` in `windows-beta.ts`). It also stops when it doesn't recognise the engine's code for that setting. No new installer can be built from a beta before 0.2.254, because its code doesn't take the address. The upgrade trial can still take an older installer that already exists. The build job runs the beta's own code, so it holds no permission to attest anything.

The next job downloads the installer by its artifact ID onto a runner of its own, checks its size and SHA-256 against the build's, and installs it for the current user. It starts the installed app with a data folder of its own (`e2e-packaged/windows-beta/installed.ts`). The app must say it runs that version on Beta, reading the Windows Beta feed's host alone, with its engine at the same version. Only then does a separate job download the installer by its ID again, check its bytes, and record build provenance for the `.exe` itself with `actions/attest-build-provenance`. That job runs no code from the repository.

Each attempt names its artifacts after itself (`windows-installer-<version>-<attempt>`) and leaves its own result record, the `windows-beta-result-<attempt>` artifact. The record holds the candidate and predecessor versions, the tag and its commit, and the run and attempt. Each job appears with its ID and the attempt that produced its result, so a rerun of the record job alone still names the earlier attempt's build. Each artifact appears with its ID, its digest and the job and attempt that uploaded it, checked against GitHub's own row for that ID. The record also holds what the installed app said, the installer's name, size and SHA-256, the attestation, and the five upgrade outcomes. Its outcomes stay `not-run`, so its `verdict` is `incomplete` when every job succeeded and `failed` otherwise. The upgrade trial gives the outcomes, in a record of its own.

### The Windows upgrade trial

`.github/workflows/windows-beta-trial.yml` tries a candidate that a Windows beta run built, installed, checked and attested, before the site offers it. It runs only by hand, on GitHub-hosted runners, and publishes nothing. It takes the build run and attempt, the predecessor's tag, and the staging feeds:

```sh
node apps/desktop/packaging/windows-trial.ts feeds signed --candidate Clawtrate-0.3.1-win-x64.exe --candidate-version 0.3.1 \
  --predecessor Clawtrate-0.3.0-win-x64.exe --predecessor-version 0.3.0 --release-date 2026-12-21T00:00:00.000Z
# The release service signs each of signed/candidate.json, changed-installer.json and older-version.json
# into <name>.json.sig with windows-feed.ts sign and the release key, away from GitHub.
# predecessor-run and predecessor-attempt name the predecessor's own Windows beta run. Leave both out
# when its release has the installer.
gh workflow run windows-beta-trial.yml -f build-run=<run> -f build-attempt=<attempt> -f predecessor=v0.3.0 \
  -f predecessor-run=<run> -f predecessor-attempt=<attempt> \
  -f feeds="$(node apps/desktop/packaging/windows-trial.ts bundle signed)"
```

The trial runs the real public bytes. The app gets no test key, no trial address and no switch. On each disposable runner, the hosts file sends the Windows Beta feed's host name to a local HTTPS server. A throwaway root in the machine's trusted roots signs that server's certificate. As the site does, the server has each feed with its signature beside it and both in `feed.signed`, except in `busy-upgrade`, which has no `feed.signed`. An app from v0.2.245 on must read `feed.signed` alone, and in `busy-upgrade` the other two after a 404 for it. An older app must read the other two and never ask for `feed.signed`. Each case's record says under `feedRead` which files the app read and why, and whether that proves the one file (`e2e-packaged/windows-beta/staging.ts`). The app reads its compiled feed address, trusts the system's store as Windows builds do for a signed feed (`docs/decisions.md`, "What the download checks"), and checks each feed against its release keys. Each staging feed names its installer in a folder of its own under `/windows-trial/` on the feed's host, which the live site never serves.

The first job checks the inputs before any request names them. It takes the candidate from the build run's record, which must be a run of `windows-beta.yml` on `main` whose installed app checked out. It downloads the installer by its artifact ID and checks it against the record's digests and GitHub's. It verifies the installer's provenance with `gh attestation verify`, requiring this workflow on `main` and a GitHub-hosted runner. The predecessor must be a published beta. Its installer comes from its release, or for a private predecessor from its own build run, checked the same way. The staging feeds must be signed by a release key, readable by the app from the feed's address, and must name their staging folders, their versions and those installers' sizes and SHA-512s. A candidate that is not newer than its predecessor is refused.

Five jobs then each run one case on a runner of their own with `e2e-packaged/windows-beta/trial.ts`. Before it changes anything, the trial requires a GitHub-hosted Windows runner with its folders inside the runner's temporary folder. The runner must hold nothing of Clawtrate's: no ordinary data folder, background engine folder or trial data folder, no private data folder in this run's or the account's temporary folder, no uninstall entry for the user or the machine, and no running app. A link or a junction counts as something there. Each start of the trial's own names a data folder and opens a debugging port, so its engine runs the scripted agent and no agent program runs. Each case makes a bot with its main task and a second task, each with a message answered.

- `idle-upgrade` and `busy-upgrade`: the installed predecessor is offered the candidate, downloads and checks it, and restarts into it from the window's own Restart, the busy one with a run going. A predecessor that asks before a restart stops a bot must ask about that run, and the trial presses Quit and stop. One from before that question, and any idle one, must ask nothing. The trial reads from the installed predecessor's own files which it is (`e2e-packaged/windows-beta/quit-question.ts`). The installer reopens the app with `--updated` alone, as a person's own start, and such a start keeps the account's ordinary data folder. So these cases seed that folder of the runner's disposable account, which must not exist before the trial, and start the predecessor with no automation marker in its environment for the installer to pass on.
  - The installer's start, a second open and a later open are a person's own starts. The trial scripts none of them, so their engine would run a real agent program. The trial attaches nothing to them, sends no message and starts no sign-in, connection or pairing there. It reads their windows through Windows and UI Automation by process ID (`e2e-packaged/windows-beta/first-window.ts`) and presses only the bot's row and the task's row. In the busy case the run's message reached the scripted agent before the update, so the engine ends that run at the restart instead of carrying it on.
  - Before the trial starts anything of its own, it reads the window the installer opened. Its process must be the installed executable started with `--updated` alone, named by its ID and start time. Its window must be the app's one window, answering, with no dialog beside it, owned by it or in its page. That process alone must hold the ordinary data folder's lock, and the window must show the bot. A press on the bot's row must land and show its second task, and a press on that task's row must land and show its messages. Something that already showed passes no step without its press. In the busy case, below the message whose run was going, the task must say how the restart ended that run: `<bot> couldn't continue after the engine restarted.`, or `<bot> stopped when Clawtrate restarted.` as an earlier engine says it. The run's own words from before the update, or a run picked up again, fail the case.
  - A second open while that window runs must start, end by itself with exit code 0 and leave the first window the app's one main process, still answering and holding the folder alone. The trial asks the window to close only while its ID and start time still name it, and the app must quit. A later open as a person opens the app must pass the same reading. None of these starts may leave a private data folder.
  - A start of the trial's own on the same folder must then find the candidate on Beta at its version with its engine at the same version, with the same bot, tasks and messages. Below the busy run's message, the task must say that the run couldn't continue or stopped at the restart, and the bot must still answer in its main task.
- `changed-installer-refused`: the candidate's signed feed is served with an installer of the same size and one byte changed. It must be refused for its digest before anything installs.
- `bad-signature-refused`: the candidate's feed is served with a byte its signature does not cover. It must be refused before any installer is fetched.
- `older-version-refused`: the installed candidate is offered the predecessor and must offer nothing.

After each refusal, the installed version must be unchanged and the app must start again with its data and answer a message.

The trial stops a process only while Node still holds its own start open, or through a handle on an app process whose ID and start time still name it. When PowerShell fails, it stops nothing. A case's record and log hold no command line, and only short window texts that can't be a path or an address. Each case leaves its own artifact, `windows-trial-<case>-<attempt>`. The `record` job writes `windows-beta-trial-result-<attempt>`. It names the candidate's build run, record, installer and artifact, the predecessor and its source, the staging feeds' digests, and each case's outcome from its newest attempt with the job and artifact that gave it. Its `verdict` is `passed` only when the builds and feeds checked out and all five cases passed. Its `oneFeedFile` is `proven` only when the four cases whose server has `feed.signed` each passed with an app that read it. Then the last job, `attest`, which runs only for a passed record and runs no code from the repository, downloads the record by its artifact ID, checks its bytes and records GitHub's provenance for it. The site serves the beta only with that record on its release ([The Windows feed](#the-windows-feed)).

The Linux tests run the first-window reading against made-up looks and check the trial's scripts as text. `apps/desktop/test/windows-trial-native.test.ts` runs the reading in Windows PowerShell 5.1 against Electron windows of its own, and presses Quit and stop in a message box like the app's, only on a GitHub-hosted Windows runner and only when `CLAWTRATE_WINDOWS_TRIAL_NATIVE_TESTS=1` asks. Until those checks and a trial pass on Windows, Windows has not shown that UI Automation presses the rail's rows, which also open a menu, that the Restart Manager names the app as its lock's holder, that dialogs owned by the window or drawn in its page are found, or that the installer starts the app with exactly `--updated`.

The first Windows beta has no public predecessor. Its trial starts from a private build of an earlier published beta, made by `windows-beta.yml` like any other and never attached to a release. Both builds must come from tags that already carry the Windows updater's signed-feed install and its trust in the system's store for signed answers. Only builds from v0.2.245 on prove `feed.signed`, so the trial of a build the site is to offer needs a predecessor from v0.2.245 on. The site passes over a beta whose trial did not prove it.

### The Linux beta build

`.github/workflows/linux-beta.yml` builds the Linux packages of a beta that is already published for the Mac: one `.deb` for amd64 and one for arm64. It runs only by hand, on GitHub-hosted runners, and publishes nothing:

```sh
gh workflow run linux-beta.yml -f tag=v0.3.0
```

The first job checks the tag and the release as the Windows beta build does, with `apps/desktop/packaging/linux-beta.ts`. It also reads `apps/desktop/package.json` at the tag's commit. A commit with no `package:linux` script has no Linux packaging, so the job refuses its beta and asks for one made from a commit that has it.

The build job checks out that commit on `ubuntu-24.04` and runs its `package:linux` script once, for both architectures. It builds with the beta's version, the Mac beta's release date, the engine's version, team and feed, and the Linux Beta feed, `https://clawtrate.dev/updates/channel/beta/linux/feed.json`, as the only feed (`CLAWTRATE_NIGHTLY_UPDATE_FEED_URL`, with `CLAWTRATE_UPDATE_FEED_URL` unset). As the Windows build does, it gives the app's own engine `PUSH_SENDER_URL` from the workflow's own commit as the address its notifications go through. Then `linux-beta.ts packages`, taken from the workflow's own commit, requires exactly one package for each architecture, named `clawtrate_<version>_<arch>.deb`. Each must be the `clawtrate` package at the beta's version, and its app archive must hold the Linux Beta feed's address. The engine in that archive must fall back to the notification address, read as `requireSender` in `windows-beta.ts` reads the Windows app. Where the commit has `apps/desktop/packaging/deb-check.ts`, `linux-beta-deb-check.ts` runs that check's `checkDeb` on each package with its architecture, and any problem stops the build. Where the commit has none, the job says so. The build job runs the beta's own code, so it holds no permission to attest anything.

Two jobs, on `ubuntu-24.04` and `ubuntu-24.04-arm`, each download the packages by their artifact ID and check their own package's size and SHA-256 against the build's. Each installs its package with apt, as a person does. It reads the package's menu entry, `clawtrate.desktop`, which must start `/opt/Clawtrate/clawtrate` with no switch that turns a sandbox off, and starts the app with that entry's words, a data folder of its own and a debugging port, under Xvfb (`e2e-packaged/linux-beta/installed.ts`). What the app said is kept as the `linux-installed-<arch>-<attempt>` artifact, also when the check fails. A start with a debugging port is automated, so its engine runs the scripted agent and no agent program runs. dpkg must list the package for that architecture. The app must say it runs that version on Beta, reading the Linux Beta feed's host alone, built from the tag's commit, with its engine at the same version. dpkg must list the program and the menu entry among the package's files. Read from outside the app, the kernel must show each of its renderers under a seccomp filter in a PID namespace of its own, and no process of the app may run with `--no-sandbox`. The check refuses to run anywhere but a GitHub-hosted Linux runner, which is discarded afterwards. Only then does a separate job download the packages by their ID again, check their bytes, and record build provenance for the two `.deb` files with `actions/attest-build-provenance`. That job runs no code from the repository.

Each attempt names its artifacts after itself (`linux-packages-<version>-<attempt>`) and leaves its own result record, the `linux-beta-result-<attempt>` artifact. As the Windows record does, it names the tag and its commit, the run and attempt, each job with the attempt that produced its result, and the packages' artifact with its ID and digest. It also holds each package's name, size, SHA-256 and SHA-512, whether the beta's deb-check `passed` or its commit has none (`absent`), what each installed app said, and the attestation. Its `verdict` is `passed` only when every job succeeded and both installed apps checked out, and `failed` otherwise. The site offers the packages only once [their upgrade trial](#the-linux-upgrade-trial) has passed.

### The Linux feed

A Linux beta build reads its feed at `https://clawtrate.dev/updates/channel/beta/linux/feed.json`, with its signature beside it at `feed.json.sig` and both in one file at `feed.signed`. The app reads the one file and only says that a new version exists: the person installs the new package from the download page ([Updates on Linux](../decisions.md#updates-on-linux)). The feed names a `.deb` for each of amd64 and arm64 (`linux-x64` and `linux-arm64`), with its product, the `linux` platform, track, version and each package's address, length and SHA-512. It is signed as the Windows feed is, by a key in `packages/engine/src/update-keys.ts`. A beta that ships for Linux carries five more files: the packages `clawtrate_<version>_amd64.deb` and `clawtrate_<version>_arm64.deb`, `linux-feed.json`, `linux-feed.json.sig` and its upgrade trial's record, `linux-beta-trial-result.json`. `apps/desktop/packaging/linux-feed.ts` writes the feed for the two packages, signs it with a key file, and checks a feed and its signature as a Linux build would:

```sh
node apps/desktop/packaging/linux-feed.ts write clawtrate_0.3.1_amd64.deb clawtrate_0.3.1_arm64.deb 0.3.1 > linux-feed.json
# The release service signs linux-feed.json into linux-feed.json.sig with linux-feed.ts sign and the
# release key, away from GitHub.
node apps/desktop/packaging/linux-feed.ts check linux-feed.json linux-feed.json.sig --version 0.3.1 \
  --package clawtrate_0.3.1_amd64.deb --package clawtrate_0.3.1_arm64.deb
```

Take the packages from the Linux beta run whose trial passed, as its record names them, never from a build of your own. The site offers no Linux beta yet: `LINUX_PUBLISHED` in `apps/desktop/packaging/site-feed.ts` is off, so the Site workflow serves no Linux feed and the download page for Linux says there is no Linux app, whatever the releases carry. A beta's Linux packages can still be built, signed, tried and uploaded. Once it is decided that there will be a Linux download, a reviewed change turns `LINUX_PUBLISHED` on. From then on, the Site workflow serves the Linux files of the newest published beta whose files all check out, as it does the Windows ones: GitHub's digest of each, the signature, the feed for that release's version, each package's release address, size and SHA-512 against the bytes it serves, and the trial's record. The record must say that a Linux trial passed and name that release's version and its two packages by name, size and SHA-256, and GitHub's provenance must say that `linux-beta-trial.yml` made exactly those bytes, on `main`, on a GitHub-hosted runner (`apps/desktop/packaging/trial-record.ts`). A beta whose Linux files fall short is passed over for the one before it, and with no such beta the site has no Linux feed. The download page for Linux names the served beta's packages, or says there is no Linux app (`fillLinuxPage` in `apps/desktop/packaging/site-feed.ts`). No clear answer from GitHub stops the deploy, as for Windows. To take back a Linux beta alone, delete its record or its other Linux files from the release and run the Site workflow.

After a trial passed, put the packages, the feed, its signature and the record on the beta's release, and deploy the site. `<run>` is the trial's run and `<attempt>` the attempt that wrote the record. Do it within 90 days, while GitHub keeps the artifact:

```sh
gh run download <run> -n linux-beta-trial-result-<attempt>
gh release upload v0.3.1 clawtrate_0.3.1_amd64.deb clawtrate_0.3.1_arm64.deb linux-feed.json linux-feed.json.sig linux-beta-trial-result.json
gh workflow run site.yml --ref main
```

The release candidate workflow has no Linux job yet.

### The Linux upgrade trial

`.github/workflows/linux-beta-trial.yml` tries the two packages a Linux beta run built, installed, checked and attested, before the site offers them. It runs only by hand, on GitHub-hosted runners, and publishes nothing. It takes the build run and attempt, the predecessor's tag and, for a predecessor that no release carries, its own build run, and the staging feeds:

```sh
node apps/desktop/packaging/linux-trial.ts feeds signed \
  --candidate clawtrate_0.3.1_amd64.deb --candidate clawtrate_0.3.1_arm64.deb --candidate-version 0.3.1 \
  --predecessor clawtrate_0.3.0_amd64.deb --predecessor clawtrate_0.3.0_arm64.deb --predecessor-version 0.3.0 \
  --release-date 2026-12-21T00:00:00.000Z
# The release service signs signed/candidate.json and signed/older-version.json into <name>.json.sig
# with linux-feed.ts sign and the release key, away from GitHub.
gh workflow run linux-beta-trial.yml -f build-run=<run> -f build-attempt=<attempt> -f predecessor=v0.3.0 \
  [-f predecessor-run=<run> -f predecessor-attempt=<attempt>] \
  -f feeds="$(node apps/desktop/packaging/linux-trial.ts bundle signed)"
```

The first job checks the inputs before any request names them. It takes the candidate from the build run's record, which must be a passed run of `linux-beta.yml` on `main` (`.github/scripts/linux-trial-build.sh`). It downloads the packages by their artifact ID, checks them against the record's digests and GitHub's, and verifies each package's provenance with `gh attestation verify`, requiring that workflow on `main` and a GitHub-hosted runner. The predecessor must be a published beta. Its packages come from its release, or from its own build run, checked the same way. The staging feeds must be signed by a release key, readable by a Linux build from the feed's address, and must name their staging folders under `/linux-trial/`, their versions and those packages' sizes and SHA-512s. A candidate that is not newer than its predecessor is refused.

Six jobs then each run one case on a runner of their own, each case on `ubuntu-24.04` for amd64 and `ubuntu-24.04-arm` for arm64, with `e2e-packaged/linux-beta/trial.ts` under Xvfb. The trial runs the real public bytes, and the app gets no test key, no trial address and no switch. On each discarded runner, `/etc/hosts` sends the Linux Beta feed's host name to a local HTTPS server, and a throwaway root added with `update-ca-certificates` signs that server's certificate, which the app trusts through the system's store. As the site does, the server has the feed with its signature beside it and both in `feed.signed`, and the app must read `feed.signed` alone. Before it changes anything, the trial requires a GitHub-hosted Linux runner of the processor named, with its folders inside the runner's temporary folder and no Clawtrate package, program or trial data folder. The trial starts the app with a data folder of its own and a debugging port, so its engine runs the scripted agent and no agent program runs. It stops only the process group of the app it started, by its ID. Each case makes a bot with its main task and a second task, each with a message answered.

- `upgrade`: apt installs the predecessor. It is offered the candidate from its signed feed and offers no download and no restart. Once it has quit, `apt-get install` installs the candidate over it, as a person does from the download page. The app must then start as the candidate on Beta with its engine at the same version, with the same bot, tasks and messages, and still answer.
- `bad-signature-refused`: the predecessor is offered the candidate's feed with a byte its signature does not cover, and must refuse it.
- `older-version-refused`: the installed candidate is offered the predecessor and must offer nothing.

After each refusal, the installed package must be unchanged and the app must start again with its data and answer a message. Each case leaves its own artifact, `linux-trial-<case>-<arch>-<attempt>`. The `record` job writes `linux-beta-trial-result-<attempt>`, which names the platform, the candidate's build run and attempt, its packages and their artifact, the predecessor and its source, the staging feeds' digests, and each case's outcome on each processor from its newest attempt. Its `verdict` is `passed` only when the builds and feeds checked out and all six passed. Then the last job, `attest`, which runs only for a passed record and runs no code from the repository, records GitHub's provenance for it. The site serves the beta only with that record on its release ([The Linux feed](#the-linux-feed)).

The first Linux beta has no public predecessor, so its trial starts from the Linux build of an earlier published beta, made by `linux-beta.yml` like any other and never attached to a release. Both must come from commits whose Linux build reads its signed feed. The unit tests check the feed tooling, the staging feeds, the build and result records and the workflow's shape. The trial itself runs only on GitHub's runners.

### What's new on the download page

The site writes the lists to `whats-new.json` beside each Beta feed. It leaves off the closing pull request numbers in that file and keeps the links on the download page. When someone checks for an update, Settings → Updates reads the file to show what the offered build and any skipped ones add.

The download page lists what each of the newest betas added, in a section a visitor opens. It reads that from each release's page on GitHub: the last line reading `What's new:` and the `- ` lines after it, so the list goes at the end of the notes. `pnpm release:beta` does not write that list, so whoever publishes a beta adds it to the release's notes afterwards (one line per change a person would notice, ending with the pull request's number as `(#123)`; at most 30 lines of at most 200 characters are read), then runs `gh workflow run site.yml --ref main` so the page is assembled again. A release with no such list is left off the page.

### Rolling back after the credentials move

The first release with secure storage moves each data folder's device key and tokens into `credentials.bin` ([decisions.md](../decisions.md), "Rolling back after the move"). From that release on, a rollback is a newer signed build that reads that record; never reinstall an earlier build over a person's data folder. To run an earlier build for comparison, give it a separate, disposable data folder.

### What only a signed build shows

The tests and the unsigned launch check show the release files, the redirect rule and that a newer build opens the same data folder, device key and saved connection. Two consecutive Developer ID beta builds are needed to show that Squirrel.Mac accepts the successor's designated requirement and hands the app over, and that the person's pairing and tasks are there after the real restart. That is the owner's trial.

### Check that the previous release updates in place

The [Real update](../../.github/workflows/real-update.yml) workflow runs a real signed release through a whole update on GitHub-hosted Macs that are discarded afterwards: macOS 15, the newest generally available image and the newest preview image. It installs the previous release into `/Applications` as `install.sh` does, opens it through Launch Services in the ordinary data folder, where the updated app opens too, and drives Settings → Updates over the Chrome DevTools protocol ([check.ts](../../e2e-packaged/real-update/check.ts)): check, download, inspection, Restart to Update. An image passes only when the system updater replaced the bundle with the candidate, that copy's signature meets the previous release's designated requirement, the app that reopens runs the replacement's code (its CDHash matches the installed bundle's), and that app has its window open again within 30 seconds. The window counts only when the window server lists it on screen for the reopened app's own process, at the ordinary window level and at least 400 by 300; the check touches nothing in the app before it looks.

One more macOS 15 Mac (`macos-15-window-closed`) closes the window with File › Close Window before the restart. It passes only when the updated app runs without a window for the same 30 seconds, with its Dock icon as it was. Its result has a line of its own in the summary. When the update went through and only the window or the Dock icon isn't as it was, the image is `failed` with `"warning": true`: the run's verdict leaves it out, its conclusion stays green, its page shows a warning with the outcome, and releases go on, since nobody is kept on an old version. Any other failure on this Mac, no result included, counts as one on a release image does. It can't pass from a release before [#5142](https://github.com/sidebandstudio/clawtrate/pull/5142) to one with it: the new version ignores the older one's note, so the window opens.

Never run `check.ts` on a person's Mac: the app writes to the login keychain and replaces itself.

```sh
gh workflow run real-update.yml -f previous=<the release before> -f candidate=<the release just published>
```

Both inputs are optional: empty ones take the two newest published releases. The app reads the live Beta feed, so the candidate must be what the feed offers when each image checks. Which feed address the run exercises depends only on `previous`: a beta built before `updates/channel/beta/` reads the legacy `updates/beta/`, and a later one reads the new folder.

Each image ends with one of three verdicts, and so does the run ([verdict.ts](../../e2e-packaged/real-update/verdict.ts)):

- **passed**: the image updated in place.
- **failed**: it didn't: no offer, an offer without a version or of an older version than the candidate, a refused inspection, no restart offered, or a replacement that doesn't meet the checks above; no window within the 30 seconds, where the previous release had one open, and `outcome` then lists what was on screen and of which process; also an image that left no result, such as one cancelled or timed out before the check finished.
- **inconclusive**: the run couldn't tell. Either the windows on screen couldn't be listed, the previous release had no window open before the restart or its window couldn't be closed, the Dock icon couldn't be read, or the new one opened in another data folder; `outcome` says which. Or the feed offered a newer release than the candidate, so the run couldn't test it. That happens when a release is published while the run goes, or when the feed has moved past an explicit `candidate`. The run page shows a warning for it. It is never a pass. Run the check again, with the versions the feed now offers.

The run is failed if any image failed without being a warning, otherwise inconclusive if any image was, otherwise passed. Its conclusion is red only when it failed, so read the verdict from the `real-update-summary` artifact, `real-update-summary.json`:

```json
{
  "previous": "0.1.1-beta.20261123.6",
  "candidate": "0.1.1-beta.20261123.7",
  "verdict": "passed",
  "passed": true,
  "images": {
    "macos-15": {
      "verdict": "passed",
      "passed": true,
      "warning": false,
      "outcome": "updated in place",
      "system": "15.7.2",
      "offered": "0.1.1-beta.20261123.7",
      "installed": "0.1.1-beta.20261123.7",
      "install": { "kind": "restart-available", "offerId": "…" }
    }
  }
}
```

`images` has one entry per image (`macos-15`, `macos-26`, `xcode-27`) and one for the closed window (`macos-15-window-closed`), so a caller can weigh the preview image and the closed window apart. The run's step summary gives the same answer in one line for each, which says whether the window was open or closed. Each image's own artifact holds `result.json` with every snapshot, the running app's signature as the update helper reads it ([running-signature-probe.m](../../e2e-packaged/real-update/running-signature-probe.m)), how each helper process ended, the unified log and any crash report.

**For the release job.** Read `real-update-summary.json`, never the run's conclusion, because an inconclusive run is green.

- **Pause releases** when a release image (`macos-15`, `macos-26`) `failed`, when `macos-15-window-closed` `failed` without `warning`, when a verdict is anything other than the three values above, and when the run has no `real-update-summary` artifact (the `versions` job failed, or the run was cancelled before its summary). A failure on the preview image alone (`xcode-27`) is a warning, not a pause.
- **A release counts as checked** when at least one release image `passed` and no release image `failed`, whatever the run's own `verdict` and whatever the preview image did. An image that started after a newer release was published ends `inconclusive`, which says nothing against an image that passed.
- **A release with no passing release image** isn't recorded as checked, and isn't a reason to pause by itself. A release counts here when its check was started or couldn't be started; one from before the check existed doesn't. After three such releases in a row, hold the next release until the newest one's check has a passing or failing release image. Nothing newer is published in that time, so the images still waiting are offered the candidate.
- **The hold always waits on a check.** If the newest release's check never completed and none is running, dispatch a new one for it, with the release before it as `previous`, and hold on that. If its check completed with every release image inconclusive, whatever the preview image did, the feed offers something newer than the release job knows of: don't hold, and log a warning.
- **A release asked for by name**, a named commit or a forced release, skips the hold. It skips neither a pause nor the wait for a running check.
- **A run that hasn't finished** when the release job stops waiting is read when it does finish, for up to 24 hours: a late pass still counts, and a late failure still pauses.
- **Pass `previous` and `candidate` explicitly**, so that a release published before the `versions` job starts can't change the pair.

It can pass only when the previous release has the fix for [#383](https://github.com/sidebandstudio/clawtrate/issues/383): every earlier build fails at inspection, which is what the check showed on macOS 26 with `0.1.1-beta.20261122.4`. So it is meaningful from the second release after that fix.

The app reads only the update source compiled into it, over HTTPS checked against the roots bundled with it, so a released build can be offered only what the live Beta feed offers. The check therefore runs right after `--publish`, not before it. A failure there on a release image (`macos-15`, `macos-26`) pauses releases, and the release job withdraws nothing itself: its pause message names the version, the failed images and the run. A person or an agent then reads the run and withdraws the beta (above) when it shows that the previous beta really can't update to it, because a failure can be the check's or the runner's and not the build's, and withdrawing changes what every installed copy is offered. A failure on the preview image alone is the warning described above. A preview image is not the newest macOS a person may run, and a hosted Mac is not a person's Mac: if the check passes and a person's Mac still fails, Settings → Updates shows why the inspection failed, and "Copy details" gives the record for the issue.

### Check that the engine updates itself from the app

The [Engine real update](../../.github/workflows/engine-real-update.yml) workflow runs when a release is published. On GitHub-hosted Macs that are discarded afterwards, each with a user of its own and so its own `dev.clawtrate.engine`, it installs the release before's engine as a service in `~/.clawtrate-engine`, pairs a device session with it, makes a bot and a task, and updates it to the release just published through the two calls a paired app makes, `engine.update.check` and `engine.update` ([check.ts](../../e2e-packaged/engine-real-update/check.ts)). It runs two rounds, each on a Mac of its own: `idle`, with nothing running, and `busy`, with a turn running on a stand-in for `codex app-server` ([fake-codex.mjs](../../e2e-packaged/engine-real-update/fake-codex.mjs)), where `engine.update` must first refuse `turns-running` (the app's "Update when it finishes / Update now") and then go with `now`. The round watches the service from the update's start until the updater is done: its lock (`program/.update.lock`) let go and no `update-switch.json` or `update-back.json` left in the home, since an updater still watching the new version can send the engine back. A round passes only when the updater is done within 10 minutes, the service was loaded at every look, and the engine then runs on the new version, with `current` naming it, and the same device session reads the bot, the task and its runs back. The round's `timings` say when the new version first ran and when the updater was done. Never run `check.ts` on a person's Mac: it installs, replaces and removes the engine's service.

```sh
gh workflow run engine-real-update.yml -f previous=<the release before> -f candidate=<the release just published>
```

Each round's verdict is `passed`, `failed`, `inconclusive` (the feed offered a newer release than the candidate) or `skipped`: the release before has the calls switched off, as the one before the first release with them on does, so there is nothing to update from with them, and the round says so in its log. The run fails only when a round failed or left no result; read the verdict from the `engine-real-update-summary` artifact. The summary reads each round's result by the artifact ID its job gave, so a round run again is read from its own attempt, never from the earlier attempt's artifact of the same name ([summary.ts](../../e2e-packaged/engine-real-update/summary.ts)). The busy round waits for the feed's offer before it starts its turn, as a release just published can take minutes to reach the feed. An update that ends without the new version ends its round at once, with the updater's own reason. Only when the feed and its signature don't go together yet does the round press again, for up to twelve minutes. A pull request that changes the workflow or its check runs it against the two newest releases with `-f stand_in=true`: an engine with the calls off is updated by the commands the calls run, `clawtrate-engine update [--check] --json` in a session of its own, which must end updated to the new version. Such a pass says "stand-in: `clawtrate-engine update` commands", never that it went through the app's calls.

### Check an update beside a background engine

The [Background update](../../.github/workflows/background-update.yml) workflow checks that a Mac app connected to the engine in the background of the same Mac updates itself and comes back on that engine. It is started by hand only, with two published versions, and nothing waits for it. On GitHub-hosted Macs that are discarded afterwards, it installs the first version's engine as a service with a stand-in for `codex app-server` ([stand-in-codex.mjs](../../e2e-packaged/background-update/stand-in-codex.mjs)), and opens the first version's app through Launch Services on its ordinary data folder ([check.ts](../../e2e-packaged/background-update/check.ts)). A second device, a connection of the check's own on the same Mac, makes a bot and a chat. The check then presses the app's own Update button, Download and Restart. When the first version updates with one press, it opens "Update available", waits until the panel offers the second version for the app and the engine, and presses Update. Never run `check.ts` on a person's Mac: it installs a service, writes to the keychain and replaces the app.

```sh
gh workflow run background-update.yml -f from=<version> -f to=<version>
```

It runs two rounds, each on a Mac of its own. In `first`, the app connects by itself as the engine's first device. In `let-in`, that connection is ended, Connect again is pressed in the app, and the second device says yes. A round passes only when all of this holds after the update ([verdict.ts](../../e2e-packaged/background-update/verdict.ts)):

- The app is the second version, signed as the one before, and runs the installed copy's code.
- Its window was open again before the check pressed or read anything.
- It is connected to the same engine as the same device, with no engine of its own.
- The same bot and chat are in the engine's record and in the window.
- No question is on the screen, the app's or macOS's.
- One copy of the app runs, with no process left from before.
- The engine's process never stopped, and it still has its version. When the first version updates with one press, the engine is the second version instead, and still the same engine.

A round fails, and says that it wasn't checked, when the first version gave it nothing to check. It also fails when the app is offered another version than the second. The run passes only when both rounds do. While `JOINS_THIS_MAC` ([mode.ts](../../apps/desktop/src/engine/mode.ts)) is off, no app joins that engine, so both rounds end as not checked and only a rehearsal has something to try. The `background-update-summary` artifact holds the answer, with the macOS each round ran on.

`-f rehearse=true` tries only the update and the presses, in one round. Its app has an engine of its own, so the one in the background never stops. It has no bots and opens on the welcome page, so the check presses Skip for now there, before the update and after it. Its verdict is `rehearsed`, never `passed`.

### The owner's signed trial

**Mac, Apple silicon and Intel.** On each architecture use two consecutive Developer ID-signed, notarized builds and their exact ZIPs on an isolated feed. Inspect the designated requirement and full version in each signed bundle. Test both allowed track transitions. Try an unsigned or ad hoc app, another signer, an unsafe or different archive, another architecture, another product and an older or unrelated same-identity release. Observe ShipIt state during Check, Download and an ordinary quit before Restart. None should stage an update. After confirmed Restart, record loopback requests, ATS and proxy behavior, listener closure, OS security-service traffic and the order of staging. Exercise quit during stage, helper error and retry, canceled authorization and supported writable and protected installation locations. Complete a restart and check data preservation. Independently compare intended and installed bundle identities. Confirm that Clawtrate reports only the version it actually reads after relaunch.

**Windows x64.** Prepare consecutive signed builds for a controlled trial of the currently gated path. Derive `CLAWTRATE_WINDOWS_UPDATE_CERT_SHA256` from the actual signing leaf's DER bytes and independently compare the pin, product, setup marker and full Stable and Beta versions on both releases. Establish cache-only trust on a fresh trial machine with warm and empty chain and revocation caches. Include timestamped, expired, revoked, wrong-leaf, other-product and older signed inputs. Exercise long, short and volume paths, a custom location with spaces and ordinary special characters, both registrations and coexisting installations. Verify per-user handoff and refusal of unproved elevated modes. Before enabling any elevated mode, establish exact package sharing, loader, overlay and embedded payload reads throughout elevation, including refusal or canceled UAC. Prove that a failed start or blocked quit leaves other installations and processes alone. Record exit order, one handoff, independent OS egress, final location, preserved app data and the newly running version. Keep the Windows tracks closed pending the results.

## Release candidates

**In-place installation (#202) and the Restart screen (#204) are on `main`.** Keep Stable and Windows closed until the signed upgrade trial passes on all three systems. The Mac beta above is published with the owner's authorization, and its first two signed builds are its trial.

## Make a candidate

Stable and Beta each have a fixed feed. Stable uses `X.Y.Z`. A candidate is never published, so its Beta version keeps the dated form, which names its track by its shape: it takes the checked-in desktop version, increments its patch and appends the UTC day and numeric workflow run. For example, from `0.2.0`, run 9 on December 11, 2026 gives `0.2.1-beta.20261211.9`. Run 10 follows it. Both precede `0.2.1`. Published betas have three numbers (`pnpm release:beta`, above). A selected ref can have an old base. Check its version against the actual feeds.

The Windows packager wraps its x64 app in a 32-bit NSIS installer. Before upload, the Windows job reads the PE header of `apps/desktop/dist/win-unpacked/Clawtrate.exe` and requires AMD64. It records that observation alongside the installer.

1. In Actions, choose **Desktop release candidate**, **Run workflow** and a reviewed source ref. Select `stable` and enter the exact version, or select `beta` and leave the version blank. The workflow passes the Beta track on as `nightly`, its identifier in the code. Rerunning failed jobs keeps a successful version selection. Rerunning all jobs selects a new epoch and can change the beta's date after UTC midnight. Start a fresh dispatch for a new candidate and retain its source commit and epoch.
2. A successful workflow retains `candidate-<version>` for three days. It contains two Mac ZIPs, a Windows installer, three build records, `update-feed.json` and `release-plan.json`. The native jobs check the staged Mac apps for ad hoc signatures and Windows for an unsigned installer before retention. The assembly job matches its files to those native jobs' checksums.
3. Read the verdict. **Refused** lists inconsistencies. **Complete and consistent** means the file names, file structures, architecture headers, sizes and hashes match, and the recorded build settings agree. The Mac check reads the executable named in the outer app's Info.plist. The plan checks for Windows PE executable structure. The owner's Windows check establishes that the file is the expected installer and that it installs the intended x64 app. When present, the Windows build record attributes the unpacked app's architecture to the build job. That observation has no effect on the verdict. Signing is **not checked by this plan**. A build record can be edited.

Use Node 26, Python 3 and a checkout with `pnpm install --frozen-lockfile`. To recheck the retained files, take the full source commit from the workflow run and the UTC build date from the retained plan. The workflow uses `https://updates.example/stable/feed.json` and `https://updates.example/nightly/feed.json`. Set `TRACK_URL` to the chosen track's build address and `OTHER_URL` to the other address, or `-` if absent.

```sh
node apps/desktop/packaging/release-plan.ts check candidate "$TRACK" "$VERSION" "$COMMIT" "$BUILD_DATE" "$TRACK_URL" "$OTHER_URL"
```

Exit 0 means complete and consistent. Exit 1 means refusal or an error reading or writing the candidate. Without comparison feeds the plan reports that the version was not compared with any published release.

## Owner procedure

### Choose the host, version and identities

1. Choose a direct HTTPS host and approve its costs. Use distinct fixed feeds such as `/stable/feed.json` and `/beta/feed.json`. Store binaries in a version folder beside their feed, for example `/stable/0.1.1/Clawtrate-0.1.1-mac-arm64.zip`. The plan's local check of the address's form requires canonical unescaped paths and a distinct URL for each configured track. Both addresses, including an absent one, are compared across build records. Verify separately that the host answers, the TLS certificate is trusted by the app, and the bytes served match. The feed and its files must return HTTP 200 on the same origin and port without credentials or redirects. Ordinary GitHub Release download URLs redirect. Configure the feed and CDN to bypass caching or revalidate on every request.
2. Save a local copy of each feed currently served and keep a private release history. After withdrawal the current feed alone cannot tell you the highest version ever offered. Choose a new version above the versions it supersedes, including the withdrawn version. Never reuse a published version or object name. Keep betas between the last stable and the next intended stable.
3. Prepare the same trusted signing identities used for the preceding build. On Mac, use a Developer ID Application certificate in `CSC_LINK` with `CSC_KEY_PASSWORD`, or an identity in `CSC_NAME`. For notarization, use `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`, or `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`, or `APPLE_KEYCHAIN_PROFILE` with optional `APPLE_KEYCHAIN`. On Windows use `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`, or `CSC_LINK` and `CSC_KEY_PASSWORD`. Keep credentials and signed build logs on private builders. See [Packaging](packaging.md#signing-and-notarizing).

### Build and verify the exact bytes

On both native builders use fresh checkouts of the approved commit. Install dependencies and set the same `SOURCE_DATE_EPOCH` (whole UTC seconds), `CLAWTRATE_UPDATE_FEED_URL` and `CLAWTRATE_NIGHTLY_UPDATE_FEED_URL`. Preserve the epoch selected for the candidate. For a beta, its UTC day must match the version. Run `node apps/desktop/packaging/candidate-build.ts staging <version>` from each checkout root. Copy both folders' contents into one fresh `candidate` directory. Set `BUILD_DATE` to the epoch in UTC ISO format with milliseconds.

Pass paths to the saved current feeds, selected track first, other track second. Use `-` for a track with no previous feed. The comparison runs offline. Investigate every refusal and check the private release history before uploading.

```sh
node apps/desktop/packaging/release-plan.ts assemble candidate "$TRACK" "$VERSION" "$COMMIT" "$BUILD_DATE" "$TRACK_URL" "$OTHER_URL" "$CURRENT_FEED" "$OTHER_FEED"
```

On Apple silicon and Intel Mac, extract each final ZIP, verify its bundle ID, internal version, architecture, Developer ID signature, expected team and stapled notarization ticket against the intended release. On Windows verify the final installer's Authenticode trust and expected publisher. Inspect the installed app's identity, internal version and x64 executable. Recheck the digests after transferring the files.

### Trial on an isolated feed

Use a separate HTTPS endpoint to exercise the chosen track on the trial machines. Restrict network access to those machines and serve the feed and files directly, without HTTP credentials. Compile the signed predecessor's chosen track to use this trial address and leave its other track unset. Place the exact prospective signed successor files on the trial origin. Generate a trial feed with the chosen track, successor version and date, and the trial file URLs, sizes and hashes. Fetch all three files from that origin and verify them before pointing the trial feed at the successor. The successor retains its compiled production addresses when it relaunches. Keep both production feeds closed and leave the production candidate files and feed intact.

On Apple silicon, Intel Mac and Windows x64, start on the predecessor, check the trial feed in the app, download, install in place and relaunch. Verify the new version, signer continuity, installation location and preserved data. Record both versions, commits, file digests and results. Open a track only after two consecutive signed builds pass this trial on each system.

### Offer a version

Immediately before uploading, save the live feeds again and repeat the command above with `check` in place of `assemble`. Archive the verified prior feed if there was one. Upload the three immutable binaries first. GET each file through the normal CDN route without following redirects. Require HTTP 200 and compare byte length and base64 SHA-512 with the local plan. Only then atomically replace the chosen track's feed. GET it from its fixed URL and verify HTTP 200 and the exact local bytes. Put release notes on the project's release page.

Retain each track's active and last good feeds and files while they serve those roles. Retain files named by other supported manifests throughout their support period. Set and record a retention window for old cached offers before opening the track. Keep superseded files through that window unless withdrawing them.

### Withdraw a version

Restore and verify the last good feed, or disable the feed if this was the first release. Purge cached copies of the old feed. Then remove the withdrawn binaries from their public URLs and purge their CDN copies. Confirm that each withdrawn URL fails through the normal route. A client can hold an offer and request its file without checking the feed again. Removing the files stops those later downloads. In-flight transfers may finish and copies already downloaded remain on devices. Keep a private archive of the release record. Anyone who installed the bad build needs a newer signed build because the engine never downgrades.

The owner controls host costs, credentials, trials, retention, publication and withdrawal. The manual workflow uses read-only repository access and temporary workflow artifacts.

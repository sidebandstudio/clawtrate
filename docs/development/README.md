# Developing Clawtrate

How to run Clawtrate from a checkout. [Contributing](../../CONTRIBUTING.md#setup) has the setup and the checks, and [the list of documents](../README.md#run-or-change-clawtrate) has the guides to testing, packaging, releases, the iOS app and the services.

## The web preview

```bash
pnpm preview:web
```

This builds the interface and serves it on `0.0.0.0:5310`, with the engine running inside the host. It prints a link with an access token, for example `http://localhost:5310/?token=…`, plus one per network address. Open that link from any machine that can reach this one. The network links are plain HTTP, so the token and the page cross the network unencrypted; use them only on a network you trust, or reach `localhost` through an SSH tunnel. A browser on plain HTTP has no `crypto.randomUUID`, so ids come from `crypto.getRandomValues` there (`randomId` in `packages/core/src/bytes.ts`), and copying falls back to a selection copy (`packages/ui/src/clipboard.ts`). The token is generated at each start and printed once. Nothing is served without it.

The engine runs the scripted agent in place of Claude Code and Codex, so no agent program runs and no subscription is used ([`apps/desktop/src/engine/scripted-agents.ts`](../../apps/desktop/src/engine/scripted-agents.ts) says what it answers). It keeps its home in this checkout's run folder, `.run/`, under the instance `--instance <name>` (or `CLAWTRATE_DEV_INSTANCE`) names. `--port` and `--host` change where it listens. [`apps/desktop/src/web-host/main.ts`](../../apps/desktop/src/web-host/main.ts) lists the flags at its top.

## The desktop app

```bash
pnpm desktop
```

This builds and starts the Electron app on its engine. The first run downloads the Electron binary. A development build is never a person's own launch, so its engine gets the scripted agent and a data folder of its own, a fresh temporary one unless the launch names one, and it never imports, installs or signs in from your home ([The engine in the desktop app](../engine-v2.md#in-the-desktop-app)). `CLAWTRATE_REAL_AGENTS=codex` or `claude` swaps in that one real agent program, signed in as it already is on your computer.

### On Linux

Chromium runs each page in the operating system's sandbox, and Electron stops rather than start without one. On Linux the sandbox needs user namespaces or a `chrome-sandbox` helper that root owns with mode 4755. Ubuntu 24.04 lets only programs that AppArmor allows make user namespaces, so there the Electron that `pnpm desktop` downloads stops at once and says its helper is not configured correctly. Give your checkout's own helper to root, and again after each Electron upgrade, which downloads a new one:

```bash
sudo chown root:root apps/desktop/node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 apps/desktop/node_modules/electron/dist/chrome-sandbox
```

Never start it with `--no-sandbox`. Without a desktop, as over SSH, give it an X server and a session bus of its own. `xvfb-run` comes with the `xvfb` package:

```bash
dbus-run-session -- xvfb-run -a pnpm desktop
```

[Testing](testing.md#the-desktop-checks-on-linux) says how to run the packaged app's check on Linux.

### Checking Dictate on a Mac

The packaged window check uses `--clawtrate-test-dictate` in a setup sandbox. An in-memory stand-in answers the app with sample words and failures, after the check turns on Show microphone in Settings → Voice. A setup sandbox never starts the Mac speech helper or asks for microphone access, and without the flag it has no Dictate at all. A development build has no helper, so it has no Dictate either.

On a person's own launch of a packaged Mac app, Dictate is off until they turn it on. Each press then starts the app's own helper, `Contents/Helpers/ClawtrateSpeech`: first `--probe`, then `--listen`, or `--record` where a speech service turns the recording into text. Packaging and the helper's own test on a Mac run `--probe`, which asks for nothing. Only a person tries `--listen` or `--record`, with a real microphone; no check does. The checks of the requests answer them from a stand-in in the test, with a made-up key.

### Checking a call on a Mac

Calls are [off](../decisions.md#calls-on-the-mac) for now: no build shows Call, and the packaged window check looks that none does. The rest of this section applies once `CALLS` in `packages/engine/src/calls/on.ts` is on.

On a person's own launch of a packaged Mac app, the app's helper checks once, after the window is up and with no sound and no question from macOS, that the Mac recognizes the person's language on the device and has a voice. Call then shows beside the message box. If it can't, there is no Call. Each press of Call first runs `--call-probe`, then `--call-listen`, which asks macOS for access the first time.

The packaged window check uses `--clawtrate-test-call` in a setup sandbox, which puts an in-memory stand-in in the helper's place. Only a person tries a call with a real microphone and voice; no check does. A development build has no helper, so it has no Call either.

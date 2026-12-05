<p align="center">
  <img src="assets/brand/logo.png" width="112" height="112" alt="Clawtrate logo">
</p>

# Clawtrate

Your OpenClaw agents, orchestrated.

Clawtrate is a free, open-source desktop app for [OpenClaw](https://github.com/openclaw/openclaw). It sets up a local OpenClaw gateway on your Mac or connects to a gateway you already run. Your bots live in a sidebar, with tasks under each bot, the conversation in the middle and the Work pane beside it. A run's actions sit behind one line at the end of the run and open to plain-words cards, while approvals, questions and messages to other bots stay in view.

Read the [Clawtrate docs](https://clawtrate.dev/docs/) for setup, everyday use and troubleshooting. Clawtrate is an independent project and is not affiliated with OpenClaw. It is built on [OpenClaw](https://github.com/openclaw/openclaw) and [T3 Code](https://github.com/pingdotgg/t3code), both MIT licensed: see [Credits](#credits).

## Install the Mac beta

Clawtrate is in beta on macOS 13 or later, for Apple silicon and Intel. Builds are signed with a Developer ID and notarized by Apple. The built-in **Set up OpenClaw here** installer downloads OpenClaw 2026.11.13 and Node.js 24.22.1, whose archives do not support macOS 13.0 to 13.4, where setup is untested. Download the zip from [clawtrate.dev/download/mac/](https://clawtrate.dev/download/mac/), or install from Terminal:

```bash
brew install --cask sidebandstudio/tap/clawtrate
```

Or run the installer script:

```bash
curl -fsSL https://clawtrate.dev/install.sh | sh
```

Choose **This computer** and **Set up OpenClaw here**, then approve the native confirmation to install OpenClaw in its own `clawtrate` profile and connect this Mac. If OpenClaw is already running on your Mac, Clawtrate verifies your local settings and offers **Connect** on the first screen. A new device can pair by itself when the gateway allows it, and Clawtrate opens "Approve this device" only when the gateway leaves pairing pending. For another computer, choose **Advanced** with its WebSocket address and pairing token, or choose **Have a setup code?** with a limited setup code. You bring your own model provider account.

In **Settings** → **Updates**, choose **Check for Updates**, **Download** and **Restart to Update** to install verified Beta builds. Beta is the only update track in this release. Windows builds are not published yet, and the iPhone app is still in development in `apps/mobile` with no public release yet.

## What works today

- Set up OpenClaw on your Mac, connect to a local gateway, or reach another computer through **Advanced** or a setup code.
- Sign in to model providers your gateway advertises, or add an API key. Credentials stay on the gateway.
- Create bots with a name, job, Claw avatar or uploaded picture, provider account, model and reasoning effort.
- Duplicate, export and import bot definitions using `.clawtrate-bot.json` files.
- Organize bots in the sidebar with unread indicators, pins, named sections, sorting and hiding.
- Start, rename, pin, archive, restore and delete tasks under each bot, or send a draft into a new task.
- Send messages, stream replies, steer or stop a running turn, queue follow-ups and hold messages while a card waits.
- Inspect plain-words action cards at the end of each run, and turn on **Show commands** or **Show thinking** in **Settings** → **Advanced**.
- Answer approval requests, save standing approval rules where supported, and answer bot questions in chat.
- Follow bot-to-bot exchanges and gateway-reported T3 Code calls in chat, and save a T3 Code **MCP URL** in gateway settings.
- Browse task and workspace files in the Work pane, read documents and media, compare text files and quote passages into chat.
- Watch a live, view-only browser tab opened by a bot when your gateway supports the native shared-browser route.
- Set a model and reasoning effort per bot and per task when the account, model and gateway support them.
- Read and edit a bot's root memory in `USER.md` and `MEMORY.md`, and read older notes under **Saved earlier**.
- View, create, edit, pause and run routines with run history across list and calendar views, and manage gateway **Check-ins**.
- Track usage by bot and set **Daily** or **Weekly** token warning budgets for bots and separately counted routines.
- Search bots, tasks, messages, files, links, routines and settings with `⌘ K`, and receive desktop notifications with **Quiet hours**.
- Choose whether each bot runs commands on the gateway machine or a node, and manage approval files in **Settings** → **Machines**.
- Follow a gateway in read-only mode, or pair with full control and inspect exact grants in **Settings** → **Gateway**.
- Check your device and gateway connection with **Get help**, without using a bot or provider account.
- Run the same interface from a checkout on macOS and Windows, or in a browser through the web preview host.

## Where it is going

Work in progress, not yet in the Mac beta:

- Connecting to another computer over SSH. Choosing **Another computer** directs you to **Use Advanced**.
- Per-bot tool permissions to allow, ask or never run individual tools, separate from command approval files in **Settings** → **Machines**.
- Per-bot browser watching through the Computer plugin in a published beta, and taking control of a bot's browser.
- Claude subscription sign-in with a pasted setup token.
- The iPhone app and published Windows builds.
- Spoken conversation and voice controls.

The plan lives in [docs/roadmap.md](docs/roadmap.md), and every part of it has an issue.

## Run from a checkout

You need Node.js 26, pnpm 11 and, for anything that talks to a gateway, the OpenClaw CLI `openclaw`, version 2026.10.6, on your `PATH`. Version 2026.10.6 is the checkout development baseline, separate from OpenClaw 2026.11.13, which the packaged Mac app's built-in setup downloads when you run it.

```bash
pnpm install
pnpm dev-gateway start   # a fresh development gateway with a scripted model and four sample bots
pnpm preview:web         # serves the interface and prints a link with an access token
```

Open the printed link, choose **Use the development gateway**, and approve the pairing:

```bash
pnpm dev-gateway approve
```

`pnpm desktop` builds and starts the Electron app instead. A development build does not offer **Use the development gateway**, so enter the development gateway's address and token under **Advanced**, or use the web preview above. Run `pnpm exec playwright install chromium` once before running end-to-end or visual tests. The development gateway keeps its state in a folder of its own and answers with a scripted model, so it never touches a real gateway or model provider account. [docs/development](docs/development/README.md) explains the rest.

## How it works

OpenClaw runs the bots, and Clawtrate is only the client. A host process holds the gateway connection and the device key. On the desktop that host is Electron's main process, and for a browser it is the web preview host. The interface never talks to the gateway. It reads state snapshots from the host and sends it commands. Where the gateway lacks something a feature needs, the project adds an OpenClaw plugin under `plugins/`. The Mac beta does not install plugins onto your gateway when you connect. [docs/architecture.md](docs/architecture.md) goes through the pieces.

## Documentation

For using the app, read the [Clawtrate docs](https://clawtrate.dev/docs/). For changing the code, start here:

| Read                                           | For                                                      |
| ---------------------------------------------- | -------------------------------------------------------- |
| [docs/development](docs/development/README.md) | Running, testing and packaging Clawtrate from a checkout |
| [docs/architecture.md](docs/architecture.md)   | How the pieces fit together                              |
| [docs/roadmap.md](docs/roadmap.md)             | What is left to build, and who has each part             |
| [docs/parity.md](docs/parity.md)               | The definition of done, one checked behavior per row     |
| [docs/decisions.md](docs/decisions.md)         | Why things are the way they are                          |
| [docs/README.md](docs/README.md)               | Every document in the repository                         |

## Contributing

Clawtrate is built in the open, and help is welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to pick something up without colliding with work in progress. When filing a bug report, include the commit from **Settings** → **Updates** → **Build details** and your OpenClaw version. Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## Credits

Clawtrate takes advantage of some code from two major open-source projects (not a fork), and is heavily inspired by them! :)

- [OpenClaw](https://github.com/openclaw/openclaw) (MIT, OpenClaw Foundation) runs the bots. Clawtrate is a client for its gateway, uses its client and protocol packages, and carries code ported from it.
- [T3 Code](https://github.com/pingdotgg/t3code) (MIT, T3 Tools Inc.) is where a lot of Clawtrate's approach comes from. Clawtrate carries code ported from it, follows its lead on how threads work, and can hand work to it.

Clawtrate also builds on noVNC, pdf.js, highlight.js, unified, Noble cryptography, Figtree, JetBrains Mono, Electron, React, Expo, and other open-source work. See [CREDITS.md](CREDITS.md) for project credits and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for ported-code, asset, and library license notices. Clawtrate is an independent project and is not affiliated with OpenClaw or T3 Code.

### thank you to the great maintainers of all of these OSS projects!

## License

MIT. See [LICENSE](LICENSE).

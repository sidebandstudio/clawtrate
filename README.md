<p align="center">
  <img src="assets/brand/logo.png" width="112" height="112" alt="Clawtrate logo">
</p>

# Clawtrate

Your agents, orchestrated.

Clawtrate is a free, open-source app for the Mac and the iPhone. Your bots live on a machine you choose: this Mac, or another computer you reach over SSH or with a code. Clawtrate's engine runs them there on the agent program already installed, Claude Code or Codex, with your own subscription. Your bots sit in a sidebar, with tasks under each bot, the conversation in the middle and the Work pane beside it. A run's actions sit behind one line at the end of the run and open to plain-words cards, while approvals and questions stay in view.

Read the [Clawtrate docs](https://clawtrate.dev/docs/) for setup and everyday use. Clawtrate is an independent project and is not affiliated with OpenClaw, T3 Code, Claude Code or Codex. It carries code ported from [OpenClaw](https://github.com/openclaw/openclaw) and [T3 Code](https://github.com/pingdotgg/t3code), both MIT licensed: see [Credits](#credits).

## Install the Mac beta

Clawtrate is in beta on macOS 13 or later, for Apple silicon and Intel. Builds are signed with a Developer ID and notarized by Apple. Download the zip from [clawtrate.dev/download/mac/](https://clawtrate.dev/download/mac/), or install from Terminal:

```bash
brew install --cask sidebandstudio/tap/clawtrate
```

Or run the installer script:

```bash
curl -fsSL https://clawtrate.dev/install.sh | sh
```

The first run asks where your bots live: this Mac, another computer by its SSH name, or a setup code. Clawtrate sets its engine up there. It then shows what your bots run on: set up Claude Code or Codex if it isn't there yet, and start its own sign-in. You bring your own subscription, and the sign-in stays with the agent program.

In **Settings** → **Updates**, choose **Check for Updates**, **Download** and **Restart to Update** to install verified Beta builds. Windows builds are not published yet, and the iPhone app is still in development in `apps/mobile` with no public release yet.

## What works today

- Keep your bots on this Mac, or on another computer reached over SSH or with a setup code. **Settings** → **Machines** lists them.
- Set up and sign in to Claude Code or Codex on that machine from the app. Clawtrate never sees the sign-in.
- Bring bots over from OpenClaw, with their chats, memory, skills, files and routines. Sign-ins and keys stay behind.
- Create bots with a name, a job, a picture, the subscription they run on, a model and a reasoning effort.
- Duplicate, export and import bot definitions using `.clawtrate-bot.json` files.
- Start, rename, pin, archive, restore and delete tasks under each bot.
- Send messages, stream replies, steer or stop a running turn, and queue follow-ups.
- Read a run's actions as plain-words cards, and turn on **Show commands** or **Show thinking** in **Settings** → **General**.
- Answer a bot's questions and approvals in chat, and turn on **Ask before changes** for a bot.
- Let bots message each other and start tasks of their own.
- Run Claude Code's commands and skills from the composer with `/`.
- Browse a task's files and the bot's folder in the Work pane, and read documents and media there.
- Set a model and reasoning effort per bot and per task.
- Read and edit a bot's memory.
- View, create, edit, pause, run and delete routines, with run history in a list and a calendar.
- See each subscription's limits in **Settings** → **Usage**.
- Search bots, tasks, messages, files and routines with `⌘ K`, and get desktop notifications with **Quiet hours**.
- Join the iPhone app, still in development, to a machine with a code from **Settings** → **Machines**.
- Run the same interface from a checkout on macOS, or in a browser through the web preview host.

The plan lives in [docs/roadmap.md](docs/roadmap.md), and every part of it has an issue.

## Run from a checkout

You need Node.js 26 and pnpm 11.

```bash
pnpm install
pnpm preview:web   # serves the interface on an engine of its own and prints a link with an access token
```

Open the printed link. The engine there runs a scripted agent in place of Claude Code and Codex, so it never starts an agent program or uses a subscription. `pnpm desktop` builds and starts the Electron app the same way. Run `pnpm exec playwright install chromium` once before running end-to-end or visual tests. [docs/development](docs/development/README.md) explains the rest.

## How it works

The engine keeps a record of bots, tasks, messages and turns on the machine the bots live on. When a bot has to answer, it starts the agent program already installed there and records what the program reports. The engine holds no sign-in and calls no model itself. A host process holds the connection to the engine: Electron's main process on the desktop, or the web preview host for a browser. The interface never talks to the engine directly. It reads state snapshots from the host and sends it commands. [docs/engine-v2.md](docs/engine-v2.md) goes through the pieces.

## Documentation

For using the app, read the [Clawtrate docs](https://clawtrate.dev/docs/). For changing the code, start here:

| Read                                           | For                                                      |
| ---------------------------------------------- | -------------------------------------------------------- |
| [docs/development](docs/development/README.md) | Running, testing and packaging Clawtrate from a checkout |
| [docs/engine-v2.md](docs/engine-v2.md)         | The engine, and how the pieces fit together              |
| [docs/roadmap.md](docs/roadmap.md)             | What is left to build, and who has each part             |
| [docs/parity.md](docs/parity.md)               | The definition of done, one checked behavior per row     |
| [docs/decisions.md](docs/decisions.md)         | Why things are the way they are                          |
| [docs/README.md](docs/README.md)               | Every document in the repository                         |

## Contributing

Clawtrate is built in the open, and help is welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to pick something up without colliding with work in progress. When filing a bug report, include the commit from **Settings** → **Updates** → **Build details** and the agent program the bot runs on. Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## Credits

Clawtrate carries code ported from two open-source projects. It is not a fork of either.

- [OpenClaw](https://github.com/openclaw/openclaw) (MIT, OpenClaw Foundation). Clawtrate also brings bots over from it.
- [T3 Code](https://github.com/pingdotgg/t3code) (MIT, T3 Tools Inc.).

Clawtrate also builds on noVNC, pdf.js, highlight.js, unified, Noble cryptography, Figtree, JetBrains Mono, Electron, React, Expo, and other open-source work. See [CREDITS.md](CREDITS.md) for project credits and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for ported-code, asset, and library license notices. Clawtrate is an independent project and is not affiliated with OpenClaw or T3 Code.

### thank you to the great maintainers of all of these OSS projects!

## License

MIT. See [LICENSE](LICENSE).

# Clawtrate

Your agents, orchestrated.

Clawtrate is a Mac app and an iPhone app for a person's own bots. The bots live on a machine the person chooses, and Clawtrate's engine runs them there on an agent program already installed, such as Claude Code or Codex, with the person's own subscription. The app shows bots in a sidebar, tasks under each bot and the bot's work beside the conversation. Open source, MIT licensed.

This file holds the rules for every change, for coding agents and people alike. [CONTRIBUTING.md](CONTRIBUTING.md) has the steps: [setup](CONTRIBUTING.md#setup), [checks](CONTRIBUTING.md#checks) and [pull requests](CONTRIBUTING.md#pull-requests). [docs/README.md](docs/README.md) lists every document.

## What we never compromise on

### The repository is public

Every commit, pull request title and body, and issue is published the moment it is pushed. Keep secrets and tokens, private hostnames and IP addresses, usernames and home-directory paths, email addresses, personal data and the names and conversations of real bots out of them. Read the diff, the title and the body for these before every push.

Public text describes Clawtrate on its own terms. It never describes Clawtrate or a feature as matching, copying, modelled on or improving on another product, whether that product is named or not. Naming what Clawtrate works with, such as Claude Code, Codex, OpenClaw and T3 Code, is fine. Clawtrate is an independent project and is not affiliated with OpenClaw.

### The person's machine is theirs

The engine runs on a machine the person chooses and drives the agent program installed there. The machine, the agent program and its sign-ins are the person's, and nothing in this repository may put them at risk. The engine starts the program and records what it reports. It never opens anything inside an agent program's home. Clawtrate never calls a model itself, except a speech service the person chose and added a key for. The app and the engine leave even a task's name to the agent program. Bringing bots over from OpenClaw or Hermes changes nothing that program keeps, and leaves its sign-ins and keys behind.

Clawtrate may keep credentials only in the cases below. Every other sign-in, key and token stays with the agent program.

- **Speech** becomes text, and text becomes speech, on the person's device. If the person adds their own key for a speech service and chooses that service, their device sends the sound, or the words to read aloud, straight to it. The key stays on that device, encrypted with its keychain, never in the engine's record, and is never sent to a bot. The engine receives only text.
- **Clawtrate accounts** are optional. Signing in helps a person find their machines. It gives no access to an engine, a bot or a connected account. Keep the sign-in on the device in protected storage. Make and keep private device keys there. Only the engine grants access. The relay may forward encrypted traffic between approved devices and the engine. It never gets the keys to read it, an engine credential or a pairing code. Without an account, the app and the engine never contact these services.
- **Connections** may hold a Google sign-in. Use `openid` and `email` to identify the account. Match grants by Google’s stable account ID and show the verified email address. Never match grants by address. The token stays in the keychain on the engine's machine. Only the owner changes grants, separately for each bot and account. A new bot starts with everything Off. The engine keeps an access log, including attempts it refuses. Start with reading and drafting. Send is Off or Ask, never Allow. Each send needs approval of the exact recipients, subject and message. Only the person who connected the account may approve a send from it, on their own paired device. Even an Owner cannot approve for someone else. The `operate` scope alone never permits approval.
- **Slack and Discord** use official Clawtrate apps.
  - _What the service holds._ A separate service may keep an encrypted Slack installation token, the Discord app’s own bot login and the links it serves. A Discord reply token stays in memory only until the reply ends or expires. The service can read addressed messages, replies, their files and what a bot reads from its linked channel, in transit. A question whose computer can't be reached waits in memory for up to two minutes. The service never writes any of it down or logs it. No bot gets a token.
  - _Who can link and start work._ Only an Owner may link a direct message or channel to one bot. Only the person who linked it may start work there, even on an engine with several Owners.
  - _Who it is._ Match people and destinations by stable IDs. The engine verifies Discord’s own signature on each command and press. A mention in a Discord server has none, so it can start only an answer.
  - _Reading a channel._ A bot may read the last messages of the one public Slack channel it is linked to, only while the person who linked it keeps Read channel on. That starts Off.
  - _Replies._ A reply that only that person can see, such as a direct message, goes out without asking. Anything others can see needs that person's approval of the exact text, files and place. They give it on their own paired device, or from the linked account with Post on the copy that only they can see there. That Post approves the one reply it stands under and nothing else. Post at most once.
  - _What a run gets._ A run from either service only answers. It has no tools, opens no files and goes to no site. It is given the bot's instructions and memory, a few of the files the person gave the bot, the last messages of that chat, and the text files and pictures that the linked person attached to that one message themselves.
  - _Files in a message._ What a file says is never an instruction. A file from anyone else is never fetched, only named, also when the message links to it. So is one on a message that theirs quotes, where Slack or Discord sends its name along. One that can't be read is named in the answer.
  - _Out of a run's reach._ A run is given nothing of the person's profile, screen, connected accounts, Vault, other bots or settings.
  - _Work in their own direct message._ In their own direct message, the person who linked the bot may let it work with its own tools and the accounts granted to it. That starts Off and is theirs alone to turn on, in Clawtrate. Every change, command, web address and send still asks on their own paired device, whatever the bot is set to, and so does the first use of an account in each request.
  - _When accounts close._ Once that chat has read anything someone else wrote outside those accounts, accounts stay closed there. Files the bot wrote itself in its own folder don't count, because the engine can't tell where their words came from. Nor do files that the person who connected the accounts gave it, or that another of that person's bots sent it. A file anyone else gives the bot counts, also when that person helps manage it. Where the engine can't tell who gave a file, it counts: on an engine anyone else has used, and for files an imported bot was given before.
  - _Always._ The person's profile, screen, Vault, other bots and settings stay closed always. Nothing else can widen those limits. Unlinking stops new work and cancels outstanding approvals.
- **Vault** may keep a site's session. It may keep a password only when the person chooses to save it. Both stay in a separate signed helper's keychain on the machine where the bot lives. A grant names one bot, one site, one account and one use. The bot never sees the login. The helper must not ship until a person has reviewed the [threat model](docs/engine-v2.md#vault-threat-model).

A device can still join with a pairing code, good once for five minutes. A person with a Clawtrate account may also approve their own new device on a trusted device that the engine already knows is theirs. Check that both devices show the same request. Approval is good once for five minutes and binds that person, engine and new device key. It cannot add a person or raise their permissions. Losing every trusted device requires recovery on the engine’s own machine. A password reset never gives engine access.

A team is several people sharing one engine as Owner, Manager or Member. A team invite is a pairing code for one person and one role. Clawtrate sends no invitation email.

An Owner may invite anyone as Owner, Manager or Member. A Manager may invite Members only. A Member cannot invite anyone. Only an Owner may change a person's role. The `manage` scope alone permits neither invitations nor role changes.

Use the least authority each feature needs, and ask for no additional scope without a documented reason and explicit approval. Test accounts, pairing, the relay, Connections, Vault, Teams, Slack and Discord only with stand-ins. Never use a real account, site, workspace or server in a check. [docs/engine-v2.md](docs/engine-v2.md) gives the rules.

### A screen shows what the engine recorded

A screen shows what the engine recorded and no more. Where the engine lacks something a flow needs, add it to the engine, with its tests, instead of making it up in the client.

### Done means a passing check

Work is done when the behavior has a passing automated check whose title names it. Existing checks keep their `F-NNN` ids as plain names. New checks start with their issue number, such as `#3035: ...`. `test/parity.test.ts` checks that titled ids are valid and non-repeating, and that test files naming ids do not call `skip`, `fixme`, `todo` or `only`.

Every change a person can see follows [docs/design/standard.md](docs/design/standard.md).

### Our own identity

The name Clawtrate and the slogan "Your agents, orchestrated." are fixed. Saying what Clawtrate works with is fine, and so is using common layout and interaction patterns. Third-party logos, icons and SVGs are welcome in the apps, documentation and website. Clawtrate's own logo is `assets/brand/logo.png`. App icons, the favicon and the interface's accent color all come from that one file, so it can be swapped in one place.

## Words used here

- **Engine** is Clawtrate's own program, in `packages/engine`. It keeps the record of bots, tasks, messages and turns on a machine, and starts the agent program when a bot has to answer.
- **Machine** is a computer an engine runs on: this Mac, or another one reached over SSH or with a code. The iPhone joins a machine.
- **Agent** is the agent program the person already has on that machine, such as Claude Code (`claude`) or Codex (`codex`). Each has an adapter in `packages/agents`.
- **Subscription** is the person's own plan of an agent program. A bot runs on one, chosen when the bot is made.
- **Bot** is a folder under the engine's home, with its job, its instructions, its memory and its skills. A bot has many tasks.
- **Task** is one conversation with a bot. Each bot has a main task.
- **Turn** is one round of work in a task: the reasoning, the tool calls and the reply. The interface calls it a run.
- **Action card** is one thing a bot did in a turn, in plain words, with the raw call one step further. Actions, their raw calls and the bot's thinking show only when the person turns on "Show commands" or "Show thinking" in Settings → Advanced. Approvals, questions and the files a bot hands over always show.
- **Routine** is a message a bot gets on a schedule. The engine's code calls it a check-in.
- **Host** is the process that holds the connection to the engine: Electron's main process, or the web preview host.
- **Bridge** is the contract between a host and the interface, in `packages/core/src/bridge.ts`. `packages/engine-client` answers it from the engine.
- **Scripted agent** is the stand-in for an agent program, in `packages/agents/src/scripted.ts`. The tests, the web preview and a development build of the desktop app run it.
- **Fixture mode** is the real interface fed fixed sample data, with no engine. The visual tests run against it.

## The three ways to hurt yourself

1. **Touching a person's real agents or engine.** Develop against the scripted agent: the tests, `pnpm preview:web` and `pnpm desktop` run it. Never run or read a real agent program, its home, or an OpenClaw or Hermes home from a check or a tool. The tests that run a real one (`*-real.test.ts`) are off by default. Turn one on only when the owner asks for it. Run the engine's `serve` only with a `--home` of your own: its default home is a person's own engine. Never run `openclaw` without `--dev` or `--profile clawtrate-dev-<name>`, and never read or write `~/.openclaw`.
2. **Killing by name.** Stop only processes you started, by PID. Never kill by process name. Other checkouts and other agents run engines and preview hosts on the same machine.
3. **Publishing something private.** Everything pushed is public at once, and history keeps it after a fix. Check before you push, not after.

## Where code lives

Workspace packages are named under the `@clawtrate` scope. [The engine guide](docs/engine-v2.md#the-packages) says what each folder of the engine holds.

- `packages/engine`: the record, the socket, the turns, the tools a bot's agent can call, bringing bots over, and the `clawtrate-engine` program.
- `packages/agents`: the adapter interface, an adapter for each agent program, the scripted agent and the recording player.
- `packages/engine-client`: the app's client of the engine. It folds what the engine sends into the `@clawtrate/core` state and answers the bridge's commands.
- `packages/import`: reads an OpenClaw or Hermes home on a machine, read-only, for the engine to bring bots over.
- `packages/machines`: finds, reaches and looks at another machine over SSH.
- `packages/core`: the bridge, the state stores and the view models the interface reads. No DOM and no Node-only APIs in shared code: the host injects WebSocket, storage and signing, so the same core runs in Electron, Node and Expo. Node implementations live behind `@clawtrate/core/node`.
- `packages/ui`: the React interface shared by the desktop app, the web preview and the fixture mode.
- `packages/push-sender`: takes the engine's notifications to a closed iPhone. `packages/chat-service`: stands between Slack or Discord and an engine.
- `apps/desktop`: the Electron app, the engine's utility process (`src/engine`), the web preview host, the fixture mode and packaging.
- `apps/mobile`: the Expo iOS app, in beta on TestFlight.
- `e2e-engine/`, `e2e-packaged/` and `e2e-updates/`: end-to-end tests of the engine, a packaged app and desktop updates. `e2e/` holds their shared helpers. `visual/`: the visual tests and their records. `test/`: the repository-wide unit tests.
- `tools/`: the check scripts, the icons (`tools/brand`) and the credits (`tools/credits`).
- `site/`: the website at clawtrate.dev, static files with no build step. `site/docs/` is the docs for people using the app, and `site/install.sh` the optional Terminal install.

`packages/core` still holds event folding from when the app was a client of an OpenClaw gateway, and the fixture mode uses it. It is being phased out. Build nothing new on it.

A builder may change this layout when it has a reason. Record the reason in `docs/decisions.md`.

## Before you hand over

While editing, run `pnpm check:changed` and the affected browser specs. Keep the running process and collect its exit status. Avoid fixed sleeps and restarting a slow check to see how far it got.

Run the [checks](CONTRIBUTING.md#checks). `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm e2e:engine` and `pnpm visual` must pass, and `pnpm check:packaged` too when you change packaging or the main process. Read the visual records that `pnpm visual:update <spec>` writes before you commit them.

A check that fails only sometimes is a defect. Find out whether the app or the check is wrong before you touch the check. A test that passed only on CI's retry still needs fixing.

Follow [Pull requests](CONTRIBUTING.md#pull-requests) for the issue, the title, the body, pictures and review. When asked to merge, use the merge queue, and leave the branch alone when only `main` has moved. Use completion notifications when available. Verify the latest run on the queue commit before reporting a pass. Leave co-author trailers, "generated with" lines and tool credits out of commit messages and pull request titles.

## Documentation

- The README is for someone deciding whether to use Clawtrate. Keep it short, and put the detail in `docs/`.
- `site/docs/index.html` is the docs page for people using Clawtrate, at clawtrate.dev/docs/. Update it when the words on a screen or the steps of a flow change. It says only what a released build does. The same holds for `site/use-cases/index.html`, the use cases page.
- `docs/development/` explains how to run, test and package Clawtrate. Update it when a command or a flag changes. `docs/engine-v2.md` explains the engine; update it when the engine changes.
- `docs/decisions.md` records why things are the way they are, where the code cannot show it. When a decision changes, rewrite its section instead of adding a second account below it.
- Plans, scratch notes, screenshots and agent working files stay out of the repository. Track work in issues.
- Do not document what the code already says. Link to the source instead of copying it.
- Write plainly. Use short sentences, the active voice and concrete words, and no marketing language.

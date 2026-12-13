# Clawtrate

Your agents, orchestrated.

Clawtrate is a Mac app and an iPhone app for a person's own bots. The bots live on a machine the person chooses, and Clawtrate's engine runs them there on the agent program already installed, Claude Code or Codex, with the person's own subscription. The app gives them a bots-first interface: bots in a sidebar, tasks under each bot, the bot's work beside the conversation, and control over each bot. Open source, MIT licensed.

This file is for the coding agents and the people who change Clawtrate. Claude Code, Codex and most other agents load it on their own. [CONTRIBUTING.md](CONTRIBUTING.md) has the same rules from a contributor's side, and [docs/README.md](docs/README.md) lists every document.

## What we never compromise on

### The repository is public

Every commit, pull request title and body, and issue is published the moment it is pushed. Never put any of these in them: secrets or tokens, private hostnames or IP addresses, usernames or home-directory paths, email addresses, personal data, the names or conversations of anyone's real bots, or third-party images and copied assets. Read the diff, the title and the body for these before every push.

Public text describes Clawtrate on its own terms. It never describes Clawtrate or a feature as matching, copying, modelled on or improving on another product, whether that product is named or not. Naming what Clawtrate works with, such as Claude Code, Codex and OpenClaw, is fine. Clawtrate is an independent project and is not affiliated with OpenClaw.

### The person's machine is theirs

The engine runs on a machine the person chooses and drives the agent program installed there. The machine, the agent program and its sign-ins are the person's, and nothing in this repository may put them at risk. Clawtrate never handles a sign-in, a key, a token or a model call: the agent program does. The engine only starts the program and records what it reports. It never opens anything inside an agent program's home, and it asks no model anything itself, not even a task's name. Bringing bots over from OpenClaw changes nothing OpenClaw keeps, and leaves its sign-ins and keys behind. A device joins an engine only with a pairing code, good once for five minutes. Use the least authority each feature needs, and ask for no additional scope without a documented reason and explicit approval. [docs/engine-v2.md](docs/engine-v2.md) says how each of these holds.

### A screen shows what the engine recorded

A screen shows what the engine recorded and no more. Where the engine lacks something a flow needs, add it to the engine, with its tests, instead of making it up in the client.

### Done means a passing check

`docs/parity.md` is the definition of done. Every flow has a stable id such as `F-012`. Work is done when its flow passes an automated check whose title begins with that id.

Every change a person can see follows [docs/design/standard.md](docs/design/standard.md).

### Our own identity

The name Clawtrate and the slogan "Your agents, orchestrated." are fixed. Saying what Clawtrate works with is fine, and so is using common layout and interaction patterns. Never use OpenClaw's or any other product's logos, icons or copied assets, with two exceptions: a model provider's own logo where that provider, or an account or plan of it, is shown for a person to choose or recognise (its tile in Connect an account, a found account's row, a saved account's row in Settings, and the plan's own row and tile), and T3 Code's own logo on its cards (`docs/decisions.md`, Brand). The logo is `assets/brand/logo.png`. App icons, the favicon and the interface's accent color all come from that one file, so it can be swapped in one place.

## What we are building

- A bots-first interface for a person's own bots, on the Mac and the iPhone: bots in a sidebar, tasks under each bot, and the bot's work beside the conversation.
- The bots live on a machine the person chooses: this Mac, or another one reached over SSH or with a code. The iPhone joins a machine.
- Each bot runs on the agent program installed on that machine, Claude Code or Codex, and on the person's own subscription to it, chosen when the bot is made.
- Control over each bot: its model and reasoning effort, whether it asks before changes, its job, its instructions and its memory.
- The conversation shows what a bot says. Its actions are one step away, as plain-words cards in one family with approvals and questions. Its thinking and the raw call behind an action show only when the person turns on "Show thinking" or "Show commands" in Settings → General.
- Routines, search across bots, tasks and messages, each subscription's limits under Usage, and the subscriptions under Providers.
- A person who used OpenClaw brings their bots over, with their chats, memory, skills and files.

## A small glossary

- **Engine** is Clawtrate's own program, in `packages/engine`. It keeps the record of bots, tasks, messages and turns on a machine, and starts the agent program when a bot has to answer.
- **Machine** is a computer an engine runs on, where a person's bots live: this Mac, or another one reached over SSH or with a code.
- **Agent** is the agent program the person already has on that machine: Claude Code (`claude`) or Codex (`codex`). Each has an adapter in `packages/agents`.
- **Subscription** is the person's own plan of an agent program. A bot runs on one.
- **Bot** is a folder under the engine's home, with its job, its instructions, its memory and its skills. A bot has many tasks.
- **Task** is one conversation with a bot. Each bot has a main task.
- **Turn** is one round of work in a task: the reasoning, the tool calls and the reply. The interface calls it a run.
- **Action card** is one thing a bot did in a turn, in plain words, with the raw call one step further. Approvals, questions and the "Messaged" cards belong to the same family.
- **Routine** is a message a bot gets on a schedule. The engine's code calls it a check-in.
- **Host** is the process that holds the connection to the engine: Electron's main process, or the web preview host.
- **Bridge** is the contract between a host and the interface, in `packages/core/src/bridge.ts`. `packages/engine-client` answers it from the engine.
- **Scripted agent** is the stand-in for an agent program, in `packages/agents/src/scripted.ts`. The tests, the web preview and a development build of the desktop app run it.
- **Fixture mode** is the real interface fed fixed sample data, with no engine. The visual tests run against it.
- **Row** is one behavior in `docs/parity.md`, the behavior checklist, with its id.

## The three ways to hurt yourself

1. **Touching a person's real agents or engine.** Develop against the scripted agent: the tests, `pnpm preview:web` and `pnpm desktop` run it. Never run or read a real `claude` or `codex`, their homes, or an OpenClaw home from a check or a tool. The one test that runs a real agent program is off unless `CLAWTRATE_REAL_AGENTS` turns it on. Run the engine's `serve` only with a `--home` of your own: its default home is a person's own engine. The development gateway behind `pnpm e2e` and the iPhone's checks is being removed; while it is here, never run `openclaw` without `--dev` or `--profile clawtrate-dev-<name>`, and never read or write `~/.openclaw`.
2. **Killing by name.** Stop only processes you started, by PID. Never kill by process name. Other checkouts and other agents run engines and preview hosts on the same machine.
3. **Publishing something private.** Everything pushed is public at once, and history keeps it after a fix. Check before you push, not after.

## Where code lives

- `packages/engine` (`@clawtrate/engine`) is the engine: the record, the socket, the turns, the tools a bot's agent can call, bringing bots over, and the `clawtrate-engine` program with `serve`, `pair`, `service` and `update`. [docs/engine-v2.md](docs/engine-v2.md) is its guide.
- `packages/agents` (`@clawtrate/agents`) holds the adapter interface, the Claude Code and Codex adapters, the scripted agent and the recording player.
- `packages/engine-client` (`@clawtrate/engine-client`) is the app's client of the engine. It follows the engine, folds what it sends into the `@clawtrate/core` state, and answers the bridge's commands.
- `packages/import` (`@clawtrate/import`) reads OpenClaw's home on a machine, read-only, for the engine to bring bots over.
- `packages/machines` (`@clawtrate/machines`) finds, reaches and looks at another machine over SSH, for the app to put the engine there.
- `packages/core` (`@clawtrate/core`) holds the bridge, the state stores and the view models the interface reads. No DOM and no Node-only APIs in shared code. The host injects WebSocket, storage and signing, so the same core runs in Electron, Node and Expo. Node implementations live behind `@clawtrate/core/node`.
- `packages/ui` (`@clawtrate/ui`) holds the React interface shared by the desktop app, the web preview and the fixture mode.
- `packages/push-sender` (`@clawtrate/push-sender`) is the service that takes the engine's notifications to a closed iPhone.
- `apps/desktop` is the Electron app: the main process, the engine's own utility process (`src/engine`), the preload script, the renderer entry, the web preview host, the fixture mode and the packaging configuration. The same renderer also runs in a browser through the web preview host.
- `apps/mobile` is the Expo iOS app. It joins a machine's engine through `packages/engine-client`. It is in development on `main` and has no release yet.
- `tools/brand` makes the icons from the logo. `tools/credits` generates `CREDITS.md`, `THIRD_PARTY_NOTICES.md` and the shipped desktop, web and iPhone license notices (`pnpm credits:build`).
- `e2e-engine/` holds the end-to-end tests on the engine, `e2e-packaged/` the launch check for a packaged app, `e2e-updates/` the desktop update flow, `visual/` the visual tests and their records, and `test/` the repository-wide unit tests, such as the parity check.
- `docs/` holds the plan, the definition of done, the design, the research and the decisions. [docs/README.md](docs/README.md) lists them.
- `site/` is the website at clawtrate.dev: static files with no build step, `site/docs/`, the docs for people using the app, and `site/install.sh`, the optional Terminal install for the Mac beta.

The code from when the app was a client of an OpenClaw gateway is being removed: the gateway client in `packages/core`, `packages/relay-protocol`, `apps/desktop/src/setup`, `plugins/`, `tools/dev-gateway`, `tools/openclaw-update-check` and the `e2e/` suite. Build nothing new on it.

Workspace packages are named under the `@clawtrate` scope. A builder may change this layout when it has a reason. Record the reason in `docs/decisions.md`.

## Verifying

TypeScript is strict. `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm e2e:engine` and `pnpm visual` must pass before work is handed over. The screenshot tests gate on each screen's text record (`.aria.yml` in `visual/baselines/linux/`, the same on every system) and rule checks, with no picture. `pnpm visual:update <spec>` writes or refreshes its records; read them before you commit. The `pictures` label on a pull request makes pictures to look at. Run `pnpm check:packaged` when you change packaging or the main process. [docs/development/testing.md](docs/development/testing.md) says what each check covers.

A check that fails only sometimes is a defect. Find out whether the app or the check is wrong before you touch the check. CI runs each visual test once more after a failure, and the run's summary lists by name each test that passed only on the retry. Those still need fixing.

## Pull requests and commits

- One issue, one pull request. Start the body with `Closes #<number>`, or `Part of #<number>` when the issue takes more than one.
- `main` gets one squashed commit per pull request, and its whole message is the pull request's title with its number. The title has to make sense on its own in `git log`. The body stays on the pull request.
- The title is `type: what changes for the person using Clawtrate`, under 72 characters. Types are `feat`, `fix`, `docs`, `test`, `ci`, `refactor` and `chore`. Name what someone can now do or what stops going wrong, not the function you changed. `fix: a stopped run no longer restarts after a reconnect` is right. `fix(core): guard the lease generation in releaseControl` is not. Neither is a title that lists every part of the change in one long sentence.
- Describe the problem in a sentence or two, then explain the change and how you checked it. Use short, plain sentences, active voice and concrete words. Delete the template's comments.
- End every Clawtrate PR body with the model and coding harness that did the work. Write `AI: MODEL via HARNESS` using the names the tool shows. If several pairs contributed changes, put each on its own line in the final paragraph. If no AI contributed, end with `No AI used.`
- Before approving or merging, verify the disclosure. If it is missing or incomplete, ask the author to supply it and leave the PR open. Never guess another contributor's model or harness.
- Interface changes need before and after screenshots at desktop and phone width.
- CodeRabbit reviews every pull request into `main` that is not a draft. Treat its comments like any other review: check each against the code, fix the real ones, and reply with the reason when one is wrong. Nothing waits on it.
- Commits on a branch are small and describe the change. Keep the AI disclosure in the PR body. Leave co-author trailers, "generated with" lines and tool credits out of commit messages and PR titles.

## Documentation

- The README is for someone deciding whether to use Clawtrate. Keep it short, and put the detail in `docs/`.
- `site/docs/index.html` is the docs page for people using Clawtrate, at clawtrate.dev/docs/. Update it when the words on a screen or the steps of a flow change. It says only what a released build does. The same holds for `site/use-cases/index.html`, the use cases page.
- `docs/development/` explains how to run, test and package Clawtrate. Update it when a command or a flag changes. `docs/engine-v2.md` explains the engine; update it when the engine changes.
- `docs/decisions.md` records why things are the way they are, where the code cannot show it. When a decision changes, rewrite its section instead of adding a second account below it.
- `docs/parity.md` changes only in the rows your work covers. Never renumber a row.
- Research that the plan relies on goes in `docs/research/`. Plans, scratch notes and agent working files stay out of the repository, and work is tracked in issues.
- Do not document what the code already says. Link to the source instead of copying it.
- Write plainly. Use short sentences, the active voice and concrete words, and no marketing language.

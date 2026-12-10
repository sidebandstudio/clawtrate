# The engine

How the engine is built, how to run its tests, and where a change goes.

## What the engine is

The engine is a local program. It keeps a record of bots, tasks, messages and turns in one SQLite file. It serves that record to the app over one WebSocket. When a bot has to answer, it starts the agent program the person already has, `codex` or `claude`, and writes down what the program reports.

What it never does:

- It holds no sign-in. An agent program runs on the person's own settings and sign-in. The engine only starts it, and never opens anything inside an agent program's home. When it imports from another product, files that hold only sign-ins are never opened, and from a settings file that may also hold keys only the named fields are kept.
- It calls no model itself. Even a task's name is asked of the bot's own agent program.
- The `clawtrate-engine` program takes the owner's secret from a descriptor its parent passes (`--secret-fd`), never from an argument or an environment variable. A terminal is refused (see [Run the engine](#run-the-engine)).
- It listens on `127.0.0.1` unless told otherwise.
- When it imports from another product, it changes nothing that product keeps. Files are opened read-only. A database the other product has open is read the way SQLite lets a second program read it, which only marks the read in that database's shared-memory file.

## The packages

| Package                  | What it owns                                                                                                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/engine`        | The engine: the record, the socket, the turns and the `clawtrate-engine` program. `@clawtrate/engine/wire` exports the frame types alone.                                                                                       |
| `packages/agents`        | The adapter interface, the Codex and Claude adapters, the scripted agent and the recording player.                                                                                                                              |
| `packages/import`        | Reads another product's home on this computer and changes nothing it keeps. The code names the two it reads `openclaw` and `hermes` (`readOpenClawHome`, `readHermesHome`). Only the engine's `import` folder uses it.          |
| `packages/engine-client` | The app's client of the engine. It says hello, follows the shell and the open tasks, folds frames into the `@clawtrate/core` state, and reconnects from the sequences it holds. A command it cannot answer gets `NotAvailable`. |
| `packages/machines`      | Finds, reaches and looks at another machine over SSH, for the app to put the engine there. It has no SSH of its own: the app hands it a transport. See [Machines over SSH](#machines-over-ssh).                                 |

Inside `packages/engine/src`:

| Folder          | What it holds                                                                                                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents`        | Each agent program on the engine's computer: the look (`setup.ts`), the models it lists (`models.ts`), its install (`install.ts`) and the start of its sign-in.                  |
| `subscriptions` | The person's subscriptions of each agent program (`record.ts`).                                                                                                                  |
| `bots`          | A bot is a folder under `<home>/bots`. This is the only code that makes, reads, changes or removes one. `files.ts` is the file code that never follows a link.                   |
| `tasks`         | Task commands and state (title, pin, archive, delete), each bot's main task (`main.ts`), and naming a task through its bot's agent (`naming.ts`).                                |
| `turns`         | The commands that start, steer, stop and answer turns (`commands.ts`), their rows (`state.ts`), and the runner that opens agent sessions and reports their events (`runner.ts`). |
| `checkins`      | Messages a bot gets on a schedule: their commands, schedules, and the scheduler that fires them.                                                                                 |
| `tools`         | The tools a bot's agent can call on the engine, over MCP at `/mcp` on the engine's own HTTP server. One file a tool. Each session gets its own token.                            |
| `import`        | Copies the bots a person picks from another product's home into the record, through `packages/import`'s readers.                                                                 |
| `wire`          | The frames (`frames.ts`, which imports nothing, so app code can use it without Node), the scope tables (`scopes.ts`) and the frame size limit (`protocol.ts`).                   |

Open these files first:

| File           | What it is                                                                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `start.ts`     | `startEngine`: puts the record, the bots, the turns, the worker, the tools and the socket together.        |
| `record.ts`    | `EngineRecord`: commits a command, answers reads, follows a task, tells subscribers, starts the worker.    |
| `schema.ts`    | The numbered migrations, opening the database, and transactions.                                           |
| `server.ts`    | The WebSocket at `/ws`: hello, scopes, commands, reads, calls and follows.                                 |
| `bin.ts`       | The `clawtrate-engine` program.                                                                            |
| `real.ts`      | The real adapters and the environment the agent programs get. Tests never call it.                         |
| `situation.ts` | What a bot is told of where it is: when its session opens, and in a short note before each turn's message. |
| `rules.ts`     | The engine's own words to every agent, after the bot's own.                                                |

`commands.ts`, `state.ts` and `reads.ts` hold the built-in tables of deciders, projectors and readers. `effects.ts` and `worker.ts` run the work that happens after a commit.

## Run the tests

Node 26 and pnpm 11. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm --filter @clawtrate/engine typecheck
pnpm --filter @clawtrate/agents typecheck
pnpm --filter @clawtrate/import typecheck
pnpm --filter @clawtrate/engine-client typecheck
pnpm exec eslint packages/engine packages/agents packages/import packages/engine-client
pnpm exec prettier --check packages/engine packages/agents packages/import packages/engine-client
pnpm exec vitest run packages/engine/ --maxWorkers=2
pnpm exec vitest run packages/agents/ --maxWorkers=2
pnpm exec vitest run packages/import/ --maxWorkers=2
pnpm exec vitest run packages/engine-client/ --maxWorkers=2
```

A path is matched as text, so keep the trailing `/`: `packages/engine` alone also runs `packages/engine-client`. Some engine tests have 5 seconds and time out when every core runs a test file; `--maxWorkers=2` keeps them in time.

CI runs `pnpm lint`, `pnpm typecheck` and `pnpm test`, which cover the whole repository and take longer.

No test starts a real agent program or reads a real home. Two stand-ins take the agent's place:

- **The scripted agent** (`packages/agents/src/scripted.ts`). It plays one script a turn: say, work, ask, pause, end. An engine test passes it under a bot's agent kind, with a made-up environment:

  ```ts
  const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hi", "Hi there."] }]] });
  const engine = await startEngine({
    home,
    ownerSecret,
    agents: new Map([["codex", agent]]),
    env: {},
  });
  ```

- **Recordings** (`packages/agents/test/recordings/<scenario>/<agent>_transcript.ndjson`, listed in `packages/agents/test/recordings.ts`). Each is one agent's traffic as JSON lines: a header, then frames the adapter must send and frames the player sends back. The adapter tests play them in place of the program (see [How an adapter starts an agent](#how-an-adapter-starts-an-agent)).

Tests make their folders with `tempDir` (`test/temp-dir.ts`). Each run gets its own temporary folder (`test/run-temp.ts`), and a run whose tests pass but leave something behind in it fails.

One test is the exception, and it is off unless you turn it on. `packages/engine/test/situation-real.test.ts` runs only when `CLAWTRATE_REAL_AGENTS` is `codex` or `claude`. It then starts that agent program, signed in as it already is on your computer. It needs that program installed and signed in.

### The proofs

`packages/engine/proofs/clean-runner.ts` runs the engine against the real programs. `.github/workflows/engine-proofs.yml` runs it on GitHub-hosted `macos-15` and `ubuntu-latest` runners, which are thrown away after each job. It runs on a pull request to `clawtrate-engine-v2` that changes `packages/engine/src/agents/`, `service.ts`, `serve.ts`, `control.ts`, `bin.ts`, an adapter's `launch.ts`, `packages/engine/proofs/` or the workflow, and when started by hand. It is not a required check.

Both the workflow and the script refuse to run unless `GITHUB_ACTIONS` and `RUNNER_ENVIRONMENT` say a GitHub-hosted runner, the account is `runner`, and the home is that account's usual one on a hosted macOS or Linux runner (the two paths are in the script). The workflow checks before anything is checked out, the script before it starts anything. Don't run it on your own computer; it refuses there.

It proves, in order:

1. `serve`, `status`, `pair`, a device paired with the code and given `read`, `operate` and `manage`, `sharing off`, and `serve` stopped.
2. On macOS, each agent's program installed by `agent.install`, under the lock, with the installer's `PATH`, and no shell profile made or changed (see [Installs](#installs)). On Linux, each agent's row shows its install command and `agent.install` answers `not-supported`, starting nothing.
3. Each agent's own sign-in started and stopped, where its program is there.
4. `service install`, `status`, `pair`, the engine ended by its pid and started again by the system, and `service uninstall`.

Each check that holds prints a line starting `proved:`; a line starting `seen:` is a fact it noticed and did not check. The first check that does not hold ends the run with one line, `not proven: <why>`, and a failing exit. An error that is not a check also prints its stack. No secret, code or token is printed.

What it cannot prove: anything on Windows (the workflow has no Windows runner, and the script prints that it does not prove that system and stops); an install on Linux; a finished sign-in, so no turn runs on a real program; and what a person's own computer has that a fresh runner does not.

## Run the engine

```sh
home="$(mktemp -d)/home"
secret="$(openssl rand -base64 33)"
sleep 2 | node packages/engine/src/bin.ts --home "$home" --secret-fd 3 3< <(printf '%s\n' "$secret")
```

It prints one line once it listens, then stops when its standard input ends:

```json
{ "port": 52346, "engineId": "3b3e8a60-dcc1-4a2d-9a0d-c235ae59e26e" }
```

- `--home <folder>`: the engine's folder, made when missing. It holds `record.sqlite`, `bots/`, and the folders for files (`files/`, `task-files/`, `uploads/`). The engine sets the folders to `0700` and the record to `0600`. One engine at a time runs in a home: a second one is refused with `Another engine is running in <home>.`
- `--secret-fd <n>`: a descriptor the parent passes, usually a pipe, 3 or more (0 to 2 are the engine's own). The engine reads the owner's secret up to its first line break, then closes it. A terminal is refused. The secret is at most 1024 bytes, at least 32 characters, and has at least 16 different characters.
- It stops when its standard input ends, or on `SIGTERM` or `SIGINT`. It closes every agent session it started. On a bad argument or secret it prints the reason on standard error and exits with 1.
- While a paired device or a tunnel entry points at it, the engine keeps its port and asks for the same one at its next start. When another program holds that port, it prints one line on standard error and exits with 3 (`PORT_TAKEN_EXIT` in `bin.ts`). It never moves to another port. A program that starts the engine can tell this exit from any other failure. Once no device and no tunnel entry points at it, the engine forgets the port.

The `3< <(…)` form is bash. A parent program passes the pipe as a fourth entry of the child's standard streams instead.

An empty home has no bots, so the run above starts no agent program. Once a bot exists and gets a message, the program uses `realAgents()`, which starts the person's own `codex` or `claude`. That needs the program installed and signed in on your computer. When a client follows the shell, the engine looks at each agent program it has not looked at in the last minute (`FOLLOW_LOOK_MS`): whether it is installed and signed in, and the models it lists (see [Models and efforts](#models-and-efforts)).

A program that runs the engine in its own process calls `startEngine` (`start.ts`) instead:

- `home` and `ownerSecret`, as above.
- `agents`: the adapter for each agent kind a bot can run on (`codex`, `claude`), as a `Map`. Tests pass the scripted agent.
- `env`: the environment an agent's program is started with. Nothing else reaches it.
- Optional: `host` (default `127.0.0.1`), `port` (0, the default, lets the system pick), `allowedHosts`, `allowedOrigins`, `importFrom` (without it, importing is not available), `clock`, `computer` (what each bot is told of the computer it runs on), `setUp` (without it, an install and a sign-in are refused), `tunnel` (without it, the shell has no `tunnel` and its calls are refused), `control` (the socket `serve` opens) and `fixedPort` (for `serve`).

It resolves with `{ port, engineId, close() }` once the socket listens.

### In the desktop app

The desktop app runs its engine in an Electron utility process of its own, so an agent's work never stalls its windows.

- `apps/desktop/src/engine/process.ts` is the main process's side. Each start makes a new owner's secret and hands it, with the home and, after the first start, the port the engine listened on, over the process's port alone: never in arguments, the environment or a file. An engine that ends unasked is started again after a wait that doubles from `RETRY_FIRST_MS` to `RETRY_MAX_MS`. On quit it asks the engine to stop, and ends the process only past `STOP_WAIT_MS`.
- `apps/desktop/src/engine/utility.ts` is the process's side. It calls `startEngine` and answers `ready` with the port and the engine's id, or `PORT_TAKEN`.
- `apps/desktop/src/engine/mode.ts` decides the home and the agents. A person's own launch keeps the home in the app's data folder and gets the real agents. Any other launch must have a data folder of its own and gets the scripted agent, unless `CLAWTRATE_REAL_AGENTS` names one real kind. Only a person's own launch imports, installs, signs in or uses the tunnel.
- `apps/desktop/src/engine/login-path.ts` reads the person's `PATH` from their login shell on macOS and Linux, so an app started from the Dock finds the same agent programs as a terminal.
- `apps/desktop/src/host/engine-runtime.ts` connects one `@clawtrate/engine-client` client as the owner, and checks that the engine that answers is the one that started.

### With no app: `serve` and `pair`

On a computer nobody sits at, these commands run the engine and let the first device in. They work on macOS and Linux; on Windows they say they are not available yet.

```sh
node packages/engine/src/bin.ts serve [--home <folder>] [--port <n>]
node packages/engine/src/bin.ts pair [--home <folder>] [--host <name[:port]> | --tailscale | --here]
node packages/engine/src/bin.ts status [--home <folder>]
node packages/engine/src/bin.ts sharing off [--home <folder>]
node packages/engine/src/bin.ts tunnel on [--home <folder>] [--json]
node packages/engine/src/bin.ts tunnel off [--home <folder>]
```

- `serve` runs the engine in the foreground until `SIGTERM` or `SIGINT`, with the person's real agents and with agent set-up on, so a paired device may install an agent on macOS (see [Installs](#installs)). It prints the home, the port, and that `pair` lets a device in.
- `serve` also lets the engine use Tailscale on that computer, through its tunnel (`src/tunnel/`, the calls `tunnel.on`, `tunnel.off` and `tunnel.look`). `pair --tailscale` adds the engine's entry, and `tunnel off` removes it; `pair` with no address only looks. `serve` prints one line each time its entry is added or removed.
- Nobody holds the owner's secret under `serve`, so no app can start `agent.sign-in` there; a paired app may sign an agent in with `agent.sign-in.away` (see [Installs](#installs)). An agent can also be signed in by running its own sign-in command in a terminal on that computer. The agent's entry in the shell shows that command as `signInCommand` (`codex login` or `claude auth login`).
- Its home is `--home`, else `~/.clawtrate-engine`, apart from the app's own engine. Besides the record and `bots/`, it keeps `serve.json` (`0600`: the host `pair` was last given) and, while it runs, `control.sock`. A `serve.json` that cannot be read or understood fails `serve`, and the file is left as it is.
- Its port is `--port`, else the last one, else 4790. The engine keeps it in its record whether or not anything points at it, because a person's own tunnel may. A port in use fails the start, and so does one that anything answers on at `127.0.0.1` or `::1`, such as a program listening on every address. Either way `serve` prints the engine's one line and exits with 3. It never moves to another port.
- No owner's secret is kept or asked for. `serve` makes one at random for the run, in memory only, and nothing uses it.
- `control.sock` is how `pair` reaches a running engine. The home is `0700` and the socket `0600`, so being able to open it is the proof: the same user on the same computer, with no secret.
- That proof reaches further than `pair`. A code can be asked for this computer itself (`"host": null`), so any program running as that user, a bot's agent included, can let itself in as a device, with everything a paired device may do, across every bot. A bot whose agent already has the run of the computer gains nothing it did not have. An engine started by the app has no such socket.
- The tunnel is the same: such a program can send `tunnel-on`, then ask for a code, and so let in a device elsewhere on the tailnet. It could already run Tailscale's own command to that end; what is new is that opening the socket file is enough. `serve`'s line for each add and remove shows a person watching it a change they did not ask for.
- The socket takes one line of JSON and answers one, then closes. Each request is done as the owner:
  - `{"request":"code","host":…}` makes a code. With no `host`, the code carries the host the engine's tunnel serves it at; with none, the answer is `no-address` and no code is made.
  - `{"request":"status"}` answers the port, the engine's id and version, sharing, and the tunnel as the shell shows it, or `null` for an engine without one.
  - `{"request":"sharing-off"}` turns every device out.
  - `{"request":"tunnel-on"}` and `{"request":"tunnel-off"}` answer what `tunnel.on` and `tunnel.off` answer. Each has 60 seconds as a whole, its wait for its turn included; past them the command running is cut and the answer is `failed` with `slow`, or `pending` once the add has run. A code that waits on the tunnel's host as long is answered `slow`, and none is made. The commands wait longer than that for each.
- Anything else is refused. A request is at most 1024 bytes and must come within 5 seconds. A connection keeps its place until its answer is written, or, if it closed first, until its request's work has ended; it is then written nothing. A request whose connection closed before its work began is not done, but a client that leaves looks like one that only ended its writing side until its answer is written, so its work is done and the places bound how much there is. A client may end its writing side after its line, as a pipe into a socket tool does, and still gets its answer. What it sends after its answer is read and dropped until it closes, for a second at most, so the answer is never lost to a reset. At most 4 connections hold a place at once; one more is answered `busy`. A socket file left by an engine that died is removed once the home's lock is held; a link or a file at that path is refused. An engine started with `--secret-fd` opens no socket.
- `pair` prints a code, when it expires, the address, and a link a phone opens (`clawtrate://pair?host=<host>&code=<code>`). The address is `--host` (kept for next time), else the kept one, else the host the engine's own look finds serving its port on Tailscale, whether the engine added that entry or a person did by hand. A host is kept as a client sends it: lower case, and without `:443`. With none, no code is made and `pair` says what to pass.
- `pair --here` makes a code for this computer itself, for a client that reaches the engine on its own loopback, as the app does through an SSH forward from another computer (see [Machines over SSH](#machines-over-ssh)). It prints only the code and when it ends, writes nothing to `serve.json`, and refuses with the same words as `pair`. Like `pair`'s other forms, it turns sharing back on when it was off; it can't be given with `--host` or `--tailscale` (`usage`). A client redeems it on the engine's loopback name and port, so through a forward it sends that `Host`.
- `pair --tailscale` turns the engine's entry on first and makes a code that carries its host. When Tailscale can't serve the engine, `pair` names the reason and the command to run by hand, and makes no code.
- `tunnel on` turns the engine's entry on, as `pair --tailscale` does, and makes no code. It prints the host Tailscale serves the engine at (`Tailscale serves this engine at <host>.`). When Tailscale can't serve the engine, it names the reason and the command to run by hand, as `pair --tailscale` does, and exits with 1.
- `tunnel off` removes the entry the engine added. It leaves an entry it did not add, and one it added for an earlier port, and prints the command that removes each by hand.
- `status` prints the port, the engine's id and whether sharing is on; `sharing off` turns every device out.

#### One built file

`pnpm engine:build` builds the `clawtrate-engine` program into one file, `packages/engine/dist/engine.mjs` (`packages/engine/scripts/build.ts`, with the Vite the desktop app already builds with). A plain `node`, the Node 26 the repository pins, runs it from any folder with no `node_modules` beside it, and it takes every command here as the source does:

```sh
CLAWTRATE_ENGINE_VERSION=1.4.0 pnpm engine:build
node engine.mjs serve [--home <folder>] [--port <n>]
```

- Every package is in it, the agents' SDK included. Node's own modules stay Node's, `node:sqlite` among them. Nothing travels beside it: the engine has no native part, worker file or data file. `ws`'s two optional native helpers are left out, as in the desktop app, and `ws` uses its own code in their place.
- The agents' programs are never in it: they are the person's own, found on the computer. The Claude adapter always gives the SDK the person's own `claude` (`pathToClaudeCodeExecutable`, `packages/agents/src/claude/launch.ts`); only without it would the SDK look for the program its platform package ships, and that package is never installed (`pnpm-workspace.yaml`).
- `CLAWTRATE_ENGINE_VERSION` names the release, as `1.4.0` or `1.4.0-beta.2`; any other value fails the build. Built without it, the file's version is `unversioned`; run from source, it is `source`. The welcome frame's `version` is the same.
- `CLAWTRATE_ENGINE_TEAM_ID` names the Apple team, ten capital letters and digits, whose signature a package's `lib/node` must carry for `update` to take it on macOS (see [Brought up to date](#brought-up-to-date-update)); any other value fails the build. Built without it, `update` skips that check.
- `clawtrate-engine --version` (or `version`) prints one line: `clawtrate-engine 1.4.0, protocol 1, record schema 27`, with ` run from source` or `, an unversioned build` in place of the version. With `--json` it prints `{"version":"1.4.0","protocol":1,"schema":27,"team":"ABCDE12345"}`; `team` is `null` for a build given none, whose `update` does not check the signature.
- `packages/engine/test/built.test.ts` builds it once into a temporary folder and runs it there with a `PATH` that holds no program and a home of its own: `--version`, then `serve` on the port it says it listens on (once more on another if a program took the first), `status`, `pair --host` and `sharing off`, plain and with `--json`, over its socket, then `serve` ended by its pid and waited for. It adds about 3 to 9 seconds to the unit run, as the machine is loaded.

#### Answers a program reads: `--json`

`status`, `pair`, `tunnel on`, `service status`, `service install` and `service uninstall` take `--json`. Each then prints exactly one JSON object on standard output, on one line, and nothing else there; the sentences are left out, and the exit code is the one the command has without it. Paths in it are absolute; the examples shorten them with `~`. Without `--json`, each prints what it always has.

- `status`: `{"running":true,"home":"~/.clawtrate-engine","port":4790,"engineId":"…","version":"1.4.0","sharing":true,"devices":2,"tunnel":{…}}`. `tunnel` is what the control socket's `status` answers, or `null` for an engine without one. With no engine running: `{"running":false,"home":"…"}`, and the exit code 1.
- `pair`: `{"code":"…","host":"box.tailnet.example","expiresAt":"2026-12-09T18:30:00.000Z"}`. The host is chosen as above; `host` is `null` only for a code made for this computer itself. `pair --here` prints `{"code":"…","expiresAt":"…"}` and no host. The code is printed there and nowhere else: never logged, kept or put in an error. When no code can be made, `pair` refuses with `no-address`, `slow` or `tunnel` (below).
- `tunnel on`: `{"on":true,"host":"box.tailnet.example","port":443}`, the name and the HTTPS port as the engine's status says them once the entry is on; `{"on":false}` if its status does not show it yet. It refuses with `no-engine`, `busy`, `tunnel` (Tailscale can't serve the engine, or the engine has no tunnel) or `slow`.
- `service install` and `service status`: `{"installed":true,"running":true,"unit":"~/Library/LaunchAgents/dev.clawtrate.engine.plist"}`. `running` is whether the system says the service runs; `install` asks it once more after it has started the service. On Linux they add `"lingering":"on"|"off"|"unknown"`, and with `off`, `"lingerCommand":"sudo loginctl enable-linger <user>"`.
- `service uninstall`: `{"installed":false,"unit":"…","removed":true}`; `removed` is false when nothing was installed.
- A refusal is `{"refused":"<reason>"}`, with a non-zero exit and nothing on standard error. The reason is one of: `usage` (an argument the command can't take), `platform` (not on this system), `root`, `no-engine` (no engine answers in the home), `busy`, `no-address`, `tunnel` (`pair --tailscale`: Tailscale can't serve the engine), `slow` (the tunnel took too long; no code was made), `settings` (`serve.json` can't be read or understood), `unit-not-ours` (a link, a folder or a file the engine did not write is at the unit's path), `engine-running` (an engine the service does not run holds the home), `unit-value` (a path or `PATH` the unit can't carry), `no-session` (a Mac with nobody logged in at its screen), `update`'s own words (below) and `failed` (anything else). The list is `RefusalReason` in `src/refusal.ts`.
- The control socket's `status` answer also carries the engine's `version`.

#### Kept running: `service`

```sh
node packages/engine/src/bin.ts service install [--home <folder>]
node packages/engine/src/bin.ts service uninstall [--home <folder>]
node packages/engine/src/bin.ts service status [--home <folder>]
```

- `service install` makes `serve` a service of the person's own, started at login and started again when it stops. It installs a user-level service only, and nothing here needs or asks for administrator rights. On Windows it says it is not available yet.
- `serve` and `service install` refuse to run as root (the effective user id 0): "Clawtrate doesn't run bots as root.", or `{"refused":"root"}` with `--json`, before anything is written. `serve` takes no `--json`.
- On macOS it is a launch agent, `~/Library/LaunchAgents/dev.clawtrate.engine.plist` (a label apart from the app's `dev.clawtrate.desktop`): run at load, kept alive, 5 seconds between starts, working in the person's home. It is loaded with `launchctl bootstrap gui/<uid>`, into the person's own session, so it runs while they are logged in on that Mac.
- That session is the person's login at the Mac's screen: `gui/<uid>` is made when they log in there (launchctl(1)). On a Mac with nobody logged in at the screen, as one reached only over SSH, `bootstrap` fails, and launchctl exits with its error's code: 112 ("Could not find specified domain") or 125 ("Domain does not support specified action"). `install` then says "Nobody is logged in at this Mac's screen, so the service has no session to start in; it starts when you next log in there.", or `{"refused":"no-session"}` with `--json`, and exits with 1. The unit stays written, so the launch agent loads at that next login. Only a real Mac with nobody at its screen can confirm the two codes.
- On Linux it is a systemd user unit, `~/.config/systemd/user/clawtrate-engine.service` (or under `XDG_CONFIG_HOME`): restarted always, 5 seconds apart, at most 5 starts in 300 seconds, wanted by `default.target`. It is enabled and started with `systemctl --user`. It keeps running after a logout only with lingering on. When it is not on, `install` first tries to turn it on for the person's own user, with no `sudo` and nothing asked (`loginctl --no-ask-password enable-linger <user>`, standard input closed, ended after 10 seconds, `LINGER_COMMAND_MS`), then looks again; `status` only looks. `install` and `status` then say whether it is on, off, or not known (the system did not say, with the command to check by hand: `loginctl show-user <user> --property=Linger`); when it is still off, the line an administrator runs to turn it on, `sudo loginctl enable-linger <user>`. An `install` that finds the same unit already running says that line too when lingering is not on after its try. Whether a person may turn it on for themselves is the system's policy: polkit's `org.freedesktop.login1.set-self-linger`. Its output goes to the log with `append:`, which needs systemd 240 or later; an older one ignores that setting and the output goes to the journal. A unit that failed to start 5 times within 5 minutes stays stopped until `service install` is run again or the user manager starts afresh, as at the next login.
- The service runs the program it was installed from: the Node program and the engine's entry file that ran `install`, with `serve --home <home>`. Moving or deleting either breaks it; `status` says so, and installing again repairs it.
- From a packaged engine, the unit names a path that stays through an update. The package keeps one folder a version and a link to the one in use:

  ```text
  <root>/<version>/bin/clawtrate-engine   a launcher that runs ../lib/node ../lib/engine.mjs
  <root>/<version>/lib/node               the Node program
  <root>/<version>/lib/engine.mjs         the built file
  <root>/current                          a link to the version in use
  ```

  When the running file is `<root>/<version>/lib/engine.mjs`, `lib/node` is beside it and `<root>/current` is a link that resolves to `<root>/<version>`, the unit names `<root>/current/lib/node` and `<root>/current/lib/engine.mjs`, never the version's own folder (`stableProgram` in `service.ts`). `current` and the version's folder are taken for the same when they are one folder by device and file number, never by the spelling of their paths, which a file system that does not tell case apart may give either way. It is decided from where the running file is, and `<root>` is wherever that is; the engine's home is still `--home`, else `~/.clawtrate-engine`. Run from a checkout or any other folder, the unit names the program as it is.

- After an update has pointed `current` at a new version, `service install` finds the same unit: it is not written again. When the system says the service runs and its engine answers with another version than the one running `install`, the service is restarted once, on the new version (`ran version <old>; it is started again on <new>`); run again, it changes nothing. When the unit names `current` and the running engine does not say its version, the update is not taken for applied: `install` says the service still runs the version it had and that running it again applies the new one, or with `--json` refuses with `busy` (the engine answered busy), `slow` (no answer in time), `no-engine` (none answers on the socket yet) or `failed`, and exits with 1. Outside such a folder, a re-run says what it always has. A restart stops the engine as `SIGTERM` does: the engine closes every agent session it started, so a turn that is running then ends, and at the next start it is marked `stopped` with `engine-restarted` and a line in its task, as after any restart. The system waits for the engine to close before it kills it: 20 seconds for a launch agent, 90 for a systemd unit, their defaults. On Linux the Node program's path is the first word of `ExecStart`, which systemd takes with no variables and refuses with a backslash, a quote, `*`, `?` or `[` in it: such a path is refused at `install`. A launch agent runs its program with no shell, variables or globbing, so any path is taken there.
- Its environment is the `PATH` that `install` was run with, so it finds the same agent programs as that terminal, and `HOME`. No other variable is carried from the person's environment. The unit also sets one variable of its own, `CLAWTRATE_ENGINE_SERVICE=1`, which is how `serve` knows it runs under the service. That `PATH` stays as it was until the next `install`: a later change to the shell's `PATH` is not seen, and a program placed later in any folder on it is what the always-on service finds, so those folders should be the person's own. A `PATH` with an empty or relative entry is refused at `install`, with one line.
- Its output goes to `service.log` in the engine's home. When `serve` starts under the service (the unit's own variable is set and its output is that log) and the log is past 10 MB, the log is copied to `service.log.1`, the one older copy kept, and emptied. A `serve` run by hand, redirected or not, never has its output touched.
- `install` writes nothing while an engine already runs on the home, unless it is the service's own. The same unit already there is not written again, and when the system has not loaded it or it is not running, it is started; a different one of ours (the program moved, the home changed) is rewritten and the service restarted. A unit of ours that was edited by hand is rewritten. A link, a folder, or a file it did not write at the unit's path is left as it is. The unit is written to a new file and renamed into place, readable by all and owned by the person.
- With no `--home`, each command uses the home the unit names, else `~/.clawtrate-engine`, and the lines that say to install again name that home. A `--home` that differs from the unit's moves the service there, and `install` says so before it changes anything.
- `service uninstall` stops the service and removes its unit. The engine's home, its record and its bots stay. When the stop fails, the unit is removed only when the system says the service is not loaded (`launchctl print` exits with 113, "Could not find service") or not active (`systemctl --user show` says `LoadState=not-found` or `ActiveState=inactive`); otherwise it stays, and the command says why. The 113 is the code the system's tool gives for a service it cannot find; any other answer counts as not being able to tell, so the worst case is a unit left in place with a line saying why.
- `service status` says whether the unit is installed and what it runs; whether the system has it loaded and running, loaded and not running, or not loaded, with the line that repairs it; and whether the engine answers on its socket, with its port and sharing.
- Each program `service` runs is ended after 30 seconds or past 64 KB of output, and one cleaned line of what it said is printed.

#### Brought up to date: `update`

```sh
clawtrate-engine update [--json]
clawtrate-engine update --back [--json]
```

- `update` brings a packaged engine (the layout above) to the newest release. Run from anything else, a checkout, a built file with no layout around it, a build with no version, or a version that is not the one `current` names, it refuses `not-packaged` and fetches nothing. Like `serve` and `service install`, it refuses root. It refuses an argument other than `--back` and `--json`.
- The feed is `https://clawtrate.dev/updates/engine/feed.json`, and its signature is beside it at `feed.json.sig`: `{"format":1,"version":"1.4.0","releaseDate":"…","files":{"darwin-arm64":{"url":"…","size":…,"sha256":"…"},…}}`, with one entry per `darwin-arm64`, `darwin-x64`, `linux-x64` and `linux-arm64`. Each package is `clawtrate-engine-<version>-<os>-<arch>.tar.gz`, one folder of that name holding `bin/`, `lib/`, `manifest.json` and `LICENSES/`.
- The address and the keys are the build's own: `UPDATE_FEED` in `src/update.ts`, and `UPDATE_KEYS` in `src/update-keys.ts`, a module with nothing else in it. A signature by any key on the list is taken, so a new key is added there before the feed is signed with it. Nothing in the arguments or the environment can name another feed, file or key; the tests hand their own fetch and keys to `runUpdate`, which the command gives only the constants. A build may set another feed with `CLAWTRATE_ENGINE_FEED_URL` (an `https://` address of ordinary URL characters, at most 2,048 long, with no user, password or fragment, or the build fails); it still needs a signature by a key on the list, and such a build says so: `--version --json` gains `"feed"`, `--version` names it in its line, and `update` first names the feed's host.
- Each step takes nothing from what has not passed the one before it:
  1. `feed.json` and `feed.json.sig` are fetched over https only, following at most 5 redirects, each to https; at most 16 KB and 256 bytes, 30 seconds each. Any failure is `no-feed`.
  2. The signature is checked over the exact bytes fetched, before they are read: the file is the base64 of a 64-byte Ed25519 signature and nothing else, with one line break after it at most, checked with Node's own `crypto.verify`. Otherwise `bad-signature`, and nothing more is read from them.
  3. The feed is read: `format` 1, a `version` the build would take, and for this system and architecture an `https` address, a whole `size` from 1 byte to 256 MB, and a `sha256` of 64 hex characters. Otherwise `bad-feed`; a system with no entry is `no-file`.
  4. **An older version is never taken from a feed, however validly signed.** The feed's version must come after the running one in the version order (`compareVersions` in `src/version.ts`: `1.4.0-beta.2` < `1.4.0-beta.10` < `1.4.0`; a `+` part is not compared). The same version answers that the engine is current and does nothing; an older one, or one only spelled apart, is `not-newer`.
  5. The package is downloaded into a folder of its own inside `<root>`, `.update-<random>`, so the last move is a rename on one file system, within 10 minutes. It stops the moment more arrives than the feed's `size`; then the size must be exact and the SHA-256 the feed's. Otherwise `bad-download`.
  6. It is unpacked there. The archive is read first, in the engine, at most 1 GB unpacked and 10,000 entries: only files, folders and links, every path inside the one folder of the package's name, none absolute, none with `..`, no name twice (in one Unicode form and one case, as macOS's file system tells neither apart), no set-user-id or set-group-id bit and nothing writable by others, no link that is absolute or has `..` in it, and `lib/node` and `lib/engine.mjs` there as files. Whatever `tar` could read as another name is refused: a header whose magic is not exactly POSIX ustar's or GNU's, GNU's fields where POSIX keeps its prefix, a GNU long name and a pax header for one entry in either order, and a pax header that would rename an entry another way (`size`, GNU sparse names, a global `path`). Only then does the system's `tar` unpack it (`tar -x -f <archive> -C <folder>`, no shell, `PATH` `/usr/bin:/bin`, 2 minutes). Its tree is then walked without following a link and must be the listing's: every entry there listed, as the same kind (a folder `tar` made for an entry inside it counts), each link with its listed target, every listed entry there, and no loose bit. Otherwise `bad-package`.
  7. On macOS, with a team built in, `lib/node` must be signed with a Developer ID Application certificate of that team, as for software given out outside the store: `codesign --verify --strict -R` with the requirement `teamRequirement` in `src/update.ts` writes: Apple's root at the top, the certificate above the program's own carrying the marker of Apple's Developer ID authority, the program's own carrying the marker only a Developer ID Application certificate carries (both under `1.2.840.113635.100.6`), and the team as its unit (30 seconds). So a development or store certificate of the team is not taken. Otherwise `bad-package`. A build with no team skips this, and says so: a line a person reads, and `"teamChecked":false` in the `updated` answer (`true` when it was checked; on Linux the field is not there).
  8. The new version is asked its own version: its `lib/node` runs its `lib/engine.mjs --version --json`, no shell, an empty environment, 15 seconds. It must answer the feed's version. Otherwise `bad-package`.
  9. The folder moves to `<root>/<version>`. A folder of that name already there, as a crash between this move and the next step leaves one, is not trusted: it is removed first, unless it is the one `current` names, which is `busy`. Then the version that ran is kept as the one previous version, named by the link `<root>/previous`, and `current` is swapped. Each link is swapped by making a new one beside it and renaming it over the old, so there is never a moment with no `current`.
  10. When a service of this layout is installed (its unit runs `<root>/current/lib/node`), it is restarted as `service install` restarts it after an update, and its engine must answer on the new version within 60 seconds. If it does not, `current` goes back to the version that ran, with `previous` as it was, and the service is restarted again and waited for the same way: when its engine answers on the version that ran, `update` refuses `rolled-back`; when it does not, `not-running`, with the line that starts it again (`clawtrate-engine service install`).
  11. Every other version's folder is removed; the ones `current` and `previous` name never are. A folder in it its owner can't write in is made writable to its owner first.
- One run at a time holds `<root>`: it makes `<root>/.update.lock`, holding its pid, only if none is there (written whole beside it, then linked into place), and removes it at its end. A second run answers `busy`. A lock is taken over when the run that made it is gone: its pid is not there (asked of the system with signal 0, which sends nothing; a pid of another user's counts as there), it holds no pid, or it is older than an hour (`LOCK_STALE_MS`), longer than any run's waits together. A pid the system has since given to another program keeps updates out until that program ends or the hour has passed.
- Once `current` is swapped and the service's engine answers on the new version, the answer is `updated`: what could not be removed at step 11 is left for the next run and never changes it. Each run, once it holds the root, first removes what earlier runs left directly in `<root>`, `.update-*`, `.current-*` and `.previous-*`, never following a link, and the version folders step 11 would remove.
- A refusal of any step before the move leaves `<root>` as it was, and its `.update-` folder is removed, read-only folders in it included. No refusal's sentence carries an address, a path or anything the feed or the package said.
- Without a service, `current` is swapped and an engine running now stays on its version until it starts again.
- `update --back` is local only and fetches nothing: it swaps `current` to the version `previous` names, keeps the one it left as `previous`, and restarts the service the same way, waiting for its engine on the version kept. If that does not come up, it goes back to the version it left and waits again, with `rolled-back` or `not-running` and sentences of its own, which name the version kept. With no such version on disk it refuses `no-previous`.
- A person reads one line a step: the version found, downloaded, checked, and now running. With `--json` it prints exactly one object: `{"updated":true,"from":"1.4.0","to":"1.5.0"}` (on macOS with `"teamChecked"`), `{"updated":false,"current":"1.5.0"}`, `{"back":true,"from":"1.5.0","to":"1.4.0"}`, or `{"refused":"<word>"}` with a non-zero exit. The words: `not-packaged`, `no-feed`, `bad-signature`, `bad-feed`, `no-file`, `not-newer`, `bad-download`, `bad-package`, `busy`, `rolled-back`, `not-running`, `no-previous`, `root`, `usage` and `failed` (a file or folder of the engine's that could not be changed).
- Its limits: the feed carries no expiry, so someone who controls the network between the engine and the feed can keep the engine on the version it has by serving an older signed feed or none (it is never moved to an older one). And a redirect is followed before the signature is checked, so such a person can send the engine's request for the feed to any https address; nothing from there is taken unless it is signed.
- On macOS's file system, a look through `current` at the very moment of its swap can fail with `EINVAL` rather than find either version; it is never missing. A service started then is started again by its system.
- `packages/engine/test/update.test.ts` runs it all with a key pair, a feed and packages made in the test, a stand-in `node` and stand-ins for the service's programs and `codesign`, handed in through a fetch of its own: nothing is fetched from anywhere. Only a real release can confirm the publisher's own archive and a real `codesign` on its Node program.

## Machines over SSH

`packages/machines` (`@clawtrate/machines`) decides how the app finds, reaches and looks at another machine the person already reaches over SSH, and how it installs the engine there, keeps it running, connects to it, updates it and removes it. The app's main process owns the SSH: it runs the system's own `ssh`, `ssh-keygen` and `tailscale` behind the `Transport` interface in `src/transport.ts`, and the package decides everything else: which machines are offered, what runs on the box and in which order, how each answer is read, and which state the app shows.

Its rules:

- It reads no file, starts no program, opens no socket and reads no environment variable. It has no Node or DOM types, and its lint rules refuse any import but its own files and the globals that reach out (`process`, `fetch`, `WebSocket` and others).
- Every command it asks the transport to run is a fixed text built from constants: `true`, the look's script under `sh -c`, `cmd /c ver`, and the scripts in `src/scripts.ts`, each run as `sh -c '<script>' sh <arg> …` with its values after it as positional arguments. No value is ever put into a script's text. The only arguments are the release package's version, address, size and SHA-256, the target (one of four constant words) and the look's home folder, each checked against its pattern and quoted by `shellQuote`. The machine's name is never inside a command; the transport passes it to `ssh` as its own argument, after `--`.
- Nothing a box prints is shown or kept beyond the home folder, the user's name, the engine's version, port and id, and Tailscale's host and port for it, each checked against its pattern. A state is a fixed word; the app writes the sentences. A command shown to a person (the lingering line) is built by the package from the look's checked user, never copied from what the box printed. A version a box reports is only compared: a box that claims the package's version is believed only for "nothing to download".
- Never as root, never outside the person's home on the box, and never the bots' own data: nothing under `~/.clawtrate-engine` but `program/` is written or removed.
- The pairing code is in one field of `connect`'s result and nowhere else. The transport keeps and logs nothing of a `run`'s output.
- It never asks the transport to accept a host key, answer a prompt or use a password. The options `ssh` gets are the package's own three lists in `src/transport.ts`: `StrictHostKeyChecking=yes`, `UpdateHostKeys=no` and `VerifyHostKeyDNS=no` (shown to the person); `BatchMode=yes`, no password or keyboard sign-in, no agent or display forwarding, no local or settings' remote command, no shared connection (not shown); and `ClearAllForwardings=yes` on `run`. A person's aliases, jump host or proxy command, keys and agent stay theirs; a jump hop gets none of these options.
- Every exported function that takes a name checks it first and calls nothing for one that fails (`bad-name`): the name reaches the transport only through `src/box.ts`, which a lint rule holds.

What it does:

- `foundMachines`: the plain `Host` names of the person's SSH settings and Tailscale's peers, with whether each is online and runs Windows. It reaches none of them.
- `reach`: `reached`, or `bad-name`, `root`, `host-unknown` (with the `ssh <name>` line to run once), `sign-in-failed`, `unreachable` or `ssh-failed`. It resolves the name, refuses a root user before anything is dialled, then runs `true`. Only when `ssh` itself fails does it look the host up in the known-hosts files the settings name: strict host-key checking is what refuses a key, so the lookup never gates the dial.
- `look`: `ready-to-install` or `installed`, with the system (`darwin` or `linux`), the machine type (`arm64` or `x64`), the user, the home folder and the engine found, or `windows`, `root`, `unsupported-system` (another system or machine type, or a Linux without GNU's C library 2.28 or newer) or `look-failed`.
- `install(transport, name, looked, pkg)`: the app hands the release's package, `{ version, files: { <target>: { url, size, sha256 } } }` (`checkPackage`: the version by its pattern, an https address of allowed characters, a whole size of at most 256 MiB, 64 hex characters). One script makes `~/.clawtrate-engine/program` (0700), downloads into a `mktemp -d` folder inside it with `curl` (https only, redirects to https only) or `wget`, stopped one byte past the size. On a box with only `wget`, a redirect can't be held to https; the size and the SHA-256 still guard what is installed. A download or an unpack that can't be written for a full disk is `install-failed` at `space`: the download is written by `head`, whose failure says so, and `tar` is read for "No space left on device" in the C locale, as GNU's says it (a `tar` that does not is `unpack`); checks the size and the SHA-256 (`shasum -a 256` or `sha256sum`); unpacks with `tar`; requires the one top folder `clawtrate-engine-<version>-<target>` and its `bin/clawtrate-engine`, `lib/node` and `lib/engine.mjs` as plain files; runs its `--version --json` for the package's version; moves it to `program/<version>`; points `current` at it by a new link renamed over the old (`mv -h` on macOS, `mv -T` elsewhere, so a link to a folder is replaced and never moved into); and links `~/.local/bin/clawtrate-engine` to `program/current/bin/clawtrate-engine`. The temporary folder is removed on every way out. One install runs at a time on a box: it holds `program/.install-lock`, made with `mkdir`, which only one run can do; a second answers `busy`, and a lock older than 30 minutes (longer than an install may take) is a gone run's and is taken over. Nothing is signalled. Every name a run makes on the way, its new links included, is inside its own temporary folder. A `current` that is not a link is refused before anything is downloaded (`current`). A `program/<version>` that `current` names is kept when it is whole; when it is not (a file gone), it is the one case where the folder `current` names is replaced: it is renamed into the temporary folder and the checked copy renamed into its place, so installing again repairs it. An engine running from the old copy keeps the files it has open and runs on until the next step's `service install` starts it again. The script says `installed` only after checking it: `current` is a link to the version, that folder is whole, and the `~/.local/bin` link leads to it (else `check`). States: `installed`, `no-download`, `checksum-mismatch`, `install-failed` (with a fixed `at`), `no-package`, `unsupported-system`, `bad-name`.
- `keepRunning(transport, name, looked)`: `service install --json` through the person's own shell (a login shell, or `-c` for csh and tcsh, which take `-l` only alone), so the service finds the agent programs their sessions find; then `tunnel on --json`. States: `running` (with `lingering` and the package's own `lingerCommand` when lingering is off on Linux, and `phone`, Tailscale's host and port, or null: the host must be a Tailscale name, two lower-case labels before `ts.net` (`PHONE_HOST_PATTERN`), and the port one of the engine's own tunnel ports, 443, 8443 or 10000, so a box can never have the phone sent to an address, `localhost` or another domain), `no-session`, `root`, `keep-running-failed` (with `at`), `bad-name`.
- `connect(transport, name)`: `status --json` (the engine must be running), a forward to its port, then [`pair --here --json`](#with-no-app-serve-and-pair). States: `connected`, with `localPort`, `enginePort`, `close`, `code`, `expiresAt`, `engineId` and `version`; `not-running`; `connect-failed` (with `at`); `bad-name`. The forward comes first, so no code is made for a connection that is not there. Connecting again to a machine added before is this same call.
- What the app does with the code: it redeems it at once through the forward, on the local port with the `Host` header of the engine's loopback name and `enginePort` (the engine answers only to that), and keeps the device's credential as for any engine. The package keeps nothing.
- `update(transport, name, looked, pkg)`: when the box's engine is older than the package's version by the engine's own order (`compareVersions`, imported from `@clawtrate/engine/version`), or says no version, `install` and then `service install` again, which restarts it once; else `updated` with nothing done. The engine's own `update` is not used: the app keeps a box on the app's version.
- `remove(transport, name)`: `tunnel off` first, while the engine still runs to take its entry off Tailscale (its answer is not read); `service uninstall --json`; then the program's `status --json`: an engine that still answers (one a person started by hand runs on from `program/` once its service is gone) stops the removal with `remove-failed` at `running`, and nothing is removed; then one script that removes the `~/.local/bin/clawtrate-engine` link only if it points into `~/.clawtrate-engine/program/`, and that folder. States: `removed`, `remove-failed` (with `at`), `bad-name`.
- `shownCommands(step, name, { looked, pkg })`: the exact `ssh` lines the app shows under "Show what runs" for `connected`, `installing` (with the install's arguments), `keep-running` and `connect` (the pairing command, never a code), built from the same constants.

Known limits:

- A box's own banner, or a command's own exit, can pick between `sign-in-failed`, `unreachable` and `ssh-failed`: the phrases are matched anywhere in `stderr`. It never puts any of that text in a state.
- A Tailscale device with the same short name as one of the person's SSH aliases is listed as one machine with it, though it may be another box. Nothing Tailscale says of it (Windows, offline) is carried onto the alias; the look says what the box is.
- A user name holding `@` is not accepted in a name.

The tests (`packages/machines/test`) hand the package a made-up transport and never reach a machine. `scripts.test.ts` runs the install and remove scripts with `sh -c` on the test's computer in a scratch home, with a `PATH` of links to the standard tools they name and stand-ins for the download; no real `curl` or `wget` is on it.

## The record

Everything that changes the record is a command: `{ id, kind, payload, at }`. The caller gives the id and the time.

1. A **decider** (one a command kind) reads the state and returns events and effects, or a refusal. It is pure: no I/O, no clock, and ids only from the `newId` it is given.
2. `EngineRecord.commit` writes, in **one transaction**, the command's receipt, its events, the state rows each event's **projector** changes, and its queued **effects**. A command id already decided writes nothing and returns the first result, so a client can send a command again safely.
3. After the commit, subscribers hear the events in order. The socket sends them on.
4. The **worker** runs effects after the commit: one at a time in each task's lane, up to 8 lanes at once, with separate lanes for work that has no task. A handler's report is committed as a command with the id `effect:<effect id>`, so one effect can never report twice. A failed effect is tried 3 times, waiting 1 second, then 2. At start, what was running when the last process ended is run again, failed or cancelled.

Events older than a day are pruned once every state row reflects them. Receipts stay.

The tables, from `schema.ts`: `meta`, `receipts`, `events`, `effects`, `tasks`, `messages`, `turns`, `items`, `requests`, `bots`, `check_ins`, `check_in_runs`, `removed_check_in_sources`, `imports`, `imported_files`, `files`, `subscriptions`, `subscription_state`, `devices` and `task_changes`.

**Migrations** are the `MIGRATIONS` list in `schema.ts`, numbered from 1. Opening the record runs the ones it lacks, in order, in one transaction. A record written by a newer schema is refused with `RecordTooNewError` and left as it was. To add one, append `{ version: <last + 1>, sql }`. Never edit a migration once it is merged. SQLite cannot change a `CHECK` constraint in place, so make the table again, as versions 10, 12, 14 and 15 do.

| Version | What it adds                                                                                                                   |
| ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1       | `receipts`, `events`, `effects`, `tasks`, `messages`                                                                           |
| 2       | What a command made, on its receipt                                                                                            |
| 3       | `turns`, `items`, `requests`; a task's agent session                                                                           |
| 4       | `bots`                                                                                                                         |
| 5       | A task's title source, pin, unread mark and archive time                                                                       |
| 6       | `check_ins`, `check_in_runs`                                                                                                   |
| 7       | `imports`, `imported_files`, and where an imported bot, task or message came from                                              |
| 8       | Bot renames, tasks a bot started, messages from another bot, `files`                                                           |
| 9       | One main task a bot                                                                                                            |
| 10      | Check-ins made again: a run skipped as too soon, a bot's own check-ins; `removed_check_in_sources`                             |
| 11      | `subscriptions`, `subscription_state`; every bot on its agent's default                                                        |
| 12      | Turns made again: the `not-found` failure                                                                                      |
| 13      | `devices`                                                                                                                      |
| 14      | A message's files; `files` made again so a file put and not sent has no message                                                |
| 15      | A bot's speed; a task's own model, effort and speed; a subscription's models; turns made again for the `model-refused` failure |
| 16      | What the program was when its models were read                                                                                 |
| 17      | `task_changes`; a task's count of changed files and its `filesRev`                                                             |
| 18      | A bot's commands, when and under what they were reported, and `commandsRev`                                                    |
| 19      | A message's links                                                                                                              |
| 20      | Whether a client sent a message; the id a refusal was for                                                                      |

To add a command: write its decider in its folder (for example `tasks/commands.ts`) and a projector for each new event kind. Each folder's table is already spread into `DECIDERS` (`commands.ts`) and `PROJECTORS` (`state.ts`). Then give the kind a scope (see the next section). An effect kind needs a handler in the worker's `handlers` in `start.ts`.

## The wire

A client opens `ws://127.0.0.1:<port>/ws`. The `Host` header must be a loopback name with the port, unless `allowedHosts` says otherwise. A browser page's `Origin` must be allowed. Every frame is JSON text with a string `t`. The types are in `src/wire/frames.ts`. The decoder refuses a client frame with a missing field, an extra field or a wrong type.

| The client sends                                                                            | The engine answers                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello` (first, once, within 10 s) with a `credential`, or `pair: { code, name }`           | `welcome` with `engineId`, `startId`, `version` and `scopes` (and `device: { id, token }` after a `pair`), or `refused` (`protocol`, `credential` or `malformed`) and the socket closes.                                                                                                                                         |
| `command`: changes the record                                                               | `result`: `ok`, `committed`, `sequence` and the ids it `made`, or `ok: false` with a `reason`.                                                                                                                                                                                                                                   |
| `read`: changes nothing                                                                     | `answer` with a `value`, or a `reason`.                                                                                                                                                                                                                                                                                          |
| `call`: changes something outside the record, at once (`bot.file.write`, `task.name.again`) | `answer`, once its work ends.                                                                                                                                                                                                                                                                                                    |
| `follow` the shell                                                                          | `shell`: the tasks not archived, without their messages, and the bots. Sent whole, and again after each change.                                                                                                                                                                                                                  |
| `follow` a task                                                                             | `task.snapshot` with its newest messages, turns at work and open requests. With `after`, the `task.events` since that sequence instead, unless they are more than 128 or 1 MiB, or already pruned. Then `task.events` as they commit, and `task.live` pieces of a reply while it streams (never stored; a piece may be dropped). |
| `unfollow`, `ping`                                                                          | Nothing, `pong`.                                                                                                                                                                                                                                                                                                                 |

**Scopes** are `read`, `operate`, `manage` and `owner`. `src/wire/scopes.ts` gives the scope each command, read and call kind needs. A kind missing from those tables is refused, even when the record has a decider for it. The owner's secret gives all four; a device session gives `read`, `operate` and `manage`, never `owner`. Command ids that start with `effect:` are kept for the worker.

### Devices

- `device.code.create` `{ host? }` (call, `manage`) answers `{ code, expiresAt, host }`: 20 characters of base32, good once for 5 minutes, kept only as a hash in memory, at most 5 alive. Making one turns sharing on. A device's code is for the host its own socket came in by; the owner may name any host or none. A host is kept as a client sends it in `Host`: lower case, and without `:443`.
- A `host` is answered for device sessions only, while a live code or a session holds it. The owner's secret is refused through it. A code that names a host is redeemed only through it, and its session is let in only through it; a code with none, and its session, only through the owner's hosts.
- `hello` with `pair` exchanges a code for a session; its token is in that `welcome` only, and kept only as a hash. Later hellos say the token as `credential`. A wrong, used or expired code is refused as a wrong credential is.
- A session no device takes up (by a hello with its token, or any frame on the socket that paired) ends 10 minutes after it was made. A session is refused 30 days after its last use, and ends then even with a socket open. `devices.list` (read, `manage`), `device.rename` and `device.revoke` (calls, `manage`); a revoked session's sockets get `refused` with `revoked` and close.
- `sharing.off` (call, `owner`) revokes every session and drops every code. With sharing off only the owner's secret is taken. The shell carries `sharing: { on, devices }`.

An exchange with a scripted agent, trimmed (`>` is the client):

```text
> {"t":"hello","protocol":1,"credential":"<owner's secret>"}
< {"t":"welcome","protocol":1,"engineId":"5a2f…","startId":"4f05…","version":"0.0.0","scopes":["read","operate","manage","owner"]}
> {"t":"follow","stream":"shell"}
< {"t":"shell","sequence":0,"tasks":[],"bots":[]}
> {"t":"command","id":"c-1","kind":"bot.create","payload":{"name":"Ada","job":"","agent":"codex"}}
< {"t":"result","id":"c-1","ok":true,"committed":true,"sequence":2,"made":["ada","d3d5…"]}
< {"t":"shell","sequence":2,"tasks":[{"id":"d3d5…","botId":"ada","isMain":true,…}],"bots":[…]}
> {"t":"follow","stream":"task","taskId":"d3d5…"}
< {"t":"task.snapshot","taskId":"d3d5…","sequence":3,"task":{…},"messages":[],"turns":[],…}
> {"t":"command","id":"c-2","kind":"message.send","payload":{"taskId":"d3d5…","text":"Hello"}}
< {"t":"task.events","taskId":"d3d5…","events":[{"sequence":4,"kind":"message.sent",…}]}
< {"t":"result","id":"c-2","ok":true,"committed":true,"sequence":5,"made":["c067…","db63…"]}
< {"t":"task.events","taskId":"d3d5…","events":[{"sequence":6,"commandId":"effect:db63…:1","kind":"turn.began",…}]}
< {"t":"task.live","taskId":"d3d5…","turnId":"db63…","messageId":"…","text":"Hi"}
< {"t":"task.events","taskId":"d3d5…","events":[{"sequence":9,"kind":"turn.ended",…}]}
> {"t":"read","id":"r-1","kind":"tasks.archived","payload":{"botId":"ada"}}
< {"t":"answer","id":"r-1","ok":true,"value":{"tasks":[],"next":null}}
```

Where a change goes:

- A new command kind: its scope in `COMMAND_SCOPES`.
- A new read kind: its scope in `READ_SCOPES`, and a reader in the record's `READERS` (`reads.ts`) or in the `readers` passed in `start.ts`.
- A new call kind: its scope in `CALL_SCOPES`, and a caller in the `callers` passed in `start.ts`.
- A new field on anything a client sees: its type in `src/wire/frames.ts`.

### Files with a message

A person's file goes up in three calls (`tools/uploads.ts`), then a message carries it. Each needs `operate`.

1. `file.put.begin` `{ taskId, name, size }` answers `{ uploadId }`.
2. `file.put.piece` `{ uploadId, offset, bytes }`, with `bytes` in base64, in order, each from where the last ended, answers `{ received }`.
3. `file.put.end` `{ uploadId }` answers `{ fileId, name, type, size }`, once every byte has come.

Then `message.send` `{ taskId, text, files: [fileId, …] }` carries it; with files, `text` may be empty. `file.drop` `{ fileId }` removes a file put and not sent. A new task's first message (`task.create`) carries no files.

`message.send`'s `files` may also name a file the task already holds: one that a person's own message of the same task, sent by a client, carries. Any other id (a file a bot handed over, another task's, a linked one's included, a removed message's, an id that does not exist) gets the one refusal "That file is not in this task.", so the answer never says whether an id is a file somewhere else. The new message carries its own file under a new id, with the same name, type and size: a second row of the same kept bytes, so removing either message leaves the other's file whole. It counts toward `MAX_MESSAGE_FILES`, the task's room and `TOO_MUCH_WAITING` as a file of its size put then would, put and held ids may be mixed, and the agent is handed it as any put file. The message's `message.sent` event names each such file as `copies: { id, from }[]` (its new id and the file it copies), cleared with the message's files when the message is removed.

An upload belongs to the connection that began it: only that connection sends its pieces and its first end. Its bytes wait in `<home>/uploads`, which is emptied at each start. Nothing of an unfinished upload outlives its connection, `UPLOAD_OPEN_MINUTES` (10) from its begin, `UPLOAD_IDLE_SECONDS` (60) without a piece, its task or the engine. A piece that breaks a rule ends its upload. Once an upload has ended, `file.put.end` may be sent again, on any connection with `operate`, and answers the same file while that file is put and not sent; an answer lost on the way leaves no file the client cannot name.

The limits a client needs are imported by name from `@clawtrate/engine/wire`:

| Constant              | Value   | What it bounds                                                            |
| --------------------- | ------- | ------------------------------------------------------------------------- |
| `MAX_SENT_FILE_BYTES` | 32 MiB  | One file, a person's or one a bot hands over                              |
| `MAX_TASK_FILE_BYTES` | 256 MiB | The files of one task                                                     |
| `MAX_PUT_PIECE_BYTES` | 1 MiB   | One piece, before base64                                                  |
| `MAX_MESSAGE_FILES`   | 10      | The files one message carries                                             |
| `MAX_FILE_NAME_BYTES` | 255     | A file's name, in UTF-8                                                   |
| `TOO_MUCH_WAITING`    | text    | The refusal once the files put and not sent reach `MAX_UNSENT_FILE_BYTES` |

The engine's own, not on the wire: `MAX_UNSENT_FILE_BYTES` (512 MiB, across the engine) and `PUT_FILE_KEEP_MINUTES` (60, after which a file put and not sent is removed) in `tools/put.ts`; `MAX_CONNECTION_UPLOADS` (4 at once on one connection) and `MAX_ENGINE_UPLOADS` (16 at once, one of them kept for the owner) in `tools/uploads.ts`. A name is refused when it holds a separator, `:`, a control or format character, or is `.` or `..`.

The type is the bytes', never what the client said. `FILE_TYPES` (`tools/send-file.ts`) lists every type the engine gives: `image/png`, `image/jpeg`, `image/gif`, `image/webp` and `application/pdf` only from the first bytes; `text/plain` for a name ending in `txt`, `md`, `csv`, `json`, `html`, `htm`, `xml`, `svg` or `log`; `application/octet-stream` for anything else. So the engine gives no file a type that runs as a page or shows as a picture because of its name.

The bytes are kept once a content in `<home>/files/<sha256>` (`tools/files.ts`), and removed once no task holds them. An agent is handed copies (`turns/files.ts`): `<home>/task-files/<taskId>/<fileId>/<safe name>`, made when a turn first carries the file and kept while the task is, so a later turn can read what an earlier one named. The copy's name is the engine's own making; the person's name goes beside the path in what the agent is told. What the agent writes there never reaches the store. A task's folder goes when the task is deleted or its bot purged, and at start when it belongs to no task. A copy that fails fails the turn with `FILES_NOT_READY`.

The session reads the task's own folder of copies, `<home>/task-files/<taskId>`, in every mode, and nothing wider: not the folder of all tasks' copies, another task's or the engine's home. The engine gives it to `openSession` as `filesFolder`, whether a copy is in it yet or not, so a file a later message brings is read the same way. Claude Code's asking mode lets its read tool open a plain file below that folder, reached with no link on the way (`isFileInside` in `packages/agents/src/paths.ts`, the walk the engine's own file code uses), without a request; a write, an edit or a command there is asked as anywhere outside the bot's folder. Codex's `ask` reads anywhere already, so nothing changes for it.

A PNG, JPEG, GIF or WebP whose header gives a width and height of at most `MAX_PICTURE_SIDE` (8000 pixels, `packages/agents/src/files.ts`) goes to the agent as a picture. A larger picture, one whose size can't be read, and every other file are named by path in a marked line ahead of the person's words, which the agent reads with its own tools. The line opens with `FILES_ARE_YOURS` ("These files were sent with this message and are yours to read where they are, though they are outside your folder."), as the copies are outside the bot's folder.

### A message the bot never had

A message the bot's agent program was given is never removed or changed. The handover mark tells: `handed_at` on the message's row, written in a committed write just before the runner gives the program a turn's input (`turn.handed`) or a steered message's words (`message.handed`). A person's message from before the mark (schema 21) that was not waiting is taken as given. A turn's `handed` says whether it reached the program: true when its message has the mark or the turn has an item or a request, by the one rule `message.delete` goes by; it is in the snapshot, the history and each of `turn.queued`, `turn.began`, `turn.handed`, `turn.stopping` and `turn.ended`, as it was at that moment. No `turn.queued` comes for a sent message: a client takes the turn's id from `message.sent`'s `startsTurn`. `turn.queued` comes only for a turn queued for a message already in the task, such as a steered message whose turn ended first.

- `message.delete` `{ messageId }` (`operate`) removes a person's message whose own turn has ended with `handed` false, with its turn, files and links, in one write, as `queued.cancel` removes a waiting one. It is refused for a message that ran or is running, and for a steered one ("The bot has already read this message."), a waiting one ("That message is still waiting. Cancel it."), one that is not a person's ("That message is not yours to change.") and one that does not exist.
- `queued.take-back` `{ messageId }` (`operate`) removes a waiting person's message with its turn, and puts its files back as put and not sent, under the same ids and kept from that moment, in the same write. It answers a plain `result`: the client already holds the message's words, files and links. It is refused for a message that is not waiting, one that is not a person's, and with `TOO_MUCH_WAITING` when its files would take the files put and not sent past `MAX_UNSENT_FILE_BYTES`.

A message removed by either of them, or by `queued.cancel`, leaves its `message.sent` event with no text, files or links.

`read_task` shows a bot only what its program was given: a message with the person role that was not imported and has no mark (still waiting, or one that could not be started; a check-in's run and another bot's message included) is left out, in a bot's own tasks, those it started and linked ones alike. The messages it gives, up to 20, and `left_out` count only the others.

### Linked tasks

`message.send` and `task.create` take `links`: the ids of up to `MAX_MESSAGE_LINKS` (8) tasks. Only these ids link a task; the engine never reads a message's words for a link. Each link is refused, and the whole message with it, when it is not an id, is named twice, is the message's own task, is gone (`LINK_GONE`) or is archived (`LINK_ARCHIVED`). When the refusal is about one id (named twice, the message's own task, gone, archived), the `result` carries that `taskId` beside the `reason`, and a repeat of the command answers the same. A refusal of the list as a whole (not ids, more than 8) names none, and neither does `LINK_NOT_YOURS`, which a caller without `read` gets for any link.

Each link in a message is `{ taskId, name, state }`, with `unlinkedAt` once it is unlinked. `state` is worked out when the message is served, never stored: `unlinked` once the person unlinked it from that message, whatever became of the task since; else `gone` once the task is deleted or its bot is removed or deleted for good, `archived` while it is archived, else `open` (`linkStateOf` and `linkStates` in `state.ts`). A `message.sent` event's links are as they were when it was sent.

The agent is told each linked task's name and id. `read_task` (`tools/read-task.ts`) then reads a linked task the bot could not otherwise read, from the record at each call, while all of these hold (`linkReach` in `state.ts`):

- the call comes from a session of the linking task, of the same bot; another of its tasks, a task it started and another bot are refused;
- the linking message is a person's (`PERSON_WROTE` in `state.ts`: its role is person, and no other bot, check-in or import sent it), in that task, and still there; a queued message that is cancelled takes its links with it;
- that message's link is not unlinked, or another such message of the task still links the same task. Otherwise it answers `LINK_UNLINKED`;
- the linking task is not archived and its bot is not removed;
- the linked task is `open`. An archived one answers `LINK_ARCHIVED`, a gone one `LINK_GONE`; a restore brings it back.

There is no time limit beyond these. A link from another bot's message, or in a tool's arguments, links nothing.

`message.unlink` `{ messageId, taskId }` (`operate`) is how a link's reach is taken back from a sent message. It marks that link unlinked, with the time, in one write (`message.unlinked`). The link stays on the message and shows what was linked; nothing else of the message changes. It can't be undone: to link the thread again, a person links it in a new message. The note ahead of the task's next turn says once that the person unlinked the thread. An unlinked link is left out of the links a turn or a steer hands the agent. A link already unlinked is accepted and nothing is written. It is refused for a message that does not exist, one that is not a person's ("That message is not yours to change."), one still waiting, queued or a steer not yet given to the program ("That message is still waiting."), and a task the message does not link.

### Reactions

`message.react` `{ messageId, emoji, remove? }` (`operate`) puts a person's emoji on a message, or with `remove` takes it off. One person uses the engine, so a reaction is on or off, never counted. `emoji` is one emoji, one character as a person sees it, of at most `MAX_REACTION_BYTES` (64) in UTF-8 (`isReaction` in `wire/frames.ts`, which a client can check with): a pictograph (`Extended_Pictographic`) with variation selector 16 or a skin tone after it, more only after a zero-width joiner; a pair of regional indicators; a keycap; or the black flag with tag characters ended by the cancel tag. A letter, a digit or punctuation is not one; a message has at most `MAX_MESSAGE_REACTIONS` (8). The message carries `reactions`, in the order they were added, in the snapshot and in `task.history`; each change is a `message.reacted` event with the list as it is now. One already on, or already off, writes nothing. A message removed takes its reactions with it, from its row and from those events. It is refused for a message that does not exist ("That message does not exist."), one that is not one emoji (`REACTION_NOT_ONE`) and one more than the limit (`REACTION_TOO_MANY`). The bot is never told: nothing of a reaction is in its session, a turn, its note or `read_task`.

### The turn limit

The engine's own settings, which are no bot's, are one `settings` row and the shell's `settings` (absent from an engine before them). `settings.set` `{ turnLimitMinutes }` (`manage`) takes whole minutes from `TURN_LIMIT_MIN_MINUTES` (1) to `TURN_LIMIT_MAX_MINUTES` (1,440); until one is set it is `TURN_LIMIT_DEFAULT_MINUTES` (50). Anything else is refused with `TURN_LIMIT_REFUSED`; the value it has already writes nothing.

The runner stops a turn that has run that long, from its start, the time it waits on a person's answer to a question or an approval included. It stops it as `turn.stop` does: the same `turn.stopping` event and `turn.interrupt`, the turn ends `stopped`, nothing fails, and the messages waiting behind it go on as after a person's Stop. The one difference is `stopReason: "limit"` on the turn, on `turn.stopping` (as `reason`) and on its `turn.ended`; it is null for a person's stop and every other end. While a turn runs, the runner checks each running turn's age by the clock every `TURN_LIMIT_CHECK_MS` (5 s), as the check-in scheduler ticks, so a turn the computer slept through is stopped soon after it wakes. A change of the limit holds every running turn to the new limit from that moment, counted from its start, so a turn already past it stops at once; one that has not started yet takes it when it starts. The check lives only in the runner and stops with the last running turn; after a restart a turn found running is ended `engine-restarted` as before.

### An older step

A task's snapshot carries the work items of its newest messages and of its turns at work. `task.item` `{ taskId, turnId, itemId }` (a read, scope `read`) answers any one of them, whatever page its turn is on: `{ item, cut }`, the item as a snapshot carries it, with its detail as it was kept (paths already taken out as the runner keeps them). A detail past `ITEM_DETAIL_MAX_BYTES` (1 MiB, as JSON writes it) is cut to it between whole characters, with `cut` true. A task, turn or item that does not exist, or a turn of another task or an item of another turn, is refused.

### A task's changed files and the bot's folder

When a work item that changed files completes, the engine keeps one row a file in `task_changes` (`turns/changes.ts`), with what happened to it last. A file is kept by its path in the bot's folder, or by its name alone when it is outside; no full path of a changed file is stored or sent. An approval card is the exception: one for a read, a write or an edit names the file's full path (its middle cut to "…" past `APPROVAL_PATH_MAX_CHARS`, 1024), so the record's request and the person's clients hold it. The task's row in the shell carries `changedFiles` and `filesRev`, which goes up whenever the list changes: a client reads the list again then.

| Read                   | Scope     | What it answers                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task.files`           | `read`    | A page of the task's changed files, newest first, at most `TASK_FILES_PAGE` (200): `{ files, next, complete }`                                                                                                                                                                                                                                                                                                                     |
| `task.files.file`      | `operate` | A piece of one of them, read as `bot.workspace.file` reads it                                                                                                                                                                                                                                                                                                                                                                      |
| `task.handed`          | `read`    | The files the task's bot handed over with `send_file`, newest first, at most `TASK_HANDED_PAGE` (200) a page after the ordinal `after`: `{ files: { id, name, type, size, at, ordinal }[], total, next }`, `name` cleaned for showing as a folder's names are. `ordinal` is its message's, as `task.history` numbers them; a person's attachment (a message's `files`, not its `file`) is not one; bytes are read with `task.file` |
| `bot.workspace`        | `operate` | One folder of the bot's folder, a level at a time, in order of exact names, at most `FOLDER_PAGE` (200) a page: `{ entries, next }`                                                                                                                                                                                                                                                                                                |
| `bot.workspace.file`   | `operate` | A piece of a plain file in the bot's folder: at most `FOLDER_PIECE_BYTES` (512 KiB) from `offset`, with its `name`, `type`, `size` and `done`                                                                                                                                                                                                                                                                                      |
| `bot.workspace.search` | `operate` | The plain files in the bot's folder whose names hold `query`, case aside, at most `WORKSPACE_SEARCH_HITS` (100) or `limit`, no deeper than `WORKSPACE_SEARCH_MAX_DEPTH` (32) folders below the bot's folder: `{ hits: { path, name }[], complete }`                                                                                                                                                                                |

Each file has `path` and `name`. `path` is its exact path in the bot's folder, its parts joined by `/`: what a read takes, never shown. `name` is what is shown: each control or format character as U+FFFD, cut when long. Each changed file also has `outside`, `change` (`made`, `changed` or `removed`), `at`, `turnId`, and `present` and `size` for a plain file at its path now. A file outside the bot's folder, or reached through a link, gives its name alone and its bytes are never read, but for that window (see below). `complete` is false once one item changed more than `ITEM_CHANGES_MAX` (10,000) files.

What is refused or held back:

- `task.files.file` reads only a path the task's list names inside the folder; any other is refused with "That file is not one the task changed."
- A read refuses a link at any part of its path, as `bots/files.ts` checks one. Each folder on the way must still be the same real folder after every open, and the last part is opened with `O_NOFOLLOW` (on Windows, checked after the open). A link put in place of a folder and taken out again between two checks isn't seen; `files.ts` says what that window allows. A link, a folder, a pipe or a socket is refused as "Not a plain file."; a link in the way as "A folder in the way is not a folder."
- A file past `FOLDER_FILE_MAX_BYTES` (32 MiB) gives its facts and `bytes: null`.
- `bot.workspace` lists a link as a link and never follows it. A connection reads one folder at a time; a second is refused with `STILL_READING`. `engine` marks `bot.json` and `CLAUDE.md`, the engine's own files, and each link the engine made in `.claude/skills` and `.agents/skills` (see [A bot's own skills](#a-bots-own-skills)).
- `bot.workspace.search` `{ botId, query, limit? }` walks the bot's folder from the top, a folder at a time, through the same code as `bot.workspace`: no link followed, the engine's own files left out, no folder of `WORKSPACE_SEARCH_SKIPPED` (`.git`, `node_modules`) gone into, at any depth, and none more than `WORKSPACE_SEARCH_MAX_DEPTH` (32) folders below the bot's folder. It is one of the connection's folder reads, refused with `STILL_READING` while another runs. It stops past `WORKSPACE_SEARCH_MAX_ENTRIES` (20,000) entries visited or `WORKSPACE_SEARCH_MAX_MS` (2 s), with more hits than it gives, or with a folder left out past the depth limit, and then answers `complete: false`. A query is one line of 1 to `WORKSPACE_SEARCH_QUERY_MAX_CHARS` (1,024) characters; any other is refused with `SEARCH_QUERY_REFUSED`.
- A read writes nothing.

### A bot's settings

The record holds a bot's settings: its name, label, picture, agent, subscription, model, effort, fast mode, permissions and `closedTo`. Each session and each turn runs on them as the bot's row has them. A person changes a setting with the command that names it (`bot.update`, scope `manage`), in that command's own commit: the shell shows it and the next turn runs on it at once. A name (`bot.rename`) and a picture (`bot.picture`) are taken once they are written. A bot's own tools change only its name (`rename_bot`, with its line and Undo) and its picture (`set_bot_picture`). The write of `bot.json` that follows a change only catches the file up: it writes the bot whole as the row has it when the write runs, reads nothing of the old file (one that is missing or not JSON is written over), and a write that fails is said as the bot's failure and changes nothing in the row; a write that finds the row changed meanwhile is followed by one more. So a hand edit of a setting in the file changes nothing, at start too: the app changes it, and the next write puts the file back. A turn needs only the bot's folder, never its `bot.json`. A folder taken in at start with no row is taken in as its file says (its name, label, picture, agent, model, effort, fast mode and permissions), on its agent's default subscription and open to everyone. What stays the bot's own and is read from its folder: its instructions (`AGENTS.md`, which its program reads), its soul and memory (`SOUL.md`, `MEMORY.md`) and its skills.

### A bot's label

The line under a bot's name. `bot.update` (and `bot.create`) take `label`: text, made one line and cut to `BOT_LABEL_MAX_CHARS` (40) characters as a person sees them, as the engine cleans a program's text (`cleanText`); `null`, or nothing left once cleaned, clears it. Any other value is refused. It is kept on the bot's row and beside the name in `bot.json` (absent there while there is none), and the shell's bot carries `label`, `null` for none. An import gives a bot the line its source shows under the name (the reader's `theme`), cleaned the same. No tool of a bot's agent sets it.

The shell's bot also carries `pictureRev`, which goes up by one in the write that settles a change of its picture (`bot.picture` set, replaced under the same file name, or cleared, by a person or the bot's own tool; a create or import with a picture; a bot found at start with one), and that write's `bot.settled` event carries the new value: a client reads `bot.picture` again when it moves. It is 1 for a bot made with a picture and 0 without, never goes down, and a bot made under a purged bot's id counts on past that bot's last value.

### Bots messaging each other

A bot is told the other bots and their jobs, and starts a task of another with `message_bot` (`start_task` starts one of its own), within `MAX_TASKS_PER_TURN` (5) a turn and `MAX_TASK_CHAIN` (3) deep. By default any bot may message any other.

A bot can be closed to the others. `closedTo` in its `bot.json` says who is left out: absent (or an empty list), everyone may message it; a list of other bots' ids, at most `CLOSED_TO_MAX_BOTS` (64), each once and never its own, those may not; `"all"`, no bot may. A `bot.json` with any other value is not a bot until it is put right, as with its other fields. Only a person sets it, with `bot.update` (scope `manage`), in one write of `bot.json`; `closedTo: []` or `closedTo: null` opens it again. No tool of a bot's agent changes it, its own included. It is kept on the bot's row, and the shell's bot carries `closedTo` only when it is set. The field is the person's, through the app: the row is what holds, every write of `bot.json` puts the row's value back into the file, a hand edit of the file changes nothing (at start too), and a folder taken in at start with no row comes in open to everyone whatever its file says. A copy (`bot.duplicate`) starts open to everyone. An id on a list whose bot is later removed or deleted stays and means nothing, and a new bot never takes an id a list still names, so a bot made later is on no one's list. A folder taken in at start under an id a list still names keeps its id, and the id is taken off every list in the same commit.

The one check is in `task.start`, which every tool that starts a task goes through: a task of a bot closed to the bot that starts it is refused with "You can't message ‹name›." (the bot's name), and nothing else. A person's task, a check-in's run and a task a bot starts for itself are never refused. Only a new start is checked: a task already started before the bot was closed goes on, and its reply comes back. A bot closed to another is not in that bot's list of the others, so it is not invited to message it, and the count of those not named counts only those it could list. A bot closed to all is in no bot's list.

### Commands and skills

What a bot's agent offers to run by name (`bots/agent-commands.ts`). A session reports the list as a `commands` event; the engine keeps the last one on the bot's row, with the agent and subscription it came under. `bot.commands` (a read, scope `read`) answers `{ commands, at }`, each entry `{ name, kind, description?, hint? }` with `kind` `command` or `skill`: the program's words, shown and never followed. The shell's bot carries `commandsRev`, which goes up each time the list differs; a report of the list as kept writes nothing. A bot whose agent or subscription changes has no list until a session reports again.

Each entry also has `source`, worked out from the bot's folder each time the list is served and never stored (`ownSkillFiles` in `bots/index.ts`): `bot` for a skill whose file is the bot's own, and `agent` for every other skill and every command. The bot's own file is its `skills/<name>/SKILL.md`, or else a skill the agent wrote as a folder of its own in `.claude/skills/<name>/` or `.agents/skills/<name>/` (the one `listBotFiles` lists; `.claude` first), each a plain `SKILL.md` with one name, matched by its folder's name exactly as the folder's listing gives it (another case is not it, where case is ignored), with no link on the way. A link or a hard-linked file in a program's place is `agent`. `bot.skill` `{ botId, name }` (scope `read`) answers `{ name, description, text }` for an entry whose source is `bot`, reading the same file, in `skills/` when the name is there too, as `bot.file` reads one; any other name is refused. The engine reads nothing inside an agent program's own home, a skill's file included, with no exception.

Only kinds that do their work inside a turn are kept (`agentCommands` in `packages/agents/src/commands.ts`, the one function every list passes through, in the adapter and again in the engine): a skill, as the program marks it; a plugin's command, `plugin:name`; a command that is not the program's own (one the person or the bot keeps as a prompt, or a tool server's); and a command of the program's own only when `KEPT_OWN_COMMANDS` names it. For Claude Code those are `init`, `review`, `security-review`, `context` and `usage`; for Codex none. Every other command of the program's own is left out whatever it is, so one a later version adds is not offered until it is named there. Claude Code marks its own rows `builtin`; a row marked so is Claude Code's own whatever its kind, and a name with any marked row the kept list does not name is left out with every row of that name (a skill or a person's command named like it included), since Claude Code runs its own for it. A list in which no row is marked (the first frame's names alone, or a Claude Code that does not mark) counts every command in it, but a skill or a `plugin:name`, as Claude Code's own. What the engine stores is the kept list, never marked, and it is the only list read before a session's first frame: the runner reads it to decide whether a message is a command, and clients read it for their menu. Schema 27 forgot every list stored before this rule; a session reports it again.

A message runs as a command when a client sent it (`message.send` or `task.create`, first or queued, or steered into a turn that did not take it and so given a turn of its own) and its text starts with `/` and a kept name, then a space or nothing. A steer the running turn takes never runs a command: it is delivered as words, a kept command's name included. It then goes to the agent as written, with no note ahead. How the message came into the record decides, never how it reads: a task a bot started, a bot's message, a check-in's run and an import never run one. Any other message is the person's words, a name not kept included: the Claude adapter sends one whose text starts with `/` with `client_composed`, which Claude Code delivers as written, running no command and expanding no `@path` for it.

The Claude adapter reports the list. The Codex adapter reports none yet, so a Codex bot's list stays empty.

### A bot's own skills

A bot's skills are the folders that hold a `SKILL.md` in its own `skills/` folder, with a plain name (as `addSkillFile` takes one). The engine's rules tell the bot that a skill of its own goes there. The agents' programs look for a working folder's skills in `.claude/skills/` and `.agents/skills/`, and the engine fills those two places with links (`bots/skills.ts`).

- **What the engine makes:** before a session of the bot opens and after each of its turns, in each place on its own, a link `<place>/<name>` to `../../skills/<name>` for each skill in `skills/`, where nothing is at that name. It makes a place's folder (`.claude`, `.agents`, then `skills` in each) with a plain make that fails when anything is there, after seeing the folders above it as real folders. A bot with no skills gets no new folder. Where nothing is missing, nothing is written. It does this for each bot, whatever its agent, so a bot whose agent changes keeps its skills.
- **What it removes or moves:** nothing. That module holds no call that removes, renames, copies or writes a file, and a test reads its source for one. A link whose skill is gone stays, points at nothing, and is not said. A link at a skill's name that points elsewhere stays, and the program loads whatever it points at. A folder or a file at a skill's name stays.
- **A skill the agent wrote itself**, as a real folder holding a `SKILL.md` with a plain name in one of the places, stays where it is. The engine links it into the other place (`.agents/skills/<name>` to `../../.claude/skills/<name>`, or the other way round) where nothing is at that name, so both programs have it. `listBotFiles` lists its `SKILL.md` at its own path with the bot's files, and `bot.file` reads it; `bot.file.write` does not write there. A linked folder or a `SKILL.md` with another name elsewhere (a hard link) is not listed. When the bot has a skill of that name in `skills/`, in any case or Unicode form, the bot's skill is linked in the other place, and the agent's folder is not taken for a skill of its own: it is not listed or linked, and is said to be in the way, on every system.
- **Where the system refuses a link**, nothing more is made in that place, though its empty folder may have been made, and the place is said once. The bot keeps its skills in `skills/`; its agent's program does not get them as skills.
- **What is said:** a line of kind `skill-left` in the task, with `reason` `in-the-way` (something that is not the link the engine would make, at a name it makes one, at another case or Unicode form of that name, or at a name the file system takes as that one) or `place` (a place that could not be made, listed or written; no `name`). `name` and `path` are one line each, cut to `LINE_SKILL_CHARS` (100) and 200 characters. Each thing is said once. What was said before is left out first; then a turn says at most `SKILL_LINES_A_TURN` (5) of these lines, and a line of kind `skills-left` counts the rest, which later turns name.
- **What a race can and cannot do.** Node has no calls relative to an open folder, so between the engine's check of a folder and its call the bot's agent can swap a folder on the way for a link elsewhere. Then the make of a place's folder can leave an empty folder there, and the make of a link can leave a link to `../../skills/<name>` or `../../<place>/<name>`, relative to where it lands. Nothing that exists can be deleted, moved or changed by this module. A test swaps `.claude/skills`, `.claude` and `skills/` for a link to a folder beside the bot's, by an atomic swap, 300 rounds each, and checks that the folder kept every file as it was and gained no more than empty folders and links.
- **A folder that cannot be read:** a place that cannot be listed is said as a `place` and gets no links, and the other place is still filled. A folder in a place that cannot be read is said as `in-the-way` and skipped. `listBotFiles` lists what it can read and does not fail because of something in a place.
- **What it costs, and its bound:** the step runs on the engine's thread, at a session start and at a turn's end, and grows with the entries in `skills/` and in the two places: one listing of each, two `lstat`s an entry, and a `readlink` for each link at a skill's name. Each listing reads at most `PLACE_ENTRIES_MAX` (1,000) entries and one more. Past that, a place gets no links and one `place` line says so; only the entries read are looked at, so the agent's skills beyond them are not linked or listed, and only the first 1,000 skills of `skills/` are linked. Measured here: with 50 skills and nothing missing, 2 to 5 ms and no write. With ten thousand skill folders in one place, about 0.3 seconds a step and a listing of over a megabyte before the bound; 11 to 60 ms with it.
- The engine names no path in a program's own home and opens none; a skill an agent writes there stays that program's own. Under the race above, one of those links (to `../../skills/<name>` or `../../<place>/<name>` from where it lands, most often nothing) or an empty folder can be left in any folder the engine's user can write, and nothing that exists is changed. It passes no new option to either program.

That each program loads a skill from its working folder's place, follows a link to its folder and sees a change while it runs is its maker's documented behaviour. No test here runs a real program to show it.

### A new bot's files

`bot.create` starts the bot's `SOUL.md` with `soul`, exactly as given, or else with its `job`. A bot's job is its `SOUL.md`, one text: with a `soul` no job is needed, and a job that is not empty beside it is refused. `soul` is checked as `instructions` is, at most `SOUL_MAX_BYTES` (1 MiB), counts in `BOT_CREATE_CONTENT_MAX_BYTES` with the picture, the job and the instructions, and like them is in no event, receipt or log line.

`bot.duplicate` `{ botId, name }` (scope `manage`) makes a new bot from a ready one, in one write, through the same events as a created bot; a `soul`, `instructions` or `instructionsFrom` in its payload is refused, as the copy takes those from the source. It takes the name given (checked as `bot.create` checks one; the id comes from it), gets its own main task, and keeps the source's label, model, effort, fast mode, permissions and subscription as the command finds them. When its folder is made it gets a byte-for-byte copy of the source's `AGENTS.md`, `SOUL.md`, picture and each skill of `skills/` that `listBotFiles` lists, with the plain files and folders of plain names inside it (a name such as `__init__.py`, `.gitignore` or one with a space is left out); its `MEMORY.md` starts empty. Nothing else of the source's folder is copied: not `memory/`, `USER.md`, `IDENTITY.md`, `.claude/` or `.agents/` (the new bot's skills are linked again at its first session; a skill the source's agent wrote in a program's place is not copied), and none of its tasks, messages or check-ins. The source is only read, never through a link: a link, a hard link or anything else that is not a plain file or folder is skipped. The folder is made under a temporary name and renamed into place once everything is copied, so a failure leaves no folder and the new bot `failed` with its code: `too-large` past `SKILL_MAX_BYTES` (8 MiB) for a skill's files together, `BOT_COPY_FILES_MAX` (500) files and folders of skills, `BOT_COPY_MAX_BYTES` (40 MiB) copied in all, or a source file past its own limit. A source that does not exist, is still being made, is removed or failed is refused when the command arrives. The queued work keeps only the source's id.

A message a bot's own act leaves in its task carries a `line` an app ties its Undo to, never its words: `bot-made` when it made a bot (`undone` once `bot.make.undo` removed it, with `bot.make.undone`), and `bot-renamed` `{ botId, renameId, from, to, undone }` when it renamed itself with `rename_bot`, marked `undone` in the write that puts the name back when `bot.rename.undo` names that `renameId`, with the event `bot.rename.undone` `{ renameId, messageId }` on the line's task. A person's `bot.rename` leaves no line, and a rename's message from before the line has none.

### Check-ins

A person sees check-ins as routines: every line and refusal of the engine's about one that a person can read says routine (such as `The routine "<name>" was missed at <when>.`), while the code's names, commands, events and the bot's `schedule_check_in` tool keep check-in.

A check-in's `madeBy` and `source` are the engine's to say, from how its command came in: a client's `checkin.create` is the person's, one the import commits under the engine's own ids is the import's and keeps its `source`, and one a bot schedules with its `schedule_check_in` tool is that bot's. A client's `checkin.create` that names `source`, and a `checkin.create` or `checkin.update` that names `madeBy`, is refused.

Each run that `checkin.runs` gives has `turn`: `{ state, failureKind?, failureMessage?, startedAt, endedAt }` for the turn it started, read from that turn's row when the page is served (one statement for the page), with `state` `running` (queued or running), `done`, `failed` or `stopped` and the failure as the turn keeps it; null when the run started no turn or the turn went with its task.

## How an adapter starts an agent

`packages/agents/src/adapter.ts` is the interface. Code above an adapter reads its capabilities and its events, and never asks which agent it is.

- `AgentAdapter`: `kind`, `capabilities()`, `openSession(input)`, and optionally `nameTask(input)`, one short call that returns a task's name, `look(input)` (see [Models and efforts](#models-and-efforts)) and `signInLaunch(input)`, which builds the program's own sign-in and starts nothing.
- A task's name is asked of a small model. Claude Code's call runs on its fixed small model (`CLAUDE_NAME_MODEL`); Codex's on the first model of the list a look kept whose id holds one of `CODEX_LIGHT_FAMILIES` (`luna`, `mini`, `nano`), or the bot's own model when none does or no list was read, at the lowest effort that model lists and at standard speed (`codexNameModel`).
- `openSession` takes the bot's folder (`cwd`), the instructions to append, the environment, a subscription's `home`, the engine's tool server and its token, a session id to resume, the model, effort, speed and permission mode, the task's files folder (`filesFolder`), and values no event may show.
- `AgentSession`: `subscribe`, `startTurn`, `steerTurn`, `interruptTurn` (stop), `respond` (answer a question or an approval) and `close`.
- Events: `session` (starting, ready, closed, with the agent's own session id and, with it, the `model`, `effort` and `tier` the program said it started the session on: Codex's `thread/start` or `thread/resume` answer gives its model, reasoning effort and service tier; Claude Code's first frame gives its model and its fast mode's state as the tier, and no effort), `turn_started`, `message` (the whole text so far), `work_item`, `request`, `turn_ended` (finished, stopped, or failed with a kind such as `usage_limit`, `not_signed_in` or `model_refused`), `limits` (see [Subscriptions](#subscriptions)), `commands` (see [Commands and skills](#commands-and-skills)) and `notice` (a `warning` or a `tool_server_failed`, in the program's words; one said before anyone listened is given to the first listener).
- The record's `agent.session` event carries `model`, `effort` and `tier` as the session said them, each only when cleaning would leave it as it is, as a model's id is kept; nothing reads them back.
- What the program says of itself is a line in the task. A warning is a line of kind `agent-warning` with `agent` (the bot's agent, one of `AGENTS`) and `text`, one line, a path in it named only as one, cut to `LINE_WARNING_CHARS` (300), at most `WARNING_LINES_A_TURN` (1) a turn and only while a turn of the session runs: "‹Program› warned: ‹its words›". A line of kind `agent-warnings` with `agent` and `count` counts the rest at the turn's end, their words never cleaned: "‹Program› gave 1 more warning." or "‹Program› gave ‹N› more warnings." `‹Program›` is the program as a person knows it, from `AGENT_NAMES` (`wire/frames.ts`): Codex or Claude Code. A tool server the program says did not start, the engine's own or one of the person's, is a line of kind `tool-server-failed` with `name`, cleaned the same way and cut to `LINE_TOOL_SERVER_CHARS` (100), once a session: 'The tool server "‹name›" didn't start.' The Codex adapter reads Codex's `warning`, except the one its own thread setting makes Codex say at every start (`OWN_SETTING_WARNING`, "Under-development features enabled"), and a `failed` status of `mcpServer/startupStatus/updated`; every other notification it does not handle is dropped.
- Capabilities: `canSteer`, `canResumeAfterRestart`, `permissionModes` and `hasSpeedOption`. An adapter offers only permission modes the agent enforces itself.
- A bot in `ask` is told so in its session's start text, ahead of the engine's rules (`ASKS_FIRST_TEXT` in `situation.ts`): "In asks-first mode you don't need to ask before reading anything, outside your folder too. Before you change or run anything, the person is asked first. In asks-first mode you can't change your own settings files." Codex runs `ask` in its read-only sandbox, which reads anywhere, with approvals on request; Claude Code runs it in its own asking mode. A bot in `full` is told nothing of its mode.
- In `ask`, a bot can't change its own settings files: the files in its folder that would decide, from its next start, what it may do without asking. Such a write is refused before anything is put to the person, who is told nothing; the bot reads "In asks-first mode you can't change your own settings files. Use your read tool to look at one." (`OWN_SETTINGS_REFUSAL`; its start text holds the first sentence, `OWN_SETTINGS_RULE`). The kinds are listed once, with why each is one, in `OWN_SETTINGS` (`packages/agents/src/settings-files.ts`), and both adapters use that list:
  - `bot.json`, at the top of the bot's folder: the engine reads the bot from it.
  - `.claude/settings.json` and `.claude/settings.local.json`: Claude Code's project and local settings, which it loads from the folder it works in because the adapter passes the `project` and `local` setting sources. They can allow tools without asking, add hooks that run commands and add tool servers.
  - `.mcp.json`: Claude Code's project tool servers, read from that folder because the adapter does not pass `strictMcpConfig`.
  - The `.claude` folder itself, since moving or replacing it replaces both settings files. The bot's skills linked inside it are not on the list.
  - Codex has none: its protocol names no settings file that it reads from the folder it works in.

  The bot's instructions, soul, memory, skills and commands are its own content and are not on the list. A file not made yet is listed too, since making it is the case. A path is matched to a listed place both as the system resolves it and as it is spelled (`OwnSettings.path` in `settings-files.ts`, with `systemPath` and `sameEntry` in `paths.ts`). As resolved, links are followed at the target and on the way, and `.`, `..` and doubled separators are resolved. As spelled, `.` and `..` are taken from the text, as a program that tidies a path before writing it would reach it. Names are compared in one Unicode form. Another case of a name matches where the file system does not tell case apart. A second name for the same file (a hard link, or the file a listed link leads to) matches too. A file of the same name in another folder does not match. The listed places are looked up when a session opens and again at each turn's start, since a command allowed in an earlier turn may have moved a link on the way to one.

  Claude Code's file tools (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`) are checked by the path they name. A command, whether `Bash`, `PowerShell`, `Monitor`, a skill's shell command or a Codex command, is checked by its text only: when a word of it names a listed file or the `.claude` folder as a path, it is refused whatever the command does (`OwnSettings.command`). Each word is read from the bot's folder and from the folder the program says it runs in. Quoted or not, words inside a quoted `sh -c` script count too. A command that reaches a settings file without naming it, such as through a variable, a glob or a script, is asked about like any command, because the engine does not try to understand what a command does. To bound the cost, a word is looked up whole only when its last part is a listed place's name (in any case or Unicode form) or `.` or `..`, or when the one look-up of the entry it names finds a link or a second name of a listed file. A command over `COMMAND_MAX_CHARS` (16,384), or one needing more than `COMMAND_LOOKUPS` (4,096) look-ups, is not looked into and is put to the person.

  In Claude Code the check runs twice, sharing one function. It runs in an in-process hook before each tool is used and before a skill's shell command runs (`PreToolUse`, `PreSkillShellCommand`, installed only when asking). Claude Code calls that hook before any permission rule or mode decides, for a sub-agent's tool too. It also runs in the permission callback. So a rule in the person's settings, or one "Always allow" added, never lets such a write past. A command too long to look into is put to the person by the hook even when a rule allows it. When asking, "Always allow" hands back only Claude Code's suggestions that add rules. Each rule must allow a reading tool (`Read`, `Glob`, `Grep`, `WebFetch`, `WebSearch`) or one exact command with no wildcard that names no listed place. A mode change (accepting edits, bypassing), a removal or replacement of rules, a prefix rule, or a rule for a tool that writes is never handed back. When nothing is left, "Always allow" is not offered, so for an edit, whose only suggestion is to accept edits, the person's choices are Allow, for that one edit, and Decline.

  Codex's sandbox in `ask` can't write at all, so a change is always put to the person, and the check refuses one that names a listed file before the person sees it. A file change is matched by the paths that came with its item, kept whenever the item is seen, even before the turn's id is known. A request for more access that would let the bot write a listed place is answered at once with nothing granted, and the person sees no request for it. That covers a write path that is a listed place, the bot's folder or a folder above it, and a pattern or special place whose reach can't be told. Its narrowest grant would last the turn, and later changes under it would run without a request. A file change carrying a root to grant that reaches a listed place is offered without "for this session", so it is allowed once. A request for more access elsewhere is asked as before, and its request names each place it asks for, `PERMISSION_PLACES_SHOWN` (8) at most, each path cut as an approval's path is. Codex's current requests can only decline, with no reason given; its older ones carry the sentence. In `full` nothing changes: Claude Code has no hook and doesn't consult the callback, and Codex never asks.

The two adapters:

- **Codex** (`src/codex/`) starts `codex app-server` from the PATH and speaks JSON lines over its standard input and output. The start is built in `src/codex/launch.ts`. The tool server's token goes in an environment variable, never on the command line. On Windows it finds `codex.cmd` and runs it through `cmd.exe`. `src/codex/protocol/` holds the protocol's types, with their own licence.
- **Claude** (`src/claude/`) runs Claude Code through `@anthropic-ai/claude-agent-sdk`, on the person's own `claude` found on the PATH. The start is built in `src/claude/launch.ts`, which lists every option it passes.

In a test, a recording takes the program's place. `playRecording(recording, { normalize })` returns a player with a `transport`. The Codex tests pass `CodexAdapter` a `start` that returns that transport (`test/codex/replay.ts`). The Claude tests pass `ClaudeAdapter` a `run` made by `replayClaudeQuery(player.transport)` (`test/claude/harness.ts`). `player.finish()` throws the first frame that did not match, or names what was left unplayed.

A new adapter would provide:

- a class that implements `AgentAdapter`, with honest capabilities;
- an option that lets a test replace the program (as `start` and `run` do), and recordings or a script for its tests;
- no event that shows a value from `secrets` or the tool server's token;
- its kind in `AGENTS` (`packages/engine/src/wire/frames.ts`) and its adapter in `realAgents()` (`real.ts`). `test/real.test.ts` checks that the two lists match.

### The engine's marks

Where the engine writes its own words around words an agent is given, it marks them with a tag. `MARKS` in `packages/agents/src/marks.ts` is the one list: `clawtrate-note` (the note at each turn), `bot-message` (another bot's message, or a check-in's text), `attached-files`, `linked-tasks` and `conversation` (what a task is named from). `mark(name)` is the only code that puts a mark's tags together.

`guardMarks` changes the `<` of anything in a text that reads as one of the listed marks: in any case, with control, format or space characters between its letters, or, up to a near `>`, in letters of other scripts that look like a mark's. The words the engine hands an agent go through it where the engine did not write them itself: a message's text (a person's, another bot's, a check-in's), a steered message, a tool's answer, and each name the engine puts in a line of its own (a bot, a file, a linked task). What an agent reads with its own tools does not, a bot's instruction files included.

A mark not in the list is not guarded. So a new mark joins `MARKS`: `packages/agents/test/marks.test.ts` reads the strings in the sources of `packages/agents/src` and `packages/engine/src`, and fails on a tag the code writes that is neither in the list nor one of the tags it knows are not marks (`NOT_MARKS`).

## Agents' programs

### Models and efforts

The models are the program's own list, read during a look (`look` in the adapter, run from `agents/setup.ts`). The engine keeps the last list read for each subscription (`subscription_state`) until a look replaces it, and the shell shows it on the agent's row as `models`, `modelsListed` and `modelsAt`, which is null whenever there is no list. A model the program marks hidden is left out. A model's `description` is its program's one line about it, when it gives one. Every text is made one line and cut (`agents/models.ts`); the limits are on the wire: `MODELS_MAX` (50 models), `MODEL_EFFORTS_MAX` (10 efforts a model), `MODEL_TEXT_MAX_CHARS` (100) and `MODEL_DESCRIPTION_MAX_CHARS` (200, a description). The agent's row has `version`, the program's version cleaned, where the look learns it: Claude Code's `--version`; Codex's look learns none. Nothing in the list is ever taken as instructions.

A look runs when a client follows the shell and the last one is more than `FOLLOW_LOOK_MS` (a minute) old, when a client calls `agents.look` (`read`), and at the end of an install or a sign-in. It has `LOOK_DEADLINE_MS` (20 seconds). A look cut short, or one that could not look because the program did not start, ended badly or answered nothing usable (`COULD_NOT_LOOK`), keeps the last finished look's state, or `unchecked` with none; only the program's own answer that it is signed out shows it as not signed in.

- **Codex**: the look starts one short-lived `codex app-server` to read the account anyway, and the models come with it, at every look.
- **Claude**: the look runs `claude --version` and `claude auth status --json`. Only when signed in, and only when `whyReadModels` says the list could have changed, does it open one query that asks for the models, for at most `MODELS_READ_MS` (8 seconds): nothing is kept yet; the version, the sign-in or the plan differs from what was kept with the list; a person asked (`agents.look`); or the list is older than `MODELS_KEEP_MS` (a day), or `MODELS_EMPTY_KEEP_MS` (an hour) when the last read gave none. Otherwise no program is started for the models.
- **Claude, signed out on macOS**: the look also runs `/usr/bin/security list-keychains`, waited for 3 seconds (`KEYCHAIN_LIST_WAIT_MS`) and then ended, and when that whole list has no login keychain, the agent's row and a named subscription's look carry `signedOutBecause: "unreachable"` with `not-signed-in`: the program answered signed out, and this session cannot reach the place on this Mac where it keeps its sign-in, so the person may be signed in at the screen. An app offers the sign-in started through the engine (`agent.sign-in`, or `agent.sign-in.away` from another computer), which runs in the engine's own session.

What a turn runs on is the task's choice over the bot's, field by field (`choiceFor` in `turns/runner.ts`). `task.model.set` (`operate`) takes `model`, `effort` and `fast` for one task, `null` putting the bot's back. Nothing is checked against the list, which can be old or empty: the program judges. A running turn keeps what it began with; the next takes the change, in the same session unless a model or effort is dropped. A check-in's run and another bot's message run on the same choice as a person's message.

Fast is off unless a client turned it on, with `bot.create`, `bot.update` or `task.model.set`; no tool of a bot's agent sets it. Even then it goes to the agent only when the kept list says the model can run fast; when it can't, the task's `fastUnavailable` says so.

A program that will not run the turn's model, effort or speed fails the turn with `failureKind` `model-refused` and `failureMessage` `MODEL_REFUSED_LINE`, the line a person reads. When the program gave its own words, the turn also has `failureDetail`: those words on one line, a path in them named only as one, cut to `FAILURE_TEXT_MAX_CHARS` (300), so a wrong reading of them can be seen (schema 26). No other failure has it.

### Subscriptions

A subscription is an agent program with a home folder of its own, which the person signed in outside the engine (`subscriptions/record.ts`). The engine only starts the program with that home: `CODEX_HOME` for Codex, `CLAUDE_CONFIG_DIR` for Claude. It reads nothing inside it. Each agent kind also has its default subscription, the program on its own home: not a row, always listed first, named `Default`, with the agent kind as its id.

- `subscription.add` `{ agent, name, home }`, `subscription.rename` and `subscription.remove` need `manage`. The home is the full path of a folder. The engine resolves it as the system does, links followed, and stores and checks that folder: it must exist, may not be in the engine's own home, and may not be another subscription's of the same agent. A name is one line of 1 to `SUBSCRIPTION_NAME_MAX_CHARS` (60) characters, free among that agent's whatever its case. A default can't be changed. A subscription is removed only once no bot runs on it, a removed one included, until that bot is deleted for good.
- A bot runs on one: `subscription` on `bot.create` and `bot.update`, of the bot's own agent; none or `null` is its agent's default. A bot whose agent changes with none named moves to the new agent's default. After a bot moves to another subscription, each of its tasks starts a fresh conversation at its next turn, with `FRESH_CONVERSATION_LINE`.
- Before every turn, on a session open or not, before each naming and before each look or sign-in on it, the stored path must still name a folder, as the system resolves it, with no link along it, and that folder must be the one added: the same inode, and birth time where the system keeps one (`ownHome`). The device is not compared, since a remount, a restore from a backup or a move to another computer changes it for the same folder. When it isn't the one added, a turn fails and starts nothing, with "‹Name›'s folder has moved or changed, so this didn't run. Confirm it under Accounts."; a look or a sign-in is refused with "‹Name›'s folder has moved or changed. Confirm it under Accounts." (`homeChangedLine`, the subscription's name made one line); a task is not named by its agent; and the shell's subscription row has `homeChanged` true until a check passes again. `subscription.home.confirm` `{ subscriptionId }` (`owner`: the owner's own app, never a paired device) is the person saying the folder is still theirs: the stored path is resolved and checked as `subscription.add` checks a home, and its identity now replaces the one kept, which nothing else replaces. A default subscription, one that does not exist, and a path that no longer leads to that folder are refused. A subscription added before the engine kept which folder it is (schema 23) has it kept at its next turn.
- `agents.look` and `agent.sign-in` take `{ subscription }` to look at or sign in that subscription's program.

Limits come from the sessions themselves: a `limits` event carries windows (`id`, and `usedPercent`, `resetsAt`, `windowMinutes` when the program says) and maybe a plan. The engine merges each report into what it keeps: a window reported replaces the one of its id, one not reported stays, and a plan stays unless reported. The shell's subscription carries them as `limits`, with `seenAt`. A turn that stops on a usage limit sets the subscription's `out`, with `until` when the reset time names its zone. `out` is shown until that time, or, with none, until a turn on it is answered; a bot on another subscription goes on. `subscription.limits`, `subscription.out`, `subscription.back` and `subscription.models` come only from the engine: a client sending one is refused as an unknown command.

A named subscription's row carries its own `models`, `modelsListed` and `modelsAt`, from its program's last look. A bot on it runs on that list ahead of its agent's. A default's row has an empty list, so the shell carries each list once, on the agent's row.

### Installs

`agent.install` `{ agent }` (`manage`) installs an agent's program with its maker's own installer (`agents/install.ts`). An engine started without `setUp` refuses it. It runs only on macOS; on another system it answers `failed` with `not-supported` and starts nothing. The agent's row shows the line it runs as `installCommand`.

| Agent    | Installer                              | Hosts a redirect may lead to         |
| -------- | -------------------------------------- | ------------------------------------ |
| `claude` | `https://claude.ai/install.sh`         | `claude.ai`, `downloads.claude.ai`   |
| `codex`  | `https://chatgpt.com/codex/install.sh` | `chatgpt.com`, `releases.openai.com` |

- The fetch is exactly that address. Up to 5 redirects are followed by hand, only to those hosts, over HTTPS on the default port, with no credentials. One deadline, `INSTALLER_FETCH_MS` (60 seconds), runs across every redirect and byte, and an installer larger than `INSTALLER_MAX_BYTES` (256 KiB) is refused. Only a complete 200 is written, to a new `0700` folder of this attempt.
- The start is `/usr/bin/lockf -k -s -t 0 <lock file> /bin/bash <the script>`. The lock file is one path for each agent under `~/Library/Application Support/Clawtrate/`, the desktop app's own for Claude Code, so two copies never install one agent at once. When the lock is held, `lockf` starts nothing.
- The installer gets `HOME`, `LANG`, its agent's own variables (`CODEX_NON_INTERACTIVE=1` for Codex) and a fixed `PATH` from `installPath`: `/usr/bin:/bin:/usr/sbin:/sbin`, then the person's `~/.local/bin`. A home that is not absolute or holds a `:` is refused before anything is fetched.
- `~/.local/bin` is on that `PATH` so that an installer does not add it to a shell profile. The proofs install both agents on a macOS runner and fail when any of `~/.profile`, `~/.bash_profile`, `~/.bashrc`, `~/.zprofile`, `~/.zshrc` or `~/.zshenv` is made or changed.
- The engine never reads what an installer prints, or what `agent.sign-in` (`owner`) prints: that sign-in opens a browser on the engine's computer.
- `agent.sign-in.away` `{ agent } | { subscription }` (`manage`, so a paired app may) signs an agent in for a person at another computer. Nothing opens on the engine's computer. It is a call of its own because a call's scope is its kind's, never its payload's; `agent.sign-in` with `away` is refused. It takes the same look first and is one at a time with `agent.sign-in` (`signing-in`).
  - Claude Code: `claude auth login --claudeai` with `BROWSER=/usr/bin/true`, its standard output read and its standard input open; its standard error is not read. The only thing read is the first line that starts `https://`, has no whitespace or control character, is at most 16,384 characters, names no user, password or port, and is on `claude.ai`, `claude.com` or `anthropic.com` or under one; the address handed on is that line as it was read, not as it was printed. Any other line is dropped where it is read, and past 64 Ki characters (`SIGN_IN_OUTPUT_MAX_CHARS`), or once the address is found, the rest is dropped unread. With no address in 30 seconds (`SIGN_IN_ADDRESS_WAIT_MS`) the program is ended and the call answers `failed` with `no-address`. Otherwise it answers `{ result: "started", way: "paste", url, expiresAt }`.
  - `agent.sign-in.code` `{ agent | subscription, code }` (`manage`) takes the code that page shows: trimmed, 1 to 4,096 characters, no whitespace or control character. It is written once to the program's standard input with a line break, and the input is left open, as the program had it. It answers `{ result: "sent" }`. A second code, a code for a sign-in that takes none (Codex's) and a code from anyone but its starter are refused with one sentence, "No sign-in of yours is waiting for a code."; a code that is not one, with "That is not a code the sign-in can take."
  - Codex: its own `codex app-server`, started as a look starts it, asked `account/login/start` with `{ type: "chatgptDeviceCode" }`. Only the answer's `loginId`, `userCode` (trimmed, at most 256 characters) and `verificationUrl` (`https://`) are taken. It answers `{ result: "started", way: "device", url, code, expiresAt }`, and nothing comes back. When Codex says the device way is not on for the account, it answers `failed` with `device-off`. A stop, the limit or the engine's close while the login is pending sends `account/login/cancel` for it, then ends the program by its own handle.
  - The address and the short code are in that one answer, to the client that asked; the pasted code is in that call and the one write. None is kept in the record, an event, an effect, a receipt, the shell, `lastError` or an error's text, logged, or sent to another client, and no later call gives them again: a client that has lost them stops the sign-in and starts another.
  - It belongs to who started it: the paired device, by its device id, so it may send the code after reconnecting, or the owner. `agent.sign-in.away.stop` (`manage`) stops it for its starter or the owner; anyone else is refused with "No sign-in of yours is running." `agent.sign-in.stop` stays the owner's and stops any sign-in.
  - It shows as any sign-in does (`signingIn`, `lastSignIn`). It ends at the look that finds it signed in (`finished`); the stop (`not-finished`); its limit, `AWAY_SIGN_IN_LIMIT_MS` (5 minutes) from its start, which `expiresAt` gives, or Codex saying its code ran out (`expired`); a code written and then the program ended without signing it in (`code-refused`); or any other end before it was signed in (`failed`).

## Working on the branch

- Branch from `clawtrate-engine-v2` and open your pull request against it.
- Keep changes to shared lists additive: the scope tables, `DECIDERS`, `PROJECTORS`, `READERS`, the `index.ts` exports and `MIGRATIONS`. Add your entries; don't reorder or rename others'.
- A schema change takes the next migration number. If another pull request takes the same number first, renumber yours. Migrations merge in number order: a record runs only those above the version it has, so one merged after a higher number has run is never run on that record.
- A field a client sees goes in `src/wire/frames.ts`.
- Each change comes with its tests, using the scripted agent or a recording.

## What is untested on Windows today

On Windows these refuse today, each with its line on standard error and exit 1:

- `serve`, `pair`, `status`, `sharing off` and `tunnel off`: `clawtrate-engine <command> is not available on Windows yet.`, where `<command>` is the first word (`sharing`, `tunnel`).
- `service install`, `uninstall` and `status`: `clawtrate-engine service is not available on Windows yet.`

And these calls: `agent.install` answers `failed` with `not-supported` on every system but macOS, `agent.sign-in` on Windows, and the tunnel's look gives `not-supported` on every system but macOS and Linux. The engine's tests do not run on a Windows runner: CI runs them only in the `check` job, on Linux (`pnpm test`), and the engine's end-to-end specs (`pnpm e2e:engine`) only on Linux too. The `windows` and `macos` jobs run neither, and the proofs run only on macOS and Linux. So nothing below has run on Windows in CI. The open issues are #2107 to #2112.

The install runs only on macOS (`/usr/bin/lockf`).

Verified by reading the code:

- `packages/engine/src/home.ts` sets the home to `0700` and the record to `0600` with `chmod`. On Windows, `chmod` changes only the read-only flag, so these modes keep no one out there.
- `packages/engine/src/bots/files.ts` handles Windows on purpose. There is no `O_NOFOLLOW`, so a link swapped in before the open is opened, then refused by the check after it. Folders are not flushed after a rename. Device names such as `CON` and `NUL` are refused on every platform.
- `packages/agents/src/codex/launch.ts` finds `codex` through `PATH` and `PATHEXT` on Windows, and runs a `.cmd` or `.bat` through `cmd.exe /d /s /c` with its own quoting. `test/codex/launch.test.ts` checks this with a pretend Windows host, so it runs on any system.
- `packages/agents/src/claude/launch.ts` looks for `claude.exe` on Windows, and uses a different path per system for the managed tool-server file.
- `packages/import/src/hermes/homes.ts` also looks under `%LOCALAPPDATA%` on Windows. Its test passes `platform: "win32"`, so it runs anywhere.
- `packages/engine/src/bin.ts` stops on `SIGTERM` and `SIGINT`. On Windows, ending its standard input is the way to stop it.
- `packages/engine/src/bots/index.ts` makes a bot's folder by renaming a temporary folder into place, onto the empty folder that holds its name. Windows does not rename a folder onto one that is there, so there the empty folder is removed first.

Not settled by reading the code. A Windows contributor should check these first:

- `test/codex/process.test.ts` starts `test/codex/fake-codex.mjs` as the program. Windows does not run an `.mjs` file directly, so this test probably fails there.
- `test/claude/harness.ts` makes a fake `claude`, a `#!/bin/sh` script, and puts its folder on the PATH. On Windows the adapter looks for `claude.exe`, so the Claude adapter tests probably fail there.
- `packages/engine/test/start.test.ts` checks the `0700` and `0600` modes, and `packages/engine/test/bots/bots.test.ts` makes a folder unreadable with `chmod 000`. Both probably fail on Windows.
- Many engine and import tests make symbolic links (`symlinkSync`). On Windows that needs Developer Mode or an administrator.
- The engine and import refuse a file with more than one hard link (`nlink`). Whether Node reports `nlink` on Windows as these checks expect is untested.
- The lock on a home: the record is opened in SQLite's exclusive locking mode, and a busy or locked error means another engine holds it. The test for a second engine in one home has not run on Windows.
- Passing the secret as a fourth standard stream (`--secret-fd 3`) from a parent program on Windows.
- Stopping a program (`child.kill()` in `src/codex/transport.ts` and `src/name.ts`). When Codex runs through `cmd.exe`, ending `cmd.exe` may not end Codex. Not checked.
- The import readers open files with `O_NOFOLLOW` (`packages/import/src/files.ts`, `streams.ts`, `packages/engine/src/import/work.ts`). Whether each one checks again after the open on Windows, as `bots/files.ts` does, needs reading closely.
